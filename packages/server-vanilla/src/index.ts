import { createServer } from "node:http"
import type { Server } from "node:http"
import { ExecuteToolRequestSchema } from "@pmrest/core/protocol"
import type { ExecuteToolRequest } from "@pmrest/core/protocol"
import type { Core } from "@pmrest/core"
import { ToolError, ToolInputError, UnknownSchemaTypeError } from "@pmrest/core"

function isExecutionRequest(value: unknown): value is ExecuteToolRequest {
  return ExecuteToolRequestSchema.safeParse(value).success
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
    if (!read) {
      response.writeHead(404).end(JSON.stringify({ error: "not_found" }))
      return
    }
    const executing = executionName !== undefined && request.method === "POST"
    if (request.method !== "GET" && !executing) {
      response.setHeader("Allow", executionName === undefined ? "GET" : "GET, POST")
      response.writeHead(405).end(JSON.stringify({ error: "method_not_allowed" }))
      return
    }
    if (invalidTypeName) {
      request.resume()
      response
        .writeHead(400)
        .end(JSON.stringify({ error: toolPath ? "invalid_tool_name" : "invalid_type_name" }))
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
      let args: unknown
      let snapshot: string
      try {
        if (!isExecutionRequest(input)) throw new Error("Invalid execution request")
        // Zod's clone strips reserved keys; pass the validated original JSON.
        args = input.args
        snapshot = input.snapshot
      } catch {
        response.writeHead(400).end(JSON.stringify({ error: "invalid_request" }))
        return
      }
      try {
        core.dispatchTool(executionName!, args, { snapshot })
      } catch (error) {
        if (error instanceof ToolInputError) {
          response.writeHead(400).end(JSON.stringify({ error: "invalid_arguments" }))
        } else if (error instanceof ToolError && error.code === "unknown_tool") {
          response.writeHead(404).end(JSON.stringify({ error: "unknown_tool" }))
        } else if (error instanceof ToolError && error.code === "dispatch_not_configured") {
          response.writeHead(503).end(JSON.stringify({ error: "dispatch_not_configured" }))
        } else if (
          error instanceof ToolError &&
          (error.code === "stale_snapshot" || error.code === "snapshot_unavailable")
        ) {
          response.writeHead(409).end(JSON.stringify({ error: error.code }))
        } else if (error instanceof ToolError && error.code !== "invalid_transaction") {
          response.writeHead(422).end(JSON.stringify({ error: error.code }))
        } else {
          response.writeHead(500).end(JSON.stringify({ error: "tool_execution_failed" }))
        }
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
      const body = JSON.stringify(read())
      response.writeHead(200).end(body)
    } catch (error) {
      if (toolPath && error instanceof ToolError && error.code === "unknown_tool") {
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
