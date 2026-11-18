package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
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
		{"preserves JSON numbers and custom fields", 200, `{"snapshot":"fixture","document":{"$ref":"@d1","type":"doc","attrs":{"number":9007199254740993,"custom":null}}}`, false},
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
			if !tc.fails && !strings.Contains(stdout.String(), `"$ref": "@d1"`) {
				t.Fatal("label missing")
			}
		})
	}
}

func TestGetPretty(t *testing.T) {
	const outline = "snapshot \"fixture\"\n@d1 doc\n  @n1 paragraph\n    @n2 text \"Hello ✓\"\n"
	for _, tc := range []struct {
		name        string
		status      int
		contentType string
		body        string
		wantError   string
	}{
		{"preserves the server's text", 200, "text/plain; charset=utf-8", outline, ""},
		{"HTTP rejection", 500, "application/json", `{"error":"document_read_failed"}`, "document_read_failed"},
		{"wrong media type", 200, "application/json", `{"unexpected":true}`, "expected a plain-text response"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodGet || r.URL.Path != "/api/pmrest/document/pretty" {
					t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
				}
				w.Header().Set("Content-Type", tc.contentType)
				w.WriteHeader(tc.status)
				_, _ = io.WriteString(w, tc.body)
			}))
			defer server.Close()
			host, port, err := net.SplitHostPort(strings.TrimPrefix(server.URL, "http://"))
			if err != nil {
				t.Fatal(err)
			}
			var stdout, stderr bytes.Buffer
			err = run([]string{"get", "--pretty", "--host", host, "--port", port, "--base-path", "/api/pmrest/"}, &stdout, &stderr)
			if tc.wantError != "" {
				if err == nil || !strings.Contains(err.Error(), tc.wantError) || stdout.Len() != 0 {
					t.Fatalf("expected %q and empty stdout, got %v and %q", tc.wantError, err, stdout.String())
				}
				return
			}
			if err != nil || stdout.String() != tc.body || stderr.Len() != 0 {
				t.Fatalf("unexpected output: %v %q %q", err, stdout.String(), stderr.String())
			}
		})
	}
}

func TestGetDepthRequiresAcknowledgment(t *testing.T) {
	for _, tc := range []struct {
		name   string
		pretty bool
		depths []string
	}{
		{"missing JSON acknowledgment", false, nil},
		{"missing pretty acknowledgment", true, nil},
		{"wrong applied depth", false, []string{"1"}},
		{"ambiguous applied depth", true, []string{"0", "1"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if got := r.URL.Query().Get("depth"); got != "0" {
					t.Errorf("expected depth 0, got %q", got)
				}
				for _, depth := range tc.depths {
					w.Header().Add("PMRest-Depth", depth)
				}
				if tc.pretty {
					w.Header().Set("Content-Type", "text/plain; charset=utf-8")
					_, _ = io.WriteString(w, "snapshot \"fixture\"\n@d1 doc\n  @n1 paragraph\n")
					return
				}
				w.Header().Set("Content-Type", "application/json")
				_, _ = io.WriteString(w, `{"snapshot":"fixture","document":{"$ref":"@d1","type":"doc","content":[{"$ref":"@n1","type":"paragraph"}]}}`)
			}))
			defer server.Close()
			host, port, err := net.SplitHostPort(strings.TrimPrefix(server.URL, "http://"))
			if err != nil {
				t.Fatal(err)
			}
			args := []string{"get", "--depth=0", "--host", host, "--port", port}
			if tc.pretty {
				args = append(args, "--pretty")
			}
			var stdout, stderr bytes.Buffer
			err = run(args, &stdout, &stderr)
			if err == nil || !strings.Contains(err.Error(), "server did not confirm requested depth 0") || stdout.Len() != 0 {
				t.Fatalf("expected a depth error and empty stdout, got %v and %q", err, stdout.String())
			}
		})
	}
}

