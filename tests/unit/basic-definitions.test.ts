import { createCore } from "@pmrest/core"
import { EditorState } from "prosemirror-state"
import { Schema } from "prosemirror-model"
import type { Node } from "prosemirror-model"
import { expect, test, vi } from "vitest"
import * as z from "zod"
import {
  defineNodeTool,
  defineMarkTool,
  defineNodeOperation,
  defineNodeCreation,
  defineMarkApplication,
} from "@pmrest/core"
import type { NodeToolDefinition, MarkToolDefinition } from "@pmrest/core"
import {
  createDocumentTool,
  createParagraphTool,
  createTextTool,
  createHeadingTool,
  createCodeBlockTool,
  createImageTool,
  createHardBreakTool,
  createHorizontalRuleTool,
} from "@pmrest/tools-basic/nodes"
import {
  createBoldTool,
  createItalicTool,
  createUnderlineTool,
  createStrikeTool,
  createInlineCodeTool,
  createLinkTool,
} from "@pmrest/tools-basic/marks"
import {
  basicDefinitions,
  defaultNames,
  alternateNames,
  basicNode,
} from "../fixtures/basic-definitions.js"

function setup(
  f = basicDefinitions(),
  document: Node = f.document(),
  nodeTools: readonly NodeToolDefinition[] = f.nodeTools,
  markTools: readonly MarkToolDefinition[] = f.markTools,
) {
  let state = EditorState.create({ doc: document })
  const dispatch = vi.fn((tr) => {
    state = state.apply(tr)
  })
  const core = createCore({
    getState: () => state,
    dispatchTransaction: dispatch,
    nodeTools,
    markTools,
  })
  const edit = (type: string, operation: string, args: unknown = {}) => {
    const view = core.read()
    core.dispatchOperation({ target: basicNode(view, type).$ref, operation, args }, view)
  }
  return { core, edit, dispatch, state: () => state }
}

test("factory defaults bind existing schema names and never install missing types", () => {
  const f = basicDefinitions()
  const nodeTools = [
    createDocumentTool(),
    createParagraphTool(),
    createTextTool(),
    createHeadingTool(),
    createCodeBlockTool(),
    createImageTool(),
    createHardBreakTool(),
    createHorizontalRuleTool(),
  ]
  const markTools = [
    createBoldTool(),
    createItalicTool(),
    createUnderlineTool(),
    createStrikeTool(),
    createInlineCodeTool(),
    createLinkTool(),
  ]
  const h = setup(f, f.document(), nodeTools, markTools)
  expect(h.core.listNodeTypes().nodes).toEqual(Object.keys(f.schema.nodes))
  expect(h.core.listMarkTypes().marks).toEqual(Object.keys(f.schema.marks))
  for (const tool of nodeTools)
    expect(h.core.readNodeType(tool.type!).tool.status).toBe("registered")
  for (const tool of markTools)
    expect(h.core.readMarkType(tool.type!).tool.status).toBe("registered")
  const small = new Schema({ nodes: { doc: { content: "text*" }, text: {} } })
  expect(() =>
    createCore({
      getState: () => EditorState.create({ schema: small }),
      nodeTools: [createHeadingTool()],
    }),
  ).toThrow(expect.objectContaining({ code: "unknown_schema_type" }))
  expect(() =>
    createCore({
      getState: () => EditorState.create({ schema: small }),
      markTools: [createLinkTool()],
    }),
  ).toThrow(expect.objectContaining({ code: "unknown_schema_type" }))
})

