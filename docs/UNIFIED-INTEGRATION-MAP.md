# Hesab-Man 21 — Unified Integration Map

Date: 2026-12-20
Target application baseline: `hesab-man-21`
Implementation branch: `hesab-man-21-inventory-audit-testplan`

## 1. Existing application contract (verified in v21 source)

### IndexedDB v4 stores
- `products` — keyPath `id`, autoIncrement
- `parties` — keyPath `id`, autoIncrement
- `invoices` — keyPath `id`, autoIncrement
- `checks` — keyPath `id`, autoIncrement
- `staffNotes` — keyPath `id`, autoIncrement
- `paymentDocuments` — keyPath `id`, autoIncrement
- `staffPersonalExpenses` — keyPath `id`, autoIncrement
- `storeExpenses` — keyPath `id`, autoIncrement

The v21 app uses the existing `products.stock` field as its current stock balance. There is no live `stockMovements`, `syncQueue`, or operation receipt store in v4.

### Live business operations
- `saveSaleInvoice()`: adjusts each product in separate transactions, adds invoice, then adds payment documents.
- `savePurchaseInvoice()`: adjusts each product in separate transactions, adds invoice, then adds payment documents.
- `saveReturn(id)`: checks prior returns from in-memory invoices, adjusts stock, then adds return invoice in separate operations.
- `saveInvoiceEdit(id)`: changes stock before checking whether the new invoice total is below linked payments; then writes invoice and payment documents separately.
- `deleteInvoice(id)`: reverses stock, physically deletes invoice, then separately deletes linked payment documents.
- `importBackup(e)`: clears stores and re-adds records sequentially; no all-store transaction.
- Existing UI state is loaded into arrays such as `products`, `invoices`, `paymentDocuments`, and `checks`.

## 2. Existing prototype contract and integration gaps

| Prototype | Current assumptions | Required adaptation before integration |
|---|---|---|
| `runAtomic` | Multi-store IndexedDB transaction helper | Retain only after browser-native IndexedDB tests; define error/abort semantics and transaction lifecycle tests |
| Sale | Stores named `products`, `invoices`, `movements`, `receipts`; items use `productId`, `qty` | Adapt to agreed store names and live invoice shape; include payment documents/checks when created with invoice; operation receipt uniqueness |
| Purchase | Same simplified stores and item shape | Adapt payment/credit/mixed cash+check behavior and actual purchase validation |
| Return | Uses `originalInvoiceId`; aggregates by product ID | Enforce returnable quantity per original invoice line identity, not only product ID; preserve original app return types and party/payment semantics |
| Edit/void | Only sale/purchase stock and invoice fields | Include linked payments/checks, validation before any write, preserve financial history, handle return dependencies and void policy |
| Financial prototype | Separate financial ledger model | Reconcile legacy invoice/payment/check/party shapes and approved check-clearing policy before integration |

Important naming mismatch: the data-design proposal specifies `stockMovements` and `operationReceipts`; current prototypes use `movements` and `receipts`. Choose one canonical schema before writing the v5 migration. Do not ship both parallel names.

## 3. Safe integration direction

### Canonical local schema proposal
- Keep all eight v4 stores and their existing key paths.
- Add `stockMovements` as the immutable stock ledger.
- Add `operationReceipts` with a unique `operationId` key.
- Add `syncQueue` only when the sync protocol is ready to persist durable operations; it must not be a placeholder queue with no consumer.
- Continue to retain `products.stock` temporarily as a cached balance for compatibility, but reconcile it against the ledger before switching stock display to ledger-derived values.
- Migration must create one opening movement per existing product based on its verified v4 stock snapshot. Do not fabricate historical movements from old invoices.

### Shared domain operations
Implement one domain service layer and make both interfaces call it:
- `createSale`
- `createPurchase`
- `createReturn`
- `editInvoice`
- `voidInvoice`
- `savePayment` / `editPayment` / `voidPayment`
- `saveCheck` / `changeCheckStatus`
- `adjustOpeningOrManualStock`

The mobile UI must continue to behave as before unless a replacement workflow has passed regression and device tests. The Windows UI must call these same services rather than maintain its own accounting calculations.

## 4. First user-visible vertical slice

Recommended first slice:
1. Open the v21 application with its current mobile flow intact.
2. Add the v5 migration in a staging-only branch, preserving every v4 store and record.
3. Add a stock movement ledger and one safe opening-stock migration.
4. Implement one atomic purchase workflow that updates invoice, product cached balance, stock movements, and operation receipt together.
5. Connect the existing purchase UI to that service.
6. Publish staging and have the user create a test product, enter opening stock, record a purchase, reload, and verify stock plus movement history.
7. Only after this passes, implement sale using the same domain/service contract.

