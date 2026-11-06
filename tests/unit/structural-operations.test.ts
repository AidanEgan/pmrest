import { createTestCore as createCore } from "../helpers/document-operations.js"
import { createRequire } from "node:module"
import { EditorState } from "prosemirror-state"
import type { Node } from "prosemirror-model"
import { Schema } from "prosemirror-model"
import { expect, test, vi } from "vitest"
import * as z from "zod"
import { defineNodeTool, defineNodeCreation, defineNodeOperation } from "@pmrest/core"
import type { NodeCreationContext, NodeToolDefinition, OperationCall } from "@pmrest/core"
import {
  createDocumentTool,
  createParagraphTool,
  createTextTool,
  createImageTool,
  createHeadingTool,
  createBlockquoteTool,
} from "@pmrest/tools-basic/nodes"
import { alternateNames, defaultNames } from "../fixtures/basic-definitions.js"
import { structuralDefinitions, structuralNodes } from "../fixtures/structural-definitions.js"

function setup(
  f = structuralDefinitions(),
  document: Node = f.build.doc(f.build.p("One"), f.build.p("Two")),
  documentOperations: readonly NodeToolDefinition[] = f.nodeTools,
) {
  let state = EditorState.create({ doc: document })
  const dispatch = vi.fn((tr) => {
    state = state.apply(tr)
  })
  const core = createCore({
    getState: () => state,
    dispatchTransaction: dispatch,
    nodeTools: documentOperations,
    markTools: f.markTools,
  })
  const read = () => core.read()
  const edit = (target: string, operation: string, args: unknown = {}) =>
    core.dispatchOperation({ target, operation, args }, read())
  const refs = (type: string) => structuralNodes(read(), type).map((node) => node.$ref)
  return { core, read, edit, refs, dispatch, state: () => state }
}

test.each(["single", "batch"] as const)(
  "structural operations support CommonJS ProseMirror hosts (%s)",
  (mode) => {
    const require = createRequire(import.meta.url)
    const { Schema: HostSchema }: typeof import("prosemirror-model") = require("prosemirror-model")
    const {
      EditorState: HostEditorState,
    }: typeof import("prosemirror-state") = require("prosemirror-state")
    const schema = new HostSchema({
      nodes: {
        doc: { content: "block+" },
        paragraph: { group: "block", content: "inline*", attrs: { id: { default: null } } },
        heading: {
          group: "block",
          content: "inline*",
          attrs: { id: { default: null }, level: { default: 1 } },
        },
        blockquote: { group: "block", content: "block+", attrs: { cite: { default: null } } },
        image: { group: "inline", inline: true, attrs: { src: {}, alt: { default: null } } },
        text: { group: "inline" },
      },
      marks: { strong: {} },
    })
    const strong = schema.mark("strong")
    const first = schema.node("paragraph", { id: "kept" }, [
      schema.text("Hello", [strong]),
      schema.node("image", { src: "/assets/x" }, undefined, [strong]),
    ])
    const second = schema.node("paragraph", null, schema.text("Other"))
    let state = HostEditorState.create({ doc: schema.node("doc", null, [first, second]) })
    const dispatch = vi.fn((transaction) => {
      state = state.apply(transaction)
    })
    const core = createCore({
      getState: () => state,
      dispatchTransaction: dispatch,
      nodeTools: [
        createDocumentTool(),
        createParagraphTool(),
        createTextTool(),
        createImageTool(),
        createHeadingTool(),
        createBlockquoteTool(),
      ],
    })
    let view = core.read()
    const paragraphs = structuralNodes(view, "paragraph")
    const call = {
      target: paragraphs[0]!.$ref,
      operation: "wrap",
      args: {
        type: "blockquote",
        args: { attrs: { cite: "source" } },
        targets: paragraphs.map((node) => ({ ref: node.$ref })),
      },
    }
    if (mode === "single") core.dispatchOperation(call, view)
    else core.dispatchOperations([call], view)
    expect(state.doc).toEqual(
      schema.node("doc", null, schema.node("blockquote", { cite: "source" }, [first, second])),
    )
    view = core.read()
    const [one, two] = structuralNodes(view, "paragraph")
    const image = structuralNodes(view, "image")[0]!
    core.dispatchOperations(
      [
        {
          target: one!.$ref,
          operation: "convertTo",
          args: { type: "heading", args: { attrs: { level: 2 } } },
        },
        { target: image.$ref, operation: "setAttrs", args: { alt: "retained" } },
        { target: two!.$ref, operation: "lift", args: {} },
        {
          target: one!.content![0]!.$ref,
          operation: "insertText",
          args: { edge: "end", text: "!" },
        },
      ],
      view,
    )
    expect(state.doc).toEqual(
      schema.node("doc", null, [
        schema.node(
          "blockquote",
          { cite: "source" },
          schema.node("heading", { id: "kept", level: 2 }, [
            schema.text("Hello!", [strong]),
            schema.node("image", { src: "/assets/x", alt: "retained" }, undefined, [strong]),
          ]),
        ),
        second,
      ]),
    )
    expect(dispatch).toHaveBeenCalledTimes(2)
  },
)

