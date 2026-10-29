import type { EditorState } from "prosemirror-state"
import {
  ListMarkTypesResponseSchema, ListNodeTypesResponseSchema, ReadDocumentResponseSchema,
  ReadMarkTypeResponseSchema, ReadNodeTypeResponseSchema, ReadSchemaOverviewResponseSchema,
} from "./protocol.js"
import type {
  ListMarkTypesResponse, ListNodeTypesResponse, ReadDocumentResponse,
  ReadMarkTypeResponse, ReadNodeTypeResponse, ReadSchemaOverviewResponse,
} from "./protocol.js"
import { describeAttributes, markTypeNames, nodeTypeNames, UnknownSchemaTypeError } from "./schema.js"

export { UnknownSchemaTypeError } from "./schema.js"

export interface Core {
  read(): ReadDocumentResponse
  readSchemaOverview(): ReadSchemaOverviewResponse
  listNodeTypes(): ListNodeTypesResponse
  listMarkTypes(): ListMarkTypesResponse
  readNodeType(name: string): ReadNodeTypeResponse
  readMarkType(name: string): ReadMarkTypeResponse
}

export function createCore({ getState }: { getState: () => EditorState }): Core {
  return {
    read() {
      return ReadDocumentResponseSchema.parse(getState().doc.toJSON())
    },
    readSchemaOverview() {
      return ReadSchemaOverviewResponseSchema.parse({
        topNodeType: getState().schema.topNodeType.name, resources: ["nodes", "marks"],
      })
    },
    listNodeTypes() {
      return ListNodeTypesResponseSchema.parse({ nodes: nodeTypeNames(getState().schema) })
    },
    listMarkTypes() {
      return ListMarkTypesResponseSchema.parse({ marks: markTypeNames(getState().schema) })
    },
    readNodeType(name) {
      const schema = getState().schema
      if (!Object.hasOwn(schema.nodes, name)) throw new UnknownSchemaTypeError("node", name)
      const type = schema.nodes[name]!
      const spec = type.spec
      const description: ReadNodeTypeResponse = {
        name, groups: spec.group ? spec.group.split(" ") : [], contentExpression: spec.content ?? "",
        ...(spec.marks === undefined ? {} : { marksExpression: spec.marks }),
        allowedMarks: markTypeNames(schema).filter((mark) => type.allowsMarkType(schema.marks[mark]!)),
        attributes: describeAttributes(type),
        isBlock: type.isBlock, isInline: type.isInline, isText: type.isText,
        isTextblock: type.isTextblock, isLeaf: type.isLeaf, isAtom: type.isAtom,
        selectable: !type.isText && spec.selectable !== false,
        draggable: !!spec.draggable, code: !!spec.code, whitespace: type.whitespace,
        isolating: !!spec.isolating,
        definingAsContext: !!(spec.defining || spec.definingAsContext),
        definingForContent: !!(spec.defining || spec.definingForContent),
        linebreakReplacement: !!spec.linebreakReplacement,
      }
      ReadNodeTypeResponseSchema.parse(description)
      // Defaults are already detached; Zod's clone would drop __proto__ keys.
      return description
    },
    readMarkType(name) {
      const schema = getState().schema
      if (!Object.hasOwn(schema.marks, name)) throw new UnknownSchemaTypeError("mark", name)
      const type = schema.marks[name]!
      const spec = type.spec
      const description: ReadMarkTypeResponse = {
        name, groups: spec.group ? spec.group.split(" ") : [], attributes: describeAttributes(type),
        ...(spec.excludes === undefined ? {} : { excludesExpression: spec.excludes }),
        excludedMarks: markTypeNames(schema).filter((mark) => type.excludes(schema.marks[mark]!)),
        inclusive: spec.inclusive !== false, spanning: spec.spanning !== false, code: !!spec.code,
      }
      ReadMarkTypeResponseSchema.parse(description)
      return description
    },
  }
}
