# Table tools (TB1–TB3)

Import the opt-in family from `@pmrest/tools-basic/tables`. It targets the
`prosemirror-tables` schema model without installing schemas, selections, or
plugins. Table/row/cell roles are bound explicitly; names alone are insufficient.

```ts
import {
  standardTableBindings,
  createTableTool,
  createTableRowTool,
  createTableCellTool,
  createTableHeaderTool,
} from "@pmrest/tools-basic/tables"

const bindings = standardTableBindings
const nodeTools = [
  // Also register document, text, and the bound content block definition.
  createTableTool(bindings),
  createTableRowTool(bindings),
  createTableCellTool(bindings),
  createTableHeaderTool(bindings),
]
```

`TableBindings` names `table`, `row`, `cell`, optional `header`, and `content`.
Defaults are `table`, `table_row`, `table_cell`, `table_header`, and `paragraph`.
Omit `header` and its factory to disable header creation. A configured header
without a registered creator still fails on creation/conversion; it has no
fallback. Consumers can inherit/override/disable definitions normally.

The schema must define the corresponding `tableRole` metadata (`table`, `row`,
`cell`, `header_cell`). Cells declare `colspan`, `rowspan`, and `colwidth`.
The `content` binding is the ordinary block creator used for creation/clearing;
it does not restrict existing cell content to one paragraph. The host's content
expression remains authoritative, including restrictive schemas such as exactly
one bound paragraph. The runtime schema and registered creators are never sent
to the CLI for local execution.

## Create a complete table

```sh
pmrest run appendChild --type table --args '{"rows":2,"columns":3}'
pmrest run insertAfter --ref '@n1' --type table \
  --args '{"rows":1,"columns":2,"headerRow":true,"contentArgs":[[{"text":"Name"},{"text":"Value"}]]}'
```

Creation arguments:

| Field             | Meaning                                                                        |
| ----------------- | ------------------------------------------------------------------------------ |
| `rows`, `columns` | Required positive integer dimensions.                                          |
| `attrs?`          | Declared table attributes.                                                     |
| `headerRow?`      | Explicitly use the registered header type in the first row. Defaults to false. |
| `rowArgs?`        | Array with one creation input per row.                                         |
| `cellArgs?`       | Matrix with one creation input per cell.                                       |
| `contentArgs?`    | Matrix with one input per cell's bound block creator.                          |

Each supplied array/matrix must exactly match the requested dimensions. Missing
inputs default to `{}`. Explicit null/primitives remain intact for custom
creators. Matrices let consumers supply distinct required attributes or IDs;
creation does not blindly clone identity fields. Default row inputs accept
`attrs`; default cell/header inputs accept `attrs`. Initial content goes through
the separate `contentArgs` matrix, not replacement `content` in row/cell inputs.
Default content inputs are whatever the bound block creator accepts.

All generated rows, cells, and content nodes go through their registered
creators. Disabled creators and runtime validators apply to every implicit node.
Parent-aware restructuring callbacks let cell creators inspect the chosen row
attributes, and content creators inspect the chosen cell attributes, including
attributes transformed by custom creators. Context operations are
`table.create.row` and `table.create.cell`. Row creators require prescribed cell
content; they do not infer filler. Custom creators may delegate to supplied
creators or reject the operation. Header conversion uses the existing `convert`
source contract with exact content and mark preservation.

## Cell operations

Examples below are independent; choose current references from readback.

```sh
pmrest get schema nodes table
pmrest get operations --ref '@n3'
pmrest run insertText --ref '@n4' --args '{"edge":"end","text":"Hello"}'
pmrest run setHeader --ref '@n3' --args '{"enabled":true}'
pmrest run clear --ref '@n3'
pmrest run setAttrs --ref '@n3' --args '{"note":"Reviewed"}'
```

- `clear { contentArgs? }` deletes a cell's existing contents and constructs a
  valid block with the bound registered creator. Cell type, geometry, and ordinary
  attributes remain. Required nonempty content comes from explicit/default
  creator inputs; no fitting, filler, or `createAndFill` is used.
- `setHeader { enabled, args? }` converts through the destination cell/header
  creator. It retains exact block content, marks, geometry, and compatible
  ordinary attributes. An already-matching type is a no-op; supplying unused
  creation arguments in that case fails. Type changes invalidate the old cell
  reference; unchanged content references survive within the batch.
- `setAttrs` patches declared ordinary attributes. Geometry fields are protected
  even if the supplied value matches the current value. Rows and tables also
  expose validated ordinary attribute patches.