for (const names of [defaultNames, alternateNames]) {
  test(`${names.doc}: creates, wraps, lifts, and converts with host schema names and discovery`, () => {
    const f = structuralDefinitions(names, names === defaultNames ? "blockquote" : "quotation")
    const { doc, p } = f.build
    const marked = f.schema.text("One", [f.schema.marks[names.bold]!.create()])
    const h = setup(f, doc(p({ id: "first" }, marked), p("Two"), p("Three")))
    const initial = h.read()
    const paragraphs = structuralNodes(initial, names.paragraph)
    expect(h.core.readNodeType(f.quote).tool.create).not.toBeNull()
    const methods = h.core.readOperations(paragraphs[0]!.$ref, initial).tool.operations
    expect(methods.map((op) => op.name)).toEqual(
      expect.arrayContaining(["wrap", "lift", "convertTo"]),
    )
    expect(methods.find((op) => op.name === "wrap")!.inputSchema).toMatchObject({
      required: ["type"],
      properties: { targets: { type: "array", minItems: 1 } },
    })
    h.core.dispatchOperations(
      [
        {
          target: paragraphs[0]!.$ref,
          operation: "wrap",
          args: {
            type: f.quote,
            args: { attrs: { cite: "source" } },
            targets: paragraphs.slice(0, 2).map((node) => ({ ref: node.$ref })),
          },
        },
        { target: paragraphs[1]!.$ref, operation: "insertText", args: { edge: "end", text: "!" } },
      ],
      initial,
    )
    expect(h.state().doc).toEqual(
      doc(f.build.q({ cite: "source" }, p({ id: "first" }, marked), p("Two!")), p("Three")),
    )
    h.edit(h.refs(names.paragraph)[0]!, "convertTo", {
      type: names.heading,
      args: { attrs: { level: 2 } },
    })
    expect(structuralNodes(h.read(), names.heading)[0]).toMatchObject({
      attrs: { id: "first", level: 2 },
      content: [{ text: "One", marks: [{ type: names.bold }] }],
    })
    const view = h.read()
    const heading = structuralNodes(view, names.heading)[0]!
    const second = structuralNodes(view, names.paragraph)[0]!
    h.core.dispatchOperations(
      [
        {
          target: heading.$ref,
          operation: "lift",
          args: { targets: [{ ref: heading.$ref }, { ref: second.$ref }] },
        },
        { target: second.$ref, operation: "insertText", args: { edge: "end", text: "?" } },
      ],
      view,
    )
    expect(h.state().doc.child(0).type.name).toBe(names.heading)
    expect(h.state().doc.child(1).textContent).toBe("Two!?")
    expect(h.refs(f.quote)).toEqual([])
    h.edit("@d1", "appendChild", {
      type: f.quote,
      attrs: { cite: "new" },
      content: [{ type: names.paragraph, text: "New quote" }],
    })
    expect(h.state().doc.lastChild!.textContent).toBe("New quote")
  })
}

