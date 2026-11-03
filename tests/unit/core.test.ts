import { createCore } from "@pmrest/core"
import { expectDocument } from "../helpers/labeled-document.js"
import { EditorState } from "prosemirror-state"
import { expect, test } from "vitest"

import { markedDocument, doc, p } from "../fixtures/documents.js"

test("core reads marked atoms and custom attrs without mutating state", () => {
  let state = EditorState.create({ doc: markedDocument() })
  const original = state.doc
  const core = createCore({ getState: () => state })
  const first = core.read()
  expectDocument(first, original.toJSON())
  core.read().document.type = "modified"
  expect(state.doc).toBe(original)
  expect(core.read().document.type).toBe("doc")
  state = state.apply(state.tr.insertText("Updated ", 1))
  expectDocument(core.read(), state.doc.toJSON())
  expect(core.read().snapshot).not.toBe(first.snapshot)
})

test("schema-aware builders expose named positions without emitting them", () => {
  const document = doc(p("Hello <start>Ada<end>"))
  expect(document.tag.start).toBe(7)
  expect(document.tag.end).toBe(10)
  expect(document.textContent).toBe("Hello Ada")
  expect(JSON.stringify(document.toJSON())).not.toContain("<start>")
})
