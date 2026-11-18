# Shared protocol generation

Zod schemas in `packages/core/src/protocol.ts` are authoritative. Register wire
schemas in `protocolSchemas`; core infers its TypeScript types with `z.infer`.

```text
Zod → zod-to-ts + TypeScript printer → types.generated.ts
    → Quicktype TypeScript input → CLI internal/protocol/types.gen.go
```

Run `npm run generate` after contract changes and commit both artifacts.
`npm run check:generated` regenerates in a temporary directory to detect drift.
The pipeline uses pinned dependencies and `gofmt`; it generates no OpenAPI or
HTTP client. Runtime HTTP handling is handwritten in the vanilla server and Go CLI.

The generator removes impossible strict-object `never` index signatures; Zod
still checks exact envelope keys at runtime. Quicktype cannot distinguish omitted
optional JSON arguments from explicit null, so the generator adapts only
`OperationCall.Args` to `json.RawMessage` with `omitempty` and formats the result.
Shared fixtures test omission, explicit null, primitives, recursive values,
reserved keys, and large numbers. Generated Go types describe structural data;
server Zod, runtime handlers, and ProseMirror enforce validity.

## Current contracts

`ReadDocumentResponse` is `{ snapshot, document }`. Nodes and mark occurrences
carry `$ref` projection metadata. Application attributes (including an attribute
named `$ref`) stay intact. Labels identify occurrences in an observed document,
not durable identities. The CLI formats original response bytes to retain JSON
precision and unknown application attributes.

`GET /document/pretty` serves a UTF-8 plain-text outline with the snapshot and
references from the same document projection. See the [core read format](../packages/core/README.md#reads-and-schema-discovery).

`GET /document?slice=%40n3` returns `ReadSliceResponse`, shaped as
`{ snapshot, node }`. The selected root can carry `@d1` or an `@n` label, and its
descendants and marks keep their document-wide references. The `slice` and
optional `snapshot` query parameters also apply to `/document/pretty`.

Both document routes accept the optional `depth` query parameter. Its value is
a nonnegative safe integer that counts levels below the document or slice root.
At depth `0`, only the read root and its marks are included. Depth-limited reads
use the same response contracts and preserve the original references. Their
successful responses include `PMRest-Depth` with the applied depth as a decimal
integer.

`ExecuteOperationsRequest` is `{ snapshot?, calls: [{ operation, target?, args? }] }`.
Calls are nonempty and use only receiver operations. Omitted target means `@d1`;
absent args mean `{}`. Explicit null or primitives are preserved for custom
handlers. Normalization occurs after parsing, keeping generated input fields
optional. Named envelopes and provisional `CommandEnvelope` no longer exist.

POST `/execute` stages the batch and dispatches once. A single remote command is
a one-element batch. Matching or omitted snapshot IDs proceed; stale IDs fail
before handlers with `stale_snapshot` and the current ID. Execution errors may
include `callIndex`, `target`, `operation`, `ref`, `reason`, and `snapshot`.

`ReadOperationsResponse` describes an existing receiver's effective operations
and current snapshot. GET `/operations` defaults to the root; `/operations/:ref`
selects a receiver. Snapshot query parameters are optional. Type drilldowns
include effective operations and nullable creation/application descriptors.
Unregistered, registered, and schema-mismatch statuses remain distinct.

Node/mark/point selectors, inclusive `SiblingRangeSelector` endpoints, and
text-match selectors are shared wire contracts. Sibling ranges resolve against
the staged document and do not use numeric label order.
Point edges are semantic; text matches default to the first occurrence and may
select an explicit positive occurrence. Generated Go types do not resolve labels,
match text, or reproduce runtime refinements.

Schema discovery describes overview, ordered node/mark names, and individual
types. Attribute defaults have explicit `kind` and `value` fields, distinguishing
no default from JSON null and unrepresentable runtime values. Discovery reports
unrepresentable handler inputs as null without disabling execution. Inputs with
callbacks/defaults/lazy schemas are not evaluated merely to export descriptions.

## Fixtures and limits

Shared fixtures cover labeled documents, schema discovery, operation discovery,
operation execution, selectors, and custom invocation values. Zod validates
original objects without adopting record clones where reserved keys matter.

Keep JSON-only wire data; local operation inputs may be non-JSON. Avoid wire
transforms/defaults that obscure input optionality. Do not use generated data
shapes as a replacement for handler validation or application checks. The CLI
must accept operation names unknown at compile time.
