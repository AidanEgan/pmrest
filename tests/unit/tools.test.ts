import { expectDocument } from "../helpers/labeled-document.js"
import { EditorState, Plugin, TextSelection } from "prosemirror-state"
import type { Transaction } from "prosemirror-state"
import { createRequire } from "node:module"
import type { ToolContext } from "@pmrest/core"
import { expect, test, vi } from "vitest"
import * as z from "zod"
import { createCore, defineTool, ToolBatchError, ToolError, ToolInputError } from "@pmrest/core"
import { insertText } from "@pmrest/tools-basic"
import { doc, p, strong } from "../fixtures/documents.js"

test("core dispatches insertText through the host and reads fresh state", () => {
  let state = EditorState.create({ doc: doc(p("Hello")) })
  const dispatchTransaction = vi.fn((transaction: Transaction) => { state = state.apply(transaction) })
  const core = createCore({ getState: () => state, dispatchTransaction, tools: [insertText] })
  const transaction = core.createTransaction("text.insert", { position: 6, text: " Ada" })
  expect(transaction.doc.toJSON()).toEqual(doc(p("Hello Ada")).toJSON())
  expectDocument(core.read(), doc(p("Hello")).toJSON())
  expect(dispatchTransaction).not.toHaveBeenCalled()
  core.dispatchTool("text.insert", { position: 6, text: " Ada" })
  expectDocument(core.read(), doc(p("Hello Ada")).toJSON())
  core.dispatchTool("text.insert", { position: 10, text: "!" })
  expectDocument(core.read(), doc(p("Hello Ada!")).toJSON())
  expect(dispatchTransaction).toHaveBeenCalledTimes(2)
})

test("dispatch requires a callback and never forwards rejected transactions", () => {
  const state = EditorState.create({ doc: doc(p("Hello")) })
  const execute = vi.fn(() => state.tr)
  const tool = defineTool({ name: "test", description: "Track execution", input: z.strictObject({}), execute })
  const core = createCore({ getState: () => state, tools: [tool] })
  expect(() => core.dispatchTool("test", {})).toThrow(expect.objectContaining({ code: "dispatch_not_configured" }))
  expect(execute).not.toHaveBeenCalled()
  expect(core.createTransaction("test", {}).doc).toBe(state.doc)

  const dispatchTransaction = vi.fn()
  const dispatching = createCore({ getState: () => state, dispatchTransaction, tools: [insertText] })
  expect(() => dispatching.dispatchTool("missing", {})).toThrow(/Unknown tool/)
  expect(() => dispatching.dispatchTool("text.insert", { text: "x" })).toThrow(ToolInputError)
  expect(() => dispatching.dispatchTool("text.insert", { position: 0, text: "x" })).toThrow(ToolError)
  expect(dispatchTransaction).not.toHaveBeenCalled()
  const failure = new Error("Host dispatch failed")
  dispatchTransaction.mockImplementation(() => { throw failure })
  expect(() => dispatching.dispatchTool("text.insert", { position: 1, text: "x" })).toThrow(failure)
  expect(dispatchTransaction).toHaveBeenCalledTimes(1)
})

test("insertText preserves marks and rejects invalid arguments and positions", () => {
  const state = EditorState.create({ doc: doc(p(strong("Hello"))) })
  const core = createCore({ getState: () => state, tools: [insertText] })
  expect(core.createTransaction("text.insert", { position: 3, text: "!" }).doc.toJSON()).toEqual(doc(p(strong("He!llo"))).toJSON())
  for (const args of [{ position: -1, text: "x" }, { position: 1.5, text: "x" }, { position: 1, text: 5 }, { text: "x" }, { position: 1, text: "x", extra: true }]) {
    expect(() => core.createTransaction("text.insert", args)).toThrow(expect.objectContaining({
      code: "invalid_arguments", cause: expect.any(z.ZodError),
    }))
  }
  for (const position of [0, state.doc.content.size, 100]) {
    expect(() => core.createTransaction("text.insert", { position, text: "x" })).toThrow(ToolError)
  }
  expect(state.doc.toJSON()).toEqual(doc(p(strong("Hello"))).toJSON())
})

