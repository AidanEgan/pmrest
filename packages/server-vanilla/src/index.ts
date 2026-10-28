import { createServer } from "node:http"
import type { Server } from "node:http"
import type { Core } from "@prosemirror-rest/core"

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
  const route = `${basePath.replace(/\/+$/, "")}/document`
  const server = createServer((request, response) => {
    response.setHeader("Content-Type", "application/json; charset=utf-8")
    response.setHeader("Cache-Control", "no-store")
    const path = request.url?.split("?", 1)[0]
    if (path !== route) {
      response.writeHead(404).end(JSON.stringify({ error: "not_found" }))
      return
    }
    if (request.method !== "GET") {
      response.setHeader("Allow", "GET")
      response.writeHead(405).end(JSON.stringify({ error: "method_not_allowed" }))
      return
    }
    try {
      const body = JSON.stringify(core.read())
      response.writeHead(200).end(body)
    } catch {
      response.writeHead(500).end(JSON.stringify({ error: "document_read_failed" }))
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
