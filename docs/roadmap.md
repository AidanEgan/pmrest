# Implementation milestones

The scaffold, document read, schema discovery, and local tool execution are
implemented, along with single-tool and batch HTTP/CLI dispatch. Draft lifecycle milestones below remain future
work, not implemented functionality or a stable public API.

## Planned next: single invocation model

See the [single invocation model plan](single-invocation-model.md). SI1-SI4
precede list/table implementation: normalize an omitted receiver to `@d1`, make
snapshots optional, remove the named-tool execution path, use command-first
`run OPERATION --ref`, hoist `--type`, and update contracts/docs/tests. All are
planned, not implemented. Snapshot semantics are an optional precondition:
matching ID proceeds, no ID proceeds on the current document, and an incorrect
ID fails. No per-client context or mandatory initial GET is introduced.

## Planned after the invocation refactor: list and table tools

See the [list and table plan](list-and-table-tools.md). L1-L3 cover the standard
ProseMirror container/item list model, semantic list operations, splitting, and
optional task bindings. TB1-TB3 cover table/row/cell/header definitions, geometric
validation, row/column editing, and merged cells. All six milestones are planned,
not implemented. Consumers can omit these supplied families and register custom
schema-specific tools, including ProseKit's single-node list model.
L1 starts after SI1-SI4 are complete.

## Current work: node and mark tools — T1-T8 complete

See the [node and mark tools plan](tool-extensions.md) for the next structural
change and basic tool expansion. Existing named-tool APIs below describe the
current named-tool implementation; receiver-based APIs are now available locally.
Type drilldowns now include effective operations and creation/application inputs;
`readOperations(target, { snapshot })` discovers existing receivers locally.
Receiver HTTP/CLI discovery and execution are implemented in T6. The example
uses receiver definitions, and the shipped named `text.insert` alias is removed;
old named-tool sections below record earlier milestones and remain supported for
explicit application registrations. T7 adds the full initial common factory
collection. T8 adds blockquote creation, reference-directed `wrap`/`lift`, and
lossless `convertTo` through the destination's registered creator.

- Register node/mark definitions with inherited, overridden, added, or removed
  operations and dispatch through the referenced receiver's schema type.
- Introduce `@d1`, relative creation/removal, type-owned creation/application
  behavior, and exact text matching with first/Nth occurrence selection.
- Extend discovery, staged execution, HTTP/Go contracts, CLI input, and harness
  checks while retaining snapshot and reference continuity guarantees.
- Expand opt-in basic definitions for common text, block, atom, and mark types;
  support structural wrapping/conversion. Dedicated list/table work follows.

