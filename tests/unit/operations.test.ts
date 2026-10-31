import { Schema } from "prosemirror-model"
import type { Node } from "prosemirror-model"
import { EditorState, Plugin, TextSelection } from "prosemirror-state"
import type { Transaction } from "prosemirror-state"
import { expect, test, vi } from "vitest"
import * as z from "zod"
import {
  createCore,
  defineNodeOperation,
  defineMarkOperation,
  defineNodeTool,
  defineMarkTool,
  defineTool,
  OperationBatchError,
  ToolError,
  ToolInputError,
} from "@pmrest/core"
import type { NodeToolDefinition, MarkToolDefinition, ToolDefinition } from "@pmrest/core"
import { doc, p, strong, markedDocument } from "../fixtures/documents.js"

const empty = z.strictObject({})
const append = defineNodeOperation({
  input: z.strictObject({ text: z.string().trim() }),
  execute({ state, receiver }, { text }) {
    if (receiver.contentTo === null || !receiver.node.inlineContent)
      throw new ToolError("not_applicable", "Expected inline content")
    return state.tr.insertText(text, receiver.contentTo)
  },
})
const remove = defineNodeOperation({
  input: empty,
  execute({ state, receiver }) {
    return state.tr.delete(receiver.from, receiver.to)
  },
})
const paragraph = defineNodeTool({ type: "paragraph", operations: { append, remove } })

function setup(
  document: Node,
  options: {
    nodeTools?: readonly NodeToolDefinition[]
    markTools?: readonly MarkToolDefinition[]
    tools?: readonly ToolDefinition[]
    plugins?: readonly Plugin[]
  } = {},
) {
  let state = EditorState.create({ doc: document, plugins: options.plugins ?? [] })
  const dispatch = vi.fn((transaction: Transaction) => {
    state = state.apply(transaction)
  })
  const getState = vi.fn(() => state)
  const core = createCore({
    getState,
    dispatchTransaction: dispatch,
    nodeTools: options.nodeTools ?? [paragraph],
    markTools: options.markTools ?? [],
    tools: options.tools ?? [],
  })
  return { core, dispatch, getState, state: () => state }
}

test("local node calls resolve inherited/overridden handlers, parse inputs, and dispatch through the host", () => {
  const overridden = defineNodeOperation({
    input: append.input,
    execute({ state, receiver, target }, { text }) {
      expect(target).toBe("@n1")
      expect(receiver.node.type.name).toBe("paragraph")
      return state.tr.insertText(`[${text}]`, receiver.contentTo!)
    },
  })
  const h = setup(doc(p("Hello")), {
    nodeTools: [
      defineNodeTool({ type: "paragraph", extends: paragraph, operations: { append: overridden } }),
    ],
  })
  const snapshot = h.core.read()
  const call = { target: "@n1", operation: "append", args: { text: " Ada " } }
  h.getState.mockClear()
  const transaction = h.core.createOperationTransaction(call, snapshot)
  expect(transaction.doc.textContent).toBe("Hello[Ada]")
  expect(h.getState).toHaveBeenCalledTimes(1)
  expect(h.state().doc.textContent).toBe("Hello")
  expect(h.dispatch).not.toHaveBeenCalled()
  h.core.dispatchOperation(call, snapshot)
  expect(h.state().doc.textContent).toBe("Hello[Ada]")
  expect(h.dispatch).toHaveBeenCalledTimes(1)
})

test("mark calls resolve exact atom occurrences after another mark is removed", () => {
  const unlink = vi.fn()
  const removeMark = defineMarkOperation({
    input: empty,
    execute({ state, receiver }) {
      return state.tr.removeNodeMark(receiver.owner.position!, receiver.mark)
    },
  })
  const linkRemove = defineMarkOperation({
    input: empty,
    execute({ state, receiver, target }) {
      expect(target).toBe("@m3")
      expect(receiver.owner.node.type.name).toBe("mention")
      expect(receiver.index).toBe(0)
      unlink()
      return state.tr.removeNodeMark(receiver.owner.position!, receiver.mark)
    },
  })
  const h = setup(markedDocument(), {
    markTools: [
      defineMarkTool({ type: "strong", operations: { remove: removeMark } }),
      defineMarkTool({ type: "link", operations: { remove: linkRemove } }),
    ],
  })
  h.core.dispatchOperations(
    [
      { target: "@m2", operation: "remove", args: {} },
      { target: "@m3", operation: "remove", args: {} },
    ],
    h.core.read(),
  )
  expect(h.state().doc.child(0).child(1).marks).toEqual([])
  expect(h.state().doc.child(0).child(0).marks).toHaveLength(1)
  expect(unlink).toHaveBeenCalledOnce()
  expect(h.dispatch).toHaveBeenCalledOnce()
})

