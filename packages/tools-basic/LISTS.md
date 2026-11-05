# Standard list tools

Import the opt-in family from `@pmrest/tools-basic/lists`. It supports standard
ProseMirror list containers/items, including renamed schemas. Core installs no
list definitions. The runtime schema must contain all configured roles.

```ts
import { defineNodeTool } from "@pmrest/core"
import { createDocumentTool, createParagraphTool, createTextTool } from "@pmrest/tools-basic/nodes"
import {
  standardListBindings,
  createBulletListTool,
  createOrderedListTool,
  createListItemTool,
  createWrapInListOperation,
} from "@pmrest/tools-basic/lists"

const bindings = standardListBindings
const nodeTools = [
  defineNodeTool({
    type: "doc",
    extends: createDocumentTool(),
    operations: { wrapInList: createWrapInListOperation(bindings) },
  }),
  createParagraphTool(),
  createTextTool(),
  createBulletListTool(bindings),
  createOrderedListTool(bindings),
  createListItemTool(bindings),
]
// Pass nodeTools to createCore alongside the host state and dispatcher.
```

`ListBindings` names `bulletList`, `orderedList`, `listItem`, `paragraph`, optional
`orderAttribute` (default `order`), and optional `task: { list, item, checked }`.
Use the same binding values for all factories and operation helpers. Bindings
are snapshotted. Default roles are `bullet_list`, `ordered_list`, `list_item`,
and `paragraph`. Bindings require non-atomic block list/item roles, and lists
must accept their configured item type. The host schema decides item contents:
paragraph-only items, heading/paragraph alternatives, and general block content
are supported. A schema need not support nesting to use unrelated operations.
The paragraph binding names the configured default textblock; splitting uses the
actual selected textblock's creator. Required content is never filled automatically.
Flat single-node list models still need a consumer definition.


For task support explicitly register both `createTaskListTool(bindings)` and
`createTaskItemTool(bindings)` and supply their schema types. Checked values are
boolean. The task item exposes `setChecked { checked }`; its `setAttrs` excludes
the checked attribute. Consumers may omit this family entirely and register a
custom single-node list implementation through the normal core API.

## Creation and operations

Create a complete list relative to another node, or append it to a document:

```sh
pmrest run appendChild --type bullet_list --args '{"content":[{"type":"list_item","content":[{"type":"paragraph","text":"New item"}]}]}'
pmrest run wrapInList --type bullet_list --range '@n1..@n3'
pmrest run setKind --ref '@n1' --type ordered_list --args '{"args":{"attrs":{"order":5}}}'
pmrest run indent --ref '@n5'
pmrest run outdent --ref '@n5'
pmrest run split --ref '@n5' --args '{"at":{"match":{"text":"Next"},"edge":"before"}}'
pmrest run unwrap --ref '@n1'
```

Examples are independent; select current labels from readback between requests.
Snapshots are optional preconditions. `get operations --ref REF` describes the
actual receiver's available operations and schemas.

| Receiver                      | Operation and arguments                                   | Behavior                                                                                                                                                                                                        |
| ----------------------------- | --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Document/configured container | `wrapInList { type, range, args?, itemArgs? }`            | Required inclusive sibling block range within the receiver. Create one item per block through the registered creators. No neighboring-list joins.                                                               |
| List                          | `setKind { type, args?, itemArgs? }`                      | Convert to another bound kind through its creator. Reuse unchanged item types; convert differing item types through their creators. Same-kind requests fail.                                                    |
| List                          | `unwrap {}`                                               | Remove list/item wrappers, keeping their blocks in order. Retain nested lists. Parent schema must accept the result.                                                                                            |
| Item                          | `indent { range?, listArgs? }`                            | Move the receiver and optional contiguous following items beneath their preceding sibling. First-item indentation fails. Reuse only a final nested list with matching type/attributes and no explicit listArgs. |
| Nested item                   | `outdent { range?, listArgs? }`                           | Move out exactly one level. Outer and nested item families must agree; top-level outdent fails. Trailing nested items and following host blocks follow beneath the last moved item in reading order.            |
| Item                          | `split { at, itemArgs?, textblockArgs?, paragraphArgs? }` | Split a nonempty direct textblock; preceding blocks remain left and following blocks remain right. Empty parts use that textblock’s creator.                                                                    |
| Task item                     | `setChecked { checked }`                                  | Explicitly set and validate the bound boolean value.                                                                                                                                                            |
| List/item                     | `remove {}`                                               | Exact removal. Deleting the final item fails rather than creating filler or removing its list.                                                                                                                  |

