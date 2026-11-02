import { Schema } from "prosemirror-model"
import { EditorState } from "prosemirror-state"

export const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { group: "block", content: "inline*", attrs: { note: { default: null } } },
    heading: {
      group: "block",
      content: "inline*",
      attrs: {
        level: {
          default: 1,
          validate(value) {
            if (!Number.isInteger(value) || value < 1 || value > 6)
              throw new Error("Expected heading level 1..6")
          },
        },
      },
    },
    blockquote: { group: "block", content: "block+" },
    text: { group: "inline" },
    mention: {
      inline: true,
      group: "inline",
      atom: true,
      attrs: { userId: {}, label: {} },
    },
  },
  marks: {
    strong: {},
    link: { attrs: { href: {} } },
  },
})

export function createExampleState() {
  return EditorState.create({
    schema,
    doc: schema.node("doc", null, [
      schema.node("paragraph", { note: { custom: true, nested: [1, null, "Ada"] } }, [
        schema.text("Hello ", [schema.mark("strong")]),
        schema.node("mention", { userId: "u42", label: "Ada" }, null, [
          schema.mark("strong"),
          schema.mark("link", { href: "/people/42" }),
        ]),
      ]),
    ]),
  })
}
