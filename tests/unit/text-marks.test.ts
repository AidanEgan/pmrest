import { createCore } from "@pmrest/core"
import { createRequire } from "node:module"
import { Schema } from "prosemirror-model"
import type { Node } from "prosemirror-model"
import { EditorState } from "prosemirror-state"
import type { Transaction } from "prosemirror-state"
import { expect, test, vi } from "vitest"
import * as z from "zod"
import {
  defineMarkApplication,
  defineMarkTool,
  defineNodeCreation,
  defineNodeOperation,
  defineNodeTool,
  resolveMarkTargets,
  resolveTextMatch,
} from "@pmrest/core"
import type { MarkToolDefinition, NodeToolDefinition, OperationCall } from "@pmrest/core"
import { TextMatchSelectorSchema } from "@pmrest/core/protocol"
import {
  createDocumentTool,
  createParagraphTool,
  createTextTool,
  genericNode,
} from "@pmrest/tools-basic/nodes"
import { genericMark } from "@pmrest/tools-basic/marks"
import { labelDocument } from "../../packages/core/src/labeling.js"
import { createReferenceResolver } from "../../packages/core/src/references.js"

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { group: "block", content: "inline*" },
    code: { group: "block", content: "text*", marks: "" },
    card: { group: "block", atom: true, content: "paragraph+" },
    text: { group: "inline" },
    mention: { group: "inline", inline: true, atom: true, attrs: { label: { default: "hidden" } } },
    box: { group: "inline", inline: true, atom: true, content: "text*" },
    hard_break: { group: "inline", inline: true },
  },
  marks: {
    bold: {},
    link: {
      attrs: {
        href: { validate: "string" },
        title: { default: null, validate: "string|null" },
        payload: { default: null },
        ["__proto__"]: { default: "declared", validate: "string" },
      },
    },
    exclusive: { excludes: "_" },
    tag: { excludes: "", attrs: { id: { validate: "string" } } },
  },
})
const t = (text: string) => schema.text(text)
const bold = (text: string) => schema.text(text, [schema.mark("bold")])
const link = (text: string, href = "/old") =>
  schema.text(text, [schema.mark("link", { href, ["__proto__"]: "declared" })])
const p = (...children: Node[]) => schema.node("paragraph", null, children)
const doc = (...children: Node[]) => schema.node("doc", null, children)
const nodes = [
  createDocumentTool(),
  createParagraphTool(),
  createTextTool(),
  ...["code", "card", "mention", "box", "hard_break"].map((type) =>
    defineNodeTool({ type, extends: genericNode }),
  ),
]
const marks = ["bold", "link", "exclusive", "tag"].map((type) =>
  defineMarkTool({ type, extends: genericMark }),
)
function setup(
  document = doc(p(t("Hello world"))),
  nodeTools: readonly NodeToolDefinition[] = nodes,
  markTools: readonly MarkToolDefinition[] = marks,
) {
  let state = EditorState.create({ doc: document })
  const dispatch = vi.fn((tr: Transaction) => {
    state = state.apply(tr)
  })
  const core = createCore({
    getState: () => state,
    dispatchTransaction: dispatch,
    nodeTools,
    markTools,
  })
  return {
    core,
    dispatch,
    state: () => state,
    run: (target: string, operation: string, args: unknown = {}) =>
      core.dispatchOperation({ target, operation, args }, core.read()),
  }
}
function receiver(document: Node, ref = "@n1") {
  return createReferenceResolver(document, labelDocument(document).references).node({ ref })
}

