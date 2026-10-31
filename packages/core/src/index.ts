import type { EditorState, Transaction } from "prosemirror-state"
import type { Node } from "prosemirror-model"
import {
  ListMarkTypesResponseSchema,
  ListNodeTypesResponseSchema,
  ReadDocumentResponseSchema,
  ListToolsResponseSchema,
  ReadToolResponseSchema,
  ReadMarkTypeResponseSchema,
  ReadNodeTypeResponseSchema,
  ReadSchemaOverviewResponseSchema,
} from "./protocol.js"
import type {
  ListMarkTypesResponse,
  ListNodeTypesResponse,
  ReadDocumentResponse,
  ListToolsResponse,
  ReadToolResponse,
  ReadMarkTypeResponse,
  ReadNodeTypeResponse,
  ReadSchemaOverviewResponse,
} from "./protocol.js"
import {
  describeAttributes,
  markTypeNames,
  nodeTypeNames,
  UnknownSchemaTypeError,
} from "./schema.js"
import {
  defineTool,
  describeTool,
  parseToolInput,
  summarizeTool,
  ToolBatchError,
  ToolError,
} from "./tools.js"
import type { ToolCall, ToolDefinition, ToolExecutionOptions } from "./tools.js"
import { labelDocument } from "./labeling.js"
import type { LabelTarget } from "./labeling.js"
import { createReferenceTracker } from "./reference-tracker.js"
import { createTypeToolRegistry } from "./type-tools.js"
import type { NodeToolDefinition, MarkToolDefinition } from "./type-tools.js"

export {
  defineNodeOperation,
  defineMarkOperation,
  defineNodeCreation,
  defineMarkApplication,
  defineNodeTool,
  defineMarkTool,
} from "./type-tools.js"
export type {
  OperationDefinition,
  NodeOperation,
  MarkOperation,
  NodeCreation,
  MarkApplication,
  NodeOperationContext,
  MarkOperationContext,
  NodeCreationContext,
  MarkApplicationContext,
  NodeToolDefinition,
  MarkToolDefinition,
} from "./type-tools.js"

export { UnknownSchemaTypeError } from "./schema.js"
export {
  defineTool,
  ToolBatchError,
  ToolError,
  ToolInputError,
  ToolReferenceError,
} from "./tools.js"
export type {
  ToolCall,
  ToolContext,
  ToolDefinition,
  ToolExecutionOptions,
  ToolResult,
} from "./tools.js"
export type {
  ReferenceResolver,
  ResolvedNode,
  ResolvedMark,
  ReferenceEffect,
} from "./references.js"

export interface Core {
  read(): ReadDocumentResponse
  readSchemaOverview(): ReadSchemaOverviewResponse
  listNodeTypes(): ListNodeTypesResponse
  listMarkTypes(): ListMarkTypesResponse
  readNodeType(name: string): ReadNodeTypeResponse
  readMarkType(name: string): ReadMarkTypeResponse
  createTransaction(name: string, args: unknown, options: ToolExecutionOptions): Transaction
  dispatchTool(name: string, args: unknown, options: ToolExecutionOptions): void
  dispatchTools(calls: readonly ToolCall[], options: ToolExecutionOptions): void
  listTools(): ListToolsResponse
  readTool(name: string): ReadToolResponse
}