test("registration is explicit, rejects duplicates, and snapshots the supplied definitions", () => {
  const state = EditorState.create({ doc: doc(p("Hello")) })
  const getState = () => state
  expect(() => createCore({ getState }).createTransaction("text.insert", {})).toThrow(/Unknown tool/)
  expect(() => createCore({ getState, tools: [insertText, insertText] })).toThrow(/Duplicate tool/)
  const definitions = [{ ...insertText }]
  const core = createCore({ getState, tools: definitions })
  definitions[0]!.name = "changed"
  definitions.length = 0
  expect(core.createTransaction("text.insert", { position: 1, text: "New " }).doc.textContent).toBe("New Hello")
  expect(Object.isFrozen(insertText)).toBe(true)
})

test("custom tools receive parsed arguments and can compose multiple editing steps", () => {
  const state = EditorState.create({ doc: doc(p("Hello")) })
  const execute = vi.fn(({ state }: { state: EditorState }, { text }: { text: string }) => {
    const tr = state.tr.insertText(text, 1)
    return tr.insertText("!", tr.doc.content.size - 1)
  })
  const custom = defineTool({ name: "custom", description: "Insert a greeting", input: z.strictObject({ text: z.string().trim() }), execute })
  const core = createCore({ getState: () => state, tools: [insertText, custom] })
  expect(() => core.createTransaction("custom", {})).toThrow(ToolInputError)
  expect(execute).not.toHaveBeenCalled()
  expect(core.createTransaction("custom", { text: " Hi " }).doc.textContent).toBe("HiHello!")
})

test("core rejects malformed definitions and transactions from other documents", () => {
  const state = EditorState.create({ doc: doc(p("Hello")) })
  const stale = defineTool({
    name: "stale", description: "Return an unrelated transaction", input: z.strictObject({}),
    execute: () => EditorState.create({ doc: doc(p("Different")) }).tr,
  })
  expect(() => defineTool({ ...stale, name: " " })).toThrow(/requires a name/)
  const core = createCore({ getState: () => state, tools: [stale] })
  expect(() => core.createTransaction("stale", {})).toThrow(/current document/)
  for (const result of [null, { before: state.doc, doc: state.doc, steps: [] }]) {
    const malformed = defineTool({ ...stale, execute: () => result as unknown as Transaction })
    expect(() => createCore({ getState: () => state, tools: [malformed] }).createTransaction("stale", {}))
      .toThrow(expect.objectContaining({ code: "invalid_transaction" }))
  }
  expect(state.doc.toJSON()).toEqual(doc(p("Hello")).toJSON())
})

test("dispatchTools stages sequential edits and dispatches once, with plugin processing only at the host", () => {
  const filterTransaction = vi.fn(() => true)
  let state = EditorState.create({
    doc: doc(p("Hello")), plugins: [new Plugin({ filterTransaction })],
  })
  const dispatchTransaction = vi.fn((transaction: Transaction) => {
    expect(state.doc.textContent).toBe("Hello")
    expect(transaction.steps).toHaveLength(2)
    state = state.apply(transaction)
  })
  const core = createCore({ getState: () => state, dispatchTransaction, tools: [insertText] })
  core.dispatchTools([
    { name: "text.insert", args: { position: 6, text: " Ada" } },
    { name: "text.insert", args: { position: 10, text: "!" } },
  ])
  expectDocument(core.read(), doc(p("Hello Ada!")).toJSON())
  expect(dispatchTransaction).toHaveBeenCalledTimes(1)
  expect(filterTransaction).toHaveBeenCalledTimes(1)
  core.dispatchTools([])
  expect(dispatchTransaction).toHaveBeenCalledTimes(1)
})

test("a failed batch identifies the failing call and leaves host state unchanged", () => {
  const state = EditorState.create({ doc: doc(p("Hello")) })
  const dispatchTransaction = vi.fn()
  const metadata = defineTool({
    name: "metadata", description: "Set metadata", input: z.strictObject({}),
    execute: ({ state }) => state.tr.setMeta("custom", true),
  })
  const core = createCore({ getState: () => state, dispatchTransaction, tools: [insertText, metadata] })
  for (const call of [
    { name: "missing", args: {} },
    { name: "text.insert", args: { position: 1, text: 42 } },
    { name: "text.insert", args: { position: 100, text: "x" } },
    { name: "metadata", args: {} },
  ]) {
    try {
      core.dispatchTools([{ name: "text.insert", args: { position: 1, text: "New " } }, call])
      throw new Error("Expected batch failure")
    } catch (error) {
      expect(error).toBeInstanceOf(ToolBatchError)
      expect(error).toMatchObject({ index: 1, toolName: call.name, cause: expect.any(Error) })
    }
    expectDocument(core.read(), doc(p("Hello")).toJSON())
    expect(dispatchTransaction).not.toHaveBeenCalled()
  }
  expect(() => createCore({ getState: () => state }).dispatchTools([])).toThrow(
    expect.objectContaining({ code: "dispatch_not_configured" }),
  )
})

