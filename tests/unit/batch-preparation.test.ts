import { createCore, defineNodeOperation, defineNodeTool, OperationBatchError } from "@pmrest/core"
import { createDocumentTool, createParagraphTool, createTextTool } from "@pmrest/tools-basic/nodes"
import { EditorState, Plugin } from "prosemirror-state"
import { expect, test, vi } from "vitest"
import * as z from "zod"
import { doc, p } from "../fixtures/documents.js"

const nodeTools = [createDocumentTool(), createParagraphTool(), createTextTool()]
const append = { operation: "appendChild", alias: "$p1", args: { type: "paragraph" } }
const insert = {
  operation: "insertText",
  target: "$p1",
  args: { edge: "end", text: "Hello" },
}

test("prepares ordered transactions through a batch alias without a dispatcher", () => {
  const initial = EditorState.create({ doc: doc(p("Original")) })
  const core = createCore({ getState: () => initial, nodeTools })
  const before = core.read()
  const { transactions, combined } = core.prepareOperations([append, insert], before)

  expect(transactions).toHaveLength(2)
  const [created, edited] = transactions
  expect(created?.before.eq(initial.doc)).toBe(true)
  expect(created?.doc.eq(doc(p("Original"), p()))).toBe(true)
  expect(created && edited?.before.eq(created.doc)).toBe(true)
  expect(edited?.doc.eq(doc(p("Original"), p("Hello")))).toBe(true)
  expect(edited && combined.doc.eq(edited.doc)).toBe(true)
  expect(combined.before.eq(initial.doc)).toBe(true)
  expect(core.read()).toEqual(before)
})

test("preparation retains no-op calls and leaves dispatch and plugin hooks idle", () => {
  const filterTransaction = vi.fn(() => true)
  const appendTransaction = vi.fn(() => null)
  const state = EditorState.create({
    doc: doc(p("Original")),
    plugins: [new Plugin({ filterTransaction, appendTransaction })],
  })
  const dispatchTransaction = vi.fn()
  const core = createCore({ getState: () => state, dispatchTransaction, nodeTools })
  const before = core.read()

  const batch = core.prepareOperations([
    append,
    { ...insert, args: { edge: "end", text: "" } },
    insert,
  ])
  expect(batch.transactions.map((tr) => tr.docChanged)).toEqual([true, false, true])
  expect(batch.combined.doc.eq(doc(p("Original"), p("Hello")))).toBe(true)
  expect(dispatchTransaction).not.toHaveBeenCalled()
  expect(filterTransaction).not.toHaveBeenCalled()
  expect(appendTransaction).not.toHaveBeenCalled()
  expect(core.read()).toEqual(before)
})

test("preparation fails atomically with the later call's index and cause", () => {
  const state = EditorState.create({ doc: doc(p("Original")) })
  const dispatchTransaction = vi.fn()
  const core = createCore({ getState: () => state, dispatchTransaction, nodeTools })
  const before = core.read()
  let error: unknown
  try {
    core.prepareOperations([append, { ...insert, target: "$missing" }])
  } catch (caught) {
    error = caught
  }

  expect(error).toBeInstanceOf(OperationBatchError)
  expect(error).toMatchObject({ index: 1, cause: { code: "unknown_alias" } })
  expect(dispatchTransaction).not.toHaveBeenCalled()
  expect(core.read()).toEqual(before)
})

test("empty preparation returns an unmodified transaction and checks the snapshot", () => {
  let state = EditorState.create({ doc: doc(p("Original")) })
  const execute = vi.fn(() => state.tr)
  const core = createCore({
    getState: () => state,
    nodeTools: [
      defineNodeTool({
        type: "doc",
        operations: { noop: defineNodeOperation({ input: z.strictObject({}), execute }) },
      }),
    ],
  })
  const before = core.read()
  const batch = core.prepareOperations([], before)
  expect(batch.transactions).toEqual([])
  expect(batch.combined.before).toBe(state.doc)
  expect(batch.combined.docChanged).toBe(false)

  state = state.apply(state.tr.insertText("New ", 1))
  const stale = expect.objectContaining({ code: "stale_snapshot" })
  expect(() => core.prepareOperations([], before)).toThrow(stale)
  expect(() => core.prepareOperations([{ operation: "noop" }], before)).toThrow(stale)
  expect(execute).not.toHaveBeenCalled()
})