test("document calls use the actual top type and keep @d1 through edits and continuity effects", () => {
  const schema = new Schema({
    topNode: "article",
    nodes: { article: { content: "text*" }, text: {} },
  })
  const rootAppend = defineNodeOperation({
    input: append.input,
    execute({ state, receiver, refs, target }, { text }) {
      expect(target).toBe("@d1")
      expect(receiver.node.type.name).toBe("article")
      expect(refs.node({ ref: "@d1" }).position).toBeNull()
      expect(refs.point({ ref: "@d1", edge: "start" })).toBe(0)
      for (const edge of ["before", "after"] as const)
        expect(() => refs.point({ ref: "@d1", edge })).toThrow(
          expect.objectContaining({ code: "invalid_reference_edge" }),
        )
      return {
        transaction: state.tr.insertText(text, receiver.contentTo!),
        referenceEffects: [{ kind: "node", ref: target, position: null }],
      }
    },
  })
  const root = defineNodeTool({
    type: "article",
    operations: { append: rootAppend, remove, insertBefore: append, insertAfter: append },
  })
  const h = setup(schema.node("article"), { nodeTools: [root] })
  const initial = h.core.read()
  expect(initial.document).toMatchObject({ $ref: "@d1", type: "article" })
  h.core.dispatchOperations(
    [
      { target: "@d1", operation: "append", args: { text: "A" } },
      { target: "@d1", operation: "append", args: { text: "B" } },
    ],
    initial,
  )
  expect(h.state().doc.textContent).toBe("AB")
  expect(h.core.read().document.content![0]!.$ref).toBe("@n1")
  for (const operation of ["remove", "insertBefore", "insertAfter"])
    expect(() =>
      h.core.dispatchOperation({ target: "@d1", operation, args: { text: "bad" } }, h.core.read()),
    ).toThrow(expect.objectContaining({ code: "not_applicable" }))
  expect(h.dispatch).toHaveBeenCalledOnce()
})

test("unregistered types and disabled operations never fall back to named tools", () => {
  const execute = vi.fn(({ state }: { state: EditorState }) => state.tr)
  const named = defineTool({ name: "append", input: empty, execute })
  const h = setup(markedDocument(), {
    nodeTools: [
      defineNodeTool({ type: "paragraph", extends: paragraph, operations: { append: false } }),
    ],
    tools: [named],
  })
  const snapshot = h.core.read()
  for (const target of ["@n2", "@m1", "@d1"])
    expect(() =>
      h.core.createOperationTransaction({ target, operation: "append", args: {} }, snapshot),
    ).toThrow(expect.objectContaining({ code: "unregistered_type" }))
  for (const operation of ["append", "missing", "toString", "__proto__"])
    expect(() =>
      h.core.createOperationTransaction({ target: "@n1", operation, args: {} }, snapshot),
    ).toThrow(expect.objectContaining({ code: "operation_not_available" }))
  expect(() =>
    h.core.createOperationTransaction({ target: "@n999", operation: "append", args: {} }, snapshot),
  ).toThrow(expect.objectContaining({ code: "unknown_reference" }))
  const emptyCore = createCore({ getState: h.state })
  expect(() =>
    emptyCore.createOperationTransaction(
      { target: "@n1", operation: "append", args: {} },
      emptyCore.read(),
    ),
  ).toThrow(expect.objectContaining({ code: "unregistered_type" }))
  expect(execute).not.toHaveBeenCalled()
  expect(h.dispatch).not.toHaveBeenCalled()
})

