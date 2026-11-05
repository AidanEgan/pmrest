import type { Node } from "prosemirror-model"
import { TableMap } from "prosemirror-tables"
import { ToolError } from "@pmrest/core"

export interface TableBindings {
  readonly table: string
  readonly row: string
  readonly cell: string
  readonly header?: string
  readonly content: string
}
export const tableLimits = Object.freeze({ rows: 1000, columns: 1000, slots: 10000 })
function invalid(message: string): never {
  throw new ToolError("invalid_table", message)
}

function check(node: Node) {
  try {
    node.check()
  } catch (cause) {
    throw new ToolError("invalid_table", "Invalid table content or attributes", { cause })
  }
}

export function validateCell(cell: Node, b: TableBindings): void {
  const header = cell.type.name === b.header
  if (
    (!header && cell.type.name !== b.cell) ||
    cell.type.spec.tableRole !== (header ? "header_cell" : "cell")
  )
    invalid("Unexpected cell role")
  if (
    !Number.isInteger(cell.attrs.colspan) ||
    cell.attrs.colspan < 1 ||
    cell.attrs.colspan > tableLimits.columns ||
    !Number.isInteger(cell.attrs.rowspan) ||
    cell.attrs.rowspan < 1 ||
    cell.attrs.rowspan > tableLimits.rows
  )
    invalid("Invalid cell spans")
  const widths: unknown = cell.attrs.colwidth
  if (
    widths !== null &&
    (!Array.isArray(widths) ||
      widths.length !== cell.attrs.colspan ||
      widths.some((value) => typeof value !== "number" || !Number.isFinite(value) || value < 0))
  )
    invalid("Invalid cell width vector")
  if (!cell.childCount) invalid("Cells require nonempty block content")
  cell.forEach((block) => {
    if (!block.isBlock || block.type.spec.tableRole) invalid("Cells require ordinary block content")
    block.descendants((node) => {
      if (node.type.spec.tableRole) invalid("Nested tables are unsupported")
    })
  })
  check(cell)
}
export function validateRow(row: Node, b: TableBindings): number {
  if (
    row.type.name !== b.row ||
    row.type.spec.tableRole !== "row" ||
    row.childCount > tableLimits.columns
  )
    invalid("Expected a bounded nonempty row")
  row.forEach((cell) => {
    validateCell(cell, b)
  })
  check(row)
  return row.childCount
}
/** Bound logical dimensions before TableMap allocates its grid. */
export function validateTable(table: Node, b: TableBindings): TableMap {
  if (table.type.name !== b.table || table.type.spec.tableRole !== "table")
    invalid("Expected the bound table role")
  if (!table.childCount || table.childCount > tableLimits.rows) invalid("Invalid table row count")
  // Active spans contribute to row width even when a row has no own cells.
  const ending = new Array<number>(table.childCount + 1).fill(0)
  let active = 0
  let width: number | undefined
  table.forEach((row, _offset, index) => {
    validateRow(row, b)
    active -= ending[index]!
    let columns = active
    row.forEach((cell) => {
      columns += cell.attrs.colspan
      if (index + cell.attrs.rowspan > table.childCount) invalid("Rowspan exceeds table height")
      if (cell.attrs.rowspan > 1) {
        active += cell.attrs.colspan
        ending[index + cell.attrs.rowspan]! += cell.attrs.colspan
      }
    })
    if (!columns || columns > tableLimits.columns) invalid("Invalid logical row width")
    if (width !== undefined && columns !== width) invalid("Table rows must have equal widths")
    width = columns
    if (columns * table.childCount > tableLimits.slots) invalid("Table slot limit exceeded")
  })
  check(table)
  const map = TableMap.get(table)
  if (map.problems?.length) invalid("Invalid table geometry")
  return map
}
