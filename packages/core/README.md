# @prosemirror-rest/core

A network-free read API over an application's current ProseMirror `EditorState`.

```ts
import { createCore } from "@prosemirror-rest/core"
const core = createCore({ getState: () => editorState })
const json = core.read()
```

Reads call the getter afresh and return document JSON with marks and custom
attributes intact. The returned JSON is detached from the document state.
The application supplies its ProseMirror runtime through the peer dependency.

The `./protocol` export contains Zod wire schemas and inferred TypeScript types.
`ReadDocumentResponseSchema` checks JSON compatibility and a document type field;
it is not a substitute for the application's ProseMirror schema. The command
envelope is reserved for future editing work.

See the [root README](../../README.md) and [generation pipeline](../../protocol/README.md).