func TestInvalidArgumentsAndConnectionFailure(t *testing.T) {
	for _, args := range [][]string{
		{"unknown"}, {"get", "extra"}, {"get", "--port", "0"},
		{"get", "--base-path", "relative"}, {"get", "--base-path", "/../api"},
		{"get", "schema", "unknown"}, {"get", "schema", "nodes", ""},
		{"get", "schema", "nodes", "paragraph", "extra"},
		{"get", "schema", "marks", "--unknown"},
		{"get", "tools", ""}, {"get", "tools", "text.insert", "extra"},
		{"get", "schema", "--pretty"}, {"get", "--pretty", "operations"}, {"run", "a", "--pretty"},
		{"get", "--slice="}, {"get", "--slice", "@m1"}, {"get", "--slice", "@n0"},
		{"get", "--slice", "@n3", "--snapshot="}, {"get", "schema", "--slice", "@n1"},
		{"get", "--depth="}, {"get", "--depth=-1"}, {"get", "--depth=1.5"},
		{"get", "--depth=9007199254740992"}, {"get", "operations", "--depth=1"},
		{"run"}, {"run", ""}, {"run", "a", "b"}, {"run", "a"},
		{"run", "a", "--snapshot", "s1", "--args", "{broken"},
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

func TestSchemaDiscoveryRequests(t *testing.T) {
	for _, tc := range []struct {
		args []string
		path string
	}{
		{[]string{"schema"}, "/schema"},
		{[]string{"schema", "nodes"}, "/schema/nodes"},
		{[]string{"schema", "nodes", "paragraph"}, "/schema/nodes/paragraph"},
		{[]string{"schema", "marks"}, "/schema/marks"},
		{[]string{"schema", "marks", "link"}, "/schema/marks/link"},
		{[]string{"schema", "marks", "custom/name?#%"}, "/schema/marks/custom%2Fname%3F%23%25"},
		{[]string{"schema", "nodes", "--", "-custom"}, "/schema/nodes/-custom"},
	} {
		t.Run(strings.Join(tc.args, " "), func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if got := r.URL.EscapedPath(); got != "/api/pmrest"+tc.path {
					t.Errorf("unexpected path %s", got)
				}
				_, _ = w.Write([]byte(`{"default":{"value":9007199254740993},"custom":null}`))
			}))
			defer server.Close()
			host, port, err := net.SplitHostPort(strings.TrimPrefix(server.URL, "http://"))
			if err != nil {
				t.Fatal(err)
			}
			// Connection flags work before resources (harness) and after them (CLI).
			for _, flagsFirst := range []bool{true, false} {
				connection := []string{"--host", host, "--port", port, "--base-path", "/api/pmrest/"}
				args := []string{"get"}
				if flagsFirst {
					args = append(args, connection...)
					args = append(args, tc.args...)
				} else {
					// A terminator deliberately prevents parsing subsequent flags.
					if len(tc.args) > 1 && tc.args[len(tc.args)-2] == "--" {
						continue
					}
					args = append(args, tc.args...)
					args = append(args, connection...)
				}
				var stdout, stderr bytes.Buffer
				if err := run(args, &stdout, &stderr); err != nil {
					t.Fatal(err)
				}
				if stderr.Len() != 0 || !strings.Contains(stdout.String(), "9007199254740993") {
					t.Fatalf("unexpected output: %s %s", &stdout, &stderr)
				}
			}
		})
	}
}

func TestDiscoveryHelp(t *testing.T) {
	var stdout, stderr bytes.Buffer
	if err := run([]string{"get", "schema", "nodes", "--help"}, &stdout, &stderr); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(stderr.String(), "nodes|marks") || !strings.Contains(stderr.String(), "base-path") {
		t.Fatalf("missing discovery help: %s", &stderr)
	}
}

