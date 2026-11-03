import { createTestCore as createCore, documentOperation } from "../helpers/document-operations.js"
import { Schema } from "prosemirror-model"
import { EditorState } from "prosemirror-state"
import { expect, test, vi } from "vitest"
import * as z from "zod"
import {
  defineNodeTool,
  defineMarkTool,
  defineNodeOperation,
  defineMarkOperation,
  defineNodeCreation,
  defineMarkApplication,
  UnknownSchemaTypeError,
} from "@pmrest/core"
import type { NodeToolDefinition, MarkToolDefinition, NodeOperation } from "@pmrest/core"
import { ReadOperationsResponseSchema } from "@pmrest/core/protocol"
import { createParagraphTool, createTextTool, genericNode } from "@pmrest/tools-basic/nodes"
import { genericMark } from "@pmrest/tools-basic/marks"

const schema = new Schema({
  topNode: "article",
  nodes: {
    article: { content: "paragraph+" },
    paragraph: { content: "inline*", attrs: { note: { default: null } } },
    text: { group: "inline" },
    mention: { group: "inline", inline: true, atom: true },
  },
  marks: { strong: {}, link: { attrs: { href: { default: "/old" } } } },
})
const empty = z.strictObject({})
const noop = defineNodeOperation({ input: empty, execute: ({ state }) => state.tr })
const markNoop = defineMarkOperation({ input: empty, execute: ({ state }) => state.tr })
function setup(
  nodeTools: readonly NodeToolDefinition[] = [],
  markTools: readonly MarkToolDefinition[] = [],
) {
  let state = EditorState.create({
    doc: schema.node(
      "article",
      null,
      schema.node("paragraph", null, [
        schema.text("Hello"),
        schema.node("mention", null, undefined, [schema.mark("link")]),
      ]),
    ),
  })
  const dispatch = vi.fn((tr) => {
    state = state.apply(tr)
  })
  const core = createCore({
    getState: () => state,
    dispatchTransaction: dispatch,
    nodeTools,
    markTools,
    documentOperations: [
      documentOperation({ name: "named", input: empty, execute: ({ state }) => state.tr }),
    ],
  })
  return {
    core,
    dispatch,
    state: () => state,
    setState: (next: EditorState) => {
      state = next
    },
  }
}

test("node drilldowns describe effective inheritance, removals, whole overrides, and creation inputs", () => {
  const check = vi.fn(() => true)
  const execute = vi.fn(({ state, receiver }, { note }) =>
    state.tr.setNodeAttribute(receiver.position, "note", note),
  )
  const base = defineNodeTool({
    description: "Base node",
    operations: { inherited: noop, removed: noop, update: noop },
    create: defineNodeCreation({
      input: z.strictObject({ text: z.string() }),
      execute: ({ state, type }, { text }) => type.create(null, state.schema.text(text)),
    }),
  })
  const node = defineNodeTool({
    type: "paragraph",
    extends: base,
    operations: {
      removed: false,
      update: defineNodeOperation({
        description: "Update note",
        input: z.strictObject({
          note: z
            .string()
            .refine(check)
            .transform((value) => value.toUpperCase()),
        }),
        execute,
      }),
    },
  })
  const { core } = setup([node])
  const detail = core.readNodeType("paragraph").tool
  expect(detail).toMatchObject({
    status: "registered",
    description: "Base node",
    operations: [
      { name: "inherited", inputSchema: { type: "object", additionalProperties: false } },
      {
        name: "update",
        description: "Update note",
        inputSchema: { required: ["note"], properties: { note: { type: "string" } } },
      },
    ],
    create: { inputSchema: { required: ["text"] } },
  })
  expect(check).not.toHaveBeenCalled()
  expect(execute).not.toHaveBeenCalled()
  expect(detail.operations[0]).not.toHaveProperty("description")
  expect(core.readOperations("@n1", core.read()).tool.operations).toEqual(detail.operations)
  core.dispatchOperation(
    { target: "@n1", operation: "update", args: { note: "hello" } },
    core.read(),
  )
  expect(execute).toHaveBeenCalledOnce()
  expect(check).toHaveBeenCalledOnce()
  expect(core.read().document.content![0]!.attrs!.note).toBe("HELLO")
  expect(() =>
    core.createOperationTransaction({ target: "@n1", operation: "update", args: {} }, core.read()),
  ).toThrow(expect.objectContaining({ code: "invalid_arguments" }))
})

