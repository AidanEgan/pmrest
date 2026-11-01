# Shared protocol generation

The source of truth is Zod in `packages/core/src/protocol.ts`. Register each
wire schema in `protocolSchemas`. The runner infers its TypeScript types directly
with `z.infer`; no second hand-maintained TypeScript definition is required.

```text
Zod schemas
  -> zod-to-ts + TypeScript printer
  -> protocol/types.generated.ts (plain interfaces/type aliases)
  -> Quicktype's TypeScript input
  -> packages/cli/internal/protocol/types.gen.go
```

There is no OpenAPI generation or generated HTTP client. The vanilla server and
Go CLI implement document and schema discovery GET routes using standard HTTP
libraries.

Run `npm run generate` after schema changes. Commit both generated artifacts.
Run `npm run check:generated` to regenerate in a temporary directory and detect
drift without overwriting files; this works before the repository's first commit.
Generation uses the lockfile-pinned npm dependencies and requires Go's `gofmt`.
TypeScript 5.9.3 is pinned because the declaration generator requires the
TypeScript 5/6 compiler API, which differs from the original TypeScript 7 setup.

The generator removes the converter's impossible `never` index signatures for
strict objects: ordinary TypeScript interfaces cannot express exact-key checking
that way. Zod remains strict at runtime. Quicktype receives TypeScript source,
not an OpenAPI document. It emits JSON codecs as well as types so recursive JSON
unions serialize correctly; these codecs have no network dependencies.

The initial `CommandEnvelope` is a provisional scaffold with a command name,
optional target reference, and JSON-valued arguments. It does not implement
commands, select HTTP paths, or freeze command-specific argument schemas.
`fixtures/command.json` is shared by the Zod and Go serialization checks.

## Limits to preserve

- Use JSON-compatible wire data. Unsupported conversions should fail, not widen
  silently. Avoid transforms/coercion/defaults in wire contracts until input and
  output behavior is explicitly specified.
- Generated Go types describe data shapes; they do not reproduce Zod refinements
  or ProseMirror schema checks. The server still validates commands and documents.
- Quicktype labels its TypeScript input experimental. Keep generation pinned and
  verify optionality, nulls, recursion, and command unions as the contract grows.
- Custom commands travel through the generic envelope and remain validated by
  their server-side handlers. A CLI must not reject an unfamiliar command name
  merely because it wasn't compiled into the binary.

References: [zod-to-ts](https://github.com/sachinraja/zod-to-ts),
[Zod inference](https://zod.dev/basics), and
[Quicktype TypeScript input](https://github.com/glideapps/quicktype#generating-code-from-typescript-experimental).

`ReadDocumentResponse` is `{ snapshot, document }`, with recursive labeled node
and mark JSON. The canonical ProseMirror fields are validated, with arbitrary
JSON attributes preserved. The CLI formats raw response bytes to avoid loss of
unknown fields or numeric precision; generated definitions remain available for
future typed clients. The server reads through core's Zod-checked JSON output.

`fixtures/labeled-document.json` is shared by Zod and Go round-trip checks and
contains text, attributes, multiple marks, and a marked inline atom. `$ref` is
projection metadata on nodes and marks; an attribute named `$ref` is ordinary
application data. Snapshot identifiers are opaque, not persisted revisions.
Core validates the projection without adopting Zod's record clone, which strips
reserved JSON keys. Consumers requiring exact JSON should likewise retain the
original validated response. Labels and snapshot scope are the default contract
for both document GET and successful execution responses.

Schema discovery adds overview, node/mark name lists, and individual node/mark
descriptor response types. `fixtures/schema-discovery.json` is shared by Zod and
Go round-trip tests. Optional expressions distinguish omitted settings from empty
strings. Attribute defaults use an explicit `kind` and always include `value`:
`none` and `unrepresentable` carry null, while `json` carries a JSON value. This
avoids Quicktype's inability to preserve both an omitted JSON-valued field and an
explicit null in the same union. The kind retains the semantic distinction.

`ListToolsResponse` carries ordered tool summaries with optional descriptions.
`ReadToolResponse` adds a required, nullable `inputSchema` JSON Schema object.
The shared `fixtures/tool-discovery.json` checks missing descriptions and null
schemas through both Zod and generated Go codecs. This describes tool arguments;
it does not introduce OpenAPI.

`ExecuteToolRequest` is a strict `{ snapshot: string, args: JSON }` envelope for POST `/tools/:name`.
The name is encoded in the route; arguments are parsed by the registered tool's
runtime schema. Success reuses the current document JSON response. The earlier
`CommandEnvelope` remains provisional and is not used by this route. Execution
request serialization is covered by the shared tool-discovery fixture.

`NodeSelector`, `MarkSelector`, and `PointSelector` are generated from shared Zod
schemas. Node/mark selectors carry a `ref`; point selectors also carry a semantic
`edge`. Zod enforces label syntax and the server resolves existence/applicability
against the supplied snapshot. Generated Go types do not replace these checks.

`ExecuteToolsRequest` describes POST `/execute`: a nonempty `calls` array of
`{ name, args }` and a required `snapshot`. `ExecutionError` carries the `error`
code and optional `callIndex`, `toolName`, `ref`, and `reason`. The shared tool
fixture covers both types, including preservation of zero as a failing call index.
Generated Go types remain structural; runtime Zod and tool schemas enforce validity.

`TextMatchSelector` describes exact text selection with optional positive
`occurrence` (runtime default 1), immediate `before`/`after` context, and no
positions. Full and minimal selectors round-trip through the shared tool fixture
in Zod and Go. The Go shape does not implement matching or replace runtime
validation. Receiver operations use `/execute` batches in T6.

T5 adds `tool` to `ReadNodeTypeResponse`/`ReadMarkTypeResponse`, including effective
operations and nullable creation/application descriptors. Handler input schemas
are required nullable JSON objects, so disabled lifecycles (null) differ from
enabled but unrepresentable handlers (`{ inputSchema: null }`). Status distinguishes
registered, unregistered, and schema mismatch. `ReadOperationsResponse` describes
an existing snapshot-scoped receiver and its effective operations; lifecycle
inputs remain type-level. `fixtures/operation-discovery.json` and the expanded
schema fixture exercise optional descriptions, empty registries, unsupported
inputs, lifecycle descriptors, and reserved JSON keys through Zod and generated
Go codecs. Preserve validated originals when reserved keys matter, as Zod's
record clone drops those keys. Receiver route/CLI adapters are implemented in T6.

Discovery conservatively returns null input schemas when a definition contains
Zod defaults, prefaults, fallbacks (`catch`), or lazy schemas, including literal
defaults and lazy-based `z.json()` helpers. Inspecting those values through Zod's
exporter can invoke callbacks. This does not disable the handler or change its
execution schema, and applies equally to named and receiver tools.

T6 adds `ExecuteOperationsRequest`: `{ snapshot, calls: [{ target, operation, args }] }`
with a nonempty array. It and the existing named `ExecuteToolsRequest` share POST
`/execute` but remain strictly distinct envelope shapes; mixing node/mark receiver
calls works, while mixing named and receiver forms is invalid. A remote single
receiver call is a one-element batch. `fixtures/operation-execution.json` verifies
node/mark calls, reserved argument keys, and indexed receiver errors through Zod
and generated Go codecs. The CLI forwards raw argument JSON to preserve numbers
without decoding through Go floating-point protocol unions. Receiver discovery
uses GET `/operations/:target?snapshot=ID` and `ReadOperationsResponse`.
