import {
  assertKnownNodeAttributes,
  defineNodeCreation,
  defineNodeOperation,
  defineNodeTool,
  ToolError,
  resolveTextRange,
  resolveMarkRange,
} from "@pmrest/core"
import type { NodeOperationContext } from "@pmrest/core"
import { Fragment, Slice } from "prosemirror-model"
import type { Node } from "prosemirror-model"
import { ReplaceStep } from "prosemirror-transform"
import * as z from "zod"
import { attributes } from "./attributes.js"
import { TextMatchSelectorSchema } from "@pmrest/core/protocol"
import { pathAt, primaryResult } from "./results.js"
import { blockOperations } from "./structure.js"

const empty = z.strictObject({})
const descriptorShape = z.object({ type: z.string().min(1) }).loose()
type Descriptor = { type: string; [key: string]: unknown }
const descriptor = z.custom<Descriptor>((value) => descriptorShape.safeParse(value).success)

function replaceExactly(context: NodeOperationContext, from: number, to: number, node?: Node) {
  const slice = new Slice(Fragment.from(node), 0, 0)
  const tr = context.state.tr
  const result = tr.maybeStep(new ReplaceStep(from, to, slice))
  if (result.failed) throw new ToolError("invalid_placement", result.failed)
  return tr
}

function insertRelative(edge: "before" | "after" | "start" | "end") {
  return defineNodeOperation({
    description: `Create a registered node at the receiver's ${edge} edge, without fitting or filler.`,
    input: descriptor,
    results: primaryResult("node", "Inserted node."),
    execute(context, { type, ...args }) {
      const { receiver, state, refs, target } = context
      if ((edge === "start" || edge === "end") && (receiver.node.isLeaf || receiver.node.isAtom)) {
        throw new ToolError(
          "not_applicable",
          "Generic child insertion requires a non-atomic container",
        )
      }
      const position = refs.point({ ref: target, edge })
      const parent = state.doc.resolve(position).parent
      const node = context.createNode(type, args, { parent, position })
      const transaction = replaceExactly(context, position, position, node)
      return {
        transaction,
        results: { node: { kind: "node", path: pathAt(transaction.doc, position) } },
      }
    },
  })
}

const setAttrs = defineNodeOperation({
  description: "Patch declared node attributes, preserving unspecified values and content.",
  input: attributes,
  execute({ state, receiver }, patch) {
    const node = receiver.node
    if (node.isText)
      throw new ToolError("not_applicable", "Text nodes do not support generic attribute patches")
    assertKnownNodeAttributes(node.type, patch)
    const attrs = { ...node.attrs, ...patch }
    try {
      node.type.create(attrs, node.content, node.marks).check()
    } catch (cause) {
      throw new ToolError("invalid_attributes", `Invalid attributes for ${node.type.name}`, {
        cause,
      })
    }
    const tr = state.tr
    for (const [name, value] of Object.entries(patch)) {
      if (receiver.position === null) tr.setDocAttribute(name, value)
      else tr.setNodeAttribute(receiver.position, name, value)
    }
    return tr
  },
})

const remove = defineNodeOperation({
  description: "Remove the receiver without filling required content or changing its parent.",
  input: empty,
  execute(context) {
    if (context.receiver.position === null)
      throw new ToolError("not_applicable", "The document root cannot be removed")
    return replaceExactly(context, context.receiver.from, context.receiver.to)
  },
})

const insertTextAtEdge = defineNodeOperation({
  description: "Insert text at a receiver edge, inheriting the marks at that point.",
  input: z.strictObject({ edge: z.enum(["before", "after", "start", "end"]), text: z.string() }),
  execute(context, { edge, text }) {
    const { state, receiver, refs, target } = context
    if (!receiver.node.isText && receiver.node.isAtom && (edge === "start" || edge === "end"))
      throw new ToolError("not_applicable", "Generic text editing cannot enter an atom")
    const position = refs.point({ ref: target, edge })
    const point = state.doc.resolve(position)
    if (!point.parent.inlineContent)
      throw new ToolError("not_applicable", "Text requires an inline-content position")
    if (!text) return state.tr
    const node = context.createNode("text", { text }, { parent: point.parent, position })
    return replaceExactly(
      context,
      position,
      position,
      node.mark(node.marks.length ? node.marks : (state.storedMarks ?? point.marks())),
    )
  },
})

const replaceText = defineNodeOperation({
  description: "Replace whole text-only content or one exact text match, without deleting atoms.",
  input: z.strictObject({ text: z.string(), match: TextMatchSelectorSchema.optional() }),
  execute(context, { text, match }) {
    const { from, to } = resolveTextRange(context.receiver, match)
    if (!text) return replaceExactly(context, from, to)
    const point = context.state.doc.resolve(from)
    const node = context.createNode("text", { text }, { parent: point.parent, position: from })
    const marks = context.state.doc.nodeAt(from)?.marks ?? point.marks()
    return replaceExactly(context, from, to, node.mark(node.marks.length ? node.marks : marks))
  },
})

