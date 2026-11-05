import { expect } from "vitest"
import { test } from "../helpers/integration.js"
import { tableFixture } from "../fixtures/tables.js"

for (const renamed of [false, true]) {
  const f = tableFixture(renamed, true)
  const scenario = test.extend({
    document: f.doc(f.p("Before")),
    nodeTools: f.nodeTools,
    markTools: f.markTools,
    basePath: renamed ? "/api/editor/" : "/pmrest",
  })
  scenario(
    `CLI table creation, discovery, cell editing, header conversion and rollback (renamed=${renamed})`,
    async ({ harness }) => {
      const run = async (...args: string[]) => {
        const result = await harness.cli(["run", ...args])
        expect(result.exitCode, result.stderr).toBe(0)
        return JSON.parse(result.stdout)
      }
      const schema = await harness.cli(["get", "schema", "nodes", f.b.table])
      expect(schema.exitCode, schema.stderr).toBe(0)
      expect(JSON.parse(schema.stdout).tool.create.inputSchema.required).toEqual([
        "rows",
        "columns",
      ])
      let view = await run(
        "appendChild",
        "--type",
        f.b.table,
        "--args",
        JSON.stringify({
          rows: 2,
          columns: 2,
          contentArgs: [
            [{ text: "A" }, { text: "B" }],
            [{ text: "C" }, { text: "D" }],
          ],
        }),
      )
      let table = view.document.content[1],
        cell = table.content[0].content[0],
        paragraph = cell.content[0]
      const discovery = await harness.cli(["get", "operations", "--ref", cell.$ref])
      expect(discovery.exitCode, discovery.stderr).toBe(0)
      expect(
        JSON.parse(discovery.stdout)
          .tool.operations.map((op: { name: string }) => op.name)
          .sort(),
      ).toEqual([
        "clear",
        "deleteColumn",
        "insertColumnAfter",
        "insertColumnBefore",
        "setAttrs",
        "setHeader",
        "splitCell",
      ])
      view = await run("insertText", "--ref", paragraph.$ref, "--args", '{"edge":"end","text":"!"}')
      const beforeHeader = view.snapshot
      view = await run("setHeader", "--ref", cell.$ref, "--args", '{"enabled":true}')
      table = view.document.content[1]
      cell = table.content[0].content[0]
      expect(cell.type).toBe(f.b.header)
      expect(cell.content[0].content[0].text).toBe("A!")
      const stale = await harness.cli([
        "run",
        "clear",
        "--ref",
        cell.$ref,
        "--snapshot",
        beforeHeader,
      ])
      expect(stale.exitCode).toBe(1)
      expect(stale.stderr).toContain("stale_snapshot")
      const failed = await harness.cli(
        ["run-batch", "--file", "-"],
        JSON.stringify({
          calls: [
            { target: cell.$ref, operation: "clear" },
            { target: cell.$ref, operation: "setAttrs", args: { colspan: 2 } },
          ],
        }),
      )
      expect(failed.exitCode).toBe(1)
      expect(failed.stderr).toContain("callIndex=1")
      expect(JSON.parse((await harness.cli(["get"])).stdout)).toEqual(view)
      view = await run("clear", "--ref", cell.$ref)
      cell = view.document.content[1].content[0].content[0]
      expect(cell.content).toEqual([expect.objectContaining({ type: f.b.content })])
      expect(cell.content[0].content).toBeUndefined()
      view = await run("setHeader", "--ref", cell.$ref, "--args", '{"enabled":false}')
      expect(view.document.content[1].content[0].content[0].type).toBe(f.b.cell)
      for (const args of [
        ["appendChild", "--type", f.b.table, "--args", '{"rows":1000,"columns":1000}'],
        ["appendChild", "--type", f.b.table, "--args", '{"rows":1,"columns":0}'],
        ["remove", "--ref", view.document.content[1].content[0].content[0].$ref],
      ])
        expect((await harness.cli(["run", ...args])).exitCode).toBe(1)
      expect(JSON.parse((await harness.cli(["get"])).stdout)).toEqual(view)
      view = await run("remove", "--ref", view.document.content[1].$ref)
      expect(view.document.content).toHaveLength(1)
    },
  )
}
