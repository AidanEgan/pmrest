# Test harness

Vitest runs the TypeScript tests. Integration tests use the real core, vanilla
HTTP server, and compiled Go CLI. ProseMirror's test builders make documents
concise without introducing HTML parsing into fixture construction.

## Running tests

```sh
npm ci
npm test                           # Vitest + Go unit tests
npm run test:unit                  # core, HTTP, protocol, and harness helpers
npm run test:integration           # actual CLI against the actual server
npm run test:integration -- -t "get returns"
npm run test:watch                 # interactive Vitest watch mode
npm run typecheck                  # package and test TypeScript checks
npm run check                      # generated-file drift + typecheck + all tests
```

No manually started server or prebuilt binary is required. Each integration file
builds one CLI into a temporary directory before its tests, then removes it.
Every scenario gets a fresh EditorState and a loopback server on an assigned port.
Fixture teardown closes the server even if the test fails.

Watch mode imports TypeScript source directly, so package builds cannot go stale.
Go source/module changes explicitly trigger the CLI integration suite, whose
beforeAll hook rebuilds the temporary binary on each rerun. Changes to the JSON
protocol fixtures explicitly rerun their tests. Watch mode does not run Go unit
tests or TypeScript type checking; run `npm run test:go` and `npm run typecheck`
for those, or use `npm run check` before finishing a change.

## Defining a document and running commands

Add a file under `tests/integration/`:

```ts
import { expect } from "vitest"
import { test } from "../helpers/integration.js"
import { doc, p, strong } from "../fixtures/documents.js"
import { expectDocument } from "../helpers/labeled-document.js"

const scenario = test.extend({
  document: doc(p("Hello ", strong("Ada"))),
  basePath: "/api/pmrest",
})

scenario("get returns marked text", async ({ harness, document }) => {
  const result = await harness.cli(["get"])

  expect(result.exitCode).toBe(0)
  expect(result.stderr).toBe("")
  expectDocument(JSON.parse(result.stdout), document.toJSON())
})
```

The fixture can be a directly constructed ProseMirror Node, as above, or a
test-scoped factory using Vitest's fixture callback. Nodes are immutable; each
scenario still creates its own EditorState. `document.check()` runs before server
startup, so structurally invalid fixture documents fail immediately.

Use one harness for an ordered sequence of commands:

```ts
const first = await harness.cli(["get"])
const second = await harness.cli(["get"])
expect(JSON.parse(second.stdout)).toEqual(JSON.parse(first.stdout))
```

Schema discovery uses the same harness and the document's actual schema:

```ts
const names = await harness.cli(["get", "schema", "nodes"])
expect(JSON.parse(names.stdout).nodes).toContain("paragraph")
const detail = await harness.cli(["get", "schema", "nodes", "paragraph"])
expect(JSON.parse(detail.stdout).contentExpression).toBe("inline*")
```

`fixtures/discovery.ts` supplies a second schema with a custom top node, groups,
content ordering, restricted marks, required attributes, and a marked inline atom.

The harness supplies host, port, and prefix flags. Explicit flags after the command
can override them for negative tests:

```ts
const result = await harness.cli(["get", "--base-path", "/missing"])
expect(result.exitCode).toBe(1)
expect(result.stdout).toBe("")
expect(result.stderr).toContain("404")
```

Integration fixtures accept `nodeTools`, `markTools`, and optional host `plugins`,
with empty registries by default. Use `get operations [--ref REF]` for discovery.
Test-only `documentOperations` fixtures are composed onto the actual root
definition by `helpers/document-operations.ts`; they exercise the same receiver
execution path and are not exported by the library.

Normal nonzero CLI exits are returned for assertions. Missing executables,
signals, output-buffer overflow, and timeouts are harness errors. Commands use
argument arrays and no shell. CLI calls are asynchronous so the in-process HTTP
server can respond. The default CLI execution deadline is 15 seconds; Go builds
have a 90-second deadline. Deadline termination uses SIGKILL so a child's SIGTERM
handler cannot keep the test waiting. Server cleanup also closes active connections.

## Custom schemas, atoms, and positions

`fixtures/documents.ts` defines a small schema and exports builders for it:

```ts
doc(
  p(
    { note: { custom: true } },
    "Hello ",
    strong(link({ href: "/people/42" }, mention({ userId: "u42", label: "Ada" }))),
  ),
)
```

For another schema, use `builders(yourSchema)` from `prosemirror-test-builder`.
The resulting document carries its own schema; the harness doesn't assume the
shared fixture schema. Raw JSON can be loaded through that schema before passing
a Node to the harness, but HTML conversion is not part of this version.

Builders also allow named positions:

```ts
const document = doc(p("Hello <start>Ada<end>"))
expect(document.tag.start).toBe(7)
expect(document.tag.end).toBe(10)
```

