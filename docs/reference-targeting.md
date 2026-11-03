# Reference-based editing: stage 2 plan

This document records the completed reference-targeting increments. Its named-tool
examples, positional CLI syntax, and mandatory snapshot precondition are historical;
the completed [single invocation model](single-invocation-model.md) replaces them.
Reference tracking and failure semantics below still apply within staged batches.

Status: all three increments are implemented: reference resolution, batch tracking,
and server/CLI submission. This extends
[stage 1 document labeling](document-labeling.md) with reference-based tool
arguments and reference tracking within a submission.
Built-in CLI tools should accept labels and semantic selectors so users do not
need to calculate ProseMirror positions. Tools still use positions internally.

## Implemented increment: reference resolution

Core retains the current snapshot index and requires `{ snapshot }` for
`createTransaction`, `dispatchTool`, and `dispatchTools`. Tools receive
`refs.node`, `refs.mark`, and `refs.point`; shared selector schemas live in the
`./protocol` export. `text.insert` accepts `{ at: { ref, edge }, text }`.

The existing single-call HTTP/CLI path carries snapshot context so the converted
built-in tool remains usable: POST `/tools/:name` accepts `{ snapshot, args }`,
and `pmrest run` requires `--snapshot ID`. Unavailable/stale snapshots return 409.
Remote batches are exposed separately through `/execute`; CLI context storage is
still explicit.

## Implemented increment: batch tracking

`dispatchTools` keeps a private occurrence tracker and updates it after every
ProseMirror step. Original labels remain fixed throughout a batch. Deleted,
removed, split, or merged targets become invalid rather than binding to new
content. Surviving marks are matched by value on their tracked owner, not their
original array index. A later invalid reference raises `ToolReferenceError` with
`code: "reference_invalidated"`, `ref`, and `reason`, wrapped in `ToolBatchError`.
Staging failures discard all candidate edits and tracker changes.

Tools can return a transaction directly or `{ transaction, referenceEffects }`.
Each optional effect is `{ kind: "node", ref, position }` or
`{ kind: "mark", ref, position, markIndex }`, using final transaction positions;
`position: null` denotes the root. Effects preserve the same node/mark type and,
for marks, their live owning node. Duplicate declarations, invalid positions,
kind/type mismatches, collisions, and revival of references invalidated by an
earlier call fail with `invalid_reference_effect`. Preserving a replaced parent
does not automatically preserve its deleted descendants or marks.

Supported step IDs are `replace`, `replaceAround`, `attr`, `docAttr`, `addMark`,
`removeMark`, `addNodeMark`, and `removeNodeMark`. Other steps fail with
`unsupported_reference_tracking`; an adapter API is not yet implemented. Custom
tools composing supported steps work normally. Existing plugin/metadata batch
restrictions remain. Single-call execution uses the same validation/tracking
pipeline. HTTP/CLI batch submission uses the same core batch API.

## Implemented increment: server and CLI

POST `<basePath>/execute` accepts the `{ snapshot, calls }` envelope below with at
least one call. It stages through `core.dispatchTools`, dispatches once, and returns
the actual host snapshot, including host plugin changes or filtering. Existing
POST `/tools/:name` remains a single-tool adapter using `dispatchTool`; it retains
single-tool plugin-state/metadata behavior. Batch plugin/metadata restrictions
still apply even when submitting one call to `/execute`. GET `/execute` returns
405 with `Allow: POST`; this route does not reserve any tool name.

`pmrest run-batch --file batch.json` sends the file verbatim. `--file -` reads stdin.
The file contains its own snapshot and ordered calls; no snapshot is fetched or
rewritten automatically. The CLI validates JSON syntax and the 1 MiB input limit;
wire shape, tool arguments, references, and applicability are validated on the
server. Numeric literals and reserved JSON keys are preserved.

