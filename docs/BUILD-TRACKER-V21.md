# Hesab Man 21 — Build Tracker

This checklist is the persistent completion ledger for the user-approved, one-subsection-at-a-time build process.

## Rules
- Work only on `hesab-man-21-inventory-audit-testplan`.
- Preserve all existing successful implementation and test evidence as project assets.
- Never rerun a successful test unless its code changes, a dependency changes, or a later change could affect it.
- Complete and obtain user acceptance for each subsection before moving to the next subsection.
- A subsection is not fully closed until implementation, relevant existing automated evidence, and user-run preview acceptance are recorded.
- Reopen a closed subsection only for a demonstrated regression or a change that directly affects it; explain the reason first.
- Do not change fonts, font sizes, the original mobile branch, production data, or Daruyar.

## 1. کالا و انبار

### 1.1 ثبت کالا
- [x] Existing implementation: product form is connected to `commitProductV21`.
- [x] Existing automated evidence: create product + opening stock + outbox entry are tested.
- [x] Existing automated evidence: duplicate operation replay is tested for idempotency.
- [x] User acceptance in preview: user tested on phone and laptop; both retained the created product after exit/re-entry and showed opening stock = 10.
- Status: **Closed — implementation, automated evidence, and user acceptance recorded.**
- Evidence: `src/core/product-commit-v21.js`, `tests/product-commit-v21.test.cjs`; user acceptance recorded 2026-12-20.
- Existing CI evidence: run [50613073862](https://github.com/mansourmghi-beep/hesab-man-v19/actions/runs/50613073862), commit `61338dd3321f31978491ee842265dbcd74952519`. The run passed 112 atomic tests and 13 financial-ledger tests (125 total).

### 1.2 ویرایش کالا
- [x] Existing implementation: product update path exists.
- [x] Existing automated evidence: stock delta is recorded as a manual-adjustment movement and revision is queued.
- [x] User acceptance in preview: user tested editing on both phone and laptop; changes persisted after exit/re-entry.
- Status: **Closed — implementation, targeted automated evidence, and user acceptance recorded.**
- Evidence: `src/core/product-commit-v21.js`, `tests/product-commit-v21.test.cjs`.

### 1.3 دسته‌بندی
- [x] Existing implementation: category selection and creation from the product form; category manager lists categories derived from products; rename/removal updates matching products atomically and queues revisions.
- [x] Existing automated evidence: batch update and idempotent replay are tested (retained from successful CI run 50644040142).
- [x] User acceptance in preview: user completed category creation, rename propagation, safe removal without deleting products, and persistence after exit/re-entry on both phone and Windows.
- Status: **Closed — implementation, automated evidence, and user acceptance recorded (2026-12-20).**

### 1.4 موجودی اولیه
- [x] Existing implementation: new product opening stock is recorded in `stockMovements` in the same transaction.
- [x] Existing automated evidence: opening movement quantity is asserted.
- [x] User acceptance in preview: user verified opening stock = 17 on phone and Windows; displayed quantity and persistence after exit/re-entry passed.
- Status: **Closed — implementation, automated evidence, and user acceptance recorded (2026-12-20).**

### 1.5 گردش انبار
- [x] Existing implementation: stock ledger store and product-form movement writes exist.
- [x] Existing automated evidence: migration and product movement tests exist in the existing test suite.
- [x] User acceptance in preview: user confirmed the opening movement (+17) is visible on both phone and Windows.
- Status: **Closed — implementation, automated evidence, and user acceptance recorded (2026-12-20).**

### 1.6 حذف ایمن کالا
- [x] Existing implementation: deletion refuses products with non-zero stock or invoice history; successful deletion queues a tombstone.
- [x] Existing automated evidence: refusal cases and successful tombstone are tested.
- [x] User acceptance in preview: user verified on both phone and Windows that a product with stock = 1 cannot be deleted; after selling the final unit (stock = 0), it still cannot be deleted because it has invoice history.
- Status: **Closed — implementation, automated evidence, and user acceptance recorded (2026-12-20).**

## Preview / delivery gate
- [x] Confirm an isolated preview deployment for the working branch (GitHub Actions run 50618680993 succeeded).
- [ ] Give the user separate mobile and Windows opening instructions.
- [ ] Do not call any subsection complete until the user has tested and accepted it.

## Test evidence policy
The existing successful CI run above is retained as evidence. Do not rerun it merely to reconfirm the same unchanged code. Run only targeted tests when a relevant code change or demonstrated regression requires them.


## Isolated preview deployment setup
- [x] Added `.github/workflows/deploy-mvp-preview.yml` to deploy only this working branch through GitHub Pages.
- [x] User added `hesab-man-21-inventory-audit-testplan` to the `github-pages` environment allowlist.
- Latest deployment workflow run: [50618680993](https://github.com/mansourmghi-beep/hesab-man-v19/actions/runs/50618680993) — **success**; checkout, Pages configuration, artifact upload, and deploy steps all completed successfully.
- Expected Pages site: `https://mansourmghi-beep.github.io/hesab-man-v19/` (user-side opening/acceptance still pending).
- No application tests were rerun; existing successful test evidence remains unchanged.


- User reports that the `github-pages` environment deployment branch allowlist has now been updated to include `hesab-man-21-inventory-audit-testplan`. A new push is being used to retry the isolated preview workflow; acceptance remains pending until GitHub reports deployment success.


## User acceptance log
- 2026-12-20 — Subsection 1.1 ثبت کالا accepted by user on both phone and laptop. Product remained after exit/re-entry; opening stock displayed as 10 on each device.
- 2026-12-20 — Subsection 1.2 ویرایش کالا accepted by user on both phone and laptop; edits and data persisted after exit/re-entry. Closed.
- 2026-12-20 — Subsection 1.3 دسته‌بندی accepted by user on both phone and Windows: category creation, rename propagation to both products, safe category removal without deleting products, and persistence after exit/re-entry all passed.
- 2026-12-20 — Subsection 1.4 موجودی اولیه accepted by user on both phone and Windows: opening stock = 17 displayed correctly and persisted after exit/re-entry.
- 2026-12-20 — Subsection 1.5 گردش انبار accepted by user on both phone and Windows: the opening movement (+17) is visible in recent stock movements.
- 2026-12-20 — Subsection 1.6 حذف ایمن کالا accepted by user on both phone and Windows: deletion was blocked with non-zero stock, and remained blocked at zero stock after the product acquired sales-invoice history.


## 2. فاکتورهای خرید

### 2.1 ثبت فاکتور خرید و افزایش موجودی
- [x] Existing implementation: purchase checkout calls `commitPurchaseV21`; invoice, product stock increments, purchase stock movements, payment documents, operation receipt, and sync outbox entry are written in one IndexedDB transaction.
- [x] Existing automated evidence: `tests/purchase-commit-v21.test.cjs` covers atomic successful purchase, missing-product rollback, idempotent retry, and invalid quantity rejection. Existing successful CI evidence is retained; no unchanged tests rerun.
- [x] User acceptance in preview: user registered a purchase invoice for quantity 1 on both phone and Windows; stock changed from 0 to 1 on each device.
- [x] User acceptance in preview: invoice persisted after exit/re-entry, purchase movement was visible in the stock ledger, and stock remained exactly 1 (no duplicate increase) on both devices.
- Status: **Closed — implementation, existing automated evidence, and user acceptance recorded (2026-12-21).**



- 2026-12-21 — Subsection 2.1 ثبت فاکتور خرید و افزایش موجودی accepted by user on both phone and Windows: quantity 1 increased stock from 0 to 1; invoice and movement persisted after re-entry; stock did not increase again. Closed.


### 2.2 ویرایش فاکتور خرید و اصلاح خودکار موجودی
- [x] Automated regression coverage added for purchase invoice edit: only the quantity delta is applied to stock; an `invoice-edit` stock movement and sync outbox entry are recorded.
- [x] Automated CI passed on commit `d2dbcca5fd283b076475df7281c6459a558fad11` (run `50677775988`); isolated preview deployment passed for the same commit (run `50677775967`).
- [x] User acceptance on both phone and Windows: editing the purchase invoice quantity from 1 to 2 changed stock from 1 to 2 and the recent stock movement reflected the adjustment.
- [x] User confirmed after exit/re-entry that the edited invoice retained the quantity 2.
- [x] Dashboard count behavior clarified and accepted: “فاکتور خرید امروز” counts distinct non-voided purchase invoices, not item quantities or edits to an existing invoice. Editing the existing invoice correctly leaves the count unchanged; creating a separate purchase invoice increments it.
- Status: **Closed — automated evidence, preview deployment, and user acceptance on both devices recorded (2026-12-21).**


## Invoice center consolidation and return lifecycle correction — 2026-12-21

- [x] Added a dedicated **فاکتورها** page with four independent lists: sale, purchase, sale return, and purchase return.
- [x] Moved operational invoice lists out of financial reports; financial reports retain party ledgers, inventory valuation, and store cash-flow reporting.
- [x] Purchase and purchase-return lists remain protected by the four-digit privacy PIN.
- [x] Invoice lists now include voided invoices as clearly marked historical records instead of silently filtering them out.
- [x] Invoice detail and edit views resolve product names from the current product record while retaining the original product IDs and historical prices/quantities.
- [x] Return invoices can be edited and safely voided through the atomic invoice lifecycle. Stock deltas are reversed/applied atomically; return edits are checked against the original invoice and all sibling active returns.
- [x] Recent stock movements now show the product's resulting current stock as the primary quantity and the signed movement delta separately, so a last-unit sale displays current stock 0 rather than presenting -1 as if it were the remaining stock.
- [x] Service-worker cache key advanced to hesab-man-v38 to force the updated app assets to refresh.
- [x] Added automated regression tests for editing/voiding both return types, sibling-return quantity limits, invoice-center structure, current product-name display, and resulting stock display.
- [x] Automated CI suite passed on final application/test package commit 00bbd92cfc96e05793ed5268b2b19164d7a4914a (run 50688688178). The isolated preview deployment for the same commit also succeeded (run 50688688187).
- User acceptance is in progress. On 2026-12-21, the user accepted on both phone and Windows: (1) creating a product with opening stock 1 and seeing it in products and recent stock movements; (2) recording a purchase invoice for quantity 2, seeing it in the purchase list, and seeing stock rise to 3; (3) recording a purchase return, seeing it in the purchase-return list and recent stock movements, and seeing stock decrease. Remaining acceptance checks: sale-return scenarios, current product-name propagation in historical invoices, and zero-stock movement display. Purchase-return edit/void behavior has now been accepted on both devices. Do not close the whole invoice-center work package until the remaining checks are completed.


- 2026-12-21 — User acceptance: purchase list visibility and purchase-return registration/stock deduction passed on both phone and Windows. Test sequence: opening stock 1; purchase quantity 2 -> stock 3; purchase return -> stock decreased. This confirms the purchase invoice list refresh/display fix in the user's test scenario. Return edit/void, sale-return, historical product-name display, and zero-stock movement display remain to be accepted.


- 2026-12-21 — User acceptance: editing a purchase-return invoice successfully updated stock on both phone and Windows. Voiding the purchase-return invoice also passed on both devices: the invoice history remained available and stock was restored. Purchase-return edit and void acceptance is closed.


## Sale-return financial treatment and edit-only action — 2026-12-21

- [x] Confirmed the existing financial model already posts return invoices to the party ledger: a sale return reduces the customer's receivable; when the original sale was already paid, it creates a customer credit balance.
- [x] Confirmed the existing net-sales and profit-period calculations subtract active sale-return invoice totals and return profit.
- [x] Kept actual cash movement separate: a return invoice does not fabricate a cash refund/payment document. A real refund remains a separately recorded payment.
- [x] Removed the **ابطال فاکتور** action from sale-return invoice details only; **ویرایش فاکتور** remains available. Other invoice types' existing actions are unchanged.
- [x] Added explanatory financial text to sale-return details.
- [x] Added tests for unpaid-sale receivable reduction, paid-sale customer credit, editing the return amount without duplicate payment documents, and the sale-return edit-only UI.
- [x] Advanced service-worker cache to `hesab-man-v40`.
- [ ] Automated CI and isolated preview deployment are running for commit `5ea9b8e7ee18d3ad2664afb527d9d88b548d1a10`; record results when complete.
- [ ] User acceptance pending on phone and Windows: register a sale return; verify stock increase, customer account reduction/credit, edit quantity and amount, and confirm the sale-return detail has no void button.
- Status: **Implementation and targeted tests added; awaiting CI/deployment and user acceptance.**
