import { createCore, defineNodeTool, defineNodeOperation } from "@pmrest/core"
import * as publicAPI from "@pmrest/core"
import * as z from "zod"
import { EditorState } from "prosemirror-state"
import { expect, test } from "vitest"

import { basicDefinitions } from "../fixtures/basic-definitions.js"

test("local snapshot omission proceeds before a read and after external host changes", () => {
  const f = basicDefinitions()
  let state = EditorState.create({ doc: f.document() })
  const core = createCore({
    getState: () => state,
    nodeTools: f.nodeTools,
    dispatchTransaction: (transaction) => {
      state = state.apply(transaction)
    },
  })
  const call = {
    target: "@d1",
    operation: "appendChild",
    args: { type: "paragraph", text: "Added" },
  }
  core.dispatchOperation(call)
  const before = core.read()
  state = state.apply(state.tr.insertText("External", 1))
  expect(() => core.dispatchOperation(call, before)).toThrow(
    expect.objectContaining({ code: "stale_snapshot" }),
  )
  core.dispatchOperation(call)
  const current = core.read()
  core.dispatchOperation(call, current)
  expect(core.read().snapshot).not.toBe(current.snapshot)
  expect(core.readOperations().target).toBe("@d1")
  expect(() => core.dispatchOperation(call, { snapshot: "" })).toThrow(
    expect.objectContaining({ code: "invalid_request" }),
  )
})

test("document invocation defaults preserve custom inputs and custom top-node bindings", () => {
  const f = basicDefinitions({ ...basicDefinitions().names, doc: "article" })
  let state = EditorState.create({ doc: f.document() })
  const received: unknown[] = []
  const document = defineNodeTool({
    type: "article",
    operations: {
      inspect: defineNodeOperation({
        input: z.unknown(),
        execute({ state, target, receiver }, args) {
          expect(target).toBe("@d1")
          expect(receiver.node.type.name).toBe("article")
          received.push(args)
          return state.tr
        },
      }),
    },
  })
  const core = createCore({
    getState: () => state,
    nodeTools: [document],
    dispatchTransaction: (tr) => {
      state = state.apply(tr)
    },
  })
  core.dispatchOperation({ operation: "inspect" })
  for (const args of [null, false, 0, "", [1], undefined])
    core.dispatchOperation({ operation: "inspect", args })
  expect(received).toEqual([{}, null, false, 0, "", [1], undefined])
  const id = core.read().snapshot
  core.dispatchOperations([
    { operation: "inspect" },
    { target: "@d1", operation: "inspect", args: null },
  ])
  expect(core.read().snapshot).toBe(id)
  for (const target of [null, "", "@d2", 42])
    expect(() =>
      Reflect.apply(core.dispatchOperation, core, [{ operation: "inspect", target }]),
    ).toThrow()
  for (const snapshot of [null, "", 42])
    expect(() =>
      Reflect.apply(core.dispatchOperation, core, [{ operation: "inspect" }, { snapshot }]),
    ).toThrow(expect.objectContaining({ code: "invalid_request" }))
})

test("named-tool API is absent and legacy registration is rejected", () => {
  const state = EditorState.create({ doc: basicDefinitions().document() })
  expect(publicAPI).not.toHaveProperty("defineTool")
  const core = createCore({ getState: () => state })
  for (const name of [
    "createTransaction",
    "dispatchTool",
    "dispatchTools",
    "listTools",
    "readTool",
  ])
    expect(core).not.toHaveProperty(name)
  expect(() =>
    Reflect.apply(createCore, undefined, [{ getState: () => state, tools: [] }]),
  ).toThrow(expect.objectContaining({ code: "invalid_core_options" }))
  expect(() => core.dispatchOperation({ operation: "inspect" })).toThrow(
    expect.objectContaining({ code: "dispatch_not_configured" }),
  )
  expect(core.readOperations().tool.status).toBe("unregistered")
})

test("omitted document targets and explicit node/mark targets share one batch baseline", () => {
  const f = basicDefinitions()
  let state = EditorState.create({
    doc: f.build.doc(f.build.p(f.schema.text("Hello", [f.schema.marks.bold!.create()]))),
  })
  let dispatches = 0
  const core = createCore({
    getState: () => state,
    nodeTools: f.nodeTools,
    markTools: f.markTools,
    dispatchTransaction(tr) {
      dispatches++
      state = state.apply(tr)
    },
  })
  const baseline = core.read()
  core.dispatchOperations(
    [
      { operation: "appendChild", args: { type: "paragraph", text: "New" } },
      { target: "@n1", operation: "setAttrs", args: { note: "Reviewed" } },
      { target: "@m1", operation: "remove" },
    ],
    { snapshot: baseline.snapshot },
  )
  expect(dispatches).toBe(1)
  expect(state.doc.childCount).toBe(2)
  expect(state.doc.firstChild!.attrs.note).toBe("Reviewed")
  expect(state.doc.firstChild!.firstChild!.marks).toEqual([])
  expect(state.doc.lastChild!.textContent).toBe("New")
  expect(core.read().snapshot).not.toBe(baseline.snapshot)
})
