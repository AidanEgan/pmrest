import type { MarkType, Node, NodeType, Schema } from "prosemirror-model"
import type { Transaction } from "prosemirror-state"
import type * as z from "zod"
import type { ResolvedMark, ResolvedNode } from "./references.js"
import type { MarkTarget, TextRange } from "./matching.js"
import { OperationResultsSchema } from "./protocol.js"
import type { OperationResults } from "./protocol.js"
import { ToolError, describeHandler } from "./tools.js"
import type { ToolContext, ToolResult } from "./tools.js"
import type {
  NodeToolDescriptor,
  MarkToolDescriptor,
  ToolOperationsDescriptor,
} from "./protocol.js"

export interface NodeOperationContext extends ToolContext {
  readonly target: string
  readonly receiver: ResolvedNode
  readonly createNode: NodeCreator
  readonly applyMark: MarkApplicator
}

export interface MarkOperationContext extends ToolContext {
  readonly target: string
  readonly receiver: ResolvedMark
}

export interface NodeCreationContext extends ToolContext {
  readonly type: NodeType
  readonly parent: Node
  /** Document insertion point, or null when constructing detached descendants. */
  readonly position: number | null
  /** Existing content for structural creation; handlers must preserve it exactly. */
  readonly source?: NodeCreationSource
  readonly createNode: NodeCreator
}

export type NodeCreationSource =
  | { readonly kind: "wrap"; readonly nodes: readonly Node[] }
  | { readonly kind: "convert"; readonly node: Node }
  | {
      readonly kind: "restructure"
      readonly operation: string
      readonly originals: readonly Node[]
      readonly nodes: readonly Node[] | ((parent: Node) => readonly Node[])
    }

export interface NodeCreationLocation {
  readonly parent: Node
  readonly position: number | null
  readonly source?: NodeCreationSource
}

export type NodeCreator = (type: string, args: unknown, location: NodeCreationLocation) => Node

export type MarkApplicator = (
  type: string,
  args: unknown,
  range: TextRange,
) => Transaction | ToolResult

export interface MarkApplicationContext extends ToolContext {
  readonly type: MarkType
  readonly from: number
  readonly to: number
  readonly targets: readonly MarkTarget[]
}

export interface OperationDefinition<
  Context,
  Input extends z.ZodType = z.ZodType,
  Result = Transaction | ToolResult,
> {
  readonly description?: string
  readonly results?: OperationResults
  readonly input: Input
  execute(context: Context, args: z.output<Input>): Result
}

export type NodeOperation<Input extends z.ZodType = z.ZodType> = OperationDefinition<
  NodeOperationContext,
  Input
>
export type MarkOperation<Input extends z.ZodType = z.ZodType> = OperationDefinition<
  MarkOperationContext,
  Input
>
export type NodeCreation<Input extends z.ZodType = z.ZodType> = OperationDefinition<
  NodeCreationContext,
  Input,
  Node
>
export type MarkApplication<Input extends z.ZodType = z.ZodType> = OperationDefinition<
  MarkApplicationContext,
  Input
>

export interface NodeToolDefinition {
  readonly kind: "node"
  /** Omit on reusable bases; registered definitions must bind a schema type. */
  readonly type?: string
  readonly description?: string
  readonly extends?: NodeToolDefinition
  readonly operations?: Readonly<Record<string, NodeOperation | false>>
  readonly create?: NodeCreation | false
}

export interface MarkToolDefinition {
  readonly kind: "mark"
  readonly type?: string
  readonly description?: string
  readonly extends?: MarkToolDefinition
  readonly operations?: Readonly<Record<string, MarkOperation | false>>
  readonly apply?: MarkApplication | false
}

function snapshotHandler<Context, Input extends z.ZodType, Result>(
  definition: OperationDefinition<Context, Input, Result>,
): Readonly<OperationDefinition<Context, Input, Result>> {
  if (
    !definition ||
    typeof definition !== "object" ||
    Array.isArray(definition) ||
    typeof definition.input?.parse !== "function" ||
    typeof definition.execute !== "function" ||
    (definition.description !== undefined && typeof definition.description !== "string")
  ) {
    throw new ToolError(
      "invalid_operation",
      "An operation requires an input schema and execute handler; description must be a string when provided",
    )
  }
  const parsed = OperationResultsSchema.optional().safeParse(definition.results)
  if (!parsed.success)
    throw new ToolError("invalid_operation", "Invalid operation result metadata", {
      cause: parsed.error,
    })
  const results =
    parsed.data === undefined
      ? undefined
      : Object.freeze({
          nodes: Object.freeze(
            Object.fromEntries(
              Object.entries(parsed.data.nodes).map(([name, descriptor]) => [
                name,
                Object.freeze(descriptor),
              ]),
            ),
          ),
          ...(parsed.data.primary === undefined ? {} : { primary: parsed.data.primary }),
        })
  return Object.freeze({
    ...(results === undefined ? {} : { results }),
    ...(definition.description === undefined ? {} : { description: definition.description }),
    input: definition.input,
    execute: definition.execute.bind(definition),
  })
}

