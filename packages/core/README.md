# @pmrest/core

Network-free ProseMirror reads, schema/operation discovery, typed node/mark
definitions, and synchronous transaction execution. The host supplies its live
`EditorState` and optional dispatcher. Core installs no editing definitions.

```ts
import { createCore } from "@pmrest/core"
import { createDocumentTool, createParagraphTool, createTextTool } from "@pmrest/tools-basic/nodes"
const core = createCore({
  getState: () => state,
  dispatchTransaction: (tr) => {
    state = state.apply(tr)
  },
  nodeTools: [createDocumentTool(), createParagraphTool(), createTextTool()],
})
core.dispatchOperation({ operation: "appendChild", args: { type: "paragraph", text: "Hello" } })
const result = core.read()
```

## Reads and schema discovery

`read()` returns `{ snapshot, document }`, a checked JSON projection of the live
ProseMirror document. `$ref` labels identify node/mark occurrences, including
marked atoms; the root is `@d1` and ordinary nodes/marks use `@nN`/`@mN`. Labels
are output metadata, never schema attributes. Reserved attribute keys and nested
custom JSON values remain intact. The result is detached from editor state.
Selection and plugin state are not included.

`readPretty()` returns a plain-text outline of the current document. The first
line contains the snapshot ID, followed by one line per node, indented two spaces
per level. Each node line shows its `$ref`, type, nonempty string `label`
attribute, and text if present. Marks appear in brackets on the owning node's
line with their own `$ref`, type, and any nonempty string `label` attribute.

```text
snapshot "opaque-current-id"
@d1 doc
  @n1 paragraph
    @n2 text "Hello" [@m1 strong]
    @n3 mention label="Ada"
```

The same rules apply to custom types, including atoms with children. Text and
labels are quoted, as are type names containing characters outside ASCII
letters, digits, underscores, and hyphens. Control characters and line breaks
inside quoted values are escaped. The outline also supports runtime-only
attributes such as `Date` and `undefined`, which it skips. Read the JSON view
for full JSON-compatible attributes. Both views use the same snapshot and
occurrence references for the same observed document.

`readSlice(ref, { snapshot }?)` returns `{ snapshot, node }` for the referenced
node and its descendants. `readPrettySlice(ref, { snapshot }?)` returns the same
subtree as an outline. Both use the original document-wide node and mark labels.
Use `@d1` to select the whole tree. Other valid roots include text nodes and
atoms. The optional snapshot must match the current document. Omit it to resolve
the reference against the current document. JSON reads of slices validate the
selected subtree's attributes. Core assigns a fresh snapshot if runtime
attributes prevent it from comparing the previous and current documents.

All four document read methods accept an optional `depth`. At depth `0`, the
response includes only the document or slice root. Depth `1` adds its direct
children and depth `2` adds grandchildren. Omit `depth` to read the full tree
or subtree. Depth must be a nonnegative safe integer. Visible nodes and marks
retain their document-wide references, and JSON validation covers their
attributes.

`readSchemaOverview()`, `listNodeTypes()`, `listMarkTypes()`, `readNodeType(name)`,
and `readMarkType(name)` use the current runtime schema. Lists retain declaration
order; drilldowns describe groups, content expressions, resolved mark permissions
and exclusions, attributes, and editing properties. Missing types throw
`UnknownSchemaTypeError` with `kind` and `typeName`.

Attribute discovery includes inherited compiled declarations and captured
runtime defaults, without reevaluating default providers or validators. Defaults
have `kind` (`none`, `json`, or `unrepresentable`) and `value`; validation
metadata distinguishes absent, type-expression, and custom validators. DOM hooks
and arbitrary executable spec metadata are not serialized. Discovery describes
capabilities, not guaranteed applicability at a particular location.

## Node and mark definitions

`defineNodeTool` and `defineMarkTool` bind behavior to actual schema names.
Reusable bases may omit a binding, but registered definitions must bind an
existing type. Register with `nodeTools`/`markTools`; duplicate bindings,
incompatible bases, cycles, malformed definitions, or missing schema types fail.
The registry is schema-bound: recreate core after replacing the schema object.

An omitted operation inherits, a replacement supplies its whole handler/schema,
and `false` removes it. Lifecycle handlers similarly inherit/override/disable.
Definition and handler records are snapshotted/frozen, including prototype
getters and method receiver binding; closures and Zod objects remain trusted
application-owned references. Node bases and mark bases cannot be mixed.

```ts
import * as z from "zod"
import { defineNodeTool, defineNodeOperation } from "@pmrest/core"
const documentTool = defineNodeTool({
  type: "doc",
  extends: createDocumentTool(),
  operations: {
    greet: defineNodeOperation({
      description: "Append a greeting",
      input: z.strictObject({ text: z.string() }),
      execute({ state }, { text }) {
        return state.tr.insertText(text, 1)
      },
    }),
  },
})
// Register documentTool instead of the plain document definition.
// core.dispatchOperation({ operation: "greet", args: { text: "Hello" } })
```