test("mark drilldowns describe overridden application and disabled operations without fallback", () => {
  const base = defineMarkTool({
    description: "Base mark",
    operations: { remove: markNoop, setAttrs: markNoop },
    apply: defineMarkApplication({ input: empty, execute: ({ state }) => state.tr }),
  })
  const mark = defineMarkTool({
    type: "link",
    extends: base,
    description: "Link",
    operations: {
      remove: false,
      setAttrs: defineMarkOperation({
        input: z.strictObject({ href: z.string().url() }),
        execute: ({ state }) => state.tr,
      }),
    },
    apply: defineMarkApplication({
      description: "Apply safe link",
      input: z.strictObject({ slug: z.string() }),
      execute: ({ state }) => state.tr,
    }),
  })
  const { core } = setup(
    [],
    [mark, defineMarkTool({ type: "strong", extends: base, apply: false })],
  )
  expect(core.readMarkType("link").tool).toMatchObject({
    status: "registered",
    description: "Link",
    operations: [
      {
        name: "setAttrs",
        inputSchema: { required: ["href"], properties: { href: { format: "uri" } } },
      },
    ],
    apply: { description: "Apply safe link", inputSchema: { required: ["slug"] } },
  })
  expect(core.readMarkType("link").tool.operations[0]).not.toHaveProperty("description")
  expect(core.readMarkType("strong").tool.apply).toBeNull()
  expect(core.readOperations("@m1", core.read()).tool.operations.map(({ name }) => name)).toEqual([
    "setAttrs",
  ])
  const disabled = setup([
    defineNodeTool({ type: "paragraph", extends: genericNode, create: false }),
  ])
  expect(disabled.core.readNodeType("paragraph").tool.create).toBeNull()
})

test("unregistered types and registered empty definitions stay distinct and schema-visible", () => {
  const { core } = setup(
    [defineNodeTool({ type: "paragraph" })],
    [defineMarkTool({ type: "link" })],
  )
  expect(core.listNodeTypes().nodes).toEqual(["article", "paragraph", "text", "mention"])
  expect(core.listMarkTypes().marks).toEqual(["strong", "link"])
  expect(core.readNodeType("paragraph").tool).toEqual({
    status: "registered",
    operations: [],
    create: null,
  })
  expect(core.readMarkType("link").tool).toEqual({
    status: "registered",
    operations: [],
    apply: null,
  })
  expect(core.readNodeType("text").tool).toEqual({
    status: "unregistered",
    operations: [],
    create: null,
  })
  expect(core.readMarkType("strong").tool).toEqual({
    status: "unregistered",
    operations: [],
    apply: null,
  })
  expect(core.readOperations("@n2", core.read()).tool).toEqual({
    status: "unregistered",
    operations: [],
  })
  expect({
    documentOperations: core.readOperations().tool.operations.map(({ name, description }) => ({
      name,
      ...(description === undefined ? {} : { description }),
    })),
  }).toEqual({ documentOperations: [{ name: "named" }] })
  for (const name of ["missing", "toString", "__proto__", ""]) {
    expect(() => core.readNodeType(name)).toThrow(UnknownSchemaTypeError)
    expect(() => core.readMarkType(name)).toThrow(UnknownSchemaTypeError)
  }
})

test("receiver discovery identifies the real root, text, atom, and mark types without refreshing snapshots", () => {
  const { core, dispatch } = setup(
    [defineNodeTool({ type: "article", extends: genericNode }), createTextTool()],
    [defineMarkTool({ type: "link", extends: genericMark })],
  )
  const read = core.read()
  for (const [target, kind, type] of [
    ["@d1", "node", "article"],
    ["@n2", "node", "text"],
    ["@n3", "node", "mention"],
    ["@m1", "mark", "link"],
  ] as const) {
    const result = core.readOperations(target, read)
    expect(result).toMatchObject({ target, kind, type, snapshot: read.snapshot })
    expect(ReadOperationsResponseSchema.parse(result)).toEqual(result)
  }
  const root = core.readOperations("@d1", read)
  for (const name of ["remove", "insertBefore", "insertAfter"])
    expect(root.tool.operations.map((op) => op.name)).not.toContain(name)
  expect(core.readNodeType("article").tool.operations.map((op) => op.name)).toContain("remove")
  expect(core.read()).toEqual(read)
  expect(dispatch).not.toHaveBeenCalled()
})