test("matching joins formatting boundaries and maps Unicode text to ProseMirror positions", () => {
  const document = doc(p(t("a😀"), bold("é e"), t("\u0301 😀!")))
  const scope = receiver(document)
  const range = resolveTextMatch(scope, { text: "😀é e\u0301" })
  expect(document.textBetween(range.from, range.to)).toBe("😀é e\u0301")
  expect(range).toEqual({ from: 2, to: 8 })
  const second = resolveTextMatch(scope, { text: "😀", occurrence: 2 })
  expect(second).toEqual({ from: 9, to: 11 })
  expect(() => resolveTextMatch(receiver(doc(p(t("e\u0301")))), { text: "é" })).toThrow(
    expect.objectContaining({ code: "match_not_found" }),
  )
})

test("matches count non-overlapping qualifying occurrences with immediate context", () => {
  const scope = receiver(doc(p(t("aaaaaa"))))
  expect(resolveTextMatch(scope, { text: "aa", occurrence: 3 })).toEqual({ from: 5, to: 7 })
  expect(() => resolveTextMatch(scope, { text: "aa", occurrence: 4 })).toThrow()
  expect(resolveTextMatch(scope, { text: "aa", before: "a", after: "a" })).toEqual({
    from: 2,
    to: 4,
  })
  const context = receiver(
    doc(p(t("was approved yesterday; approved today; was approved yesterday"))),
  )
  const match = { text: "approved", before: "was ", after: " yesterday", occurrence: 2 }
  expect(resolveTextMatch(context, match)).toEqual({ from: 45, to: 53 })
  expect(() => resolveTextMatch(context, { ...match, before: "Was " })).toThrow()
})

test("search never crosses atoms, hard breaks, blocks, or searches atom attributes/descendants", () => {
  const document = doc(
    p(
      t("A"),
      schema.node("mention"),
      t("B"),
      schema.node("box", null, t("inside")),
      t("C"),
      schema.node("hard_break"),
      t("D"),
    ),
    p(t("E")),
    schema.node("card", null, p(t("secret"))),
  )
  const root = receiver(document, "@d1")
  for (const text of ["AB", "BC", "CD", "DE", "hidden", "inside", "secret"])
    expect(() => resolveTextMatch(root, { text })).toThrow(
      expect.objectContaining({ code: "match_not_found" }),
    )
  for (const ref of ["@n3", "@n5"])
    expect(() => resolveTextMatch(receiver(document, ref), { text: "inside" })).toThrow()
  expect(resolveTextMatch(root, { text: "E" }).to).toBeGreaterThan(1)
  expect(() => resolveTextMatch(root, { text: "B", before: "A" })).toThrow()
})

test("text match selectors reject offsets, empty queries, invalid occurrences, and extra keys", () => {
  for (const value of [
    { text: "" },
    { text: "x", occurrence: 0 },
    { text: "x", occurrence: 1.5 },
    { text: "x", occurrence: "2" },
    { text: "x", from: 1 },
    { text: "x", before: null },
  ])
    expect(TextMatchSelectorSchema.safeParse(value).success).toBe(false)
  expect(TextMatchSelectorSchema.parse({ text: "x" })).toEqual({ text: "x" })
})

test("replacement edits first/Nth matches and whole text/textblocks with explicit formatting semantics", () => {
  const h = setup(doc(p(t("Hello "), bold("world"), t(" world"))))
  h.run("@n1", "replaceText", { match: { text: "world", occurrence: 2 }, text: "earth" })
  expect(h.state().doc.textContent).toBe("Hello world earth")
  h.run("@n1", "replaceText", { match: { text: "world" }, text: "😀" })
  expect(h.state().doc.child(0).child(1).marks[0]!.type.name).toBe("bold")
  h.run("@n1", "replaceText", { text: "All" })
  expect(h.state().doc.textContent).toBe("All")
  h.run("@n2", "replaceText", { text: "" })
  expect(h.state().doc.child(0).childCount).toBe(0)
  h.run("@n1", "replaceText", { text: "New" })
  expect(h.state().doc.textContent).toBe("New")
})

