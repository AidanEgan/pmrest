# pmrest

Edit a live ProseMirror document from a browser, the command line, or an agent.
The TypeScript core runs operations against the host's editor state, and the
vanilla Node server exposes those operations to the Go CLI.

## Try the browser editor

Requires Node.js 24+, npm, and Go 1.24+.

```sh
npm ci
npm run build:cli
npm run example:app
```

Open [localhost:3000](http://localhost:3000) and edit the document. In another
terminal, read the same document and add a paragraph to it.

```sh
./bin/pmrest get --pretty
./bin/pmrest run appendChild --type paragraph --args '{"text":"Hello from the CLI"}'
```

Edits sync in both directions. Restarting the server resets the document. If
port 3000 is in use, start the app with `PORT=3001 npm run example:app`
and append `--port 3001` to CLI commands.

To use the CLI from an agent, point it at the [pmrest skill](skills/pmrest/SKILL.md).
For the server-only example, run `npm run example` in place of `npm run example:app`.

## Reference

- [CLI commands](packages/cli/README.md)
- [Core integration](packages/core/README.md)
- [HTTP server](packages/server-vanilla/README.md)
- [MCP tool adapter](packages/server-mcp/README.md)
- [Built-in editing operations](packages/tools-basic/README.md)
- [List operations](packages/tools-basic/LISTS.md) and [table operations](packages/tools-basic/TABLES.md)

## Development

Run `npm run check` for lint, formatting, generated protocol drift, types, and
tests. Run `npm run test:integration` for the CLI tests, which build a temporary
Go binary and launch their own servers. See the [receiver CLI tests](tests/integration/receiver-cli.test.ts) for an example.

For protocol changes, update the Zod wire schemas, run `npm run generate`,
and commit both generated artifacts. [Schemas](packages/core/src/protocol.ts) ·
[TypeScript](protocol/types.generated.ts) · [Go](packages/cli/internal/protocol/types.gen.go)
