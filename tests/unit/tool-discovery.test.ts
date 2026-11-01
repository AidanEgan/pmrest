import { EditorState } from "prosemirror-state"
import { expect, test, vi } from "vitest"
import * as z from "zod"
import { createCore, defineTool } from "@pmrest/core"
import { insertText } from "../fixtures/named-tools.js"
import { doc, p } from "../fixtures/documents.js"

test("tool discovery lists installed tools in order and describes input without executing them", () => {
  const state = EditorState.create({ doc: doc(p("Hello")) })
  const execute = vi.fn(() => state.tr)
  const custom = defineTool({
    name: "custom",
    input: z.strictObject({ enabled: z.boolean().optional() }),
    execute,
  })
  const core = createCore({ getState: () => state, tools: [insertText, custom] })
  expect(core.listTools()).toEqual({
    tools: [{ name: "text.insert", description: insertText.description }, { name: "custom" }],
  })
  const detail = core.readTool("text.insert")
  expect(detail).toMatchObject({
    name: "text.insert",
    description: insertText.description,
    inputSchema: {
      type: "object",
      required: ["at", "text"],
      additionalProperties: false,
      properties: {
        at: {
          type: "object",
          required: ["ref", "edge"],
          properties: {
            ref: { type: "string" },
            edge: { enum: ["before", "after", "start", "end"] },
          },
        },
        text: { type: "string", description: expect.any(String) },
      },
    },
  })
  expect(core.readTool("custom")).not.toHaveProperty("description")
  expect(execute).not.toHaveBeenCalled()
  detail.name = "changed"
  detail.inputSchema!.type = "changed"
  expect(core.readTool("text.insert").inputSchema).toMatchObject({ type: "object" })
  expect(
    core.createTransaction(
      "text.insert",
      { at: { ref: "@n1", edge: "start" }, text: "New " },
      { snapshot: core.read().snapshot },
    ).doc.textContent,
  ).toBe("New Hello")
})

test("empty registries, unknown names, and unrepresentable inputs remain discoverable", () => {
  const state = EditorState.create({ doc: doc(p("Hello")) })
  const getState = () => state
  expect(createCore({ getState }).listTools()).toEqual({ tools: [] })
  const custom = defineTool({
    name: "custom",
    input: z.custom(() => true),
    execute: () => state.tr,
  })
  const core = createCore({ getState, tools: [custom] })
  expect(core.listTools()).toEqual({ tools: [{ name: "custom" }] })
  expect(core.readTool("custom")).toEqual({ name: "custom", inputSchema: null })
  for (const name of ["missing", "toString", "__proto__"]) {
    expect(() => core.readTool(name)).toThrow(expect.objectContaining({ code: "unknown_tool" }))
  }
})

test("discovery describes input before transforms and does not execute refinements", () => {
  const state = EditorState.create({ doc: doc(p("Hello")) })
  const validate = vi.fn(() => true)
  const tool = defineTool({
    name: "transformed",
    input: z.strictObject({
      text: z.string().transform((value) => value.length),
      count: z.number().refine(validate),
    }),
    execute: () => state.tr,
  })
  const core = createCore({ getState: () => state, tools: [tool] })
  expect(core.readTool("transformed").inputSchema).toMatchObject({
    properties: { text: { type: "string" }, count: { type: "number" } },
  })
  expect(validate).not.toHaveBeenCalled()
})

test.each(["default", "prefault", "catch", "lazy"] as const)(
  "discovery does not evaluate %s callbacks, including nested and inherited schema inputs",
  (kind) => {
    const state = EditorState.create({ doc: doc(p("Hello")) })
    const validate = vi.fn(() => true)
    const validated = z.string().refine(validate)
    const provide = vi.fn(() => validated.parse("generated"))
    const lazy = vi.fn(() => z.string().default(provide))
    const inputs = {
      default: z.string().default(provide),
      prefault: z.string().prefault(provide),
      catch: z.string().catch(provide),
      lazy: z.lazy(lazy),
    }
    const field = inputs[kind]
    const execute = vi.fn(() => state.tr)
    const core = createCore({
      getState: () => state,
      tools: [
        defineTool({ name: "direct", input: field, execute }),
        defineTool({
          name: "nested",
          input: z
            .strictObject({ values: z.array(field.optional()) })
            .extend({ note: z.string().optional() }),
          execute,
        }),
        defineTool({ name: "union", input: z.union([z.number(), field]), execute }),
        defineTool({ name: "record", input: z.record(z.string(), field), execute }),
        defineTool({ name: "metadata", input: field.describe("Deferred value"), execute }),
      ],
    })
    for (const { name } of core.listTools().tools) {
      expect(core.readTool(name).inputSchema).toBeNull()
      expect(core.readTool(name).inputSchema).toBeNull()
    }
    for (const spy of [provide, lazy, validate, execute]) expect(spy).not.toHaveBeenCalled()
    const args = kind === "catch" ? 42 : undefined
    core.createTransaction("direct", args, core.read())
    expect(provide).toHaveBeenCalledOnce()
    expect(validate).toHaveBeenCalledOnce()
    expect(execute).toHaveBeenCalledOnce()
    if (kind === "lazy") expect(lazy).toHaveBeenCalledOnce()
  },
)

test("literal defaults are conservatively opaque, while recursive static inputs remain discoverable", () => {
  const state = EditorState.create({ doc: doc(p("Hello")) })
  const recursive = z.object({
    value: z.string(),
    get children() {
      return z.array(recursive)
    },
  })
  const core = createCore({
    getState: () => state,
    tools: [
      defineTool({ name: "literal", input: z.string().default("hello"), execute: () => state.tr }),
      defineTool({ name: "recursive", input: recursive, execute: () => state.tr }),
    ],
  })
  expect(core.readTool("literal").inputSchema).toBeNull()
  expect(core.readTool("recursive").inputSchema).toMatchObject({
    type: "object",
    properties: { value: { type: "string" }, children: { type: "array" } },
  })
})
