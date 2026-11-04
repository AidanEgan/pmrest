import { createCore, defineNodeTool, defineNodeCreation, defineNodeOperation } from "@pmrest/core"
import type { NodeToolDefinition } from "@pmrest/core"
import { EditorState } from "prosemirror-state"
import { expect, test } from "vitest"
import { createRequire } from "node:module"
import * as z from "zod"
import { listFixture } from "../fixtures/lists.js"
import type { Node } from "prosemirror-model"
import { createBulletListTool, createWrapInListOperation } from "@pmrest/tools-basic/lists"

function setup(
  f = listFixture(),
  document: Node = f.doc(f.p("A"), f.p("B"), f.p("C")),
  tools: readonly NodeToolDefinition[] = f.nodeTools,
) {
  let state = EditorState.create({ doc: document })
  let dispatches = 0
  const core = createCore({
    getState: () => state,
    nodeTools: tools,
    markTools: f.markTools,
    dispatchTransaction(tr) {
      state = state.apply(tr)
      dispatches++
    },
  })
  function ref(node: Node) {
    let result = ""
    const json = core.read().document
    function visit(source: Node, view: typeof json | NonNullable<typeof json.content>[number]) {
      if (source === node) result = view.$ref
      source.forEach((child, _offset, index) => {
        visit(child, view.content![index]!)
      })
    }
    visit(state.doc, json)
    if (!result) throw Error("Node not found")
    return result
  }
  return { f, core, state: () => state, dispatches: () => dispatches, ref }
}
for (const renamed of [false, true]) {
  test(`wrap, convert, unwrap preserve original blocks and batch references (renamed=${renamed})`, () => {
    const f = listFixture(renamed),
      h = setup(f)
    const original = h.state().doc.firstChild!,
      second = h.state().doc.child(1)
    const a = h.ref(original),
      b = h.ref(second)
    const baseline = h.core.read()
    h.core.dispatchOperations(
      [
        {
          operation: "wrapInList",
          args: { type: f.b.bulletList, range: { from: { ref: a }, to: { ref: b } } },
        },
        { target: b, operation: "insertText", args: { edge: "end", text: "!" } },
      ],
      baseline,
    )
    expect(h.dispatches()).toBe(1)
    expect(h.state().doc.toJSON()).toEqual(
      f.doc(f.bullet(f.item(f.p("A")), f.item(f.p("B!"))), f.p("C")).toJSON(),
    )
    const listRef = h.ref(h.state().doc.firstChild!)
    h.core.dispatchOperation({
      target: listRef,
      operation: "setKind",
      args: { type: f.b.orderedList, args: { attrs: { order: 8 } } },
    })
    expect(h.state().doc.firstChild!.attrs.order).toBe(8)
    h.core.dispatchOperation({ target: h.ref(h.state().doc.firstChild!), operation: "unwrap" })
    expect(h.state().doc.toJSON()).toEqual(f.doc(f.p("A"), f.p("B!"), f.p("C")).toJSON())
  })
  test(`indent/outdent preserve order and surviving refs (renamed=${renamed})`, () => {
    const f = listFixture(renamed),
      a = f.item(f.p("A")),
      b = f.item(f.p("B")),
      c = f.item(f.p("C")),
      d = f.item(f.p("D"))
    const h = setup(f, f.doc(f.bullet(a, b, c, d))),
      br = h.ref(b),
      cr = h.ref(c)
    h.core.dispatchOperations([
      { target: br, operation: "indent", args: { range: { from: { ref: br }, to: { ref: cr } } } },
      { target: br, operation: "outdent" },
      { target: cr, operation: "outdent" },
    ])
    expect(h.state().doc.toJSON()).toEqual(f.doc(f.bullet(a, b, c, d)).toJSON())
    expect(h.dispatches()).toBe(1)
  })
}
test("ranges reject roots, marks, reversed endpoints, wrong parents and include intervening nodes", () => {
  const f = listFixture(),
    h = setup(f)
  const root = h.core.read().document,
    first = root.content![0]!.$ref,
    last = root.content![2]!.$ref
  for (const range of [
    { from: { ref: last }, to: { ref: first } },
    { from: { ref: "@d1" }, to: { ref: last } },
    { from: { ref: first }, to: { ref: "@m1" } },
    { from: { ref: first }, to: { ref: "@n999" } },
  ]) {
    expect(() =>
      h.core.dispatchOperation({ operation: "wrapInList", args: { type: f.b.bulletList, range } }),
    ).toThrow()
  }
  const nested = setup(f, f.doc(f.p("A"), f.bullet(f.item(f.p("B")))))
  expect(() =>
    nested.core.dispatchOperation({
      operation: "wrapInList",
      args: { type: f.b.bulletList, range: { from: { ref: "@n1" }, to: { ref: "@n5" } } },
    }),
  ).toThrow()
  const mixed = setup(
    f,
    f.doc(f.p("A"), f.schema.node("heading", null, f.schema.text("H")), f.p("B")),
  )
  expect(() =>
    mixed.core.dispatchOperation({
      operation: "wrapInList",
      args: { type: f.b.bulletList, range: { from: { ref: "@n1" }, to: { ref: "@n5" } } },
    }),
  ).toThrow()
  expect(mixed.dispatches()).toBe(0)
})
test("relative creation uses list/item/content creators and rejects filler", () => {
  const h = setup(),
    f = h.f
  h.core.dispatchOperation({
    operation: "appendChild",
    args: {
      type: f.b.bulletList,
      content: [{ type: f.b.listItem, content: [{ type: f.b.paragraph, text: "New" }] }],
    },
  })
  expect(h.state().doc.lastChild!.textContent).toBe("New")
  const initial = h.core.read()
  expect(() =>
    h.core.dispatchOperation({ operation: "appendChild", args: { type: f.b.bulletList } }),
  ).toThrow()
  expect(h.core.read()).toEqual(initial)
  const disabled = setup(
    f,
    undefined,
    f.nodeTools.map((t) =>
      t.type === f.b.listItem
        ? defineNodeTool({ type: f.b.listItem, extends: t, create: false })
        : t,
    ),
  )
  expect(() =>
    disabled.core.dispatchOperation({
      operation: "wrapInList",
      args: { type: f.b.bulletList, range: { from: { ref: "@n1" }, to: { ref: "@n3" } } },
    }),
  ).toThrow(expect.objectContaining({ code: "creation_not_available" }))
})
test("later failed calls roll back list restructuring and do not resurrect removed wrappers", () => {
  const f = listFixture(),
    a = f.item(f.p("A")),
    b = f.item(f.p("B")),
    h = setup(f, f.doc(f.bullet(a, b)))
  const initial = h.core.read(),
    ar = h.ref(a),
    br = h.ref(b)
  expect(() =>
    h.core.dispatchOperations([
      { target: br, operation: "indent" },
      { target: ar, operation: "indent" },
    ]),
  ).toThrow()
  expect(h.core.read()).toEqual(initial)
  expect(h.dispatches()).toBe(0)
  expect(() =>
    h.core.dispatchOperations([
      { target: h.ref(h.state().doc.firstChild!), operation: "unwrap" },
      { target: ar, operation: "remove" },
    ]),
  ).toThrow()
  expect(h.core.read()).toEqual(initial)
  expect(() => h.core.dispatchOperation({ target: ar, operation: "outdent" })).toThrow()
})
test("nested trailing tails follow the last outdented item and keep their refs", () => {
  const f = listFixture(),
    b = f.item(f.p("B")),
    c = f.item(f.p("C")),
    d = f.item(f.p("D")),
    h = setup(f, f.doc(f.bullet(f.item(f.p("A"), f.bullet(b, c, d)))))
  const br = h.ref(b),
    dr = h.ref(d)
  h.core.dispatchOperations([
    { target: br, operation: "outdent" },
    { target: dr, operation: "outdent" },
  ])
  expect(h.state().doc.toJSON()).toEqual(
    f.doc(f.bullet(f.item(f.p("A")), f.item(f.p("B"), f.bullet(c)), d)).toJSON(),
  )
})
test("split preserves marks, atoms and trailing blocks with distinct custom creation inputs", () => {
  const f = listFixture(),
    atom = f.schema.node("atom"),
    strong = f.schema.marks.strong!.create()
  const p = f.schema.node(f.b.paragraph, null, [
    f.schema.text("AB", [strong]),
    atom,
    f.schema.text("CD"),
  ])
  const h = setup(f, f.doc(f.bullet(f.item(p, f.p("Trailing")))))
  const item = h.state().doc.firstChild!.firstChild!,
    ref = h.ref(item)
  h.core.dispatchOperation({
    target: ref,
    operation: "split",
    args: {
      at: { match: { text: "AB" }, edge: "after" },
      itemArgs: { left: { attrs: { id: "left" } }, right: { attrs: { id: "right" } } },
    },
  })
  const list = h.state().doc.firstChild!
  expect(list.childCount).toBe(2)
  expect(list.child(0).attrs.id).toBe("left")
  expect(list.child(1).attrs.id).toBe("right")
  expect(list.child(0).firstChild!.firstChild!.marks).toEqual([strong])
  expect(list.child(1).firstChild!.firstChild).toBe(atom)
  expect(list.child(1).lastChild!.textContent).toBe("Trailing")
  expect(() =>
    h.core.dispatchOperation({
      target: h.ref(list.child(0)),
      operation: "split",
      args: { at: { match: { text: "missing" }, edge: "before" } },
    }),
  ).toThrow()
})
test("empty-item and final-item removal fail without filler; task state is explicit", () => {
  const f = listFixture(),
    h = setup(f, f.doc(f.bullet(f.item(f.p()))))
  const ref = h.ref(h.state().doc.firstChild!.firstChild!)
  expect(() => h.core.dispatchOperation({ target: ref, operation: "remove" })).toThrow()
  expect(() =>
    h.core.dispatchOperation({
      target: ref,
      operation: "split",
      args: { at: { ref: "@n3", edge: "start" } },
    }),
  ).toThrow()
  const task = f.schema.node("task", null, f.p("Task")),
    tasks = setup(f, f.doc(f.schema.node("tasks", null, task)))
  tasks.core.dispatchOperation({
    target: tasks.ref(task),
    operation: "setChecked",
    args: { checked: true },
  })
  expect(tasks.state().doc.firstChild!.firstChild!.attrs.checked).toBe(true)
})
test("custom creators see restructuring context and can reject it", () => {
  const f = listFixture(),
    seen: string[] = [],
    base = createBulletListTool(f.b)
  if (!base.create) throw Error("missing creator")
  const create = base.create
  const custom = defineNodeTool({
    type: f.b.bulletList,
    extends: base,
    create: defineNodeCreation({
      input: z.unknown(),
      execute(context, args) {
        seen.push(context.source?.kind ?? "none")
        return create.execute(context, args)
      },
    }),
  })
  const h = setup(
    f,
    undefined,
    f.nodeTools.map((t) => (t.type === f.b.bulletList ? custom : t)),
  )
  h.core.dispatchOperation({
    operation: "wrapInList",
    args: { type: f.b.bulletList, range: { from: { ref: "@n1" }, to: { ref: "@n1" } } },
  })
  expect(seen).toEqual(["restructure"])
  const blocked = defineNodeTool({
    type: f.b.bulletList,
    extends: base,
    create: defineNodeCreation({
      input: z.never(),
      execute() {
        throw Error("unreachable")
      },
    }),
  })
  const reject = setup(
    f,
    undefined,
    f.nodeTools.map((t) => (t.type === f.b.bulletList ? blocked : t)),
  )
  expect(() =>
    reject.core.dispatchOperation({
      operation: "wrapInList",
      args: { type: f.b.bulletList, range: { from: { ref: "@n1" }, to: { ref: "@n1" } } },
    }),
  ).toThrow()
})
test("flat or single-paragraph-only list models are rejected, while custom definitions remain opt-in", () => {
  const require = createRequire(import.meta.url),
    { Schema } = require("prosemirror-model")
  const schema = new Schema({
    nodes: {
      doc: { content: "block+" },
      paragraph: { group: "block", content: "text*" },
      bullet_list: { group: "block", content: "list_item+" },
      ordered_list: { group: "block", content: "list_item+", attrs: { order: { default: 1 } } },
      list_item: { content: "paragraph" },
      text: {},
    },
  })
  let state = EditorState.create({ doc: schema.node("doc", null, schema.node("paragraph")) })
  const core = createCore({
    getState: () => state,
    nodeTools: [
      defineNodeTool({ type: "doc", operations: { wrapInList: createWrapInListOperation() } }),
    ],
    dispatchTransaction(tr) {
      state = state.apply(tr)
    },
  })
  expect(() =>
    core.dispatchOperation({
      operation: "wrapInList",
      args: { type: "bullet_list", range: { from: { ref: "@n1" }, to: { ref: "@n1" } } },
    }),
  ).toThrow()
  const custom = createCore({
    getState: () => state,
    nodeTools: [
      defineNodeTool({
        type: "paragraph",
        operations: {
          custom: defineNodeOperation({
            input: z.strictObject({}),
            execute: ({ state }) => state.tr,
          }),
        },
      }),
    ],
  })
  expect(custom.createOperationTransaction({ target: "@n1", operation: "custom" }).doc).toBe(
    state.doc,
  )
})

