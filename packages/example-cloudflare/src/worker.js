import { DurableObject } from "cloudflare:workers"
import * as decoding from "lib0/decoding"
import * as encoding from "lib0/encoding"
import { prosemirrorToYXmlFragment } from "y-prosemirror"
import * as sync from "y-protocols/sync"
import * as Y from "yjs"
import { schema, syncPath, syncRoom } from "./schema.ts"

import { createCheckpointService } from "./checkpoints.js"
import { fillRequiredContent, fragmentName, prepareBrowserUpdate } from "./document.js"
import { documentFailure, serveMcp } from "./mcp.js"

const syncMessage = 0

function syncFrame(write) {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, syncMessage)
  write(encoder)
  return encoding.toUint8Array(encoder)
}

export class SharedDocument extends DurableObject {
  document = new Y.Doc()

  constructor(ctx, env) {
    super(ctx, env)
    const sql = ctx.storage.sql
    sql.exec("CREATE TABLE IF NOT EXISTS document (id INTEGER PRIMARY KEY, state BLOB NOT NULL)")
    const [stored] = sql.exec("SELECT state FROM document WHERE id = 1").toArray()
    if (stored) {
      Y.applyUpdate(this.document, new Uint8Array(stored.state))
      if (fillRequiredContent(this.document)) this.persist()
    } else {
      const initial = schema.node("doc", null, [
        schema.node("heading", { level: 2 }, schema.text("One shared document")),
        schema.node("paragraph", null, schema.text("Type here and watch the other tab update.")),
      ])
      prosemirrorToYXmlFragment(initial, this.document.getXmlFragment(fragmentName))
      this.persist()
    }

    this.checkpoints = createCheckpointService(
      ctx.storage,
      this.document,
      (bytes) => this.persist(bytes),
      (update) => Y.applyUpdate(this.document, update),
    )

    this.document.on("update", (update) => {
      const frame = syncFrame((encoder) => sync.writeUpdate(encoder, update))
      for (const peer of this.ctx.getWebSockets(syncPath)) {
        if (peer.readyState === WebSocket.OPEN) peer.send(frame)
      }
    })
  }

  documentRequest(action, input) {
    if (!Object.hasOwn(this.checkpoints, action)) throw new Error("Unknown document request")
    try {
      return { ok: true, value: this.checkpoints[action](input) }
    } catch (error) {
      return documentFailure(error)
    }
  }

  persist(bytes = Y.encodeStateAsUpdate(this.document)) {
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO document (id, state) VALUES (1, ?)",
      bytes.buffer,
    )
  }

  fetch(request) {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("WebSocket upgrade required", { status: 426 })
    }
    const [client, server] = Object.values(new WebSocketPair())
    this.ctx.acceptWebSocket(server, [syncPath])
    server.send(syncFrame((encoder) => sync.writeSyncStep1(encoder, this.document)))
    return new Response(null, { status: 101, webSocket: client })
  }

  webSocketMessage(socket, message) {
    if (!this.ctx.getTags(socket).includes(syncPath)) {
      socket.close(1008, "Reload the editor for the current schema")
      return
    }
    if (!(message instanceof ArrayBuffer)) return
    let decoder
    let kind
    try {
      decoder = decoding.createDecoder(new Uint8Array(message))
      if (decoding.readVarUint(decoder) !== syncMessage) return
      kind = decoding.readVarUint(decoder)
      if (kind === sync.messageYjsSyncStep1) {
        const vector = decoding.readVarUint8Array(decoder)
        socket.send(syncFrame((encoder) => sync.writeSyncStep2(encoder, this.document, vector)))
        return
      }
      if (kind !== sync.messageYjsSyncStep2 && kind !== sync.messageYjsUpdate) return
      decoder = decoding.readVarUint8Array(decoder)
    } catch {
      socket.close(1003, "Invalid sync message")
      return
    }
    let prepared
    try {
      prepared = prepareBrowserUpdate(this.document, decoder)
    } catch {
      socket.close(1003, "Invalid document update")
      return
    }
    this.persist(prepared.state)
    // Send any schema repair to the originating client as well.
    Y.applyUpdate(this.document, prepared.update)
  }
}

export default {
  fetch(request, env, ctx) {
    const path = new URL(request.url).pathname
    const stub = env.DOCUMENT.getByName(syncRoom)
    if (path === "/mcp") return serveMcp(request, env, ctx, stub)
    if (path === `${syncPath}/${syncRoom}`) return stub.fetch(request)
    return new Response("Not found", { status: 404 })
  },
}
