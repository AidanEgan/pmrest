import type { EditorState, Transaction } from "prosemirror-state"
import { Fragment, Mark } from "prosemirror-model"
import type { Node } from "prosemirror-model"
import * as z from "zod"
import {
  ListMarkTypesResponseSchema,
  ListNodeTypesResponseSchema,
  ReadDocumentResponseSchema,
  ListToolsResponseSchema,
  ReadToolResponseSchema,
  ReadMarkTypeResponseSchema,
  ReadNodeTypeResponseSchema,
  ReadSchemaOverviewResponseSchema,
  OperationCallSchema,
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
  ReadOperationsResponse,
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
  OperationBatchError,
  ToolInputError,
} from "./tools.js"
import type {
  OperationCall,
  ToolCall,
  ToolDefinition,
  ToolExecutionOptions,
  ToolResult,
} from "./tools.js"
import { labelDocument } from "./labeling.js"
import type { LabelTarget } from "./labeling.js"
import { createReferenceTracker } from "./reference-tracker.js"
import { createTypeToolRegistry } from "./type-tools.js"
import type {
  NodeToolDefinition,
  MarkToolDefinition,
  NodeCreator,
  MarkApplicator,
} from "./type-tools.js"
import { resolveMarkTargets } from "./matching.js"
import { createReferenceResolver } from "./references.js"

export {
  resolveTextMatch,
  resolveTextRange,
  resolveMarkRange,
  resolveMarkTargets,
} from "./matching.js"
export type { TextRange, MarkTarget } from "./matching.js"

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
  NodeCreator,
  MarkApplicator,
  NodeCreationLocation,
  NodeCreationSource,
  NodeToolDefinition,
  MarkToolDefinition,
} from "./type-tools.js"

export { UnknownSchemaTypeError } from "./schema.js"
export { assertKnownNodeAttributes, assertKnownMarkAttributes } from "./schema.js"
export {
  defineTool,
  ToolBatchError,
  ToolError,
  ToolInputError,
  ToolReferenceError,
  OperationBatchError,
} from "./tools.js"
export type {
  ToolCall,
  ToolContext,
  ToolDefinition,
  ToolExecutionOptions,
  ToolResult,
  OperationCall,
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
  readOperations(target: string, options: ToolExecutionOptions): ReadOperationsResponse
  createTransaction(name: string, args: unknown, options: ToolExecutionOptions): Transaction
  dispatchTool(name: string, args: unknown, options: ToolExecutionOptions): void
  dispatchTools(calls: readonly ToolCall[], options: ToolExecutionOptions): void
  createOperationTransaction(call: OperationCall, options: ToolExecutionOptions): Transaction
  dispatchOperation(call: OperationCall, options: ToolExecutionOptions): void
  dispatchOperations(calls: readonly OperationCall[], options: ToolExecutionOptions): void
  listTools(): ListToolsResponse
  readTool(name: string): ReadToolResponse
}

