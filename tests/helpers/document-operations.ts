import {
  createCore as createRunner,
  defineNodeTool,
  defineNodeOperation,
  ToolError,
} from "@pmrest/core"
import type { ToolContext, ToolResult } from "@pmrest/core"
import type { Transaction } from "prosemirror-state"
import type * as z from "zod"

export interface DocumentOperationDefinition<Input extends z.ZodType = z.ZodType> {
  readonly name: string
  readonly description?: string
  readonly input: Input
  execute(context: ToolContext, args: z.output<Input>): Transaction | ToolResult
}
export function documentOperation<Input extends z.ZodType>(
  definition: DocumentOperationDefinition<Input>,
) {
  return Object.freeze({ ...definition, ...defineNodeOperation(definition) })
}
// Test fixtures bind their custom handlers to the actual document definition.
export function createTestCore(
  options: Parameters<typeof createRunner>[0] & {
    documentOperations?: readonly DocumentOperationDefinition[]
  },
) {
  const { documentOperations = [], ...rest } = options
  if (!documentOperations.length) return createRunner(rest)
  if (new Set(documentOperations.map((tool) => tool.name)).size !== documentOperations.length)
    throw new ToolError("duplicate_operation", "Duplicate document operation")
  const root = rest.getState().schema.topNodeType.name
  const base = rest.nodeTools?.find((tool) => tool.type === root)
  return createRunner({
    ...rest,
    nodeTools: [
      ...(rest.nodeTools ?? []).filter((tool) => tool.type !== root),
      defineNodeTool({
        type: root,
        ...(base ? { extends: base } : {}),
        operations: Object.fromEntries(
          documentOperations.map((tool) => [tool.name, defineNodeOperation(tool)]),
        ),
      }),
    ],
  })
}
