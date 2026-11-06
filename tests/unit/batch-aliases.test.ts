import { EditorState } from "prosemirror-state"
import type { Transaction } from "prosemirror-state"
import { Fragment } from "prosemirror-model"
import { expect, test, vi } from "vitest"
import * as z from "zod"
import { createCore, defineNodeTool, defineNodeOperation, OperationBatchError } from "@pmrest/core"
import type { NodeOperation, OperationCall } from "@pmrest/core"
import {
  NodeSelectorSchema,
  PointSelectorSchema,
  SiblingRangeSelectorSchema,
} from "@pmrest/core/protocol"
import { doc, p, strong } from "../fixtures/documents.js"
import type { Node } from "prosemirror-model"

const empty = z.strictObject({})
const primary = { nodes: { node: { kind: "node" } }, primary: "node" } satisfies NonNullable<
  NodeOperation["results"]
>
const append = defineNodeOperation({
  input: z.strictObject({ text: z.string().optional() }),
  results: primary,
  execute({ state }, { text }) {
    const transaction = state.tr.insert(state.doc.content.size, p(text ?? ""))
    return {
      transaction,
      results: { node: { kind: "node", path: [transaction.doc.childCount - 1] } },
    }
  },
})
const name = defineNodeOperation({
  input: NodeSelectorSchema,
  results: primary,
  execute({ state, refs }, selector) {
    return {
      transaction: state.tr,
      results: { node: { kind: "node", path: refs.node(selector).path } },
    }
  },
})
const insert = defineNodeOperation({
  input: z.strictObject({ at: PointSelectorSchema, text: z.string() }),
  execute({ state, refs }, { at, text }) {
    return state.tr.insertText(text, refs.point(at))
  },
})
const edit = defineNodeOperation({
  input: z.strictObject({ text: z.string() }),
  execute({ state, receiver }, { text }) {
    return state.tr.insertText(text, receiver.contentTo!)
  },
})
const remove = defineNodeOperation({
  input: empty,
  execute({ state, receiver }) {
    return state.tr.delete(receiver.from, receiver.to)
  },
})
const sameResults = {
  nodes: { left: { kind: "node" }, right: { kind: "node" }, all: { kind: "nodes" } },
} satisfies NonNullable<NodeOperation["results"]>
const pair = defineNodeOperation({
  input: empty,
  results: sameResults,
  execute({ state }) {
    const shared = p("Same")
    const transaction = state.tr.insert(state.doc.content.size, [shared, shared])
    const index = state.doc.childCount
    return {
      transaction,
      results: {
        left: { kind: "node", path: [index] },
        right: { kind: "node", path: [index + 1] },
        all: { kind: "nodes", paths: [[index], [index + 1]] },
      },
    }
  },
})
function setup(extra: Record<string, NodeOperation> = {}, document: Node = doc(p("Original"))) {
  let state = EditorState.create({ doc: document })
  const dispatch = vi.fn((transaction: Transaction) => {
    state = state.apply(transaction)
  })
  const core = createCore({
    getState: () => state,
    dispatchTransaction: dispatch,
    nodeTools: [
      defineNodeTool({ type: "doc", operations: { append, name, insert, pair, ...extra } }),
      defineNodeTool({ type: "paragraph", operations: { edit, remove, ...extra } }),
    ],
  })
  return { core, dispatch, state: () => state }
}
function failed(h: ReturnType<typeof setup>, calls: OperationCall[], code: string, index: number) {
  const before = h.core.read()
  let error: unknown
  try {
    h.core.dispatchOperations(calls)
  } catch (caught) {
    error = caught
  }
  expect(error).toBeInstanceOf(OperationBatchError)
  expect(error).toMatchObject({ index, cause: { code } })
  expect(h.dispatch).not.toHaveBeenCalled()
  expect(h.core.read()).toEqual(before)
}

test("a created alias can be edited through receiver dispatch and nested points; literals stay literal", () => {
  const h = setup()
  h.core.dispatchOperations([
    { operation: "append", alias: "$p1" },
    { operation: "edit", target: "$p1", args: { text: "Hello" } },
    { operation: "insert", args: { at: { ref: "$p1", edge: "end" }, text: "$p1" } },
  ])
  expect(h.state().doc.eq(doc(p("Original"), p("Hello$p1")))).toBe(true)
  expect(h.dispatch).toHaveBeenCalledTimes(1)
  expect(h.core.read().document.content?.map((node) => node.$ref)).toEqual(["@n1", "@n3"])
  expect(() =>
    h.core.dispatchOperation({ operation: "edit", target: "$p1", args: { text: "!" } }),
  ).toThrow("unknown_alias")
  h.dispatch.mockClear()
  failed(h, [{ operation: "edit", target: "$p1", args: { text: "!" } }], "unknown_alias", 0)
  h.core.dispatchOperations([{ operation: "append", alias: "$p1" }])
  expect(h.dispatch).toHaveBeenCalledTimes(1)
})