test("wrapping supplies distinct item inputs; custom list conversion preserves common attributes", () => {
  const f = listFixture(),
    h = setup(f)
  h.core.dispatchOperation({
    operation: "wrapInList",
    args: {
      type: f.b.bulletList,
      range: { from: { ref: "@n1" }, to: { ref: "@n3" } },
      args: { attrs: { note: "kept" } },
      itemArgs: [{ attrs: { id: "a" } }, { attrs: { id: "b" } }],
    },
  })
  expect(h.state().doc.firstChild!.child(0).attrs.id).toBe("a")
  expect(h.state().doc.firstChild!.child(1).attrs.id).toBe("b")
  h.core.dispatchOperation({ target: "@n1", operation: "setKind", args: { type: f.b.orderedList } })
  expect(h.state().doc.firstChild!.attrs.note).toBe("kept")
  const list = h.state().doc.firstChild!
  h.core.dispatchOperation({
    target: h.ref(list),
    operation: "setKind",
    args: {
      type: "tasks",
      itemArgs: [{ attrs: { id: "x", checked: true } }, { attrs: { id: "y", checked: false } }],
    },
  })
  expect(h.state().doc.firstChild!.child(0).attrs).toMatchObject({ id: "x", checked: true })
})
test("disabled creators apply to generated nested lists and split paragraphs", () => {
  const f = listFixture(),
    a = f.item(f.p("A")),
    b = f.item(f.p("B"))
  const noList = setup(
    f,
    f.doc(f.bullet(a, b)),
    f.nodeTools.map((t) =>
      t.type === f.b.bulletList ? defineNodeTool({ type: t.type, extends: t, create: false }) : t,
    ),
  )
  expect(() =>
    noList.core.dispatchOperation({ target: noList.ref(b), operation: "indent" }),
  ).toThrow(expect.objectContaining({ code: "creation_not_available" }))
  const noParagraph = setup(
    f,
    f.doc(f.bullet(a, b)),
    f.nodeTools.map((t) =>
      t.type === f.b.paragraph ? defineNodeTool({ type: t.type, extends: t, create: false }) : t,
    ),
  )
  expect(() =>
    noParagraph.core.dispatchOperation({
      target: noParagraph.ref(b),
      operation: "split",
      args: { at: { match: { text: "B" }, edge: "before" } },
    }),
  ).toThrow(expect.objectContaining({ code: "creation_not_available" }))
  expect(noParagraph.dispatches()).toBe(0)
})
test("mark and atom references survive wrapping and moving while split wrappers invalidate", () => {
  const f = listFixture(),
    atom = f.schema.node("atom", null, undefined, [f.schema.marks.strong!.create()]),
    p = f.schema.node(f.b.paragraph, null, [f.schema.text("A"), atom]),
    h = setup(f, f.doc(p, f.p("B")))
  const view = h.core.read(),
    mark = view.document.content![0]!.content![1]!.marks![0]!.$ref
  h.core.dispatchOperations([
    {
      operation: "wrapInList",
      args: { type: f.b.bulletList, range: { from: { ref: "@n1" }, to: { ref: "@n4" } } },
    },
    { target: mark, operation: "remove" },
  ])
  expect(h.state().doc.firstChild!.firstChild!.firstChild!.lastChild!.marks).toEqual([])
  const original = h.core.read(),
    ref = h.ref(h.state().doc.firstChild!.firstChild!)
  expect(() =>
    h.core.dispatchOperations([
      { target: ref, operation: "split", args: { at: { match: { text: "A" }, edge: "after" } } },
      { target: ref, operation: "indent" },
    ]),
  ).toThrow()
  expect(h.core.read()).toEqual(original)
})
test("indent reuses only compatible nested lists and preserves ordered starts", () => {
  const f = listFixture(),
    nested = f.ordered(f.item(f.p("B"))),
    next = f.item(f.p("C")),
    outer = f.ordered(f.item(f.p("A"), nested), next),
    h = setup(f, f.doc(outer))
  h.core.dispatchOperation({ target: h.ref(next), operation: "indent" })
  const list = h.state().doc.firstChild!,
    inner = list.firstChild!.lastChild!
  expect(list.attrs.order).toBe(5)
  expect(inner.attrs.order).toBe(5)
  expect(inner.childCount).toBe(2)
  const last = f.item(f.p("D")),
    mismatched = f.schema.node(f.b.orderedList, { order: 1 }, f.item(f.p("E"))),
    separate = setup(f, f.doc(f.ordered(f.item(f.p("A"), mismatched), last)))
  separate.core.dispatchOperation({
    target: separate.ref(last),
    operation: "indent",
    args: { listArgs: { attrs: { order: 9 } } },
  })
  expect(separate.state().doc.firstChild!.firstChild!.childCount).toBe(3)
  expect(separate.state().doc.firstChild!.firstChild!.lastChild!.attrs.order).toBe(9)
})
test("full list operations support CommonJS ProseMirror hosts", () => {
  const require = createRequire(import.meta.url),
    { Schema } = require("prosemirror-model"),
    { EditorState: CJSState } = require("prosemirror-state")
  const f = listFixture(),
    schema = new Schema({
      nodes: f.schema.spec.nodes.toObject(),
      marks: f.schema.spec.marks.toObject(),
    })
  let state = CJSState.create({ doc: schema.nodeFromJSON(f.doc(f.p("A"), f.p("B")).toJSON()) })
  const core = createCore({
    getState: () => state,
    nodeTools: f.nodeTools,
    markTools: f.markTools,
    dispatchTransaction(tr) {
      state = state.apply(tr)
    },
  })
  core.dispatchOperation({
    operation: "wrapInList",
    args: { type: f.b.bulletList, range: { from: { ref: "@n1" }, to: { ref: "@n3" } } },
  })
  core.dispatchOperations([
    { target: "@n5", operation: "indent" },
    { target: "@n5", operation: "outdent" },
  ])
  expect(state.doc.toJSON()).toEqual(f.doc(f.bullet(f.item(f.p("A")), f.item(f.p("B")))).toJSON())
})

