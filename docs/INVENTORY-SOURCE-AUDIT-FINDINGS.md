# Hesab-man 21 — Source Code Audit Findings: Inventory and Persistence

Audit target: `mansourmghi-beep/hesab-man-v19`, branch `hesab-man-21`.
Scope: static source inspection of `index.html`. This is not a runtime test.
Baseline branch is unchanged. This report is committed only to `hesab-man-21-inventory-audit-testplan`.

## Findings

### AUD-001 — No stock movement store (Critical)
The IndexedDB schema is version 4 and creates stores for products, parties, invoices, checks, staff notes, payment documents, and expense records. There is no `stockMovements` store. Product stock is therefore stored as a mutable field, not derived from an auditable movement ledger.

Impact: no complete movement history or reliable ledger-based reconciliation is possible.

### AUD-002 — Invoice and stock writes use separate transactions (Critical)
The helper `put(storeName, data)` opens an individual readwrite transaction for one store; `add(storeName, data)` does likewise. The sale and purchase save functions update each product through `put('products', p)`, then call `add('invoices', inv)`, then create payment documents. These operations are not enclosed in one multi-store transaction.

Impact: a failure between steps can leave stock, invoice, and payment records inconsistent.

### AUD-003 — Sale edit changes stock before financial validation (Critical)
`saveInvoiceEdit` reverses the old stock effect and applies the edited quantities before calculating/checking whether the edited invoice total is below the linked paid amount. The validation failure returns after the stock writes have already completed.

Impact: a rejected edit can still change inventory.

### AUD-004 — Invoice deletion is multi-step and destructive (High)
`deleteInvoice` adjusts stock, removes the invoice, then separately removes linked payment documents. No single transaction covers these writes, and the original invoice is deleted rather than retained as a voided audit record.

Impact: partial deletion is possible; historical traceability is reduced.

### AUD-005 — Manual stock editing bypasses movement history (High)
`saveProduct` reads the stock input and writes it directly to the product record via `put('products', data)` or creates a product with that stock value. No adjustment record is created.

Impact: stock can change without an explanation, actor, or ledger entry.

### AUD-006 — Backup restore clears existing stores before import is complete (Critical)
`importBackup` parses JSON and checks only that `data.products` exists, then deletes existing records store-by-store and inserts backup records one by one. It does not validate all arrays, references, IDs, or arithmetic before clearing data, and there is no encompassing transaction.

Impact: malformed or interrupted imports can leave the user's local data empty or partially restored.

### AUD-007 — Return limit check is based on current in-memory invoices (High)
`saveReturn` calculates previously returned quantities from the loaded `invoices` array, validates, then updates stock and adds the return in separate writes. There is no transaction protecting the check against a concurrent return from another tab/device.

Impact: two competing return operations can both pass a stale remaining-quantity check unless serialized by a stronger local/server transaction.

## Required remediation order

1. Introduce a multi-store transaction helper and tests before refactoring invoice operations.
2. Add immutable stock movement records and idempotent operation identifiers.
3. Refactor sale, purchase, returns, edit, and void/delete so validation occurs before writes and all local records commit atomically.
4. Replace manual stock edits with explicit adjustment movements.
5. Make backup import fully validate first and replace data atomically, retaining rollback.
6. Add concurrency-safe return enforcement and later server-side transaction enforcement for sync.

## Evidence boundary

These findings are based on the source code fetched from the named branch. They demonstrate structural risks in the implementation, not proof that a particular user session has lost data. No browser fault injection, real device test, or Supabase integration test has been performed as part of this audit. No application code or production database was modified.
