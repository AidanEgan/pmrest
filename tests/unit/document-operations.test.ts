import { createTestCore as createCore, documentOperation } from "../helpers/document-operations.js"
import { expectDocument } from "../helpers/labeled-document.js"
import { EditorState, Plugin, TextSelection } from "prosemirror-state"
import type { Transaction } from "prosemirror-state"
import { createRequire } from "node:module"
import type { ToolContext } from "@pmrest/core"
import { expect, test, vi } from "vitest"
import * as z from "zod"
import { OperationBatchError, ToolError, ToolInputError } from "@pmrest/core"
import { insertText } from "../fixtures/document-operations.js"
import { doc, p, strong } from "../fixtures/documents.js"

// Exercise the existing batch mechanics independently of deferred reference tracking.
const positionInsert = documentOperation({
  name: "test.insert",
  input: z.strictObject({ position: z.number().int().min(0), text: z.string() }),
  execute({ state }, { position, text }) {
    if (position > state.doc.content.size || !state.doc.resolve(position).parent.inlineContent) {
      throw new ToolError("not_applicable", "Expected inline content")
    }
    return state.tr.insertText(text, position)
  },
})

test("core dispatches insertText through the host and reads fresh state", () => {
  let state = EditorState.create({ doc: doc(p("Hello")) })
  const dispatchTransaction = vi.fn((transaction: Transaction) => {
    state = state.apply(transaction)
  })
  const core = createCore({
    getState: () => state,
    dispatchTransaction,
    documentOperations: [insertText],
  })
  const transaction = core.createOperationTransaction(
    { operation: "text.insert", args: { at: { ref: "@n1", edge: "end" }, text: " Ada" } },
    { snapshot: core.read().snapshot },
  )
  expect(transaction.doc.toJSON()).toEqual(doc(p("Hello Ada")).toJSON())
  expectDocument(core.read(), doc(p("Hello")).toJSON())
  expect(dispatchTransaction).not.toHaveBeenCalled()
  core.dispatchOperation(
    { operation: "text.insert", args: { at: { ref: "@n1", edge: "end" }, text: " Ada" } },
    { snapshot: core.read().snapshot },
  )
  expectDocument(core.read(), doc(p("Hello Ada")).toJSON())
  core.dispatchOperation(
    { operation: "text.insert", args: { at: { ref: "@n1", edge: "end" }, text: "!" } },
    { snapshot: core.read().snapshot },
  )
  expectDocument(core.read(), doc(p("Hello Ada!")).toJSON())
  expect(dispatchTransaction).toHaveBeenCalledTimes(2)
})

test("dispatch requires a callback and never forwards rejected transactions", () => {
  const state = EditorState.create({ doc: doc(p("Hello")) })
  const execute = vi.fn(() => state.tr)
  const tool = documentOperation({
    name: "test",
    description: "Track execution",
    input: z.strictObject({}),
    execute,
  })
  const core = createCore({ getState: () => state, documentOperations: [tool] })
  expect(() =>
    core.dispatchOperation({ operation: "test", args: {} }, { snapshot: core.read().snapshot }),
  ).toThrow(expect.objectContaining({ code: "dispatch_not_configured" }))
  expect(execute).not.toHaveBeenCalled()
  expect(
    core.createOperationTransaction(
      { operation: "test", args: {} },
      { snapshot: core.read().snapshot },
    ).doc,
  ).toBe(state.doc)

  const dispatchTransaction = vi.fn()
  const dispatching = createCore({
    getState: () => state,
    dispatchTransaction,
    documentOperations: [insertText],
  })
  expect(() =>
    dispatching.dispatchOperation(
      { operation: "missing", args: {} },
      { snapshot: dispatching.read().snapshot },
    ),
  ).toThrow(/unavailable|No node tool/)
  expect(() =>
    dispatching.dispatchOperation(
      { operation: "text.insert", args: { text: "x" } },
      { snapshot: dispatching.read().snapshot },
    ),
  ).toThrow(ToolInputError)
  expect(() =>
    dispatching.dispatchOperation(
      { operation: "text.insert", args: { at: { ref: "@d1", edge: "start" }, text: "x" } },
      { snapshot: dispatching.read().snapshot },
    ),
  ).toThrow(ToolError)
  expect(dispatchTransaction).not.toHaveBeenCalled()
  const failure = new Error("Host dispatch failed")
  dispatchTransaction.mockImplementation(() => {
    throw failure
  })
  expect(() =>
    dispatching.dispatchOperation(
      { operation: "text.insert", args: { at: { ref: "@n1", edge: "start" }, text: "x" } },
      { snapshot: dispatching.read().snapshot },
    ),
  ).toThrow(failure)
  expect(dispatchTransaction).toHaveBeenCalledTimes(1)
})

