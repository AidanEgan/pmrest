import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "vitest"
import { CommandEnvelopeSchema } from "@prosemirror-rest/core/protocol"

const fixture = JSON.parse(await readFile(
  new URL("../../protocol/fixtures/command.json", import.meta.url), "utf8",
))

test("the shared wire fixture preserves nested JSON and null values", () => {
  assert.deepEqual(CommandEnvelopeSchema.parse(fixture), fixture)
})

test("a command can omit its target for document-level operations", () => {
  const { target, ...withoutTarget } = fixture
  assert.deepEqual(CommandEnvelopeSchema.parse(withoutTarget), withoutTarget)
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
