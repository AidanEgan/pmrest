import type { Node } from "prosemirror-model"
import * as z from "zod"
import type { LabeledNode } from "./protocol.js"

export type LabelTarget = { kind: "node"; path: number[] } | { kind: "mark"; path: number[]; markIndex: number }

const documentJSONSchema = z.json()
type JSONValue = z.infer<typeof documentJSONSchema>

function copyDocumentJSON(value: JSONValue): JSONValue {
  if (Array.isArray(value)) return Array.from(value, copyDocumentJSON)
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copyDocumentJSON(item)]))
  }
  return value
}

export function labelDocument(source: Node): { document: LabeledNode; references: Map<string, LabelTarget> } {
  const json = source.toJSON()
  // Validate without adopting Zod's clone, which drops reserved JSON keys.
  documentJSONSchema.parse(json)
  const copy = copyDocumentJSON(json)
  if (!copy || typeof copy !== "object" || Array.isArray(copy)) {
    throw new TypeError("Document must serialize to JSON-compatible data")
  }
  const document = copy as LabeledNode
  const references = new Map<string, LabelTarget>()
  let nodeCounter = 0
  let markCounter = 0
  function visit(node: LabeledNode, path: number[]) {
    node.$ref = `@n${++nodeCounter}`
    references.set(node.$ref, { kind: "node", path: [...path] })
    node.marks?.forEach((mark, markIndex) => {
      mark.$ref = `@m${++markCounter}`
      references.set(mark.$ref, { kind: "mark", path: [...path], markIndex })
    })
    node.content?.forEach((child, index) => visit(child, [...path, index]))
  }
  visit(document, [])
  return { document, references }
}
