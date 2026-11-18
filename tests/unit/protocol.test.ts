import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "vitest"
import {
  ListMarkTypesResponseSchema,
  ListNodeTypesResponseSchema,
  ExecuteOperationsRequestSchema,
  ExecutionErrorSchema,
  NodeSelectorSchema,
  SiblingRangeSelectorSchema,
  MarkSelectorSchema,
  PointSelectorSchema,
  TextMatchSelectorSchema,
  ReadDocumentResponseSchema,
  ReadSliceResponseSchema,
  ReadMarkTypeResponseSchema,
  ReadNodeTypeResponseSchema,
  ReadSchemaOverviewResponseSchema,
  OperationCallSchema,
  ReadOperationsResponseSchema,
} from "@pmrest/core/protocol"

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

test("selector fixtures preserve optional descriptions and nullable input schemas", async () => {
  const fixture = JSON.parse(
    await readFile(new URL("../../protocol/fixtures/selectors.json", import.meta.url), "utf8"),
  )
  assert.deepEqual(NodeSelectorSchema.parse(fixture.nodeSelector), fixture.nodeSelector)
  assert.deepEqual(
    SiblingRangeSelectorSchema.parse(fixture.siblingRangeSelector),
    fixture.siblingRangeSelector,
  )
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

test("a labeled slice permits a document or node reference only at its root", async () => {
  const fixture = JSON.parse(
    await readFile(new URL("../../protocol/fixtures/labeled-slice.json", import.meta.url), "utf8"),
  )
  assert.deepEqual(ReadSliceResponseSchema.parse(fixture), fixture)
  for (const ref of ["@d1", "@m1", "@n0"]) {
    const value = { ...fixture, node: { ...fixture.node, $ref: ref } }
    assert.equal(ReadSliceResponseSchema.safeParse(value).success, ref === "@d1")
  }
  fixture.node.content[0].$ref = "@d1"
  assert.equal(ReadSliceResponseSchema.safeParse(fixture).success, false)
})

test("operation calls are strict, JSON-only, and distinct from named calls", () => {
  const call = { target: "@d1", operation: "inspect", args: {} }
  for (const invalid of [
    { ...call, target: "@d2" },
    { ...call, target: "@n0" },
    { ...call, operation: " " },
    { ...call, name: "inspect" },
    { ...call, args: new Date(0) },
  ])
    assert.equal(OperationCallSchema.safeParse(invalid).success, false)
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
})

test("invocations allow omitted fields but reject invalid explicit snapshots and legacy envelopes", () => {
  assert.deepEqual(ExecuteOperationsRequestSchema.parse({ calls: [{ operation: "inspect" }] }), {
    calls: [{ operation: "inspect" }],
  })
  for (const snapshot of [null, "", 42])
    assert.equal(
      ExecuteOperationsRequestSchema.safeParse({ snapshot, calls: [{ operation: "inspect" }] })
        .success,
      false,
    )
  for (const call of [
    { name: "inspect", args: {} },
    { operation: "inspect", target: null },
    { operation: "inspect", target: "" },
  ])
    assert.equal(OperationCallSchema.safeParse(call).success, false)
})

test("invocation values preserve nested JSON through the shared transport fixture", async () => {
  const fixture = JSON.parse(
    await readFile(
      new URL("../../protocol/fixtures/invocation-values.json", import.meta.url),
      "utf8",
    ),
  )
  assert.deepEqual(OperationCallSchema.parse(fixture), fixture)
})

test("operation discovery responses require a resolved target", () => {
  const response = {
    snapshot: "s1",
    kind: "node",
    type: "doc",
    tool: { status: "unregistered", operations: [] },
  }
  assert.equal(ReadOperationsResponseSchema.safeParse(response).success, false)
  assert.equal(ReadOperationsResponseSchema.safeParse({ ...response, target: "@d1" }).success, true)
})
