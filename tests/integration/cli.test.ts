import { mkdtemp, writeFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { onTestFinished } from "vitest"
import { defineTool } from "@pmrest/core"
import { NodeSelectorSchema } from "@pmrest/core/protocol"
import { expectDocument } from "../helpers/labeled-document.js"
import { expect } from "vitest"
import { test } from "../helpers/integration.js"
import { doc, p, markedDocument } from "../fixtures/documents.js"
import { discoveryDocument } from "../fixtures/discovery.js"
import { insertText } from "../fixtures/named-tools.js"

for (const basePath of ["/pmrest", "/api/pmrest/", "/"]) {
  const scenario = test.extend({ basePath })
  scenario(`get returns the document at ${basePath}`, async ({ harness, document }) => {
    const result = await harness.cli(["get"])
    expect(result.exitCode).toBe(0)
    expect(result.stderr).toBe("")
    expectDocument(JSON.parse(result.stdout), document.toJSON())
  })
}

for (const basePath of ["/pmrest", "/api/pmrest/", "/"]) {
  const discovery = test.extend({ document: discoveryDocument(), basePath })
  discovery(
    `CLI discovers schema types and details at ${basePath}`,
    async ({ harness, document }) => {
      async function get(...resources: string[]) {
        const result = await harness.cli(["get", "schema", ...resources])
        expect(result.exitCode).toBe(0)
        expect(result.stderr).toBe("")
        return JSON.parse(result.stdout)
      }
      expect(await get()).toEqual({ topNodeType: "article", resources: ["nodes", "marks"] })
      const { nodes } = await get("nodes")
      expect(nodes).toEqual([
        "article",
        "heading",
        "paragraph",
        "text",
        "mention",
        "panel",
        "code_block",
        "hard_break",
      ])
      expect(await get("nodes", "article")).toMatchObject({ contentExpression: "heading block*" })
      expect(await get("nodes", "paragraph")).toMatchObject({
        allowedMarks: ["strong", "link"],
        attributes: { note: { default: { kind: "json", value: { nested: [true, null, "Ada"] } } } },
      })
      expect(await get("marks")).toEqual({ marks: ["strong", "link", "code"] })
      expect(await get("marks", "link")).toMatchObject({
        excludedMarks: [],
        attributes: {
          href: { required: true, validation: { kind: "type", expression: "string" } },
        },
      })
      expect(await get("nodes", "mention")).toMatchObject({ isAtom: true, isInline: true })
      expectDocument(JSON.parse((await harness.cli(["get"])).stdout), document.toJSON())
      for (const resource of ["nodes", "marks"]) {
        const result = await harness.cli(["get", "schema", resource, "missing"])
        expect(result.exitCode).toBe(1)
        expect(result.stdout).toBe("")
        expect(result.stderr).toContain("404")
      }
    },
  )
}

const marked = test.extend({ document: markedDocument() })

for (const basePath of ["/pmrest", "/api/pmrest/", "/"]) {
  const discovery = test.extend({ basePath, tools: [insertText] })
  discovery(
    `CLI lists tools and their input schemas at ${basePath}`,
    async ({ harness, document }) => {
      const list = await harness.cli(["get", "tools"])
      expect(list.exitCode).toBe(0)
      expect(list.stderr).toBe("")
      expect(JSON.parse(list.stdout)).toEqual({
        tools: [{ name: "text.insert", description: insertText.description }],
      })
      const detail = await harness.cli(["get", "tools", "text.insert"])
      expect(detail.exitCode).toBe(0)
      expect(detail.stderr).toBe("")
      expect(JSON.parse(detail.stdout)).toMatchObject({
        name: "text.insert",
        inputSchema: {
          required: ["at", "text"],
          properties: {
            at: {
              type: "object",
              required: ["ref", "edge"],
              properties: {
                ref: { type: "string" },
                edge: { enum: ["before", "after", "start", "end"] },
              },
            },
            text: { type: "string" },
          },
        },
      })
      const missing = await harness.cli(["get", "tools", "missing"])
      expect(missing.exitCode).toBe(1)
      expect(missing.stdout).toBe("")
      expect(missing.stderr).toContain("404")
      expectDocument(JSON.parse((await harness.cli(["get"])).stdout), document.toJSON())
    },
  )
}

test("CLI discovers an empty tool registry", async ({ harness }) => {
  const result = await harness.cli(["get", "tools"])
  expect(result.exitCode).toBe(0)
  expect(JSON.parse(result.stdout)).toEqual({ tools: [] })
})

for (const basePath of ["/pmrest", "/api/pmrest/", "/"]) {
  const editing = test.extend({ basePath, tools: [insertText] })
  editing(
    `CLI inserts text and subsequent reads observe the edit at ${basePath}`,
    async ({ harness }) => {
      const initial = await harness.cli(["get"])
      expectDocument(JSON.parse(initial.stdout), doc(p("Hello Ada")).toJSON())
      const first = await harness.cli([
        "run",
        "text.insert",
        "--snapshot",
        JSON.parse(initial.stdout).snapshot,
        "--args",
        JSON.stringify({ at: { ref: "@n1", edge: "start" }, text: "New " }),
      ])
      expect(first.exitCode).toBe(0)
      expect(first.stderr).toBe("")
      expectDocument(JSON.parse(first.stdout), doc(p("New Hello Ada")).toJSON())
      const second = await harness.cli([
        "run",
        "text.insert",
        "--snapshot",
        JSON.parse(first.stdout).snapshot,
        "--args",
        JSON.stringify({ at: { ref: "@n1", edge: "end" }, text: "!" }),
      ])
      expect(second.exitCode).toBe(0)
      expectDocument(JSON.parse(second.stdout), doc(p("New Hello Ada!")).toJSON())
      const stale = await harness.cli([
        "run",
        "text.insert",
        "--snapshot",
        JSON.parse(initial.stdout).snapshot,
        "--args",
        JSON.stringify({ at: { ref: "@n1", edge: "end" }, text: "stale" }),
      ])
      expect(stale.exitCode).toBe(1)
      expect(stale.stdout).toBe("")
      expect(stale.stderr).toContain("stale_snapshot")
      const missingSnapshot = await harness.cli(["run", "text.insert", "--args", "{}"])
      expect(missingSnapshot.exitCode).toBe(1)
      expect(missingSnapshot.stderr).toContain("--snapshot")
      const read = await harness.cli(["get"])
      expect(read.exitCode).toBe(0)
      expectDocument(JSON.parse(read.stdout), doc(p("New Hello Ada!")).toJSON())
      expect(JSON.parse(first.stdout).snapshot).not.toBe(JSON.parse(initial.stdout).snapshot)
      expect(JSON.parse(second.stdout).snapshot).not.toBe(JSON.parse(first.stdout).snapshot)
      expect(JSON.parse(read.stdout)).toEqual(JSON.parse(second.stdout))
      for (const [name, args, error] of [
        ["missing", "{}", "unknown_tool"],
        ["text.insert", '{"at":{"ref":"@n1","edge":"start"},"text":42}', "invalid_arguments"],
        ["text.insert", '{"at":{"ref":"@d1","edge":"start"},"text":"x"}', "not_applicable"],
        ["text.insert", "{broken", "valid JSON"],
      ]) {
        const result = await harness.cli([
          "run",
          name!,
          "--snapshot",
          JSON.parse(second.stdout).snapshot,
          "--args",
          args!,
        ])
        expect(result.exitCode).toBe(1)
        expect(result.stdout).toBe("")
        expect(result.stderr).toContain(error!)
      }
      expect(JSON.parse((await harness.cli(["get"])).stdout)).toEqual(JSON.parse(second.stdout))
    },
  )
}

marked(
  "get preserves marks, an atom, and custom attributes across repeated commands",
  async ({ harness, document }) => {
    for (let i = 0; i < 2; i++) {
      const result = await harness.cli(["get"])
      expect(result.exitCode).toBe(0)
      expect(result.stderr).toBe("")
      expectDocument(JSON.parse(result.stdout), document.toJSON())
    }
  },
)

test("CLI failures are assertable results with empty stdout", async ({ harness }) => {
  const unknown = await harness.cli(["unknown"])
  expect(unknown.exitCode).toBe(1)
  expect(unknown.stdout).toBe("")
  expect(unknown.stderr).toContain("unknown command")
  const missing = await harness.cli(["get", "--base-path", "/missing"])
  expect(missing.exitCode).toBe(1)
  expect(missing.stdout).toBe("")
  expect(missing.stderr).toContain("404")
})

test("separate scenarios own different servers and initial documents", async ({ harness }) => {
  // This test uses the default document, independent of the marked scenario.
  const result = await harness.cli(["get"])
  expectDocument(JSON.parse(result.stdout), doc(p("Hello Ada")).toJSON())
})

async function batchFile(body: unknown) {
  const directory = await mkdtemp(join(tmpdir(), "pmrest-batch-"))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, "batch.json")
  await writeFile(path, JSON.stringify(body))
  return path
}

