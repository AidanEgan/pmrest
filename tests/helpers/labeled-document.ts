import { expect } from "vitest"
import { ReadDocumentResponseSchema } from "@pmrest/core/protocol"
import type { LabeledNode, ReadDocumentResponse } from "@pmrest/core/protocol"

export function stripLabels(node: LabeledNode): Record<string, unknown> {
  const { $ref, ...original } = node
  return {
    ...original,
    ...(node.marks ? { marks: node.marks.map(({ $ref, ...mark }) => mark) } : {}),
    ...(node.content ? { content: node.content.map(stripLabels) } : {}),
  }
}

export function expectDocument(
  value: unknown,
  expected: unknown,
): asserts value is ReadDocumentResponse {
  validateResponse(value)
  expect(stripLabels(value.document)).toEqual(expected)
}

function validateResponse(value: unknown): asserts value is ReadDocumentResponse {
  ReadDocumentResponseSchema.parse(value)
}
