import { EditorState } from "prosemirror-state"
import { expect, test } from "vitest"
import { createCore } from "@prosemirror-rest/core"
import { markedDocument, doc, p } from "../fixtures/documents.js"

test("core reads marked atoms and custom attrs without mutating state", () => {
  let state = EditorState.create({ doc: markedDocument() })
  const original = state.doc
  const core = createCore({ getState: () => state })
  expect(core.read()).toEqual(original.toJSON())
  core.read().type = "modified"
  expect(state.doc).toBe(original)
  expect(core.read().type).toBe("doc")
  state = state.apply(state.tr.insertText("Updated ", 1))
  expect(core.read()).toEqual(state.doc.toJSON())
  expect(core.read()).not.toEqual(original.toJSON())
})

test("schema-aware builders expose named positions without emitting them", () => {
  const document = doc(p("Hello <start>Ada<end>"))
  expect(document.tag.start).toBe(7)
  expect(document.tag.end).toBe(10)
  expect(document.textContent).toBe("Hello Ada")
  expect(JSON.stringify(document.toJSON())).not.toContain("<start>")
})
