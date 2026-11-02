# @pmrest/core

A network-free document API over an application's current ProseMirror `EditorState`.

```ts
import { createCore } from "@pmrest/core"
const core = createCore({ getState: () => editorState })
const snapshot = core.read()
const overview = core.readSchemaOverview()
const nodes = core.listNodeTypes()
const node = core.readNodeType("paragraph")
const marks = core.listMarkTypes()
const mark = core.readMarkType("link")
```

Reads capture the getter's current document once and return `{ snapshot, document }`.
`document` preserves ProseMirror JSON, adding `$ref` directly to each node and
mark occurrence. The root is `@d1`; other nodes use `@n1`, `@n2`, ... in traversal
order, starting with the first child. `@m1`, `@m2`, ... label marks on each node
before traversing children. Text and atomic nodes receive labels, including the
children of non-leaf atoms. Labels identify
occurrences: shared immutable nodes or equal marks at different paths get
different labels. Attributes, including application `$ref` keys, are preserved.

`snapshot` is opaque, stable for an unchanged observed document, and renewed on
an observed document change. Selection or plugin-state updates alone do not
change it. Observing A, then B, then A creates distinct scopes. The pair
`(snapshot, $ref)` scopes a label; labels alone do not promise durable identity.
Scopes are local to this core lifetime and are not persisted revisions.

The returned JSON is detached from the document state. It is the default read
format, with no raw read mode. Verify source content using `state.doc.toJSON()`.
Core retains the snapshot's source document and path index for tool resolution.
See [stage 1 labeling](../../docs/document-labeling.md) and
[reference-based editing](../../docs/reference-targeting.md).
The application supplies its ProseMirror runtime through the peer dependency.

Schema operations also call the getter afresh. Lists preserve declaration order;
details expose attributes, exact content expressions, groups, resolved mark
permissions/exclusions, and effective behavior. Results are detached from the
runtime schema. Missing types throw the exported `UnknownSchemaTypeError`, whose
`kind` is `node` or `mark` and `typeName` is the requested name.

Attribute discovery includes inherited declarations and uses defaults captured
when ProseMirror compiled the schema, without reevaluating default getters.
JSON-compatible proxy defaults are copied into plain JSON data; accessors,
serialization hooks, and custom validators are not executed during that copy.

Attribute defaults always have `kind` and `value`. `none` and `unrepresentable`
carry null; `json` carries the actual default, which may also be null. Validation
descriptors have `kind: "none"`, `kind: "type"` plus an `expression`, or
`kind: "custom"`. DOM hooks and arbitrary spec metadata are omitted. Discovery
does not run validators or guarantee that an edit fits a particular position.

The `./protocol` export contains Zod wire schemas and inferred TypeScript types.
`ReadDocumentResponseSchema` checks the envelope and recursive labeled node/mark JSON;
it is not a substitute for the application's ProseMirror schema. The command
envelope is reserved for future editing work.

## Tools

Tools are opt-in definitions with a name, optional description, Zod input schema, and
synchronous `execute({ state, refs }, args)` handler returning a ProseMirror transaction.
Use `defineTool` to infer handler argument types from the input schema. Optional
common node/mark definitions live in `@pmrest/tools-basic/nodes` and
`@pmrest/tools-basic/marks`, respectively.

Definitions may also supply prototype methods, such as a class instance's
`execute` method. The helper preserves that handler and its original receiver.

```ts
import { createCore, defineTool } from "@pmrest/core"
import * as z from "zod"

const greet = defineTool({
  name: "app.greet",
  input: z.strictObject({ name: z.string() }),
  execute: ({ state }, { name }) => state.tr.insertText(`Hello, ${name}!`),
})
const core = createCore({
  getState: () => editorState,
  dispatchTransaction: (transaction) => {
    editorState = editorState.apply(transaction)
  },
  tools: [greet],
})
const { snapshot } = core.read()
core.dispatchTool("app.greet", { name: "Ada" }, { snapshot })
```

Registration defaults to no tools, rejects duplicate names, and snapshots the
definitions for this core instance. All execution methods require a final
`{ snapshot }` argument from a document read, even for tools without selectors.
Before parsing tool arguments or executing handlers, core captures fresh state
once and checks that the supplied snapshot and its source document are current.
Missing context throws `snapshot_required`; execution before any read throws
`snapshot_unavailable`; an obsolete identifier or changed host document throws
`stale_snapshot`. Selection-only updates and structurally equal copies of the
document remain valid. Only the current observed snapshot is retained.