Tags are fixture metadata and do not appear in document JSON. They are unrelated
to the snapshot-scoped `$ref` labels returned by document reads.

`expectDocument(response, expectedJSON)` validates the labeled envelope and then
compares its document after stripping only node/mark labels. It preserves
attribute data, including application `$ref` fields. Tests can also compare
snapshot identifiers directly to verify scope changes after edits or stable
scope across unchanged reads. `unit/labeling.test.ts` checks the projection index,
shared occurrences, atoms, and source immutability.

Prefer explicit expected documents for edit scenarios. Snapshots are available
through Vitest, but aren't automatically generated or updated by the harness.
Keep HTTP-specific assertions in unit tests and user-visible CLI behavior in
integration tests. The harness applies tool transactions to its state. A test
can read the document, then call `harness.cli(["run", "insertText", "--ref", "@n1", "--snapshot",
snapshot, "--args", JSON.stringify({ edge: "start", text: "New " })])`
then `harness.cli(["get"])` to assert the changed document. Rejected calls leave
the harness document unchanged. Core batch reference tracking is covered by `unit/reference-tracking.test.ts`.
Integration tests submit batch files through `run-batch --file`, check reference
tracking and rollback at all route prefixes, and assert indexed CLI errors. Go
tests cover file/stdin input, unchanged JSON numbers, and failure diagnostics.

`integration/receiver-cli.test.ts` exercises discovery, first/Nth text marks,
marked atoms, relative creation, custom approval, mixed node/mark batches,
rollback and host plugins at real CLI boundaries.
Use `harness.cli(["run-batch", "--file", "-"], JSON.stringify({ snapshot, calls }))`
for stdin batches. All receiver single calls use the same staged HTTP contract.

`fixtures/basic-definitions.ts` binds the full basic collection to representative
schemas with default and alternate names. Runtime validators control heading
levels, code languages, image paths, and links. `unit/basic-definitions.test.ts`
checks every factory, and `integration/basic-definitions-cli.test.ts` exercises
mixed batches, consumer overrides, rollback, and post-read targeting of newly
created occurrences through the actual CLI.

`fixtures/structural-definitions.ts` adds blockquotes, shared attributes,
isolating/atomic containers, and constrained parents. `unit/structural-operations.test.ts`
checks exact wrap/lift/conversion, destination creators, preservation, boundary
rejection, and reference rollback. `integration/structural-cli.test.ts` runs the
same operations/discovery through the real CLI with alternate names and route
prefixes, including custom creators and failed-batch readback.

`integration/single-invocation.test.ts` covers command-first execution with a
custom root, omitted ref/snapshot, hoisted type, stale IDs, invalid flag sources,
and removed legacy commands. `unit/optional-snapshots.test.ts` additionally checks
first use, external host edits, custom inputs, and single-baseline batches.
Snapshots are optional preconditions, not mandatory initial-read tokens.

`fixtures/lists.ts` uses stock schema-list specs with default and renamed role
bindings. `unit/lists.test.ts` covers list creation, ranges, wrapping, conversion,
nesting, splitting, task state, creator overrides, marked atoms, conservative
continuity, CJS hosts, and rollback. `integration/lists-cli.test.ts` exercises
these commands with the real Go CLI, including `--range` and alternate prefixes.

`fixtures/tables.ts` uses upstream table specs with default/renamed roles and
restrictive cell content. `unit/tables.test.ts` and `unit/table-geometry.test.ts`
cover TB1 creators, bounds before logical-grid allocation, malformed input,
protected geometry, header conversion, content references, CJS hosts, and
rollback. `integration/tables-cli.test.ts` exercises discovery and cell commands
through the real CLI/server with alternate names and route prefixes.

`unit/table-structure.test.ts` covers TB2 row/column insertion/removal, exact
content and width preservation, explicit header types, creator inputs/overrides,
limits, CJS/custom-root hosts, shared occurrences, surviving/removed references,
and rollback. `integration/table-structure-cli.test.ts` exercises the six
operations and failed batches through the real CLI with renamed schemas, route
prefixes, snapshots, and custom row creators.

`unit/table-spans.test.ts` and `integration/table-spans-cli.test.ts` cover TB3
merge/split, reversed/invalid rectangles, crossing spans, moved anchors, widths,
custom/disabled creators, marked atoms, ambiguous references, CommonJS/root-table
hosts, real CLI range syntax, snapshots, and failed-batch rollback.

LT1 uses `fixtures/generalized.ts`, `unit/generalized-lists.test.ts`,
`unit/nested-tables.test.ts`, and `integration/generalized-cli.test.ts` for
schema-driven list content, later-textblock splitting, nested geometry isolation,
creator rules, surviving/deleted references, custom roots/CJS, and CLI rollback.
