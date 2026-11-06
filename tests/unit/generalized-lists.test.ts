import { createCore, defineNodeTool, defineNodeCreation } from "@pmrest/core"
import { EditorState } from "prosemirror-state"
import { expect, test } from "vitest"
import { generalizedFixture } from "../fixtures/generalized.js"
import type { Node } from "prosemirror-model"
import type { NodeToolDefinition } from "@pmrest/core"
function setup(
  f: ReturnType<typeof generalizedFixture>,
  doc: Node,
  tools: readonly NodeToolDefinition[] = f.nodeTools,
) {
  let state = EditorState.create({ doc }),
    dispatches = 0
  const core = createCore({
    getState: () => state,
    nodeTools: tools,
    markTools: f.markTools,
    dispatchTransaction(tr) {
      state = state.apply(tr)
      dispatches++
    },
  })
  return {
    core,
    view: () => core.read().document,
    doc: () => state.doc,
    dispatches: () => dispatches,
  }
}
for (const renamed of [false, true]) {
  test(`paragraph-only items support wrapping/conversion/unwrap but reject indentation ${renamed}`, () => {
    const f = generalizedFixture(renamed, renamed ? "body" : "paragraph"),
      h = setup(f, f.doc(f.p("A"), f.p("B")))
    const v = h.view()
    h.core.dispatchOperation({
      operation: "wrapInList",
      args: {
        type: f.b.bulletList,
        range: { from: { ref: v.content![0]!.$ref }, to: { ref: v.content![1]!.$ref } },
      },
    })
    let list = h.view().content![0]!,
      before = h.core.read()
    expect(() =>
      h.core.dispatchOperations([
        { target: list.content![0]!.$ref, operation: "setAttrs", args: { id: "discard" } },
        { target: list.content![1]!.$ref, operation: "indent" },
      ]),
    ).toThrow()
    expect(h.core.read()).toEqual(before)
    h.core.dispatchOperation({
      target: list.$ref,
      operation: "setKind",
      args: { type: f.b.orderedList },
    })
    list = h.view().content![0]!
    h.core.dispatchOperation({ target: list.$ref, operation: "unwrap" })
    expect(h.doc().toJSON()).toEqual(f.doc(f.p("A"), f.p("B")).toJSON())
  })
  test(`heading wrapping and splitting a later textblock preserve blocks and references ${renamed}`, () => {
    const f = generalizedFixture(renamed),
      h = setup(f, f.doc(f.heading("Title"), f.p("Body"))),
      v = h.view()
    h.core.dispatchOperation({
      operation: "wrapInList",
      args: {
        type: f.b.bulletList,
        range: { from: { ref: v.content![0]!.$ref }, to: { ref: v.content![1]!.$ref } },
      },
    })
    expect(h.doc().toJSON()).toEqual(
      f.doc(f.list(f.item(f.heading("Title")), f.item(f.p("Body")))).toJSON(),
    )
    const h2 = setup(
      f,
      f.doc(f.list(f.item(f.heading("Before"), f.p("Split here"), f.quote(f.p("After"))))),
    )
    const item = h2.view().content![0]!.content![0]!,
      before = item.content![0]!,
      after = item.content![2]!
    h2.core.dispatchOperations([
      {
        target: item.$ref,
        operation: "split",
        args: {
          at: { match: { text: "here" }, edge: "before" },
          textblockArgs: { left: { attrs: { note: "left" } }, right: { attrs: { note: "right" } } },
        },
      },
      { target: before.$ref, operation: "insertText", args: { edge: "end", text: "!" } },
      {
        target: after.content![0]!.$ref,
        operation: "insertText",
        args: { edge: "end", text: "!" },
      },
    ])
    expect(h2.doc().toJSON()).toEqual(
      f
        .doc(
          f.list(
            f.item(
              f.heading("Before!"),
              f.schema.node(f.t.content, { note: "left" }, f.schema.text("Split ")),
            ),
            f.item(
              f.schema.node(f.t.content, { note: "right" }, f.schema.text("here")),
              f.quote(f.p("After!")),
            ),
          ),
        )
        .toJSON(),
    )
  })
  test(`split matches occurrence across direct textblocks and excludes nested items ${renamed}`, () => {
    const f = generalizedFixture(renamed),
      h = setup(
        f,
        f.doc(f.list(f.item(f.heading("hit"), f.list(f.item(f.p("hit"))), f.p("hit end")))),
      )
    const item = h.view().content![0]!.content![0]!
    h.core.dispatchOperation({
      target: item.$ref,
      operation: "split",
      args: { at: { match: { text: "hit", occurrence: 2 }, edge: "after" } },
    })
    expect(h.doc().toJSON()).toEqual(
      f
        .doc(
          f.list(
            f.item(f.heading("hit"), f.list(f.item(f.p("hit"))), f.p("hit")),
            f.item(f.p(" end")),
          ),
        )
        .toJSON(),
    )
  })
}
test("mixed item types remain intact during moves but unsupported receiver roles fail", () => {
  const f = generalizedFixture(false, "block+", true),
    other = f.schema.node("other_item", null, f.heading("Other"))
  const h = setup(f, f.doc(f.list(f.item(f.heading("A")), f.item(f.p("B")), other))),
    list = h.view().content![0]!,
    b = list.content![1]!
  h.core.dispatchOperation({ target: b.$ref, operation: "indent" })
  expect(h.doc().toJSON()).toEqual(
    f.doc(f.list(f.item(f.heading("A"), f.list(f.item(f.p("B")))), other)).toJSON(),
  )
  const before = h.core.read(),
    current = h.view().content![0]!
  expect(() => h.core.dispatchOperation({ target: current.$ref, operation: "unwrap" })).toThrow()
  expect(() =>
    h.core.dispatchOperation({
      target: current.$ref,
      operation: "setKind",
      args: { type: f.b.orderedList },
    }),
  ).toThrow()
  expect(h.core.read()).toEqual(before)
})
test("split creator overrides, empty parts, alias conflicts and schema constraints apply", () => {
  const f = generalizedFixture(),
    base = f.nodeTools.find((tool) => tool.type === "heading")!,
    seen: string[] = []
  if (!base.create) throw Error("Missing creator")
  const create = base.create
  const heading = defineNodeTool({
    type: "heading",
    extends: base,
    create: defineNodeCreation({
      input: create.input,
      execute(context, input) {
        seen.push(context.source?.kind === "restructure" ? context.source.operation : "")
        return create.execute(context, input)
      },
    }),
  })
  const tools = f.nodeTools.map((tool) => (tool === base ? heading : tool))
  const h = setup(f, f.doc(f.list(f.item(f.heading("Title")))), tools),
    item = h.view().content![0]!.content![0]!,
    target = item.content![0]!
  expect(() =>
    h.core.dispatchOperation({
      target: item.$ref,
      operation: "split",
      args: { at: { ref: target.$ref, edge: "start" }, paragraphArgs: {}, textblockArgs: {} },
    }),
  ).toThrow()
  h.core.dispatchOperation({
    target: item.$ref,
    operation: "split",
    args: { at: { ref: target.$ref, edge: "start" } },
  })
  expect(seen).toEqual(["list.split.left", "list.split.right"])
  expect(h.doc().toJSON()).toEqual(
    f.doc(f.list(f.item(f.heading()), f.item(f.heading("Title")))).toJSON(),
  )
  const standard = generalizedFixture(false, "paragraph block*"),
    reject = setup(
      standard,
      standard.doc(standard.list(standard.item(standard.p("First"), standard.heading("Later")))),
    )
  const i = reject.view().content![0]!.content![0]!,
    before = reject.core.read()
  expect(() =>
    reject.core.dispatchOperation({
      target: i.$ref,
      operation: "split",
      args: { at: { ref: i.content![1]!.$ref, edge: "start" } },
    }),
  ).toThrow()
  expect(reject.core.read()).toEqual(before)
})

