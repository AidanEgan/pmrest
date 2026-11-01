import { expectDocument } from "../helpers/labeled-document.js"
import { EditorState, Plugin } from "prosemirror-state"
import { expect, onTestFinished, test, vi } from "vitest"
import { createCore, defineTool } from "@pmrest/core"
import * as z from "zod"
import { insertText } from "../fixtures/named-tools.js"
import { startServer } from "@pmrest/server-vanilla"
import type { ServerOptions } from "@pmrest/server-vanilla"
import { closeServer } from "../helpers/harness.js"
import { markedDocument } from "../fixtures/documents.js"

async function serve(core: ServerOptions["core"]) {
  const server = await startServer({ core, host: "127.0.0.1", port: 0 })
  onTestFinished(() => closeServer(server))
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("No TCP address")
  return { port: address.port, url: `http://127.0.0.1:${address.port}/pmrest/document` }
}

test.each([false, true])("deep request validation fails safely (batch=%s)", async (batch) => {
  const state = EditorState.create({ doc: markedDocument() })
  const execute = vi.fn(({ state }) => state.tr)
  const probe = defineTool({ name: "probe", input: z.unknown(), execute })
  const dispatchTransaction = vi.fn()
  const core = createCore({ getState: () => state, tools: [probe], dispatchTransaction })
  const initial = core.read()
  const { url } = await serve(core)
  const endpoint = url.replace(/document$/, batch ? "execute" : "tools/probe")
  const nested = `${"[".repeat(3000)}null${"]".repeat(3000)}`
  const snapshot = JSON.stringify(initial.snapshot)
  const body = batch
    ? `{"snapshot":${snapshot},"calls":[{"name":"probe","args":${nested}}]}`
    : `{"snapshot":${snapshot},"args":${nested}}`
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  })
  expect(response.status).toBe(400)
  expect(await response.json()).toEqual({ error: "invalid_request" })
  expect(execute).not.toHaveBeenCalled()
  expect(dispatchTransaction).not.toHaveBeenCalled()
  expect(await (await fetch(url)).json()).toEqual(initial)

  const valid = batch
    ? { snapshot: initial.snapshot, calls: [{ name: "probe", args: null }] }
    : { snapshot: initial.snapshot, args: null }
  const recovery = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(valid),
  })
  expect(recovery.status).toBe(200)
  expect(await recovery.json()).toEqual(initial)
  expect(execute).toHaveBeenCalledTimes(1)
  expect(dispatchTransaction).toHaveBeenCalledTimes(1)
})

test("HTTP reads use fresh state and return 404, 405, and safe 500 errors", async () => {
  let state = EditorState.create({ doc: markedDocument() })
  let fail = false
  const { url } = await serve(
    createCore({
      getState() {
        if (fail) throw new Error("private implementation details")
        return state
      },
    }),
  )
  state = state.apply(state.tr.insertText("New ", 1))
  const response = await fetch(`${url}?ignored=1`)
  expect(response.status).toBe(200)
  expect(response.headers.get("content-type")).toContain("application/json")
  expect(response.headers.get("cache-control")).toBe("no-store")
  expectDocument(await response.json(), state.doc.toJSON())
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
  await expect(startServer({ core, host: "127.0.0.1", port })).rejects.toMatchObject({
    code: "EADDRINUSE",
  })
})

test("schema routes return discovery data and distinguish lookup, method, and read errors", async () => {
  let fail = false
  const core = createCore({
    getState() {
      if (fail) throw new Error("private schema details")
      return EditorState.create({ doc: markedDocument() })
    },
  })
  const { url } = await serve(core)
  const base = url.replace(/document$/, "schema")
  for (const [path, expected] of [
    ["", core.readSchemaOverview()],
    ["/nodes", core.listNodeTypes()],
    ["/marks", core.listMarkTypes()],
    ["/nodes/paragraph", core.readNodeType("paragraph")],
    ["/marks/link", core.readMarkType("link")],
  ] as const) {
    const response = await fetch(`${base}${path}?ignored=1`)
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual(expected)
    const method = await fetch(`${base}${path}`, { method: "DELETE" })
    expect(method.status).toBe(405)
    expect(method.headers.get("allow")).toBe("GET")
  }
  for (const [path, error] of [
    ["/nodes/missing", "unknown_node_type"],
    ["/marks/toString", "unknown_mark_type"],
  ]) {
    const response = await fetch(`${base}${path}`)
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ error })
  }
  expect((await fetch(`${base}/nodes/%70aragraph`)).status).toBe(200)
  expect((await fetch(`${base}/nodes/%ZZ`)).status).toBe(400)
  expect((await fetch(`${base}/nodes/paragraph/extra`)).status).toBe(404)
  fail = true
  for (const path of ["", "/nodes", "/marks", "/nodes/paragraph", "/marks/link"]) {
    const response = await fetch(`${base}${path}`)
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: "schema_read_failed" })
  }
})

