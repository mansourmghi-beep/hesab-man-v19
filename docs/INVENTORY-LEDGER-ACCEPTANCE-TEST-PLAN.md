# Hesab-man 21 — Inventory Ledger Acceptance Test Plan

Status: test specification only. No application code, production branch, Supabase project, or live user data is modified by this document.

Base branch: `hesab-man-21`
Test branch: `hesab-man-21-inventory-audit-testplan`

## Governing invariants

1. The inventory movement ledger is the source of truth. Current stock is a derived balance, not an independently editable truth.
2. Every stock-affecting business operation writes its document and all corresponding movements atomically: all succeed or none do.
3. Each logical operation has a stable unique operation/idempotency key. Retrying it must not duplicate documents, payments, or movements.
4. A movement records product, quantity, direction, source document/type/id, timestamp, actor/device, and operation key. Corrections are compensating movements; historical movements are not silently rewritten.
5. Returns are bounded by the unreturned quantity of the original invoice.
6. Offline operations are retained locally until acknowledged by the server; retries are safe and conflicts are explicit.
7. Backup restore is validated before replacing existing data and must be all-or-nothing.

## Numeric acceptance tests

### INV-001 — Opening balance and basic document movements
Opening balance = 100. Purchase +10, sale -3, sales return +1, purchase return -2.
Expected balance: 100 + 10 - 3 + 1 - 2 = 106.
Pass when ledger sum and displayed product balance both equal 106.

### INV-002 — Edit a sale
Starting balance = 110. Save sale quantity 3 (balance 107), then edit the same sale to quantity 5.
Expected balance after edit = 105. Ledger must represent the net effect of exactly -5 for that invoice, either through a controlled replacement strategy or compensating movements.
Pass when there is no duplicate sale effect and the invoice retains one stable identity.

### INV-003 — Delete a sale
Starting balance = 110. Save sale quantity 5 (balance 105), then delete it.
Expected balance after deletion = 110.
Pass when a traceable reversal restores the balance and the deletion/reversal is atomic. If legal/audit policy requires soft-delete instead, the document is voided and the compensating movement remains visible.

### INV-004 — Reject excess return
Original sale quantity = 5; previous accepted returns = 2; attempted new return = 4.
Remaining returnable quantity = 3, so reject the attempted return.
Pass when invoice, ledger, and stock remain byte-for-byte unchanged after rejection.

### INV-005 — Atomic failure injection
Inject a failure after movement creation but before invoice completion, and again after invoice creation but before transaction completion.
Pass when each failure leaves neither a partial invoice nor partial movement; the balance is unchanged. The implementation must use one IndexedDB transaction for local writes and one database transaction/RPC boundary for server-side writes.

### INV-006 — Idempotent retry
Submit the same logical operation twice with the same operation key, simulating a double tap and a network retry.
Pass when exactly one business document and one corresponding set of movements exist. A genuinely new operation must use a new key.

### INV-007 — Two-device offline synchronization
Device A and Device B each create offline operations, then reconnect. Test non-overlapping products and competing changes to the same product/document.
Pass when non-overlapping movements merge exactly once; conflicting edits are detected and surfaced rather than silently overwriting one another. Server acknowledgement and local queue removal happen only after durable commit.

### INV-008 — Manual stock correction
Attempt to change product stock directly from the product editor.
Pass when the application instead creates an explicit adjustment movement with quantity, reason, actor, timestamp, and operation key. The resulting balance must equal the ledger sum.

### INV-009 — Interrupted backup restore
Start with valid existing data; import a malformed or truncated backup and simulate failure midway through validation/import.
Pass when the old data remains intact. A valid backup is promoted only after full schema, referential, and arithmetic validation, using an atomic replacement strategy.

## Additional regression checks

- Four invoice types retain independent numbering and correct stock direction.
- A sales return references its original sale; a purchase return references its original purchase.
- Payment/check records do not create inventory movements.
- Invoice discount, mixed cash/check payment, and Persian date handling do not alter quantities.
- Repeated app launch, offline reload, and service-worker cache update do not lose queued operations.
- Ledger reconciliation reports any difference between stored legacy stock and calculated ledger balance.

## Pass/fail evidence required

For every test, retain: setup data, operation sequence, expected balance, actual balance, invoice IDs, movement IDs, operation keys, and console/database errors. A test is marked PASS only after execution against the isolated staging build; this document alone is a specification, not evidence of runtime success.

## Migration safety gate

Legacy products currently have a stock field without a complete movement history. Before enabling ledger-derived stock, create one opening-balance movement per product from a verified snapshot, preserve the original backup, reconcile totals, and test rollback. Do not infer historic purchases/sales or rewrite financial records. No production migration is authorized by this test plan.