test("operation shapes and handler arguments are validated before execution", () => {
  const h = setup(doc(p("Hello")))
  const snapshot = h.core.read()
  const valid = { target: "@n1", operation: "append", args: { text: "!" } }
  for (const call of [
    null,
    {},
    { ...valid, target: "@d2" },
    { ...valid, operation: " " },
    { ...valid, name: "append" },
    { ...valid, args: { text: 42 } },
    { target: "@n1", operation: "append" },
  ]) {
    expect(() =>
      Reflect.apply(h.core.createOperationTransaction, h.core, [call, snapshot]),
    ).toThrow(ToolInputError)
  }
  expect(h.dispatch).not.toHaveBeenCalled()
})

test("local operation inputs retain non-JSON values and reference-like attribute data", () => {
  const date = new Date(0)
  const payload = JSON.parse('{"__proto__":{"value":"@n1"}}')
  const inspect = defineNodeOperation({
    input: z.strictObject({ date: z.date(), payload: z.unknown() }),
    execute({ state }, args) {
      expect(args.date).toBe(date)
      expect(args.payload).toBe(payload)
      return state.tr
    },
  })
  const h = setup(doc(p("Hello")), {
    nodeTools: [defineNodeTool({ type: "paragraph", operations: { inspect } })],
  })
  h.core.dispatchOperation(
    { target: "@n1", operation: "inspect", args: { date, payload } },
    h.core.read(),
  )
  expect(h.dispatch).toHaveBeenCalledOnce()
})

test("snapshot, schema, and dispatcher checks happen before operation handlers", () => {
  const execute = vi.fn(({ state }: { state: EditorState }) => state.tr)
  const node = defineNodeTool({
    type: "paragraph",
    operations: { inspect: defineNodeOperation({ input: empty, execute }) },
  })
  let state = EditorState.create({ doc: doc(p("Hello")) })
  const dispatch = vi.fn()
  const core = createCore({
    getState: () => state,
    nodeTools: [node],
    dispatchTransaction: dispatch,
  })
  const call = { target: "@n1", operation: "inspect", args: {} }
  expect(() => core.dispatchOperation(call, { snapshot: "unknown" })).toThrow(
    expect.objectContaining({ code: "snapshot_unavailable" }),
  )
  const initial = core.read()
  expect(() => Reflect.apply(core.createOperationTransaction, core, [call])).toThrow(
    expect.objectContaining({ code: "snapshot_required" }),
  )
  expect(() => core.dispatchOperation(call, { snapshot: "other" })).toThrow(
    expect.objectContaining({ code: "stale_snapshot" }),
  )
  state = state.apply(state.tr.insertText("New ", 1))
  expect(() => core.dispatchOperations([call], initial)).toThrow(
    expect.objectContaining({ code: "stale_snapshot" }),
  )
  const schema = new Schema({ nodes: state.schema.spec.nodes, marks: state.schema.spec.marks })
  state = EditorState.create({ schema, doc: schema.nodeFromJSON(state.doc.toJSON()) })
  expect(() => core.dispatchOperation(call, core.read())).toThrow(
    expect.objectContaining({ code: "tool_schema_mismatch" }),
  )
  const readonly = createCore({ getState: () => state, nodeTools: [node] })
  expect(() => readonly.dispatchOperation(call, readonly.read())).toThrow(
    expect.objectContaining({ code: "dispatch_not_configured" }),
  )
  expect(() => readonly.dispatchOperations([], readonly.read())).toThrow(
    expect.objectContaining({ code: "dispatch_not_configured" }),
  )
  expect(execute).not.toHaveBeenCalled()
  expect(dispatch).not.toHaveBeenCalled()
})

test("batch receivers track sibling changes and current boundaries without relabeling", () => {
  const prepend = defineNodeOperation({
    input: empty,
    execute: ({ state }) => state.tr.insert(0, p("New")),
  })
  const h = setup(doc(p("A"), p("B")), {
    nodeTools: [paragraph, defineNodeTool({ type: "doc", operations: { prepend } })],
  })
  h.core.dispatchOperations(
    [
      { target: "@d1", operation: "prepend", args: {} },
      { target: "@n3", operation: "append", args: { text: "!" } },
      { target: "@n1", operation: "remove", args: {} },
      { target: "@n3", operation: "append", args: { text: "?" } },
    ],
    h.core.read(),
  )
  expect(h.state().doc.toJSON()).toEqual(doc(p("New"), p("B!?")).toJSON())
  expect(h.dispatch).toHaveBeenCalledOnce()
})

