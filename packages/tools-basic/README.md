# @pmrest/tools-basic

Optional editing tools for `@pmrest/core`. Import and register each tool explicitly:

```ts
import { createCore } from "@pmrest/core"
import { insertText } from "@pmrest/tools-basic"

const core = createCore({
  getState: () => editorState,
  dispatchTransaction: transaction => {
    editorState = editorState.apply(transaction)
  },
  tools: [insertText],
})
core.dispatchTool("text.insert", { position: 1, text: "Hello " })
```

`insertText` registers as `text.insert`. Its input is a strict object with a
nonnegative integer `position` and a string `text`. Positions use ProseMirror's
document coordinates and must be inside a node with inline content. Inserted text
inherits the marks at that position using ProseMirror's `insertText` behavior.
Empty text is a successful no-op. Invalid shapes throw `ToolInputError` with a
Zod error cause; positions
outside inline content throw `ToolError` with code `not_applicable`.

`dispatchTool` forwards a validated transaction to the host callback. For manual
application, use `core.createTransaction("text.insert", args)` instead. The host
owns application and publication in either case.
See [core tools](../core/README.md#tools) for custom definitions and execution rules.
