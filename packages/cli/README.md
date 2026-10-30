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
has an `@n...` `$ref` and each mark occurrence has an `@m...` `$ref`, directly in
the pretty-printed document JSON. Labels are always present, with no raw mode.
An unchanged document keeps its snapshot scope; edits observed by the next read
create a new scope. Use the snapshot and label together when interpreting output;
labels are not stable identities across edits and are not yet tool arguments.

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
../../bin/pmrest run text.insert --args '{"position":1,"text":"Hello "}'
../../bin/pmrest get
```

`run` posts `{ "args": ... }` to `/tools/:name` and prints the document read back
from the host after dispatch. It uses the same connection flags as `get`, makes
no assumptions about custom tool argument shapes, and preserves JSON numbers in
the outgoing request. HTTP failures include the server's error code on stderr.
There are no automatic retries. Position arguments are the current document's
ProseMirror coordinates; label-based targeting and remote batches are not implemented.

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