test("receiver discovery enforces snapshots and rejects malformed and missing labels", () => {
  const h = setup()
  expect(() => h.core.readOperations("@n1", { snapshot: "unknown" })).toThrow(
    expect.objectContaining({ code: "stale_snapshot" }),
  )
  const read = h.core.read()
  expect(() => h.core.readOperations("@n1", { snapshot: "" })).toThrow(
    expect.objectContaining({ code: "invalid_request" }),
  )
  expect(() => h.core.readOperations("@n1", { snapshot: "old" })).toThrow(
    expect.objectContaining({ code: "stale_snapshot" }),
  )
  for (const target of ["@n0", "@d2", "n1", "@m0"])
    expect(() => h.core.readOperations(target, read)).toThrow(
      expect.objectContaining({ code: "invalid_arguments" }),
    )
  for (const target of ["@n999", "@m999"])
    expect(() => h.core.readOperations(target, read)).toThrow(
      expect.objectContaining({ code: "unknown_reference" }),
    )
  h.setState(h.state().apply(h.state().tr.insertText("New ", 1)))
  expect(() => h.core.readOperations("@n1", read)).toThrow(
    expect.objectContaining({ code: "stale_snapshot" }),
  )
  const current = h.core.read()
  expect(h.core.readOperations("@n1", current).snapshot).toBe(current.snapshot)
})

test("schema replacement leaves reads available without describing stale registered behavior", () => {
  const h = setup([createParagraphTool()], [defineMarkTool({ type: "link", extends: genericMark })])
  const replacement = new Schema({
    topNode: "article",
    nodes: schema.spec.nodes,
    marks: schema.spec.marks,
  })
  h.setState(
    EditorState.create({
      schema: replacement,
      doc: replacement.nodeFromJSON(h.state().doc.toJSON()),
    }),
  )
  expect(h.core.readNodeType("paragraph").tool).toEqual({
    status: "schema_mismatch",
    operations: [],
    create: null,
  })
  expect(h.core.readMarkType("link").tool).toEqual({
    status: "schema_mismatch",
    operations: [],
    apply: null,
  })
  expect(h.core.readNodeType("mention").isAtom).toBe(true)
  expect(() => h.core.readOperations("@n1", h.core.read())).toThrow(
    expect.objectContaining({ code: "tool_schema_mismatch" }),
  )
})

test("discovery invokes no operation/lifecycle handlers, predicates, transforms, or preprocessors", () => {
  const check = vi.fn(() => true)
  const transform = vi.fn((value: string) => value.length)
  const preprocess = vi.fn((value: unknown) => value)
  const custom = vi.fn(() => true)
  const execute = vi.fn(() => {
    throw new Error("must not run")
  })
  const input = z.strictObject({
    value: z.string().refine(check).transform(transform),
    other: z.preprocess(preprocess, z.string()),
  })
  const h = setup(
    [
      defineNodeTool({
        type: "paragraph",
        operations: {
          inspect: defineNodeOperation({ input, execute }),
          opaque: defineNodeOperation({ input: z.custom(custom), execute }),
        },
        create: defineNodeCreation({ input, execute }),
      }),
    ],
    [
      defineMarkTool({
        type: "link",
        operations: { inspect: defineMarkOperation({ input, execute }) },
        apply: defineMarkApplication({ input, execute }),
      }),
    ],
  )
  h.core.readNodeType("paragraph")
  h.core.readMarkType("link")
  h.core.readOperations("@n1", h.core.read())
  h.core.readOperations("@m1", h.core.read())
  for (const spy of [check, transform, preprocess, custom, execute])
    expect(spy).not.toHaveBeenCalled()
})

test("unrepresentable inputs stay visible with explicit null schemas and representable inputs describe input-side types", () => {
  const h = setup(
    [
      defineNodeTool({
        type: "paragraph",
        operations: {
          date: defineNodeOperation({
            input: z.strictObject({ value: z.date() }),
            execute: ({ state }) => state.tr,
          }),
          transform: defineNodeOperation({
            input: z.strictObject({
              value: z.string().transform(Number),
              count: z.number().optional(),
            }),
            execute: ({ state }) => state.tr,
          }),
        },
        create: defineNodeCreation({
          input: z.custom(() => true),
          execute: ({ type }) => type.create(),
        }),
      }),
    ],
    [
      defineMarkTool({
        type: "link",
        apply: defineMarkApplication({ input: z.bigint(), execute: ({ state }) => state.tr }),
      }),
    ],
  )
  const detail = h.core.readNodeType("paragraph").tool
  expect(detail.operations[0]).toEqual({ name: "date", inputSchema: null })
  expect(detail.operations[1]).toMatchObject({
    name: "transform",
    inputSchema: {
      required: ["value"],
      properties: { value: { type: "string" }, count: { type: "number" } },
    },
  })
  expect(detail.create).toEqual({ inputSchema: null })
  expect(h.core.readMarkType("link").tool.apply).toEqual({ inputSchema: null })
  expect(detail.status).toBe("registered")
})