export function createCore({
  getState,
  dispatchTransaction,
  tools = [],
  nodeTools = [],
  markTools = [],
}: {
  getState: () => EditorState
  dispatchTransaction?: (transaction: Transaction) => void
  tools?: readonly ToolDefinition[]
  nodeTools?: readonly NodeToolDefinition[]
  markTools?: readonly MarkToolDefinition[]
}): Core {
  if (!Array.isArray(nodeTools) || !Array.isArray(markTools)) {
    throw new ToolError("invalid_type_tool", "nodeTools and markTools must be arrays")
  }
  const typeRegistry =
    nodeTools.length || markTools.length
      ? createTypeToolRegistry(getState().schema, nodeTools, markTools)
      : undefined
  let observed:
    | { document: Node; snapshot: string; references: ReadonlyMap<string, LabelTarget> }
    | undefined
  const registry = new Map<string, ToolDefinition>()
  for (const definition of tools) {
    const tool = defineTool(definition)
    if (registry.has(tool.name))
      throw new ToolError("duplicate_tool", `Duplicate tool: ${tool.name}`)
    registry.set(tool.name, tool)
  }
  function beginExecution(options: ToolExecutionOptions) {
    if (!options?.snapshot)
      throw new ToolError(
        "snapshot_required",
        "Provide the snapshot associated with the tool arguments",
      )
    if (!observed)
      throw new ToolError("snapshot_unavailable", "Read the document before executing tools")
    const state = getState()
    typeRegistry?.assertSchema(state.schema)
    if (options.snapshot !== observed.snapshot || !state.doc.eq(observed.document)) {
      throw new ToolError(
        "stale_snapshot",
        "The document snapshot is no longer current; read the document again",
      )
    }
    return { state, references: observed.references }
  }
  function executeTool(
    name: string,
    args: unknown,
    state: EditorState,
    tracker: ReturnType<typeof createReferenceTracker>,
  ): Transaction {
    const tool = registry.get(name)
    if (!tool) throw new ToolError("unknown_tool", `Unknown tool: ${name}`)
    const input = parseToolInput(tool, args)
    const refs = tracker.resolver(state.doc)
    const result = tool.execute({ state, refs }, input)
    const isEnvelope = result !== null && typeof result === "object" && "transaction" in result
    const transaction = isEnvelope ? result.transaction : result
    const effects = isEnvelope ? result.referenceEffects : undefined
    // ProseMirror's ESM and CommonJS exports have distinct constructors.
    if (
      !transaction ||
      typeof transaction.before?.eq !== "function" ||
      typeof transaction.doc?.check !== "function" ||
      !Array.isArray(transaction.steps) ||
      typeof transaction.setSelection !== "function" ||
      typeof transaction.setStoredMarks !== "function" ||
      typeof transaction.selection?.getBookmark !== "function" ||
      !transaction.before.eq(state.doc)
    ) {
      throw new ToolError(
        "invalid_transaction",
        "Tools must return a transaction based on the current document",
      )
    }
    transaction.doc.check()
    tracker.advance(transaction, effects)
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
    createTransaction(name, args, options) {
      const { state, references } = beginExecution(options)
      return executeTool(name, args, state, createReferenceTracker(state.doc, references))
    },
    dispatchTool(name, args, options) {
      if (!dispatchTransaction) {
        throw new ToolError(
          "dispatch_not_configured",
          "Provide dispatchTransaction to dispatch tools",
        )
      }
      const { state, references } = beginExecution(options)
      dispatchTransaction(
        executeTool(name, args, state, createReferenceTracker(state.doc, references)),
      )
    },
    dispatchTools(calls, options) {
      if (!dispatchTransaction) {
        throw new ToolError(
          "dispatch_not_configured",
          "Provide dispatchTransaction to dispatch tools",
        )
      }
      const { state: initial, references } = beginExecution(options)
      if (!calls.length) return
      const combined = initial.tr
      // Plugin hooks run once in the host, never against intermediate candidates.
      let candidate = initial.reconfigure({ plugins: [] })
      const tracker = createReferenceTracker(initial.doc, references)
      for (const [index, call] of calls.entries()) {
        try {
          const transaction = executeTool(call.name, call.args, candidate, tracker)
          if (!transaction.isGeneric) {
            throw new ToolError(
              "unsupported_batch_metadata",
              "Batched tool transactions must not contain metadata",
            )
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
      const { document, references } = labelDocument(source)
      const unchanged = observed?.document.eq(source)
      const response = { snapshot: unchanged ? observed!.snapshot : crypto.randomUUID(), document }
      // Validate without using Zod's clone, which drops reserved JSON keys.
      ReadDocumentResponseSchema.parse(response)
      observed = { document: source, snapshot: response.snapshot, references }
      return response
    },
    readSchemaOverview() {
      return ReadSchemaOverviewResponseSchema.parse({
        topNodeType: getState().schema.topNodeType.name,
        resources: ["nodes", "marks"],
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
        name,
        groups: spec.group ? spec.group.split(" ") : [],
        contentExpression: spec.content ?? "",
        ...(spec.marks === undefined ? {} : { marksExpression: spec.marks }),
        allowedMarks: markTypeNames(schema).filter((mark) =>
          type.allowsMarkType(schema.marks[mark]!),
        ),
        attributes: describeAttributes(type),
        isBlock: type.isBlock,
        isInline: type.isInline,
        isText: type.isText,
        isTextblock: type.isTextblock,
        isLeaf: type.isLeaf,
        isAtom: type.isAtom,
        selectable: !type.isText && spec.selectable !== false,
        draggable: !!spec.draggable,
        code: !!spec.code,
        whitespace: type.whitespace,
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
        name,
        groups: spec.group ? spec.group.split(" ") : [],
        attributes: describeAttributes(type),
        ...(spec.excludes === undefined ? {} : { excludesExpression: spec.excludes }),
        excludedMarks: markTypeNames(schema).filter((mark) => type.excludes(schema.marks[mark]!)),
        inclusive: spec.inclusive !== false,
        spanning: spec.spanning !== false,
        code: !!spec.code,
      }
      ReadMarkTypeResponseSchema.parse(description)
      return description
    },
  }
}
