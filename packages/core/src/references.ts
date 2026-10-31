import type { Mark, Node } from "prosemirror-model"
import type { NodeSelector, MarkSelector, PointSelector } from "./protocol.js"
import type { LabelTarget } from "./labeling.js"
import { ToolError } from "./tools.js"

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
  available = true,
): ReferenceResolver {
  function lookup(ref: string, kind: "node"): Extract<LabelTarget, { kind: "node" }>
  function lookup(ref: string, kind: "mark"): Extract<LabelTarget, { kind: "mark" }>
  function lookup(ref: string, kind: LabelTarget["kind"]): LabelTarget {
    if (!available) {
      throw new ToolError(
        "reference_tracking_not_supported",
        "Reference resolution after a staged document edit requires batch tracking",
      )
    }
    const target = references.get(ref)
    if (!target) throw new ToolError("unknown_reference", `Unknown reference: ${ref}`)
    if (target.kind !== kind)
      throw new ToolError("reference_kind_mismatch", `Expected a ${kind} reference: ${ref}`)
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
      return { owner, mark: owner.node.marks[target.markIndex]!, index: target.markIndex }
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
        throw new ToolError("invalid_reference_edge", `Edge ${edge} is unavailable for ${ref}`)
      return position
    },
  }
}