`range` is `{ from: { ref }, to: { ref } }`. Endpoints are inclusive, ordered,
and share one immediate parent. Equal endpoints select one node. Label numbers
are not positions; all intervening siblings are included. For item operations,
the first endpoint must be the receiver. Omission selects that item alone.
`--range '@n1..@n3'` supplies top-level `args.range`; raw API/batch JSON uses the
object directly. Wrong kinds, stale/removed endpoints, reversed ranges, atoms,
isolating boundaries, and inappropriate selected types fail before publication.

`args` goes to the destination list creator. For wrapping and cross-family
conversion, `itemArgs` is an optional array containing exactly one creation input
per selected block/source item, in document order. Values may be arbitrary inputs
accepted by custom creators, including explicit null. Item arguments are rejected
when conversion reuses existing item types. This allows distinct required IDs
without cloning identity attributes. `listArgs` goes to any newly required nested
or trailing list creator; existing wrappers keep their attributes.

`split.at` accepts a node/edge selector inside any direct non-atomic,
non-isolating textblock, or
`{ match: { text, occurrence?, before?, after? }, edge: "before" | "after" }`.
Matching searches eligible direct textblocks in document order, skipping nested
items and opaque atoms. Matches never cross blocks or atoms. Split creation
arguments are optional `itemArgs: { left?, right? }` and
`textblockArgs: { left?, right? }`. `paragraphArgs` remains an alias for
`textblockArgs`; providing both fails. Register the selected textblock's creator
(e.g. a heading creator when splitting a heading). Both resulting items must
satisfy the schema; no prerequisite paragraph or other filler is invented.

Custom creators can retain selected original attributes using the restructuring
context; generic splitting does not duplicate source IDs or checked states.
Mixed item-type schemas are permitted, and unrelated children survive moves.
Whole-list conversion/unwrapping requires bound item roles; commands selecting
unsupported roles fail instead of inferring a role or silently changing content.
List operations may run within a table cell or other isolating container, but
cannot select isolating wrappers themselves or enter opaque ancestors.

## Custom creators and continuity

Every new list/item/textblock is constructed through its registered creator.
Disabled creators and custom validators apply to implicit generated parts too.
`NodeCreationContext.source` adds `{ kind: "restructure", operation, originals,
nodes }`. Operations use `list.wrap`, `list.convert`, `list.indent`,
`list.outdent`, and `list.split.left`/`list.split.right`.

`nodes` is either prescribed child nodes or a trusted callback taking the new
parent shell. A creator using a callback must invoke it exactly once with its
requested type and chosen attributes, then preserve the returned content exactly.
This lets child creators inspect the actual parent attributes even when a custom
parent creator transforms its input. The generic creator handles this protocol;
custom creators can delegate to it or explicitly reject restructuring.
`originals` provides the source nodes for host-specific identity/default policy.
Generic list conversion carries compatible source attributes; split parts do not
automatically inherit them. No `createAndFill` or upstream selection commands run.

Existing items/containers that survive a move are updated in place semantically;
their creators are not rerun. Multi-gap changes use exact replacements with
explicit continuity effects for unique preserved nodes and surviving wrappers.
`refs.preserve(nextDocument, replacements?)` computes these trusted effects;
shared/ambiguous occurrences remain conservative. Marks require their original
owner and an equal surviving mark. Split or type-changed wrappers invalidate;
new nodes receive labels on readback. A later batch failure discards everything
without host dispatch. Host plugins/publication remain the host's responsibility.

Tables may be preserved as ordinary item content. Partial top-level item
extraction and keyboard/Enter behavior remain separate work. See the [plan](../../docs/list-and-table-tools.md).