test("replacement across formatting boundaries uses the first replaced text's marks", () => {
  const h = setup(doc(p(bold("Hel"), t("lo!"))))
  h.run("@n1", "replaceText", { match: { text: "Hello" }, text: "Hi" })
  expect(h.state().doc.child(0).child(0).toJSON()).toEqual({
    type: "text",
    text: "Hi",
    marks: [{ type: "bold" }],
  })
  expect(h.state().doc.child(0).child(1).text).toBe("!")
})

test("replacement refuses whole atom-containing targets and leaves the document unchanged", () => {
  const h = setup(doc(p(t("A"), schema.node("box", null, t("inside")), t("B"))))
  const initial = h.core.read()
  for (const [target, args] of [
    ["@n1", { text: "X" }],
    ["@n3", { text: "X" }],
    ["@n1", { match: { text: "AB" }, text: "X" }],
    ["@d1", { text: "X" }],
  ] as const)
    expect(() => h.run(target, "replaceText", args)).toThrow()
  expect(h.core.read()).toEqual(initial)
  expect(h.dispatch).not.toHaveBeenCalled()
  h.run("@n1", "replaceText", { match: { text: "A" }, text: "C" })
  expect(h.state().doc.child(0).child(1).textContent).toBe("inside")
})

test("replacement invokes the registered text creator, preserves its marks, and honors disabled creation", () => {
  const creator = vi.fn(({ state }: { state: EditorState }, { text }: { text: string }) =>
    state.schema.text(text.toUpperCase(), [state.schema.mark("bold")]),
  )
  const textTool = defineNodeTool({
    type: "text",
    extends: createTextTool(),
    create: defineNodeCreation({ input: z.strictObject({ text: z.string() }), execute: creator }),
  })
  const h = setup(undefined, [createParagraphTool(), textTool])
  h.run("@n1", "replaceText", { text: "hello" })
  expect(creator).toHaveBeenCalledOnce()
  expect(h.state().doc.child(0).child(0).text).toBe("HELLO")
  expect(h.state().doc.child(0).child(0).marks[0]!.type.name).toBe("bold")
  const disabled = setup(undefined, [
    createParagraphTool(),
    defineNodeTool({ type: "text", extends: createTextTool(), create: false }),
  ])
  expect(() => disabled.run("@n1", "replaceText", { text: "x" })).toThrow(
    expect.objectContaining({ code: "creation_not_available" }),
  )
  disabled.run("@n1", "replaceText", { text: "" })
})

test("mark application supports exact matches spanning formatting boundaries and whole text nodes", () => {
  const h = setup(doc(p(t("Hello "), bold("world"), t(" world"))))
  h.run("@n1", "applyMark", {
    type: "link",
    attrs: { href: "/hello" },
    match: { text: "lo world" },
  })
  const paragraph = h.state().doc.child(0)
  expect(paragraph.child(0).text).toBe("Hel")
  expect(paragraph.child(1).marks.map((m) => m.type.name)).toEqual(["link"])
  expect(paragraph.child(2).marks.map((m) => m.type.name)).toEqual(["bold", "link"])
  const plain = setup()
  plain.run("@n2", "applyMark", { type: "bold" })
  expect(plain.state().doc.child(0).child(0).marks[0]!.type.name).toBe("bold")
})

test.each(["mention", "box"])(
  "whole marking and mark operations treat %s as one opaque occurrence",
  (type) => {
    const inner = type === "box" ? [link("inside")] : undefined
    const atom = schema.node(type, null, inner)
    const h = setup(doc(p(t("A"), atom, t("B"))))
    h.run("@n3", "applyMark", { type: "bold" })
    expect(h.state().doc.child(0).child(1).marks[0]!.type.name).toBe("bold")
    expect(h.state().doc.child(0).child(1).content.eq(atom.content)).toBe(true)
    h.run("@m1", "remove")
    expect(h.state().doc.child(0).child(1).eq(atom)).toBe(true)
    h.run("@n1", "applyMark", { type: "link", attrs: { href: "/outer" } })
    expect(h.state().doc.child(0).child(1).marks[0]!.attrs.href).toBe("/outer")
    expect(h.state().doc.child(0).child(1).content.eq(atom.content)).toBe(true)
    const atomRef = h.core
      .read()
      .document.content![0]!.content!.find((node) => node.type === type)!.$ref
    expect(() => h.run(atomRef, "applyMark", { type: "bold", match: { text: "inside" } })).toThrow(
      expect.objectContaining({ code: "match_not_found" }),
    )
  },
)

