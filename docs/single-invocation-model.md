# Single invocation model

Status: **planned; no runtime implementation in this change**. Complete this
refactor before [list/table milestones L1-L3 and TB1-TB3](list-and-table-tools.md).
Snapshots become an optional precondition: a matching ID proceeds, an omitted ID
proceeds, and an incorrect ID fails. The existing implementation is described
separately from this agreed replacement behavior.

## Agreed direction

Expose one receiver-based execution model. A command names an operation and may
identify a node/mark receiver; the default receiver is the document root `@d1`.
Document operations use the actual top-node type's registered definition. Core
installs no document operations or other editing behavior automatically.

Remove the separate application-wide named-tool registry and execution path.
Consumers define document-wide behavior as operations on their document
definition. There is no global-operation fallback when a receiver operation is
missing or disabled. Node/mark inheritance, overrides, and removals remain
authoritative. The repository currently ships no basic named tools; named tool
examples/fixtures exercise the older API.

The CLI invocation becomes:

```text
pmrest run OPERATION [--ref REF] [--type TYPE] [--snapshot ID] [--args JSON]
pmrest run-batch --file PATH|-
```

Keep `run` as the generic execution entry point in this increment. Remove the
old positional `run REF OPERATION` form and the alternate `run NAME` named-tool
lookup. An operation name is always looked up on the selected receiver. Dropping
the `run` prefix or adding verb aliases is separate syntax work.

`get` remains the read/discovery command. Connection flags and route prefixes
remain supported. Examples after the refactor:

```sh
# Default receiver: the document root.
pmrest run appendChild --type paragraph --args '{"text":"Hello"}'

# Explicit existing receiver.
pmrest run setAttrs --ref '@n12' --args '{"note":"Reviewed"}'

# An explicitly selected mark type, with the existing matching arguments.
pmrest run applyMark --ref '@n12' --type bold --args '{"match":{"text":"Hello"}}'

# An optional explicit snapshot binds the call to that published read.
pmrest run remove --ref '@n12' --snapshot SNAPSHOT_FROM_GET
```

These are proposed syntax examples, not commands implemented by this planning
change. Actual operation availability and attribute names still depend on the
host's registered definitions and schema.

## One call contract

Retain the receiver wire fields `operation`, `target`, and `args`. `--ref` maps to
`target`; do not introduce a second synonymous `ref` field in the same envelope.
Allow omission of `target` and `args`, then normalize them to `@d1` and `{}`.
An explicitly invalid/null/empty target must fail rather than defaulting.

Local APIs retain unknown/non-JSON operation inputs where supported; the network
contract remains JSON-only. Preserve explicit `null` or primitive `args` for
custom schemas. Default only an absent argument, rather than rewriting supplied
values according to truthiness.

HTTP single calls remain one-element batches at POST `<basePath>/execute`:

```json
{
  "calls": [
    {
      "operation": "appendChild",
      "args": { "type": "paragraph", "text": "Hello" }
    }
  ]
}
```

The envelope's `snapshot` becomes optional. Each batch contains only this one
call shape; a target omitted on any call independently means `@d1`. Resolve one
snapshot at the start, keep the original labels throughout staging, advance the
existing tracker after every call, and publish once. New nodes require readback.

Keep `createOperationTransaction`, `dispatchOperation`, and `dispatchOperations`
as the surviving local execution APIs, accepting optional execution options.
Normalize defaults in core so CLI, direct HTTP, and local calls agree. Do not
rename surviving APIs solely to shorten their names during this refactor.

## Hoisted `--type`

Add a generic `--type NAME` execution flag. It supplies the top-level handler
argument `args.type`; the wire contract and handler input schemas continue to
use that existing field. It does not change which receiver owns the operation.
The operation decides whether the requested type is a node, mark, or some custom
input. The CLI does not install a registry of node-specific commands or fetch
discovery just to build this argument.

- For operations such as `appendChild`, `insertBefore`, `wrap`, `convertTo`, and
  `applyMark`, a destination type remains required by the operation's schema.
  Document `--type` as the ordinary CLI way to supply it. An invocation with no
  required type fails validation in the runner.
- API/batch clients still put the value in `args.type`. Raw `--args` can also
  express that field; this keeps custom input schemas possible. Requiredness is
  operation-specific, not a global rule that all commands need a type.