`createTransaction(name, args, { snapshot })` parses arguments,
checks the returned transaction's base document, and checks its resulting
document against the schema. It returns the transaction without applying it.
The host applies it immediately to that state and handles editor plugin filtering
and publication. Durable drafts and host revision checks remain future work.

`dispatchTool(name, args, { snapshot })` creates and validates the transaction through the same
path, then calls the optional `dispatchTransaction(transaction)` callback once.
For a live editor, configure `transaction => view.dispatch(transaction)` and
`getState: () => view.state`. The callback owns application, plugin handling, and
publication, and updates the state returned by the getter. Missing callbacks
throw `ToolError` with code `dispatch_not_configured` before tool execution.
Invalid tool calls are never dispatched; callback errors propagate to the caller.
Dispatch is synchronous and returns void. `createTransaction` never dispatches.

`dispatchTools(calls, { snapshot })` stages an ordered batch and dispatches one combined
transaction only after all calls succeed:

```ts
core.dispatchTools([{ name: "app.greet", args: { name: "Ada" } }], {
  snapshot: core.read().snapshot,
})
```

Batch references keep their original meaning while positions and occurrence paths
are tracked through each step. Deleted and ambiguous references fail on later use
with `ToolReferenceError` (`reference_invalidated`, `ref`, `reason`) inside a
`ToolBatchError`. Surviving marks follow their owner and mark value even when mark
indexes change. No intermediate traversal labels are generated. Failed staging
leaves host state and the retained snapshot index unchanged.

