# @prosemirror-rest/server-vanilla

Node HTTP adapter for `@prosemirror-rest/core`.

```ts
const server = await startServer({ core, host: "localhost", port: 3000, basePath: "/pmrest" })
```

`GET /pmrest/document` returns `core.read()` as JSON. Defaults are shown above;
trailing slashes in the prefix are normalized. Port 0 is supported for tests.
The promise resolves after listening, rejects on startup errors, and returns the
Node `http.Server`, which the caller owns and closes using `server.close()`.

Schema discovery uses the same prefix:

- `GET /pmrest/schema`: top node type and discovery resources.
- `GET /pmrest/schema/nodes` and `/pmrest/schema/marks`: ordered type names.
- `GET /pmrest/schema/nodes/:name` and `/pmrest/schema/marks/:name`: one type's details.

Encode type names as URL path segments. Missing types return 404 with
`unknown_node_type` or `unknown_mark_type`; invalid encoded names return 400 with
`invalid_type_name`. Unsupported methods return 405 with `Allow: GET`.
Unexpected discovery failures return a generic 500 `schema_read_failed`.
All responses use `Cache-Control: no-store`.

The adapter does not create an editor or connect to a separate browser. The state
provider runs in the same Node process. See the [root README](../../README.md).
