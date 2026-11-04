import {
  createTestCore as createCore,
  documentOperation,
  type DocumentOperationDefinition,
} from "../helpers/document-operations.js"
import { EditorState } from "prosemirror-state"
import { Step, StepResult } from "prosemirror-transform"
import { expect, test, vi } from "vitest"
import * as z from "zod"

import { insertText } from "../fixtures/document-operations.js"
import { doc, p, strong, markedDocument } from "../fixtures/documents.js"
import type { Node } from "prosemirror-model"

function setup(document: Node, documentOperations: readonly DocumentOperationDefinition[]) {
  let state = EditorState.create({ doc: document })
  const dispatch = vi.fn((transaction) => {
    state = state.apply(transaction)
  })
  const core = createCore({
    getState: () => state,
    documentOperations: [insertText, ...documentOperations],
    dispatchTransaction: dispatch,
  })
  return { core, dispatch, state: () => state }
}
const empty = z.strictObject({})
const removeFirst = documentOperation({
  name: "removeFirst",
  input: empty,
  execute: ({ state }) => state.tr.delete(0, state.doc.child(0).nodeSize),
})
const append = (ref: string, text = "!") => ({
  name: "text.insert",
  args: { at: { ref, edge: "end" }, text },
})

test("bulk insertion serializes its step once regardless of tracked node count", () => {
  const serialize = vi.fn()
  const bulk = documentOperation({
    name: "bulk",
    input: empty,
    execute: ({ state }) => {
      const transaction = state.tr.insert(
        0,
        Array.from({ length: 100 }, () => p("Inserted")),
      )
      const step = transaction.steps[0]!
      const original = step.toJSON.bind(step)
      step.toJSON = () => {
        serialize()
        return original()
      }
      return transaction
    },
  })
  const h = setup(doc(...Array.from({ length: 100 }, () => p("Original"))), [bulk])
  h.core.dispatchOperations(
    [{ name: "bulk", args: {} }, append("@n3")].map(({ name, args }) => ({
      operation: name,
      args,
    })),
    h.core.read(),
  )
  expect(serialize).toHaveBeenCalledTimes(1)
  expect(h.state().doc.childCount).toBe(200)
  expect(h.state().doc.child(101).textContent).toBe("Original!")
})

test("sibling insertion/deletion shifts surviving occurrences without relabeling", () => {
  const shared = p("A")
  const insert = documentOperation({
    name: "insert",
    input: empty,
    execute: ({ state }) => state.tr.insert(0, p("New")),
  })
  const h = setup(doc(shared, shared), [insert, removeFirst])
  h.core.dispatchOperations(
    [{ name: "insert", args: {} }, { name: "removeFirst", args: {} }, append("@n3")].map(
      ({ name, args }) => ({ operation: name, args }),
    ),
    h.core.read(),
  )
  expect(h.state().doc.toJSON()).toEqual(doc(p("A"), p("A!")).toJSON())
  expect(h.dispatch).toHaveBeenCalledTimes(1)
})

test("deleted references and descendants never bind to replacement content; failures roll back", () => {
  const replace = documentOperation({
    name: "replace",
    input: empty,
    execute: ({ state }) => state.tr.delete(0, state.doc.child(0).nodeSize).insert(0, p("A")),
  })
  const h = setup(doc(p("A"), p("B")), [replace])
  const initial = h.core.read()
  for (const ref of ["@n1", "@n2"]) {
    expect(() =>
      h.core.dispatchOperations(
        [{ name: "replace", args: {} }, append(ref)].map(({ name, args }) => ({
          operation: name,
          args,
        })),
        initial,
      ),
    ).toThrow(
      expect.objectContaining({
        index: 1,
        cause: expect.objectContaining({
          code: "reference_invalidated",
          ref,
          reason: "target_deleted",
        }),
      }),
    )
    expect(h.core.read()).toEqual(initial)
    expect(h.dispatch).not.toHaveBeenCalled()
  }
  h.core.dispatchOperations(
    [{ name: "replace", args: {} }, append("@n3")].map(({ name, args }) => ({
      operation: name,
      args,
    })),
    initial,
  )
  expect(h.state().doc.toJSON()).toEqual(doc(p("A"), p("B!")).toJSON())
})

