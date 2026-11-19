# @pmrest/server-vanilla

A vanilla Node HTTP adapter around `@pmrest/core`. It installs no schema,
operations, plugins, or persistence.

```ts
import { startServer } from "@pmrest/server-vanilla"
const server = await startServer({ core, host: "localhost", port: 3000, basePath: "/api/pmrest" })
```

`host` defaults to `localhost`, `port` to 3000, and `basePath` to `/pmrest`.
Prefixes must be absolute paths without dot segments, queries, or fragments.
Trailing slashes are normalized. Port 0 is supported for tests; callers own
server shutdown. All responses use `Cache-Control: no-store`. The pretty outline
uses `text/plain; charset=utf-8` on success. Other responses use JSON.

To serve app routes on the same HTTP server, pass a Node-style
`fallback(request, response)` handler. It handles paths outside the pmrest
routes and must end the response. It may return a promise.

## Routes

| Method | Route beneath basePath                       | Result                                                            |
| ------ | -------------------------------------------- | ----------------------------------------------------------------- |
| GET    | `/document`                                  | Current `{ snapshot, document }` with embedded labels             |
| GET    | `/document/pretty`                           | Compact text outline with the same snapshot and occurrence labels |
| GET    | `/schema`                                    | Top-node type and schema resource names                           |
| GET    | `/schema/nodes`, `/schema/marks`             | Ordered type names                                                |
| GET    | `/schema/nodes/:name`, `/schema/marks/:name` | Type/schema and effective tool descriptors                        |
| GET    | `/operations`, `/operations/:target`         | Document/default or explicit receiver operation discovery         |
| POST   | `/execute`                                   | One or more receiver operations, followed by actual host readback |

Type names and receiver path segments are URL-encoded. Operation discovery takes
an optional `snapshot` query parameter. Repeating that parameter is invalid.
The `/tools` resources and all named-tool routes have been removed (404).

Append `?slice=%40n3` to `/document` or `/document/pretty` to read `@n3` and its
descendants. The JSON response is `{ snapshot, node }`. Both formats preserve
the full document's labels and snapshot. Use `slice=%40d1` for the whole tree.
Append `&snapshot=ID` to guard against a reference changing after an edit.
Invalid or duplicate parameters return 400, an unknown node reference returns
404, and a mismatched snapshot returns 409 with the current snapshot ID.

Both document routes accept `depth=N`, with or without `slice`. Use `0` for
the read root alone, `1` to add direct children, and `2` to add grandchildren.
Omitting `depth` returns the full tree or subtree. A malformed, out-of-range,
or duplicate `depth` returns 400. Successful depth-limited responses confirm
the applied depth as a decimal integer in the `PMRest-Depth` header.

## Execution

```json
{
  "calls": [
    { "operation": "appendChild", "alias": "$p", "args": { "type": "paragraph" } },
    { "operation": "insertText", "target": "$p", "args": { "edge": "end", "text": "Hello" } }
  ]
}
```

A call's omitted `target` is `@d1`; omitted `args` is `{}`. The envelope optionally
contains a nonempty `snapshot`. Matching IDs proceed, omitted IDs proceed on the
current document, and mismatches fail before execution. Core observes external
host changes first; no initial document GET or session identity is required.
A mismatch response includes the current snapshot ID.

Require `Content-Type: application/json`, strict envelope fields, valid UTF-8,
and at most 1 MiB. Validate original parsed data without adopting Zod's record
clone so reserved JSON keys are retained. Deep JSON validation failures return
400 and do not invoke handlers. Named call shapes are invalid input.

Calls can declare `alias` for a primary result or `aliases` for named results.
A declared alias becomes available to later calls in the same request. Discovery
returns result metadata, and readback uses published `@` labels. Malformed alias
fields fail envelope validation with HTTP 400 and `invalid_request`. Alias errors
during batch execution include the call index and operation, plus reference
details when available.

Single and multi-call requests use `core.dispatchOperations`. Staging is
pluginless and metadata-free, labels track existing occurrences, and the host
receives one combined transaction. Host plugins run once at publication. Success
returns the current document from `core.read()`, including host filtering and
appended changes. No automatic retries, inferred selections, or durable commits
are performed.

## Errors

- 400: malformed JSON/envelope, invalid UTF-8, duplicate snapshot query, invalid arguments.
- 404: unknown route or schema type; removed named-tool routes.
- 405: unsupported method, with an `Allow` header.
- 409: stale/incorrect snapshot, with its current ID.
- 413/415: request too large/unsupported media type.
- 422: unavailable operation/type, placement, attribute, or reference failure.
- 503: host dispatcher not configured.
- 500: private execution/transaction/host/read failures; details are not exposed.

Execution errors include call index/target/operation and reference diagnostics
where appropriate. A dispatch callback may fail after applying changes; a 500
then cannot promise rollback. The module provides no authentication, HTTPS,
rate limiting, storage, or multi-document routing. Those belong to the host.