export function defineNodeOperation<Input extends z.ZodType>(
  definition: NodeOperation<Input>,
): Readonly<NodeOperation<Input>> {
  return snapshotHandler(definition)
}

export function defineMarkOperation<Input extends z.ZodType>(
  definition: MarkOperation<Input>,
): Readonly<MarkOperation<Input>> {
  return snapshotHandler(definition)
}

export function defineNodeCreation<Input extends z.ZodType>(
  definition: NodeCreation<Input>,
): Readonly<NodeCreation<Input>> {
  return snapshotHandler(definition)
}

export function defineMarkApplication<Input extends z.ZodType>(
  definition: MarkApplication<Input>,
): Readonly<MarkApplication<Input>> {
  return snapshotHandler(definition)
}

function validateDefinition(
  definition: NodeToolDefinition | MarkToolDefinition,
  kind: "node" | "mark",
) {
  if (
    !definition ||
    typeof definition !== "object" ||
    Array.isArray(definition) ||
    definition.kind !== kind ||
    (definition.type !== undefined &&
      (typeof definition.type !== "string" || !definition.type.trim())) ||
    (definition.description !== undefined && typeof definition.description !== "string") ||
    (definition.operations !== undefined &&
      (!definition.operations ||
        typeof definition.operations !== "object" ||
        Array.isArray(definition.operations)))
  ) {
    throw new ToolError("invalid_type_tool", `Invalid ${kind} tool definition or incompatible base`)
  }
}

function snapshotOperations<Context>(
  inherited: Readonly<Record<string, OperationDefinition<Context>>> | undefined,
  operations: Readonly<Record<string, OperationDefinition<Context> | false>> | undefined,
): Readonly<Record<string, OperationDefinition<Context>>> {
  const entries = new Map(Object.entries(inherited ?? {}))
  for (const [name, operation] of Object.entries(operations ?? {})) {
    if (!name.trim()) throw new ToolError("invalid_operation", "Operation names must not be empty")
    if (operation === false) entries.delete(name)
    else entries.set(name, snapshotHandler(operation))
  }
  const resolved = Object.fromEntries(entries)
  Object.setPrototypeOf(resolved, null)
  return Object.freeze(resolved)
}

interface EffectiveNodeTool {
  readonly kind: "node"
  readonly type?: string
  readonly description?: string
  readonly operations: Readonly<Record<string, NodeOperation>>
  readonly create?: NodeCreation
}

interface EffectiveMarkTool {
  readonly kind: "mark"
  readonly type?: string
  readonly description?: string
  readonly operations: Readonly<Record<string, MarkOperation>>
  readonly apply?: MarkApplication
}

function describeOperations(
  tool: EffectiveNodeTool | EffectiveMarkTool | undefined,
  schemaMatches: boolean,
): ToolOperationsDescriptor {
  if (!schemaMatches) return { status: "schema_mismatch", operations: [] }
  if (!tool) return { status: "unregistered", operations: [] }
  return {
    status: "registered",
    ...(tool.description === undefined ? {} : { description: tool.description }),
    operations: Object.entries(tool.operations).map(([name, handler]) => ({
      name,
      ...describeHandler(handler),
      ...(handler.results === undefined ? {} : { results: structuredClone(handler.results) }),
    })),
  }
}

function resolveNodeTool(
  definition: NodeToolDefinition,
  visiting = new Set<NodeToolDefinition>(),
): EffectiveNodeTool {
  validateDefinition(definition, "node")
  if (visiting.has(definition))
    throw new ToolError("invalid_type_tool", "Node tool inheritance contains a cycle")
  visiting.add(definition)
  const base =
    definition.extends === undefined ? undefined : resolveNodeTool(definition.extends, visiting)
  visiting.delete(definition)
  const create =
    definition.create === undefined
      ? base?.create
      : definition.create === false
        ? undefined
        : defineNodeCreation(definition.create)
  const description = definition.description ?? base?.description
  return Object.freeze({
    kind: "node",
    ...(definition.type === undefined ? {} : { type: definition.type }),
    ...(description === undefined ? {} : { description }),
    operations: snapshotOperations(base?.operations, definition.operations),
    ...(create === undefined ? {} : { create }),
  })
}