test("a consumer can supply a custom single-node list without any standard family", () => {
  const { Schema } = createRequire(import.meta.url)("prosemirror-model")
  const schema = new Schema({
    nodes: {
      doc: { content: "block+" },
      paragraph: { group: "block", content: "text*" },
      list: { group: "block", content: "paragraph block*", attrs: { kind: { default: "bullet" } } },
      text: {},
    },
  })
  let state = EditorState.create({
    doc: schema.node(
      "doc",
      null,
      schema.node("list", null, schema.node("paragraph", null, schema.text("Custom"))),
    ),
  })
  const core = createCore({
    getState: () => state,
    nodeTools: [
      defineNodeTool({
        type: "list",
        operations: {
          setKind: defineNodeOperation({
            input: z.strictObject({ kind: z.string() }),
            execute: ({ state, receiver }, { kind }) =>
              state.tr.setNodeAttribute(receiver.from, "kind", kind),
          }),
        },
      }),
    ],
    dispatchTransaction(tr) {
      state = state.apply(tr)
    },
  })
  core.dispatchOperation({ target: "@n1", operation: "setKind", args: { kind: "ordered" } })
  expect(state.doc.firstChild!.attrs.kind).toBe("ordered")
  expect(core.readOperations("@n1").tool.operations.map((op) => op.name)).toEqual(["setKind"])
})
test("reference continuity is conservative for shared nodes and cannot revive removed endpoints", () => {
  const f = listFixture(),
    shared = f.p("Same"),
    h = setup(f, f.doc(shared, shared))
  const initial = h.core.read()
  expect(() =>
    h.core.dispatchOperations([
      {
        operation: "wrapInList",
        args: { type: f.b.bulletList, range: { from: { ref: "@n1" }, to: { ref: "@n3" } } },
      },
      { target: "@n1", operation: "insertText", args: { edge: "end", text: "!" } },
    ]),
  ).toThrow()
  expect(h.core.read()).toEqual(initial)
  const other = setup(f)
  expect(() =>
    other.core.dispatchOperations([
      { target: "@n3", operation: "remove" },
      {
        operation: "wrapInList",
        args: { type: f.b.bulletList, range: { from: { ref: "@n1" }, to: { ref: "@n3" } } },
      },
    ]),
  ).toThrow()
  expect(other.dispatches()).toBe(0)
})