for (const names of [defaultNames, alternateNames]) {
  const f = basicDefinitions(names)
  for (const [role, args, patch, bad] of [
    [
      "heading",
      { text: "Heading", attrs: { level: 2 } },
      { level: 3 },
      { text: "Bad", attrs: { level: 4 } },
    ],
    [
      "codeBlock",
      { text: "a\n b", attrs: { language: "ts" } },
      { language: "js" },
      { text: "Bad", attrs: { language: "unknown" } },
    ],
    [
      "image",
      { attrs: { src: "/assets/photo.png" } },
      { alt: "A photo" },
      { attrs: { src: "https://other.invalid/x" } },
    ],
    ["hardBreak", {}, {}, { text: "cannot enter a leaf" }],
    ["horizontalRule", {}, { style: "dashed" }, { attrs: { style: "unknown" } }],
  ] as const) {
    test(`${names.doc}: ${role} factory supports creation, patches, discovery, removal, and rejection`, () => {
      const h = setup(f, f.build.doc(f.build.p()))
      const parent = role === "image" || role === "hardBreak" ? names.paragraph : names.doc
      h.edit(parent, "appendChild", { type: names[role], ...args })
      expect(basicNode(h.core.read(), names[role]).type).toBe(names[role])
      const description = h.core.readNodeType(names[role]).tool
      expect(description.status).toBe("registered")
      expect(description.create).not.toBeNull()
      expect(description.operations.map((op) => op.name)).toContain("remove")
      h.edit(names[role], "setAttrs", patch)
      expect(basicNode(h.core.read(), names[role]).attrs ?? {}).toMatchObject(patch)
      const before = h.core.read()
      const calls = h.dispatch.mock.calls.length
      expect(() => h.edit(names[role], "setAttrs", { undeclared: true })).toThrow(
        expect.objectContaining({ code: "invalid_attributes" }),
      )
      expect(() => h.edit(parent, "appendChild", { type: names[role], ...bad })).toThrow()
      expect(h.core.read()).toEqual(before)
      expect(h.dispatch).toHaveBeenCalledTimes(calls)
      h.edit(names[role], "remove")
      expect(() => basicNode(h.core.read(), names[role])).toThrow(/Missing/)
    })
  }
  for (const role of ["bold", "italic", "underline", "strike", "inlineCode", "link"] as const) {
    test(`${names.doc}: ${role} factory applies, discovers, patches, and removes exactly one mark occurrence`, () => {
      const h = setup(f)
      const attrs = role === "link" ? { href: "https://example.test/old" } : {}
      const description = h.core.readMarkType(names[role]).tool
      expect(description).toMatchObject({
        status: "registered",
        operations: [{ name: "setAttrs" }, { name: "remove" }],
      })
      expect(description.apply).not.toBeNull()
      h.edit(names.paragraph, "applyMark", { type: names[role], attrs, match: { text: "hello" } })
      let first = basicNode(h.core.read(), names.paragraph).content![0]!
      expect(first).toMatchObject({ text: "hello", marks: [{ type: names[role] }] })
      let view = h.core.read()
      let mark = first.marks![0]!
      expect(h.core.readOperations(mark.$ref, view)).toMatchObject({
        kind: "mark",
        type: names[role],
        tool: { status: "registered" },
      })
      h.core.dispatchOperation(
        {
          target: mark.$ref,
          operation: "setAttrs",
          args: role === "link" ? { title: "Preserved href" } : {},
        },
        view,
      )
      if (role === "link")
        expect(basicNode(h.core.read(), names.paragraph).content![0]!.marks![0]!.attrs).toEqual({
          href: attrs.href,
          title: "Preserved href",
        })
      view = h.core.read()
      expect(() =>
        h.edit(names.paragraph, "applyMark", {
          type: names[role],
          attrs: { ...attrs, undeclared: true },
        }),
      ).toThrow(expect.objectContaining({ code: "invalid_attributes" }))
      first = basicNode(view, names.paragraph).content![0]!
      mark = first.marks![0]!
      expect(() =>
        h.core.createOperationTransaction(
          { target: mark.$ref, operation: "setAttrs", args: { undeclared: true } },
          view,
        ),
      ).toThrow(expect.objectContaining({ code: "invalid_attributes" }))
      h.core.dispatchOperation({ target: mark.$ref, operation: "remove", args: {} }, view)
      expect(basicNode(h.core.read(), names.paragraph).content![0]).toMatchObject({
        text: "hello hello",
      })
      expect(basicNode(h.core.read(), names.paragraph).content![0]!.marks).toBeUndefined()
    })
  }
}