Application-wide commands are document operations. There is no `defineTool`,
`tools` registration option, named-tool lookup, or named execution/discovery API.
Supplying the removed `tools` option is a runtime configuration error. A missing
receiver operation does not fall back to an application-wide handler.

`defineNodeOperation`/`defineMarkOperation` infer parsed input types from Zod.
Handlers receive `state`, `refs`, a resolved node/mark `receiver`, and its `target`.
Node handlers additionally have registered `createNode` and `applyMark` helpers.
Return a transaction or `ToolResult` containing one plus trusted reference
continuity effects. Handlers are synchronous and should have no external writes
that staging cannot discard.

`defineNodeCreation` receives state/refs, requested NodeType, immediate parent
Node, internal insertion position (null for detached children), recursive
`createNode`, and optional `source`. `defineMarkApplication` receives requested
MarkType, range bounds, and opaque inline targets with owner/parent positions.
Missing/disabled lifecycle behavior has no generic fallback. Returned nodes must
have the requested type and pass runtime validation.

`createNode(type, args, { parent, position, source? })` can carry an existing
`NodeCreationSource`: `{ kind: "wrap", nodes }` or `{ kind: "convert", node }`.
Creators still parse arguments and execute. Core requires exact existing content
preservation and identical conversion node marks, or throws
`content_not_preserved`. Custom creators must handle that context or reject it.
Preserved children are not recreated. `applyMark(type, args, range)` similarly
delegates through the requested registered mark application, then the usual
transaction/tracking boundary validates its result.

List restructuring also uses `NodeCreationSource` kind `restructure`, carrying
`operation`, `originals`, and `nodes`. The latter is prescribed child nodes or a
trusted callback that builds them from the creator's chosen parent shell. Invoke
callbacks exactly once with the requested parent type and retain the generated
content exactly; core validates that contract. The generic basic creator handles
it, including parent attributes transformed by custom creators. See the
[list guide](../tools-basic/LISTS.md) for per-operation creation semantics.

## Invocation and snapshots

An invocation is `{ operation, target?, args? }`. Missing target means `@d1` and
missing arguments mean `{}`; explicit null/primitive arguments remain available
to custom local schemas. Invalid explicit targets fail, rather than defaulting.
Local inputs may be non-JSON; wire inputs in the `./protocol` export are JSON-only.

- `createOperationTransaction(call, options?)` validates/builds without dispatch.
- `prepareOperations(calls, options?)` stages a batch without dispatch.
- `dispatchOperation(call, options?)` validates and calls the host dispatcher.
- `dispatchOperations(calls, options?)` stages in order and dispatches once.

`options` optionally supplies `snapshot`. At each request boundary core captures
the current host state and its snapshot/index. An unchanged document keeps its ID;
an external change gets a new ID even without GET. A matching supplied ID proceeds;
omission proceeds; a mismatched ID fails with `stale_snapshot`. Empty/null IDs
are invalid. No initial read, CLI cache, client identity, or history is required.
Successful dispatch refreshes the observation from actual host state; a no-op or
filtered edit retains its ID. Snapshot IDs are not persisted document revisions.

Local single calls see the actual host state and can use metadata. Batches use
pluginless intermediate states, reject metadata (`unsupported_batch_metadata`),
map selection/stored marks, and publish one combined transaction. The HTTP adapter
uses this batch path even for a single call. Host filtering/appended transactions
happen at final publication; observe the returned/read document as the actual
result. Dispatch/readback failure may follow host effects and cannot undo them.
Empty local batches do not dispatch but still check the dispatcher and optional
snapshot. Wire batches must be nonempty.

### Preparing a batch for host-managed persistence

`prepareOperations` works without a dispatcher and returns a
`PreparedOperations` result. `transactions` contains one transaction per call
in order, including no-ops. Each transaction starts from the preceding result,
or from the captured host state for the first call. `combined` is the transaction
that `dispatchOperations` would pass to the host. An empty batch returns an
empty list and an unmodified transaction.

Preparation runs the same validation, snapshot checks, and alias tracking as
dispatch. Failures report the same indexed errors. The core does not dispatch
or run host plugin hooks during preparation. A host can read the staged
`transaction.doc` values in order for its own persistence adapter and owns
freshness checks or merging when it commits the result.

## References and errors

Resolve receivers immediately before each staged call. Existing labels follow
mapped occurrences; deletion, splits/merges, type replacement, and ambiguity can
invalidate them. A batch can name reported occurrences with aliases. Readback
assigns published labels. `refs.node`, `refs.mark`, and `refs.point` resolve
internal nodes, owners, and semantic before/after/start/end positions. Marks
identify one occurrence on one owner, including atoms, rather than a visual range.

