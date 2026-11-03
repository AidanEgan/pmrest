import { createTestCore as createCore, documentOperation } from "../helpers/document-operations.js"
import { Schema } from "prosemirror-model"
import type { Node } from "prosemirror-model"
import { EditorState } from "prosemirror-state"
import { expect, expectTypeOf, test, vi } from "vitest"
import * as z from "zod"
import {
  resolveMarkTargets,
  defineMarkApplication,
  defineMarkOperation,
  defineMarkTool,
  defineNodeCreation,
  defineNodeOperation,
  defineNodeTool,
} from "@pmrest/core"
import type {
  MarkApplicationContext,
  MarkOperationContext,
  MarkToolDefinition,
  NodeCreator,
  NodeCreationContext,
  NodeOperation,
  NodeOperationContext,
  NodeToolDefinition,
} from "@pmrest/core"
import { createTypeToolRegistry } from "../../packages/core/src/type-tools.js"
import { labelDocument } from "../../packages/core/src/labeling.js"
import { createReferenceResolver } from "../../packages/core/src/references.js"
import { doc, p, schema, strong } from "../fixtures/documents.js"

const empty = z.strictObject({})
const nodeOperation = defineNodeOperation({
  input: empty,
  execute: ({ state }) => state.tr.insertText("node ", 1),
})
const markOperation = defineMarkOperation({
  input: empty,
  execute: ({ state }) => state.tr.insertText("mark ", 1),
})
const creation = defineNodeCreation({
  input: empty,
  execute: ({ type }) => type.create({ note: "created" }),
})
const application = defineMarkApplication({
  input: empty,
  execute: ({ state }) => state.tr.insertText("apply ", 1),
})
const handlerState = EditorState.create({ doc: doc(p(strong("Hello"))) })
const refs = createReferenceResolver(handlerState.doc, labelDocument(handlerState.doc).references)
const createNode = vi.fn<NodeCreator>()
const nodeContext = {
  state: handlerState,
  refs,
  createNode,
  applyMark: () => handlerState.tr,
  target: "@n1",
  receiver: refs.node({ ref: "@n1" }),
}
const markContext = {
  state: handlerState,
  refs,
  target: "@m1",
  receiver: refs.mark({ ref: "@m1" }),
}
const creationContext = {
  state: handlerState,
  refs,
  type: schema.nodes.paragraph!,
  parent: refs.node({ ref: "@d1" }).node,
  createNode,
  position: 0,
}
const applicationContext = {
  state: handlerState,
  refs,
  type: schema.marks.strong!,
  from: 1,
  to: 6,
  targets: resolveMarkTargets(handlerState.doc, { from: 1, to: 6 }),
}

test("operation helpers infer transformed arguments and distinguish receivers and lifecycle results", () => {
  const operation = defineNodeOperation({
    input: z.strictObject({ count: z.string().transform(Number) }),
    execute(context, args) {
      expectTypeOf(context).toEqualTypeOf<NodeOperationContext>()
      expectTypeOf(args).toEqualTypeOf<{ count: number }>()
      return { transaction: context.state.tr, referenceEffects: [] }
    },
  })
  expect(operation.input.parse({ count: "2" })).toEqual({ count: 2 })
  defineMarkOperation({
    input: z.strictObject({ href: z.string() }),
    execute(context, args) {
      expectTypeOf(context).toEqualTypeOf<MarkOperationContext>()
      expectTypeOf(args).toEqualTypeOf<{ href: string }>()
      return context.state.tr
    },
  })
  const create = defineNodeCreation({
    input: z.strictObject({ text: z.string() }),
    execute(context, args) {
      expectTypeOf(context).toEqualTypeOf<NodeCreationContext>()
      return context.type.create(null, context.state.schema.text(args.text))
    },
  })
  expectTypeOf<ReturnType<typeof create.execute>>().toEqualTypeOf<Node>()
  defineMarkApplication({
    input: z.strictObject({ href: z.string().url() }),
    execute(context, args) {
      expectTypeOf(context).toEqualTypeOf<MarkApplicationContext>()
      return context.state.tr.addMark(context.from, context.to, context.type.create(args))
    },
  })
})

