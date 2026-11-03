import { createTestCore as createCore } from "../helpers/document-operations.js"
import { createRequire } from "node:module"
import { Schema } from "prosemirror-model"
import type { Node } from "prosemirror-model"
import { EditorState } from "prosemirror-state"
import type { Transaction } from "prosemirror-state"
import { expect, test, vi } from "vitest"
import * as z from "zod"
import { defineNodeTool, defineNodeCreation, defineNodeOperation } from "@pmrest/core"
import type { NodeToolDefinition, OperationCall } from "@pmrest/core"
import {
  createDocumentTool,
  createParagraphTool,
  createTextTool,
  genericNode,
} from "@pmrest/tools-basic/nodes"
import { createTypeToolRegistry } from "../../packages/core/src/type-tools.js"

const schema = new Schema({
  topNode: "article",
  nodes: {
    article: { content: "block+", attrs: { title: { default: "Document", validate: "string" } } },
    body: {
      group: "block",
      content: "inline*",
      attrs: {
        note: {
          default: null,
          validate(value) {
            if (value !== null && typeof value !== "string")
              throw new Error("Expected string or null")
          },
        },
        align: {
          default: "left",
          validate(value) {
            if (value !== "left" && value !== "right") throw new Error("Unsupported alignment")
          },
        },
        payload: { default: null },
        ["__proto__"]: { default: "declared", validate: "string" },
      },
    },
    text: { group: "inline" },
    mention: {
      inline: true,
      atom: true,
      group: "inline",
      attrs: { id: { validate: "string" }, label: { validate: "string" } },
    },
    box: { inline: true, atom: true, group: "inline", content: "text*" },
    section: { group: "block", content: "body+" },
    approval_card: {
      group: "block",
      atom: true,
      attrs: { status: { default: "pending", validate: "string" } },
    },
  },
  marks: { strong: {} },
})
const body = (text = "") => schema.node("body", null, text ? schema.text(text) : undefined)
const article = (...children: Node[]) => schema.node("article", null, children)
const documentOperations = [
  createDocumentTool("article"),
  createParagraphTool("body"),
  createTextTool(),
  defineNodeTool({ type: "section", extends: genericNode }),
  defineNodeTool({
    type: "mention",
    extends: genericNode,
    operations: { prependChild: false, appendChild: false, insertText: false },
  }),
  defineNodeTool({ type: "box", extends: genericNode }),
]

function setup(
  document = article(body("Hello")),
  nodeTools: readonly NodeToolDefinition[] = documentOperations,
) {
  let state = EditorState.create({ doc: document })
  const dispatch = vi.fn((transaction: Transaction) => {
    state = state.apply(transaction)
  })
  const core = createCore({ getState: () => state, nodeTools, dispatchTransaction: dispatch })
  const run = (target: string, operation: string, args: unknown = {}) =>
    core.dispatchOperation({ target, operation, args }, core.read())
  return { core, dispatch, run, state: () => state }
}

test("basic factories are opt-in and suppress root/text operations that cannot apply", () => {
  const registry = createTypeToolRegistry(schema, documentOperations, [])
  for (const name of ["remove", "insertBefore", "insertAfter"])
    expect(registry.node("article")!.operations[name]).toBeUndefined()
  for (const name of ["setAttrs", "prependChild", "appendChild"])
    expect(registry.node("text")!.operations[name]).toBeUndefined()
  expect(registry.node("article")!.create).toBeUndefined()
  const state = EditorState.create({ doc: article(body()) })
  const core = createCore({ getState: () => state })
  expect({
    documentOperations: core.readOperations().tool.operations.map(({ name, description }) => ({
      name,
      ...(description === undefined ? {} : { description }),
    })),
  }).toEqual({ documentOperations: [] })
  expect(() =>
    core.createOperationTransaction(
      { target: "@n1", operation: "setAttrs", args: {} },
      core.read(),
    ),
  ).toThrow(expect.objectContaining({ code: "unregistered_type" }))
})

