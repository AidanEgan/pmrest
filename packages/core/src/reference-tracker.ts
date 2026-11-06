import * as z from "zod"
import type { Mark, Node } from "prosemirror-model"
import type { Transaction } from "prosemirror-state"
import type { LabelTarget } from "./labeling.js"
import { createReferenceResolver, ReferenceEffectSchema } from "./references.js"
import type { ReferenceEffect, ResolvedNode } from "./references.js"
import { ToolError } from "./tools.js"

type TrackedNode = { kind: "node"; target: ResolvedNode; reason?: string }
type TrackedMark = { kind: "mark"; owner: string; mark: Mark; reason?: string }
type Tracked = TrackedNode | TrackedMark

// Only steps whose position/identity semantics are accounted for below are accepted.
const effectsSchema = z.array(ReferenceEffectSchema)
const supported = new Set([
  "replace",
  "replaceAround",
  "attr",
  "docAttr",
  "addMark",
  "removeMark",
  "addNodeMark",
  "removeNodeMark",
])

function occurrences(document: Node): ResolvedNode[] {
  const result: ResolvedNode[] = []
  function visit(node: Node, path: number[], position: number | null) {
    const from = position ?? 0
    const to = position === null ? node.content.size : from + node.nodeSize
    result.push({
      node,
      path,
      position,
      from,
      to,
      contentFrom: position === null ? 0 : node.isText ? from : node.isLeaf ? null : from + 1,
      contentTo: position === null ? to : node.isText ? to : node.isLeaf ? null : to - 1,
    })
    node.forEach((child, offset, index) => {
      visit(child, [...path, index], position === null ? offset : position + 1 + offset)
    })
  }
  visit(document, [], null)
  return result
}

