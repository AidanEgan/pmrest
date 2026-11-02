# Architecture plan

Status: labeled document reads, schema/tool discovery, and local/remote tool
execution are implemented, including stage 2 increment 1 reference resolution.
Batch reference tracking is implemented; draft/session APIs remain future work.
`@pmrest/core` reads current document snapshots and describes schema types;
`@pmrest/server-vanilla` exposes them through Node HTTP; the Go CLI
fetches and formats them. The design below describes future editing behavior,
not implemented draft/command APIs.

## Current read-only slice

`createCore({ getState })` exposes `read()`. `startServer({ core, host, port,
basePath })` serves GET at `<basePath>/document`; defaults are localhost, 3000,
and /pmrest. The Go `get` command accepts matching flags. The server and current
EditorState live in one Node process; no separate browser connection is assumed.
Reads add snapshot-scoped labels; single-call tools resolve them against the
current observed document without draft state or persistence.

The runner scaffold is now core. Vanilla server hosting is a separate package;
applications can instead use the network-free core through their own adapter.
The existing command envelope and the following execution lifecycle are deferred.

## Schema discovery — implemented

Expose a small schema overview, ordered node/mark type lists, and individual type
descriptions through core, the vanilla server, and nested Go `get schema`
commands. Derive each response from `getState().schema`; preserve exact content
expressions and distinguish declarative constraints from custom validators.

The [schema discovery contract](schema-discovery.md) defines the operations,
response contents, transport mapping, and acceptance checks. This adds discovery
without changing the document read or introducing a mutation/validation API.

## Goal and ownership

Expose ProseMirror documents as annotated JSON with concise references, and run
explicit editing commands using the application's actual schema and editor logic.
Readable projections may omit documented defaults or explicitly hidden values;
they are views, never replacement documents to save.

```text
CLI -> application HTTP adapter -> runner -> candidate ProseMirror state
                                   |          + schema and application checks
                                   + annotated document, references, results

Application draft/session storage and saved-document storage surround the runner.
```

| Component             | Owns                                                                                                                                                | Does not own                                                              |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Runner library        | Draft execution state, reference resolution, annotated snapshots, default/custom command dispatch, validation, atomic batches                       | HTTP server, authentication, durable storage, live-document commit policy |
| CLI                   | Input parsing, remote requests, session identifiers, displaying snapshots and errors                                                                | Runtime schemas, command handlers, local document mutation                |
| Consuming application | Schema, relevant editor plugins, custom handlers, application checks, HTTP adapter, access control, draft persistence, atomic saved-revision checks | Reimplementing the runner's command pipeline                              |

Core and server-vanilla are TypeScript npm packages; the CLI is a Go module. No server framework
or separate protocol package is selected. Zod wire schemas live in the runner's
`./protocol` export. The Go CLI consumes generated representations, never the
runner implementation or ProseMirror runtime.

## Shared contract tooling

```text
Runner-owned Zod schemas -> generated plain TypeScript interfaces/type aliases
  -> Quicktype TypeScript input -> Go types and JSON codecs
```

The runner infers its own TypeScript types from Zod and can use Zod for runtime
payload checks. The provisional command envelope is scaffolding, not an executable
command set. Custom command handlers will validate their own arguments.

`npm run generate` updates both checked-in artifacts; `npm run check:generated`
detects drift. The Go serialization test and Zod tests share a fixture containing
nested JSON, null, booleans, numbers, and an optional target. Generated Go types
do not enforce all Zod refinements or ProseMirror constraints. No OpenAPI or HTTP
client generation is selected; host endpoints remain a separate integration.

## Runner inputs and state

A runner instance represents one draft. The host supplies a ProseMirror document
created with its runtime schema, the matching schema, relevant state plugins, and
its configured command set. If JSON import is exposed, reject unknown fields and
attributes before construction can discard them, then validate the imported node.

The runner owns the current EditorState, draft revision, and reference table.
References can be generated on initialization. Any restored reference table must
match the exact draft snapshot and revision; arbitrary client-supplied positions
are not authoritative. The eventual restoration format is not fixed here.

The host associates the draft with a document ID and saved base revision. Draft
state is separate from the saved/live document. No runner operation implicitly
saves a document or publishes changes to collaborators.

## References and annotated JSON

Stage 1 is specified in the [document labeling plan](document-labeling.md).
It makes `{ snapshot, document }` the default core/HTTP document response,
including successful tool execution responses. `$ref` fields are embedded in
returned node and mark JSON; runtime documents and attributes remain untouched.
`pmrest get` displays this representation automatically. Verification uses the
host's raw `doc.toJSON()`; no alternate raw CLI mode is planned.

