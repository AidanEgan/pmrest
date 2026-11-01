import { Schema } from "prosemirror-model"
import { builders } from "prosemirror-test-builder"
import type { LabeledNode, ReadDocumentResponse } from "@pmrest/core/protocol"
import {
  createDocumentTool,
  createParagraphTool,
  createTextTool,
  createHeadingTool,
  createCodeBlockTool,
  createImageTool,
  createHardBreakTool,
  createHorizontalRuleTool,
} from "@pmrest/tools-basic/nodes"
import {
  createBoldTool,
  createItalicTool,
  createUnderlineTool,
  createStrikeTool,
  createInlineCodeTool,
  createLinkTool,
} from "@pmrest/tools-basic/marks"

export const defaultNames = {
  doc: "doc",
  paragraph: "paragraph",
  heading: "heading",
  codeBlock: "code_block",
  image: "image",
  hardBreak: "hard_break",
  horizontalRule: "horizontal_rule",
  bold: "bold",
  italic: "italic",
  underline: "underline",
  strike: "strike",
  inlineCode: "code",
  link: "link",
}
export const alternateNames = {
  doc: "article",
  paragraph: "body",
  heading: "title",
  codeBlock: "pre",
  image: "photo",
  hardBreak: "line_break",
  horizontalRule: "divider",
  bold: "strong",
  italic: "em",
  underline: "u",
  strike: "s",
  inlineCode: "monospace",
  link: "hyperlink",
}
export function basicDefinitions(names = defaultNames) {
  const schema = new Schema({
    topNode: names.doc,
    nodes: {
      [names.doc]: { content: "block+" },
      [names.paragraph]: { group: "block", content: "inline*", attrs: { note: { default: null } } },
      [names.heading]: {
        group: "block",
        content: "inline*",
        attrs: {
          level: {
            default: 1,
            validate(value: unknown) {
              if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 3)
                throw new Error("Expected heading level 1..3")
            },
          },
        },
      },
      [names.codeBlock]: {
        group: "block",
        content: "text*",
        marks: "",
        code: true,
        attrs: {
          language: {
            default: null,
            validate(value: unknown) {
              if (value !== null && value !== "ts" && value !== "js")
                throw new Error("Unsupported language")
            },
          },
        },
      },
      [names.image]: {
        group: "inline",
        inline: true,
        atom: true,
        attrs: {
          src: {
            validate(value: unknown) {
              if (typeof value !== "string" || !value.startsWith("/assets/"))
                throw new Error("Expected asset path")
            },
          },
          alt: { default: null, validate: "string|null" },
        },
      },
      [names.hardBreak]: { group: "inline", inline: true, selectable: false },
      [names.horizontalRule]: {
        group: "block",
        attrs: {
          style: {
            default: "plain",
            validate(value: unknown) {
              if (value !== "plain" && value !== "dashed") throw new Error("Unsupported rule style")
            },
          },
        },
      },
      text: { group: "inline" },
    },
    marks: {
      [names.bold]: {},
      [names.italic]: {},
      [names.underline]: {},
      [names.strike]: {},
      [names.inlineCode]: { code: true, excludes: "_" },
      [names.link]: {
        attrs: {
          href: {
            validate(value: unknown) {
              if (typeof value !== "string" || !value.startsWith("https://"))
                throw new Error("Expected HTTPS link")
            },
          },
          title: { default: null, validate: "string|null" },
        },
      },
    },
  })
  const nodeTools = [
    createDocumentTool(names.doc),
    createParagraphTool(names.paragraph),
    createTextTool(),
    createHeadingTool(names.heading),
    createCodeBlockTool(names.codeBlock),
    createImageTool(names.image),
    createHardBreakTool(names.hardBreak),
    createHorizontalRuleTool(names.horizontalRule),
  ]
  const markTools = [
    createBoldTool(names.bold),
    createItalicTool(names.italic),
    createUnderlineTool(names.underline),
    createStrikeTool(names.strike),
    createInlineCodeTool(names.inlineCode),
    createLinkTool(names.link),
  ]
  const built = builders(schema, {
    doc: { nodeType: names.doc },
    p: { nodeType: names.paragraph },
    h: { nodeType: names.heading },
    pre: { nodeType: names.codeBlock },
    img: { nodeType: names.image },
    br: { nodeType: names.hardBreak },
    hr: { nodeType: names.horizontalRule },
  })
  const build = {
    doc: built.doc!,
    p: built.p!,
    h: built.h!,
    pre: built.pre!,
    img: built.img!,
    br: built.br!,
    hr: built.hr!,
  }
  const document = () =>
    build.doc(
      build.p("hello hello"),
      build.h({ level: 2 }, "Title"),
      build.pre({ language: "ts" }, "const x = 1"),
      build.hr(),
    )
  return { names, schema, nodeTools, markTools, build, document }
}

export function basicNode(view: ReadDocumentResponse, type: string): LabeledNode {
  function find(node: LabeledNode): LabeledNode | undefined {
    if (node.type === type) return node
    for (const child of node.content ?? []) {
      const found = find(child)
      if (found) return found
    }
    return undefined
  }
  const found = find(view.document)
  if (!found) throw new Error(`Missing ${type}`)
  return found
}