test("mark-only text splitting invalidates ambiguous descendants but preserves the paragraph", () => {
  const format = documentOperation({
    name: "format",
    input: empty,
    execute: ({ state }) => state.tr.removeMark(2, 4, state.schema.marks.strong),
  })
  const inspect = documentOperation({
    name: "inspect",
    input: z.strictObject({ ref: z.string() }),
    execute: ({ state, refs }, { ref }) => {
      refs.mark({ ref })
      return state.tr
    },
  })
  const h = setup(doc(p(strong("Hello"))), [format, inspect])
  const initial = h.core.read()
  for (const call of [append("@n2"), { name: "inspect", args: { ref: "@m1" } }]) {
    expect(() =>
      h.core.dispatchOperations(
        [{ name: "format", args: {} }, call].map(({ name, args }) => ({ operation: name, args })),
        initial,
      ),
    ).toThrow(
      expect.objectContaining({
        index: 1,
        cause: expect.objectContaining({
          code: "reference_invalidated",
          reason: "target_ambiguous",
        }),
      }),
    )
  }
  h.core.dispatchOperations(
    [{ name: "format", args: {} }, append("@n1")].map(({ name, args }) => ({
      operation: name,
      args,
    })),
    initial,
  )
  expect(h.state().doc.textContent).toBe("Hello!")
})

test("mark removal preserves other marks on atoms despite shifted mark indexes", () => {
  const unbold = documentOperation({
    name: "unbold",
    input: empty,
    execute: ({ state, refs }) => {
      const target = refs.mark({ ref: "@m2" })
      return state.tr.removeNodeMark(target.owner.position!, target.mark)
    },
  })
  const unlink = documentOperation({
    name: "unlink",
    input: empty,
    execute: ({ state, refs }) => {
      const target = refs.mark({ ref: "@m3" })
      expect(target.index).toBe(0)
      return state.tr.removeNodeMark(target.owner.position!, target.mark)
    },
  })
  const h = setup(markedDocument(), [unbold, unlink])
  h.core.dispatchOperations(
    [
      { name: "unbold", args: {} },
      { name: "unlink", args: {} },
    ].map(({ name, args }) => ({ operation: name, args })),
    h.core.read(),
  )
  expect(h.state().doc.child(0).child(1).marks).toEqual([])
  expect(h.state().doc.child(0).child(0).marks).toHaveLength(1)
})

test("text merging invalidates both old occurrences", () => {
  const merge = documentOperation({
    name: "merge",
    input: empty,
    execute: ({ state }) => state.tr.removeMark(1, 3),
  })
  const h = setup(doc(p(strong("A"), "B")), [merge])
  for (const ref of ["@n2", "@n3"]) {
    expect(() =>
      h.core.dispatchOperations(
        [{ name: "merge", args: {} }, append(ref)].map(({ name, args }) => ({
          operation: name,
          args,
        })),
        h.core.read(),
      ),
    ).toThrow(
      expect.objectContaining({
        cause: expect.objectContaining({ ref, reason: "target_ambiguous" }),
      }),
    )
  }
})

test("attribute updates and text extension preserve unambiguous labels", () => {
  const attr = documentOperation({
    name: "attr",
    input: empty,
    execute: ({ state, refs }) =>
      state.tr.setNodeAttribute(refs.node({ ref: "@n1" }).position!, "note", "updated"),
  })
  const h = setup(doc(p("Hello")), [attr])
  h.core.dispatchOperations(
    [{ name: "attr", args: {} }, append("@n2"), append("@n2")].map(({ name, args }) => ({
      operation: name,
      args,
    })),
    h.core.read(),
  )
  expect(h.state().doc.child(0).attrs.note).toBe("updated")
  expect(h.state().doc.textContent).toBe("Hello!!")
})