Stage 1 labels are deterministic occurrence identifiers scoped to a snapshot.
They identify tool targets through the implemented snapshot checks and selectors
in [stage 2 increment 1](reference-targeting.md). Within-batch tracking and
invalidation rules in increment 2 are implemented. It retains host-owned state and
final plugin dispatch without introducing durable drafts. The draft-lifecycle
bullets below describe future reference behavior, not guarantees of persistent
stage 1 labels.

- Label nodes and individual mark occurrences in an output view, using reserved
  metadata such as `$ref`. Metadata never becomes document attributes.
- A mark reference identifies a mark occurrence on a particular node; equal mark
  values on two nodes do not share occurrence identity.
- Range references identify document boundaries and may include inline atoms.
- Treat atomic nodes as addressable nodes carrying their own marks. Atomic does
  not imply leaf; internal content requires explicit inspection/editing semantics.
- Never recycle a removed reference within a draft. Moving a position is not
  sufficient proof that it still denotes the same intended content.
- Return reference additions and invalidations after edits. Define split/merge
  behavior before promising durable text-node identity.
- For the first implementation, references may be bound to a draft revision and
  reissued after a successful push. Durable reference mapping is a later feature.
  Within one batch, map unaffected targets and fail if a target is removed or its
  identity becomes ambiguous. Never silently retarget it.

## Local tools — implemented

`defineTool({ name, description?, input, execute })` defines a synchronous tool.
`createCore({ getState, tools })` snapshots explicitly installed definitions and
rejects duplicate names. No tools are installed by default. `@pmrest/tools-basic/nodes`
and `@pmrest/tools-basic/marks` provide opt-in node/mark behavior and controlled
creation. No named text tool is shipped.

The [node and mark tools plan](tool-extensions.md) evolves this model. Its T1
definition/registration helpers and T2 local receiver dispatch are implemented:
schema-bound node/mark tools can inherit, override, add, or remove operations and
run through `createOperationTransaction`, `dispatchOperation`, or atomic
`dispatchOperations`. The root label is `@d1`; ordinary node numbering starts
at the first child. T3 adds generic relative creation, strict removal/attribute
patches, edge text insertion, and document/text/paragraph factories. T4 adds exact
text matching/replacement and gated generic mark application/occurrence operations,
including opaque atom marking. T5 adds type-level effective tool descriptors and
snapshot-scoped receiver operation discovery through the same registry. Receiver
HTTP/CLI commands are implemented in T6 through `/operations/:target` and staged
`/execute` receiver batches, including one-call submissions. Existing named-tool
execution remains available as a separate opt-in path. T7 adds the common node/mark
factories, reusing generic behavior and leaving schema validators and mark
permissions/exclusions on the host. T8 adds blockquotes and reference-directed
`wrap`, `lift`, and `convertTo`. Structural creation delegates to the destination's
registered creator with `NodeCreationContext.source`; core requires exact content
preservation (and conversion node marks), so a custom creator can reject or
validate it without generic construction bypasses. Gap-preserving steps retain
exact descendant references; split/removed wrappers and replaced types invalidate
their labels. Incompatible content is rejected without fitting or mark stripping.

`core.createTransaction(name, args, { snapshot })` parses arguments through the tool's Zod schema, reads
fresh state, invokes the handler, and validates the transaction's base document
and resulting document. It returns the transaction for immediate application by
the host. The host handles plugin filtering and publication; this operation does
not implement the draft/batch lifecycle below. Alternatively, configure
`dispatchTransaction` and call `dispatchTool(name, args, { snapshot })` to create, validate, and
forward the transaction to the host callback. `dispatchTools(calls, { snapshot })` stages
document/selection/marks without plugins and forwards one combined transaction
after every call succeeds. Metadata-bearing tool transactions and tools depending
on plugin state are outside this batch API. Final plugin handling and atomic
publication remain the host's responsibility. References track surviving targets through staged document changes. See [core tools](../packages/core/README.md#tools).

## Future remote commands and extension point

Tool discovery is implemented separately from execution: core `listTools()` and
`readTool(name)` expose summaries and informational argument JSON Schema over
GET `/tools` and `/tools/:name`. The Go CLI uses `get tools [name]`. Descriptions
are optional, unrepresentable input schemas are null, and runtime Zod validation
remains authoritative. Single-tool submission uses POST `/tools/:name` with
`{ snapshot, args }` and CLI `run NAME --snapshot ID --args JSON`. The adapter dispatches through the
host's configured callback and reads back the current document. Requests are
bounded to 1 MiB and validated before dispatch. Reference selectors and observed
snapshot checks are implemented. Drafts, durable revision checks, automatic retry,
and persistence belong to the future draft lifecycle below.