Execution errors return a stable `error` code. Staging failures add zero-based
`callIndex` and `toolName`; reference errors also include `ref` and `reason`.
Malformed JSON/envelopes and tool arguments return 400, unknown tools 404, stale or
unavailable snapshots 409, inapplicable/reference/tracking failures 422, and a
missing dispatcher 503. Content type and size errors return 415/413. Unexpected
handler, dispatch, or readback failures return generic 500 errors without exception
messages. CLI failures exit 1, keep stdout empty, and include these diagnostics on
stderr. No automatic retries occur. Failure after host dispatch cannot be rolled
back by this adapter.

## Execution contract

Every submission contains the snapshot the client read and one or more ordered
tool calls. A single call uses the same execution path as a batch. Proposed shape:

```json
{
  "snapshot": "s1",
  "calls": [
    {
      "name": "text.insert",
      "args": {
        "at": { "ref": "@n1", "edge": "start" },
        "text": "Hello "
      }
    },
    {
      "name": "text.insert",
      "args": {
        "at": { "ref": "@n3", "edge": "end" },
        "text": "!"
      }
    }
  ]
}
```

Both labels refer to occurrences in `s1`. During execution, their namespace stays
fixed while their targets are tracked through edits. Do not regenerate traversal
labels between calls or reuse an invalidated label for new content.

After dispatch, return the ordinary `{ snapshot, document }` read of the actual
host document. Changed documents get a new snapshot scope and labels may be
reallocated. An unchanged result retains its existing scope. The client uses the
returned snapshot for its next submission.

## Snapshot validation

Retain the current observed snapshot's source document and reference index in
core. Capture the host state once at submission start. Before running any tools,
require a known snapshot identifier and verify that its source document matches
the current document. Reject a stale or unavailable snapshot without dispatch.
Keeping a history of old snapshots is unnecessary for this milestone.

The CLI must carry the snapshot associated with its labels. An explicit snapshot
argument or a saved read context can supply it. Never fetch a newer snapshot
automatically and attach it to labels taken from an earlier read.

This follows stage 1's observed-document scope, not a durable saved revision.
Selection-only changes do not invalidate the scope. Detecting unobserved A/B/A
changes or providing concurrency guarantees across asynchronous execution would
require host revision tracking and an atomic publication check. Keep execution
synchronous under the current core contract; do not introduce automatic rebasing.

## Semantic target selectors

Export shared Zod schemas and inferred types for selectors. A reference identifies
an occurrence; a point selector also specifies where relative to that occurrence
an operation should act.

| Selector                             | Meaning                                                               |
| ------------------------------------ | --------------------------------------------------------------------- |
| `{ "ref": "@n1" }`                   | The node itself, for operations such as attribute updates or deletion |
| `{ "ref": "@n1", "edge": "before" }` | Immediately before the node                                           |
| `{ "ref": "@n1", "edge": "after" }`  | Immediately after the node                                            |
| `{ "ref": "@n1", "edge": "start" }`  | Start of the node's text or content                                   |
| `{ "ref": "@n1", "edge": "end" }`    | End of the node's text or content                                     |
| `{ "ref": "@m3" }`                   | One specific mark occurrence                                          |

Resolve selectors against the current candidate immediately before each call.
For example, two insertions at a paragraph's `end` both use its current end,
including text inserted by the preceding call.

Applicability remains tool-specific. Text insertion requires a position in
inline content. A leaf atom has no interior text position, and the root has no
`before` or `after` position. Use ProseMirror's actual node sizes and content
boundaries: an atomic node can have children and is not necessarily size one.
Represent the root explicitly rather than inventing a position before it.

Tool input schemas explicitly declare selector fields and describe their meaning
for discovery. Do not scan arbitrary strings or JSON objects for references:
`"@n1"` can be literal text or ordinary application data. Runtime resolution must
check reference existence, kind, liveness, and operation applicability.

Extend the tool context with reference helpers. Illustrative handler shape:

```ts
execute({ state, refs }, { at, text }) {
  const position = refs.point(at)
  return state.tr.insertText(text, position)
}
```

Convert `text.insert` from its public `position` argument to a point selector.
Fine-grained text matching within a referenced node can be added later; this
milestone does not require users to count character offsets.

## Reference tracking

