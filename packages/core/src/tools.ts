import type { EditorState, Transaction } from "prosemirror-state"
import type * as z from "zod"

export interface ToolContext {
  readonly state: EditorState
}

export interface ToolCall {
  readonly name: string
  readonly args: unknown
}

export interface ToolDefinition<Input extends z.ZodType = z.ZodType> {
  readonly name: string
  readonly description: string
  readonly input: Input
  execute(context: ToolContext, args: z.output<Input>): Transaction
}

export class ToolError extends Error {
  constructor(readonly code: string, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = "ToolError"
  }
}

export class ToolBatchError extends ToolError {
  constructor(readonly index: number, readonly toolName: string, cause: unknown) {
    super("tool_batch_failed", `Tool call ${index + 1} (${toolName}) failed`, { cause })
    this.name = "ToolBatchError"
  }
}

export function defineTool<Input extends z.ZodType>(definition: ToolDefinition<Input>): Readonly<ToolDefinition<Input>> {
  if (!definition || typeof definition.name !== "string" || !definition.name.trim() ||
      typeof definition.description !== "string" || !definition.description.trim() ||
      typeof definition.input?.parse !== "function" || typeof definition.execute !== "function") {
    throw new ToolError("invalid_tool", "A tool requires a name, description, input schema, and execute handler")
  }
  return Object.freeze({
    name: definition.name,
    description: definition.description,
    input: definition.input,
    execute: definition.execute.bind(definition),
  })
}
