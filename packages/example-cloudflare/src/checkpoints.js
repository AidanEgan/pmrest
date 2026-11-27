import { createCore, defineNodeTool, ToolError, ToolReferenceError } from "@pmrest/core"
import { documentServiceFromCore } from "@pmrest/server-mcp"
import {
  createBulletListTool,
  createListItemTool,
  createOrderedListTool,
  createWrapInListOperation,
} from "@pmrest/tools-basic/lists"
import { createBoldTool, createItalicTool } from "@pmrest/tools-basic/marks"
import {
  createBlockquoteTool,
  createDocumentTool,
  createHeadingTool,
  createParagraphTool,
  createTextTool,
} from "@pmrest/tools-basic/nodes"
import { EditorState } from "prosemirror-state"
import { updateYFragment } from "y-prosemirror"
import * as Y from "yjs"
import { openReplica, projectDocument } from "./document.js"
const maxCheckpoints = 20

const nodeTools = [
  defineNodeTool({
    type: "doc",
    extends: createDocumentTool(),
    operations: { wrapInList: createWrapInListOperation() },
  }),
  createParagraphTool(),
  createHeadingTool(),
  createBlockquoteTool(),
  createTextTool(),
  createBulletListTool(),
  createOrderedListTool(),
  createListItemTool(),
]
const markTools = [createBoldTool("strong"), createItalicTool("em")]

function project(replica) {
  const { doc, meta, fragment } = projectDocument(replica)
  const state = EditorState.create({ doc })
  const core = createCore({ getState: () => state, nodeTools, markTools })
  return { core, doc, fragment, meta }
}

function withSnapshot(result, snapshot) {
  if (typeof result !== "string") return { ...result, snapshot }
  const newline = result.indexOf("\n")
  return `snapshot ${JSON.stringify(snapshot)}${newline < 0 ? "" : result.slice(newline)}`
}

export function createCheckpointService(storage, live, saveLive, publish) {
  const sql = storage.sql
  sql.exec(
    "CREATE TABLE IF NOT EXISTS checkpoints (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, state BLOB NOT NULL)",
  )

  function readCheckpoint(id) {
    const [row] = sql.exec("SELECT state FROM checkpoints WHERE id = ?", id).toArray()
    if (!row) throw new ToolError("snapshot_expired", "Reread the document and resolve the target")
    return new Uint8Array(row.state)
  }

  function saveCheckpoint(id, bytes) {
    sql.exec(
      "INSERT INTO checkpoints (id, created_at, state) VALUES (?, ?, ?)",
      id,
      Date.now(),
      bytes.buffer,
    )
    sql.exec(
      "DELETE FROM checkpoints WHERE rowid IN (SELECT rowid FROM checkpoints ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET ?)",
      maxCheckpoints,
    )
  }

  function read(action, { snapshot, ...input }) {
    const bytes = snapshot === undefined ? Y.encodeStateAsUpdate(live) : readCheckpoint(snapshot)
    const replica = openReplica(bytes)
    try {
      const result = documentServiceFromCore(project(replica).core)[action](input)
      if (action === "readSchema") return result
      const id = snapshot ?? crypto.randomUUID()
      if (snapshot === undefined) storage.transactionSync(() => saveCheckpoint(id, bytes))
      return withSnapshot(result, id)
    } finally {
      replica.destroy()
    }
  }

  return {
    read: (input) => read("read", input),
    readSchema: (input) => read("readSchema", input),
    readOperations: (input) => read("readOperations", input),
    execute({ snapshot, calls }) {
      if (snapshot === undefined)
        throw new ToolError("snapshot_required", "Read the document before editing")
      const replica = openReplica(readCheckpoint(snapshot))
      const liveBytes = Y.encodeStateAsUpdate(live)
      const candidate = openReplica(liveBytes)
      try {
        const { core, doc, fragment, meta } = project(replica)
        const { combined } = core.prepareOperations(calls)
        const liveDeletes = Y.snapshot(candidate).ds
        assertTargetsPresent(core.read().document, doc, meta.mapping, calls, candidate, liveDeletes)
        const vector = Y.encodeStateVector(replica)
        if (combined.docChanged) {
          const changed = changedTypeAnchors(meta.mapping, candidate, liveDeletes)
          replica.transact(() => updateYFragment(replica, fragment, combined.doc, meta))
          const stagedDeletes = Y.snapshot(replica).ds
          for (const anchor of changed) {
            if (!resolveType(anchor, replica, stagedDeletes)) {
              throw new ToolError(
                "merge_conflict",
                "This edit would replace content changed since the checkpoint",
              )
            }
          }
        }
        const update = Y.encodeStateAsUpdate(replica, vector)
        Y.applyUpdate(candidate, update)
        const merged = project(candidate)
        const result = merged.core.read()
        const bytes = Y.encodeStateAsUpdate(candidate)
        const next = crypto.randomUUID()
        storage.transactionSync(() => {
          saveLive(bytes)
          sql.exec("DELETE FROM checkpoints WHERE id = ?", snapshot)
          saveCheckpoint(next, bytes)
        })
        publish(Y.encodeStateAsUpdate(candidate, Y.encodeStateVector(live)))
        return withSnapshot(result, next)
      } finally {
        candidate.destroy()
        replica.destroy()
      }
    },
  }
}

function typeAnchor(type) {
  return Y.createRelativePositionFromTypeIndex(type, 0, -1)
}

function resolveType(anchor, replica, deletes) {
  if (anchor.type && Y.isDeleted(deletes, anchor.type)) return undefined
  return Y.createAbsolutePositionFromRelativePosition(anchor, replica)?.type
}

// A structural edit can replace a shared type and discard updates inside it.
// Track all changed base types, including descendants and indirect targets.
function changedTypeAnchors(mapping, live, deletes) {
  const changed = []
  for (const type of mapping.keys()) {
    const anchor = typeAnchor(type)
    const current = resolveType(anchor, live, deletes)
    if (current && current.toJSON() !== type.toJSON()) changed.push(anchor)
  }
  return changed
}

function assertTargetsPresent(labeled, doc, mapping, calls, live, deletes) {
  const targets = new Set()
  function collectSelectors(value) {
    if (value === null || typeof value !== "object") return
    if (Object.keys(value).length === 1 && typeof value.ref === "string") targets.add(value.ref)
    for (const child of Object.values(value)) collectSelectors(child)
  }
  for (const call of calls) {
    if (call.target !== undefined) targets.add(call.target)
    collectSelectors(call.args)
  }
  if (!targets.size) return

  const types = new Map()
  for (const [type, nodes] of mapping) {
    for (const node of Array.isArray(nodes) ? nodes : [nodes]) types.set(node, type)
  }
  function check(label, node) {
    const selected = targets.has(label.$ref) || label.marks?.some((mark) => targets.has(mark.$ref))
    const type = types.get(node)
    if (selected && type && !resolveType(typeAnchor(type), live, deletes)) {
      throw new ToolReferenceError(
        label.$ref,
        "Browser edit deleted this target. Reread the document.",
        "target_deleted",
      )
    }
    label.content?.forEach((child, index) => {
      check(child, node.child(index))
    })
  }
  check(labeled, doc)
}
