import { expect } from "vitest"
import { test } from "../helpers/integration.js"
import { markedDocument } from "../fixtures/documents.js"
import { discoveryDocument } from "../fixtures/discovery.js"

for (const basePath of ["/pmrest", "/api/pmrest/", "/"]) {
  const scenario = test.extend({ basePath })
  scenario(`get returns the document at ${basePath}`, async ({ harness, document }) => {
    const result = await harness.cli(["get"])
    expect(result.exitCode).toBe(0)
    expect(result.stderr).toBe("")
    expect(JSON.parse(result.stdout)).toEqual(document.toJSON())
  })
}

for (const basePath of ["/pmrest", "/api/pmrest/", "/"]) {
  const discovery = test.extend({ document: discoveryDocument(), basePath })
  discovery(`CLI discovers schema types and details at ${basePath}`, async ({ harness, document }) => {
    async function get(...resources: string[]) {
      const result = await harness.cli(["get", "schema", ...resources])
      expect(result.exitCode).toBe(0)
      expect(result.stderr).toBe("")
      return JSON.parse(result.stdout)
    }
    expect(await get()).toEqual({ topNodeType: "article", resources: ["nodes", "marks"] })
    const { nodes } = await get("nodes")
    expect(nodes).toEqual(["article", "heading", "paragraph", "text", "mention", "panel", "code_block", "hard_break"])
    expect(await get("nodes", "article")).toMatchObject({ contentExpression: "heading block*" })
    expect(await get("nodes", "paragraph")).toMatchObject({
      allowedMarks: ["strong", "link"], attributes: { note: { default: { kind: "json", value: { nested: [true, null, "Ada"] } } } },
    })
    expect(await get("marks")).toEqual({ marks: ["strong", "link", "code"] })
    expect(await get("marks", "link")).toMatchObject({
      excludedMarks: [], attributes: { href: { required: true, validation: { kind: "type", expression: "string" } } },
    })
    expect(await get("nodes", "mention")).toMatchObject({ isAtom: true, isInline: true })
    expect(JSON.parse((await harness.cli(["get"])).stdout)).toEqual(document.toJSON())
    for (const resource of ["nodes", "marks"]) {
      const result = await harness.cli(["get", "schema", resource, "missing"])
      expect(result.exitCode).toBe(1)
      expect(result.stdout).toBe("")
      expect(result.stderr).toContain("404")
    }
  })
}

const marked = test.extend({ document: markedDocument() })

marked("get preserves marks, an atom, and custom attributes across repeated commands", async ({ harness, document }) => {
  for (let i = 0; i < 2; i++) {
    const result = await harness.cli(["get"])
    expect(result.exitCode).toBe(0)
    expect(result.stderr).toBe("")
    expect(JSON.parse(result.stdout)).toEqual(document.toJSON())
  }
})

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
  expect(JSON.parse(result.stdout).content[0].content).toEqual([{ type: "text", text: "Hello Ada" }])
})
