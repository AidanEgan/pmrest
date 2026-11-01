import type { Server } from "node:http"
import { EditorState } from "prosemirror-state"
import type { Plugin } from "prosemirror-state"
import type { Node } from "prosemirror-model"
import { createCore } from "@pmrest/core"
import type { ToolDefinition, NodeToolDefinition, MarkToolDefinition } from "@pmrest/core"
import { startServer } from "@pmrest/server-vanilla"
import { runProcess } from "./process.js"

export function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()))
    // Teardown must also finish when a failed client left an active request.
    server.closeAllConnections()
  })
}

export async function startHarness({
  document,
  binary,
  basePath = "/pmrest",
  tools = [],
  nodeTools = [],
  markTools = [],
  plugins = [],
}: {
  document: Node
  binary: string
  basePath?: string
  tools?: readonly ToolDefinition[]
  nodeTools?: readonly NodeToolDefinition[]
  markTools?: readonly MarkToolDefinition[]
  plugins?: readonly Plugin[]
}) {
  document.check()
  let state = EditorState.create({ doc: document, plugins })
  const core = createCore({
    getState: () => state,
    tools,
    nodeTools,
    markTools,
    dispatchTransaction: (transaction) => {
      state = state.apply(transaction)
    },
  })
  const server = await startServer({ core, host: "127.0.0.1", port: 0, basePath })
  const address = server.address()
  if (!address || typeof address === "string") {
    await closeServer(server)
    throw new Error("Harness server did not bind to a TCP port")
  }
  let closing: Promise<void> | undefined
  return {
    url: `http://127.0.0.1:${address.port}${basePath.replace(/\/+$/, "")}/document`,
    cli(args: string[], input?: string) {
      const [command, ...rest] = args
      if (!command) throw new Error("Supply a CLI command")
      return runProcess(
        binary,
        [
          command,
          "--host",
          "127.0.0.1",
          "--port",
          String(address.port),
          "--base-path",
          basePath,
          ...rest,
        ],
        15_000,
        input,
      )
    },
    close() {
      closing ??= closeServer(server)
      return closing
    },
  }
}

export type Harness = Awaited<ReturnType<typeof startHarness>>
