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

const usage = "Usage: prosemirror-rest get [schema [nodes|marks [name]]] [--host localhost] [--port 3000] [--base-path /pmrest]"

func run(args []string, stdout, stderr io.Writer) error {
	if len(args) == 0 || args[0] == "--help" || args[0] == "-h" {
		fmt.Fprintln(stdout, usage)
		return nil
	}
	if args[0] != "get" {
		return fmt.Errorf("unknown command %q; expected get", args[0])
	}
	flags := flag.NewFlagSet("get", flag.ContinueOnError)
	flags.SetOutput(stderr)
	flags.Usage = func() {
		fmt.Fprintln(stderr, usage)
		flags.PrintDefaults()
	}
	host := flags.String("host", "localhost", "Server hostname or IP address")
	port := flags.Int("port", 3000, "Server port")
	basePath := flags.String("base-path", "/pmrest", "Server route prefix")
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
	if len(resources) > 0 {
		if resources[0] != "schema" || len(resources) > 3 ||
			(len(resources) > 1 && resources[1] != "nodes" && resources[1] != "marks") ||
			(len(resources) == 3 && resources[2] == "") {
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
		Scheme: "http",
		Host:   net.JoinHostPort(*host, strconv.Itoa(*port)),
		Path:   strings.TrimRight(*basePath, "/") + "/" + strings.Join(segments, "/"),
	}
	escaped := make([]string, len(segments))
	for i, segment := range segments {
		escaped[i] = url.PathEscape(segment)
	}
	endpoint.RawPath = strings.TrimRight((&url.URL{Path: *basePath}).EscapedPath(), "/") + "/" + strings.Join(escaped, "/")
	resource := strings.Join(segments, " ")
	client := &http.Client{Timeout: 10 * time.Second}
	response, err := client.Get(endpoint.String())
	if err != nil {
		return fmt.Errorf("get %s: %w", resource, err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("get %s: HTTP %s", resource, response.Status)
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
