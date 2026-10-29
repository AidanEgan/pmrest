import { createServer } from "node:http"
import type { Server } from "node:http"
import type { Core } from "@prosemirror-rest/core"
import { UnknownSchemaTypeError } from "@prosemirror-rest/core"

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
  if (!basePath.startsWith("/") || /[?#]/.test(basePath) ||
      basePath.split("/").some((part) => part === "." || part === "..")) {
    throw new Error("basePath must be an absolute URL path without a query, fragment, or dot segments")
  }
  const prefix = basePath.replace(/\/+$/, "")
  const routes: Record<string, () => unknown> = {
    [`${prefix}/document`]: () => core.read(),
    [`${prefix}/schema`]: () => core.readSchemaOverview(),
    [`${prefix}/schema/nodes`]: () => core.listNodeTypes(),
    [`${prefix}/schema/marks`]: () => core.listMarkTypes(),
  }
  const server = createServer((request, response) => {
    response.setHeader("Content-Type", "application/json; charset=utf-8")
    response.setHeader("Cache-Control", "no-store")
    const path = request.url?.split("?", 1)[0]
    let read = path && Object.hasOwn(routes, path) ? routes[path] : undefined
    let invalidTypeName = false
    const detail = path?.startsWith(`${prefix}/schema/`)
      ? path.slice(`${prefix}/schema/`.length).split("/") : []
    if (detail.length === 2 && detail[1] && (detail[0] === "nodes" || detail[0] === "marks")) {
      let name = ""
      try { name = decodeURIComponent(detail[1]) } catch { invalidTypeName = true }
      read = () => detail[0] === "nodes" ? core.readNodeType(name) : core.readMarkType(name)
    }
    if (!read) {
      response.writeHead(404).end(JSON.stringify({ error: "not_found" }))
      return
    }
    if (request.method !== "GET") {
      response.setHeader("Allow", "GET")
      response.writeHead(405).end(JSON.stringify({ error: "method_not_allowed" }))
      return
    }
    if (invalidTypeName) {
      response.writeHead(400).end(JSON.stringify({ error: "invalid_type_name" }))
      return
    }
    try {
      const body = JSON.stringify(read())
      response.writeHead(200).end(body)
    } catch (error) {
      if (path !== `${prefix}/document` && error instanceof UnknownSchemaTypeError) {
        response.writeHead(404).end(JSON.stringify({ error: `unknown_${error.kind}_type` }))
      } else {
        response.writeHead(500).end(JSON.stringify({
          error: path === `${prefix}/document` ? "document_read_failed" : "schema_read_failed",
        }))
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
