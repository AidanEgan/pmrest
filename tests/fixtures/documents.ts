import { Schema } from "prosemirror-model"
import { builders } from "prosemirror-test-builder"

export const schema = new Schema({
  nodes: {
    doc: { content: "paragraph+" },
    paragraph: { content: "inline*", attrs: { note: { default: null } } },
    text: { group: "inline" },
    mention: {
      inline: true,
      group: "inline",
      atom: true,
      attrs: { userId: {}, label: {} },
    },
  },
  marks: { strong: {}, link: { attrs: { href: {} } } },
})

const built = builders(schema)
export const { doc, mention, strong, link } = built
export const p = built.paragraph

export function markedDocument() {
  return doc(
    p(
      { note: { custom: true, nested: [1, null, "Ada"] } },
      strong("Hello "),
      strong(link({ href: "/people/42" }, mention({ userId: "u42", label: "Ada" }))),
    ),
  )
}
