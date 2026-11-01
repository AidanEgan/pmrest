import { expectDocument } from "../helpers/labeled-document.js"
import { expect, test } from "vitest"
import { Schema } from "prosemirror-model"
import { startHarness } from "../helpers/harness.js"
import { runProcess } from "../helpers/process.js"
import { schema, doc, p } from "../fixtures/documents.js"

test("invalid fixture documents fail before server startup", async () => {
  const invalid = schema.nodes.doc.create(null, schema.text("not a paragraph"))
  await expect(startHarness({ document: invalid, binary: "unused" })).rejects.toThrow(
    /Invalid content/,
  )
})

test("closing a harness releases its server and is idempotent", async () => {
  const harness = await startHarness({ document: doc(p("Temporary")), binary: "unused" })
  try {
    expect((await fetch(harness.url)).status).toBe(200)
  } finally {
    await harness.close()
  }
  await harness.close()
  await expect(fetch(harness.url)).rejects.toThrow()
})

test("the harness uses the supplied document's schema", async () => {
  const custom = new Schema({
    topNode: "article",
    nodes: { article: { content: "text*" }, text: {} },
  })
  const document = custom.node("article", null, [custom.text("Custom schema")])
  const harness = await startHarness({ document, binary: "unused" })
  try {
    expectDocument(await (await fetch(harness.url)).json(), document.toJSON())
  } finally {
    await harness.close()
  }
})

test("process failures preserve exit code and captured streams", async () => {
  const result = await runProcess(process.execPath, [
    "-e",
    'process.stdout.write("out");process.stderr.write("err");process.exit(3)',
  ])
  expect(result).toEqual({ exitCode: 3, stdout: "out", stderr: "err" })
})

test("stdin batches close their stream and preserve exact JSON input", async () => {
  const input = '{"__proto__":{"safe":true},"number":9007199254740993}'
  const result = await runProcess(
    process.execPath,
    [
      "-e",
      'let input="";process.stdin.setEncoding("utf8");process.stdin.on("data", chunk => input += chunk);process.stdin.on("end", () => process.stdout.write(input))',
    ],
    15_000,
    input,
  )
  expect(result).toEqual({ exitCode: 0, stdout: input, stderr: "" })
})

test("early process rejection while writing stdin remains an assertable failure", async () => {
  const result = await runProcess(
    process.execPath,
    ["-e", 'process.stderr.write("rejected");process.exit(3)'],
    15_000,
    "x".repeat(2 * 1024 * 1024),
  )
  expect(result).toEqual({ exitCode: 3, stdout: "", stderr: "rejected" })
})

test("harness instances isolate documents and release resources independently", async () => {
  const first = await startHarness({ document: doc(p("First")), binary: "unused" })
  try {
    const second = await startHarness({ document: doc(p("Second")), binary: "unused" })
    try {
      expect(first.url).not.toBe(second.url)
      expectDocument(await (await fetch(first.url)).json(), doc(p("First")).toJSON())
      await first.close()
      expectDocument(await (await fetch(second.url)).json(), doc(p("Second")).toJSON())
    } finally {
      await second.close()
    }
  } finally {
    await first.close()
  }
})

test("missing executables and timed-out processes fail the harness", async () => {
  await expect(runProcess(`${process.execPath}-missing`, [])).rejects.toThrow(/Could not execute/)
  await expect(
    runProcess(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], 100),
  ).rejects.toThrow(/Could not execute/)
})

test.skipIf(process.platform === "win32")(
  "timeouts terminate children that ignore SIGTERM",
  async () => {
    const script = [
      'process.on("SIGTERM", () => {})',
      'process.stdout.write("ready")',
      // Self-exit bounds this regression test even if forceful termination breaks.
      "setTimeout(() => process.exit(0), 5000)",
    ].join("; ")
    await expect(runProcess(process.execPath, ["-e", script], 1000)).rejects.toMatchObject({
      cause: { killed: true, signal: "SIGKILL", stdout: "ready" },
    })
  },
)
