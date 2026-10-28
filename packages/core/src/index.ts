import type { EditorState } from "prosemirror-state"
import { ReadDocumentResponseSchema } from "./protocol.js"
import type { ReadDocumentResponse } from "./protocol.js"

export interface Core {
  read(): ReadDocumentResponse
}

export function createCore({ getState }: { getState: () => EditorState }): Core {
  return {
    read() {
      return ReadDocumentResponseSchema.parse(getState().doc.toJSON())
    },
  }
}
