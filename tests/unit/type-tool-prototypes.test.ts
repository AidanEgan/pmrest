import { createCore } from "@pmrest/core"
import { EditorState } from "prosemirror-state"
import { expect, test, vi } from "vitest"
import * as z from "zod"
import {
  defineMarkApplication,
  defineMarkOperation,
  defineMarkTool,
  defineNodeCreation,
  defineNodeOperation,
  resolveMarkTargets,
  defineNodeTool,
} from "@pmrest/core"
import type { NodeCreator, NodeCreationContext, ToolContext } from "@pmrest/core"
import { labelDocument } from "../../packages/core/src/labeling.js"
import { createReferenceResolver } from "../../packages/core/src/references.js"
import { createTypeToolRegistry } from "../../packages/core/src/type-tools.js"
import { doc, p, strong } from "../fixtures/documents.js"

const state = EditorState.create({ doc: doc(p(strong("Hello"))) })
const refs = createReferenceResolver(state.doc, labelDocument(state.doc).references)
const createNode = vi.fn<NodeCreator>()
const nodeContext = {
  state,
  refs,
  createNode,
  applyMark: () => state.tr,
  target: "@n1",
  receiver: refs.node({ ref: "@n1" }),
}
const markContext = { state, refs, target: "@m1", receiver: refs.mark({ ref: "@m1" }) }
const creationContext = {
  state,
  refs,
  type: state.schema.nodes.paragraph!,
  parent: refs.node({ ref: "@d1" }).node,
  createNode,
  position: 0,
}
const applicationContext = {
  state,
  refs,
  type: state.schema.marks.strong!,
  from: 1,
  to: 6,
  targets: resolveMarkTargets(state.doc, { from: 1, to: 6 }),
}
const empty = z.strictObject({})

test("node and mark helpers retain prototype getters for bindings, bases, operations, and lifecycle removal", () => {
  const nodeOperation = defineNodeOperation({ input: empty, execute: ({ state }) => state.tr })
  const markOperation = defineMarkOperation({ input: empty, execute: ({ state }) => state.tr })
  const nodeBase = defineNodeTool({
    operations: { setAttrs: nodeOperation, inherited: nodeOperation },
    create: defineNodeCreation({ input: empty, execute: ({ type }) => type.create() }),
  })
  const markBase = defineMarkTool({
    operations: { setAttrs: markOperation, inherited: markOperation },
    apply: defineMarkApplication({ input: empty, execute: ({ state }) => state.tr }),
  })
  class Paragraph {
    get type() {
      return "paragraph"
    }
    get description() {
      return "Restricted paragraph"
    }
    get extends() {
      return nodeBase
    }
    get operations() {
      return { setAttrs: false, custom: nodeOperation } satisfies NonNullable<
        typeof nodeBase.operations
      >
    }
    get create(): false {
      return false
    }
  }
  class Strong {
    get type() {
      return "strong"
    }
    get description() {
      return "Restricted mark"
    }
    get extends() {
      return markBase
    }
    get operations() {
      return { setAttrs: false, custom: markOperation } satisfies NonNullable<
        typeof markBase.operations
      >
    }
    get apply(): false {
      return false
    }
  }
  const paragraph = defineNodeTool(new Paragraph())
  const mark = defineMarkTool(new Strong())
  createCore({ getState: () => state, nodeTools: [paragraph], markTools: [mark] })
  const registry = createTypeToolRegistry(state.schema, [paragraph], [mark])
  const resolvedNode = registry.node("paragraph")!
  const resolvedMark = registry.mark("strong")!
  expect(resolvedNode.description).toBe("Restricted paragraph")
  expect(resolvedMark.description).toBe("Restricted mark")
  expect(Object.keys(resolvedNode.operations)).toEqual(["inherited", "custom"])
  expect(Object.keys(resolvedMark.operations)).toEqual(["inherited", "custom"])
  expect(resolvedNode.create).toBeUndefined()
  expect(resolvedMark.apply).toBeUndefined()
})

test("getter-defined removals override bases supplied as own fields", () => {
  const nodeBase = defineNodeTool({
    operations: {
      setAttrs: defineNodeOperation({ input: empty, execute: ({ state }) => state.tr }),
    },
  })
  const markBase = defineMarkTool({
    operations: {
      setAttrs: defineMarkOperation({ input: empty, execute: ({ state }) => state.tr }),
    },
  })
  class Paragraph {
    readonly type = "paragraph"
    readonly extends = nodeBase
    get operations() {
      return { setAttrs: false } satisfies NonNullable<typeof nodeBase.operations>
    }
  }
  class Strong {
    readonly type = "strong"
    readonly extends = markBase
    get operations() {
      return { setAttrs: false } satisfies NonNullable<typeof markBase.operations>
    }
  }
  const registry = createTypeToolRegistry(
    state.schema,
    [defineNodeTool(new Paragraph())],
    [defineMarkTool(new Strong())],
  )
  expect(Object.keys(registry.node("paragraph")!.operations)).toEqual([])
  expect(Object.keys(registry.mark("strong")!.operations)).toEqual([])
})

test("all operation and lifecycle helpers preserve private method receivers through registration", () => {
  const input = z.strictObject({ text: z.string() })
  class Insert {
    readonly input = input
    #prefix = "Hi "
    execute({ state }: ToolContext, { text }: z.output<typeof input>) {
      return state.tr.insertText(this.#prefix + text, 1)
    }
  }
  class Create {
    readonly input = input
    #prefix = "New "
    execute({ state, type }: NodeCreationContext, { text }: z.output<typeof input>) {
      return type.create(null, state.schema.text(this.#prefix + text))
    }
  }
  const insert = defineNodeOperation(new Insert())
  const markInsert = defineMarkOperation(new Insert())
  const create = defineNodeCreation(new Create())
  const apply = defineMarkApplication(new Insert())
  const args = input.parse({ text: "Ada" })
  expect(insert.execute(nodeContext, args)).toHaveProperty("doc.textContent", "Hi AdaHello")
  expect(markInsert.execute(markContext, args)).toHaveProperty("doc.textContent", "Hi AdaHello")
  expect(apply.execute(applicationContext, args)).toHaveProperty("doc.textContent", "Hi AdaHello")
  expect(create.execute(creationContext, args).textContent).toBe("New Ada")
  const registry = createTypeToolRegistry(
    state.schema,
    [defineNodeTool({ type: "paragraph", operations: { insert }, create })],
    [defineMarkTool({ type: "strong", operations: { insert: markInsert }, apply })],
  )
  expect(registry.node("paragraph")!.operations.insert!.execute(nodeContext, args)).toHaveProperty(
    "doc.textContent",
    "Hi AdaHello",
  )
  expect(registry.mark("strong")!.operations.insert!.execute(markContext, args)).toHaveProperty(
    "doc.textContent",
    "Hi AdaHello",
  )
  expect(registry.node("paragraph")!.create!.execute(creationContext, args).textContent).toBe(
    "New Ada",
  )
  expect(registry.mark("strong")!.apply!.execute(applicationContext, args)).toHaveProperty(
    "doc.textContent",
    "Hi AdaHello",
  )
})
