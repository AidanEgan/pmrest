import {
  defineNodeTool,
  defineNodeOperation,
  defineNodeCreation,
  ToolError,
  assertKnownNodeAttributes,
  resolveTextMatch,
} from "@pmrest/core"
import type { NodeOperationContext, NodeCreationContext, ResolvedNode } from "@pmrest/core"
import {
  SiblingRangeSelectorSchema,
  PointSelectorSchema,
  TextMatchSelectorSchema,
} from "@pmrest/core/protocol"
import type { SiblingRangeSelector } from "@pmrest/core/protocol"
import type { Node, NodeType, Schema } from "prosemirror-model"
import { Fragment, Slice } from "prosemirror-model"
import { ReplaceStep } from "prosemirror-transform"
import * as z from "zod"
import { genericNode } from "./nodes.js"
import type { NodeResults, OperationResults } from "@pmrest/core"
import { attributes } from "./attributes.js"

export interface ListBindings {
  readonly bulletList: string
  readonly orderedList: string
  readonly listItem: string
  readonly paragraph: string
  readonly orderAttribute?: string
  readonly task?: { readonly list: string; readonly item: string; readonly checked: string }
}
export const standardListBindings: ListBindings = Object.freeze({
  bulletList: "bullet_list",
  orderedList: "ordered_list",
  listItem: "list_item",
  paragraph: "paragraph",
  orderAttribute: "order",
})
const empty = z.strictObject({})
const value = z.unknown().optional()
const range = SiblingRangeSelectorSchema.optional()
const parts = z.strictObject({ left: value, right: value }).optional()
const at = z.union([
  PointSelectorSchema,
  z.strictObject({ match: TextMatchSelectorSchema, edge: z.enum(["before", "after"]) }),
])