test("generic applyMark invokes custom application validation and transformations", () => {
  const execute = vi.fn((context, args) => {
    expect(context.targets).toHaveLength(1)
    expect(context.targets[0].parent.type.name).toBe("paragraph")
    return context.state.tr.addMark(
      context.from,
      context.to,
      context.type.create({ href: `/safe/${args.slug}`, ["__proto__"]: "declared" }),
    )
  })
  const custom = defineMarkTool({
    type: "link",
    extends: genericMark,
    apply: defineMarkApplication({
      input: z.strictObject({ slug: z.string().regex(/^[a-z]+$/) }),
      execute,
    }),
  })
  const h = setup(undefined, nodes, [custom])
  expect(() => h.run("@n1", "applyMark", { type: "link", attrs: { href: "/bypass" } })).toThrow(
    expect.objectContaining({ code: "invalid_arguments" }),
  )
  expect(execute).not.toHaveBeenCalled()
  h.run("@n1", "applyMark", { type: "link", slug: "page" })
  expect(h.state().doc.child(0).child(0).marks[0]!.attrs.href).toBe("/safe/page")
  expect(execute).toHaveBeenCalledOnce()
})

test("both node permission and requested mark application permission are required", () => {
  const unregistered = setup(undefined, nodes, [])
  expect(() => unregistered.run("@n1", "applyMark", { type: "bold" })).toThrow(
    expect.objectContaining({ code: "unregistered_type" }),
  )
  const disabled = setup(undefined, nodes, [
    defineMarkTool({ type: "bold", extends: genericMark, apply: false }),
  ])
  expect(() => disabled.run("@n1", "applyMark", { type: "bold" })).toThrow(
    expect.objectContaining({ code: "application_not_available" }),
  )
  const restricted = setup(undefined, [
    defineNodeTool({ type: "paragraph", extends: genericNode, operations: { applyMark: false } }),
  ])
  expect(() => restricted.run("@n1", "applyMark", { type: "bold" })).toThrow(
    expect.objectContaining({ code: "operation_not_available" }),
  )
  expect(disabled.dispatch).not.toHaveBeenCalled()
  expect(restricted.dispatch).not.toHaveBeenCalled()
})

test("mark application rejects unknown/invalid attributes and unsupported whole receivers", () => {
  const h = setup()
  for (const attrs of [
    {},
    { href: 2 },
    { href: "/ok", other: true },
    { href: "/ok", payload: Object.fromEntries([["__proto__", 1n]]) },
  ])
    expect(() => h.run("@n1", "applyMark", { type: "link", attrs })).toThrow()
  expect(() => h.run("@d1", "applyMark", { type: "bold" })).toThrow(
    expect.objectContaining({ code: "not_applicable" }),
  )
  const empty = setup(doc(p()))
  expect(() => empty.run("@n1", "applyMark", { type: "bold" })).toThrow(
    expect.objectContaining({ code: "not_applicable" }),
  )
  const blockAtom = setup(doc(schema.node("card", null, p(t("inside")))))
  expect(() => blockAtom.run("@n1", "applyMark", { type: "bold" })).toThrow()
  expect(h.dispatch).not.toHaveBeenCalled()
})

