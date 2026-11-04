import { Schema } from "prosemirror-model"
import type { Node } from "prosemirror-model"
import { tableNodes } from "prosemirror-tables"
import { builders } from "prosemirror-test-builder"
import {
  createDocumentTool,
  createParagraphTool,
  createTextTool,
  createHeadingTool,
} from "@pmrest/tools-basic/nodes"
import { createBoldTool } from "@pmrest/tools-basic/marks"
import {
  createTableTool,
  createTableRowTool,
  createTableCellTool,
  createTableHeaderTool,
} from "@pmrest/tools-basic/tables"
import type { TableBindings } from "@pmrest/tools-basic/tables"

export function tableFixture(renamed = false, restrictive = false) {
  const b: TableBindings = renamed
    ? { table: "grid", row: "line", cell: "box", header: "label", content: "body" }
    : {
        table: "table",
        row: "table_row",
        cell: "table_cell",
        header: "table_header",
        content: "paragraph",
      }
  const standard = tableNodes({
    tableGroup: "block",
    cellContent: restrictive ? b.content : "block+",
    cellAttributes: {
      note: {
        default: null,
        validate(value: unknown) {
          if (value !== null && typeof value !== "string" && typeof value !== "object")
            throw Error("Invalid note")
        },
      },
    },
  })
  const schema = new Schema({
    topNode: renamed ? "article" : "doc",
    nodes: {
      [renamed ? "article" : "doc"]: { content: "block+" },
      [b.content]: { group: "block", content: "inline*", attrs: { note: { default: null } } },
      heading: { group: "block", content: "inline*" },
      text: { group: "inline" },
      atom: { inline: true, group: "inline", atom: true, attrs: { id: { default: "a" } } },
      [b.table]: { ...standard.table, content: `${b.row}+` },
      [b.row]: {
        ...standard.table_row,
        content: `(${b.cell} | ${b.header})*`,
        attrs: { note: { default: null } },
      },
      [b.cell]: standard.table_cell!,
      [b.header!]: standard.table_header!,
    },
    marks: { strong: {} },
  })
  const built = builders(schema, {
    doc: { nodeType: schema.topNodeType.name },
    p: { nodeType: b.content },
    row: { nodeType: b.row },
    cell: { nodeType: b.cell },
    header: { nodeType: b.header },
    table: { nodeType: b.table },
  })
  const p = (text = "") => schema.node(b.content, null, text ? schema.text(text) : undefined)
  const cell = (...blocks: Node[]) => schema.node(b.cell, null, blocks.length ? blocks : [p()])
  const row = (...cells: Node[]) => schema.node(b.row, null, cells)
  const table = (...rows: Node[]) => schema.node(b.table, null, rows)
  const doc = (...blocks: Node[]) => schema.node(schema.topNodeType, null, blocks)
  const nodeTools = [
    createDocumentTool(schema.topNodeType.name),
    createParagraphTool(b.content),
    createHeadingTool(),
    createTextTool(),
    createTableTool(b),
    createTableRowTool(b),
    createTableCellTool(b),
    createTableHeaderTool(b),
  ]
  return {
    b,
    schema,
    built,
    p,
    cell,
    row,
    table,
    doc,
    nodeTools,
    markTools: [createBoldTool("strong")],
  }
}
