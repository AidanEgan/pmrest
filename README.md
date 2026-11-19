# pmrest

Command-based ProseMirror editing: a TypeScript core, a vanilla Node HTTP server,
optional node/mark definitions, and a Go CLI. Core runs without networking and
uses the host's live `EditorState`, schema, and transaction dispatcher.

## Try the browser editor

Requires Node.js 24+, npm, and Go 1.24+.

```sh
npm ci
npm run build:cli
npm run example:app
```

Open [localhost:3000](http://localhost:3000) and edit the document. In another
terminal, run these commands from the repository root to read your browser edits
and add a paragraph that appears in the editor.

```sh
./bin/pmrest get --pretty
./bin/pmrest run appendChild --type paragraph --args '{"text":"Hello from the CLI"}'
```

The browser syncs automatically. Reloading the page keeps the document, and
restarting the server resets it. Set `PORT=3001` before starting the app and
append `--port 3001` to CLI commands if port 3000 is in use.

To edit the example with an agent, point it at the [pmrest CLI skill](skills/pmrest/SKILL.md).
For example, ask it to use that skill to inspect the document and append a
paragraph to the running demo.

## Run the server-only example

Requires Node.js 24+, npm, and Go 1.24+.

```sh
npm ci
npm run build
npm run example
```

In another terminal:

```sh
./bin/pmrest get
./bin/pmrest get --pretty
./bin/pmrest get --slice='@n1' --pretty
./bin/pmrest get --depth=1 --pretty
./bin/pmrest get schema nodes
./bin/pmrest get schema nodes paragraph
./bin/pmrest get schema marks link
./bin/pmrest get operations
./bin/pmrest get operations --ref '@n1'
./bin/pmrest run appendChild --type paragraph --args '{"text":"Hello"}'
./bin/pmrest run insertText --ref '@n1' --args '{"edge":"start","text":"New "}'
```

The default connection is `http://localhost:3000/pmrest`. Commands accept
`--host`, `--port`, and `--base-path`; the example uses `HOST`, `PORT`, and
`BASE_PATH` environment variables. The CLI prints formatted JSON by default.
`get --pretty` prints a compact document outline with snapshot and occurrence
references. Add `--slice REF` to read just one node and its descendants in
either format, or `--depth=1` to show the read root and its direct children.
Errors use stderr and a nonzero exit status. Raw JSON numbers and custom fields
survive CLI transport without Go floating-point conversion.

## Single invocation model

```text
pmrest run OPERATION [--ref REF] [--type TYPE] [--range FROM..TO] [--snapshot ID] [--args JSON]
pmrest run-batch --file PATH|-
```

Every operation belongs to the actual receiver's registered node/mark definition.
Omitting `--ref` selects the document root `@d1`. `--type` supplies `args.type`
for operations such as creation or mark application; operation-specific input
schemas determine when a type is required. Supplying a top-level type in both
`--type` and `--args` is an error. Without `--type`, custom JSON argument shapes
remain available.

There is no separate named-tool registry, `get tools`, or `/tools` route. An
application-wide command is an operation on the document definition. Missing or
disabled operations never fall back to another registry. The old positional
`run REF OPERATION` syntax is removed.

By default, document reads and editing successes return labelled JSON.

```json
{
  "snapshot": "opaque-current-id",
  "document": {
    "$ref": "@d1",
    "type": "doc",
    "content": [{ "$ref": "@n1", "type": "paragraph" }]
  }
}
```

Real output retains text, attributes, children, and marks. Node/mark labels are
projection metadata, not editor attributes. Use labels from returned documents;
a batch can also assign aliases to reported outputs for later calls within that
batch. Both kinds of targets follow their occurrences through staged edits. See
[CLI batches](packages/cli/README.md#batches).

Snapshots are optional preconditions. A matching explicit ID proceeds; omission
proceeds on the current document; an incorrect ID fails with `stale_snapshot`.
Core observes external host edits before comparing. No initial GET, client
session, or CLI cache is required. Snapshot IDs are not durable revision history.

## Local core

```ts
import { createCore } from "@pmrest/core"
import { createDocumentTool, createParagraphTool, createTextTool } from "@pmrest/tools-basic/nodes"

const core = createCore({
  getState: () => state,
  dispatchTransaction: (transaction) => {
    state = state.apply(transaction)
  },
  nodeTools: [createDocumentTool(), createParagraphTool(), createTextTool()],
})
core.dispatchOperation({
  operation: "appendChild",
  args: { type: "paragraph", text: "Hello" },
})
const result = core.read()
```

The schema must already define the registered types. Core installs no editing
operations by default. Consumers define custom behavior with `defineNodeTool`,
`defineMarkTool`, and typed Zod operation/creation/application handlers. Definitions
support inheritance, overrides, and explicit removal. The dispatcher can use
`state.apply`, `view.dispatch`, or the application's own synchronous mechanism.

The basic collection includes document, text, paragraph, heading, code block,
blockquote, image, hard break, horizontal rule, bold, italic, underline, strike,
inline code, and link factories. Structural `wrap`, `lift`, and `convertTo` retain
content and use registered destination creators. Factories bind host schema
names and leave validation/mark permissions to that schema.

## Packages and contracts

- [Core API](packages/core/README.md): local reads, discovery, definitions,
  construction, dispatch, reference tracking, and errors.
- [Basic definitions](packages/tools-basic/README.md): optional node/mark factories.
- [Vanilla server](packages/server-vanilla/README.md): GET discovery and POST execution.
- [Browser example](packages/example-app): a ProseMirror editor sharing a document with the CLI.
- [CLI](packages/cli/README.md): connection flags, calls, batches, and diagnostics.
- [Protocol generation](protocol/README.md): Zod -> TypeScript -> Quicktype -> Go.
- [Architecture](docs/architecture.md), [roadmap](docs/roadmap.md), and
  [single invocation contract](docs/single-invocation-model.md).

There is no OpenAPI/generated HTTP client. The packages are private at version
0.0.0. Persistence, durable drafts, authentication, and HTTPS hosting
remain future work. Standard nested list operations
and optional task bindings are implemented in `@pmrest/tools-basic/lists`; see
[the list guide](packages/tools-basic/LISTS.md). Table foundations and unit-cell structure (creation, validation, clearing,
header conversion, and row/column insertion/removal) are implemented in
`@pmrest/tools-basic/tables`; see [the table guide](packages/tools-basic/TABLES.md).
Merged-cell and span-aware operations (TB3) are implemented; see the [plan](docs/list-and-table-tools.md).

## Development

```sh
npm run check
npm run vet:go
npm run build
npm run test:watch
npm run format
npm run fmt:go
```

Checks include Biome lint/format, generated contract drift, package/test
typechecking, Vitest, and Go tests. The [harness](tests/README.md) uses Vitest,
ProseMirror test builders, temporary servers, and real Go CLI executables.
TypeScript remains pinned to 5.9.3 for generator compatibility. No second test
framework or Docker service is required.