test("generated item creators receive their actual custom parent's attributes and explicit null input", () => {
  const f = listFixture(),
    listBase = createBulletListTool(f.b),
    itemBase = f.nodeTools.find((t) => t.type === f.b.listItem)!
  if (!listBase.create || !itemBase.create) throw Error("missing creators")
  const listCreator = listBase.create,
    itemCreator = itemBase.create
  let calls = 0
  const list = defineNodeTool({
    type: f.b.bulletList,
    extends: listBase,
    create: defineNodeCreation({
      input: z.strictObject({ label: z.string() }),
      execute(context, { label }) {
        return listCreator.execute(context, { attrs: { note: label } })
      },
    }),
  })
  const item = defineNodeTool({
    type: f.b.listItem,
    extends: itemBase,
    create: defineNodeCreation({
      input: z.null(),
      execute(context) {
        calls++
        expect(context.parent.attrs.note).toBe("Custom parent")
        return itemCreator.execute(context, {})
      },
    }),
  })
  const h = setup(
    f,
    undefined,
    f.nodeTools.map((t) => (t.type === f.b.bulletList ? list : t.type === f.b.listItem ? item : t)),
  )
  h.core.dispatchOperation({
    operation: "wrapInList",
    args: {
      type: f.b.bulletList,
      range: { from: { ref: "@n1" }, to: { ref: "@n3" } },
      args: { label: "Custom parent" },
      itemArgs: [null, null],
    },
  })
  expect(calls).toBe(2)
  expect(h.state().doc.firstChild!.attrs.note).toBe("Custom parent")
})

