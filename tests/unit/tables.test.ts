import { createCore, defineNodeTool, defineNodeCreation, ToolError } from "@pmrest/core"
import type { NodeToolDefinition, OperationCall } from "@pmrest/core"
import { EditorState } from "prosemirror-state"
import { expect, test, onTestFinished } from "vitest"
import { startServer } from "@pmrest/server-vanilla"
import { closeServer } from "../helpers/harness.js"
import type { LabeledNode } from "@pmrest/core/protocol"
import type { Node } from "prosemirror-model"
import { Schema } from "prosemirror-model"
import { createRequire } from "node:module"
import * as z from "zod"
import { tableFixture } from "../fixtures/tables.js"
import {
  createTableTool,
  createTableCellTool,
  createTableHeaderTool,
  validateTable,
  tableLimits,
} from "@pmrest/tools-basic/tables"

function setup(
  f = tableFixture(),
  document: Node = f.doc(f.p("Before")),
  tools: readonly NodeToolDefinition[] = f.nodeTools,
) {
  let state = EditorState.create({ doc: document }),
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
  const run = (call: OperationCall) => core.dispatchOperation(call)
  function refs(type: string) {
    const result: string[] = []
    function visit(node: LabeledNode) {
      if (node.type === type) result.push(node.$ref)
      for (const child of node.content ?? []) visit(child)
    }
    visit(core.read().document)
    return result
  }
  return { f, core, run, refs, state: () => state, dispatches: () => dispatches }
}
for (const renamed of [false, true]) {
  test(`table creation, clear and header conversion preserve contents and geometry (renamed=${renamed})`, () => {
    const f = tableFixture(renamed),
      h = setup(f)
    h.run({
      operation: "appendChild",
      args: {
        type: f.b.table,
        rows: 2,
        columns: 2,
        headerRow: true,
        contentArgs: [
          [{ text: "A" }, { text: "B" }],
          [{ text: "C" }, { text: "D" }],
        ],
      },
    })
    const table = h.state().doc.lastChild!
    expect(table.toJSON()).toEqual(
      f
        .table(
          f.row(
            f.schema.node(f.b.header!, null, f.p("A")),
            f.schema.node(f.b.header!, null, f.p("B")),
          ),
          f.row(f.cell(f.p("C")), f.cell(f.p("D"))),
        )
        .toJSON(),
    )
    expect(validateTable(table, f.b).width).toBe(2)
    const cell = h.refs(f.b.cell)[0]!,
      paragraph = h.refs(f.b.content)[3]!
    h.core.dispatchOperations([
      { target: cell, operation: "setHeader", args: { enabled: true } },
      { target: paragraph, operation: "insertText", args: { edge: "end", text: "!" } },
    ])
    expect(h.state().doc.lastChild!.child(1).firstChild!.textContent).toBe("C!")
    const converted = h.refs(f.b.header!)[2]!
    h.run({ target: converted, operation: "clear" })
    expect(h.state().doc.lastChild!.child(1).firstChild!.firstChild!.type.name).toBe(f.b.content)
    expect(h.state().doc.lastChild!.child(1).firstChild!.textContent).toBe("")
    h.run({ target: h.refs(f.b.header!)[2]!, operation: "setHeader", args: { enabled: false } })
    expect(h.refs(f.b.cell)).toHaveLength(2)
  })
}
test("discovery exposes dimensions/lifecycles and suppresses structural bypasses", () => {
  const h = setup(),
    b = h.f.b
  h.run({ operation: "appendChild", args: { type: b.table, rows: 1, columns: 1 } })
  const cell = h.core.readOperations(h.refs(b.cell)[0]!),
    row = h.core.readOperations(h.refs(b.row)[0]!)
  expect(cell.tool.operations.map((op) => op.name).sort()).toEqual([
    "clear",
    "deleteColumn",
    "insertColumnAfter",
    "insertColumnBefore",
    "setAttrs",
    "setHeader",
    "splitCell",
  ])
  expect(row.tool.operations.map((op) => op.name)).toEqual([
    "setAttrs",
    "remove",
    "insertRowBefore",
    "insertRowAfter",
  ])
  const creator = h.core.readNodeType(b.table).tool.create
  expect(creator?.inputSchema).toMatchObject({
    required: ["rows", "columns"],
    properties: { rows: { maximum: tableLimits.rows }, columns: { maximum: tableLimits.columns } },
  })
  for (const name of [
    "prependChild",
    "appendChild",
    "insertBefore",
    "insertAfter",
    "wrap",
    "lift",
    "convertTo",
    "remove",
  ])
    expect(() => h.run({ target: h.refs(b.cell)[0]!, operation: name })).toThrow()
})
test("geometry patches and invalid runtime attributes fail with no dispatch", () => {
  const f = tableFixture(),
    h = setup(f, f.doc(f.table(f.row(f.cell(f.p("Text"))))))
  const cell = h.refs(f.b.cell)[0]!,
    initial = h.core.read()
  for (const attrs of [
    { colspan: 2 },
    { rowspan: 2 },
    { colwidth: [10] },
    { unknown: true },
    { note: 42 },
  ])
    expect(() => h.run({ target: cell, operation: "setAttrs", args: attrs })).toThrow()
  expect(h.dispatches()).toBe(0)
  expect(h.core.read()).toEqual(initial)
  h.run({
    target: cell,
    operation: "setAttrs",
    args: JSON.parse('{"note":{"__proto__":{"kept":true},"nested":[null,true]}}'),
  })
  expect(h.state().doc.firstChild!.firstChild!.firstChild!.attrs.note).toEqual(
    JSON.parse('{"__proto__":{"kept":true},"nested":[null,true]}'),
  )
})
test("malformed, spanning, nested, and oversized tables remain readable but reject supplied edits", () => {
  const f = tableFixture()
  const malformed = [
    f.table(f.row(f.cell()), f.row(f.cell(), f.cell())),
    f.table(f.row()),
    f.table(f.row(f.schema.node(f.b.cell, { rowspan: 2 }, f.p()))),
    f.table(f.row(f.schema.node(f.b.cell, { colspan: 100000000 }, f.p()))),
    f.table(f.row(f.schema.node(f.b.cell, { colwidth: [-1] }, f.p()))),
    f.table(f.row(f.cell(f.table(f.row(f.cell()))))),
  ]
  for (const table of malformed) {
    const h = setup(f, f.doc(f.p(), table)),
      initial = h.core.read()
    expect(() =>
      h.run({
        target: h.refs(f.b.cell)[0] ?? h.refs(f.b.table)[0]!,
        operation: "setAttrs",
        args: { note: "x" },
      }),
    ).toThrow()
    expect(h.core.read()).toEqual(initial)
    expect(h.dispatches()).toBe(0)
    h.run({ target: h.refs(f.b.table)[0]!, operation: "remove" })
  }
})
test("table removal is exact and does not invent filler for a required parent", () => {
  const f = tableFixture(),
    h = setup(f, f.doc(f.table(f.row(f.cell()))))
  expect(() => h.run({ target: "@n1", operation: "remove" })).toThrow()
  const other = setup(f, f.doc(f.p(), f.table(f.row(f.cell()))))
  other.run({ target: other.refs(f.b.table)[0]!, operation: "remove" })
  expect(other.state().doc.toJSON()).toEqual(f.doc(f.p()).toJSON())
})
test("dimension/input bounds are checked before constructing generated nodes", () => {
  const h = setup(),
    b = h.f.b
  for (const args of [
    { rows: 0, columns: 1 },
    { rows: 1001, columns: 1 },
    { rows: 1, columns: 1001 },
    { rows: 101, columns: 100 },
    { rows: 1, columns: 2, rowArgs: [] },
    { rows: 1, columns: 2, cellArgs: [[{}]] },
    { rows: 1, columns: 2, contentArgs: [[{}, {}], []] },
  ])
    expect(() => h.run({ operation: "appendChild", args: { type: b.table, ...args } })).toThrow()
  expect(h.dispatches()).toBe(0)
})
test("disabled row/cell/content creators and custom validators govern generated structure and clear", () => {
  const f = tableFixture()
  for (const name of [f.b.row, f.b.cell, f.b.content]) {
    const h = setup(
      f,
      undefined,
      f.nodeTools.map((tool) =>
        tool.type === name ? defineNodeTool({ type: name, extends: tool, create: false }) : tool,
      ),
    )
    expect(() =>
      h.run({ operation: "appendChild", args: { type: f.b.table, rows: 1, columns: 1 } }),
    ).toThrow(expect.objectContaining({ code: "creation_not_available" }))
  }
  const disabled = setup(f, f.doc(f.table(f.row(f.cell(f.p("Keep")))))),
    base = f.nodeTools.find((tool) => tool.type === f.b.content)!
  const blocked = setup(
    f,
    disabled.state().doc,
    f.nodeTools.map((tool) =>
      tool === base ? defineNodeTool({ type: f.b.content, extends: tool, create: false }) : tool,
    ),
  )
  expect(() => blocked.run({ target: "@n3", operation: "clear" })).toThrow(
    expect.objectContaining({ code: "creation_not_available" }),
  )
  expect(blocked.state().doc.textContent).toBe("Keep")
  const required = defineNodeTool({
    type: f.b.content,
    extends: base,
    create: defineNodeCreation({
      input: z.strictObject({ label: z.string() }),
      execute({ type }, { label }) {
        if (label !== "allowed") throw new ToolError("blocked", "Denied")
        return type.create()
      },
    }),
  })
  const h = setup(
    f,
    undefined,
    f.nodeTools.map((tool) => (tool === base ? required : tool)),
  )
  expect(() =>
    h.run({ operation: "appendChild", args: { type: f.b.table, rows: 1, columns: 1 } }),
  ).toThrow()
  h.run({
    operation: "appendChild",
    args: { type: f.b.table, rows: 1, columns: 1, contentArgs: [[{ label: "allowed" }]] },
  })
  expect(h.state().doc.lastChild!.firstChild!.firstChild!.childCount).toBe(1)
})
test("generated creators see their actual parent's attributes and distinct role inputs", () => {
  const f = tableFixture(),
    seen: string[] = []
  const tools = f.nodeTools.map((tool) => {
    if (![f.b.row, f.b.cell, f.b.content].includes(tool.type ?? "") || !tool.create) return tool
    const create = tool.create,
      name = tool.type!
    return defineNodeTool({
      type: name,
      extends: tool,
      create: defineNodeCreation({
        input: z.strictObject({ label: z.string() }),
        execute(context, { label }) {
          seen.push(`${name}:${context.parent.attrs.note}`)
          return create.execute(context, { attrs: { note: label } })
        },
      }),
    })
  })
  const h = setup(f, undefined, tools)
  h.run({
    operation: "appendChild",
    args: {
      type: f.b.table,
      rows: 1,
      columns: 2,
      rowArgs: [{ label: "row" }],
      cellArgs: [[{ label: "cell A" }, { label: "cell B" }]],
      contentArgs: [[{ label: "block A" }, { label: "block B" }]],
    },
  })
  expect(seen).toEqual([
    `${f.b.row}:undefined`,
    `${f.b.cell}:row`,
    `${f.b.content}:cell A`,
    `${f.b.cell}:row`,
    `${f.b.content}:cell B`,
  ])
  const row = h.state().doc.lastChild!.firstChild!
  expect(row.child(0).attrs.note).toBe("cell A")
  expect(row.child(1).firstChild!.attrs.note).toBe("block B")
})
test("header conversion preserves marked atoms, compatible attrs, geometry, and descendant refs", () => {
  const f = tableFixture(),
    atom = f.schema.node("atom", null, undefined, [f.schema.marks.strong!.create()])
  const paragraph = f.schema.node(f.b.content, null, [f.schema.text("A"), atom]),
    cell = f.schema.node(f.b.cell, { note: "kept", colwidth: [20] }, paragraph)
  const h = setup(f, f.doc(f.table(f.row(cell)))),
    view = h.core.read(),
    mark =
      view.document.content![0]!.content![0]!.content![0]!.content![0]!.content![1]!.marks![0]!.$ref
  h.core.dispatchOperations([
    { target: "@n3", operation: "setHeader", args: { enabled: true } },
    { target: mark, operation: "remove" },
  ])
  expect(h.state().doc.firstChild!.firstChild!.firstChild!.attrs).toMatchObject({
    note: "kept",
    colwidth: [20],
  })
  expect(h.state().doc.firstChild!.firstChild!.firstChild!.firstChild!.lastChild!.marks).toEqual([])
  const before = h.core.read()
  expect(() =>
    h.core.dispatchOperations([
      { target: "@n3", operation: "setHeader", args: { enabled: false } },
      { target: "@n3", operation: "clear" },
    ]),
  ).toThrow()
  expect(h.core.read()).toEqual(before)
})
test("clear and creation roll back on a later failed batch call", () => {
  const f = tableFixture(),
    h = setup(f, f.doc(f.table(f.row(f.cell(f.p("Keep")))))),
    initial = h.core.read()
  expect(() =>
    h.core.dispatchOperations([
      { target: "@n3", operation: "clear" },
      { target: "@n3", operation: "remove" },
    ]),
  ).toThrow()
  expect(h.core.read()).toEqual(initial)
  expect(h.dispatches()).toBe(0)
  const empty = setup(f),
    before = empty.core.read()
  expect(() =>
    empty.core.dispatchOperations([
      { operation: "appendChild", args: { type: f.b.table, rows: 1, columns: 1 } },
      { target: "@d1", operation: "missing" },
    ]),
  ).toThrow()
  expect(empty.core.read()).toEqual(before)
  expect(empty.dispatches()).toBe(0)
})
test("restrictive cell content is honored and header creators cannot change geometry", () => {
  const f = tableFixture(false, true),
    h = setup(f, f.doc(f.table(f.row(f.cell()))))
  expect(() =>
    h.run({ target: "@n4", operation: "insertAfter", args: { type: "heading", text: "No" } }),
  ).toThrow()
  const base = createTableHeaderTool(f.b)
  if (!base.create) throw Error("Missing header creator")
  const create = base.create
  const custom = defineNodeTool({
    type: f.b.header!,
    extends: base,
    create: defineNodeCreation({
      input: create.input,
      execute(context, args) {
        return create.execute(context, {
          ...z.object({ attrs: z.record(z.string(), z.unknown()).optional() }).parse(args),
          attrs: { colwidth: [999] },
        })
      },
    }),
  })
  const blocked = setup(
    f,
    h.state().doc,
    f.nodeTools.map((tool) => (tool.type === f.b.header ? custom : tool)),
  )
  expect(() =>
    blocked.run({ target: "@n3", operation: "setHeader", args: { enabled: true } }),
  ).toThrow(expect.objectContaining({ code: "invalid_table" }))
})
test("header capability is optional and missing/disabled destination creators fail", () => {
  const f = tableFixture(),
    h = setup(f, f.doc(f.table(f.row(f.cell())))),
    without = f.nodeTools.filter((tool) => tool.type !== f.b.header)
  const noHeader = setup(f, h.state().doc, without)
  expect(() =>
    noHeader.run({ target: "@n3", operation: "setHeader", args: { enabled: true } }),
  ).toThrow(expect.objectContaining({ code: "unregistered_type" }))
  const { header: _, ...b } = f.b
  const tools = f.nodeTools
    .filter((tool) => tool.type !== f.b.header)
    .map((tool) =>
      tool.type === f.b.table
        ? createTableTool(b)
        : tool.type === f.b.cell
          ? createTableCellTool(b)
          : tool,
    )
  const unbound = setup(f, h.state().doc, tools)
  expect(() =>
    unbound.run({ target: "@n3", operation: "setHeader", args: { enabled: true } }),
  ).toThrow()
})
test("incompatible roles and nested tables are rejected independently of node names", () => {
  const f = tableFixture(),
    spec = f.schema.spec.nodes.get(f.b.row)!,
    schema = new Schema({
      nodes: f.schema.spec.nodes.update(f.b.row, { ...spec, tableRole: "cell" }).toObject(),
      marks: f.schema.spec.marks.toObject(),
    })
  const state = EditorState.create({ doc: schema.nodeFromJSON(f.doc(f.p()).toJSON()) }),
    core = createCore({ getState: () => state, nodeTools: f.nodeTools })
  expect(() =>
    core.createOperationTransaction({
      operation: "appendChild",
      args: { type: f.b.table, rows: 1, columns: 1 },
    }),
  ).toThrow(expect.objectContaining({ code: "invalid_table_schema" }))
})
test("ESM tools work with CommonJS schema/state hosts", () => {
  const f = tableFixture(),
    require = createRequire(import.meta.url),
    { Schema: HostSchema } = require("prosemirror-model"),
    { EditorState: HostState } = require("prosemirror-state")
  const schema = new HostSchema({
    nodes: f.schema.spec.nodes.toObject(),
    marks: f.schema.spec.marks.toObject(),
  })
  let state = HostState.create({ doc: schema.nodeFromJSON(f.doc(f.p()).toJSON()) })
  const core = createCore({
    getState: () => state,
    nodeTools: f.nodeTools,
    dispatchTransaction(tr) {
      state = state.apply(tr)
    },
  })
  core.dispatchOperation({
    operation: "appendChild",
    args: { type: f.b.table, rows: 1, columns: 1 },
  })
  const table = core.read().document.content![1]!,
    cell = table.content![0]!.content![0]!
  core.dispatchOperation({ target: cell.$ref, operation: "setHeader", args: { enabled: true } })
  expect(state.doc.lastChild!.firstChild!.firstChild!.type.name).toBe(f.b.header)
})

