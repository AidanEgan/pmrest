import type { EditorState, Transaction } from "prosemirror-state"
import { Fragment, Mark } from "prosemirror-model"
import type { Node } from "prosemirror-model"
import * as z from "zod"
import {
  ListMarkTypesResponseSchema,
  ListNodeTypesResponseSchema,
  ReadDocumentResponseSchema,
  ReadMarkTypeResponseSchema,
  ReadNodeTypeResponseSchema,
  ReadSchemaOverviewResponseSchema,
  OperationCallSchema,
  NodeReferenceSchema,
  PublishedReferenceSchema,
} from "./protocol.js"
import type {
  ListMarkTypesResponse,
  ListNodeTypesResponse,
  ReadDocumentResponse,
  ReadSliceResponse,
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
  parseToolInput,
  ToolError,
  OperationBatchError,
  ToolInputError,
  ToolReferenceError,
} from "./tools.js"
import type { OperationCall, ToolExecutionOptions, ToolResult } from "./tools.js"
import { indexDocument, labelDocument, labelSlice } from "./labeling.js"
import type { DocumentIndex, DocumentProjection } from "./labeling.js"
import { formatPrettyDocument } from "./pretty-print.js"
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
import {
  declaredAliases,
  requestedAliases,
  validateNodeResults,
  bindResultAliases,
} from "./batch-aliases.js"
import type { OperationResults, AliasBindings } from "./protocol.js"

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
  ToolError,
  ToolInputError,
  ToolReferenceError,
  OperationBatchError,
} from "./tools.js"
export type {
  ToolContext,
  ToolExecutionOptions,
  ToolResult,
  NodeResultPath,
  NodeResults,
  OperationCall,
} from "./tools.js"
export type {
  ReferenceResolver,
  ResolvedNode,
  ResolvedMark,
  ReferenceEffect,
} from "./references.js"

export interface PreparedOperations {
  readonly transactions: readonly Transaction[]
  readonly combined: Transaction
}

export interface DocumentReadOptions {
  readonly depth?: number | undefined
}

export type SliceReadOptions = DocumentReadOptions & ToolExecutionOptions

export interface Core {
  read(options?: DocumentReadOptions): ReadDocumentResponse
  readPretty(options?: DocumentReadOptions): string
  readSlice(ref: string, options?: SliceReadOptions): ReadSliceResponse
  readPrettySlice(ref: string, options?: SliceReadOptions): string
  readSchemaOverview(): ReadSchemaOverviewResponse
  listNodeTypes(): ListNodeTypesResponse
  listMarkTypes(): ListMarkTypesResponse
  readNodeType(name: string): ReadNodeTypeResponse
  readMarkType(name: string): ReadMarkTypeResponse
  readOperations(target?: string, options?: ToolExecutionOptions): ReadOperationsResponse
  createOperationTransaction(call: OperationCall, options?: ToolExecutionOptions): Transaction
  prepareOperations(
    calls: readonly OperationCall[],
    options?: ToolExecutionOptions,
  ): PreparedOperations
  dispatchOperation(call: OperationCall, options?: ToolExecutionOptions): void
  dispatchOperations(calls: readonly OperationCall[], options?: ToolExecutionOptions): void
}

const localOperationCallSchema = z
  .strictObject({
    ...OperationCallSchema.shape,
    args: z.unknown().optional(),
  })
  .refine(
    ({ alias, aliases }) => alias === undefined || aliases === undefined,
    "Use either alias or aliases, not both",
  )
  .transform((call) => ({
    ...call,
    target: call.target ?? "@d1",
    args: Object.hasOwn(call, "args") ? call.args : {},
  }))
type ParsedOperationCall = z.output<typeof localOperationCallSchema>

function parseOperationCall(call: OperationCall): ParsedOperationCall {
  // Local handlers can accept non-JSON arguments; the wire schema stays JSON-only.
  try {
    return localOperationCallSchema.parse(call)
  } catch (error) {
    if (error instanceof z.ZodError) throw new ToolInputError(error)
    throw error
  }
}

function batchFailure(index: number, call: OperationCall | undefined, cause: unknown) {
  return new OperationBatchError(
    index,
    call?.target === undefined ? "@d1" : typeof call.target === "string" ? call.target : undefined,
    typeof call?.operation === "string" ? call.operation : undefined,
    cause,
  )
}

const rootUnavailableOperations = new Set([
  "remove",
  "insertBefore",
  "insertAfter",
  "wrap",
  "lift",
  "convertTo",
])

