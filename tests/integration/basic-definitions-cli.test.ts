import { expect } from "vitest"
import * as z from "zod"
import { defineNodeTool, defineNodeCreation, defineNodeOperation } from "@pmrest/core"
import { createHeadingTool } from "@pmrest/tools-basic/nodes"
import type { OperationCall } from "@pmrest/core"
import type { ReadDocumentResponse } from "@pmrest/core/protocol"
import type { Harness } from "../helpers/harness.js"
import { test } from "../helpers/integration.js"
import {
  basicDefinitions,
  basicNode,
  defaultNames,
  alternateNames,
} from "../fixtures/basic-definitions.js"

async function get(harness: Harness): Promise<ReadDocumentResponse> {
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
for (const [names, basePath] of [
  [defaultNames, "/pmrest"],
  [alternateNames, "/api/pmrest/"],
] as const) {
  const f = basicDefinitions(names)
  const scenario = test.extend({
    document: f.document(),
    nodeTools: f.nodeTools,
    markTools: f.markTools,
    basePath,
  })
  scenario(
    `common definitions edit mixed node/mark batches with schema ${names.doc}`,
    async ({ harness }) => {
      const initial = await get(harness)
      const p = basicNode(initial, names.paragraph).$ref
      const heading = basicNode(initial, names.heading).$ref
      const code = basicNode(initial, names.codeBlock).$ref
      const rule = basicNode(initial, names.horizontalRule).$ref
      const imageInfo = await harness.cli(["get", "schema", "nodes", names.image])
      expect(imageInfo.exitCode).toBe(0)
      const methods = JSON.parse(imageInfo.stdout).tool.operations.map(
        (op: { name: string }) => op.name,
      )
      for (const name of ["replaceText", "appendChild", "prependChild"])
        expect(methods).not.toContain(name)
      const note = JSON.parse('{"__proto__":{"preserved":true}}')
      let view = await batch(harness, initial, [
        { target: heading, operation: "setAttrs", args: { level: 3 } },
        { target: p, operation: "setAttrs", args: { note } },
        {
          target: heading,
          operation: "insertBefore",
          args: { type: names.paragraph, text: "Before heading" },
        },
        { target: p, operation: "applyMark", args: { type: names.bold, match: { text: "hello" } } },
        {
          target: p,
          operation: "appendChild",
          args: { type: names.image, attrs: { src: "/assets/photo" } },
        },
        { target: p, operation: "appendChild", args: { type: names.hardBreak } },
        { target: code, operation: "replaceText", args: { text: "let code = 2" } },
        {
          target: rule,
          operation: "insertAfter",
          args: { type: names.heading, attrs: { level: 1 }, text: "Created heading" },
        },
        { target: rule, operation: "remove", args: {} },
      ])
      expect(view.snapshot).not.toBe(initial.snapshot)
      expect(basicNode(view, names.paragraph).attrs!.note).toEqual(note)
      expect(basicNode(view, names.heading).attrs!.level).toBe(3)
      expect(basicNode(view, names.codeBlock).content![0]!.text).toBe("let code = 2")
      expect(view.document.content!.at(-1)).toMatchObject({
        type: names.heading,
        attrs: { level: 1 },
      })
      // These new occurrences become targets only after receiving their labels.
      const image = basicNode(view, names.image).$ref
      const br = basicNode(view, names.hardBreak).$ref
      const created = view.document.content!.at(-1)!.$ref
      const bold = basicNode(view, names.paragraph).content![0]!.marks![0]!.$ref
      for (const call of [
        {
          target: basicNode(view, names.codeBlock).$ref,
          operation: "applyMark",
          args: { type: names.bold },
        },
        {
          target: basicNode(view, names.paragraph).$ref,
          operation: "appendChild",
          args: { type: names.image },
        },
        { target: br, operation: "insertText", args: { edge: "start", text: "bad" } },
      ]) {
        const failure = await harness.cli([
          "run",
          call.operation,
          "--ref",
          call.target,
          "--snapshot",
          view.snapshot,
          "--args",
          JSON.stringify(call.args),
        ])
        expect(failure.exitCode).toBe(1)
        expect(failure.stderr).toContain("callIndex=0")
        expect(await get(harness)).toEqual(view)
      }
      view = await batch(harness, view, [
        {
          target: image,
          operation: "applyMark",
          args: { type: names.link, attrs: { href: "https://example.test/image" } },
        },
        { target: br, operation: "applyMark", args: { type: names.underline } },
        { target: created, operation: "setAttrs", args: { level: 2 } },
        { target: bold, operation: "remove", args: {} },
        {
          target: basicNode(view, names.paragraph).$ref,
          operation: "applyMark",
          args: {
            type: names.link,
            attrs: { href: "https://example.test/text" },
            match: { text: "hello", occurrence: 2 },
          },
        },
        { target: image, operation: "setAttrs", args: { alt: "Updated" } },
        { target: basicNode(view, names.codeBlock).$ref, operation: "remove", args: {} },
        { target: created, operation: "insertText", args: { edge: "end", text: "!" } },
      ])
      expect(basicNode(view, names.image)).toMatchObject({
        attrs: { src: "/assets/photo", alt: "Updated" },
        marks: [{ type: names.link, attrs: { href: "https://example.test/image" } }],
      })
      expect(basicNode(view, names.hardBreak).marks![0]!.type).toBe(names.underline)
      expect(view.document.content!.at(-1)).toMatchObject({
        attrs: { level: 2 },
        content: [{ text: "Created heading!" }],
      })
      expect(() => basicNode(view, names.codeBlock)).toThrow(/Missing/)
      const link = basicNode(view, names.image).marks![0]!.$ref
      view = await batch(harness, view, [
        { target: link, operation: "setAttrs", args: { title: "Image" } },
      ])
      expect(basicNode(view, names.image).marks![0]!.attrs).toEqual({
        href: "https://example.test/image",
        title: "Image",
      })
      const currentImage = basicNode(view, names.image).$ref
      for (const calls of [
        [
          { target: currentImage, operation: "remove", args: {} },
          { target: currentImage, operation: "setAttrs", args: { alt: "lost" } },
        ],
        [
          {
            target: basicNode(view, names.paragraph).$ref,
            operation: "insertText",
            args: { edge: "end", text: "discard" },
          },
          {
            target: basicNode(view, names.heading).$ref,
            operation: "setAttrs",
            args: { level: 0 },
          },
        ],
      ]) {
        const failure = await harness.cli(
          ["run-batch", "--file", "-"],
          JSON.stringify({ snapshot: view.snapshot, calls }),
        )
        expect(failure.exitCode).toBe(1)
        expect(failure.stderr).toContain("callIndex=1")
        expect(failure.stdout).toBe("")
        expect(await get(harness)).toEqual(view)
      }
    },
  )
}

const f = basicDefinitions()
const customHeading = defineNodeTool({
  type: "heading",
  extends: createHeadingTool(),
  operations: {
    remove: false,
    setAttrs: defineNodeOperation({
      description: "Only level 3",
      input: z.strictObject({ level: z.literal(3) }),
      execute: ({ state, receiver }, { level }) =>
        state.tr.setNodeAttribute(receiver.position!, "level", level),
    }),
  },
  create: defineNodeCreation({
    input: z.strictObject({ title: z.string() }),
    execute: ({ type, state }, { title }) =>
      type.create({ level: 2 }, state.schema.text(title.toUpperCase())),
  }),
})
const custom = test.extend({
  document: f.document(),
  nodeTools: f.nodeTools.map((tool) => (tool.type === "heading" ? customHeading : tool)),
  markTools: f.markTools,
  basePath: "/",
})
custom("factory overrides are visible and authoritative through the CLI", async ({ harness }) => {
  const initial = await get(harness)
  const result = await harness.cli(["get", "schema", "nodes", "heading"])
  expect(result.exitCode).toBe(0)
  const descriptor = JSON.parse(result.stdout).tool
  expect(descriptor.create.inputSchema.required).toEqual(["title"])
  expect(descriptor.operations.map((op: { name: string }) => op.name)).not.toContain("remove")
  expect(
    descriptor.operations.find((op: { name: string }) => op.name === "setAttrs"),
  ).toMatchObject({
    description: "Only level 3",
    inputSchema: { properties: { level: { const: 3 } } },
  })
  for (const call of [
    { target: basicNode(initial, "heading").$ref, operation: "remove", args: {} },
    { target: basicNode(initial, "heading").$ref, operation: "setAttrs", args: { level: 2 } },
    { target: "@d1", operation: "appendChild", args: { type: "heading", text: "bypass" } },
  ]) {
    const failure = await harness.cli([
      "run",
      call.operation,
      "--ref",
      call.target,
      "--snapshot",
      initial.snapshot,
      "--args",
      JSON.stringify(call.args),
    ])
    expect(failure.exitCode).toBe(1)
    expect(await get(harness)).toEqual(initial)
  }
  let view = await batch(harness, initial, [
    { target: "@d1", operation: "appendChild", args: { type: "heading", title: "custom" } },
  ])
  const created = view.document.content!.at(-1)!
  expect(created).toMatchObject({
    type: "heading",
    attrs: { level: 2 },
    content: [{ text: "CUSTOM" }],
  })
  view = await batch(harness, view, [
    { target: created.$ref, operation: "setAttrs", args: { level: 3 } },
  ])
  expect(view.document.content!.at(-1)!.attrs!.level).toBe(3)
})
