import { createTestCore as createCore, documentOperation } from "../helpers/document-operations.js"
import { expectDocument } from "../helpers/labeled-document.js"
import { EditorState, Plugin } from "prosemirror-state"
import { expect, onTestFinished, test, vi } from "vitest"

import * as z from "zod"
import { insertText } from "../fixtures/document-operations.js"
import { startServer } from "@pmrest/server-vanilla"
import type { ServerOptions } from "@pmrest/server-vanilla"
import { closeServer } from "../helpers/harness.js"
import { markedDocument } from "../fixtures/documents.js"
import {
  cyclicPreviewDocument,
  prettyDocuments,
  runtimeAttributesDocument,
} from "../fixtures/pretty-documents.js"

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
  for (const path of [url, `${url}/pretty`]) {
    const failure = await fetch(path)
    expect(failure.status).toBe(500)
    expect(failure.headers.get("content-type")).toBe("application/json; charset=utf-8")
    expect(await failure.json()).toEqual({ error: "document_read_failed" })
  }
})

test.each(prettyDocuments)(
  "HTTP serves $name as UTF-8 plain text",
  async ({ document, outline }) => {
    const state = EditorState.create({ doc: document })
    const core = createCore({ getState: () => state })
    const { url } = await serve(core)
    const response = await fetch(`${url}/pretty`)
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8")
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.text()).toBe(`snapshot "${core.read().snapshot}"\n${outline}`)

    const method = await fetch(`${url}/pretty`, { method: "POST" })
    expect(method.status).toBe(405)
    expect(method.headers.get("allow")).toBe("GET")
    expect(await method.json()).toEqual({ error: "method_not_allowed" })
  },
)

test("HTTP serves the pretty view of a document with runtime-only attributes", async () => {
  const { document, outline } = runtimeAttributesDocument
  const state = EditorState.create({ doc: document })
  const { url } = await serve(createCore({ getState: () => state }))

  const pretty = await fetch(`${url}/pretty`)
  expect(pretty.status).toBe(200)
  expect(pretty.headers.get("content-type")).toBe("text/plain; charset=utf-8")
  const text = await pretty.text()
  expect(text.slice(text.indexOf("\n") + 1)).toBe(outline)

  const json = await fetch(url)
  expect(json.status).toBe(500)
  expect(await json.json()).toEqual({ error: "document_read_failed" })
})

test("HTTP serves both slice formats with document-wide references and snapshot checks", async () => {
  let state = EditorState.create({ doc: runtimeAttributesDocument.document })
  const { url } = await serve(createCore({ getState: () => state }))
  const slice = await fetch(`${url}?slice=%40n3`)
  expect(slice.status).toBe(200)
  expect(slice.headers.get("cache-control")).toBe("no-store")
  const { snapshot, node } = await slice.json()
  expect(node).toEqual({
    $ref: "@n3",
    type: "paragraph",
    content: [{ $ref: "@n4", type: "text", text: "Visible" }],
  })
  const pretty = await fetch(`${url}/pretty?slice=%40n3&snapshot=${snapshot}`)
  expect(pretty.status).toBe(200)
  expect(pretty.headers.get("content-type")).toBe("text/plain; charset=utf-8")
  expect(await pretty.text()).toBe(`snapshot "${snapshot}"\n@n3 paragraph\n  @n4 text "Visible"\n`)

  state = state.apply(state.tr.insertText(" now", state.doc.content.size - 1))
  const current = await (await fetch(`${url}?slice=%40n3`)).json()
  expect(current.snapshot).not.toBe(snapshot)
  expect(current.node.content[0].text).toBe("Visible now")
  for (const route of [url, `${url}/pretty`]) {
    const stale = await fetch(`${route}?slice=%40n3&snapshot=${snapshot}`)
    expect(stale.status).toBe(409)
    expect(stale.headers.get("content-type")).toBe("application/json; charset=utf-8")
    expect(await stale.json()).toEqual({ error: "stale_snapshot", snapshot: current.snapshot })
    for (const [params, status, error] of [
      ["slice=", 400, "invalid_reference"],
      ["slice=%40m1", 400, "invalid_reference"],
      ["slice=%40n999", 404, "unknown_reference"],
      ["slice=%40n3&slice=%40d1", 400, "invalid_request"],
      ["slice=%40n3&snapshot=", 400, "invalid_request"],
      ["slice=%40n3&snapshot=a&snapshot=b", 400, "invalid_request"],
    ] as const) {
      const response = await fetch(`${route}?${params}`)
      expect(response.status).toBe(status)
      expect(await response.json()).toMatchObject({ error })
    }
  }
})

