# pmrest CLI

A Go 1.24+ CLI using the standard library. Build with `npm run build:cli` from
repo root; the executable is `bin/pmrest`.

```text
pmrest get [--pretty] [--depth N] [--slice REF [--snapshot ID]]
pmrest get schema [nodes|marks [name]]
pmrest get operations [--ref REF] [--snapshot ID]
pmrest run OPERATION [--ref REF] [--type TYPE] [--range FROM..TO] [--snapshot ID] [--args JSON]
pmrest run-batch --file PATH|-
```

All commands accept `--host localhost --port 3000 --base-path /pmrest`.
Flags can occur before/between/after positional resources; `--` ends flag parsing.
Route prefixes and escaped type names are supported. Requests have a 10-second
HTTP timeout. Errors write to stderr and return exit status 1. By default, the
CLI formats raw response JSON without discarding fields or rounding large numbers.

## Read and discover

```sh
pmrest get
pmrest get --pretty
pmrest get --slice='@n3'
pmrest get --slice='@n3' --pretty --snapshot ID_FROM_GET
pmrest get --depth=1
pmrest get --slice='@n3' --depth=2 --pretty
pmrest get schema
pmrest get schema nodes
pmrest get schema nodes paragraph
pmrest get schema marks link
pmrest get operations
pmrest get operations --ref '@n1'
```

`get --pretty` prints the server's plain-text outline. Use its snapshot ID and
`@` references when targeting nodes or marks in later operations. Use `get` for
the full document attributes.

`--slice` selects a node and its descendants while keeping their document-wide
references. JSON slice responses contain `{ snapshot, node }`. Use `@d1` to
select the whole tree. Supply `--snapshot` when the reference comes from an
earlier read and the document may have changed.

`--depth` counts levels from the document root or the selected slice node.
Depth `0` shows only that node, `1` adds all direct children, and `2` adds
grandchildren. The flag takes a nonnegative safe integer. Omitting it shows
the full tree or subtree. JSON and pretty output both keep the original
snapshot and references. The CLI prints a depth-limited response only when
the server confirms the requested depth.

`get operations` defaults to `@d1` and returns the receiver's actual kind/type,
snapshot, and effective operations. Creation/application inputs live in schema
drilldowns. The host's definitions determine availability; discovery does not
execute handlers or guarantee applicability to the current content.

## Invoke

```sh
pmrest run appendChild --type paragraph --args '{"text":"Hello"}'
pmrest run insertText --ref '@n1' --args '{"edge":"end","text":"!"}'
pmrest run applyMark --ref '@n1' --type strong --args '{"match":{"text":"Hello"}}'
```

The operation is always first. `--ref` selects a document/node/mark receiver and
defaults to `@d1`; the selected definition owns the operation. `--args` defaults
to `{}`. A missing operation fails without searching other definitions.
`get tools`, named-tool execution, and positional `run REF OPERATION` are removed.

`--type` supplies an own top-level `args.type` string. A duplicate field in
`--args`, an empty flag, or a non-object argument with that flag is rejected.
Without the flag, arbitrary JSON arguments remain available for custom schemas.
Nested descriptors/data retain their original type fields. The runner's Zod
schema still validates required inputs and requested creators/applications.

`--range '@n1..@n3'` supplies top-level `args.range` as
`{ "from": { "ref": "@n1" }, "to": { "ref": "@n3" } }`. It requires object
arguments and rejects collisions with an own `range` field. The CLI checks syntax;
the operation checks existence, scope, roles, and endpoint geometry. List
operations require inclusive ordered siblings; planned table merging interprets
endpoints as opposite corners and accepts either order.
Endpoints must be node references below the root. Batches use `args.range`
directly. This flag does not select text matches. Table operations remain planned.

A snapshot may be supplied to editing or operation discovery:

```sh
pmrest run remove --ref '@n12' --snapshot ID_FROM_GET
```

Matching IDs proceed. Omission proceeds on the current document, even after an
external edit; a stale/unknown ID fails with HTTP 409. Explicitly empty IDs are
invalid input. There is no CLI snapshot cache, mandatory initial read, or retry.
Use the returned document/labels when selecting targets for a later request.

## Batches

Save this JSON as `batch.json` on a host with paragraph creation and editing
registered.

```json
{
  "calls": [
    { "operation": "appendChild", "alias": "$p", "args": { "type": "paragraph" } },
    { "target": "$p", "operation": "insertText", "args": { "edge": "end", "text": "Hello" } }
  ]
}
```

```sh
pmrest run-batch --file batch.json
pmrest run-batch --file - < batch.json
```

`pmrest get operations --ref '@n1'` shows the result metadata for operations
available on that receiver. Use `alias` for a primary result or `aliases` to
bind named outputs, such as `{"left":"$left","right":"$right"}` for list-item
`split`. A collection binding has one entry per result, with `null` for any
entry to skip. Names must be unique within the batch. Later calls can use
bound aliases as targets or inside node selectors. Published documents use
fresh `@` labels for subsequent requests.

The envelope optionally includes `snapshot`. A stale-snapshot error prints
the server's current ID. Omission uses the current document. Missing call
targets mean `@d1` and missing arguments mean `{}`. Batch JSON uses
`args.type` directly. A staging failure discards every call in the batch.
Success sends one transaction to the host and prints its actual readback.

All calls use POST `/execute`, including single calls as one-element batches.
Handlers see pluginless staged state and cannot return transaction metadata.
Host filtering/appended transactions run at final dispatch. Errors include a
zero-based `callIndex`, resolved `target`, operation, and reference details when
available. Dispatch/readback failures can happen after publication, so they do
not imply rollback. Batch input is limited to 1 MiB.

Run `go test ./...` and `go vet ./...` in this directory, or use root npm scripts.
Generated Go contracts come from core's Zod schemas; they are not an HTTP client.
See [protocol generation](../../protocol/README.md) and [the harness](../../tests/README.md).
