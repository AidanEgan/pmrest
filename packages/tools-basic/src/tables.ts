import { cellEntries, layoutRows, reshape, cellPaths } from "./table-layout.js"
import {
  defineNodeTool,
  defineNodeCreation,
  defineNodeOperation,
  ToolError,
  assertKnownNodeAttributes,
} from "@pmrest/core"
import type {
  NodeCreationContext,
  NodeOperationContext,
  NodeResults,
  OperationResults,
} from "@pmrest/core"
import type { Node, NodeType, Schema } from "prosemirror-model"
import type { Transaction } from "prosemirror-state"
import { Fragment, Slice, Mark } from "prosemirror-model"
import { ReplaceStep } from "prosemirror-transform"
import * as z from "zod"
import { genericNode } from "./nodes.js"
import { attributes } from "./attributes.js"
import { validateTable, validateRow, validateCell, tableLimits } from "./table-geometry.js"
import type { TableBindings } from "./table-geometry.js"

import { pathAt, primaryResult } from "./results.js"

export { validateTable, tableLimits } from "./table-geometry.js"
export type { TableBindings } from "./table-geometry.js"
export const standardTableBindings: TableBindings = Object.freeze({
  table: "table",
  row: "table_row",
  cell: "table_cell",
  header: "table_header",
  content: "paragraph",
})
const geometry = new Set(["colspan", "rowspan", "colwidth"])
function ordinaryAttributes(node: Node) {
  return Object.fromEntries(Object.entries(node.attrs).filter(([key]) => !geometry.has(key)))
}
const optionalInput = z.unknown().optional()
const grid = z.array(z.array(z.unknown())).optional()
function requiredOperation(name: string) {
  const operation = genericNode.operations?.[name]
  if (!operation) throw new Error(`Generic operation ${name} is unavailable`)
  return operation
}
const baseAttributes = requiredOperation("setAttrs")
const remove = requiredOperation("remove")

