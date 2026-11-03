# Node and mark tools

Status: T1-T8 (definitions, references, generic nodes/marks, discovery, HTTP/CLI
receiver commands, common factories, and structural block operations) are implemented.
This plan follows the completed [reference-targeting work](reference-targeting.md).
It changes tool registration, dispatch, discovery, and the basic tool collection;
it does not install a new ProseMirror schema or introduce durable drafts.

The planned [single invocation model](single-invocation-model.md) will replace
the explicit-snapshot/named-tool coexistence described here. It is not implemented
yet and is a prerequisite for the subsequent list/table work. T1-T8 completion
notes describe the existing implementation, not that future invocation contract.

## Goal

Expose operations through the node or mark they act on:

```text
@n12 setAttrs { status: "approved" }
@n12 insertAfter { type: "paragraph", text: "Next paragraph" }
@n12 applyMark { type: "bold", match: { text: "approved", occurrence: 2 } }
@m3 remove
@d1 appendChild { type: "paragraph", text: "Hello" }
```

These examples describe command intent. CLI arguments use quoted reference
tokens and JSON, as specified below; no JavaScript-object parser is proposed.

The host explicitly registers a pmrest tool definition for each schema type it
wants callers to manipulate. Definitions inherit generic operations, override
them, add custom operations, or remove inherited operations. Most ordinary types
can inherit their behavior unchanged. Specialized types can enforce their own
workflows. Core installs no tools by default.

## Current implementation and changes

Before the type-directed migration, `defineTool` described globally named
operations registered through `createCore({ tools })`. Those explicit application
APIs remain supported, but the shipped legacy `text.insert` tool was removed in
T6. Basic editing now uses registered node/mark definitions and receiver calls.
References, snapshot checks, transaction validation, and batch tracking are shared.

