import { createCore, defineNodeTool } from "@pmrest/core"
import { EditorState } from "prosemirror-state"
import { expect, test } from "vitest"
import type { Node } from "prosemirror-model"
import { createRequire } from "node:module"
import { generalizedFixture } from "../fixtures/generalized.js"
import { validateTable } from "@pmrest/tools-basic/tables"
import type { LabeledNode } from "@pmrest/core/protocol"
function setup(
  renamed = false,
  build?: (f: ReturnType<typeof generalizedFixture>) => Node,
  disabled?: string,
  cjs = false,
  rootTable = false,
) {
  const f = generalizedFixture(renamed)
  const inner = f.table(f.row(f.cell(f.p("Inner A")), f.cell(f.p("Inner B"))))
  let doc =
    build?.(f) ??
    f.doc(
      f.table(
        f.row(f.cell(f.p("Summary"), inner), f.cell(f.p("Peer"))),
        f.row(f.cell(f.p("Other")), f.cell(f.p("Last"))),
      ),
    )
  let state = EditorState.create({ doc }),
    dispatches = 0
  if (cjs || rootTable) {
    const require = createRequire(import.meta.url),
      { Schema } = require("prosemirror-model"),
      { EditorState } = require("prosemirror-state")
    const schema = new Schema({
      topNode: rootTable ? f.t.table : f.schema.topNodeType.name,
      nodes: f.schema.spec.nodes.toObject(),
      marks: f.schema.spec.marks.toObject(),
    })
    doc = schema.nodeFromJSON((rootTable ? doc.firstChild! : doc).toJSON())
    state = EditorState.create({ doc })
  }
  const core = createCore({
    getState: () => state,
    nodeTools: f.nodeTools.map((tool) =>
      disabled && tool.type === disabled
        ? defineNodeTool({ type: disabled, extends: tool, create: false })
        : tool,
    ),
    markTools: f.markTools,
    dispatchTransaction(tr) {
      state = state.apply(tr)
      dispatches++
    },
  })
  function tables() {
    const found: LabeledNode[] = []
    function visit(node: LabeledNode) {
      if (node.type === f.t.table) found.push(node)
      for (const child of node.content ?? []) visit(child)
    }
    visit(core.read().document)
    return found
  }
  return { f, core, tables, doc: () => state.doc, dispatches: () => dispatches }
}
for (const renamed of [false, true]) {
  test(`nested table commands target nearest table and preserve labels through outer edits ${renamed}`, () => {
    const h = setup(renamed),
      [outer, inner] = h.tables(),
      first = outer!.content![0]!,
      other = outer!.content![1]!,
      a = inner!.content![0]!.content![0]!
    h.core.dispatchOperations([
      { target: other!.$ref, operation: "insertRowAfter" },
      { target: first!.content![1]!.$ref, operation: "setAttrs", args: { note: "peer" } },
      {
        target: inner!.content![0]!.$ref,
        operation: "insertRowAfter",
        aliases: { row: "$innerRow", cells: ["$x", null] },
        args: { contentArgs: [{ text: "X" }, { text: "Y" }] },
      },
      {
        target: a.$ref,
        operation: "insertColumnAfter",
        aliases: { cells: ["$topCell", "$bottomCell"] },
      },
      { target: "$innerRow", operation: "setAttrs", args: { note: "inner row" } },
      { target: "$x", operation: "setAttrs", args: { note: "X" } },
      { target: "$topCell", operation: "clear", args: { contentArgs: { text: "Top" } } },
      { target: "$bottomCell", operation: "clear", args: { contentArgs: { text: "Bottom" } } },
      { target: a.content![0]!.$ref, operation: "insertText", args: { edge: "end", text: "!" } },
    ])
    expect(h.dispatches()).toBe(1)
    const out = h.doc().firstChild!,
      inside = out.firstChild!.firstChild!.child(1)
    expect(validateTable(out, h.f.t).width).toBe(2)
    expect(out.childCount).toBe(3)
    expect(validateTable(inside, h.f.t).width).toBe(3)
    expect(inside.childCount).toBe(2)
    const f = h.f
    expect(inside.toJSON()).toEqual(
      f
        .table(
          f.row(f.cell(f.p("Inner A!")), f.cell(f.p("Top")), f.cell(f.p("Inner B"))),
          f.schema.node(f.t.row, { note: "inner row" }, [
            f.schema.node(f.t.cell, { note: "X" }, f.p("X")),
            f.cell(f.p("Bottom")),
            f.cell(f.p("Y")),
          ]),
        )
        .toJSON(),
    )
    expect(out.firstChild!.child(1).attrs.note).toBe("peer")
  })
  test(`outer merge/split carries inner tables, marks and lists intact ${renamed}`, () => {
    const h = setup(renamed, (f) => {
        const atom = f.schema.node("atom", null, undefined, [f.schema.marks.strong!.create()])
        const inner = f.table(f.row(f.cell(f.schema.node(f.t.content, null, [atom]))))
        return f.doc(
          f.table(
            f.row(
              f.cell(f.p("Before"), f.quote(inner), f.list(f.item(f.heading("List")))),
              f.cell(f.p("After")),
            ),
          ),
        )
      }),
      [outer, inner] = h.tables(),
      a = outer!.content![0]!.content![0]!,
      b = outer!.content![0]!.content![1]!,
      mark = inner!.content![0]!.content![0]!.content![0]!.content![0]!.marks![0]!.$ref
    h.core.dispatchOperations([
      {
        target: outer!.$ref,
        operation: "mergeCells",
        args: { range: { from: { ref: a.$ref }, to: { ref: b.$ref } } },
      },
      { target: a.$ref, operation: "splitCell" },
      { target: inner!.$ref, operation: "setAttrs", args: {} },
      { target: mark, operation: "remove" },
    ])
    const outerDoc = h.doc().firstChild!,
      cell = outerDoc.firstChild!.firstChild!
    expect(cell.childCount).toBe(4)
    expect(cell.child(1).type.name).toBe("blockquote")
    expect(cell.child(2).type.name).toBe(h.f.b.bulletList)
    expect(cell.child(3).textContent).toBe("After")
    expect(cell.child(1).firstChild!.firstChild!.firstChild!.firstChild!.firstChild!.marks).toEqual(
      [],
    )
    expect(outerDoc.firstChild!.child(1).textContent).toBe("")
  })
  test(`direct and wrapped nested creation obey registered creators and schema ${renamed}`, () => {
    const h = setup(renamed, (f) => f.doc(f.table(f.row(f.cell(f.quote(f.p("Point")))))))
    const outer = h.tables()[0]!,
      p = outer.content![0]!.content![0]!.content![0]!.content![0]!
    h.core.dispatchOperation({
      target: p.$ref,
      operation: "insertAfter",
      args: { type: h.f.t.table, rows: 1, columns: 1 },
    })
    expect(h.tables()).toHaveLength(2)
    const restricted = setup(renamed, undefined, h.f.t.table),
      cell = restricted.tables()[0]!.content![0]!.content![1]!,
      before = restricted.core.read()
    expect(() =>
      restricted.core.dispatchOperation({
        target: cell.content![0]!.$ref,
        operation: "insertAfter",
        args: { type: h.f.t.table, rows: 1, columns: 1 },
      }),
    ).toThrow(expect.objectContaining({ code: "creation_not_available" }))
    expect(restricted.core.read()).toEqual(before)
  })
}
test("mixed table endpoints fail and a later invalid inner reference rolls back outer edits", () => {
  const h = setup(),
    [outer, inner] = h.tables(),
    a = outer!.content![0]!.content![0]!,
    b = inner!.content![0]!.content![0]!,
    before = h.core.read()
  expect(() =>
    h.core.dispatchOperation({
      target: outer!.$ref,
      operation: "mergeCells",
      args: { range: { from: { ref: a.$ref }, to: { ref: b.$ref } } },
    }),
  ).toThrow()
  expect(() =>
    h.core.dispatchOperations([
      { target: outer!.content![1]!.$ref, operation: "remove" },
      { target: a.$ref, operation: "clear" },
      { target: inner!.$ref, operation: "setAttrs", args: {} },
    ]),
  ).toThrow(
    expect.objectContaining({
      index: 2,
      cause: expect.objectContaining({ code: "reference_invalidated" }),
    }),
  )
  expect(h.core.read()).toEqual(before)
  expect(h.dispatches()).toBe(0)
})
test("unrelated malformed nested geometry does not block outer edits, but rejects inner edits", () => {
  const h = setup(false, (f) =>
    f.doc(
      f.table(
        f.row(f.cell(f.table(f.row(f.cell()), f.row(f.cell(), f.cell()))), f.cell(f.p("Peer"))),
      ),
    ),
  )
  const [outer, inner] = h.tables()
  h.core.dispatchOperation({
    target: outer!.content![0]!.content![1]!.$ref,
    operation: "setAttrs",
    args: { note: "allowed" },
  })
  const current = h.tables()[1]!,
    before = h.core.read()
  expect(() =>
    h.core.dispatchOperation({ target: current.content![0]!.$ref, operation: "insertRowAfter" }),
  ).toThrow(expect.objectContaining({ code: "invalid_table" }))
  expect(h.core.read()).toEqual(before)
  expect(inner!.content!.length).toBe(2)
})
for (const root of [false, true])
  test(`nested tables work with CommonJS hosts and rootTable=${root}`, () => {
    const h = setup(true, undefined, undefined, true, root),
      [outer, inner] = h.tables()
    h.core.dispatchOperations([
      { target: outer!.content![1]!.$ref, operation: "remove" },
      { target: inner!.content![0]!.$ref, operation: "insertRowAfter" },
      {
        target: inner!.content![0]!.content![0]!.$ref,
        operation: "setHeader",
        args: { enabled: true },
      },
    ])
    const out = root ? h.doc() : h.doc().firstChild!,
      inside = out.firstChild!.firstChild!.child(1)
    expect(out.childCount).toBe(1)
    expect(inside.childCount).toBe(2)
    expect(inside.firstChild!.firstChild!.type.name).toBe(h.f.t.header)
  })

