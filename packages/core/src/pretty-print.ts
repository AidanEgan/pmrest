import type { LabeledMark, LabeledNode, ReadDocumentResponse } from "./protocol.js"

function quote(value: string): string {
  return JSON.stringify(value).replace(
    /[\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/gu,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
  )
}

function describe({ $ref, type, attrs }: LabeledNode | LabeledMark): string {
  const name = /^[\w-]+$/u.test(type) ? type : quote(type)
  const label = attrs?.label
  return `${$ref} ${name}${typeof label === "string" && label.length ? ` label=${quote(label)}` : ""}`
}

export function formatPrettyDocument({ snapshot, document }: ReadDocumentResponse): string {
  const lines = [`snapshot ${quote(snapshot)}`]
  function visit(node: LabeledNode, indent: string) {
    let line = indent + describe(node)
    if (node.text !== undefined) line += ` ${quote(node.text)}`
    if (node.marks?.length) line += ` [${node.marks.map(describe).join(", ")}]`
    lines.push(line)
    for (const child of node.content ?? []) visit(child, `${indent}  `)
  }
  visit(document, "")
  return `${lines.join("\n")}\n`
}
