# pmrest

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
./bin/pmrest get
./bin/pmrest get schema
./bin/pmrest get schema nodes
./bin/pmrest get schema nodes paragraph
./bin/pmrest get schema marks
./bin/pmrest get schema marks link
./bin/pmrest get tools
./bin/pmrest get operations '@n1' --snapshot ID_FROM_GET
# Use the snapshot ID from the preceding get.
./bin/pmrest run '@n1' insertText --snapshot ID_FROM_GET --args '{"edge":"start","text":"Hello "}'
./bin/pmrest get
```

The default URL is `http://localhost:3000/pmrest/document`. The response is the
current labeled snapshot, `{ snapshot, document }`. The CLI prints formatted
JSON to stdout, preserves custom fields and numeric literals, and writes failures
to stderr with exit status 1.

Labels appear directly beside the nodes and mark occurrences they identify:

```json
{
  "snapshot": "opaque-snapshot-id",
  "document": {
    "$ref": "@d1",
    "type": "doc",
    "content": [{ "$ref": "@n1", "type": "paragraph" }]
  }
}
```

This excerpt illustrates the envelope; actual output retains all text,
attributes, children, and marks. Labels are always included. Snapshot scope stays
stable for an unchanged observed document and changes after an observed edit.
Labels are output metadata, not attributes stored in the editor. Receiver
operations use labels, semantic edges, and text matches with the snapshot from
the read. Batch references track surviving targets through staged edits.

For a custom route prefix:

```sh
HOST=127.0.0.1 PORT=3001 BASE_PATH=/api/pmrest npm run example
./bin/pmrest get --host 127.0.0.1 --port 3001 --base-path /api/pmrest
```

## Core: no networking

```ts
import { createCore } from "@pmrest/core"

const core = createCore({ getState: () => editorState })
const snapshot = core.read()
const nodes = core.listNodeTypes()
const paragraph = core.readNodeType("paragraph")
const marks = core.listMarkTypes()
const link = core.readMarkType("link")
```

The getter supplies the current `EditorState` on every read, so replacing that
state does not leave the core reading an old snapshot. Core returns a snapshot
envelope with annotated `toJSON()` data checked for JSON-compatible wire values. It neither modifies the
state nor includes the selection or plugin state. No separate schema argument
is needed for reading.

Schema discovery reads `getState().schema` on every call. `readSchemaOverview()`
returns the top node type and discovery resource names. Node/mark lists contain
names in declaration order; drilldowns describe one type's groups, attributes,
constraints, and behavior. Type drilldowns also include `tool` descriptors with
registration status, effective operations, and creation/application input schemas.
`core.readOperations(target, { snapshot })` discovers an existing receiver's
operations locally. Unknown types throw `UnknownSchemaTypeError`.

Node details preserve exact content expressions and resolve permitted mark names.
`allowedMarks` concerns marks on a node's children, including inline atoms.
Attribute defaults carry a `kind` (`none`, `json`, or `unrepresentable`) and a
`value` (null except when carrying a JSON default). A JSON null default therefore
differs from no default. Validation descriptions identify primitive checks and
custom functions; functions are never sent or executed during discovery.
The runner remains responsible for validating actual edits.

## Vanilla server

```ts
import { startServer } from "@pmrest/server-vanilla"

const server = await startServer({
  core,
  host: "localhost",
  port: 3000,
  basePath: "/pmrest",
})

// Later: server.close()
```

The server uses Node's HTTP implementation without a framework. Each GET reads
fresh document state and returns the labeled `{ snapshot, document }` envelope. Custom
prefixes and trailing slashes are supported; `basePath: "/"` exposes `/document`.
Unknown routes return 404, unsupported methods return 405, and read failures
return a generic JSON error with status 500. Startup rejects if it cannot listen.
Responses use `Cache-Control: no-store`. The CLI uses a ten-second request timeout.

Discovery uses these routes under the same configurable prefix:

| Route                                        | Response                                               |
| -------------------------------------------- | ------------------------------------------------------ |
| `GET /pmrest/schema`                         | Top node type and discovery resources                  |
| `GET /pmrest/schema/nodes`                   | Ordered node type names                                |
| `GET /pmrest/schema/nodes/:name`             | Node type descriptor                                   |
| `GET /pmrest/schema/marks`                   | Ordered mark type names                                |
| `GET /pmrest/schema/marks/:name`             | Mark type descriptor                                   |
| `GET /pmrest/operations/:target?snapshot=ID` | Effective operations for that snapshot-scoped receiver |
| `GET /pmrest/tools`                          | Registered tools with optional descriptions            |
| `GET /pmrest/tools/:name`                    | Tool description and informational input JSON Schema   |

Unknown type names return 404; malformed encoded names return 400. The CLI accepts
connection flags before, between, or after resource names. For example:

```sh
./bin/pmrest get schema nodes paragraph --host 127.0.0.1 --port 3001 --base-path /api/pmrest
```

The Node server and state getter must run in the same process. The example uses
headless ProseMirror state. A live editor in a separate browser requires a bridge
that is outside this first version.

## Repository