func TestRunDocumentOperation(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.EscapedPath() != "/api/pmrest/execute" {
			t.Errorf("unexpected request %s %s", r.Method, r.URL.EscapedPath())
		}
		if r.Header.Get("Content-Type") != "application/json" {
			t.Error("missing JSON content type")
		}
		body, err := io.ReadAll(r.Body)
		if err != nil {
			t.Fatal(err)
		}
		if string(body) != `{"snapshot":"s1","calls":[{"target":"@d1","operation":"custom/name","args":{"text":"Hi","number":9007199254740993}}]}` {
			t.Errorf("unexpected body %s", body)
		}
		_, _ = w.Write([]byte(`{"snapshot":"fixture","document":{"$ref":"@d1","type":"doc"}}`))
	}))
	defer server.Close()
	host, port, err := net.SplitHostPort(strings.TrimPrefix(server.URL, "http://"))
	if err != nil {
		t.Fatal(err)
	}
	var stdout, stderr bytes.Buffer
	err = run([]string{"run", "custom/name", "--snapshot", "s1", "--args", `{"text":"Hi","number":9007199254740993}`, "--host", host, "--port", port, "--base-path", "/api/pmrest/"}, &stdout, &stderr)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(stdout.String(), `"type": "doc"`) || stderr.Len() != 0 {
		t.Fatalf("unexpected output %s %s", &stdout, &stderr)
	}
}

func TestRunBatch(t *testing.T) {
	body := `{"snapshot":"s1","calls":[{"operation":"custom/name","aliases":{"cells":["$first",null]},"args":{"number":9007199254740993,"__proto__":{"safe":true}}},{"operation":"edit","target":"$first"}]}`
	for _, source := range []string{"file", "stdin"} {
		for _, reject := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s/reject=%v", source, reject), func(t *testing.T) {
				requests := 0
				server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					requests++
					if r.Method != http.MethodPost || r.URL.Path != "/api/pmrest/execute" {
						t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
					}
					data, err := io.ReadAll(r.Body)
					if err != nil {
						t.Fatal(err)
					}
					if string(data) != body {
						t.Errorf("batch data changed: %s", data)
					}
					if reject {
						w.WriteHeader(422)
						_, _ = w.Write([]byte(`{"error":"reference_invalidated","callIndex":0,"target":"@d1","operation":"custom/name","ref":"@n2","reason":"target_deleted"}`))
					} else {
						_, _ = w.Write([]byte(`{"snapshot":"s2","document":{"$ref":"@d1","type":"doc"}}`))
					}
				}))
				defer server.Close()
				host, port, _ := net.SplitHostPort(strings.TrimPrefix(server.URL, "http://"))
				path := "-"
				if source == "file" {
					path = filepath.Join(t.TempDir(), "batch.json")
					if err := os.WriteFile(path, []byte(body), 0600); err != nil {
						t.Fatal(err)
					}
				}
				var stdout, stderr bytes.Buffer
				err := runWithInput([]string{"run-batch", "--file", path, "--host", host, "--port", port, "--base-path", "/api/pmrest/"}, strings.NewReader(body), &stdout, &stderr)
				if reject {
					if err == nil || stdout.Len() != 0 {
						t.Fatalf("expected rejection, got %v %s", err, &stdout)
					}
					for _, text := range []string{"reference_invalidated", "callIndex=0", "operation=custom/name", "ref=@n2", "reason=target_deleted"} {
						if !strings.Contains(err.Error(), text) {
							t.Errorf("missing %s in %v", text, err)
						}
					}
				} else if err != nil || !strings.Contains(stdout.String(), `"snapshot": "s2"`) {
					t.Fatalf("unexpected result %v %s", err, &stdout)
				}
				if requests != 1 {
					t.Errorf("expected one request without retries, got %d", requests)
				}
			})
		}
	}
}

func TestInvalidBatchInput(t *testing.T) {
	for _, args := range [][]string{{"run-batch"}, {"run-batch", "extra", "--file", "-"}, {"run-batch", "--file", "/missing/pmrest-batch.json"}} {
		var output bytes.Buffer
		if err := runWithInput(args, strings.NewReader("{}"), &output, &output); err == nil {
			t.Fatalf("accepted %v", args)
		}
	}
	for _, body := range []string{"{broken", strings.Repeat("x", 1024*1024+1)} {
		var output bytes.Buffer
		if err := runWithInput([]string{"run-batch", "--file", "-"}, strings.NewReader(body), &output, &output); err == nil {
			t.Fatal("accepted invalid batch input")
		}
	}
}

