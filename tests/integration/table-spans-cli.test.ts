import { expect } from "vitest"
import { test } from "../helpers/integration.js"
import { tableFixture } from "../fixtures/tables.js"
import { expectDocument } from "../helpers/labeled-document.js"
for (const renamed of [false, true]) {
  const f = tableFixture(renamed)
  const scenario = test.extend({
    document: f.doc(
      f.table(f.row(f.cell(f.p("A")), f.cell(f.p("B"))), f.row(f.cell(f.p("C")), f.cell(f.p("D")))),
    ),
    nodeTools: f.nodeTools,
    basePath: renamed ? "/api/spans/" : "/pmrest",
  })
  scenario(
    `CLI merges via range, splits, edits spans, and rolls back ${renamed}`,
    async ({ harness }) => {
      let view = JSON.parse((await harness.cli(["get"])).stdout)
      const table = view.document.content[0],
        a = table.content[0].content[0],
        d = table.content[1].content[1]
      const result = await harness.cli([
        "run",
        "mergeCells",
        "--ref",
        table.$ref,
        "--range",
        `${d.$ref}..${a.$ref}`,
      ])
      expect(result.exitCode, result.stderr).toBe(0)
      view = JSON.parse(result.stdout)
      const merged = view.document.content[0].content[0].content[0]
      expect(merged.attrs).toMatchObject({ colspan: 2, rowspan: 2 })
      const stale = await harness.cli([
        "run",
        "splitCell",
        "--ref",
        merged.$ref,
        "--snapshot",
        "incorrect",
      ])
      expect(stale.exitCode).toBe(1)
      const row = view.document.content[0].content[0]
      const expanded = await harness.cli([
        "run",
        "insertRowAfter",
        "--ref",
        row.$ref,
        "--args",
        '{"cellArgs":[],"contentArgs":[],"cellTypes":[]}',
      ])
      expect(expanded.exitCode, expanded.stderr).toBe(0)
      view = JSON.parse(expanded.stdout)
      const cell = view.document.content[0].content[0].content[0]
      const failed = await harness.cli(
        ["run-batch", "--file", "-"],
        JSON.stringify({
          calls: [
            { target: cell.$ref, operation: "splitCell" },
            { target: "@n99999", operation: "clear" },
          ],
        }),
      )
      expect(failed.exitCode).toBe(1)
      expect(JSON.parse((await harness.cli(["get"])).stdout)).toEqual(view)
      const split = await harness.cli(
        ["run-batch", "--file", "-"],
        JSON.stringify({
          calls: [
            {
              target: cell.$ref,
              operation: "splitCell",
              aliases: { cells: [null, "$topRight", null, null, null, "$bottomRight"] },
            },
            { target: "$topRight", operation: "clear", args: { contentArgs: { text: "Top" } } },
            {
              target: "$bottomRight",
              operation: "clear",
              args: { contentArgs: { text: "Bottom" } },
            },
          ],
        }),
      )
      expect(split.exitCode, split.stderr).toBe(0)
      expectDocument(
        JSON.parse(split.stdout),
        f
          .doc(
            f.table(
              f.row(f.cell(f.p("A"), f.p("B"), f.p("C"), f.p("D")), f.cell(f.p("Top"))),
              f.row(f.cell(), f.cell()),
              f.row(f.cell(), f.cell(f.p("Bottom"))),
            ),
          )
          .toJSON(),
      )
    },
  )
}