test("both document routes support depth with and without a slice", async () => {
  const state = EditorState.create({ doc: runtimeAttributesDocument.document })
  const { url } = await serve(createCore({ getState: () => state }))
  const shallow = await fetch(`${url}?depth=1`)
  expect(shallow.status).toBe(200)
  expect(shallow.headers.get("pmrest-depth")).toBe("1")
  const { snapshot, document } = await shallow.json()
  expect(document.content).toEqual([
    { $ref: "@n1", type: "paragraph" },
    { $ref: "@n3", type: "paragraph" },
  ])
  const root = await fetch(`${url}/pretty?depth=0`)
  expect(root.status).toBe(200)
  expect(root.headers.get("pmrest-depth")).toBe("0")
  expect(await root.text()).toBe(`snapshot "${snapshot}"\n@d1 doc\n`)

  const slice = await fetch(`${url}?slice=%40n1&depth=0&snapshot=${snapshot}`)
  expect(slice.status).toBe(200)
  expect(slice.headers.get("pmrest-depth")).toBe("0")
  expect(await slice.json()).toEqual({ snapshot, node: document.content[0] })
  const pretty = await fetch(`${url}/pretty?slice=%40n3&depth=1&snapshot=${snapshot}`)
  expect(pretty.status).toBe(200)
  expect(pretty.headers.get("pmrest-depth")).toBe("1")
  expect(await pretty.text()).toBe(`snapshot "${snapshot}"\n@n3 paragraph\n  @n4 text "Visible"\n`)

  for (const [route, params] of [
    [url, "depth=-1"],
    [url, "depth=1.5"],
    [url, "depth=9007199254740992"],
    [`${url}/pretty`, "depth="],
    [`${url}/pretty`, "slice=%40n3&depth=0&depth=1"],
  ]) {
    const invalid = await fetch(`${route}?${params}`)
    expect(invalid.status).toBe(400)
    expect(invalid.headers.has("pmrest-depth")).toBe(false)
    expect(await invalid.json()).toEqual({ error: "invalid_request" })
  }
})

