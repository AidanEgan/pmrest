import { expect } from "vitest"
import { test } from "../helpers/integration.js"
import { tableFixture } from "../fixtures/tables.js"
import { expectDocument } from "../helpers/labeled-document.js"
import { defineNodeTool, defineNodeCreation } from "@pmrest/core"
import * as z from "zod"

for (const renamed of [false, true]) {
  const f = tableFixture(renamed, true)
  const document = f.doc(
    f.p("Outside"),
    f.table(f.row(f.cell(f.p("A")), f.cell(f.p("B"))), f.row(f.cell(f.p("C")), f.cell(f.p("D")))),
  )
  const scenario = test.extend({
    document,
    nodeTools: f.nodeTools,
    markTools: f.markTools,
    basePath: renamed ? "/api/structure/" : "/pmrest",
  })
  scenario(
    `CLI row/column batches preserve references and readback at custom schema names (renamed=${renamed})`,
    async ({ harness }) => {
      const initial = JSON.parse((await harness.cli(["get"])).stdout),
        table = initial.document.content![1],
        a = table.content![0],
        b = table.content![1]
      const discovery = await harness.cli(["get", "operations", "--ref", a.$ref])
      expect(discovery.exitCode, discovery.stderr).toBe(0)
      expect(
        JSON.parse(discovery.stdout).tool.operations.map(
          (operation: { name: string }) => operation.name,
        ),
      ).toEqual(expect.arrayContaining(["insertRowBefore", "insertRowAfter", "remove"]))
      const result = await harness.cli(
        ["run-batch", "--file", "-"],
        JSON.stringify({
          snapshot: initial.snapshot,
          calls: [
            {
              target: b.$ref,
              operation: "insertRowBefore",
              args: { contentArgs: [{ text: "X" }, { text: "Y" }] },
            },
            {
              target: a.$ref,
              operation: "insertRowAfter",
              args: { contentArgs: [{ text: "U" }, { text: "V" }] },
            },
            {
              target: a.content![1]!.$ref,
              operation: "insertColumnBefore",
              args: { contentArgs: [{ text: "P" }, { text: "Q" }, { text: "R" }, { text: "S" }] },
            },
            {
              target: b.content![1]!.$ref,
              operation: "insertColumnAfter",
              args: { contentArgs: [{ text: "E" }, { text: "F" }, { text: "G" }, { text: "H" }] },
            },
            { target: a.$ref, operation: "remove" },
            { target: b.content![0]!.$ref, operation: "deleteColumn" },
            {
              target: b.content![1]!.content![0]!.$ref,
              operation: "insertText",
              args: { edge: "end", text: "!" },
            },
          ],
        }),
      )
      expect(result.exitCode, result.stderr).toBe(0)
      let view = JSON.parse(result.stdout)
      const expected = f.doc(
        f.p("Outside"),
        f.table(
          f.row(f.cell(f.p("Q")), f.cell(f.p("V")), f.cell(f.p("F"))),
          f.row(f.cell(f.p("R")), f.cell(f.p("Y")), f.cell(f.p("G"))),
          f.row(f.cell(f.p("S")), f.cell(f.p("D!")), f.cell(f.p("H"))),
        ),
      )
      expectDocument(view, expected.toJSON())
      expect(view.snapshot).not.toBe(initial.snapshot)
      const stale = await harness.cli([
        "run",
        "insertRowAfter",
        "--ref",
        view.document.content![1]!.content![0]!.$ref,
        "--snapshot",
        initial.snapshot,
      ])
      expect(stale.exitCode).toBe(1)
      expect(stale.stderr).toContain("stale_snapshot")
      const anchor = view.document.content![1]!.content![0]!.content![0]!.$ref
      const inserted = await harness.cli([
        "run",
        "insertColumnBefore",
        "--ref",
        anchor,
        "--args",
        JSON.stringify({ contentArgs: [{ text: "New" }, {}, {}] }),
      ])
      expect(inserted.exitCode, inserted.stderr).toBe(0)
      view = JSON.parse(inserted.stdout)
      const removed = await harness.cli([
        "run",
        "deleteColumn",
        "--ref",
        view.document.content![1]!.content![0]!.content![0]!.$ref,
      ])
      expect(removed.exitCode, removed.stderr).toBe(0)
      view = JSON.parse(removed.stdout)
      expectDocument(view, expected.toJSON())
      const cell = view.document.content![1]!.content![0]!.content![0]!.$ref
      const failed = await harness.cli(
        ["run-batch", "--file", "-"],
        JSON.stringify({
          calls: [
            { target: cell, operation: "deleteColumn" },
            { target: cell, operation: "clear" },
          ],
        }),
      )
      expect(failed.exitCode).toBe(1)
      for (const text of ["reference_invalidated", "callIndex=1", `ref=${cell}`])
        expect(failed.stderr).toContain(text)
      expect(JSON.parse((await harness.cli(["get"])).stdout)).toEqual(view)
    },
  )
  const finalCell = scenario.extend({ document: f.doc(f.p(), f.table(f.row(f.cell(f.p("Keep"))))) })
  finalCell(
    `CLI rejects final-row/final-column deletion (renamed=${renamed})`,
    async ({ harness }) => {
      const initial = JSON.parse((await harness.cli(["get"])).stdout),
        row = initial.document.content![1]!.content![0]
      for (const [operation, ref] of [
        ["remove", row.$ref],
        ["deleteColumn", row.content![0]!.$ref],
      ]) {
        const result = await harness.cli(["run", operation, "--ref", ref])
        expect(result.exitCode).toBe(1)
        expect(result.stderr).toContain("invalid_placement")
      }
      expect(JSON.parse((await harness.cli(["get"])).stdout)).toEqual(initial)
    },
  )
  const spanning = scenario.extend({
    document: f.doc(f.table(f.row(f.schema.node(f.b.cell, { colspan: 2 }, f.p("Spanning"))))),
  })
  spanning(
    `CLI structural commands reject spanning tables (renamed=${renamed})`,
    async ({ harness }) => {
      const initial = JSON.parse((await harness.cli(["get"])).stdout),
        row = initial.document.content![0]!.content![0]
      for (const [operation, ref] of [
        ["insertRowBefore", row.$ref],
        ["deleteColumn", row.content![0]!.$ref],
      ]) {
        const result = await harness.cli(["run", operation, "--ref", ref])
        expect(result.exitCode).toBe(1)
        expect(result.stderr).toContain("invalid_table")
      }
      expect(JSON.parse((await harness.cli(["get"])).stdout)).toEqual(initial)
    },
  )
}