test("node tools inherit unchanged operations, replace complete operations, and add or remove behavior", () => {
  const base = defineNodeTool({
    description: "Generic node",
    operations: { setAttrs: nodeOperation, remove: nodeOperation },
    create: creation,
  })
  const changed = defineNodeOperation({
    description: "Only notes can change",
    input: z.strictObject({ note: z.string().trim() }),
    execute: ({ state }, { note }) => state.tr.insertText(note, 1),
  })
  const paragraph = defineNodeTool({
    type: "paragraph",
    extends: base,
    operations: { setAttrs: changed, remove: false, custom: nodeOperation },
  })
  const registry = createTypeToolRegistry(schema, [paragraph], [])
  const resolved = registry.node("paragraph")!
  expect(resolved.description).toBe("Generic node")
  expect(Object.keys(resolved.operations)).toEqual(["setAttrs", "custom"])
  expect(resolved.operations.setAttrs!.description).toBe("Only notes can change")
  expect(resolved.operations.setAttrs!.input.parse({ note: " Hello " })).toEqual({ note: "Hello" })
  expect(() => resolved.operations.setAttrs!.input.parse({})).toThrow(z.ZodError)
  expect(
    resolved.operations.setAttrs!.execute(nodeContext, changed.input.parse({ note: " Hi " })),
  ).toHaveProperty("doc.textContent", "HiHello")
  expect(resolved.operations.custom!.execute(nodeContext, {})).toHaveProperty(
    "doc.textContent",
    "node Hello",
  )
  expect(resolved.create!.execute(creationContext, {}).attrs.note).toBe("created")
  expect(base.operations!.remove).toBeDefined()
  expect(
    createTypeToolRegistry(
      schema,
      [defineNodeTool({ type: "paragraph", extends: paragraph })],
      [],
    ).node("paragraph")!.operations.remove,
  ).toBeUndefined()
})

test("mark tools inherit, override, add, and remove operations independently of node tools", () => {
  const base = defineMarkTool({
    operations: { setAttrs: markOperation, remove: markOperation },
    apply: application,
  })
  const changed = defineMarkOperation({
    input: z.strictObject({ href: z.string() }),
    execute: ({ state }, { href }) => state.tr.insertText(href, 1),
  })
  const link = defineMarkTool({
    type: "link",
    extends: base,
    operations: { setAttrs: changed, remove: false, custom: markOperation },
  })
  const inherited = defineMarkTool({ type: "strong", extends: base })
  const registry = createTypeToolRegistry(schema, [], [link, inherited])
  expect(Object.keys(registry.mark("link")!.operations)).toEqual(["setAttrs", "custom"])
  expect(registry.mark("link")!.operations.setAttrs!.input.parse({ href: "/new" })).toEqual({
    href: "/new",
  })
  expect(
    registry.mark("link")!.operations.setAttrs!.execute(markContext, { href: "/new" }),
  ).toHaveProperty("doc.textContent", "/newHello")
  expect(registry.mark("strong")!.operations.remove!.execute(markContext, {})).toHaveProperty(
    "doc.textContent",
    "mark Hello",
  )
  expect(registry.mark("strong")!.apply!.execute(applicationContext, {})).toHaveProperty(
    "doc.textContent",
    "apply Hello",
  )
  expect(registry.node("link")).toBeUndefined()
})

