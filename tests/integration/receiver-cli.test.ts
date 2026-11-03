import { documentOperation } from "../helpers/document-operations.js"
import { expect } from "vitest"
import { Plugin } from "prosemirror-state"
import { defineNodeOperation, defineNodeTool } from "@pmrest/core"
import type { ReadDocumentResponse, LabeledNode } from "@pmrest/core/protocol"
import type { Harness } from "../helpers/harness.js"
import * as z from "zod"
import { test } from "../helpers/integration.js"
import {
  receiverDocument,
  receiverNodeTools,
  receiverMarkTools,
} from "../fixtures/receiver-tools.js"

async function get(harness: Harness): Promise<ReadDocumentResponse> {
  const result = await harness.cli(["get"])
  expect(result.exitCode).toBe(0)
  expect(result.stderr).toBe("")
  return JSON.parse(result.stdout)
}
function node(view: ReadDocumentResponse, type: string): LabeledNode {
  function find(value: LabeledNode): LabeledNode | undefined {
    if (value.type === type) return value
    for (const child of value.content ?? []) {
      const found = find(child)
      if (found) return found
    }
    return undefined
  }
  const found = find(view.document)
  if (!found) throw new Error(`Missing ${type}`)
  return found
}
async function run(
  harness: Harness,
  view: ReadDocumentResponse,
  type: string,
  operation: string,
  args: unknown,
): Promise<ReadDocumentResponse> {
  const result = await harness.cli([
    "run",
    operation,
    "--ref",
    node(view, type).$ref,
    "--snapshot",
    view.snapshot,
    "--args",
    JSON.stringify(args),
  ])
  expect(result.exitCode, result.stderr).toBe(0)
  expect(result.stderr).toBe("")
  return JSON.parse(result.stdout)
}
const receiver = test.extend({
  document: receiverDocument(),
  nodeTools: receiverNodeTools,
  markTools: receiverMarkTools,
})
for (const basePath of ["/pmrest", "/api/pmrest/", "/"]) {
  const scenario = receiver.extend({ basePath })
  scenario(
    `receiver CLI discovery, editing, marks, creation, and approval at ${basePath}`,
    async ({ harness }) => {
      const initial = await get(harness)
      const discovery = await harness.cli([
        "get",
        "operations",
        "--ref",
        "@n1",
        "--snapshot",
        initial.snapshot,
      ])
      expect(discovery.exitCode).toBe(0)
      expect(JSON.parse(discovery.stdout)).toMatchObject({
        target: "@n1",
        type: "paragraph",
        kind: "node",
        tool: { status: "registered" },
      })
      const card = await harness.cli([
        "get",
        "operations",
        "--ref",
        node(initial, "approval_card").$ref,
        "--snapshot",
        initial.snapshot,
      ])
      const methods = JSON.parse(card.stdout).tool.operations.map((op: { name: string }) => op.name)
      expect(methods).toContain("approve")
      expect(methods).not.toContain("setAttrs")
      let view = await run(harness, initial, "paragraph", "insertText", {
        edge: "end",
        text: " tail",
      })
      view = await run(harness, view, "paragraph", "applyMark", {
        type: "strong",
        match: { text: "hello" },
      })
      view = await run(harness, view, "paragraph", "applyMark", {
        type: "link",
        attrs: { href: "/second" },
        match: { text: "hello", occurrence: 2 },
      })
      const text = node(view, "paragraph").content!
      expect(text[0]).toMatchObject({ text: "hello", marks: [{ type: "strong" }] })
      expect(
        text.find(
          (child) => child.text === "hello" && child.marks?.some((mark) => mark.type === "link"),
        ),
      ).toMatchObject({ marks: [{ type: "link", attrs: { href: "/second" } }] })
      view = await run(harness, view, "mention", "applyMark", { type: "strong" })
      expect(node(view, "mention").marks!.map((mark) => mark.type)).toEqual(["strong", "link"])
      view = await run(harness, view, "box", "applyMark", { type: "strong" })
      expect(node(view, "box")).toMatchObject({
        marks: [{ type: "strong" }],
        content: [{ text: "inside" }],
      })
      expect(node(view, "box").content![0]!.marks).toBeUndefined()
      const link = node(view, "mention").marks!.find((mark) => mark.type === "link")!
      const markDiscovery = await harness.cli([
        "get",
        "operations",
        "--ref",
        link.$ref,
        "--snapshot",
        view.snapshot,
      ])
      expect(JSON.parse(markDiscovery.stdout)).toMatchObject({ kind: "mark", type: "link" })
      const patch = await harness.cli([
        "run",
        "setAttrs",
        "--ref",
        link.$ref,
        "--snapshot",
        view.snapshot,
        "--args",
        '{"href":"/updated"}',
      ])
      expect(patch.exitCode).toBe(0)
      view = JSON.parse(patch.stdout)
      expect(node(view, "mention").marks!.find((mark) => mark.type === "link")!.attrs!.href).toBe(
        "/updated",
      )
      view = await run(harness, view, "doc", "appendChild", {
        type: "paragraph",
        text: "Next paragraph",
      })
      expect(view.document.content!.at(-1)).toMatchObject({
        type: "paragraph",
        content: [{ text: "Next paragraph" }],
      })
      view = await run(harness, view, "approval_card", "approve", {})
      expect(node(view, "approval_card").attrs!.status).toBe("approved")
      for (const resources of [["@n0", "approve"], ["@n1"], ["@app"]]) {
        const malformed = await harness.cli(["run", ...resources, "--snapshot", view.snapshot])
        expect(malformed.exitCode).toBe(1)
        expect(malformed.stdout).toBe("")
        expect(malformed.stderr).toContain("run requires one operation name")
      }
      for (const [operation, args, code] of [
        ["setAttrs", { status: "pending" }, "operation_not_available"],
        ["approve", { unexpected: true }, "invalid_arguments"],
      ] as const) {
        const failure = await harness.cli([
          "run",
          operation,
          "--ref",
          node(view, "approval_card").$ref,
          "--snapshot",
          view.snapshot,
          "--args",
          JSON.stringify(args),
        ])
        expect(failure.exitCode).toBe(1)
        for (const message of [
          code,
          "callIndex=0",
          `target=${node(view, "approval_card").$ref}`,
          `operation=${operation}`,
        ])
          expect(failure.stderr).toContain(message)
      }
      for (const command of [
        ["get", "operations", "--ref", "@n1"],
        ["run", "insertText", "--ref", "@n1", "--args", '{"edge":"end","text":"bad"}'],
      ]) {
        const stale = await harness.cli([...command, "--snapshot", initial.snapshot])
        expect(stale.exitCode).toBe(1)
        expect(stale.stderr).toContain("stale_snapshot")
        expect(stale.stdout).toBe("")
      }
      expect(await get(harness)).toEqual(view)
    },
  )

  scenario(
    `receiver CLI batches preserve original refs and roll back failures at ${basePath}`,
    async ({ harness }) => {
      const initial = await get(harness)
      const paragraph = node(initial, "paragraph").$ref
      const mention = node(initial, "mention").$ref
      const mark = node(initial, "mention").marks![0]!.$ref
      const approval = node(initial, "approval_card").$ref
      const malformed = await harness.cli(
        ["run-batch", "--file", "-"],
        JSON.stringify({
          snapshot: initial.snapshot,
          calls: [{ name: "approve", target: approval, operation: "approve", args: {} }],
        }),
      )
      expect(malformed.exitCode).toBe(1)
      expect(malformed.stderr).toContain("invalid_request")
      expect(await get(harness)).toEqual(initial)
      const failures = [
        [
          { target: mention, operation: "remove", args: {} },
          { target: mark, operation: "setAttrs", args: { href: "/lost" } },
        ],
        [
          { target: paragraph, operation: "insertText", args: { edge: "end", text: "discard" } },
          { target: approval, operation: "setAttrs", args: { status: "approved" } },
        ],
      ]
      for (const calls of failures) {
        const result = await harness.cli(
          ["run-batch", "--file", "-"],
          JSON.stringify({ snapshot: initial.snapshot, calls }),
        )
        expect(result.exitCode).toBe(1)
        expect(result.stdout).toBe("")
        for (const message of [
          "callIndex=1",
          `target=${calls[1]!.target}`,
          `operation=${calls[1]!.operation}`,
        ])
          expect(result.stderr).toContain(message)
        expect(await get(harness)).toEqual(initial)
      }
      const note = JSON.parse('{"__proto__":{"safe":[true,null,42]},"$ref":"literal"}')
      const calls = [
        {
          target: paragraph,
          operation: "insertBefore",
          args: { type: "paragraph", text: "Before" },
        },
        { target: paragraph, operation: "setAttrs", args: { note } },
        { target: mention, operation: "setAttrs", args: { label: "Changed" } },
        { target: mark, operation: "setAttrs", args: { href: "/new" } },
        {
          target: paragraph,
          operation: "replaceText",
          args: { match: { text: "hello", occurrence: 2 }, text: "world" },
        },
        { target: approval, operation: "approve", args: {} },
        { target: mark, operation: "remove", args: {} },
        { target: paragraph, operation: "insertText", args: { edge: "end", text: "!" } },
      ]
      const result = await harness.cli(
        ["run-batch", "--file", "-"],
        JSON.stringify({ snapshot: initial.snapshot, calls }),
      )
      expect(result.exitCode, result.stderr).toBe(0)
      const view: ReadDocumentResponse = JSON.parse(result.stdout)
      expect(view.snapshot).not.toBe(initial.snapshot)
      expect(view.document.content![0]!.content![0]!.text).toBe("Before")
      expect(view.document.content![1]!.attrs!.note).toEqual(note)
      expect(view.document.content![1]!.content![0]!.text).toBe("hello world")
      expect(node(view, "mention")).toMatchObject({ attrs: { id: "u1", label: "Changed" } })
      expect(node(view, "mention").marks).toBeUndefined()
      expect(node(view, "approval_card").attrs!.status).toBe("approved")
      expect(await get(harness)).toEqual(view)
    },
  )
}

