import { createServer } from "node:http"
import type { Server } from "node:http"
import {
  ExecuteToolRequestSchema,
  ExecuteToolsRequestSchema,
  ExecuteOperationsRequestSchema,
} from "@pmrest/core/protocol"
import type {
  ExecuteToolRequest,
  ExecuteToolsRequest,
  ExecuteOperationsRequest,
  ExecutionError,
} from "@pmrest/core/protocol"
import type { Core } from "@pmrest/core"
import {
  ToolError,
  ToolInputError,
  ToolBatchError,
  OperationBatchError,
  ToolReferenceError,
  UnknownSchemaTypeError,
} from "@pmrest/core"

function isExecutionRequest(value: unknown): value is ExecuteToolRequest {
  try {
    return ExecuteToolRequestSchema.safeParse(value).success
  } catch {
    // Recursive validation can throw on deeply nested JSON.
    return false
  }
}

function isBatchRequest(value: unknown): value is ExecuteToolsRequest {
  try {
    return ExecuteToolsRequestSchema.safeParse(value).success
  } catch {
    return false
  }
}

function isOperationBatchRequest(value: unknown): value is ExecuteOperationsRequest {
  try {
    return ExecuteOperationsRequestSchema.safeParse(value).success
  } catch {
    return false
  }
}

function executionFailure(error: unknown): { status: number; body: ExecutionError } {
  const batch =
    error instanceof ToolBatchError || error instanceof OperationBatchError ? error : undefined
  const cause = batch ? batch.cause : error
  let status = 500
  let code = "tool_execution_failed"
  if (cause instanceof ToolInputError) {
    status = 400
    code = "invalid_arguments"
  } else if (cause instanceof ToolError) {
    code = cause.code
    if (code === "snapshot_required" || code === "invalid_request") status = 400
    else if (code === "unknown_tool") status = 404
    else if (code === "dispatch_not_configured") status = 503
    else if (code === "stale_snapshot" || code === "snapshot_unavailable") status = 409
    else if (code !== "invalid_transaction") status = 422
    else code = "tool_execution_failed"
  }
  return {
    status,
    body: {
      error: code,
      ...(batch ? { callIndex: batch.index } : {}),
      ...(batch instanceof ToolBatchError ? { toolName: batch.toolName } : {}),
      ...(batch instanceof OperationBatchError
        ? { target: batch.target, operation: batch.operation }
        : {}),
      ...(cause instanceof ToolReferenceError ? { ref: cause.ref, reason: cause.reason } : {}),
    },
  }
}

export interface ServerOptions {
  core: Core
  host?: string
  port?: number
  basePath?: string
}