The [implementation milestones](tool-extensions.md#implementation-milestones)
have explicit scope, affected components, dependencies, and completion checks.
**T1-T8 are complete.** T1 adds typed definition helpers,
inheritance, immutable effective registries, schema bindings, and explicit
`nodeTools`/`markTools` core registration. T2 adds local receiver transactions,
single/batch dispatch, indexed errors, and `@d1`, with regenerated TS/Go contracts
and existing server/CLI flows migrated to the new label namespace.
T3 adds `genericNode`, document/text/paragraph factories, exact relative insertion
and removal, validated attribute patches, edge text insertion, and registered
creation for nested descriptors/text shorthand. Custom creators receive the
immediate parent node and nullable insertion position for detached children.

| Milestone | Outcome                                                            |
| --------- | ------------------------------------------------------------------ |
| T1        | Register inherited node/mark definitions, overrides, and removals  |
| T2        | Execute receiver operations locally with `@d1` and atomic batches  |
| T3        | Provide generic node operations and type-owned relative creation   |
| T4        | Match text and apply/update/remove marks through their definitions |
| T5        | Discover effective operations and creation/application arguments   |
| T6        | Run the new model through HTTP/CLI and migrate the example         |
| T7        | Ship common node/mark factories with custom-schema coverage        |
| T8        | Add blockquote wrapping/lifting and explicit block conversion      |

Implement T1-T8 in order. T6 is the first end-to-end receiver-command milestone;
earlier milestones keep existing named-tool CLI flows working. Dedicated list
and table milestones follow T8 after their schema-specific scope is defined.

## Document read — implemented

- Network-free core `read()` using a fresh EditorState getter.
- Vanilla Node server with configurable host, port, and route prefix.
- Go `get` command preserving the original JSON data.
- Headless example, core/server/CLI tests, and actual binary end-to-end checks.
- Read response added to the existing Zod -> TypeScript -> Quicktype -> Go pipeline.
- Vitest harness with ProseMirror test-builder fixtures, per-test servers,
  captured CLI results, temporary Go builds, and Go-aware watch reruns.

Single-call and batch label-based targeting are implemented. Durable draft state
and browser bridges remain unimplemented.

## Document labeling, stage 1 — implemented

See the [document labeling plan](document-labeling.md) for the default response
contract, label allocation, snapshot scope, visualization, and acceptance checks.

- Make `core.read()`, document GET, and successful tool execution responses return
  `{ snapshot, document }`, with `$ref` embedded in each node and mark occurrence.
- Make labeled output the default for `pmrest get`, with no labeling opt-in or
  raw CLI mode. Preserve original JSON content; labels remain output metadata.
- Use deterministic occurrence labels scoped to an observed document snapshot,
  with an internal path index and pretty-printed JSON visualization.
- Update Zod/TS/Go contracts, examples, and harness assertions together.

`text.insert` now uses labels and semantic edges under stage 2 increment 1.

## Current milestone: reference-based editing, stage 2 — implemented

See the [reference-based editing plan](reference-targeting.md) for selectors,
snapshot checks, continuity rules, staged execution, and acceptance checks.

- Require the snapshot associated with submitted labels for single and batch calls.
- Add node/mark selectors and semantic edges so CLI users need no absolute positions.
- Track the original references through staged edits without relabeling between
  calls; invalidate deleted or ambiguous targets instead of silently retargeting.
- Discard staged edits and tracking on failure; dispatch once on success and return
  the actual host document's labeled snapshot.
- Extend tool discovery, Zod/TS/Go contracts, server/CLI submission, and harness tests.

Increment 1 is implemented: core retains the snapshot index, validates execution
context, and provides node/mark/point resolvers. `text.insert` accepts a selector;
the existing single-call HTTP/CLI path forwards explicit snapshot context.
Increment 2 tracks surviving occurrences and invalidations through each step,
with explicit continuity effects for intentional replacements. Increment 3 exposes
POST `/execute` and `run-batch --file PATH|-`, with explicit snapshots, indexed
errors, and actual CLI/server integration coverage.

Durable identities across requests and aliases for newly created batch content
remain deferred.

## Local tools — implemented

- Core `defineTool` helper, typed Zod arguments, and explicit immutable registration.
- `createTransaction` returns a schema-checked transaction based on the current document;
  the host applies it and handles plugin filtering/publication.
- Optional `dispatchTransaction` callback and `dispatchTool` convenience method
  for forwarding validated transactions to the host.
- `dispatchTools` stages sequential calls without plugins and dispatches once on
  success, reporting the failing index/cause without publishing partial edits.
  Metadata merging and tools depending on plugin state are unsupported in batches.
- Optional `@pmrest/tools-basic/nodes` definitions with `insertText` (`text.insert`).
- Core tests for execution, marks, argument validation, duplicate/unknown tools,
  custom tools with multiple steps, and unrelated transaction rejection.

Drafts and durable atomic publication remain future work.

## Tool discovery — implemented

- Core `listTools()` summaries and `readTool(name)` detail, with optional tool
  descriptions and input-side JSON Schema exported from Zod.
- GET `<basePath>/tools` and `/tools/:name`, exposed through Go `get tools [name]`.
- Unrepresentable inputs are reported as null without hiding the tool; JSON
  Schema descriptions do not reproduce custom runtime checks.
- Shared TS/Go protocol fixtures and CLI harness coverage. Discovery executes no
  tool handlers.

## Basic remote tool execution — implemented

- Go `run NAME --snapshot ID --args JSON` sends POST `/tools/:name` with a strict `{ snapshot, args }`
  envelope. The server invokes core dispatch and returns current document JSON.
- The example and harness configure a host callback that applies transactions.
- CLI tests insert text and read the changed document, including custom prefixes
  and rejected calls. Shared protocol checks cover the execution request.
- `text.insert` uses reference selectors and rejects stale snapshots. Durable revisions, retry
  deduplication, durable persistence, and authorization remain future work.

## Schema discovery — implemented

See [schema discovery](schema-discovery.md) for contracts, semantics,
implementation order, and acceptance checks.

- Core operations for a schema overview, ordered node/mark type lists, and one
  node/mark type descriptor at a time, using the current EditorState's schema.
- GET routes under `<basePath>/schema`, `/schema/nodes`, `/schema/nodes/:name`,
  `/schema/marks`, and `/schema/marks/:name`.
- Go `get schema`, `get schema nodes [name]`, and `get schema marks [name]`
  commands, preserving the existing document `get` command and connection flags.
- Exact content expressions, groups, effective mark permissions, node/mark
  properties, and attribute defaults/validation descriptions in detail responses.
- Zod contracts through the existing TS/Go generation pipeline, plus harness
  coverage for list-to-detail discovery and lookup failures.

Full-schema downloads, local validation, placement-check endpoints, and mutation
are deferred. A schema description cannot reproduce custom JavaScript validators
or application checks.

## 0. Scaffold — current

- Private TypeScript core/server workspaces and one Go CLI module.
- Strict TypeScript configuration, separate TS/Go outputs, and root build checks.
- Ownership boundaries and a proposed execution/extension model.
- Core read API, vanilla server, and Go get command.
- Zod -> generated TS interfaces/type aliases -> Quicktype -> Go tooling, with
  generated-file drift detection and shared JSON serialization checks.
- A provisional command envelope reserved for future edits.

## 1. One runner edit from end to end

Add compatible ProseMirror dependencies and a small document fixture. Initialize
draft state with a runtime schema. Annotate nodes and mark occurrences. Implement
one declared-attribute command through the shared dispatch/validation pipeline.

Verify valid edits, rejection of unknown attributes and invalid values, stale
revisions, and unchanged state/references on failure. Include an inline atom with
marks and a non-leaf atom in the reference fixtures.

## 2. Batches and custom commands

Execute ordered batches atomically. Register one built-in and one consumer-defined
command through the same mechanism. Reject duplicate names and invalid payloads.
Add text/range commands only after defining formatting and identity semantics.

Verify rollback on a later failure, removed targets in a batch, plugin rejection,
and split/merge reference behavior. Distinguish a successful no-op from failure.

## 3. Application adapter and minimal CLI

Extend the Zod wire schemas and regenerate the Go representations. Define an
application-owned HTTP adapter fixture; do not introduce OpenAPI or generated
network clients. Implement open/read, command submission, and readable output in
the Go CLI. Add generic JSON command input for custom commands. Select argument
parsing and endpoint conventions when those behaviors exist; the minimal
executable already builds.

Verify one remote edit with no runtime schema or mutation logic in the CLI,
including stale-revision errors and retry behavior after a lost response.

## 4. Commit lifecycle

Let the host manage durable drafts, authorization, saved base revisions, and
atomic commit/discard behavior. Test competing saves and preservation of a
rejected draft. Start by reporting conflicts, with no automatic rebase.

## Decisions to settle during implementation

- First command names, target syntax, text replacement/formatting rules, and
  argument-validation format.
- Reference scope across pushes and the persisted table format, if needed.
- Which application plugins/checks can run in the hosting environment and how
  async checks participate in atomic publication.
- Command discovery, authentication, request IDs, draft expiry, response sizes,
  and whether CLI output defaults to JSON or readable text.
- Extend generation checks for concrete command unions and optional/nullable
  fields as those schemas are introduced.
- Package publication, license, supported consumer runtimes, and CI provider.

Do not add placeholder implementations for these decisions. Introduce public
types alongside a working behavior and a focused check of that behavior.