test("creation and mark application can be overridden or disabled without later fallback", () => {
  const changedCreation = defineNodeCreation({
    input: z.strictObject({ status: z.literal("pending") }),
    execute: ({ type }, args) => type.create({ note: args.status }),
  })
  const changedApplication = defineMarkApplication({
    input: z.strictObject({ allowed: z.literal(true) }),
    execute: ({ state }) => state.tr.insertText("changed ", 1),
  })
  const nodeBase = defineNodeTool({ create: creation })
  const markBase = defineMarkTool({ apply: application })
  const disabledNode = defineNodeTool({ extends: nodeBase, create: false })
  const disabledMark = defineMarkTool({ extends: markBase, apply: false })
  const registry = createTypeToolRegistry(
    schema,
    [
      defineNodeTool({ type: "paragraph", extends: nodeBase, create: changedCreation }),
      defineNodeTool({ type: "mention", extends: disabledNode }),
    ],
    [
      defineMarkTool({ type: "link", extends: markBase, apply: changedApplication }),
      defineMarkTool({ type: "strong", extends: disabledMark }),
    ],
  )
  expect(
    registry.node("paragraph")!.create!.execute(creationContext, { status: "pending" }).attrs.note,
  ).toBe("pending")
  expect(registry.node("paragraph")!.create!.input.safeParse({}).success).toBe(false)
  expect(
    registry.mark("link")!.apply!.execute(applicationContext, { allowed: true }),
  ).toHaveProperty("doc.textContent", "changed Hello")
  expect(registry.mark("link")!.apply!.input.safeParse({}).success).toBe(false)
  expect(registry.node("mention")!.create).toBeUndefined()
  expect(registry.mark("strong")!.apply).toBeUndefined()
})

test("definitions and registries snapshot caller-owned tables, handlers, lifecycle fields, and arrays", () => {
  const operation = { ...nodeOperation }
  const create = { ...creation }
  const operations: Record<string, NodeOperation | false> = { original: operation }
  const base: NodeToolDefinition = { kind: "node", operations, create }
  const definition = { ...base, type: "paragraph" }
  const definitions = [definition]
  const registry = createTypeToolRegistry(schema, definitions, [])
  const helper = defineNodeTool({ type: "mention", extends: base })
  operation.execute = vi.fn(({ state }) => state.tr.insertText("mutated ", 1))
  operation.input = z.strictObject({})
  create.execute = vi.fn(({ type }) => type.create({ note: "mutated" }))
  definition.type = "text"
  operations.original = false
  operations.new = nodeOperation
  definitions.length = 0
  const resolved = registry.node("paragraph")!
  expect(Object.keys(resolved.operations)).toEqual(["original"])
  expect(resolved.operations.original!.execute(nodeContext, {})).toHaveProperty(
    "doc.textContent",
    "node Hello",
  )
  expect(resolved.operations.original!.input).toBe(empty)
  expect(resolved.create!.execute(creationContext, {}).attrs.note).toBe("created")
  const helperOperation = helper.operations!.original
  if (!helperOperation) throw new Error("Expected the snapshotted operation")
  expect(helperOperation.execute(nodeContext, {})).toHaveProperty("doc.textContent", "node Hello")
  expect(operation.execute).not.toHaveBeenCalled()
  expect(create.execute).not.toHaveBeenCalled()
  expect(helper.operations!.new).toBeUndefined()
  expect(registry.node("text")).toBeUndefined()
  expect(Object.isFrozen(helper)).toBe(true)
  expect(Object.isFrozen(resolved)).toBe(true)
  expect(Object.isFrozen(resolved.operations)).toBe(true)
  expect(Object.isFrozen(resolved.operations.original)).toBe(true)
  expect(Object.isFrozen(resolved.create)).toBe(true)
  expect(Reflect.set(resolved.operations, "original", false)).toBe(false)
})

test("reserved operation and schema names use own-property lookup", () => {
  const reserved = new Schema({
    nodes: { doc: { content: "text*" }, text: {}, ["__proto__"]: {} },
    marks: { toString: {} },
  })
  const registry = createTypeToolRegistry(
    reserved,
    [
      defineNodeTool({
        type: "__proto__",
        operations: { ["__proto__"]: nodeOperation, toString: nodeOperation },
      }),
    ],
    [defineMarkTool({ type: "toString", operations: { constructor: markOperation } })],
  )
  for (const name of ["__proto__", "toString"]) {
    expect(registry.node("__proto__")!.operations[name]!.execute(nodeContext, {})).toHaveProperty(
      "doc.textContent",
      "node Hello",
    )
  }
  for (const operation of Object.values(registry.mark("toString")!.operations)) {
    expect(operation.execute(markContext, {})).toHaveProperty("doc.textContent", "mark Hello")
  }
  expect(registry.node("constructor")).toBeUndefined()
  expect(
    createTypeToolRegistry(schema, [defineNodeTool({ type: "paragraph" })], []).node("paragraph")!
      .operations.toString,
  ).toBeUndefined()
  const removed = defineNodeTool({
    type: "__proto__",
    extends: defineNodeTool({ operations: { ["__proto__"]: nodeOperation } }),
    operations: { ["__proto__"]: false },
  })
  expect(
    Object.hasOwn(
      createTypeToolRegistry(reserved, [removed], []).node("__proto__")!.operations,
      "__proto__",
    ),
  ).toBe(false)
})