function fail(message: string): never {
  throw new ToolError("not_applicable", message)
}
function children(node: Node): Node[] {
  const result: Node[] = []
  node.forEach((child) => {
    result.push(child)
  })
  return result
}
function itemName(b: ListBindings, list: string) {
  return list === b.task?.list ? b.task.item : b.listItem
}
function kinds(b: ListBindings) {
  return [b.bulletList, b.orderedList, ...(b.task ? [b.task.list] : [])]
}
function type(schema: Schema, name: string): NodeType {
  const result = schema.nodes[name]
  if (!result) fail(`Missing bound list schema type: ${name}`)
  return result
}
function validate(schema: Schema, b: ListBindings) {
  const names = [...kinds(b), b.listItem, b.paragraph, ...(b.task ? [b.task.item] : [])]
  if (new Set(names).size !== names.length) fail("List roles must bind distinct schema types")
  const paragraph = type(schema, b.paragraph)
  if (!paragraph.isTextblock || paragraph.isAtom)
    fail("Lists require a non-atomic paragraph textblock")
  for (const name of kinds(b)) {
    const list = type(schema, name),
      item = type(schema, itemName(b, name))
    if (
      !list.isBlock ||
      list.isAtom ||
      list.spec.isolating ||
      !item.isBlock ||
      item.isAtom ||
      item.spec.isolating ||
      !list.contentMatch.matchType(item)
    )
      fail("List bindings require non-atomic block containers accepting their bound items")
  }
  assertKnownNodeAttributes(type(schema, b.orderedList), {
    [b.orderAttribute ?? "order"]: undefined,
  })
  if (b.task) assertKnownNodeAttributes(type(schema, b.task.item), { [b.task.checked]: undefined })
}
function checkNode(node: Node, b: ListBindings) {
  if (kinds(b).includes(node.type.name)) {
    if (children(node).some((child) => !child.isBlock)) fail("List children must be blocks")
  } else if (node.type.name === b.listItem || node.type.name === b.task?.item) {
    if (children(node).some((child) => !child.isBlock)) fail("List item content must be blocks")
    if (node.type.name === b.task?.item && typeof node.attrs[b.task.checked] !== "boolean")
      fail("Task checked state must be boolean")
  }
}
function creator(b: ListBindings) {
  const base = genericNode.create
  if (!base) throw new Error("Generic creation is unavailable")
  return defineNodeCreation({
    description: "Create a bound standard list or item from explicit registered child descriptors.",
    input: base.input,
    execute(context: NodeCreationContext, args) {
      validate(context.state.schema, b)
      const node = base.execute(context, args)
      checkNode(node, b)
      return node
    },
  })
}
function scoped(context: NodeOperationContext, selector?: SiblingRangeSelector, item = false) {
  const nodes = selector ? context.refs.siblings(selector) : [context.receiver]
  if (item && nodes[0]!.position !== context.receiver.position)
    fail("An item range must begin with its receiver")
  const scope = context.receiver.path
  if (
    !item &&
    nodes.some(
      (node) =>
        node.path.length <= scope.length ||
        scope.some((index, depth) => node.path[depth] !== index),
    )
  )
    fail("Range must be within the receiver")
  for (const node of nodes) {
    if (node.position === null || node.node.type.spec.isolating)
      fail("Range must contain non-isolating nodes below the root")
    const point = context.state.doc.resolve(node.from)
    for (let depth = 0; depth <= point.depth; depth++)
      if (point.node(depth).isAtom) fail("Cannot edit across opaque ancestors")
  }
  return nodes
}
function make(
  context: NodeOperationContext,
  name: string,
  args: unknown,
  content: readonly Node[] | ((parent: Node) => readonly Node[]),
  originals: readonly Node[],
  operation: string,
  parent: Node,
) {
  return context.createNode(name, args === undefined ? {} : args, {
    parent,
    position: null,
    source: { kind: "restructure", operation, originals, nodes: content },
  })
}
function edit(
  context: NodeOperationContext,
  from: number,
  to: number,
  content: readonly Node[],
  replacements = new Map<Node, Node>(),
) {
  const tr = context.state.tr
  const result = tr.maybeStep(
    new ReplaceStep(from, to, new Slice(Fragment.fromArray([...content]), 0, 0)),
  )
  if (result.failed) throw new ToolError("invalid_placement", result.failed)
  // Multi-gap restructuring retains only unique occurrences, plus explicit surviving wrappers.
  return { transaction: tr, referenceEffects: context.refs.preserve(tr.doc, replacements) }
}
function listLocation(context: NodeOperationContext, b: ListBindings) {
  validate(context.state.schema, b)
  const { receiver } = context
  if (receiver.position === null || !kinds(b).includes(receiver.node.type.name))
    fail("Expected a bound list container")
  scoped(context, undefined, true)
  checkNode(receiver.node, b)
  return context.state.doc.resolve(receiver.from)
}
function itemLocation(
  context: NodeOperationContext,
  b: ListBindings,
  selector?: SiblingRangeSelector,
) {
  validate(context.state.schema, b)
  const selected = scoped(context, selector, true)
  const point = context.state.doc.resolve(selected[0]!.from)
  const list = point.parent
  if (
    !kinds(b).includes(list.type.name) ||
    selected.some((target) => target.node.type.name !== itemName(b, list.type.name))
  )
    fail("Expected sibling items in a bound list")
  const start = point.index(),
    end = start + selected.length
  return { selected, point, list, start, end }
}
const listOutputs: OperationResults = {
  primary: "list",
  nodes: {
    list: { kind: "node", description: "Resulting list." },
    items: { kind: "nodes", description: "Direct list items in document order." },
  },
}

function listResults(path: readonly number[], list: Node) {
  return {
    list: { kind: "node", path },
    items: { kind: "nodes", paths: children(list).map((_, index) => [...path, index]) },
  } satisfies NodeResults
}

