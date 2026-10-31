# @pmrest/server-vanilla

Node HTTP adapter for `@pmrest/core`.

```ts
const server = await startServer({ core, host: "localhost", port: 3000, basePath: "/pmrest" })
```

`GET /pmrest/document` returns `core.read()` as JSON. Defaults are shown above;
trailing slashes in the prefix are normalized. Port 0 is supported for tests.
The promise resolves after listening, rejects on startup errors, and returns the
Node `http.Server`, which the caller owns and closes using `server.close()`.

Document reads and successful tool execution both return `{ snapshot, document }`.
The document contains `$ref` labels on every node and mark occurrence by default.
The adapter forwards core's snapshot; it does not allocate its own labels or
snapshot identifiers. A subsequent GET of an unchanged document returns the same
snapshot scope. Single-tool execution accepts labels from that snapshot.

Schema discovery uses the same prefix:

- `GET /pmrest/schema`: top node type and discovery resources.
- `GET /pmrest/schema/nodes` and `/pmrest/schema/marks`: ordered type names.
- `GET /pmrest/schema/nodes/:name` and `/pmrest/schema/marks/:name`: one type's details.

Encode type names as URL path segments. Missing types return 404 with
`unknown_node_type` or `unknown_mark_type`; invalid encoded names return 400 with
`invalid_type_name`. Unsupported methods return 405 with `Allow: GET`.
Unexpected discovery failures return a generic 500 `schema_read_failed`.
All responses use `Cache-Control: no-store`.

Tool discovery also uses this prefix: `GET /pmrest/tools` lists registered tools
with optional descriptions, and `GET /pmrest/tools/:name` returns one tool's
description and informational `inputSchema`. Encode names as URL path segments.
Missing tools return 404 `unknown_tool`; malformed names return 400
`invalid_tool_name`; unexpected failures return 500 `tool_read_failed`. Both
GET requests only describe tools. Individual tool routes also accept POST:

```http
POST /pmrest/tools/text.insert
Content-Type: application/json

{"snapshot":"ID_FROM_DOCUMENT_GET","args":{"at":{"ref":"@n2","edge":"start"},"text":"Hello "}}
```

The server validates the JSON envelope, forwards its snapshot and arguments to
`core.dispatchTool`, then returns
`core.read()` as document JSON. Configure core's `dispatchTransaction` callback
to apply the transaction through the host. A read-only core returns 503
`dispatch_not_configured` for execution. Lists remain GET-only; individual tool
routes allow GET and POST.

Execution requires `application/json` with valid UTF-8 and limits bodies to 1 MiB.
Envelope validation preserves argument values, including reserved JSON keys.
Bad JSON, envelopes, or tool arguments return 400; unknown tools return 404; inapplicable
tool calls return 422; unsupported content types return 415; oversized bodies
return 413. Missing/empty snapshot fields are invalid requests (400); unavailable
or stale snapshots return 409 with `snapshot_unavailable` or `stale_snapshot`.
Read the document before submitting a tool. Unknown labels and invalid edges are
422 errors. Unexpected execution/readback errors return a generic 500
`tool_execution_failed`.
Only core argument-parsing failures map to `invalid_arguments`; Zod errors from
handlers or dispatch callbacks are execution failures, including after mutation.
Host plugin handling may reject or modify a transaction; the response contains
the actual current document, not an acceptance guarantee.
There is no rollback after host dispatch: if dispatch or readback fails after a
change was applied, read the current document before deciding whether to retry.

The adapter does not create an editor or connect to a separate browser. The state
provider runs in the same Node process. See the [root README](../../README.md).

## Batch execution

POST `<basePath>/execute` accepts `{ snapshot, calls: [{ name, args }, ...] }`.
The calls array must be nonempty. It forwards validated original JSON to
`core.dispatchTools`, then reads and returns the actual labeled host snapshot.
GET is unsupported (`405`, `Allow: POST`); tool names remain under `/tools/:name`.
The same UTF-8, JSON content type, 1 MiB limit, and snapshot checks apply.

Staging failures include zero-based `callIndex` and `toolName`. Reference errors
include `ref` and `reason`. HTTP status follows the underlying failure: argument
errors 400, unknown tools 404, stale snapshots 409, reference/applicability errors
422, and unexpected failures 500. Exception messages are never serialized.
Staging failures dispatch nothing; host callbacks still own final acceptance,
plugin processing, publication, and any effects that cannot be rolled back.