test("registration rejects duplicates and missing or unbound schema types without running handlers", () => {
  const state = EditorState.create({ doc: doc(p("Hello")) })
  const execute = vi.fn(({ state }: NodeOperationContext) => state.tr)
  const paragraph = defineNodeTool({
    type: "paragraph",
    operations: { custom: defineNodeOperation({ input: empty, execute }) },
  })
  const link = defineMarkTool({ type: "link" })
  expect(() => createCore({ getState: () => state, nodeTools: [paragraph, paragraph] })).toThrow(
    expect.objectContaining({ code: "duplicate_type_tool" }),
  )
  expect(() => createCore({ getState: () => state, markTools: [link, link] })).toThrow(
    expect.objectContaining({ code: "duplicate_type_tool" }),
  )
  for (const type of [undefined, "missing", "toString", "__proto__"]) {
    const binding = type === undefined ? {} : { type }
    expect(() =>
      createCore({ getState: () => state, nodeTools: [defineNodeTool(binding)] }),
    ).toThrow(expect.objectContaining({ code: "unknown_schema_type" }))
    expect(() =>
      createCore({ getState: () => state, markTools: [defineMarkTool(binding)] }),
    ).toThrow(expect.objectContaining({ code: "unknown_schema_type" }))
  }
  const core = createCore({ getState: () => state, nodeTools: [paragraph], markTools: [link] })
  expect({
    documentOperations: core.readOperations().tool.operations.map(({ name, description }) => ({
      name,
      ...(description === undefined ? {} : { description }),
    })),
  }).toEqual({ documentOperations: [] })
  expect(execute).not.toHaveBeenCalled()
})

test("custom card and mark definitions restrict inherited behavior under their own schema", () => {
  const customSchema = new Schema({
    nodes: {
      doc: { content: "approval_card+" },
      text: {},
      approval_card: { atom: true, attrs: { status: { default: "pending", validate: "string" } } },
    },
    marks: { review: { attrs: { reviewer: { validate: "string" } } } },
  })
  const approveExecute = vi.fn(({ state }: NodeOperationContext) => state.tr)
  const approve = defineNodeOperation({
    input: z.strictObject({ summary: z.string().min(1) }),
    execute: approveExecute,
  })
  const createPending = defineNodeCreation({
    input: z.strictObject({ status: z.literal("pending").default("pending") }),
    execute: ({ type }, args) => type.create(args),
  })
  const applyExecute = vi.fn(({ state }: MarkApplicationContext) => state.tr)
  const reviewApplication = defineMarkApplication({
    input: z.strictObject({ reviewer: z.string().min(1) }),
    execute: applyExecute,
  })
  const card = defineNodeTool({
    type: "approval_card",
    extends: defineNodeTool({ operations: { setAttrs: nodeOperation }, create: creation }),
    operations: { setAttrs: false, approve },
    create: createPending,
  })
  const review = defineMarkTool({
    type: "review",
    extends: defineMarkTool({ operations: { setAttrs: markOperation }, apply: application }),
    operations: { setAttrs: false },
    apply: reviewApplication,
  })
  const state = EditorState.create({ schema: customSchema })
  createCore({ getState: () => state, nodeTools: [card], markTools: [review] })
  const registry = createTypeToolRegistry(customSchema, [card], [review])
  expect(registry.node("approval_card")!.operations.setAttrs).toBeUndefined()
  expect(registry.node("approval_card")!.operations.approve!.input.safeParse({}).success).toBe(
    false,
  )
  expect(registry.node("approval_card")!.create!.input.parse({})).toEqual({ status: "pending" })
  expect(
    registry.node("approval_card")!.create!.input.safeParse({ status: "approved" }).success,
  ).toBe(false)
  expect(registry.mark("review")!.operations.setAttrs).toBeUndefined()
  expect(registry.mark("review")!.apply!.input.safeParse({}).success).toBe(false)
  expect(approveExecute).not.toHaveBeenCalled()
  expect(applyExecute).not.toHaveBeenCalled()
})