test("later failures discard staged edits and report call and receiver diagnostics", () => {
  const h = setup(doc(p("A"), p("B")))
  const initial = h.core.read()
  expect(() =>
    h.core.dispatchOperations(
      [
        { target: "@n1", operation: "remove", args: {} },
        { target: "@n1", operation: "append", args: { text: "bad" } },
      ],
      initial,
    ),
  ).toThrow(
    expect.objectContaining({
      name: "OperationBatchError",
      code: "operation_batch_failed",
      index: 1,
      target: "@n1",
      operation: "append",
      cause: expect.objectContaining({
        code: "reference_invalidated",
        ref: "@n1",
        reason: "target_deleted",
      }),
    }),
  )
  expect(h.core.read()).toEqual(initial)
  expect(h.dispatch).not.toHaveBeenCalled()
  expect(() =>
    h.core.dispatchOperations(
      [{ target: "@n1", operation: "append", args: { text: 42 } }],
      initial,
    ),
  ).toThrow(OperationBatchError)
  h.core.dispatchOperations([], initial)
  expect(h.dispatch).not.toHaveBeenCalled()
})

test("node replacement and mark attribute updates support validated continuity effects", () => {
  const replace = defineNodeOperation({
    input: empty,
    execute({ state, receiver, target }) {
      return {
        transaction: state.tr.replaceWith(receiver.from, receiver.to, p("Replaced")),
        referenceEffects: [{ kind: "node", ref: target, position: receiver.position }],
      }
    },
  })
  const h = setup(doc(p("Old")), {
    nodeTools: [defineNodeTool({ type: "paragraph", extends: paragraph, operations: { replace } })],
  })
  h.core.dispatchOperations(
    [
      { target: "@n1", operation: "replace", args: {} },
      { target: "@n1", operation: "append", args: { text: "!" } },
    ],
    h.core.read(),
  )
  expect(h.state().doc.textContent).toBe("Replaced!")
  const update = defineMarkOperation({
    input: empty,
    execute({ state, receiver, target }) {
      return {
        transaction: state.tr
          .removeNodeMark(receiver.owner.position!, receiver.mark)
          .addNodeMark(receiver.owner.position!, receiver.mark.type.create({ href: "/new" })),
        referenceEffects: [
          {
            kind: "mark",
            ref: target,
            position: receiver.owner.position,
            markIndex: receiver.index,
          },
        ],
      }
    },
  })
  const inspect = defineMarkOperation({
    input: empty,
    execute({ state, receiver }) {
      expect(receiver.mark.attrs.href).toBe("/new")
      return state.tr
    },
  })
  const marks = setup(markedDocument(), {
    markTools: [defineMarkTool({ type: "link", operations: { update, inspect } })],
  })
  marks.core.dispatchOperations(
    [
      { target: "@m3", operation: "update", args: {} },
      { target: "@m3", operation: "inspect", args: {} },
    ],
    marks.core.read(),
  )
})

test("formatting splits invalidate text/mark receivers while preserving the containing node", () => {
  const format = defineNodeOperation({
    input: empty,
    execute({ state }) {
      return state.tr.removeMark(2, 4, state.schema.marks.strong)
    },
  })
  const h = setup(doc(p(strong("Hello"))), {
    nodeTools: [
      defineNodeTool({ type: "paragraph", extends: paragraph, operations: { format } }),
      defineNodeTool({ type: "text", operations: { append } }),
    ],
    markTools: [
      defineMarkTool({
        type: "strong",
        operations: {
          inspect: defineMarkOperation({ input: empty, execute: ({ state }) => state.tr }),
        },
      }),
    ],
  })
  const initial = h.core.read()
  for (const [target, operation] of [
    ["@n2", "append"],
    ["@m1", "inspect"],
  ])
    expect(() =>
      h.core.dispatchOperations(
        [
          { target: "@n1", operation: "format", args: {} },
          { target: target!, operation: operation!, args: { text: "!" } },
        ],
        initial,
      ),
    ).toThrow(
      expect.objectContaining({
        cause: expect.objectContaining({
          code: "reference_invalidated",
          reason: "target_ambiguous",
        }),
      }),
    )
  expect(h.dispatch).not.toHaveBeenCalled()
  h.core.dispatchOperations(
    [
      { target: "@n1", operation: "format", args: {} },
      { target: "@n1", operation: "append", args: { text: "!" } },
    ],
    initial,
  )
  expect(h.state().doc.textContent).toBe("Hello!")
})

