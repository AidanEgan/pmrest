import { documentOperation } from "../helpers/document-operations.js"
import { mkdtemp, writeFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { onTestFinished } from "vitest"

import { NodeSelectorSchema } from "@pmrest/core/protocol"
import { expectDocument } from "../helpers/labeled-document.js"
import { expect } from "vitest"
import { test } from "../helpers/integration.js"
import { doc, p, markedDocument } from "../fixtures/documents.js"
import { discoveryDocument } from "../fixtures/discovery.js"
import { insertText } from "../fixtures/document-operations.js"
import { prettyDocuments, runtimeAttributesDocument } from "../fixtures/pretty-documents.js"

for (const basePath of ["/pmrest", "/api/pmrest/", "/"]) {
  const scenario = test.extend({ basePath })
  scenario(`get returns the document at ${basePath}`, async ({ harness, document }) => {
    const result = await harness.cli(["get"])
    expect(result.exitCode).toBe(0)
    expect(result.stderr).toBe("")
    expectDocument(JSON.parse(result.stdout), document.toJSON())
  })
}

for (const [{ name, document, outline }, basePath] of [
  [prettyDocuments[0], "/pmrest"],
  [prettyDocuments[1], "/api/pmrest/"],
  [prettyDocuments[2], "/"],
] as const) {
  const scenario = test.extend({ document, basePath })
  scenario(`get --pretty reads ${name} at ${basePath}`, async ({ harness }) => {
    const json = await harness.cli(["get"])
    expect(json.exitCode).toBe(0)
    const { snapshot } = JSON.parse(json.stdout)

    const pretty = await harness.cli(["get", "--pretty"])
    expect(pretty.exitCode).toBe(0)
    expect(pretty.stderr).toBe("")
    expect(pretty.stdout).toBe(`snapshot "${snapshot}"\n${outline}`)
  })
}

const runtimeAttributes = test.extend({ document: runtimeAttributesDocument.document })
runtimeAttributes(
  "get --pretty reads documents with runtime-only attributes",
  async ({ harness }) => {
    const result = await harness.cli(["get", "--pretty"])
    expect(result.exitCode).toBe(0)
    expect(result.stderr).toBe("")
    expect(result.stdout.slice(result.stdout.indexOf("\n") + 1)).toBe(
      runtimeAttributesDocument.outline,
    )
  },
)

const slicedTable = test.extend({ document: prettyDocuments[2].document, basePath: "/api/pmrest/" })
slicedTable("CLI reads a nested table slice in JSON and pretty formats", async ({ harness }) => {
  const full = await harness.cli(["get"])
  expect(full.exitCode).toBe(0)
  const { snapshot } = JSON.parse(full.stdout)
  const slice = await harness.cli(["get", "--slice=@n10", "--snapshot", snapshot])
  expect(slice.exitCode).toBe(0)
  expect(slice.stderr).toBe("")
  expect(JSON.parse(slice.stdout)).toMatchObject({
    snapshot,
    node: {
      $ref: "@n10",
      type: "table_cell",
      content: [
        {
          $ref: "@n11",
          type: "paragraph",
          content: [
            {
              $ref: "@n12",
              type: "text",
              text: "Approved",
              marks: [{ $ref: "@m2", type: "strong" }],
            },
          ],
        },
      ],
    },
  })

  const pretty = await harness.cli(["get", "--pretty", "--slice", "@n10"])
  expect(pretty.exitCode).toBe(0)
  expect(pretty.stdout).toBe(`snapshot "${snapshot}"
@n10 table_cell
  @n11 paragraph
    @n12 text "Approved" [@m2 strong]
`)

  const stale = await harness.cli(["get", "--slice", "@n10", "--snapshot", "old", "--pretty"])
  expect(stale.exitCode).toBe(1)
  expect(stale.stdout).toBe("")
  expect(stale.stderr).toContain(`stale_snapshot; snapshot=${snapshot}`)
})

slicedTable("CLI limits depth relative to the document or slice root", async ({ harness }) => {
  const shallow = await harness.cli(["get", "--depth=1"])
  expect(shallow.exitCode).toBe(0)
  const { snapshot, document } = JSON.parse(shallow.stdout)
  expect(document.content.map((node: { $ref: string }) => node.$ref)).toEqual(["@n1", "@n3"])
  expect(document.content.every((node: object) => !("content" in node))).toBe(true)

  const root = await harness.cli(["get", "--depth", "0", "--pretty"])
  expect(root.exitCode).toBe(0)
  expect(root.stdout).toBe(`snapshot "${snapshot}"\n@d1 doc\n`)

  const slice = await harness.cli([
    "get",
    "--slice=@n3",
    "--depth=1",
    "--pretty",
    "--snapshot",
    snapshot,
  ])
  expect(slice.exitCode).toBe(0)
  expect(slice.stderr).toBe("")
  expect(slice.stdout).toBe(
    `snapshot "${snapshot}"\n@n3 bullet_list\n  @n4 list_item\n  @n15 list_item\n`,
  )
})

runtimeAttributes(
  "CLI can read a JSON slice next to runtime-only attributes",
  async ({ harness }) => {
    const result = await harness.cli(["get", "--slice", "@n3"])
    expect(result.exitCode).toBe(0)
    expect(JSON.parse(result.stdout)).toMatchObject({
      node: {
        $ref: "@n3",
        type: "paragraph",
        content: [{ $ref: "@n4", type: "text", text: "Visible" }],
      },
    })
  },
)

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
  const discovery = test.extend({ basePath, documentOperations: [insertText] })
  discovery(
    `CLI lists tools and their input schemas at ${basePath}`,
    async ({ harness, document }) => {
      const list = await harness.cli(["get", "operations"])
      expect(list.exitCode).toBe(0)
      const operations = JSON.parse(list.stdout).tool.operations
      expect(operations).toMatchObject([
        { name: "text.insert", inputSchema: { required: ["at", "text"] } },
      ])
      const removed = await harness.cli(["get", "tools"])
      expect(removed.exitCode).toBe(1)
      expectDocument(JSON.parse((await harness.cli(["get"])).stdout), document.toJSON())
    },
  )
}

