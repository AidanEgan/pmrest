# Architecture

pmrest has a TypeScript core, optional schema-bound node/mark tool definitions,
a vanilla Node HTTP adapter, and a Go CLI. The host supplies live EditorState
and its schema, owns publication/plugins, and registers only the behavior it
wants. Core performs no networking and installs no default editing tools.

## Single invocation model

All edits are `{ operation, target?, args? }`. Missing target means document root
`@d1`; missing arguments mean `{}`. The actual receiver's node/mark definition
owns lookup, Zod parsing, and behavior. Document-wide operations live on the
actual top-node definition. No application-wide named-tool namespace or fallback
exists. Unknown/unavailable operations fail on their selected receiver.

The CLI uses `run OPERATION --ref REF`, with `--ref` optional, and hoists `--type`
to the handler's `args.type`. POST `/execute` accepts a nonempty batch of those
same calls, including single calls. Discovery is `get operations --ref REF` and
GET `/operations/:target` (or `/operations` for root). Schema resources remain
separate GETs describing actual allowed types/content/attributes and behavior.

## Observation and snapshot preconditions

Reads project ProseMirror JSON with `$ref` labels on nodes and mark occurrences,
returning `{ snapshot, document }`. These labels are output metadata, not schema
attributes or stable editor IDs. Each core stores the latest observed document,
its opaque snapshot ID, and a reference index. Equal document observations retain
the ID; changed observations replace it.

Before execution/discovery, capture current host state and update that observation
if needed. A supplied matching snapshot proceeds, no supplied snapshot proceeds
on the current document, and a mismatch fails before handlers/publication.
External host edits are observed even without an intervening GET. There are no
per-client snapshots, mandatory initial reads, CLI cache, or persisted revisions.
Snapshot mismatch HTTP responses include the current ID.

## Definitions and transaction execution

Node/mark definitions support single-base inheritance, whole-handler overrides,
and explicit removal. They bind schema names and are snapshotted into immutable
registries. Closures, class instance state, and schemas remain host-owned trusted
references. Replacing the schema requires recreating core; schema discovery can
still report registry mismatch.

Creation/application helpers delegate through the requested destination type's
registered lifecycle, so generic insertion or marking cannot bypass its custom
policy. Runtime schema validation and final transaction checks remain required.
`NodeCreationContext.source` supports preserving existing content for wrapping
and conversion. Structural primitives use exact/gap-preserving steps without
fitting, filler, or stripping incompatible marks. New content always goes through
its creator; existing content is moved without rerunning creators.

Single local calls expose actual host state and metadata. Batches capture one
initial snapshot/index, stage pluginless states, reject metadata, and advance
reference tracking through each transaction. All calls retain starting labels;
no intermediate relabelling occurs. A later failure discards staged work. Success
publishes one combined transaction and refreshes the observation from actual host
state. Remote single calls use that same batch path. Host filtering and appended
changes run at publication, and are reflected in HTTP readback.

Mapped surviving occurrences retain labels; removed, replaced, split, merged,
or ambiguous targets can be invalidated. Continuity declarations are trusted
handler output validated by core. Handlers describe their outputs for discovery
and report occurrence paths in the final transaction document. The runner
validates those paths and binds any requested aliases after advancing reference
tracking. Aliases share tracked occurrences with existing labels and stay in the
current batch's tracker. Publication assigns normal document labels.

The CLI sends file or stdin batch JSON to `POST /execute`. The server validates
the envelope and delegates to `dispatchOperations`. For a runnable creation
and editing example, see [CLI batches](../packages/cli/README.md#batches).
Host dispatch/readback exceptions cannot undo already published
side effects and do not imply rollback.

## Transport and contracts

The server accepts strict JSON envelopes with UTF-8 and request-size checks.
It validates parsed input without replacing original argument objects with Zod's
record clone, preserving reserved keys. Safe indexed errors include receiver and
reference diagnostics, while private exceptions remain private. It provides no
authentication, persistence, HTTPS, automatic retries, or browser integration.

The CLI does not load a ProseMirror schema or validate arbitrary custom inputs.
It forwards raw JSON and normalizes common flags, preserving numeric literals
and custom fields. Core owns Zod wire schemas; generation goes through TypeScript
interfaces and Quicktype to Go. Runtime schemas and callbacks remain on the host.
See [protocol generation](../protocol/README.md).

## Implemented and future work

T1-T8 provide schema-bound definitions, discovery, references, common factories,
text matching/marks, and block structure. SI1-SI4 unify invocation, optional
snapshot preconditions, CLI flags, and documentation. See the
[roadmap](roadmap.md) and [single invocation contract](single-invocation-model.md).

Standard list operations L1-L3 and inclusive sibling ranges are implemented.
Table foundations TB1 are implemented, including creator-directed construction,
bounded unit-cell validation, clearing, and header conversion.
Unit-cell row/column editing TB2 is implemented with explicit creator inputs,
geometry bounds, and reference continuity.
[Table milestone TB3](list-and-table-tools.md) adds merged cells, splitting, and span-aware row/column edits. LT1 adds schema-driven list content and nested-table targeting, geometry isolation,
and reference preservation. Durable draft/commit lifecycle, browser bridges, collaboration rebasing, history, persistence, and
application-wide policy are separate future work. Earlier speculative draft
lifecycle descriptions are not implemented server contracts.