const localOperationCallSchema = OperationCallSchema.extend({ args: z.unknown() })
const rootUnavailableOperations = new Set([
  "remove",
  "insertBefore",
  "insertAfter",
  "wrap",
  "lift",
  "convertTo",
])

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
    return validateTransaction(result, state, tracker)
  }
  function executeOperation(
    call: OperationCall,
    state: EditorState,
    tracker: ReturnType<typeof createReferenceTracker>,
  ): Transaction {
    // Local handlers can accept non-JSON values, while the wire schema stays JSON-only.
    let parsed: z.output<typeof localOperationCallSchema>
    try {
      parsed = localOperationCallSchema.parse(call)
    } catch (error) {
      if (error instanceof z.ZodError) throw new ToolInputError(error)
      throw error
    }
    const refs = tracker.resolver(state.doc)
    const applyMark: MarkApplicator = (name, args, range) => {
      const tool = typeRegistry?.mark(name)
      if (!tool) throw new ToolError("unregistered_type", `No mark tool registered for ${name}`)
      if (!tool.apply)
        throw new ToolError("application_not_available", `Application is unavailable for ${name}`)
      const targets = resolveMarkTargets(state.doc, range)
      return tool.apply.execute(
        { state, refs, type: state.schema.marks[name]!, from: range.from, to: range.to, targets },
        parseToolInput(tool.apply, args),
      )
    }
    const createNode: NodeCreator = (name, args, { parent, position, source }) => {
      const tool = typeRegistry?.node(name)
      if (!tool) throw new ToolError("unregistered_type", `No node tool registered for ${name}`)
      if (!tool.create)
        throw new ToolError("creation_not_available", `Creation is unavailable for ${name}`)
      const type = state.schema.nodes[name]!
      if (
        parent.type.schema !== state.schema ||
        (position !== null &&
          (!Number.isInteger(position) ||
            position < 0 ||
            position > state.doc.content.size ||
            state.doc.resolve(position).parent !== parent))
      ) {
        throw new ToolError(
          "invalid_creation_location",
          "Creation requires a parent from this schema and an exact insertion point",
        )
      }
      const node = tool.create.execute(
        { state, refs, type, parent, position, ...(source ? { source } : {}), createNode },
        parseToolInput(tool.create, args),
      )
      if (!node || node.type !== type || typeof node.check !== "function") {
        throw new ToolError(
          "invalid_node_creation",
          "Creators must return a node of the requested schema type",
        )
      }
      node.check()
      if (source) {
        const content =
          source.kind === "wrap" ? Fragment.fromArray([...source.nodes]) : source.node.content
        if (
          !node.content.eq(content) ||
          (source.kind === "convert" && !Mark.sameSet(node.marks, source.node.marks))
        ) {
          throw new ToolError(
            "content_not_preserved",
            "Structural creation must preserve existing content and conversion node marks",
          )
        }
      }
      return node
    }
    let result: Transaction | ToolResult
    if (parsed.target.startsWith("@m")) {
      const receiver = refs.mark({ ref: parsed.target })
      const tool = typeRegistry?.mark(receiver.mark.type.name)
      if (!tool)
        throw new ToolError(
          "unregistered_type",
          `No mark tool registered for ${receiver.mark.type.name}`,
        )
      const operation = tool.operations[parsed.operation]
      if (!operation)
        throw new ToolError(
          "operation_not_available",
          `Operation ${parsed.operation} is unavailable for ${parsed.target}`,
        )
      result = operation.execute(
        { state, refs, receiver, target: parsed.target },
        parseToolInput(operation, parsed.args),
      )
    } else {
      const receiver = refs.node({ ref: parsed.target })
      const tool = typeRegistry?.node(receiver.node.type.name)
      if (!tool)
        throw new ToolError(
          "unregistered_type",
          `No node tool registered for ${receiver.node.type.name}`,
        )
      if (receiver.position === null && rootUnavailableOperations.has(parsed.operation)) {
        throw new ToolError(
          "not_applicable",
          `Operation ${parsed.operation} is unavailable on the document root`,
        )
      }
      const operation = tool.operations[parsed.operation]
      if (!operation)
        throw new ToolError(
          "operation_not_available",
          `Operation ${parsed.operation} is unavailable for ${parsed.target}`,
        )
      result = operation.execute(
        { state, refs, receiver, target: parsed.target, createNode, applyMark },
        parseToolInput(operation, parsed.args),
      )
    }
    return validateTransaction(result, state, tracker)
  }
  function validateTransaction(
    result: Transaction | ToolResult,
    state: EditorState,
    tracker: ReturnType<typeof createReferenceTracker>,
  ): Transaction {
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
  function requireDispatcher() {
    if (!dispatchTransaction) {
      throw new ToolError(
        "dispatch_not_configured",
        "Provide dispatchTransaction to dispatch tools",
      )
    }
    return dispatchTransaction
  }
  function dispatchBatch<Call>(
    calls: readonly Call[],
    options: ToolExecutionOptions,
    execute: (
      call: Call,
      state: EditorState,
      tracker: ReturnType<typeof createReferenceTracker>,
    ) => Transaction,
    failure: (index: number, call: Call, cause: unknown) => Error,
  ) {
    const dispatch = requireDispatcher()
    const { state: initial, references } = beginExecution(options)
    if (!calls.length) return
    const combined = initial.tr
    // Plugin hooks run once in the host, never against intermediate candidates.
    let candidate = initial.reconfigure({ plugins: [] })
    const tracker = createReferenceTracker(initial.doc, references)
    for (const [index, call] of calls.entries()) {
      try {
        const transaction = execute(call, candidate, tracker)
        if (!transaction.isGeneric) {
          throw new ToolError(
            "unsupported_batch_metadata",
            "Batched tool transactions must not contain metadata",
          )
        }
        for (const step of transaction.steps) combined.step(step)
        candidate = candidate.apply(transaction)
        const selection = candidate.selection.getBookmark().resolve(combined.doc)
        if (transaction.selectionSet || !combined.selection.eq(selection))
          combined.setSelection(selection)
        if (transaction.storedMarksSet || combined.storedMarks !== candidate.storedMarks)
          combined.setStoredMarks(candidate.storedMarks)
        if (transaction.scrolledIntoView) combined.scrollIntoView()
      } catch (error) {
        throw failure(index, call, error)
      }
    }
    combined.doc.check()
    dispatch(combined)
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
      const dispatch = requireDispatcher()
      const { state, references } = beginExecution(options)
      dispatch(executeTool(name, args, state, createReferenceTracker(state.doc, references)))
    },
    dispatchTools(calls, options) {
      dispatchBatch(
        calls,
        options,
        (call, state, tracker) => executeTool(call.name, call.args, state, tracker),
        (index, call, cause) => new ToolBatchError(index, call.name, cause),
      )
    },
    createOperationTransaction(call, options) {
      const { state, references } = beginExecution(options)
      return executeOperation(call, state, createReferenceTracker(state.doc, references))
    },
    dispatchOperation(call, options) {
      const dispatch = requireDispatcher()
      const { state, references } = beginExecution(options)
      dispatch(executeOperation(call, state, createReferenceTracker(state.doc, references)))
    },
    dispatchOperations(calls, options) {
      dispatchBatch(
        calls,
        options,
        executeOperation,
        (index, call, cause) =>
          new OperationBatchError(
            index,
            typeof call?.target === "string" ? call.target : undefined,
            typeof call?.operation === "string" ? call.operation : undefined,
            cause,
          ),
      )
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
    readOperations(target, options) {
      const { state, references } = beginExecution(options)
      const parsed = OperationCallSchema.shape.target.safeParse(target)
      if (!parsed.success) throw new ToolInputError(parsed.error)
      const refs = createReferenceResolver(state.doc, references)
      const kind = parsed.data.startsWith("@m") ? "mark" : "node"
      const type =
        kind === "mark"
          ? refs.mark({ ref: parsed.data }).mark.type.name
          : refs.node({ ref: parsed.data }).node.type.name
      const tool = typeRegistry?.describeOperations(kind, type, state.schema) ?? {
        status: "unregistered",
        operations: [],
      }
      if (parsed.data === "@d1")
        tool.operations = tool.operations.filter(({ name }) => !rootUnavailableOperations.has(name))
      return { snapshot: options.snapshot, target: parsed.data, kind, type, tool }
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
        tool: typeRegistry?.describeNode(name, schema) ?? {
          status: "unregistered",
          operations: [],
          create: null,
        },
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
        tool: typeRegistry?.describeMark(name, schema) ?? {
          status: "unregistered",
          operations: [],
          apply: null,
        },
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
