import { Schema } from "prosemirror-model"
import { doc, markedDocument, p } from "./documents.js"
import { generalizedFixture } from "./generalized.js"

const f = generalizedFixture()
const strong = f.schema.mark("strong")
const checklist = f.doc(
  f.heading("Launch checklist ✓"),
  f.list(
    f.item(
      f.schema.node("paragraph", null, [
        f.schema.text("Review", [strong]),
        f.schema.text(" the plan"),
      ]),
      f.table(
        f.row(
          f.cell(f.schema.node("paragraph", null, f.schema.text("Approved", [strong]))),
          f.cell(),
        ),
      ),
    ),
    f.item(f.p("Ship")),
  ),
)

export const prettyDocuments = [
  {
    name: "a plain paragraph",
    document: doc(p("Hello Ada")),
    outline: `@d1 doc
  @n1 paragraph
    @n2 text "Hello Ada"
`,
  },
  {
    name: "a marked custom inline atom",
    document: markedDocument(),
    outline: `@d1 doc
  @n1 paragraph
    @n2 text "Hello " [@m1 strong]
    @n3 mention label="Ada" [@m2 strong, @m3 link]
`,
  },
  {
    name: "a list with a nested table and styled text",
    document: checklist,
    outline: `@d1 doc
  @n1 heading
    @n2 text "Launch checklist ✓"
  @n3 bullet_list
    @n4 list_item
      @n5 paragraph
        @n6 text "Review" [@m1 strong]
        @n7 text " the plan"
      @n8 table
        @n9 table_row
          @n10 table_cell
            @n11 paragraph
              @n12 text "Approved" [@m2 strong]
          @n13 table_cell
            @n14 paragraph
    @n15 list_item
      @n16 paragraph
        @n17 text "Ship"
`,
  },
] as const

const attachmentSchema = new Schema({
  nodes: {
    doc: { content: "paragraph+" },
    paragraph: { content: "inline*" },
    attachment: {
      inline: true,
      group: "inline",
      atom: true,
      attrs: { label: { default: "" }, preview: { default: undefined } },
    },
    text: { group: "inline" },
  },
  marks: { annotation: { attrs: { label: {}, created: {} } } },
})

function attachmentDocument(text: string, preview?: unknown) {
  return attachmentSchema.node("doc", null, [
    attachmentSchema.node("paragraph", null, [
      attachmentSchema.node("attachment", { label: "Report", preview }, undefined, [
        attachmentSchema.mark("annotation", { label: "Reviewed", created: new Date(0) }),
      ]),
    ]),
    attachmentSchema.node("paragraph", null, attachmentSchema.text(text)),
  ])
}

export function cyclicPreviewDocument(text: string) {
  const preview: { parent?: unknown } = {}
  preview.parent = preview
  return attachmentDocument(text, preview)
}

export const runtimeAttributesDocument = {
  document: attachmentDocument("Visible"),
  outline: `@d1 doc
  @n1 paragraph
    @n2 attachment label="Report" [@m1 annotation label="Reviewed"]
  @n3 paragraph
    @n4 text "Visible"
`,
}
