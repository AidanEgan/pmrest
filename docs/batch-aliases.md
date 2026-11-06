# Batch aliases

Status: BA1–BA3 complete. BA4 planned. This extends the single invocation model without changing how
published `@` references work.

## Goal

Let a batch create nodes and address them in later calls without an intermediate
read. Aliases start with `$`, are unique within the batch, and disappear when
evaluation finishes. The document and response continue to contain normal refs.

```json
{
  "calls": [
    {
      "operation": "appendChild",
      "alias": "$p1",
      "args": { "type": "paragraph" }
    },
    {
      "operation": "insertText",
      "target": "$p1",
      "args": { "edge": "end", "text": "Hello" }
    }
  ]
}
```

## Call contract

Add optional `alias` and `aliases` metadata to `OperationCall`, separate from
handler arguments. `alias` binds the operation's primary node result. `aliases`
binds named results:

```json
{
  "operation": "split",
  "target": "@n4",
  "aliases": { "left": "$left", "right": "$right" },
  "args": { "at": { "ref": "@n5", "edge": "start" } }
}
```

An operation can expose no results, a primary result, named results, or both.
Use either `alias` or `aliases` on a call; reject both together. The primary
result is also a named scalar result, so named syntax can select it alongside
other results when necessary. Existing calls require no changes.

Alias syntax is `$` followed by an ASCII letter or underscore, then zero or more
ASCII letters, digits, or underscores: `^\$[A-Za-z_][A-Za-z0-9_]*$`.
Names are case sensitive. Reserve all declarations before staging, rejecting
duplicate names anywhere in the batch, including within one call. Deleting a
target does not free its name. Multiple names may identify the same occurrence;
uniqueness means one name cannot be declared twice, not that nodes need globally
unique alias ownership.

Aliases become resolvable only after their declaring call completes. Unknown and
forward aliases fail; a call cannot use its own result alias as an input.
An omitted target still selects `@d1`. Existing snapshot rules remain unchanged.

### Collection results

Some operations produce several sibling results rather than one wrapper. Permit
a named result to be either one node or an ordered collection of nodes. Its alias
binding is respectively a string or an array of strings/nulls:

```json
{
  "operation": "insertRowAfter",
  "target": "@n10",
  "aliases": { "row": "$row", "cells": ["$first", null, "$third"] }
}
```

An array must match the returned collection length; null skips a member. Reject
shape/cardinality mismatches rather than silently truncating or ignoring names.
Collections contain the actual newly created nodes in document order, excluding
existing spanning cells merely extended by a table edit. No aliases are allocated
automatically. This supports multiple outputs without a general query language.

## Operation definitions and results

Extend operation definitions with optional node-result metadata: named result
descriptions, scalar/collection kinds, and an optional primary scalar name.
Validate and snapshot this metadata when definitions are registered. Inheritance
must retain it with an inherited handler; replacing a handler must explicitly
declare its own results rather than inherit an incompatible result contract.
Disabling an operation also removes its result metadata.

Extend the existing `ToolResult` envelope with named node results. A result
identifies an occurrence by its path in the **final transaction document**.
Collections are ordered arrays of such paths. Paths distinguish repeated uses of
the same immutable ProseMirror Node object; do not infer identity from object
equality or scan transaction steps to guess an operation's output. Use typed
helpers to construct validated result declarations where useful.

Validate reported paths and metadata against `transaction.doc`, even when no
alias was requested. Reject unknown result names, wrong shapes, missing required
outputs, nonexistent paths, or malformed paths as invalid operation results.
Declared collections may be empty; scalar outputs must exist whenever their
declared operation succeeds. An operation with genuinely conditional output
should expose a collection rather than invent an unusable scalar.

Existing custom handlers returning a Transaction, or a ToolResult containing only
reference effects, remain valid when they declare no outputs. Alias requests on
those handlers fail explicitly. Results are local runner data, not serialized
ProseMirror nodes or extra persistent document attributes.

Discovery exposes the result metadata, including the primary result and collection
ordering. This lets consumers determine alias support before invoking an operation.

## Batch evaluation and tracking

For each call:

1. Validate the call and resolve existing `@` refs or previously bound `$` aliases.
2. Look up the receiver's operation and validate requested result names/shapes.
3. Execute the handler and validate its transaction, reference effects, and outputs.
4. Advance existing tracked occurrences through the transaction.
5. Bind the requested aliases to validated output occurrences in its final document.
6. Continue with the staged state; dispatch the combined transaction only after
   every call succeeds.

Reuse reference continuity/invalidation rules for alias targets. In particular,
the current tracker treats two independently tracked entries at one path as a
collision. Do not simply insert aliases as duplicate tracker entries: let multiple
external names point to one tracked occurrence, including an occurrence already
identified by an `@` ref. Preserve genuine ambiguity detection when edits merge
different occurrences. Support adding newly created occurrences after each call.

Allow aliases everywhere a node selector can appear, including nested operation
arguments such as point selectors and range endpoints. Extend shared selector
schemas and the resolver rather than recursively rewriting arbitrary JSON strings;
literal text, attributes, and custom string arguments containing `$p1` stay literal.
An alias always identifies a node. Mark selector schemas remain ref-only, and
resolving a bound alias through `context.refs.mark` reports a kind mismatch.

Aliases follow the existing conservative reference semantics for movement,
conversion, splitting, joining, and deletion. No implicit rebinding to a nearby
node. An invalidated alias produces a clear error if used again.

