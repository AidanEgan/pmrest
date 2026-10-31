import type { Node } from "prosemirror-model"
import * as z from "zod"
import { ReadDocumentResponseSchema } from "./protocol.js"
import type { LabeledDocument } from "./protocol.js"

export type LabelTarget =
  | { kind: "node"; path: number[] }
  | { kind: "mark"; path: number[]; markIndex: number }

const documentJSONSchema = z.json()
type JSONValue = z.infer<typeof documentJSONSchema>

function copyDocumentJSON(value: JSONValue): JSONValue {
  if (Array.isArray(value)) return Array.from(value, copyDocumentJSON)
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, copyDocumentJSON(item)]),
    )
  }
  return value
}

export function labelDocument(source: Node): {
  document: LabeledDocument
  references: Map<string, LabelTarget>
} {
  const json = source.toJSON()
  // Validate without adopting Zod's clone, which drops reserved JSON keys.
  documentJSONSchema.parse(json)
  const copy = copyDocumentJSON(json)
  if (!copy || typeof copy !== "object" || Array.isArray(copy)) {
    throw new TypeError("Document must serialize to JSON-compatible data")
  }
  const references = new Map<string, LabelTarget>()
  let nodeCounter = 0
  let markCounter = 0
  function visit(node: JSONValue, path: number[]) {
    if (!node || typeof node !== "object" || Array.isArray(node))
      throw new TypeError("Invalid node JSON")
    node.$ref = path.length === 0 ? "@d1" : `@n${++nodeCounter}`
    references.set(node.$ref, { kind: "node", path: [...path] })
    if (Array.isArray(node.marks))
      node.marks.forEach((mark, markIndex) => {
        if (!mark || typeof mark !== "object" || Array.isArray(mark))
          throw new TypeError("Invalid mark JSON")
        mark.$ref = `@m${++markCounter}`
        references.set(mark.$ref, { kind: "mark", path: [...path], markIndex })
      })
    if (Array.isArray(node.content))
      node.content.forEach((child, index) => {
        visit(child, [...path, index])
      })
  }
  visit(copy, [])
  const document = z
    .custom<LabeledDocument>(
      (value) => ReadDocumentResponseSchema.shape.document.safeParse(value).success,
    )
    .parse(copy)
  return { document, references }
}