test("partial lifts split the wrapper and preserve only exact descendants", () => {
  const f = structuralDefinitions()
  const { doc, q, p } = f.build
  const h = setup(f, doc(q({ cite: "kept" }, p("Before"), p("Move"), p("After"))))
  const view = h.read()
  const [before, move, after] = structuralNodes(view, "paragraph")
  h.core.dispatchOperations(
    [
      { target: move!.$ref, operation: "lift", args: {} },
      { target: before!.$ref, operation: "insertText", args: { edge: "end", text: "!" } },
      { target: after!.$ref, operation: "insertText", args: { edge: "end", text: "?" } },
      { target: move!.$ref, operation: "insertText", args: { edge: "end", text: "!" } },
    ],
    view,
  )
  expect(h.state().doc).toEqual(
    doc(q({ cite: "kept" }, p("Before!")), p("Move!"), q({ cite: "kept" }, p("After?"))),
  )
})

test("replacement and split wrapper references fail and roll back the batch", () => {
  const f = structuralDefinitions()
  const { doc, q, p } = f.build
  for (const operation of ["lift", "convertTo"] as const) {
    const h = setup(f, doc(q(p("Before"), p("Move"), p("After"))))
    const view = h.read()
    const receiver =
      operation === "lift"
        ? structuralNodes(view, "paragraph")[1]!
        : structuralNodes(view, "paragraph")[0]!
    const lost = operation === "lift" ? structuralNodes(view, "blockquote")[0]! : receiver
    expect(() =>
      h.core.dispatchOperations(
        [
          {
            target: receiver.$ref,
            operation,
            args: operation === "lift" ? {} : { type: "heading" },
          },
          { target: lost.$ref, operation: "setAttrs", args: {} },
        ],
        view,
      ),
    ).toThrow(expect.objectContaining({ index: 1 }))
    expect(h.read()).toEqual(view)
    expect(h.dispatch).not.toHaveBeenCalled()
  }
})

test("conversion keeps descendant and mark references, including non-text atoms", () => {
  const f = structuralDefinitions()
  const { doc, p, img } = f.build
  const text = f.schema.text("Text", [f.schema.marks.bold!.create()])
  const h = setup(f, doc(p({ id: "same" }, text, img({ src: "/assets/x" }))))
  const view = h.read()
  const paragraph = structuralNodes(view, "paragraph")[0]!
  const image = structuralNodes(view, "image")[0]!
  h.core.dispatchOperations(
    [
      {
        target: paragraph.$ref,
        operation: "convertTo",
        args: { type: "heading", args: { attrs: { level: 2 } } },
      },
      { target: image.$ref, operation: "setAttrs", args: { alt: "Kept" } },
      { target: paragraph.content![0]!.marks![0]!.$ref, operation: "remove", args: {} },
      {
        target: paragraph.content![0]!.$ref,
        operation: "insertText",
        args: { edge: "end", text: "!" },
      },
    ],
    view,
  )
  expect(h.state().doc).toEqual(
    doc(f.build.h({ id: "same", level: 2 }, "Text!", img({ src: "/assets/x", alt: "Kept" }))),
  )
})

