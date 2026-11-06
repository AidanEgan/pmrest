import { createRequire } from "node:module"
import * as z from "zod"
import { createCore, defineNodeTool, defineNodeCreation } from "@pmrest/core"
import { EditorState } from "prosemirror-state"
import type { Node } from "prosemirror-model"
import { expect, test } from "vitest"
import { tableFixture } from "../fixtures/tables.js"
import { validateTable } from "@pmrest/tools-basic/tables"

function setup(
  renamed = false,
  original?: (f: ReturnType<typeof tableFixture>) => Node,
  disabled?: string,
) {
  const f = tableFixture(renamed)
  let state = EditorState.create({
      doc: f.doc(
        original?.(f) ??
          f.table(
            f.row(f.cell(f.p("A")), f.cell(f.p("B"))),
            f.row(f.cell(f.p("C")), f.cell(f.p("D"))),
          ),
      ),
    }),
    dispatches = 0
  const core = createCore({
    getState: () => state,
    nodeTools: f.nodeTools.map((tool) =>
      disabled !== undefined && tool.type === disabled
        ? defineNodeTool({ type: disabled, extends: tool, create: false })
        : tool,
    ),
    dispatchTransaction(tr) {
      state = state.apply(tr)
      dispatches++
    },
  })
  const view = () => core.read().document.content![0]!
  return {
    f,
    core,
    view,
    doc: () => state.doc,
    table: () => state.doc.firstChild!,
    dispatches: () => dispatches,
  }
}
for (const renamed of [false, true]) {
  test(`merge/split preserve content and surviving labels ${renamed}`, () => {
    const h = setup(renamed),
      v = h.view(),
      a = v.content![0]!.content![0]!,
      d = v.content![1]!.content![1]!
    h.core.dispatchOperations([
      {
        target: v.$ref,
        operation: "mergeCells",
        alias: "$merged",
        args: { range: { from: { ref: d.$ref }, to: { ref: a.$ref } } },
      },
      {
        target: "$merged",
        operation: "splitCell",
        aliases: { cells: ["$retained", "$right", null, "$last"] },
        args: { contentArgs: [{ text: "X" }, { text: "Y" }, { text: "Z" }] },
      },
      { target: "$retained", operation: "setAttrs", args: { note: "retained" } },
      { target: "$right", operation: "setAttrs", args: { note: "right" } },
      { target: "$last", operation: "setAttrs", args: { note: "last" } },
      { target: d.content![0]!.$ref, operation: "insertText", args: { edge: "end", text: "!" } },
    ])
    expect(h.dispatches()).toBe(1)
    const f = h.f
    expect(h.doc().toJSON()).toEqual(
      f
        .doc(
          f.table(
            f.row(
              f.schema.node(f.b.cell, { note: "retained" }, [
                f.p("A"),
                f.p("B"),
                f.p("C"),
                f.p("D!"),
              ]),
              f.schema.node(f.b.cell, { note: "right" }, f.p("X")),
            ),
            f.row(f.cell(f.p("Y")), f.schema.node(f.b.cell, { note: "last" }, f.p("Z"))),
          ),
        )
        .toJSON(),
    )
  })
  test(`deleted merged owner fails later batch call ${renamed}`, () => {
    const h = setup(renamed),
      before = h.core.read(),
      v = h.view(),
      a = v.content![0]!.content![0]!,
      d = v.content![1]!.content![1]!
    expect(() =>
      h.core.dispatchOperations([
        {
          target: v.$ref,
          operation: "mergeCells",
          args: { range: { from: { ref: a.$ref }, to: { ref: d.$ref } } },
        },
        { target: d.$ref, operation: "clear" },
      ]),
    ).toThrow(
      expect.objectContaining({
        index: 1,
        cause: expect.objectContaining({ code: "reference_invalidated" }),
      }),
    )
    expect(h.core.read()).toEqual(before)
    expect(h.dispatches()).toBe(0)
  })
  test(`row insertion through spans and anchor movement ${renamed}`, () => {
    const h = setup(renamed, (f) =>
      f.table(
        f.row(f.schema.node(f.b.cell, { rowspan: 2 }, f.p("A")), f.cell(f.p("B"))),
        f.row(f.cell(f.p("C"))),
      ),
    )
    const v = h.view(),
      top = v.content![0]!,
      bottom = v.content![1]!,
      a = top.content![0]!
    h.core.dispatchOperations([
      {
        target: top.$ref,
        operation: "insertRowAfter",
        aliases: { row: "$row", cells: ["$x"] },
        args: { contentArgs: [{ text: "X" }] },
      },
      { target: "$row", operation: "setAttrs", args: { note: "new row" } },
      { target: "$x", operation: "setAttrs", args: { note: "new cell" } },
      { target: top.$ref, operation: "remove" },
      { target: a.$ref, operation: "setAttrs", args: { note: "moved" } },
      { target: bottom.$ref, operation: "setAttrs", args: { note: "bottom" } },
    ])
    expect(h.table().childCount).toBe(2)
    expect(h.table().firstChild!.firstChild!.attrs).toMatchObject({ rowspan: 2, note: "moved" })
    expect(h.table().firstChild!.attrs.note).toBe("new row")
    expect(h.table().firstChild!.child(1).attrs.note).toBe("new cell")
    expect(h.table().firstChild!.child(1).textContent).toBe("X")
    expect(h.dispatches()).toBe(1)
    expect(h.table().lastChild!.firstChild!.textContent).toBe("C")
    validateTable(h.table(), h.f.b)
  })
  test(`column crossing spans and full anchor band deletion ${renamed}`, () => {
    const h = setup(renamed, (f) =>
      f.table(
        f.row(f.cell(f.p("A")), f.cell(f.p("B")), f.cell(f.p("C"))),
        f.row(
          f.schema.node(f.b.cell, { colspan: 2, colwidth: null }, f.p("Span")),
          f.cell(f.p("D")),
        ),
      ),
    )
    const v = h.view(),
      anchor = v.content![0]!.content![0]!,
      span = v.content![1]!.content![0]!,
      d = v.content![1]!.content![1]!
    h.core.dispatchOperations([
      {
        target: anchor.$ref,
        operation: "insertColumnAfter",
        aliases: { cells: ["$x"] },
        args: { contentArgs: [{ text: "X" }] },
      },
      { target: "$x", operation: "clear", args: { contentArgs: { text: "Replaced" } } },
      { target: span.$ref, operation: "setAttrs", args: { note: "expanded" } },
      { target: span.$ref, operation: "deleteColumn" },
      { target: d.$ref, operation: "setAttrs", args: { note: "survives" } },
    ])
    expect(validateTable(h.table(), h.f.b).width).toBe(1)
    expect(h.table().firstChild!.textContent).toBe("C")
    expect(h.table().lastChild!.textContent).toBe("D")
  })
}
test("rectangle errors and creator failures roll back", () => {
  for (const disabled of [undefined, "table_cell"]) {
    const h = setup(false, undefined, disabled),
      v = h.view(),
      a = v.content![0]!.content![0]!,
      d = v.content![1]!.content![1]!,
      before = h.core.read()
    const ranges = disabled
      ? [{ from: { ref: a.$ref }, to: { ref: d.$ref } }]
      : [
          { from: { ref: a.$ref }, to: { ref: a.$ref } },
          { from: { ref: a.content![0]!.$ref }, to: { ref: d.$ref } },
        ]
    for (const range of ranges)
      expect(() =>
        h.core.dispatchOperations([
          { target: a.$ref, operation: "setAttrs", args: { note: "discard" } },
          { target: v.$ref, operation: "mergeCells", args: { range } },
        ]),
      ).toThrow()
    expect(h.core.read()).toEqual(before)
    expect(h.dispatches()).toBe(0)
  }
})