test("split paragraphs see each new item's custom attributes", () => {
  const f = listFixture()
  const itemBase = f.nodeTools.find((tool) => tool.type === f.b.listItem)!
  const paragraphBase = f.nodeTools.find((tool) => tool.type === f.b.paragraph)!
  if (!itemBase.create || !paragraphBase.create) throw Error("Missing creators")
  const itemCreator = itemBase.create,
    paragraphCreator = paragraphBase.create
  const item = defineNodeTool({
    type: f.b.listItem,
    extends: itemBase,
    create: defineNodeCreation({
      input: z.strictObject({ id: z.string() }),
      execute(context, { id }) {
        return itemCreator.execute(context, { attrs: { id: id.toUpperCase() } })
      },
    }),
  })
  const paragraph = defineNodeTool({
    type: f.b.paragraph,
    extends: paragraphBase,
    create: defineNodeCreation({
      input: z.strictObject({}),
      execute(context) {
        return paragraphCreator.execute(context, { attrs: { note: context.parent.attrs.id } })
      },
    }),
  })
  const h = setup(
    f,
    f.doc(f.bullet(f.item(f.p("AB")))),
    f.nodeTools.map((tool) =>
      tool.type === f.b.listItem ? item : tool.type === f.b.paragraph ? paragraph : tool,
    ),
  )
  h.core.dispatchOperation({
    target: "@n2",
    operation: "split",
    args: {
      at: { match: { text: "A" }, edge: "after" },
      itemArgs: { left: { id: "left" }, right: { id: "right" } },
    },
  })
  const list = h.state().doc.firstChild!
  for (const index of [0, 1])
    expect(list.child(index).firstChild!.attrs.note).toBe(list.child(index).attrs.id)
  expect(list.child(0).attrs.id).toBe("LEFT")
  expect(list.child(1).attrs.id).toBe("RIGHT")
})