test("failed inputs, incompatible content, and marks never dispatch or strip data", () => {
  const f = structuralDefinitions()
  const { doc, p, img } = f.build
  const h = setup(
    f,
    doc(
      p(f.schema.text("Bold", [f.schema.marks.bold!.create()]), img({ src: "/assets/x" })),
      p("Other"),
      p("Last"),
    ),
  )
  const view = h.read()
  const [a, b, c] = structuralNodes(view, "paragraph")
  const failures: OperationCall[] = [
    { target: a!.$ref, operation: "convertTo", args: { type: "code_block" } },
    {
      target: a!.$ref,
      operation: "convertTo",
      args: { type: "heading", args: { attrs: { level: 4 } } },
    },
    { target: a!.$ref, operation: "convertTo", args: { type: "heading", args: { text: "drop" } } },
    { target: a!.$ref, operation: "wrap", args: { type: "heading_box" } },
    { target: a!.$ref, operation: "wrap", args: { type: "missing" } },
    {
      target: a!.$ref,
      operation: "wrap",
      args: { type: "blockquote", args: { attrs: { undeclared: true } } },
    },
    { target: a!.$ref, operation: "wrap", args: { type: "blockquote", targets: [] } },
    {
      target: a!.$ref,
      operation: "wrap",
      args: { type: "blockquote", targets: [{ ref: a!.$ref }, { ref: c!.$ref }] },
    },
    {
      target: a!.$ref,
      operation: "wrap",
      args: { type: "blockquote", targets: [{ ref: b!.$ref }, { ref: a!.$ref }] },
    },
    { target: a!.$ref, operation: "lift", args: {} },
    {
      target: a!.$ref,
      operation: "convertTo",
      args: { type: "image", args: { attrs: { src: "/assets/x" } } },
    },
  ]
  for (const call of failures) {
    expect(() => h.core.dispatchOperation(call, view)).toThrow()
    expect(h.read()).toEqual(view)
  }
  expect(h.dispatch).not.toHaveBeenCalled()
})

test("isolating boundaries, atoms, inline receivers, and root have explicit applicability", () => {
  const f = structuralDefinitions()
  const { doc, p, island, card } = f.build
  const h = setup(f, doc(island(p("Inside")), card(p("Opaque")), p("Outside")))
  h.edit(h.refs("paragraph")[0]!, "wrap", { type: "blockquote" })
  h.edit(h.refs("paragraph")[0]!, "convertTo", { type: "heading" })
  expect(() => h.edit(h.refs("heading")[0]!, "lift")).not.toThrow()
  expect(() => h.edit(h.refs("heading")[0]!, "lift")).toThrow(
    expect.objectContaining({ code: "not_applicable" }),
  )
  for (const operation of ["wrap", "lift", "convertTo"]) {
    for (const ref of ["@d1", h.refs("island")[0]!, h.refs("paragraph")[0]!]) {
      expect(() =>
        h.edit(ref, operation, operation === "lift" ? {} : { type: "blockquote" }),
      ).toThrow()
    }
  }
  h.edit(h.refs("card")[0]!, "wrap", { type: "blockquote" })
  h.edit(h.refs("card")[0]!, "lift")
  expect(() => h.edit(h.refs("card")[0]!, "convertTo", { type: "blockquote" })).toThrow()
  const text = structuralNodes(h.read(), "text")[0]!
  expect(
    h.core.readOperations(text.$ref, h.read()).tool.operations.map((op) => op.name),
  ).not.toContain("wrap")
  expect(h.core.readOperations("@d1", h.read()).tool.operations.map((op) => op.name)).not.toContain(
    "convertTo",
  )
})