test("width vectors survive merge, crossing-column insertion/deletion, splitting and new rows", () => {
  const h = setup(false, (f) => {
    const cell = (text: string, width: number) =>
      f.schema.node(f.b.cell, { colwidth: [width] }, f.p(text))
    return f.table(f.row(cell("A", 20), cell("B", 30)), f.row(cell("C", 20), cell("D", 30)))
  })
  let v = h.view()
  h.core.dispatchOperation({
    target: v.$ref,
    operation: "mergeCells",
    args: {
      range: {
        from: { ref: v.content![1]!.content![1]!.$ref },
        to: { ref: v.content![1]!.content![0]!.$ref },
      },
    },
  })
  v = h.view()
  h.core.dispatchOperations([
    { target: v.content![1]!.$ref, operation: "insertRowAfter" },
    {
      target: v.content![0]!.content![0]!.$ref,
      operation: "insertColumnAfter",
      args: { args: { attrs: { colwidth: [0] } } },
    },
  ])
  expect(h.table().child(1).firstChild!.attrs.colwidth).toEqual([20, 0, 30])
  expect(h.table().child(2).child(0).attrs.colwidth).toEqual([20])
  expect(h.table().child(2).child(2).attrs.colwidth).toEqual([30])
  v = h.view()
  h.core.dispatchOperation({ target: v.content![0]!.content![1]!.$ref, operation: "deleteColumn" })
  expect(h.table().child(1).firstChild!.attrs.colwidth).toEqual([20, 30])
  v = h.view()
  h.core.dispatchOperation({ target: v.content![1]!.content![0]!.$ref, operation: "splitCell" })
  expect(h.table().child(1).child(0).attrs.colwidth).toEqual([20])
  expect(h.table().child(1).child(1).attrs.colwidth).toEqual([30])
})

