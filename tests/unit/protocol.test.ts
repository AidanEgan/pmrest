import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "vitest"
import {
  CommandEnvelopeSchema,
  ListMarkTypesResponseSchema,
  ListNodeTypesResponseSchema,
  ListToolsResponseSchema,
  ReadToolResponseSchema,
  ExecuteToolRequestSchema,
  ExecuteToolsRequestSchema,
  ExecutionErrorSchema,
  NodeSelectorSchema,
  MarkSelectorSchema,
  PointSelectorSchema,
  ReadDocumentResponseSchema,
  ReadMarkTypeResponseSchema,
  ReadNodeTypeResponseSchema,
  ReadSchemaOverviewResponseSchema,
} from "@pmrest/core/protocol"

const fixture = JSON.parse(
  await readFile(new URL("../../protocol/fixtures/command.json", import.meta.url), "utf8"),
)

test("the shared wire fixture preserves nested JSON and null values", () => {
  assert.deepEqual(CommandEnvelopeSchema.parse(fixture), fixture)
})

test("schema discovery fixtures preserve descriptor variants and optional fields", async () => {
  const discovery = JSON.parse(
    await readFile(
      new URL("../../protocol/fixtures/schema-discovery.json", import.meta.url),
      "utf8",
    ),
  )
  for (const [key, schema] of Object.entries({
    overview: ReadSchemaOverviewResponseSchema,
    nodeTypes: ListNodeTypesResponseSchema,
    markTypes: ListMarkTypesResponseSchema,
    node: ReadNodeTypeResponseSchema,
    mark: ReadMarkTypeResponseSchema,
  })) {
    assert.deepEqual(schema.parse(discovery[key]), discovery[key])
  }
  assert.equal(
    ReadNodeTypeResponseSchema.safeParse({
      ...discovery.node,
      attributes: {
        bad: { required: true, default: { kind: "json" }, validation: { kind: "none" } },
      },
    }).success,
    false,
  )
})

test("a command can omit its target for document-level operations", () => {
  const { target, ...withoutTarget } = fixture
  assert.deepEqual(CommandEnvelopeSchema.parse(withoutTarget), withoutTarget)
})

test("tool discovery fixtures preserve optional descriptions and nullable input schemas", async () => {
  const fixture = JSON.parse(
    await readFile(new URL("../../protocol/fixtures/tool-discovery.json", import.meta.url), "utf8"),
  )
  assert.deepEqual(ListToolsResponseSchema.parse(fixture.list), fixture.list)
  assert.deepEqual(ReadToolResponseSchema.parse(fixture.detail), fixture.detail)
  assert.deepEqual(ReadToolResponseSchema.parse(fixture.opaque), fixture.opaque)
  assert.deepEqual(ExecuteToolRequestSchema.parse(fixture.request), fixture.request)
  assert.deepEqual(ExecuteToolsRequestSchema.parse(fixture.batchRequest), fixture.batchRequest)
  assert.deepEqual(ExecutionErrorSchema.parse(fixture.batchError), fixture.batchError)
  assert.deepEqual(NodeSelectorSchema.parse(fixture.nodeSelector), fixture.nodeSelector)
  assert.deepEqual(MarkSelectorSchema.parse(fixture.markSelector), fixture.markSelector)
  assert.deepEqual(PointSelectorSchema.parse(fixture.pointSelector), fixture.pointSelector)
})

test("the envelope rejects malformed input and non-JSON arguments", () => {
  for (const invalid of [
    { ...fixture, name: "" },
    { ...fixture, target: 42 },
    { ...fixture, extra: true },
    { ...fixture, args: { callback() {} } },
    { ...fixture, args: { missing: undefined } },
  ]) {
    assert.equal(CommandEnvelopeSchema.safeParse(invalid).success, false)
  }
})

test("the labeled document fixture validates node and mark labels recursively", async () => {
  const fixture = JSON.parse(
    await readFile(
      new URL("../../protocol/fixtures/labeled-document.json", import.meta.url),
      "utf8",
    ),
  )
  assert.deepEqual(ReadDocumentResponseSchema.parse(fixture), fixture)
  for (const field of ["$ref", "type"]) {
    const invalid = structuredClone(fixture)
    delete invalid.document.content[0].content[1].marks[0][field]
    assert.equal(ReadDocumentResponseSchema.safeParse(invalid).success, false)
  }
  assert.equal(ReadDocumentResponseSchema.safeParse(fixture.document).success, false)
})

test("execution requests require an explicit nonempty snapshot", () => {
  for (const invalid of [{ args: {} }, { snapshot: "", args: {} }, { snapshot: 42, args: {} }]) {
    assert.equal(ExecuteToolRequestSchema.safeParse(invalid).success, false)
  }
})
