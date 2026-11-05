import { expect } from "vitest"
import { test } from "../helpers/integration.js"
import { generalizedFixture } from "../fixtures/generalized.js"
import { expectDocument } from "../helpers/labeled-document.js"
for (const renamed of [false, true]) {
  const f = generalizedFixture(renamed)
  const scenario = test.extend({
    document: f.doc(
      f.heading("Title"),
      f.table(
        f.row(
          f.cell(
            f.list(f.item(f.heading("Before"), f.p("split here"))),
            f.table(f.row(f.cell(f.p("Inner")))),
          ),
          f.cell(f.p("Peer")),
        ),
      ),
    ),
    nodeTools: f.nodeTools,
    markTools: f.markTools,
    basePath: renamed ? "/api/general/" : "/pmrest",
  })
  scenario(`generalized list and nested table CLI operations ${renamed}`, async ({ harness }) => {
    let view = JSON.parse((await harness.cli(["get"])).stdout)
    const heading = view.document.content[0]
    const wrapped = await harness.cli([
      "run",
      "wrapInList",
      "--type",
      f.b.bulletList,
      "--range",
      `${heading.$ref}..${heading.$ref}`,
    ])
    expect(wrapped.exitCode, wrapped.stderr).toBe(0)
    view = JSON.parse(wrapped.stdout)
    const outer = view.document.content[1],
      cell = outer.content[0].content[0],
      item = cell.content[0].content[0],
      inner = cell.content[1]
    const operations = await harness.cli(["get", "operations", "--ref", item.$ref])
    expect(operations.exitCode, operations.stderr).toBe(0)
    expect(
      JSON.parse(operations.stdout).tool.operations.map((op: { name: string }) => op.name),
    ).toContain("split")
    const edited = await harness.cli(
      ["run-batch", "--file", "-"],
      JSON.stringify({
        snapshot: view.snapshot,
        calls: [
          {
            target: item.$ref,
            operation: "split",
            args: { at: { match: { text: "here" }, edge: "before" } },
          },
          { target: inner.content[0].$ref, operation: "insertRowAfter" },
          {
            target: outer.content[0].content[1].$ref,
            operation: "setAttrs",
            args: { note: "peer" },
          },
        ],
      }),
    )
    expect(edited.exitCode, edited.stderr).toBe(0)
    view = JSON.parse(edited.stdout)
    const expected = f.doc(
      f.list(f.item(f.heading("Title"))),
      f.table(
        f.row(
          f.cell(
            f.list(f.item(f.heading("Before"), f.p("split ")), f.item(f.p("here"))),
            f.table(f.row(f.cell(f.p("Inner"))), f.row(f.cell())),
          ),
          f.schema.node(f.t.cell, { note: "peer" }, f.p("Peer")),
        ),
      ),
    )
    expectDocument(view, expected.toJSON())
    const stale = await harness.cli([
      "run",
      "setAttrs",
      "--ref",
      view.document.content![1]!.$ref,
      "--snapshot",
      "incorrect",
      "--args",
      "{}",
    ])
    expect(stale.exitCode).toBe(1)
    expect(stale.stderr).toContain("stale_snapshot")
    const outerNow = view.document.content![1]!,
      owner = outerNow.content![0]!.content![0]!,
      innerNow = owner.content![1]!
    const failed = await harness.cli(
      ["run-batch", "--file", "-"],
      JSON.stringify({
        calls: [
          { target: owner.$ref, operation: "clear" },
          { target: innerNow.content![0]!.$ref, operation: "insertRowAfter" },
        ],
      }),
    )
    expect(failed.exitCode).toBe(1)
    expect(failed.stderr).toContain("reference_invalidated")
    expect(JSON.parse((await harness.cli(["get"])).stdout)).toEqual(view)
  })
}
