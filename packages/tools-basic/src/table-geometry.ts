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
  if (cell.attrs.colspan !== 1 || cell.attrs.rowspan !== 1)
    invalid("This milestone supports unit cells only")
  const widths: unknown = cell.attrs.colwidth
  if (
    widths !== null &&
    (!Array.isArray(widths) ||
      widths.length !== 1 ||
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
    !row.childCount ||
    row.childCount > tableLimits.columns
  )
    invalid("Expected a bounded nonempty row")
  row.forEach((cell) => {
    validateCell(cell, b)
  })
  check(row)
  return row.childCount
}
/** Bound dimensions and reject spans before TableMap allocates its logical grid. */
export function validateTable(table: Node, b: TableBindings): TableMap {
  if (table.type.name !== b.table || table.type.spec.tableRole !== "table")
    invalid("Expected the bound table role")
  if (!table.childCount || table.childCount > tableLimits.rows) invalid("Invalid table row count")
  let width: number | undefined
  table.forEach((row) => {
    const columns = validateRow(row, b)
    if (width !== undefined && columns !== width) invalid("Table rows must have equal widths")
    width = columns
    if (columns * table.childCount > tableLimits.slots) invalid("Table slot limit exceeded")
  })
  check(table)
  const map = TableMap.get(table)
  if (map.problems?.length) invalid("Invalid table geometry")
  return map
}