test("table insertion inside an existing cell is rejected without affecting ordinary content edits", () => {
  const f = tableFixture()
  const document = f.doc(f.table(f.row(f.cell())))
  const h = setup(f, document),
    before = h.core.read()
  expect(() =>
    h.run({
      target: "@n4",
      operation: "insertAfter",
      args: { type: f.b.table, rows: 1, columns: 1 },
    }),
  ).toThrow(expect.objectContaining({ code: "not_applicable" }))
  expect(h.core.read()).toEqual(before)
  h.run({ target: "@n4", operation: "insertText", args: { edge: "start", text: "Allowed" } })
  expect(h.state().doc.textContent).toBe("Allowed")
})
test("clear removes old content references but preserves the cell across staged edits", () => {
  const f = tableFixture()
  const document = f.doc(f.table(f.row(f.cell(f.p("Old")))))
  const h = setup(f, document),
    before = h.core.read()
  expect(() =>
    h.core.dispatchOperations([
      { target: "@n3", operation: "clear" },
      { target: "@n4", operation: "insertText", args: { edge: "end", text: "Wrong" } },
    ]),
  ).toThrow()
  expect(h.core.read()).toEqual(before)
  h.core.dispatchOperations([
    { target: "@n3", operation: "clear" },
    { target: "@n3", operation: "setAttrs", args: { note: "same cell" } },
  ])
  expect(h.state().doc.firstChild!.firstChild!.firstChild!.attrs.note).toBe("same cell")
})