export function createCore(options: {
  getState: () => EditorState
  dispatchTransaction?: (transaction: Transaction) => void
  nodeTools?: readonly NodeToolDefinition[]
  markTools?: readonly MarkToolDefinition[]
}): Core {
  if ("tools" in options)
    throw new ToolError(
      "invalid_core_options",
      "Register document operations with nodeTools instead of tools",
    )
  const { getState, dispatchTransaction, nodeTools = [], markTools = [] } = options
  if (!Array.isArray(nodeTools) || !Array.isArray(markTools)) {
    throw new ToolError("invalid_type_tool", "nodeTools and markTools must be arrays")
  }
  const typeRegistry =
    nodeTools.length || markTools.length
      ? createTypeToolRegistry(getState().schema, nodeTools, markTools)
      : undefined
  type Observation = {
    document: Node
    snapshot: string
    index: DocumentIndex
    jsonValidated: boolean
  }
  let observed: Observation | undefined
  function sameDocument(previous: Node, current: Node): boolean {
    try {
      return previous.eq(current)
    } catch {
      // Runtime attributes can make equality fail. Treat uncertain snapshots as changed.
      return false
    }
  }
  function observation(source: Node): Observation {
    if (observed?.document === source) return observed
    return {
      document: source,
      snapshot:
        observed && sameDocument(observed.document, source)
          ? observed.snapshot
          : crypto.randomUUID(),
      index: indexDocument(source),
      jsonValidated: false,
    }
  }
  function observe(source: Node, projection: DocumentProjection = "json", depth?: number) {
    const current = observation(source)
    const { document } = labelDocument(source, projection, current.index, depth)
    const response = { snapshot: current.snapshot, document }
    // Validate without using Zod's clone, which drops reserved JSON keys.
    ReadDocumentResponseSchema.parse(response)
    // Only a full projection can satisfy the validation used before operations.
    observed = {
      ...current,
      jsonValidated: (projection === "json" && depth === undefined) || current.jsonValidated,
    }
    return response
  }
  function checkOptions(options: object) {
    if (!options || typeof options !== "object" || Array.isArray(options))
      throw new ToolError("invalid_request", "Options must be an object")
  }
  function readDepth(options: DocumentReadOptions = {}): number | undefined {
    checkOptions(options)
    const { depth } = options
    if (depth !== undefined && (!Number.isSafeInteger(depth) || depth < 0))
      throw new ToolError("invalid_request", "Depth must be a nonnegative safe integer")
    return depth
  }
  function expectedSnapshot(options: ToolExecutionOptions): string | undefined {
    checkOptions(options)
    return options.snapshot
  }
  function checkSnapshot(snapshot: string, expected: string | undefined) {
    if (expected === undefined) return
    if (typeof expected !== "string" || !expected.trim())
      throw new ToolError("invalid_request", "Snapshot must be a nonempty string")
    if (expected !== snapshot)
      throw new ToolError("stale_snapshot", "The document snapshot is no longer current", {
        cause: { snapshot },
      })
  }
  function readSliceProjection(
    ref: string,
    projection: DocumentProjection,
    options: SliceReadOptions = {},
  ): ReadSliceResponse {
    if (!NodeReferenceSchema.safeParse(ref).success)
      throw new ToolError("invalid_reference", "A slice requires a document or node reference")
    const depth = readDepth(options)
    const expected = expectedSnapshot(options)
    const current = observation(getState().doc)
    observed = current
    checkSnapshot(current.snapshot, expected)
    const target = current.index.references.get(ref)
    if (target?.kind !== "node")
      throw new ToolReferenceError(ref, "unknown_reference", "unknown_reference")
    let source = current.document
    for (const index of target.path) source = source.child(index)
    return {
      snapshot: current.snapshot,
      node: labelSlice(source, projection, current.index, ref, depth),
    }
  }
  function beginExecution(options: ToolExecutionOptions = {}) {
    const expected = expectedSnapshot(options)
    const state = getState()
    typeRegistry?.assertSchema(state.schema)
    if (!observed?.jsonValidated || !sameDocument(observed.document, state.doc)) {
      observe(state.doc)
    }
    checkSnapshot(observed!.snapshot, expected)
    return { state, references: observed!.index.references, snapshot: observed!.snapshot }
  }
  function executeOperation(
    parsed: ParsedOperationCall,
    state: EditorState,
    tracker: ReturnType<typeof createReferenceTracker>,
    batch = false,
  ): Transaction {
    if (!batch && (parsed.alias !== undefined || parsed.aliases !== undefined))
      throw new ToolError(
        "aliases_require_batch",
        "Alias declarations require dispatchOperations or prepareOperations",
      )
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
      let expectedChildren: readonly Node[] | undefined
      if (source?.kind === "restructure" && typeof source.nodes === "function") {
        const build = source.nodes
        source = {
          ...source,
          nodes(shell) {
            if (shell.type !== type || expectedChildren !== undefined)
              throw new ToolError(
                "invalid_node_creation",
                "Build structural children once with the requested parent type",
              )
            expectedChildren = build(shell)
            return expectedChildren
          },
        }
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
        if (
          source.kind === "restructure" &&
          typeof source.nodes === "function" &&
          expectedChildren === undefined
        )
          throw new ToolError("invalid_node_creation", "The creator must build structural children")
        const content =
          source.kind === "convert"
            ? source.node.content
            : Fragment.fromArray([
                ...(typeof source.nodes === "function" ? expectedChildren! : source.nodes),
              ])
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
    let metadata: OperationResults | undefined
    let bindings: AliasBindings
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
      metadata = operation.results
      bindings = requestedAliases(parsed, metadata)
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
      metadata = operation.results
      bindings = requestedAliases(parsed, metadata)
      result = operation.execute(
        { state, refs, receiver, target: parsed.target, createNode, applyMark },
        parseToolInput(operation, parsed.args),
      )
    }
    return validateTransaction(result, state, tracker, metadata, bindings)
  }
  function validateTransaction(
    result: Transaction | ToolResult,
    state: EditorState,
    tracker: ReturnType<typeof createReferenceTracker>,
    metadata: OperationResults | undefined,
    bindings: AliasBindings,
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
    const outputs = validateNodeResults(
      transaction.doc,
      metadata,
      isEnvelope ? result.results : undefined,
    )
    const aliases = bindResultAliases(bindings, outputs)
    tracker.advance(transaction, effects)
    tracker.bind(transaction.doc, aliases)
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
  function prepareOperations(
    calls: readonly OperationCall[],
    options?: ToolExecutionOptions,
  ): PreparedOperations {
    const { state: initial, references } = beginExecution(options)
    if (!calls.length) return { transactions: [], combined: initial.tr }
    const declared = new Set<string>()
    const parsedCalls = Array.from(calls, (call, index) => {
      try {
        const parsed = parseOperationCall(call)
        for (const name of declaredAliases(parsed)) {
          if (declared.has(name)) throw new ToolError("duplicate_alias", `Duplicate alias: ${name}`)
          declared.add(name)
        }
        return parsed
      } catch (cause) {
        throw batchFailure(index, call, cause)
      }
    })
    const combined = initial.tr
    const transactions: Transaction[] = []
    // Plugin hooks run once in the host, never against intermediate candidates.
    let candidate = initial.reconfigure({ plugins: [] })
    const tracker = createReferenceTracker(initial.doc, references)
    for (const [index, call] of parsedCalls.entries()) {
      try {
        const transaction = executeOperation(call, candidate, tracker, true)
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
        transactions.push(transaction)
      } catch (error) {
        throw batchFailure(index, call, error)
      }
    }
    combined.doc.check()
    return { transactions, combined }
  }
  return {
    prepareOperations,
    createOperationTransaction(call, options) {
      const { state, references } = beginExecution(options)
      return executeOperation(
        parseOperationCall(call),
        state,
        createReferenceTracker(state.doc, references),
      )
    },
    dispatchOperation(call, options) {
      const dispatch = requireDispatcher()
      const { state, references } = beginExecution(options)
      dispatch(
        executeOperation(
          parseOperationCall(call),
          state,
          createReferenceTracker(state.doc, references),
        ),
      )
      observe(getState().doc)
    },
    dispatchOperations(calls, options) {
      const dispatch = requireDispatcher()
      const { transactions, combined } = prepareOperations(calls, options)
      if (!transactions.length) return
      dispatch(combined)
      observe(getState().doc)
    },
    read(options) {
      const depth = readDepth(options)
      return observe(getState().doc, "json", depth)
    },
    readPretty(options) {
      const depth = readDepth(options)
      const { snapshot, document } = observe(getState().doc, "pretty", depth)
      return formatPrettyDocument(snapshot, document)
    },
    readSlice(ref, options) {
      return readSliceProjection(ref, "json", options)
    },
    readPrettySlice(ref, options) {
      const { snapshot, node } = readSliceProjection(ref, "pretty", options)
      return formatPrettyDocument(snapshot, node)
    },
    readSchemaOverview() {
      return ReadSchemaOverviewResponseSchema.parse({
        topNodeType: getState().schema.topNodeType.name,
        resources: ["nodes", "marks"],
      })
    },
    readOperations(target = "@d1", options) {
      const { state, references, snapshot } = beginExecution(options)
      const parsed = PublishedReferenceSchema.safeParse(target)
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
      return { snapshot, target: parsed.data, kind, type, tool }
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

export type { OperationResults, AliasBindings } from "./protocol.js"
