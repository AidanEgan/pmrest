import { createCore } from "@pmrest/core"
import { expectDocument } from "../helpers/labeled-document.js"
import { Schema } from "prosemirror-model"
import { EditorState } from "prosemirror-state"
import { expect, test } from "vitest"

import { markedDocument, doc, p } from "../fixtures/documents.js"
import {
  cyclicPreviewDocument,
  prettyDocuments,
  runtimeAttributesDocument,
} from "../fixtures/pretty-documents.js"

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

test("slice reads preserve document-wide node and mark references in both views", () => {
  const state = EditorState.create({ doc: prettyDocuments[2].document })
  const core = createCore({ getState: () => state })
  const { document, snapshot } = core.read()
  const cell = document.content![1]!.content![0]!.content![1]!.content![0]!.content![0]!
  expect(core.readSlice("@n10", { snapshot })).toEqual({ snapshot, node: cell })
  expect(core.readPrettySlice("@n10", { snapshot })).toBe(
    `snapshot "${snapshot}"
@n10 table_cell
  @n11 paragraph
    @n12 text "Approved" [@m2 strong]
`,
  )
  expect(core.readSlice("@n12").node).toEqual(cell.content![0]!.content![0])
  expect(core.readSlice("@d1")).toEqual({ snapshot, node: document })
  expect(core.readPrettySlice("@d1")).toBe(core.readPretty())
  expect(core.readOperations("@m2", { snapshot })).toMatchObject({ type: "strong" })
})

test("depth counts from the read root and preserves references across omitted branches", () => {
  const state = EditorState.create({ doc: prettyDocuments[2].document })
  const core = createCore({ getState: () => state })
  const full = core.read()
  const { snapshot } = full
  expect(core.read({ depth: 0 })).toEqual({ snapshot, document: { $ref: "@d1", type: "doc" } })
  expect(core.readPretty({ depth: 1 })).toBe(
    `snapshot "${snapshot}"\n@d1 doc\n  @n1 heading\n  @n3 bullet_list\n`,
  )
  expect(core.read({ depth: Number.MAX_SAFE_INTEGER })).toEqual(full)

  const list = core.readSlice("@n3", { depth: 1, snapshot })
  expect(list.node.content).toEqual([
    { $ref: "@n4", type: "list_item", attrs: { id: null } },
    { $ref: "@n15", type: "list_item", attrs: { id: null } },
  ])
  expect(core.readPrettySlice("@n3", { depth: 1, snapshot })).toBe(
    `snapshot "${snapshot}"\n@n3 bullet_list\n  @n4 list_item\n  @n15 list_item\n`,
  )
  const cell = core.readSlice("@n10", { depth: 2 }).node
  expect(cell.content?.[0]?.content?.[0]).toEqual({
    $ref: "@n12",
    type: "text",
    text: "Approved",
    marks: [{ $ref: "@m2", type: "strong" }],
  })
  expect(core.readSlice("@n12", { depth: 0 }).node).toEqual(cell.content?.[0]?.content?.[0])
})

test("depth-limited JSON validates only visible nodes and marks", () => {
  const state = EditorState.create({ doc: runtimeAttributesDocument.document })
  const core = createCore({ getState: () => state })
  const { snapshot, document } = core.read({ depth: 1 })
  expect(document.content).toEqual([
    { $ref: "@n1", type: "paragraph" },
    { $ref: "@n3", type: "paragraph" },
  ])
  expect(core.readSlice("@n1", { depth: 0, snapshot }).node).toEqual(document.content?.[0])
  expect(() => core.read({ depth: 2 })).toThrow()
  expect(() => core.readOperations("@n1", { snapshot })).toThrow()
  expect(core.readPretty({ depth: 2 })).toBe(
    `snapshot "${snapshot}"\n${runtimeAttributesDocument.outline}`,
  )
})

test.each([-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
  "core rejects invalid depth %s",
  (depth) => {
    const core = createCore({ getState: () => EditorState.create({ doc: markedDocument() }) })
    expect(() => core.read({ depth })).toThrow(expect.objectContaining({ code: "invalid_request" }))
    expect(() => core.readPrettySlice("@n1", { depth })).toThrow(
      expect.objectContaining({ code: "invalid_request" }),
    )
  },
)

test("a stale snapshot prevents a slice from silently reading a different node", () => {
  let state = EditorState.create({ doc: doc(p("First"), p("Second")) })
  const core = createCore({ getState: () => state })
  const { snapshot } = core.readSlice("@n3")
  state = state.apply(state.tr.insert(0, p("New")))

  const current = core.readSlice("@n3")
  expect(current.snapshot).not.toBe(snapshot)
  expect(current.node.content?.[0]?.text).toBe("First")
  expect(() => core.readSlice("@n3", { snapshot })).toThrow(
    expect.objectContaining({ code: "stale_snapshot", cause: { snapshot: current.snapshot } }),
  )
  expect(() => core.readPrettySlice("@n3", { snapshot })).toThrow(
    expect.objectContaining({ code: "stale_snapshot" }),
  )
  expect(() => core.readSlice("@m1")).toThrow(
    expect.objectContaining({ code: "invalid_reference" }),
  )
  expect(() => core.readSlice("@n999")).toThrow(
    expect.objectContaining({ code: "unknown_reference" }),
  )
})

test("JSON slices validate only the chosen subtree", () => {
  const state = EditorState.create({ doc: runtimeAttributesDocument.document })
  const core = createCore({ getState: () => state })
  const slice = core.readSlice("@n3")
  expect(slice.node).toEqual({
    $ref: "@n3",
    type: "paragraph",
    content: [{ $ref: "@n4", type: "text", text: "Visible" }],
  })
  expect(() => core.readSlice("@n2")).toThrow()
  expect(() => core.read()).toThrow()
  expect(core.readPrettySlice("@n2")).toBe(
    `snapshot "${slice.snapshot}"\n@n2 attachment label="Report" [@m1 annotation label="Reviewed"]\n`,
  )
})

test("slice snapshots advance when unrelated cyclic attributes prevent document comparison", () => {
  let state = EditorState.create({ doc: cyclicPreviewDocument("Before") })
  const core = createCore({ getState: () => state })
  const before = core.readSlice("@n3")
  state = EditorState.create({ doc: cyclicPreviewDocument("After") })
  state.doc.check()

  expect(() => core.readPrettySlice("@n3", { snapshot: before.snapshot })).toThrow(
    expect.objectContaining({ code: "stale_snapshot" }),
  )
  const after = core.readSlice("@n3")
  expect(after.snapshot).not.toBe(before.snapshot)
  expect(after.node.content?.[0]?.text).toBe("After")
  expect(core.readPrettySlice("@n3", { snapshot: after.snapshot })).toBe(
    `snapshot "${after.snapshot}"\n@n3 paragraph\n  @n4 text "After"\n`,
  )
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
