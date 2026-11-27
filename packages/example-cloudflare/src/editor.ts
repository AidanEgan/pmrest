import { baseKeymap, toggleMark } from "prosemirror-commands"
import { keymap } from "prosemirror-keymap"
import { EditorState } from "prosemirror-state"
import { EditorView } from "prosemirror-view"
import "prosemirror-view/style/prosemirror.css"
import { redo, undo, ySyncPlugin, yUndoPlugin } from "y-prosemirror"
import { WebsocketProvider } from "y-websocket"
import * as Y from "yjs"
import { schema } from "../../example-app/src/document"
import "../../example-app/src/style.css"

function mountEditor(container: HTMLElement, status: HTMLElement, buttons: HTMLButtonElement[]) {
  const doc = new Y.Doc()
  const endpoint = new URL("/sync", location.href)
  endpoint.protocol = location.protocol === "https:" ? "wss:" : "ws:"
  const provider = new WebsocketProvider(endpoint.href, "shared", doc, {
    connect: false,
    disableBc: true,
    // The server answers sync requests during idle periods.
    resyncInterval: 10_000,
  })
  const formats = [schema.marks.strong, schema.marks.em]
  let ready = false

  function showStatus(text: string, state: "working" | "ready") {
    status.textContent = text
    status.dataset.state = state
  }

  function updateToolbar(view: EditorView) {
    const { doc, selection, storedMarks } = view.state
    buttons.forEach((button, index) => {
      const mark = formats[index]
      const active = selection.empty
        ? Boolean(mark.isInSet(storedMarks ?? selection.$from.marks()))
        : doc.rangeHasMark(selection.from, selection.to, mark)
      button.disabled = !ready
      button.setAttribute("aria-pressed", String(active))
    })
  }

  const view = new EditorView(container, {
    state: EditorState.create({
      schema,
      plugins: [
        ySyncPlugin(doc.getXmlFragment("prosemirror")),
        yUndoPlugin(),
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
    editable: () => ready,
    attributes: { role: "textbox", "aria-label": "Document", "aria-multiline": "true" },
    dispatchTransaction(this: EditorView, transaction) {
      // The Yjs plugin dispatches while EditorView is still being constructed.
      this.updateState(this.state.apply(transaction))
      updateToolbar(this)
    },
  })

  buttons.forEach((button, index) => {
    button.addEventListener("mousedown", (event) => event.preventDefault())
    button.addEventListener("click", () => {
      toggleMark(formats[index])(view.state, view.dispatch)
      view.focus()
    })
  })
  provider.on("sync", (synced: boolean) => {
    if (!synced) return
    ready = true
    view.setProps({ editable: () => ready })
    updateToolbar(view)
    showStatus("Connected", "ready")
  })
  provider.on("status", ({ status }: { status: string }) => {
    if (status === "connected") showStatus("Syncing…", "working")
    else showStatus(ready ? "Offline · reconnecting…" : "Connecting…", "working")
  })
  provider.connect()
  window.addEventListener(
    "pagehide",
    (event) => {
      if (event.persisted) return
      provider.destroy()
      view.destroy()
      doc.destroy()
    },
    { once: false },
  )
}

const container = document.querySelector<HTMLElement>("#editor")
const status = document.querySelector<HTMLElement>("#status")
const bold = document.querySelector<HTMLButtonElement>("#bold")
const italic = document.querySelector<HTMLButtonElement>("#italic")
if (container && status && bold && italic) mountEditor(container, status, [bold, italic])
