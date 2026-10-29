import { expect } from "vitest"
import { test } from "../helpers/integration.js"
import { markedDocument } from "../fixtures/documents.js"

for (const basePath of ["/pmrest", "/api/pmrest/", "/"]) {
  const scenario = test.extend({ basePath })
  scenario(`get returns the document at ${basePath}`, async ({ harness, document }) => {
    const result = await harness.cli(["get"])
    expect(result.exitCode).toBe(0)
    expect(result.stderr).toBe("")
    expect(JSON.parse(result.stdout)).toEqual(document.toJSON())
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