test("mark permissions are checked across all targets without applying to an allowed subset", () => {
  const throughRoot = defineNodeTool({
    type: "doc",
    operations: {
      all: defineNodeOperation({
        input: z.strictObject({}),
        execute: (context) =>
          context.applyMark("bold", {}, { from: 0, to: context.state.doc.content.size }),
      }),
    },
  })
  const h = setup(doc(p(t("allowed")), schema.node("code", null, t("forbidden"))), [
    throughRoot,
    ...nodes.slice(1),
  ])
  expect(() => h.run("@d1", "all")).toThrow(expect.objectContaining({ code: "mark_not_allowed" }))
  expect(() => h.run("@n3", "applyMark", { type: "bold" })).toThrow(
    expect.objectContaining({ code: "mark_not_allowed" }),
  )
  expect(h.dispatch).not.toHaveBeenCalled()
  expect(h.state().doc.child(0).child(0).marks).toEqual([])
})

test("exclusions remove replaced marks and reject blocking marks without partial edits", () => {
  const h = setup(doc(p(bold("first"), t(" second"))))
  h.run("@n1", "applyMark", { type: "exclusive" })
  expect(
    h
      .state()
      .doc.child(0)
      .child(0)
      .marks.map((mark) => mark.type.name),
  ).toEqual(["exclusive"])
  const before = h.core.read()
  expect(() => h.run("@n1", "applyMark", { type: "bold" })).toThrow(
    expect.objectContaining({ code: "mark_excluded" }),
  )
  expect(h.core.read()).toEqual(before)
  const batch = setup(doc(p(bold("hello"))))
  expect(() =>
    batch.core.dispatchOperations(
      [
        { target: "@n1", operation: "applyMark", args: { type: "exclusive" } },
        { target: "@m1", operation: "remove", args: {} },
      ],
      batch.core.read(),
    ),
  ).toThrow(
    expect.objectContaining({
      index: 1,
      cause: expect.objectContaining({ code: "reference_invalidated" }),
    }),
  )
  expect(batch.dispatch).not.toHaveBeenCalled()
})

test("mark updates preserve omitted attributes, schema defaults, and reserved JSON keys", () => {
  const h = setup(doc(p(link("Hello"))))
  h.run(
    "@m1",
    "setAttrs",
    JSON.parse('{"__proto__":"updated","payload":{"__proto__":{"preserved":true}}}'),
  )
  const mark = h.state().doc.child(0).child(0).marks[0]!
  expect(mark.attrs.href).toBe("/old")
  expect(mark.attrs.title).toBeNull()
  expect(Object.getOwnPropertyDescriptor(mark.attrs, "__proto__")?.value).toBe("updated")
  expect(
    JSON.parse(JSON.stringify(h.core.read())).document.content[0].content[0].marks[0].attrs.payload,
  ).toEqual(JSON.parse('{"__proto__":{"preserved":true}}'))
  for (const attrs of [
    { unknown: true },
    { href: null },
    { title: 4 },
    { payload: Object.fromEntries([["__proto__", undefined]]) },
  ])
    expect(() => h.run("@m1", "setAttrs", attrs)).toThrow()
  h.run("@m1", "setAttrs", {})
})

test("updates and removal affect only one equal mark occurrence, including atom owners", () => {
  const h = setup(
    doc(
      p(
        link("A"),
        schema.node("mention", null, undefined, [
          schema.mark("link", { href: "/old", ["__proto__"]: "declared" }),
        ]),
        link("B"),
      ),
    ),
  )
  h.run("@m2", "setAttrs", { href: "/new" })
  expect(h.state().doc.child(0).child(0).marks[0]!.attrs.href).toBe("/old")
  expect(h.state().doc.child(0).child(1).marks[0]!.attrs.href).toBe("/new")
  expect(h.state().doc.child(0).child(2).marks[0]!.attrs.href).toBe("/old")
  h.run("@m2", "remove")
  expect(h.state().doc.child(0).child(0).marks).toHaveLength(1)
  expect(h.state().doc.child(0).child(1).marks).toHaveLength(0)
  expect(h.state().doc.child(0).child(2).marks).toHaveLength(1)
  const text = setup(doc(p(link("A")), p(link("B"))))
  text.run("@m1", "remove")
  expect(text.state().doc.child(0).child(0).marks).toHaveLength(0)
  expect(text.state().doc.child(1).child(0).marks).toHaveLength(1)
})

