import { Schema } from "prosemirror-model"
import { EditorState } from "prosemirror-state"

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