test("HTTP slice reads survive replacement of unrelated cyclic attributes", async () => {
  let state = EditorState.create({ doc: cyclicPreviewDocument("Before") })
  const { url } = await serve(createCore({ getState: () => state }))
  const endpoint = `${url}?slice=%40n3`
  const before = await fetch(endpoint)
  expect(before.status).toBe(200)
  const { snapshot } = await before.json()
  state = EditorState.create({ doc: cyclicPreviewDocument("After") })

  const guarded = await fetch(`${endpoint}&snapshot=${snapshot}`)
  expect(guarded.status).toBe(409)
  const conflict = await guarded.json()
  expect(conflict.error).toBe("stale_snapshot")
  expect(conflict.snapshot).not.toBe(snapshot)
  const fresh = await fetch(endpoint)
  expect(fresh.status).toBe(200)
  expect(await fresh.json()).toMatchObject({
    snapshot: conflict.snapshot,
    node: { content: [{ text: "After" }] },
  })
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

test("removed named-tool routes return 404", async () => {
  const core = createCore({ getState: () => EditorState.create({ doc: markedDocument() }) })
  const { url } = await serve(core)
  for (const path of ["tools", "tools/text.insert"]) {
    for (const method of ["GET", "POST"])
      expect((await fetch(url.replace(/document$/, path), { method })).status).toBe(404)
  }
})

async function executionHarness(plugins: readonly Plugin[] = []) {
  let state = EditorState.create({ doc: markedDocument(), plugins })
  const execute = vi.fn(({ state }) => state.tr)
  const inspect = documentOperation({
    name: "inspect",
    input: z.unknown(),
    execute: ({ state }, args) => state.tr.insertText(JSON.stringify(args), 1),
  })
  const failing = documentOperation({
    name: "failing",
    input: z.unknown(),
    execute() {
      throw new Error("private failure")
    },
  })
  const zodFail = documentOperation({
    name: "zodFail",
    input: z.unknown(),
    execute: ({ state }) => {
      z.string().parse(42)
      return state.tr
    },
  })
  const probe = documentOperation({ name: "probe", input: z.unknown(), execute })
  const dispatch = vi.fn((tr) => {
    state = state.apply(tr)
  })
  const core = createCore({
    getState: () => state,
    documentOperations: [insertText, inspect, failing, zodFail, probe],
    dispatchTransaction: dispatch,
  })
  const { url } = await serve(core)
  const endpoint = url.replace(/document$/, "execute")
  const post = (body: unknown, type = "application/json") =>
    fetch(endpoint, {
      method: "POST",
      headers: { "content-type": type },
      body: JSON.stringify(body),
    })
  return {
    core,
    post,
    endpoint,
    url,
    dispatch,
    execute,
    state: () => state,
    externalEdit() {
      state = state.apply(state.tr.insertText("External ", 1))
    },
  }
}

test("HTTP validates strict invocation envelopes, media, size, UTF-8, and deep JSON before execution", async () => {
  const h = await executionHarness()
  for (const body of [
    { calls: [] },
    { calls: [{ name: "probe", args: {} }] },
    { calls: [{ operation: "probe", target: null }] },
    { snapshot: "", calls: [{ operation: "probe" }] },
    { calls: [{ operation: "probe", extra: true }] },
  ]) {
    const response = await h.post(body)
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: "invalid_request" })
  }
  for (const [body, status, error] of [
    ["{broken", 400, "invalid_json"],
    [
      `{"calls":[{"operation":"probe","args":${"[".repeat(3000)}null${"]".repeat(3000)}}]}`,
      400,
      "invalid_request",
    ],
    ["x".repeat(1024 * 1024 + 1), 413, "request_too_large"],
  ] as const) {
    const response = await fetch(h.endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    })
    expect(response.status).toBe(status)
    expect(await response.json()).toEqual({ error })
  }
  const invalidBytes = new Uint8Array([123, 34, 255, 34, 125])
  expect(
    (
      await fetch(h.endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: invalidBytes,
      })
    ).status,
  ).toBe(400)
  expect((await h.post({}, "text/plain")).status).toBe(415)
  const method = await fetch(h.endpoint)
  expect(method.status).toBe(405)
  expect(method.headers.get("allow")).toBe("POST")
  expect(h.execute).not.toHaveBeenCalled()
  expect(h.dispatch).not.toHaveBeenCalled()
  const valid = await h.post({ calls: [{ operation: "probe", args: null }] })
  expect(valid.status).toBe(200)
  expect(h.execute).toHaveBeenCalledOnce()
})

test("HTTP clients share the current snapshot, including external edits without GET", async () => {
  const h = await executionHarness()
  const documentURL = h.endpoint.replace(/execute$/, "document")
  const initial = await (await fetch(documentURL)).json()
  const calls = [
    { operation: "text.insert", args: { at: { ref: "@n1", edge: "start" }, text: "Added " } },
  ]
  expect((await h.post({ snapshot: initial.snapshot, calls })).status).toBe(200)
  const secondClient = await (await fetch(documentURL)).json()
  expect(secondClient.snapshot).not.toBe(initial.snapshot)
  const stale = await h.post({ snapshot: initial.snapshot, calls })
  expect(stale.status).toBe(409)
  expect(await stale.json()).toEqual({ error: "stale_snapshot", snapshot: secondClient.snapshot })
  h.externalEdit()
  const implicit = await h.post({ calls })
  expect(implicit.status).toBe(200)
  expect(await implicit.json()).toEqual(h.core.read())
  expect(h.state().doc.textContent).toContain("Added External Added")
})

