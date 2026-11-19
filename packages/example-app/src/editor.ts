import { collab, getVersion, receiveTransaction, sendableSteps } from "prosemirror-collab"
import { baseKeymap, toggleMark } from "prosemirror-commands"
import { history, redo, undo } from "prosemirror-history"
import { keymap } from "prosemirror-keymap"
import type { MarkType } from "prosemirror-model"
import { EditorState } from "prosemirror-state"
import { Step } from "prosemirror-transform"
import { EditorView } from "prosemirror-view"
import "prosemirror-view/style/prosemirror.css"
import { schema } from "./document.js"
import "./style.css"

type InitialDocument = { session: string; version: number; document: unknown }
type EditorChanges = { changes: { clientID: string; step: unknown }[] }

const syncPath = "/editor/sync"
const status = document.querySelector("#status")!
const formats = [
  { button: document.querySelector<HTMLButtonElement>("#bold")!, mark: schema.marks.strong },
  { button: document.querySelector<HTMLButtonElement>("#italic")!, mark: schema.marks.em },
]

function setStatus(message: string, state: "working" | "ready" | "error") {
  if (status.textContent !== message) status.textContent = message
  status.setAttribute("data-state", state)
}

function markIsActive(state: EditorState, mark: MarkType) {
  const { selection, storedMarks } = state
  if (selection.empty) return Boolean(mark.isInSet(storedMarks ?? selection.$from.marks()))
  return state.doc.rangeHasMark(selection.from, selection.to, mark)
}

function updateToolbar(state: EditorState) {
  for (const { button, mark } of formats) {
    button.setAttribute("aria-pressed", String(markIsActive(state, mark)))
  }
}

function mountEditor(initial: InitialDocument) {
  let timer: number | undefined
  let syncing = false
  let stopped = false
  const url = new URL(syncPath, location.origin)
  url.searchParams.set("session", initial.session)

  const view = new EditorView(document.querySelector("#editor"), {
    state: EditorState.create({
      doc: schema.nodeFromJSON(initial.document),
      plugins: [
        collab({ version: initial.version, clientID: crypto.randomUUID() }),
        history(),
        keymap({
          "Mod-b": toggleMark(schema.marks.strong),
          "Mod-i": toggleMark(schema.marks.em),
          "Mod-z": undo,
          "Mod-Shift-z": redo,
          "Mod-y": redo,
        }),
        keymap(baseKeymap),
      ],
    }),
    attributes: { role: "textbox", "aria-label": "Document", "aria-multiline": "true" },
    dispatchTransaction(transaction) {
      view.updateState(view.state.apply(transaction))
      updateToolbar(view.state)
      if (transaction.docChanged) void sync()
    },
  })

  for (const { button, mark } of formats) {
    button.disabled = false
    button.addEventListener("mousedown", (event) => event.preventDefault())
    button.addEventListener("click", () => {
      toggleMark(mark)(view.state, view.dispatch)
      view.focus()
    })
  }

  async function sync() {
    if (syncing || stopped) return
    syncing = true
    window.clearTimeout(timer)
    let delay = 500
    try {
      const pending = sendableSteps(view.state)
      if (pending) setStatus("Syncing…", "working")
      url.searchParams.set("version", String(getVersion(view.state)))
      const response = await fetch(url, {
        ...(pending && {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            clientID: pending.clientID,
            steps: pending.steps.map((step) => step.toJSON()),
          }),
        }),
        signal: AbortSignal.timeout(5_000),
      })
      if (!response.ok && response.status !== 409) {
        if (response.status >= 500) throw new Error("Sync unavailable")
        stopped = true
        setStatus(
          response.status === 410
            ? "Server restarted. Copy any unsynced edits before reloading."
            : "Sync stopped. Copy any unsynced edits before reloading.",
          "error",
        )
        return
      }
      const { changes }: EditorChanges = await response.json()
      if (changes.length) {
        view.dispatch(
          receiveTransaction(
            view.state,
            changes.map(({ step }) => Step.fromJSON(schema, step)),
            changes.map(({ clientID }) => clientID),
            { mapSelectionBackward: true },
          ),
        )
      }
      if (sendableSteps(view.state)) delay = 0
      else setStatus("In sync", "ready")
    } catch {
      delay = 1_000
      setStatus("Reconnecting…", "working")
    } finally {
      syncing = false
      if (!stopped) timer = window.setTimeout(sync, delay)
    }
  }

  updateToolbar(view.state)
  void sync()
}

async function loadEditor() {
  const port = location.port || "80"
  if (port !== "3000") {
    document.querySelectorAll(".cli code").forEach((command) => {
      command.append(` --port ${port}`)
    })
  }
  try {
    const response = await fetch(syncPath, { signal: AbortSignal.timeout(5_000) })
    if (!response.ok) throw new Error("Document unavailable")
    mountEditor(await response.json())
  } catch {
    setStatus("Couldn’t load the document. Reload to retry.", "error")
  }
}

void loadEditor()