test("explicit continuity preserves intentional replacement; malformed declarations fail", () => {
  for (const position of [0, 1]) {
    const replace = documentOperation({
      name: "replace",
      input: empty,
      execute: ({ state }) => ({
        transaction: state.tr.replaceWith(0, state.doc.child(0).nodeSize, p("Replaced")),
        referenceEffects: [{ kind: "node", ref: "@n1", position }],
      }),
    })
    const h = setup(doc(p("A")), [replace])
    if (position === 0) {
      h.core.dispatchOperations(
        [{ name: "replace", args: {} }, append("@n1")].map(({ name, args }) => ({
          operation: name,
          args,
        })),
        h.core.read(),
      )
      expect(h.state().doc.textContent).toBe("Replaced!")
    } else {
      expect(() =>
        h.core.dispatchOperations(
          [{ name: "replace", args: {} }].map(({ name, args }) => ({ operation: name, args })),
          h.core.read(),
        ),
      ).toThrow(
        expect.objectContaining({
          cause: expect.objectContaining({ code: "invalid_reference_effect" }),
        }),
      )
      expect(h.dispatch).not.toHaveBeenCalled()
    }
  }
})

test("unsupported custom steps fail staging even when they return a valid document", () => {
  class CustomStep extends Step {
    apply(document: Node) {
      return StepResult.ok(document)
    }
    invert() {
      return this
    }
    map() {
      return this
    }
    toJSON() {
      return { stepType: "custom" }
    }
  }
  const custom = documentOperation({
    name: "custom",
    input: empty,
    execute: ({ state }) => state.tr.step(new CustomStep()),
  })
  const h = setup(doc(p("A")), [custom])
  expect(() =>
    h.core.dispatchOperations(
      [{ name: "custom", args: {} }].map(({ name, args }) => ({ operation: name, args })),
      h.core.read(),
    ),
  ).toThrow(
    expect.objectContaining({
      cause: expect.objectContaining({ code: "unsupported_reference_tracking" }),
    }),
  )
  expect(h.dispatch).not.toHaveBeenCalled()
})

test("explicit mark continuity supports attribute changes without confusing neighboring marks", () => {
  const update = documentOperation({
    name: "update",
    input: empty,
    execute: ({ state, refs }) => {
      const old = refs.mark({ ref: "@m3" })
      const transaction = state.tr
        .removeNodeMark(old.owner.position!, old.mark)
        .addNodeMark(old.owner.position!, old.mark.type.create({ href: "/new" }))
      return {
        transaction,
        referenceEffects: [
          { kind: "mark", ref: "@m3", position: old.owner.position, markIndex: 1 },
        ],
      }
    },
  })
  const inspect = documentOperation({
    name: "inspect",
    input: empty,
    execute: ({ state, refs }) => {
      expect(refs.mark({ ref: "@m3" }).mark.attrs.href).toBe("/new")
      expect(refs.mark({ ref: "@m2" }).mark.type.name).toBe("strong")
      return state.tr
    },
  })
  const h = setup(markedDocument(), [update, inspect])
  h.core.dispatchOperations(
    [
      { name: "update", args: {} },
      { name: "inspect", args: {} },
    ].map(({ name, args }) => ({ operation: name, args })),
    h.core.read(),
  )
  expect(h.dispatch).toHaveBeenCalledTimes(1)
})

test("mark removal/re-addition does not resurrect a reference without explicit continuity", () => {
  const recreate = documentOperation({
    name: "recreate",
    input: empty,
    execute: ({ state, refs }) => {
      const old = refs.mark({ ref: "@m3" })
      return state.tr
        .removeNodeMark(old.owner.position!, old.mark)
        .addNodeMark(old.owner.position!, old.mark)
    },
  })
  const inspect = documentOperation({
    name: "inspect",
    input: empty,
    execute: ({ state, refs }) => {
      refs.mark({ ref: "@m3" })
      return state.tr
    },
  })
  const h = setup(markedDocument(), [recreate, inspect])
  expect(() =>
    h.core.dispatchOperations(
      [
        { name: "recreate", args: {} },
        { name: "inspect", args: {} },
      ].map(({ name, args }) => ({ operation: name, args })),
      h.core.read(),
    ),
  ).toThrow(
    expect.objectContaining({
      index: 1,
      cause: expect.objectContaining({ ref: "@m3", reason: "mark_removed" }),
    }),
  )
  expect(h.dispatch).not.toHaveBeenCalled()
})