test("HTTP custom document operations preserve primitive/null/reserved JSON arguments", async () => {
  const h = await executionHarness()
  for (const args of [
    null,
    42,
    false,
    [1, null],
    JSON.parse('{"nested":{"__proto__":{"preserved":true},"$ref":"literal"}}'),
  ]) {
    const result = await h.post({ calls: [{ operation: "inspect", args }] })
    expect(result.status).toBe(200)
    expect(h.state().doc.textContent).toContain(JSON.stringify(args))
    expect(await result.json()).toEqual(h.core.read())
  }
})

test("HTTP indexed operation failures preserve privacy and roll back prior calls", async () => {
  const h = await executionHarness()
  const initial = h.core.read()
  const append = {
    operation: "text.insert",
    args: { at: { ref: "@n1", edge: "end" }, text: "discard" },
  }
  for (const [call, status, error] of [
    [{ operation: "missing" }, 422, "operation_not_available"],
    [{ operation: "text.insert", args: { text: 42 } }, 400, "invalid_arguments"],
    [
      { operation: "text.insert", args: { at: { ref: "@n999", edge: "start" }, text: "x" } },
      422,
      "unknown_reference",
    ],
    [{ operation: "failing" }, 500, "tool_execution_failed"],
    [{ operation: "zodFail" }, 500, "tool_execution_failed"],
  ] as const) {
    const result = await h.post({ calls: [append, call] })
    expect(result.status).toBe(status)
    expect(await result.json()).toMatchObject({
      error,
      callIndex: 1,
      target: "@d1",
      operation: call.operation,
    })
    expect(h.core.read()).toEqual(initial)
    expect(h.dispatch).not.toHaveBeenCalled()
  }
})

test.each([false, true])(
  "HTTP readback reflects host filtering/appended transactions (reject=%s)",
  async (reject) => {
    const plugin = new Plugin({
      filterTransaction: () => !reject,
      appendTransaction(transactions, _old, state) {
        if (
          transactions.some((tr) => tr.docChanged) &&
          !transactions.some((tr) => tr.getMeta("host"))
        )
          return state.tr.insertText("Host ", 1).setMeta("host", true)
        return null
      },
    })
    const h = await executionHarness([plugin])
    const initial = h.core.read()
    const response = await h.post({
      calls: [
        { operation: "text.insert", args: { at: { ref: "@n1", edge: "start" }, text: "CLI " } },
      ],
    })
    expect(response.status).toBe(200)
    const result = await response.json()
    expect(result).toEqual(h.core.read())
    expectDocument(result, h.state().doc.toJSON())
    if (reject) expect(result).toEqual(initial)
    else expect(h.state().doc.textContent).toContain("Host CLI Hello")
  },
)

test("HTTP reports dispatch errors without exposing their details or claiming rollback", async () => {
  let state = EditorState.create({ doc: markedDocument() })
  const core = createCore({
    getState: () => state,
    documentOperations: [insertText],
    dispatchTransaction(tr) {
      state = state.apply(tr)
      z.string().parse(42)
    },
  })
  const { url } = await serve(core)
  const result = await fetch(url.replace(/document$/, "execute"), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      calls: [
        { operation: "text.insert", args: { at: { ref: "@n1", edge: "start" }, text: "Applied " } },
      ],
    }),
  })
  expect(result.status).toBe(500)
  expect(await result.json()).toEqual({ error: "tool_execution_failed" })
  expect(state.doc.textContent).toContain("Applied Hello")
})