test("named scalar and collection aliases distinguish identical Node objects by occurrence", () => {
  const h = setup()
  h.core.dispatchOperations([
    { operation: "pair", aliases: { left: "$left", right: "$right", all: [null, "$alsoRight"] } },
    { operation: "edit", target: "$left", args: { text: " L" } },
    { operation: "edit", target: "$right", args: { text: " R" } },
    { operation: "edit", target: "$alsoRight", args: { text: "!" } },
  ])
  expect(h.state().doc.eq(doc(p("Original"), p("Same L"), p("Same R!")))).toBe(true)
})

test("aliases and an existing ref can name one occurrence without invalidating continuity or marks", () => {
  const carry = defineNodeOperation({
    input: empty,
    execute({ state, refs }) {
      const children: Node[] = []
      state.doc.forEach((node) => {
        children.push(node)
      })
      const transaction = state.tr.replaceWith(
        0,
        state.doc.content.size,
        Fragment.fromArray([p("Before"), ...children]),
      )
      return { transaction, referenceEffects: refs.preserve(transaction.doc) }
    },
  })
  const h = setup({ carry }, doc(p(strong("Original"))))
  h.core.dispatchOperations([
    { operation: "name", aliases: { node: "$a" }, args: { ref: "@n1" } },
    { operation: "name", alias: "$b", args: { ref: "$a" } },
    { operation: "carry" },
    { operation: "edit", target: "$a", args: { text: "A" } },
    { operation: "edit", target: "@n1", args: { text: "B" } },
    { operation: "edit", target: "$b", args: { text: "C" } },
  ])
  expect(h.state().doc.child(1).textContent).toBe("OriginalABC")
  expect(h.state().doc.child(1).child(0).marks).toHaveLength(1)
})

test("new aliases survive explicit preservation, attribute edits, and positional shifts", () => {
  const move = defineNodeOperation({
    input: empty,
    execute({ state, refs }) {
      const target = state.doc.lastChild!
      const transaction = state.tr
        .delete(state.doc.content.size - target.nodeSize, state.doc.content.size)
        .insert(0, target)
      return { transaction, referenceEffects: refs.preserve(transaction.doc) }
    },
  })
  const attrs = defineNodeOperation({
    input: empty,
    execute({ state, receiver }) {
      return state.tr.setNodeMarkup(receiver.from, undefined, { note: "updated" })
    },
  })
  const h = setup({ move, attrs })
  h.core.dispatchOperations([
    { operation: "append", alias: "$p", args: { text: "New" } },
    { operation: "move" },
    { operation: "attrs", target: "$p" },
    { operation: "edit", target: "$p", args: { text: "!" } },
  ])
  expect(h.state().doc.child(0).textContent).toBe("New!")
  expect(h.state().doc.child(0).attrs.note).toBe("updated")
})

test("sibling selectors resolve aliases and mark resolution rejects their node kind", () => {
  const siblings = defineNodeOperation({
    input: SiblingRangeSelectorSchema,
    execute({ state, refs }, range) {
      expect(refs.siblings(range)).toHaveLength(2)
      return state.tr
    },
  })
  const mark = defineNodeOperation({
    input: empty,
    execute({ state, refs }) {
      refs.mark({ ref: "$l" })
      return state.tr
    },
  })
  const h = setup({ siblings, mark })
  const calls = [
    { operation: "pair", aliases: { left: "$l", right: "$r" } },
    { operation: "siblings", args: { from: { ref: "$l" }, to: { ref: "$r" } } },
  ]
  h.core.dispatchOperations(calls)
  h.dispatch.mockClear()
  failed(h, [...calls, { operation: "mark" }], "reference_kind_mismatch", 2)
})

for (const calls of [
  [
    { operation: "append", alias: "$same" },
    { operation: "append", alias: "$same" },
  ],
  [{ operation: "pair", aliases: { left: "$same", right: "$same" } }],
  [{ operation: "pair", aliases: { all: ["$same", "$same"] } }],
  [
    { operation: "append", alias: "$same" },
    { operation: "remove", target: "$same" },
    { operation: "append", alias: "$same" },
  ],
])
  test("duplicate aliases are rejected before any handler executes", () => {
    const execute = vi.fn(append.execute)
    const h = setup({
      append: defineNodeOperation({ input: append.input, results: primary, execute }),
    })
    failed(h, calls, "duplicate_alias", calls.length - 1)
    expect(execute).not.toHaveBeenCalled()
  })