T1 also adds `defineNodeTool`, `defineMarkTool`, typed operation/lifecycle helpers,
and `createCore({ nodeTools, markTools })` registration. T2 adds
`createOperationTransaction`, `dispatchOperation`, and `dispatchOperations`, with
typed receivers and `target` labels in handler context, using the existing
transaction validation and batch tracker. Root labels now use `@d1`, with
ordinary node numbering starting at the first child. Receiver commands are local
only until T6 connects the HTTP/CLI adapters.
T3 adds `genericNode`, `createDocumentTool`, `createTextTool`, and
`createParagraphTool` in `tools-basic`, with a `createNode` context helper that
delegates through registered creators. Nested child descriptors and paragraph
text shorthand use the same creation gates.
T4 adds shared text selectors/resolvers, `replaceText`, node `applyMark`, and
`genericMark` application/occurrence operations. T5 adds type-drilldown `tool`
descriptors and snapshot-scoped `readOperations` receiver discovery. T6 connects
receiver discovery and staged execution to HTTP/CLI and migrates the example.
T7 adds the common opt-in factories listed below, preserving host schema ownership.
T8 adds blockquotes, explicit sibling wrapping/lifting, and lossless block conversion.
See the [core registration API](../packages/core/README.md#node-and-mark-definitions).

Keep that execution machinery. Add type-directed operation lookup ahead of it,
and migrate basic tools to the new model. Do not implement a second editor,
reference tracker, or validation path in the CLI.

This is an intentional API/protocol migration in the unpublished project. Update
examples, fixtures, generated contracts, and consumers together. Keep
`defineTool` available for explicitly registered application-wide tools, but do
not implicitly fall back to globally named tools when a receiver lacks an
operation. Do not leave an unrestricted `text.insert` or attribute-editing alias
that bypasses a type's overrides; remove the shipped legacy basic export when
its replacement reaches the example and CLI.

## Definitions and inheritance

Use separate node and mark registries keyed by actual schema type name. A
definition contains its kind, schema type binding, optional description, optional
single base definition, lifecycle behavior, and named operations. Each operation
has a description, Zod input schema, and synchronous handler returning a
transaction or the existing transaction/reference-effects envelope.

Core owns definition helpers, registration, and dispatch. `tools-basic` owns the
generic node/mark bases and concrete factories. Bases are reusable templates,
not extra schema types to register. Creation and mark-application behavior can
also be inherited, replaced, or explicitly disabled; no hidden generic fallback
runs when a derived definition disables them.

The definition helpers, generic bases, and common node/mark factories below are
implemented. Consumers can derive them to add, override, or remove behavior:

```ts
const paragraph = defineNodeTool({
  type: "paragraph",
  extends: genericNode,
})

const approvalCard = defineNodeTool({
  type: "approval_card",
  extends: genericNode,
  operations: {
    setAttrs: false,
    approve: approveOperation,
  },
})

const core = createCore({
  getState,
  dispatchTransaction,
  nodeTools: [documentTool, paragraph, approvalCard],
  markTools: [boldTool, linkTool],
})
```

Resolve inheritance at registration by combining definitions, without requiring
JavaScript classes. Derived operations replace whole inherited operation
definitions, including their argument schemas. An explicit `false` suppresses
an operation; it must never trigger fallback to the base handler. Omitted
entries inherit. Support one base, not multiple inheritance.

Freeze/copy the effective definitions so later consumer mutation cannot change
dispatch or discovery. Reject inheritance cycles, malformed handlers, duplicate
kind/type bindings, kind-incompatible bases, and bindings missing from the host
schema. Operation names need only be unique within an effective definition.
Use safe lookup for names such as `__proto__` and `toString`.

Bind definitions to the current runtime schema at core creation. If the host
subsequently supplies a different schema object, reject operation execution with
a clear registry/schema mismatch and require core recreation. Reads remain
available; do not silently rebind behavior to a new schema.

An unregistered type remains visible in document reads and schema discovery but
has no direct editing operations. Registration is deliberate capability exposure,
not an authorization system or a sandbox around trusted custom handlers.

## Reference-directed dispatch

Use one structured representation for local calls and the new wire contract:

```json
{
  "snapshot": "s1",
  "calls": [
    {
      "target": "@n12",
      "operation": "setAttrs",
      "args": { "status": "approved" }
    }
  ]
}
```

For each call, resolve its target against the current staged document, determine
the node/mark schema type, and select that type's effective operation. The root
uses its actual top-node type. Parse arguments, check applicability, run the
handler, validate the result, and advance the existing tracker.

Provide typed resolved receivers in the handler context, alongside state and
reference helpers, so custom handlers need not look up their receiver again.
Additional selector fields must be declared by the operation; never interpret
arbitrary reference-like strings inside text or attributes as targets.

Local APIs are `createOperationTransaction(call, options)`,
`dispatchOperation(call, options)`, and `dispatchOperations(calls, options)`.
Single calls use the actual host state, matching named single-tool semantics;
batches stage pluginless candidates and reject transaction metadata. All share
validation/tracking. Options require the read's snapshot. Reuse existing staging semantics:
any staging failure publishes nothing, success dispatches once, and readback
returns the actual host document. New reference-based HTTP single calls and
batches use POST `/execute`; one call is a one-element batch with the same
plugin-state and metadata restrictions. Existing named-tool routes remain only
for explicitly registered named tools, with no operation-registry bypass adapter.

Retain snapshot requirements and existing reference invalidation rules. Resolve
each receiver again immediately before its call. No relabeling between calls,
no label resurrection, and no client-controlled continuity effects. Newly
created nodes/marks become addressable in the returned snapshot; result aliases
within the batch remain deferred.

## Document root

Label the actual document root `@d1`, not both `@d1` and `@n1`. Other nodes use
`@n1`, `@n2`, ... in traversal order; marks retain `@m1`, `@m2`, ... . The root
does not consume the ordinary node counter. Labels remain snapshot-scoped output
metadata, never schema attributes.

Represent `@d1` internally as the root node occurrence, using its empty path.
Node selectors and `refs.node` accept it. Its content edges remain valid; it has
no before/after edges. It cannot be removed or given siblings. Document tools
can expose child insertion and other meaningful root operations.

Update labeled-response schemas so only the root has `@d1`, recursive children
have node labels, and `@d2` is invalid. Update selectors, tracker/effect validation,
error contracts, generated types, fixtures, and examples together. Unchanged
reads retain snapshot scope; the namespace change does not imply durable IDs.

## Relative node creation and removal

Provide `insertBefore`, `insertAfter`, `prependChild`, and `appendChild` where
applicable, plus `remove`. They derive positions internally from the receiver.
Leaf nodes cannot receive children; root cannot receive siblings. Treat non-leaf
atoms as opaque to generic child editing unless their definition opts in.
Basic leaf/root presets suppress meaningless inherited operations in discovery;
content-dependent placement remains a runtime check.

Creation has two gates:

1. The receiver's operation permits inserting at that location.
2. The requested type is registered and its creation behavior accepts the input.

Give node definitions an inheritable creation handler and input schema. Generic
creation accepts declared attributes and supported content inputs; specialized
creation can supply defaults, validate combinations, or generate a subtree.
Basic textblocks can accept `text` for brevity. Defaulted schema attributes need
not be restated. Required attributes must be supplied or produced explicitly.

The implemented generic creator accepts optional `attrs` and either `text` or a
`content` array of `{ type, ...creationArgs }` descriptors. Text shorthand also
requires an enabled registered text creator. `createNode(type, args, location)`
is available in node-operation/creation contexts. Creators receive the immediate
parent `Node` and document position; for detached descendants, the parent is an
incomplete construction shell and the position is null. This supersedes T1's
resolved-parent creation context so nested creators need no invented references.

Do not expose arbitrary raw ProseMirror JSON import as a shortcut around these
gates. If child descriptors are accepted, resolve each through its registered
creation behavior. Trusted custom handlers may intentionally construct whole
subtrees; they own that semantic operation, and core still validates the result.

Check placement and content constraints against the real runtime schema. Generic
operations must not silently drop content, replace an incompatible parent, or
invent filler nodes to make a requested edit fit. Removal that would make the
parent invalid fails; a custom operation can explicitly define replacement or
normalization. Reference continuity follows actual effects, not identical JSON.

## Text selection and atomic nodes

Support whole-receiver targets and text matching within a receiver. Callers do
not submit absolute positions or count character offsets. Export shared selector
schemas and a core resolver for matching; operation definitions choose whether
they accept a whole target, a match, an edge, or some combination.

```json
{
  "text": "approved",
  "occurrence": 2,
  "before": "was ",
  "after": " yesterday"
}
```

Matching rules:

- `text` is nonempty, exact, case-sensitive text. No Unicode/whitespace
  normalization, regular expressions, or application-rendered text extraction.
- `occurrence` is a positive integer, defaults to 1, and selects the Nth
  qualifying match in document order within the receiver. Count non-overlapping
  matches left to right, after applying optional context constraints.
- `before` and `after` constrain immediately adjacent text in the same searchable
  run. They are context, not part of the edited range.
- Build runs across adjacent text nodes with different marks, maintaining a
  mapping to ProseMirror positions. Never concatenate across textblock boundaries
  or atoms, including hard-break nodes.
- A non-leaf atom is opaque too. Its descendants can have labels for inspection,
  but searching the atom or a containing scope does not descend into it. A custom
  operation can define explicit access to its contents.
- Missing text or an unavailable occurrence fails without editing. Do not
  silently select a different occurrence. No implicit match-all behavior.
- Resolve against the current staged document, not the original batch snapshot.
  Earlier edits can change which phrase is the Nth occurrence.

For `Hello [mention @Alex] welcome`, `Hello` and `welcome` are searchable; `Alex`
inside the atom and `Hello welcome` across it are not. Image alt text is data,
not searchable document text. Positions and Unicode indexing stay internal.

Whole-receiver marking of a text node covers its text; a textblock covers its
inline content, including inline atoms. Direct atom marking targets the atom
itself, not its internal content. Other receiver kinds require explicitly
supported behavior. Fail if required targets cannot accept the mark rather than
silently applying to a subset. Keep generic text replacement within text;
whole-textblock replacement fails if it would remove atoms. Deleting an atom
uses its node operation. Cross-atom/cross-block substring selection is deferred.

## Marks and validation ownership

`applyMark` on a node selects the content and resolves the requested mark type.
Require that mark to be registered with enabled application behavior. Its
inheritable application handler/input schema validates attributes, checks the
resolved targets, and constructs the transformation. The node receiver can
restrict or remove `applyMark` too. Updating an existing `@m` dispatches through
its mark definition, including overrides of `setAttrs` or `remove`.

Generic attribute updates are patches: preserve unspecified attributes, reject
unknown attribute names before ProseMirror construction can discard them, and
validate the complete resulting attributes with the runtime schema validators.
Defaults apply during creation; an omitted patch field is not a reset.

Generic marking respects schema mark permissions and exclusions. Document when
applying a mark removes an excluded mark; track those invalidations. Existing
mark references still identify one occurrence on one owner, not a visually
continuous span. Removing that occurrence does not remove every equal mark in
the paragraph. Attribute replacement can declare validated continuity effects
when one same-type occurrence survives; splitting/merging remains conservative.

Validation layers are argument shape, receiver applicability, requested-type
creation/application checks, custom semantic checks/transformation, and final
transaction/document checks. Inherited operation overrides cannot bypass core's
common validation boundary. Keep all handlers synchronous and free of external
writes so failed staging can be discarded.

For example, an approval-card definition can remove `setAttrs` and add `approve`.
`@n12 setAttrs` then fails; `approve` can validate a status transition and update
attributes and content together. Generic sibling insertion must use that type's
creation rules if asked to create an approval card.

Per-type operation restrictions do not prevent every indirect edit: replacing or
removing an ancestor can affect restricted descendants, and trusted custom tools
can build arbitrary transactions. Hard application-wide invariants require host
transaction policy across editing paths. Do not claim this registration model
provides that policy; a general policy framework is deferred.

## Discovery, server, and CLI

Keep schema discovery available for all schema types. Add operation discovery
for registered node/mark types and for a snapshot-scoped receiver. Return the
effective operations after inheritance/removals, descriptions, argument JSON
Schema, and creation/application input descriptions where relevant. Distinguish
an unregistered schema type from a type registered with no operations.

Receiver discovery uses the snapshot check and reports the resolved kind/type.
It describes capabilities, not guaranteed success: current-content and semantic
checks remain authoritative at execution. Discovery never executes edit handlers
or promises to evaluate arbitrary custom preconditions.

Type drilldowns now include `tool: { status, description?, operations, create }`
for nodes or `tool: { status, description?, operations, apply }` for marks. Status
is `registered`, `unregistered`, or `schema_mismatch`; non-registered states expose
empty operations and null lifecycle descriptions, preserving schema reads after
schema replacement. Handler descriptors contain `description?` and a required
nullable `inputSchema`. An enabled handler with an unrepresentable input has a
nonnull descriptor and null schema; a disabled/absent lifecycle is null.

Local receiver discovery is `core.readOperations(target, { snapshot })`, returning
`{ snapshot, target, kind, type, tool: { status, description?, operations } }`.
It resolves the actual type and shares execution's snapshot/registry checks;
root receiver discovery omits core's always-forbidden removal/sibling operations.
Lifecycle inputs remain in type drilldowns. Returned data is detached and
predicates/handlers are not executed. JSON Schema is informational; runtime
validation and applicability remain authoritative.

The receiver route is GET
`<basePath>/operations/:target?snapshot=SNAPSHOT`, with URL-encoded target and
snapshot, and CLI `pmrest get operations '@n12' --snapshot SNAPSHOT`. Existing
schema drilldowns forward type descriptors. Named-tool discovery remains a
separate resource; type operations are
never flattened into unguarded global names.

CLI syntax:

```sh
pmrest get
pmrest get operations '@n12' --snapshot SNAPSHOT
pmrest run '@n12' setAttrs --snapshot SNAPSHOT --args '{"level":2}'
pmrest run '@n12' applyMark --snapshot SNAPSHOT --args '{"type":"bold","match":{"text":"approved","occurrence":2}}'
pmrest run '@m3' remove --snapshot SNAPSHOT --args '{}'
pmrest run '@d1' appendChild --snapshot SNAPSHOT --args '{"type":"paragraph","text":"Hello"}'
pmrest run-batch --file batch.json
```

The CLI parses tokens/JSON, sends structured calls, and prints results. It does
not load ProseMirror, evaluate inheritance, infer a schema type from a label, or
resolve text matches locally. Keep existing connection flags and prefix support.
Never attach a newly fetched snapshot to older labels automatically.

Extend Zod contracts through the existing TS -> Quicktype -> Go pipeline. Use
strict new call shapes and explicit named-call distinction during migration;
malformed reference calls must not fall back to named-tool execution. Preserve
JSON values and reserved keys. Define structured errors for unregistered types,
unavailable operations, unsupported creation/application, and missing matches,
alongside existing argument, reference, snapshot, schema, and transaction errors.
Batch errors retain the zero-based call index and include target/operation data.

## Basic definitions

Use [ProseKit's basic bundle](https://github.com/prosekit/prosekit/blob/master/packages/basic/src/index.ts)
as a feature checklist, not a runtime dependency. `@pmrest/tools-basic/nodes`
and `@pmrest/tools-basic/marks` export opt-in factories bound to host schema names. Factories must not install schema
types or assume that every host uses names such as `bold` rather than `strong`.
Most factories should reuse generic operations; add specialized behavior only
when semantics differ. Discover available methods and creation inputs per type.

| Definitions                                  | Initial behavior                                                                                                                          |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Document                                     | Relative child insertion; no remove or sibling operations                                                                                 |
| Text                                         | Edge/match insertion, matched or whole text replacement, removal, marks; no generic text-node creation through `schema.nodes.text.create` |
| Paragraph                                    | Text insertion/replacement, attributes, relative creation/removal, marks                                                                  |
| Heading                                      | Paragraph-like behavior with runtime-validated heading attributes                                                                         |
| Code block                                   | Text editing and declared attributes; respect mark/content constraints                                                                    |
| Image                                        | Relative creation/removal, declared attributes, marks if applicable; no generic child editing                                             |
| Hard break, horizontal rule                  | Relative creation/removal and declared attributes; applicability follows inline/block schema rules                                        |
| Bold, italic, underline, strike, inline code | Apply to node/text matches, remove/update existing occurrences, honor exclusions                                                          |
| Link                                         | The same mark operations with host-defined link attribute validation                                                                      |

Relative sibling operations are inherited where valid, including on atoms.
Mark application to any supported atom is whole-node application. Image creation
uses existing URLs/asset IDs; uploads and other external writes are out of scope.
Text factories use ProseMirror text construction with its special requirements;
do not treat text like an ordinary node with empty content.

Blockquote creation, explicit wrap/lift operations, and block-type conversion
are implemented in T8 where source/destination behavior permits them. Conversions
validate destination content/attributes and fail without silently discarding content.

Lists and tables are subsequent dedicated increments. Lists need explicit schema
contracts/adapters: [ProseKit uses a flat-list model](https://prosekit.dev/extensions/list/),
which cannot be assumed for nested ProseMirror list schemas. Cover list kind,
indent/outdent, split, and task state only when the host schema supports them.
Tables need cell/row targeting, rectangular-selection semantics, and rowspan/
colspan validation; see [ProseKit's table operations](https://prosekit.dev/extensions/table/).

Exclude keymaps, gap cursor, virtual selection, Mod-click prevention, rendering,
syntax highlighting, and other editor UI behavior. Defer history undo/redo until
host plugin-state/metadata integration is designed. Prefer explicit apply/remove
operations over toggles with mixed-selection semantics.

## Implementation milestones

T1-T8 are **complete**. The detailed contracts above remain authoritative.
Use these stable IDs when choosing the next implementation task, and update a
milestone's status only after its completion checks pass.

| ID  | Deliverable                                                      | Depends on           |
| --- | ---------------------------------------------------------------- | -------------------- |
| T1  | Define and register inherited node/mark tools                    | Existing named tools |
| T2  | Execute receiver operations locally, including `@d1` and batches | T1                   |
| T3  | Generic node operations with type-owned creation                 | T2                   |
| T4  | Text matching and type-owned mark operations                     | T3                   |
| T5  | Discover effective operations and their arguments                | T4                   |
| T6  | Use the new model through HTTP and the actual CLI                | T5                   |
| T7  | Expand the common node/mark factory collection                   | T6                   |
| T8  | Blockquote operations and explicit block conversion              | T7                   |

### T1: Definitions and registration

Status: **complete**. Added `defineNodeTool`, `defineMarkTool`,
`defineNodeOperation`, `defineMarkOperation`, `defineNodeCreation`, and
`defineMarkApplication`, with explicit core registration and an internal
schema-bound registry. Sixteen focused tests cover inheritance, overrides,
removals, lifecycle contracts, mutation, invalid inputs, custom schema behavior,
reserved names, schema replacement, getter-defined behavior, method receivers,
and isolation from named-tool execution.
At T1 completion, all 126 Vitest tests, both Go suites, lint/formatting,
generated-contract checks, typechecking, Go vet, and the build passed.

Deliver typed operation, node-tool, and mark-tool definition helpers and
`createCore` registration options. Establish single-base inheritance, whole
operation overrides, explicit removal, and inheritable creation/application
contracts. Resolve immutable registries bound to the actual schema. Finalize the
public helper names with this increment.

Touches: core definition helpers/exports and registration; core unit tests and
consumer-facing registration documentation. Use test-only base definitions and
custom approval-card/mark definitions; generic shipped behavior comes in T3/T4.

Done when:

- Tests show inherited, overridden, removed, and newly added operations resolve
  correctly, including changed argument schemas and disabled lifecycle behavior.
- Duplicate bindings, missing schema types, incompatible bases, cycles, and
  malformed definitions fail clearly. Safe lookup handles reserved names.
- Effective definitions remain stable after input mutation. A later schema
  replacement cannot silently rebind the registry.
- Existing named-tool execution stays working; no receiver operations are
  implicitly installed or exposed under global aliases.

### T2: Receiver execution, batches, and document reference

Status: **complete**. Added the three local operation APIs, `OperationCall` and
`OperationBatchError`, a shared named/receiver validation and batch path, and
`target` alongside the typed receiver in handler context. The root is `@d1`;
children start at `@n1`. Root-only read contracts, selectors, continuity effect
validation, TS/Go artifacts, fixtures, and existing named CLI examples are
migrated. Fourteen operation tests plus protocol and migrated regression coverage
verify receiver lookup, removed methods/no fallback, exact atom marks, snapshots,
rollback, continuity, root constraints, plugins/metadata, and actual host readback.
At T2 completion, all 142 Vitest tests, both Go suites, lint/formatting,
generated-contract checks, typechecking, Go vet, and the build passed. Receiver
HTTP/CLI submission and operation discovery remain T5/T6.

Deliver the structured `{ target, operation, args }` call and local transaction/
dispatch APIs, typed receiver context, and common execution pipeline. Introduce
`@d1`, renumber ordinary node labels, and extend selectors and tracking. Finalize
the local API names here. Execute test-only operations to prove the mechanism
without depending on the full basic collection or new HTTP routes.

Touches: core execution, labeling, reference resolver/tracker, protocol schemas,
generated TS/Go artifacts, label fixtures, and affected examples/tests. Existing
HTTP/CLI flows must accept the new read labels even before T6 adds operation input.

Done when:

- The correct node/mark definition is chosen from the resolved receiver, with
  no named-tool fallback. Removed methods and unregistered receivers fail.
- `@d1` appears only on the root, works with custom top-node names, and has valid
  content edges but no sibling edges. Root removal is unavailable.
- Snapshot checks, surviving references, deletion/split invalidation, and
  validated continuity effects work through receiver-based batches.
- A later failure dispatches nothing; success dispatches once. Existing plugin/
  metadata restrictions and actual host readback guarantees are preserved.

### T3: Generic node behavior and controlled creation

Status: **complete**. Added the generic node base and document/text/paragraph
factories, attribute patches, relative insertion/removal, and edge text insertion.
Core provides registered creation and an attribute-name check against the
compiled schema. Every descriptor and text shorthand goes through the requested
creator, with no missing/disabled fallback. Creators receive their immediate
parent and nullable detached position, and may supply custom defaults and
transformations. Exact replacement steps reject placement that would need
fitting or filler. Generic atom interiors stay opaque; applications can override
operations explicitly. The legacy named `insertText` remains separately opt-in
until T6 and does not consult these node policies.

Twenty-one new tests cover default/custom schema names, required/unknown attributes,
reserved keys, non-JSON values and inherited declarations, defaults/transforms,
both creation gates, nested descriptors, text construction/marks, atom interior
and exterior rules/overrides, reference continuity, rollback, invalid
creators/locations, and CommonJS hosts.
All 163 Vitest tests, both Go suites, lint/formatting, generated-contract checks,
typechecking, Go vet, and the build pass. Text matching and marks are delivered in T4 below;
receiver discovery and HTTP/CLI work remain T5/T6.

Deliver the generic node base and initial document/text/paragraph factories in
`tools-basic`. Add attribute patches, relative sibling/child insertion, removal,
and edge-based text insertion. Implement creation through the requested type's
handler and input schema, including custom creation defaults/transformation.

Touches: basic factories/exports, shared core creation support where needed,
strict argument schemas, and local unit/reference-tracking tests. Keep legacy
`insertText` available for the existing example until T6 migrates it; never route
new receiver operations through that legacy handler.

Done when:

- Both receiver permission and requested-type creation permission are required.
  Disabled creation, including nested descriptors, has no generic fallback.
- Attribute patches preserve omitted fields and reject unknown names/invalid
  complete values before construction can discard data.
- Invalid placement or removal of required content fails without silent filler,
  dropping content, or parent conversion. Root/leaf presets hide invalid methods.
- Atom interiors remain opaque; text creation uses the proper text constructor.
  An approval card can permit a custom action while rejecting `setAttrs`.

### T4: Text matching and mark behavior

Status: **complete**. Added shared `TextMatchSelector` Zod/TS/Go contracts and
resolvers for whole targets and exact first/Nth matches, with immediate context
filters and non-overlapping qualifying order. UTF-16 positions remain internal;
search spans formatting boundaries and stops at blocks/opaque atoms. Basic nodes
now expose `replaceText` and `applyMark`. Replacement uses registered text
creation and cannot discard atoms. `genericMark` supplies gated application and
occurrence-only `setAttrs`/`remove`. Application preflights every target, honors
permissions/exclusions, and marks non-leaf atoms without changing descendants.
Custom application arguments/transformations and disabled behavior use the same
registry. `ResolvedMark.ownerRef` supports validated patch continuity when an
exact owner survives; splitting/merging remains conservative.

Twenty-seven new tests cover Unicode/context/order, formatting boundaries,
whole/matched replacement, creation gates, bold/link and marked atoms, custom
application, permission/exclusion failures, reserved attributes, occurrence-only
patch/removal, batch continuity/invalidation/rollback, and CommonJS hosts. Shared
Zod and Go fixtures also cover full and minimal text selectors. Receiver discovery
and HTTP/CLI commands remain T5/T6; concrete mark factories remain T7.

All 190 Vitest tests, both Go suites, lint/formatting, generated-contract checks,
typechecking, Go vet, and the build pass.

Deliver the shared match selector/resolver, text replacement, generic mark base,
node `applyMark`, and existing-mark attribute/removal operations. Include minimal
bold/link and marked-atom fixtures; broad mark factories follow in T7. Applying
a new mark must invoke the requested mark definition's enabled behavior.

Touches: core matching helpers/selectors, protocol generation for shared
selectors, basic node/mark operations, and text/atom/batch tests.

Done when:

- Whole targets and exact first/Nth matches work, with context filtering and
  deterministic non-overlapping match order. Missing occurrences fail.
- Matching spans text-node formatting boundaries and handles Unicode correctly,
  but never searches atom internals/attributes or crosses atoms/textblocks.
- Whole-node marking works on supported inline atoms, including non-leaf atoms.
  Generic text replacement never silently deletes atoms.
- Custom mark validation/application runs; disabled application cannot be
  bypassed by generic `applyMark`. Permissions and exclusions are respected.
- Updating/removing `@m` affects its occurrence only. Text/mark splitting follows
  tracking rules, and later calls match against the current staged document.

### T5: Operation discovery

Status: **complete**. Core type drilldowns now include effective tool descriptors,
creation/application inputs, and explicit registration state. Added
snapshot-scoped `readOperations` for existing receivers. Discovery and dispatch
share the resolved registry, so inheritance, removals, overrides, and disabled
behavior agree. Root receiver operations reflect core's hard restrictions.
Schema reads survive a replacement schema with `schema_mismatch`; receiver
operation discovery rejects the mismatch. Input JSON Schema is detached,
input-oriented, and null when unrepresentable; discovery invokes no handlers or
validation predicates. Added shared response contracts, generated TS/Go artifacts,
and serialization fixtures. The receiver route/CLI syntax is finalized above;
its adapters remain T6.

Thirteen focused tests cover effective definitions, lifecycle schemas, unregistered
and empty registries, root/text/marked-atom receivers, snapshot/schema errors,
no handler/predicate execution, unsupported inputs, and detached reserved-key
responses. Regression tests also ensure discovery never evaluates default,
prefault, fallback, or lazy callbacks, including nested schemas and named tools;
these inputs retain enabled behavior but report null schemas. Literal defaults
are conservatively opaque as Zod exposes them through the same getter. Shared
Zod/Go fixtures cover response variants and lifecycle inputs.

All 209 Vitest tests, both Go suites, lint/formatting, generated-contract checks,
typechecking, Go vet, and the build pass.

Deliver core discovery for registered schema types and snapshot-scoped
receivers. Describe effective operations, overridden input schemas, and
creation/application inputs using the same resolved definitions as execution.
Finalize response contracts and the receiver discovery route/CLI spelling for
T6; add the Zod schemas and regenerate protocol artifacts now.

Touches: core discovery, schema drilldowns, protocol schemas/generated artifacts,
shared fixtures, and discovery tests. HTTP handlers and CLI commands land in T6.

Done when:

- Inherited methods are visible, removed methods are absent, and override
  descriptions/arguments match what execution will accept.
- Unregistered types differ from registered types with no operations. All schema
  types remain inspectable, regardless of tool registration.
- Receiver discovery requires the correct snapshot and resolves the actual type.
- Discovery runs no handlers or custom validation predicates, returns detached
  data, and describes unrepresentable argument schemas without claiming success.

### T6: HTTP, CLI, and example migration

Status: **complete**. Added GET `/operations/:target?snapshot=ID`, CLI
`get operations REF --snapshot ID`, and `run REF OPERATION --snapshot ID --args JSON`.
Receiver execution posts a one-element or multi-call `ExecuteOperationsRequest`
to `/execute` through `dispatchOperations`; singles share staged batch semantics.
Each envelope uses receiver calls or explicitly named calls, never a mixture of
shapes; mixed node/mark receiver batches are supported. No malformed receiver
call can fall through to a named handler. Execution errors retain `callIndex`,
`target`, `operation`, and reference details without private messages.

The example now installs node/mark definitions. Removed the shipped legacy
`insertText` export; a test-only named text tool keeps explicit named compatibility
coverage. The harness accepts type definitions and host plugins and can feed
stdin batches. Added real-CLI flows at default/custom/root prefixes for discovery,
text insertion, first/Nth text marking, leaf/non-leaf atom marking, relative
creation, custom approval and forbidden attribute edits, stale context, batches,
rollback, reserved keys, and actual host filter/append readback. Named single
calls still see host plugins and allow metadata; receiver singles do not.
Shared Zod/TS/Go contracts and serialization fixtures cover execution requests.

All 225 Vitest tests, both Go suites, lint/formatting, generated-contract checks,
typechecking, Go vet, and builds pass. The migrated example also passes a real
CLI read/discovery/insertion smoke test. Stdin harness coverage includes early
child rejection without unhandled broken-pipe errors.

Deliver reference-operation submissions through `/execute`, operation discovery
routes, CLI receiver commands, and indexed error reporting. A CLI single call
uses the same staged contract as a batch. Migrate the example and remove the
shipped legacy `insertText` export/usage once its new path works end to end.
Keep intentionally registered application-wide named tools supported, with
strictly distinguished call shapes and no receiver fallback.

Touches: vanilla server, Go CLI, shared contracts/codecs/fixtures, real-CLI harness
scenarios, example setup, and package/root documentation.

Done when actual CLI tests prove:

- Read -> receiver discovery -> edit -> changed snapshot works for text insertion,
  first/Nth text marking, direct atom marking, and relative node creation.
- A custom approval action works, its disabled `setAttrs` fails, and malformed
  reference calls cannot fall through to named-tool execution.
- Mixed batches preserve surviving references; a later error publishes nothing
  and identifies its call index, receiver, and operation.
- Default/custom/root prefixes work. Generated Go serialization preserves JSON
  values and reserved keys. Stale labels are never silently rebound or retried.
- Host filtering/appended changes are reflected in readback, and existing named
  single-call semantics remain supported and documented.

This is the first end-to-end milestone for the new model; T1-T5 are local
foundations, with existing CLI flows kept usable throughout.

### T7: Common basic definitions

Status: **complete**. Added heading, code block, image, hard break, horizontal
rule, bold, italic, underline, strike, inline code, and link factories alongside
document/text/paragraph. Each binds the requested host schema name and reuses
inherited behavior. Leaf presets suppress child editing/replacement and expose
only exterior text edges. The horizontal-rule block preset also suppresses text
insertion and mark application. Image applicability follows inline/block schema
flags. Runtime validators and mark permissions/exclusions retain ownership; the
factories install no types, impose no heading/URL policy, and infer no aliases.
The example now uses the bold/link factories with its actual `strong`/`link` names.

Twenty-nine focused unit tests exercise every factory with default/alternate
names, creation/application, discovery, validation failures, patches/removal,
root/text/leaf differences, code-block permissions, block images, schema-owned
exclusions, and consumer operation/creation/application overrides. Three real-CLI
scenarios cover mixed relative creation/removal, attributes, formatting, surviving
references, rollback, and new targets addressed only after receiving their labels.
Override discovery and execution agree through the CLI as well as core.

All 257 Vitest tests, both Go suites, lint/formatting, generated-contract checks,
typechecking, Go vet, and builds pass. The built example also passes discovery
of its `strong` binding and link application through the real CLI.

Deliver the full initial [basic definition collection](#basic-definitions):
heading, code block, image, hard break, horizontal rule, bold, italic, underline,
strike, inline code, and link, alongside the document/text/paragraph factories.
Use inherited generic behavior wherever possible and bind factories explicitly
to the host's schema names. No schema types are installed by these factories.

Touches: basic factories/exports/README, representative schema fixtures, core
execution/discovery tests, and a small set of mixed real-CLI scenarios.

Done when:

- Each factory has meaningful creation/application, operation discovery, and
  positive/rejection coverage. Root, leaf, text, and atom differences are explicit.
- Alternate schema names and custom validators work; heading levels, code-block
  mark restrictions, required image attributes, and link patches follow the host.
- Mixed batches exercise attributes, relative creation/removal, formatting, and
  surviving references. New content is targeted only after a returned read.
- A consumer can derive a basic definition, override or remove one operation,
  and observe the change through both discovery and execution.

### T8: Structural block operations

Status: **complete**. Added `createBlockquoteTool`, inherited `wrap`, `lift`, and
`convertTo`, and source-aware registered creation. All edits use exact structural
steps; preserved children never rerun creation. Destination creator inputs,
custom validation, disabled creation, and final preservation checks apply.
Sixteen unit tests and three real-CLI scenarios cover default/alternate schema
names, contiguous sibling selections, split/removed wrappers, retained descendant
references, creator rejection, node/inline marks, shared attributes, incompatible
content, parent restrictions, isolating/atomic boundaries, and batch rollback.
CommonJS-host coverage includes single/batched wrapping and mixed structural
edits that preserve marked text, atoms, attributes, and descendant references.
The example registers heading/blockquote and supports all three structural commands.

All 276 Vitest tests, both Go suites, lint/formatting, generated-contract checks,
typechecking, Go vet, and builds pass. The built example also passes blockquote
discovery and a wrap/lift/conversion batch through the real CLI, preserving its
formatted text and mention atom.

Implementation contracts:

- `@block wrap { type, args?, targets? }` wraps the receiver, or an explicit
  nonempty ordered list of contiguous sibling node selectors (`{ ref }`). The
  first target must be the receiver. `args` is passed to the destination's
  registered creator (default `{}`), for example `{ attrs: { cite: "source" } }`.
  Only the requested wrapper is created: no inferred wrappers or filler.
- `@block lift { targets? }` lifts the same kind of selection exactly one parent
  level. It can split that parent, preserving its attributes and remaining
  children. If the immediate outer parent cannot accept the content, fail rather
  than searching for a more distant destination. A top-level block cannot lift.
- `@block convertTo { type, args? }` changes one non-atomic, non-leaf block while
  retaining its exact content and node marks. Generic creation preserves shared
  declared attributes, applies supplied destination attributes as patches, and
  uses destination defaults for new fields. Source-only attributes belong to the
  old type and are omitted. Incompatible marks/content fail rather than being
  stripped or normalized. There is no implicit newline/hard-break conversion.
- Wrapping/lifting can move an opaque block atom as a whole; structural operations
  cannot enter an atom. Existing isolating nodes cannot be moved or converted by
  these generic operations, and lifting cannot cross an isolating parent.
  Wrapping/conversion inside an isolating container is allowed. The root cannot
  wrap, lift, or convert. Inline receivers reject structural block operations.
- `NodeCreationContext.source` optionally supplies the preserved nodes for a wrap
  or the original node for a conversion. The existing registered `create` handler
  still parses the supplied arguments and runs; disabled/unregistered creation
  fails. Custom creators must explicitly use this source, returning identical
  content (and identical node marks for conversion), or the operation fails.
  Generic creation supports this context but rejects simultaneous `text` or
  `content` descriptors. No child creation handlers rerun for preserved content.
- Wrap/lift preserve moved descendants through ProseMirror gap mappings. A
  removed or split wrapper loses its label; a type-changing conversion loses the
  old receiver label while exact descendants remain available. New/split nodes
  receive labels only on readback. Invalid later targets roll back the batch.

Deliver blockquote creation, explicit wrap/lift operations, and block conversion.
Specify their receiver/input contracts before adding handlers. Destination
creation/conversion behavior must participate; generic conversion must not
provide a route around a specialized destination type's rules.

Touches: basic structural factories/operations, relevant core shared helpers,
structural fixture/reference tests, discovery, and CLI integration examples.

Done when:

- Valid wraps/lifts/conversions preserve intended text, marks, and attributes;
  incompatible content or forbidden destination types fail without data loss.
- Root, isolating boundaries, and opaque atoms follow documented applicability.
  Any multi-node input uses explicit references rather than character positions.
- Deleted, replaced, split, and ambiguous targets follow existing reference
  rules; a later invalid reference rolls back the entire staged batch.

Lists and tables follow T8 in the separate [list and table plan](list-and-table-tools.md).
That plan selects the standard container/item list model for supplied tools,
leaves custom list schemas to opt-in consumer definitions, and specifies table
geometry, rectangular targeting, and merged-cell milestones. All of that work
remains planned; it is not a hidden completion requirement for T1-T8.

### Completion checks for every milestone

Keep exports, callers, examples, fixtures, generated contracts, and documentation
consistent with the functionality that actually landed. Mark completed work and
record material remaining limits here. Do not claim a whole milestone complete
because only its types or happy-path example exists.

Code milestones must pass `npm run check`, `npm run vet:go`, and `npm run build`:
lint/formatting, generated-contract drift, typechecking, Vitest, Go tests/vet, and
build output. Use the existing Vitest/test-builder/server/real-CLI harness. No
second test framework or placeholders for later milestones are needed.

A docs-only planning change needs documentation/link review, not a runtime
regression run.

## Deferred scope

Multiple inheritance, per-instance definition registries, arbitrary text offsets,
cross-atom/cross-block phrase selection, inferred rendered atom text, match-all,
new-target aliases, durable references, automatic rebasing/retries, asynchronous
tool execution, general transaction policy, persistence, uploads, history, and
editor interaction features are not part of the initial implementation.
