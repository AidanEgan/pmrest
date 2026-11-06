import type { Node } from "prosemirror-model"
import type { OperationResults } from "@pmrest/core"

/** Child indexes for the node starting at an exact placement boundary. */
export function pathAt(document: Node, position: number): number[] {
  const point = document.resolve(position)
  return Array.from({ length: point.depth + 1 }, (_, depth) => point.index(depth))
}

export function primaryResult(name: string, description: string): OperationResults {
  return { primary: name, nodes: { [name]: { kind: "node", description } } }
}