test("HTTP tool discovery handles names, methods, and safe errors without executing tools", async () => {
  const execute = vi.fn(({ state }) => state.tr)
  const custom = defineTool({ name: "custom/name?#%", input: z.strictObject({}), execute })
  const core = createCore({
    getState: () => EditorState.create({ doc: markedDocument() }),
    tools: [insertText, custom],
  })
  const { url } = await serve(core)
  const base = url.replace(/document$/, "tools")
  for (const [path, expected] of [
    ["", core.listTools()],
    ["/text.insert", core.readTool("text.insert")],
    [`/${encodeURIComponent(custom.name)}`, core.readTool(custom.name)],
  ] as const) {
    const response = await fetch(`${base}${path}?ignored=1`)
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual(expected)
    const method = await fetch(`${base}${path}`, { method: "DELETE" })
    expect(method.status).toBe(405)
    expect(method.headers.get("allow")).toBe(path ? "GET, POST" : "GET")
  }
  const missing = await fetch(`${base}/missing`)
  expect(missing.status).toBe(404)
  expect(await missing.json()).toEqual({ error: "unknown_tool" })
  const malformed = await fetch(`${base}/%ZZ`)
  expect(malformed.status).toBe(400)
  expect(await malformed.json()).toEqual({ error: "invalid_tool_name" })
  expect((await fetch(`${base}/text.insert/extra`)).status).toBe(404)
  vi.spyOn(core, "readTool").mockImplementation(() => {
    throw new Error("private details")
  })
  const failure = await fetch(`${base}/text.insert`)
  expect(failure.status).toBe(500)
  expect(await failure.json()).toEqual({ error: "tool_read_failed" })
  expect(execute).not.toHaveBeenCalled()
})

test("HTTP tool execution validates requests and applies edits through the host", async () => {
  let state = EditorState.create({ doc: markedDocument() })
  const failing = defineTool({
    name: "failing",
    input: z.strictObject({}),
    execute: () => {
      throw new Error("private failure")
    },
  })
  const dispatchTransaction = vi.fn((transaction) => {
    state = state.apply(transaction)
  })
  const core = createCore({
    getState: () => state,
    dispatchTransaction,
    tools: [insertText, failing],
  })
  const initial = core.read()
  const { url } = await serve(core)
  const base = url.replace(/document$/, "tools")
  for (const [name, body, type, status, error] of [
    ["text.insert", "{broken", "application/json", 400, "invalid_json"],
    ["text.insert", "{}", "application/json", 400, "invalid_request"],
    [
      "text.insert",
      '{"args":{"text":42,"at":{"ref":"@n1","edge":"start"}}}',
      "application/json",
      400,
      "invalid_arguments",
    ],
    [
      "text.insert",
      '{"args":{"text":"x","at":{"ref":"@d1","edge":"start"}}}',
      "application/json",
      422,
      "not_applicable",
    ],
    [
      "text.insert",
      '{"args":{"text":"x","at":{"ref":"@n999","edge":"start"}}}',
      "application/json",
      422,
      "unknown_reference",
    ],
    ["missing", '{"args":{}}', "application/json", 404, "unknown_tool"],
    ["%ZZ", '{"args":{}}', "application/json", 400, "invalid_tool_name"],
    ["failing", '{"args":{}}', "application/json", 500, "tool_execution_failed"],
    ["text.insert", '{"args":{}}', "text/plain", 415, "unsupported_media_type"],
    ["text.insert", "x".repeat(1024 * 1024 + 1), "application/json", 413, "request_too_large"],
  ] as const) {
    const requestBody = body.startsWith('{"args"')
      ? JSON.stringify({ ...JSON.parse(body), snapshot: initial.snapshot })
      : body
    const response = await fetch(`${base}/${name}`, {
      method: "POST",
      headers: { "Content-Type": type },
      body: requestBody,
    })
    expect(response.status).toBe(status)
    expect(await response.json()).toEqual({
      error,
      ...(error === "unknown_reference" ? { ref: "@n999", reason: "unknown_reference" } : {}),
    })
    expect(core.read()).toEqual(initial)
  }
  expect(dispatchTransaction).not.toHaveBeenCalled()
  const response = await fetch(`${base}/text.insert`, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({
      snapshot: initial.snapshot,
      args: { at: { ref: "@n1", edge: "start" }, text: "New " },
    }),
  })
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual(core.read())
  expect(state.doc.textContent).toContain("New Hello")
  expect(dispatchTransaction).toHaveBeenCalledTimes(1)
  expect(await (await fetch(url)).json()).toEqual(core.read())
  const readonly = await serve(createCore({ getState: () => state, tools: [insertText] }))
  const unavailable = await fetch(readonly.url.replace(/document$/, "tools/text.insert"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      snapshot: "unavailable",
      args: { at: { ref: "@n1", edge: "start" }, text: "x" },
    }),
  })
  expect(unavailable.status).toBe(503)
  expect(await unavailable.json()).toEqual({ error: "dispatch_not_configured" })
})

