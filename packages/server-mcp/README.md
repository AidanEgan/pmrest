# @pmrest/server-mcp

Register pmrest tools on your MCP server. The adapter uses Zod schemas and MCP
result objects. Your application supplies the SDK, transport, authentication,
and document service.

## Register a live editor

```ts
import { createPmrestMcpTools, documentServiceFromCore } from "@pmrest/server-mcp"

const tools = createPmrestMcpTools({ document: documentServiceFromCore(core) })
for (const { name, config, handler } of tools) {
  server.registerTool(name, config, handler)
}
```

Register only tools with `config.annotations.readOnlyHint` to expose reads only.
You can also rename tools or wrap their handlers before registering them.

| CLI              | MCP tool                | Arguments                                             |
| ---------------- | ----------------------- | ----------------------------------------------------- |
| `get`            | `pmrest_get`            | `pretty`, `depth`, `slice`, `snapshot` (with a slice) |
| `get schema`     | `pmrest_get_schema`     | `kind` (nodes or marks), `name` (with a kind)         |
| `get operations` | `pmrest_get_operations` | `ref`, `snapshot`                                     |
| `run`            | `pmrest_run`            | `operation`, `ref`, `args`, `snapshot`                |
| `run-batch`      | `pmrest_run_batch`      | `calls`, `snapshot`                                   |

Pass JSON directly in `args`; use `args.type` and `args.range` for the CLI
shorthands. Both edit tools call the same service method. For example, after a
read and operation discovery, call `pmrest_run` with
`{"operation":"insertText","ref":"@n1","snapshot":"SNAPSHOT_FROM_READ","args":{"edge":"end","text":"!"}}`.
Use the returned document and snapshot for later edits.

## Bind a Worker to your storage

Bind the service to an authorized document before registering the tools. For
example, with Cloudflare's `createMcpHandler` and an application supplied
`authorizedDocumentService`:

```ts
import { McpServer } from "@modelcontextprotocol/server"
import { createPmrestMcpTools } from "@pmrest/server-mcp"
import { createMcpHandler } from "agents/mcp/server"

export default {
  fetch(request, env, ctx) {
    const mcp = createMcpHandler(async ({ authInfo, requestInfo }) => {
      const document = await authorizedDocumentService(env.DB, authInfo, requestInfo)
      const server = new McpServer({ name: "editor", version: "1.0.0" })
      for (const { name, config, handler } of createPmrestMcpTools({ document })) {
        server.registerTool(name, config, handler)
      }
      return server
    })
    return mcp(request, env, ctx)
  },
} satisfies ExportedHandler<Env>
```

Implement `DocumentService` with your document access and commit rules. One
possible policy is to reject writes based on an older database revision:

```ts
async function execute({ calls, snapshot }: ExecuteOperationsRequest) {
  const base = await store.load(documentId)
  if (snapshot !== undefined && snapshot !== base.token) {
    throw new ToolError("stale_snapshot", "Document has changed", {
      cause: { snapshot: base.token },
    })
  }

  const core = coreFromStoredDocument(base)
  const { combined } = core.prepareOperations(calls)
  // Atomically apply the edit only if the stored revision still matches base.
  // On conflict the store throws stale_snapshot with the current token.
  const published = await store.commit(documentId, base.token, combined)
  return { ...coreFromStoredDocument(published).read(), snapshot: published.token }
}
```

Here `ToolError` comes from `@pmrest/core` and `ExecuteOperationsRequest` from
`@pmrest/core/protocol`. The store and state loader are application code. Use the
same document-scoped token for reads (including the pretty outline), slices, and
operation discovery. A freshly constructed Core issues its own snapshot ID, so
validate or resolve the external token in your service before using references
against the loaded state. Each tool call can load its own state. Custom
reconciliation can resolve the original references against the requested
revision and map them before preparing a transaction on the current revision.

Known failures use pmrest error codes and include the current snapshot or batch
call index when available. Return the actual published document after any host
filtering, reconciliation, or appended changes.