test("registered non-paragraph block content can be used for creation and clear", () => {
  const f = tableFixture(),
    b = { ...f.b, content: "heading" }
  const tools = f.nodeTools.map((tool) =>
    tool.type === b.table
      ? createTableTool(b)
      : tool.type === b.cell
        ? createTableCellTool(b)
        : tool.type === b.header
          ? createTableHeaderTool(b)
          : tool,
  )
  const h = setup(f, undefined, tools)
  h.run({
    operation: "appendChild",
    args: { type: b.table, rows: 1, columns: 1, contentArgs: [[{ text: "Heading" }]] },
  })
  expect(h.state().doc.lastChild!.firstChild!.firstChild!.firstChild!.type.name).toBe("heading")
  h.run({ target: h.refs(b.cell)[0]!, operation: "clear" })
  expect(h.state().doc.lastChild!.firstChild!.firstChild!.firstChild!.type.name).toBe("heading")
  expect(h.state().doc.lastChild!.textContent).toBe("")
})
test("runtime creation validators report invalid nodes and publish nothing", () => {
  const h = setup(),
    b = h.f.b
  expect(() =>
    h.run({
      operation: "appendChild",
      args: { type: b.table, rows: 1, columns: 1, cellArgs: [[{ attrs: { note: 42 } }]] },
    }),
  ).toThrow(expect.objectContaining({ code: "invalid_node_creation" }))
  expect(h.dispatches()).toBe(0)
})