test("non-leaf atom mark patches and removal preserve internal marks and content", () => {
  const inner = p(
    schema.node("box", null, link("inside"), [
      schema.mark("link", { href: "/outer", ["__proto__"]: "declared" }),
    ]),
  )
  const h = setup(doc(inner))
  const content = inner.child(0).content
  h.run("@m1", "setAttrs", { href: "/new" })
  expect(h.state().doc.child(0).child(0).content.eq(content)).toBe(true)
  h.run("@m1", "remove")
  expect(h.state().doc.child(0).child(0).marks).toEqual([])
  expect(h.state().doc.child(0).child(0).content.eq(content)).toBe(true)
})

test("mark patches retain a surviving owner and mark label through sequential batch calls", () => {
  const h = setup(doc(p(t("A"), link("B"), t("C"))))
  h.core.dispatchOperations(
    [
      { target: "@m1", operation: "setAttrs", args: { href: "/new" } },
      { target: "@m1", operation: "setAttrs", args: { title: "Title" } },
      { target: "@n3", operation: "insertText", args: { edge: "end", text: "!" } },
      { target: "@m1", operation: "remove", args: {} },
    ],
    h.core.read(),
  )
  expect(h.state().doc.textContent).toBe("AB!C")
  expect(h.state().doc.child(0).child(0).marks).toEqual([])
  expect(h.dispatch).toHaveBeenCalledOnce()
})

test("patching one of multiple same-type marks preserves the other", () => {
  const h = setup(
    doc(p(schema.text("A", [schema.mark("tag", { id: "a" }), schema.mark("tag", { id: "b" })]))),
  )
  h.core.dispatchOperations(
    [
      { target: "@m1", operation: "setAttrs", args: { id: "c" } },
      { target: "@m1", operation: "remove", args: {} },
    ],
    h.core.read(),
  )
  expect(
    h
      .state()
      .doc.child(0)
      .child(0)
      .marks.map((mark) => mark.attrs.id),
  ).toEqual(["b"])
})

test("text splitting invalidates old node/mark labels and a later failure rolls back the whole batch", () => {
  const h = setup(doc(p(link("Hello world"))))
  const before = h.core.read()
  for (const target of ["@n2", "@m1"]) {
    const calls: OperationCall[] = [
      { target: "@n1", operation: "applyMark", args: { type: "bold", match: { text: "world" } } },
      { target, operation: "remove", args: {} },
    ]
    expect(() => h.core.dispatchOperations(calls, before)).toThrow(
      expect.objectContaining({
        index: 1,
        cause: expect.objectContaining({ code: "reference_invalidated" }),
      }),
    )
    expect(h.core.read()).toEqual(before)
  }
  expect(h.dispatch).not.toHaveBeenCalled()
})

test("mark patches that merge owners do not silently retarget the old mark label", () => {
  const h = setup(doc(p(link("A", "/a"), link("B", "/b"))))
  expect(() =>
    h.core.dispatchOperations(
      [
        { target: "@m1", operation: "setAttrs", args: { href: "/b" } },
        { target: "@m1", operation: "remove", args: {} },
      ],
      h.core.read(),
    ),
  ).toThrow(
    expect.objectContaining({
      index: 1,
      cause: expect.objectContaining({ code: "reference_invalidated" }),
    }),
  )
  expect(h.dispatch).not.toHaveBeenCalled()
})