test("insertText preserves marks and rejects invalid arguments and selectors", () => {
  const state = EditorState.create({ doc: doc(p(strong("Hello"))) })
  const core = createCore({ getState: () => state, documentOperations: [insertText] })
  expect(
    core
      .createOperationTransaction(
        { operation: "text.insert", args: { at: { ref: "@n2", edge: "end" }, text: "!" } },
        { snapshot: core.read().snapshot },
      )
      .doc.toJSON(),
  ).toEqual(doc(p(strong("Hello!"))).toJSON())
  for (const args of [
    { position: 1, text: "x" },
    { at: { ref: "@n1", edge: "middle" }, text: "x" },
    { at: { ref: "@m1", edge: "start" }, text: "x" },
    { at: { ref: "@n1", edge: "start" }, text: 5 },
    { text: "x" },
    { at: { ref: "@n1", edge: "start" }, text: "x", extra: true },
  ]) {
    expect(() =>
      core.createOperationTransaction(
        { operation: "text.insert", args: args },
        { snapshot: core.read().snapshot },
      ),
    ).toThrow(
      expect.objectContaining({
        code: "invalid_arguments",
        cause: expect.any(z.ZodError),
      }),
    )
  }
  for (const ref of ["@d1", "@n100"]) {
    expect(() =>
      core.createOperationTransaction(
        { operation: "text.insert", args: { at: { ref, edge: "start" }, text: "x" } },
        { snapshot: core.read().snapshot },
      ),
    ).toThrow(ToolError)
  }
  expect(state.doc.toJSON()).toEqual(doc(p(strong("Hello"))).toJSON())
})

test("registration is explicit, rejects duplicates, and snapshots the supplied definitions", () => {
  const state = EditorState.create({ doc: doc(p("Hello")) })
  const getState = () => state
  const empty = createCore({ getState })
  expect(() =>
    empty.createOperationTransaction(
      { operation: "text.insert", args: {} },
      { snapshot: empty.read().snapshot },
    ),
  ).toThrow(/unavailable|No node tool/)
  expect(() => createCore({ getState, documentOperations: [insertText, insertText] })).toThrow(
    /Duplicate document operation/,
  )
  const definitions = [{ ...insertText }]
  const core = createCore({ getState, documentOperations: definitions })
  definitions[0]!.name = "changed"
  definitions.length = 0
  expect(
    core.createOperationTransaction(
      { operation: "text.insert", args: { at: { ref: "@n1", edge: "start" }, text: "New " } },
      { snapshot: core.read().snapshot },
    ).doc.textContent,
  ).toBe("New Hello")
  expect(Object.isFrozen(insertText)).toBe(true)
})

test("custom tools receive parsed arguments and can compose multiple editing steps", () => {
  const state = EditorState.create({ doc: doc(p("Hello")) })
  const execute = vi.fn(({ state }: { state: EditorState }, { text }: { text: string }) => {
    const tr = state.tr.insertText(text, 1)
    return tr.insertText("!", tr.doc.content.size - 1)
  })
  const custom = documentOperation({
    name: "custom",
    description: "Insert a greeting",
    input: z.strictObject({ text: z.string().trim() }),
    execute,
  })
  const core = createCore({ getState: () => state, documentOperations: [insertText, custom] })
  expect(() =>
    core.createOperationTransaction(
      { operation: "custom", args: {} },
      { snapshot: core.read().snapshot },
    ),
  ).toThrow(ToolInputError)
  expect(execute).not.toHaveBeenCalled()
  expect(
    core.createOperationTransaction(
      { operation: "custom", args: { text: " Hi " } },
      { snapshot: core.read().snapshot },
    ).doc.textContent,
  ).toBe("HiHello!")
})

