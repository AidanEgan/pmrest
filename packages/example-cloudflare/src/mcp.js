import { McpServer } from "@modelcontextprotocol/server"
import {
  OperationBatchError,
  ToolError,
  ToolReferenceError,
  UnknownSchemaTypeError,
} from "@pmrest/core"
import { createPmrestMcpTools } from "@pmrest/server-mcp"
import { createMcpHandler } from "agents/mcp/server"

export function serveMcp(request, env, ctx, stub) {
  async function invoke(action, input) {
    const result = await stub.documentRequest(action, input)
    if (result.ok) return result.value
    const { code, ref, reason, batch } = result
    const cause =
      ref === undefined ? new ToolError(code, code) : new ToolReferenceError(ref, reason, code)
    if (batch) throw new OperationBatchError(batch.index, batch.target, batch.operation, cause)
    throw cause
  }

  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: "pmrest-cloudflare-demo", version: "0.0.0" })
    const document = {
      read: (input) => invoke("read", input),
      readSchema: (input) => invoke("readSchema", input),
      readOperations: (input) => invoke("readOperations", input),
      execute: (input) => invoke("execute", input),
    }
    for (const tool of createPmrestMcpTools({ document })) {
      server.registerTool(tool.name, tool.config, async (input) => {
        const result = await tool.handler(input)
        const code = result.structuredContent?.error
        if (
          result.isError &&
          (code === "snapshot_expired" ||
            code === "snapshot_required" ||
            code === "target_deleted" ||
            code === "merge_conflict")
        ) {
          result.content.push({ type: "text", text: "Reread the live document before editing." })
        }
        return result
      })
    }
    return server
  })
  return handler(request, env, ctx)
}

export function documentFailure(error) {
  const batch = error instanceof OperationBatchError ? error : undefined
  const cause = batch ? batch.cause : error
  if (cause instanceof UnknownSchemaTypeError)
    return { ok: false, code: `unknown_${cause.kind}_type` }
  if (!(cause instanceof ToolError)) throw error
  return {
    ok: false,
    code: cause.code,
    ...(cause instanceof ToolReferenceError && { ref: cause.ref, reason: cause.reason }),
    ...(batch && {
      batch: { index: batch.index, target: batch.target, operation: batch.operation },
    }),
  }
}
