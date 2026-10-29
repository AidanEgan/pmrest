import { defineTool, ToolError } from "@pmrest/core"
import * as z from "zod"

export const insertText = defineTool({
  name: "text.insert",
  description: "Insert text at a ProseMirror document position, inheriting marks at that position.",
  input: z.strictObject({
    position: z.number().int().min(0).describe("ProseMirror document position inside inline content."),
    text: z.string().describe("Text to insert at the given position."),
  }),
  execute({ state }, { position, text }) {
    if (position > state.doc.content.size || !state.doc.resolve(position).parent.inlineContent) {
      throw new ToolError("not_applicable", "Text must be inserted at a position inside inline content")
    }
    return state.tr.insertText(text, position)
  },
})