test("merge rejects cut rectangles, foreign endpoints, conflicting attributes and mixed roles", () => {
  const h = setup(false, (f) =>
    f.table(
      f.row(f.cell(f.p("A")), f.schema.node(f.b.cell, { colspan: 2 }, f.p("Span"))),
      f.row(f.cell(f.p("B")), f.cell(f.p("C")), f.cell(f.p("D"))),
    ),
  )
  const v = h.view(),
    before = h.core.read()
  expect(() =>
    h.core.dispatchOperation({
      target: v.$ref,
      operation: "mergeCells",
      args: {
        range: {
          from: { ref: v.content![0]!.content![0]!.$ref },
          to: { ref: v.content![1]!.content![1]!.$ref },
        },
      },
    }),
  ).toThrow()
  expect(h.core.read()).toEqual(before)
  for (const mixed of [false, true]) {
    const h = setup(false, (f) =>
      f.table(
        f.row(
          f.cell(f.p("A")),
          f.schema.node(mixed ? f.b.header! : f.b.cell, { note: "conflict" }, f.p("B")),
        ),
      ),
    )
    const v = h.view(),
      range = {
        from: { ref: v.content![0]!.content![0]!.$ref },
        to: { ref: v.content![0]!.content![1]!.$ref },
      }
    expect(() =>
      h.core.dispatchOperation({ target: v.$ref, operation: "mergeCells", args: { range } }),
    ).toThrow()
    if (!mixed) {
      h.core.dispatchOperation({
        target: v.$ref,
        operation: "mergeCells",
        args: { range, args: { attrs: { note: "resolved" } } },
      })
      expect(h.table().firstChild!.firstChild!.attrs.note).toBe("resolved")
    }
  }
})

test("split requires creators for generated cells and blocks and rejects wrong input counts", () => {
  for (const disabled of ["table_cell", "paragraph"]) {
    const h = setup(
      false,
      (f) => f.table(f.row(f.schema.node(f.b.cell, { colspan: 2 }, f.p("Keep")))),
      disabled,
    )
    const before = h.core.read(),
      cell = h.view().content![0]!.content![0]!
    expect(() => h.core.dispatchOperation({ target: cell.$ref, operation: "splitCell" })).toThrow(
      expect.objectContaining({ code: "creation_not_available" }),
    )
    expect(() =>
      h.core.dispatchOperation({
        target: cell.$ref,
        operation: "splitCell",
        args: { cellArgs: [] },
      }),
    ).toThrow(expect.objectContaining({ code: "invalid_arguments" }))
    expect(h.core.read()).toEqual(before)
  }
})

