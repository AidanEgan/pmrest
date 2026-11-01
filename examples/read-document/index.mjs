import { createCore, defineNodeTool, defineMarkTool } from "@pmrest/core"
import { startServer } from "@pmrest/server-vanilla"
import {
  createDocumentTool,
  createParagraphTool,
  createTextTool,
  genericNode,
  genericMark,
} from "@pmrest/tools-basic"
import { createExampleState } from "./document.mjs"

let state = createExampleState()
const core = createCore({
  getState: () => state,
  nodeTools: [
    createDocumentTool(),
    createParagraphTool(),
    createTextTool(),
    defineNodeTool({
      type: "mention",
      extends: genericNode,
      operations: { prependChild: false, appendChild: false, replaceText: false },
    }),
  ],
  markTools: ["strong", "link"].map((type) => defineMarkTool({ type, extends: genericMark })),
  dispatchTransaction: (transaction) => {
    state = state.apply(transaction)
  },
})
const host = process.env.HOST ?? "localhost"
const port = Number(process.env.PORT ?? "3000")
const basePath = process.env.BASE_PATH ?? "/pmrest"
const server = await startServer({ core, host, port, basePath })
const address = server.address()
console.log(
  `Document available at http://${host}:${address.port}${basePath.replace(/\/+$/, "")}/document`,
)
console.log(
  `Schema discovery available at http://${host}:${address.port}${basePath.replace(/\/+$/, "")}/schema`,
)

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => server.close())
}
