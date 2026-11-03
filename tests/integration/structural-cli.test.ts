import { expect } from "vitest"
import * as z from "zod"
import { defineNodeTool, defineNodeCreation, ToolError } from "@pmrest/core"
import type { OperationCall } from "@pmrest/core"
import type { ReadDocumentResponse } from "@pmrest/core/protocol"
import { createBlockquoteTool } from "@pmrest/tools-basic/nodes"
import { test } from "../helpers/integration.js"
import type { Harness } from "../helpers/harness.js"
import { defaultNames, alternateNames } from "../fixtures/basic-definitions.js"
import { structuralDefinitions, structuralNodes } from "../fixtures/structural-definitions.js"

async function read(harness: Harness): Promise<ReadDocumentResponse> {
  const result = await harness.cli(["get"])
  expect(result.exitCode, result.stderr).toBe(0)
  return JSON.parse(result.stdout)
}

async function batch(
  harness: Harness,
  view: ReadDocumentResponse,
  calls: OperationCall[],
): Promise<ReadDocumentResponse> {
  const result = await harness.cli(
    ["run-batch", "--file", "-"],
    JSON.stringify({ snapshot: view.snapshot, calls }),
  )
  expect(result.exitCode, result.stderr).toBe(0)
  expect(result.stderr).toBe("")
  return JSON.parse(result.stdout)
}

for (const [names, quote, basePath] of [
  [defaultNames, "blockquote", "/pmrest"],
  [alternateNames, "quotation", "/api/pmrest/"],
] as const) {
  const f = structuralDefinitions(names, quote)
  const scenario = test.extend({
    document: f.build.doc(f.build.p({ id: "one" }, "One"), f.build.p("Two"), f.build.p("Three")),
    nodeTools: f.nodeTools,
    markTools: f.markTools,
    basePath,
  })
  scenario(
    `structural CLI discovery and staged commands work with ${quote}`,
    async ({ harness }) => {
      let view = await read(harness)
      const [one, two] = structuralNodes(view, names.paragraph)
      const discovery = await harness.cli([
        "get",
        "operations",
        "--ref",
        one!.$ref,
        "--snapshot",
        view.snapshot,
      ])
      expect(discovery.exitCode).toBe(0)
      const methods = JSON.parse(discovery.stdout).tool.operations
      expect(
        methods.find((op: { name: string }) => op.name === "wrap").inputSchema.required,
      ).toEqual(["type"])
      view = await batch(harness, view, [
        {
          target: one!.$ref,
          operation: "wrap",
          args: {
            type: quote,
            args: { attrs: { cite: "CLI" } },
            targets: [{ ref: one!.$ref }, { ref: two!.$ref }],
          },
        },
        {
          target: two!.$ref,
          operation: "convertTo",
          args: { type: names.heading, args: { attrs: { level: 2 } } },
        },
        { target: one!.$ref, operation: "applyMark", args: { type: names.bold } },
      ])
      expect(view.document.content![0]).toMatchObject({
        type: quote,
        attrs: { cite: "CLI" },
        content: [
          {
            type: names.paragraph,
            attrs: { id: "one" },
            content: [{ text: "One", marks: [{ type: names.bold }] }],
          },
          { type: names.heading, attrs: { level: 2 }, content: [{ text: "Two" }] },
        ],
      })
      // The returned document is the first source of a label for the new wrapper.
      const wrapper = structuralNodes(view, quote)[0]!
      const paragraph = structuralNodes(view, names.paragraph)[0]!
      const heading = structuralNodes(view, names.heading)[0]!
      const before = view
      const lost = await harness.cli(
        ["run-batch", "--file", "-"],
        JSON.stringify({
          snapshot: view.snapshot,
          calls: [
            {
              target: paragraph.$ref,
              operation: "lift",
              args: { targets: [{ ref: paragraph.$ref }, { ref: heading.$ref }] },
            },
            { target: wrapper.$ref, operation: "setAttrs", args: { cite: "gone" } },
          ],
        }),
      )
      expect(lost.exitCode).toBe(1)
      expect(lost.stderr).toContain("callIndex=1")
      expect(lost.stdout).toBe("")
      expect(await read(harness)).toEqual(before)
      view = await batch(harness, view, [
        {
          target: paragraph.$ref,
          operation: "lift",
          args: { targets: [{ ref: paragraph.$ref }, { ref: heading.$ref }] },
        },
        { target: heading.$ref, operation: "setAttrs", args: { level: 3 } },
        { target: paragraph.content![0]!.marks![0]!.$ref, operation: "remove", args: {} },
      ])
      expect(structuralNodes(view, quote)).toEqual([])
      expect(view.document.content![1]).toMatchObject({ type: names.heading, attrs: { level: 3 } })
      const result = await harness.cli([
        "run",
        "convertTo",
        "--ref",
        structuralNodes(view, names.heading)[0]!.$ref,
        "--snapshot",
        view.snapshot,
        "--args",
        JSON.stringify({ type: names.paragraph }),
      ])
      expect(result.exitCode, result.stderr).toBe(0)
      view = JSON.parse(result.stdout)
      expect(view.document.content!.map((node) => node.type)).toEqual([
        names.paragraph,
        names.paragraph,
        names.paragraph,
      ])
    },
  )
}

const f = structuralDefinitions()
const quote = defineNodeTool({
  type: "blockquote",
  extends: createBlockquoteTool(),
  create: defineNodeCreation({
    input: z.strictObject({ token: z.literal("approved") }),
    execute({ type, source }) {
      if (source?.kind !== "wrap")
        throw new ToolError("approval_required", "Only approved wrapping is supported")
      return type.create({ cite: "approved" }, source.nodes)
    },
  }),
})
const restricted = test.extend({
  document: f.build.doc(f.build.p("Keep")),
  nodeTools: f.nodeTools.map((tool) => (tool.type === "blockquote" ? quote : tool)),
  markTools: f.markTools,
  basePath: "/",
})
restricted(
  "structural CLI obeys custom creators and rejects positional or replacement arguments",
  async ({ harness }) => {
    let view = await read(harness)
    const ref = structuralNodes(view, "paragraph")[0]!.$ref
    const detail = await harness.cli(["get", "schema", "nodes", "blockquote"])
    expect(detail.exitCode).toBe(0)
    expect(JSON.parse(detail.stdout).tool.create.inputSchema.required).toEqual(["token"])
    for (const args of [
      { type: "blockquote" },
      { type: "blockquote", args: { token: "wrong" } },
      { type: "blockquote", args: { token: "approved" }, targets: [{ ref, from: 0 }] },
    ]) {
      const rejected = await harness.cli([
        "run",
        "wrap",
        "--ref",
        ref,
        "--snapshot",
        view.snapshot,
        "--args",
        JSON.stringify(args),
      ])
      expect(rejected.exitCode).toBe(1)
      expect(await read(harness)).toEqual(view)
    }
    view = await batch(harness, view, [
      { target: ref, operation: "wrap", args: { type: "blockquote", args: { token: "approved" } } },
    ])
    expect(view.document.content![0]).toMatchObject({
      type: "blockquote",
      attrs: { cite: "approved" },
      content: [{ content: [{ text: "Keep" }] }],
    })
  },
)