test("all relative insertion operations preserve the original batch references", () => {
  const h = setup(article(body("A"), body("B")))
  h.core.dispatchOperations(
    [
      { target: "@n1", operation: "insertBefore", args: { type: "body", text: "before" } },
      { target: "@n3", operation: "insertAfter", args: { type: "body", text: "after" } },
      { target: "@d1", operation: "prependChild", args: { type: "body", text: "head" } },
      { target: "@d1", operation: "appendChild", args: { type: "body", text: "tail" } },
      { target: "@n1", operation: "appendChild", args: { type: "text", text: "!" } },
    ],
    h.core.read(),
  )
  const text: string[] = []
  h.state().doc.forEach((node) => {
    text.push(node.textContent)
  })
  expect(text).toEqual(["head", "before", "A!", "B", "after", "tail"])
  expect(h.dispatch).toHaveBeenCalledOnce()
})

test("attribute patches preserve omitted fields, root attributes, defaults, and reserved JSON keys", () => {
  const h = setup()
  h.run("@n1", "setAttrs", { note: "Reviewed" })
  h.run(
    "@n1",
    "setAttrs",
    JSON.parse('{"__proto__":"updated","payload":{"__proto__":{"preserved":true}}}'),
  )
  expect(h.state().doc.child(0).attrs.note).toBe("Reviewed")
  expect(h.state().doc.child(0).attrs.align).toBe("left")
  expect(Object.hasOwn(h.state().doc.child(0).attrs, "__proto__")).toBe(true)
  expect(h.state().doc.child(0).attrs.payload).toEqual(
    JSON.parse('{"__proto__":{"preserved":true}}'),
  )
  h.run("@d1", "setAttrs", { title: "Renamed" })
  expect(h.state().doc.attrs.title).toBe("Renamed")
  expect(h.core.read().document.content![0]!.attrs!.payload).toEqual(
    JSON.parse('{"__proto__":{"preserved":true}}'),
  )
  const snapshot = h.core.read()
  h.run("@n1", "setAttrs", {})
  expect(h.core.read()).toEqual(snapshot)
})

test("unknown attribute names and invalid complete values fail without dispatch", () => {
  const h = setup()
  const initial = h.core.read()
  for (const args of [
    { missing: "value" },
    { constructor: "value" },
    { align: "center" },
    { note: 42 },
    { payload: new Date(0) },
  ]) {
    expect(() => h.run("@n1", "setAttrs", args)).toThrow()
    expect(h.core.read()).toEqual(initial)
  }
  expect(() => h.run("@d1", "setAttrs", { title: 42 })).toThrow(
    expect.objectContaining({ code: "invalid_attributes" }),
  )
  expect(h.dispatch).not.toHaveBeenCalled()
})

test("reserved attribute keys cannot hide non-JSON values from validation", () => {
  const cyclic: Record<string, unknown> = {}
  cyclic.self = cyclic
  const invalidValues = [
    1n,
    undefined,
    NaN,
    Infinity,
    new Date(0),
    new Map(),
    () => {},
    Symbol("invalid"),
    cyclic,
  ]
  for (const value of invalidValues) {
    const reserved = Object.fromEntries([["__proto__", value]])
    for (const patch of [reserved, { payload: reserved }, { payload: [{ nested: reserved }] }]) {
      const h = setup()
      const initial = h.core.read()
      expect(() => h.run("@n1", "setAttrs", patch)).toThrow(
        expect.objectContaining({ code: "invalid_arguments" }),
      )
      expect(() => h.run("@d1", "appendChild", { type: "body", attrs: patch })).toThrow(
        expect.objectContaining({ code: "invalid_arguments" }),
      )
      expect(h.dispatch).not.toHaveBeenCalled()
      expect(h.core.read()).toEqual(initial)
    }
  }
})

test("valid reserved JSON keys and shared objects remain serializable after patches and creation", () => {
  const shared = JSON.parse('{"__proto__":[null,true,1,{"__proto__":"data"}]}')
  const payload = { first: shared, second: shared }
  const h = setup()
  h.run("@n1", "setAttrs", { payload })
  h.run("@d1", "appendChild", { type: "body", attrs: { payload } })
  const result = JSON.parse(JSON.stringify(h.core.read()))
  expect(result.document.content[0].attrs.payload).toEqual(payload)
  expect(result.document.content[1].attrs.payload).toEqual(payload)
  expect(Object.hasOwn(result.document.content[0].attrs.payload.first, "__proto__")).toBe(true)
})

