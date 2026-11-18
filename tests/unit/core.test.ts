import { createCore } from "@pmrest/core"
import { expectDocument } from "../helpers/labeled-document.js"
import { Schema } from "prosemirror-model"
import { EditorState } from "prosemirror-state"
import { expect, test } from "vitest"

import { markedDocument, doc, p } from "../fixtures/documents.js"
import { prettyDocuments, runtimeAttributesDocument } from "../fixtures/pretty-documents.js"

test.each(prettyDocuments)(
  "core pretty prints $name with the JSON snapshot",
  ({ document, outline }) => {
    const state = EditorState.create({ doc: document })
    const core = createCore({ getState: () => state })
    const { snapshot } = core.read()
    expect(core.readPretty()).toBe(`snapshot "${snapshot}"\n${outline}`)
  },
)

test("pretty reads skip runtime-only node and mark attributes", () => {
  const { document, outline } = runtimeAttributesDocument
  document.check()
  const state = EditorState.create({ doc: document })
  const core = createCore({ getState: () => state })
  const pretty = core.readPretty()
  expect(pretty).toMatch(/^snapshot "[^"]+"\n/)
  expect(pretty.slice(pretty.indexOf("\n") + 1)).toBe(outline)
  expect(() => core.read()).toThrow()
  expect(() => core.readOperations("@n2")).toThrow()
  expect(core.readPretty()).toBe(pretty)
})

test("pretty reads observe external edits and publish usable references from one state read", () => {
  let state = EditorState.create({ doc: markedDocument() })
  let calls = 0
  const core = createCore({
    getState: () => {
      calls++
      return state
    },
  })
  const before = core.read().snapshot
  state = state.apply(state.tr.insertText("New ", 1))

  calls = 0
  const pretty = core.readPretty()
  expect(calls).toBe(1)
  const { snapshot } = core.read()
  expect(snapshot).not.toBe(before)
  expect(pretty).toContain(`snapshot "${snapshot}"\n`)
  expect(pretty).toContain('@n2 text "New Hello " [@m1 strong]')
  expect(core.readOperations("@m3", { snapshot })).toMatchObject({ type: "link", kind: "mark" })
})

test("pretty printing escapes custom names, labels and multiline text and visits non-leaf atoms", () => {
  const schema = new Schema({
    topNode: "article",
    nodes: {
      article: { content: "block+" },
      paragraph: { content: "text*", attrs: { label: { default: 3 } } },
      "notice/card": {
        group: "block",
        content: "paragraph+",
        atom: true,
        attrs: { label: { default: "" } },
      },
      text: {},
    },
    marks: { "comment/review": { attrs: { label: {} } } },
  })
  const document = schema.node("article", null, [
    schema.node("notice/card", { label: "Read\nthis" }, [
      schema.node("paragraph", null, [
        schema.text('"Ada"\n\\\t\u001b\u009b\u2028\u202e ', [
          schema.mark("comment/review", { label: 'Needs "review"' }),
        ]),
      ]),
    ]),
  ])
  document.check()
  const state = EditorState.create({ doc: document })
  const core = createCore({ getState: () => state })
  const { snapshot } = core.read()
  expect(core.readPretty()).toBe(
    String.raw`snapshot "${snapshot}"
@d1 article
  @n1 "notice/card" label="Read\nthis"
    @n2 paragraph
      @n3 text "\"Ada\"\n\\\t\u001b\u009b\u2028\u202e " [@m1 "comment/review" label="Needs \"review\""]
`,
  )
})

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
