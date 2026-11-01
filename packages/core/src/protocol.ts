import * as z from "zod"

// Provisional wire envelope; concrete command arguments belong to their handlers.
export const CommandEnvelopeSchema = z.strictObject({
  name: z.string().min(1),
  target: z.string().min(1).optional(),
  args: z.record(z.string(), z.json()),
})

export type CommandEnvelope = z.infer<typeof CommandEnvelopeSchema>

export const NodeSelectorSchema = z.strictObject({
  ref: z
    .string()
    .regex(/^(?:@d1|@n[1-9]\d*)$/)
    .describe("Node occurrence or document root label from the supplied snapshot."),
})
export const MarkSelectorSchema = z.strictObject({
  ref: z
    .string()
    .regex(/^@m[1-9]\d*$/)
    .describe("Mark occurrence label from the supplied snapshot."),
})
export const PointSelectorSchema = NodeSelectorSchema.extend({
  edge: z
    .enum(["before", "after", "start", "end"])
    .describe("Before/after the node, or the start/end of its text or content."),
})
export type NodeSelector = z.infer<typeof NodeSelectorSchema>
export type MarkSelector = z.infer<typeof MarkSelectorSchema>
export type PointSelector = z.infer<typeof PointSelectorSchema>

export const TextMatchSelectorSchema = z.strictObject({
  text: z.string().min(1).describe("Exact, case-sensitive text within one searchable run."),
  occurrence: z.number().int().min(1).optional().describe("Nth qualifying match; defaults to 1."),
  before: z.string().optional().describe("Text immediately before the match in the same run."),
  after: z.string().optional().describe("Text immediately after the match in the same run."),
})
export type TextMatchSelector = z.infer<typeof TextMatchSelectorSchema>

export const LabeledMarkSchema = z.strictObject({
  $ref: z.string().regex(/^@m[1-9]\d*$/),
  type: z.string(),
  attrs: z.record(z.string(), z.json()).optional(),
})

export const LabeledNodeSchema = z.strictObject({
  $ref: z.string().regex(/^@n[1-9]\d*$/),
  type: z.string(),
  text: z.string().optional(),
  attrs: z.record(z.string(), z.json()).optional(),
  marks: z.array(LabeledMarkSchema).optional(),
  get content() {
    return z.array(LabeledNodeSchema).optional()
  },
})

export const ReadDocumentResponseSchema = z.strictObject({
  snapshot: z.string().min(1),
  document: LabeledNodeSchema.extend({ $ref: z.literal("@d1") }),
})
export type LabeledNode = z.infer<typeof LabeledNodeSchema>
export type LabeledDocument = z.infer<typeof ReadDocumentResponseSchema>["document"]
export type LabeledMark = z.infer<typeof LabeledMarkSchema>
export type ReadDocumentResponse = z.infer<typeof ReadDocumentResponseSchema>

export const AttributeDefaultSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("none"), value: z.null() }),
  z.strictObject({ kind: z.literal("json"), value: z.json() }),
  z.strictObject({ kind: z.literal("unrepresentable"), value: z.null() }),
])

export const AttributeDescriptorSchema = z.strictObject({
  required: z.boolean(),
  default: AttributeDefaultSchema,
  validation: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("none") }),
    z.strictObject({ kind: z.literal("type"), expression: z.string() }),
    z.strictObject({ kind: z.literal("custom") }),
  ]),
})

export const ReadSchemaOverviewResponseSchema = z.strictObject({
  topNodeType: z.string(),
  resources: z.array(z.enum(["nodes", "marks"])),
})

export const ListNodeTypesResponseSchema = z.strictObject({ nodes: z.array(z.string()) })
export const ListMarkTypesResponseSchema = z.strictObject({ marks: z.array(z.string()) })

export const HandlerDescriptorSchema = z.strictObject({
  description: z.string().optional(),
  inputSchema: z.record(z.string(), z.json()).nullable(),
})
export const OperationDescriptorSchema = HandlerDescriptorSchema.extend({ name: z.string() })
export const ToolOperationsDescriptorSchema = z.strictObject({
  status: z.enum(["unregistered", "registered", "schema_mismatch"]),
  description: z.string().optional(),
  operations: z.array(OperationDescriptorSchema),
})
export const NodeToolDescriptorSchema = ToolOperationsDescriptorSchema.extend({
  create: HandlerDescriptorSchema.nullable(),
})
export const MarkToolDescriptorSchema = ToolOperationsDescriptorSchema.extend({
  apply: HandlerDescriptorSchema.nullable(),
})
export const ReadOperationsResponseSchema = z.strictObject({
  snapshot: z.string().min(1),
  target: z.string().regex(/^(?:@d1|@[nm][1-9]\d*)$/),
  kind: z.enum(["node", "mark"]),
  type: z.string(),
  tool: ToolOperationsDescriptorSchema,
})
export type HandlerDescriptor = z.infer<typeof HandlerDescriptorSchema>
export type OperationDescriptor = z.infer<typeof OperationDescriptorSchema>
export type ToolOperationsDescriptor = z.infer<typeof ToolOperationsDescriptorSchema>
export type NodeToolDescriptor = z.infer<typeof NodeToolDescriptorSchema>
export type MarkToolDescriptor = z.infer<typeof MarkToolDescriptorSchema>
export type ReadOperationsResponse = z.infer<typeof ReadOperationsResponseSchema>