export async function startServer({
  core,
  host = "localhost",
  port = 3000,
  basePath = "/pmrest",
}: ServerOptions): Promise<Server> {
  if (
    !basePath.startsWith("/") ||
    /[?#]/.test(basePath) ||
    basePath.split("/").some((part) => part === "." || part === "..")
  ) {
    throw new Error(
      "basePath must be an absolute URL path without a query, fragment, or dot segments",
    )
  }
  const prefix = basePath.replace(/\/+$/, "")
  const routes: Record<string, () => unknown> = {
    [`${prefix}/document`]: () => core.read(),
    [`${prefix}/schema`]: () => core.readSchemaOverview(),
    [`${prefix}/schema/nodes`]: () => core.listNodeTypes(),
    [`${prefix}/schema/marks`]: () => core.listMarkTypes(),
    [`${prefix}/tools`]: () => core.listTools(),
  }
  const server = createServer(async (request, response) => {
    response.setHeader("Content-Type", "application/json; charset=utf-8")
    response.setHeader("Cache-Control", "no-store")
    const path = request.url?.split("?", 1)[0]
    let read = path && Object.hasOwn(routes, path) ? routes[path] : undefined
    let invalidTypeName = false
    let operationRead = false
    let executionName: string | undefined
    const toolPath = path === `${prefix}/tools` || path?.startsWith(`${prefix}/tools/`)
    const toolName = path?.startsWith(`${prefix}/tools/`)
      ? path.slice(`${prefix}/tools/`.length)
      : ""
    if (toolName && !toolName.includes("/")) {
      let name = ""
      try {
        name = decodeURIComponent(toolName)
      } catch {
        invalidTypeName = true
      }
      read = () => core.readTool(name)
      executionName = name
    }
    const detail = path?.startsWith(`${prefix}/schema/`)
      ? path.slice(`${prefix}/schema/`.length).split("/")
      : []
    if (detail.length === 2 && detail[1] && (detail[0] === "nodes" || detail[0] === "marks")) {
      let name = ""
      try {
        name = decodeURIComponent(detail[1])
      } catch {
        invalidTypeName = true
      }
      read = () => (detail[0] === "nodes" ? core.readNodeType(name) : core.readMarkType(name))
    }
    const targetPath = path?.startsWith(`${prefix}/operations/`)
      ? path.slice(`${prefix}/operations/`.length)
      : ""
    if (targetPath && !targetPath.includes("/")) {
      operationRead = true
      let target = ""
      try {
        target = decodeURIComponent(targetPath)
      } catch {
        invalidTypeName = true
      }
      read = () => {
        const snapshots = new URL(request.url!, "http://localhost").searchParams.getAll("snapshot")
        if (snapshots.length > 1) throw new ToolError("invalid_request", "Supply one snapshot")
        return core.readOperations(target, { snapshot: snapshots[0] ?? "" })
      }
    }
    const batchPath = path === `${prefix}/execute`
    if (!read && !batchPath) {
      response.writeHead(404).end(JSON.stringify({ error: "not_found" }))
      return
    }
    const executing = (batchPath || executionName !== undefined) && request.method === "POST"
    if ((batchPath || request.method !== "GET") && !executing) {
      response.setHeader(
        "Allow",
        batchPath ? "POST" : executionName === undefined ? "GET" : "GET, POST",
      )
      response.writeHead(405).end(JSON.stringify({ error: "method_not_allowed" }))
      return
    }
    if (invalidTypeName) {
      request.resume()
      response.writeHead(400).end(
        JSON.stringify({
          error: operationRead
            ? "invalid_reference"
            : toolPath
              ? "invalid_tool_name"
              : "invalid_type_name",
        }),
      )
      return
    }
    if (executing) {
      if (
        request.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase() !==
        "application/json"
      ) {
        request.resume()
        response.writeHead(415).end(JSON.stringify({ error: "unsupported_media_type" }))
        return
      }
      let input: unknown
      try {
        const chunks: Buffer[] = []
        let size = 0
        for await (const chunk of request.iterator({ destroyOnReturn: false })) {
          size += chunk.length
          if (size > 1024 * 1024) {
            request.resume()
            response.writeHead(413).end(JSON.stringify({ error: "request_too_large" }))
            return
          }
          chunks.push(chunk)
        }
        input = JSON.parse(
          new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks)),
        )
      } catch {
        response.writeHead(400).end(JSON.stringify({ error: "invalid_json" }))
        return
      }
      let execute: () => void
      if (batchPath) {
        // Each envelope uses exactly one call shape; malformed receiver calls never fall back.
        if (isOperationBatchRequest(input)) {
          const batch = input
          execute = () => core.dispatchOperations(batch.calls, { snapshot: batch.snapshot })
        } else if (isBatchRequest(input)) {
          const batch = input
          execute = () => core.dispatchTools(batch.calls, { snapshot: batch.snapshot })
        } else {
          response.writeHead(400).end(JSON.stringify({ error: "invalid_request" }))
          return
        }
      } else {
        if (!isExecutionRequest(input)) {
          response.writeHead(400).end(JSON.stringify({ error: "invalid_request" }))
          return
        }
        const single = input
        execute = () =>
          core.dispatchTool(executionName!, single.args, { snapshot: single.snapshot })
      }
      try {
        execute()
      } catch (error) {
        const failure = executionFailure(error)
        response.writeHead(failure.status).end(JSON.stringify(failure.body))
        return
      }
      try {
        const body = JSON.stringify(core.read())
        response.writeHead(200).end(body)
      } catch {
        response.writeHead(500).end(JSON.stringify({ error: "tool_execution_failed" }))
      }
      return
    }
    try {
      const body = JSON.stringify(read!())
      response.writeHead(200).end(body)
    } catch (error) {
      if (operationRead) {
        const failure = executionFailure(error)
        response
          .writeHead(failure.status)
          .end(
            JSON.stringify(
              failure.status === 500 ? { error: "operation_read_failed" } : failure.body,
            ),
          )
      } else if (toolPath && error instanceof ToolError && error.code === "unknown_tool") {
        response.writeHead(404).end(JSON.stringify({ error: "unknown_tool" }))
      } else if (path !== `${prefix}/document` && error instanceof UnknownSchemaTypeError) {
        response.writeHead(404).end(JSON.stringify({ error: `unknown_${error.kind}_type` }))
      } else {
        response.writeHead(500).end(
          JSON.stringify({
            error: toolPath
              ? "tool_read_failed"
              : path === `${prefix}/document`
                ? "document_read_failed"
                : "schema_read_failed",
          }),
        )
      }
    }
  })
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(port, host, () => {
      server.off("error", reject)
      resolve()
    })
  })
  return server
}
