import { Schema } from "prosemirror-model"
import { builders } from "prosemirror-test-builder"

export const discoverySchema = new Schema({
  topNode: "article",
  nodes: {
    article: { content: "heading block*" },
    heading: {
      group: "block",
      content: "inline*",
      attrs: { level: { default: 1, validate: "number" } },
    },
    paragraph: {
      group: "block",
      content: "inline*",
      marks: "formatting",
      attrs: { note: { default: { nested: [true, null, "Ada"] } } },
    },
    text: { group: "inline" },
    mention: {
      inline: true,
      group: "inline",
      atom: true,
      attrs: { userId: { validate: "string" } },
    },
    panel: { group: "block", content: "paragraph+", atom: true, defining: true, isolating: true },
    code_block: {
      group: "block",
      content: "text*",
      marks: "",
      code: true,
      selectable: false,
      draggable: true,
    },
    hard_break: { inline: true, group: "inline", linebreakReplacement: true },
  },
  marks: {
    strong: { group: "formatting" },
    link: {
      group: "formatting",
      excludes: "",
      inclusive: false,
      spanning: false,
      attrs: { href: { validate: "string" }, title: { default: null } },
    },
    code: { excludes: "formatting", code: true },
  },
})

const built = builders(discoverySchema)

export function discoveryDocument() {
  return built.article(
    built.heading("Discovery"),
    built.paragraph(
      built.strong("Hello "),
      built.link({ href: "/ada" }, built.mention({ userId: "u42" })),
    ),
  )
}