```text
packages/core/              TypeScript document/schema read API and Zod wire schemas
packages/tools-basic/       Opt-in node/mark behavior and controlled creation
packages/server-vanilla/    Node HTTP adapter
packages/cli/               Go module and executable
examples/read-document/    Headless document with marked text and an atomic mention
protocol/                  Generated declarations and shared JSON fixtures
tests/                     Vitest tests, schema-aware fixtures, and CLI harness
tools/                     Type generation
```

The runner scaffold has been renamed to core. The TypeScript packages are private
npm workspaces. The Go module has no external dependencies; its local module path
will change when a publication path is chosen.

```sh
npm run generate          # Zod -> TS declarations -> Quicktype -> Go
npm run check             # generation drift, TS checks, Vitest and Go tests
npm run test:integration  # build a temporary CLI and run server/CLI scenarios
npm run test:watch        # Vitest; Go changes also rebuild and rerun integration
npm run vet:go
npm run build             # package dist/ directories and bin/pmrest
npm run fmt:go
npm run clean             # retains checked-in generated sources
```

Tests use Vitest, ProseMirror test builders, ephemeral loopback ports, and the
actual Go executable. The reusable harness accepts a ProseMirror document and
automatically owns server lifecycle and connection flags. See the
[test harness guide](tests/README.md) for fixture and command examples.
Type checking includes test code separately from package project builds.
The TypeScript compiler remains pinned to 5.9.3 for generator compatibility.

Core supports registered node/mark definitions with inherited, overridden, or
removed operations. `@pmrest/tools-basic/nodes` and `@pmrest/tools-basic/marks`
provide generic behavior and
factories for document/text/paragraph, heading, code block, blockquote, image, hard break,
horizontal rule, and common marks (bold, italic, underline, strike, inline code,
link). Each binds an existing schema type and uses the host's validation and
permissions. Register these explicitly with
`createCore({ nodeTools, markTools })`; core installs no default editing tools.
See [node and mark definitions](packages/core/README.md#node-and-mark-definitions).

The example exposes `pmrest get operations '@n1' --snapshot ID` and
`pmrest run '@n1' insertText --snapshot ID --args '{"edge":"end","text":"Hello"}'`.
Remote receiver commands use POST `/execute`, with single calls represented as
one-element staged batches. Readback reflects actual host plugin results.
Type drilldowns describe creation/application inputs; unsupported schemas are
explicitly null and runtime validation remains authoritative.

Ordered batches use `pmrest run-batch --file batch.json` (or `--file -` for stdin).
Receiver calls are `{ target, operation, args }`; named batches use `{ name, args }`
and cannot be mixed with receiver shapes. Explicit application-wide named tools
remain supported by `defineTool` and `pmrest run NAME --snapshot ID --args JSON`
through `/tools/:name`, retaining single-call plugin/metadata semantics. No
unrestricted named text alias is shipped. Snapshot checks reject stale labels
without automatic retries or relabeling. See [batch input and errors](packages/cli/README.md#batch-execution).
Drafts, durable revision checks, authentication, HTTPS hosting, and browser
bridging are not implemented. The earlier command envelope remains provisional
and unused by GET.
There is no OpenAPI or generated HTTP client. See [protocol generation](protocol/README.md),
[architecture](docs/architecture.md), and [roadmap](docs/roadmap.md).

The next editing milestone is documented in the
[node and mark tools plan](docs/tool-extensions.md): inherited operations per
schema type, reference-directed commands, `@d1`, text matching, and expanded
basic definitions. Definition helpers, registration, local receiver execution,
controlled node creation/basic node operations, text matching/marks, operation
discovery, receiver HTTP/CLI commands, common factories, and T8's structural block
operations are implemented. See the
[core registration API](packages/core/README.md#node-and-mark-definitions).
The example uses registered receiver definitions, bold/link factories, and
heading/blockquote definitions for `wrap`, `lift`, and `convertTo`. Destination
creators control structural creation; incompatible content fails without stripping
marks or nodes. Lists and tables require separate schema-specific milestones.

Before list/table implementation, the planned
[single invocation model refactor](docs/single-invocation-model.md) will unify
execution around document/node/mark operations, add default document targeting,
hoist `--type`, and make snapshots optional. These changes are not implemented;
the commands above still describe the current CLI.

## Linting and formatting

Biome is pinned as a development dependency. `npm run lint` checks handwritten
JavaScript, TypeScript, and JSON; `npm run format` formats them, and
`npm run format:check` verifies formatting. `npm run check` runs both checks before
typechecking and tests. Go continues using `npm run fmt:go` and `npm run vet:go`.

Type assertions (`value as Type` and angle-bracket assertions) are errors through
Biome's `noUnsafeTypeAssertion` rule. Use control-flow narrowing, typed overloads,
or runtime validation instead. `as const` remains permitted. Non-null assertions
are a separate rule and remain permitted under the existing code style.

Generated protocol TypeScript and the npm lockfile are excluded from Biome;
regenerate protocol artifacts with `npm run generate`. Git-ignored build outputs
and dependencies are excluded as well. The assertion rule is currently a nursery
rule, so upgrades should verify its behavior before changing the pinned version.
