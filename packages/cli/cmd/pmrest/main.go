package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
)

func main() {
	if err := run(os.Args[1:], os.Stdout, os.Stderr); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

const usage = "Usage: pmrest get [--pretty] [--depth N] [--slice REF [--snapshot ID]] [connection flags]\n       pmrest get schema [nodes|marks [name]] [connection flags]\n       pmrest get operations [--ref REF] [--snapshot ID] [connection flags]\n       pmrest run OPERATION [--ref REF] [--type TYPE] [--range FROM..TO] [--snapshot ID] [--args JSON] [connection flags]\n       pmrest run-batch --file PATH|- [connection flags]\nConnection flags: --host localhost --port 3000 --base-path /pmrest"

type operationCall struct {
	Target    string          `json:"target"`
	Operation string          `json:"operation"`
	Args      json.RawMessage `json:"args"`
}

var nodeReferencePattern = regexp.MustCompile(`^@n[1-9][0-9]*$`)

var referencePattern = regexp.MustCompile(`^(?:@d1|@[nm][1-9][0-9]*)$`)

func run(args []string, stdout, stderr io.Writer) error {
	return runWithInput(args, os.Stdin, stdout, stderr)
}

func runWithInput(args []string, stdin io.Reader, stdout, stderr io.Writer) error {
	if len(args) == 0 || args[0] == "--help" || args[0] == "-h" {
		fmt.Fprintln(stdout, usage)
		return nil
	}
	command := args[0]
	if command != "get" && command != "run" && command != "run-batch" {
		return fmt.Errorf("unknown command %q; expected get, run, or run-batch", command)
	}
	flags := flag.NewFlagSet(command, flag.ContinueOnError)
	flags.SetOutput(stderr)
	flags.Usage = func() {
		fmt.Fprintln(stderr, usage)
		flags.PrintDefaults()
	}
	host := flags.String("host", "localhost", "Server hostname or IP address")
	port := flags.Int("port", 3000, "Server port")
	basePath := flags.String("base-path", "/pmrest", "Server route prefix")
	var toolArgs *string
	var snapshot *string
	var batchFile *string
	var receiverRef *string
	var typeName *string
	var nodeRange *string
	var pretty bool
	var sliceRef string
	var depth string
	if command == "get" {
		flags.BoolVar(&pretty, "pretty", false, "Read the document as a compact text outline")
		flags.StringVar(&sliceRef, "slice", "", "Read just the subtree at a document or node reference")
		flags.StringVar(&depth, "depth", "", "Maximum levels below the read root (0 shows only the root)")
	}
	if command == "run-batch" {
		batchFile = flags.String("file", "", "Batch JSON file, or - to read from stdin (includes snapshot and calls)")
	}
	if command == "get" || command == "run" {
		snapshot = flags.String("snapshot", "", "Optional snapshot precondition")
		receiverRef = flags.String("ref", "@d1", "Receiver reference (defaults to document)")
	}
	if command == "run" {
		toolArgs = flags.String("args", "{}", "Operation arguments as JSON")
		typeName = flags.String("type", "", "Requested node or mark type")
		nodeRange = flags.String("range", "", "Operation range endpoints, e.g. @n1..@n3")
	}
	// Parse flags between resource names too, keeping the last supplied value.
	var resources []string
	for remaining := args[1:]; len(remaining) > 0; {
		before := remaining
		if err := flags.Parse(remaining); err != nil {
			if errors.Is(err, flag.ErrHelp) {
				return nil
			}
			return err
		}
		remaining = flags.Args()
		consumed := len(before) - len(remaining)
		if consumed > 0 && before[consumed-1] == "--" {
			resources = append(resources, remaining...)
			break
		}
		if len(remaining) > 0 {
			resources = append(resources, remaining[0])
			remaining = remaining[1:]
		}
	}
	segments := []string{"document"}
	var requestBody io.Reader
	method := http.MethodGet
	query := url.Values{}
	if command == "run" {
		if len(resources) != 1 || strings.TrimSpace(resources[0]) == "" || strings.HasPrefix(resources[0], "@") {
			return errors.New("run requires one operation name; use --ref for its receiver")
		}
		if !referencePattern.MatchString(*receiverRef) {
			return errors.New("ref must be a valid document, node, or mark reference")
		}
		if !json.Valid([]byte(*toolArgs)) {
			return errors.New("args must be valid JSON")
		}
		typeProvided, snapshotProvided, rangeProvided := false, false, false
		flags.Visit(func(f *flag.Flag) {
			if f.Name == "type" {
				typeProvided = true
			}
			if f.Name == "range" {
				rangeProvided = true
			}
			if f.Name == "snapshot" {
				snapshotProvided = true
			}
		})
		if snapshotProvided && strings.TrimSpace(*snapshot) == "" {
			return errors.New("snapshot must not be empty")
		}
		if typeProvided {
			if strings.TrimSpace(*typeName) == "" {
				return errors.New("type must not be empty")
			}
			var fields map[string]json.RawMessage
			if err := json.Unmarshal([]byte(*toolArgs), &fields); err != nil || fields == nil {
				return errors.New("--type requires object args")
			}
			if _, found := fields["type"]; found {
				return errors.New("type supplied in both --type and --args")
			}
			encoded, err := json.Marshal(*typeName)
			if err != nil {
				return err
			}
			fields["type"] = encoded
			encoded, err = json.Marshal(fields)
			if err != nil {
				return err
			}
			*toolArgs = string(encoded)
		}
		if rangeProvided {
			endpoints := strings.Split(*nodeRange, "..")
			if len(endpoints) != 2 || !nodeReferencePattern.MatchString(endpoints[0]) || !nodeReferencePattern.MatchString(endpoints[1]) {
				return errors.New("range requires two node references: @n1..@n3")
			}
			var fields map[string]json.RawMessage
			if err := json.Unmarshal([]byte(*toolArgs), &fields); err != nil || fields == nil {
				return errors.New("--range requires object args")
			}
			if _, found := fields["range"]; found {
				return errors.New("range supplied in both --range and --args")
			}
			encoded, err := json.Marshal(struct {
				From map[string]string `json:"from"`
				To   map[string]string `json:"to"`
			}{map[string]string{"ref": endpoints[0]}, map[string]string{"ref": endpoints[1]}})
			if err != nil {
				return err
			}
			fields["range"] = encoded
			encoded, err = json.Marshal(fields)
			if err != nil {
				return err
			}
			*toolArgs = string(encoded)
		}

		payload := struct {
			Snapshot string          `json:"snapshot,omitempty"`
			Calls    []operationCall `json:"calls"`
		}{*snapshot, []operationCall{{*receiverRef, resources[0], json.RawMessage(*toolArgs)}}}
		segments = []string{"execute"}
		body, err := json.Marshal(payload)
		if err != nil {
			return err
		}
		requestBody = bytes.NewReader(body)
		method = http.MethodPost
	} else if command == "run-batch" {
		if len(resources) != 0 || *batchFile == "" {
			return errors.New("run-batch requires --file PATH or --file -")
		}
		input := stdin
		if *batchFile != "-" {
			file, err := os.Open(*batchFile)
			if err != nil {
				return fmt.Errorf("read batch: %w", err)
			}
			defer file.Close()
			input = file
		}
		body, err := io.ReadAll(io.LimitReader(input, 1024*1024+1))
		if err != nil {
			return fmt.Errorf("read batch: %w", err)
		}
		if len(body) > 1024*1024 {
			return errors.New("batch exceeds 1 MiB")
		}
		if !json.Valid(body) {
			return errors.New("batch must be valid JSON")
		}
		requestBody = bytes.NewReader(body)
		method = http.MethodPost
		segments = []string{"execute"}
	} else {
		sliceProvided, snapshotProvided, depthProvided := false, false, false
		flags.Visit(func(f *flag.Flag) {
			switch f.Name {
			case "slice":
				sliceProvided = true
			case "snapshot":
				snapshotProvided = true
			case "depth":
				depthProvided = true
			}
		})
		if len(resources) > 0 && (pretty || sliceProvided || depthProvided) {
			return errors.New("--pretty, --slice, and --depth apply only to document reads")
		}
		if sliceProvided {
			if sliceRef != "@d1" && !nodeReferencePattern.MatchString(sliceRef) {
				return errors.New("slice must be a valid document or node reference")
			}
			query.Set("slice", sliceRef)
		}
		if depthProvided {
			// JavaScript can represent integers exactly through 2^53 - 1.
			value, err := strconv.ParseUint(depth, 10, 53)
			if err != nil {
				return errors.New("depth must be a nonnegative safe integer")
			}
			query.Set("depth", strconv.FormatUint(value, 10))
		}
		if pretty {
			segments = append(segments, "pretty")
		}
		validSchema := len(resources) > 0 && resources[0] == "schema" && len(resources) <= 3 &&
			(len(resources) == 1 || resources[1] == "nodes" || resources[1] == "marks") &&
			(len(resources) < 3 || resources[2] != "")
		validOperations := len(resources) == 1 && resources[0] == "operations"
		if validOperations {
			if !referencePattern.MatchString(*receiverRef) {
				return errors.New("ref must be a valid reference")
			}
			resources = []string{"operations", *receiverRef}
		}
		if snapshotProvided && (sliceProvided || validOperations) {
			if strings.TrimSpace(*snapshot) == "" {
				return errors.New("snapshot must not be empty")
			}
			query.Set("snapshot", *snapshot)
		}
		if len(resources) > 0 {
			if !validSchema && !validOperations {
				return fmt.Errorf("unexpected resource: %s; %s", strings.Join(resources, " "), usage)
			}
			segments = resources
		}
	}
	if *host == "" || strings.ContainsAny(*host, "/?#@[]") || (*port < 1 || *port > 65535) {
		return errors.New("provide a hostname or IP address and a port between 1 and 65535")
	}
	if !strings.HasPrefix(*basePath, "/") || strings.ContainsAny(*basePath, "?#") {
		return errors.New("base-path must be an absolute URL path without a query or fragment")
	}
	for _, part := range strings.Split(*basePath, "/") {
		if part == "." || part == ".." {
			return errors.New("base-path must not contain dot segments")
		}
	}
	endpoint := url.URL{
		Scheme:   "http",
		Host:     net.JoinHostPort(*host, strconv.Itoa(*port)),
		Path:     strings.TrimRight(*basePath, "/") + "/" + strings.Join(segments, "/"),
		RawQuery: query.Encode(),
	}
	escaped := make([]string, len(segments))
	for i, segment := range segments {
		escaped[i] = url.PathEscape(segment)
	}
	endpoint.RawPath = strings.TrimRight((&url.URL{Path: *basePath}).EscapedPath(), "/") + "/" + strings.Join(escaped, "/")
	resource := strings.Join(segments, " ")
	client := &http.Client{Timeout: 10 * time.Second}
	request, err := http.NewRequest(method, endpoint.String(), requestBody)
	if err != nil {
		return err
	}
	if method == http.MethodPost {
		request.Header.Set("Content-Type", "application/json")
	}
	response, err := client.Do(request)
	if err != nil {
		return fmt.Errorf("%s %s: %w", command, resource, err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		var failure struct {
			Error     string `json:"error"`
			Snapshot  string `json:"snapshot"`
			CallIndex *int   `json:"callIndex"`
			Target    string `json:"target"`
			Operation string `json:"operation"`
			Ref       string `json:"ref"`
			Reason    string `json:"reason"`
		}
		if json.NewDecoder(io.LimitReader(response.Body, 64*1024)).Decode(&failure) == nil && failure.Error != "" {
			detail := failure.Error
			if failure.Snapshot != "" {
				detail += fmt.Sprintf("; snapshot=%s", failure.Snapshot)
			}
			if failure.CallIndex != nil {
				detail += fmt.Sprintf("; callIndex=%d", *failure.CallIndex)
				if failure.Target != "" {
					detail += fmt.Sprintf(" target=%s operation=%s", failure.Target, failure.Operation)
				}
			}
			if failure.Ref != "" {
				detail += fmt.Sprintf("; ref=%s", failure.Ref)
			}
			if failure.Reason != "" {
				detail += fmt.Sprintf("; reason=%s", failure.Reason)
			}
			return fmt.Errorf("%s %s: HTTP %s (%s)", command, resource, response.Status, detail)
		}
		return fmt.Errorf("%s %s: HTTP %s", command, resource, response.Status)
	}
	if requestedDepth := query.Get("depth"); requestedDepth != "" {
		appliedDepth := response.Header.Values("PMRest-Depth")
		if len(appliedDepth) != 1 || appliedDepth[0] != requestedDepth {
			return fmt.Errorf("server did not confirm requested depth %s", requestedDepth)
		}
	}
	body, err := io.ReadAll(response.Body)
	if err != nil {
		return fmt.Errorf("read %s: %w", resource, err)
	}
	if pretty {
		contentType, _, err := mime.ParseMediaType(response.Header.Get("Content-Type"))
		if err != nil || contentType != "text/plain" {
			return errors.New("expected a plain-text response from the server")
		}
		_, err = stdout.Write(body)
		return err
	}
	var formatted bytes.Buffer
	if err := json.Indent(&formatted, body, "", "  "); err != nil {
		return fmt.Errorf("invalid JSON response: %w", err)
	}
	formatted.WriteByte('\n')
	_, err = stdout.Write(formatted.Bytes())
	return err
}
