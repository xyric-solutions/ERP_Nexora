---
phase: 01-erp-draft-deletion
plan: 04
subsystem: banking-finance
tags: [draft-deletion, audit, banking, subledger]
requires: [existing-finance-0047, shared-draft-delete-button]
provides: [governed-banking-draft-deletion, governed-subledger-draft-deletion]
affects: [banking, finance, sales-accounting-source, procurement-accounting-source]
tech-stack:
  added: []
  patterns: [retained-document-deletion, immutable-deletion-evidence]
key-files:
  created:
    - packages/db/source-migrations/finance/0048_financial_draft_deletion.forward.sql
    - packages/contracts/src/finance/draft-deletion.ts
    - server/api/src/modules/banking/draft-deletion.ts
    - tests/integration/financial-draft-deletion-cases.ts
    - tests/unit/financial-draft-deletion.test.ts
  modified:
    - server/api/src/modules/banking/router.ts
    - server/api/src/modules/banking/statement-reconciliation-router.ts
    - server/api/src/modules/finance/subledger/source-repository.ts
    - server/api/src/modules/finance/subledger/router.ts
    - app/features/banking/api/banking-client.ts
    - app/features/finance/views/multi-currency-workspace.tsx
key-decisions:
  - Retain financial headers, source links, lines and evidence; remove drafts from active queries.
  - Preserve existing update authority for bank documents and maker-only authority for subledger drafts.
  - Keep applied migrations unchanged; extend reconciliation eligibility through Finance48.
  - Preserve installed validation function bodies while allowing narrowly guarded deletion of drafts with expired historical configuration.
requirements-completed: [DRAFT-04]
duration: not separately timed
completed: 2026-12-04
---

# Phase 01 Plan 04: Financial draft deletion

Bank payments, receipts, transfers, FX revaluations, standalone reconciliation adjustments and subledger operations now have confirmed, audited draft deletion. Reconciliation worksheets additionally accept literal `draft` state alongside the existing `in_progress` behavior.

## Coverage and changes

- Finance48 adds deletion metadata and an immutable `financial_draft_deletion_event` ledger. Header and child guards prevent later reuse or mutation. Deleted drafts cannot be submitted or posted, and active list/get/source queries exclude them.
- Bank payment/receipt/transfer/revaluation repositories and services expose deletion under their existing update permissions. The shared transaction helper checks live company authority, blocks impersonation, locks current evidence, checks versions and supports authorized idempotent retries.
- Subledger drafts require their maker and `finance.subledger.manage`. Deletion retains purchase/sales source evidence and creates no item, journal or accounting event. The prepare-Purchase conflict target now uses the operation identifier, allowing root's additive Procurement9 migration to retain historical links when preparing replacement accounting.
- Standalone adjustment deletion requires adjustment-update authority and an open reconciliation, releases the statement-line reservation and recalculates the parent. Parent deletion still retains draft adjustments. Finance48 also excludes retired adjustments from the approval guard and releases the FX revaluation active-run reservation.
- Existing currency, workflow-context, transfer-policy and historical-actor validators receive a narrow metadata-only retirement exception. The dedicated deletion guard still enforces unchanged business fields, draft state, live actor permission and version advancement. Expired historical approvers or configuration therefore cannot trap an unused draft.
- Bank registers and the subledger operation table use shared `DraftDeleteButton` confirmation dialogs, accessible trash icons, inline errors and stable retry keys. Reconciliation register eligibility now includes drafts. The live adjustment workspace exposes a confirmed trash action.
- Domain OpenAPI modules for transfers, revaluations and subledger describe the DELETE operations. Root owns shared generator/OpenAPI composition and generated outputs.

Statement-import deletion from Finance47 and existing manual-journal deletion were preserved. No master/configuration deletion behavior was broadened. Previous date-import, transfer-layout and FX-rate changes were retained.

## Verification

1. Focused unit command:

   `npx.cmd vitest run --config vitest.unit.config.ts tests/unit/banking-api-router.test.ts tests/unit/financial-draft-deletion.test.ts -t 'draft bank document deletion|financial draft deletion authority'`

   **Passed: 9 tests, 2 files.** Covers HTTP session/CSRF/idempotency/version requirements for payments, receipts and transfers, reviewed-state rejection across five financial families, live company authority and subledger ownership.

2. Disposable database command:

   `npx.cmd tsx tmp/draft-document-delete/run-financial-focused.ts`

   **Passed: 7 focused tests across 7 files; 1 file skipped by the name filter.** Run completed at 13:03 local time, duration 76.52 seconds, exit 0. The helper created a fresh disposable bootstrap and cleaned it in `finally`. Each applicable suite created its own isolated schema/database. Cases cover all four bank document families, subledger, standalone adjustments and re-preparation of purchase accounting with two retained immutable source links.

3. Remaining reconciliation case:

   `$env:TEST_SOURCE_BOOTSTRAP_DATABASE_URL='postgresql://nexora@127.0.0.1:55433/nexora_source_test'; npx.cmd vitest run --config tmp/draft-document-delete/vitest.integration.config.mts --maxWorkers=1 --no-file-parallelism tests/integration/banking-reconciliation-authority.test.ts -t 'deletes only authorized in-progress'`

   **Passed: 1 test, 1 file**, duration 16.95 seconds, exit 0. Proves literal draft and in-progress deletion, authority, audit, retained evidence, released reservations, protected processed adjustments and unchanged accounting.

   Combined financial database result: **8 focused tests passed**. No live user document was deleted or changed for verification.

4. Targeted `git diff --check` **passed**, exit 0. Prettier ran on changed TypeScript/TSX files. Full typecheck/build, theme audit, runtime activation and browser evidence are coordinated by root because concurrent heavy checks exceed the host's memory budget.

An initial default-config Vitest invocation stopped before tests because Vite's Cloudflare plugin rejected its environment options. The repository's explicit unit config resolved this. An unfiltered banking-router run passed 25/26 tests; its sole failure was the old Finance30 readiness assertion, subsequently updated by root to Finance48.

## Integration requirements

- Apply Finance48 after47. Root's Sales7 active-source unique index and narrow financial-source deletion exception, plus Procurement9 immutable-link reservation changes, are required for replacement source accounting.
- Root must regenerate the client/OpenAPI after all domain edits, include Finance48 in readiness, run final shared checks and activate a release containing every changed domain module and contract.
- Test-only configuration filters the pre-existing duplicate Runtime0003 filename during disposable migrations. Live migration history was not rewritten.

## Deviations from Plan

None. Cross-domain source reservation fixes were coordinated with root rather than editing another executor's modules. Git commits, shared planning state and runtime work remain root-owned as requested.

## Self-check

Declared financial families are covered. Focused database evidence passed for each family; no financial posting side effects occurred. Source work is complete, with shared release verification and activation remaining at root.