test("operation names are local to each node or mark definition", () => {
  const registry = createTypeToolRegistry(
    schema,
    [defineNodeTool({ type: "paragraph", operations: { custom: nodeOperation } })],
    [defineMarkTool({ type: "strong", operations: { custom: markOperation } })],
  )
  expect(registry.node("paragraph")!.operations.custom!.execute(nodeContext, {})).toHaveProperty(
    "doc.textContent",
    "node Hello",
  )
  expect(registry.mark("strong")!.operations.custom!.execute(markContext, {})).toHaveProperty(
    "doc.textContent",
    "mark Hello",
  )
})

test("cyclic and kind-incompatible inheritance is rejected at helpers and registration", () => {
  const node = { kind: "node", type: "paragraph" } satisfies NodeToolDefinition
  const mark = { kind: "mark", type: "link" } satisfies MarkToolDefinition
  Reflect.set(node, "extends", node)
  Reflect.set(mark, "extends", mark)
  expect(() => createTypeToolRegistry(schema, [node], [])).toThrow(/cycle/)
  expect(() => defineNodeTool(node)).toThrow(/cycle/)
  expect(() => createTypeToolRegistry(schema, [], [mark])).toThrow(/cycle/)
  expect(() => defineMarkTool(mark)).toThrow(/cycle/)
  const other = { kind: "node" } satisfies NodeToolDefinition
  Reflect.set(node, "extends", other)
  Reflect.set(other, "extends", node)
  expect(() => createTypeToolRegistry(schema, [node], [])).toThrow(/cycle/)
  Reflect.set(node, "extends", defineMarkTool({}))
  Reflect.set(mark, "extends", defineNodeTool({}))
  expect(() => createTypeToolRegistry(schema, [node], [])).toThrow(/incompatible base/)
  expect(() => createTypeToolRegistry(schema, [], [mark])).toThrow(/incompatible base/)
})

test("malformed type metadata, operation tables, and handlers fail before execution", () => {
  for (const [key, value] of [
    ["type", " "],
    ["description", 42],
    ["operations", null],
    ["operations", []],
    ["kind", "mark"],
    ["extends", null],
  ]) {
    const definition = { kind: "node", type: "paragraph" } satisfies NodeToolDefinition
    Reflect.set(definition, String(key), value)
    expect(() => createTypeToolRegistry(schema, [definition], [])).toThrow(
      expect.objectContaining({ code: "invalid_type_tool" }),
    )
  }
  expect(() => defineNodeTool({ operations: { " ": nodeOperation } })).toThrow(
    expect.objectContaining({ code: "invalid_operation" }),
  )
  for (const [key, value] of [
    ["input", null],
    ["execute", null],
    ["description", 42],
  ]) {
    const operation = { ...nodeOperation }
    Reflect.set(operation, String(key), value)
    expect(() => defineNodeOperation(operation)).toThrow(
      expect.objectContaining({ code: "invalid_operation" }),
    )
    expect(() =>
      createTypeToolRegistry(
        schema,
        [{ kind: "node", type: "paragraph", operations: { custom: operation } }],
        [],
      ),
    ).toThrow(expect.objectContaining({ code: "invalid_operation" }))
  }
  const invalidCreate = { ...creation }
  Reflect.set(invalidCreate, "execute", null)
  expect(() => defineNodeTool({ create: invalidCreate })).toThrow(
    expect.objectContaining({ code: "invalid_operation" }),
  )
  const invalidApply = { ...application }
  Reflect.set(invalidApply, "input", null)
  expect(() => defineMarkTool({ apply: invalidApply })).toThrow(
    expect.objectContaining({ code: "invalid_operation" }),
  )
})