test("later batch matching uses edited text and occurrence order in the current staged document", () => {
  const h = setup(doc(p(t("one one one"))))
  h.core.dispatchOperations(
    [
      { target: "@n1", operation: "replaceText", args: { text: "two", match: { text: "one" } } },
      {
        target: "@n1",
        operation: "applyMark",
        args: { type: "bold", match: { text: "one", occurrence: 2 } },
      },
      { target: "@n1", operation: "replaceText", args: { text: "three", match: { text: "two" } } },
    ],
    h.core.read(),
  )
  expect(h.state().doc.textContent).toBe("three one one")
  expect(h.state().doc.child(0).lastChild!.text).toBe("one")
  expect(h.state().doc.child(0).lastChild!.marks[0]!.type.name).toBe("bold")
  expect(h.dispatch).toHaveBeenCalledOnce()
})

test("internal mark ranges reject invalid bounds and partial or block atoms", () => {
  const document = doc(p(schema.node("box", null, t("inside"))))
  for (const range of [
    { from: 2, to: 3 },
    { from: 0, to: 100 },
    { from: 2, to: 1 },
    { from: 1.5, to: 2 },
  ])
    expect(() => resolveMarkTargets(document, range)).toThrow()
  const block = doc(schema.node("card", null, p(t("inside"))))
  expect(() => resolveMarkTargets(block, { from: 0, to: block.content.size })).toThrow()
})

test("matching and mark operations support hosts using CommonJS ProseMirror exports", () => {
  const require = createRequire(import.meta.url)
  const { Schema } = require("prosemirror-model")
  const { EditorState } = require("prosemirror-state")
  const hostSchema = new Schema({
    nodes: { doc: { content: "paragraph+" }, paragraph: { content: "text*" }, text: {} },
    marks: { bold: {}, link: { attrs: { href: {} } } },
  })
  let state = EditorState.create({
    doc: hostSchema.node("doc", null, hostSchema.node("paragraph", null, hostSchema.text("Hello"))),
  })
  const core = createCore({
    getState: () => state,
    nodeTools: [createParagraphTool(), createTextTool()],
    markTools: [
      defineMarkTool({ type: "link", extends: genericMark }),
      defineMarkTool({ type: "bold", extends: genericMark }),
    ],
    dispatchTransaction: (tr) => {
      state = state.apply(tr)
    },
  })
  core.dispatchOperation(
    { target: "@n1", operation: "applyMark", args: { type: "link", attrs: { href: "/a" } } },
    core.read(),
  )
  core.dispatchOperations(
    [
      { target: "@m1", operation: "setAttrs", args: { href: "/b" } },
      { target: "@m1", operation: "remove", args: {} },
      { target: "@n1", operation: "replaceText", args: { text: "Hi", match: { text: "Hello" } } },
      { target: "@n1", operation: "applyMark", args: { type: "bold" } },
    ],
    core.read(),
  )
  expect(state.doc.textContent).toBe("Hi")
  expect(state.doc.child(0).child(0).marks[0].type.name).toBe("bold")
})

test("merging equal marks invalidates the replaced occurrence without claiming duplicate continuity", () => {
  const document = doc(
    p(schema.text("A", [schema.mark("tag", { id: "a" }), schema.mark("tag", { id: "b" })])),
  )
  const h = setup(document)
  h.run("@m1", "setAttrs", { id: "b" })
  expect(
    h
      .state()
      .doc.child(0)
      .child(0)
      .marks.map((mark) => mark.attrs.id),
  ).toEqual(["b"])
  const batch = setup(document)
  expect(() =>
    batch.core.dispatchOperations(
      [
        { target: "@m1", operation: "setAttrs", args: { id: "b" } },
        { target: "@m1", operation: "remove", args: {} },
      ],
      batch.core.read(),
    ),
  ).toThrow(
    expect.objectContaining({
      index: 1,
      cause: expect.objectContaining({ code: "reference_invalidated" }),
    }),
  )
  expect(batch.dispatch).not.toHaveBeenCalled()
})