test("attribute validation uses inherited declarations captured by the runtime schema", () => {
  const attrs: Record<string, { default: string; validate: string }> = {}
  Object.setPrototypeOf(attrs, { inherited: { default: "base", validate: "string" } })
  const inheritedSchema = new Schema({
    nodes: { doc: { content: "paragraph+" }, paragraph: { content: "text*", attrs }, text: {} },
  })
  const source = inheritedSchema.node("doc", null, [inheritedSchema.node("paragraph")])
  const h = setup(source, [createDocumentTool(), createParagraphTool(), createTextTool()])
  h.run("@n1", "setAttrs", { inherited: "changed" })
  h.run("@d1", "appendChild", { type: "paragraph", attrs: { inherited: "new" } })
  expect(h.state().doc.firstChild!.attrs.inherited).toBe("changed")
  expect(h.state().doc.lastChild!.attrs.inherited).toBe("new")
  expect(() => h.run("@n1", "setAttrs", { inherited: 42 })).toThrow(
    expect.objectContaining({ code: "invalid_attributes" }),
  )
})

test("creation validates declared attributes, required values, and child content", () => {
  const h = setup()
  const initial = h.core.read()
  for (const args of [
    { type: "body", attrs: { missing: true } },
    { type: "body", attrs: { align: "bad" } },
    { type: "body", text: "x", content: [] },
    { type: "body", marks: [{ type: "strong" }] },
    { type: "section" },
    { type: "text", text: "" },
  ]) {
    expect(() => h.run("@d1", "appendChild", args)).toThrow()
    expect(h.core.read()).toEqual(initial)
  }
  expect(() => h.run("@n1", "appendChild", { type: "mention", attrs: { id: "u1" } })).toThrow(
    expect.objectContaining({ code: "invalid_node_creation" }),
  )
  h.run("@n1", "appendChild", { type: "mention", attrs: { id: "u1", label: "Ada" } })
  expect(h.state().doc.child(0).lastChild!.attrs).toEqual({ id: "u1", label: "Ada" })
})

test("schema placement and required-child deletion never add filler or lift content", () => {
  const h = setup()
  const initial = h.core.read()
  for (const [target, args] of [
    ["@n1", { type: "body", text: "bad" }],
    ["@d1", { type: "text", text: "bad" }],
  ] as const) {
    expect(() => h.run(target, "appendChild", args)).toThrow(
      expect.objectContaining({ code: "invalid_placement" }),
    )
    expect(h.core.read()).toEqual(initial)
  }
  expect(() => h.run("@n1", "remove")).toThrow(
    expect.objectContaining({ code: "invalid_placement" }),
  )
  expect(h.dispatch).not.toHaveBeenCalled()
  const removable = setup(article(body("A"), body("B")))
  removable.run("@n1", "remove")
  expect(removable.state().doc.textContent).toBe("B")
  const nested = setup(article(schema.node("section", null, [body("Only")])))
  expect(() => nested.run("@n2", "remove")).toThrow(
    expect.objectContaining({ code: "invalid_placement" }),
  )
})

test("receiver permission is checked before creation and requested-type permission has no fallback", () => {
  const execute = vi.fn(({ type }: { type: typeof schema.nodes.body }) => type!.create())
  const creator = defineNodeCreation({ input: z.strictObject({}), execute })
  const noAppend = defineNodeTool({
    type: "body",
    extends: createParagraphTool("body"),
    operations: { appendChild: false },
  })
  const h = setup(undefined, [
    createDocumentTool("article"),
    noAppend,
    defineNodeTool({ type: "mention", create: creator }),
  ])
  expect(() => h.run("@n1", "appendChild", { type: "mention" })).toThrow(
    expect.objectContaining({ code: "operation_not_available" }),
  )
  expect(execute).not.toHaveBeenCalled()
  expect(() => h.run("@d1", "appendChild", { type: "section" })).toThrow(
    expect.objectContaining({ code: "unregistered_type" }),
  )
  const disabled = setup(
    undefined,
    documentOperations.map((tool) =>
      tool.type === "body" ? defineNodeTool({ type: "body", extends: tool, create: false }) : tool,
    ),
  )
  expect(() => disabled.run("@d1", "appendChild", { type: "body", text: "bad" })).toThrow(
    expect.objectContaining({ code: "creation_not_available" }),
  )
  expect(h.dispatch).not.toHaveBeenCalled()
  expect(disabled.dispatch).not.toHaveBeenCalled()
})

