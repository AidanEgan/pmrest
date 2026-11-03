import { documentOperation } from "../helpers/document-operations.js"
// Test-only custom document operation; this is not part of the basic collection.
import { ToolError } from "@pmrest/core"
import { PointSelectorSchema } from "@pmrest/core/protocol"
import * as z from "zod"

export const insertText = documentOperation({
  name: "text.insert",
  description: "Insert text at a referenced node edge, inheriting marks at that point.",
  input: z.strictObject({
    at: PointSelectorSchema.describe(
      "Node edge from the supplied snapshot; must resolve inside inline content.",
    ),
    text: z.string().describe("Text to insert at the given position."),
  }),
  execute({ state, refs }, { at, text }) {
    const position = refs.point(at)
    if (!state.doc.resolve(position).parent.inlineContent) {
      throw new ToolError(
        "not_applicable",
        "Text must be inserted at a position inside inline content",
      )
    }
    return state.tr.insertText(text, position)
  },
})
