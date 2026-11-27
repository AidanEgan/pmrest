import { ToolError } from "@pmrest/core"
import { initProseMirrorDoc } from "y-prosemirror"
import * as Y from "yjs"
import { schema } from "../../example-app/src/document.ts"

export const fragmentName = "prosemirror"

export function openReplica(bytes) {
  const replica = new Y.Doc()
  Y.applyUpdate(replica, bytes)
  return replica
}

export function projectDocument(replica) {
  const fragment = replica.getXmlFragment(fragmentName)
  // The binding can repair invalid Yjs content while projecting. Treat that as a failed read.
  let repaired = false
  const onRepair = () => {
    repaired = true
  }
  replica.on("update", onRepair)
  let projection
  try {
    projection = initProseMirrorDoc(fragment, schema)
  } finally {
    replica.off("update", onRepair)
  }
  if (repaired)
    throw new ToolError("invalid_document", "The Yjs content does not match the editor schema")
  projection.doc.check()
  return { ...projection, fragment }
}

export function fillEmptyBlocks(replica) {
  let changed = false
  function fill(container) {
    if (container.length === 0) {
      container.insert(0, [new Y.XmlElement("paragraph")])
      changed = true
      return
    }
    for (const child of container.toArray()) {
      if (child instanceof Y.XmlElement && child.nodeName === "blockquote") fill(child)
    }
  }
  replica.transact(() => fill(replica.getXmlFragment(fragmentName)))
  return changed
}

export function prepareBrowserUpdate(live, incoming) {
  const candidate = openReplica(Y.encodeStateAsUpdate(live))
  try {
    Y.applyUpdate(candidate, incoming)
    // Concurrent deletions can leave a document or blockquote without its required child.
    fillEmptyBlocks(candidate)
    projectDocument(candidate)
    return {
      state: Y.encodeStateAsUpdate(candidate),
      update: Y.encodeStateAsUpdate(candidate, Y.encodeStateVector(live)),
    }
  } finally {
    candidate.destroy()
  }
}
