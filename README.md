# prosemirror-rest

Read a ProseMirror document and discover its schema locally, expose them through
a small Node HTTP server, and print the results using a Go CLI.

## Run the example

Requires Node.js 24+, npm, and Go 1.24+.

```sh
npm ci
npm run build
npm run example
```

In another terminal:

```sh
./bin/prosemirror-rest get
./bin/prosemirror-rest get schema
./bin/prosemirror-rest get schema nodes
./bin/prosemirror-rest get schema nodes paragraph
./bin/prosemirror-rest get schema marks
./bin/prosemirror-rest get schema marks link
```

The default URL is `http://localhost:3000/pmrest/document`. The response is the
current document JSON, not the editor schema definition. The CLI prints formatted
JSON to stdout, preserves custom fields and numeric literals, and writes failures
to stderr with exit status 1.

For a custom route prefix:

```sh
HOST=127.0.0.1 PORT=3001 BASE_PATH=/api/pmrest npm run example
./bin/prosemirror-rest get --host 127.0.0.1 --port 3001 --base-path /api/pmrest
```

## Core: no networking

```ts
import { createCore } from "@prosemirror-rest/core"

const core = createCore({ getState: () => editorState })
const document = core.read()
const nodes = core.listNodeTypes()
const paragraph = core.readNodeType("paragraph")
const marks = core.listMarkTypes()
const link = core.readMarkType("link")
```

The getter supplies the current `EditorState` on every read, so replacing that
state does not leave the core reading an old snapshot. Core returns document
`toJSON()` data checked for JSON-compatible wire values. It neither modifies the
state nor includes the selection or plugin state. No separate schema argument
is needed for reading.

Schema discovery reads `getState().schema` on every call. `readSchemaOverview()`
returns the top node type and discovery resource names. Node/mark lists contain
names in declaration order; drilldowns describe one type's groups, attributes,
constraints, and behavior. Unknown types throw `UnknownSchemaTypeError`.

Node details preserve exact content expressions and resolve permitted mark names.
`allowedMarks` concerns marks on a node's children, including inline atoms.
Attribute defaults carry a `kind` (`none`, `json`, or `unrepresentable`) and a
`value` (null except when carrying a JSON default). A JSON null default therefore
differs from no default. Validation descriptions identify primitive checks and
custom functions; functions are never sent or executed during discovery.
The runner remains responsible for validating actual edits.

## Vanilla server

```ts
import { startServer } from "@prosemirror-rest/server-vanilla"

const server = await startServer({
  core,
  host: "localhost",
  port: 3000,
  basePath: "/pmrest",
})

// Later: server.close()
```

The server uses Node's HTTP implementation without a framework. Each GET reads
fresh document state and returns it directly, with no response envelope. Custom
prefixes and trailing slashes are supported; `basePath: "/"` exposes `/document`.
Unknown routes return 404, unsupported methods return 405, and read failures
return a generic JSON error with status 500. Startup rejects if it cannot listen.
Responses use `Cache-Control: no-store`. The CLI uses a ten-second request timeout.

Discovery uses these routes under the same configurable prefix:

| Route | Response |
| --- | --- |
| `GET /pmrest/schema` | Top node type and discovery resources |
| `GET /pmrest/schema/nodes` | Ordered node type names |
| `GET /pmrest/schema/nodes/:name` | Node type descriptor |
| `GET /pmrest/schema/marks` | Ordered mark type names |
| `GET /pmrest/schema/marks/:name` | Mark type descriptor |

Unknown type names return 404; malformed encoded names return 400. The CLI accepts
connection flags before, between, or after resource names. For example:

```sh
./bin/prosemirror-rest get schema nodes paragraph --host 127.0.0.1 --port 3001 --base-path /api/pmrest
```

The Node server and state getter must run in the same process. The example uses
headless ProseMirror state. A live editor in a separate browser requires a bridge
that is outside this first version.

## Repository

```text
packages/core/              TypeScript document/schema read API and Zod wire schemas
packages/server-vanilla/    Node HTTP adapter
packages/cli/               Go module and executable
examples/read-document/    Headless document with marked text and an atomic mention
protocol/                  Generated declarations and shared JSON fixtures
tests/                     Vitest tests, schema-aware fixtures, and CLI harness
tools/                     Type generation
```

The runner scaffold has been renamed to core. Both TypeScript packages are private
npm workspaces. The Go module has no external dependencies; its local module path
will change when a publication path is chosen.

```sh
npm run generate          # Zod -> TS declarations -> Quicktype -> Go
npm run check             # generation drift, TS checks, Vitest and Go tests
npm run test:integration  # build a temporary CLI and run server/CLI scenarios
npm run test:watch        # Vitest; Go changes also rebuild and rerun integration
npm run vet:go
npm run build             # package dist/ directories and bin/prosemirror-rest
npm run fmt:go
npm run clean             # retains checked-in generated sources
```

Tests use Vitest, ProseMirror test builders, ephemeral loopback ports, and the
actual Go executable. The reusable harness accepts a ProseMirror document and
automatically owns server lifecycle and connection flags. See the
[test harness guide](tests/README.md) for fixture and command examples.
Type checking includes test code separately from package project builds.
The TypeScript compiler remains pinned to 5.9.3 for generator compatibility.

This version implements document reads and schema discovery. Editing,
references/annotations, authentication, HTTPS hosting, and browser bridging are not
implemented. The earlier command envelope remains provisional and unused by GET.
There is no OpenAPI or generated HTTP client. See [protocol generation](protocol/README.md),
[architecture](docs/architecture.md), and [roadmap](docs/roadmap.md).
