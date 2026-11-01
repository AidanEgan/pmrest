import {
  assertKnownMarkAttributes,
  defineMarkApplication,
  defineMarkOperation,
  defineMarkTool,
  ToolError,
} from "@pmrest/core"
import type { MarkApplicationContext } from "@pmrest/core"
import type { Mark, MarkType, Schema } from "prosemirror-model"
import * as z from "zod"
import { attributes } from "./attributes.js"

function createMark(schema: Schema, type: MarkType, attrs: Record<string, unknown>): Mark {
  assertKnownMarkAttributes(type, attrs)
  const ownAttrs = Object.fromEntries(Object.entries(attrs))
  Object.setPrototypeOf(ownAttrs, null)
  try {
    const mark = type.create(ownAttrs)
    // Node.check validates mark attributes using the compiled runtime schema.
    schema.text("x", [mark]).check()
    return mark
  } catch (cause) {
    throw new ToolError("invalid_attributes", `Invalid attributes for mark ${type.name}`, { cause })
  }
}

function checkMark(mark: Mark, marks: readonly Mark[]) {
  if (!mark.isInSet(mark.addToSet(marks)))
    throw new ToolError("mark_excluded", `An existing mark excludes ${mark.type.name}`)
}

function apply(context: MarkApplicationContext, mark: Mark) {
  for (const target of context.targets) {
    if (!target.parent.type.allowsMarkType(mark.type))
      throw new ToolError(
        "mark_not_allowed",
        `Mark ${mark.type.name} is not allowed in ${target.parent.type.name}`,
      )
    checkMark(mark, target.node.marks)
  }
  const tr = context.state.tr
  for (const target of context.targets) {
    if (target.node.isText) tr.addMark(target.from, target.to, mark)
    else tr.addNodeMark(target.position, mark)
  }
  return tr
}

const remove = defineMarkOperation({
  description: "Remove only this mark occurrence, without changing atom contents.",
  input: z.strictObject({}),
  execute({ state, receiver }) {
    const { owner, mark } = receiver
    if (owner.position === null)
      throw new ToolError("not_applicable", "The document root has no mark operations")
    return owner.node.isText
      ? state.tr.removeMark(owner.from, owner.to, mark)
      : state.tr.removeNodeMark(owner.position, mark)
  },
})

const setAttrs = defineMarkOperation({
  description: "Patch declared attributes on this mark occurrence, preserving omitted values.",
  input: attributes,
  execute({ state, receiver, target }, patch) {
    const { owner, mark, ownerRef } = receiver
    if (owner.position === null)
      throw new ToolError("not_applicable", "The document root has no mark operations")
    const updated = createMark(state.schema, mark.type, { ...mark.attrs, ...patch })
    if (updated.eq(mark)) return state.tr
    checkMark(updated, mark.removeFromSet(owner.node.marks))
    const tr = state.tr
    if (owner.node.isText) {
      tr.removeMark(owner.from, owner.to, mark)
      tr.addMark(owner.from, owner.to, updated)
    } else {
      tr.removeNodeMark(owner.position, mark)
      tr.addNodeMark(owner.position, updated)
    }
    const final = tr.doc.nodeAt(owner.position)
    const markIndex = final?.marks.findIndex((candidate) => candidate.eq(updated)) ?? -1
    // Preserve continuity only when this owner remains one exact occurrence.
    if (
      final?.type === owner.node.type &&
      final.nodeSize === owner.node.nodeSize &&
      markIndex >= 0 &&
      !updated.isInSet(mark.removeFromSet(owner.node.marks))
    ) {
      return {
        transaction: tr,
        referenceEffects: [
          { kind: "node", ref: ownerRef, position: owner.position },
          { kind: "mark", ref: target, position: owner.position, markIndex },
        ],
      }
    }
    return tr
  },
})

export const genericMark = defineMarkTool({
  operations: { setAttrs, remove },
  apply: defineMarkApplication({
    description:
      "Apply schema-valid attributes to every selected inline occurrence, respecting permissions and exclusions.",
    input: z.strictObject({ attrs: attributes.optional() }),
    execute(context, { attrs = {} }) {
      return apply(context, createMark(context.state.schema, context.type, attrs))
    },
  }),
})

export function createBoldTool(type = "bold") {
  return defineMarkTool({ type, extends: genericMark })
}

export function createItalicTool(type = "italic") {
  return defineMarkTool({ type, extends: genericMark })
}

export function createUnderlineTool(type = "underline") {
  return defineMarkTool({ type, extends: genericMark })
}

export function createStrikeTool(type = "strike") {
  return defineMarkTool({ type, extends: genericMark })
}

export function createInlineCodeTool(type = "code") {
  return defineMarkTool({ type, extends: genericMark })
}

export function createLinkTool(type = "link") {
  return defineMarkTool({ type, extends: genericMark })
}
