import { collab, receiveTransaction, sendableSteps } from "prosemirror-collab"
import { EditorState } from "prosemirror-state"
import { Step } from "prosemirror-transform"
import { expect, test } from "vitest"
import { schema } from "../../packages/example-app/src/document.js"
import { startExampleApp } from "../../packages/example-app/src/server.js"
import { closeServer } from "../helpers/harness.js"
import { buildCLI, runProcess } from "../helpers/process.js"

test("the CLI sees browser edits and the editor rebases over a concurrent CLI edit", async ({
  onTestFinished,
}) => {
  const server = await startExampleApp(0)
  onTestFinished(() => closeServer(server))
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("Expected a TCP address")
  const binary = await buildCLI()
  onTestFinished(binary.close)

  const url = new URL(`http://localhost:${address.port}/editor/sync`)
  const initial = await (await fetch(url)).json()
  url.searchParams.set("session", initial.session)
  let editor = EditorState.create({
    doc: schema.nodeFromJSON(initial.document),
    plugins: [collab({ clientID: "browser-test", version: initial.version })],
  })
  editor = editor.apply(editor.tr.insertText(" Browser edit.", editor.doc.content.size - 1))

  const remote = await runProcess(binary.binary, [
    "run",
    "prependChild",
    "--port",
    String(address.port),
    "--type",
    "paragraph",
    "--args",
    '{"text":"CLI edit."}',
  ])
  expect(remote.exitCode, remote.stderr).toBe(0)

  async function publishPending(expectedStatus: number) {
    const pending = sendableSteps(editor)
    if (!pending) throw new Error("Expected pending editor changes")
    url.searchParams.set("version", String(pending.version))
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clientID: pending.clientID, steps: pending.steps }),
    })
    expect(response.status).toBe(expectedStatus)
    const { changes }: { changes: { step: unknown; clientID: string }[] } = await response.json()
    editor = editor.apply(
      receiveTransaction(
        editor,
        changes.map(({ step }) => Step.fromJSON(schema, step)),
        changes.map(({ clientID }) => clientID),
      ),
    )
  }

  await publishPending(409)
  expect(editor.doc.firstChild?.textContent).toBe("CLI edit.")
  expect(editor.doc.lastChild?.textContent).toMatch(/Browser edit\.$/)
  await publishPending(200)
  expect(sendableSteps(editor)).toBeNull()

  const readback = await runProcess(binary.binary, [
    "get",
    "--port",
    String(address.port),
    "--pretty",
  ])
  expect(readback.exitCode, readback.stderr).toBe(0)
  expect(readback.stdout).toContain("CLI edit.")
  expect(readback.stdout).toContain("Browser edit.")

  const synced = await (await fetch(`http://localhost:${address.port}/editor/sync`)).json()
  expect(schema.nodeFromJSON(synced.document).eq(editor.doc)).toBe(true)
})