Why purchase first: it exercises product identity, invoice lines, stock-in movements, duplicate-submit protection, persistence after reload, and the real UI connection while avoiding the more complicated sale settlement path in the first slice.

## 5. Known blockers and explicit non-claims
- The 38 recorded automated tests cover isolated prototypes, not the live application UI.
- Prototype schemas do not yet match the live v4 database or the proposed canonical v5 schema.
- Prototype returns aggregate by product ID and need line-level return enforcement.
- Financial integration needs one consistent check policy (pending/passed/returned) across invoice recomputation and party ledger.
- Browser-native IndexedDB behavior, iOS Safari, Windows Chrome/PWA, printers, barcode scanner, and Supabase sync have not been proven by the Node/fake-indexeddb prototype suite.
- The desktop preview is a static mockup, not an operational Windows app.

## 6. Next implementation task
Implement and test the canonical v5 schema migration and safe opening-stock reconciliation in the isolated branch. Do not yet refactor all invoice operations in one large change. Then connect the purchase UI as the first vertical slice.


## Progress update — 2026-12-20

### Completed in the experimental branch
- Added a browser-loadable atomic IndexedDB helper while retaining its CommonJS test interface.
- Added the v4-to-v5 migration helper. It preserves all existing stores and product rows, creates `stockMovements` and `operationReceipts`, and records each non-zero legacy `products.stock` value as one opening movement. It deliberately does not invent old invoice history.
- Updated the live v21 app to request IndexedDB version 5 and invoke the migration during `onupgradeneeded`. If the migration module is unavailable, the upgrade is cancelled instead of proceeding partially.
- Added the migration and purchase modules to the service-worker asset list and bumped the cache name to `hesab-man-v23`.
- Connected the existing purchase-invoice form to an atomic purchase service. Invoice, product balances, stock movements, payment documents and idempotency receipt are committed in one transaction. Missing products abort the complete operation.
- Added mixed cash/check amount validation against the invoice total.
- Added automated parsing checks for the app's inline JavaScript and script load order.

### Verified CI
GitHub Actions run #33, run ID `50556833794`, completed successfully:
- 35 tests in `npm run test:atomic`: 35 passed, 0 failed.
- 12 financial ledger tests: 12 passed, 0 failed.
- Total: 47 automated tests passed.

This remains Node + fake-indexeddb verification. It does not prove execution in iOS Safari or Windows Chrome/PWA.

### Remaining before the first user test build
- Browser-native IndexedDB migration test on a real browser profile containing v4 data.
- Publish this branch to an explicitly isolated staging URL after confirming Pages deployment permissions.
- User-facing purchase scenario: add a product, record opening stock, record a purchase, reload, and inspect stock plus movement history.
- Add a visible stock movement/history screen; the ledger is currently being written but is not yet surfaced in the UI.
- Integrate sale, returns, edits/voids, and full financial flows against the same live schema.

### Current gate status
The migration and purchase write path are integrated and pass automated tests. The first user-visible vertical slice is not yet accepted: there is no verified staging URL for this exact commit and no real-device test yet.


### Additional first-slice work — product entry and visible movement history
- Added an atomic product save service. Creating a product with non-zero opening stock writes the product and opening movement in one transaction.
- Editing a product's stock writes only the difference as a `manual-adjustment` movement in the same transaction. Editing other product fields without changing stock does not create a stock movement.
- Connected the existing product form to the service.
- Added a recent stock-movement list to the existing Products page, including product, movement type, timestamp and signed quantity.
- Updated the PWA cache to `hesab-man-v24` and included the product service.
- Added three focused tests for product creation/opening stock, manual adjustment and idempotency.

The product-entry and visible-history changes are integrated in the experimental branch. GitHub Actions run #40 (run ID `50556991885`) verified the product-entry and visible-history changes: 38 atomic/migration/purchase/product/app-integration tests passed, plus 12 financial tests (50 total, 0 failures). This remains Node + fake-indexeddb verification; a browser staging build and real-device test are still required.


## 2026-12-20 — Atomic sale workflow integrated

- Added `src/core/sale-commit-v21.js` and connected the existing sale form to it. Sale invoice, stock deductions, stock movements, payment documents, and operation receipt are committed in one IndexedDB transaction.
- Repeated product lines are grouped before stock validation and deduction. Missing products or insufficient stock abort the entire transaction; no invoice/payment/movement is written.
- Repeated operation IDs are idempotent. Sale movements are recorded as negative deltas with invoice references.
- Added five automated sale tests: successful multi-line deduction, insufficient-stock rollback, missing-product rollback, idempotency, and invalid quantity rejection.
- This is still a simulated IndexedDB test suite; real iOS Safari and Windows Chrome/PWA testing has not been performed. Returns, invoice edit/void, and the remaining finance reconciliation still need integration.