test("leaf/root/text presets expose meaningful operations and reject interior text or children", () => {
  const f = basicDefinitions()
  const h = setup(
    f,
    f.build.doc(f.build.p(f.build.img({ src: "/assets/x" }), f.build.br()), f.build.hr()),
  )
  for (const type of [defaultNames.image, defaultNames.hardBreak, defaultNames.horizontalRule]) {
    const methods = h.core.readNodeType(type).tool.operations.map((op) => op.name)
    for (const name of ["prependChild", "appendChild", "replaceText"]) {
      expect(methods).not.toContain(name)
      expect(() => h.edit(type, name, {})).toThrow(
        expect.objectContaining({ code: "operation_not_available" }),
      )
    }
  }
  const image = h.core.readNodeType("image").tool.operations.find((op) => op.name === "insertText")!
  expect(image.inputSchema).toMatchObject({ properties: { edge: { enum: ["before", "after"] } } })
  for (const edge of ["start", "end"])
    expect(() => h.edit("image", "insertText", { edge, text: "bad" })).toThrow(
      expect.objectContaining({ code: "invalid_arguments" }),
    )
  for (const method of ["insertText", "applyMark"])
    expect(() => h.edit("horizontal_rule", method, {})).toThrow(
      expect.objectContaining({ code: "operation_not_available" }),
    )
  expect(h.core.readNodeType("doc").tool.create).toBeNull()
  expect(h.core.readNodeType("doc").tool.operations.map((op) => op.name)).not.toContain("remove")
  for (const op of ["setAttrs", "prependChild", "appendChild"])
    expect(h.core.readNodeType("text").tool.operations.map((op) => op.name)).not.toContain(op)
  h.edit("image", "insertText", { edge: "before", text: "Before" })
  h.edit("hard_break", "insertText", { edge: "after", text: "After" })
  h.edit("image", "applyMark", { type: "bold" })
  h.edit("hard_break", "applyMark", { type: "italic" })
  expect(basicNode(h.core.read(), "image").marks![0]!.type).toBe("bold")
  expect(basicNode(h.core.read(), "hard_break").marks![0]!.type).toBe("italic")
  expect(h.state().doc.child(0).textContent).toBe("BeforeAfter")
})

test("creation and patch validators own heading levels, image requirements, and HTTPS links", () => {
  const h = setup()
  const initial = h.core.read()
  for (const level of [0, 4, 1.5, "2"])
    expect(() => h.edit("heading", "setAttrs", { level })).toThrow(
      expect.objectContaining({ code: "invalid_attributes" }),
    )
  for (const attrs of [{}, { src: 3 }, { src: "javascript:bad" }])
    expect(() => h.edit("paragraph", "appendChild", { type: "image", attrs })).toThrow()
  for (const attrs of [{}, { href: "javascript:bad" }, { href: 42 }])
    expect(() => h.edit("paragraph", "applyMark", { type: "link", attrs })).toThrow()
  expect(h.core.read()).toEqual(initial)
  expect(h.dispatch).not.toHaveBeenCalled()
  h.edit("paragraph", "applyMark", { type: "link", attrs: { href: "https://example.test" } })
  const view = h.core.read()
  const ref = basicNode(view, "paragraph").content![0]!.marks![0]!.$ref
  expect(() =>
    h.core.dispatchOperation(
      { target: ref, operation: "setAttrs", args: { href: "http://insecure.test" } },
      view,
    ),
  ).toThrow(expect.objectContaining({ code: "invalid_attributes" }))
})

test("code block editing follows text content and mark permissions without fitting", () => {
  const h = setup()
  expect(h.core.readNodeType("code_block")).toMatchObject({ code: true, allowedMarks: [] })
  for (const type of Object.values(defaultNames).filter((name) =>
    h.core.listMarkTypes().marks.includes(name),
  )) {
    expect(() =>
      h.edit("code_block", "applyMark", {
        type,
        ...(type === "link" ? { attrs: { href: "https://example.test" } } : {}),
      }),
    ).toThrow(expect.objectContaining({ code: "mark_not_allowed" }))
  }
  h.edit("code_block", "replaceText", { text: "let x = 2\n" })
  h.edit("code_block", "insertText", { edge: "end", text: "x++" })
  expect(basicNode(h.core.read(), "code_block").content![0]!.text).toBe("let x = 2\nx++")
  const before = h.core.read()
  expect(() =>
    h.edit("code_block", "appendChild", { type: "image", attrs: { src: "/assets/x" } }),
  ).toThrow(expect.objectContaining({ code: "invalid_placement" }))
  expect(h.core.read()).toEqual(before)
})

test("inline-code exclusions come from the host schema, rather than the factory", () => {
  const f = basicDefinitions()
  const h = setup(f)
  h.edit("paragraph", "applyMark", { type: "bold" })
  h.edit("paragraph", "applyMark", { type: "code" })
  expect(
    basicNode(h.core.read(), "paragraph").content![0]!.marks!.map((mark) => mark.type),
  ).toEqual(["code"])
  expect(() => h.edit("paragraph", "applyMark", { type: "italic" })).toThrow(
    expect.objectContaining({ code: "mark_excluded" }),
  )
  const schema = new Schema({
    nodes: f.schema.spec.nodes,
    marks: f.schema.spec.marks.update("code", { code: true, excludes: "" }),
  })
  const permissive = setup(f, schema.nodeFromJSON(f.document().toJSON()))
  permissive.edit("paragraph", "applyMark", { type: "bold" })
  permissive.edit("paragraph", "applyMark", { type: "code" })
  expect(
    basicNode(permissive.core.read(), "paragraph").content![0]!.marks!.map((mark) => mark.type),
  ).toEqual(["bold", "code"])
})

