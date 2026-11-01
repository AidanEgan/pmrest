import { Schema } from "prosemirror-model"
import { builders } from "prosemirror-test-builder"
import { defineNodeTool, defineMarkTool, defineNodeOperation } from "@pmrest/core"
import {
  createDocumentTool,
  createParagraphTool,
  createTextTool,
  genericNode,
} from "@pmrest/tools-basic/nodes"
import {
  genericMark,
} from "@pmrest/tools-basic/marks"
import * as z from "zod"

export const receiverSchema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { group: "block", content: "inline*", attrs: { note: { default: null } } },
    text: { group: "inline" },
    mention: {
      inline: true,
      atom: true,
      group: "inline",
      attrs: { id: { validate: "string" }, label: { validate: "string" } },
    },
    box: { inline: true, atom: true, group: "inline", content: "text*" },
    approval_card: {
      group: "block",
      atom: true,
      attrs: { status: { default: "pending", validate: "string" } },
    },
  },
  marks: { strong: {}, link: { attrs: { href: { validate: "string" } } } },
})
const { doc, paragraph, mention, box, approval_card, link } = builders(receiverSchema)
export const receiverDocument = () =>
  doc(
    paragraph(
      "hello hello",
      link({ href: "/old" }, mention({ id: "u1", label: "Ada" })),
      box("inside"),
    ),
    approval_card(),
  )
export const receiverNodeTools = [
  createDocumentTool(),
  createParagraphTool(),
  createTextTool(),
  defineNodeTool({
    type: "mention",
    extends: genericNode,
    operations: { prependChild: false, appendChild: false, replaceText: false },
  }),
  defineNodeTool({ type: "box", extends: genericNode }),
  defineNodeTool({
    type: "approval_card",
    extends: genericNode,
    operations: {
      setAttrs: false,
      prependChild: false,
      appendChild: false,
      replaceText: false,
      approve: defineNodeOperation({
        description: "Approve this card",
        input: z.strictObject({}),
        execute: ({ state, receiver }) =>
          state.tr.setNodeAttribute(receiver.position!, "status", "approved"),
      }),
    },
  }),
]
export const receiverMarkTools = ["strong", "link"].map((type) =>
  defineMarkTool({ type, extends: genericMark }),
)