function fail(code: string, message: string): never {
  throw new ToolError(code, message)
}
function snapshot(bindings: TableBindings): TableBindings {
  return Object.freeze({ ...bindings })
}
function bindingsFor(schema: Schema, b: TableBindings) {
  const entries: [string, string][] = [
    [b.table, "table"],
    [b.row, "row"],
    [b.cell, "cell"],
  ]
  if (b.header) entries.push([b.header, "header_cell"])
  if (new Set([...entries.map(([name]) => name), b.content]).size !== entries.length + 1)
    fail("invalid_table_schema", "Table roles and content must bind distinct types")
  for (const [name, role] of entries) {
    const type = schema.nodes[name]
    if (!type?.isBlock || type.isAtom || type.spec.tableRole !== role)
      fail("invalid_table_schema", `Expected ${name} to have tableRole ${role}`)
    if (role === "cell" || role === "header_cell")
      assertKnownNodeAttributes(type, {
        colspan: undefined,
        rowspan: undefined,
        colwidth: undefined,
      })
  }
  const content = schema.nodes[b.content]
  if (!content?.isBlock || content.spec.tableRole)
    fail("invalid_table_schema", "Cell content must bind an ordinary block type")
}
function makeNode(
  type: NodeType,
  attrs: Record<string, unknown> | undefined,
  content?: readonly Node[],
  marks?: Node["marks"],
) {
  try {
    const node = type.create(attrs, content, marks)
    if (content !== undefined) node.check()
    return node
  } catch (cause) {
    throw new ToolError("invalid_node_creation", `Invalid content or attributes for ${type.name}`, {
      cause,
    })
  }
}
function childNodes(node: Node) {
  const result: Node[] = []
  node.forEach((child) => {
    result.push(child)
  })
  return result
}
function sourceChildren(context: NodeCreationContext, parent: Node): readonly Node[] | undefined {
  const source = context.source
  if (!source) return undefined
  if (source.kind === "convert") return childNodes(source.node)
  return typeof source.nodes === "function" ? source.nodes(parent) : source.nodes
}
function construct(
  context: NodeCreationContext,
  args: { attrs?: Record<string, unknown> | undefined; contentArgs?: unknown },
  b: TableBindings,
  role: "row" | "cell" | "header_cell",
) {
  bindingsFor(context.state.schema, b)
  const expectedParent = role === "row" ? b.table : b.row
  if (context.parent.type.name !== expectedParent)
    fail(
      "invalid_creation_location",
      `Expected a ${expectedParent} parent for ${context.type.name}`,
    )
  const peer =
    context.source?.kind === "restructure" && context.source.operation === "table.insert.row.cell"
      ? context.source.originals[0]
      : undefined
  const mergeSource =
    context.source?.kind === "restructure" && context.source.operation === "table.merge"
      ? context.source.originals[0]
      : undefined
  const attrs = {
    ...(mergeSource ? ordinaryAttributes(mergeSource) : {}),
    ...(peer ? { colwidth: peer.attrs.colspan === 1 ? peer.attrs.colwidth : null } : {}),
    ...(context.source?.kind === "convert" ? context.source.node.attrs : {}),
    ...(args.attrs ?? {}),
  }
  assertKnownNodeAttributes(context.type, args.attrs ?? {})
  if (context.type.spec.tableRole !== role) fail("invalid_table_schema", "Creator role mismatch")
  const shell = makeNode(context.type, attrs)
  if (context.source && Object.hasOwn(args, "contentArgs"))
    fail("invalid_arguments", "Structural creation cannot replace prescribed content")
  const preserved = sourceChildren(context, shell)
  let content: readonly Node[]
  if (preserved) content = preserved
  else if (role === "row") fail("invalid_arguments", "Rows are constructed by the table creator")
  else
    content = [
      context.createNode(b.content, args.contentArgs === undefined ? {} : args.contentArgs, {
        parent: shell,
        position: null,
      }),
    ]
  const node = makeNode(
    context.type,
    attrs,
    content,
    context.source?.kind === "convert" ? context.source.node.marks : undefined,
  )
  if (role === "row") validateRow(node, b)
  else validateCell(node, b)
  return node
}
const cellInput = z.strictObject({ attrs: attributes.optional(), contentArgs: optionalInput })
const rowInput = z.strictObject({ attrs: attributes.optional() })
function dimensions(args: { rows: number; columns: number }) {
  if (args.rows * args.columns > tableLimits.slots)
    fail("invalid_table", "Table slot limit exceeded")
}
const tableInput = z.strictObject({
  rows: z.number().int().min(1).max(tableLimits.rows),
  columns: z.number().int().min(1).max(tableLimits.columns),
  attrs: z
    .unknown()
    .refine((value) => attributes.safeParse(value).success, "Expected a JSON attribute object")
    .describe("Declared table attributes; see schema discovery for allowed names.")
    .optional(),
  headerRow: z.boolean().optional(),
  rowArgs: z.array(z.unknown()).optional(),
  cellArgs: grid,
  contentArgs: grid,
})

type TableInput = z.infer<typeof tableInput>

function createCellContent(
  context: Pick<NodeCreationContext, "createNode">,
  b: TableBindings,
  args: unknown,
  cell: Node,
) {
  return [
    context.createNode(b.content, args === undefined ? {} : args, { parent: cell, position: null }),
  ]
}

function createCell(
  context: Pick<NodeCreationContext, "createNode">,
  b: TableBindings,
  name: string,
  args: unknown,
  contentArgs: unknown,
  row: Node,
  peer?: Node,
) {
  const cell = context.createNode(name, args === undefined ? {} : args, {
    parent: row,
    position: null,
    source: {
      kind: "restructure",
      operation: peer ? "table.insert.row.cell" : "table.create.cell",
      originals: peer ? [peer] : [],
      nodes: (cell) => createCellContent(context, b, contentArgs, cell),
    },
  })
  if (cell.attrs.colspan !== 1 || cell.attrs.rowspan !== 1)
    fail("invalid_table", "Table construction and row/column insertion require unit cells")
  return cell
}

function createCells(
  context: Pick<NodeCreationContext, "createNode">,
  b: TableBindings,
  input: TableInput,
  rowIndex: number,
  row: Node,
  cellTypes?: readonly string[],
  peers?: readonly Node[],
) {
  const name = input.headerRow && rowIndex === 0 ? b.header! : b.cell
  const cells: Node[] = []
  for (let column = 0; column < input.columns; column++) {
    cells.push(
      createCell(
        context,
        b,
        cellTypes?.[column] ?? name,
        input.cellArgs?.[rowIndex]?.[column],
        input.contentArgs?.[rowIndex]?.[column],
        row,
        peers?.[column],
      ),
    )
  }
  return cells
}

