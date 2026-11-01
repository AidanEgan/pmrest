# Schema discovery

Status: implemented. The existing document read remains unchanged. This document
records the API, response semantics, implementation sequence, and acceptance checks.

## Goal

Let a consumer discover the active schema incrementally: list available node or
mark types, then inspect an individual type's rules and attributes. Read the
runtime schema from the host's current EditorState; no separate schema input is
needed. Schema types such as `paragraph` are distinct from document instance
references such as `@p1`.

## Discovery surface

All HTTP paths below are relative to the configured base path, `/pmrest` by
default. The existing host, port, and base-path options apply to every command.

| CLI                          | HTTP                          | Response                                        |
| ---------------------------- | ----------------------------- | ----------------------------------------------- |
| `get`                        | `GET /document`               | Existing document JSON                          |
| `get schema`                 | `GET /schema`                 | Top node type and available discovery resources |
| `get schema nodes`           | `GET /schema/nodes`           | Ordered node type names                         |
| `get schema nodes paragraph` | `GET /schema/nodes/paragraph` | One node type descriptor                        |
| `get schema marks`           | `GET /schema/marks`           | Ordered mark type names                         |
| `get schema marks link`      | `GET /schema/marks/link`      | One mark type descriptor                        |

Keep list responses small and preserve schema declaration order. For example:

```json
{
  "nodes": ["doc", "paragraph", "heading", "text", "mention"]
}
```

The corresponding mark list uses `{"marks": ["strong", "link"]}`. The overview
contains `topNodeType` and `resources: ["nodes", "marks"]`; resource names do not
contain HTTP addresses, so the core remains independent of transport and prefix.
An empty mark set returns an empty list.

## Core API and response contracts

The core exposes synchronous, network-free operations:

```ts
core.readSchemaOverview()
core.listNodeTypes()
core.readNodeType("paragraph")
core.listMarkTypes()
core.readMarkType("link")
```

Each operation obtains the current schema through `getState().schema`. Build
detached, JSON-safe descriptors using shared node/mark/attribute description
helpers. Do not serialize the Schema object or reconstruct an executable Schema
in the consumer. Unknown type names produce typed core errors.

The five response contracts and shared descriptor shapes live in core's Zod
protocol definitions. Response schemas use the existing generation
pipeline: Zod -> generated TypeScript -> Quicktype -> Go. No additional protocol
tool or generated HTTP client is required.

## Node and mark detail

Node descriptors contain:

- Name and declared groups.
- Exact content expression, using the empty expression for nodes with no content.
- Declared marks expression when present, plus the resolved `allowedMarks` names.
- Attribute descriptors.
- Effective `isBlock`, `isInline`, `isText`, `isTextblock`, `isLeaf`, and `isAtom`.
- Relevant editing properties: selectable, draggable, code, whitespace, isolating,
  definingAsContext, definingForContent, and linebreakReplacement. Normalize
  defaults and the combined `defining` setting to their effective behavior.

Mark descriptors contain name, declared groups, attribute descriptors, declared
exclusions when present, resolved excluded mark type names, and effective
inclusive, spanning, and code settings. Preserve the direction of exclusions;
one mark excluding another does not imply the reverse.

For example, an abbreviated node descriptor is:

```json
{
  "name": "paragraph",
  "groups": ["block"],
  "contentExpression": "inline*",
  "allowedMarks": ["strong", "link"],
  "attributes": {
    "alignment": {
      "required": false,
      "default": { "kind": "json", "value": "left" },
      "validation": { "kind": "custom" }
    }
  },
  "isInline": false,
  "isLeaf": false,
  "isAtom": false
}
```

Attribute descriptors are identical for nodes and marks:

- `required` reflects the absence of a declared default.
- `default` distinguishes `kind: "none"`, `kind: "json"` with an exact JSON value,
  and `kind: "unrepresentable"` for defaults JSON cannot faithfully represent.
  A default of `null` differs from no default; a declared `undefined` default is
  unrepresentable and does not make the attribute required. All variants include
  `value`; `none` and `unrepresentable` carry null. This uniform field avoids
  Quicktype's omission/null ambiguity and preserves Go round-trip behavior.
  Defaults and required flags come from ProseMirror's compiled attribute table,
  including inherited declarations, so spec default getters are not reevaluated.
  JSON-compatible proxy values are copied into detached JSON data.
- `validation` distinguishes `kind: "none"`, `kind: "type"` with the original
  primitive validation expression, and `kind: "custom"` for a function validator.
  Do not infer types or permitted values from defaults, or execute validators to
  guess their behavior.

Omit DOM rendering/parsing hooks, function source, plugin state, and arbitrary
application metadata. Explicit descriptions or value hints can be added when a
consumer needs them.

## Placement semantics and limits

Preserve content expressions and groups together. For example, `heading block+`
requires a heading followed by one or more blocks; flattening that into a set of
allowed child types would discard ordering and cardinality.

`allowedMarks` describes marks permitted on a node's children. In particular, an
inline atom's permitted marks depend on its containing parent. A mark's spanning
setting concerns DOM serialization, not whether a document may contain adjacent
instances of that mark.

Discovery describes schema rules. Whether a specific edit is valid at a specific
position still depends on the current document and authoritative execution by
the runner. Custom validators and application checks cannot be fully represented
by this response. This milestone adds no local CLI validation or placement-check
endpoint.

## Server and CLI behavior

Reuse the server's JSON responses, no-store policy, prefix normalization, and GET
method handling. Known discovery routes return 405 with `Allow: GET` for other
methods. Unknown routes return 404; unknown node/mark names return 404 with
`unknown_node_type` or `unknown_mark_type`. Malformed encoded names return 400
`invalid_type_name`. Unexpected discovery failures return a generic 500
`schema_read_failed` without exposing exceptions.

Extend Go argument parsing for the resource paths above while preserving existing
`get` usage and flags. Encode type names as URL path segments. Continue formatting
raw JSON response bytes, preserving custom attribute defaults and numeric values.
Invalid commands and failed requests write to stderr and exit nonzero. Update
help text with the list and drilldown forms.

## Implementation sequence and acceptance checks

1. Add Zod contracts, core discovery methods, typed lookup errors, and focused
   core tests. Verify ordered names, empty marks, group expansion, exact content
   expressions, effective defaults, asymmetric exclusions, required/nullable/
   unrepresentable attribute defaults, primitive/custom validators, and atoms.
   Verify reads follow a replaced EditorState/schema and expose no functions or
   mutable references to the host schema.
2. Regenerate TypeScript and Go artifacts. Extend shared protocol fixtures and
   serialization checks for the new descriptor unions and optional fields.
3. Add HTTP discovery routes and tests for success, missing types, methods,
   prefixes, and failures. Keep existing document route behavior covered.
4. Add CLI parsing, help, and requests. Update harness connection-flag insertion
   as needed for nested resource paths. Exercise overview -> list -> detail using
   the actual CLI against a custom schema, including marks on an inline atom,
   custom prefixes, lookup failures, and the unchanged `get` command.
5. Update user/package/protocol documentation and the headless example usage.
   Verify with `npm run check` and the existing build.

## Deferred scope

Complete-schema downloads, bulk detail expansion, filtering, pagination, caching,
schema revisions, browser bridges, command discovery, references, and editing
remain outside this milestone. Do not add dependencies or placeholder APIs for
these features.

## Effective tool descriptors (T5)

Node/mark type drilldowns also include a `tool` descriptor from core's registered
behavior. It contains status, optional description, effective operations and their
input schemas, plus node creation or mark application inputs. Unregistered schema
types remain inspectable. See the [operation discovery contract](../packages/core/README.md#operation-discovery)
for status, null schemas, disabled lifecycles, schema replacement, and receiver
lookup. Existing server/CLI type drilldowns forward this data. Snapshot-scoped
receiver adapters are implemented in T6.