test("continuity cannot resurrect a target invalidated by an earlier call", () => {
  const preserve = documentOperation({
    name: "preserve",
    input: empty,
    execute: ({ state }) => ({
      transaction: state.tr,
      referenceEffects: [{ kind: "node", ref: "@n1", position: 0 }],
    }),
  })
  const h = setup(doc(p("A"), p("B")), [removeFirst, preserve])
  expect(() =>
    h.core.dispatchOperations(
      [
        { name: "removeFirst", args: {} },
        { name: "preserve", args: {} },
      ].map(({ name, args }) => ({ operation: name, args })),
      h.core.read(),
    ),
  ).toThrow(
    expect.objectContaining({
      index: 1,
      cause: expect.objectContaining({ code: "invalid_reference_effect" }),
    }),
  )
  expect(h.dispatch).not.toHaveBeenCalled()
})

test("structural splits and joins invalidate affected container references", () => {
  const split = documentOperation({
    name: "split",
    input: empty,
    execute: ({ state }) => state.tr.split(2),
  })
  const join = documentOperation({
    name: "join",
    input: empty,
    execute: ({ state }) => state.tr.join(3),
  })
  for (const [document, tool] of [
    [doc(p("AB")), split],
    [doc(p("A"), p("B")), join],
  ] as const) {
    const h = setup(document, [tool])
    expect(() =>
      h.core.dispatchOperations(
        [{ name: tool.name, args: {} }, append("@n1")].map(({ name, args }) => ({
          operation: name,
          args,
        })),
        h.core.read(),
      ),
    ).toThrow(
      expect.objectContaining({
        cause: expect.objectContaining({ code: "reference_invalidated", ref: "@n1" }),
      }),
    )
    expect(h.dispatch).not.toHaveBeenCalled()
  }
})

test("container markup updates preserve the container and its carried descendants", () => {
  const markup = documentOperation({
    name: "markup",
    input: empty,
    execute: ({ state, refs }) => {
      const target = refs.node({ ref: "@n1" })
      return state.tr.setNodeMarkup(target.position!, undefined, { note: "updated" })
    },
  })
  const h = setup(doc(p("Hello")), [markup])
  h.core.dispatchOperations(
    [{ name: "markup", args: {} }, append("@n1"), append("@n2")].map(({ name, args }) => ({
      operation: name,
      args,
    })),
    h.core.read(),
  )
  expect(h.state().doc.textContent).toBe("Hello!!")
  expect(h.state().doc.child(0).attrs.note).toBe("updated")
})

test("document-wide continuity resolves destinations with linear lookup work", async () => {
  const { labelDocument } = await import("../../packages/core/src/labeling.js")
  const { createReferenceTracker } = await import("../../packages/core/src/reference-tracker.js")
  const document = doc(...Array.from({ length: 200 }, (_, index) => p(strong(String(index)))))
  const { references } = labelDocument(document)
  const tracker = createReferenceTracker(document, references)
  const effects = tracker.resolver(document).preserve(document)
  let positionReads = 0
  const measured = effects.map((effect) => ({
    ...effect,
    get position() {
      positionReads++
      return effect.position
    },
  }))
  tracker.advance(EditorState.create({ doc: document }).tr, measured)
  expect(positionReads).toBeLessThan(effects.length * 10)
  const lastRef = `@n${document.childCount * 2}`
  expect(tracker.resolver(document).node({ ref: lastRef }).node.text).toBe("199")
  expect(tracker.resolver(document).mark({ ref: "@m200" }).mark.type.name).toBe("strong")
})