test("destination creators remain authoritative and structural content cannot be replaced", () => {
  const f = structuralDefinitions()
  const { doc, p } = f.build
  const create = vi.fn(
    ({ type, source }: NodeCreationContext, { approval }: { approval: string }) => {
      if (approval !== "yes") throw new Error("Approval required")
      return type.create({ level: 3 }, source?.kind === "convert" ? source.node.content : [])
    },
  )
  const restricted = defineNodeTool({
    type: "heading",
    extends: createHeadingTool(),
    create: defineNodeCreation({
      input: z.strictObject({ approval: z.string() }),
      execute: create,
    }),
  })
  const h = setup(
    f,
    doc(p("Keep")),
    f.nodeTools.map((tool) => (tool.type === "heading" ? restricted : tool)),
  )
  const ref = h.refs("paragraph")[0]!
  expect(() => h.edit(ref, "convertTo", { type: "heading" })).toThrow()
  expect(() => h.edit(ref, "convertTo", { type: "heading", args: { approval: "no" } })).toThrow(
    /Approval/,
  )
  h.core.dispatchOperations([
    {
      operation: "convertTo",
      target: ref,
      alias: "$heading",
      args: { type: "heading", args: { approval: "yes" } },
    },
    { operation: "insertText", target: "$heading", args: { edge: "end", text: "!" } },
  ])
  expect(create).toHaveBeenCalledTimes(2)
  expect(h.state().doc).toEqual(doc(f.build.h({ level: 3 }, "Keep!")))
  for (const creator of [
    false,
    defineNodeCreation({
      input: z.strictObject({}),
      execute: ({ type }) => type.create(null, f.schema.text("replacement")),
    }),
  ] as const) {
    const tool = defineNodeTool({ type: "heading", extends: createHeadingTool(), create: creator })
    const blocked = setup(
      f,
      doc(p("Keep")),
      f.nodeTools.map((base) => (base.type === "heading" ? tool : base)),
    )
    const original = blocked.read()
    expect(() =>
      blocked.edit(blocked.refs("paragraph")[0]!, "convertTo", { type: "heading" }),
    ).toThrow()
    expect(blocked.read()).toEqual(original)
    expect(blocked.dispatch).not.toHaveBeenCalled()
  }
  const quote = defineNodeTool({
    type: "blockquote",
    extends: createBlockquoteTool(),
    create: false,
  })
  const blocked = setup(
    f,
    doc(p("Keep")),
    f.nodeTools.map((base) => (base.type === "blockquote" ? quote : base)),
  )
  expect(() => blocked.edit(blocked.refs("paragraph")[0]!, "wrap", { type: "blockquote" })).toThrow(
    expect.objectContaining({ code: "creation_not_available" }),
  )
})

test("lift only considers the immediate outer parent and conversion respects parent constraints", () => {
  const f = structuralDefinitions()
  const h = setup(f, f.build.doc(f.build.tight(f.build.q(f.build.h("Heading")))))
  expect(() => h.edit(h.refs("heading")[0]!, "lift")).toThrow(
    expect.objectContaining({ code: "invalid_placement" }),
  )
  const other = setup(f, f.build.doc(f.build.tight(f.build.p("Text"))))
  expect(() => other.edit(other.refs("paragraph")[0]!, "convertTo", { type: "heading" })).toThrow(
    expect.objectContaining({ code: "invalid_placement" }),
  )
})

test("conversion preserves shared attributes and newlines, patches destination fields, and omits source-only fields", () => {
  const f = structuralDefinitions()
  const h = setup(f, f.build.doc(f.build.h({ id: "original", level: 2 }, "Line\nTwo")))
  h.edit(h.refs("heading")[0]!, "convertTo", {
    type: "paragraph",
    args: { attrs: { note: "new", id: "patched" } },
  })
  expect(h.state().doc).toEqual(f.build.doc(f.build.p({ id: "patched", note: "new" }, "Line\nTwo")))
  const view = h.read()
  const p = structuralNodes(view, "paragraph")[0]!
  h.core.dispatchOperations(
    [
      {
        target: p.$ref,
        operation: "convertTo",
        args: { type: "paragraph", args: { attrs: { note: "same type" } } },
      },
      { target: p.$ref, operation: "insertText", args: { edge: "end", text: "!" } },
    ],
    view,
  )
  expect(h.state().doc).toEqual(
    f.build.doc(f.build.p({ id: "patched", note: "same type" }, "Line\nTwo!")),
  )
})

