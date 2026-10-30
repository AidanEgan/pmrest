import type { EditorState, Transaction } from "prosemirror-state"
import type { Node } from "prosemirror-model"
import {
  ListMarkTypesResponseSchema, ListNodeTypesResponseSchema, ReadDocumentResponseSchema,
  ListToolsResponseSchema, ReadToolResponseSchema,
  ReadMarkTypeResponseSchema, ReadNodeTypeResponseSchema, ReadSchemaOverviewResponseSchema,
} from "./protocol.js"
import type {
  ListMarkTypesResponse, ListNodeTypesResponse, ReadDocumentResponse,
  ListToolsResponse, ReadToolResponse,
  ReadMarkTypeResponse, ReadNodeTypeResponse, ReadSchemaOverviewResponse,
} from "./protocol.js"
import { describeAttributes, markTypeNames, nodeTypeNames, UnknownSchemaTypeError } from "./schema.js"
import { defineTool, describeTool, parseToolInput, summarizeTool, ToolBatchError, ToolError } from "./tools.js"
import type { ToolCall, ToolDefinition } from "./tools.js"
import { labelDocument } from "./labeling.js"

export { UnknownSchemaTypeError } from "./schema.js"
export { defineTool, ToolBatchError, ToolError, ToolInputError } from "./tools.js"
export type { ToolCall, ToolContext, ToolDefinition } from "./tools.js"

export interface Core {
  read(): ReadDocumentResponse
  readSchemaOverview(): ReadSchemaOverviewResponse
  listNodeTypes(): ListNodeTypesResponse
  listMarkTypes(): ListMarkTypesResponse
  readNodeType(name: string): ReadNodeTypeResponse
  readMarkType(name: string): ReadMarkTypeResponse
  createTransaction(name: string, args: unknown): Transaction
  dispatchTool(name: string, args: unknown): void
  dispatchTools(calls: readonly ToolCall[]): void
  listTools(): ListToolsResponse
  readTool(name: string): ReadToolResponse
}

