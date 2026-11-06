import { expect } from "vitest"
import { test } from "../helpers/integration.js"
import type { Harness } from "../helpers/harness.js"
import { listFixture } from "../fixtures/lists.js"

const f = listFixture()
const scenario = test.extend({
  document: f.doc(f.p("Original"), f.bullet(f.item(f.p("Left Right")))),
  nodeTools: f.nodeTools,
  basePath: "/api/pmrest/",
})

const createAndEdit = [
  { operation: "appendChild", alias: "$p", args: { type: "paragraph" } },
  { operation: "insertText", target: "$p", args: { edge: "end", text: "Hello $p" } },
]

function batch(harness: Harness, envelope: unknown) {
  return harness.cli(["run-batch", "--file", "-"], JSON.stringify(envelope))
}

scenario(
  "CLI discovers outputs and runs snapshot-checked alias batches from stdin",
  async ({ harness }) => {
    const discovery = await harness.cli(["get", "operations"])
    expect(discovery.exitCode, discovery.stderr).toBe(0)
    expect(JSON.parse(discovery.stdout).tool.operations).toContainEqual(
      expect.objectContaining({
        name: "appendChild",
        results: {
          primary: "node",
          nodes: { node: { kind: "node", description: "Inserted node." } },
        },
      }),
    )
    const initial = JSON.parse((await harness.cli(["get"])).stdout)
    const response = await batch(harness, { snapshot: initial.snapshot, calls: createAndEdit })
    expect(response.exitCode, response.stderr).toBe(0)
    const updated = JSON.parse(response.stdout)
    expect(updated.document.content.at(-1)).toMatchObject({
      $ref: expect.stringMatching(/^@n/),
      type: "paragraph",
      content: [{ text: "Hello $p" }],
    })

    const stale = await batch(harness, { snapshot: initial.snapshot, calls: createAndEdit })
    expect(stale.exitCode).toBe(1)
    expect(stale.stderr).toContain("stale_snapshot")
    expect(stale.stderr).toContain(`snapshot=${updated.snapshot}`)

    const expired = await batch(harness, { calls: [createAndEdit[1]] })
    expect(expired.exitCode).toBe(1)
    expect(expired.stderr).toContain("unknown_alias")
    expect(expired.stderr).toContain("callIndex=0 target=$p operation=insertText")
    expect(expired.stderr).toContain("ref=$p")
    expect(JSON.parse((await harness.cli(["get"])).stdout)).toEqual(updated)
  },
)

scenario(
  "named split outputs can be edited independently and failed later calls roll back",
  async ({ harness }) => {
    const initial = JSON.parse((await harness.cli(["get"])).stdout)
    const item = initial.document.content[1].content[0].$ref
    const calls = [
      {
        operation: "split",
        target: item,
        aliases: { left: "$left", right: "$right" },
        args: { at: { match: { text: "Right" }, edge: "before" } },
      },
      { operation: "setAttrs", target: "$left", args: { id: "left" } },
      { operation: "setAttrs", target: "$right", args: { id: "right" } },
    ]
    const failed = await batch(harness, {
      calls: [
        ...calls,
        { operation: "remove", target: "$right" },
        { operation: "setAttrs", target: "$right", args: { id: "lost" } },
      ],
    })
    expect(failed.exitCode).toBe(1)
    expect(failed.stderr).toContain("alias_invalidated")
    expect(failed.stderr).toContain("callIndex=4 target=$right operation=setAttrs")
    expect(failed.stderr).toContain("reason=target_deleted")
    expect(JSON.parse((await harness.cli(["get"])).stdout)).toEqual(initial)

    const result = await batch(harness, { calls })
    expect(result.exitCode, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout).document.content[1].content).toMatchObject([
      { attrs: { id: "left" }, content: [{ content: [{ text: "Left " }] }] },
      { attrs: { id: "right" }, content: [{ content: [{ text: "Right" }] }] },
    ])
  },
)

scenario(
  "HTTP validates alias metadata and isolates alias names across requests",
  async ({ harness }) => {
    const url = new URL("execute", harness.url)
    const send = (calls: unknown) =>
      fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ calls }),
      })
    const initial = await (await fetch(harness.url)).json()
    for (const call of [
      { ...createAndEdit[0], alias: "p" },
      { ...createAndEdit[0], aliases: { node: "$other" } },
    ]) {
      const result = await send([call])
      expect(result.status).toBe(400)
      expect(await result.json()).toEqual({ error: "invalid_request" })
    }
    expect(await (await fetch(harness.url)).json()).toEqual(initial)

    const responses = await Promise.all([send(createAndEdit), send(createAndEdit)])
    for (const response of responses) {
      expect(response.status).toBe(200)
      await response.json()
    }
    const final = await (await fetch(harness.url)).json()
    expect(final.document.content.slice(-2)).toMatchObject([
      { content: [{ text: "Hello $p" }] },
      { content: [{ text: "Hello $p" }] },
    ])
  },
)