test("nested descriptors and text shorthand both honor disabled child creators", () => {
  const h = setup(
    undefined,
    documentOperations.map((tool) =>
      tool.type === "text" ? defineNodeTool({ type: "text", extends: tool, create: false }) : tool,
    ),
  )
  const initial = h.core.read()
  for (const args of [
    { type: "body", text: "bad" },
    { type: "body", content: [{ type: "text", text: "bad" }] },
    { type: "section", content: [{ type: "body", text: "bad" }] },
  ])
    expect(() => h.run("@d1", "appendChild", args)).toThrow(
      expect.objectContaining({ code: "creation_not_available" }),
    )
  expect(h.core.read()).toEqual(initial)
  expect(h.dispatch).not.toHaveBeenCalled()
})

test("custom child creators receive the immediate parent and transform nested text", () => {
  const execute = vi.fn(
    (
      { state, parent, position }: { state: EditorState; parent: Node; position: number | null },
      { text }: { text: string },
    ) => {
      expect(parent.type.name).toBe("body")
      expect(position).toBeNull()
      return state.schema.text(text.toUpperCase())
    },
  )
  const text = defineNodeTool({
    type: "text",
    extends: createTextTool(),
    create: defineNodeCreation({ input: z.strictObject({ text: z.string() }), execute }),
  })
  const h = setup(
    undefined,
    documentOperations.map((tool) => (tool.type === "text" ? text : tool)),
  )
  h.run("@d1", "appendChild", {
    type: "section",
    content: [
      { type: "body", text: "Ada" },
      { type: "body", content: [{ type: "text", text: "Egan" }] },
    ],
  })
  expect(h.state().doc.lastChild!.textContent).toBe("ADAEGAN")
  expect(execute).toHaveBeenCalledTimes(2)
})

test("specialized nodes can require custom creation and actions while removing attribute edits", () => {
  const create = defineNodeCreation({
    input: z.strictObject({ owner: z.string().min(1) }),
    execute({ type, parent, position }) {
      expect(parent.type.name).toBe("article")
      expect(position).toBe(7)
      return type.create({ status: "pending" })
    },
  })
  const approve = defineNodeOperation({
    input: z.strictObject({}),
    execute({ state, receiver }) {
      return state.tr.setNodeAttribute(receiver.position!, "status", "approved")
    },
  })
  const card = defineNodeTool({
    type: "approval_card",
    extends: genericNode,
    create,
    operations: { setAttrs: false, approve },
  })
  const h = setup(undefined, [...documentOperations, card])
  h.run("@d1", "appendChild", { type: "approval_card", owner: "Ada" })
  const ref = h.core.read().document.content![1]!.$ref
  expect(() => h.run(ref, "setAttrs", { status: "approved" })).toThrow(
    expect.objectContaining({ code: "operation_not_available" }),
  )
  h.run(ref, "approve")
  expect(h.state().doc.lastChild!.attrs.status).toBe("approved")
})

