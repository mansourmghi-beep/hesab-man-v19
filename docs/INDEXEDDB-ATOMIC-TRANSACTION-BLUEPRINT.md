# Hesab-man 21 — IndexedDB Atomic Transaction Layer (Implementation Blueprint)

Status: implementation blueprint only. It is not wired into the application and has not been run in a browser.
Target: `index.html` on branch `hesab-man-21`.
Work branch: `hesab-man-21-inventory-audit-testplan`.

## Why a wrapper is needed

The current `add`, `put`, and `remove` helpers each open a separate transaction for one object store. Calling them sequentially cannot make an invoice + product balances + movement rows + payment documents one atomic operation.

The new layer must open one transaction spanning every store participating in a business operation. It must resolve success only on `transaction.oncomplete`, not when individual requests report success.

## Required API shape

Use a callback that queues IndexedDB requests synchronously and never performs network calls, timers, or unrelated asynchronous work inside the transaction:

```js
function runAtomic(storeNames, work) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeNames, 'readwrite');
    const stores = Object.fromEntries(
      storeNames.map(name => [name, tx.objectStore(name)])
    );

    let result;
    let workError = null;

    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(workError || tx.error || new Error('Transaction aborted'));
    tx.onerror = () => {
      // onabort is the final failure signal; retain the transaction error.
      workError ||= tx.error;
    };

    try {
      // work must queue requests while the transaction is active.
      // For read-then-write logic, queue writes from request.onsuccess callbacks.
      result = work(stores, tx);
    } catch (error) {
      workError = error;
      try { tx.abort(); } catch (_) {}
    }
  });
}
```

Important: this is an API blueprint, not a complete generic async transaction abstraction. Do not write `await fetch(...)`, wait for user input, or perform long asynchronous tasks while a transaction is open. If a read result determines a write, attach an `onsuccess` handler to that read request and queue the write from that handler. Resolve the outer operation only after `oncomplete`.

## Example: transaction request helpers

```js
function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
```

Do not blindly use this Promise helper to sequence arbitrary awaited operations in a transaction. The transaction may become inactive between tasks in some execution patterns. Prefer request event callbacks for read-modify-write chains.

## Example: atomic sale write (illustrative pseudocode)

```js
function commitSaleAtomic(invoice, operationId) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(
      ['products', 'invoices', 'stockMovements', 'syncQueue'],
      'readwrite'
    );
    const productStore = tx.objectStore('products');
    const invoiceStore = tx.objectStore('invoices');
    const movementStore = tx.objectStore('stockMovements');
    const queueStore = tx.objectStore('syncQueue');

    let savedInvoiceId;
    let failure = null;

    tx.oncomplete = () => resolve(savedInvoiceId);
    tx.onabort = () => reject(failure || tx.error || new Error('Sale transaction aborted'));
    tx.onerror = () => { failure ||= tx.error; };

    // Production implementation must first check operationId uniqueness,
    // validate all product IDs/quantities, and load all product records.
    // Queue the writes only after all required reads succeed and validation passes.
    // Any missing product or invalid quantity calls tx.abort().
    //
    // Then queue, within this same transaction:
    // - invoiceStore.add(invoice)
    // - one stockMovements.add(...) per invoice line
    // - productStore.put(...) for cached balances, if retained
    // - queueStore.add(sync operation)
  });
}
```

## Mandatory implementation safeguards

1. Validate every invoice line before opening or committing writes: product exists, quantity is finite and greater than zero, price is valid, and sale stock policy is satisfied.
2. Use a unique operation ID stored in a unique key/index so double taps and retries cannot create duplicates.
3. For an edit, calculate the complete proposed new state first; do not reverse old stock before validating payment totals, line quantities, and linked returns.
4. For a return, read the original invoice and all accepted returns in the same serialized transaction boundary. Enforce remaining quantity per original invoice line, not merely by product ID if the same product can appear on multiple lines.
5. For delete/void, preserve audit history with a void marker and compensating movements unless a separately approved policy requires physical deletion.
6. Payment document writes that are part of invoice creation/edit must be in the same local transaction.
7. Do not show a success toast or clear the cart until `tx.oncomplete`.
8. Sync is outside the local transaction. Persist a durable queue item in the same local transaction, then send it after commit. Server-side commit must independently enforce idempotency.
9. Keep the existing stores/data intact during DB version upgrade. Add new stores only in `onupgradeneeded`; never clear existing stores.
10. If an IndexedDB transaction aborts, refresh in-memory application state from the database before allowing another write.

## Test gates before integration

- Transaction completion success resolves once.
- A deliberate request error aborts all stores and leaves all pre-transaction values unchanged.
- Missing product aborts a multi-item sale with no invoice, movement, or queue row.
- Duplicate operation ID does not create a second invoice or movement set.
- Multi-line invoice updates every product or none.
- Payment-document creation failure aborts invoice and stock changes.
- Browser reload after commit retains invoice, movement, cached balance, and queue row.
- iOS Safari and Windows Chrome tests both pass; no claim of cross-device success until run on both.

## Integration decision

Do not replace the current helper functions globally in one step. First add and test the multi-store transaction primitive, then migrate one operation at a time (purchase, sale, returns, edit, void/delete), retaining regression tests after each migration. The current branch remains untouched until the isolated implementation passes.
