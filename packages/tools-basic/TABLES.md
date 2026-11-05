# Table tools (TB1–TB2)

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
removes that unit column from every row. There are no numeric row/column indexes
in the command interface. All operations require a valid table without spans.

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

| Field          | Meaning                                                                                                           |
| -------------- | ----------------------------------------------------------------------------------------------------------------- |
| `args?`        | New **row** creator input for row insertion; shared new **cell** creator input for column insertion.              |
| `cellArgs?`    | Per-cell creator inputs: one per existing column for row insertion, or one per existing row for column insertion. |
| `contentArgs?` | The same per-cell ordering, passed to the bound content block creator.                                            |
| `cellTypes?`   | The same per-cell ordering, explicitly choosing the bound ordinary/header cell type. Defaults to ordinary cells.  |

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
rows**, **1,000 columns**, and **10,000 total slots**. Unit cells must have exactly
`colspan: 1`, `rowspan: 1`; `colwidth` is null or one finite nonnegative number.
Rows are nonempty and equally wide. Cells require nonempty ordinary block
content. Wrong roles, nested tables, invalid spans/widths, and exceeded limits
fail before allocating a logical table map. Runtime schema validators also run.

Creation and supplied cell/attribute operations validate affected table geometry
without table-editing plugins or silently calling `fixTables`. Malformed tables
remain readable. Structural operations reject any spanning table; content inside
merged cells can still be edited with ordinary block/text tools. TB3 supplies
span-aware table operations later.

Errors distinguish `invalid_table`, `invalid_table_schema`, `invalid_arguments`,
`invalid_attributes`, `invalid_node_creation`, `invalid_placement`, unavailable
creators/types, and ordinary reference errors. All calls stage using the existing
core transaction/reference machinery. A later batch failure publishes nothing.
Clearing invalidates removed content labels but retains the cell. Header
conversion preserves descendant labels and invalidates the changed cell type.
New content requires readback; snapshot preconditions remain optional. Host
filtering/appended changes are reflected in actual readback.

TB1 and TB2 are implemented. TB3 merging/splitting and span-aware edits remain
unimplemented. The planned merge syntax is `mergeCells --ref TABLE --range 'FROM..TO'`, with opposite
cell corners. See the [table plan](../../docs/list-and-table-tools.md).