test("edge text insertion uses text creation, inherits marks, and keeps empty edits as no-ops", () => {
  const source = article(schema.node("body", null, schema.text("Hello", [schema.mark("strong")])))
  const h = setup(source)
  h.run("@n2", "insertText", { edge: "end", text: "!" })
  expect(h.state().doc.firstChild!.firstChild!.text).toBe("Hello!")
  expect(h.state().doc.firstChild!.firstChild!.marks[0]!.type.name).toBe("strong")
  const initial = h.core.read()
  h.run("@n1", "insertText", { edge: "end", text: "" })
  expect(h.core.read()).toEqual(initial)
  expect(() => h.run("@n2", "setAttrs", {})).toThrow(
    expect.objectContaining({ code: "operation_not_available" }),
  )
  expect(() => h.run("@n1", "insertText", { edge: "before", text: "bad" })).toThrow(
    expect.objectContaining({ code: "not_applicable" }),
  )
  const customText = defineNodeTool({
    type: "text",
    extends: createTextTool(),
    create: defineNodeCreation({
      input: z.strictObject({ text: z.string() }),
      execute({ state }, { text }) {
        return state.schema.text(text.toUpperCase(), [state.schema.marks.strong!.create()])
      },
    }),
  })
  const custom = setup(
    undefined,
    documentOperations.map((tool) => (tool.type === "text" ? customText : tool)),
  )
  custom.run("@n1", "insertText", { edge: "end", text: "Ada" })
  expect(custom.state().doc.firstChild!.lastChild!.text).toBe("ADA")
  expect(custom.state().doc.firstChild!.lastChild!.marks[0]!.type.name).toBe("strong")
})

test("atoms keep marks and references on attribute edits, while generic interior editing fails", () => {
  const mention = schema.node("mention", { id: "u1", label: "Ada" }, undefined, [
    schema.mark("strong"),
  ])
  const box = schema.node("box", null, schema.text("inside"))
  const h = setup(article(schema.node("body", null, [mention, box])))
  h.core.dispatchOperations(
    [
      { target: "@n2", operation: "setAttrs", args: { label: "Aidan" } },
      { target: "@n2", operation: "setAttrs", args: { id: "u2" } },
    ],
    h.core.read(),
  )
  expect(h.state().doc.firstChild!.firstChild!.attrs).toEqual({ id: "u2", label: "Aidan" })
  expect(h.state().doc.firstChild!.firstChild!.marks[0]!.type.name).toBe("strong")
  for (const operation of ["appendChild", "prependChild", "insertText"]) {
    const args =
      operation === "insertText" ? { edge: "end", text: "bad" } : { type: "text", text: "bad" }
    expect(() => h.run("@n3", operation, args)).toThrow(
      expect.objectContaining({ code: "not_applicable" }),
    )
  }
  const customAppend = defineNodeOperation({
    input: z.strictObject({ text: z.string() }),
    execute({ state, receiver, createNode }, args) {
      const position = receiver.contentTo!
      return state.tr.insert(
        position,
        createNode("text", args, { parent: receiver.node, position }),
      )
    },
  })
  const custom = setup(
    article(schema.node("body", null, [box])),
    documentOperations.map((tool) =>
      tool.type === "box"
        ? defineNodeTool({ type: "box", extends: tool, operations: { appendChild: customAppend } })
        : tool,
    ),
  )
  custom.run("@n2", "appendChild", { text: "!" })
  expect(custom.state().doc.firstChild!.firstChild!.textContent).toBe("inside!")
})

test.each(["mention", "box"])(
  "exterior text insertion beside %s preserves the atom and its batch reference",
  (type) => {
    const atom =
      type === "mention"
        ? schema.node("mention", { id: "u1", label: "Ada" })
        : schema.node("box", null, schema.text("inside"))
    const nodeTools = documentOperations.map((tool) =>
      tool.type === type ? defineNodeTool({ type, extends: genericNode }) : tool,
    )
    const h = setup(article(schema.node("body", null, [atom])), nodeTools)
    h.core.dispatchOperations(
      [
        { target: "@n2", operation: "insertText", args: { edge: "before", text: "L" } },
        { target: "@n2", operation: "insertText", args: { edge: "after", text: "R" } },
      ],
      h.core.read(),
    )
    expect(h.state().doc.firstChild!.textContent).toBe(`L${atom.textContent}R`)
    expect(h.state().doc.firstChild!.child(1).eq(atom)).toBe(true)
    const ref = h.core
      .read()
      .document.content![0]!.content!.find((node) => node.type === type)!.$ref
    for (const edge of ["start", "end"]) {
      expect(() => h.run(ref, "insertText", { edge, text: "bad" })).toThrow(
        expect.objectContaining({ code: "not_applicable" }),
      )
    }
    expect(h.dispatch).toHaveBeenCalledOnce()
  },
)

