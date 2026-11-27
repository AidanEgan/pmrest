import { baseKeymap, lift, setBlockType, toggleMark, wrapIn } from "prosemirror-commands"
import { inputRules, undoInputRule, wrappingInputRule } from "prosemirror-inputrules"
import { keymap } from "prosemirror-keymap"
import type { MarkType, NodeType } from "prosemirror-model"
import { liftListItem, sinkListItem, splitListItem, wrapInList } from "prosemirror-schema-list"
import { type Command, EditorState } from "prosemirror-state"
import { EditorView } from "prosemirror-view"
import "prosemirror-view/style/prosemirror.css"
import { redo, undo, ySyncPlugin, yUndoPlugin } from "y-prosemirror"
import { WebsocketProvider } from "y-websocket"
import * as Y from "yjs"
import "../../example-app/src/style.css"
import "./editor.css"
import { schema, syncPath, syncRoom } from "./schema"

type Format = {
  command: Command
  active: (state: EditorState) => boolean
}

function markFormat(mark: MarkType): Format {
  return {
    command: toggleMark(mark),
    active({ doc, selection, storedMarks }) {
      return selection.empty
        ? Boolean(mark.isInSet(storedMarks ?? selection.$from.marks()))
        : doc.rangeHasMark(selection.from, selection.to, mark)
    },
  }
}

function insideBlock(type: NodeType) {
  return ({ selection: { $from, $to } }: EditorState) =>
    $from.blockRange($to, (node) => node.type === type) !== null
}

function toggleFormat(active: Format["active"], apply: Command, remove: Command): Format {
  return {
    active,
    command: (state, dispatch, view) => (active(state) ? remove : apply)(state, dispatch, view),
  }
}

const { heading, paragraph, blockquote, bullet_list, list_item } = schema.nodes
const headingAttrs = { level: 2 }
const formats: Record<string, Format> = {
  bold: markFormat(schema.marks.strong),
  italic: markFormat(schema.marks.em),
  heading: toggleFormat(
    ({ selection: { $from, $to } }) =>
      $from.sameParent($to) && $from.parent.hasMarkup(heading, headingAttrs),
    setBlockType(heading, headingAttrs),
    setBlockType(paragraph),
  ),
  blockquote: toggleFormat(insideBlock(blockquote), wrapIn(blockquote), (state, dispatch) => {
    const { $from, $to } = state.selection
    return $from.blockRange($to)?.parent.type === blockquote && lift(state, dispatch)
  }),
  "bullet-list": toggleFormat(
    insideBlock(bullet_list),
    wrapInList(bullet_list),
    liftListItem(list_item),
  ),
}

function mountEditor(container: HTMLElement, status: HTMLElement) {
  const buttons = Object.entries(formats).flatMap(([id, format]) => {
    const button = document.querySelector<HTMLButtonElement>(`#${id}`)
    return button ? [{ button, ...format }] : []
  })
  const doc = new Y.Doc()
  const endpoint = new URL(syncPath, location.href)
  endpoint.protocol = location.protocol === "https:" ? "wss:" : "ws:"
  const provider = new WebsocketProvider(endpoint.href, syncRoom, doc, {
    connect: false,
    disableBc: true,
    // The server answers sync requests during idle periods.
    resyncInterval: 10_000,
  })
  let ready = false

  function showStatus(text: string, state: "working" | "ready") {
    status.textContent = text
    status.dataset.state = state
  }

  function updateToolbar(view: EditorView) {
    for (const { button, active, command } of buttons) {
      button.disabled = !ready || !command(view.state)
      button.setAttribute("aria-pressed", String(active(view.state)))
    }
  }

  const view = new EditorView(container, {
    state: EditorState.create({
      schema,
      plugins: [
        ySyncPlugin(doc.getXmlFragment("prosemirror")),
        yUndoPlugin(),
        inputRules({ rules: [wrappingInputRule(/^- $/, bullet_list)] }),
        keymap({
          "Mod-b": toggleMark(schema.marks.strong),
          "Mod-i": toggleMark(schema.marks.em),
          "Mod-z": undo,
          "Mod-Shift-z": redo,
          "Mod-y": redo,
          Backspace: undoInputRule,
          Enter: splitListItem(list_item),
          Tab: sinkListItem(list_item),
          "Shift-Tab": liftListItem(list_item),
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

  for (const { button, command } of buttons) {
    button.addEventListener("mousedown", (event) => event.preventDefault())
    button.addEventListener("click", () => {
      command(view.state, view.dispatch, view)
      view.focus()
    })
  }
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
const mcpUrl = document.querySelector("#mcp-url")
if (mcpUrl) mcpUrl.textContent = new URL("/mcp", location.origin).href
if (container && status) mountEditor(container, status)