test("CLI discovers an empty tool registry", async ({ harness }) => {
  const result = await harness.cli(["get", "operations"])
  expect(result.exitCode).toBe(0)
  expect(JSON.parse(result.stdout).tool).toEqual({ status: "unregistered", operations: [] })
})

for (const basePath of ["/pmrest", "/api/pmrest/", "/"]) {
  const editing = test.extend({ basePath, documentOperations: [insertText] })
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
      expect(missingSnapshot.stderr).toContain("invalid_arguments")
      const read = await harness.cli(["get"])
      expect(read.exitCode).toBe(0)
      expectDocument(JSON.parse(read.stdout), doc(p("New Hello Ada!")).toJSON())
      expect(JSON.parse(first.stdout).snapshot).not.toBe(JSON.parse(initial.stdout).snapshot)
      expect(JSON.parse(second.stdout).snapshot).not.toBe(JSON.parse(first.stdout).snapshot)
      expect(JSON.parse(read.stdout)).toEqual(JSON.parse(second.stdout))
      for (const [name, args, error] of [
        ["missing", "{}", "operation_not_available"],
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

const removeNode = documentOperation({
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
    documentOperations: [insertText, removeNode],
    document: markedDocument(),
  })
  batches(
    `CLI batches preserve refs and roll back failures at ${basePath}`,
    async ({ harness, document }) => {
      const initial = JSON.parse((await harness.cli(["get"])).stdout)
      const append = {
        operation: "text.insert",
        args: { at: { ref: "@n1", edge: "end" }, text: "!" },
      }
      const invalidated = await batchFile({
        snapshot: initial.snapshot,
        calls: [
          { operation: "test.remove", args: { ref: "@n3" } },
          { operation: "text.insert", args: { at: { ref: "@n3", edge: "before" }, text: "bad" } },
        ],
      })
      const failure = await harness.cli(["run-batch", "--file", invalidated])
      expect(failure.exitCode).toBe(1)
      expect(failure.stdout).toBe("")
      for (const text of [
        "reference_invalidated",
        "callIndex=1",
        "operation=text.insert",
        "ref=@n3",
        "reason=target_deleted",
      ])
        expect(failure.stderr).toContain(text)
      expect(JSON.parse((await harness.cli(["get"])).stdout)).toEqual(initial)
      const path = await batchFile({
        snapshot: initial.snapshot,
        calls: [
          { operation: "text.insert", args: { at: { ref: "@n3", edge: "before" }, text: "New " } },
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
