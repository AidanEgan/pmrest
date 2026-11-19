import { Schema } from "prosemirror-model"
import { marks, nodes } from "prosemirror-schema-basic"

export const schema = new Schema({
  nodes: {
    doc: nodes.doc,
    paragraph: nodes.paragraph,
    heading: {
      ...nodes.heading,
      attrs: {
        level: {
          default: 1,
          validate(level: unknown) {
            if (typeof level !== "number" || !Number.isInteger(level) || level < 1 || level > 6) {
              throw new Error("Expected heading level 1–6")
            }
          },
        },
      },
    },
    blockquote: nodes.blockquote,
    text: nodes.text,
  },
  marks: { strong: marks.strong, em: marks.em },
})

export function createDocument() {
  return schema.node("doc", null, [
    schema.node("heading", { level: 2 }, schema.text("One document, two ways to edit")),
    schema.node(
      "paragraph",
      null,
      schema.text("Type here or add a paragraph from the terminal. Both edits show up here."),
    ),
  ])
}
