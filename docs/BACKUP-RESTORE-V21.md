# Backup and Restore v21 — Acceptance Notes

## Format
- New exports use schemaVersion 2 and include every IndexedDB v5 store: products, parties, invoices, checks, staffNotes, paymentDocuments, staffPersonalExpenses, storeExpenses, stockMovements, and operationReceipts.
- Backups are local JSON files. Export/import operates on the current device only; it does not sync devices or upload data.
- Legacy version-1 exports remain importable. Because they did not include stock movements or operation receipts, each non-zero product stock is represented as a clearly labeled legacy opening movement.

## Restore safety
- The full file is parsed and validated before a write transaction starts.
- Required store arrays and record keys are checked, including duplicate keys within a store.
- All ten stores are cleared and repopulated in one IndexedDB readwrite transaction. Any request failure aborts the transaction, preserving the previous database state.
- Re-importing the same complete backup is a replacement, not an append, and therefore does not duplicate rows.

## Remaining verification
- Automated fake-indexeddb tests validate format coverage, legacy compatibility, invalid-file rejection, atomic replacement, and repeated imports.
- Real-device export/import, browser quota failures, and interrupted-device testing remain required on iOS Safari and Windows Chrome.
