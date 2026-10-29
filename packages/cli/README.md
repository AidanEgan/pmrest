# prosemirror-rest CLI

A Go command that reads documents and discovers schema types from an application-hosted core.

```sh
go build -o ../../bin/prosemirror-rest ./cmd/prosemirror-rest
../../bin/prosemirror-rest get --host localhost --port 3000 --base-path /pmrest
../../bin/prosemirror-rest get schema
../../bin/prosemirror-rest get schema nodes
../../bin/prosemirror-rest get schema nodes paragraph
../../bin/prosemirror-rest get schema marks
../../bin/prosemirror-rest get schema marks link
```

The URL is `http://localhost:3000/pmrest/document`. All flags have the defaults
shown; a custom prefix such as `/api/pmrest` is supported. This version uses HTTP.
The CLI formats raw JSON without decoding it into fixed node types, preserving
unknown attributes and large numeric literals. Errors go to stderr and exit 1.
The request timeout is ten seconds. `get --help` lists options.

`get schema` returns a small overview; `nodes` and `marks` list names in schema
order. Supplying a name returns that type's attributes, constraints, and behavior.
Discovery uses `/schema`, `/schema/nodes[/name]`, and `/schema/marks[/name]` under
the chosen prefix. Connection flags can appear before, between, or after resource
names, and repeated flags use the last value. Missing types fail with HTTP 404.
The CLI does not load an executable schema or validate document edits locally.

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
