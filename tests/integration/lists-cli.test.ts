import { expect } from "vitest"
import { test } from "../helpers/integration.js"
import { listFixture } from "../fixtures/lists.js"

for (const renamed of [false, true]) {
  const f = listFixture(renamed)
  const scenario = test.extend({
    document: f.doc(f.p("Alpha"), f.p("Beta")),
    nodeTools: f.nodeTools,
    markTools: f.markTools,
    basePath: renamed ? "/api/lists/" : "/pmrest",
  })
  scenario(
    `CLI list discovery, ranges, restructuring, split and rollback (renamed=${renamed})`,
    async ({ harness }) => {
      const discovery = await harness.cli(["get", "operations"])
      expect(discovery.exitCode, discovery.stderr).toBe(0)
      expect(
        JSON.parse(discovery.stdout).tool.operations.map((op: { name: string }) => op.name),
      ).toContain("wrapInList")
      const run = async (...args: string[]) => {
        const response = await harness.cli(["run", ...args])
        expect(response.exitCode, response.stderr).toBe(0)
        return JSON.parse(response.stdout)
      }
      let view = await run("wrapInList", "--type", f.b.bulletList, "--range", "@n1..@n3")
      expect(view.document.content[0].type).toBe(f.b.bulletList)
      let list = view.document.content[0],
        second = list.content[1]
      view = await run("indent", "--ref", second.$ref)
      expect(view.document.content[0].content.length).toBe(1)
      const nested = view.document.content[0].content[0].content[1].content[0]
      view = await run("outdent", "--ref", nested.$ref)
      list = view.document.content[0]
      second = list.content[1]
      view = await run(
        "split",
        "--ref",
        second.$ref,
        "--args",
        JSON.stringify({ at: { match: { text: "Beta" }, edge: "after" } }),
      )
      expect(view.document.content[0].content.length).toBe(3)
      view = await run(
        "setKind",
        "--ref",
        view.document.content[0].$ref,
        "--type",
        f.b.orderedList,
        "--args",
        '{"args":{"attrs":{"order":7}}}',
      )
      expect(view.document.content[0].attrs.order).toBe(7)
      const before = view
      const failed = await harness.cli(
        ["run-batch", "--file", "-"],
        JSON.stringify({
          calls: [
            { target: view.document.content[0].$ref, operation: "unwrap" },
            { target: view.document.content[0].content[0].$ref, operation: "indent" },
          ],
        }),
      )
      expect(failed.exitCode).toBe(1)
      expect(failed.stderr).toContain("callIndex=1")
      expect(JSON.parse((await harness.cli(["get"])).stdout)).toEqual(before)
      view = await run("unwrap", "--ref", view.document.content[0].$ref)
      expect(view.document.content.map((node: { type: string }) => node.type)).toEqual([
        f.b.paragraph,
        f.b.paragraph,
        f.b.paragraph,
      ])
      for (const args of [
        ["wrapInList", "--range", "@n1..@n3", "--args", '{"range":null}'],
        ["wrapInList", "--range", "@d1..@n1"],
        ["wrapInList", "--range", "@n1..@n3", "--args", "null"],
      ])
        expect((await harness.cli(["run", ...args])).exitCode).toBe(1)
    },
  )
}
