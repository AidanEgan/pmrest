# Implementation milestones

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

## Next: list and table tools — planned

The [list/table plan](list-and-table-tools.md) remains unimplemented. L1-L3 cover
standard ProseMirror list containers/items, semantic operations, splitting, and
optional task bindings. TB1-TB3 cover tables/rows/cells/headers, geometry,
row/column edits, and merged cells. Consumers may omit supplied families and
register custom schema-specific behavior, including ProseKit's flat list model.
The SI1-SI4 prerequisite is complete.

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