Tools may return a transaction or a `ToolResult` containing `transaction` and
optional `referenceEffects`. Node effects use `{ kind: "node", ref, position }`;
mark effects add `kind: "mark"` and `markIndex`. Positions refer to the final
transaction document; null denotes root and is valid only for the `@d1` node
reference (or a mark owned by the root). Effects require matching types, unique
targets, and live mark owners, and cannot revive references lost in an earlier
call. Use effects for intentional replacement or mark-attribute updates. Invalid
effects fail with `invalid_reference_effect`. See the
[tracking plan](../../docs/reference-targeting.md#implemented-increment-batch-tracking)
for supported step IDs and continuity rules. Unsupported custom steps fail with
`unsupported_reference_tracking`; custom tools using supported steps work.

Each call sees the preceding result, including selection and stored marks.
The dispatched selection matches the final staged selection, including cursor
fallback after deletion and subsequent edits.
Positions use that intermediate document. Scroll requests are preserved. An empty
batch dispatches nothing; a dispatcher and valid snapshot are still required. Failed calls throw
`ToolBatchError` with a zero-based `index`, `toolName`, and the original `cause`.
Staging failures leave host state untouched, provided handlers avoid side effects.

Intermediate states have no plugins: tools that require plugin state are not
supported in batches. The host runs its normal plugin handling on the final
transaction once. Tool transactions with metadata are rejected with an
`unsupported_batch_metadata` cause until metadata merging has a defined policy.
Host dispatch errors propagate directly; core cannot undo state changes or side
effects made by the host callback before it throws. Plugin rejection/acceptance
is owned by the host, not confirmed by this void-returning API.

Handlers may compose multiple steps on one transaction. They should avoid
external side effects and must not publish state themselves. Argument parsing
failures throw `ToolInputError` with code `invalid_arguments` and the original
Zod error in `cause`, retaining its validation issues. Zod errors thrown later by
a handler or the host callback propagate unchanged as execution failures.
`ToolError` supplies stable `code` values for registration, lookup,
transaction errors, and tool-specific failures. Tool handlers remain trusted host
code. The vanilla adapter exposes single-tool and batch dispatch over HTTP. The CLI
uses `run NAME --snapshot ID --args JSON` and `run-batch --file PATH|-`. Core itself remains network-free.

## Node and mark definitions

T1-T8 of the [node and mark tools plan](../../docs/tool-extensions.md#implementation-milestones)
are implemented: define, register, and execute type-specific operations locally,
including controlled creation, text matching, and generic node/mark behavior from
`tools-basic`, its common factory collection, type/receiver discovery, and HTTP/CLI
receiver commands and structural block operations.
Registered type operations are not added to `listTools()` and cannot be executed
through the existing named-tool APIs.

`defineNodeOperation` and `defineMarkOperation` infer parsed argument types from
Zod schemas. Their handlers receive the usual `state` and `refs`, plus a typed
`receiver` (`ResolvedNode` or `ResolvedMark`) and its `target` label, and return a transaction or
`ToolResult`. For a host schema whose paragraphs declare a `note` attribute:

```ts
import * as z from "zod"
import { createCore, defineNodeOperation, defineNodeTool, ToolError } from "@pmrest/core"

const setNote = defineNodeOperation({
  input: z.strictObject({ note: z.string() }),
  execute({ state, receiver }, { note }) {
    if (receiver.position === null) {
      throw new ToolError("not_applicable", "A paragraph position is required")
    }
    return state.tr.setNodeMarkup(receiver.position, undefined, {
      ...receiver.node.attrs,
      note,
    })
  },
})
const base = defineNodeTool({ operations: { setNote } })
const paragraph = defineNodeTool({ type: "paragraph", extends: base })
const core = createCore({
  getState: () => editorState,
  dispatchTransaction: (transaction) => {
    editorState = editorState.apply(transaction)
  },
  nodeTools: [paragraph],
})
core.dispatchOperation(
  { target: "@n1", operation: "setNote", args: { note: "Reviewed" } },
  core.read(),
)
```

Use `defineMarkTool` and `markTools` for marks. A definition binds the actual
schema name, not an inferred alias. Bases may omit `type`, but only definitions
with an existing schema type can be registered. Nothing is installed by default.

An omitted operation inherits; a replacement supplies the whole handler/input
schema/description; `false` removes it. For example,
`defineNodeTool({ type: "paragraph", extends: base, operations: { setNote: false } })`
disables the inherited operation. Descendants do not fall back to the removed
handler. Node bases cannot extend mark bases or vice versa. Inheritance is
resolved and snapshotted by the helpers and revalidated at registration; no
JavaScript class inheritance is required.

`defineNodeCreation` defines a node-producing handler for `create`. It receives
`state`, `refs`, the requested `NodeType`, immediate parent `Node`, internal
`position` (nullable for detached children), and recursive `createNode` helper.
`defineMarkApplication` defines a transaction-producing
handler for `apply`; it receives `state`, `refs`, the requested `MarkType`, and
resolved `from`/`to` bounds and `targets` (inline occurrences with their node,
parent, position, and selected bounds). Atom targets are opaque, including non-leaf
atoms. Each has a Zod input schema and optional description.
These fields inherit, override, or disable with `false`, just like operations.
Creation and mark application execute through the requested type's registered
behavior. Generic implementations live in `tools-basic`.

Node-operation and creation contexts provide
`createNode(type, args, { parent, position })`, which selects the requested type's
registered creation handler, validates its arguments, and checks its returned
node. No missing/disabled creation handler falls back to generic construction.
The creation parent is now an immediate ProseMirror `Node`, rather than T1's
resolved occurrence. `position` is the document insertion point or null for
detached descendants, whose parent may be an incomplete construction shell.
The `NodeCreator` and `NodeCreationLocation` types describe this contract.

Structural operations can also pass `source` in the location/context. The
exported `NodeCreationSource` is `{ kind: "wrap", nodes: readonly Node[] }` or
`{ kind: "convert", node: Node }`. The existing requested type's creator parses
arguments and runs normally; there is no alternate construction fallback. Core
requires the returned content to equal the original nodes (wrap) or original
node content (conversion), and conversion node marks to remain identical.
Otherwise it throws `content_not_preserved`. Custom creators must explicitly
handle `source` or reject it. This lets creators control structural creation
without rebuilding existing children or bypassing their destination policy.
See [basic structural operations](../tools-basic/README.md#structural-blocks).

Node-operation contexts also provide `applyMark(type, args, { from, to })`. It
requires an enabled registered application handler, parses its arguments, resolves
inline targets, and delegates to that handler. Return its transaction or
`ToolResult` through the operation so core performs the usual transaction and
reference validation. Bounds are internal implementation details; basic receiver
operations derive them from references and text matches. Custom handlers own
semantic checks; `genericMark` preflights parent permissions and mark exclusions
for every target before creating steps.

`resolveTextMatch(receiver, match)` finds the first/Nth exact qualifying occurrence.
`TextMatchSelectorSchema` in `@pmrest/core/protocol` describes
`{ text, occurrence?, before?, after? }`. Matches span adjacent formatted text,
use ProseMirror's UTF-16 positions internally, and stop at atoms and textblock
boundaries. There is no normalization or fuzzy matching. Missing occurrences
throw `match_not_found`. Context filters apply before non-overlapping occurrences
are counted; rejected candidates do not hide an overlapping qualifying match.
`resolveTextRange` adds safe whole-text/textblock replacement; `resolveMarkRange`
adds whole text/textblock/inline-atom marking. `resolveMarkTargets` resolves
internal ranges into opaque inline occurrences, rejecting partial atoms and empty
ranges. These helpers resolve the current staged document on every call.

`assertKnownMarkAttributes(type, patch)` performs the same name check for marks.
`assertKnownNodeAttributes(type, patch)` rejects undeclared names against the
compiled runtime schema, including inherited declarations and reserved names.
It checks names only; constructors and `node.check()` validate actual values and
the complete result. Generic node tools use it before construction can discard
unknown attributes. Custom creators/operations own their semantic validation.

`createOperationTransaction(call, { snapshot })` resolves the receiver against
fresh state, selects its type's registered operation, parses the arguments, and
returns a checked transaction without applying it. `dispatchOperation` uses the
same path and forwards the result through `dispatchTransaction`. Like named
single-tool execution, these methods expose the host state's plugins and accept
transaction metadata. The host still owns application and publication.

`dispatchOperations(calls, { snapshot })` stages an ordered batch and dispatches
once after all calls succeed. It shares the named-tool batch tracker and
selection/stored-mark propagation. Intermediate states have no plugins and
metadata-bearing transactions fail with `unsupported_batch_metadata`. This is
also true for a one-element batch. Empty batches do not dispatch, but still
require a dispatcher and current snapshot.

```ts
core.dispatchOperations(
  [
    { target: "@n1", operation: "setNote", args: { note: "First" } },
    { target: "@n1", operation: "setNote", args: { note: "Reviewed" } },
  ],
  core.read(),
)
```

Resolve each receiver immediately before its call. Surviving labels track staged
edits; deleted or ambiguous targets fail without publishing earlier calls.
`OperationBatchError` contains `index`, `target`, `operation`, and the original
`cause`. New local errors distinguish `unregistered_type`,
`operation_not_available`, and `invalid_arguments`; reference, snapshot, schema,
and transaction errors reuse the existing checks. No named-tool fallback occurs.
Root operations use the actual top-node type, with `remove`, `insertBefore`,
`insertAfter`, `wrap`, `lift`, and `convertTo` rejected as `not_applicable`.

Local calls accept `args: unknown` so custom Zod schemas can parse runtime values.
The protocol's `OperationCallSchema` is JSON-only; it is generated for future
transport integration. The HTTP `/execute` endpoint accepts a nonempty batch of
receiver calls, and CLI `run REF OPERATION` sends a one-element batch. Existing
explicitly registered named-tool endpoints remain separate.

Use `target` when declaring `ToolResult.referenceEffects` for the receiver;
clients cannot submit continuity effects. Read `core.read()` after dispatch to
observe the actual host result, including filtering/appended transactions. A
successful callback does not confirm acceptance or durable publication, and
callback failures cannot undo host effects.

Definition records, effective operation tables, and handler records are copied
and frozen. Helpers read prototype getters as well as own fields, and method
handlers retain their original receiver, including private class fields.
Handler instance state, application closures, and Zod schema objects remain
trusted references; changes to that application-owned state are not snapshotted.
Registration rejects malformed definitions, cycles, incompatible bases, and
duplicate kind/type bindings. Errors use `ToolError` codes `invalid_type_tool`,
`invalid_operation`, `unknown_schema_type`, and `duplicate_type_tool`.

With nonempty `nodeTools` or `markTools`, core reads the runtime schema during
construction and binds the registry to it. Replacing that schema object causes
editing methods, including named tools on the same core, to throw
`tool_schema_mismatch`; recreate core to install definitions against the new
schema. Reads and schema discovery remain available. Cores without registered
node/mark tools retain the existing schema behavior.

This is capability configuration, not document-wide access control: trusted
named/custom handlers and ancestor edits can still affect other types. Hosts
remain responsible for application invariants.

## Reference helpers

The `./protocol` export provides strict `NodeSelectorSchema`, `MarkSelectorSchema`,
and `PointSelectorSchema`, plus their inferred types. A node/mark selector is
`{ ref }`; a point selector adds `edge: "before" | "after" | "start" | "end"`.
Use these schemas in tool input definitions so discovery describes the arguments.
Literal strings and attribute data are never resolved implicitly.

`refs.node(selector)` returns the runtime node, its detached occurrence path,
`position` before it, outer `from`/`to` bounds, and `contentFrom`/`contentTo`.
The root has `position: null` and content bounds spanning the document. Text
content bounds equal its outer bounds. Non-text leaf nodes have null content
bounds. Non-leaf atoms have normal content boundaries.

`refs.mark(selector)` returns the exact runtime mark, its `index`, and its resolved
`owner` node and its `ownerRef` label. It identifies one occurrence, including marks on atoms, rather than
a visually continuous formatting range. `refs.point(selector)` returns the
ProseMirror position for that edge. Root before/after and leaf-atom start/end
throw `invalid_reference_edge`. Missing labels throw `unknown_reference`, and
using the wrong kind with a helper throws `reference_kind_mismatch`.

Helpers resolve against the state passed to the handler. A handler composing
multiple transaction steps must map any resolved positions through its own steps.
Do not retain a resolver for use against later document states.

## Tool discovery

`core.listTools()` returns `{ tools: [{ name, description? }] }` in registration
order. `core.readTool(name)` returns the name, optional description, and
`inputSchema`, an informational JSON Schema (draft 2020-12) description of the
arguments before parsing/transforms. Field `.describe(...)` metadata is included.
Unknown names throw `ToolError` with code `unknown_tool`. Discovery does not
execute tool handlers or dispatch transactions.

JSON Schema cannot encode every Zod rule. Custom refinements and transformation
logic remain server-side; a returned schema does not guarantee that arguments or
an edit will be accepted. If Zod cannot export the input schema, `inputSchema` is
null and the tool remains listed and executable locally. Inputs containing Zod
defaults, prefaults, fallbacks (`catch`), or lazy schemas are also reported as null
to avoid evaluating their callbacks. This includes literal defaults, which Zod
exposes through the same getter, and lazy-based helpers such as `z.json()`.
No executable code or validator source is sent to clients.

See the [root README](../../README.md) and [generation pipeline](../../protocol/README.md).

## Operation discovery

`readNodeType(name)` and `readMarkType(name)` include a `tool` descriptor from the
same resolved registry used by execution. Schema types remain inspectable whether
or not a tool is registered. The descriptor contains:

- `status`: `registered`, `unregistered`, or `schema_mismatch`.
- Optional definition `description` and an ordered `operations` array. Each
  operation has `name`, optional `description`, and required nullable `inputSchema`.
- Node `create` or mark `apply`: a handler descriptor (`description?`, `inputSchema`)
  when enabled, or null when absent/disabled.

A registered definition with no operations has `status: "registered"` and an empty
array. Unregistered types have no operations/lifecycle behavior. If the host
replaces the schema object, schema reads remain available with `schema_mismatch`,
empty operations, and null lifecycle descriptions. Recreate core to bind tools
to that schema; old definitions are not described as current capabilities.

```ts
const { snapshot } = core.read()
const result = core.readOperations("@n1", { snapshot })
// { snapshot, target: "@n1", kind: "node", type: "paragraph", tool: { ... } }
```

`readOperations` requires a current observed snapshot and resolves the receiver's
actual node/mark type, including an atom or the root's custom top-node type.
Its `tool` has status, optional description, and effective operations; creation
and application inputs belong to schema-type drilldowns, since they describe
constructing new instances. Root receiver discovery suppresses the removal,
sibling, and structural block operations that core always rejects. Other applicability checks remain at
execution; discovery does not filter by content, selection, or custom predicates.
It does not dispatch, relabel, or refresh snapshot scope. Unknown/malformed labels,
stale snapshots, and registry/schema mismatches use the existing execution errors.

Inheritance, removals, complete overrides, and disabled lifecycle behavior are
reflected exactly. Descriptors are detached JSON data, including reserved keys.
JSON Schema describes inputs before transforms and cannot reproduce arbitrary
runtime predicates. Unsupported inputs return `inputSchema: null`, retaining the
operation or enabled lifecycle descriptor. Null input schema differs from a null
lifecycle, which means unavailable. Discovery runs no tool handlers, argument
parsers, transforms, preprocessors, validation predicates, or default/fallback
providers. Schemas containing defaults, prefaults, `catch`, or `lazy` anywhere in
their definitions are conservatively reported as null, including literal defaults
and lazy-based `z.json()` inputs. The original schemas still parse arguments at
execution; their runtime behavior is unchanged.

The `./protocol` export provides `HandlerDescriptor`, `OperationDescriptor`,
`ToolOperationsDescriptor`, `NodeToolDescriptor`, `MarkToolDescriptor`, and
`ReadOperationsResponse` schemas/inferred types. Named `listTools`/`readTool`
discovery remains a separate namespace.

Receiver discovery maps to GET
`<basePath>/operations/:target?snapshot=SNAPSHOT` (URL-encoded target/query) and
`pmrest get operations '@n1' --snapshot SNAPSHOT`. Existing schema GET/CLI
drilldowns forward the added `tool` data. Remote receiver execution uses staged
batch semantics even for one call: no intermediate plugins or metadata, one host
dispatch, and actual host readback. Local `dispatchOperation` continues to use the
actual host state, while `dispatchOperations` stages batches. See the
[CLI guide](../cli/README.md) for command and batch syntax.
