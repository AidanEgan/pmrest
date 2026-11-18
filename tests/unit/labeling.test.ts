import { createCore } from "@pmrest/core"
import { readFile } from "node:fs/promises"
import { runInNewContext } from "node:vm"
import { Schema } from "prosemirror-model"
import { EditorState, Plugin, TextSelection } from "prosemirror-state"
import { expect, test } from "vitest"

import type { LabeledNode } from "@pmrest/core/protocol"
import { indexDocument, labelDocument } from "../../packages/core/src/labeling.js"
import { doc, p, markedDocument } from "../fixtures/documents.js"
import { expectDocument, stripLabels } from "../helpers/labeled-document.js"

const fixture = JSON.parse(
  await readFile(new URL("../../protocol/fixtures/labeled-document.json", import.meta.url), "utf8"),
)

test("projection labels nodes and mark occurrences in deterministic traversal order", () => {
  const source = markedDocument()
  const index = indexDocument(source)
  const projection = labelDocument(source, "json", index)
  expect(projection.document).toEqual(fixture.document)
  expect(stripLabels(projection.document)).toEqual(source.toJSON())
  expect([...projection.references]).toEqual([
    ["@d1", { kind: "node", path: [] }],
    ["@n1", { kind: "node", path: [0] }],
    ["@n2", { kind: "node", path: [0, 0] }],
    ["@m1", { kind: "mark", path: [0, 0], markIndex: 0 }],
    ["@n3", { kind: "node", path: [0, 1] }],
    ["@m2", { kind: "mark", path: [0, 1], markIndex: 0 }],
    ["@m3", { kind: "mark", path: [0, 1], markIndex: 1 }],
  ])
  expect([...index.nodeOffsets]).toEqual([
    ["@d1", 0],
    ["@n1", 1],
    ["@n2", 2],
    ["@n3", 4],
  ])
  expect(index.labels).toEqual([...projection.references.keys()])
  expect(labelDocument(source)).toEqual(projection)
})

test("shared nodes and marks get separate labels and the index matches every occurrence", () => {
  const shared = markedDocument().child(0)
  const source = doc(shared, shared)
  expect(source.child(0)).toBe(source.child(1))
  expect(source.child(0).child(0).marks[0]).toBe(source.child(1).child(0).marks[0])
  expect(shared.child(0).marks[0]!.eq(shared.child(1).marks[0]!)).toBe(true)
  const { document, references } = labelDocument(source)
  const seen = new Set<string>()
  function visit(node: LabeledNode, path: number[]) {
    expect(seen.has(node.$ref)).toBe(false)
    seen.add(node.$ref)
    expect(references.get(node.$ref)).toEqual({ kind: "node", path })
    node.marks?.forEach((mark, markIndex) => {
      expect(seen.has(mark.$ref)).toBe(false)
      seen.add(mark.$ref)
      expect(references.get(mark.$ref)).toEqual({ kind: "mark", path, markIndex })
    })
    node.content?.forEach((child, index) => {
      visit(child, [...path, index])
    })
  }
  visit(document, [])
  expect(seen.size).toBe(13)
  expect(new Set(references.keys())).toEqual(seen)
  expect(stripLabels(document)).toEqual(source.toJSON())
})

test("custom schemas and marked non-leaf atoms preserve arbitrary attribute data", () => {
  const payload = JSON.parse(
    '{"$ref":"application","type":"data","content":[{"type":"data"}],"marks":[{"type":"data"}],"__proto__":{"preserved":true}}',
  )
  const attrs = { $ref: { default: "app-ref" }, payload: { default: payload } }
  const schema = new Schema({
    topNode: "article",
    nodes: {
      article: { content: "paragraph+", attrs },
      paragraph: { content: "inline*", attrs },
      text: { group: "inline" },
      box: { inline: true, atom: true, group: "inline", content: "text*", attrs },
    },
    marks: { strong: {}, link: { attrs } },
  })
  const box = schema.node("box", null, schema.text("Inside", [schema.mark("link")]), [
    schema.mark("strong"),
  ])
  expect(box.isAtom).toBe(true)
  expect(box.isLeaf).toBe(false)
  const source = schema.node("article", null, [schema.node("paragraph", null, [box])])
  source.check()
  const original = JSON.stringify(source.toJSON())
  const projection = labelDocument(source)
  expect(stripLabels(projection.document)).toEqual(source.toJSON())
  expect(projection.references.size).toBe(6)
  expect(projection.document.content![0]!.content![0]).toMatchObject({
    $ref: "@n2",
    marks: [{ $ref: "@m1", type: "strong" }],
    content: [{ $ref: "@n3", type: "text", marks: [{ $ref: "@m2", type: "link" }] }],
  })
  expect(projection.document.attrs!.$ref).toBe("app-ref")
  expect(projection.document.attrs!.payload).toEqual(payload)
  const core = createCore({ getState: () => EditorState.create({ doc: source }) })
  const first = core.read()
  const snapshot = first.snapshot
  first.snapshot = "modified"
  const returnedPayload = first.document.attrs!.payload
  if (!returnedPayload || typeof returnedPayload !== "object" || Array.isArray(returnedPayload))
    throw new Error("Expected object payload")
  returnedPayload.type = "modified"
  first.document.content![0]!.$ref = "@n999"
  expect(JSON.stringify(source.toJSON())).toBe(original)
  expect(core.read().snapshot).toBe(snapshot)
  expectDocument(core.read(), JSON.parse(original))
  expect(core.read().document).toEqual(projection.document)
})

