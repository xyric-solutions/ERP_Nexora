---
phase: 01-erp-draft-deletion
plan: 01
subsystem: operational-documents
tags: [sales, procurement, inventory, drafts, audit, postgresql]
requires: []
provides:
  - Confirmed draft deletion in persistent Sales, Purchase, Stock and transfer registers
  - Retained immutable source evidence and source-reservation release
affects: [api-generation, database-migrations, local-runtime]
tech-stack:
  added: []
  patterns: [explicit audited draft-delete action over cancelled lifecycle, retained transfer tombstone]
key-files:
  created:
    - packages/db/source-migrations/inventory/0010_draft_transfer_deletion.forward.sql
    - tests/integration/operational-draft-deletion.test.ts
  modified:
    - server/api/src/modules/sales/actions.ts
    - server/api/src/modules/sales/source-repository.ts
    - server/api/src/modules/procurement/source-repository.ts
    - server/api/src/modules/inventory/source-repository.ts
    - server/api/src/modules/inventory/stock-repository.ts
    - server/api/src/modules/inventory/router.ts
key-decisions:
  - Reuse established cancellation state with a distinct immutable delete audit action for Sales, Purchase and Stock.
  - Transfer instructions retain lines and attachments behind an immutable deletion tombstone.
  - Keep the current domain permissions and maker restrictions; do not invent universal delete authority.
requirements-completed: [DRAFT-01]
duration: 30min
completed: 2026-12-04
---

# Phase 01 Plan 01: Operational Draft Deletion

**Sales, Purchase, Stock and warehouse transfer drafts have confirmed trash actions backed by scoped, versioned, audited mutations.**

## Coverage

| Family | Mutation and authorization | Retained evidence / source behavior |
| --- | --- | --- |
| Sales quotation/order/delivery/invoice/return/credit/recurring drafts | Existing action endpoint accepts explicit `delete`; draft only, creator with current `sales.document.create`, company/version/CSRF/idempotency guards | Transition to immutable cancelled state with `delete` audit. Hidden from normal list, period counts, related-document rows; public get returns 404. Existing cancelled-state source rules release consumption and prevent reuse. |
| Purchase request/RFQ/order/receipt/bill/payment/multi-payment drafts | Existing action endpoint accepts explicit `delete`; draft only, current `procurement.document.action`, company/version/CSRF/idempotency guards | Cancelled lifecycle and immutable `delete` evidence. Hidden from normal directory and flow children, public get returns 404; existing reservation SQL disregards cancelled records. Active commercial, stock or financial dependencies block deletion. |
| Stock operations of every kind | Existing action endpoint accepts `delete`; draft only, creator with current `inventory.stock.manage`, company/version/CSRF/idempotency guards | Cancelled operation with immutable `delete` audit, hidden from workspace and public get. Ledger and posting evidence are unchanged; a released source can create a fresh draft. |
| Warehouse transfer instructions | New `DELETE /api/v1/inventory/transfers/:id`; creator with current `inventory.item.create` and `inventory.stock.read`, strict body, version/If-Match, CSRF, idempotency | Inventory migration 10 retains header, lines and attachments. Active linked Stock drafts must first be deleted. Deleted transfer cannot be edited, restored, attached to, selected or consumed by a new movement. |

## Changes Made

- Extended action contracts in Sales, Procurement and Stock without changing ordinary cancel/approval behavior.
- Added deletion schemas and OpenAPI operation for warehouse transfers; root integrated shared OpenAPI components and generated client.
- Added shared `DraftDeleteButton` use to four persistent registers. Eligibility uses existing permissions and maker ownership. Retry keys remain stable through failures; refresh happens only after success.
- Added live `created_by` transfer projection (optional compatible response field) so its delete icon is restricted to the creator.
- Added transfer tombstone metadata, immutable header/line/file guards and a locked active-source guard in additive migration `inventory/0010_draft_transfer_deletion.forward.sql`.
- Added `deleted_at is null` to manufacturing-order Stock source lookups/previews for the lifecycle executor's manufacturing tombstones.
- Preserved product/account configuration, masters, document numbering, audit history, existing cancellation behavior and all posting boundaries.

## Verification

- `npm.cmd run build --workspace @nexora/contracts` — passed.
- `npx.cmd vitest run --config tmp/draft-document-delete/vitest.integration.config.mts tests/integration/operational-draft-deletion.test.ts` with explicit local disposable bootstrap database — **passed, 3 tests**, 90.50 seconds.
- Disposable tests cover wrong tenant/company, missing permission, maker restrictions, impersonation, stale versions, idempotent replay/conflict, non-draft rejection, hidden directories/get, blocked edits, source reallocation, linked-transfer protection, retained lines, immutable tombstones and zero journal creation.
- `git diff --check -- app/features/inventory app/features/purchasing app/features/sales/views/persistent-sales-list.tsx server/api/src/modules/inventory server/api/src/modules/procurement server/api/src/modules/sales packages/contracts/src/inventory packages/contracts/src/sales/index.ts packages/contracts/src/procurement/index.ts` — passed.
- Changed source files formatted with Prettier. Root owns final theme audit, lint, combined typecheck, production build and browser checks.
- API build initially failed on concurrent HR code (`source-repository.ts:613` missing cancel message); root/HR executor notified. No operational module errors were reported.
- Extra standalone web noEmit check was terminated intentionally during severe host memory pressure; root will run one combined check.
- Initial integration failure was a test-only strict-body error; corrected. Second run hit a 90-second fixture timeout under concurrent memory pressure; hook raised to 180 seconds and the complete suite passed.
- After the passing run, five existing migration guard raises received explicit SQLSTATE `23514` so API integrity mapping returns 409; no guard logic changed.

## Decisions / Deviations

- Reused existing immutable cancellation states for three families instead of new generic deletion infrastructure. The explicit audit action distinguishes deleted drafts from ordinary cancelled documents.
- Added a dedicated transfer instruction tombstone because that table only supports draft state and retained child evidence.
- Root serializes Git, migration activation and runtime deployment; no child commits, live financial mutations or shared state-file edits were performed.

## Required Root Integration

- Require Inventory source migration **10** before activating these API/UI sources. Sales and Procurement need no new deletion schema migration; Stock audit actions already accept text.
- Regenerate/check OpenAPI after the domain OpenAPI's added `428` error documentation. Generator method/components were already integrated by root.
- Activate alongside lifecycle manufacturing deletion migration before using manufacturing Stock lookup filters.
- Run combined typecheck/build, final theme audit and representative browser checks. No live user documents were deleted for testing.

## Task Commits

Deferred to root per task ownership instructions to preserve the shared dirty working tree.

## Self-Check

Source and disposable integration coverage complete; runtime activation and repository-wide checks remain root-owned.
