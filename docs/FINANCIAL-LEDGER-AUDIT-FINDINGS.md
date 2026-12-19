# Hesab-man 21 — Financial Ledger Audit (Payments, Checks, Party Balances)

Audit target: `mansourmghi-beep/hesab-man-v19`, branch `hesab-man-21`.
Scope: static inspection of `index.html` at the audit branch snapshot. No production code or database was changed. This is not a runtime test.

## Findings

### FIN-001 — Invoice edit can mutate stock before financial validation (Critical)
`saveInvoiceEdit` reverses the old stock effect and applies the replacement stock effect using separate `put('products')` transactions before it checks whether the edited invoice total is below the sum of linked payment documents. A rejected edit therefore can leave inventory changed while the invoice remains unchanged. This corroborates AUD-003.

### FIN-002 — Invoice edit, payment documents, and check records are not one atomic operation (Critical)
After validation, `saveInvoiceEdit` writes the invoice and each linked payment document separately. `savePaymentEdit` writes a payment document, recalculates and writes its invoice, updates other linked payment documents one at a time, and then separately updates a linked check. A failure at any point can leave the invoice, payment ledger, and check details inconsistent.

### FIN-003 — Payment edit does not enforce the invoice's remaining payable/receivable amount (High)
`savePaymentEdit` validates that the amount is nonnegative, but the inspected code does not reject a new payment amount or aggregate linked payments that exceeds the invoice total. It recomputes invoice paidAmount and clamps balance to zero, which can hide overpayment rather than represent it explicitly.

### FIN-004 — Check edit and its linked payment document are saved separately (High)
`saveCheck` writes the check, then calls `syncCheckPaymentDocument`, which independently inserts, updates, or deletes a payment document and may then update the check's link fields. These steps are not protected by a single transaction. `deleteCheck` similarly mutates/removes a linked payment document and then removes the check in separate operations.

### FIN-005 — Party account balance is derived from invoice totals and payment documents (Needs policy verification)
`partyAccountData` builds balances by adding purchase/sale invoice totals and subtracting payment documents, with returns represented as negative invoice entries. This is a useful ledger presentation, but the current implementation does not exclude voided invoices (the current app deletes invoices instead), and its correctness depends on each payment document being linked and updated consistently. Returns and partial settlements need explicit regression cases.

### FIN-006 — Sales settlement rule is encoded in reporting, not transaction enforcement (High)
`saleIsSettled` determines settlement from `paidAmount >= total`; `periodTotals` excludes unsettled sales from the main sales/profit totals. However, payment edits and invoice edits are not committed atomically with that settlement state. Tests must cover partial payment, final settlement, payment edit/delete, check return/pass status, and invoice discount changes.

## Required remediation and acceptance tests

1. Introduce a multi-store atomic financial operation using the same transaction discipline as the inventory prototype. Include `invoices`, `paymentDocuments`, and `checks`; include `products` and movement/receipt stores whenever invoice stock changes.
2. Validate the complete resulting payment total before any write. Define and test the policy for overpayment, refunds, and partial settlement; never silently clamp away an overpayment.
3. Edit/delete a payment document atomically with invoice paidAmount/balance and any linked check. Preserve independent supplier/customer payments when a check is deleted; remove only the check representation or unlink it according to explicit policy.
4. Edit/delete a check atomically with its linked payment document; test pending, passed, and returned statuses and Persian dates.
5. Edit/void an invoice atomically with its linked payment documents and checks. Do not silently erase the financial history; define whether linked payment records are reversed, voided, or retained as unapplied credits.
6. Verify party ledger signs for supplier debt, customer receivable, advance payments, returns, and mixed cash/check settlement.
7. Add failure-injection tests at each write boundary and idempotency tests for retry/double-submit.

## Evidence boundary
Findings are from static source inspection of the named branch snapshot. The audit does not establish that a specific user's live data is wrong. No browser, real iOS/Windows device, or Supabase integration test has been performed. The inventory/lifecycle prototypes remain separate from the live application UI and persistence flow.