test("continuity effects cannot move the document reference onto a child or vice versa", () => {
  const invalid = defineNodeOperation({
    input: z.strictObject({ ref: z.string(), position: z.number().nullable() }),
    execute({ state }, { ref, position }) {
      return { transaction: state.tr, referenceEffects: [{ kind: "node", ref, position }] }
    },
  })
  const h = setup(doc(p("Hello")), {
    nodeTools: [defineNodeTool({ type: "doc", operations: { invalid } })],
  })
  for (const args of [
    { ref: "@d1", position: 0 },
    { ref: "@n1", position: null },
  ]) {
    expect(() =>
      h.core.dispatchOperation({ target: "@d1", operation: "invalid", args }, h.core.read()),
    ).toThrow(expect.objectContaining({ code: "invalid_reference_effect" }))
  }
  expect(h.dispatch).not.toHaveBeenCalled()
})

test("batch plugin/metadata restrictions and selection propagation match named-tool staging", () => {
  const plugin = new Plugin({ filterTransaction: vi.fn(() => true) })
  const select = defineNodeOperation({
    input: empty,
    execute({ state }) {
      expect(state.plugins).toHaveLength(0)
      return state.tr
        .setSelection(TextSelection.create(state.doc, 2))
        .setStoredMarks([state.schema.marks.strong!.create()])
        .scrollIntoView()
    },
  })
  const metadata = defineNodeOperation({
    input: empty,
    execute: ({ state }) => state.tr.setMeta("custom", true),
  })
  const h = setup(doc(p("Hello")), {
    plugins: [plugin],
    nodeTools: [defineNodeTool({ type: "paragraph", operations: { select, metadata } })],
  })
  expect(() =>
    h.core.dispatchOperations([{ target: "@n1", operation: "metadata", args: {} }], h.core.read()),
  ).toThrow(
    expect.objectContaining({
      cause: expect.objectContaining({ code: "unsupported_batch_metadata" }),
    }),
  )
  expect(h.dispatch).not.toHaveBeenCalled()
  h.core.dispatchOperations([{ target: "@n1", operation: "select", args: {} }], h.core.read())
  expect(h.state().selection.from).toBe(2)
  expect(h.state().storedMarks?.[0]?.type.name).toBe("strong")
  expect(h.dispatch.mock.calls[0]![0].scrolledIntoView).toBe(true)
  expect(plugin.spec.filterTransaction).toHaveBeenCalledOnce()
})

test("operation results use common transaction validation and actual host readback", () => {
  const stale = defineNodeOperation({
    input: empty,
    execute: () => EditorState.create({ doc: doc(p("Other")) }).tr,
  })
  const h = setup(doc(p("Hello")), {
    nodeTools: [defineNodeTool({ type: "paragraph", operations: { stale } })],
  })
  expect(() =>
    h.core.dispatchOperation({ target: "@n1", operation: "stale", args: {} }, h.core.read()),
  ).toThrow(expect.objectContaining({ code: "invalid_transaction" }))
  expect(h.dispatch).not.toHaveBeenCalled()
  const reject = setup(doc(p("Hello")), {
    plugins: [new Plugin({ filterTransaction: () => false })],
  })
  const initial = reject.core.read()
  reject.core.dispatchOperation(
    { target: "@n1", operation: "append", args: { text: "!" } },
    initial,
  )
  expect(reject.core.read()).toEqual(initial)
  const appendPlugin = new Plugin({
    appendTransaction(transactions, _old, state) {
      if (transactions.some((tr) => tr.docChanged)) return state.tr.insertText("host", 1)
      return null
    },
  })
  const appended = setup(doc(p("Hello")), { plugins: [appendPlugin] })
  appended.core.dispatchOperations(
    [{ target: "@n1", operation: "append", args: { text: "!" } }],
    appended.core.read(),
  )
  expect(appended.core.read().document.content![0]!.content![0]!.text).toBe("hostHello!")
})
