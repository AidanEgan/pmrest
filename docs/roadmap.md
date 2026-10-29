# Implementation milestones

The scaffold and first read-only slice are implemented. Editing milestones below
remain future work, not implemented functionality or a stable public API.

## Current milestone: document read — implemented

- Network-free core `read()` using a fresh EditorState getter.
- Vanilla Node server with configurable host, port, and route prefix.
- Go `get` command preserving the original JSON data.
- Headless example, core/server/CLI tests, and actual binary end-to-end checks.
- Read response added to the existing Zod -> TypeScript -> Quicktype -> Go pipeline.
- Vitest harness with ProseMirror test-builder fixtures, per-test servers,
  captured CLI results, temporary Go builds, and Go-aware watch reruns.

Editing, references, draft state, schema inspection, and browser bridges remain
out of scope for this first version.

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