test("code conversion rejects disallowed marks even with text-only content", () => {
  const f = structuralDefinitions()
  const h = setup(f, f.build.doc(f.build.p(f.schema.text("Bold", [f.schema.marks.bold!.create()]))))
  const initial = h.read()
  expect(() => h.edit(h.refs("paragraph")[0]!, "convertTo", { type: "code_block" })).toThrow()
  expect(h.read()).toEqual(initial)
  expect(h.dispatch).not.toHaveBeenCalled()
})

test("shared conversion attributes use the compiled schema, including inherited and reserved declarations", () => {
  const f = structuralDefinitions()
  const headingAttrs = { level: { default: 1 } }
  Object.setPrototypeOf(headingAttrs, { id: { default: null }, toString: { default: null } })
  const schema = new Schema({
    nodes: f.schema.spec.nodes
      .update("heading", { ...f.schema.nodes.heading!.spec, attrs: headingAttrs })
      .update("paragraph", {
        ...f.schema.nodes.paragraph!.spec,
        attrs: { id: { default: null }, toString: { default: null } },
      }),
    marks: f.schema.spec.marks,
  })
  const h = setup(
    f,
    schema.node(
      "doc",
      null,
      schema.node("paragraph", { id: "shared", toString: "reserved" }, schema.text("Keep")),
    ),
  )
  h.edit(h.refs("paragraph")[0]!, "convertTo", { type: "heading", args: { attrs: { level: 2 } } })
  expect(h.state().doc.firstChild!.attrs).toEqual({ id: "shared", toString: "reserved", level: 2 })
})

test("structural creation keeps block marks and never reruns existing child creators", () => {
  const f = structuralDefinitions()
  const marked = f.build.p({ id: "block" }, "Keep").mark([f.schema.marks.bold!.create()])
  const withoutTextCreator = f.nodeTools.filter((tool) => tool.type !== "text")
  const h = setup(f, f.build.doc(marked), withoutTextCreator)
  h.edit(h.refs("paragraph")[0]!, "wrap", { type: "blockquote" })
  h.edit(h.refs("paragraph")[0]!, "convertTo", { type: "heading" })
  expect(h.state().doc.child(0).child(0).marks).toEqual(marked.marks)
  h.edit(h.refs("heading")[0]!, "lift")
  expect(h.state().doc.child(0).marks).toEqual(marked.marks)
  const losesMarks = defineNodeTool({
    type: "heading",
    extends: createHeadingTool(),
    create: defineNodeCreation({
      input: z.strictObject({}),
      execute: ({ type, source }) =>
        type.create(null, source?.kind === "convert" ? source.node.content : []),
    }),
  })
  const blocked = setup(
    f,
    f.build.doc(marked),
    f.nodeTools.map((tool) => (tool.type === "heading" ? losesMarks : tool)),
  )
  expect(() =>
    blocked.edit(blocked.refs("paragraph")[0]!, "convertTo", { type: "heading" }),
  ).toThrow(expect.objectContaining({ code: "content_not_preserved" }))
  expect(blocked.dispatch).not.toHaveBeenCalled()
})

test("wrap rejects altered content, forbidden placement, and non-sibling or duplicate targets", () => {
  const f = structuralDefinitions()
  const { doc, p, q, tight } = f.build
  const rewriting = defineNodeTool({
    type: "blockquote",
    extends: createBlockquoteTool(),
    create: defineNodeCreation({
      input: z.strictObject({}),
      execute: ({ type }) => type.create(null, p("Different")),
    }),
  })
  const h = setup(
    f,
    doc(p("Keep")),
    f.nodeTools.map((tool) => (tool.type === "blockquote" ? rewriting : tool)),
  )
  expect(() => h.edit(h.refs("paragraph")[0]!, "wrap", { type: "blockquote" })).toThrow(
    expect.objectContaining({ code: "content_not_preserved" }),
  )
  const placement = setup(f, doc(tight(p("Keep"))))
  expect(() => placement.edit(placement.refs("paragraph")[0]!, "wrap", { type: "island" })).toThrow(
    expect.objectContaining({ code: "invalid_placement" }),
  )
  const siblings = setup(f, doc(p("First"), q(p("Nested")), p("Last")))
  const [first, nested] = siblings.refs("paragraph")
  for (const refs of [
    [first!, first!],
    [first!, nested!],
  ])
    expect(() =>
      siblings.edit(first!, "wrap", { type: "blockquote", targets: refs.map((ref) => ({ ref })) }),
    ).toThrow(expect.objectContaining({ code: "invalid_targets" }))
  for (const target of ["@d1", "@m1", "@n999"])
    expect(() =>
      siblings.edit(first!, "lift", { targets: [{ ref: first! }, { ref: target }] }),
    ).toThrow()
  expect(siblings.dispatch).not.toHaveBeenCalled()
})