test("core rejects malformed definitions and transactions from other documents", () => {
  const state = EditorState.create({ doc: doc(p("Hello")) })
  const stale = documentOperation({
    name: "stale",
    description: "Return an unrelated transaction",
    input: z.strictObject({}),
    execute: () => EditorState.create({ doc: doc(p("Different")) }).tr,
  })
  const core = createCore({ getState: () => state, documentOperations: [stale] })
  expect(() =>
    core.createOperationTransaction(
      { operation: "stale", args: {} },
      { snapshot: core.read().snapshot },
    ),
  ).toThrow(/current document/)
  for (const result of [
    null,
    undefined,
    42,
    true,
    "invalid",
    1n,
    Symbol("invalid"),
    { before: state.doc, doc: state.doc, steps: [] },
  ]) {
    const malformed = { ...stale }
    Reflect.set(malformed, "execute", () => result)
    const invalid = createCore({ getState: () => state, documentOperations: [malformed] })
    expect(() =>
      invalid.createOperationTransaction(
        { operation: "stale", args: {} },
        { snapshot: invalid.read().snapshot },
      ),
    ).toThrow(expect.objectContaining({ code: "invalid_transaction" }))
  }
  expect(state.doc.toJSON()).toEqual(doc(p("Hello")).toJSON())
})

test("dispatchTools stages sequential edits and dispatches once, with plugin processing only at the host", () => {
  const filterTransaction = vi.fn(() => true)
  let state = EditorState.create({
    doc: doc(p("Hello")),
    plugins: [new Plugin({ filterTransaction })],
  })
  const dispatchTransaction = vi.fn((transaction: Transaction) => {
    expect(state.doc.textContent).toBe("Hello")
    expect(transaction.steps).toHaveLength(2)
    state = state.apply(transaction)
  })
  const core = createCore({
    getState: () => state,
    dispatchTransaction,
    documentOperations: [positionInsert],
  })
  core.dispatchOperations(
    [
      { name: "test.insert", args: { position: 6, text: " Ada" } },
      { name: "test.insert", args: { position: 10, text: "!" } },
    ].map(({ name, args }) => ({ operation: name, args })),
    { snapshot: core.read().snapshot },
  )
  expectDocument(core.read(), doc(p("Hello Ada!")).toJSON())
  expect(dispatchTransaction).toHaveBeenCalledTimes(1)
  expect(filterTransaction).toHaveBeenCalledTimes(1)
  core.dispatchOperations(
    [].map(({ name, args }) => ({ operation: name, args })),
    { snapshot: core.read().snapshot },
  )
  expect(dispatchTransaction).toHaveBeenCalledTimes(1)
})

test("a failed batch identifies the failing call and leaves host state unchanged", () => {
  const state = EditorState.create({ doc: doc(p("Hello")) })
  const dispatchTransaction = vi.fn()
  const metadata = documentOperation({
    name: "metadata",
    description: "Set metadata",
    input: z.strictObject({}),
    execute: ({ state }) => state.tr.setMeta("custom", true),
  })
  const core = createCore({
    getState: () => state,
    dispatchTransaction,
    documentOperations: [positionInsert, metadata],
  })
  for (const call of [
    { name: "missing", args: {} },
    { name: "test.insert", args: { position: 1, text: 42 } },
    { name: "test.insert", args: { position: 100, text: "x" } },
    { name: "metadata", args: {} },
  ]) {
    try {
      core.dispatchOperations(
        [{ name: "test.insert", args: { position: 1, text: "New " } }, call].map(
          ({ name, args }) => ({ operation: name, args }),
        ),
        {
          snapshot: core.read().snapshot,
        },
      )
      throw new Error("Expected batch failure")
    } catch (error) {
      expect(error).toBeInstanceOf(OperationBatchError)
      expect(error).toMatchObject({ index: 1, operation: call.name, cause: expect.any(Error) })
    }
    expectDocument(core.read(), doc(p("Hello")).toJSON())
    expect(dispatchTransaction).not.toHaveBeenCalled()
  }
  const readonly = createCore({ getState: () => state })
  expect(() =>
    readonly.dispatchOperations(
      [].map(({ name, args }) => ({ operation: name, args })),
      { snapshot: readonly.read().snapshot },
    ),
  ).toThrow(expect.objectContaining({ code: "dispatch_not_configured" }))
})