export function createCore({ getState, dispatchTransaction, tools = [] }: {
  getState: () => EditorState
  dispatchTransaction?: (transaction: Transaction) => void
  tools?: readonly ToolDefinition[]
}): Core {
  let observedDocument: Node | undefined
  let snapshot: string | undefined
  const registry = new Map<string, ToolDefinition>()
  for (const definition of tools) {
    const tool = defineTool(definition)
    if (registry.has(tool.name)) throw new ToolError("duplicate_tool", `Duplicate tool: ${tool.name}`)
    registry.set(tool.name, tool)
  }
  function executeTool(name: string, args: unknown, state: EditorState): Transaction {
    const tool = registry.get(name)
    if (!tool) throw new ToolError("unknown_tool", `Unknown tool: ${name}`)
    const input = parseToolInput(tool, args)
    const transaction = tool.execute({ state }, input)
    // ProseMirror's ESM and CommonJS exports have distinct constructors.
    if (!transaction || typeof transaction.before?.eq !== "function" ||
        typeof transaction.doc?.check !== "function" || !Array.isArray(transaction.steps) ||
        typeof transaction.setSelection !== "function" || typeof transaction.setStoredMarks !== "function" ||
        typeof transaction.selection?.getBookmark !== "function" || !transaction.before.eq(state.doc)) {
      throw new ToolError("invalid_transaction", "Tools must return a transaction based on the current document")
    }
    transaction.doc.check()
    return transaction
  }
  return {
    listTools() {
      return ListToolsResponseSchema.parse({ tools: [...registry.values()].map(summarizeTool) })
    },
    readTool(name) {
      const tool = registry.get(name)
      if (!tool) throw new ToolError("unknown_tool", `Unknown tool: ${name}`)
      const description = describeTool(tool)
      ReadToolResponseSchema.parse(description)
      return structuredClone(description)
    },
    createTransaction(name, args) {
      return executeTool(name, args, getState())
    },
    dispatchTool(name, args) {
      if (!dispatchTransaction) {
        throw new ToolError("dispatch_not_configured", "Provide dispatchTransaction to dispatch tools")
      }
      dispatchTransaction(executeTool(name, args, getState()))
    },
    dispatchTools(calls) {
      if (!dispatchTransaction) {
        throw new ToolError("dispatch_not_configured", "Provide dispatchTransaction to dispatch tools")
      }
      if (!calls.length) return
      const initial = getState()
      const combined = initial.tr
      // Plugin hooks run once in the host, never against intermediate candidates.
      let candidate = initial.reconfigure({ plugins: [] })
      for (const [index, call] of calls.entries()) {
        try {
          const transaction = executeTool(call.name, call.args, candidate)
          if (!transaction.isGeneric) {
            throw new ToolError("unsupported_batch_metadata", "Batched tool transactions must not contain metadata")
          }
          for (const step of transaction.steps) combined.step(step)
          candidate = candidate.apply(transaction)
          const selection = candidate.selection.getBookmark().resolve(combined.doc)
          if (transaction.selectionSet || !combined.selection.eq(selection)) {
            combined.setSelection(selection)
          }
          if (transaction.storedMarksSet || combined.storedMarks !== candidate.storedMarks) {
            combined.setStoredMarks(candidate.storedMarks)
          }
          if (transaction.scrolledIntoView) combined.scrollIntoView()
        } catch (error) {
          throw new ToolBatchError(index, call.name, error)
        }
      }
      combined.doc.check()
      dispatchTransaction(combined)
    },
    read() {
      const source = getState().doc
      const { document } = labelDocument(source)
      const unchanged = observedDocument?.eq(source)
      const response = { snapshot: unchanged ? snapshot! : crypto.randomUUID(), document }
      // Validate without using Zod's clone, which drops reserved JSON keys.
      ReadDocumentResponseSchema.parse(response)
      observedDocument = source
      snapshot = response.snapshot
      return response
    },
    readSchemaOverview() {
      return ReadSchemaOverviewResponseSchema.parse({
        topNodeType: getState().schema.topNodeType.name, resources: ["nodes", "marks"],
      })
    },
    listNodeTypes() {
      return ListNodeTypesResponseSchema.parse({ nodes: nodeTypeNames(getState().schema) })
    },
    listMarkTypes() {
      return ListMarkTypesResponseSchema.parse({ marks: markTypeNames(getState().schema) })
    },
    readNodeType(name) {
      const schema = getState().schema
      if (!Object.hasOwn(schema.nodes, name)) throw new UnknownSchemaTypeError("node", name)
      const type = schema.nodes[name]!
      const spec = type.spec
      const description: ReadNodeTypeResponse = {
        name, groups: spec.group ? spec.group.split(" ") : [], contentExpression: spec.content ?? "",
        ...(spec.marks === undefined ? {} : { marksExpression: spec.marks }),
        allowedMarks: markTypeNames(schema).filter((mark) => type.allowsMarkType(schema.marks[mark]!)),
        attributes: describeAttributes(type),
        isBlock: type.isBlock, isInline: type.isInline, isText: type.isText,
        isTextblock: type.isTextblock, isLeaf: type.isLeaf, isAtom: type.isAtom,
        selectable: !type.isText && spec.selectable !== false,
        draggable: !!spec.draggable, code: !!spec.code, whitespace: type.whitespace,
        isolating: !!spec.isolating,
        definingAsContext: !!(spec.defining || spec.definingAsContext),
        definingForContent: !!(spec.defining || spec.definingForContent),
        linebreakReplacement: !!spec.linebreakReplacement,
      }
      ReadNodeTypeResponseSchema.parse(description)
      // Defaults are already detached; Zod's clone would drop __proto__ keys.
      return description
    },
    readMarkType(name) {
      const schema = getState().schema
      if (!Object.hasOwn(schema.marks, name)) throw new UnknownSchemaTypeError("mark", name)
      const type = schema.marks[name]!
      const spec = type.spec
      const description: ReadMarkTypeResponse = {
        name, groups: spec.group ? spec.group.split(" ") : [], attributes: describeAttributes(type),
        ...(spec.excludes === undefined ? {} : { excludesExpression: spec.excludes }),
        excludedMarks: markTypeNames(schema).filter((mark) => type.excludes(schema.marks[mark]!)),
        inclusive: spec.inclusive !== false, spanning: spec.spanning !== false, code: !!spec.code,
      }
      ReadMarkTypeResponseSchema.parse(description)
      return description
    },
  }
}