test.each([false, true])(
  "header conversion rejected by row content reports a placement error (headerOnly=%s)",
  async (headerOnly) => {
    const f = tableFixture()
    const allowed = headerOnly ? f.b.header! : f.b.cell
    const spec = f.schema.spec.nodes.get(f.b.row)!
    const schema = new Schema({
      nodes: f.schema.spec.nodes.update(f.b.row, { ...spec, content: `${allowed}+` }).toObject(),
      marks: f.schema.spec.marks.toObject(),
    })
    let state = EditorState.create({
      doc: schema.node(
        schema.topNodeType,
        null,
        schema.node(
          f.b.table,
          null,
          schema.node(f.b.row, null, schema.node(allowed, null, schema.node(f.b.content))),
        ),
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
    const initial = core.read()
    const call = { target: "@n3", operation: "setHeader", args: { enabled: !headerOnly } }
    expect(() => core.dispatchOperation(call)).toThrow(
      expect.objectContaining({ code: "invalid_placement" }),
    )
    expect(core.read()).toEqual(initial)
    const server = await startServer({ core, host: "127.0.0.1", port: 0 })
    onTestFinished(() => closeServer(server))
    const address = server.address()
    if (!address || typeof address === "string") throw Error("Missing TCP address")
    const response = await fetch(`http://127.0.0.1:${address.port}/pmrest/execute`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        calls: [{ target: "@n3", operation: "setAttrs", args: { note: "discard" } }, call],
      }),
    })
    expect(response.status).toBe(422)
    expect(await response.json()).toMatchObject({
      error: "invalid_placement",
      callIndex: 1,
      target: "@n3",
      operation: "setHeader",
    })
    expect(dispatches).toBe(0)
    expect(core.read()).toEqual(initial)
  },
)