- If `--type` and an own top-level `type` key in `--args` are both supplied,
  reject the duplicate source, even if the values match. Do not silently overwrite.
- `--type` requires an object argument and a nonempty type name. Without that
  flag, preserve other valid argument shapes for custom operations.
- Nested descriptors retain their own `type` keys. Hoisting affects the selected
  invocation's argument only; it does not recursively rewrite child descriptors,
  attribute maps, or arbitrary data fields named `type`.
- In Go, preserve JSON values using raw messages or equivalent lossless handling.
  Do not decode values through floating-point maps: large integers, reserved
  keys such as `__proto__`, and nested custom data must survive unchanged.

The receiver's operation permits insertion/application at a location and the
requested type's creator/application handler controls construction. Supplying
`--type` must not bypass either check or turn a missing operation into a generic
global command.

## Snapshot semantics

### Existing implementation

Each core instance stores one observed document, snapshot ID, and reference
table. `read()` publishes that snapshot; equal document reads retain the ID, and
a changed document read replaces it. HTTP editing success also performs readback
and returns the actual host document's snapshot.

Every execution and receiver-discovery request currently requires an explicit
snapshot. It must match the stored ID and the current host document must still
equal the stored document. There is no snapshot history, per-client identity,
CLI cache, or durable revision store. Different clients of one runner share the
same observed snapshot.

### Agreed replacement: optional precondition

Make snapshot optional for execution, batches, and receiver operation discovery.
The server publishes its current snapshot ID with document/operation responses.
The client's choice is simply whether to echo an ID back:

| Client snapshot                                  | Snapshot check                                                       |
| ------------------------------------------------ | -------------------------------------------------------------------- |
| Supplied and matches the current server snapshot | Proceed.                                                             |
| Omitted                                          | Proceed against the current document.                                |
| Supplied and does not match                      | Fail before handlers or dispatch, using `stale_snapshot` (HTTP 409). |

Normal argument/schema/reference validation still applies after a successful
snapshot check. An explicitly empty/null/invalid snapshot is an input error, not
omission. There is no per-client snapshot scope, session identity, or CLI cache
to introduce as part of this work.

At the request boundary, capture the current host state and ensure its document
has a snapshot ID and reference table. Reuse the ID when the document is unchanged;
assign a new ID/index if it has changed, even if no intervening GET occurred.
Then compare the client's ID only when supplied and resolve references against
that captured document. This applies in core as well as through HTTP.

In particular, an external host edit since the last GET must not make a request
without a snapshot fail a snapshot comparison. An explicit previous ID fails;
omission proceeds with the new current document. A first request can proceed
without a prior read: initialize the current snapshot before applying the same
rule. An unknown reference still fails ordinary reference resolution.

Resolve this precondition once per batch. Do not change the baseline halfway
through staging or relabel intermediate documents. All calls use the starting
reference table advanced through the existing tracker; publish once on success.

Successful dispatch refreshes the snapshot from the actual host state after its
callback returns. Document reads and execution readback return `{ snapshot,
document }`; operation discovery also returns its snapshot. Snapshot mismatch
responses report the current ID alongside the error. Filtered/no-op edits retain
the ID, and appended host changes appear in readback. Transaction construction
alone does not mutate the document. Dispatcher/readback failures retain explicit
error handling because host effects cannot be undone after publication.

Example: A reads `s1`; the document changes; B reads `s2`. A's command with `s1`
fails. A's command with no ID proceeds on the current document. Other clients do
not create a separate defaulting rule or client-specific memory.

Do not add `snapshot_required`, a mandatory initial GET, client sessions, or an
automatic fetch/retry flow to replace the removed requirement. Durable revisions,
rebasing, and snapshot history remain separate work.

## Remove the parallel named-tool system

Remove the `tools` registration option and named-only public APIs/types such as
`defineTool`, `ToolDefinition`, `ToolCall`, `createTransaction(name, ...)`,
`dispatchTool(s)`, and `listTools`/`readTool`. Reject the removed registration
option at runtime rather than silently ignoring supplied tools in JavaScript.
Keep shared operation context/result, validation, error, and handler-description
utilities that node/mark definitions use; avoid unrelated cosmetic renaming.

