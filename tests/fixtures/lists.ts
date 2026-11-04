import { Schema } from "prosemirror-model"
import type { Node } from "prosemirror-model"
import { bulletList, orderedList, listItem } from "prosemirror-schema-list"
import { createDocumentTool, createParagraphTool, createTextTool } from "@pmrest/tools-basic/nodes"
import { createBoldTool } from "@pmrest/tools-basic/marks"
import { defineNodeTool } from "@pmrest/core"
import {
  createBulletListTool,
  createOrderedListTool,
  createListItemTool,
  createWrapInListOperation,
  createTaskListTool,
  createTaskItemTool,
} from "@pmrest/tools-basic/lists"
import type { ListBindings } from "@pmrest/tools-basic/lists"

export function listFixture(renamed = false) {
  const b: ListBindings = {
    bulletList: renamed ? "bullets" : "bullet_list",
    orderedList: renamed ? "numbers" : "ordered_list",
    listItem: renamed ? "entry" : "list_item",
    paragraph: renamed ? "body" : "paragraph",
    orderAttribute: "order",
    task: { list: "tasks", item: "task", checked: "checked" },
  }
  const schema = new Schema({
    topNode: renamed ? "article" : "doc",
    nodes: {
      [renamed ? "article" : "doc"]: { content: "block+" },
      [b.paragraph]: { content: "inline*", group: "block", attrs: { note: { default: null } } },
      [b.bulletList]: {
        ...bulletList,
        content: `${b.listItem}+`,
        group: "block",
        attrs: { note: { default: null } },
      },
      [b.orderedList]: {
        ...orderedList,
        content: `${b.listItem}+`,
        group: "block",
        attrs: { ...orderedList.attrs, note: { default: null } },
      },
      [b.listItem]: {
        ...listItem,
        content: `${b.paragraph} block*`,
        attrs: { id: { default: null } },
      },
      tasks: { content: "task+", group: "block" },
      task: {
        content: `${b.paragraph} block*`,
        attrs: { checked: { default: false }, id: { default: null } },
      },
      text: { group: "inline" },
      atom: { inline: true, group: "inline", atom: true, attrs: { id: { default: "atom" } } },
      heading: { content: "inline*", group: "block" },
    },
    marks: { strong: {} },
  })
  const p = (text = "") => schema.node(b.paragraph, null, text ? schema.text(text) : undefined)
  const item = (...blocks: Node[]) => schema.node(b.listItem, null, blocks)
  const bullet = (...items: Node[]) => schema.node(b.bulletList, null, items)
  const ordered = (...items: Node[]) => schema.node(b.orderedList, { order: 5 }, items)
  const doc = (...nodes: Node[]) => schema.node(schema.topNodeType, null, nodes)
  const nodeTools = [
    defineNodeTool({
      type: schema.topNodeType.name,
      extends: createDocumentTool(schema.topNodeType.name),
      operations: { wrapInList: createWrapInListOperation(b) },
    }),
    createParagraphTool(b.paragraph),
    createTextTool(),
    createBulletListTool(b),
    createOrderedListTool(b),
    createListItemTool(b),
    createTaskListTool(b),
    createTaskItemTool(b),
  ]
  return {
    schema,
    b,
    p,
    item,
    bullet,
    ordered,
    doc,
    nodeTools,
    markTools: [createBoldTool("strong")],
  }
}