const applyMark = defineNodeOperation({
  description:
    "Apply a registered mark to the receiver or one exact text match, using its application behavior.",
  input: z.custom<{
    type: string
    match?: z.infer<typeof TextMatchSelectorSchema>
    [key: string]: unknown
  }>(
    (value) =>
      z
        .object({ type: z.string().min(1), match: TextMatchSelectorSchema.optional() })
        .loose()
        .safeParse(value).success,
  ),
  execute(context, { type, match, ...args }) {
    return context.applyMark(type, args, resolveMarkRange(context.receiver, match))
  },
})

const create = defineNodeCreation({
  description:
    "Create a schema-valid node from declared attributes, text, or registered child descriptors.",
  input: z
    .strictObject({
      attrs: attributes.optional(),
      text: z.string().optional(),
      content: z.array(descriptor).optional(),
    })
    .refine(
      (args) => args.text === undefined || args.content === undefined,
      "Provide text or content, not both",
    ),
  execute({ type, createNode, source }, { attrs = {}, text, content }) {
    assertKnownNodeAttributes(type, attrs)
    if (source && (text !== undefined || content !== undefined))
      throw new ToolError(
        "invalid_arguments",
        "Structural creation cannot supply replacement text or content",
      )
    // Supplied names are checked above; the runtime type drops source-only conversion fields.
    const ownAttrs = {
      ...(source?.kind === "convert"
        ? source.node.attrs
        : source?.kind === "restructure" && source.operation === "list.convert"
          ? source.originals[0]?.attrs
          : {}),
      ...attrs,
    }
    Object.setPrototypeOf(ownAttrs, null)
    if (type.isText)
      throw new ToolError("not_applicable", "Use the text tool's specialized creator")
    if (text !== undefined && (!type.inlineContent || type.isAtom))
      throw new ToolError(
        "not_applicable",
        "Text shorthand requires a non-atomic inline-content node",
      )
    let shell: Node
    try {
      shell = type.create(ownAttrs)
    } catch (cause) {
      throw new ToolError("invalid_node_creation", `Cannot create ${type.name}`, { cause })
    }
    const location = { parent: shell, position: null }
    const children =
      text !== undefined
        ? text
          ? [createNode("text", { text }, location)]
          : []
        : (content ?? []).map(({ type: childType, ...args }) =>
            createNode(childType, args, location),
          )
    // Let the host's node type construct its own Fragment (ESM/CommonJS constructors differ).
    const preserved =
      source && source.kind !== "convert"
        ? typeof source.nodes === "function"
          ? source.nodes(shell)
          : source.nodes
        : source?.node.content
    try {
      const node = type.create(
        ownAttrs,
        preserved ?? children,
        source?.kind === "convert" ? source.node.marks : undefined,
      )
      node.check()
      return node
    } catch (cause) {
      throw new ToolError(
        "invalid_node_creation",
        `Invalid content or attributes for ${type.name}`,
        { cause },
      )
    }
  },
})

export const genericNode = defineNodeTool({
  operations: {
    setAttrs,
    remove,
    insertBefore: insertRelative("before"),
    insertAfter: insertRelative("after"),
    prependChild: insertRelative("start"),
    appendChild: insertRelative("end"),
    insertText: insertTextAtEdge,
    replaceText,
    applyMark,
    ...blockOperations,
  },
  create,
})

export function createDocumentTool(type = "doc") {
  return defineNodeTool({
    type,
    extends: genericNode,
    create: false,
    operations: {
      remove: false,
      insertBefore: false,
      insertAfter: false,
      wrap: false,
      lift: false,
      convertTo: false,
    },
  })
}

export function createParagraphTool(type = "paragraph") {
  return defineNodeTool({ type, extends: genericNode })
}

export function createHeadingTool(type = "heading") {
  return defineNodeTool({ type, extends: genericNode })
}

export function createCodeBlockTool(type = "code_block") {
  return defineNodeTool({ type, extends: genericNode })
}

export function createBlockquoteTool(type = "blockquote") {
  return defineNodeTool({ type, extends: genericNode })
}

const leafNode = defineNodeTool({
  extends: genericNode,
  operations: {
    prependChild: false,
    appendChild: false,
    replaceText: false,
    convertTo: false,
    insertText: defineNodeOperation({
      description: "Insert text before or after this leaf, when its parent accepts inline text.",
      input: z.strictObject({ edge: z.enum(["before", "after"]), text: z.string() }),
      execute: insertTextAtEdge.execute,
    }),
  },
})

export function createImageTool(type = "image") {
  return defineNodeTool({ type, extends: leafNode })
}

export function createHardBreakTool(type = "hard_break") {
  return defineNodeTool({ type, extends: leafNode })
}

export function createHorizontalRuleTool(type = "horizontal_rule") {
  return defineNodeTool({
    type,
    extends: leafNode,
    operations: { insertText: false, applyMark: false },
  })
}

export function createTextTool(type = "text") {
  return defineNodeTool({
    type,
    extends: genericNode,
    operations: {
      setAttrs: false,
      prependChild: false,
      appendChild: false,
      wrap: false,
      lift: false,
      convertTo: false,
    },
    create: defineNodeCreation({
      input: z.strictObject({ text: z.string().min(1) }),
      execute({ state, type }, { text }) {
        if (!type.isText)
          throw new ToolError("not_applicable", "The text creator must bind the schema's text type")
        return state.schema.text(text)
      },
    }),
  })
}
