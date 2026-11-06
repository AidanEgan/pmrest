# Implementation milestones

## Complete: batch preparation — BP1

The [batch preparation plan](batch-preparation.md) exposes ordered command
transactions to host adapters while preserving combined dispatch.

## Complete: single invocation model — SI1-SI4

The [single invocation model](single-invocation-model.md) is implemented across
core, vanilla server, Go CLI, protocol generation, fixtures, and documentation.

- `run OPERATION [--ref REF] [--type TYPE] [--snapshot ID] [--args JSON]` dispatches
  through the selected receiver; omission of ref selects the actual root `@d1`.
- Omitted snapshots proceed on the current document. Matching IDs proceed; stale
  IDs fail before handlers. First use needs no initial GET or client session.
- Local and remote calls share receiver definitions. The named registry, APIs,
  routes, envelopes, and discovery resource have been removed.
- Batches retain one reference baseline, stage sequentially, and publish once.
- `--type` supplies top-level `args.type` without bypassing registered creators
  or application handlers. Custom inputs and raw JSON remain supported.

## Complete: standard lists — L1-L3

Standard list containers/items, optional task bindings, creation, wrapping,
conversion, unwrap, indent/outdent, and semantic splitting are implemented.
The CLI adds inclusive `--range`; core resolves ranges and validates trusted
continuity for structural edits. Custom creators control generated parts,
including distinct item/split inputs and parent-aware child construction.
See the [list guide](../packages/tools-basic/LISTS.md).

## Complete: table foundations — TB1

TB1 adds opt-in table/row/cell/header factories, bounded complete creation,
unit-cell geometry validation, clearing, header conversion, protected attributes,
creator customization, and real CLI integration tests. See the
[table guide](../packages/tools-basic/TABLES.md).

## Complete: unit-cell table structure — TB2

Rows and columns can be inserted/removed using row/cell references. Registered
creators control new structure, explicit per-cell inputs choose header roles,
and existing geometry/attributes/content references survive where unambiguous.
Final-row/column deletion fails atomically. See the table
guide for exact arguments and batch semantics.

## Complete: merged cells — TB3

The [list/table plan](list-and-table-tools.md) defines table/row/cell/header
factories, geometry, row/column edits, and merged cells. Merged-cell merging/splitting, bounded span-aware geometry, crossing-span insertion/deletion,
moved anchors, width vectors, creator customization, continuity, and CLI rollback are implemented. Consumers can omit supplied list families and register
schema-specific behavior, including single-node lists, through existing core APIs.

## Complete: generalized list content and nested tables — LT1

List operations use schema-driven block content and support splitting any direct
textblock. Nested tables use nearest-table targeting and independent geometry;
outer edits preserve nested content and references. Custom creators, conservative
reference invalidation, and atomic CLI batches remain in force. See the
[list/table plan](list-and-table-tools.md#lt1-generalize-list-content-and-support-nested-tables-implemented).

## Earlier completed work

- [Node and mark tools T1-T8](tool-extensions.md): inherited definitions,
  receiver-directed operations, `@d1`, relative creation/removal, type-owned
  construction/application, text matching, discovery, common factories, and
  structural wrapping/lifting/conversion. Invocation details in that historical
  plan are superseded by SI1-SI4.
- [Reference targeting increments 1-3](reference-targeting.md): resolution,
  staged continuity tracking, atomic batch submission, indexed errors, and CLI
  integration. Optional snapshots now replace mandatory submission tokens.
- [Document labeling](document-labeling.md): default labeled read envelopes,
  snapshot-scoped node/mark occurrences, unchanged canonical document JSON.
- [Schema discovery](schema-discovery.md): overview, node/mark lists and
  drilldowns, attributes/content expressions, and runtime tool descriptors.
- TypeScript core/server workspaces, Go CLI, Zod → TS → Quicktype → Go contracts,
  generated drift checks, and Vitest/test-builder/real CLI test harness.

## Deferred decisions

Durable drafts/commit/discard, persistence, authorization, durable revisions,
request deduplication, rebasing, snapshot history, stable cross-request identities,
and aliases for newly created batch content remain application/future work.
Package publishing, licensing, supported runtimes, and CI remain separate work.
No placeholder APIs are installed for these features.
