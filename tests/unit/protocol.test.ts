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
  ExecuteOperationsRequestSchema,
  ExecutionErrorSchema,
  NodeSelectorSchema,
  MarkSelectorSchema,
  PointSelectorSchema,
  TextMatchSelectorSchema,
  ReadDocumentResponseSchema,
  ReadMarkTypeResponseSchema,
  ReadNodeTypeResponseSchema,
  ReadSchemaOverviewResponseSchema,
  OperationCallSchema,
  ReadOperationsResponseSchema,
} from "@pmrest/core/protocol"

const fixture = JSON.parse(
  await readFile(new URL("../../protocol/fixtures/command.json", import.meta.url), "utf8"),
)

test("operation discovery fixtures preserve status, descriptions, null schemas, and reserved JSON keys", async () => {
  const fixture = JSON.parse(
    await readFile(
      new URL("../../protocol/fixtures/operation-discovery.json", import.meta.url),
      "utf8",
    ),
  )
  for (const value of Object.values(fixture))
    assert.equal(ReadOperationsResponseSchema.safeParse(value).success, true)
  for (const change of [
    { target: "@d2" },
    { kind: "unknown" },
    { snapshot: "" },
    { extra: true },
    { tool: { status: "unknown", operations: [] } },
    { tool: { status: "registered", operations: [{ name: "bad" }] } },
  ]) {
    assert.equal(
      ReadOperationsResponseSchema.safeParse({ ...fixture.node, ...change }).success,
      false,
    )
  }
})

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
  assert.deepEqual(
    TextMatchSelectorSchema.parse(fixture.textMatchSelector),
    fixture.textMatchSelector,
  )
  assert.deepEqual(
    TextMatchSelectorSchema.parse(fixture.firstTextMatchSelector),
    fixture.firstTextMatchSelector,
  )
  assert.deepEqual(NodeSelectorSchema.parse(fixture.rootSelector), fixture.rootSelector)
  assert.deepEqual(OperationCallSchema.parse(fixture.operationCall), fixture.operationCall)
  assert.deepEqual(ExecutionErrorSchema.parse(fixture.operationError), fixture.operationError)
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

test("operation calls are strict, JSON-only, and distinct from named calls", () => {
  const call = { target: "@d1", operation: "inspect", args: {} }
  for (const invalid of [
    { ...call, target: "@d2" },
    { ...call, target: "@n0" },
    { ...call, operation: " " },
    { ...call, name: "inspect" },
    { ...call, args: new Date(0) },
    { target: "@n1", operation: "inspect" },
  ])
    assert.equal(OperationCallSchema.safeParse(invalid).success, false)
  assert.equal(
    ExecuteToolsRequestSchema.safeParse({ snapshot: "s1", calls: [call] }).success,
    false,
  )
})

test("only the root can carry @d1 in a labeled document", () => {
  const document = { $ref: "@d1", type: "article", content: [{ $ref: "@n1", type: "paragraph" }] }
  assert.equal(ReadDocumentResponseSchema.safeParse({ snapshot: "s1", document }).success, true)
  for (const ref of ["@n1", "@d2"])
    assert.equal(
      ReadDocumentResponseSchema.safeParse({ snapshot: "s1", document: { ...document, $ref: ref } })
        .success,
      false,
    )
  assert.equal(
    ReadDocumentResponseSchema.safeParse({
      snapshot: "s1",
      document: { ...document, content: [{ $ref: "@d1", type: "paragraph" }] },
    }).success,
    false,
  )
  assert.equal(NodeSelectorSchema.safeParse({ ref: "@d1" }).success, true)
  assert.equal(NodeSelectorSchema.safeParse({ ref: "@d2" }).success, false)
})

test("receiver execution contracts preserve their namespace and require explicit nonempty batches", async () => {
  const fixture = JSON.parse(
    await readFile(
      new URL("../../protocol/fixtures/operation-execution.json", import.meta.url),
      "utf8",
    ),
  )
  assert.equal(ExecuteOperationsRequestSchema.safeParse(fixture.request).success, true)
  assert.deepEqual(ExecutionErrorSchema.parse(fixture.failure), fixture.failure)
  const call = fixture.request.calls[0]
  for (const calls of [
    [],
    [{ ...call, name: "custom" }],
    [{ target: "@n0", operation: "remove", args: {} }],
    [call, { name: "custom", args: {} }],
  ]) {
    assert.equal(ExecuteOperationsRequestSchema.safeParse({ snapshot: "s1", calls }).success, false)
  }
  assert.equal(ExecuteToolsRequestSchema.safeParse(fixture.request).success, false)
})
