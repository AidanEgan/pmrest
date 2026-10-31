import { EditorState } from "prosemirror-state"
import { expect, test, vi } from "vitest"
import * as z from "zod"
import { createCore, defineTool } from "@pmrest/core"
import { insertText } from "@pmrest/tools-basic"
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
      { at: { ref: "@n2", edge: "start" }, text: "New " },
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