export function createWrapInListOperation(bindings: ListBindings = standardListBindings) {
  const b = snapshot(bindings)
  return defineNodeOperation({
    description:
      "Wrap an inclusive sibling block range through registered list/item creators; the schema decides accepted content.",
    results: listOutputs,
    input: z.strictObject({
      type: z.string().min(1),
      range: SiblingRangeSelectorSchema,
      args: value,
      itemArgs: z.array(z.unknown()).optional(),
    }),
    execute(context, input) {
      validate(context.state.schema, b)
      if (!kinds(b).includes(input.type)) fail("Destination must be a bound list kind")
      const selected = scoped(context, input.range)
      if (selected.some((target) => !target.node.isBlock)) fail("List wrapping requires blocks")
      const parent = context.state.doc.resolve(selected[0]!.from).parent
      const listType = type(context.state.schema, input.type),
        itemType = type(context.state.schema, itemName(b, input.type))
      if (input.itemArgs && input.itemArgs.length !== selected.length)
        fail("itemArgs must provide one input per selected block")
      const items = (shell: Node) =>
        selected.map((target, index) =>
          make(
            context,
            itemType.name,
            input.itemArgs?.[index],
            [target.node],
            [target.node],
            "list.wrap",
            shell,
          ),
        )
      const list = make(
        context,
        listType.name,
        input.args,
        items,
        selected.map((target) => target.node),
        "list.wrap",
        parent,
      )
      const first = selected[0]!
      return {
        ...edit(context, first.from, selected.at(-1)!.to, [list]),
        results: listResults(first.path, list),
      }
    },
  })
}
function containerOperations(b: ListBindings) {
  return {
    unwrap: defineNodeOperation({
      description:
        "Remove list/item wrappers, preserving contained blocks and nested lists in order.",
      input: empty,
      execute(context) {
        listLocation(context, b)
        if (
          children(context.receiver.node).some(
            (child) => child.type.name !== itemName(b, context.receiver.node.type.name),
          )
        )
          fail("Unwrap requires bound item roles")
        return edit(
          context,
          context.receiver.from,
          context.receiver.to,
          children(context.receiver.node).flatMap(children),
        )
      },
    }),
    setKind: defineNodeOperation({
      description: "Convert an entire bound list using destination list and item creators.",
      results: listOutputs,
      input: z.strictObject({
        type: z.string().min(1),
        args: value,
        itemArgs: z.array(z.unknown()).optional(),
      }),
      execute(context, input) {
        const point = listLocation(context, b),
          old = context.receiver.node
        if (children(old).some((child) => child.type.name !== itemName(b, old.type.name)))
          fail("Conversion requires bound item roles")
        if (!kinds(b).includes(input.type)) fail("Destination must be a bound list kind")
        if (input.type === old.type.name) fail("List already has the requested kind")
        const replacements = new Map<Node, Node>()
        if (input.itemArgs && input.itemArgs.length !== old.childCount)
          fail("itemArgs must provide one input per source item")
        const items = (shell: Node) =>
          children(old).map((item, index) => {
            if (item.type.name === itemName(b, input.type)) {
              if (input.itemArgs !== undefined)
                fail("Item inputs are unavailable when existing items are reused")
              return item
            }
            const created = make(
              context,
              itemName(b, input.type),
              input.itemArgs?.[index],
              children(item),
              [item],
              "list.convert",
              shell,
            )
            return created
          })
        const converted = make(
          context,
          input.type,
          input.args,
          items,
          [old],
          "list.convert",
          point.parent,
        )
        return {
          ...edit(context, context.receiver.from, context.receiver.to, [converted], replacements),
          results: listResults(context.receiver.path, converted),
        }
      },
    }),
  }
}
function itemOperations(b: ListBindings) {
  return {
    indent: defineNodeOperation({
      description: "Move this item or sibling range beneath its preceding sibling.",
      input: z.strictObject({ range, listArgs: value }),
      execute(context, { range, listArgs }) {
        const { selected, point, list, start, end } = itemLocation(context, b, range)
        if (!start) fail("The first item cannot be indented")
        if (list.child(start - 1).type.name !== itemName(b, list.type.name))
          fail("Indent requires a bound preceding item")
        const previous = list.child(start - 1),
          last = previous.lastChild
        const moved = selected.map((target) => target.node),
          replacements = new Map<Node, Node>()
        let nested: Node,
          previousContent = children(previous)
        if (last?.type === list.type && compatibleAttrs(last, list) && listArgs === undefined) {
          nested = last.copy(Fragment.fromArray([...children(last), ...moved]))
          nested.check()
          replacements.set(last, nested)
          previousContent = [...previousContent.slice(0, -1), nested]
        } else {
          nested = make(context, list.type.name, listArgs, moved, [list], "list.indent", previous)
          previousContent.push(nested)
        }
        const updated = previous.copy(Fragment.fromArray(previousContent))
        updated.check()
        const outer = list.copy(
          Fragment.fromArray([
            ...children(list).slice(0, start - 1),
            updated,
            ...children(list).slice(end),
          ]),
        )
        outer.check()
        replacements.set(previous, updated)
        replacements.set(list, outer)
        const position = point.before(point.depth)
        return edit(context, position, position + list.nodeSize, [outer], replacements)
      },
    }),
    outdent: defineNodeOperation({
      description:
        "Move this item or sibling range out exactly one level, preserving trailing nested items.",
      input: z.strictObject({ range, listArgs: value }),
      execute(context, { range, listArgs }) {
        const { selected, point, list, start, end } = itemLocation(context, b, range)
        if (point.depth < 3) fail("A top-level list item cannot be outdented")
        const host = point.node(point.depth - 1),
          outer = point.node(point.depth - 2)
        if (
          !kinds(b).includes(outer.type.name) ||
          host.type.name !== itemName(b, outer.type.name) ||
          host.type !== selected[0]!.node.type
        )
          fail("Outdent requires compatible nested item families")
        const listIndex = point.index(point.depth - 1),
          hostIndex = point.index(point.depth - 2)
        const replacements = new Map<Node, Node>()
        const before = children(list).slice(0, start),
          tail = children(list).slice(end)
        const following = children(host).slice(listIndex + 1)
        const remaining = children(host).slice(0, listIndex)
        if (before.length) {
          const retained = list.copy(Fragment.fromArray(before))
          retained.check()
          replacements.set(list, retained)
          remaining.push(retained)
        }
        const updatedHost = host.copy(Fragment.fromArray(remaining))
        updatedHost.check()
        replacements.set(host, updatedHost)
        const moved = selected.map((target) => target.node)
        if (tail.length || following.length) {
          const last = moved.at(-1)!,
            content = children(last)
          if (tail.length)
            content.push(
              make(context, list.type.name, listArgs, tail, [list], "list.outdent", last),
            )
          content.push(...following)
          const updated = last.copy(Fragment.fromArray(content))
          updated.check()
          replacements.set(last, updated)
          moved[moved.length - 1] = updated
        }
        // An existing host survives; only newly split list tails use a creator.
        const result = outer.copy(
          Fragment.fromArray([
            ...children(outer).slice(0, hostIndex),
            updatedHost,
            ...moved,
            ...children(outer).slice(hostIndex + 1),
          ]),
        )
        result.check()
        replacements.set(outer, result)
        const position = point.before(point.depth - 2)
        return edit(context, position, position + outer.nodeSize, [result], replacements)
      },
    }),
    split: defineNodeOperation({
      results: { nodes: { left: { kind: "node" }, right: { kind: "node" } } },
      description:
        "Split a direct textblock at a semantic point; preceding blocks stay left and following blocks stay right.",
      input: z.strictObject({ at, itemArgs: parts, paragraphArgs: parts, textblockArgs: parts }),
      execute(context, input) {
        const { point, list } = itemLocation(context, b)
        if (Object.hasOwn(input, "paragraphArgs") && Object.hasOwn(input, "textblockArgs"))
          fail("Provide paragraphArgs or textblockArgs, not both")
        const item = context.receiver.node
        const candidates: { target: ResolvedNode; index: number }[] = []
        item.forEach((child, offset, index) => {
          if (!child.isTextblock || child.isAtom || child.type.spec.isolating) return
          const from = context.receiver.from + 1 + offset
          candidates.push({
            index,
            target: {
              node: child,
              path: [...context.receiver.path, index],
              position: from,
              from,
              to: from + child.nodeSize,
              contentFrom: from + 1,
              contentTo: from + child.nodeSize - 1,
            },
          })
        })
        let position: number
        if ("match" in input.at) {
          const selector = input.at
          let remaining = selector.match.occurrence ?? 1
          let found: number | undefined
          for (const candidate of candidates) {
            try {
              const range = resolveTextMatch(candidate.target, {
                ...selector.match,
                occurrence: remaining,
              })
              found = selector.edge === "before" ? range.from : range.to
            } catch (error) {
              if (!(error instanceof ToolError) || error.code !== "match_not_found") throw error
              // Count this block's qualifying matches without rescanning once per occurrence.
              let low = 0,
                high = remaining - 1
              while (low < high) {
                const middle = Math.ceil((low + high) / 2)
                try {
                  resolveTextMatch(candidate.target, { ...selector.match, occurrence: middle })
                  low = middle
                } catch (error) {
                  if (!(error instanceof ToolError) || error.code !== "match_not_found") throw error
                  high = middle - 1
                }
              }
              remaining -= low
            }
            if (found !== undefined) break
          }
          if (found === undefined)
            throw new ToolError(
              "match_not_found",
              "The requested text occurrence was not found in a direct textblock",
            )
          position = found
        } else position = context.refs.point(input.at)
        const selected = candidates.find(
          (candidate) =>
            position >= candidate.target.contentFrom! && position <= candidate.target.contentTo!,
        )
        if (!selected) fail("Split point must be inside a direct non-atomic textblock")
        const textblockTarget = selected.target,
          textblock = textblockTarget.node
        if (!textblock.content.size) fail("Cannot split an empty textblock")
        if (context.state.doc.resolve(position).parent !== textblock)
          fail("Split cannot enter an opaque inline node")
        const textblockArgs = input.textblockArgs ?? input.paragraphArgs
        const offset = position - textblockTarget.contentFrom!
        const leftNodes = children(textblock.cut(0, offset)),
          rightNodes = children(textblock.cut(offset))
        const left = make(
          context,
          item.type.name,
          input.itemArgs?.left,
          (parent) => [
            ...children(item).slice(0, selected.index),
            make(
              context,
              textblock.type.name,
              textblockArgs?.left,
              leftNodes,
              [textblock],
              "list.split.left",
              parent,
            ),
          ],
          [item],
          "list.split.left",
          list,
        )
        const right = make(
          context,
          item.type.name,
          input.itemArgs?.right,
          (parent) => [
            make(
              context,
              textblock.type.name,
              textblockArgs?.right,
              rightNodes,
              [textblock],
              "list.split.right",
              parent,
            ),
            ...children(item).slice(selected.index + 1),
          ],
          [item],
          "list.split.right",
          list,
        )
        const tr = edit(context, context.receiver.from, context.receiver.to, [left, right])
        // Split wrappers and split text have no unique surviving identity.
        point.parent.check()
        const path = context.receiver.path
        return {
          ...tr,
          results: {
            left: { kind: "node", path },
            right: { kind: "node", path: [...path.slice(0, -1), path.at(-1)! + 1] },
          },
        }
      },
    }),
  }
}
function compatibleAttrs(a: Node, b: Node) {
  return JSON.stringify(a.attrs) === JSON.stringify(b.attrs)
}
function snapshot(b: ListBindings): ListBindings {
  return Object.freeze({ ...b, ...(b.task ? { task: Object.freeze({ ...b.task }) } : {}) })
}
const structural = {
  prependChild: false,
  appendChild: false,
  insertBefore: false,
  insertAfter: false,
  wrap: false,
  lift: false,
  convertTo: false,
  insertText: false,
  replaceText: false,
  applyMark: false,
} as const
function listTool(name: string, b: ListBindings) {
  return defineNodeTool({
    type: name,
    extends: genericNode,
    create: creator(b),
    operations: { ...structural, ...containerOperations(b) },
  })
}
function itemTool(name: string, b: ListBindings) {
  return defineNodeTool({
    type: name,
    extends: genericNode,
    create: creator(b),
    operations: {
      ...structural,
      ...itemOperations(b),
      remove: defineNodeOperation({
        description: "Remove this item without filler; removing the final item fails.",
        input: empty,
        execute(context) {
          itemLocation(context, b)
          return edit(context, context.receiver.from, context.receiver.to, [])
        },
      }),
    },
  })
}
export function createBulletListTool(bindings: ListBindings = standardListBindings) {
  const b = snapshot(bindings)
  return listTool(b.bulletList, b)
}
export function createOrderedListTool(bindings: ListBindings = standardListBindings) {
  const b = snapshot(bindings)
  return listTool(b.orderedList, b)
}
export function createListItemTool(bindings: ListBindings = standardListBindings) {
  const b = snapshot(bindings)
  return itemTool(b.listItem, b)
}
export function createTaskListTool(bindings: ListBindings) {
  const b = snapshot(bindings)
  if (!b.task) fail("Task bindings are required")
  return listTool(b.task.list, b)
}
export function createTaskItemTool(bindings: ListBindings) {
  const b = snapshot(bindings)
  if (!b.task) fail("Task bindings are required")
  return defineNodeTool({
    type: b.task.item,
    extends: itemTool(b.task.item, b),
    operations: {
      setAttrs: defineNodeOperation({
        description: "Patch task attributes other than checked; use setChecked for checked state.",
        input: attributes,
        execute(context, patch) {
          if (Object.hasOwn(patch, b.task!.checked)) fail("Use setChecked to change task state")
          const handler = genericNode.operations?.setAttrs
          if (!handler) fail("Attribute editing is unavailable")
          return handler.execute(context, patch)
        },
      }),
      setChecked: defineNodeOperation({
        description: "Set the bound task checked state explicitly.",
        input: z.strictObject({ checked: z.boolean() }),
        execute(context, { checked }) {
          itemLocation(context, b)
          const key = b.task!.checked,
            node = context.receiver.node
          assertKnownNodeAttributes(node.type, { [key]: checked })
          const updated = node.type.create(
            { ...node.attrs, [key]: checked },
            node.content,
            node.marks,
          )
          updated.check()
          return context.state.tr.setNodeAttribute(context.receiver.from, key, checked)
        },
      }),
    },
  })
}
