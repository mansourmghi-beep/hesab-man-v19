# Hesab-Man 21 — Unified Delivery Baseline

Date: 2026-12-20

## Purpose
This record freezes the delivery approach for the next implementation phase. The goal is to deliver one product with separate mobile and Windows interfaces, a shared accounting domain, offline-first local persistence, and deliberate synchronization. This is not a greenfield rewrite.

## Protected baselines
- The existing mobile versions older than v21 are out of scope for modification.
- The production branch `hesab-man-21` is read-only during this phase.
- The current v21 application remains the functional baseline.
- All implementation work is confined to this experimental branch until explicitly accepted.
- No production Supabase project and no Daruyar resources may be changed.

## Verified repository observations
- `index.html` on `hesab-man-21` and `hesab-man-21-inventory-audit-testplan` currently have the same blob SHA: `85f8978188297bf5cbe5596456ab8eb6826516dc`.
- The main application is a single HTML file with inline CSS/JavaScript and IndexedDB database version 4.
- The current source has desktop-specific CSS at a min-width breakpoint, but this is responsive styling of the same UI, not a fully separate Windows application.
- The desktop preview repository contains a static mockup. Its own page says the displayed data is sample data and is not connected to the live application.
- The experimental branch contains independent atomic inventory/financial prototypes and automated tests. These are not yet wired into the main application's UI or persistence flow.
- The recorded CI baseline for the prototype suite is 26 atomic + 12 financial tests passing (38 total). This is evidence for those isolated tests only, not full application acceptance.

## Delivery policy
1. Do not restart the project or replace the v21 mobile baseline.
2. Do not copy every prototype into production blindly. Review each prototype, adapt it to the real application's data model, and integrate only after its contract and migration are verified.
3. Build the Windows interface as a real application view backed by the same domain services and data contracts as mobile.
4. Keep local offline operation as the default. Synchronization is a separate, explicit stage and must not be required for daily entry.
5. Every completed feature must be demonstrated in a published test build or supported by a reproducible automated test. A mockup or a document alone does not count as feature completion.
6. Do not change fonts or font sizes already approved by the user.
7. Do not modify production branches, older mobile versions, production databases, or Daruyar.

## Implementation sequence
### Gate 0 — Baseline and integration map
- Inventory the actual v21 screens, data stores, functions, backup format, and desktop CSS.
- Map each existing feature to the target shared domain service.
- Identify the minimum safe IndexedDB migration from v4.
- Select the first user-visible vertical slice.

### Gate 1 — First integrated vertical slice
- Bring one real workflow (product + opening stock + purchase + sale + stock ledger view) into the running application.
- Use one shared service contract for mobile and Windows.
- Keep existing mobile behavior intact while wiring the new service behind a controlled adapter/feature boundary.
- Publish a test build and give the user a concrete scenario to execute.

### Gate 2 — Accounting workflows
- Integrate returns, invoice edits/voids, payments, checks, party balances, and reporting with explicit accounting policy.
- Keep automated regression tests and add UI-level tests for each workflow.

### Gate 3 — Hardware and reliability
- Verify print flows, receipt printer compatibility, barcode input, backup/restore, and real-device behavior.

### Gate 4 — Offline synchronization and acceptance
- Implement and test manual two-way synchronization against the test Supabase project, including conflict handling and idempotency.
- Test on iPhone Safari and Windows Chrome/PWA.
- Promote nothing to production until the user accepts the test build.

## Completion definition
A feature is complete only when:
- its business rules are implemented in the shared domain layer;
- data writes are safe and recoverable;
- the mobile and Windows interfaces can use it where applicable;
- automated regression tests pass;
- the user-visible workflow has been tested in the published staging build when device interaction is relevant.

## Immediate next action
Complete the Gate 0 integration map from the actual v21 source and existing experimental modules, then implement Gate 1. Do not create another standalone prototype or expand the audit scope unless a concrete blocker is found.
