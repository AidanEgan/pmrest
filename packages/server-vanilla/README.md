# @prosemirror-rest/server-vanilla

Node HTTP adapter for `@prosemirror-rest/core`.

```ts
const server = await startServer({ core, host: "localhost", port: 3000, basePath: "/pmrest" })
```

`GET /pmrest/document` returns `core.read()` as JSON. Defaults are shown above;
trailing slashes in the prefix are normalized. Port 0 is supported for tests.
The promise resolves after listening, rejects on startup errors, and returns the
Node `http.Server`, which the caller owns and closes using `server.close()`.

The adapter does not create an editor or connect to a separate browser. The state
provider runs in the same Node process. See the [root README](../../README.md).