test("atom exterior text insertion still rejects block-only parent positions", () => {
  const h = setup(article(schema.node("approval_card")), [
    ...documentOperations,
    defineNodeTool({ type: "approval_card", extends: genericNode }),
  ])
  for (const edge of ["before", "after"]) {
    expect(() => h.run("@n1", "insertText", { edge, text: "bad" })).toThrow(
      expect.objectContaining({ code: "not_applicable" }),
    )
  }
  expect(h.dispatch).not.toHaveBeenCalled()
})

test("a later placement failure discards earlier attribute and creation changes", () => {
  const h = setup()
  const initial = h.core.read()
  const calls: OperationCall[] = [
    { target: "@n1", operation: "setAttrs", args: { note: "staged" } },
    { target: "@d1", operation: "appendChild", args: { type: "body", text: "staged" } },
    { target: "@n1", operation: "appendChild", args: { type: "body", text: "bad" } },
  ]
  expect(() => h.core.dispatchOperations(calls, initial)).toThrow(
    expect.objectContaining({
      index: 2,
      cause: expect.objectContaining({ code: "invalid_placement" }),
    }),
  )
  expect(h.core.read()).toEqual(initial)
  expect(h.dispatch).not.toHaveBeenCalled()
})

test("creators must return the requested type and cannot use a foreign parent", () => {
  const wrong = defineNodeTool({
    type: "section",
    extends: genericNode,
    create: defineNodeCreation({ input: z.strictObject({}), execute: () => body() }),
  })
  const h = setup(
    undefined,
    documentOperations.map((tool) => (tool.type === "section" ? wrong : tool)),
  )
  expect(() => h.run("@d1", "appendChild", { type: "section" })).toThrow(
    expect.objectContaining({ code: "invalid_node_creation" }),
  )
  expect(h.dispatch).not.toHaveBeenCalled()
  const foreignSchema = new Schema({ nodes: { doc: { content: "text*" }, text: {} } })
  const foreignParent = foreignSchema.node("doc")
  const badLocation = defineNodeOperation({
    input: z.strictObject({ foreign: z.boolean() }),
    execute({ state, receiver, createNode }, { foreign }) {
      createNode(
        "body",
        {},
        { parent: foreign ? foreignParent : receiver.node, position: foreign ? null : 0 },
      )
      return state.tr
    },
  })
  const locations = setup(
    undefined,
    documentOperations.map((tool) =>
      tool.type === "body"
        ? defineNodeTool({ type: "body", extends: tool, operations: { badLocation } })
        : tool,
    ),
  )
  for (const foreign of [true, false]) {
    expect(() => locations.run("@n1", "badLocation", { foreign })).toThrow(
      expect.objectContaining({ code: "invalid_creation_location" }),
    )
  }
  expect(locations.dispatch).not.toHaveBeenCalled()
})

test("generic operations work with a host using CommonJS ProseMirror exports", () => {
  const require = createRequire(import.meta.url)
  const { Schema } = require("prosemirror-model")
  const { EditorState } = require("prosemirror-state")
  const hostSchema = new Schema({
    nodes: {
      doc: { content: "paragraph+" },
      paragraph: { content: "text*", attrs: { note: { default: "" } } },
      text: {},
    },
  })
  let state = EditorState.create({ schema: hostSchema })
  const core = createCore({
    getState: () => state,
    nodeTools: [createDocumentTool(), createParagraphTool(), createTextTool()],
    dispatchTransaction: (transaction) => {
      state = state.apply(transaction)
    },
  })
  core.dispatchOperations(
    [
      { target: "@n1", operation: "setAttrs", args: { note: "changed" } },
      { target: "@n1", operation: "insertText", args: { edge: "end", text: "Hello" } },
      { target: "@d1", operation: "appendChild", args: { type: "paragraph", text: "Ada" } },
    ],
    core.read(),
  )
  expect(state.doc.textContent).toBe("HelloAda")
  expect(state.doc.firstChild.attrs.note).toBe("changed")
})