A wire command has a string name, target reference(s), and JSON-safe arguments.
The wire description is separate from its executable implementation. Names and
the exact request shape will be settled with the first command implementation.

Each registered command definition should provide:

1. A unique name, description, and a serializable argument description.
2. Runtime argument parsing/validation; TypeScript types alone do not validate
   incoming requests.
3. A handler that receives the current candidate EditorState and resolved targets
   and proposes a ProseMirror transaction, or returns a structured error.

The runner executes all handlers through the same pipeline. Handlers cannot
publish state or bypass common validation. They should be free of external writes:
discarding a failed batch cannot roll back email, network, or database effects.
Application checks can be supplied at the common validation boundary. The exact
validation API and sync/async contract remain open.

Ship default definitions as an explicit collection that consumers can include or
extend. Do not automatically overwrite duplicate names; reject collisions unless
the consumer explicitly removes/replaces a definition during registration. Freeze
the registry for a draft so command meanings cannot change halfway through it.

Initial command candidates are text replacement, declared node/mark attribute
updates, mark removal/addition, and insertion of schema-valid JSON fragments.
Complex operations such as wrapping a range in a list are single semantic
commands whose implementations use ProseMirror's structural editing utilities.

Batch execution is implemented through POST `/execute` and CLI
`run-batch --file PATH|-`. It stages through core and returns the actual host
snapshot; failures include indexed diagnostics. Durable draft/session APIs below
remain future work.

## Proposed execution lifecycle

1. The host opens a draft from a saved document and initializes a runner.
2. The CLI reads the draft revision, annotated JSON, and command descriptions.
3. A push sends 1..N commands plus an expected draft revision.
4. The runner checks that revision and executes commands sequentially against a
   temporary candidate. Every command sees the preceding command's result.
5. Reject unknown attributes before construction, validate command applicability,
   run schema checks, and include relevant plugin and application constraints.
   Inspect the actual resulting state: filtered transactions are not successes,
   and appended transactions can change the result.
6. If any command fails, discard the candidate and its reference changes. Earlier
   successful pushes remain intact. Each push is atomic.
7. On success, publish the candidate draft once, advance its revision, and return
   the annotated snapshot, reference changes, and command results. The host must
   persist state and revision together if drafts survive process restarts.
8. Commit asks the host to save the draft using an atomic comparison of its saved
   base revision. A conflict leaves the draft available for inspection. The host
   returns the authoritative saved result. Automatic rebasing is deferred.

Start with commands that individually leave valid state. A semantic command may
perform several internal steps; it must leave valid state before the next command.
No host-side persistence or external side effects occur during staging.

## Results and transport boundary

Results distinguish malformed requests, unknown commands/references, stale draft
revisions, invalid arguments/attributes, inapplicable edits, and application
rejections. Batch failures identify the failing command and reference without
exposing an internal exception as the protocol. Successful no-ops should be
reported as unchanged, rather than implying that an edit occurred.

The application adapter can expose create/read-draft, describe-commands,
push-batch, commit, and discard operations over HTTP. Endpoint names and HTTP
status choices are not fixed. The CLI sends data, never executable handlers.
Revision checking belongs on the host even when a command appears harmless.
Before network writes ship, define request IDs and retry behavior so a lost
response cannot apply a command or commit twice.

## Tooling decisions for the scaffold

- npm workspaces: core and server-vanilla, with one lockfile and compiler installation.
- Go module: CLI entry point under `cmd/pmrest`, generated definitions
  under `internal/protocol`, no external Go dependencies or framework yet.
- TypeScript project references: runner outputs and a root TypeScript build.
- ESM / NodeNext: Node-oriented package resolution without a bundler.
- Node.js 24+ for the initial development environment; broader runtime support
  is not yet promised by the library.
- Zod is the runner's first runtime dependency, for wire validation. zod-to-ts,
  Quicktype, and TypeScript 5.9.3 are pinned development tools. The original
  TypeScript 7 compiler is replaced to support the generator's compiler API.
- Go 1.24+ is the declared CLI minimum. The module path is local until publication.
- Core uses a ProseMirror state peer dependency. Fixtures use prosemirror-model
  and prosemirror-state. HTTP and CLI flag parsing use platform standard libraries.

Tooling references: [npm workspaces](https://docs.npmjs.com/cli/v11/using-npm/workspaces/),
[TypeScript project references](https://www.typescriptlang.org/docs/handbook/project-references.html),
and [Node-oriented module settings](https://www.typescriptlang.org/tsconfig/module.html).
Generation tools and limitations are documented in [the protocol plan](../protocol/README.md).