const removeNode = defineTool({
  name: "test.remove",
  input: NodeSelectorSchema,
  execute({ state, refs }, target) {
    const node = refs.node(target)
    return state.tr.delete(node.from, node.to)
  },
})
for (const basePath of ["/pmrest", "/api/pmrest/", "/"]) {
  const batches = test.extend({
    basePath,
    tools: [insertText, removeNode],
    document: markedDocument(),
  })
  batches(
    `CLI batches preserve refs and roll back failures at ${basePath}`,
    async ({ harness, document }) => {
      const initial = JSON.parse((await harness.cli(["get"])).stdout)
      const append = { name: "text.insert", args: { at: { ref: "@n1", edge: "end" }, text: "!" } }
      const invalidated = await batchFile({
        snapshot: initial.snapshot,
        calls: [
          { name: "test.remove", args: { ref: "@n3" } },
          { name: "text.insert", args: { at: { ref: "@n3", edge: "before" }, text: "bad" } },
        ],
      })
      const failure = await harness.cli(["run-batch", "--file", invalidated])
      expect(failure.exitCode).toBe(1)
      expect(failure.stdout).toBe("")
      for (const text of [
        "reference_invalidated",
        "callIndex=1",
        "toolName=text.insert",
        "ref=@n3",
        "reason=target_deleted",
      ])
        expect(failure.stderr).toContain(text)
      expect(JSON.parse((await harness.cli(["get"])).stdout)).toEqual(initial)
      const path = await batchFile({
        snapshot: initial.snapshot,
        calls: [
          { name: "text.insert", args: { at: { ref: "@n3", edge: "before" }, text: "New " } },
          append,
          append,
        ],
      })
      const result = await harness.cli(["run-batch", "--file", path])
      expect(result.exitCode).toBe(0)
      expect(result.stderr).toBe("")
      const view = JSON.parse(result.stdout)
      expect(view.snapshot).not.toBe(initial.snapshot)
      expect(view.document.content[0].content[0].text).toBe("Hello New ")
      expect(view.document.content[0].content[1].type).toBe("mention")
      expect(view.document.content[0].content.at(-1).text).toBe("!!")
      expect(JSON.parse((await harness.cli(["get"])).stdout)).toEqual(view)
      const stale = await harness.cli(["run-batch", "--file", path])
      expect(stale.exitCode).toBe(1)
      expect(stale.stderr).toContain("stale_snapshot")
      expect(document.textContent).toBe("Hello ")
    },
  )
}
