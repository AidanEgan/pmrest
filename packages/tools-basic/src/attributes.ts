import * as z from "zod"

const recordShape = z.record(z.string(), z.unknown())
type AttributeValues = Record<string, z.infer<ReturnType<typeof z.json>>>

function isJSONValue(value: unknown, ancestors = new Set<object>()): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true
  if (typeof value === "number") return Number.isFinite(value)
  if (typeof value !== "object" || ancestors.has(value)) return false
  if (!Array.isArray(value) && !recordShape.safeParse(value).success) return false
  ancestors.add(value)
  try {
    const children = Array.isArray(value) ? Array.from(value) : Object.values(value)
    return children.every((child) => isJSONValue(child, ancestors))
  } finally {
    ancestors.delete(value)
  }
}

// Zod skips reserved record entries; validate their values without cloning away keys.
export const attributes = z.custom<AttributeValues>(
  (value) => recordShape.safeParse(value).success && isJSONValue(value),
)
