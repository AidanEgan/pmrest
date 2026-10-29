# prosemirror-rest CLI

A Go command that reads document JSON from an application-hosted core.

```sh
go build -o ../../bin/prosemirror-rest ./cmd/prosemirror-rest
../../bin/prosemirror-rest get --host localhost --port 3000 --base-path /pmrest
```

The URL is `http://localhost:3000/pmrest/document`. All flags have the defaults
shown; a custom prefix such as `/api/pmrest` is supported. This version uses HTTP.
The CLI formats raw JSON without decoding it into fixed node types, preserving
unknown attributes and large numeric literals. Errors go to stderr and exit 1.
The request timeout is ten seconds. `get --help` lists options.

Use Go 1.24+. There are no external Go dependencies. The module path is local
until a repository publication path is chosen. Generated protocol code comes from
core-owned Zod schemas via TypeScript declarations and Quicktype; it is not an
HTTP client. The GET implementation uses the standard library.

```sh
go test ./...
go vet ./...
```

From the repository root, `npm run test:integration` uses Vitest to build a
temporary executable and run it against the Node server. `npm run check` also
checks generation, TypeScript, and Go tests. See [the harness guide](../../tests/README.md).