- Whole-table `remove` remains available when the parent schema accepts exact
  deletion. It can remove malformed tables; deleting the document's only required
  block fails. Row removal is available through TB2 below. Individual cell removal
  and raw structural insertion/wrap/lift/conversion remain unavailable.

Ordinary registered block/text/mark tools edit cell contents. They remain subject
to schema validation. The host owns any broader policy for trusted custom
transactions or indirect ancestor edits.

## Row and column operations (TB2)

Rows are targeted by their own references. Columns use a cell reference as an
anchor: insertion is before its left edge or after its right edge; deletion
removes its full horizontal footprint from every row. There are no numeric row/column indexes
in the command interface. All operations require valid table geometry, including spans.

```sh
pmrest run insertRowBefore --ref '@n10'
pmrest run insertRowAfter --ref '@n10' --args '{"contentArgs":[{"text":"A"},{"text":"B"}]}'
pmrest run remove --ref '@n10'
pmrest run insertColumnBefore --ref '@n12'
pmrest run insertColumnAfter --ref '@n12' --args '{"args":{"attrs":{"note":"New column"}}}'
pmrest run deleteColumn --ref '@n12'
```

These examples are independent: read current labels between requests. A `remove`
receiver determines whether an entire table or just a row is deleted. Deleting
the final row or final column fails; explicitly remove the table instead.
Deletion removes only the selected row/column's contents and leaves other cells
in document order. No filler or implicit table removal occurs.

Both row/column insertion accept:

| Field          | Meaning                                                                                                             |
| -------------- | ------------------------------------------------------------------------------------------------------------------- |
| `args?`        | New **row** creator input for row insertion; shared new **cell** creator input for column insertion.                |
| `cellArgs?`    | Per-cell creator inputs: one per uncovered column for row insertion, or one per uncovered row for column insertion. |
| `contentArgs?` | The same per-cell ordering, passed to the bound content block creator.                                              |
| `cellTypes?`   | The same per-cell ordering, explicitly choosing the bound ordinary/header cell type. Defaults to ordinary cells.    |

Provided arrays must have exactly one entry per generated cell. Missing inputs
use `{}`; explicit nulls/primitives pass through to custom creators. For column
insertion, a `cellArgs` entry overrides shared `args`. For row insertion, `args`
belongs only to the row creator, not its cells. Inputs reflect the current staged
table dimensions, including earlier edits in the batch.

Header types are explicit and must have registered creators. For example, a new
column in a two-row table can use `cellTypes: ["table_header", "table_cell"]`.
No header role is inferred from the anchor. Restrictive schemas remain in force:
a row accepting only headers requires matching explicit cell types.

New rows, cells, and blocks go through registered creators. Surviving rows,
cells, and the table retain their attributes and are not recreated through
lifecycle handlers. Unit-cell width vectors stay with existing cells; default
creators copy the corresponding anchor-row cell's width into newly inserted row
cells. Other attributes/identities are not copied. Custom cell creators receive
`source.operation: "table.insert.row.cell"` and the corresponding existing cell
in `source.originals` so they can enforce their own layout policy. Their output
must still have consistent table geometry. New columns default to unspecified
widths; explicit width inputs must agree across rows. Existing width vectors
are preserved when columns move or are deleted.

Original unique row/cell/content/mark references remain usable after insertions
and unrelated deletions in a batch. Removed references fail; shared/ambiguous
occurrences retain core's conservative invalidation behavior. New cells/rows
require readback before targeting. Each operation checks geometry before and
after editing; a later failed call discards all staged changes without dispatch.
All existing table size limits also apply to insertion before creators run.

## Geometry, continuity, and errors

`validateTable(table, bindings)` checks the finished table before calling
`TableMap.get`. Limits are exported as immutable `tableLimits`: at most **1,000
rows**, **1,000 columns**, and **10,000 total slots**. Spans must be positive bounded integers; `colwidth` is null or a vector of
finite nonnegative numbers matching the colspan. Rows have equal logical widths
and may contain no own cells when fully covered by earlier rowspans. Cells require nonempty ordinary block
content. Wrong direct row/cell roles, invalid spans/widths, and exceeded limits
fail before allocating a logical table map. Runtime schema validators also run.

Creation and supplied cell/attribute operations validate affected table geometry
without table-editing plugins or silently calling `fixTables`. Malformed tables
remain readable. Structural operations support valid spanning tables. Malformed geometry is
rejected without repair; content remains editable with ordinary block/text tools.

