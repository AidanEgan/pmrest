import type { Node } from "prosemirror-model"
import type { ToolDefinition, NodeToolDefinition, MarkToolDefinition } from "@pmrest/core"
import type { Plugin } from "prosemirror-state"
import { afterAll, beforeAll, test as base } from "vitest"
import { doc, p } from "../fixtures/documents.js"
import { startHarness } from "./harness.js"
import type { Harness } from "./harness.js"
import { buildCLI } from "./process.js"

let cli: Awaited<ReturnType<typeof buildCLI>>

// File-scoped: one temporary binary per integration file, rebuilt on watch reruns.
beforeAll(async () => {
  cli = await buildCLI()
})
afterAll(async () => {
  await cli?.close()
})

export const test = base.extend<{
  document: Node
  basePath: string
  tools: readonly ToolDefinition[]
  nodeTools: readonly NodeToolDefinition[]
  markTools: readonly MarkToolDefinition[]
  plugins: readonly Plugin[]
  harness: Harness
}>({
  document: doc(p("Hello Ada")),
  basePath: "/pmrest",
  tools: [],
  nodeTools: [],
  markTools: [],
  plugins: [],
  harness: async ({ document, basePath, tools, nodeTools, markTools, plugins }, use) => {
    const harness = await startHarness({
      document,
      basePath,
      tools,
      nodeTools,
      markTools,
      plugins,
      binary: cli.binary,
    })
    try {
      await use(harness)
    } finally {
      await harness.close()
    }
  },
})