test("split matching counts repeated/context-qualified matches and never crosses atoms", () => {
  const f = generalizedFixture(),
    h = setup(f, f.doc(f.list(f.item(f.p("hit hit"), f.heading("hit end")))))
  const i = h.view().content![0]!.content![0]!
  h.core.dispatchOperation({
    target: i.$ref,
    operation: "split",
    args: { at: { match: { text: "hit", occurrence: 3 }, edge: "after" } },
  })
  expect(h.doc().toJSON()).toEqual(
    f.doc(f.list(f.item(f.p("hit hit"), f.heading("hit")), f.item(f.heading(" end")))).toJSON(),
  )
  const atom = f.schema.node("atom"),
    marked = f.schema.node(f.t.content, null, [f.schema.text("left"), atom, f.schema.text("right")])
  const x = setup(f, f.doc(f.list(f.item(marked, f.heading("hit end"))))),
    item = x.view().content![0]!.content![0]!,
    before = x.core.read()
  expect(() =>
    x.core.dispatchOperation({
      target: item.$ref,
      operation: "split",
      args: { at: { match: { text: "leftright" }, edge: "after" } },
    }),
  ).toThrow(expect.objectContaining({ code: "match_not_found" }))
  expect(x.core.read()).toEqual(before)
  x.core.dispatchOperation({
    target: item.$ref,
    operation: "split",
    args: { at: { match: { text: "hit", after: " end" }, edge: "after" } },
  })
  expect(x.doc().firstChild!.firstChild!.firstChild).toBe(marked)
})

