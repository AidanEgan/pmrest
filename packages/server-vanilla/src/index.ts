import { createServer } from "node:http"
import type { IncomingMessage, Server, ServerResponse } from "node:http"
import { ExecuteOperationsRequestSchema } from "@pmrest/core/protocol"
import type { ExecuteOperationsRequest, ExecutionError } from "@pmrest/core/protocol"
import type { Core } from "@pmrest/core"
import {
  ToolError,
  ToolInputError,
  OperationBatchError,
  ToolReferenceError,
  UnknownSchemaTypeError,
} from "@pmrest/core"

function isOperationBatchRequest(value: unknown): value is ExecuteOperationsRequest {
  try {
    return ExecuteOperationsRequestSchema.safeParse(value).success
  } catch {
    return false
  }
}

function queryParameter(query: URLSearchParams, name: string): string | undefined {
  const values = query.getAll(name)
  if (values.length > 1) throw new ToolError("invalid_request", `Supply one ${name}`)
  return values[0]
}

function executionFailure(error: unknown): { status: number; body: ExecutionError } {
  const batch = error instanceof OperationBatchError ? error : undefined
  const cause = batch ? batch.cause : error
  let status = 500
  let code = "tool_execution_failed"
  if (cause instanceof ToolInputError) {
    status = 400
    code = "invalid_arguments"
  } else if (cause instanceof ToolError) {
    code = cause.code
    if (code === "invalid_request") status = 400
    else if (code === "dispatch_not_configured") status = 503
    else if (code === "stale_snapshot") status = 409
    else if (code !== "invalid_transaction") status = 422
    else code = "tool_execution_failed"
  }
  return {
    status,
    body: {
      error: code,
      ...(cause instanceof ToolError &&
      code === "stale_snapshot" &&
      cause.cause &&
      typeof cause.cause === "object" &&
      "snapshot" in cause.cause &&
      typeof cause.cause.snapshot === "string"
        ? { snapshot: cause.cause.snapshot }
        : {}),
      ...(batch ? { callIndex: batch.index } : {}),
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
  fallback?: (request: IncomingMessage, response: ServerResponse) => void | Promise<void>
}

export async function startServer({
  core,
  host = "localhost",
  port = 3000,
  basePath = "/pmrest",
  fallback,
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
    [`${prefix}/schema`]: () => core.readSchemaOverview(),
    [`${prefix}/schema/nodes`]: () => core.listNodeTypes(),
    [`${prefix}/schema/marks`]: () => core.listMarkTypes(),
    [`${prefix}/operations`]: () => core.readOperations(),
  }
  const server = createServer(async (request, response) => {
    response.setHeader("Content-Type", "application/json; charset=utf-8")
    response.setHeader("Cache-Control", "no-store")
    const path = request.url?.split("?", 1)[0]
    const prettyRead = path === `${prefix}/document/pretty`
    const documentRead = prettyRead || path === `${prefix}/document`
    let read = path && Object.hasOwn(routes, path) ? routes[path] : undefined
    let invalidTypeName = false
    let operationRead = false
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
    if ((targetPath && !targetPath.includes("/")) || path === `${prefix}/operations`) {
      operationRead = true
      let target = "@d1"
      try {
        if (targetPath) target = decodeURIComponent(targetPath)
      } catch {
        invalidTypeName = true
      }
      read = () => {
        const query = new URL(request.url!, "http://localhost").searchParams
        return core.readOperations(target, { snapshot: queryParameter(query, "snapshot") })
      }
    }
    const batchPath = path === `${prefix}/execute`
    if (!read && !batchPath && !documentRead) {
      if (fallback) {
        try {
          await fallback(request, response)
        } catch {
          if (response.headersSent) response.destroy()
          else {
            response.setHeader("Content-Type", "application/json; charset=utf-8")
            response.writeHead(500).end(JSON.stringify({ error: "request_failed" }))
          }
        }
        return
      }
      response.writeHead(404).end(JSON.stringify({ error: "not_found" }))
      return
    }
    const executing = batchPath && request.method === "POST"
    if ((batchPath || request.method !== "GET") && !executing) {
      response.setHeader("Allow", batchPath ? "POST" : "GET")
      response.writeHead(405).end(JSON.stringify({ error: "method_not_allowed" }))
      return
    }
    if (invalidTypeName) {
      request.resume()
      response.writeHead(400).end(
        JSON.stringify({
          error: operationRead ? "invalid_reference" : "invalid_type_name",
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
      if (!isOperationBatchRequest(input)) {
        response.writeHead(400).end(JSON.stringify({ error: "invalid_request" }))
        return
      }
      const execute = () => core.dispatchOperations(input.calls, { snapshot: input.snapshot })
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
    const query = documentRead
      ? new URLSearchParams(request.url!.slice(path!.length + 1))
      : undefined
    const filteredRead = query?.has("slice") || query?.has("depth")
    try {
      let body: string
      if (query) {
        const ref = queryParameter(query, "slice")
        const rawDepth = queryParameter(query, "depth")
        if (rawDepth !== undefined && !/^\d+$/.test(rawDepth))
          throw new ToolError("invalid_request", "Depth must be a nonnegative safe integer")
        const depth = rawDepth === undefined ? undefined : Number(rawDepth)
        if (ref === undefined) {
          body = prettyRead ? core.readPretty({ depth }) : JSON.stringify(core.read({ depth }))
        } else {
          const options = { snapshot: queryParameter(query, "snapshot"), depth }
          body = prettyRead
            ? core.readPrettySlice(ref, options)
            : JSON.stringify(core.readSlice(ref, options))
        }
        if (depth !== undefined) response.setHeader("PMRest-Depth", String(depth))
      } else {
        body = JSON.stringify(read!())
      }
      if (prettyRead) response.setHeader("Content-Type", "text/plain; charset=utf-8")
      response.writeHead(200).end(body)
    } catch (error) {
      if (filteredRead && error instanceof ToolError) {
        const failure = executionFailure(error)
        const status =
          error.code === "unknown_reference"
            ? 404
            : error.code === "invalid_reference"
              ? 400
              : failure.status
        if (status === 400 || status === 404 || status === 409) {
          response.writeHead(status).end(JSON.stringify(failure.body))
          return
        }
      }
      if (operationRead) {
        const failure = executionFailure(error)
        response
          .writeHead(failure.status)
          .end(
            JSON.stringify(
              failure.status === 500 ? { error: "operation_read_failed" } : failure.body,
            ),
          )
      } else if (!documentRead && error instanceof UnknownSchemaTypeError) {
        response.writeHead(404).end(JSON.stringify({ error: `unknown_${error.kind}_type` }))
      } else {
        response.writeHead(500).end(
          JSON.stringify({
            error: documentRead ? "document_read_failed" : "schema_read_failed",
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
