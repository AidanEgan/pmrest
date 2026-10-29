import { createCore } from "@prosemirror-rest/core"
import { startServer } from "@prosemirror-rest/server-vanilla"
import { createExampleState } from "./document.mjs"

const state = createExampleState()
const core = createCore({ getState: () => state })
const host = process.env.HOST ?? "localhost"
const port = Number(process.env.PORT ?? "3000")
const basePath = process.env.BASE_PATH ?? "/pmrest"
const server = await startServer({ core, host, port, basePath })
const address = server.address()
console.log(`Document available at http://${host}:${address.port}${basePath.replace(/\/+$/, "")}/document`)
console.log(`Schema discovery available at http://${host}:${address.port}${basePath.replace(/\/+$/, "")}/schema`)

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => server.close())
}