function createRow(
  context: Pick<NodeCreationContext, "createNode">,
  b: TableBindings,
  input: TableInput,
  rowIndex: number,
  table: Node,
  cellTypes?: readonly string[],
  peers?: readonly Node[],
) {
  const args = input.rowArgs?.[rowIndex]
  return context.createNode(b.row, args === undefined ? {} : args, {
    parent: table,
    position: null,
    source: {
      kind: "restructure",
      operation: "table.create.row",
      originals: [],
      nodes: (row) => createCells(context, b, input, rowIndex, row, cellTypes, peers),
    },
  })
}

function tableCreation(b: TableBindings) {
  return defineNodeCreation({
    description:
      "Create a bounded rectangular unit-cell table through registered row, cell, and content creators.",
    input: tableInput,
    execute(context, input) {
      bindingsFor(context.state.schema, b)
      dimensions(input)
      if (context.source) fail("not_applicable", "Table construction requires explicit dimensions")
      if (context.parent.isAtom)
        fail("not_applicable", "Table creation cannot enter an opaque parent")
      if (context.position !== null) {
        const point = context.state.doc.resolve(context.position)
        for (let depth = 0; depth <= point.depth; depth++)
          if (point.node(depth).isAtom)
            fail("not_applicable", "Table creation cannot enter opaque ancestors")
      }
      if (input.headerRow && !b.header) fail("unregistered_type", "Header binding is unavailable")
      if (input.rowArgs && input.rowArgs.length !== input.rows)
        fail("invalid_arguments", "rowArgs must contain one input per row")
      for (const matrix of [input.cellArgs, input.contentArgs])
        if (
          matrix &&
          (matrix.length !== input.rows || matrix.some((row) => row.length !== input.columns))
        )
          fail("invalid_arguments", "Cell inputs must match the requested table dimensions")
      const attrs = input.attrs === undefined ? {} : attributes.parse(input.attrs)
      assertKnownNodeAttributes(context.type, attrs)
      const shell = makeNode(context.type, attrs)
      const rows: Node[] = []
      for (let row = 0; row < input.rows; row++) {
        rows.push(createRow(context, b, input, row, shell))
      }
      const table = makeNode(context.type, attrs, rows)
      validateTable(table, b)
      return table
    },
  })
}
function containingTable(context: NodeOperationContext, b: TableBindings) {
  bindingsFor(context.state.schema, b)
  if (context.receiver.position === null) {
    bindingsFor(context.state.schema, b)
    validateTable(context.receiver.node, b)
    return context.receiver.node
  }
  const point = context.state.doc.resolve(context.receiver.from)
  let table: Node | undefined
  if (context.receiver.node.type.name === b.table) table = context.receiver.node
  for (let depth = point.depth; depth >= 0; depth--) {
    const node = point.node(depth)
    if (node.type.spec.tableRole === "table") {
      if (!table) {
        if (node.type.name !== b.table) fail("invalid_table", "Receiver is in another table family")
        table = node
      }
    } else if (node.isAtom)
      fail("not_applicable", "Table operations cannot enter an opaque ancestor")
  }
  if (!table) fail("not_applicable", "Receiver must belong to the bound table")
  validateTable(table, b)
  return table
}
function validateAfter(context: NodeOperationContext, b: TableBindings, tr: Transaction) {
  const after = tr.doc.resolve(context.receiver.from)
  if (context.receiver.node.type.name === b.table)
    validateTable(
      context.receiver.position === null ? tr.doc : tr.doc.nodeAt(context.receiver.from)!,
      b,
    )
  else
    for (let depth = after.depth; depth >= 0; depth--)
      if (after.node(depth).type.spec.tableRole === "table") {
        validateTable(after.node(depth), b)
        return
      }
}
const disabled = {
  remove: false,
  insertBefore: false,
  insertAfter: false,
  prependChild: false,
  appendChild: false,
  wrap: false,
  lift: false,
  convertTo: false,
  insertText: false,
  replaceText: false,
  applyMark: false,
} as const
function attributeOperation(b: TableBindings, cell: boolean) {
  return defineNodeOperation({
    description: cell
      ? "Patch ordinary cell attributes; geometry fields are protected."
      : "Patch declared attributes on a valid table structure.",
    input: attributes,
    execute(context, patch) {
      containingTable(context, b)
      if (cell && Object.keys(patch).some((key) => geometry.has(key)))
        fail("invalid_attributes", "Cell geometry requires specialized operations")
      const tr = baseAttributes.execute(context, patch)
      // The inherited handler returns a transaction, not a ToolResult envelope.
      if ("transaction" in tr) fail("invalid_transaction", "Unexpected attribute transaction")
      validateAfter(context, b, tr)
      return tr
    },
  })
}
function cellOperations(b: TableBindings) {
  return {
    clear: defineNodeOperation({
      description: "Replace cell content with valid content from its bound registered creator.",
      input: z.strictObject({ contentArgs: optionalInput }),
      execute(context, { contentArgs }) {
        containingTable(context, b)
        const { receiver } = context
        const content = context.createNode(
          b.content,
          contentArgs === undefined ? {} : contentArgs,
          { parent: receiver.node, position: receiver.contentFrom },
        )
        if (!content.isBlock || content.type.spec.tableRole)
          fail("invalid_table", "Expected ordinary block content")
        const tr = context.state.tr
        const result = tr.maybeStep(
          new ReplaceStep(
            receiver.contentFrom!,
            receiver.contentTo!,
            new Slice(Fragment.from(content), 0, 0),
          ),
        )
        if (result.failed) fail("invalid_placement", result.failed)
        validateAfter(context, b, tr)
        return tr
      },
    }),
    setHeader: defineNodeOperation({
      description:
        "Convert a cell to the bound header or ordinary cell through its registered creator, preserving content and geometry.",
      input: z.strictObject({ enabled: z.boolean(), args: optionalInput }),
      execute(context, { enabled, args }) {
        containingTable(context, b)
        const name = enabled ? b.header : b.cell
        if (!name) fail("unregistered_type", "Header binding is unavailable")
        const { receiver, state } = context
        if (receiver.node.type.name === name) {
          if (args !== undefined)
            fail("invalid_arguments", "Already the requested cell type; creation args are unused")
          return state.tr
        }
        const point = state.doc.resolve(receiver.from)
        const node = context.createNode(name, args === undefined ? {} : args, {
          parent: point.parent,
          position: receiver.from,
          source: { kind: "convert", node: receiver.node },
        })
        for (const key of geometry)
          if (JSON.stringify(node.attrs[key]) !== JSON.stringify(receiver.node.attrs[key]))
            fail("invalid_table", "Header conversion must retain cell geometry")
        if (!point.parent.canReplace(point.index(), point.index() + 1, Fragment.from(node)))
          fail("invalid_placement", "The row cannot accept the requested cell type")
        const tr = state.tr.setNodeMarkup(receiver.from, node.type, node.attrs, node.marks)
        validateAfter(context, b, tr)
        return tr
      },
    }),
  }
}

