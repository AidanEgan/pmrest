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
../../bin/pmrest get operations '@n1' --snapshot ID_FROM_GET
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

Discover and run a receiver operation using labels from a document read:

```sh
pmrest get
pmrest get operations '@n1' --snapshot ID_FROM_GET
pmrest run '@n1' insertText --snapshot ID_FROM_GET --args '{"edge":"end","text":"Hello "}'
# Use the returned snapshot and labels for the next command.
pmrest run '@n1' applyMark --snapshot UPDATED_ID --args '{"type":"strong","match":{"text":"Hello","occurrence":1}}'
```

`get operations REF --snapshot ID` sends GET
`/operations/:target?snapshot=ID` and prints the receiver's actual kind/type and
effective operations. Creation/application inputs remain in schema drilldowns.
Discovery requires an explicit snapshot and does not refresh labels automatically.

`run REF OPERATION --snapshot ID --args JSON` sends a one-element receiver batch
to `/execute`. Arguments default to `{}`. Single receiver commands share batch
semantics: handlers see pluginless staged state, metadata is rejected, and the
host receives one combined transaction. Success prints the actual host document,
including plugin filtering or appended changes. Quote `@` references in shell
commands. A token beginning with `@` is reserved for receiver syntax; malformed
references or missing operations never fall through to named tools.

Explicit application-wide named tools remain separate:
`pmrest run NAME --snapshot ID --args JSON` posts to `/tools/:name`. That existing
single-call path sees host plugin state and can supply transaction metadata.
The example registers only receiver definitions; `get tools` is empty there.
The former basic `insertText`/`text.insert` export has been removed.

All calls use the same connection flags, preserve JSON argument values without
local ProseMirror validation, and print HTTP error codes on stderr. There are no
automatic retries or snapshot refreshes. Stale context fails with HTTP 409; read
again and choose labels from the new document.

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
    { "target": "@n1", "operation": "insertText", "args": { "edge": "end", "text": "Hello" } },
    { "target": "@n1", "operation": "insertText", "args": { "edge": "end", "text": "!" } }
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
`target`, `operation`, and reference details when available, on stderr with exit status 1.
Named batches use `{ name, args }` calls and report `toolName` instead. Each batch
uses one call shape; mixed node/mark receiver calls are supported, while mixing
named and receiver shapes is rejected.

With the basic block definitions registered, the same interface supports
`wrap`, `lift`, and `convertTo`. For example, using a paragraph label and the
snapshot from `get`, a batch can wrap it, lift it back out, then convert it:

```json
{
  "snapshot": "ID_FROM_GET",
  "calls": [
    { "target": "@n1", "operation": "wrap", "args": { "type": "blockquote" } },
    { "target": "@n1", "operation": "lift", "args": {} },
    {
      "target": "@n1",
      "operation": "convertTo",
      "args": { "type": "heading", "args": { "attrs": { "level": 2 } } }
    }
  ]
}
```

`wrap`/`lift` can specify `targets: [{ "ref": "@n1" }, { "ref": "@n3" }]` for
explicit contiguous sibling blocks; the first must be the receiver. `wrap` and
`convertTo` pass their nested `args` to the destination's registered creator.
Discover that schema with `get schema nodes TYPE`. Converted block labels and
removed/split wrapper labels cannot be reused later in that batch; surviving
descendants can. See [the structural contracts](../tools-basic/README.md#structural-blocks).

Successful output is the current `{ snapshot, document }` envelope. Host dispatch
and readback failures can occur after publication; read again before retrying.