test("definition helpers reject invalid runtime inputs and registration requires arrays", () => {
  for (const value of [null, undefined, false, 42, "node", []]) {
    expect(() => Reflect.apply(defineNodeTool, undefined, [value])).toThrow(
      expect.objectContaining({ code: "invalid_type_tool" }),
    )
    expect(() => Reflect.apply(defineMarkTool, undefined, [value])).toThrow(
      expect.objectContaining({ code: "invalid_type_tool" }),
    )
  }
  expect(() => Reflect.apply(defineNodeTool, undefined, [defineMarkTool({})])).toThrow(
    expect.objectContaining({ code: "invalid_type_tool" }),
  )
  expect(() => Reflect.apply(defineMarkTool, undefined, [defineNodeTool({})])).toThrow(
    expect.objectContaining({ code: "invalid_type_tool" }),
  )
  const state = EditorState.create({ doc: doc(p("Hello")) })
  for (const field of ["nodeTools", "markTools"]) {
    for (const value of [null, {}, "invalid"]) {
      expect(() =>
        Reflect.apply(createCore, undefined, [{ getState: () => state, [field]: value }]),
      ).toThrow(expect.objectContaining({ code: "invalid_type_tool" }))
    }
  }
})

test("schema replacement blocks document and node operations but preserves schema reads", () => {
  let state = EditorState.create({ doc: doc(p("Hello")) })
  const execute = vi.fn(({ state }: NodeOperationContext) => state.tr)
  const operation = defineNodeOperation({ input: empty, execute })
  const named = documentOperation({
    name: "custom",
    input: empty,
    execute: ({ state }) => state.tr,
  })
  const dispatchTransaction = vi.fn()
  const core = createCore({
    getState: () => state,
    dispatchTransaction,
    documentOperations: [named],
    nodeTools: [defineNodeTool({ type: "paragraph", operations: { custom: operation } })],
  })
  const snapshot = core.read().snapshot
  expect(core.createOperationTransaction({ operation: "custom", args: {} }, { snapshot }).doc).toBe(
    state.doc,
  )
  expect({
    documentOperations: core.readOperations().tool.operations.map(({ name, description }) => ({
      name,
      ...(description === undefined ? {} : { description }),
    })),
  }).toEqual({ documentOperations: [{ name: "custom" }] })
  expect(() =>
    core.createOperationTransaction({ operation: "paragraph.custom", args: {} }, { snapshot }),
  ).toThrow(expect.objectContaining({ code: "operation_not_available" }))
  expect(() =>
    core.createOperationTransaction({ operation: "setAttrs", args: {} }, { snapshot }),
  ).toThrow(expect.objectContaining({ code: "operation_not_available" }))
  expect(execute).not.toHaveBeenCalled()
  const replacement = new Schema({ nodes: schema.spec.nodes, marks: schema.spec.marks })
  state = EditorState.create({
    schema: replacement,
    doc: replacement.nodeFromJSON(state.doc.toJSON()),
  })
  const current = core.read()
  expect(current.document.type).toBe("doc")
  expect(core.readNodeType("paragraph").name).toBe("paragraph")
  expect(() =>
    core.createOperationTransaction(
      { operation: "custom", args: {} },
      { snapshot: current.snapshot },
    ),
  ).toThrow(expect.objectContaining({ code: "tool_schema_mismatch" }))
  expect(() =>
    core.dispatchOperations(
      [{ name: "custom", args: {} }].map(({ name, args }) => ({ operation: name, args })),
      { snapshot: current.snapshot },
    ),
  ).toThrow(expect.objectContaining({ code: "tool_schema_mismatch" }))
  expect(dispatchTransaction).not.toHaveBeenCalled()
  expect(createCore({ getState: () => state }).read().document.type).toBe("doc")
})
