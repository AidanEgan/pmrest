import type { Server } from "node:http"
import { EditorState } from "prosemirror-state"
import type { Node } from "prosemirror-model"
import { createCore } from "@prosemirror-rest/core"
import { startServer } from "@prosemirror-rest/server-vanilla"
import { runProcess } from "./process.js"

export function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve())
    // Teardown must also finish when a failed client left an active request.
    server.closeAllConnections()
  })
}

export async function startHarness({
  document, binary, basePath = "/pmrest",
}: { document: Node; binary: string; basePath?: string }) {
  document.check()
  const state = EditorState.create({ doc: document })
  const core = createCore({ getState: () => state })
  const server = await startServer({ core, host: "127.0.0.1", port: 0, basePath })
  const address = server.address()
  if (!address || typeof address === "string") {
    await closeServer(server)
    throw new Error("Harness server did not bind to a TCP port")
  }
  let closing: Promise<void> | undefined
  return {
    url: `http://127.0.0.1:${address.port}${basePath.replace(/\/+$/, "")}/document`,
    cli(args: string[]) {
      const [command, ...rest] = args
      if (!command) throw new Error("Supply a CLI command")
      return runProcess(binary, [
        command, "--host", "127.0.0.1", "--port", String(address.port),
        "--base-path", basePath, ...rest,
      ])
    },
    close() {
      return closing ??= closeServer(server)
    },
  }
}

export type Harness = Awaited<ReturnType<typeof startHarness>>