test("unit rows and columns can be inserted and deleted", () => {
  const f = tableFixture(),
    h = setup(f, f.doc(f.table(f.row(f.cell(f.p("A")), f.cell(f.p("B"))))))
  h.run({ target: "@n2", operation: "insertRowAfter" })
  expect(h.state().doc.firstChild!.childCount).toBe(2)
  h.run({ target: "@n3", operation: "insertColumnAfter" })
  expect(h.state().doc.firstChild!.firstChild!.childCount).toBe(3)
  h.run({ target: "@n3", operation: "deleteColumn" })
  expect(h.state().doc.firstChild!.firstChild!.childCount).toBe(2)
  h.run({ target: "@n2", operation: "remove" })
  expect(h.state().doc.firstChild!.childCount).toBe(1)
})

test.each([false, true])(
  "unit-cell construction rejects explicit and custom-creator spans (custom=%s)",
  (custom) => {
    const f = tableFixture()
    for (const type of [f.b.cell, f.b.header!]) {
      for (const span of ["colspan", "rowspan"]) {
        const tools = f.nodeTools.map((tool) => {
          if (!custom || tool.type !== type || !tool.create) return tool
          const base = tool.create
          return defineNodeTool({
            type,
            extends: tool,
            create: defineNodeCreation({
              input: z.strictObject({}),
              execute(context) {
                return base.execute(context, { attrs: { [span]: 2 } })
              },
            }),
          })
        })
        const args = custom ? {} : { attrs: { [span]: 2 } }
        const h = setup(f, undefined, tools)
        const initial = h.core.read()
        expect(() =>
          h.run({
            operation: "appendChild",
            args: {
              type: f.b.table,
              rows: 1,
              columns: 1,
              headerRow: type === f.b.header,
              cellArgs: [[args]],
            },
          }),
        ).toThrow(expect.objectContaining({ code: "invalid_table" }))
        expect(h.core.read()).toEqual(initial)
        expect(h.dispatches()).toBe(0)

        const editing = setup(f, f.doc(f.table(f.row(f.cell(f.p("Keep"))))), tools)
        const before = editing.core.read()
        for (const operation of [
          "insertColumnBefore",
          "insertColumnAfter",
          "insertRowBefore",
          "insertRowAfter",
        ]) {
          expect(() =>
            editing.core.dispatchOperations([
              { target: "@n2", operation: "setAttrs", args: { note: "discard" } },
              {
                target: operation.startsWith("insertColumn") ? "@n3" : "@n2",
                operation,
                args: { cellTypes: [type], cellArgs: [args] },
              },
            ]),
          ).toThrow(
            expect.objectContaining({
              index: 1,
              cause: expect.objectContaining({ code: "invalid_table" }),
            }),
          )
          expect(editing.core.read()).toEqual(before)
          expect(editing.dispatches()).toBe(0)
        }
      }
    }
  },
)