test("list role attributes use inherited compiled declarations and reject unknown bindings", () => {
  const f = listFixture()
  const { Schema } = createRequire(import.meta.url)("prosemirror-model")
  const orderedSpec = f.schema.spec.nodes.get(f.b.orderedList)!
  const taskSpec = f.schema.spec.nodes.get("task")!
  const schema = new Schema({
    nodes: f.schema.spec.nodes
      .update(f.b.orderedList, { ...orderedSpec, attrs: Object.create(orderedSpec.attrs!) })
      .update("task", { ...taskSpec, attrs: Object.create(taskSpec.attrs!) })
      .toObject(),
    marks: f.schema.spec.marks.toObject(),
  })
  let state = EditorState.create({ doc: schema.nodeFromJSON(f.doc(f.p("A")).toJSON()) })
  const core = createCore({
    getState: () => state,
    nodeTools: f.nodeTools,
    dispatchTransaction(tr) {
      state = state.apply(tr)
    },
  })
  core.dispatchOperation({
    operation: "wrapInList",
    args: { type: f.b.orderedList, range: { from: { ref: "@n1" }, to: { ref: "@n1" } } },
  })
  expect(state.doc.firstChild!.attrs.order).toBe(1)
  core.dispatchOperation({ target: "@n1", operation: "setKind", args: { type: "tasks" } })
  core.dispatchOperation({ target: "@n2", operation: "setChecked", args: { checked: true } })
  expect(state.doc.firstChild!.firstChild!.attrs.checked).toBe(true)
  const invalid = createCore({
    getState: () => state,
    nodeTools: [
      defineNodeTool({
        type: "doc",
        operations: {
          wrapInList: createWrapInListOperation({ ...f.b, orderAttribute: "missing" }),
        },
      }),
    ],
  })
  expect(() =>
    invalid.createOperationTransaction({
      operation: "wrapInList",
      args: { type: f.b.bulletList, range: { from: { ref: "@n1" }, to: { ref: "@n1" } } },
    }),
  ).toThrow(expect.objectContaining({ code: "invalid_attributes" }))
})