Remove GET/POST `/tools` and `/tools/:name`, the CLI `get tools` resource, named
batch envelopes, named-tool protocol entities/fixtures, and obsolete generator
entries. Removed routes return 404 and named envelopes fail input validation.
There is no compatibility alias that can reach an unrestricted global handler.
Audit the unused provisional `CommandEnvelope` while removing superseded shapes.

Migrate repository examples and test-only tools onto document/node/mark
definitions. Preserve their meaningful coverage: custom argument schemas,
reserved JSON keys, tracking steps/effects, transaction validation, errors,
plugin behavior, and dispatch failures. Do not delete reference-tracking coverage
merely because its old fixture was a named tool. Application-wide behavior in
consumer examples becomes an explicitly registered document operation.

Remote single calls keep existing one-element batch semantics: pluginless staged
handlers and one host dispatch. Local single-operation/transaction-building APIs
retain their documented host-state and metadata behavior. Migrate old named-path
plugin tests to the appropriate surviving local or remote contract; do not
silently preserve a second remote single-call execution model.

## Discovery, documentation, and future list/table work

Use `pmrest get operations [--ref REF] [--snapshot ID]`; omission of ref targets
the document. Operation descriptors remain type-directed and reflect inheritance,
overrides, removals, and custom input schemas. Existing schema resources continue
to describe all node/mark types and creation/application inputs.

Root-only calls do not invent an installed document definition. A custom top-node
type resolves through `@d1` normally; an unavailable document operation fails
with that resolved target instead of searching another receiver or registry.

The list/table plan must adopt the new invocation contract before L1 starts.
Multi-node wrapping should compose an operation onto the document or an explicit
container, with selected nodes as inputs; it should not require the first
paragraph to own the command or require installing operations on every paragraph
type. Requested destination creators and custom list behavior remain in control.
This refactor supplies no list/table commands and no general new type-level
operation registry.

Mark current implementation docs as describing the old model until their
replacement lands. Then update root/core/server/CLI/basic-package READMEs,
architecture, labeling/reference plans, protocol generation/fixtures, harness
examples, and roadmap together. Historical T1-T8 completion notes remain history,
with links to the replacement invocation/snapshot contract where relevant.

## Implementation milestones

All milestones start **not implemented**. Each must leave a checked repository;
update callers/examples affected by that step immediately, not only in SI4.

| ID  | Deliverable                                     | Acceptance checks                                                                                                                                                                                                                                                               |
| --- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SI1 | Core invocation defaults and optional snapshots | Root/args normalization; matching or omitted IDs proceed and incorrect IDs fail; first use without GET; external host edits; no-ops/plugins; direct sequential dispatch; two-client checks; one baseline per batch. Transport fields are optional, with defaults after parsing. |
| SI2 | One end-to-end receiver dispatch path           | Command-first `run OPERATION --ref`; document default; only `/execute`; named APIs/routes/discovery/configuration removed; generated TS/Go contracts and migrated fixtures pass; no legacy fallback.                                                                            |
| SI3 | Hoisted `--type`                                | Flags normalize to existing handler input; required destination values validated; duplicate sources/primitive arguments/empty names handled; custom creators and mark applications remain authoritative; raw JSON numbers and reserved/nested keys preserved.                   |
| SI4 | Documentation and integration acceptance        | Current examples and discovery use the new model; default/explicit refs and snapshots, custom top nodes, batches, prefixes, errors, and consumer document operations pass real CLI tests. List/table plan updated to depend on the completed refactor.                          |

Use the existing Vitest/test-builder/server/Go-CLI harness. Test both ESM and
CommonJS hosts. Explicitly cover missing versus null/empty fields, stale/unknown
snapshots, omitted target on mixed node/mark batches, unavailable root operations,
no hidden named fallback, partial batch rollback, actual host readback, and
successive commands without an explicit snapshot. Include an external host edit
without an intervening GET: omission proceeds, while the previous explicit ID
fails. A second client's read must not alter those rules.

The existing Zod -> TypeScript -> Quicktype -> Go pipeline remains authoritative.
Keep transport schemas optional rather than applying Zod defaults that make
generated output types incorrectly require omitted inputs. Apply normalization
after input parsing and keep a required resolved receiver internally.

For each code milestone pass `npm run check`, `npm run vet:go`, and `npm run build`.
For this documentation-only change run formatting, local link/contract review,
and `git diff --check`; no runtime tests are needed.
