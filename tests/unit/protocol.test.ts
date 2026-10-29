import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "vitest"
import {
  CommandEnvelopeSchema, ListMarkTypesResponseSchema, ListNodeTypesResponseSchema,
  ListToolsResponseSchema, ReadToolResponseSchema,
  ExecuteToolRequestSchema,
  ReadMarkTypeResponseSchema, ReadNodeTypeResponseSchema, ReadSchemaOverviewResponseSchema,
} from "@pmrest/core/protocol"

const fixture = JSON.parse(await readFile(
  new URL("../../protocol/fixtures/command.json", import.meta.url), "utf8",
))

test("the shared wire fixture preserves nested JSON and null values", () => {
  assert.deepEqual(CommandEnvelopeSchema.parse(fixture), fixture)
})

test("schema discovery fixtures preserve descriptor variants and optional fields", async () => {
  const discovery = JSON.parse(await readFile(
    new URL("../../protocol/fixtures/schema-discovery.json", import.meta.url), "utf8",
  ))
  for (const [key, schema] of Object.entries({
    overview: ReadSchemaOverviewResponseSchema, nodeTypes: ListNodeTypesResponseSchema,
    markTypes: ListMarkTypesResponseSchema, node: ReadNodeTypeResponseSchema, mark: ReadMarkTypeResponseSchema,
  })) {
    assert.deepEqual(schema.parse(discovery[key]), discovery[key])
  }
  assert.equal(ReadNodeTypeResponseSchema.safeParse({
    ...discovery.node, attributes: { bad: { required: true, default: { kind: "json" }, validation: { kind: "none" } } },
  }).success, false)
})

test("a command can omit its target for document-level operations", () => {
  const { target, ...withoutTarget } = fixture
  assert.deepEqual(CommandEnvelopeSchema.parse(withoutTarget), withoutTarget)
})

test("tool discovery fixtures preserve optional descriptions and nullable input schemas", async () => {
  const fixture = JSON.parse(await readFile(new URL("../../protocol/fixtures/tool-discovery.json", import.meta.url), "utf8"))
  assert.deepEqual(ListToolsResponseSchema.parse(fixture.list), fixture.list)
  assert.deepEqual(ReadToolResponseSchema.parse(fixture.detail), fixture.detail)
  assert.deepEqual(ReadToolResponseSchema.parse(fixture.opaque), fixture.opaque)
  assert.deepEqual(ExecuteToolRequestSchema.parse(fixture.request), fixture.request)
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