Errors distinguish `invalid_table`, `invalid_table_schema`, `invalid_arguments`,
`invalid_attributes`, `invalid_node_creation`, `invalid_placement`, unavailable
creators/types, and ordinary reference errors. All calls stage using the existing
core transaction/reference machinery. A later batch failure publishes nothing.
Clearing invalidates removed content labels but retains the cell. Header
conversion preserves descendant labels and invalidates the changed cell type.
New content requires readback; snapshot preconditions remain optional. Host
filtering/appended changes are reflected in actual readback.

TB1–TB3 are implemented. See the [table plan](../../docs/list-and-table-tools.md).

## Merge, split, and spanning edits (TB3)

```sh
pmrest run mergeCells --ref '@n1' --range '@n3..@n12'
pmrest run splitCell --ref '@n3'
```

`mergeCells { range, args? }` belongs to the table definition. The endpoints
identify opposite cell corners in that table; either order works. At least two
cells must form a closed rectangle: boundaries cutting an existing span fail.
Cells must share a type and marks. Conflicting ordinary attributes require
explicit `args` for the destination creator; omission preserves compatible
ordinary attributes. No header conversion is inferred. All block content is
concatenated in row-major cell order, retaining marks and atoms. Restrictive
cell schemas may reject that content.

The registered destination creator receives a `restructure` source with
`operation: "table.merge"`, `originals` in reading order, and the exact block
children. Omitted creator arguments default to `{}` for every registered creator.
The supplied creator inherits compatible ordinary attributes from the first
source cell, then applies explicit attribute patches. Custom creators may use
that source or choose their own attributes and can reject creation. Geometry is
set by the operation and checked against schema validators and table geometry.
The same-type top-left owner can retain its reference; other cell owners are
removed. Exact descendant occurrences remain targetable where unambiguous.

`splitCell { cellArgs?, contentArgs? }` belongs to a spanning cell. All existing
content and ordinary attributes stay in the top-left unit cell. Other logical
slots receive empty content through registered cell/block creators of the
original cell type. Optional arrays cover **new cells only**, in row-major order,
excluding top-left. Inputs default to `{}`; explicit null/primitives pass through.
Splitting a unit cell fails. Column widths are sliced across resulting cells.
Splitting does not recover pre-merge content boundaries.

Inserting a row/column through a span enlarges it without creating an occupied
cell. Per-cell insertion arrays cover **generated cells only**, skipping occupied
slots. A fully covered insertion accepts empty arrays. Row insertion still uses
the registered row creator. Column insertion keeps surviving row wrappers.
Headers require explicit `cellTypes`; no role inference is performed.

Deleting a row or the anchored cell's full column band shrinks crossing spans
and moves anchors when needed. Content survives whenever any footprint survives.
Wholly deleted cells lose content and labels. Final-row/column deletion fails.
Existing widths are retained or sliced; inserted columns within a colspan use
zero (unspecified) width. New rows inherit column widths without cloning cell
identities. Custom widths must agree across the finished table.

All operations stage atomically and validate geometry after each call. Surviving
unique references remain usable; deleted or ambiguous references fail. Newly
generated cells require readback. Snapshot IDs remain optional preconditions.


## Nested tables (LT1)

A cell can contain tables, lists, blockquotes, and other blocks when allowed by
its schema. Create a nested table with the usual registered relative creation:

```sh
pmrest run insertAfter --ref '@n4' --type table --args '{"rows":1,"columns":2}'
```

Here `@n4` could be a paragraph inside a cell or a blockquote in a cell. The
insertion parent must accept the table, and all destination creators still run.
Opaque ancestors remain protected.

Row/cell operations choose the nearest enclosing table occurrence using their
registered bindings. A table operation uses its explicit receiver. Merge ranges
must identify direct cells in that same table; outer/inner and separate-inner
ranges fail. Geometry checks inspect only the affected table's own rows/cells.
Nested tables are ordinary content, so unrelated malformed nested geometry does
not block an outer edit; targeting that nested table validates its geometry.
Schema attribute/content validators still apply to the finished document.

Outer merge/split, row/column changes, and header conversion preserve nested
content where its owning footprint survives. Split retains all existing content
in top-left. Explicit deletion/clearing removes nested content and invalidates
its references. Surviving unique nested nodes and marks remain targetable during
the same batch; ambiguous references fail conservatively. Inner edits leave
outer geometry untouched. Default and renamed roles, CommonJS/root-table hosts,
and real CLI rollback are covered by the LT1 tests.
