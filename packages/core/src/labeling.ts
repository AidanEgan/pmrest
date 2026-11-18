import { Fragment } from "prosemirror-model"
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
  subtreeEnds: readonly number[]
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

function projectPrettyNode(node: Node, depth: number): JSONValue {
  const fields = displayFields(node)
  if (node.text !== undefined) fields.text = node.text
  if (node.marks.length) fields.marks = node.marks.map(displayFields)
  if (depth > 0 && node.childCount) {
    const children: JSONValue[] = []
    node.forEach((child) => {
      children.push(projectPrettyNode(child, depth - 1))
    })
    fields.content = children
  }
  return fields
}

function boundedNodeJSON(node: Node, depth: number): Record<string, unknown> {
  const json: Record<string, unknown> = node.copy(Fragment.empty).toJSON()
  if (depth > 0 && node.childCount) {
    const children: Record<string, unknown>[] = []
    node.forEach((child) => {
      children.push(boundedNodeJSON(child, depth - 1))
    })
    json.content = children
  }
  return json
}

function projectJSONNode(source: Node, depth: number | undefined): JSONValue {
  const json = depth === undefined ? source.toJSON() : boundedNodeJSON(source, depth)
  // Validate without adopting Zod's clone, which drops reserved JSON keys.
  documentJSONSchema.parse(json)
  return copyDocumentJSON(json)
}

export function indexDocument(source: Node): DocumentIndex {
  const references = new Map<string, LabelTarget>()
  const nodeOffsets = new Map<string, number>()
  const subtreeEnds: number[] = []
  let nodeCounter = 0
  let markCounter = 0
  function visit(node: Node, path: number[]) {
    const ref = path.length === 0 ? "@d1" : `@n${++nodeCounter}`
    const offset = references.size
    nodeOffsets.set(ref, offset)
    references.set(ref, { kind: "node", path })
    node.marks.forEach((_, markIndex) => {
      references.set(`@m${++markCounter}`, { kind: "mark", path: [...path], markIndex })
    })
    node.forEach((child, _, index) => {
      visit(child, [...path, index])
    })
    subtreeEnds[offset] = references.size
  }
  visit(source, [])
  return { references, labels: [...references.keys()], nodeOffsets, subtreeEnds }
}

function projectLabeledNode(
  source: Node,
  projection: DocumentProjection,
  index: DocumentIndex,
  offset: number,
  depth?: number,
): JSONValue {
  const maxDepth = depth ?? Infinity
  const copy =
    projection === "pretty" ? projectPrettyNode(source, maxDepth) : projectJSONNode(source, depth)
  // A subtree occupies a contiguous run in preorder, including its marks.
  let next = offset
  function takeLabel(): string {
    const label = index.labels[next++]
    if (label === undefined) throw new TypeError("Missing reference for projected content")
    return label
  }
  function visit(node: JSONValue, remaining: number) {
    if (!node || typeof node !== "object" || Array.isArray(node))
      throw new TypeError("Invalid node JSON")
    const start = next
    node.$ref = takeLabel()
    if (Array.isArray(node.marks))
      node.marks.forEach((mark) => {
        if (!mark || typeof mark !== "object" || Array.isArray(mark))
          throw new TypeError("Invalid mark JSON")
        mark.$ref = takeLabel()
      })
    if (remaining === 0) {
      // Skip the hidden descendants so the next sibling keeps its original reference.
      next = index.subtreeEnds[start]!
    } else if (Array.isArray(node.content)) {
      node.content.forEach((child) => {
        visit(child, remaining - 1)
      })
    }
  }
  visit(copy, maxDepth)
  return copy
}

export function labelDocument(
  source: Node,
  projection: DocumentProjection = "json",
  index = indexDocument(source),
  depth?: number,
): {
  document: LabeledDocument
  references: Map<string, LabelTarget>
} {
  const copy = projectLabeledNode(source, projection, index, 0, depth)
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
  depth?: number,
): LabeledNode {
  const offset = index.nodeOffsets.get(root)
  if (offset === undefined) throw new TypeError("Missing reference for slice root")
  return z
    .custom<LabeledNode>((value) => ReadSliceResponseSchema.shape.node.safeParse(value).success)
    .parse(projectLabeledNode(source, projection, index, offset, depth))
}