const insertionInput = z.strictObject({
  args: optionalInput.describe(
    "Creation input for the new row, or shared defaults for new column cells.",
  ),
  cellArgs: z
    .array(z.unknown())
    .optional()
    .describe("One creation input per generated cell, skipping slots occupied by crossing spans."),
  contentArgs: z
    .array(z.unknown())
    .optional()
    .describe("One block creation input per generated cell, skipping occupied slots."),
  cellTypes: z
    .array(z.string().min(1))
    .optional()
    .describe(
      "Explicit bound cell/header types, one per generated cell; defaults to ordinary cells.",
    ),
})
type InsertionInput = z.infer<typeof insertionInput>
type ColumnMode = "before" | "after" | "delete"

function insertionArguments(input: InsertionInput, b: TableBindings, count: number) {
  for (const values of [input.cellArgs, input.contentArgs, input.cellTypes])
    if (values && values.length !== count)
      fail("invalid_arguments", "Inputs must contain one entry per generated cell")
  if (input.cellTypes?.some((name) => name !== b.cell && name !== b.header))
    fail("invalid_arguments", "Cell types must be the bound ordinary or header type")
}
function structuralEdit(
  context: NodeOperationContext,
  b: TableBindings,
  update: (
    table: Node,
    replacements: Map<Node, Node>,
    path: readonly number[],
  ) => {
    rows: readonly Node[]
    results?: NodeResults
  },
) {
  const table = containingTable(context, b)
  const point = context.state.doc.resolve(context.receiver.from)
  let depth = point.depth
  while (depth > 0 && point.node(depth) !== table) depth--
  if (point.node(depth) !== table && context.receiver.node !== table)
    fail("not_applicable", "Expected an enclosing table")
  if (context.receiver.node === table && context.receiver.position !== null) depth = -1
  const replacements = new Map<Node, Node>()
  const root = table === context.state.doc
  const from = root ? 0 : depth === -1 ? context.receiver.from : point.before(depth)
  const path = root ? [] : pathAt(context.state.doc, from)
  const { rows, results } = update(table, replacements, path)
  const next = table.copy(Fragment.fromArray([...rows]))
  validateTable(next, b)
  replacements.set(table, next)
  const to = root ? table.content.size : from + table.nodeSize
  const content = root ? next.content : Fragment.from(next)
  const tr = context.state.tr
  const result = tr.maybeStep(new ReplaceStep(from, to, new Slice(content, 0, 0)))
  if (result.failed) fail("invalid_placement", result.failed)
  return {
    transaction: tr,
    referenceEffects: context.refs.preserve(tr.doc, replacements),
    ...(results === undefined ? {} : { results }),
  }
}
function rowIndex(context: NodeOperationContext, table: Node) {
  const point = context.state.doc.resolve(context.receiver.from)
  if (point.parent !== table) fail("not_applicable", "Expected a direct row receiver")
  return point.index()
}
function insertRow(
  context: NodeOperationContext,
  b: TableBindings,
  input: InsertionInput,
  after: boolean,
) {
  return structuralEdit(context, b, (table, replacements, path) => {
    const entries = cellEntries(table),
      rows = childNodes(table)
    const width = validateTable(table, b).width
    const anchorIndex = rowIndex(context, table)
    const boundary = anchorIndex + Number(after)
    const anchorCells = cellEntries(table)
    if (rows.length >= tableLimits.rows || (rows.length + 1) * width > tableLimits.slots)
      fail("invalid_table", "Table size limit exceeded")
    const crossing = entries.filter((cell) => cell.top < boundary && cell.bottom > boundary)
    const columns = Array.from({ length: width }, (_, i) => i).filter(
      (i) => !crossing.some((cell) => cell.left <= i && cell.right > i),
    )
    insertionArguments(input, b, columns.length)
    for (const cell of entries) {
      if (cell.top >= boundary) {
        cell.top++
        cell.bottom++
      } else if (cell.bottom > boundary) {
        cell.bottom++
        reshape(cell, replacements)
      }
    }
    const row = context.createNode(b.row, input.args === undefined ? {} : input.args, {
      parent: table,
      position: null,
      source: {
        kind: "restructure",
        operation: "table.insert.row",
        originals: [],
        nodes(parent) {
          return columns.map((column, index) => {
            const peerEntry = anchorCells.find(
              (cell) =>
                cell.left <= column &&
                cell.right > column &&
                cell.top <= anchorIndex &&
                cell.bottom > anchorIndex,
            )!
            const peer = peerEntry.node
            let cell = createCell(
              context,
              b,
              input.cellTypes?.[index] ?? b.cell,
              input.cellArgs?.[index],
              input.contentArgs?.[index],
              parent,
              peer,
            )
            if (peer.attrs.colspan > 1 && peer.attrs.colwidth && cell.attrs.colwidth === null)
              cell = cell.type.create(
                { ...cell.attrs, colwidth: [peer.attrs.colwidth[column - peerEntry.left]] },
                cell.content,
                cell.marks,
              )
            entries.push({
              node: cell,
              left: column,
              right: column + 1,
              top: boundary,
              bottom: boundary + 1,
              position: -1,
            })
            return cell
          })
        },
      },
    })
    rows.splice(boundary, 0, row)
    const rowPath = [...path, boundary]
    return {
      rows: layoutRows(rows, entries, replacements),
      results: {
        row: { kind: "node", path: rowPath },
        cells: { kind: "nodes", paths: columns.map((_, index) => [...rowPath, index]) },
      },
    }
  })
}
function removeRow(context: NodeOperationContext, b: TableBindings) {
  return structuralEdit(context, b, (table, replacements) => {
    const rows = childNodes(table),
      index = rowIndex(context, table)
    if (rows.length === 1) fail("invalid_placement", "Cannot delete the final row")
    const entries = cellEntries(table).filter(
      (cell) => !(cell.top === index && cell.bottom === index + 1),
    )
    for (const cell of entries) {
      if (cell.top > index) {
        cell.top--
        cell.bottom--
      } else if (cell.bottom > index) {
        cell.bottom--
        reshape(cell, replacements)
      }
    }
    rows.splice(index, 1)
    return { rows: layoutRows(rows, entries, replacements) }
  })
}