export const ReadNodeTypeResponseSchema = z.strictObject({
  name: z.string(),
  tool: NodeToolDescriptorSchema,
  groups: z.array(z.string()),
  contentExpression: z.string(),
  marksExpression: z.string().optional(),
  allowedMarks: z.array(z.string()),
  attributes: z.record(z.string(), AttributeDescriptorSchema),
  isBlock: z.boolean(),
  isInline: z.boolean(),
  isText: z.boolean(),
  isTextblock: z.boolean(),
  isLeaf: z.boolean(),
  isAtom: z.boolean(),
  selectable: z.boolean(),
  draggable: z.boolean(),
  code: z.boolean(),
  whitespace: z.enum(["normal", "pre"]),
  isolating: z.boolean(),
  definingAsContext: z.boolean(),
  definingForContent: z.boolean(),
  linebreakReplacement: z.boolean(),
})

export const ReadMarkTypeResponseSchema = z.strictObject({
  name: z.string(),
  tool: MarkToolDescriptorSchema,
  groups: z.array(z.string()),
  attributes: z.record(z.string(), AttributeDescriptorSchema),
  excludesExpression: z.string().optional(),
  excludedMarks: z.array(z.string()),
  inclusive: z.boolean(),
  spanning: z.boolean(),
  code: z.boolean(),
})

export type AttributeDefault = z.infer<typeof AttributeDefaultSchema>
export type AttributeDescriptor = z.infer<typeof AttributeDescriptorSchema>
export type ReadSchemaOverviewResponse = z.infer<typeof ReadSchemaOverviewResponseSchema>
export type ListNodeTypesResponse = z.infer<typeof ListNodeTypesResponseSchema>
export type ListMarkTypesResponse = z.infer<typeof ListMarkTypesResponseSchema>
export type ReadNodeTypeResponse = z.infer<typeof ReadNodeTypeResponseSchema>
export type ReadMarkTypeResponse = z.infer<typeof ReadMarkTypeResponseSchema>

export const ToolSummarySchema = z.strictObject({
  name: z.string(),
  description: z.string().optional(),
})
export const ListToolsResponseSchema = z.strictObject({ tools: z.array(ToolSummarySchema) })
export const ReadToolResponseSchema = ToolSummarySchema.extend({
  inputSchema: z.record(z.string(), z.json()).nullable(),
})
export type ListToolsResponse = z.infer<typeof ListToolsResponseSchema>
export type ReadToolResponse = z.infer<typeof ReadToolResponseSchema>

export const ExecuteToolRequestSchema = z.strictObject({
  snapshot: z.string().min(1),
  args: z.json(),
})
export type ExecuteToolRequest = z.infer<typeof ExecuteToolRequestSchema>

export const ExecuteToolsRequestSchema = z.strictObject({
  snapshot: z.string().min(1),
  calls: z.array(z.strictObject({ name: z.string().min(1), args: z.json() })).min(1),
})
export type ExecuteToolsRequest = z.infer<typeof ExecuteToolsRequestSchema>

export const OperationCallSchema = z.strictObject({
  target: z.string().regex(/^(?:@d1|@[nm][1-9]\d*)$/),
  operation: z
    .string()
    .min(1)
    .refine((name) => Boolean(name.trim()), "Operation names must not be empty"),
  args: z.json(),
})
export type OperationCall = z.infer<typeof OperationCallSchema>

export const ExecuteOperationsRequestSchema = z.strictObject({
  snapshot: z.string().min(1),
  calls: z.array(OperationCallSchema).min(1),
})
export type ExecuteOperationsRequest = z.infer<typeof ExecuteOperationsRequestSchema>

export const ExecutionErrorSchema = z.strictObject({
  error: z.string(),
  callIndex: z.number().int().min(0).optional(),
  toolName: z.string().optional(),
  target: z.string().optional(),
  operation: z.string().optional(),
  ref: z.string().optional(),
  reason: z.string().optional(),
})
export type ExecutionError = z.infer<typeof ExecutionErrorSchema>

export const protocolSchemas = {
  CommandEnvelope: CommandEnvelopeSchema,
  NodeSelector: NodeSelectorSchema,
  MarkSelector: MarkSelectorSchema,
  PointSelector: PointSelectorSchema,
  TextMatchSelector: TextMatchSelectorSchema,
  OperationCall: OperationCallSchema,
  ReadDocumentResponse: ReadDocumentResponseSchema,
  ReadSchemaOverviewResponse: ReadSchemaOverviewResponseSchema,
  ListNodeTypesResponse: ListNodeTypesResponseSchema,
  ListMarkTypesResponse: ListMarkTypesResponseSchema,
  ReadNodeTypeResponse: ReadNodeTypeResponseSchema,
  ReadMarkTypeResponse: ReadMarkTypeResponseSchema,
  ReadOperationsResponse: ReadOperationsResponseSchema,
  ListToolsResponse: ListToolsResponseSchema,
  ReadToolResponse: ReadToolResponseSchema,
  ExecuteToolRequest: ExecuteToolRequestSchema,
  ExecuteToolsRequest: ExecuteToolsRequestSchema,
  ExecuteOperationsRequest: ExecuteOperationsRequestSchema,
  ExecutionError: ExecutionErrorSchema,
}