func TestRunReceiver(t *testing.T) {
	for _, target := range []string{"@d1", "@n12", "@m3"} {
		for _, reject := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s/reject=%v", target, reject), func(t *testing.T) {
				requests := 0
				server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					requests++
					if r.Method != http.MethodPost || r.URL.Path != "/api/pmrest/execute" {
						t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
					}
					data, err := io.ReadAll(r.Body)
					if err != nil {
						t.Fatal(err)
					}
					expected := fmt.Sprintf(`{"snapshot":"s1","calls":[{"target":%q,"operation":"custom","args":{"number":9007199254740993,"__proto__":{"safe":true}}}]}`, target)
					if string(data) != expected {
						t.Errorf("request changed: %s", data)
					}
					if reject {
						w.WriteHeader(422)
						fmt.Fprintf(w, `{"error":"reference_invalidated","callIndex":0,"target":%q,"operation":"custom","ref":%q,"reason":"target_deleted"}`, target, target)
					} else {
						fmt.Fprint(w, `{"snapshot":"s2","document":{"type":"doc"}}`)
					}
				}))
				defer server.Close()
				host, port, _ := net.SplitHostPort(strings.TrimPrefix(server.URL, "http://"))
				var stdout, stderr bytes.Buffer
				err := run([]string{"run", "custom", "--ref", target, "--snapshot", "s1", "--args", `{"number":9007199254740993,"__proto__":{"safe":true}}`, "--host", host, "--port", port, "--base-path", "/api/pmrest/"}, &stdout, &stderr)
				if reject {
					if err == nil || stdout.Len() != 0 {
						t.Fatalf("expected failure: %v %s", err, &stdout)
					}
					for _, text := range []string{"callIndex=0", "target=" + target, "operation=custom", "ref=" + target, "reason=target_deleted"} {
						if !strings.Contains(err.Error(), text) {
							t.Errorf("missing %s in %v", text, err)
						}
					}
				} else if err != nil || !strings.Contains(stdout.String(), `"snapshot": "s2"`) {
					t.Fatalf("unexpected response: %v %s", err, &stdout)
				}
				if requests != 1 {
					t.Errorf("expected one request, got %d", requests)
				}
			})
		}
	}
}

func TestReceiverDiscovery(t *testing.T) {
	const snapshot = "scope &? /+"
	requests := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		if r.Method != http.MethodGet || r.URL.Path != "/operations/@m3" || r.URL.Query().Get("snapshot") != snapshot {
			t.Errorf("unexpected request %s %s", r.Method, r.URL)
		}
		fmt.Fprint(w, `{"kind":"mark","type":"link","tool":{"operations":[]}}`)
	}))
	defer server.Close()
	host, port, _ := net.SplitHostPort(strings.TrimPrefix(server.URL, "http://"))
	var stdout, stderr bytes.Buffer
	if err := run([]string{"get", "operations", "--ref", "@m3", "--snapshot", snapshot, "--host", host, "--port", port, "--base-path", "/"}, &stdout, &stderr); err != nil {
		t.Fatal(err)
	}
	if requests != 1 || !strings.Contains(stdout.String(), `"type": "link"`) {
		t.Fatalf("unexpected result: %d %s", requests, &stdout)
	}
}

func TestMalformedReceiversNeverFallBackToNamedCalls(t *testing.T) {
	for _, args := range [][]string{
		{"run", "@n0", "remove", "--snapshot", "s1"},
		{"run", "@d2", "remove", "--snapshot", "s1"},
		{"run", "@n1", "--snapshot", "s1"},
		{"run", "@n1", "", "--snapshot", "s1"},
		{"run", "@app", "--snapshot", "s1"},
		{"run", "@n1", "remove"},
		{"get", "operations", "@n1"},
		{"get", "operations", "@n0", "--snapshot", "s1"},
	} {
		var stdout, stderr bytes.Buffer
		if err := run(args, &stdout, &stderr); err == nil {
			t.Fatalf("accepted %v", args)
		}
		if stdout.Len() != 0 {
			t.Fatalf("failure wrote stdout: %s", &stdout)
		}
	}
}

