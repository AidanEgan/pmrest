# pmrest CLI

A Go command that reads documents and discovers schema types from an application-hosted core.

```sh
go build -o ../../bin/pmrest ./cmd/pmrest
../../bin/pmrest get --host localhost --port 3000 --base-path /pmrest
../../bin/pmrest get schema
../../bin/pmrest get schema nodes
../../bin/pmrest get schema nodes paragraph
../../bin/pmrest get schema marks
../../bin/pmrest get schema marks link
../../bin/pmrest get tools
../../bin/pmrest get tools text.insert
```

The URL is `http://localhost:3000/pmrest/document`. All flags have the defaults
shown; a custom prefix such as `/api/pmrest` is supported. This version uses HTTP.
The CLI formats raw JSON without decoding it into fixed node types, preserving
unknown attributes and large numeric literals. Errors go to stderr and exit 1.
The request timeout is ten seconds. `get --help` lists options.

`get` and successful `run` responses print `{ snapshot, document }`. Each node
has an `@n...` `$ref` (the document root uses `@d1`) and each mark occurrence has an `@m...` `$ref`, directly in
the pretty-printed document JSON. Labels are always present, with no raw mode.
An unchanged document keeps its snapshot scope; edits observed by the next read
create a new scope. Use the snapshot and label together when interpreting output;
labels are not stable identities across edits. Tools accept selectors from the
snapshot supplied with the command.

`get schema` returns a small overview; `nodes` and `marks` list names in schema
order. Supplying a name returns that type's attributes, constraints, and behavior.
Discovery uses `/schema`, `/schema/nodes[/name]`, and `/schema/marks[/name]` under
the chosen prefix. Connection flags can appear before, between, or after resource
names, and repeated flags use the last value. Missing types fail with HTTP 404.
The CLI does not load an executable schema or validate document edits locally.

`get tools` lists registered tool names and any descriptions. `get tools NAME`
prints that tool's details, including its informational JSON Schema `inputSchema`
with argument names, types, required fields, and available descriptions. Custom
Zod validation remains on the host; unrepresentable input schemas are null.
These commands use GET `/tools` and `/tools/:name` under the configured prefix.

Run a registered tool using JSON arguments (default `{}`):

```sh
../../bin/pmrest get
# Copy the snapshot ID from this read, and select a node label from its document.
../../bin/pmrest run text.insert --snapshot ID_FROM_GET --args '{"at":{"ref":"@n1","edge":"start"},"text":"Hello "}'
../../bin/pmrest get
```

`run` requires `--snapshot` and posts `{ "snapshot": "...", "args": ... }` to
`/tools/:name`, then prints the document read back
from the host after dispatch. It uses the same connection flags as `get`, makes
no assumptions about custom tool argument shapes, and preserves JSON numbers in
the outgoing request. HTTP failures include the server's error code on stderr.
There are no automatic retries or automatic snapshot refreshes. An obsolete
snapshot returns HTTP 409; read again and choose labels from the new document.
`text.insert` takes a node edge (`before`, `after`, `start`, or `end`) instead of
an absolute position. Automatic context storage remains future work.

Use Go 1.24+. There are no external Go dependencies. The module path is local
until a repository publication path is chosen. Generated protocol code comes from
core-owned Zod schemas via TypeScript declarations and Quicktype; it is not an
HTTP client. The GET implementation uses the standard library.

```sh
go test ./...
go vet ./...
```

From the repository root, `npm run test:integration` uses Vitest to build a
temporary executable and run it against the Node server. `npm run check` also
checks generation, TypeScript, and Go tests. See [the harness guide](../../tests/README.md).

## Batch execution

Read a document, then create `batch.json` using that snapshot and its labels:

```json
{
  "snapshot": "ID_FROM_GET",
  "calls": [
    { "name": "text.insert", "args": { "at": { "ref": "@n1", "edge": "end" }, "text": "Hello" } },
    { "name": "text.insert", "args": { "at": { "ref": "@n1", "edge": "end" }, "text": "!" } }
  ]
}
```

```sh
pmrest run-batch --file batch.json
cat batch.json | pmrest run-batch --file -
```

These are alternative ways to submit the same batch; use the returned snapshot
and labels when preparing the next request. Connection flags work as with `run`.
The CLI sends one POST to `/execute` without rewriting the file or fetching a new
snapshot. Input is limited to 1 MiB. Server validation remains authoritative.

All calls use the original labels, tracked through preceding edits. A staging
failure leaves the host document unchanged. Errors include zero-based `callIndex`,
`toolName`, and reference details when available, on stderr with exit status 1.
Successful output is the current `{ snapshot, document }` envelope. Host dispatch
and readback failures can occur after publication; read again before retrying.
