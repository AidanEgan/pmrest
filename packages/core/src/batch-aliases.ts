import type { Node } from "prosemirror-model"
import * as z from "zod"
import type { AliasBindings, OperationResults } from "./protocol.js"
import { ToolError } from "./tools.js"
import type { OperationCall } from "./tools.js"

const path = z.array(z.number().int().nonnegative())
const output = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("node"), path }),
  z.strictObject({ kind: z.literal("nodes"), paths: z.array(path) }),
])

export function declaredAliases(call: OperationCall): readonly string[] {
  return call.alias === undefined
    ? Object.values(call.aliases ?? {}).flatMap((binding) =>
        typeof binding === "string" ? [binding] : binding.filter((name) => name !== null),
      )
    : [call.alias]
}

export function requestedAliases(
  call: OperationCall,
  metadata: OperationResults | undefined,
): AliasBindings {
  if (call.alias === undefined && call.aliases === undefined) return {}
  if (!metadata || (call.alias !== undefined && metadata.primary === undefined))
    throw new ToolError(
      "alias_not_supported",
      "Operation does not expose the requested alias results",
    )
  const bindings = call.alias === undefined ? call.aliases! : { [metadata.primary!]: call.alias }
  for (const [name, binding] of Object.entries(bindings)) {
    const descriptor = Object.hasOwn(metadata.nodes, name) ? metadata.nodes[name] : undefined
    if (!descriptor) throw new ToolError("alias_not_supported", `Unknown operation result: ${name}`)
    if ((descriptor.kind === "nodes") !== Array.isArray(binding))
      throw new ToolError("invalid_alias_binding", `Wrong binding shape for result: ${name}`)
  }
  return bindings
}

export function validateNodeResults(
  document: Node,
  metadata: OperationResults | undefined,
  reported: unknown,
) {
  if (reported === undefined) reported = {}
  if (reported === null || typeof reported !== "object" || Array.isArray(reported))
    throw new ToolError("invalid_operation_result", "Operation results must be a named object")
  const results = new Map<string, z.output<typeof output>>()
  for (const [name, value] of Object.entries(reported)) {
    const descriptor =
      metadata && Object.hasOwn(metadata.nodes, name) ? metadata.nodes[name] : undefined
    const parsed = output.safeParse(value)
    if (!descriptor || !parsed.success || parsed.data.kind !== descriptor.kind)
      throw new ToolError("invalid_operation_result", `Invalid operation result: ${name}`)
    const paths = parsed.data.kind === "node" ? [parsed.data.path] : parsed.data.paths
    for (const parts of paths) {
      let node = document
      for (const index of parts) {
        const child = node.maybeChild(index)
        if (!child)
          throw new ToolError("invalid_operation_result", `Result path does not exist: ${name}`)
        node = child
      }
    }
    results.set(name, parsed.data)
  }
  for (const name of Object.keys(metadata?.nodes ?? {}))
    if (!results.has(name))
      throw new ToolError("invalid_operation_result", `Missing operation result: ${name}`)
  return results
}

export function bindResultAliases(
  requests: AliasBindings,
  results: ReturnType<typeof validateNodeResults>,
): ReadonlyMap<string, readonly number[]> {
  const bindings = new Map<string, readonly number[]>()
  for (const [name, aliases] of Object.entries(requests)) {
    const result = results.get(name)!
    if (result.kind === "node" && typeof aliases === "string") bindings.set(aliases, result.path)
    else if (result.kind === "nodes" && Array.isArray(aliases)) {
      if (aliases.length !== result.paths.length)
        throw new ToolError(
          "invalid_alias_binding",
          `Alias count must match result collection: ${name}`,
        )
      aliases.forEach((alias, index) => {
        if (alias !== null) bindings.set(alias, result.paths[index]!)
      })
    }
  }
  return bindings
}