test("nested creation rejects opaque ancestors and schema-incompatible parents", async () => {
  const { Schema } = await import("prosemirror-model"),
    f = generalizedFixture()
  for (const opaque of [false, true]) {
    const nodes = f.schema.spec.nodes
      .update("blockquote", {
        group: "block",
        content: opaque ? "block+" : f.t.content,
        atom: opaque,
      })
      .toObject()
    const schema = new Schema({ nodes, marks: f.schema.spec.marks.toObject() })
    const paragraph = schema.node(f.t.content),
      quote = schema.node("blockquote", null, paragraph),
      outer = schema.node(
        f.t.table,
        null,
        schema.node(f.t.row, null, schema.node(f.t.cell, null, quote)),
      )
    let state = EditorState.create({ doc: schema.node(schema.topNodeType, null, outer) })
    const core = createCore({
      getState: () => state,
      nodeTools: f.nodeTools,
      dispatchTransaction(tr) {
        state = state.apply(tr)
      },
    })
    const before = core.read(),
      p = before.document.content![0]!.content![0]!.content![0]!.content![0]!.content![0]!
    expect(() =>
      core.dispatchOperation({
        target: p.$ref,
        operation: "insertAfter",
        args: { type: f.t.table, rows: 1, columns: 1 },
      }),
    ).toThrow()
    expect(core.read()).toEqual(before)
  }
})

