import type { Node } from "prosemirror-model"
import { Fragment } from "prosemirror-model"
import { TableMap } from "prosemirror-tables"

export interface CellEntry {
  node: Node
  left: number
  right: number
  top: number
  bottom: number
  position: number
}
export function cellEntries(table: Node): CellEntry[] {
  const map = TableMap.get(table)
  return [...new Set(map.map)].map((position) => ({
    node: table.nodeAt(position)!,
    position,
    ...map.findCell(position),
  }))
}
export function layoutRows(
  rows: readonly Node[],
  entries: readonly CellEntry[],
  replacements: Map<Node, Node>,
) {
  return rows.map((row, index) => {
    const cells = entries
      .filter((cell) => cell.top === index)
      .sort((a, b) => a.left - b.left)
      .map((cell) => cell.node)
    const next = row.copy(Fragment.fromArray(cells))
    replacements.set(row, next)
    return next
  })
}
export function reshape(
  entry: CellEntry,
  replacements: Map<Node, Node>,
  widths?: readonly number[] | null,
) {
  const old = entry.node
  const node = old.type.create(
    {
      ...old.attrs,
      colspan: entry.right - entry.left,
      rowspan: entry.bottom - entry.top,
      ...(widths === undefined ? {} : { colwidth: widths }),
    },
    old.content,
    old.marks,
  )
  replacements.set(old, node)
  entry.node = node
}

export function cellPaths(
  tablePath: readonly number[],
  entries: readonly CellEntry[],
  selected: readonly CellEntry[],
): number[][] {
  const wanted = new Set(selected)
  const paths: number[][] = []
  const ordered = [...entries].sort((a, b) => a.top - b.top || a.left - b.left)
  let row = -1
  let index = 0
  for (const cell of ordered) {
    if (cell.top !== row) {
      row = cell.top
      index = 0
    }
    if (wanted.has(cell)) paths.push([...tablePath, row, index])
    index++
  }
  return paths
}