test("image factories also bind block-image schemas with runtime applicability checks", () => {
  const f = basicDefinitions()
  const schema = new Schema({
    nodes: f.schema.spec.nodes.update("image", {
      ...f.schema.nodes.image!.spec,
      group: "block",
      inline: false,
    }),
    marks: f.schema.spec.marks,
  })
  const h = setup(f, schema.node("doc", null, schema.node("paragraph")))
  h.edit("doc", "appendChild", { type: "image", attrs: { src: "/assets/block" } })
  expect(basicNode(h.core.read(), "image").attrs!.alt).toBeNull()
  expect(() => h.edit("image", "applyMark", { type: "bold" })).toThrow(
    expect.objectContaining({ code: "not_applicable" }),
  )
  expect(() => h.edit("image", "insertText", { edge: "before", text: "bad" })).toThrow(
    expect.objectContaining({ code: "not_applicable" }),
  )
  h.edit("image", "remove")
  expect(h.state().doc.childCount).toBe(1)
})

test("consumers override factory creation and operations without generic fallback", () => {
  const f = basicDefinitions()
  const heading = defineNodeTool({
    type: "heading",
    extends: createHeadingTool(),
    operations: {
      setAttrs: false,
      promote: defineNodeOperation({
        description: "Promote to level 3",
        input: z.strictObject({ level: z.literal(3) }),
        execute: ({ state, receiver }, { level }) =>
          state.tr.setNodeAttribute(receiver.position!, "level", level),
      }),
    },
    create: defineNodeCreation({
      input: z.strictObject({ title: z.string() }),
      execute: ({ state, type }, { title }) =>
        type.create({ level: 1 }, state.schema.text(title.toUpperCase())),
    }),
  })
  const link = defineMarkTool({
    type: "link",
    extends: createLinkTool(),
    operations: { setAttrs: false },
    apply: defineMarkApplication({
      input: z.strictObject({ slug: z.string() }),
      execute: ({ state, type, from, to }, { slug }) =>
        state.tr.addMark(from, to, type.create({ href: `https://example.test/${slug}` })),
    }),
  })
  const h = setup(
    f,
    f.build.doc(f.build.p("hello")),
    f.nodeTools.map((tool) => (tool.type === "heading" ? heading : tool)),
    f.markTools.map((tool) => (tool.type === "link" ? link : tool)),
  )
  expect(h.core.readNodeType("heading").tool).toMatchObject({
    create: { inputSchema: { required: ["title"] } },
  })
  expect(h.core.readNodeType("heading").tool.operations.map((op) => op.name)).not.toContain(
    "setAttrs",
  )
  h.edit("doc", "appendChild", { type: "heading", title: "Custom" })
  expect(basicNode(h.core.read(), "heading")).toMatchObject({
    attrs: { level: 1 },
    content: [{ text: "CUSTOM" }],
  })
  expect(() => h.edit("heading", "setAttrs", { level: 2 })).toThrow(
    expect.objectContaining({ code: "operation_not_available" }),
  )
  expect(() => h.edit("heading", "promote", { level: 2 })).toThrow(
    expect.objectContaining({ code: "invalid_arguments" }),
  )
  h.edit("heading", "promote", { level: 3 })
  expect(basicNode(h.core.read(), "heading").attrs!.level).toBe(3)
  expect(() => h.edit("doc", "appendChild", { type: "heading", text: "bypass" })).toThrow(
    expect.objectContaining({ code: "invalid_arguments" }),
  )
  expect(h.core.readMarkType("link").tool.apply!.inputSchema).toMatchObject({ required: ["slug"] })
  expect(() =>
    h.edit("paragraph", "applyMark", {
      type: "link",
      attrs: { href: "https://example.test/bypass" },
    }),
  ).toThrow(expect.objectContaining({ code: "invalid_arguments" }))
  h.edit("paragraph", "applyMark", { type: "link", slug: "safe" })
  const view = h.core.read()
  const ref = basicNode(view, "paragraph").content![0]!.marks![0]!.$ref
  expect(() =>
    h.core.dispatchOperation(
      { target: ref, operation: "setAttrs", args: { href: "https://example.test/bypass" } },
      view,
    ),
  ).toThrow(expect.objectContaining({ code: "operation_not_available" }))
  expect(basicNode(view, "paragraph").content![0]!.marks![0]!.attrs!.href).toBe(
    "https://example.test/safe",
  )
})