function rowOperations(b: TableBindings) {
  function insert(after: boolean) {
    return defineNodeOperation({
      description:
        "Insert a logical row; crossing rowspans expand. Inputs cover uncovered columns only.",
      results: {
        primary: "row",
        nodes: {
          row: { kind: "node", description: "Inserted row." },
          cells: { kind: "nodes", description: "New cells in the inserted row, left to right." },
        },
      },
      input: insertionInput,
      execute: (context, input) => insertRow(context, b, input, after),
    })
  }
  return {
    insertRowBefore: insert(false),
    insertRowAfter: insert(true),
    remove: defineNodeOperation({
      description: "Delete this row; deleting the final row fails.",
      input: z.strictObject({}),
      execute: (context) => removeRow(context, b),
    }),
  }
}
function cellOutputs(description: string): OperationResults {
  return { nodes: { cells: { kind: "nodes", description } } }
}

function editColumn(
  context: NodeOperationContext,
  b: TableBindings,
  mode: ColumnMode,
  input: InsertionInput,
) {
  return structuralEdit(context, b, (table, replacements, path) => {
    const entries = cellEntries(table),
      rows = childNodes(table),
      map = validateTable(table, b)
    const point = context.state.doc.resolve(context.receiver.from)
    const start = point.depth === 1 ? 0 : point.start(point.depth - 1)
    const anchor = entries.find((cell) => cell.position === context.receiver.from - start)
    if (!anchor) fail("not_applicable", "Expected a direct cell receiver")
    const boundary = mode === "after" ? anchor.right : anchor.left,
      end = anchor.right
    if (mode === "delete") {
      if (end - boundary === map.width) fail("invalid_placement", "Cannot delete the final columns")
      const kept = entries.filter((cell) => !(cell.left >= boundary && cell.right <= end))
      for (const cell of kept) {
        const overlap = Math.max(0, Math.min(cell.right, end) - Math.max(cell.left, boundary))
        const widths = cell.node.attrs.colwidth
        const nextWidths =
          widths === null
            ? null
            : widths.filter(
                (_: number, i: number) => cell.left + i < boundary || cell.left + i >= end,
              )
        cell.left -= Math.max(0, Math.min(cell.left, end) - boundary)
        cell.right -= Math.max(0, Math.min(cell.right, end) - boundary)
        if (overlap) reshape(cell, replacements, nextWidths)
      }
      return { rows: layoutRows(rows, kept, replacements) }
    }
    if (map.width >= tableLimits.columns || (map.width + 1) * map.height > tableLimits.slots)
      fail("invalid_table", "Table size limit exceeded")
    const crossing = entries.filter((cell) => cell.left < boundary && cell.right > boundary)
    const uncovered = rows
      .map((_, i) => i)
      .filter((i) => !crossing.some((cell) => cell.top <= i && cell.bottom > i))
    insertionArguments(input, b, uncovered.length)
    for (const cell of entries) {
      if (cell.left >= boundary) {
        cell.left++
        cell.right++
      } else if (cell.right > boundary) {
        const widths = cell.node.attrs.colwidth === null ? null : [...cell.node.attrs.colwidth]
        if (widths) widths.splice(boundary - cell.left, 0, 0)
        cell.right++
        reshape(cell, replacements, widths)
      }
    }
    uncovered.forEach((row, index) => {
      const args = input.cellArgs?.[index] === undefined ? input.args : input.cellArgs[index]
      const node = createCell(
        context,
        b,
        input.cellTypes?.[index] ?? b.cell,
        args,
        input.contentArgs?.[index],
        rows[row]!,
      )
      entries.push({
        node,
        left: boundary,
        right: boundary + 1,
        top: row,
        bottom: row + 1,
        position: -1,
      })
    })
    return {
      rows: layoutRows(rows, entries, replacements),
      results: {
        cells: {
          kind: "nodes",
          paths: cellPaths(
            path,
            entries,
            entries.filter((cell) => cell.position === -1),
          ),
        },
      },
    }
  })
}

