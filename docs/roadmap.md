# Implementation milestones

The scaffold, document read, schema discovery, and local tool execution are
implemented. Remote editing and draft lifecycle milestones below remain future
work, not implemented functionality or a stable public API.

## Document read — implemented

- Network-free core `read()` using a fresh EditorState getter.
- Vanilla Node server with configurable host, port, and route prefix.
- Go `get` command preserving the original JSON data.
- Headless example, core/server/CLI tests, and actual binary end-to-end checks.
- Read response added to the existing Zod -> TypeScript -> Quicktype -> Go pipeline.
- Vitest harness with ProseMirror test-builder fixtures, per-test servers,
  captured CLI results, temporary Go builds, and Go-aware watch reruns.

Remote editing, references, draft state, and browser bridges remain unimplemented.

## Local tools — implemented

- Core `defineTool` helper, typed Zod arguments, and explicit immutable registration.
- `createTransaction` returns a schema-checked transaction based on the current document;
  the host applies it and handles plugin filtering/publication.
- Optional `dispatchTransaction` callback and `dispatchTool` convenience method
  for forwarding validated transactions to the host.
- `dispatchTools` stages sequential calls without plugins and dispatches once on
  success, reporting the failing index/cause without publishing partial edits.
  Metadata merging and tools depending on plugin state are unsupported in batches.
- Optional `@pmrest/tools-basic` workspace with `insertText` (`text.insert`).
- Core tests for execution, marks, argument validation, duplicate/unknown tools,
  custom tools with multiple steps, and unrelated transaction rejection.

Tool HTTP/CLI transport, discovery, drafts, and durable atomic publication remain
future work.

## Current milestone: incremental schema discovery — implemented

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
