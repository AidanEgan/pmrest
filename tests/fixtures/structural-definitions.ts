import { Schema } from "prosemirror-model"
import { builders } from "prosemirror-test-builder"
import { createBlockquoteTool, genericNode } from "@pmrest/tools-basic/nodes"
import { defineNodeTool } from "@pmrest/core"
import type { LabeledNode, ReadDocumentResponse } from "@pmrest/core/protocol"
import { basicDefinitions, defaultNames } from "./basic-definitions.js"

export function structuralDefinitions(names = defaultNames, quote = "blockquote") {
  const basic = basicDefinitions(names)
  const schema = new Schema({
    topNode: names.doc,
    nodes: basic.schema.spec.nodes
      .update(names.doc, { content: "block+", marks: "_" })
      .update(names.paragraph, {
        ...basic.schema.nodes[names.paragraph]!.spec,
        attrs: { note: { default: null }, id: { default: null } },
      })
      .update(names.heading, {
        ...basic.schema.nodes[names.heading]!.spec,
        attrs: { ...basic.schema.nodes[names.heading]!.spec.attrs, id: { default: null } },
      })
      .append({
        [quote]: {
          group: "block",
          content: "block+",
          marks: "_",
          attrs: { cite: { default: null, validate: "string|null" } },
        },
        island: { group: "block", content: "block+", isolating: true },
        card: { group: "block", content: "block+", atom: true },
        heading_box: { group: "block", content: `${names.heading}+` },
        tight: { group: "block", content: `(${names.paragraph}|${quote})+` },
      }),
    marks: basic.schema.spec.marks,
  })
  const built = builders(schema, {
    doc: { nodeType: names.doc },
    p: { nodeType: names.paragraph },
    h: { nodeType: names.heading },
    q: { nodeType: quote },
    island: { nodeType: "island" },
    card: { nodeType: "card" },
    img: { nodeType: names.image },
    tight: { nodeType: "tight" },
  })
  const build = {
    doc: built.doc!,
    p: built.p!,
    h: built.h!,
    q: built.q!,
    island: built.island!,
    card: built.card!,
    img: built.img!,
    tight: built.tight!,
  }
  const nodeTools = [
    ...basic.nodeTools,
    createBlockquoteTool(quote),
    ...["island", "card", "heading_box", "tight"].map((type) =>
      defineNodeTool({ type, extends: genericNode }),
    ),
  ]
  return { names, quote, schema, build, nodeTools, markTools: basic.markTools }
}

export function structuralNodes(view: ReadDocumentResponse, type: string): LabeledNode[] {
  const result: LabeledNode[] = []
  function visit(node: LabeledNode) {
    if (node.type === type) result.push(node)
    for (const child of node.content ?? []) visit(child)
  }
  visit(view.document)
  return result
}
