import type { Node } from "prosemirror-model"
import type { ToolDefinition } from "@pmrest/core"
import { afterAll, beforeAll, test as base } from "vitest"
import { doc, p } from "../fixtures/documents.js"
import { startHarness } from "./harness.js"
import type { Harness } from "./harness.js"
import { buildCLI } from "./process.js"

let cli: Awaited<ReturnType<typeof buildCLI>>

// File-scoped: one temporary binary per integration file, rebuilt on watch reruns.
beforeAll(async () => { cli = await buildCLI() })
afterAll(async () => { await cli?.close() })

export const test = base.extend<{
  document: Node
  basePath: string
  tools: readonly ToolDefinition[]
  harness: Harness
}>({
  document: async ({}, use) => { await use(doc(p("Hello Ada"))) },
  basePath: "/pmrest",
  tools: [],
  harness: async ({ document, basePath, tools }, use) => {
    const harness = await startHarness({ document, basePath, tools, binary: cli.binary })
    try {
      await use(harness)
    } finally {
      await harness.close()
    }
  },
})