test("merged content retains marked atoms and ambiguous shared owner labels fail conservatively", () => {
  const f = tableFixture(),
    atom = f.schema.node("atom", null, undefined, [f.schema.marks.strong!.create()])
  const shared = f.cell(f.schema.node(f.b.content, null, [atom]))
  let state = EditorState.create({ doc: f.doc(f.table(f.row(shared, shared))) })
  const core = createCore({
    getState: () => state,
    nodeTools: f.nodeTools,
    markTools: f.markTools,
    dispatchTransaction(tr) {
      state = state.apply(tr)
    },
  })
  const before = core.read(),
    table = before.document.content![0]!,
    a = table.content![0]!.content![0]!,
    b = table.content![0]!.content![1]!
  expect(() =>
    core.dispatchOperations([
      {
        target: table.$ref,
        operation: "mergeCells",
        args: { range: { from: { ref: a.$ref }, to: { ref: b.$ref } } },
      },
      { target: a.$ref, operation: "clear" },
    ]),
  ).toThrow(
    expect.objectContaining({
      index: 1,
      cause: expect.objectContaining({ code: "reference_invalidated" }),
    }),
  )
  expect(core.read()).toEqual(before)
  core.dispatchOperation({
    target: table.$ref,
    operation: "mergeCells",
    args: { range: { from: { ref: a.$ref }, to: { ref: b.$ref } } },
  })
  expect(state.doc.firstChild!.firstChild!.firstChild!.childCount).toBe(2)
  expect(
    state.doc.firstChild!.firstChild!.firstChild!.firstChild!.firstChild!.marks[0]!.type.name,
  ).toBe("strong")
})

test("custom creators receive merge sources and distinct nullable split arguments", () => {
  const f = tableFixture(),
    seen: unknown[] = []
  const tools = f.nodeTools.map((tool) => {
    if (tool.type !== f.b.cell || !tool.create) return tool
    const base = tool.create
    return defineNodeTool({
      type: f.b.cell,
      extends: tool,
      create: defineNodeCreation({
        input: z.union([z.null(), z.strictObject({ note: z.string() })]),
        execute(context, input) {
          seen.push([
            context.source?.kind === "restructure" ? context.source.operation : "other",
            input,
          ])
          return base.execute(context, { attrs: { note: input === null ? "null" : input.note } })
        },
      }),
    })
  })
  let state = EditorState.create({ doc: f.doc(f.table(f.row(f.cell(f.p("A")), f.cell(f.p("B"))))) })
  const core = createCore({
    getState: () => state,
    nodeTools: tools,
    dispatchTransaction(tr) {
      state = state.apply(tr)
    },
  })
  const table = core.read().document.content![0]!,
    a = table.content![0]!.content![0]!,
    b = table.content![0]!.content![1]!
  core.dispatchOperations([
    {
      target: table.$ref,
      operation: "mergeCells",
      args: { range: { from: { ref: a.$ref }, to: { ref: b.$ref } }, args: { note: "merged" } },
    },
    { target: a.$ref, operation: "splitCell", args: { cellArgs: [null] } },
  ])
  expect(seen).toEqual([
    ["table.merge", { note: "merged" }],
    ["table.create.cell", null],
  ])
  expect(state.doc.firstChild!.firstChild!.child(0).attrs.note).toBe("merged")
  expect(state.doc.firstChild!.firstChild!.child(1).attrs.note).toBe("null")
})

test("merge and split support CommonJS hosts with table document roots", () => {
  const f = tableFixture(true),
    require = createRequire(import.meta.url),
    { Schema } = require("prosemirror-model"),
    { EditorState: HostState } = require("prosemirror-state")
  const schema = new Schema({
    topNode: f.b.table,
    nodes: f.schema.spec.nodes.toObject(),
    marks: f.schema.spec.marks.toObject(),
  })
  let state = HostState.create({
    doc: schema.nodeFromJSON(f.table(f.row(f.cell(f.p("A")), f.cell(f.p("B")))).toJSON()),
  })
  const core = createCore({
    getState: () => state,
    nodeTools: f.nodeTools,
    dispatchTransaction(tr) {
      state = state.apply(tr)
    },
  })
  const table = core.read().document,
    a = table.content![0]!.content![0]!,
    b = table.content![0]!.content![1]!
  core.dispatchOperations([
    { operation: "mergeCells", args: { range: { from: { ref: a.$ref }, to: { ref: b.$ref } } } },
    { target: a.$ref, operation: "splitCell" },
  ])
  expect(state.doc.firstChild.childCount).toBe(2)
  expect(state.doc.firstChild.firstChild.textContent).toBe("AB")
})

