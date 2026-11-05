import { createCore, defineNodeTool, defineNodeCreation } from "@pmrest/core"
import type { NodeToolDefinition, OperationCall } from "@pmrest/core"
import type { Node } from "prosemirror-model"
import { Schema } from "prosemirror-model"
import { EditorState } from "prosemirror-state"
import { createRequire } from "node:module"
import { expect, test } from "vitest"
import * as z from "zod"
import { tableFixture } from "../fixtures/tables.js"
import { tableLimits } from "@pmrest/tools-basic/tables"

function setup(
  f = tableFixture(),
  table = f.table(
    f.row(f.cell(f.p("A")), f.cell(f.p("B"))),
    f.row(f.cell(f.p("C")), f.cell(f.p("D"))),
  ),
  tools: readonly NodeToolDefinition[] = f.nodeTools,
) {
  let state = EditorState.create({ doc: f.doc(f.p("Before"), table, f.p("After")) }),
    dispatches = 0
  const core = createCore({
    getState: () => state,
    nodeTools: tools,
    markTools: f.markTools,
    dispatchTransaction(tr) {
      dispatches++
      state = state.apply(tr)
    },
  })
  const view = () => core.read().document.content![1]!
  const current = () => state.doc.child(1)
  const matrix = () => {
    const rows: string[][] = []
    current().forEach((row) => {
      const cells: string[] = []
      row.forEach((cell) => {
        cells.push(cell.textContent)
      })
      rows.push(cells)
    })
    return rows
  }
  return {
    f,
    core,
    view,
    current,
    matrix,
    dispatches: () => dispatches,
    state: () => state,
    run: (call: OperationCall) => core.dispatchOperation(call),
  }
}
for (const renamed of [false, true]) {
  test(`all row/column operations preserve original labels and delete only selected content (renamed=${renamed})`, () => {
    const f = tableFixture(renamed),
      atom = f.schema.node("atom", null, undefined, [f.schema.marks.strong!.create()])
    const marked = f.schema.node(f.b.content, null, [f.schema.text("D"), atom])
    const last = f.schema.node(f.b.cell, { note: "survivor", colwidth: null }, marked)
    const original = f.table(
      f.row(f.cell(f.p("A")), f.cell(f.p("B"))),
      f.row(f.cell(f.p("C")), last),
    )
    const h = setup(f, original),
      view = h.view(),
      rows = view.content!,
      first = rows[0]!,
      second = rows[1]!
    const c = second.content![0]!,
      d = second.content![1]!,
      mark = d.content![0]!.content![1]!.marks![0]!.$ref
    h.core.dispatchOperations([
      {
        target: second.$ref,
        operation: "insertRowBefore",
        args: { contentArgs: [{ text: "X" }, { text: "Y" }] },
      },
      {
        target: first.$ref,
        operation: "insertRowAfter",
        args: { contentArgs: [{ text: "U" }, { text: "V" }] },
      },
      {
        target: first.content![1]!.$ref,
        operation: "insertColumnBefore",
        args: { contentArgs: [{ text: "P" }, { text: "Q" }, { text: "R" }, { text: "S" }] },
      },
      {
        target: d.$ref,
        operation: "insertColumnAfter",
        args: { contentArgs: [{ text: "E" }, { text: "F" }, { text: "G" }, { text: "H" }] },
      },
      { target: first.$ref, operation: "remove" },
      { target: c.$ref, operation: "deleteColumn" },
      { target: mark, operation: "remove" },
      { target: second.$ref, operation: "setAttrs", args: { note: "same row" } },
      { target: d.$ref, operation: "setAttrs", args: { note: "same cell" } },
    ])
    expect(h.dispatches()).toBe(1)
    expect(h.matrix()).toEqual([
      ["Q", "V", "F"],
      ["R", "Y", "G"],
      ["S", "D", "H"],
    ])
    expect(h.current().lastChild!.attrs.note).toBe("same row")
    expect(h.current().lastChild!.child(1).attrs.note).toBe("same cell")
    expect(h.current().lastChild!.child(1).firstChild!.lastChild!.marks).toEqual([])
    expect(h.state().doc.firstChild!.textContent).toBe("Before")
    expect(h.state().doc.lastChild!.textContent).toBe("After")
  })
}
test("removed row/cell references fail later calls and roll back prior structural edits", () => {
  for (const column of [false, true]) {
    const h = setup(),
      initial = h.core.read(),
      view = h.view(),
      first = view.content![0]!,
      removed = column ? first.content![0]!.$ref : first.$ref
    expect(() =>
      h.core.dispatchOperations([
        { target: removed, operation: column ? "deleteColumn" : "remove" },
        { target: removed, operation: column ? "clear" : "insertRowAfter" },
      ]),
    ).toThrow(
      expect.objectContaining({
        index: 1,
        cause: expect.objectContaining({ code: "reference_invalidated" }),
      }),
    )
    expect(h.dispatches()).toBe(0)
    expect(h.core.read()).toEqual(initial)
  }
})
test("deleting the final row/column or using unknown/wrong-kind references fails atomically", () => {
  const f = tableFixture(),
    h = setup(f, f.table(f.row(f.cell(f.p("Keep")))))
  const view = h.view(),
    row = view.content![0]!,
    cell = row.content![0]!,
    initial = h.core.read()
  for (const call of [
    { target: row.$ref, operation: "remove" },
    { target: cell.$ref, operation: "deleteColumn" },
    { target: "@n9999", operation: "insertRowBefore" },
    { target: "@m1", operation: "insertColumnAfter" },
    { target: cell.$ref, operation: "insertRowAfter" },
    { target: row.$ref, operation: "insertColumnAfter" },
  ])
    expect(() => h.run(call)).toThrow()
  expect(h.core.read()).toEqual(initial)
  expect(h.dispatches()).toBe(0)
})
test("every structural operation rejects spans anywhere in the selected table", () => {
  const f = tableFixture(),
    spanning = f.schema.node(f.b.cell, { colspan: 2 }, f.p("Span")),
    h = setup(f, f.table(f.row(f.cell(f.p("A")), f.cell(f.p("B"))), f.row(spanning)))
  const view = h.view(),
    row = view.content![0]!,
    cell = row.content![0]!,
    initial = h.core.read()
  for (const operation of ["insertRowBefore", "insertRowAfter", "remove"])
    expect(() => h.run({ target: row.$ref, operation })).toThrow(
      expect.objectContaining({ code: "invalid_table" }),
    )
  for (const operation of ["insertColumnBefore", "insertColumnAfter", "deleteColumn"])
    expect(() => h.run({ target: cell.$ref, operation })).toThrow(
      expect.objectContaining({ code: "invalid_table" }),
    )
  expect(h.core.read()).toEqual(initial)
  expect(h.dispatches()).toBe(0)
})
test("row insertion/removal targets the requested occurrence when a Node object is shared", () => {
  const f = tableFixture(),
    shared = f.row(f.cell(f.p("A"))),
    middle = f.row(f.cell(f.p("B")))
  const remove = setup(f, f.table(shared, middle, shared)),
    selected = remove.view().content![2]!.$ref
  remove.run({ target: selected, operation: "remove" })
  expect(remove.matrix()).toEqual([["A"], ["B"]])
  const insert = setup(f, f.table(shared, middle, shared))
  insert.run({
    target: insert.view().content![2]!.$ref,
    operation: "insertRowBefore",
    args: { contentArgs: [{ text: "New" }] },
  })
  expect(insert.matrix()).toEqual([["A"], ["B"], ["New"], ["A"]])
})
test("insertion inputs are exact per-cell arrays and header roles are explicit", () => {
  const h = setup(),
    view = h.view(),
    row = view.content![0]!,
    cell = row.content![0]!,
    initial = h.core.read()
  for (const args of [
    { cellArgs: [] },
    { contentArgs: [{}] },
    { cellTypes: [h.f.b.cell] },
    { cellTypes: [h.f.b.row, h.f.b.cell] },
  ]) {
    expect(() => h.run({ target: row.$ref, operation: "insertRowAfter", args })).toThrow(
      expect.objectContaining({ code: "invalid_arguments" }),
    )
    expect(() => h.run({ target: cell.$ref, operation: "insertColumnAfter", args })).toThrow(
      expect.objectContaining({ code: "invalid_arguments" }),
    )
  }
  expect(h.core.read()).toEqual(initial)
  h.run({
    target: row.$ref,
    operation: "insertRowBefore",
    args: { cellTypes: [h.f.b.header!, h.f.b.header!] },
  })
  expect(h.current().firstChild!.firstChild!.type.name).toBe(h.f.b.header)
  h.run({
    target: h.view().content![0]!.content![0]!.$ref,
    operation: "insertColumnAfter",
    args: { cellTypes: [h.f.b.header!, h.f.b.cell, h.f.b.cell] },
  })
  expect(h.current().firstChild!.child(1).type.name).toBe(h.f.b.header)
  expect(h.current().child(1).child(1).type.name).toBe(h.f.b.cell)
})
test("disabled creators block new structure without rerunning surviving row creators", () => {
  const f = tableFixture()
  for (const name of [f.b.row, f.b.cell, f.b.content]) {
    const tools = f.nodeTools.map((tool) =>
      tool.type === name ? defineNodeTool({ type: name, extends: tool, create: false }) : tool,
    )
    const h = setup(f, undefined, tools),
      row = h.view().content![0]!,
      cell = row.content![0]!,
      initial = h.core.read()
    expect(() => h.run({ target: row.$ref, operation: "insertRowAfter" })).toThrow(
      expect.objectContaining({ code: "creation_not_available" }),
    )
    expect(h.core.read()).toEqual(initial)
    if (name === f.b.row) {
      h.run({ target: cell.$ref, operation: "insertColumnBefore" })
      expect(h.current().firstChild!.childCount).toBe(3)
    } else
      expect(() => h.run({ target: cell.$ref, operation: "insertColumnBefore" })).toThrow(
        expect.objectContaining({ code: "creation_not_available" }),
      )
  }
})
test("custom creators receive distinct inputs, explicit nulls, and actual parent attributes", () => {
  const f = tableFixture(),
    seen: string[] = []
  const tools = f.nodeTools.map((tool) => {
    if (!tool.create || ![f.b.row, f.b.cell, f.b.content].includes(tool.type!)) return tool
    const base = tool.create,
      name = tool.type!
    return defineNodeTool({
      type: name,
      extends: tool,
      create: defineNodeCreation({
        input: z.union([z.null(), z.strictObject({ label: z.string() })]),
        execute(context, args) {
          seen.push(`${name}:${context.parent.attrs.note ?? "table"}`)
          const label = args === null ? "null" : args.label
          return base.execute(
            context,
            name === f.b.content
              ? { attrs: { note: label }, text: label }
              : { attrs: { note: label } },
          )
        },
      }),
    })
  })
  const h = setup(f, undefined, tools),
    row = h.view().content![0]!
  h.run({
    target: row.$ref,
    operation: "insertRowAfter",
    args: {
      args: { label: "new row" },
      cellArgs: [null, { label: "cell B" }],
      contentArgs: [{ label: "X" }, { label: "Y" }],
    },
  })
  expect(seen).toEqual([
    `${f.b.row}:table`,
    `${f.b.cell}:new row`,
    `${f.b.content}:null`,
    `${f.b.cell}:new row`,
    `${f.b.content}:cell B`,
  ])
  expect(h.current().child(1).attrs.note).toBe("new row")
  seen.length = 0
  h.run({
    target: h.view().content![0]!.content![0]!.$ref,
    operation: "insertColumnBefore",
    args: {
      cellArgs: [null, { label: "middle" }, { label: "bottom" }],
      contentArgs: [null, { label: "M" }, { label: "N" }],
    },
  })
  expect(seen.filter((value) => value.startsWith(`${f.b.row}:`))).toEqual([])
  expect(seen).toContain(`${f.b.cell}:new row`)
  expect(h.matrix()).toEqual([
    ["null", "A", "B"],
    ["M", "X", "Y"],
    ["N", "C", "D"],
  ])
})
test("insertion bounds reject oversized tables before invoking creators", () => {
  const f = tableFixture(),
    one = f.row(f.cell(f.p("X")))
  const cases: [Node, "row" | "column"][] = [
    [f.table(...Array.from({ length: tableLimits.rows }, () => one)), "row"],
    [f.table(f.row(...Array.from({ length: tableLimits.columns }, () => f.cell()))), "column"],
    [
      f.table(
        ...Array.from({ length: 100 }, () => f.row(...Array.from({ length: 100 }, () => f.cell()))),
      ),
      "row",
    ],
    [
      f.table(
        ...Array.from({ length: 100 }, () => f.row(...Array.from({ length: 100 }, () => f.cell()))),
      ),
      "column",
    ],
  ]
  let creations = 0
  const tools = f.nodeTools.map((tool) =>
    !tool.create
      ? tool
      : defineNodeTool({
          type: tool.type!,
          extends: tool,
          create: defineNodeCreation({
            input: z.unknown(),
            execute() {
              creations++
              throw Error("Unexpected creation")
            },
          }),
        }),
  )
  for (const [table, kind] of cases) {
    const h = setup(f, table, tools),
      row = h.view().content![0]!
    expect(() =>
      h.run({
        target: kind === "row" ? row.$ref : row.content![0]!.$ref,
        operation: kind === "row" ? "insertRowAfter" : "insertColumnAfter",
      }),
    ).toThrow(expect.objectContaining({ code: "invalid_table" }))
    expect(h.dispatches()).toBe(0)
  }
  expect(creations).toBe(0)
})
test("header-only row schemas require explicit header insertion and preserve layout constraints", () => {
  const f = tableFixture(),
    spec = f.schema.spec.nodes.get(f.b.row)!
  const schema = new Schema({
    nodes: f.schema.spec.nodes.update(f.b.row, { ...spec, content: `${f.b.header}+` }).toObject(),
    marks: f.schema.spec.marks.toObject(),
  })
  const cell = () => schema.node(f.b.header!, null, schema.node(f.b.content))
  let state = EditorState.create({
    doc: schema.node(
      schema.topNodeType,
      null,
      schema.node(f.b.table, null, schema.node(f.b.row, null, [cell(), cell()])),
    ),
  })
  let dispatches = 0
  const core = createCore({
    getState: () => state,
    nodeTools: f.nodeTools,
    dispatchTransaction(tr) {
      dispatches++
      state = state.apply(tr)
    },
  })
  expect(() => core.dispatchOperation({ target: "@n2", operation: "insertRowBefore" })).toThrow()
  core.dispatchOperation({
    target: "@n2",
    operation: "insertRowBefore",
    args: { cellTypes: [f.b.header, f.b.header] },
  })
  const cellRef = core.read().document.content![0]!.content![0]!.content![0]!.$ref
  expect(() =>
    core.dispatchOperation({ target: cellRef, operation: "insertColumnAfter" }),
  ).toThrow()
  core.dispatchOperation({
    target: cellRef,
    operation: "insertColumnAfter",
    args: { cellTypes: [f.b.header, f.b.header] },
  })
  expect(state.doc.firstChild!.childCount).toBe(2)
  expect(state.doc.firstChild!.firstChild!.childCount).toBe(3)
  expect(dispatches).toBe(2)
})
test("structural operations support CommonJS hosts and custom document roots", () => {
  const f = tableFixture(true),
    require = createRequire(import.meta.url),
    { Schema: HostSchema } = require("prosemirror-model"),
    { EditorState: HostState } = require("prosemirror-state")
  const schema = new HostSchema({
    topNode: "article",
    nodes: f.schema.spec.nodes.toObject(),
    marks: f.schema.spec.marks.toObject(),
  })
  let state = HostState.create({
    doc: schema.nodeFromJSON(f.doc(f.table(f.row(f.cell(f.p("A")), f.cell(f.p("B"))))).toJSON()),
  })
  const core = createCore({
    getState: () => state,
    nodeTools: f.nodeTools,
    dispatchTransaction(tr) {
      state = state.apply(tr)
    },
  })
  core.dispatchOperations([
    { target: "@n2", operation: "insertRowAfter" },
    { target: "@n3", operation: "insertColumnBefore" },
    { target: "@n3", operation: "deleteColumn" },
  ])
  expect(state.doc.firstChild!.childCount).toBe(2)
  expect(state.doc.firstChild!.firstChild!.childCount).toBe(2)
  expect(state.doc.firstChild!.firstChild!.firstChild!.textContent).toBe("")
})