`refs.siblings({ from: { ref }, to: { ref } })` resolves an inclusive ordered
sibling range against the current staged document. Root, wrong-kind, unrelated,
and reversed endpoints fail. `refs.preserve(nextDocument, replacements?)`
produces trusted continuity effects for unique unchanged node occurrences or
explicit same-type replacements. Equal marks follow their preserved owners;
ambiguous/shared occurrences are not guessed. These are handler helpers, not
client-provided continuity declarations.

`resolveTextMatch`, `resolveTextRange`, `resolveMarkRange`, and
`resolveMarkTargets` support exact first/Nth matches and safe whole-node ranges.
Search can join adjacent differently marked text but does not cross blocks or
atoms. It uses ProseMirror's UTF-16 offsets internally, with no fuzzy matching or
normalization. `assertKnownNodeAttributes`/`assertKnownMarkAttributes` reject
undeclared names against compiled runtime declarations; constructors and
`node.check()` validate values/content. Generic implementations live in
[tools-basic](../tools-basic/README.md).

Transactions must start from the captured document and pass final document
checks. Unsupported tracking steps and invalid continuity effects fail before
publication. Validated effects can retain same-type node/mark identity; effects
cannot resurrect an earlier invalidation. The document root cannot be removed,
given siblings, wrapped, lifted, or converted by those generic operation names.

Errors use `ToolError`, `ToolInputError`, `ToolReferenceError`, and
`OperationBatchError`. Batch failures expose zero-based `index`, `target`,
`operation`, and `cause`; staging failure publishes nothing. Unknown references,
missing operations/types, placement/attribute/input errors, schema mismatch,
invalid transactions, and dispatch failures remain distinct. Raw private handler
exceptions are not safe transport messages.

## Operation discovery

`readOperations(target = "@d1", options?)` returns snapshot, resolved target,
actual kind/type, and effective operations. It follows the same optional snapshot
precondition, without executing handlers or refreshing unrelated client context.
Root-only forbidden operations are filtered. Other content/semantic applicability
checks stay at execution.

Schema drilldowns include `tool` status (`registered`, `unregistered`, or
`schema_mismatch`), optional description, operations, and node `create`/mark `apply`
descriptors. A lifecycle is null when disabled; an enabled handler can have a
null `inputSchema` when its input is unrepresentable. Descriptors are detached
JSON and reflect effective inheritance/removal.

Descriptions expose input JSON Schema where possible. Custom predicates,
transforms, preprocessors, callbacks, lazy schemas, and default/prefault/catch
providers are not executed to describe an operation; unsafe/unrepresentable
schemas produce null. The compiled Zod input still runs during execution.

See [single invocation model](../../docs/single-invocation-model.md),
[reference design](../../docs/reference-targeting.md), and
[protocol generation](../../protocol/README.md).

## Batch alias contracts

Operations can declare discoverable node outputs with optional `results` metadata:

```ts
const resultMetadata = {
  nodes: {
    node: { kind: "node", description: "The inserted node" },
    cells: { kind: "nodes", description: "New cells in document order" },
  },
  primary: "node",
} satisfies OperationResults
```

Pass this as `results` when defining an operation. Metadata is validated and
snapshotted; inherited handlers retain it, replacements declare their own, and
disabled handlers disappear from discovery. The primary must name a scalar output.
Local `ToolResult.results` reports tagged node paths in the final transaction
document: `{ node: { kind: "node", path: [0] } }`, for example.

The wire contract accepts `alias: "$name"` or named `aliases` bindings, including
arrays of aliases/nulls for collections. Node selectors accept `$` aliases;
mark selectors and published discovery targets continue to require `@` refs.
Batch preparation binds aliases after validating each handler's results and
tracks them through later calls in that batch. Duplicate declarations, unknown
or invalidated aliases, and invalid outputs fail the batch before dispatch.
Aliases are never published as document labels. `dispatchOperation` and
`createOperationTransaction` reject alias declarations.

With the built-in document and paragraph tools registered, this batch appends
a paragraph and edits it before publication.

```ts
core.dispatchOperations([
  { operation: "appendChild", alias: "$p", args: { type: "paragraph" } },
  { operation: "insertText", target: "$p", args: { edge: "end", text: "Hello" } },
])
```

Custom operations support aliases by declaring and returning outputs. Built-in
creation and structural operations declare their outputs in discovery. See
[the implementation plan](../../docs/batch-aliases.md).

Result names must be nonempty and cannot be `__proto__`; declarations and named
alias bindings reject that reserved key instead of silently dropping it.