The alias table is allocated per `dispatchOperations` evaluation, never per core,
server, client, or published snapshot. Single-call APIs have no later call to
consume outputs: reject alias declarations there with a batch-only error. The
HTTP execution endpoint remains batch-based, including one-element batches, so
its envelope accepts declarations. Discovery and reads accept published refs only.

Failure at any stage discards the staged edits and aliases. Preserve existing
batch error index, operation, target, and cause reporting. Define stable causes
for invalid alias syntax, duplicate declaration, unknown/unavailable alias,
unsupported alias request, invalid result binding, and invalid operation output.

## Basic operation coverage

Add explicit outputs where they are meaningful; creating internal descendants
does not automatically expose every descendant.

| Operation                                                                            | Primary / named outputs                                          |
| ------------------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| `appendChild`, `prependChild`, `insertBefore`, `insertAfter`                         | `node` (primary): inserted root, including list/table wrappers   |
| `wrap`                                                                               | `wrapper` (primary)                                              |
| `convertTo`                                                                          | `node` (primary): converted occurrence                           |
| `wrapInList`                                                                         | `list` (primary), `items` collection                             |
| List `split`                                                                         | `left`, `right`; no primary                                      |
| List `setKind`                                                                       | `list` (primary), `items` collection                             |
| `insertRowBefore`, `insertRowAfter`                                                  | `row` (primary), `cells` collection                              |
| `insertColumnBefore`, `insertColumnAfter`                                            | `cells` collection; no primary                                   |
| `mergeCells`                                                                         | `cell` (primary)                                                 |
| `splitCell`                                                                          | `cells` collection, including retained top-left cell; no primary |
| Text/attribute/mark edits, removal, clear, list indent/outdent/unwrap, header toggle | No alias outputs initially                                       |

When inserted text coalesces with neighboring text, its output identifies the resulting text run.

Creation outputs are reported by the enclosing operation after exact placement,
not by node creators whose positions may still be unknown. Refactor shared
structural edit helpers as needed to return final output locations alongside
existing preservation effects. Keep schema checks, registered creator hooks,
span handling, and reference continuity intact.

## Implementation milestones

### BA1 — Contracts and discovery (complete)

- Add alias binding schemas, call fields, node-selector support, result metadata,
  and local result types in core. Keep read/discovery target validation ref-only.
- Update definition validation, inheritance, exports, and discovery responses.
- Regenerate TypeScript/Go contracts using the existing generation pipeline.
- Test syntax, metadata inheritance/override, protocol validation, and discovery.

Implemented metadata uses `results: { nodes: { name: { kind: "node" | "nodes",
 description?: string } }, primary?: string }`. Local handler outputs use
`ToolResult.results`, with tagged `{ kind: "node", path }` or
`{ kind: "nodes", paths }` values. Paths are child indexes in the final document.
Batch evaluation validates these outputs before binding aliases.

### BA2 — Batch runtime (complete)

- Add per-batch declaration validation and alias bindings to the tracker/resolver.
- Validate final-document output paths and bind results after advancing each call.
- Enforce batch-only declarations on local single-call APIs.
- Use test operations to cover scalar/collection outputs, identical Node instances
  at different paths, existing-ref/alias coexistence, movement, invalidation,
  duplicate declarations, forward references, nested selectors, and rollback.

The local batch runner reports invalid syntax as `invalid_arguments`, repeated
names as `duplicate_alias`, unresolved names as `unknown_alias`, and lost
occurrences as `alias_invalidated`. Unsupported result requests use
`alias_not_supported`; mismatched binding shapes or counts use
`invalid_alias_binding`. Invalid or missing handler outputs use
`invalid_operation_result`. Local single-call APIs reject declarations with
`aliases_require_batch`.

### BA3 — Basic operations (complete)

- Implement the output inventory above in generic, list, and table operations.
- Preserve Transaction-only behavior where no outputs are declared; adapt internal
  callers that currently assume a generic handler returns a bare Transaction.
- Test create-then-edit, both list split outputs, list collections, row/column
  outputs with spanning cells, merge/split continuity, custom creators, renamed
  schemas, and nested tables. Assert exact documents and one final dispatch.

### BA4 — CLI, server integration, and documentation

- Keep `run-batch --file PATH|-` as the interface; aliases are JSON call metadata.
  No new `run --alias` flag in this increment.
- Pass/validate alias metadata through server and Go batch loading; accept `$`
  targets without rewriting them or treating them as published refs.
- Ensure CLI discovery prints result metadata and error reporting retains causes.
- Add end-to-end creation/editing and multi-output batches, stdin input, stale and
  omitted snapshots, cross-request alias expiry, and later-call rollback tests.
- Update core, CLI, tools-basic, and architecture docs with executable examples.
- Run `npm run check`, `npm run vet:go`, `npm run build`, and `git diff --check`.

## Completion checks

- The opening paragraph example works through the CLI, HTTP, and local batch API.
- A list split can name and independently edit both items in the same batch.
- Table collection aliases resolve to the documented actual cells with spans.
- Alias targeting obeys receiver-specific operation dispatch and schema checks.
- Duplicate/forward/invalid/expired aliases fail without document changes.
- Alias references inside typed selectors work; literal `$` strings remain intact.
- No alias survives publication or leaks between concurrent/separate evaluations.
- Existing unaliased calls and existing `@` reference behavior still pass tests.

Persistent IDs, mark aliases, nested descendant selection within a newly created
wrapper, and automatic naming of arbitrary descendants are outside this increment.

Result names must be nonempty and cannot be `__proto__`; declarations and named
alias bindings reject that reserved key instead of silently dropping it.