test("separate inner tables cannot share a merge range and sibling inner geometry is untouched", () => {
  const h = setup(false, (f) =>
    f.doc(
      f.table(
        f.row(
          f.cell(
            f.table(f.row(f.cell(f.p("A")), f.cell(f.p("B")))),
            f.table(f.row(f.cell(f.p("C")), f.cell(f.p("D")))),
          ),
        ),
      ),
    ),
  )
  const [outer, first, second] = h.tables(),
    before = h.core.read(),
    a = first!.content![0]!.content![0]!,
    d = second!.content![0]!.content![1]!
  expect(() =>
    h.core.dispatchOperation({
      target: first!.$ref,
      operation: "mergeCells",
      args: { range: { from: { ref: a.$ref }, to: { ref: d.$ref } } },
    }),
  ).toThrow()
  expect(h.core.read()).toEqual(before)
  const originalSecond = h.doc().firstChild!.firstChild!.firstChild!.child(1)
  h.core.dispatchOperations([
    { target: first!.content![0]!.$ref, operation: "insertRowAfter" },
    {
      target: outer!.content![0]!.content![0]!.$ref,
      operation: "setHeader",
      args: { enabled: true },
    },
    { target: second!.$ref, operation: "setAttrs", args: {} },
  ])
  expect(h.doc().firstChild!.firstChild!.firstChild!.child(1).eq(originalSecond)).toBe(true)
  expect(h.tables()[1]!.content).toHaveLength(2)
})