test.each([
  ["negative zero", JSON.parse("-0")],
  ["objects from another realm", runInNewContext("({ offset: -0, nested: [1, null] })")],
  ["arrays from another realm", runInNewContext("[{ offset: -0 }, null]")],
  ["JSON-compatible proxies", new Proxy({ offset: -0, nested: [1, null] }, {})],
])("document reads preserve %s in node and mark attributes", (_name, payload) => {
  const attrs = { payload: { default: null } }
  const schema = new Schema({
    nodes: { doc: { content: "paragraph+" }, paragraph: { content: "text*", attrs }, text: {} },
    marks: { metadata: { attrs } },
  })
  const source = schema.node("doc", null, [
    schema.node(
      "paragraph",
      { payload },
      schema.text("Hello", [schema.mark("metadata", { payload })]),
    ),
  ])
  source.check()
  const core = createCore({ getState: () => EditorState.create({ doc: source }) })
  const response = core.read()
  expectDocument(response, source.toJSON())
  const paragraph = response.document.content![0]!
  expect(paragraph.attrs!.payload).toEqual(payload)
  expect(paragraph.content![0]!.marks![0]!.attrs!.payload).toEqual(payload)
  if (typeof payload === "object") {
    expect(paragraph.attrs!.payload).not.toBe(payload)
    expect(paragraph.content![0]!.marks![0]!.attrs!.payload).not.toBe(payload)
  }
  expect(core.read()).toEqual(response)
})

test.each([NaN, Infinity, 1n, new Date(0), { missing: undefined }, () => {}])(
  "document reads still reject non-JSON attributes: %s",
  (payload) => {
    const state = EditorState.create({ doc: doc(p({ note: payload }, "Hello")) })
    expect(() => createCore({ getState: () => state }).read()).toThrow()
  },
)

test("snapshot scope tracks observed document changes but ignores selection and plugin state", () => {
  const plugin = new Plugin({ state: { init: () => 0, apply: (_tr, count) => count + 1 } })
  const original = doc(p("A"))
  let state = EditorState.create({ doc: original, plugins: [plugin] })
  const core = createCore({ getState: () => state })
  const first = core.read()
  expect(core.read()).toEqual(first)
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 2)))
  state = state.apply(state.tr.setMeta("plugin", true))
  expect(plugin.getState(state)).toBe(2)
  expect(core.read()).toEqual(first)
  state = EditorState.create({ doc: doc(p("A")) })
  expect(core.read()).toEqual(first)
  state = state.apply(state.tr.insertText("B", 1))
  const second = core.read()
  expect(second.snapshot).not.toBe(first.snapshot)
  state = EditorState.create({ doc: original })
  const third = core.read()
  expect(third.snapshot).not.toBe(first.snapshot)
  expect(third.snapshot).not.toBe(second.snapshot)
  expect(third.document).toEqual(first.document)
  expect(createCore({ getState: () => state }).read().snapshot).not.toBe(third.snapshot)
})

test("one read captures the host document exactly once", () => {
  const states = [
    EditorState.create({ doc: doc(p("A")) }),
    EditorState.create({ doc: doc(p("B")) }),
  ]
  let calls = 0
  const core = createCore({ getState: () => states[calls++ % 2]! })
  const first = core.read()
  expect(calls).toBe(1)
  expectDocument(first, states[0]!.doc.toJSON())
  const second = core.read()
  expect(calls).toBe(2)
  expectDocument(second, states[1]!.doc.toJSON())
  expect(second.snapshot).not.toBe(first.snapshot)
})