Use the snapshot's path index to locate initial occurrences, then build a private
tracker for the candidate state. Paths alone cannot remain authoritative because
inserting a sibling changes child indexes.

Track node boundaries, node type, and the structural context needed to establish
continuity. Track a mark through its owning occurrence and mark value, rather
than relying on its original array index. Every reference has a live, deleted, or
ambiguous status. Repeated/shared immutable nodes and marks remain distinct
occurrences throughout tracking.

Process transaction steps in order using ProseMirror position mappings and
reconcile their results against the intermediate documents. Preserve deletion
history: removing a target and later inserting identical content must not revive
its old reference automatically.

Mapping coordinates is insufficient to establish identity. For example, adding
italic formatting to the middle of a bold text node produces three text nodes
while leaving positions unchanged. Mark changes can therefore require reference
updates even when their position maps are empty. See ProseMirror's
[mapping implementation](https://github.com/ProseMirror/prosemirror-transform/blob/master/src/map.ts)
and [mark steps](https://github.com/ProseMirror/prosemirror-transform/blob/master/src/mark_step.ts).

## Continuity rules

Preserve a label's meaning, including invalidating it when that meaning no longer
has one unambiguous target. Start with conservative rules:

| Earlier edit                                                | Effect on an existing reference                                    |
| ----------------------------------------------------------- | ------------------------------------------------------------------ |
| Insert or delete content before its target                  | Preserve it and map its location                                   |
| Edit a paragraph's contents                                 | Preserve the paragraph; reconcile descendants                      |
| Insert text while one identifiable text occurrence survives | Preserve the occurrence and update its boundaries                  |
| Update attributes on the same node                          | Preserve the node reference                                        |
| Delete a node                                               | Invalidate it and its descendants, including their mark references |
| Replace a node with newly created content                   | Invalidate the old reference by default                            |
| Remove a mark                                               | Invalidate that mark reference                                     |
| Remove another mark on the same owner                       | Preserve surviving mark references despite changed array indexes   |
| Split or merge occurrences ambiguously                      | Invalidate the affected references                                 |
| Add nodes or marks                                          | Never assign them a previously existing label within the batch     |

Resolve exact mark occurrences, including marks on atoms. A mark label is not an
inferred continuous formatting range. If its owner splits into multiple marked
nodes, do not silently expand that label into a reference to all of them. The
enclosing paragraph can remain addressable even when descendant references become
ambiguous.

Invalidating a reference does not itself reject the edit that caused the change.
A later call that attempts to use that reference rejects the whole staged batch.
This allows destructive edits when no subsequent call depends on the removed or
ambiguous target.

Generic tracking cannot infer every tool's intent. Allow trusted tool definitions
to provide explicit continuity effects alongside their transaction when they
intentionally reconstruct an existing target, such as an attribute update
implemented by replacement. Validate declared effects against the resulting
document and reference kind/cardinality. Client arguments cannot declare these
effects or resurrect references invalidated by earlier calls.

Custom tools that compose supported standard steps use the same tracker. Reject
unsupported custom steps clearly until a tracking rule or adapter is supplied.
The exact tool-result/adapter API remains an implementation decision; reference
effects must not rely on arbitrary transaction metadata, whose merging is already
unsupported by the current batch API.

## Staging and host publication

Extend the existing staged `dispatchTools` execution path:

1. Capture the starting state and verify the supplied snapshot.
2. Create a candidate state and a private reference tracker from that snapshot.
3. Parse the next call's arguments and resolve its selectors against the candidate.
4. Execute the tool and validate its transaction and resulting document.
5. Update the tracker through the transaction before resolving the next call.
6. If any call fails, discard the candidate and tracker without host dispatch.
7. After all calls succeed, dispatch one combined transaction.
8. Read the actual host document and return its labeled snapshot.

Staging failures leave host state and its observed snapshot unchanged. Handlers
must avoid external side effects and must not publish state themselves.

Retain current batch restrictions: intermediate candidates have no plugins, tools
depending on plugin state are unsupported, and transaction metadata merging is
unsupported. The host runs plugins at final dispatch. Appended changes must appear
in the response; a filtered transaction must not cause core to return an unaccepted
candidate snapshot. The existing void dispatch callback does not distinguish
filtering from a successful no-op; do not claim confirmed acceptance from it.

Core cannot undo state changes or external effects performed by a host callback
that subsequently throws. Staging atomicity does not promise durable atomic
publication or persistence.

## Errors and transport

Expose structured errors distinguishing stale/unavailable snapshots, unknown
references, wrong reference kinds, invalidated targets, inapplicable selectors,
unsupported tracking, and ordinary tool validation/execution failures. Batch
errors identify the failing zero-based call index and reference when applicable.
Illustrative payload:

```json
{
  "error": "reference_invalidated",
  "callIndex": 1,
  "ref": "@n2",
  "reason": "target_deleted"
}
```

Core owns resolution and tracking. The server forwards submissions and errors;
the CLI sends selectors and displays responses without implementing ProseMirror
coordinates or reference mapping. Use the same core path for local and remote
execution, including single-call submissions.

Zod contracts `ExecuteToolsRequest` and `ExecutionError` are included in the
TypeScript/Go generation pipeline. Shared fixtures exercise batch requests and
indexed errors, including call index zero. Tool discovery continues describing
each tool's argument schema; no generated HTTP client or OpenAPI layer is added.

## Implementation increments

1. **Reference resolution — implemented:** retain the current snapshot index, validate snapshot
   context, add shared selectors/context helpers, and convert `text.insert`.
2. **Batch tracking — implemented:** preserve surviving references, record invalidations, support
   explicit continuity where necessary, and discard candidate tracking on failure.
3. **Server and CLI — implemented:** carry snapshot context for single and multiple calls,
   expose structured errors and updated discovery, and exercise actual CLI edits.

## Acceptance checks

- Resolve node/mark occurrences, node edges, and root content boundaries under
  custom schemas. Cover text nodes, marked inline atoms, and non-leaf atoms.
- Reject stale/unavailable snapshots before tool execution; selection-only changes
  preserve scope. Do not rebind old labels to an automatically fetched snapshot.
- Inserting or deleting earlier siblings preserves the intended later target.
  Repeated edits using a paragraph's `end` use the intermediate document's end.
- Shared nodes/marks at different paths remain distinct targets.
- Deleting a target invalidates its reference and descendant references. A later
  use fails the batch; inserting identical content does not revive the reference.
- Removing one mark does not retarget labels for other marks on that owner.
- Formatting that splits text with an empty position map invalidates ambiguous
  node/mark references. Unaffected container references remain usable.
- Replacement, split, merge, and explicit continuity effects follow documented
  rules. Unsupported steps and invalid continuity declarations fail clearly.
- Literal reference-like strings and attribute data are never resolved implicitly.
- A later failure dispatches nothing and leaves document, snapshot, and reference
  state unchanged. A successful batch dispatches once.
- Host-appended edits appear in the returned snapshot. Host filtering returns the
  actual unchanged snapshot rather than the staged candidate.
- CLI single-call and batch edits require no absolute positions and work under
  default, custom, and root prefixes. Shared protocol fixtures and generated Go
  representations cover the new contract.
- Run generation checks, type checking, unit/integration suites, and the build.

## Follow-up plan

The [node and mark tools plan](tool-extensions.md) adds local receiver-directed
dispatch and root label `@d1` in T2, preserving these snapshot, tracking,
invalidation, and staging guarantees. The original named-tool APIs remain
available. Exact text matching and receiver HTTP/CLI commands remain later
milestones. `@d1` now replaces the original root node label, with ordinary node
numbering starting at its first child.

## Deferred work

Durable identity across requests, automatic split/merge identity recovery,
command-result aliases for targeting newly created content within the same batch,
text-search/range selectors, automatic rebasing, asynchronous revision-aware
publication, durable drafts, and persistence remain later work. Newly created
content becomes addressable through the returned snapshot for the next request.
