import type { Node } from "prosemirror-model"
import { TextMatchSelectorSchema } from "./protocol.js"
import type { TextMatchSelector } from "./protocol.js"
import type { ResolvedNode } from "./references.js"
import { ToolError } from "./tools.js"

export interface TextRange {
  readonly from: number
  readonly to: number
}

export interface MarkTarget extends TextRange {
  readonly node: Node
  readonly position: number
  readonly parent: Node
}

export function resolveTextMatch(receiver: ResolvedNode, selector: TextMatchSelector): TextRange {
  const match = TextMatchSelectorSchema.parse(selector)
  const runs: { from: number; text: string }[] = []
  let current: (typeof runs)[number] | undefined
  function visit(node: Node, position: number) {
    if (node.isText) {
      if (current && current.from + current.text.length === position) current.text += node.text!
      else {
        current = { from: position, text: node.text! }
        runs.push(current)
      }
      return
    }
    current = undefined
    if (node.isAtom) return
    node.forEach((child, offset) => {
      visit(child, position + 1 + offset)
    })
    current = undefined
  }
  if (receiver.position === null) {
    receiver.node.forEach((child, offset) => {
      visit(child, offset)
    })
  } else visit(receiver.node, receiver.from)

  let remaining = match.occurrence ?? 1
  for (const run of runs) {
    let cursor = 0
    while (cursor <= run.text.length - match.text.length) {
      const index = run.text.indexOf(match.text, cursor)
      if (index < 0) break
      const end = index + match.text.length
      const qualifies =
        (match.before === undefined || run.text.slice(0, index).endsWith(match.before)) &&
        (match.after === undefined || run.text.slice(end).startsWith(match.after))
      if (qualifies && --remaining === 0) return { from: run.from + index, to: run.from + end }
      cursor = qualifies ? end : index + 1
    }
  }
  throw new ToolError("match_not_found", "The requested text occurrence was not found")
}

/** Whole text/textblock content, or one exact match in a broader scope. */
export function resolveTextRange(receiver: ResolvedNode, match?: TextMatchSelector): TextRange {
  if (match) return resolveTextMatch(receiver, match)
  if (receiver.node.isText) return { from: receiver.from, to: receiver.to }
  if (receiver.node.isTextblock && !receiver.node.isAtom) {
    let textOnly = true
    receiver.node.forEach((child) => {
      if (!child.isText) textOnly = false
    })
    if (textOnly) return { from: receiver.contentFrom!, to: receiver.contentTo! }
  }
  throw new ToolError("not_applicable", "Whole text replacement requires text-only content")
}

export function resolveMarkRange(receiver: ResolvedNode, match?: TextMatchSelector): TextRange {
  if (match) return resolveTextMatch(receiver, match)
  if (receiver.node.isText || (receiver.node.isInline && receiver.node.isAtom))
    return { from: receiver.from, to: receiver.to }
  if (receiver.node.isTextblock && !receiver.node.isAtom)
    return { from: receiver.contentFrom!, to: receiver.contentTo! }
  throw new ToolError(
    "not_applicable",
    "Whole marking requires text, a textblock, or an inline atom",
  )
}

/** Resolve inline occurrences without descending into atoms or accepting partial atoms. */
export function resolveMarkTargets(document: Node, range: TextRange): readonly MarkTarget[] {
  const { from, to } = range
  if (
    !Number.isInteger(from) ||
    !Number.isInteger(to) ||
    from < 0 ||
    to <= from ||
    to > document.content.size
  )
    throw new ToolError("not_applicable", "Mark application requires a nonempty document range")
  const targets: MarkTarget[] = []
  document.nodesBetween(from, to, (node, position, parent) => {
    if (node.isInline && (node.isText || node.isAtom)) {
      if (!node.isText && (from > position || to < position + node.nodeSize))
        throw new ToolError("not_applicable", "Mark application cannot select part of an atom")
      targets.push({
        node,
        position,
        parent: parent!,
        from: Math.max(from, position),
        to: Math.min(to, position + node.nodeSize),
      })
      return false
    }
    if (node.isAtom)
      throw new ToolError("not_applicable", "Mark application cannot enter block atoms")
    return true
  })
  if (!targets.length) throw new ToolError("not_applicable", "No inline mark targets")
  return targets
}