test("HTTP execution requires snapshot context and rejects host edits before running tools", async () => {
  let state = EditorState.create({ doc: markedDocument() })
  const execute = vi.fn(({ state }) => state.tr)
  const dispatchTransaction = vi.fn()
  const tool = defineTool({ name: "inspect", input: z.strictObject({}), execute })
  const core = createCore({ getState: () => state, tools: [tool], dispatchTransaction })
  const { url } = await serve(core)
  async function submit(body: unknown) {
    return fetch(url.replace(/document$/, "tools/inspect"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
  }
  for (const body of [{ args: {} }, { snapshot: "", args: {} }, { snapshot: 42, args: {} }]) {
    const response = await submit(body)
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: "invalid_request" })
  }
  const unavailable = await submit({ snapshot: "not-read", args: {} })
  expect(unavailable.status).toBe(409)
  expect(await unavailable.json()).toEqual({ error: "snapshot_unavailable" })
  const original = await (await fetch(url)).json()
  state = state.apply(state.tr.insertText("Host ", 1))
  const stale = await submit({ snapshot: original.snapshot, args: {} })
  expect(stale.status).toBe(409)
  expect(await stale.json()).toEqual({ error: "stale_snapshot" })
  expect(execute).not.toHaveBeenCalled()
  expect(dispatchTransaction).not.toHaveBeenCalled()
})

test("HTTP envelope validation preserves reserved argument keys for custom tools", async () => {
  let state = EditorState.create({ doc: markedDocument() })
  const tool = defineTool({
    name: "inspect",
    input: z.unknown(),
    execute: ({ state }, args) => state.tr.insertText(JSON.stringify(args), 1),
  })
  const core = createCore({
    getState: () => state,
    tools: [tool],
    dispatchTransaction: (transaction) => {
      state = state.apply(transaction)
    },
  })
  const { url } = await serve(core)
  const args = JSON.parse('{"nested":{"__proto__":{"custom":true},"safe":1}}')
  const expected = core
    .createTransaction("inspect", args, { snapshot: core.read().snapshot })
    .doc.toJSON()
  const response = await fetch(url.replace(/document$/, "tools/inspect"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ snapshot: core.read().snapshot, args }),
  })
  expect(response.status).toBe(200)
  expectDocument(await response.json(), expected)
  expectDocument(core.read(), expected)
})

test("Zod errors from handlers and host callbacks are execution failures", async () => {
  for (const failAt of ["handler", "dispatch"]) {
    let state = EditorState.create({ doc: markedDocument() })
    const initial = state.doc
    const handler = defineTool({
      name: "handler",
      input: z.strictObject({}),
      execute: () => {
        z.string().parse(42)
        return state.tr
      },
    })
    const core = createCore({
      getState: () => state,
      tools: [insertText, handler],
      dispatchTransaction: (transaction) => {
        state = state.apply(transaction)
        z.string().parse(42)
      },
    })
    const { url } = await serve(core)
    const name = failAt === "handler" ? "handler" : "text.insert"
    const response = await fetch(url.replace(/document$/, `tools/${name}`), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        snapshot: core.read().snapshot,
        args: failAt === "handler" ? {} : { at: { ref: "@n1", edge: "start" }, text: "Applied " },
      }),
    })
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: "tool_execution_failed" })
    if (failAt === "handler") expect(state.doc).toBe(initial)
    else expect(state.doc.textContent).toContain("Applied Hello")
  }
})

test("HTTP execution rejects malformed UTF-8 before invoking a tool", async () => {
  const state = EditorState.create({ doc: markedDocument() })
  const dispatchTransaction = vi.fn()
  const core = createCore({ getState: () => state, tools: [insertText], dispatchTransaction })
  const { url } = await serve(core)
  const bytes = Buffer.concat([
    Buffer.from('{"args":{"position":1,"text":"'),
    Buffer.from([0xff]),
    Buffer.from('"}}'),
  ])
  const response = await fetch(url.replace(/document$/, "tools/text.insert"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: new Uint8Array(bytes),
  })
  expect(response.status).toBe(400)
  expect(await response.json()).toEqual({ error: "invalid_json" })
  expect(dispatchTransaction).not.toHaveBeenCalled()
})