for (const calls of [
  [
    { operation: "edit", target: "$future", args: { text: "!" } },
    { operation: "append", alias: "$future" },
  ],
  [{ operation: "edit", target: "$self", alias: "$self", args: { text: "!" } }],
])
  test("forward and self references fail atomically", () => {
    failed(setup(), calls, "unknown_alias", 0)
  })

test("deletion invalidates every name and rolls back; aliases never retarget a replacement", () => {
  failed(
    setup(),
    [
      { operation: "append", alias: "$p" },
      { operation: "name", alias: "$other", args: { ref: "$p" } },
      { operation: "remove", target: "$p" },
      { operation: "append" },
      { operation: "edit", target: "$other", args: { text: "!" } },
    ],
    "alias_invalidated",
    4,
  )
})

for (const [call, code] of [
  [
    { operation: "insert", alias: "$a", args: { at: { ref: "@n1", edge: "end" }, text: "!" } },
    "alias_not_supported",
  ],
  [{ operation: "pair", alias: "$a" }, "alias_not_supported"],
  [{ operation: "append", aliases: { missing: "$a" } }, "alias_not_supported"],
  [{ operation: "append", aliases: { node: ["$a"] } }, "invalid_alias_binding"],
  [{ operation: "pair", aliases: { all: "$a" } }, "invalid_alias_binding"],
  [{ operation: "pair", aliases: { all: ["$a"] } }, "invalid_alias_binding"],
  [{ operation: "append", alias: "bad" }, "invalid_arguments"],
] satisfies [OperationCall, string][])
  test(`invalid alias requests fail: ${code}`, () => {
    failed(setup(), [call], code, 0)
  })

for (const reported of [
  undefined,
  null,
  [],
  { extra: { kind: "node", path: [] } },
  { node: { kind: "nodes", paths: [[]] } },
  { node: { kind: "node", path: [999] } },
  { node: { kind: "node", path: [-1] } },
  { node: { kind: "node", path: [0.5] } },
  { node: { kind: "node", path: [0, 0, 0] } },
  JSON.parse('{"__proto__":{"kind":"node","path":[]}}'),
])
  test("invalid operation outputs fail even without an alias request", () => {
    const bad = defineNodeOperation({
      input: empty,
      results: primary,
      execute({ state }) {
        return Object.assign(
          { transaction: state.tr.insertText("Changed", 1) },
          { results: reported },
        )
      },
    })
    failed(setup({ bad }), [{ operation: "bad" }], "invalid_operation_result", 0)
  })

test("undeclared outputs fail and empty collection outputs support an empty binding", () => {
  const bad = defineNodeOperation({
    input: empty,
    execute({ state }) {
      return { transaction: state.tr, results: { extra: { kind: "node", path: [] } } }
    },
  })
  failed(setup({ bad }), [{ operation: "bad" }], "invalid_operation_result", 0)
  const none = defineNodeOperation({
    input: empty,
    results: { nodes: { all: { kind: "nodes" } } },
    execute({ state }) {
      return { transaction: state.tr, results: { all: { kind: "nodes", paths: [] } } }
    },
  })
  const h = setup({ none })
  h.core.dispatchOperations([{ operation: "none", aliases: { all: [] } }])
  expect(h.dispatch).toHaveBeenCalledTimes(1)
})

test("sparse batch entries report indexed validation errors before staging", () => {
  const execute = vi.fn(append.execute)
  const h = setup({
    append: defineNodeOperation({ input: append.input, results: primary, execute }),
  })
  const calls = new Array<OperationCall>(2)
  calls[0] = { operation: "append" }
  failed(h, calls, "invalid_arguments", 1)
  expect(execute).not.toHaveBeenCalled()
})

test("single-call APIs reject declarations but still validate declared outputs without aliases", () => {
  const h = setup()
  for (const invoke of [h.core.dispatchOperation, h.core.createOperationTransaction]) {
    expect(() => invoke({ operation: "append", alias: "$a" })).toThrow("require dispatchOperations")
    expect(() => invoke({ operation: "append", aliases: { node: "$a" } })).toThrow(
      "require dispatchOperations",
    )
  }
  expect(h.core.createOperationTransaction({ operation: "append" }).doc.childCount).toBe(2)
  expect(h.dispatch).not.toHaveBeenCalled()
})
