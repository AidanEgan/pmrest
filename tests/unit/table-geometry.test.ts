import { test, expect } from "vitest"
import { Schema } from "prosemirror-model"
import { tableNodes } from "prosemirror-tables"
import { validateTable } from "../../packages/tools-basic/src/table-geometry.js"

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { group: "block", content: "text*" },
    text: {},
    ...tableNodes({ tableGroup: "block", cellContent: "paragraph+", cellAttributes: {} }),
  },
})
const bindings = {
  table: "table",
  row: "table_row",
  cell: "table_cell",
  header: "table_header",
  content: "paragraph",
}
const cell = () => schema.node("table_cell", null, schema.node("paragraph"))
const row = (count: number) => schema.node("table_row", null, Array.from({ length: count }, cell))
test("unit table geometry is validated before allocating logical slots", () => {
  expect(validateTable(schema.node("table", null, [row(2), row(2)]), bindings).width).toBe(2)
  for (const table of [
    schema.node("table", null, [row(2), row(1)]),
    schema.node("table", null, [row(0)]),
    schema.node("table", null, [
      schema.node(
        "table_row",
        null,
        schema.node("table_cell", { colspan: 100000000 }, schema.node("paragraph")),
      ),
    ]),
  ])
    expect(() => validateTable(table, bindings)).toThrow(
      expect.objectContaining({ code: "invalid_table" }),
    )
})

test("geometry rejects invalid spans/widths and bounded dimensions before TableMap", async () => {
  const { TableMap } = await import("prosemirror-tables")
  const { vi } = await import("vitest")
  const lookup = vi.spyOn(TableMap, "get")
  try {
    for (const attrs of [
      { colspan: 0 },
      { colspan: 1.5 },
      { rowspan: -1 },
      { rowspan: 2 },
      { colwidth: [] },
      { colwidth: [1, 2] },
      { colwidth: [Infinity] },
      { colwidth: [NaN] },
      { colwidth: [-1] },
    ]) {
      const invalid = schema.node(
        "table",
        null,
        schema.node(
          "table_row",
          null,
          schema.nodes.table_cell!.create(attrs, schema.node("paragraph")),
        ),
      )
      expect(() => validateTable(invalid, bindings)).toThrow()
    }
    for (const table of [
      schema.node(
        "table",
        null,
        Array.from({ length: 1001 }, () => row(1)),
      ),
      schema.node("table", null, row(1001)),
      schema.node(
        "table",
        null,
        Array.from({ length: 101 }, () => row(100)),
      ),
    ])
      expect(() => validateTable(table, bindings)).toThrow()
    expect(lookup).not.toHaveBeenCalled()
  } finally {
    lookup.mockRestore()
  }
})

test("validates merged geometry including rows fully covered by earlier spans", () => {
  const merged = schema.node("table_cell", { colspan: 2, rowspan: 2 }, schema.node("paragraph"))
  const table = schema.node("table", null, [schema.node("table_row", null, merged), row(0)])
  const map = validateTable(table, bindings)
  expect([map.width, map.height]).toEqual([2, 2])
  expect(new Set(map.map).size).toBe(1)
  const collision = schema.node("table", null, [schema.node("table_row", null, merged), row(1)])
  expect(() => validateTable(collision, bindings)).toThrow(
    expect.objectContaining({ code: "invalid_table" }),
  )
})