## Atomic return workflow integration (20 Dec 2026)

- Added `src/core/return-commit-v21.js` and connected the existing return form in `index.html`.
- Sale returns increase stock; purchase returns decrease stock. Both invoice, stock, movement, and idempotency receipt writes share one IndexedDB transaction.
- Return quantities are checked against the original invoice less all prior returns of the same return type. Purchase returns also cannot make stock negative. Duplicate product lines are aggregated before validation.
- Added eight automated return workflow tests and extended app integration checks for script load order and service-worker caching. Service-worker cache is now `hesab-man-v26`.
- GitHub Actions run #54: 51 storage/app tests + 12 financial tests = 63 passed, 0 failed. Run: https://github.com/mansourmghi-beep/hesab-man-v19/actions/runs/50558253254
- Browser validation on real iOS Safari and Windows Chrome remains outstanding; no public staging link is claimed by this change.


## Atomic invoice edit and void integration (20 Dec 2026)

- Connected the actual invoice edit form to `src/core/invoice-lifecycle-v21.js`; only stock deltas are applied, with invoice, products, movement ledger, payment-document balance updates, and operation receipt committed in one transaction.
- Edit validation preserves paid amounts, counts only eligible cash/settled-check documents, prevents the invoice total dropping below recognized payments, and prevents quantities falling below already-returned quantities.
- Replaced physical invoice deletion for sale/purchase invoices with soft void. Original invoice history remains, compensating stock movement is written, and voided invoices are excluded from the sales/purchase report and dashboard totals. Voiding is refused if active linked payments or return invoices exist, or if stock would become negative.
- Return invoices are not physically deletable through this action; their audit trail is preserved.
- Service worker cache: `hesab-man-v27`.
- GitHub Actions run #63: 60 storage/app tests + 12 financial tests = 72 passed, 0 failed. https://github.com/mansourmghi-beep/hesab-man-v19/actions/runs/50559522948
- Browser validation on real iOS Safari and Windows Chrome remains outstanding; no public staging link is claimed.


## 2026-12-20 — Shared party-ledger recognition policy integrated

- Added `src/core/party-ledger-v21.js` as the shared pure calculation used by the existing party-ledger UI.
- The party ledger now excludes voided invoices and voided payment documents. A check payment is recognized only when its linked check is marked `paid` (the UI's «پاس‌شده» state) or `passed`; a linked check row is authoritative over stale status copied into its payment document.
- Preserved the existing balance sign convention: positive supplier balance means the shop owes the supplier; negative supplier balance means supplier owes the shop. Positive customer balance means customer owes the shop; negative means shop owes customer.
- Independent party payments retain their existing direction-based sign. Pending/returned checks do not reduce balances.
- Added nine focused tests for supplier/customer signs, linked and independent payments, voids, check state transitions and stale linked status.
- The policy is wired into the live party-ledger calculation in the isolated branch; this does not yet make check status writes atomic with their payment documents. That remains a separate required financial workflow.
- Validation is Node/fake-indexeddb-independent pure logic plus application script syntax and service-worker asset checks; no real browser/device test is claimed.


## 2026-12-20 — Atomic check status workflow connected to v21 UI

- Added `src/core/financial-ledger-v21.js`, using the actual v5 `operationReceipts` store (not the older prototype-only `receipts` store).
- Replaced the live `setCheckStatus()` sequence of separate check writes with one IndexedDB transaction spanning checks, paymentDocuments, invoices and operationReceipts.
- The UI's existing `paid` status and the historical `passed` alias are both recognized as cleared checks; pending and returned checks are excluded.
- When a check is linked to an invoice payment, its status, the payment document's checkStatus/checkStatusDate, and invoice paidAmount/balance/settled are committed atomically. Independent supplier check documents update without changing an invoice.
- Linked check rows are authoritative during invoice recomputation, preventing stale legacy payment-document status from producing incorrect balances.
- Repeated operation IDs are idempotent. Missing linked invoices or overpayment validation abort the complete transaction, leaving the previous check/document/invoice state intact.
- Added six dedicated live-schema tests and moved existing check-status tests onto the v5 receipt store. Payment edit/void prototype tests remain isolated on their own fixture store.
- The UI now refreshes check, payment, party and report views after a successful commit and displays a failure toast without optimistic writes on failure.
- Browser-native IndexedDB and real iOS Safari / Windows Chrome validation remain outstanding.


- Follow-up consistency fix: invoice edit now uses the same cleared-check rule as the live check-status workflow. It reads linked check rows inside its IndexedDB transaction, recognizes both current `paid` and legacy `passed` states, and rejects edits below cleared payments before stock or invoice writes. Pending/returned checks remain excluded.
