import * as z from "zod"
import type { Mark, Node } from "prosemirror-model"
import { NodeSelectorSchema } from "./protocol.js"
import type { NodeSelector, MarkSelector, PointSelector } from "./protocol.js"
import type { LabelTarget } from "./labeling.js"
import { ToolReferenceError } from "./tools.js"

export const ReferenceEffectSchema = z.discriminatedUnion("kind", [
  z
    .strictObject({
      kind: z.literal("node"),
      ref: NodeSelectorSchema.shape.ref,
      position: z.number().int().min(0).nullable(),
    })
    .refine(
      ({ ref, position }) => (ref === "@d1") === (position === null),
      "Only the document reference can identify the root",
    ),
  z.strictObject({
    kind: z.literal("mark"),
    ref: z.string().regex(/^@m[1-9]\d*$/),
    position: z.number().int().min(0).nullable(),
    markIndex: z.number().int().min(0),
  }),
])
export type ReferenceEffect = z.infer<typeof ReferenceEffectSchema>

export interface ResolvedNode {
  readonly node: Node
  readonly path: readonly number[]
  /** Position before the node; null for the document root. */
  readonly position: number | null
  readonly from: number
  readonly to: number
  /** Text/content boundaries; null for non-text leaf nodes. */
  readonly contentFrom: number | null
  readonly contentTo: number | null
}

export interface ResolvedMark {
  readonly owner: ResolvedNode
  readonly ownerRef: string
  readonly mark: Mark
  readonly index: number
}

export interface ReferenceResolver {
  node(selector: NodeSelector): ResolvedNode
  mark(selector: MarkSelector): ResolvedMark
  point(selector: PointSelector): number
}

export function createReferenceResolver(
  document: Node,
  references: ReadonlyMap<string, LabelTarget>,
  invalidated: ReadonlyMap<string, string> = new Map(),
): ReferenceResolver {
  const nodeRefs = new Map(
    [...references]
      .filter(([, target]) => target.kind === "node")
      .map(([ref, target]) => [JSON.stringify(target.path), ref]),
  )
  function lookup(ref: string, kind: "node"): Extract<LabelTarget, { kind: "node" }>
  function lookup(ref: string, kind: "mark"): Extract<LabelTarget, { kind: "mark" }>
  function lookup(ref: string, kind: LabelTarget["kind"]): LabelTarget {
    const reason = invalidated.get(ref)
    if (reason) throw new ToolReferenceError(ref, reason)
    const target = references.get(ref)
    if (!target) throw new ToolReferenceError(ref, "unknown_reference", "unknown_reference")
    if (target.kind !== kind)
      throw new ToolReferenceError(ref, `expected_${kind}`, "reference_kind_mismatch")
    return target
  }
  function resolvePath(path: readonly number[]): ResolvedNode {
    let node = document
    let position: number | null = null
    for (const index of path) {
      let offset: number = position === null ? 0 : position + 1
      for (let sibling = 0; sibling < index; sibling++) offset += node.child(sibling).nodeSize
      position = offset
      node = node.child(index)
    }
    const from = position ?? 0
    const to = position === null ? document.content.size : from + node.nodeSize
    const contentFrom = position === null ? 0 : node.isText ? from : node.isLeaf ? null : from + 1
    const contentTo = position === null ? to : node.isText ? to : node.isLeaf ? null : to - 1
    return { node, path: [...path], position, from, to, contentFrom, contentTo }
  }
  return {
    node({ ref }) {
      return resolvePath(lookup(ref, "node").path)
    },
    mark({ ref }) {
      const target = lookup(ref, "mark")
      const owner = resolvePath(target.path)
      return {
        owner,
        ownerRef: nodeRefs.get(JSON.stringify(target.path))!,
        mark: owner.node.marks[target.markIndex]!,
        index: target.markIndex,
      }
    },
    point({ ref, edge }) {
      const target = resolvePath(lookup(ref, "node").path)
      const position =
        edge === "before"
          ? target.position
          : edge === "after"
            ? target.position === null
              ? null
              : target.to
            : edge === "start"
              ? target.contentFrom
              : edge === "end"
                ? target.contentTo
                : null
      if (position === null)
        throw new ToolReferenceError(ref, `invalid_edge_${edge}`, "invalid_reference_edge")
      return position
    },
  }
}
