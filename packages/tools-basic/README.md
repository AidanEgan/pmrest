# @pmrest/tools-basic

Optional editing tools for `@pmrest/core`. Node factories bind behavior to the
host's existing schema; they do not install nodes or marks. Register each type
you intend to edit or create, including `text` for text insertion/shorthand.

```ts
import { createCore } from "@pmrest/core"
import { createDocumentTool, createParagraphTool, createTextTool } from "@pmrest/tools-basic/nodes"

const core = createCore({
  getState: () => editorState,
  dispatchTransaction: (transaction) => {
    editorState = editorState.apply(transaction)
  },
  nodeTools: [createDocumentTool(), createParagraphTool(), createTextTool()],
})
core.dispatchOperations(
  [
    { target: "@n1", operation: "insertText", args: { edge: "end", text: "Hello" } },
    {
      target: "@d1",
      operation: "appendChild",
      args: { type: "paragraph", text: "Next paragraph" },
    },
  ],
  core.read(),
)
```

Factory arguments bind schema names, for example `createDocumentTool("article")`
and `createParagraphTool("body")`. Text construction uses the schema's special
text constructor. Receiver discovery and execution are available locally and
through the server/CLI.
Type-level discovery is included in existing schema drilldowns; see
[operation discovery](../core/README.md#operation-discovery).

## Factory collection

Every factory accepts an optional schema type name. Names bind directly to the
host's runtime schema: `createBoldTool("strong")`, `createItalicTool("em")`, or
`createCodeBlockTool("pre")` do not create aliases or install schema types.
Register only definitions whose types exist in the host schema.

| Factory                    | Default type      | Behavior                                                                                            |
| -------------------------- | ----------------- | --------------------------------------------------------------------------------------------------- |
| `createDocumentTool`       | `doc`             | Child creation and matched edits; no removal, siblings, or document creation                        |
| `createTextTool`           | `text`            | Special text construction, text edits/removal/marks; no attributes or children                      |
| `createParagraphTool`      | `paragraph`       | Generic textblock editing and creation                                                              |
| `createHeadingTool`        | `heading`         | Generic textblock editing/creation with the host's heading attributes and validators                |
| `createCodeBlockTool`      | `code_block`      | Text editing/creation; runtime content and mark permissions remain authoritative                    |
| `createBlockquoteTool`     | `blockquote`      | Generic block-container creation, attributes, wrapping/lifting, and conversion                      |
| `createImageTool`          | `image`           | Leaf creation/removal/attributes, siblings, exterior text insertion, inline marking when applicable |
| `createHardBreakTool`      | `hard_break`      | The same leaf operations for an inline break                                                        |
| `createHorizontalRuleTool` | `horizontal_rule` | Block-leaf creation/removal/attributes and siblings; no text insertion or mark application          |
| `createBoldTool`           | `bold`            | Generic mark application, occurrence attribute patches, and removal                                 |
| `createItalicTool`         | `italic`          | Generic mark behavior                                                                               |
| `createUnderlineTool`      | `underline`       | Generic mark behavior                                                                               |
| `createStrikeTool`         | `strike`          | Generic mark behavior                                                                               |
| `createInlineCodeTool`     | `code`            | Generic mark behavior, following the host's exclusions                                              |
| `createLinkTool`           | `link`            | Generic mark behavior, following the host's required attributes and link validation                 |

Heading and code-block factories reuse `genericNode`; mark factories reuse
`genericMark`. There are no built-in heading-level ranges, language lists, image
URL policies, or link URL policies. Define these through runtime schema attribute
validators or custom operations/creation/application handlers. A code block may
expose `applyMark` yet reject it if its schema disallows marks. Inline code removes
excluded marks only when the host's schema declares those exclusions.

Leaf presets remove `prependChild`, `appendChild`, and `replaceText`. Images and
hard breaks expose only `before`/`after` text edges; insertion must still be inside
an inline-content parent. An image type may be inline or block; whole image
marking requires an inline atom, and exterior text insertion beside a block image
fails rather than fitting text elsewhere. Horizontal rules use the block preset
with text insertion and mark application removed.

Definitions remain extensible. For example,
`defineNodeTool({ type: "title", extends: createHeadingTool("title"), operations: { remove: false } })`
removes heading deletion from both discovery and execution. Overrides replace the
whole operation/input schema, and creation/application can likewise be replaced
or disabled. Custom behavior never falls back to a hidden generic handler.
See the [node and mark definitions](../core/README.md#node-and-mark-definitions).

## Generic node behavior

`genericNode` is an unbound base for `defineNodeTool({ type, extends: genericNode })`.
Its inherited operations are:

| Operation                      | Arguments                                                                                        | Behavior                                                                                                               |
| ------------------------------ | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `setAttrs`                     | Attribute patch directly, e.g. `{ "note": "Reviewed" }`                                          | Reject undeclared names, validate the complete attributes, preserve omitted values, children, marks, and the reference |
| `remove`                       | `{}`                                                                                             | Remove exactly this occurrence; fail if its parent would need filler or normalization                                  |
| `insertBefore` / `insertAfter` | Node descriptor                                                                                  | Create a registered sibling                                                                                            |
| `prependChild` / `appendChild` | Node descriptor                                                                                  | Create a child of a non-atomic container                                                                               |
| `replaceText`                  | `{ "text": "Hi", "match"?: { "text": "Hello", "occurrence"?: 2, "before"?: "", "after"?: "" } }` | Replace whole text-only content or an exact match; never silently delete atoms                                         |
| `applyMark`                    | `{ "type": "link", "attrs"?: { "href": "/page" }, "match"?: { "text": "Hello" } }`               | Apply the requested registered mark; whole textblocks include inline atoms                                             |
| `insertText`                   | `{ "edge": "start" or "end" or "before" or "after", "text": "Hello" }`                           | Create text at a semantic edge inside inline content, inheriting marks at that point                                   |
| `wrap`                         | `{ "type": "blockquote", "args"?: {}, "targets"?: [{ "ref": "@n1" }] }`                          | Wrap this block or explicit contiguous siblings in one registered container                                            |
| `lift`                         | `{ "targets"?: [{ "ref": "@n1" }] }`                                                             | Lift blocks one level, splitting their parent when needed                                                              |
| `convertTo`                    | `{ "type": "heading", "args"?: { "attrs": { "level": 2 } } }`                                    | Change one block's type using the destination creator, retaining exact content and marks                               |

Document presets remove `remove`, sibling and structural block operations, and
disable creation of another document. Text presets remove attribute patches,
child insertion, and structural block operations. Leaf presets disable conversion.
Other schema types can derive the generic base and remove or override operations
as needed. Generic interior editing of atoms fails even for non-leaf atoms; an
application can explicitly override an operation to support its internal model.
Generic attribute updates and removal still work on atomic nodes.
`insertText` also supports atom `before`/`after` edges when the parent accepts
inline text; `start`/`end` remain unavailable for generic atom editing.

Attribute maps validate every JSON value, including values under reserved keys
such as `__proto__`. Cycles and non-JSON values are rejected before dispatch;
valid reserved keys are preserved rather than stripped.

Insertion/removal use exact replacement steps. They never lift, wrap, drop
content, or invent filler. Placement must satisfy the actual parent schema.
Removing the sole required paragraph therefore fails. Empty text insertion is a
successful no-op. A custom text creator's returned marks take precedence over
inherited insertion marks.

## Structural blocks

Register `createBlockquoteTool()` from `@pmrest/tools-basic/nodes` against a host
blockquote type (typically a block container with `content: "block+"`). It is an
opt-in generic container; the factory installs no schema. `wrap`, `lift`, and
`convertTo` are inherited by generic node definitions, including paragraphs,
headings, and code blocks. Definitions can override or disable them normally.

`wrap` and `lift` operate on the receiver alone unless `targets` supplies a
nonempty list of `{ ref }` selectors. The first must be the receiver; all targets
must be distinct, contiguous siblings in document order. They use the current
staged document. No positions, inferred selections, extra wrappers, or filler
are accepted. Wrapping creates exactly the requested container. Lifting moves
the selected blocks exactly one parent level, splitting that parent if needed;
its remaining children, attributes, and node marks are retained. A required
parent/outer-parent constraint can reject the lift.

Wrapping/conversion pass `args` (default `{}`) to the destination's registered
creator; discover its input using `get schema nodes TYPE`. Existing content is
supplied internally through `NodeCreationContext.source`: `{ kind: "wrap", nodes }`
or `{ kind: "convert", node }`. Custom creators must explicitly return the
preserved content; core rejects changed content or conversion node marks with
`content_not_preserved`. Disabled/missing creators fail normally. Preserved
children keep their marks/attributes and never rerun their own creators. This
also works for existing unregistered child types.

The generic creator rejects `text`/`content` arguments during structural creation.
For conversion, it preserves source attributes also declared by the destination,
patches supplied attributes, and uses destination defaults for new fields.
Source-only attributes are omitted. All resulting attributes, content, and marks
must pass the destination and parent schema; there is no stripping of marks,
hard-break/newline normalization, or inferred content transformation. Custom
creators own attribute policy and can require different arguments or reject
structural creation entirely.

The root and inline nodes cannot use structural block operations. Non-atomic,
non-leaf blocks can convert; opaque block atoms can wrap/lift only as whole nodes.
Generic structural operations cannot enter an atom or move/convert an existing
isolating node. A lift cannot cross an isolating parent. Wrapping or converting
ordinary blocks inside an isolating container is permitted.

Gap-preserving ProseMirror steps retain exact moved descendant references during
a batch. Removed or split wrappers lose their old label. A type-changing
conversion invalidates the old block label while retaining exact descendants;
same-type attribute conversion can retain the block. New wrappers and split
remainders are targetable after readback. A later invalid reference rolls back
the whole staged batch. Lists, tables, automatic fitting, and multi-level lifts
remain outside these operations.

## Text matching and marks

`replaceText` and `applyMark` accept an optional `match` selector. It uses nonempty,
exact, case-sensitive `text`; `occurrence` defaults to 1 and can select the Nth
non-overlapping qualifying match. Optional `before`/`after` strings constrain
immediate context in the same searchable run. Search joins adjacent text nodes
with different marks, but never crosses atoms (including hard breaks) or blocks,
and never reads atom internals or attributes. Unicode is matched exactly without
normalization. Missing matches fail with `match_not_found`; later batch calls
search the current staged text.

Without `match`, replacement supports a whole text node or a non-atomic textblock
containing only text. Empty replacement deletes text; nonempty replacement goes
through the registered text creator. It uses the first replaced text's marks
unless the creator supplies marks. Whole marking supports text, textblocks, and
inline atoms. It marks a non-leaf atom itself without changing internal content.
Empty marking targets fail with `not_applicable`; no stored-mark behavior is implied.

`genericMark` is an unbound base. Bind it to the host's existing schema types:

```ts
import { createBoldTool, createLinkTool } from "@pmrest/tools-basic/marks"

const boldTool = createBoldTool()
const linkTool = createLinkTool()
// Include these in createCore({ ..., markTools: [boldTool, linkTool] }).
core.dispatchOperation(
  {
    target: "@n1",
    operation: "applyMark",
    args: {
      type: "link",
      attrs: { href: "/page" },
      match: { text: "Hello", occurrence: 2 },
    },
  },
  core.read(),
)
```

The generic application input is `{ attrs?: attributeMap }`. Node `applyMark`
consumes `type` and `match`, and passes all remaining arguments to the requested
mark's application schema/handler. Custom applications can use their own input
and transformation. Missing or disabled application has no fallback; a receiver
can separately override or disable `applyMark`. Generic application checks every
parent's mark permissions and existing exclusions before constructing steps. If
the new mark excludes existing marks, ProseMirror removes them; if an existing
mark blocks the new mark, the call fails rather than marking only a subset.

Existing `@m` receivers inherit `setAttrs` (a direct attribute patch) and `remove`
(`{}`). Each affects that mark occurrence on one owner, including an atom, rather
than every equal mark in the document. Patches preserve omitted attributes and
validate complete values against the runtime schema, including reserved keys.
Custom definitions can override or disable either operation. A surviving exact
owner and mark retain continuity through attribute patches; splits/merges remain
conservative and lost labels fail on subsequent batch calls. Errors include
`application_not_available`, `mark_not_allowed`, `mark_excluded`, and the existing
argument/attribute errors. The concrete mark factories above inherit this behavior.

## Controlled creation

A descriptor has a required `type` and arguments for that type's registered
creator. The generic creator accepts optional `attrs` and either `text` or
`content`:

```json
{
  "type": "section",
  "content": [{ "type": "paragraph", "attrs": { "note": "New" }, "text": "Hello" }]
}
```

This requires a registered `section` tool, such as
`defineNodeTool({ type: "section", extends: genericNode })`, as well as paragraph
and text tools. Each child, including text shorthand, goes through its own
registered creation handler. Missing/disabled creators fail; generic behavior
does not run as fallback. Required attributes must be supplied or defaulted, and
the finished subtree must satisfy its schema. Text descriptors require nonempty
`text`. Use `content` for explicit atom initialization; text shorthand does not
enter atoms. Raw ProseMirror JSON fields such as `marks` are not accepted by the
generic creator.

Consumers can override `create` with `defineNodeCreation` and its own Zod schema.
For example a card creator can accept `{ owner }`, derive defaults, generate a
subtree, and reject direct status input. Custom arguments after `type` are passed
to that creator unchanged. A dedicated `approve` operation can coexist with
`setAttrs: false`; generic creation/removal are separate deliberate capabilities.

Creators receive the requested `type`, immediate parent `Node`, and insertion
`position`. For detached descendants, the parent is a construction shell whose
content is not finalized and `position` is null. Use
`createNode(type, args, { parent, position })` in node-operation or creation
contexts to delegate through registered creators. Returned nodes must have the
requested schema type and pass `check()`. Trusted custom creators may construct
their own subtrees; they own those semantics.

Errors distinguish `unregistered_type`, `creation_not_available`,
`invalid_creation_location`, `invalid_node_creation`, `invalid_attributes`,
`invalid_placement`, and ordinary argument/applicability errors. A later batch
failure discards staged edits. The host still owns final publication and plugins;
read the actual document after dispatch. Built-in creation and structural
operations expose results for aliases within the batch. For example, with
paragraph creation and editing registered:

```sh
pmrest run-batch --file - <<'JSON'
{
  "calls": [
    { "operation": "appendChild", "alias": "$p", "args": { "type": "paragraph" } },
    { "operation": "insertText", "target": "$p", "args": { "edge": "end", "text": "Hello" } }
  ]
}
JSON
```

List and table operations also expose named results and collections. See the
[output inventory](../../docs/batch-aliases.md#basic-operation-coverage).

## Remote receiver commands

```sh
pmrest get
pmrest get operations --ref '@n1'
pmrest run insertText --ref '@n1' --args '{"edge":"end","text":"Hello"}'
```

Remote single calls are one-element staged batches. Use returned labels for
subsequent requests. Snapshot is optional: omission uses the current document;
an explicitly supplied stale ID fails. `--type` supplies top-level `args.type`
for creation, conversion, wrapping, and mark application. The example registers document, paragraph,
heading, blockquote, text, mention, strong, and link definitions. The former named `insertText` export
and shipped `text.insert` tool have been removed. Custom application-wide behavior is registered as an operation on the actual
document definition. There is no named-tool fallback.

## Lists

Standard nested lists and optional task bindings are available from
`@pmrest/tools-basic/lists`. LT1 allows schema-defined item blocks and splitting
any direct textblock. See [list definitions and commands](LISTS.md) for
registration, `--range`, creator inputs, splitting, and reference semantics.

## Tables

TB1 foundations are available from `@pmrest/tools-basic/tables`: explicit role
bindings, registered creation, bounded unit-cell geometry, clearing, and header
conversion. TB2 adds creator-controlled unit-cell row/column insertion/removal.
TB3 adds merging/splitting and span-aware row/column edits. LT1 supports nested
tables when allowed by the host schema, with geometry and targeting scoped to
the affected table.
See [table definitions and commands](TABLES.md).