test("new rows preserve column widths without copying ordinary cell identities/attributes", () => {
  const f = tableFixture()
  const cell = (width: number, text: string) =>
    f.schema.node(f.b.cell, { colwidth: [width], note: "source only" }, f.p(text))
  const h = setup(
    f,
    f.table(f.row(cell(20, "A"), cell(30, "B")), f.row(cell(20, "C"), cell(30, "D"))),
  )
  const row = h.view().content![0]!
  h.run({ target: row.$ref, operation: "insertRowAfter" })
  const inserted = h.current().child(1)
  expect(inserted.child(0).attrs).toMatchObject({ colwidth: [20], note: null })
  expect(inserted.child(1).attrs).toMatchObject({ colwidth: [30], note: null })
  h.run({
    target: h.view().content![0]!.content![0]!.$ref,
    operation: "insertColumnBefore",
    args: { args: { attrs: { colwidth: [99] } } },
  })
  for (let index = 0; index < h.current().childCount; index++)
    expect(h.current().child(index).firstChild!.attrs.colwidth).toEqual([99])
  expect(h.current().firstChild!.child(1).attrs.colwidth).toEqual([20])
  expect(h.current().firstChild!.child(2).attrs.colwidth).toEqual([30])
})

test("row and column edits also work when the table is the document root", () => {
  const f = tableFixture(),
    schema = new Schema({
      topNode: f.b.table,
      nodes: f.schema.spec.nodes.toObject(),
      marks: f.schema.spec.marks.toObject(),
    })
  const original = f.table(f.row(f.cell(f.p("A")), f.cell(f.p("B"))))
  let state = EditorState.create({ doc: schema.nodeFromJSON(original.toJSON()) })
  const core = createCore({
    getState: () => state,
    nodeTools: f.nodeTools,
    dispatchTransaction(tr) {
      state = state.apply(tr)
    },
  })
  core.dispatchOperations([
    { target: "@n1", operation: "insertRowAfter" },
    { target: "@n2", operation: "insertColumnBefore" },
    { target: "@n2", operation: "deleteColumn" },
  ])
  expect(state.doc.type.name).toBe(f.b.table)
  expect(state.doc.childCount).toBe(2)
  expect(state.doc.firstChild!.childCount).toBe(2)
  expect(state.doc.firstChild!.lastChild!.textContent).toBe("B")
})
