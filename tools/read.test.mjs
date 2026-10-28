import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import test from "node:test"
import { createCore } from "@prosemirror-rest/core"
import { startServer } from "@prosemirror-rest/server-vanilla"
import { createExampleState } from "../examples/read-document/document.mjs"

const documentJSON = (state) => JSON.parse(JSON.stringify(state.doc.toJSON()))
const exec = promisify(execFile)
const binary = new URL("../bin/prosemirror-rest", import.meta.url)

async function serve(t, options = {}) {
  const server = await startServer({
    core: createCore({ getState: createExampleState }),
    host: "127.0.0.1", port: 0, ...options,
  })
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())))
  return server.address().port
}

test("core reads marks, atoms, and custom attrs, without mutating state", () => {
  let state = createExampleState()
  const original = state.doc.toJSON()
  const core = createCore({ getState: () => state })
  assert.deepEqual(core.read(), documentJSON(state))
  const copy = core.read()
  copy.type = "modified"
  assert.deepEqual(state.doc.toJSON(), original)
  state = state.apply(state.tr.insertText("Updated ", 1))
  assert.deepEqual(core.read(), documentJSON(state))
  assert.notDeepEqual(core.read(), original)
})

test("server and real Go CLI return the same document for each prefix", async (t) => {
  for (const basePath of ["/pmrest", "/api/pmrest/", "/"]) {
    const port = await serve(t, { basePath })
    const path = `${basePath.replace(/\/+$/, "")}/document`
    const response = await fetch(`http://127.0.0.1:${port}${path}?ignored=1`)
    assert.equal(response.status, 200)
    assert.match(response.headers.get("content-type"), /application\/json/)
    assert.deepEqual(await response.json(), documentJSON(createExampleState()))
    const { stdout, stderr } = await exec(binary.pathname, [
      "get", "--host", "127.0.0.1", "--port", String(port), "--base-path", basePath,
    ])
    assert.equal(stderr, "")
    assert.deepEqual(JSON.parse(stdout), documentJSON(createExampleState()))
  }
})

test("HTTP reads use fresh state and return 404, 405, and safe 500 errors", async (t) => {
  let state = createExampleState()
  let fail = false
  const port = await serve(t, { core: createCore({ getState() {
    if (fail) throw new Error("private implementation details")
    return state
  } }) })
  const url = `http://127.0.0.1:${port}/pmrest/document`
  state = state.apply(state.tr.insertText("New ", 1))
  assert.deepEqual(await (await fetch(url)).json(), documentJSON(state))
  assert.equal((await fetch(`${url}/missing`)).status, 404)
  const method = await fetch(url, { method: "POST" })
  assert.equal(method.status, 405)
  assert.equal(method.headers.get("allow"), "GET")
  fail = true
  const failure = await fetch(url)
  assert.equal(failure.status, 500)
  assert.deepEqual(await failure.json(), { error: "document_read_failed" })
})

test("server rejects invalid paths and reports occupied ports", async (t) => {
  const core = createCore({ getState: createExampleState })
  for (const basePath of ["relative", "/api?x=1", "/api#x", "/api/../pmrest"]) {
    await assert.rejects(startServer({ core, basePath }), /basePath/)
  }
  const port = await serve(t)
  await assert.rejects(startServer({ core, host: "127.0.0.1", port }), { code: "EADDRINUSE" })
})
