import { Schema } from "prosemirror-model"
import { addListNodes } from "prosemirror-schema-list"
import { schema as baseSchema } from "../../example-app/src/document.ts"

export const schema = new Schema({
  nodes: addListNodes(baseSchema.spec.nodes, "paragraph block*", "block"),
  marks: baseSchema.spec.marks,
})

// Older editors can delete node types they cannot render. Keep them off this sync room.
export const syncPath = "/sync/v2"
export const syncRoom = "shared"