test("heading/paragraph alternatives work in CommonJS hosts without permitting nested lists", async () => {
  const { createRequire } = await import("node:module"),
    require = createRequire(import.meta.url),
    { Schema } = require("prosemirror-model"),
    { EditorState: HostState } = require("prosemirror-state")
  const f = generalizedFixture(false, "(heading | paragraph)+")
  const schema = new Schema({
    nodes: f.schema.spec.nodes.toObject(),
    marks: f.schema.spec.marks.toObject(),
  })
  let state = HostState.create({
    doc: schema.nodeFromJSON(f.doc(f.heading("Heading"), f.p("Paragraph")).toJSON()),
  })
  const core = createCore({
      getState: () => state,
      nodeTools: f.nodeTools,
      dispatchTransaction(tr) {
        state = state.apply(tr)
      },
    }),
    view = core.read().document
  core.dispatchOperation({
    operation: "wrapInList",
    args: {
      type: f.b.bulletList,
      range: { from: { ref: view.content![0]!.$ref }, to: { ref: view.content![1]!.$ref } },
    },
  })
  const list = core.read().document.content![0]!,
    before = core.read()
  expect(() =>
    core.dispatchOperation({ target: list.content![1]!.$ref, operation: "indent" }),
  ).toThrow()
  expect(core.read()).toEqual(before)
  core.dispatchOperation({
    target: list.content![0]!.$ref,
    operation: "split",
    args: { at: { match: { text: "Head" }, edge: "after" } },
  })
  expect(state.doc.toJSON()).toEqual(
    f
      .doc(f.list(f.item(f.heading("Head")), f.item(f.heading("ing")), f.item(f.p("Paragraph"))))
      .toJSON(),
  )
})

test.each([false, true])(
  "list aliases address wrapped, converted, and split items (%s)",
  (renamed) => {
    const f = generalizedFixture(renamed)
    const h = setup(f, f.doc(f.p("One Two"), f.p("Three")))
    const [one, three] = h.view().content!
    h.core.dispatchOperations([
      {
        operation: "wrapInList",
        aliases: { list: "$list", items: ["$first", "$second"] },
        args: {
          type: f.b.bulletList,
          range: { from: { ref: one!.$ref }, to: { ref: three!.$ref } },
        },
      },
      { operation: "setAttrs", target: "$second", args: { id: "wrapped" } },
      {
        operation: "setKind",
        target: "$list",
        aliases: { list: "$ordered", items: ["$item", null] },
        args: { type: f.b.orderedList },
      },
      { operation: "setAttrs", target: "$ordered", args: { [f.b.orderAttribute ?? "order"]: 3 } },
      {
        operation: "split",
        target: "$item",
        aliases: { left: "$left", right: "$right" },
        args: { at: { match: { text: "Two" }, edge: "before" } },
      },
      { operation: "setAttrs", target: "$left", args: { id: "left" } },
      { operation: "setAttrs", target: "$right", args: { id: "right" } },
    ])
    const list = f.schema.node(f.b.orderedList, { [f.b.orderAttribute ?? "order"]: 3 }, [
      f.schema.node(f.b.listItem, { id: "left" }, f.p("One ")),
      f.schema.node(f.b.listItem, { id: "right" }, f.p("Two")),
      f.schema.node(f.b.listItem, { id: "wrapped" }, f.p("Three")),
    ])
    expect(h.doc().toJSON()).toEqual(f.doc(list).toJSON())
    expect(h.dispatches()).toBe(1)
  },
)