const custom = tableFixture()
const rowBase = custom.nodeTools.find((tool) => tool.type === custom.b.row)!
if (!rowBase.create) throw Error("Missing row creator")
const rowCreator = rowBase.create
const row = defineNodeTool({
  type: custom.b.row,
  extends: rowBase,
  create: defineNodeCreation({
    input: z.strictObject({ label: z.string() }),
    execute(context, { label }) {
      return rowCreator.execute(context, { attrs: { note: label } })
    },
  }),
})
const customScenario = test.extend({
  document: custom.doc(custom.table(custom.row(custom.cell()))),
  nodeTools: custom.nodeTools.map((tool) => (tool === rowBase ? row : tool)),
})
customScenario(
  "CLI honors custom row creator schemas and per-cell JSON inputs",
  async ({ harness }) => {
    const initial = JSON.parse((await harness.cli(["get"])).stdout)
    const invalid = await harness.cli(["run", "insertRowAfter", "--ref", "@n2"])
    expect(invalid.exitCode).toBe(1)
    expect(invalid.stderr).toContain("invalid_arguments")
    expect(JSON.parse((await harness.cli(["get"])).stdout)).toEqual(initial)
    const result = await harness.cli([
      "run",
      "insertRowAfter",
      "--ref",
      "@n2",
      "--args",
      '{"args":{"label":"Custom"},"cellArgs":[{"attrs":{"note":{"__proto__":{"keep":true}}}}],"contentArgs":[{"text":"Created"}]}',
    ])
    expect(result.exitCode, result.stderr).toBe(0)
    const view = JSON.parse(result.stdout),
      created = view.document.content![0]!.content![1]
    expect(created.attrs.note).toBe("Custom")
    expect(created.content![0]!.attrs.note).toEqual(JSON.parse('{"__proto__":{"keep":true}}'))
    expect(created.content![0]!.content![0]!.content![0]!.text).toBe("Created")
  },
)
