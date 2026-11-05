import { Schema } from "prosemirror-model"
import type { Node, NodeSpec } from "prosemirror-model"
import { defineNodeTool } from "@pmrest/core"
import {
  createHeadingTool,
  createBlockquoteTool,
  createParagraphTool,
} from "@pmrest/tools-basic/nodes"
import { tableFixture } from "./tables.js"
import { listFixture } from "./lists.js"
export function generalizedFixture(renamed = false, itemContent = "block+", mixed = false) {
  const t = tableFixture(renamed),
    l = listFixture(renamed)
  const nodes: Record<string, NodeSpec> = {
    ...l.schema.spec.nodes.toObject(),
    ...t.schema.spec.nodes.toObject(),
    [l.b.listItem]: { ...l.schema.spec.nodes.get(l.b.listItem)!, content: itemContent },
    ...(mixed
      ? {
          [l.b.bulletList]: {
            ...l.schema.spec.nodes.get(l.b.bulletList)!,
            content: `(${l.b.listItem}|other_item)+`,
          },
          other_item: { content: "block+" },
        }
      : {}),
    blockquote: { group: "block", content: "block+" },
  }
  const schema = new Schema({
    topNode: t.schema.topNodeType.name,
    nodes,
    marks: t.schema.spec.marks.toObject(),
  })
  const nodeTools = [
    ...t.nodeTools.filter(
      (tool) => ![schema.topNodeType.name, t.b.content, "text", "heading"].includes(tool.type!),
    ),
    ...l.nodeTools,
    createHeadingTool(),
    createBlockquoteTool(),
    defineNodeTool({ type: "other_item", extends: createParagraphTool("other_item") }),
  ].filter((tool) => schema.nodes[tool.type!])
  const p = (text = "") => schema.node(t.b.content, null, text ? schema.text(text) : undefined)
  const heading = (text = "") => schema.node("heading", null, text ? schema.text(text) : undefined)
  const item = (...nodes: Node[]) => schema.node(l.b.listItem, null, nodes)
  const list = (...nodes: Node[]) => schema.node(l.b.bulletList, null, nodes)
  const cell = (...nodes: Node[]) => schema.node(t.b.cell, null, nodes.length ? nodes : [p()])
  const row = (...nodes: Node[]) => schema.node(t.b.row, null, nodes)
  const table = (...nodes: Node[]) => schema.node(t.b.table, null, nodes)
  const quote = (...nodes: Node[]) => schema.node("blockquote", null, nodes)
  const doc = (...nodes: Node[]) => schema.node(schema.topNodeType, null, nodes)
  return {
    schema,
    nodeTools,
    markTools: l.markTools,
    b: l.b,
    t: t.b,
    p,
    heading,
    item,
    list,
    cell,
    row,
    table,
    quote,
    doc,
  }
}
