import { createCore } from "@pmrest/core"
import { Schema } from "prosemirror-model"
import { EditorState } from "prosemirror-state"
import { expect, test, vi } from "vitest"
import { UnknownSchemaTypeError } from "@pmrest/core"
import { discoverySchema } from "../fixtures/discovery.js"

function coreFor(schema: Schema) {
  return createCore({ getState: () => EditorState.create({ schema }) })
}

test("discovery preserves declaration order and follows the current schema", () => {
  let state = EditorState.create({ schema: discoverySchema })
  const core = createCore({ getState: () => state })
  expect(core.readSchemaOverview()).toEqual({
    topNodeType: "article",
    resources: ["nodes", "marks"],
  })
  expect(core.listNodeTypes()).toEqual({
    nodes: [
      "article",
      "heading",
      "paragraph",
      "text",
      "mention",
      "panel",
      "code_block",
      "hard_break",
    ],
  })
  expect(core.listMarkTypes()).toEqual({ marks: ["strong", "link", "code"] })
  state = EditorState.create({
    schema: new Schema({ nodes: { doc: { content: "text*" }, text: {} } }),
  })
  expect(core.readSchemaOverview().topNodeType).toBe("doc")
  expect(core.listNodeTypes()).toEqual({ nodes: ["doc", "text"] })
  expect(core.listMarkTypes()).toEqual({ marks: [] })
  expect(() => core.readNodeType("paragraph")).toThrow(UnknownSchemaTypeError)
})

test("node details preserve placement rules and resolve mark groups and effective behavior", () => {
  const core = coreFor(discoverySchema)
  expect(core.readNodeType("article").contentExpression).toBe("heading block*")
  expect(core.readNodeType("article").allowedMarks).toEqual([])
  const paragraph = core.readNodeType("paragraph")
  expect(paragraph).toMatchObject({
    groups: ["block"],
    contentExpression: "inline*",
    marksExpression: "formatting",
    allowedMarks: ["strong", "link"],
    isBlock: true,
    isInline: false,
    isText: false,
    isTextblock: true,
    isLeaf: false,
    isAtom: false,
    selectable: true,
    draggable: false,
    whitespace: "normal",
    isolating: false,
  })
  expect(core.readNodeType("heading")).not.toHaveProperty("marksExpression")
  expect(core.readNodeType("heading").allowedMarks).toEqual(["strong", "link", "code"])
  expect(core.readNodeType("panel")).toMatchObject({
    isLeaf: false,
    isAtom: true,
    definingAsContext: true,
    definingForContent: true,
    isolating: true,
  })
  expect(core.readNodeType("code_block")).toMatchObject({
    marksExpression: "",
    allowedMarks: [],
    code: true,
    whitespace: "pre",
    selectable: false,
    draggable: true,
  })
  expect(core.readNodeType("mention")).toMatchObject({
    contentExpression: "",
    isInline: true,
    isLeaf: true,
    isAtom: true,
  })
  expect(core.readNodeType("hard_break").linebreakReplacement).toBe(true)
  expect(core.readNodeType("text").selectable).toBe(false)
})

test("mark details resolve default, empty, wildcard, and directional exclusions", () => {
  const core = coreFor(discoverySchema)
  expect(core.readMarkType("strong")).toEqual({
    name: "strong",
    tool: { status: "unregistered", operations: [], apply: null },
    groups: ["formatting"],
    attributes: {},
    excludedMarks: ["strong"],
    inclusive: true,
    spanning: true,
    code: false,
  })
  expect(core.readMarkType("link")).toMatchObject({
    excludesExpression: "",
    excludedMarks: [],
    inclusive: false,
    spanning: false,
    attributes: {
      href: {
        required: true,
        default: { kind: "none", value: null },
        validation: { kind: "type", expression: "string" },
      },
      title: {
        required: false,
        default: { kind: "json", value: null },
        validation: { kind: "none" },
      },
    },
  })
  expect(core.readMarkType("code")).toMatchObject({ excludedMarks: ["strong", "link"], code: true })
  const wildcard = coreFor(
    new Schema({
      nodes: { doc: { content: "text*", marks: "_" }, text: {} },
      marks: { all: { excludes: "_" }, other: {} },
    }),
  )
  expect(wildcard.readNodeType("doc").allowedMarks).toEqual(["all", "other"])
  expect(wildcard.readMarkType("all").excludedMarks).toEqual(["all", "other"])
})

test("attributes describe validators without calling them and flag lossy defaults", () => {
  const validate = vi.fn()
  const getter = vi.fn()
  const cycle: Record<string, unknown> = {}
  cycle.self = cycle
  const defaults = [
    undefined,
    NaN,
    Infinity,
    -0,
    1n,
    () => {},
    new Date(),
    cycle,
    { missing: undefined },
    new Array(1),
    Object.defineProperty({}, "value", { enumerable: true, get: getter }),
  ]
  const schema = new Schema({
    nodes: {
      doc: { content: "paragraph+" },
      paragraph: { content: "text*" },
      text: {},
      settings: {
        attrs: {
          required: { validate: "string|number" },
          custom: { default: null, validate },
          json: { default: { nested: [true, 42, null, "Ada"] } },
          ...Object.fromEntries(defaults.map((value, i) => [`lossy${i}`, { default: value }])),
        },
        toDOM: () => ["div"],
        customMetadata: { secret: true },
      },
    },
  })
  const detail = coreFor(schema).readNodeType("settings")
  expect(detail.attributes.required).toEqual({
    required: true,
    default: { kind: "none", value: null },
    validation: { kind: "type", expression: "string|number" },
  })
  expect(detail.attributes.custom).toEqual({
    required: false,
    default: { kind: "json", value: null },
    validation: { kind: "custom" },
  })
  for (let i = 0; i < defaults.length; i++) {
    expect(detail.attributes[`lossy${i}`]).toMatchObject({
      required: false,
      default: { kind: "unrepresentable" },
    })
  }
  expect(validate).not.toHaveBeenCalled()
  expect(getter).not.toHaveBeenCalled()
  expect(JSON.stringify(detail)).not.toMatch(/toDOM|customMetadata|secret/)
})

