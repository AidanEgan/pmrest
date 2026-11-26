import {
  OperationBatchError,
  ToolError,
  ToolReferenceError,
  UnknownSchemaTypeError,
} from "@pmrest/core"
import type { Core } from "@pmrest/core"
import {
  ExecuteOperationsRequestSchema,
  NodeReferenceSchema,
  OperationCallSchema,
  PublishedReferenceSchema,
} from "@pmrest/core/protocol"
import type { ExecuteOperationsRequest, ExecutionError } from "@pmrest/core/protocol"
import * as z from "zod"

const snapshot = z
  .string()
  .refine((value) => Boolean(value.trim()))
  .optional()
const readSchema = z
  .strictObject({
    pretty: z.boolean().optional(),
    depth: z.number().int().nonnegative().optional(),
    slice: NodeReferenceSchema.optional(),
    snapshot,
  })
  .refine((input) => input.snapshot === undefined || input.slice !== undefined, {
    message: "A document read snapshot requires a slice",
  })
const schemaQuery = z
  .strictObject({
    kind: z.enum(["nodes", "marks"]).optional(),
    name: z.string().min(1).optional(),
  })
  .refine((input) => input.name === undefined || input.kind !== undefined, {
    message: "A type name requires a kind",
  })
const operationsQuery = z.strictObject({ ref: PublishedReferenceSchema.optional(), snapshot })
// Validate JSON without allowing an MCP SDK to strip reserved keys during parsing.
const recordShape = z.record(z.string(), z.unknown())

function isJson(
  value: unknown,
  ancestors = new Set<object>(),
): value is z.output<ReturnType<typeof z.json>> {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true
  if (typeof value === "number") return Number.isFinite(value)
  if (typeof value !== "object" || ancestors.has(value)) return false
  if (!Array.isArray(value) && !recordShape.safeParse(value).success) return false

  ancestors.add(value)
  try {
    const children: unknown[] = Array.isArray(value) ? Array.from(value) : Object.values(value)
    return children.every((child) => isJson(child, ancestors))
  } finally {
    ancestors.delete(value)
  }
}
const argsSchema = z
  .unknown()
  .refine(
    (input): input is z.output<ReturnType<typeof z.json>> => isJson(input),
    "Expected a JSON value",
  )
  .optional()
const runSchema = z.strictObject({
  operation: OperationCallSchema.shape.operation,
  ref: PublishedReferenceSchema.optional(),
  args: argsSchema,
  snapshot,
})
const batchSchema = ExecuteOperationsRequestSchema.extend({
  snapshot,
  calls: z
    .array(
      z
        .strictObject({ ...OperationCallSchema.shape, args: argsSchema })
        .refine(({ alias, aliases }) => alias === undefined || aliases === undefined, {
          message: "Use either alias or aliases, not both",
        }),
    )
    .min(1),
})

type MaybePromise<T> = T | Promise<T>
type SchemaResult = ReturnType<
  Core["readSchemaOverview" | "listNodeTypes" | "listMarkTypes" | "readNodeType" | "readMarkType"]
>
export interface DocumentService {
  read(
    input: z.infer<typeof readSchema>,
  ): MaybePromise<ReturnType<Core["read" | "readSlice"]> | string>
  readSchema(input: z.infer<typeof schemaQuery>): MaybePromise<SchemaResult>
  readOperations(
    input: z.infer<typeof operationsQuery>,
  ): MaybePromise<ReturnType<Core["readOperations"]>>
  execute(input: ExecuteOperationsRequest): MaybePromise<ReturnType<Core["read"]>>
}

export function documentServiceFromCore(core: Core): DocumentService {
  return {
    read({ pretty, slice, depth, snapshot }) {
      if (slice !== undefined) {
        return pretty
          ? core.readPrettySlice(slice, { depth, snapshot })
          : core.readSlice(slice, { depth, snapshot })
      }
      return pretty ? core.readPretty({ depth }) : core.read({ depth })
    },
    readSchema({ kind, name }) {
      if (kind === "nodes")
        return name === undefined ? core.listNodeTypes() : core.readNodeType(name)
      if (kind === "marks")
        return name === undefined ? core.listMarkTypes() : core.readMarkType(name)
      return core.readSchemaOverview()
    },
    readOperations({ ref, snapshot }) {
      return core.readOperations(ref, { snapshot })
    },
    execute({ calls, snapshot }) {
      core.dispatchOperations(calls, { snapshot })
      return core.read()
    },
  }
}

