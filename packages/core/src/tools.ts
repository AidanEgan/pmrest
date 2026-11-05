import type { EditorState, Transaction } from "prosemirror-state"
import * as z from "zod"
import { HandlerDescriptorSchema } from "./protocol.js"
import type { AliasBindings, HandlerDescriptor } from "./protocol.js"
import type { ReferenceResolver, ReferenceEffect } from "./references.js"

export interface ToolContext {
  readonly state: EditorState
  readonly refs: ReferenceResolver
}

export interface ToolExecutionOptions {
  readonly snapshot?: string | undefined
}

export interface OperationCall {
  readonly target?: string | undefined
  readonly alias?: string | undefined
  readonly aliases?: AliasBindings | undefined
  readonly operation: string
  readonly args?: unknown
}

/** Child indexes identifying one occurrence in the final transaction document. */
export type NodeResultPath = readonly number[]
export type NodeResults = Readonly<
  Record<
    string,
    | { readonly kind: "node"; readonly path: NodeResultPath }
    | { readonly kind: "nodes"; readonly paths: readonly NodeResultPath[] }
  >
>

export interface ToolResult {
  readonly results?: NodeResults
  readonly transaction: Transaction
  readonly referenceEffects?: readonly ReferenceEffect[]
}

interface HandlerDefinition<Input extends z.ZodType = z.ZodType> {
  readonly description?: string
  readonly input: Input
  execute(context: ToolContext, args: z.output<Input>): Transaction | ToolResult
}

export class ToolError extends Error {
  constructor(
    readonly code: string,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options)
    this.name = "ToolError"
  }
}

export class ToolReferenceError extends ToolError {
  constructor(
    readonly ref: string,
    readonly reason: string,
    code = "reference_invalidated",
  ) {
    super(code, `Reference ${ref} is unavailable: ${reason}`)
    this.name = "ToolReferenceError"
  }
}

export class ToolInputError extends ToolError {
  constructor(cause: z.ZodError) {
    super("invalid_arguments", "Tool arguments failed validation", { cause })
    this.name = "ToolInputError"
  }
}

export function parseToolInput(tool: Pick<HandlerDefinition, "input">, args: unknown): unknown {
  try {
    return tool.input.parse(args)
  } catch (error) {
    if (error instanceof z.ZodError) throw new ToolInputError(error)
    throw error
  }
}

export class OperationBatchError extends ToolError {
  constructor(
    readonly index: number,
    readonly target: string | undefined,
    readonly operation: string | undefined,
    cause: unknown,
  ) {
    super(
      "operation_batch_failed",
      `Operation call ${index + 1} (${target ?? "?"} ${operation ?? "?"}) failed`,
      { cause },
    )
    this.name = "OperationBatchError"
  }
}

function requiresRuntimeEvaluation(value: unknown, seen = new Set<object>()): boolean {
  if (!value || typeof value !== "object" || seen.has(value)) return false
  seen.add(value)
  if (value instanceof z.core.$ZodType) {
    // shortcut: Zod hides literal vs callback defaults; revisit with callback-free export support.
    if (["default", "prefault", "catch", "lazy"].includes(value._zod.def.type)) return true
    return (
      requiresRuntimeEvaluation(value._zod.def, seen) ||
      requiresRuntimeEvaluation(value._zod.parent, seen)
    )
  }
  return Object.values(value).some((child) => requiresRuntimeEvaluation(child, seen))
}

export function describeHandler(
  handler: Pick<HandlerDefinition, "input" | "description">,
): HandlerDescriptor {
  let inputSchema: HandlerDescriptor["inputSchema"] = null
  try {
    if (!requiresRuntimeEvaluation(handler.input)) {
      const schema = z.toJSONSchema(handler.input, { io: "input", unrepresentable: "throw" })
      if (isInputSchema(schema)) inputSchema = schema
    }
  } catch {
    // Executable Zod schemas can exceed JSON Schema's vocabulary.
  }
  return {
    ...(handler.description === undefined ? {} : { description: handler.description }),
    inputSchema,
  }
}

function isInputSchema(value: unknown): value is HandlerDescriptor["inputSchema"] {
  return HandlerDescriptorSchema.shape.inputSchema.safeParse(value).success
}