for (const reject of [false, true]) {
  const plugin = new Plugin({
    filterTransaction: (tr) => !(reject && tr.docChanged),
    appendTransaction(transactions, _old, state) {
      if (transactions.some((tr) => tr.docChanged))
        return state.tr.insertText("Host ", 1).setMeta("host", true)
      return null
    },
  })
  let namedCalls = 0
  let receiverCalls = 0
  const named = documentOperation({
    name: "app.plugin",
    input: z.strictObject({}),
    execute: ({ state }) => {
      namedCalls++
      expect(state.plugins).toEqual([])
      return state.tr.setMeta("app", true)
    },
  })
  const paragraph = defineNodeTool({
    type: "paragraph",
    extends: receiverNodeTools[1]!,
    operations: {
      metadata: defineNodeOperation({
        input: z.strictObject({}),
        execute: ({ state }) => {
          receiverCalls++
          expect(state.plugins).toEqual([])
          return state.tr.setMeta("app", true)
        },
      }),
    },
  })
  const scenario = receiver.extend({
    plugins: [plugin],
    documentOperations: [named],
    nodeTools: [receiverNodeTools[0]!, paragraph, ...receiverNodeTools.slice(2)],
  })
  scenario(
    `receiver CLI reads actual host plugin results and stages document operations (reject=${reject})`,
    async ({ harness }) => {
      const initial = await get(harness)
      const view = await run(harness, initial, "paragraph", "insertText", {
        edge: "start",
        text: "CLI ",
      })
      expect(node(view, "paragraph").content![0]!.text).toBe(
        reject ? "hello hello" : "Host CLI hello hello",
      )
      const failed = await harness.cli([
        "run",
        "metadata",
        "--ref",
        "@n1",
        "--snapshot",
        view.snapshot,
      ])
      expect(failed.exitCode).toBe(1)
      expect(failed.stderr).toContain("unsupported_batch_metadata")
      expect(failed.stderr).toContain("callIndex=0")
      expect(receiverCalls).toBe(1)
      expect(await get(harness)).toEqual(view)
      const result = await harness.cli(["run", "app.plugin", "--snapshot", view.snapshot])
      expect(result.exitCode).toBe(1)
      expect(result.stderr).toContain("unsupported_batch_metadata")
      expect(namedCalls).toBe(1)
    },
  )
}
