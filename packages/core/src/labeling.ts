import type { Mark, Node } from "prosemirror-model"
import * as z from "zod"
import { ReadDocumentResponseSchema } from "./protocol.js"
import type { LabeledDocument } from "./protocol.js"

export type LabelTarget =
  | { kind: "node"; path: number[] }
  | { kind: "mark"; path: number[]; markIndex: number }

const documentJSONSchema = z.json()
type JSONValue = z.infer<typeof documentJSONSchema>
export type DocumentProjection = "json" | "pretty"

function copyDocumentJSON(value: JSONValue): JSONValue {
  if (Array.isArray(value)) return Array.from(value, copyDocumentJSON)
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, copyDocumentJSON(item)]),
    )
  }
  return value
}

function displayFields({ type, attrs }: Node | Mark): Record<string, JSONValue> {
  const label: unknown = attrs.label
  return typeof label === "string" && label.length
    ? { type: type.name, attrs: { label } }
    : { type: type.name }
}

function projectPrettyNode(node: Node): JSONValue {
  const fields = displayFields(node)
  if (node.text !== undefined) fields.text = node.text
  if (node.marks.length) fields.marks = node.marks.map(displayFields)
  if (node.childCount) {
    const children: JSONValue[] = []
    node.forEach((child) => {
      children.push(projectPrettyNode(child))
    })
    fields.content = children
  }
  return fields
}

function projectJSONNode(source: Node): JSONValue {
  const json = source.toJSON()
  // Validate without adopting Zod's clone, which drops reserved JSON keys.
  documentJSONSchema.parse(json)
  return copyDocumentJSON(json)
}

export function labelDocument(
  source: Node,
  projection: DocumentProjection = "json",
): {
  document: LabeledDocument
  references: Map<string, LabelTarget>
} {
  const copy = projection === "pretty" ? projectPrettyNode(source) : projectJSONNode(source)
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
