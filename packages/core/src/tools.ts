import type { EditorState, Transaction } from "prosemirror-state"
import * as z from "zod"
import { ReadToolResponseSchema } from "./protocol.js"
import type { ReadToolResponse, HandlerDescriptor } from "./protocol.js"
import type { ReferenceResolver, ReferenceEffect } from "./references.js"

export interface ToolContext {
  readonly state: EditorState
  readonly refs: ReferenceResolver
}

export interface ToolExecutionOptions {
  readonly snapshot: string
}

export interface ToolCall {
  readonly name: string
  readonly args: unknown
}

export interface OperationCall {
  readonly target: string
  readonly operation: string
  readonly args: unknown
}

export interface ToolResult {
  readonly transaction: Transaction
  readonly referenceEffects?: readonly ReferenceEffect[]
}

export interface ToolDefinition<Input extends z.ZodType = z.ZodType> {
  readonly name: string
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

export function parseToolInput(tool: Pick<ToolDefinition, "input">, args: unknown): unknown {
  try {
    return tool.input.parse(args)
  } catch (error) {
    if (error instanceof z.ZodError) throw new ToolInputError(error)
    throw error
  }
}

export class ToolBatchError extends ToolError {
  constructor(
    readonly index: number,
    readonly toolName: string,
    cause: unknown,
  ) {
    super("tool_batch_failed", `Tool call ${index + 1} (${toolName}) failed`, { cause })
    this.name = "ToolBatchError"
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

export function defineTool<Input extends z.ZodType>(
  definition: ToolDefinition<Input>,
): Readonly<ToolDefinition<Input>> {
  if (
    !definition ||
    typeof definition.name !== "string" ||
    !definition.name.trim() ||
    (definition.description !== undefined && typeof definition.description !== "string") ||
    typeof definition.input?.parse !== "function" ||
    typeof definition.execute !== "function"
  ) {
    throw new ToolError(
      "invalid_tool",
      "A tool requires a name, input schema, and execute handler; description must be a string when provided",
    )
  }
  return Object.freeze({
    name: definition.name,
    ...(definition.description === undefined ? {} : { description: definition.description }),
    input: definition.input,
    execute: definition.execute.bind(definition),
  })
}

export function describeTool(tool: ToolDefinition): ReadToolResponse {
  return { name: tool.name, ...describeHandler(tool) }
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
  handler: Pick<ToolDefinition, "input" | "description">,
): HandlerDescriptor {
  let inputSchema: ReadToolResponse["inputSchema"] = null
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

export function summarizeTool(tool: ToolDefinition) {
  return {
    name: tool.name,
    ...(tool.description === undefined ? {} : { description: tool.description }),
  }
}

function isInputSchema(value: unknown): value is ReadToolResponse["inputSchema"] {
  return ReadToolResponseSchema.shape.inputSchema.safeParse(value).success
}
