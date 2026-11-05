# List and table tools

Status: **L1-L3 and TB1-TB3 implemented**. This follows completed
[T1-T8](tool-extensions.md#implementation-milestones) and
[single invocation model SI1-SI4](single-invocation-model.md).
Standard list factories, optional task bindings, inclusive sibling ranges,
`--range`, and list operations are implemented. See the
[list guide](../packages/tools-basic/LISTS.md) for the public API and examples.
Table foundations TB1 are implemented in `@pmrest/tools-basic/tables`; see the
[table guide](../packages/tools-basic/TABLES.md). Unit-cell row/column editing (TB2) is implemented. Merged cells and span-aware
operations (TB3) are implemented.

## Decisions and compatibility

The supplied basic list tools target the standard ProseMirror model: separate
list containers and list items. This is the agreed initial model. ProseKit's
single-node list implementation is a custom schema, not another spelling of the
same structure; support for it belongs in a separate consumer definition or a
later optional implementation.

Both models can represent nested lists. For example, a parent and child item:

```text
Standard                         ProseKit
bullet_list                      list { kind: "bullet" }
  list_item                        paragraph "Parent"
    paragraph "Parent"             list { kind: "bullet" }
    bullet_list                      paragraph "Child"
      list_item
        paragraph "Child"
```

The distinction is container/item structure, not the ability to nest. The
[standard list implementation](https://github.com/ProseMirror/prosemirror-schema-list/blob/master/src/schema-list.ts)
expects item content beginning with a paragraph for its usual commands.
[ProseKit's examples](https://prosekit.dev/extensions/list/) use a `list` node
for each item, with attributes such as `kind` and `checked`.

The initial table tools target the `prosemirror-tables` schema model:
table -> rows -> ordinary/header cells -> host-defined block content. Its
[schema source](https://github.com/ProseMirror/prosemirror-tables/blob/master/src/schema.ts)
defines `tableRole` metadata and the `colspan`, `rowspan`, and `colwidth`
attributes. Node names remain configurable; matching names alone is insufficient
to establish compatibility.

Neither family installs schema types, plugins, or editing behavior in core.
Consumers explicitly register the definitions they want. Keep these additions
in `@pmrest/tools-basic/lists` and `@pmrest/tools-basic/tables` so the existing
node/mark imports do not eagerly load specialized dependencies. Individual
definitions remain ordinary `defineNodeTool` definitions that consumers can
inherit, override, remove, or replace.

A consumer can omit the supplied list family and register a custom ProseKit
`list` definition using the existing core API. It can reuse generic operations
or provide all its own behavior. Core must have no hard-coded list names,
container assumptions, or mandatory standard-list registration. Existing
discovery, references, server, and CLI must work with that definition. One
definition per schema type remains the rule; replacement is explicit registration,
not priority-based overriding or automatic detection.

## Shared execution rules

- Use the single invocation contract: operation-first CLI, `--ref` defaulting to
  `@d1`, hoisted `--type`, optional snapshot preconditions (matching or omitted
  IDs proceed; incorrect IDs fail). Public calls are `{ operation, target?, args? }`;
  core normalizes omitted target/args to `@d1`/`{}`. Explicit null arguments stay
  null for custom handlers. Retain labelled
  references, ordered staging, one host dispatch, and actual host readback.
  Use only POST `/execute` for remote calls, including single-call batches.
  There is no named-tool registry, `/tools` route, or fallback. New arguments belong to
  their Zod handlers; add wire contracts only if a new shared resource is needed.
- Users target nodes and semantic edges, never ProseMirror character positions,
  row/column offsets, or indexes. Counts such as a new table's dimensions are
  allowed. Resolve every selector against the current staged document.
- Contiguous sibling selections use inclusive node-reference ranges, not arrays
  enumerating each selected node. Resolve endpoints and intervening siblings on
  the current staged document. Reject wrong kinds, unrelated parents/tables,
  reversed or unavailable endpoints, and incompatible roles. Table rectangles use the same endpoint shape and
  `--range` shorthand, with operation-specific geometry validation.
- Every newly constructed node must use its registered creator, including list
  items, split containers, table rows, cells, and required empty paragraphs.
  Disabled creators and custom argument schemas must apply to generated nodes.
  Use explicit host-provided descriptors/creation arguments for required content;
  do not rely on `createAndFill`, inferred filler, or built-in paragraph names.
- Moving existing content preserves text, marks, atoms, and block attributes
  without rerunning its creators. List operations extend `NodeCreationContext.source` with `restructure`, carrying
  operation names, originals, and exact children or a parent-aware child builder.
  Core checks content preservation and one-time builder use; the generic creator
  delegates generated children after choosing the actual parent attributes.
  Table splitting/merging uses explicit restructuring sources and exact content preservation. Do not bypass creators by
  wrapping an upstream command that constructs nodes directly.
- Prefer exact, gap-preserving steps to whole-subtree replacement. Keep supported
  step tracking and validated continuity effects. A true surviving occurrence
  can retain its label; deleted, split, type-changed, or ambiguous occurrences
  fail according to the existing rules. New nodes require readback before use.
  Never silently rebind a label to another item, row, or cell.
- Do not install browser selections or depend on `EditorView`, DOM, keymaps,
  table plugins, or intermediate host plugin execution. Current host selection
  must not choose the operation's scope. Test ESM and CommonJS hosts.
- Specialized factories remove or replace generic operations that would bypass
  their model's rules. This is a capability contract for supplied operations;
  trusted custom transactions and indirect ancestor edits remain subject to the
  host's broader policy, as in T1-T8. No general policy framework is added here.

## Standard lists

### Schema contract and definitions

Provide factories for bullet lists, ordered lists, and list items, with optional
task-list/task-item bindings. Default names may be `bullet_list`, `ordered_list`,
and `list_item`; all related names must be bound explicitly as a consistent
family. A shared binding object avoids assumptions in cross-type operations.
Export individual factories; an array-producing convenience helper is only
needed if it removes repeated configuration.

The first supported shape is:

- Bullet/ordered container: one or more bound list-item nodes.
- Item: a bound paragraph first, followed by compatible blocks/nested lists,
  equivalent to the usual `paragraph block*` model.
- Ordered-list start: a bound attribute, conventionally `order`; the host owns
  its defaults and validation. List conversion does not silently reset an
  existing ordered start or merge independently numbered neighboring lists.
- Optional task family: an explicitly bound task container/item pair and boolean
  checked attribute. Tasks are not part of the standard schema-list module's
  three default types; do not infer task support from a node name.

Validate the family against the actual runtime schema. Do not accept a flat-list
schema, mixed item families, or a restrictive single-paragraph-only item shape
under this initial contract. More models need explicit additional contracts.
Custom names and extra host attributes/validators remain supported.

Use the stock `prosemirror-schema-list` specs in compatibility fixtures where
possible. Reuse upstream transform helpers only after checking their construction
behavior; wrapping the existing editor commands does not automatically preserve
pmrest's creator guarantees.

Generic `wrap` cannot wrap paragraphs straight into `list_item+` while retaining
its exact-content contract. Export a list-aware `wrapInList` operation helper
for consumers to compose onto their document or chosen container definition
through `defineNodeTool`. The selected blocks are explicit inputs; their first
paragraph does not own the operation. Adding list definitions must not invisibly
modify any registered definition, create duplicate bindings, or introduce a
global bypass. Destination creators still control all new list/item construction.
Initial wrapping accepts the bound paragraph blocks; a heading or atom that
cannot satisfy the item's first-paragraph rule fails. Callers can explicitly
convert it first where appropriate; wrapping does not silently change its type.

### Operations

The following list operations are implemented. Example argument
objects are JSON-shaped handler inputs; they are not shell parsing syntax.

| Receiver                         | Operation                                      | Contract                                                                                                                                                                                                                                                                          |
| -------------------------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Document or configured container | `wrapInList { type, args?, itemArgs?, range }` | Require explicit contiguous sibling blocks within the receiver's scope. Create one item per block and one requested list; preserve each original block. No implicit neighboring-list join.                                                                                        |
| List container                   | `setKind { type, args?, itemArgs? }`           | Convert the whole list to another bound list kind through destination creators. Preserve item content and compatible attributes. Task conversion requires the optional task bindings.                                                                                             |
| List container                   | `unwrap {}`                                    | Remove that container and its item wrappers; retain all contained blocks in order, including nested lists. Do not recursively flatten nested lists. Container/item attributes cease to apply; content-block attributes remain. Fail if the outer parent cannot accept the result. |
| List item                        | `indent { range?, listArgs? }`                 | Move contiguous sibling items beneath their preceding sibling, retaining their contents and nested descendants. First-item indentation fails. Reuse a compatible nested list only when its type/attributes permit it; otherwise construct one through its creator.                |
| Nested list item                 | `outdent { range?, listArgs? }`                | Move selected items out exactly one list level. Preserve reading order: an unselected trailing nested tail follows beneath the last outdented item when required. A top-level item fails; explicit `unwrap` handles leaving a top-level list.                                     |
| List item                        | `split { at, itemArgs?, paragraphArgs? }`      | Split at a semantic point in its first paragraph. Preserve marks on copied text and retain trailing blocks/nested lists on the right. Empty-item splitting fails rather than implying an editor Enter-key action.                                                                 |
| Optional task item               | `setChecked { checked }`                       | Explicitly set the bound boolean attribute; validate the full resulting attributes. No implicit toggles.                                                                                                                                                                          |

`range` is `{ from: { ref }, to: { ref } }`, with inclusive endpoints that
must identify existing sibling nodes in document order. Include every sibling
between them, with each selected node's descendants carried as its content;
never interpret label numbers as positions or expand a numeric label interval.
Equal endpoints select one node. Reject reversed endpoints, marks, the document
root, unrelated parents, and missing/invalidated references. Each operation
validates every selected node's role and applicability.

For item operations, an explicit range begins with the item receiver; omission
selects that receiver alone. For document/container `wrapInList`, a range is
required, all selected blocks share one immediate parent within the receiver's
scope, and the receiver is not itself selected. `--ref` selects the definition
that owns the operation; the range selects the nodes it acts on.

`type` must be one of the bound destination kinds; it is not an arbitrary schema node name.
`args`, `itemArgs`, and required-content arguments go to their registered creators
and may have custom schemas. For wrapping and cross-family conversion, `itemArgs` is an optional array with
one input per source block/item, allowing distinct required identities. Conversion
that reuses existing item types rejects `itemArgs`. For splitting, `itemArgs` and
`paragraphArgs` are optional `{ left?, right? }` creation inputs. No generic
`attrs` format is imposed on custom creators. Never duplicate identity attributes across newly created split parts by
blindly cloning all source attributes.

A registered document-level wrapper is invoked as:

```sh
pmrest run wrapInList --type bullet_list --range '@n1..@n3'
```

The host opts its document into that operation; omission of `--ref` chooses
`@d1`. No operation is injected into every paragraph definition. `--type` supplies
`args.type`; batch/API clients supply that field directly. Supplying both
`--type` and a top-level `type` in `--args` is rejected. The host must register the operation and list definitions before this command
is available.

### `--range` shorthand

The CLI provides the generic execution flag `--range '@n1..@n3'`. The CLI parses exactly
two node-reference endpoints and supplies the own top-level `args.range` field:

```json
{
  "operation": "wrapInList",
  "args": {
    "type": "bullet_list",
    "range": { "from": { "ref": "@n1" }, "to": { "ref": "@n3" } }
  }
}
```

The CLI validates endpoint syntax only. Each handler chooses range semantics:
list operations use core's sibling resolver to validate order and parent identity;
table operations resolve opposite cell corners using table geometry.
Both resolve against the current staged document and enforce scope and roles. Labels can be
nonconsecutive because descendants also receive labels.

Mirror `--type` normalization: require object arguments, reject empty/malformed
flag values and collisions with an own top-level `args.range` even when equal,
and preserve other JSON values losslessly. Nested fields are untouched. Raw
`--args` and batch/API clients can supply `range` directly. The flag neither
changes the receiver nor installs operations; unfamiliar operations remain
validated by their registered handlers. The syntax supplies endpoints, not a universal sibling interpretation. Table rectangles share it; text-match selection remains a separate argument.

For `split`, `at` is either an existing node/edge selector within that first
paragraph or `{ match: { text, occurrence?, before?, after? }, edge: "before" | "after" }`.
Reuse exact text matching; refuse cross-atom matches and points outside the
receiver. Start/end splitting creates required empty content through its creator.
Left/right attributes come from per-part inputs and creator defaults; custom
creators may preserve selected original attributes from `source.originals`.
Generic splitting does not clone identity attributes or task checked states. A split item/text occurrence has no assumed unique surviving label.

List containers/items suppress raw generic structural operations where those
would bypass these contracts. Ordinary content blocks inside items keep their
own editing capabilities. Whole-container deletion remains an explicit operation
subject to parent constraints; removing the only item cannot silently invent an
empty item or drop an outer list.

## Tables

### Schema, validation, and definitions

Provide table, row, cell, and optional header-cell factories. Bind actual type
names and require the configured roles to agree with `tableRole`. Cell content
must use explicitly bound registered block creators; TB1 supports nonempty
block content and unit cells, expanding to spans in TB3. Header support is
available only when the compatible header role is registered.

Use `prosemirror-tables`' `TableMap` for logical geometry where practical; do not
reimplement rowspan/colspan coordinate accounting. Its
[documentation](https://github.com/ProseMirror/prosemirror-tables#class-tablemap)
describes cell rectangles and table-relative positions. Depend on geometry
utilities without requiring the table-editing UI plugin. Upstream selection-based
commands need review for creator, selection, metadata, and step compatibility
before any reuse; they are not drop-in pmrest handlers.

`doc.check()` validates schema content, not a complete rectangular table model.
Shared table validation must check the finished affected table for every supplied
creation/structural operation, even during pluginless staging:

- At least one logical row and column; correct roles and parent relationships.
- Positive integer spans, no holes/overlaps or out-of-bounds coverage, equal
  logical row widths, and a valid width vector for each cell's colspan.
- Finite nonnegative width entries under the selected upstream-compatible policy.
- Bounded dimensions and total logical slots, including spans in existing input,
  before allocating a table map. TB1 limits are 1,000 rows, 1,000 columns, and
  10,000 total logical slots; these are exported as immutable `tableLimits`.
- Runtime attribute/content validators and requested destination creator rules.

Malformed table JSON remains inspectable through the existing read API. Supplied
structural table commands reject it rather than calling `fixTables` to silently
rewrite unrelated content. Whole-table removal can remain available if the host
permits it. Trusted custom tools own any additional table invariants they change.

Override/remove raw row/cell sibling insertion, row child insertion, cell removal,
and generic `wrap`/`lift`/`convertTo` on structural table nodes. Cell content blocks
remain editable using their own definitions. Generic cell attribute patches
exclude geometry fields (`colspan`, `rowspan`, `colwidth`); expose those only via
validated specialized operations. An ordinary attribute patch cannot create a
hole that a missing plugin is expected to repair.

### Implemented TB1 inputs

Table creation uses required `rows` and `columns`, optional `attrs`, optional
`headerRow` (first row uses header cells), and optional role-specific inputs:
`rowArgs` has one input per row; `cellArgs` and `contentArgs` are exact rectangular
matrices matching the dimensions. Missing inputs default to `{}`; explicit null
and primitives are preserved for custom creators. The bound `content` creator
constructs one initial block per cell. `clear { contentArgs? }` uses that same
creator. Row/cell factories expose registered creation and validated ordinary
attribute patches; structural mutation is disabled until specialized operations
exist. Table `remove` remains available, including on malformed input.

Generated rows and cells use parent-aware `restructure` sources
`table.create.row` and `table.create.cell`, so children see the actual parent
attributes chosen by custom creators. Header conversion uses the existing
`convert` source contract and preserves geometry/content/marks. Custom schema
validators, disabled lifecycle overrides, exact expected documents, ESM/CommonJS
hosts, and real CLI failures/rollback are covered by the TB1 tests.

### Implemented TB2 inputs and continuity

Row insertion accepts `args` for its row creator plus optional `cellArgs`,
`contentArgs`, and `cellTypes` arrays, one per new cell in column order. Column
insertion accepts the same arrays in row order, with `args` as shared cell input.
An explicit `cellArgs` entry overrides shared column inputs. Cell types default
to the bound ordinary type; headers require explicit configured types and their
registered creators. No role is inferred from the anchor. Unknown roles and
wrong array lengths fail. Missing creation inputs default to `{}`; explicit
nulls and primitives remain available to custom creators.

New row cells receive their corresponding anchor-row cell in `source.originals`
with operation `table.insert.row.cell`; supplied creators preserve column widths
without cloning ordinary attributes/identities. Existing row/cell/table wrappers
retain attributes, and surviving nodes/marks retain uniquely provable references.
Removed or ambiguous references fail rather than retargeting. All mutations
validate the current table before/after edits, enforce dimension/slot
bounds before creation, and roll back a batch on a later failure. TB2 tests cover
both insertion edges, row/column deletion, exact content, widths, role/creator
customization, shared node occurrences, CJS hosts, and real CLI prefixes/errors.

### Reference selections and operations

Rows are targeted by row references. Columns use a cell reference as an anchor;
before/after means before its left edge or after its right edge. A rectangular
selection is `range: { from: { ref }, to: { ref } }`, with both endpoint
cells in the receiver's table. Compute geometry on the current staged table, accept either corner order,
and reject a boundary that cuts another merged cell. Do not silently widen the
selection or use the editor's current cell selection.

| Receiver                    | Operation                                  | Contract                                                                                                                                                                                                                                  |
| --------------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Existing insertion receiver | Relative creation of `table`               | The table creator accepts bounded row/column counts and role-specific creation arguments, constructing every row, cell, and required content node through registered creators. Existing relative insertion commands remain the transport. |
| Table                       | `remove {}`                                | Remove the entire table when the outer schema permits it.                                                                                                                                                                                 |
| Row                         | `insertRowBefore` / `insertRowAfter`       | Create a full logical row at that boundary using registered row/cell/content creators. TB2 accepts row `args` and per-cell `cellArgs`, `contentArgs`, and `cellTypes`.                                                                    |
| Row                         | `remove {}`                                | Delete that logical row. Deleting the final row fails; callers can explicitly remove the whole table.                                                                                                                                     |
| Cell                        | `insertColumnBefore` / `insertColumnAfter` | Create a full logical column at the anchored boundary, with registered cells/content in each uncovered row.                                                                                                                               |
| Cell                        | `deleteColumn {}`                          | Delete the anchored logical column band. For a spanning anchor, the band is its full horizontal footprint. Deleting the last columns fails.                                                                                               |
| Cell                        | `setHeader { enabled, args? }`             | Convert between configured ordinary/header cell types through destination creation, retaining exact content and compatible attributes. No toggle ambiguity or implicit header inference.                                                  |
| Cell                        | `clear { contentArgs? }`                   | Explicitly delete its content and construct valid empty block content through the bound creator; retain cell type, geometry, and ordinary attributes.                                                                                     |
| Table                       | `mergeCells { range, args? }`              | Merge the exact selected rectangle using its destination cell creator; preserve every selected cell's block content in row-major order.                                                                                                   |
| Spanning cell               | `splitCell { cellArgs?, contentArgs? }`    | Keep all original content in the top-left cell and construct valid empty cells for remaining slots. This is not an inverse that recovers pre-merge content boundaries.                                                                    |

The merge invocation uses the existing endpoint shorthand:

```sh
pmrest run mergeCells --ref '@n8' --range '@n12..@n24'
```

The CLI supplies `args.range` as `{ "from": { "ref": "@n12" }, "to": { "ref": "@n24" } }`.
The receiver is the table; endpoints are opposite cell corners, not sibling
nodes or numeric row/column indexes. Either endpoint order selects the same
inclusive rectangle. Raw JSON/API/batch calls use that same range object; there
are no separate `anchor`/`head` arguments. Equal endpoints fail merge's requirement
for at least two cells. The list sibling resolver must not be used for table
rectangles. Discovery must describe these table-specific endpoint semantics.
This command is available through the registered table definition.

TB3 structural operations accept valid spanning tables. Existing content inside
a merged cell remains editable with ordinary block/text tools. New table
construction still creates exactly the requested unit-cell grid.

Inserting through a span enlarges that span; it does not place a new
cell in an occupied slot. Deletion shrinks cells crossing the deleted band and
moves their anchor if necessary, preserving their content whenever any footprint
survives. Cells wholly removed by explicit deletion lose their content. Update
width vectors consistently. Validate after every staged operation.

Merge requires at least two distinct cells in one valid closed rectangle. The
initial merge contract requires the same cell role/type and compatible ordinary
attributes; reject conflicting attributes unless explicit creator arguments
resolve them. No implicit header conversion. The top-left cell is the intended
survivor only when its same-type continuity can be validated; removed cells lose
their labels. Splitting can retain that original top-left owner and its content,
while new empty cells get labels on readback. Type-changing header conversion
invalidates the old cell label; exact descendants can retain theirs. Any algorithm
that cannot prove continuity must fail later references conservatively.

## Implementation milestones

These IDs are separate from completed T1-T8 and SI1-SI4. **L1-L3 and TB1-TB3 are complete.** The list tests cover default/renamed schemas,
stock schema-list specs, ESM/CommonJS hosts, custom/disabled creators, marked
atoms, ranges, task state, continuity, and real CLI rollback.

| ID  | Deliverable                                                               | Done when                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --- | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L1  | Standard list bindings, factories, creation, and `wrapInList` composition | SI1-SI4 complete. Bullet/ordered/item roles, renamed schemas, incompatible-model rejection, custom/disabled creators, document/container operation composition, inclusive sibling-range resolution, generic `--range` normalization, and single/batch wrapping pass discovery and real CLI tests. Cover equal/reversed/nonconsecutive endpoints, intervening incompatible siblings, wrong parents/kinds, staged endpoint invalidation, collisions, and lossless JSON. No implicit registry changes. |
| L2  | List kind conversion, unwrap, indent, and outdent                         | Whole/subset/nested cases preserve reading order, marks, attributes, and surviving references; ordered starts, new/split container creators, schema boundaries, invalid references, and rollback are covered.                                                                                                                                                                                                                                                                                       |
| L3  | Item splitting and optional task bindings                                 | Semantic split points, marked text, atoms, required empty content, checked-state policy, and type-owned split construction are specified/tested. A custom single-node list definition works without registering any standard list tools or changing core/server/CLI.                                                                                                                                                                                                                                |
| TB1 | Table family, complete creation, geometry checks, cell/header editing     | Registered table/row/cell/header creators, renamed roles, restrictive cell content, protected geometry fields, malformed/bounded geometry, ordinary content editing, and custom validators work without plugins.                                                                                                                                                                                                                                                                                    |
| TB2 | Unit-cell row and column editing                                          | Relative insertion/removal works through the real CLI; survivors retain references, explicit deletions remove only selected content, final-row/column rejections roll back atomically. TB3 extends these operations to spans.                                                                                                                                                                                                                                                                       |
| TB3 | Merged cells and span-aware row/column editing                            | Shared `--range`/`args.range` syntax, either corner order, wrong-table/role and equal-endpoint rejection, closed rectangles, content-preserving merge, explicit split semantics, width updates, crossing-span insertion/deletion, moved anchors, custom creators, and reference continuity/ambiguity all pass multi-command rollback tests.                                                                                                                                                         |

L2/L3 depend on L1 and proceed in order. TB2/TB3 depend on TB1 and proceed in
order. The table series can proceed independently of list implementation; L1-L3 and TB1-TB3 are complete. Each milestone must be useful on its
own and report its remaining limitations in discovery/docs.

For every milestone, reuse Vitest, ProseMirror test-builder, and the existing
real-server/Go-CLI harness. Cover default/alternate names, custom attributes,
reserved JSON keys, disabled lifecycle/operation overrides, ESM/CommonJS hosts,
matching/omitted/stale snapshot behavior (including first use without GET and
external host edits), default/explicit receivers, hoisted type inputs, prefixes, surviving/deleted/ambiguous references, and a later
batch failure with no host dispatch. Verify exact expected documents, not just
that `doc.check()` succeeds. Test any supported upstream library steps against
the reference tracker before relying on them.

Pass `npm run check`, `npm run vet:go`, and `npm run build` before marking a code
milestone complete. Documentation-only planning needs link/format review, not
runtime regression tests. Update exports, examples, discovery, fixtures,
generation if applicable, and completion notes together.

## Outside this plan

Shipping a ProseKit/flat-list implementation, automatic schema conversion,
multi-level implicit list lifting, list/table keyboard behavior, interactive
column resizing, copy/paste handling, sort/reorder operations, formulas, HTML or
Markdown import/export, persistence, collaboration rebasing, history, and a
general policy/permission framework are not completion requirements here.

Nested tables and schemas with multiple competing table families are not
initially supported; reject ambiguous targets rather than selecting a family
through a global role cache. Support requires a separate explicit contract.

### TB3 completion notes

Merge/split and span-aware row/column operations are implemented. Insert inputs
cover generated cells only: uncovered columns left-to-right for rows, uncovered
rows top-to-bottom for columns. Split arrays cover new cells only, in row-major
order, excluding the surviving top-left cell. Merge uses a registered destination
creator with `source.operation: "table.merge"`, original cells in reading order,
and exact concatenated block children. Geometry is owned by the operation and
validated after normalization; ordinary attributes come from the creator.

See the table guide and `table-spans` unit/CLI tests for executable examples.
