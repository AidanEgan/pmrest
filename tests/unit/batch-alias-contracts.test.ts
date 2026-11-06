import { expect, test } from "vitest"
import * as z from "zod"
import { EditorState } from "prosemirror-state"
import { createCore, defineNodeOperation, defineNodeTool } from "@pmrest/core"
import {
  AliasSchema,
  AliasBindingsSchema,
  OperationCallSchema,
  NodeSelectorSchema,
  MarkSelectorSchema,
  PointSelectorSchema,
  OperationResultsSchema,
  ReadOperationsResponseSchema,
} from "../../packages/core/src/protocol.js"
import { createTypeToolRegistry } from "../../packages/core/src/type-tools.js"
import { schema } from "../fixtures/documents.js"

const results = {
  nodes: {
    node: { kind: "node", description: "Inserted node" },
    cells: { kind: "nodes" },
  },
  primary: "node",
} satisfies z.input<typeof OperationResultsSchema>

test("alias contracts accept scalar and collection bindings and reject conflicting forms", () => {
  for (const alias of ["$p1", "$_item", "$A"])
    expect(AliasSchema.safeParse(alias).success).toBe(true)
  for (const alias of ["$", "p1", "@n1", "$1", "$a-b", "$a b"])
    expect(AliasSchema.safeParse(alias).success).toBe(false)
  expect(OperationCallSchema.parse({ operation: "appendChild", alias: "$p1" }).alias).toBe("$p1")
  expect(
    OperationCallSchema.parse({ operation: "split", aliases: { left: "$l", cells: ["$c", null] } })
      .aliases,
  ).toEqual({ left: "$l", cells: ["$c", null] })
  for (const call of [
    { operation: "x", alias: "$a", aliases: {} },
    { operation: "x", alias: "@n1" },
    { operation: "x", aliases: { cells: [1] } },
    { operation: "x", aliases: { "": "$a" } },
  ])
    expect(OperationCallSchema.safeParse(call).success).toBe(false)
})

test("node and point selectors accept aliases while published discovery and mark selectors do not", () => {
  expect(NodeSelectorSchema.parse({ ref: "$p1" })).toEqual({ ref: "$p1" })
  expect(PointSelectorSchema.parse({ ref: "$p1", edge: "end" }).ref).toBe("$p1")
  expect(MarkSelectorSchema.safeParse({ ref: "$p1" }).success).toBe(false)
  expect(OperationCallSchema.parse({ operation: "insertText", target: "$p1" }).target).toBe("$p1")
  expect(ReadOperationsResponseSchema.shape.target.safeParse("$p1").success).toBe(false)
})

test("result metadata is validated, copied and frozen, inherited, replaced and disabled with handlers", () => {
  const metadata = structuredClone(results)
  const operation = defineNodeOperation({
    input: z.strictObject({}),
    results: metadata,
    execute: ({ state }) => state.tr,
  })
  const base = defineNodeTool({ operations: { create: operation, remove: operation } })
  metadata.nodes.node.description = "mutated"
  const inherited = defineNodeTool({ type: "paragraph", extends: base })
  const registry = createTypeToolRegistry(schema, [inherited], [])
  expect(registry.node("paragraph")!.operations.create!.results).toEqual(results)
  expect(Object.isFrozen(operation.results!.nodes.node)).toBe(true)
  expect(Object.isFrozen(operation.results!.nodes)).toBe(true)
  expect(Object.isFrozen(operation.results)).toBe(true)
  expect(registry.describeNode("paragraph", schema).operations[0]).toMatchObject({
    name: "create",
    results,
  })
  const changed = defineNodeTool({
    type: "paragraph",
    extends: base,
    operations: {
      create: defineNodeOperation({ input: z.strictObject({}), execute: ({ state }) => state.tr }),
      remove: false,
    },
  })
  const next = createTypeToolRegistry(schema, [changed], [])
  expect(next.node("paragraph")!.operations.create!.results).toBeUndefined()
  expect(next.node("paragraph")!.operations.remove).toBeUndefined()
  expect(next.describeNode("paragraph", schema).operations[0]).not.toHaveProperty("results")
  for (const invalid of [
    { nodes: {}, primary: "missing" },
    { nodes: { cells: { kind: "nodes" } }, primary: "cells" },
    { nodes: { "": { kind: "node" } } },
    { nodes: { node: { kind: "mark" } } },
  ]) {
    expect(OperationResultsSchema.safeParse(invalid).success).toBe(false)
    expect(() =>
      Reflect.apply(defineNodeOperation, undefined, [
        { input: z.strictObject({}), results: invalid, execute: () => undefined },
      ]),
    ).toThrow("Invalid operation result metadata")
  }
})

test("discovery remains ref-only and single-call execution rejects alias declarations", () => {
  const state = EditorState.create({ schema })
  let executions = 0
  let dispatches = 0
  const core = createCore({
    getState: () => state,
    dispatchTransaction: () => {
      dispatches++
    },
    nodeTools: [
      defineNodeTool({
        type: schema.topNodeType.name,
        operations: {
          create: defineNodeOperation({
            input: z.strictObject({}),
            results,
            execute: ({ state }) => {
              executions++
              return state.tr
            },
          }),
        },
      }),
    ],
  })
  expect(() => core.readOperations("$p1")).toThrow("Tool arguments failed validation")
  expect(() => core.dispatchOperation({ operation: "create", alias: "$p1" })).toThrow(
    "Alias declarations require dispatchOperations",
  )
  expect(executions).toBe(0)
  expect(dispatches).toBe(0)
  const first = core.readOperations().tool.operations[0]!
  first.results!.nodes.node!.description = "changed"
  expect(core.readOperations().tool.operations[0]!.results).toEqual(results)
})

test("reserved result names fail validation instead of disappearing", () => {
  const nodes = JSON.parse('{"__proto__":{"kind":"node"}}')
  for (const metadata of [{ nodes }, { nodes, primary: "__proto__" }]) {
    expect(OperationResultsSchema.safeParse(metadata).success).toBe(false)
    expect(() =>
      defineNodeOperation({
        input: z.strictObject({}),
        results: metadata,
        execute: ({ state }) => state.tr,
      }),
    ).toThrow("Invalid operation result metadata")
  }
  for (const aliases of [
    JSON.parse('{"__proto__":"$a"}'),
    JSON.parse('{"__proto__":["$a",null]}'),
  ]) {
    expect(AliasBindingsSchema.safeParse(aliases).success).toBe(false)
    expect(OperationCallSchema.safeParse({ operation: "create", aliases }).success).toBe(false)
  }
  for (const name of ["constructor", "toString"]) {
    const metadata = { nodes: { [name]: { kind: "node" } }, primary: name }
    expect(OperationResultsSchema.parse(metadata)).toEqual(metadata)
    expect(AliasBindingsSchema.parse({ [name]: "$a" })).toEqual({ [name]: "$a" })
  }
})
