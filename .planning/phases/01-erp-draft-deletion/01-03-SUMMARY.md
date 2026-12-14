---
phase: 01-erp-draft-deletion
plan: 03
subsystem: hr-payroll
tags: [draft-deletion, cancellation, authorization, postgresql, audit]
requires: []
provides:
  - Retained cancellation for missing HR and Payroll draft document families
  - Confirmed trash controls in five active HR workspaces
  - Live company authority and security-lock ordering for Payroll cancellation
affects: [runtime-activation, generated-api, hr, payroll]
tech-stack:
  added: []
  patterns: [audited terminal cancellation, immutable source evidence, scoped authority before replay]
key-files:
  created:
    - packages/db/source-migrations/hr/0157_audited_document_draft_cancellation.forward.sql
    - tests/unit/hr-draft-cancellation-contracts.test.ts
    - tests/unit/hr-payroll-draft-authority.test.ts
    - tests/integration/hr-draft-authority-fixture.ts
  modified:
    - packages/contracts/src/hr/index.ts
    - server/api/src/modules/hr/payroll-workspace.ts
    - server/api/src/modules/hr/payroll-localization-setup.ts
    - server/api/src/modules/hr/payroll-payment.ts
key-decisions:
  - Preserve document rows and immutable audit evidence through terminal cancellation.
  - Permit only unchanged, unsubmitted, unconsumed drafts to be cancelled across locked attendance months.
  - Recheck actual target-company permissions before idempotent replay while holding the shared security administration lock.
  - Keep backend coverage for governed workflows that have no active TSX consumer; do not invent new workspaces.
requirements-completed: [DRAFT-03]
duration: 55 min
completed: 2026-12-04
---

# Phase 1 Plan 3: HR and Payroll Draft Deletion

**HR draft cancellation now retains source evidence, checks current company authority, and exposes confirmed trash actions in existing workspaces.**

## Coverage

| Family | Result |
| --- | --- |
| Employee creation draft, manpower requisition, lifecycle case | Existing guarded audited removal preserved. |
| Correction, leave request, operational overtime | Existing cancellation preserved; unused unsubmitted drafts can now be removed after month lock. Pending/approved changes, punches and consumed evidence remain protected. Normal correction/OT lists hide cancelled rows; explicit status/history retrieval remains. |
| Recruitment offer | Draft trash action invokes existing audited withdrawal. Non-draft withdrawal remains separate. Preparation register naturally excludes withdrawn offers. |
| Salary assignment/revision, employee loan/advance | Existing owner cancellation now has confirmed draft trash; server requires current live company manage authority. Normal lists hide cancelled records; explicit cancelled query remains. |
| Payroll adjustment/input | New creator-only draft cancellation requires version/hash and no consumed result. Cancelled inputs leave the normal register and retain event/audit history. |
| Payroll localization requests | All request kinds accept maker draft cancellation with kind-specific live manage authority before replay. Publication/platform and jurisdiction authority remain required. Approved materialization never runs on cancellation. |
| Payroll payment batch | Separate maker draft cancellation preserves independent review/confirmation rules. Refuses settled or active linked Bank Payments; deleted bank drafts release the dependency. Deleted batch leaves normal rows, with explicit history and preparation controls retained. |
| Monetary overtime policy/arrangement proposals | Maker cancellation retains policy/options/evidence. Released/approved authority remains immutable. Normal list excludes cancelled; explicit history state selector remains. |
| Learning | Programme draft cancellation now checks linked records/prerequisites. Existing request/session cancellation remains. No active dedicated TSX workspace consumer was located. |
| Performance | Draft review/outcome cancellation added with creator, version and dependencies; cycle/goal cancellation preserved. Cancelled drafts do not block replacement review/outcome uniqueness or cycle closure. No active dedicated TSX workspace consumer was located. |
| Settlement benefit/encashment rule proposals | Maker draft cancellation added through existing governed actions, preserving approved policy/source/leave-ledger evidence. No active policy-workspace TSX consumer was located. |

Open/calculated payroll periods are not draft documents. Ordinary active masters and unexposed legacy configuration tables are outside this document scope. Native statutory facts are materialized approved from governed localization requests, whose drafts are covered.

## Changes Made

