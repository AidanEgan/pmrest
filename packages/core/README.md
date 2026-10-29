# @prosemirror-rest/core

A network-free read API over an application's current ProseMirror `EditorState`.

```ts
import { createCore } from "@prosemirror-rest/core"
const core = createCore({ getState: () => editorState })
const json = core.read()
const overview = core.readSchemaOverview()
const nodes = core.listNodeTypes()
const node = core.readNodeType("paragraph")
const marks = core.listMarkTypes()
const mark = core.readMarkType("link")
```

Reads call the getter afresh and return document JSON with marks and custom
attributes intact. The returned JSON is detached from the document state.
The application supplies its ProseMirror runtime through the peer dependency.

Schema operations also call the getter afresh. Lists preserve declaration order;
details expose attributes, exact content expressions, groups, resolved mark
permissions/exclusions, and effective behavior. Results are detached from the
runtime schema. Missing types throw the exported `UnknownSchemaTypeError`, whose
`kind` is `node` or `mark` and `typeName` is the requested name.

Attribute discovery includes inherited declarations and uses defaults captured
when ProseMirror compiled the schema, without reevaluating default getters.
JSON-compatible proxy defaults are copied into plain JSON data; accessors,
serialization hooks, and custom validators are not executed during that copy.

Attribute defaults always have `kind` and `value`. `none` and `unrepresentable`
carry null; `json` carries the actual default, which may also be null. Validation
descriptors have `kind: "none"`, `kind: "type"` plus an `expression`, or
`kind: "custom"`. DOM hooks and arbitrary spec metadata are omitted. Discovery
does not run validators or guarantee that an edit fits a particular position.

The `./protocol` export contains Zod wire schemas and inferred TypeScript types.
`ReadDocumentResponseSchema` checks JSON compatibility and a document type field;
it is not a substitute for the application's ProseMirror schema. The command
envelope is reserved for future editing work.

See the [root README](../../README.md) and [generation pipeline](../../protocol/README.md).