test("execution snapshots describe actual host plugin results and preserve scope on rejection", async () => {
  for (const [reject, batch] of [
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ]) {
    const plugin = new Plugin({
      filterTransaction: () => !reject,
      appendTransaction(transactions, _oldState, state) {
        if (
          transactions.some((transaction) => transaction.docChanged) &&
          !transactions.some((transaction) => transaction.getMeta("host"))
        ) {
          return state.tr.insertText("Host ", 1).setMeta("host", true)
        }
        return null
      },
    })
    let state = EditorState.create({ doc: markedDocument(), plugins: [plugin] })
    const core = createCore({
      getState: () => state,
      tools: [insertText],
      dispatchTransaction: (transaction) => {
        state = state.apply(transaction)
      },
    })
    const before = core.read()
    const { url } = await serve(core)
    const response = await fetch(
      url.replace(/document$/, batch ? "execute" : "tools/text.insert"),
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          batch
            ? {
                snapshot: before.snapshot,
                calls: [
                  {
                    name: "text.insert",
                    args: { at: { ref: "@n1", edge: "start" }, text: "CLI " },
                  },
                ],
              }
            : {
                snapshot: before.snapshot,
                args: { at: { ref: "@n1", edge: "start" }, text: "CLI " },
              },
        ),
      },
    )
    expect(response.status).toBe(200)
    const snapshot = await response.json()
    expectDocument(snapshot, state.doc.toJSON())
    expect(snapshot).toEqual(core.read())
    expect(await (await fetch(url)).json()).toEqual(snapshot)
    if (reject) expect(snapshot).toEqual(before)
    else {
      expect(state.doc.textContent).toContain("Host CLI Hello")
      expect(snapshot.snapshot).not.toBe(before.snapshot)
    }
  }
})

test("batch HTTP validates envelopes, preserves JSON arguments, and reports indexed failures atomically", async () => {
  let state = EditorState.create({ doc: markedDocument() })
  const inspect = defineTool({
    name: "inspect",
    input: z.unknown(),
    execute: ({ state }, args) => state.tr.insertText(JSON.stringify(args), 1),
  })
  const dispatchTransaction = vi.fn((transaction) => {
    state = state.apply(transaction)
  })
  const failing = defineTool({
    name: "failing",
    input: z.unknown(),
    execute() {
      throw new Error("private exception details")
    },
  })
  const core = createCore({
    getState: () => state,
    tools: [insertText, inspect, failing],
    dispatchTransaction,
  })
  const initial = core.read()
  const { url } = await serve(core)
  const endpoint = url.replace(/document$/, "execute")
  const get = await fetch(endpoint)
  expect(get.status).toBe(405)
  expect(get.headers.get("allow")).toBe("POST")
  async function submit(body: unknown, type = "application/json") {
    return fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": type },
      body: JSON.stringify(body),
    })
  }
  for (const body of [
    { calls: [] },
    { snapshot: initial.snapshot, calls: [] },
    { snapshot: initial.snapshot, calls: [{ name: "inspect" }] },
    { snapshot: initial.snapshot, calls: [{ name: "", args: {} }] },
    { snapshot: initial.snapshot, calls: [{ name: "inspect", args: {}, extra: true }] },
    { snapshot: initial.snapshot, calls: [{ name: "inspect", args: {} }], extra: true },
  ]) {
    const response = await submit(body)
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: "invalid_request" })
  }
  expect((await submit({}, "text/plain")).status).toBe(415)
  expect((await submit("x".repeat(1024 * 1024))).status).toBe(413)
  const append = { name: "text.insert", args: { at: { ref: "@n1", edge: "end" }, text: "!" } }
  for (const [call, status, error] of [
    [{ name: "missing", args: {} }, 404, "unknown_tool"],
    [{ name: "text.insert", args: { text: 42 } }, 400, "invalid_arguments"],
    [{ name: "failing", args: {} }, 500, "tool_execution_failed"],
  ] as const) {
    const response = await submit({ snapshot: initial.snapshot, calls: [append, call] })
    expect(response.status).toBe(status)
    expect(await response.json()).toEqual({ error, callIndex: 1, toolName: call.name })
    expect(core.read()).toEqual(initial)
    expect(dispatchTransaction).not.toHaveBeenCalled()
  }
  const args = JSON.parse('{"nested":{"__proto__":{"preserved":true},"$ref":"literal"}}')
  const response = await submit({
    snapshot: initial.snapshot,
    calls: [{ name: "inspect", args }, append],
  })
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual(core.read())
  expect(state.doc.textContent).toContain(JSON.stringify(args))
  expect(dispatchTransaction).toHaveBeenCalledTimes(1)
})
