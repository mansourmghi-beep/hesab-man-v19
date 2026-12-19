# Financial Audit Addendum — Check Status Semantics

Audit target: `hesab-man-21` source snapshot. Static inspection only.

## FIN-007 — Returned checks continue to count as settled payments (Critical)

The check status handler `setCheckStatus` changes only `checks.status` and `checks.statusDate`, then reloads the UI. It does not update, reverse, or mark the linked `paymentDocuments` entry. The party ledger and invoice settlement calculations consume payment document amounts without checking the linked check status. The result is that a check marked as returned can continue to reduce a supplier balance or count toward a sale's `paidAmount` and settlement status.

This is especially important because the UI explicitly supports the states «پاس‌شده» and «برگشتی». A returned check must not silently remain equivalent to cash.

## Required policy and tests

- Define whether a pending check is counted as provisional payment or only after it is marked passed. Do not assume; make the rule explicit.
- When a check is returned, reverse its payment effect exactly once and recompute the linked invoice's paid amount, balance, and sale settlement state. Preserve the check and its status history.
- When a returned check is later corrected/replaced or marked passed, apply the payment effect exactly once.
- Cover supplier checks, customer/sale checks, independent party-payment checks, mixed cash+check invoices, edit/delete, duplicate status updates, and retry after interrupted writes.
- All check status, linked payment document, invoice totals, and party ledger changes must be atomic and idempotent.

No application code or production data was modified by this addendum.