func TestHoistedTypeAndImplicitSnapshot(t *testing.T) {
	requests := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		body, err := io.ReadAll(r.Body)
		if err != nil {
			t.Fatal(err)
		}
		got := string(body)
		for _, fragment := range []string{`"target":"@d1"`, `"operation":"appendChild"`, `"type":"paragraph"`, `9007199254740993`, `"__proto__":{"safe":true}`, `"type":"nested-data"`} {
			if !strings.Contains(got, fragment) {
				t.Errorf("missing %s in %s", fragment, got)
			}
		}
		if strings.Contains(got, `"snapshot"`) {
			t.Error("implicit request supplies no snapshot")
		}
		fmt.Fprint(w, `{"snapshot":"new","document":{"$ref":"@d1","type":"doc"}}`)
	}))
	defer server.Close()
	host, port, _ := net.SplitHostPort(strings.TrimPrefix(server.URL, "http://"))
	connection := []string{"--host", host, "--port", port}
	var stdout, stderr bytes.Buffer
	args := append([]string{"run", "appendChild", "--type", "paragraph", "--args", `{"number":9007199254740993,"__proto__":{"safe":true},"data":{"type":"nested-data"}}`}, connection...)
	if err := run(args, &stdout, &stderr); err != nil {
		t.Fatal(err)
	}
	for _, invalid := range [][]string{
		{"run", "appendChild", "--type", ""},
		{"run", "appendChild", "--type", "paragraph", "--args", `{"type":"paragraph"}`},
		{"run", "appendChild", "--type", "paragraph", "--args", `null`},
		{"run", "appendChild", "--type", "paragraph", "--args", `[1]`},
		{"run", "appendChild", "--ref", ""},
		{"run", "appendChild", "--snapshot", ""},
		{"run", "@d1", "appendChild"},
	} {
		if err := run(append(invalid, connection...), &stdout, &stderr); err == nil {
			t.Fatalf("accepted %v", invalid)
		}
	}
	if requests != 1 {
		t.Fatalf("invalid calls reached server: %d requests", requests)
	}
}

func TestRangeShorthand(t *testing.T) {
	requests := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		data, _ := io.ReadAll(r.Body)
		var envelope struct {
			Calls []struct {
				Args map[string]json.RawMessage `json:"args"`
			} `json:"calls"`
		}
		if err := json.Unmarshal(data, &envelope); err != nil {
			t.Fatal(err)
		}
		args := envelope.Calls[0].Args
		if string(args["range"]) != `{"from":{"ref":"@n2"},"to":{"ref":"@n9"}}` || string(args["number"]) != "9007199254740993" || string(args["type"]) != `"list"` {
			t.Errorf("bad normalized args: %s", data)
		}
		_, _ = w.Write([]byte(`{}`))
	}))
	defer server.Close()
	host, port, _ := net.SplitHostPort(strings.TrimPrefix(server.URL, "http://"))
	connection := []string{"--host", host, "--port", port}
	for _, args := range [][]string{
		{"run", "custom", "--range", "@n2..@n9", "--type", "list", "--args", `{"number":9007199254740993}`},
		{"run", "custom", "--range", ""}, {"run", "custom", "--range", "@m1..@n2"}, {"run", "custom", "--range", "@n1"}, {"run", "custom", "--range", "@n1..@n2..@n3"},
		{"run", "custom", "--range", "@n1..@n2", "--args", `{"range":null}`}, {"run", "custom", "--range", "@n1..@n2", "--args", "[]"},
	} {
		var stdout, stderr bytes.Buffer
		err := run(append(args, connection...), &stdout, &stderr)
		if args[3] == "@n2..@n9" {
			if err != nil {
				t.Fatal(err)
			}
		} else if err == nil {
			t.Errorf("accepted invalid args %v", args)
		}
	}
	if requests != 1 {
		t.Errorf("invalid args reached server: %d requests", requests)
	}
}
