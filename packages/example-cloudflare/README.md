# Cloudflare example

A shared ProseMirror editor backed by Yjs and a SQLite Durable Object.

```sh
npm ci
npm run dev -w @pmrest/example-cloudflare
```

Open the local URL Wrangler prints in two tabs. Edits and formatting appear in
both. To try offline editing, disable the network for one tab, make edits in both
tabs, then reconnect the offline tab. Keep that tab open while disconnected.
Restart Wrangler and reopen the page to see the saved document. Wrangler keeps
local state under its `.wrangler` directory by default.

## Edit through MCP

Connect a Streamable HTTP MCP client to the same local URL with `/mcp` appended
(for example, `http://localhost:8787/mcp`). This demo is intended for local use.

1. Call `pmrest_get` and save the returned snapshot and a paragraph's reference.
2. In the browser, insert a paragraph above the target.
3. Call `pmrest_run` with the original snapshot and reference:

   ```json
   {
     "snapshot": "UUID_FROM_READ",
     "ref": "REF_FROM_READ",
     "operation": "insertText",
     "args": { "edge": "end", "text": " Edited from MCP." }
   }
   ```

The text appears in the original paragraph in both tabs. The response includes
the merged document and a new snapshot. Use `pmrest_run_batch` to stage several
operations against a single checkpoint.

The Durable Object keeps up to 20 checkpoints and evicts the oldest. Slices and
operation discovery with a snapshot use that checkpoint. Successful edits
consume their checkpoint. Failed edits leave it available. If the tool returns
`snapshot_expired`, `target_deleted`, or `merge_conflict`, read the live document
again. A structural edit can conflict when it would replace content changed by
the browser after the checkpoint. After a request timeout, check the live
document before retrying.
