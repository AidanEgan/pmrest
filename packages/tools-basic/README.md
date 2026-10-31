# @pmrest/tools-basic

Optional editing tools for `@pmrest/core`. Import and register each tool explicitly:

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
    at: { ref: "@n2", edge: "start" },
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
