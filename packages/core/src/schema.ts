import * as z from "zod"
import type { MarkType, NodeType, Schema } from "prosemirror-model"
import type { AttributeDefault, AttributeDescriptor } from "./protocol.js"
import { ToolError } from "./tools.js"

export class UnknownSchemaTypeError extends Error {
  constructor(
    readonly kind: "node" | "mark",
    readonly typeName: string,
  ) {
    super(`Unknown ${kind} type: ${typeName}`)
    this.name = "UnknownSchemaTypeError"
  }
}

export function nodeTypeNames(schema: Schema): string[] {
  const names: string[] = []
  schema.spec.nodes.forEach((name) => {
    names.push(name)
  })
  return names
}

export function markTypeNames(schema: Schema): string[] {
  const names: string[] = []
  schema.spec.marks.forEach((name) => {
    names.push(name)
  })
  return names
}

type JSONValue = Extract<AttributeDefault, { kind: "json" }>["value"]
type RuntimeAttribute = { hasDefault: boolean; default: unknown }

// Copy data properties rather than invoking toJSON/getters or cloning proxies.
function copyJSON(value: unknown, ancestors = new Set<object>()): JSONValue | undefined {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value
  if (typeof value === "number")
    return Number.isFinite(value) && !Object.is(value, -0) ? value : undefined
  if (typeof value !== "object" || ancestors.has(value)) return undefined
  const array = Array.isArray(value)
  if (array && Object.getPrototypeOf(value) !== Array.prototype) return undefined
  if (
    !array &&
    Object.getPrototypeOf(value) !== Object.prototype &&
    Object.getPrototypeOf(value) !== null
  )
    return undefined
  const keys = Reflect.ownKeys(value)
  if (
    array &&
    (keys.length !== value.length + 1 ||
      keys.some((key, index) => key !== (index === value.length ? "length" : String(index))))
  )
    return undefined
  ancestors.add(value)
  try {
    const entries: [string, JSONValue][] = []
    for (const key of keys) {
      if (array && key === "length") continue
      if (typeof key !== "string") return undefined
      const property = Object.getOwnPropertyDescriptor(value, key)!
      if (!property.enumerable || !("value" in property)) return undefined
      const copy = copyJSON(property.value, ancestors)
      if (copy === undefined) return undefined
      entries.push([key, copy])
    }
    return array ? entries.map(([, item]) => item) : Object.fromEntries(entries)
  } finally {
    ancestors.delete(value)
  }
}

function describeDefault(attribute: RuntimeAttribute): AttributeDefault {
  if (!attribute.hasDefault) return { kind: "none", value: null }
  try {
    const value = copyJSON(attribute.default)
    if (value !== undefined) return { kind: "json", value }
  } catch {
    // A revoked proxy or a throwing reflection trap cannot be represented.
  }
  return { kind: "unrepresentable", value: null }
}

function hasRuntimeAttributes(
  value: unknown,
): value is { attrs: Record<string, RuntimeAttribute> } {
  return z
    .object({
      attrs: z.record(z.string(), z.object({ hasDefault: z.boolean(), default: z.unknown() })),
    })
    .safeParse(value).success
}

export function assertKnownNodeAttributes(
  type: NodeType,
  values: Readonly<Record<string, unknown>>,
): void {
  assertKnownAttributes(type, values, "node")
}

export function assertKnownMarkAttributes(
  type: MarkType,
  values: Readonly<Record<string, unknown>>,
): void {
  assertKnownAttributes(type, values, "mark")
}

function assertKnownAttributes(
  type: NodeType | MarkType,
  values: Readonly<Record<string, unknown>>,
  kind: string,
): void {
  if (!hasRuntimeAttributes(type)) throw new TypeError("Invalid ProseMirror runtime attributes")
  for (const name of Object.keys(values)) {
    if (!Object.hasOwn(type.attrs, name)) {
      throw new ToolError(
        "invalid_attributes",
        `Unknown attribute ${name} for ${kind} ${type.name}`,
      )
    }
  }
}

export function describeAttributes(type: NodeType | MarkType): Record<string, AttributeDescriptor> {
  // shortcut: captured defaults require PM's internal table; replace when a public API exists.
  if (!hasRuntimeAttributes(type)) throw new TypeError("Invalid ProseMirror runtime attributes")
  const { attrs } = type
  return Object.fromEntries(
    Object.entries(attrs).map(([name, attribute]) => {
      const validate = type.spec.attrs?.[name]?.validate
      return [
        name,
        {
          required: !attribute.hasDefault,
          default: describeDefault(attribute),
          validation:
            typeof validate === "string"
              ? { kind: "type", expression: validate }
              : { kind: validate ? "custom" : "none" },
        },
      ]
    }),
  )
}