test("a structural target can use a different name for the receiver occurrence", () => {
  const f = structuralDefinitions()
  const name = defineNodeOperation({
    input: z.strictObject({}),
    results: { nodes: { node: { kind: "node" } }, primary: "node" },
    execute({ state, receiver }) {
      return { transaction: state.tr, results: { node: { kind: "node", path: receiver.path } } }
    },
  })
  const h = setup(
    f,
    undefined,
    f.nodeTools.map((tool) =>
      tool.type === "paragraph"
        ? defineNodeTool({ type: "paragraph", extends: tool, operations: { name } })
        : tool,
    ),
  )
  const [first, second] = h.refs("paragraph")
  h.core.dispatchOperations(
    [
      { operation: "name", target: first!, alias: "$first" },
      {
        operation: "wrap",
        target: "$first",
        args: { type: "blockquote", targets: [{ ref: first }, { ref: second }] },
      },
    ],
    h.read(),
  )
  expect(h.state().doc.childCount).toBe(1)
  expect(h.state().doc.firstChild?.type.name).toBe("blockquote")
  expect(h.state().doc.firstChild?.childCount).toBe(2)
})

test("insertion, wrapping, and conversion report their final occurrences", () => {
  const f = structuralDefinitions()
  const h = setup(f)
  h.core.dispatchOperations([
    { operation: "appendChild", alias: "$p", args: { type: "paragraph", text: "Three" } },
    {
      operation: "insertBefore",
      target: "$p",
      alias: "$before",
      args: { type: "paragraph", text: "Before" },
    },
    { operation: "wrap", target: "$p", alias: "$quote", args: { type: "blockquote" } },
    {
      operation: "prependChild",
      target: "$quote",
      alias: "$child",
      args: { type: "paragraph", text: "Start" },
    },
    { operation: "convertTo", target: "$child", alias: "$heading", args: { type: "heading" } },
    { operation: "insertText", target: "$heading", args: { edge: "end", text: "!" } },
    {
      operation: "insertAfter",
      target: "$before",
      alias: "$after",
      args: { type: "paragraph", text: "After" },
    },
    { operation: "insertText", target: "$after", args: { edge: "end", text: "!" } },
  ])
  expect(h.state().doc.toJSON()).toEqual(
    f.schema
      .node("doc", null, [
        f.build.p("One"),
        f.build.p("Two"),
        f.build.p("Before"),
        f.build.p("After!"),
        f.schema.node("blockquote", null, [
          f.schema.node("heading", null, f.schema.text("Start!")),
          f.build.p("Three"),
        ]),
      ])
      .toJSON(),
  )
  expect(h.dispatch).toHaveBeenCalledTimes(1)
})

test("inserted text aliases address the text run after adjacent text coalesces", () => {
  const h = setup()
  h.core.dispatchOperations([
    {
      operation: "appendChild",
      target: h.refs("paragraph")[0]!,
      alias: "$text",
      args: { type: "text", text: " more" },
    },
    { operation: "insertText", target: "$text", args: { edge: "end", text: "!" } },
  ])
  expect(h.state().doc.firstChild!.textContent).toBe("One more!")
  expect(h.dispatch).toHaveBeenCalledTimes(1)
})