test("batch tools see staged selection and stored marks", () => {
  let state = EditorState.create({ doc: doc(p("Hello")) })
  const select = defineTool({
    name: "select", description: "Set cursor and marks", input: z.strictObject({}),
    execute: ({ state }) => state.tr.setSelection(TextSelection.create(state.doc, 2))
      .setStoredMarks([state.schema.marks.strong!.create()]).scrollIntoView(),
  })
  const insert = defineTool({
    name: "insert", description: "Insert at the cursor", input: z.strictObject({}),
    execute: ({ state }) => state.tr.insertText("!"),
  })
  const dispatchTransaction = vi.fn((transaction: Transaction) => { state = state.apply(transaction) })
  const core = createCore({ getState: () => state, dispatchTransaction, tools: [select, insert] })
  core.dispatchTools([{ name: "select", args: {} }])
  expect(state.storedMarks).toEqual([state.schema.marks.strong!.create()])
  core.dispatchTools([{ name: "select", args: {} }, { name: "insert", args: {} }])
  expect(state.doc.toJSON()).toEqual(doc(p("H", strong("!"), "ello")).toJSON())
  expect(state.selection.from).toBe(3)
  expect(dispatchTransaction.mock.calls[1]![0].scrolledIntoView).toBe(true)
})

test("batch selection matches sequential application after a selected block is deleted", () => {
  const document = doc(p("A"), p("B"), p("C"))
  const initial = EditorState.create({ doc: document, selection: TextSelection.create(document, 4) })
  let state = initial
  const remove = defineTool({
    name: "remove", description: "Remove the second paragraph", input: z.strictObject({}),
    execute: ({ state }) => state.tr.delete(3, 6),
  })
  const tools = [remove, insertText]
  const calls = [
    { name: "remove", args: {} },
    { name: "text.insert", args: { position: 4, text: "X" } },
  ]
  let expected = initial
  const sequential = createCore({ getState: () => expected, tools })
  for (const call of calls) expected = expected.apply(sequential.createTransaction(call.name, call.args))
  const core = createCore({
    getState: () => state, tools,
    dispatchTransaction: transaction => { state = state.apply(transaction) },
  })
  core.dispatchTools(calls)
  expect(state.doc.toJSON()).toEqual(expected.doc.toJSON())
  expect(state.selection.toJSON()).toEqual(expected.selection.toJSON())
  expect(state.selection.from).toBe(5)
})

test("tools work with a host using CommonJS ProseMirror exports", () => {
  const require = createRequire(import.meta.url)
  const { Schema } = require("prosemirror-model") as typeof import("prosemirror-model")
  const { EditorState: HostState } = require("prosemirror-state") as typeof import("prosemirror-state")
  const schema = new Schema({ nodes: { doc: { content: "paragraph+" }, paragraph: { content: "text*" }, text: {} } })
  let state = HostState.create({ schema })
  const core = createCore({
    getState: () => state, tools: [insertText],
    dispatchTransaction: transaction => { state = state.apply(transaction) },
  })
  expect(core.createTransaction("text.insert", { position: 1, text: "preview" }).doc.textContent).toBe("preview")
  core.dispatchTool("text.insert", { position: 1, text: "Hello" })
  core.dispatchTools([
    { name: "text.insert", args: { position: 6, text: " Ada" } },
    { name: "text.insert", args: { position: 10, text: "!" } },
  ])
  expect(state.doc.textContent).toBe("Hello Ada!")
})

test("defineTool preserves prototype handlers and their class receiver", () => {
  const input = z.strictObject({ text: z.string() })
  class CustomTool {
    readonly name = "class.insert"
    readonly description = "Insert text with a prefix"
    readonly input = input
    #prefix = "Hi "
    execute({ state }: ToolContext, { text }: z.output<typeof input>) {
      return state.tr.insertText(this.#prefix + text, 1)
    }
  }
  const tool = defineTool(new CustomTool())
  const state = EditorState.create({ doc: doc(p("")) })
  const core = createCore({ getState: () => state, tools: [tool] })
  expect(core.createTransaction("class.insert", { text: "Ada" }).doc.textContent).toBe("Hi Ada")
})
