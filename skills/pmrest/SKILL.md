---

name: pmrest
description: Read and edit live ProseMirror documents through the pmrest CLI. Use when asked to inspect a pmrest document, discover its schema or editing operations, or apply document edits through pmrest.
---

# pmrest

Use the installed `pmrest` binary or `./bin/pmrest` from the project checkout.
Build the checkout binary with `npm run build:cli` if needed. The default endpoint
is `http://localhost:3000/pmrest`. Keep the same `--host`, `--port`, and
`--base-path` on every command for a custom endpoint. Put connection flags after
the subcommand.

## Read and discover

1. Run `pmrest get --pretty` for the document outline, snapshot ID, and occurrence
   refs. For large documents, start with `--depth 1` and drill down with
   `pmrest get --slice "$ref" --snapshot "$snapshot"`. Use the JSON output from
   `get` or a slice when attributes or marks matter.
2. Identify the receiver from the document content. `@d1` is the document root,
   `@n…` identifies a node, and `@m…` identifies a mark occurrence. Labels are
   scoped to the snapshot that produced them.
3. Run `pmrest get operations --ref "$ref" --snapshot "$snapshot"` to see the
   receiver's effective operations and their `inputSchema` and `results` when
   available. For creation or mark application, inspect
   `pmrest get schema nodes TYPE` or `pmrest get schema marks TYPE` for the type's
   `tool.create` or `tool.apply` descriptor. The connected host determines which
   types, operations, and inputs are available. For a null `inputSchema`, use the
   descriptor's description or the host's documentation to determine the arguments.

## Edit

Use `pmrest run OPERATION` with `--ref` for the receiver. It defaults to `@d1`.
Pass `--snapshot` from the same read whenever the edit depends on that
document state or its refs. For example, after discovering `insertText` on the
chosen textblock, append to its content:

```sh
pmrest run insertText --ref "$ref" --snapshot "$snapshot" --args '{"edge":"end","text":" Updated."}'
```

`--type TYPE` supplies `args.type`. Use it once, either as the flag or in JSON.
`--range '@n1..@n3'` supplies `args.range` for operations that accept node
ranges. Use the operation's own text selector when matching a phrase. Encode
dynamic text as JSON before passing it in `--args`.

For related edits that should stage together, use `pmrest run-batch --file -`
and send an envelope on stdin. Use the same snapshot ID in the envelope when
applicable. Aliases refer to declared node results and can be consumed by later
calls in the same batch. For example, on a host with the basic document and
paragraph operations, replace `SNAPSHOT_FROM_READ` and submit:

```json
{
  "snapshot": "SNAPSHOT_FROM_READ",
  "calls": [
    { "operation": "appendChild", "alias": "$paragraph", "args": { "type": "paragraph" } },
    {
      "operation": "insertText",
      "target": "$paragraph",
      "args": { "edge": "end", "text": "Hello" }
    }
  ]
}
```

## Verify and recover

- Check the resulting labeled document. Use its snapshot and refs for follow-up
  edits, since publication can reassign labels.
- On `stale_snapshot`, reread the document and resolve the intended target again
  before submitting another edit with the newly read snapshot and ref.
- For a batch rejection, use stderr's zero-based `callIndex` to find the failed
  call. A staging failure discards the batch. After a timeout or server error,
  reread to determine whether the edit landed before retrying.
