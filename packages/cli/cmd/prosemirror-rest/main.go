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

func run(args []string, stdout, stderr io.Writer) error {
	if len(args) == 0 || args[0] == "--help" || args[0] == "-h" {
		fmt.Fprintln(stdout, "Usage: prosemirror-rest get [--host localhost] [--port 3000] [--base-path /pmrest]")
		return nil
	}
	if args[0] != "get" {
		return fmt.Errorf("unknown command %q; expected get", args[0])
	}
	flags := flag.NewFlagSet("get", flag.ContinueOnError)
	flags.SetOutput(stderr)
	host := flags.String("host", "localhost", "Server hostname or IP address")
	port := flags.Int("port", 3000, "Server port")
	basePath := flags.String("base-path", "/pmrest", "Server route prefix")
	if err := flags.Parse(args[1:]); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if flags.NArg() != 0 {
		return fmt.Errorf("unexpected arguments: %s", strings.Join(flags.Args(), " "))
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
		Path:   strings.TrimRight(*basePath, "/") + "/document",
	}
	client := &http.Client{Timeout: 10 * time.Second}
	response, err := client.Get(endpoint.String())
	if err != nil {
		return fmt.Errorf("get document: %w", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("get document: HTTP %s", response.Status)
	}
	body, err := io.ReadAll(response.Body)
	if err != nil {
		return fmt.Errorf("read document: %w", err)
	}
	var formatted bytes.Buffer
	if err := json.Indent(&formatted, body, "", "  "); err != nil {
		return fmt.Errorf("invalid JSON response: %w", err)
	}
	formatted.WriteByte('\n')
	_, err = stdout.Write(formatted.Bytes())
	return err
}
