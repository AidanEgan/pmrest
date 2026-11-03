import { createTestCore as createCore, documentOperation } from "../helpers/document-operations.js"
import { Schema } from "prosemirror-model"
import type { Node } from "prosemirror-model"
import { EditorState, TextSelection } from "prosemirror-state"
import { expect, test, vi } from "vitest"
import * as z from "zod"

import type { ReferenceResolver } from "@pmrest/core"
import { NodeSelectorSchema, MarkSelectorSchema, PointSelectorSchema } from "@pmrest/core/protocol"
import { insertText } from "../fixtures/document-operations.js"
import { doc, p, markedDocument } from "../fixtures/documents.js"

function inspectReferences(document: Node, inspect: (refs: ReferenceResolver) => void) {
  const tool = documentOperation({
    name: "inspect",
    input: z.strictObject({}),
    execute({ state, refs }) {
      inspect(refs)
      return state.tr
    },
  })
  const core = createCore({
    getState: () => EditorState.create({ doc: document }),
    documentOperations: [tool],
  })
  core.createOperationTransaction(
    { operation: "inspect", args: {} },
    { snapshot: core.read().snapshot },
  )
}

test("node and mark resolution agrees with ProseMirror positions for shared occurrences", () => {
  const shared = markedDocument().child(0)
  const source = doc(shared, shared)
  inspectReferences(source, (refs) => {
    expect(refs.node({ ref: "@d1" })).toMatchObject({
      node: source,
      path: [],
      position: null,
      from: 0,
      to: source.content.size,
      contentFrom: 0,
      contentTo: source.content.size,
    })
    let nodeIndex = 0
    let markIndex = 0
    source.descendants((node, position) => {
      const target = refs.node({ ref: `@n${++nodeIndex}` })
      expect(target.node).toBe(node)
      expect(target.position).toBe(position)
      expect(target.from).toBe(position)
      expect(target.to).toBe(position + node.nodeSize)
      node.marks.forEach((mark, index) => {
        const target = refs.mark({ ref: `@m${++markIndex}` })
        expect(target.owner.node).toBe(node)
        expect(target.owner.position).toBe(position)
        expect(target.mark).toBe(mark)
        expect(target.index).toBe(index)
      })
    })
    expect(nodeIndex).toBe(6)
    expect(markIndex).toBe(6)
    expect(refs.node({ ref: "@n2" }).contentFrom).toBe(1)
    expect(refs.node({ ref: "@n2" }).contentTo).toBe(7)
    expect(refs.node({ ref: "@n4" }).path).toEqual([1])
    expect(refs.mark({ ref: "@m3" }).mark.attrs.href).toBe("/people/42")
    expect(refs.mark({ ref: "@m6" }).owner.position).not.toBe(
      refs.mark({ ref: "@m3" }).owner.position,
    )
  })
})

test("semantic edges handle root, text, leaf atoms, and non-leaf atoms under a custom schema", () => {
  const schema = new Schema({
    topNode: "article",
    nodes: {
      article: { content: "paragraph+" },
      paragraph: { content: "inline*" },
      text: { group: "inline" },
      box: { inline: true, atom: true, group: "inline", content: "text*" },
      hard_break: { inline: true, group: "inline" },
    },
  })
  const source = schema.node("article", null, [
    schema.node("paragraph", null, schema.text("Lead")),
    schema.node("paragraph", null, [
      schema.node("box", null, schema.text("in")),
      schema.node("hard_break"),
    ]),
  ])
  inspectReferences(source, (refs) => {
    expect(refs.point({ ref: "@d1", edge: "start" })).toBe(0)
    expect(refs.point({ ref: "@d1", edge: "end" })).toBe(13)
    expect(refs.point({ ref: "@n2", edge: "start" })).toBe(1)
    expect(refs.point({ ref: "@n2", edge: "end" })).toBe(5)
    for (const [edge, expected] of [
      ["before", 7],
      ["after", 11],
      ["start", 8],
      ["end", 10],
    ] as const) {
      expect(refs.point({ ref: "@n4", edge })).toBe(expected)
    }
    expect(refs.point({ ref: "@n6", edge: "before" })).toBe(11)
    expect(refs.point({ ref: "@n6", edge: "after" })).toBe(12)
    for (const [ref, edges] of [
      ["@d1", ["before", "after"]],
      ["@n6", ["start", "end"]],
    ] as const) {
      for (const edge of edges) {
        expect(() => refs.point({ ref, edge })).toThrow(
          expect.objectContaining({ code: "invalid_reference_edge" }),
        )
      }
    }
  })
})

test("selectors and helpers reject unknown references, wrong kinds, and malformed edges", () => {
  expect(NodeSelectorSchema.safeParse({ ref: "@n1" }).success).toBe(true)
  expect(MarkSelectorSchema.safeParse({ ref: "@m1" }).success).toBe(true)
  for (const invalid of [
    { ref: "@n0", edge: "end" },
    { ref: "@m1", edge: "end" },
    { ref: "@n1", edge: "middle" },
    { ref: "@n1", edge: "end", offset: 1 },
  ]) {
    expect(PointSelectorSchema.safeParse(invalid).success).toBe(false)
  }
  inspectReferences(markedDocument(), (refs) => {
    expect(() => refs.node({ ref: "@n999" })).toThrow(
      expect.objectContaining({ code: "unknown_reference" }),
    )
    expect(() => refs.mark({ ref: "@m999" })).toThrow(
      expect.objectContaining({ code: "unknown_reference" }),
    )
    expect(() => refs.node({ ref: "@m1" })).toThrow(
      expect.objectContaining({ code: "reference_kind_mismatch" }),
    )
    expect(() => refs.mark({ ref: "@n2" })).toThrow(
      expect.objectContaining({ code: "reference_kind_mismatch" }),
    )
  })
})

