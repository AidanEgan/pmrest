import type { Mark, Node } from "prosemirror-model"
import * as z from "zod"
import { ReadDocumentResponseSchema, ReadSliceResponseSchema } from "./protocol.js"
import type { LabeledDocument, LabeledNode } from "./protocol.js"

export type LabelTarget =
  | { kind: "node"; path: number[] }
  | { kind: "mark"; path: number[]; markIndex: number }

export interface DocumentIndex {
  references: Map<string, LabelTarget>
  labels: readonly string[]
  nodeOffsets: ReadonlyMap<string, number>
}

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

export function indexDocument(source: Node): DocumentIndex {
  const references = new Map<string, LabelTarget>()
  const nodeOffsets = new Map<string, number>()
  let nodeCounter = 0
  let markCounter = 0
  function visit(node: Node, path: number[]) {
    const ref = path.length === 0 ? "@d1" : `@n${++nodeCounter}`
    nodeOffsets.set(ref, references.size)
    references.set(ref, { kind: "node", path })
    node.marks.forEach((_, markIndex) => {
      references.set(`@m${++markCounter}`, { kind: "mark", path: [...path], markIndex })
    })
    node.forEach((child, _, index) => {
      visit(child, [...path, index])
    })
  }
  visit(source, [])
  return { references, labels: [...references.keys()], nodeOffsets }
}

function projectLabeledNode(
  source: Node,
  projection: DocumentProjection,
  labels: readonly string[],
  offset: number,
): JSONValue {
  const copy = projection === "pretty" ? projectPrettyNode(source) : projectJSONNode(source)
  // A subtree occupies a contiguous run in preorder, including its marks.
  let next = offset
  function takeLabel(): string {
    const label = labels[next++]
    if (label === undefined) throw new TypeError("Missing reference for projected content")
    return label
  }
  function visit(node: JSONValue) {
    if (!node || typeof node !== "object" || Array.isArray(node))
      throw new TypeError("Invalid node JSON")
    node.$ref = takeLabel()
    if (Array.isArray(node.marks))
      node.marks.forEach((mark) => {
        if (!mark || typeof mark !== "object" || Array.isArray(mark))
          throw new TypeError("Invalid mark JSON")
        mark.$ref = takeLabel()
      })
    if (Array.isArray(node.content)) node.content.forEach(visit)
  }
  visit(copy)
  return copy
}

export function labelDocument(
  source: Node,
  projection: DocumentProjection = "json",
  index = indexDocument(source),
): {
  document: LabeledDocument
  references: Map<string, LabelTarget>
} {
  const copy = projectLabeledNode(source, projection, index.labels, 0)
  const document = z
    .custom<LabeledDocument>(
      (value) => ReadDocumentResponseSchema.shape.document.safeParse(value).success,
    )
    .parse(copy)
  return { document, references: index.references }
}

export function labelSlice(
  source: Node,
  projection: DocumentProjection,
  index: DocumentIndex,
  root: string,
): LabeledNode {
  const offset = index.nodeOffsets.get(root)
  if (offset === undefined) throw new TypeError("Missing reference for slice root")
  return z
    .custom<LabeledNode>((value) => ReadSliceResponseSchema.shape.node.safeParse(value).success)
    .parse(projectLabeledNode(source, projection, index.labels, offset))
}
