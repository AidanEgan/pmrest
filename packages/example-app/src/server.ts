import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import type { IncomingMessage, ServerResponse } from "node:http"
import { createCore } from "@pmrest/core"
import { startServer } from "@pmrest/server-vanilla"
import { createBoldTool, createItalicTool } from "@pmrest/tools-basic/marks"
import {
  createBlockquoteTool,
  createDocumentTool,
  createHeadingTool,
  createParagraphTool,
  createTextTool,
} from "@pmrest/tools-basic/nodes"
import { EditorState, type Transaction } from "prosemirror-state"
import { Step } from "prosemirror-transform"
import { createDocument, schema } from "./document.js"

const webRoot = new URL("./web/", import.meta.url)
const syncPath = "/editor/sync"
const cliID = "pmrest"

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > 1024 * 1024) {
      request.resume()
      throw new RangeError("Request is too large")
    }
    chunks.push(chunk)
  }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)))
}

function json(response: ServerResponse, status: number, body: object) {
  response.writeHead(status).end(JSON.stringify(body))
}

export function startExampleApp(port = 3000) {
  const session = randomUUID()
  let state = EditorState.create({ doc: createDocument() })
  // shortcut: Keep the step log for this process, cap it if the demo becomes a long-lived service.
  const changes: { clientID: string; step: unknown }[] = []

  function dispatchTransaction(transaction: Transaction, clientID = cliID) {
    const entries = transaction.steps.map((step) => ({ clientID, step: step.toJSON() }))
    state = state.apply(transaction)
    for (const entry of entries) changes.push(entry)
  }

  const core = createCore({
    getState: () => state,
    dispatchTransaction,
    nodeTools: [
      createDocumentTool(),
      createParagraphTool(),
      createTextTool(),
      createHeadingTool(),
      createBlockquoteTool(),
    ],
    markTools: [createBoldTool("strong"), createItalicTool("em")],
  })

  async function sync(request: IncomingMessage, response: ServerResponse, query: URLSearchParams) {
    if (request.method === "GET" && query.size === 0) {
      return json(response, 200, { session, version: changes.length, document: state.doc.toJSON() })
    }
    if (request.method !== "GET" && request.method !== "POST") {
      response.setHeader("Allow", "GET, POST")
      return json(response, 405, { error: "method_not_allowed" })
    }
    if (query.get("session") !== session) {
      request.resume()
      return json(response, 410, { error: "session_expired" })
    }
    const rawVersion = query.get("version")
    const version = Number(rawVersion)
    if (!rawVersion || !/^\d+$/.test(rawVersion) || version > changes.length) {
      request.resume()
      return json(response, 400, { error: "invalid_version" })
    }
    if (request.method === "GET") return json(response, 200, { changes: changes.slice(version) })

    if (request.headers["content-type"]?.split(";", 1)[0]?.trim() !== "application/json") {
      request.resume()
      return json(response, 415, { error: "unsupported_media_type" })
    }
    let input: unknown
    try {
      input = await readJson(request)
    } catch (error) {
      const oversized = error instanceof RangeError
      return json(response, oversized ? 413 : 400, {
        error: oversized ? "request_too_large" : "invalid_json",
      })
    }
    // CLI or browser edits can arrive while the request body is being read.
    if (version !== changes.length) return json(response, 409, { changes: changes.slice(version) })
    if (
      !input ||
      typeof input !== "object" ||
      !("clientID" in input) ||
      typeof input.clientID !== "string" ||
      !input.clientID ||
      input.clientID.length > 64 ||
      input.clientID === cliID ||
      !("steps" in input) ||
      !Array.isArray(input.steps) ||
      !input.steps.length
    ) {
      return json(response, 400, { error: "invalid_steps" })
    }
    try {
      const transaction = state.tr
      for (const step of input.steps) transaction.step(Step.fromJSON(schema, step))
      transaction.doc.check()
      dispatchTransaction(transaction, input.clientID)
    } catch {
      return json(response, 400, { error: "invalid_steps" })
    }
    return json(response, 200, { changes: changes.slice(version) })
  }

  return startServer({
    core,
    port,
    async fallback(request, response) {
      const [path, query] = request.url?.split("?", 2) ?? []
      if (path === syncPath) return sync(request, response, new URLSearchParams(query))

      const asset = path?.match(/^\/assets\/([\w-]+\.(?:css|js))$/)?.[1]
      if (path !== "/" && !asset) return json(response, 404, { error: "not_found" })
      if (request.method !== "GET") {
        response.setHeader("Allow", "GET")
        return json(response, 405, { error: "method_not_allowed" })
      }
      try {
        const file = await readFile(new URL(asset ? `assets/${asset}` : "index.html", webRoot))
        const contentType = asset
          ? asset.endsWith(".css")
            ? "text/css"
            : "text/javascript"
          : "text/html"
        response.setHeader("Content-Type", `${contentType}; charset=utf-8`)
        response.end(file)
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT" && asset) {
          return json(response, 404, { error: "not_found" })
        }
        throw error
      }
    },
  })
}
