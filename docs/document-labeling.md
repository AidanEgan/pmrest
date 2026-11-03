# Document labeling: stage 1 plan

Status: implemented. Stage 1 adds labels and CLI visualization.
[Stage 2](reference-targeting.md) plans label-based tool targeting and reference
tracking within submissions; this milestone does not resolve labels for editing
or change the position-based tool arguments.

The completed [single invocation model](single-invocation-model.md) supersedes
earlier position-based commands and mandatory snapshot submission. The labeled
read projection and occurrence scope described here remain in use.

## Default read contract

Labeled snapshots become the ordinary document representation:

- `core.read()` returns `{ snapshot, document }`.
- GET `<basePath>/document` returns that same shape.
- `pmrest get` prints the labeled snapshot automatically.
- Successful tool execution responses also return that shape, using the actual
  document read after host dispatch, including any host plugin changes.

There is no opt-in labeling flag, alternate labeled endpoint, or raw CLI mode in
this milestone. This deliberately changes the current bare-document response.
Verification can use the host's `state.doc.toJSON()` directly.

`snapshot` is an opaque string identifying the observed document snapshot within
the core's lifetime. `document` is the existing ProseMirror JSON structure with
one reserved `$ref` field added directly to each node and each mark occurrence:

```json
{
  "snapshot": "s1",
  "document": {
    "$ref": "@d1",
    "type": "doc",
    "content": [
      {
        "$ref": "@n1",
        "type": "paragraph",
        "content": [
          {
            "$ref": "@n2",
            "type": "text",
            "text": "Hello",
            "marks": [{ "$ref": "@m1", "type": "strong" }]
          }
        ]
      }
    ]
  }
}
```

Labels are embedded in the returned JSON, not added to the live ProseMirror
document, schema, attributes, or saved content. An application attribute named
`$ref` remains under `attrs` and is preserved. Preserve all original text,
attributes, content, and mark order; do not compress nodes or omit defaults.

## Label allocation

Use `@d1` only for the root document; other node occurrences use `@n1`, `@n2`, ...
and mark occurrences use `@m1`, `@m2`, ... . The root does not consume a node
counter. Traverse in a defined order: visit a node, label its marks in their
existing order, then visit its children left to right. Containers, text nodes,
leaf atoms, and non-leaf atoms all receive node labels. This namespace supersedes
the original all-`@n` projection under [tool milestone T2](tool-extensions.md#t2-receiver-execution-batches-and-document-reference).
Traverse a non-leaf atom's children normally and label its own marks too.

Labels identify occurrences at paths, not JavaScript object identities. Reusing
the same immutable node at two paths produces two labels. Equal or shared mark
objects attached to different nodes receive distinct labels. Multiple marks on
one node also have distinct labels.

A mark label describes one entry in one node's `marks` array. A visually
continuous bold span covering text, an inline atom, and more text can have three
mark labels. Stage 1 does not infer a range spanning those occurrences. Only
actual node content and marks are traversed; objects inside attributes are data,
even if they contain keys such as `type`, `content`, `marks`, or `$ref`.

## Snapshot scope and reliability

Label allocation is deterministic for an unchanged document. Keep the snapshot
identifier stable while the observed document is unchanged; selection-only and
plugin-state-only updates do not change it. An observed document change creates
a new identifier. Observing A, then B, then A again creates three snapshot scopes.
Identifiers are not durable storage revisions and need not survive core restart.

Counters may restart for each snapshot. The identity is the pair
`(snapshot, label)`: `@n2` by itself does not promise the same target after edits.
Do not claim durable node identity through insertion, text splitting, merging,
undo, or moves. This is separate from the longer-term draft reference lifecycle.
Stage 2 will need to verify snapshot scope before accepting a label as a target.

Capture the current document once per read. Generate its labels, snapshot scope,
and internal index from that one captured document so concurrent later reads or
host updates cannot mix representations.

## Core implementation boundary

Add a pure `labelDocument(document)` projection that produces annotated JSON and
an internal sidecar index. The index maps labels to node paths, or to an owning
node path and mark index. It does not need to be sent to the CLI. Keep this
projection independent of snapshot lifecycle and transport.

`core.read()` manages the current observed snapshot and invokes the projection.
Return detached data so modifying a response cannot alter the runtime document,
cached snapshots, or indexes. Stage 1 need only retain current snapshot metadata;
it does not introduce a history store, persistence, or a public target resolver.

## Protocol, server, and visualization

Update the document response's Zod contract for the snapshot envelope and labeled
node/mark JSON, then regenerate TypeScript and Go artifacts through the existing
pipeline. Include a shared fixture with text, attributes, multiple marks, and a
marked inline atom. Schema and tool discovery responses remain as they are.

The server continues forwarding core reads for document GET and successful tool
execution. The CLI keeps formatting JSON while preserving arbitrary attributes
and numeric literals. Pretty-printed annotated JSON is the initial visualization:
labels appear beside the structures they identify. A tree renderer, filtering,
and a separate display language are outside this milestone.

Update examples and documentation to show `pmrest get`, a position-based edit,
and another `get` showing the new snapshot. All normal document-returning paths
must use the same contract; a rejected edit that leaves the document unchanged
must leave snapshot scope unchanged too.

## Acceptance checks

- Every node and mark occurrence has exactly one unique label within its snapshot;
  index entries and projected occurrences agree in both directions.
- Stripping only projection metadata from nodes and marks reconstructs the source
  `doc.toJSON()` data, including reserved keys and nested attribute values.
- Equal/shared nodes and marks receive labels per occurrence. Cover text nodes,
  marked inline atoms, non-leaf atoms with content, and custom schemas.
- Repeated unchanged reads reproduce labels and snapshot scope. Observed document
  changes rotate scope; selection-only changes do not. An observed A/B/A sequence
  does not reuse the first scope.
- Projection and consumer mutation of returned data do not mutate host state or
  affect later reads.
- CLI GET and tool execution output both contain the labeled envelope, under
  default, custom, and root route prefixes. Update existing document assertions
  for the envelope and verify original content separately from annotations.
- Shared Zod/Go fixtures preserve the representation. Run generation checks,
  type checking, the existing unit/integration suites, and the build.

## Next stage

The [stage 2 reference-based editing plan](reference-targeting.md) covers
label-based arguments, snapshot checks, semantic selectors, reference tracking
through batches, and failure behavior. General range selectors, durable draft
identities, and persistence remain later work.
