import { createTestCore as createCore, documentOperation } from "../helpers/document-operations.js"
import { EditorState } from "prosemirror-state"
import { expect, onTestFinished, test, vi } from "vitest"
import * as z from "zod"
import { defineNodeTool, defineNodeOperation } from "@pmrest/core"
import { startServer } from "@pmrest/server-vanilla"
import { closeServer } from "../helpers/harness.js"
import {
  receiverDocument,
  receiverNodeTools,
  receiverMarkTools,
} from "../fixtures/receiver-tools.js"

async function setup() {
  let state = EditorState.create({ doc: receiverDocument() })
  let broken = false
  const named = vi.fn(({ state }) => state.tr)
  const dispatch = vi.fn((tr) => {
    state = state.apply(tr)
  })
  const core = createCore({
    getState: () => {
      if (broken) throw new Error("private details")
      return state
    },
    dispatchTransaction: dispatch,
    nodeTools: receiverNodeTools,
    markTools: receiverMarkTools,
    documentOperations: [
      documentOperation({ name: "approve", input: z.unknown(), execute: named }),
    ],
  })
  const server = await startServer({ core, host: "127.0.0.1", port: 0 })
  onTestFinished(() => closeServer(server))
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("No TCP address")
  const base = `http://127.0.0.1:${address.port}/pmrest`
  const post = (body: unknown) =>
    fetch(`${base}/execute`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    })
  return {
    core,
    base,
    post,
    named,
    dispatch,
    break: () => {
      broken = true
    },
  }
}

test("HTTP receiver discovery checks optional snapshots and reports safe route/errors", async () => {
  const h = await setup()
  expect((await fetch(`${h.base}/operations/@n1?snapshot=unknown`)).status).toBe(409)
  const initial = await (await fetch(`${h.base}/document`)).json()
  const suffix = `?snapshot=${encodeURIComponent(initial.snapshot)}`
  for (const [target, kind, type] of [
    ["@d1", "node", "doc"],
    ["@n3", "node", "mention"],
    ["@m1", "mark", "link"],
  ] as const) {
    const response = await fetch(`${h.base}/operations/${encodeURIComponent(target)}${suffix}`)
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toMatchObject({ snapshot: initial.snapshot, target, kind, type })
  }
  for (const [path, status, error] of [
    ["@n1?snapshot=old", 409, "stale_snapshot"],
    [`@n1${suffix}&snapshot=other`, 400, "invalid_request"],
    [`%ZZ${suffix}`, 400, "invalid_reference"],
    [`@n0${suffix}`, 400, "invalid_arguments"],
    [`@n999${suffix}`, 422, "unknown_reference"],
  ] as const) {
    const response = await fetch(`${h.base}/operations/${path}`)
    expect(response.status).toBe(status)
    expect(await response.json()).toMatchObject({ error })
  }
  const method = await fetch(`${h.base}/operations/@n1${suffix}`, { method: "POST" })
  expect(method.status).toBe(405)
  expect(method.headers.get("allow")).toBe("GET")
  expect((await fetch(`${h.base}/operations/@n1/extra${suffix}`)).status).toBe(404)
  expect(h.dispatch).not.toHaveBeenCalled()
  h.break()
  const failed = await fetch(`${h.base}/operations/@n1${suffix}`)
  expect(failed.status).toBe(500)
  expect(await failed.json()).toEqual({ error: "operation_read_failed" })
})

test("HTTP accepts only receiver envelopes and malformed calls never fall through", async () => {
  const h = await setup()
  const { snapshot } = h.core.read()
  const call = { target: "@n6", operation: "approve", args: {} }
  for (const calls of [
    [],
    [{ ...call, target: "@n0" }],
    [{ ...call, name: "approve" }],
    [{ name: "approve", operation: "approve", args: {} }],
    [{ ...call, operation: "" }],
    [{ target: "@n1", operation: "remove", extra: true }],
    [call, { name: "approve", args: {} }],
  ]) {
    const response = await h.post({ snapshot, calls })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: "invalid_request" })
    expect(h.core.read().snapshot).toBe(snapshot)
  }
  expect(h.named).not.toHaveBeenCalled()
  expect(h.dispatch).not.toHaveBeenCalled()
  const good = await h.post({ snapshot, calls: [call] })
  expect(good.status).toBe(200)
  expect(h.dispatch).toHaveBeenCalledOnce()
  expect(h.named).not.toHaveBeenCalled()
  const named = await h.post({
    snapshot: h.core.read().snapshot,
    calls: [{ name: "approve", args: {} }],
  })
  expect(named.status).toBe(400)
  expect(h.named).not.toHaveBeenCalled()
})

test("HTTP receiver execution retains reserved JSON keys and reports indexed failures without publishing", async () => {
  const h = await setup()
  const initial = h.core.read()
  const args = JSON.parse('{"note":{"__proto__":{"preserved":true},"$ref":"literal"}}')
  const calls = [
    { target: "@n1", operation: "setAttrs", args },
    { target: "@n6", operation: "setAttrs", args: { status: "approved" } },
  ]
  const rejected = await h.post({ snapshot: initial.snapshot, calls })
  expect(rejected.status).toBe(422)
  expect(await rejected.json()).toEqual({
    error: "operation_not_available",
    callIndex: 1,
    target: "@n6",
    operation: "setAttrs",
  })
  expect(h.dispatch).not.toHaveBeenCalled()
  expect(h.core.read()).toEqual(initial)
  const good = await h.post({ snapshot: initial.snapshot, calls: [calls[0]] })
  expect(good.status).toBe(200)
  const response = await good.json()
  expect(response.document.content[0].attrs).toEqual(args)
  expect(response).toEqual(h.core.read())
})

test("deep receiver argument validation fails safely without executing either namespace", async () => {
  const h = await setup()
  const { snapshot } = h.core.read()
  const nested = `${"[".repeat(3000)}null${"]".repeat(3000)}`
  const response = await fetch(`${h.base}/execute`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: `{"snapshot":${JSON.stringify(snapshot)},"calls":[{"target":"@n1","operation":"setAttrs","args":${nested}}]}`,
  })
  expect(response.status).toBe(400)
  expect(await response.json()).toEqual({ error: "invalid_request" })
  expect(h.named).not.toHaveBeenCalled()
  expect(h.dispatch).not.toHaveBeenCalled()
})

test("receiver handler errors stay private while retaining their call context", async () => {
  let state = EditorState.create({ doc: receiverDocument() })
  const core = createCore({
    getState: () => state,
    nodeTools: [
      defineNodeTool({
        type: "paragraph",
        operations: {
          fail: defineNodeOperation({
            input: z.strictObject({}),
            execute() {
              throw new Error("private details")
            },
          }),
        },
      }),
    ],
    dispatchTransaction: (tr) => {
      state = state.apply(tr)
    },
  })
  const server = await startServer({ core, host: "127.0.0.1", port: 0 })
  onTestFinished(() => closeServer(server))
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("No TCP address")
  const initial = core.read()
  const response = await fetch(`http://127.0.0.1:${address.port}/pmrest/execute`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      snapshot: initial.snapshot,
      calls: [{ target: "@n1", operation: "fail", args: {} }],
    }),
  })
  expect(response.status).toBe(500)
  expect(await response.json()).toEqual({
    error: "tool_execution_failed",
    callIndex: 0,
    target: "@n1",
    operation: "fail",
  })
  expect(core.read()).toEqual(initial)
})
