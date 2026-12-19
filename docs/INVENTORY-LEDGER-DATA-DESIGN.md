# Hesab-man 21 — Inventory Ledger Data Design (Proposal)

Status: design proposal for isolated staging only. Not deployed. No Supabase project or production data is touched.

## 1. Local IndexedDB proposal

Current application database is reported as `HesabManDB` version 4. Proposed next version: 5.

Add stores:
- `stockMovements`: immutable signed quantity movements.
- `syncQueue`: pending logical operations to send to the server.
- `operationReceipts`: local idempotency receipts / server acknowledgements.

Suggested indexes for `stockMovements`:
- `productId`
- `sourceDocumentId`
- `operationId` (unique where supported by the IndexedDB key design)
- `createdAt`

Suggested movement record:
```js
{
  id,                 // stable movement UUID
  productId,
  quantity,           // positive magnitude
  direction,          // "in" | "out"
  movementType,       // opening | purchase | sale | sale_return |
                      // purchase_return | adjustment | reversal
  sourceDocumentType, // invoice | product_adjustment | migration
  sourceDocumentId,
  sourceLineId,
  operationId,        // stable idempotency key
  actorId,
  deviceId,
  occurredAt,
  createdAt,
  reason              // required for adjustment/reversal
}
```

Quantity should be stored as a positive magnitude with a constrained direction, or as a signed integer with one canonical convention. Do not mix both conventions. For fractional units, use a documented fixed precision/integer base unit to avoid floating-point drift.

## 2. Atomic local writes

For a stock-affecting invoice, open one IndexedDB readwrite transaction spanning `invoices`, `stockMovements`, `products` (only if maintaining a cached balance), and `syncQueue`.
Within that transaction:
1. Check operation key / existing invoice identity.
2. Validate quantities and returnable remainder.
3. Write invoice and all movement rows.
4. Update cached product balances only as derived caches.
5. Enqueue one logical sync operation.
6. Commit once.

Any validation or write failure aborts the transaction. UI success is shown only after transaction completion.

## 3. Supabase proposal (not created)

Candidate table: `stock_movements`.
- `id uuid primary key`
- `owner_id uuid not null` (or the approved tenant/account scope)
- `product_id uuid not null`
- `quantity numeric not null check (quantity > 0)`
- `direction text not null check (direction in ('in','out'))`
- `movement_type text not null`
- `source_document_type text not null`
- `source_document_id uuid not null`
- `source_line_id text`
- `operation_id uuid not null`
- `actor_id uuid`
- `device_id text`
- `occurred_at timestamptz not null`
- `created_at timestamptz not null default now()`
- `reason text`

Add a uniqueness constraint on the logical movement identity, such as `(owner_id, operation_id, source_line_id, movement_type)`, after confirming line-ID stability. Add indexes for owner/product/time and source document lookup. Enable RLS and scope every read/write to the authenticated owner/account. Exact owner/tenant model must be confirmed against the approved database plan before implementation.

Invoice + movement creation should be exposed through one server-side database transaction/RPC. Do not let the client independently insert an invoice and then movements in separate requests.

## 4. Offline sync protocol

Each queued operation contains:
- operation UUID,
- entity/document UUID,
- operation type,
- payload and schema version,
- local creation time,
- device ID,
- dependency operation IDs,
- retry/acknowledgement state.

Protocol:
1. Commit locally first.
2. Send operations in dependency order.
3. Server enforces idempotency and commits document + movements atomically.
4. Server returns canonical IDs/revision and acknowledgement.
5. Only then mark the local queue item acknowledged.
6. Retry safely with the same operation UUID.

Do not use device timestamps alone to resolve competing edits. Use server revisions / optimistic concurrency. Concurrent non-overlapping movements can merge; competing edits to the same invoice must be rejected or presented for explicit resolution.

## 5. Migration from legacy stock field

- Freeze a verified backup and record a migration run ID.
- For each existing product, create exactly one opening movement equal to its verified current stock.
- Do not invent historical movements from old invoices unless every historical document has been reconciled.
- Keep original product stock as a comparison snapshot during staging.
- Recalculate ledger balances and compare each product to the snapshot.
- Report missing products, negative balances, duplicate IDs, invalid quantities, and orphan references.
- Enable ledger-derived display only after reconciliation passes.
- Provide rollback to the untouched v4 data snapshot.

## 6. Decisions required before implementation

1. Confirm the approved account/tenant ownership model and RLS scope.
2. Confirm quantity precision and supported fractional units.
3. Decide whether deletion means permanent deletion or void + compensating movement for audit history.
4. Confirm whether negative stock is allowed, warned, or blocked.
5. Confirm the exact original invoice line identity used to enforce return limits.

No production migration, schema deployment, or client rollout is authorized by this proposal.
