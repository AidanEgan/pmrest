package main

import (
	"bytes"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestGet(t *testing.T) {
	for _, tc := range []struct {
		name   string
		status int
		body   string
		fails  bool
	}{
		{"preserves JSON numbers and custom fields", 200, `{"type":"doc","attrs":{"number":9007199254740993,"custom":null}}`, false},
		{"HTTP rejection", 500, `{"error":"failed"}`, true},
		{"malformed JSON", 200, `{broken`, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/api/pmrest/document" {
					t.Errorf("unexpected path %s", r.URL.Path)
				}
				w.WriteHeader(tc.status)
				_, _ = w.Write([]byte(tc.body))
			}))
			defer server.Close()
			host, port, err := net.SplitHostPort(strings.TrimPrefix(server.URL, "http://"))
			if err != nil {
				t.Fatal(err)
			}
			var stdout, stderr bytes.Buffer
			err = run([]string{"get", "--host", host, "--port", port, "--base-path", "/api/pmrest/"}, &stdout, &stderr)
			if (err != nil) != tc.fails {
				t.Fatalf("unexpected result: %v", err)
			}
			if tc.fails && stdout.Len() != 0 {
				t.Fatal("failure wrote to stdout")
			}
			if !tc.fails && !strings.Contains(stdout.String(), "9007199254740993") {
				t.Fatal("number changed")
			}
		})
	}
}

func TestInvalidArgumentsAndConnectionFailure(t *testing.T) {
	for _, args := range [][]string{
		{"unknown"}, {"get", "extra"}, {"get", "--port", "0"},
		{"get", "--base-path", "relative"}, {"get", "--base-path", "/../api"},
	} {
		var output bytes.Buffer
		if err := run(args, &output, &output); err == nil {
			t.Fatalf("accepted %v", args)
		}
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	_, port, _ := net.SplitHostPort(listener.Addr().String())
	_ = listener.Close()
	var stdout, stderr bytes.Buffer
	if err := run([]string{"get", "--host", "127.0.0.1", "--port", port}, &stdout, &stderr); err == nil {
		t.Fatal("connection failure was ignored")
	}
	if stdout.Len() != 0 {
		t.Fatal("connection failure wrote to stdout")
	}
}
