import { EditorState } from "prosemirror-state"
import { expect, onTestFinished, test } from "vitest"
import { createCore } from "@prosemirror-rest/core"
import { startServer } from "@prosemirror-rest/server-vanilla"
import type { ServerOptions } from "@prosemirror-rest/server-vanilla"
import { closeServer } from "../helpers/harness.js"
import { markedDocument } from "../fixtures/documents.js"

async function serve(core: ServerOptions["core"]) {
  const server = await startServer({ core, host: "127.0.0.1", port: 0 })
  onTestFinished(() => closeServer(server))
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("No TCP address")
  return { port: address.port, url: `http://127.0.0.1:${address.port}/pmrest/document` }
}

test("HTTP reads use fresh state and return 404, 405, and safe 500 errors", async () => {
  let state = EditorState.create({ doc: markedDocument() })
  let fail = false
  const { url } = await serve(createCore({ getState() {
    if (fail) throw new Error("private implementation details")
    return state
  } }))
  state = state.apply(state.tr.insertText("New ", 1))
  const response = await fetch(`${url}?ignored=1`)
  expect(response.status).toBe(200)
  expect(response.headers.get("content-type")).toContain("application/json")
  expect(response.headers.get("cache-control")).toBe("no-store")
  expect(await response.json()).toEqual(state.doc.toJSON())
  expect((await fetch(`${url}/missing`)).status).toBe(404)
  const method = await fetch(url, { method: "POST" })
  expect(method.status).toBe(405)
  expect(method.headers.get("allow")).toBe("GET")
  fail = true
  const failure = await fetch(url)
  expect(failure.status).toBe(500)
  expect(await failure.json()).toEqual({ error: "document_read_failed" })
})

test("server rejects invalid paths and reports occupied ports", async () => {
  const core = createCore({ getState: () => EditorState.create({ doc: markedDocument() }) })
  for (const basePath of ["relative", "/api?x=1", "/api#x", "/api/../pmrest"]) {
    await expect(startServer({ core, basePath })).rejects.toThrow(/basePath/)
  }
  const { port } = await serve(core)
  await expect(startServer({ core, host: "127.0.0.1", port })).rejects.toMatchObject({ code: "EADDRINUSE" })
})
