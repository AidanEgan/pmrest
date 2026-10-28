import * as z from "zod"

// Provisional wire envelope; concrete command arguments belong to their handlers.
export const CommandEnvelopeSchema = z.strictObject({
  name: z.string().min(1),
  target: z.string().min(1).optional(),
  args: z.record(z.string(), z.json()),
})

export type CommandEnvelope = z.infer<typeof CommandEnvelopeSchema>

export const ReadDocumentResponseSchema = z.object({
  type: z.string(),
}).catchall(z.json())

export type ReadDocumentResponse = z.infer<typeof ReadDocumentResponseSchema>

export const protocolSchemas = {
  CommandEnvelope: CommandEnvelopeSchema,
  ReadDocumentResponse: ReadDocumentResponseSchema,
}