export function createReferenceTracker(document: Node, index: ReadonlyMap<string, LabelTarget>) {
  const entries = new Map<string, Tracked>()
  const aliases = new Map<string, string>()
  const nodeRefs = new Map<string, string>()
  const initial = new Map(
    occurrences(document).map((target) => [JSON.stringify(target.path), target]),
  )
  for (const [ref, target] of index) {
    if (target.kind === "node") {
      const resolved = initial.get(JSON.stringify(target.path))
      if (!resolved) throw new ToolError("invalid_reference_index", "Missing node occurrence")
      entries.set(ref, { kind: "node", target: resolved })
      nodeRefs.set(JSON.stringify(target.path), ref)
    }
  }
  for (const [ref, target] of index) {
    if (target.kind === "mark") {
      const owner = nodeRefs.get(JSON.stringify(target.path))
      if (!owner) throw new ToolError("invalid_reference_index", "Mark has no node occurrence")
      const mark = initial.get(JSON.stringify(target.path))?.node.marks[target.markIndex]
      if (!mark) throw new ToolError("invalid_reference_index", "Missing mark occurrence")
      entries.set(ref, { kind: "mark", owner, mark })
    }
  }

  function invalidateMarks() {
    for (const entry of entries.values()) {
      if (entry.kind !== "mark" || entry.reason) continue
      const owner = entries.get(entry.owner)
      if (owner?.kind !== "node" || owner.reason) {
        entry.reason = owner?.reason ?? "target_deleted"
      } else if (!owner.target.node.marks.some((mark) => mark.eq(entry.mark))) {
        entry.reason = "mark_removed"
      }
    }
  }

  function checkCollisions() {
    const owners = new Map<string, TrackedNode[]>()
    for (const entry of entries.values()) {
      if (entry.kind !== "node" || entry.reason) continue
      const key = JSON.stringify(entry.target.path)
      const group = owners.get(key) ?? []
      group.push(entry)
      owners.set(key, group)
    }
    const marks = new Map<string, TrackedMark[]>()
    for (const entry of entries.values()) {
      if (entry.kind !== "mark" || entry.reason) continue
      const owner = entries.get(entry.owner)
      if (owner?.kind !== "node" || owner.reason) continue
      const index = owner.target.node.marks.findIndex((mark) => mark.eq(entry.mark))
      if (index < 0) continue
      const key = `${entry.owner}:${index}`
      const group = marks.get(key) ?? []
      group.push(entry)
      marks.set(key, group)
    }
    for (const group of marks.values())
      if (group.length > 1) {
        for (const entry of group) entry.reason = "target_ambiguous"
      }
    for (const group of owners.values())
      if (group.length > 1) {
        for (const entry of group) entry.reason = "target_ambiguous"
      }
  }

  return {
    bind(current: Node, bindings: ReadonlyMap<string, readonly number[]>) {
      if (!bindings.size) return
      const targets = new Map(
        occurrences(current).map((target) => [JSON.stringify(target.path), target]),
      )
      const canonicalByPath = new Map<string, string>()
      for (const [ref, entry] of entries) {
        if (entry.kind === "node" && !entry.reason)
          canonicalByPath.set(JSON.stringify(entry.target.path), ref)
      }
      for (const [alias, path] of bindings) {
        if (aliases.has(alias)) throw new ToolError("duplicate_alias", `Duplicate alias: ${alias}`)
        const key = JSON.stringify(path)
        const target = targets.get(key)
        if (!target) throw new ToolError("invalid_operation_result", "Alias path does not exist")
        const existing = canonicalByPath.get(key)
        const canonical = existing ?? alias
        if (existing === undefined) {
          entries.set(canonical, { kind: "node", target })
          canonicalByPath.set(key, canonical)
        }
        aliases.set(alias, canonical)
      }
    },
    resolver(current: Node) {
      const live = new Map<string, LabelTarget>()
      const invalid = new Map<string, string>()
      for (const [ref, entry] of entries) {
        if (entry.reason) {
          invalid.set(ref, entry.reason)
          continue
        }
        if (entry.kind === "node") live.set(ref, { kind: "node", path: [...entry.target.path] })
        else {
          const owner = entries.get(entry.owner)
          if (owner?.kind !== "node")
            throw new ToolError("invalid_reference_index", "Missing owner")
          live.set(ref, {
            kind: "mark",
            path: [...owner.target.path],
            markIndex: owner.target.node.marks.findIndex((mark) => mark.eq(entry.mark)),
          })
        }
      }
      return createReferenceResolver(current, live, invalid, new Map(aliases))
    },
    advance(transaction: Transaction, effects: readonly ReferenceEffect[] = []) {
      if (!effectsSchema.safeParse(effects).success)
        throw new ToolError("invalid_reference_effect", "Malformed continuity declarations")
      effects = effects.map((effect) => ({ ...effect, ref: aliases.get(effect.ref) ?? effect.ref }))
      const previouslyLive = new Set(
        [...entries].filter(([, entry]) => !entry.reason).map(([ref]) => ref),
      )
      for (const [stepIndex, step] of transaction.steps.entries()) {
        const json = step.toJSON()
        const stepType = json.stepType
        if (typeof stepType !== "string" || !supported.has(stepType)) {
          throw new ToolError(
            "unsupported_reference_tracking",
            `Unsupported step: ${step.constructor.name}`,
          )
        }
        const next = transaction.docs[stepIndex + 1] ?? transaction.doc
        const candidates = occurrences(next)
        const exact = new Map(
          candidates
            .filter((target) => target.position !== null)
            .map((target) => [`${target.from}:${target.to}`, target]),
        )
        const text = candidates.filter((target) => target.node.isText)
        const mapping = step.getMap()
        for (const entry of entries.values()) {
          if (entry.kind !== "node" || entry.reason) continue
          const old = entry.target
          if (old.position === null) {
            entry.target = candidates[0]!
            continue
          }
          const start = mapping.mapResult(old.from, 1)
          const end = mapping.mapResult(old.to, -1)
          // setNodeMarkup replaces container boundaries while carrying its content through a gap.
          if (
            stepType === "replaceAround" &&
            json.from === old.from &&
            json.to === old.to &&
            json.gapFrom === old.from + 1 &&
            json.gapTo === old.to - 1
          ) {
            const wrapper = exact.get(`${mapping.map(old.from, -1)}:${mapping.map(old.to, 1)}`)
            if (wrapper?.node.type === old.node.type && wrapper.node.content.eq(old.node.content)) {
              entry.target = wrapper
              continue
            }
          }
          if (start.deleted || end.deleted || start.pos >= end.pos) {
            entry.reason = "target_deleted"
            continue
          }
          const matches: ResolvedNode[] = []
          if (old.node.isText) {
            let low = 0
            let high = text.length
            while (low < high) {
              const mid = Math.floor((low + high) / 2)
              if (text[mid]!.to <= start.pos) low = mid + 1
              else high = mid
            }
            for (let i = low; i < text.length && text[i]!.from < end.pos; i++) {
              if (text[i]!.node.type === old.node.type) matches.push(text[i]!)
              if (matches.length > 1) break
            }
          } else {
            const target = exact.get(`${start.pos}:${end.pos}`)
            if (target?.node.type === old.node.type) matches.push(target)
          }
          if (matches.length === 1) entry.target = matches[0]!
          else entry.reason = "target_ambiguous"
        }
        checkCollisions()
        invalidateMarks()
      }
      if (!effects.length) return
      const seen = new Set<string>()
      const final = new Map(occurrences(transaction.doc).map((node) => [node.position, node]))
      for (const effect of effects) {
        const entry = entries.get(effect.ref)
        if (
          !entry ||
          !previouslyLive.has(effect.ref) ||
          seen.has(effect.ref) ||
          entry.kind !== effect.kind
        ) {
          throw new ToolError(
            "invalid_reference_effect",
            `Invalid continuity declaration: ${effect.ref}`,
          )
        }
        seen.add(effect.ref)
        const target = final.get(effect.position)
        if (!target)
          throw new ToolError(
            "invalid_reference_effect",
            "Continuity position must identify an exact node",
          )
        if (entry.kind === "node" && effect.kind === "node") {
          if ((target.position === null) !== (entry.target.position === null))
            throw new ToolError("invalid_reference_effect", "Continuity must retain root identity")
          if (target.node.type !== entry.target.node.type)
            throw new ToolError("invalid_reference_effect", "Node type must remain unchanged")
          entry.target = target
          delete entry.reason
        }
      }
      // Node continuity must be established before validating mark ownership.
      for (const effect of effects) {
        if (effect.kind !== "mark") continue
        const entry = entries.get(effect.ref)
        if (entry?.kind !== "mark") throw new ToolError("invalid_reference_effect", "Expected mark")
        const owner = entries.get(entry.owner)
        const mark = final.get(effect.position)?.node.marks[effect.markIndex]
        if (
          owner?.kind !== "node" ||
          owner.reason ||
          owner.target.position !== effect.position ||
          !Number.isInteger(effect.markIndex) ||
          !mark ||
          mark.type !== entry.mark.type
        ) {
          throw new ToolError(
            "invalid_reference_effect",
            "Mark continuity must retain its live owner and mark type",
          )
        }
        entry.mark = mark
        delete entry.reason
      }
      checkCollisions()
      invalidateMarks()
      for (const effect of effects) {
        if (entries.get(effect.ref)?.reason)
          throw new ToolError(
            "invalid_reference_effect",
            "Continuity must identify a unique occurrence",
          )
      }
    },
  }
}
