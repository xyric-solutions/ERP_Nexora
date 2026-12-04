---
phase: 01-erp-draft-deletion
plan: 02
subsystem: lifecycle-documents
tags: [manufacturing, budget, fixed-assets, draft-deletion, postgres]
requires: []
provides:
  - Governed retained draft removal for production plans and manufacturing orders
  - Governed retained removal for baseline, revision, scenario and forecast budget drafts
  - Governed retained removal for asset registrations, lifecycle events and depreciation drafts
affects: [api-generation, schema-readiness, local-runtime]
tech-stack:
  added: []
  patterns: [domain-owned tombstones, existing permission and idempotency boundaries]
key-files:
  created:
    - packages/db/source-migrations/manufacturing/0006_draft_deletion.forward.sql
    - packages/db/source-migrations/budget/0004_draft_deletion.forward.sql
    - packages/db/source-migrations/fixed_assets/0008_draft_deletion.forward.sql
  modified:
    - server/api/src/modules/manufacturing/source-repository.ts
    - server/api/src/modules/budget/source-repository.ts
    - server/api/src/modules/fixed-assets/source-repository.ts
    - app/features/manufacturing/views/manufacturing-live-workspace.tsx
    - app/features/budget/views/budget-workspace.tsx
    - app/features/fixed-assets/views/fixed-assets-workspace.tsx
key-decisions:
  - Retain headers, lines, acquisitions, attachments and immutable audit evidence; exclude tombstones from active reads.
  - Restore a converted plan when its never-approved draft order is deleted, allowing reconversion without reusing codes.
  - Release acquisition amounts, serial uniqueness and pending depreciation reservations while retaining original evidence.
requirements-completed: [DRAFT-02]
duration: 33min
completed: 2026-12-04
---

# Phase 1 Plan 2: Lifecycle Draft Deletion Summary

**Six document families have typed delete endpoints, confirmed trash actions and retained PostgreSQL evidence, verified by focused disposable database cases.**

## Performance

- Implementation artifact start: 2026-12-04T07:21:11Z.
- Domain verification completed: 2026-12-04T07:53:51Z.
- Tasks: 1 domain implementation task; 27 source/contract/UI/migration/test files changed.

## Accomplishments

- Manufacturing plans/orders: tenant/company/live create authority, impersonation blocking, expected version, idempotent replay, immutable change/audit evidence and dependency guards. Order deletion restores its converted source plan atomically and retires the active order-to-plan uniqueness reservation.
- Budget versions: existing `budget.plan.update` authority; parent versions/control policies remain protected. Version/line/allocation history is retained. Active directory, detail and reporting paths exclude deleted versions.
- Asset registrations: existing `assets.asset.edit` authority; dependent events/runs remain protected. Acquisition evidence and files are retained while active source allocation and serial uniqueness are released.
- Asset events use each subtype's creation authority; depreciation uses `assets.asset.depreciate`. Draft deletion releases pending depreciation reservations in manual and scheduled preparation queries. Posted/approved lifecycle records remain protected.
- Strict domain contracts/OpenAPI and all six DELETE routes require company scope, expected version, reason, CSRF/session, idempotency and If-Match. Missing If-Match returns 428; mismatch returns 412; successful deletion returns a new ETag.
- Active views use the orchestrator's shared `DraftDeleteButton`, stable retry keys and refresh after success. Masters and non-draft preparation states remain outside this document operation.

## Files Created/Modified

- Additive migrations: manufacturing 6, budget 4, fixed_assets 8. Existing migrations were not rewritten.
- Domain `index.ts` contracts and `openapi.ts` definitions; domain routers/repositories; asset source, lifecycle, depreciation, preparation and reporting readers; budget reporting readers.
- Manufacturing live register, budget selected-version controls and fixed asset registration/event/depreciation action cells.
- Focused cases added to `manufacturing-workflow.test.ts`, `budget-management.test.ts` and `fixed-assets.test.ts`.

## Verification

- Scoped `git diff --check`: passed.
- Scoped Prettier: completed.
- Final disposable PostgreSQL manufacturing/budget deletion cases: 2 passed, including the later parent/dependency/undelete assertions.
- Asset run initially hit fixture setup timeout under host memory pressure; setup timeout increased to 180s. An independent bank-acquisition fixture lacked funds; this case now uses the existing approved purchase-acquisition helper.
- A subsequent run encountered an incomplete concurrent Finance 48 migration. All domain migrations were frozen before the final serialized run.
- Final three-suite run: manufacturing/budget 2 passed; asset initially exposed a strict generated-column comparison bug, now fixed. Asset-only final rerun: **1 passed, 27 skipped, 31.70s**. This case covers registration, event and depreciation draft removal.
- Exact PostgreSQL command, with the approved local test bootstrap environment set: `npx.cmd vitest run --config tmp/draft-document-delete/vitest.integration.config.mts tests/integration/manufacturing-workflow.test.ts tests/integration/budget-management.test.ts tests/integration/fixed-assets.test.ts -t 'draft deletion'`. The final asset-only rerun uses the same command/config with only `tests/integration/fixed-assets.test.ts`.
- API compile attempts via `npm.cmd run build --workspace @nexora/api` failed on the concurrent HR cancellation message-map TS7053; no lifecycle domain compile errors were reported. Root owns final combined compile, UI audit/build, browser evidence and runtime activation.
- Isolated test config deliberately filters the repository's pre-existing duplicate runtime `0003_password_recovery_email` migration; no live migration history changed.

## Integration Requirements

- Root generated-client methods: `deleteProductionPlan`, `deleteManufacturingOrder`, `deleteBudgetVersion`, `deleteFixedAsset`, `deleteFixedAssetEvent`, `deleteFixedAssetDepreciation`.
- Root adds manufacturing schema components to shared OpenAPI; budget/assets use inline domain schemas.
- Inventory owner must filter deleted manufacturing order sources in stock preview and lookup queries.
- Root raises schema readiness minimums to manufacturing 6, budget 4 and fixed_assets 8, and serializes migration/runtime activation. No live document deletion was performed by this executor.

## Deviations from Plan

No scope deviation. Existing update/creation authority is reused instead of introducing new permission grants.

- **Rule 1 — bug fixed:** the strict asset BEFORE-trigger comparison initially included stored generated account/assignment columns, which PostgreSQL computes after BEFORE triggers. The guard now excludes only catalog-declared generated columns while continuing to compare their source category policy and assignment. Temporary diagnostic flags were removed. The final asset deletion test passed.
- **Rule 3 — fixture fix:** the new independent asset case uses the existing approved-purchase acquisition fixture, valid verification input and a 180s full schema/fixture setup budget. No financial validation was weakened.

## Task Commits

None: the orchestrator explicitly owns Git and shared worktree integration.

## Next Phase Readiness

Source implementation and focused PostgreSQL verification are complete. Orchestrator integration, global compile/theme/build/browser checks and runtime activation remain. No live business document was deleted by this executor.

## Self-Check: PASSED

All three additive migrations, six document operations, active views and focused test cases exist. Source/SQL diff whitespace checks passed; final asset case passed and manufacturing/budget final cases passed. Git and global verification remain explicitly owned by the orchestrator.
