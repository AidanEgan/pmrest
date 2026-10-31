# @pmrest/tools-basic

Optional editing tools for `@pmrest/core`. Node factories bind behavior to the
host's existing schema; they do not install nodes or marks. Register each type
you intend to edit or create, including `text` for text insertion/shorthand.

```ts
import { createCore } from "@pmrest/core"
import { createDocumentTool, createParagraphTool, createTextTool } from "@pmrest/tools-basic"

const core = createCore({
  getState: () => editorState,
  dispatchTransaction: (transaction) => {
    editorState = editorState.apply(transaction)
  },
  nodeTools: [createDocumentTool(), createParagraphTool(), createTextTool()],
})
core.dispatchOperations(
  [
    { target: "@n1", operation: "insertText", args: { edge: "end", text: "Hello" } },
    {
      target: "@d1",
      operation: "appendChild",
      args: { type: "paragraph", text: "Next paragraph" },
    },
  ],
  core.read(),
)
```

Factory arguments bind schema names, for example `createDocumentTool("article")`
and `createParagraphTool("body")`. Text construction uses the schema's special
text constructor. Receiver execution is local; HTTP/CLI receiver commands remain
T6. Text matching and mark operations remain T4.

## Generic node behavior

`genericNode` is an unbound base for `defineNodeTool({ type, extends: genericNode })`.
Its inherited operations are:

| Operation                      | Arguments                                                              | Behavior                                                                                                               |
| ------------------------------ | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `setAttrs`                     | Attribute patch directly, e.g. `{ "note": "Reviewed" }`                | Reject undeclared names, validate the complete attributes, preserve omitted values, children, marks, and the reference |
| `remove`                       | `{}`                                                                   | Remove exactly this occurrence; fail if its parent would need filler or normalization                                  |
| `insertBefore` / `insertAfter` | Node descriptor                                                        | Create a registered sibling                                                                                            |
| `prependChild` / `appendChild` | Node descriptor                                                        | Create a child of a non-atomic container                                                                               |
| `insertText`                   | `{ "edge": "start" or "end" or "before" or "after", "text": "Hello" }` | Create text at a semantic edge inside inline content, inheriting marks at that point                                   |

Document presets remove `remove` and sibling operations and disable creation of
another document. Text presets remove attribute patches and child insertion.
Other schema types can derive the generic base and remove or override operations
as needed. Generic interior editing of atoms fails even for non-leaf atoms; an
application can explicitly override an operation to support its internal model.
Generic attribute updates and removal still work on atomic nodes.
`insertText` also supports atom `before`/`after` edges when the parent accepts
inline text; `start`/`end` remain unavailable for generic atom editing.

Attribute maps validate every JSON value, including values under reserved keys
such as `__proto__`. Cycles and non-JSON values are rejected before dispatch;
valid reserved keys are preserved rather than stripped.

Insertion/removal use exact replacement steps. They never lift, wrap, drop
content, or invent filler. Placement must satisfy the actual parent schema.
Removing the sole required paragraph therefore fails. Empty text insertion is a
successful no-op. A custom text creator's returned marks take precedence over
inherited insertion marks.

## Controlled creation

A descriptor has a required `type` and arguments for that type's registered
creator. The generic creator accepts optional `attrs` and either `text` or
`content`:

```json
{
  "type": "section",
  "content": [{ "type": "paragraph", "attrs": { "note": "New" }, "text": "Hello" }]
}
```

This requires a registered `section` tool, such as
`defineNodeTool({ type: "section", extends: genericNode })`, as well as paragraph
and text tools. Each child, including text shorthand, goes through its own
registered creation handler. Missing/disabled creators fail; generic behavior
does not run as fallback. Required attributes must be supplied or defaulted, and
the finished subtree must satisfy its schema. Text descriptors require nonempty
`text`. Use `content` for explicit atom initialization; text shorthand does not
enter atoms. Raw ProseMirror JSON fields such as `marks` are not accepted by the
generic creator.

Consumers can override `create` with `defineNodeCreation` and its own Zod schema.
For example a card creator can accept `{ owner }`, derive defaults, generate a
subtree, and reject direct status input. Custom arguments after `type` are passed
to that creator unchanged. A dedicated `approve` operation can coexist with
`setAttrs: false`; generic creation/removal are separate deliberate capabilities.

Creators receive the requested `type`, immediate parent `Node`, and insertion
`position`. For detached descendants, the parent is a construction shell whose
content is not finalized and `position` is null. Use
`createNode(type, args, { parent, position })` in node-operation or creation
contexts to delegate through registered creators. Returned nodes must have the
requested schema type and pass `check()`. Trusted custom creators may construct
their own subtrees; they own those semantics.

Errors distinguish `unregistered_type`, `creation_not_available`,
`invalid_creation_location`, `invalid_node_creation`, `invalid_attributes`,
`invalid_placement`, and ordinary argument/applicability errors. A later batch
failure discards staged edits. The host still owns final publication and plugins;
read the actual document after dispatch. New content gets labels on that read,
not aliases within the creating batch.

## Legacy named text tool

The existing `insertText` export remains available until T6 migrates the example
and remote execution. It is separately opt-in and does not implement the new
receiver operations or consult node creation policies. Avoid registering this
legacy path in hosts that rely on those policies.

Import and register the named tool explicitly:

```ts
import { createCore } from "@pmrest/core"
import { insertText } from "@pmrest/tools-basic"

const core = createCore({
  getState: () => editorState,
  dispatchTransaction: (transaction) => {
    editorState = editorState.apply(transaction)
  },
  tools: [insertText],
})
const { snapshot } = core.read()
core.dispatchTool(
  "text.insert",
  {
    at: { ref: "@n1", edge: "start" },
    text: "Hello ",
  },
  { snapshot },
)
```

`insertText` registers as `text.insert`. Its input is a strict object with a
point selector `at: { ref, edge }` and a string `text`. The reference comes from
the supplied snapshot; edges are `before`, `after`, `start`, and `end`. The
resolved point must be inside a node with inline content. Inserted text inherits
the marks at that point using ProseMirror's `insertText` behavior.
Empty text is a successful no-op. Invalid shapes throw `ToolInputError` with a
Zod error cause; points outside inline content throw `ToolError` with code
`not_applicable`. Missing labels and unsupported edges produce reference errors.

`dispatchTool` forwards a validated transaction to the host callback. For manual
application, use `core.createTransaction("text.insert", args, { snapshot })` instead. The host
owns application and publication in either case.
See [core tools](../core/README.md#tools) for custom definitions and execution rules.
