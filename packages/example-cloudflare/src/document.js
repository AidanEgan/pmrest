import { ToolError } from "@pmrest/core"
import { initProseMirrorDoc } from "y-prosemirror"
import * as Y from "yjs"
import { schema } from "./schema.ts"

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

export function fillRequiredContent(replica) {
  let changed = false

  function insertChild(parent, name) {
    const child = new Y.XmlElement(name)
    parent.insert(0, [child])
    changed = true
  }

  function fill(container) {
    const name = container instanceof Y.XmlElement ? container.nodeName : "doc"
    if (name === "bullet_list" || name === "ordered_list") {
      if (container.length === 0) insertChild(container, "list_item")
    } else if (name === "list_item") {
      const first = container.get(0)
      if (!(first instanceof Y.XmlElement) || first.nodeName !== "paragraph") {
        insertChild(container, "paragraph")
      }
    } else if (name === "doc" || name === "blockquote") {
      if (container.length === 0) insertChild(container, "paragraph")
    } else {
      return
    }
    for (const child of container.toArray()) {
      if (child instanceof Y.XmlElement) fill(child)
    }
  }

  replica.transact(() => fill(replica.getXmlFragment(fragmentName)))
  return changed
}

export function prepareBrowserUpdate(live, incoming) {
  const candidate = openReplica(Y.encodeStateAsUpdate(live))
  try {
    Y.applyUpdate(candidate, incoming)
    // Concurrent edits can leave containers without their required children.
    fillRequiredContent(candidate)
    projectDocument(candidate)
    return {
      state: Y.encodeStateAsUpdate(candidate),
      update: Y.encodeStateAsUpdate(candidate, Y.encodeStateVector(live)),
    }
  } finally {
    candidate.destroy()
  }
}
