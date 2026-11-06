# Batch preparation

Status: BP1 complete.

Hosts such as Async Planning need the document produced by each command in a
batch. A Loro adapter can pass those changes to its binding in order on a private
replica, then submit one delta for acceptance. Core already evaluates commands
in order and exposes the combined transaction through `dispatchOperations`.
Expose the intermediate transactions through a local API so hosts can keep the
command boundaries when they choose how to persist the batch.

## BP1 — Expose ordered transactions from core

`Core` exposes this method and `@pmrest/core` exports the result type.

```ts
export interface PreparedOperations {
  readonly transactions: readonly Transaction[]
  readonly combined: Transaction
}

// Method on Core
prepareOperations(
  calls: readonly OperationCall[],
  options?: ToolExecutionOptions,
): PreparedOperations
```

- `transactions[i]` is the transaction produced by call `i`, including calls
  that make no document change. Its `before` document matches the preceding
  transaction's `doc`, or the captured starting document for the first call.
- `combined` starts from the captured host state and carries the existing
  batch's steps, selection, stored marks, and scroll intent. Its final document
  equals the last staged document. An empty batch returns an empty transaction
  list and an unmodified transaction from the captured state.
- Preparation works without a configured dispatcher. It runs the current batch
  checks, including the optional snapshot precondition, and returns only after
  the whole batch validates. A call failure reports the existing indexed batch
  error. Preparation never dispatches or runs host plugin hooks. Tool handlers
  should confine their edits to their returned transactions.
- The result describes the captured state. A host that saves it later owns the
  freshness or merge policy and any validation after applying it. A Loro host
  can skip reconciliation for unchanged command documents and pass the remaining
  documents to the binding in order.

Extract the evaluator from `dispatchOperations` and reuse its call parsing,
pluginless staging, reference tracking, alias binding, metadata rejection, and
transaction validation. Preserve `dispatchOperations` behavior, including its
dispatcher requirement, empty-batch handling, single combined dispatch, and
post-dispatch observation of actual host state. Keep `createOperationTransaction`
and `dispatchOperation` on their current single-call path.

## Acceptance checks

- Prepare a batch without a dispatcher that creates a paragraph with `$p1`
  and inserts text through that alias. Verify that the first result contains an
  empty paragraph, the second contains the inserted text, the transaction chain
  starts from the captured document, and `combined.doc` matches the final result.
- Verify that preparation leaves configured host dispatch and plugin hooks idle
  and the host document untouched. Include a no-op call to check that result
  indexes still align with input calls.
- Verify a failing later call retains its batch index and error cause, exposes no
  partial result, and leaves the host unchanged. Verify a stale supplied snapshot
  fails before a handler runs.
- Keep existing batch tests passing, including one combined host dispatch,
  plugin behavior, reference continuity, and alias rollback. Document the API
  in the core README and run `npm run check`.

## Integration boundary

The change is local to core. The wire protocol, vanilla server, Go CLI, and
current core snapshot contract stay as they are. An Async Planning route supplies
its own causal version token, reopens the version the user read, and passes that
state to core. Its Loro adapter applies the prepared document changes on a
private fork. Async Planning owns the merge into current state, validation,
and durable commit.