- HR migration **157** extends terminal state checks and existing trigger bodies using the latest HR64/79/81/106/114/121/142 behavior. It preserves service-day formulas, country identity, statutory publication separation, short free-text rules and immutable events.
- `payroll-workspace.ts` checks live target-company cancellation authority before replay, under shared `nexora:security:admin:<tenant>` lock acquired before the payroll lock. Localization separately checks its actual kind-specific permission before replay.
- Updated existing learning, performance, localization, overtime, salary payment and settlement domain handlers/contracts. No new endpoints or public service interfaces were introduced.
- Added confirmed trash controls to offer management, generic payroll record details, statutory setup, monetary overtime setup and salary payment workspace. Reused `HrConfirmDeleteButton` and semantic Tailwind controls.
- Added eleven integration regression scenarios plus one authority case, and strict contract/authority-order unit tests. Existing correction lock test now verifies permitted draft cancellation and prohibited submission.

## Verification

- `npx.cmd tsx tmp/hr-draft-deletion/run-focused.ts` — **11 integration files, 13 tests passed, 143 unselected tests skipped**, 71.04 seconds. Each run uses `createDisposableSourceDatabase`, bootstraps a fresh UUID database and drops it afterward. Final company-scope/expired-grant/revoked-replay cases passed.
- `npx.cmd vitest run --config vitest.unit.config.ts --maxWorkers=1 tests/unit/hr-draft-cancellation-contracts.test.ts tests/unit/hr-payroll-draft-authority.test.ts tests/unit/hr-payroll-workspace.test.ts tests/unit/hr-payroll-payment.test.ts tests/unit/hr-performance.test.ts` — **5 files, 64 tests passed**. Four authority tests verify the subsequent lock-only hardening across salary/loan/adjustment/setup before replay or mutation. The 13 database cases ran immediately before that lock-only addition.
- Changed-file ESLint passed for the 17 other checked API/UI/test files. Offer management retains **4 existing `set-state-in-effect` errors and 2 existing warnings**; `node tmp/hr-draft-deletion/lint-baseline.mjs` confirmed identical HEAD and working rule/count results.
- `git diff --check` — passed. Added-line Unicode audit — zero introduced mojibake after explicit UTF-8 corrections.
- No full typecheck/build success is claimed by this executor. Initial local typecheck found the new overtime action-message union omission, which was fixed. A subsequent typecheck was deliberately stopped when root serialized memory-intensive checks. Root owns final typecheck/build, theme audit, browser checks and activation.

## Issues Encountered

- Repository contains two runtime migration files with version 0003. The disposable test setup omits `0003_small_table_statistics.forward.sql`, retaining the actual `password_recovery_email` identity; no applied migration ledger was rewritten.
- An early interrupted test run had applied an earlier uncommitted HR157 body to shared synthetic `nexora_source_test`. Final verification moved to fresh UUID databases rather than rewriting that history. Live production data/migrations were never touched by this executor. The first separately named synthetic trial database was removed after its run; UUID runs clean themselves up.
- The correction workflow had a second independent month-lock guard; HR157 now narrowly permits unchanged draft cancellation in both guards. Pending/approved protections remain.
- Test fixture replacement reference needed uppercase UUID text to match the existing format contract; corrected the fixture.

## Deviations from Plan

**[Rule 2 - Missing Critical] Live authority and permission-revocation race:** Independent review found claim-only Payroll authority insufficient. Added live company permission checks before replay, kind-specific localization checks, shared security lock ordering, and scope/expiry/replay regressions. This closes an access-control gap within the requested cancellation paths.

**[Rule 2 - Missing Critical] Locked unused draft removal:** Root clarified the all-drafts rule includes unused drafts after attendance lock. Added a narrow exception requiring unchanged terms, no submission/decisions, version advancement, and no leave-ledger/payroll OT consumption. It does not alter pending/approved protections.

Root explicitly owns Git commits and shared state updates; this executor made no commits or shared STATE/ROADMAP changes.

## Root Integration and Handoff

- Regenerate shared OpenAPI/client output from `packages/contracts/src/hr/index.ts`; no new endpoint registration or composition snippet is needed.
- Apply **HR157** through the canonical migration runner before activating the new API. Root-owned HR readiness now requires 157. Payroll batch dependency release also uses Finance48 `bank_payment.deleted_at`.
- Preserve root's shared confirmation-button failure/duplicate-click hardening. This executor's callbacks return false on failed mutation/validation.
- Record browser/theme evidence for the five active changed workspaces in the shared migration document. API-only coverage remains explicit for learning, performance and settlement proposal workflows with no active consumer.
- A full HR regression suite was not run: the 143 skipped tests were deliberately unselected by the focused filter, not failing/skipped hooks in the final passing run.
