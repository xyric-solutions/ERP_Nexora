---
phase: 01-erp-draft-deletion
plan: 05
subsystem: integration-runtime
requirements-completed: [DRAFT-05]
completed: 2026-12-04
---

# ERP draft deletion integration

Implemented the user's explicit **all ERP document drafts** scope. Document deletion removes the unused draft from normal working registers while preserving the domain's immutable audit, cancellation or withdrawal evidence. Existing authorization, ownership, tenant/company scope, linked-document protections and posted/consumed safeguards remain authoritative. Ordinary configuration/master records are outside this document rule.

## Final coverage

| Family | Delivered or preserved behavior |
| --- | --- |
| Banking | Statement imports, payments, receipts, transfers, revaluations, reconciliations and standalone reconciliation adjustments have confirmed draft trash actions. Existing in-progress reconciliation deletion is preserved. Finalized imports and submitted/approved/posted financial documents remain protected. |
| Finance | Subledger operation drafts have confirmed trash actions; existing manual-journal draft deletion remains available. Deleted financial drafts release source reservations without changing journals. |
| Sales | Every persistent Sales document kind supports an explicit audited draft-delete action, with creator/live authority and dependency checks. |
| Purchasing | Purchase request, RFQ, order, receipt, bill, payment and multi-payment drafts use their existing lifecycle with a distinct delete audit action. Replacement accounting retains historical source links. |
| Inventory | Every Stock operation kind and warehouse transfer instruction can be deleted while unused. Retained transfer children are immutable; active linked movements must be removed first. |
| Manufacturing | Draft production plans and orders have guarded deletion, source/parent release and retained evidence. |
| Budget | Draft budget versions have guarded deletion; models/plans/policies remain ordinary master/configuration records. |
| Fixed assets | Draft registrations, lifecycle events and depreciation runs have confirmed deletion, with acquisition/serial/pending-run reservation release. |
| HR and payroll | Existing employee, requisition, lifecycle, leave, correction and operational overtime draft cancellation remains. Added offer trash, salary/loan/adjustment cancellation, localization requests, monetary overtime setup, settlement benefit/encashment proposals, payment batches, learning programmes and performance review/outcome cancellation. Learning/performance and settlement proposals have API-only coverage where no active view exists. |
| Other workflows | Fleet entries have active/billing lifecycles rather than a persisted draft family. Payroll periods start open/calculated rather than draft. Their existing governed workflows remain unchanged. |

See domain summaries 01-01 through 01-04 for permissions, state transitions and dependency details.

## Shared implementation

- Added `app/shared/ui/draft-delete-button.tsx`: confirmed accessible trash action, duplicate-confirm lock, pending state, inline refusal and retry. Hardened the existing HR confirmation helper to show returned/raised failures and retain the dialog.
- Integrated strict deletion contracts, domain OpenAPI and generated client methods. Added contract checks for 15 DELETE paths, required concurrency/CSRF/idempotency headers and request validation.
- Centralized banking/subledger deletion in the existing API boundary; preserved domain-specific policies instead of granting universal delete authority.
- Added Sales7 active financial-source uniqueness and Procurement9 historical source-link reservation handling. Inventory10 requires matching deferred deletion audit evidence.
- Independent review found and closed HR's target-company permission/replay gap and withdrawal-during-wait race. Cancellation now acquires the shared security lock before live company authority, payroll locks and idempotency replay.
- Readiness requires Finance48, Procurement9, Inventory10, Manufacturing6, Sales7, HR157, FixedAssets8 and Budget4.

## Verification actually performed

- `npm.cmd run typecheck` — passed on final logic, including HR security lock and asset refresh changes.
- `npm.cmd run build --workspace @nexora/api` — passed after final API formatting.
- `npm.cmd run build:web` with `NEXT_DIST_DIR=tmp/erp-draft-deletion-final/build` and local API proxy — passed; build `nHP_dMzwvCgiSmSMGIR6M`.
- `npm.cmd run api:check` — passed. `npx.cmd vitest run --config vitest.contract.config.ts tests/contract/draft-document-deletion.test.ts tests/contract/openapi.test.ts` — 23 passed.
- Changed banking/shared unit suites — 131 passed plus 2 stale reconciliation expectations failed initially; expectations were corrected for the requested draft eligibility and the entire reconciliation suite then passed 8/8. No source failure was suppressed. HR executor's final five unit files passed 64 tests, including lock-before-authority and no replay/mutation on revoked authority.
- Final disposable operational suite — 3 passed, including direct SQL rejection by the specific deferred transfer deletion-audit constraint. Earlier added test first reached the older generic constraint; targeting the new constraint proved the intended invariant.
- Disposable financial suites — 8 focused cases passed; lifecycle suites — 3 focused cases passed; final HR suites — 13 focused cases across 11 files passed. Bank statement authority — 3 cases passed in the preceding bank-specific verification. Domain summaries record exact commands and deliberately unselected tests.
- Production browser fixture suites — 12 passed on the final preview, light/dark at 1440/768/390px. They cover draft/owner eligibility, confirmation/cancel, refusal, stable retry key, success-only removal, version/CSRF headers, Axe checks, page errors and overflow. Mutations were intercepted, with no real document deletion. Desktop-light and phone-dark cases are also checked on activated ports 3000/3200.
- `node scripts/audit-ui-theme.mjs --write` and `--check` — passed: 141 feature view sources, zero font/color exceptions. This is source audit coverage, not a route-count claim.
- `git diff --check` — passed, only CRLF normalization notices.
- Changed-file ESLint/Prettier comparison: 152 files checked, zero introduced lint findings. Existing HEAD-identical lint findings remain in HR offer workspace (4 errors/2 warnings) and HR source repository (29 errors); pre-existing format debt remains in HR contracts and HR source repository. Other changed files pass formatting. No lint suppression or large legacy formatting rewrite was added. Exact evidence: `tmp/erp-draft-deletion/style-evidence.json`.

## Local migration/runtime evidence

- Applied eight additive migrations through the canonical runner only after disposable tests. Before/after digests and counts for **254 existing business tables matched**; the new financial deletion-event table remained empty. No live business document was deleted, imported or posted for testing.
- Source-pinned candidate preserved the latest `bank-statement-repair-2` API composition and previous date/template fixes. Overlaid 56 changed feature modules plus their required company-clock/company-selection helpers and new contracts/migrations; unrelated assistant/configuration wiring remained pinned to the prior runtime.
- Initial preview correctly refused activation for two missing dependencies from the older baseline. Inspected and included those existing helpers, verified the import graph, then passed readiness.
- Activated final API on 4000 and web build on 3000/3200. Rollback starters, source hashes and previous listener metadata are retained inside `tmp/erp-draft-deletion-final/`. Runtime verification checked 300 pinned API artifacts, 26 web source pins, healthy API and authentication denial on all 15 DELETE routes.
- Evidence: `tmp/draft-document-delete/erp-live-before.json`, `erp-live-after.json`; `tmp/erp-draft-deletion-final/{api-manifest.json,web-manifest.json,runtime-evidence-4000.json,browser,active-3000,active-3200}`.

## Limitations

Focused regression suites were run rather than the entire ERP test corpus. PostgreSQL disposable test setup filters one pre-existing duplicate runtime migration version; applied live migration history was not rewritten. Existing master/configuration deletion rules, non-draft cancellation workflows and all posting safeguards are preserved. Existing linked/consumed drafts may require removing their dependent draft first.

No source commit was created because the shared worktree already contains earlier authorized, uncommitted changes. Only task planning/mapping documentation was committed; no user changes were discarded.
