package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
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

const usage = "Usage: pmrest get [schema [nodes|marks [name]] | tools [name] | operations REF --snapshot ID] [connection flags]\n       pmrest run REF OPERATION --snapshot ID [--args JSON] [connection flags]\n       pmrest run NAME --snapshot ID [--args JSON] [connection flags]\n       pmrest run-batch --file PATH|- [connection flags]\nConnection flags: --host localhost --port 3000 --base-path /pmrest"

type operationCall struct {
	Target    string          `json:"target"`
	Operation string          `json:"operation"`
	Args      json.RawMessage `json:"args"`
}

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
	if command == "run-batch" {
		batchFile = flags.String("file", "", "Batch JSON file, or - to read from stdin (includes snapshot and calls)")
	}
	if command == "get" || command == "run" {
		snapshot = flags.String("snapshot", "", "Snapshot identifier from the document used to select targets")
	}
	if command == "run" {
		toolArgs = flags.String("args", "{}", "Tool arguments as JSON")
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
		receiver := len(resources) > 0 && strings.HasPrefix(resources[0], "@")
		if receiver {
			if len(resources) != 2 || !referencePattern.MatchString(resources[0]) || strings.TrimSpace(resources[1]) == "" {
				return errors.New("run requires a valid receiver reference and operation")
			}
		} else if len(resources) != 1 || resources[0] == "" {
			return fmt.Errorf("run requires one tool name or a receiver reference and operation; %s", usage)
		}
		if *snapshot == "" {
			return errors.New("run requires --snapshot from the document read")
		}
		if !json.Valid([]byte(*toolArgs)) {
			return errors.New("args must be valid JSON")
		}
		var payload any
		if receiver {
			payload = struct {
				Snapshot string          `json:"snapshot"`
				Calls    []operationCall `json:"calls"`
			}{*snapshot, []operationCall{{resources[0], resources[1], json.RawMessage(*toolArgs)}}}
			segments = []string{"execute"}
		} else {
			payload = struct {
				Snapshot string          `json:"snapshot"`
				Args     json.RawMessage `json:"args"`
			}{*snapshot, json.RawMessage(*toolArgs)}
			segments = []string{"tools", resources[0]}
		}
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
	} else if len(resources) > 0 {
		validSchema := resources[0] == "schema" && len(resources) <= 3 &&
			(len(resources) == 1 || resources[1] == "nodes" || resources[1] == "marks") &&
			(len(resources) < 3 || resources[2] != "")
		validTools := resources[0] == "tools" && len(resources) <= 2 &&
			(len(resources) == 1 || resources[1] != "")
		validOperations := resources[0] == "operations" && len(resources) == 2 && referencePattern.MatchString(resources[1])
		if validOperations {
			if *snapshot == "" {
				return errors.New("get operations requires --snapshot from the document read")
			}
			query.Set("snapshot", *snapshot)
		}
		if !validSchema && !validTools && !validOperations {
			return fmt.Errorf("unexpected resource: %s; %s", strings.Join(resources, " "), usage)
		}
		segments = resources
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
			CallIndex *int   `json:"callIndex"`
			ToolName  string `json:"toolName"`
			Target    string `json:"target"`
			Operation string `json:"operation"`
			Ref       string `json:"ref"`
			Reason    string `json:"reason"`
		}
		if json.NewDecoder(io.LimitReader(response.Body, 64*1024)).Decode(&failure) == nil && failure.Error != "" {
			detail := failure.Error
			if failure.CallIndex != nil {
				detail += fmt.Sprintf("; callIndex=%d", *failure.CallIndex)
				if failure.Target != "" {
					detail += fmt.Sprintf(" target=%s operation=%s", failure.Target, failure.Operation)
				} else if failure.ToolName != "" {
					detail += fmt.Sprintf(" toolName=%s", failure.ToolName)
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
	body, err := io.ReadAll(response.Body)
	if err != nil {
		return fmt.Errorf("read %s: %w", resource, err)
	}
	var formatted bytes.Buffer
	if err := json.Indent(&formatted, body, "", "  "); err != nil {
		return fmt.Errorf("invalid JSON response: %w", err)
	}
	formatted.WriteByte('\n')
	_, err = stdout.Write(formatted.Bytes())
	return err
}