test("batch tools see staged selection and stored marks", () => {
  let state = EditorState.create({ doc: doc(p("Hello")) })
  const select = documentOperation({
    name: "select",
    description: "Set cursor and marks",
    input: z.strictObject({}),
    execute: ({ state }) =>
      state.tr
        .setSelection(TextSelection.create(state.doc, 2))
        .setStoredMarks([state.schema.marks.strong!.create()])
        .scrollIntoView(),
  })
  const insert = documentOperation({
    name: "insert",
    description: "Insert at the cursor",
    input: z.strictObject({}),
    execute: ({ state }) => state.tr.insertText("!"),
  })
  const dispatchTransaction = vi.fn((transaction: Transaction) => {
    state = state.apply(transaction)
  })
  const core = createCore({
    getState: () => state,
    dispatchTransaction,
    documentOperations: [select, insert],
  })
  core.dispatchOperations(
    [{ name: "select", args: {} }].map(({ name, args }) => ({ operation: name, args })),
    { snapshot: core.read().snapshot },
  )
  expect(state.storedMarks).toEqual([state.schema.marks.strong!.create()])
  core.dispatchOperations(
    [
      { name: "select", args: {} },
      { name: "insert", args: {} },
    ].map(({ name, args }) => ({ operation: name, args })),
    { snapshot: core.read().snapshot },
  )
  expect(state.doc.toJSON()).toEqual(doc(p("H", strong("!"), "ello")).toJSON())
  expect(state.selection.from).toBe(3)
  expect(dispatchTransaction.mock.calls[1]![0].scrolledIntoView).toBe(true)
})

test("batch selection matches sequential application after a selected block is deleted", () => {
  const document = doc(p("A"), p("B"), p("C"))
  const initial = EditorState.create({
    doc: document,
    selection: TextSelection.create(document, 4),
  })
  let state = initial
  const remove = documentOperation({
    name: "removeFirst",
    description: "Remove the second paragraph",
    input: z.strictObject({}),
    execute: ({ state }) => state.tr.delete(3, 6),
  })
  const documentOperations = [remove, positionInsert]
  const calls = [
    { name: "removeFirst", args: {} },
    { name: "test.insert", args: { position: 4, text: "X" } },
  ]
  let expected = initial
  const sequential = createCore({ getState: () => expected, documentOperations })
  for (const call of calls)
    expected = expected.apply(
      sequential.createOperationTransaction(
        { operation: call.name, args: call.args },
        { snapshot: sequential.read().snapshot },
      ),
    )
  const core = createCore({
    getState: () => state,
    documentOperations,
    dispatchTransaction: (transaction) => {
      state = state.apply(transaction)
    },
  })
  core.dispatchOperations(
    calls.map(({ name, args }) => ({ operation: name, args })),
    { snapshot: core.read().snapshot },
  )
  expect(state.doc.toJSON()).toEqual(expected.doc.toJSON())
  expect(state.selection.toJSON()).toEqual(expected.selection.toJSON())
  expect(state.selection.from).toBe(5)
})

test("tools work with a host using CommonJS ProseMirror exports", () => {
  const require = createRequire(import.meta.url)
  const { Schema }: typeof import("prosemirror-model") = require("prosemirror-model")
  const {
    EditorState: HostState,
  }: typeof import("prosemirror-state") = require("prosemirror-state")
  const schema = new Schema({
    nodes: { doc: { content: "paragraph+" }, paragraph: { content: "text*" }, text: {} },
  })
  let state = HostState.create({ schema })
  const core = createCore({
    getState: () => state,
    documentOperations: [insertText, positionInsert],
    dispatchTransaction: (transaction) => {
      state = state.apply(transaction)
    },
  })
  expect(
    core.createOperationTransaction(
      { operation: "text.insert", args: { at: { ref: "@n1", edge: "start" }, text: "preview" } },
      { snapshot: core.read().snapshot },
    ).doc.textContent,
  ).toBe("preview")
  core.dispatchOperation(
    { operation: "text.insert", args: { at: { ref: "@n1", edge: "start" }, text: "Hello" } },
    { snapshot: core.read().snapshot },
  )
  core.dispatchOperations(
    [
      { name: "test.insert", args: { position: 6, text: " Ada" } },
      { name: "test.insert", args: { position: 10, text: "!" } },
    ].map(({ name, args }) => ({ operation: name, args })),
    { snapshot: core.read().snapshot },
  )
  expect(state.doc.textContent).toBe("Hello Ada!")
})

test("document operations preserve prototype handlers and their class receiver", () => {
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
  const tool = documentOperation(new CustomTool())
  const state = EditorState.create({ doc: doc(p("")) })
  const core = createCore({ getState: () => state, documentOperations: [tool] })
  expect(
    core.createOperationTransaction(
      { operation: "class.insert", args: { text: "Ada" } },
      { snapshot: core.read().snapshot },
    ).doc.textContent,
  ).toBe("Hi Ada")
})