test("descriptors are detached, preserve reserved names/JSON keys, and use snapshotted definitions", () => {
  const defaultValue = JSON.parse('{"__proto__":{"nested":["original"]}}')
  const input = z
    .strictObject({ ["__proto__"]: z.string(), data: z.string() })
    .meta({ examples: [defaultValue] })
  const operation = defineNodeOperation({
    description: "Original",
    input,
    execute: ({ state }) => state.tr,
  })
  const operations: Record<string, NodeOperation> = {
    ["__proto__"]: operation,
    toString: operation,
  }
  const h = setup(
    [
      {
        kind: "node",
        type: "paragraph",
        operations,
        create: defineNodeCreation({ input, execute: ({ type }) => type.create() }),
      },
    ],
    [
      defineMarkTool({
        type: "link",
        operations: { remove: defineMarkOperation({ input, execute: ({ state }) => state.tr }) },
        apply: defineMarkApplication({ input, execute: ({ state }) => state.tr }),
      }),
    ],
  )
  const original = h.core.readNodeType("paragraph").tool
  const returned = h.core.readNodeType("paragraph").tool
  expect(returned.operations.map((op) => op.name)).toEqual(["__proto__", "toString"])
  const properties = returned.operations[0]!.inputSchema!.properties
  if (!properties || typeof properties !== "object" || Array.isArray(properties))
    throw new Error("Expected properties object")
  expect(Object.hasOwn(properties, "__proto__")).toBe(true)
  const serialized = JSON.stringify(returned)
  expect(serialized).toContain('"__proto__":{"nested":["original"]}')
  returned.operations.splice(0)
  returned.create!.inputSchema!.type = "changed"
  returned.description = "changed"
  const mark = h.core.readMarkType("link").tool
  mark.apply!.inputSchema!.properties = null
  mark.operations[0]!.inputSchema!.required = []
  Object.assign(operations, { toString: noop })
  expect(h.core.readNodeType("paragraph").tool).toEqual(original)
  expect(h.core.readMarkType("link").tool.apply!.inputSchema!.properties).not.toBeNull()
  expect(h.core.readMarkType("link").tool.operations[0]!.inputSchema!.required).toContain(
    "__proto__",
  )
  const received = h.core.readOperations("@n1", h.core.read())
  received.tool.operations.length = 0
  expect(h.core.readOperations("@n1", h.core.read()).tool.operations).toHaveLength(2)
  expect(defaultValue).toEqual(JSON.parse('{"__proto__":{"nested":["original"]}}'))
})

test.each(["default", "prefault", "catch", "lazy"] as const)(
  "type and receiver discovery never evaluate %s callbacks on operations or lifecycle handlers",
  (kind) => {
    const validate = vi.fn(() => true)
    const provide = vi.fn(() => z.string().refine(validate).parse("generated"))
    const lazy = vi.fn(() => z.string().default(provide))
    const fields = {
      default: z.string().default(provide),
      prefault: z.string().prefault(provide),
      catch: z.string().catch(provide),
      lazy: z.lazy(lazy),
    }
    const input = z.strictObject({ text: fields[kind] })
    const execute = vi.fn(({ state }) => state.tr)
    const h = setup(
      [
        defineNodeTool({
          type: "paragraph",
          operations: { deferred: defineNodeOperation({ input, execute }) },
          create: defineNodeCreation({ input, execute: ({ type }) => type.create() }),
        }),
      ],
      [
        defineMarkTool({
          type: "link",
          operations: { deferred: defineMarkOperation({ input, execute }) },
          apply: defineMarkApplication({ input, execute }),
        }),
      ],
    )
    for (let i = 0; i < 2; i++) {
      const node = h.core.readNodeType("paragraph").tool
      const mark = h.core.readMarkType("link").tool
      expect(node).toMatchObject({
        status: "registered",
        operations: [{ name: "deferred", inputSchema: null }],
        create: { inputSchema: null },
      })
      expect(mark).toMatchObject({
        status: "registered",
        operations: [{ name: "deferred", inputSchema: null }],
        apply: { inputSchema: null },
      })
      for (const ref of ["@n1", "@m1"])
        expect(h.core.readOperations(ref, h.core.read()).tool.operations[0]!.inputSchema).toBeNull()
    }
    for (const spy of [provide, lazy, validate, execute, h.dispatch])
      expect(spy).not.toHaveBeenCalled()
  },
)