test("snapshot checks reject execution before handlers or host dispatch", () => {
  let state = EditorState.create({ doc: doc(p("Hello")) })
  const execute = vi.fn(({ state }) => state.tr)
  const dispatchTransaction = vi.fn()
  const tool = documentOperation({ name: "inspect", input: z.strictObject({}), execute })
  const core = createCore({
    getState: () => state,
    documentOperations: [tool],
    dispatchTransaction,
  })
  expect(() =>
    core.dispatchOperation({ operation: "inspect", args: {} }, { snapshot: "unknown" }),
  ).toThrow(expect.objectContaining({ code: "stale_snapshot" }))
  const initial = core.read()
  expect(() =>
    core.dispatchOperation({ operation: "inspect", args: {} }, { snapshot: "other-core" }),
  ).toThrow(expect.objectContaining({ code: "stale_snapshot" }))
  state = state.apply(state.tr.insertText("New ", 1))
  expect(() => core.dispatchOperation({ operation: "inspect", args: {} }, initial)).toThrow(
    expect.objectContaining({ code: "stale_snapshot" }),
  )
  expect(() =>
    core.dispatchOperations(
      [].map(({ name, args }) => ({ operation: name, args })),
      initial,
    ),
  ).toThrow(expect.objectContaining({ code: "stale_snapshot" }))
  const updated = core.read()
  expect(updated.snapshot).not.toBe(initial.snapshot)
  expect(() => core.dispatchOperation({ operation: "inspect", args: {} }, initial)).toThrow(
    expect.objectContaining({ code: "stale_snapshot" }),
  )
  expect(execute).not.toHaveBeenCalled()
  expect(dispatchTransaction).not.toHaveBeenCalled()
  expect(core.read()).toEqual(updated)
})

test("execution captures fresh state once and allows selection changes and equal document copies", () => {
  let state = EditorState.create({ doc: doc(p("Hello")) })
  const getState = vi.fn(() => state)
  const core = createCore({ getState, documentOperations: [insertText] })
  const initial = core.read()
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 3)))
  const copy = doc(p("Hello"))
  state = EditorState.create({ doc: copy, selection: TextSelection.create(copy, 3) })
  getState.mockClear()
  const transaction = core.createOperationTransaction(
    { operation: "text.insert", args: { at: { ref: "@n1", edge: "end" }, text: "!" } },
    initial,
  )
  expect(transaction.before).toBe(state.doc)
  expect(transaction.doc.textContent).toBe("Hello!")
  expect(getState).toHaveBeenCalledTimes(1)
})

test("returned projection mutation cannot change the retained reference index", () => {
  const state = EditorState.create({ doc: doc(p("Hello")) })
  const core = createCore({ getState: () => state, documentOperations: [insertText] })
  const view = core.read()
  view.document.content![0]!.$ref = "@n999"
  view.document.content = []
  const transaction = core.createOperationTransaction(
    { operation: "text.insert", args: { at: { ref: "@n1", edge: "start" }, text: "@n999" } },
    view,
  )
  expect(transaction.doc.textContent).toBe("@n999Hello")
  expect(state.doc.textContent).toBe("Hello")
})

test("batches resolve repeated edges against the current candidate", () => {
  let state = EditorState.create({ doc: doc(p("Hello")) })
  const dispatchTransaction = vi.fn((transaction) => {
    state = state.apply(transaction)
  })
  const core = createCore({
    getState: () => state,
    documentOperations: [insertText],
    dispatchTransaction,
  })
  const call = { name: "text.insert", args: { at: { ref: "@n1", edge: "end" }, text: "!" } }
  core.dispatchOperations(
    [call, call].map(({ name, args }) => ({ operation: name, args })),
    core.read(),
  )
  expect(state.doc.textContent).toBe("Hello!!")
  expect(dispatchTransaction).toHaveBeenCalledTimes(1)
})

test("a custom inline root supports insertion at its content edges and empty text preserves scope", () => {
  const schema = new Schema({
    topNode: "article",
    nodes: { article: { content: "text*" }, text: {} },
  })
  let state = EditorState.create({ schema })
  const core = createCore({
    getState: () => state,
    documentOperations: [insertText],
    dispatchTransaction: (transaction) => {
      state = state.apply(transaction)
    },
  })
  const initial = core.read()
  core.dispatchOperation(
    { operation: "text.insert", args: { at: { ref: "@d1", edge: "start" }, text: "" } },
    initial,
  )
  expect(core.read()).toEqual(initial)
  core.dispatchOperation(
    { operation: "text.insert", args: { at: { ref: "@d1", edge: "end" }, text: "Root" } },
    initial,
  )
  expect(state.doc.textContent).toBe("Root")
})