test("returned defaults are detached and unknown names cannot resolve prototype properties", () => {
  const core = coreFor(discoverySchema)
  const first = core.readNodeType("paragraph")
  const value = first.attributes.note!.default
  if (value.kind !== "json") throw new Error("Expected JSON default")
  const payload = value.value
  if (
    !payload ||
    typeof payload !== "object" ||
    Array.isArray(payload) ||
    !Array.isArray(payload.nested)
  )
    throw new Error("Expected nested array")
  payload.nested.push("changed")
  first.allowedMarks.push("changed")
  expect(core.readNodeType("paragraph").attributes.note!.default).toEqual({
    kind: "json",
    value: { nested: [true, null, "Ada"] },
  })
  expect(core.readNodeType("paragraph").allowedMarks).toEqual(["strong", "link"])
  for (const name of ["missing", "toString", "__proto__", ""]) {
    expect(() => core.readNodeType(name)).toThrow(UnknownSchemaTypeError)
    expect(() => core.readMarkType(name)).toThrow(UnknownSchemaTypeError)
  }
})

test("node and mark defaults preserve reserved JSON keys without sharing host objects", () => {
  const value = JSON.parse('{"__proto__":{"safe":true},"constructor":"value"}')
  const attrs = Object.fromEntries([["__proto__", { default: value }]])
  const schema = new Schema({
    nodes: { doc: { content: "text*", attrs }, text: {} },
    marks: { custom: { attrs } },
  })
  const core = coreFor(schema)
  for (const detail of [core.readNodeType("doc"), core.readMarkType("custom")]) {
    const attributeName = "__proto__"
    const descriptor = detail.attributes[attributeName]!
    expect(Object.hasOwn(detail.attributes, "__proto__")).toBe(true)
    expect(descriptor.default).toEqual({ kind: "json", value })
    if (descriptor.default.kind !== "json") throw new Error("Expected JSON")
    expect(descriptor.default.value).not.toBe(value)
    expect(Object.getPrototypeOf(detail.attributes)).toBe(Object.prototype)
  }
})

test("JSON-compatible proxy defaults are detached for node and mark discovery", () => {
  const source = { nested: [{ label: "Ada" }] }
  const attrs = { payload: { default: new Proxy(source, {}) } }
  const schema = new Schema({
    nodes: { doc: { content: "text*" }, text: {}, box: { attrs } },
    marks: { custom: { attrs } },
  })
  const core = coreFor(schema)
  for (const detail of [core.readNodeType("box"), core.readMarkType("custom")]) {
    const value = detail.attributes.payload!.default
    expect(value).toEqual({ kind: "json", value: source })
    if (value.kind !== "json") throw new Error("Expected JSON")
    const payload = value.value
    if (
      !payload ||
      typeof payload !== "object" ||
      Array.isArray(payload) ||
      !Array.isArray(payload.nested)
    )
      throw new Error("Expected nested array")
    const child = payload.nested[0]
    if (!child || typeof child !== "object" || Array.isArray(child))
      throw new Error("Expected object")
    child.label = "changed"
    expect(source.nested[0]!.label).toBe("Ada")
  }
})

test("discovery includes inherited required and defaulted attributes", () => {
  const attrs = Object.assign(
    Object.create({
      inheritedRequired: { validate: "string" },
      inheritedDefault: { default: "inherited" },
    }),
    { own: { default: null } },
  )
  const schema = new Schema({
    nodes: { doc: { content: "text*" }, text: {}, box: { attrs } },
    marks: { custom: { attrs } },
  })
  const core = coreFor(schema)
  for (const detail of [core.readNodeType("box"), core.readMarkType("custom")]) {
    expect(detail.attributes).toEqual({
      own: {
        required: false,
        default: { kind: "json", value: null },
        validation: { kind: "none" },
      },
      inheritedRequired: {
        required: true,
        default: { kind: "none", value: null },
        validation: { kind: "type", expression: "string" },
      },
      inheritedDefault: {
        required: false,
        default: { kind: "json", value: "inherited" },
        validation: { kind: "none" },
      },
    })
  }
})

test("discovery uses defaults captured by ProseMirror without invoking spec getters", () => {
  let counter = 0
  const readDefault = vi.fn(() => ++counter)
  const attrs = {
    serial: {
      get default() {
        return readDefault()
      },
    },
  }
  const schema = new Schema({
    nodes: { doc: { content: "text*" }, text: {}, box: { attrs } },
    marks: { custom: { attrs } },
  })
  const nodeDefault = schema.nodes.box.create().attrs.serial
  const markDefault = schema.marks.custom.create().attrs.serial
  readDefault.mockClear()
  const core = coreFor(schema)
  for (let i = 0; i < 2; i++) {
    expect(core.readNodeType("box").attributes.serial!.default).toEqual({
      kind: "json",
      value: nodeDefault,
    })
    expect(core.readMarkType("custom").attributes.serial!.default).toEqual({
      kind: "json",
      value: markDefault,
    })
  }
  expect(readDefault).not.toHaveBeenCalled()
})

test("empty node and mark group declarations describe no groups", () => {
  const schema = new Schema({
    nodes: { doc: { content: "text*", group: "" }, text: {} },
    marks: { custom: { group: "" } },
  })
  const core = coreFor(schema)
  expect(core.readNodeType("doc").groups).toEqual([])
  expect(core.readMarkType("custom").groups).toEqual([])
})
