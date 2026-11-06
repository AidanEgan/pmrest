import { defineNodeOperation, ToolError } from "@pmrest/core"
import type { NodeOperationContext } from "@pmrest/core"
import { NodeSelectorSchema } from "@pmrest/core/protocol"
import type { NodeSelector } from "@pmrest/core/protocol"
import { Fragment, NodeRange, Slice } from "prosemirror-model"
import { liftTarget, ReplaceAroundStep } from "prosemirror-transform"
import * as z from "zod"

import { pathAt, primaryResult } from "./results.js"

const targets = z.array(NodeSelectorSchema).min(1).optional()
const destination = { type: z.string().min(1), args: z.unknown().optional() }

function block(context: NodeOperationContext) {
  const { receiver, state } = context
  if (receiver.position === null || !receiver.node.isBlock || receiver.node.type.spec.isolating)
    throw new ToolError(
      "not_applicable",
      "Structural operations require a non-isolating block below the root",
    )
  const point = state.doc.resolve(receiver.position)
  for (let depth = 0; depth <= point.depth; depth++)
    if (point.node(depth).isAtom)
      throw new ToolError("not_applicable", "Structural operations cannot enter atoms")
  return point
}

function siblings(context: NodeOperationContext, selectors?: readonly NodeSelector[]) {
  const point = block(context)
  const selected = selectors ?? [{ ref: context.target }]
  const nodes = selected.map((selector) => context.refs.node(selector))
  if (nodes[0]?.position !== context.receiver.position)
    throw new ToolError("invalid_targets", "The first target must be the receiver")
  let end = context.receiver.from
  for (const node of nodes) {
    if (
      node.position === null ||
      !node.node.isBlock ||
      node.node.type.spec.isolating ||
      node.from !== end ||
      node.path.length !== context.receiver.path.length ||
      node.path.slice(0, -1).some((index, depth) => index !== context.receiver.path[depth])
    )
      throw new ToolError(
        "invalid_targets",
        "Targets must be ordered contiguous non-isolating sibling blocks",
      )
    end = node.to
  }
  return { point, nodes, from: context.receiver.from, to: end }
}

const wrap = defineNodeOperation({
  description:
    "Wrap this block or explicit contiguous siblings in one registered node, preserving content.",
  input: z.strictObject({ ...destination, targets }),
  results: primaryResult("wrapper", "Created wrapper."),
  execute(context, { type, args = {}, targets }) {
    const { point, nodes, from, to } = siblings(context, targets)
    const wrapper = context.createNode(type, args, {
      parent: point.parent,
      position: from,
      source: { kind: "wrap", nodes: nodes.map((target) => target.node) },
    })
    if (!wrapper.isBlock || wrapper.isLeaf || wrapper.isAtom)
      throw new ToolError("not_applicable", "Wrapping requires a non-atomic block container")
    const tr = context.state.tr
    const result = tr.maybeStep(
      new ReplaceAroundStep(
        from,
        to,
        from,
        to,
        new Slice(Fragment.from(wrapper.copy(Fragment.empty)), 0, 0),
        1,
        true,
      ),
    )
    if (result.failed) throw new ToolError("invalid_placement", result.failed)
    return { transaction: tr, results: { wrapper: { kind: "node", path: pathAt(tr.doc, from) } } }
  },
})

const lift = defineNodeOperation({
  description:
    "Lift this block or explicit contiguous siblings exactly one level, splitting the parent if needed.",
  input: z.strictObject({ targets }),
  execute(context, { targets }) {
    const { point, from, to } = siblings(context, targets)
    if (point.depth === 0 || point.parent.type.spec.isolating)
      throw new ToolError(
        "not_applicable",
        "Cannot lift across the document or an isolating boundary",
      )
    const range = new NodeRange(point, context.state.doc.resolve(to), point.depth)
    if (range.start !== from || liftTarget(range) !== point.depth - 1)
      throw new ToolError(
        "invalid_placement",
        "The immediate outer parent cannot accept these blocks",
      )
    return context.state.tr.lift(range, point.depth - 1)
  },
})

const convertTo = defineNodeOperation({
  description:
    "Convert this block using the destination creator, preserving content, shared attributes, and node marks.",
  input: z.strictObject(destination),
  results: primaryResult("node", "Converted block."),
  execute(context, { type, args = {} }) {
    const point = block(context)
    const { receiver } = context
    if (receiver.node.isLeaf || receiver.node.isAtom)
      throw new ToolError("not_applicable", "Cannot convert a leaf or opaque atom")
    const node = context.createNode(type, args, {
      parent: point.parent,
      position: receiver.from,
      source: { kind: "convert", node: receiver.node },
    })
    if (!node.isBlock || node.isLeaf || node.isAtom)
      throw new ToolError("not_applicable", "Conversion requires a non-atomic block destination")
    if (!point.parent.canReplace(point.index(), point.index() + 1, Fragment.from(node)))
      throw new ToolError("invalid_placement", "The parent does not accept the destination block")
    const transaction = context.state.tr.setNodeMarkup(
      receiver.from,
      node.type,
      node.attrs,
      node.marks,
    )
    return { transaction, results: { node: { kind: "node", path: receiver.path } } }
  },
})

export const blockOperations = { wrap, lift, convertTo }