function resolveMarkTool(
  definition: MarkToolDefinition,
  visiting = new Set<MarkToolDefinition>(),
): EffectiveMarkTool {
  validateDefinition(definition, "mark")
  if (visiting.has(definition))
    throw new ToolError("invalid_type_tool", "Mark tool inheritance contains a cycle")
  visiting.add(definition)
  const base =
    definition.extends === undefined ? undefined : resolveMarkTool(definition.extends, visiting)
  visiting.delete(definition)
  const apply =
    definition.apply === undefined
      ? base?.apply
      : definition.apply === false
        ? undefined
        : defineMarkApplication(definition.apply)
  const description = definition.description ?? base?.description
  return Object.freeze({
    kind: "mark",
    ...(definition.type === undefined ? {} : { type: definition.type }),
    ...(description === undefined ? {} : { description }),
    operations: snapshotOperations(base?.operations, definition.operations),
    ...(apply === undefined ? {} : { apply }),
  })
}

export function defineNodeTool(
  definition: Omit<NodeToolDefinition, "kind">,
): Readonly<NodeToolDefinition> {
  validateToolInput(definition, "node")
  const { type, description, extends: base, operations, create } = definition
  return resolveNodeTool({
    kind: "node",
    ...(type === undefined ? {} : { type }),
    ...(description === undefined ? {} : { description }),
    ...(base === undefined ? {} : { extends: base }),
    ...(operations === undefined ? {} : { operations }),
    ...(create === undefined ? {} : { create }),
  })
}

export function defineMarkTool(
  definition: Omit<MarkToolDefinition, "kind">,
): Readonly<MarkToolDefinition> {
  validateToolInput(definition, "mark")
  const { type, description, extends: base, operations, apply } = definition
  return resolveMarkTool({
    kind: "mark",
    ...(type === undefined ? {} : { type }),
    ...(description === undefined ? {} : { description }),
    ...(base === undefined ? {} : { extends: base }),
    ...(operations === undefined ? {} : { operations }),
    ...(apply === undefined ? {} : { apply }),
  })
}

function validateToolInput(definition: object, kind: "node" | "mark") {
  if (
    !definition ||
    typeof definition !== "object" ||
    Array.isArray(definition) ||
    ("kind" in definition && definition.kind !== kind)
  ) {
    throw new ToolError("invalid_type_tool", `Invalid ${kind} tool definition`)
  }
}

// Internal registry shared by receiver dispatch and controlled creation.
export function createTypeToolRegistry(
  schema: Schema,
  nodeTools: readonly NodeToolDefinition[],
  markTools: readonly MarkToolDefinition[],
) {
  const nodes = new Map<string, EffectiveNodeTool>()
  const marks = new Map<string, EffectiveMarkTool>()
  for (const definition of nodeTools) {
    const tool = resolveNodeTool(definition)
    if (tool.type === undefined || !Object.hasOwn(schema.nodes, tool.type)) {
      throw new ToolError(
        "unknown_schema_type",
        `Node tool must bind an existing schema type: ${tool.type ?? "(unbound)"}`,
      )
    }
    if (nodes.has(tool.type))
      throw new ToolError("duplicate_type_tool", `Duplicate node tool: ${tool.type}`)
    nodes.set(tool.type, tool)
  }
  for (const definition of markTools) {
    const tool = resolveMarkTool(definition)
    if (tool.type === undefined || !Object.hasOwn(schema.marks, tool.type)) {
      throw new ToolError(
        "unknown_schema_type",
        `Mark tool must bind an existing schema type: ${tool.type ?? "(unbound)"}`,
      )
    }
    if (marks.has(tool.type))
      throw new ToolError("duplicate_type_tool", `Duplicate mark tool: ${tool.type}`)
    marks.set(tool.type, tool)
  }
  return Object.freeze({
    node: (name: string) => nodes.get(name),
    mark: (name: string) => marks.get(name),
    describeOperations(kind: "node" | "mark", name: string, current: Schema) {
      return describeOperations(
        kind === "node" ? nodes.get(name) : marks.get(name),
        current === schema,
      )
    },
    describeNode(name: string, current: Schema): NodeToolDescriptor {
      const tool = nodes.get(name)
      const descriptor = describeOperations(tool, current === schema)
      return {
        ...descriptor,
        create:
          descriptor.status === "registered" && tool?.create ? describeHandler(tool.create) : null,
      }
    },
    describeMark(name: string, current: Schema): MarkToolDescriptor {
      const tool = marks.get(name)
      const descriptor = describeOperations(tool, current === schema)
      return {
        ...descriptor,
        apply:
          descriptor.status === "registered" && tool?.apply ? describeHandler(tool.apply) : null,
      }
    },
    assertSchema(current: Schema) {
      if (current !== schema)
        throw new ToolError(
          "tool_schema_mismatch",
          "The tool registry belongs to a different schema; recreate core",
        )
    },
  })
}
