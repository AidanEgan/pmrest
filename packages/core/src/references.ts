import * as z from "zod"
import type { Mark, Node } from "prosemirror-model"
import { NodeReferenceSchema, AliasSchema } from "./protocol.js"
import type { NodeSelector, MarkSelector, PointSelector, SiblingRangeSelector } from "./protocol.js"
import type { LabelTarget } from "./labeling.js"
import { ToolError, ToolReferenceError } from "./tools.js"

export const ReferenceEffectSchema = z.discriminatedUnion("kind", [
  z
    .strictObject({
      kind: z.literal("node"),
      ref: z.union([NodeReferenceSchema, AliasSchema]),
      position: z.number().int().min(0).nullable(),
    })
    .refine(
      ({ ref, position }) => ref.startsWith("$") || (ref === "@d1") === (position === null),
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
  siblings(selector: SiblingRangeSelector): readonly ResolvedNode[]
  /** Trusted continuity for unique unchanged occurrences or explicit same-type replacements. */
  preserve(document: Node, replacements?: ReadonlyMap<Node, Node>): readonly ReferenceEffect[]
}

export function createReferenceResolver(
  document: Node,
  references: ReadonlyMap<string, LabelTarget>,
  invalidated: ReadonlyMap<string, string> = new Map(),
  aliases: ReadonlyMap<string, string> = new Map(),
): ReferenceResolver {
  const nodeRefs = new Map(
    [...references]
      .filter(([, target]) => target.kind === "node")
      .map(([ref, target]) => [JSON.stringify(target.path), ref]),
  )
  function lookup(ref: string, kind: "node"): Extract<LabelTarget, { kind: "node" }>
  function lookup(ref: string, kind: "mark"): Extract<LabelTarget, { kind: "mark" }>
  function lookup(ref: string, kind: LabelTarget["kind"]): LabelTarget {
    const canonical = aliases.get(ref) ?? ref
    const reason = invalidated.get(canonical)
    if (reason)
      throw new ToolReferenceError(
        ref,
        reason,
        ref.startsWith("$") ? "alias_invalidated" : "reference_invalidated",
      )
    const target = references.get(canonical)
    if (!target) {
      const code = ref.startsWith("$") ? "unknown_alias" : "unknown_reference"
      throw new ToolReferenceError(ref, code, code)
    }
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
    return resolvedNode(node, path, position)
  }
  function resolvedNode(
    node: Node,
    path: readonly number[],
    position: number | null,
  ): ResolvedNode {
    const from = position ?? 0
    const to = position === null ? document.content.size : from + node.nodeSize
    const contentFrom = position === null ? 0 : node.isText ? from : node.isLeaf ? null : from + 1
    const contentTo = position === null ? to : node.isText ? to : node.isLeaf ? null : to - 1
    return { node, path: [...path], position, from, to, contentFrom, contentTo }
  }
  return {
    siblings({ from, to }) {
      const start = resolvePath(lookup(from.ref, "node").path)
      const end = resolvePath(lookup(to.ref, "node").path)
      if (
        !start.path.length ||
        start.path.length !== end.path.length ||
        start.path.slice(0, -1).some((part, i) => part !== end.path[i]) ||
        start.from > end.from
      )
        throw new ToolError(
          "invalid_range",
          "Range endpoints must be ordered sibling nodes below the root",
        )
      const parentPath = start.path.slice(0, -1)
      const result: ResolvedNode[] = []
      const parent = resolvePath(parentPath).node
      let position = start.from
      for (let index = start.path.at(-1)!; index <= end.path.at(-1)!; index++) {
        const node = parent.child(index)
        result.push(resolvedNode(node, [...parentPath, index], position))
        position += node.nodeSize
      }
      return result
    },
    preserve(next, replacements = new Map()) {
      const destinations = new Map<Node, (number | null)[]>()
      function visit(node: Node, position: number | null) {
        const positions = destinations.get(node) ?? []
        positions.push(position)
        destinations.set(node, positions)
        node.forEach((child, offset) => {
          visit(child, position === null ? offset : position + 1 + offset)
        })
      }
      visit(next, null)
      const originals = new Map<string, Node>()
      function indexOriginals(node: Node, path: readonly number[]) {
        originals.set(JSON.stringify(path), node)
        node.forEach((child, _offset, index) => {
          indexOriginals(child, [...path, index])
        })
      }
      indexOriginals(document, [])
      const owners = new Map<Node, number>()
      for (const target of references.values())
        if (target.kind === "node") {
          const node = originals.get(JSON.stringify(target.path))!
          owners.set(node, (owners.get(node) ?? 0) + 1)
        }
      const effects: ReferenceEffect[] = []
      for (const [ref, target] of references) {
        const old = originals.get(JSON.stringify(target.path))!
        const node = replacements.get(old) ?? old
        const positions = destinations.get(node)
        if (owners.get(old) !== 1 || positions?.length !== 1 || old.type !== node.type) continue
        const position = positions[0]!
        if (target.kind === "node") effects.push({ kind: "node", ref, position })
        else {
          const markIndex = node.marks.findIndex((mark) => mark.eq(old.marks[target.markIndex]!))
          if (markIndex >= 0) effects.push({ kind: "mark", ref, position, markIndex })
        }
      }
      return effects
    },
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
