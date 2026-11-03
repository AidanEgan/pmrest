import { expect } from "vitest"
import { test } from "../helpers/integration.js"
import { basicDefinitions, alternateNames } from "../fixtures/basic-definitions.js"

const f = basicDefinitions(alternateNames)
const scenario = test.extend({
  document: f.document(),
  nodeTools: f.nodeTools,
  markTools: f.markTools,
  basePath: "/api/pmrest/",
})
scenario(
  "command-first CLI defaults to the document and supports hoisted types without prior GET",
  async ({ harness }) => {
    const created = await harness.cli([
      "run",
      "appendChild",
      "--type",
      alternateNames.paragraph,
      "--args",
      '{"text":"New"}',
    ])
    expect(created.exitCode, created.stderr).toBe(0)
    let view = JSON.parse(created.stdout)
    expect(view.document.type).toBe("article")
    expect(view.document.content.at(-1).content[0].text).toBe("New")
    const initialSnapshot = view.snapshot
    const ref = view.document.content.at(-1).$ref
    const updated = await harness.cli([
      "run",
      "insertText",
      "--ref",
      ref,
      "--args",
      '{"edge":"end","text":"!"}',
    ])
    expect(updated.exitCode, updated.stderr).toBe(0)
    view = JSON.parse(updated.stdout)
    const marked = await harness.cli([
      "run",
      "applyMark",
      "--ref",
      view.document.content.at(-1).$ref,
      "--type",
      alternateNames.bold,
    ])
    expect(marked.exitCode, marked.stderr).toBe(0)
    view = JSON.parse(marked.stdout)
    expect(view.document.content.at(-1).content[0]).toMatchObject({
      text: "New!",
      marks: [{ type: alternateNames.bold }],
    })
    const stale = await harness.cli([
      "run",
      "appendChild",
      "--type",
      alternateNames.paragraph,
      "--snapshot",
      initialSnapshot,
    ])
    expect(stale.exitCode).toBe(1)
    expect(stale.stderr).toContain("stale_snapshot")
    const discovery = await harness.cli(["get", "operations"])
    expect(discovery.exitCode, discovery.stderr).toBe(0)
    expect(JSON.parse(discovery.stdout)).toMatchObject({
      target: "@d1",
      snapshot: view.snapshot,
      type: "article",
    })
    for (const args of [
      ["run", "appendChild", "--type", alternateNames.paragraph, "--args", '{"type":"other"}'],
      ["run", "appendChild", "--type", alternateNames.paragraph, "--args", "null"],
      ["run", "@d1", "appendChild"],
      ["get", "tools"],
    ])
      expect((await harness.cli(args)).exitCode).toBe(1)
    const latest = await harness.cli(["get"])
    expect(JSON.parse(latest.stdout)).toEqual(view)
  },
)