test("column deletion moves a spanning anchor and preserves its reference/content", () => {
  const h2 = setup(false, (f) =>
    f.table(
      f.row(
        f.schema.node(f.b.cell, { colwidth: [20] }, f.p("Delete")),
        f.schema.node(f.b.cell, { colwidth: [30] }, f.p("Keep")),
      ),
      f.row(f.schema.node(f.b.cell, { colspan: 2, colwidth: [20, 30] }, f.p("Span"))),
    ),
  )
  const view = h2.view(),
    anchor = view.content![0]!.content![0]!,
    span = view.content![1]!.content![0]!
  h2.core.dispatchOperations([
    { target: anchor.$ref, operation: "deleteColumn" },
    { target: span.$ref, operation: "setAttrs", args: { note: "moved" } },
  ])
  expect(h2.table().child(1).firstChild!.attrs).toMatchObject({
    colspan: 1,
    colwidth: [30],
    note: "moved",
  })
  expect(h2.table().child(1).textContent).toBe("Span")
})

test("merge defaults to empty custom creator arguments and preserves compatible source attributes", () => {
  const f = tableFixture(),
    received: unknown[] = []
  const tools = f.nodeTools.map((tool) => {
    if (tool.type !== f.b.cell || !tool.create) return tool
    const base = tool.create
    return defineNodeTool({
      type: f.b.cell,
      extends: tool,
      create: defineNodeCreation({
        input: z.strictObject({}),
        execute(context, input) {
          received.push(input)
          return base.execute(context, {})
        },
      }),
    })
  })
  const cell = (text: string) => f.schema.node(f.b.cell, { note: "keep" }, f.p(text))
  let state = EditorState.create({ doc: f.doc(f.table(f.row(cell("A"), cell("B")))) })
  const core = createCore({
    getState: () => state,
    nodeTools: tools,
    dispatchTransaction(tr) {
      state = state.apply(tr)
    },
  })
  const table = core.read().document.content![0]!,
    a = table.content![0]!.content![0]!,
    b = table.content![0]!.content![1]!
  core.dispatchOperation({
    target: table.$ref,
    operation: "mergeCells",
    args: { range: { from: { ref: a.$ref }, to: { ref: b.$ref } } },
  })
  expect(received).toEqual([{}])
  expect(state.doc.firstChild!.firstChild!.firstChild!.attrs.note).toBe("keep")
  expect(state.doc.textContent).toBe("AB")
})

test("merge compares nested attributes without depending on object key order", () => {
  const h = setup(false, (f) =>
    f.table(
      f.row(
        f.schema.node(f.b.cell, { note: { a: 1, b: { x: 2, y: [3, 4] } } }, f.p("A")),
        f.schema.node(f.b.cell, { note: { b: { y: [3, 4], x: 2 }, a: 1 } }, f.p("B")),
      ),
    ),
  )
  const v = h.view(),
    cells = v.content![0]!.content!
  h.core.dispatchOperation({
    target: v.$ref,
    operation: "mergeCells",
    args: { range: { from: { ref: cells[0]!.$ref }, to: { ref: cells[1]!.$ref } } },
  })
  expect(h.table().firstChild!.firstChild!.attrs.note).toEqual({ a: 1, b: { x: 2, y: [3, 4] } })
  expect(h.table().textContent).toBe("AB")
})

test("table document roots support attribute patches and staged rollback", async () => {
  const { Schema } = await import("prosemirror-model"),
    f = tableFixture()
  const original = f.schema.spec.nodes.get(f.b.table)!
  const schema = new Schema({
    topNode: f.b.table,
    nodes: f.schema.spec.nodes
      .update(f.b.table, {
        ...original,
        attrs: { note: { default: null, validate: "string|null" } },
      })
      .toObject(),
    marks: f.schema.spec.marks.toObject(),
  })
  let state = EditorState.create({
      doc: schema.nodeFromJSON(f.table(f.row(f.cell(f.p("Keep")))).toJSON()),
    }),
    dispatches = 0
  const core = createCore({
    getState: () => state,
    nodeTools: f.nodeTools,
    dispatchTransaction(tr) {
      state = state.apply(tr)
      dispatches++
    },
  })
  core.dispatchOperations([
    { operation: "setAttrs", args: {} },
    { operation: "setAttrs", args: { note: "updated" } },
  ])
  expect(state.doc.attrs.note).toBe("updated")
  expect(state.doc.textContent).toBe("Keep")
  expect(dispatches).toBe(1)
  const before = core.read()
  expect(() =>
    core.dispatchOperations([
      { operation: "setAttrs", args: { note: "discard" } },
      { operation: "setAttrs", args: { note: 123 } },
    ]),
  ).toThrow(expect.objectContaining({ index: 1 }))
  expect(core.read()).toEqual(before)
  expect(dispatches).toBe(1)
})