function columnOperations(b: TableBindings) {
  function insert(mode: "before" | "after") {
    return defineNodeOperation({
      description:
        "Insert a logical column at the cell edge; crossing colspans expand. Inputs cover uncovered rows only.",
      results: cellOutputs("New cells in document order, excluding expanded spans."),
      input: insertionInput,
      execute: (context, input) => editColumn(context, b, mode, input),
    })
  }
  return {
    insertColumnBefore: insert("before"),
    insertColumnAfter: insert("after"),
    deleteColumn: defineNodeOperation({
      description:
        "Delete the anchor cell’s entire horizontal footprint; crossing cells shrink and final-column deletion fails.",
      input: z.strictObject({}),
      execute: (context) => editColumn(context, b, "delete", {}),
    }),
  }
}

function mergedOperations(b: TableBindings) {
  return {
    mergeCells: defineNodeOperation({
      results: primaryResult("cell", "Merged cell."),
      description:
        "Merge a closed rectangle of at least two same-type cells. Either endpoint order is accepted; boundaries cannot cut merged cells.",
      input: z.strictObject({
        range: z.strictObject({
          from: z.strictObject({ ref: z.string() }),
          to: z.strictObject({ ref: z.string() }),
        }),
        args: optionalInput,
      }),
      execute(context, input) {
        return structuralEdit(context, b, (table, replacements, path) => {
          const entries = cellEntries(table),
            map = validateTable(table, b)
          const start = context.receiver.position === null ? 0 : context.receiver.from + 1
          const endpoints = [input.range.from, input.range.to].map((selector) => {
            const resolved = context.refs.node(selector)
            const cell = entries.find((entry) => entry.position === resolved.from - start)
            if (!cell || resolved.node !== cell.node)
              fail("invalid_arguments", "Range endpoints must be cells in the receiver table")
            return cell
          })
          const rect = map.rectBetween(endpoints[0]!.position, endpoints[1]!.position)
          const selected = entries.filter(
            (cell) =>
              cell.left < rect.right &&
              cell.right > rect.left &&
              cell.top < rect.bottom &&
              cell.bottom > rect.top,
          )
          if (
            selected.length < 2 ||
            selected.some(
              (cell) =>
                cell.left < rect.left ||
                cell.right > rect.right ||
                cell.top < rect.top ||
                cell.bottom > rect.bottom,
            )
          )
            fail("invalid_arguments", "Merge requires at least two cells in a closed rectangle")
          selected.sort((a, b) => a.top - b.top || a.left - b.left)
          const first = selected[0]!
          if (
            selected.some(
              (cell) =>
                cell.node.type !== first.node.type ||
                !Mark.sameSet(cell.node.marks, first.node.marks),
            )
          )
            fail("invalid_arguments", "Merge requires matching cell types and marks")
          if (
            input.args === undefined &&
            selected.some(
              (cell) =>
                !first.node.hasMarkup(
                  first.node.type,
                  {
                    ...ordinaryAttributes(cell.node),
                    colspan: first.node.attrs.colspan,
                    rowspan: first.node.attrs.rowspan,
                    colwidth: first.node.attrs.colwidth,
                  },
                  first.node.marks,
                ),
            )
          )
            fail(
              "invalid_attributes",
              "Conflicting cell attributes require explicit creator arguments",
            )
          const node = context.createNode(
            first.node.type.name,
            input.args === undefined ? {} : input.args,
            {
              parent: table.child(rect.top),
              position: null,
              source: {
                kind: "restructure",
                operation: "table.merge",
                originals: selected.map((cell) => cell.node),
                nodes: selected.flatMap((cell) => childNodes(cell.node)),
              },
            },
          )
          const widths = Array.from({ length: rect.right - rect.left }, (_, i) => {
            const cell = selected.find(
              (cell) => cell.left <= rect.left + i && cell.right > rect.left + i,
            )!
            return cell.node.attrs.colwidth?.[rect.left + i - cell.left] ?? 0
          })
          const merged = { ...first, ...rect, node: node.mark(first.node.marks) }
          reshape(merged, new Map(), widths.some(Boolean) ? widths : null)
          replacements.set(first.node, merged.node)
          const finalEntries = [...entries.filter((cell) => !selected.includes(cell)), merged]
          return {
            rows: layoutRows(childNodes(table), finalEntries, replacements),
            results: {
              cell: { kind: "node", path: cellPaths(path, finalEntries, [merged])[0]! },
            },
          }
        })
      },
    }),
  }
}
function splitOperation(b: TableBindings) {
  return defineNodeOperation({
    results: cellOutputs("Unit cells in document order, including the retained top-left cell."),
    description:
      "Split a spanning cell into unit cells; retain all original content at top-left. Arrays cover new cells only, in row-major order.",
    input: z.strictObject({
      cellArgs: z.array(z.unknown()).optional(),
      contentArgs: z.array(z.unknown()).optional(),
    }),
    execute(context, input) {
      return structuralEdit(context, b, (table, replacements, path) => {
        const entries = cellEntries(table),
          point = context.state.doc.resolve(context.receiver.from)
        const start = point.start(point.depth - 1)
        const original = entries.find((cell) => cell.position === context.receiver.from - start)
        if (!original) fail("not_applicable", "Expected a cell")
        const count = (original.right - original.left) * (original.bottom - original.top) - 1
        if (!count) fail("not_applicable", "Cell is already a unit cell")
        for (const array of [input.cellArgs, input.contentArgs])
          if (array && array.length !== count)
            fail("invalid_arguments", "Split arrays must cover new cells only")
        const widths = original.node.attrs.colwidth,
          additions = []
        let index = 0
        for (let row = original.top; row < original.bottom; row++)
          for (let column = original.left; column < original.right; column++) {
            const width = widths === null ? null : [widths[column - original.left]]
            if (row === original.top && column === original.left) continue
            const node = createCell(
              context,
              b,
              original.node.type.name,
              input.cellArgs?.[index],
              input.contentArgs?.[index],
              table.child(row),
            )
            const entry = {
              node,
              left: column,
              right: column + 1,
              top: row,
              bottom: row + 1,
              position: -1,
            }
            reshape(entry, new Map(), width)
            additions.push(entry)
            index++
          }
        original.right = original.left + 1
        original.bottom = original.top + 1
        reshape(original, replacements, widths === null ? null : [widths[0]])
        const finalEntries = [...entries, ...additions]
        return {
          rows: layoutRows(childNodes(table), finalEntries, replacements),
          results: {
            cells: {
              kind: "nodes",
              paths: cellPaths(path, finalEntries, [original, ...additions]),
            },
          },
        }
      })
    },
  })
}