function describeFailure(error: unknown): ExecutionError {
  const batch = error instanceof OperationBatchError ? error : undefined
  const cause = batch ? batch.cause : error
  const code =
    cause instanceof UnknownSchemaTypeError
      ? `unknown_${cause.kind}_type`
      : cause instanceof ToolError && cause.code !== "invalid_transaction"
        ? cause.code
        : "tool_execution_failed"
  const details = cause instanceof ToolError ? cause.cause : undefined
  return {
    error: code,
    ...(batch && { callIndex: batch.index }),
    ...(batch?.target !== undefined && { target: batch.target }),
    ...(batch?.operation !== undefined && { operation: batch.operation }),
    ...(cause instanceof ToolReferenceError && { ref: cause.ref, reason: cause.reason }),
    ...(code === "stale_snapshot" &&
    details &&
    typeof details === "object" &&
    "snapshot" in details &&
    typeof details.snapshot === "string"
      ? { snapshot: details.snapshot }
      : {}),
  }
}

function defineTool<S extends z.ZodObject>(
  name: string,
  description: string,
  inputSchema: S,
  readOnlyHint: boolean,
  invoke: (input: z.output<S>) => MaybePromise<Record<string, unknown> | string>,
) {
  return {
    name,
    config: { description, inputSchema, annotations: { readOnlyHint } },
    async handler(input: unknown) {
      try {
        if (!inputSchema.safeParse(input).success)
          throw new ToolError("invalid_request", "Invalid tool input")
        // Keep the original JSON because Zod's parsed record clone can omit reserved keys.
        // biome-ignore lint/nursery/noUnsafeTypeAssertion: the schema validated this untransformed input above.
        const result = await invoke(input as z.output<S>)
        const content = [
          {
            type: "text" as const,
            text: typeof result === "string" ? result : JSON.stringify(result),
          },
        ]
        return typeof result === "string" ? { content } : { content, structuredContent: result }
      } catch (error) {
        const failure = describeFailure(error)
        const instruction =
          failure.error === "stale_snapshot"
            ? " Reread the document and resolve the target before submitting another edit."
            : failure.error === "tool_execution_failed" && !readOnlyHint
              ? " Read the document to see whether the edit landed before retrying."
              : ""
        return {
          isError: true as const,
          structuredContent: { ...failure },
          content: [{ type: "text" as const, text: JSON.stringify(failure) + instruction }],
        }
      }
    },
  }
}

export function createPmrestMcpTools({ document }: { document: DocumentService }) {
  return [
    defineTool(
      "pmrest_get",
      "Read a labeled document or slice. Save the snapshot with its references.",
      readSchema,
      true,
      (input) => document.read(input),
    ),
    defineTool(
      "pmrest_get_schema",
      "Inspect the schema overview, node or mark types, or a named type's creation or application inputs.",
      schemaQuery,
      true,
      (input) => document.readSchema(input),
    ),
    defineTool(
      "pmrest_get_operations",
      "Discover the effective operations, input schemas, and results for a document, node, or mark reference.",
      operationsQuery,
      true,
      (input) => document.readOperations(input),
    ),
    defineTool(
      "pmrest_run",
      "Run one operation on a receiver (defaults to @d1). Supply the snapshot from the read when targeting a reference.",
      runSchema,
      false,
      ({ operation, ref, args, snapshot }) =>
        document.execute({
          snapshot,
          calls: [
            {
              operation,
              ...(ref !== undefined && { target: ref }),
              ...(args !== undefined && { args }),
            },
          ],
        }),
    ),
    defineTool(
      "pmrest_run_batch",
      "Stage related operations together. Use aliases to target results of earlier calls and the snapshot from the read to guard references.",
      batchSchema,
      false,
      (input) => document.execute(input),
    ),
  ]
}