export function createTableTool(bindings: TableBindings = standardTableBindings) {
  const b = snapshot(bindings)
  return defineNodeTool({
    type: b.table,
    extends: genericNode,
    create: tableCreation(b),
    operations: {
      ...disabled,
      remove,
      setAttrs: attributeOperation(b, false),
      ...mergedOperations(b),
    },
  })
}
export function createTableRowTool(bindings: TableBindings = standardTableBindings) {
  const b = snapshot(bindings)
  return defineNodeTool({
    type: b.row,
    extends: genericNode,
    create: defineNodeCreation({
      description: "Construct a row from prescribed registered cells.",
      input: rowInput,
      execute: (context, args) => construct(context, args, b, "row"),
    }),
    operations: { ...disabled, setAttrs: attributeOperation(b, false), ...rowOperations(b) },
  })
}
function cellTool(b: TableBindings, name: string, role: "cell" | "header_cell") {
  return defineNodeTool({
    type: name,
    extends: genericNode,
    create: defineNodeCreation({
      description: "Construct a cell with registered block content and validated spans.",
      input: cellInput,
      execute: (context, args) => construct(context, args, b, role),
    }),
    operations: {
      ...disabled,
      setAttrs: attributeOperation(b, true),
      ...cellOperations(b),
      ...columnOperations(b),
      splitCell: splitOperation(b),
    },
  })
}
export function createTableCellTool(bindings: TableBindings = standardTableBindings) {
  const b = snapshot(bindings)
  return cellTool(b, b.cell, "cell")
}
export function createTableHeaderTool(bindings: TableBindings = standardTableBindings) {
  const b = snapshot(bindings)
  if (!b.header) fail("unregistered_type", "Header binding is unavailable")
  return cellTool(b, b.header, "header_cell")
}
