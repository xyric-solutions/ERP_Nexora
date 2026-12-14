# Phase 01 independent source review

Review date: 2026-12-04. Reviewer: independent verifier, source inspection only.
Status: **not phase verification**. Combined tests, generated artifact consistency,
production build, migrations and active runtime evidence are still root-owned.

## Confirmed finding - source fix verified

### P1 - Payroll cancellation needs current target-company authority before replay

- `server/api/src/modules/hr/payroll-workspace.ts:503` checks the actor permission
  array, then `:514` calls company membership and `:520` an optional callback.
  Idempotency replay is read at `:522`. There is no general live, company-scoped
  permission check in that boundary at the reviewed revision.
- Its company adapter is `server/api/src/modules/hr/source-repository.ts:8978`.
  This queries unrevoked company membership, without checking role grants,
  current effective assignment, account status or the requested permission.
- The new adjustment cancellation, existing salary/loan cancellation exposed as
  deletion, and overtime cancellation consequently accept a permission granted
  only in a different company if the actor still belongs to the target company.
  A caller holding a stale context can also reach replay after grant withdrawal.
- `server/api/src/modules/hr/payroll-workspace.ts:1134` delegates adjustments to
  `requireSettlementPayrollDecision`, but
  `server/api/src/modules/hr/settlement-payroll.ts:245` returns for cancellation.
- `server/api/src/modules/hr/payroll-localization-setup.ts:591` enters this
  boundary using `hr.payroll.setup.read`. Its cancellation callback at `:706`
  checks `has(...)` for the kind-specific manage permission; only jurisdiction
  setup currently receives a separate live authority check. Thus a blanket live
  check of the outer setup-read permission alone does not fix localization.
- Practical fix: use `requireHrCompanyPermission` (or the equivalent live SQL)
  for the boundary's actual permission before replay, and independently verify
  localization's kind-specific read/manage permissions before replay. Preserve
  owner checks and payroll/banking specialized authorization callbacks.
- Required regression: an owner with permission in company A and membership in
  company B cannot cancel a company B draft; withdrawn/expired target-company
  permission must refuse both first execution and matching idempotent replay.
- Root notified immediately; HR executor assigned the fix. Re-review and fresh
  targeted tests were requested before closing the finding.

### P1 follow-up source review

The latest source now calls `requireHrCompanyPermission` for cancellation's
actual `runWrite` permission before replay (`payroll-workspace.ts:516`). The
localization callback separately checks its actual kind-specific manage
permission and pack activation authority (`payroll-localization-setup.ts:713`).
This closes the originally identified static company-scope/replay gap.

One concurrency residual was reported to root and the HR executor: that live
check currently precedes a possible wait on the payroll advisory lock, without
holding the shared security administration lock. An administrator can withdraw
the grant during that wait. Other reviewed domains serialize authority changes
using `nexora:security:admin:<tenant>` shared/exclusive locks; security
administration uses the exclusive key at
`security/source-administration-repository.ts:2447`. Acquire the shared lock for
cancellation before membership/permission checks, then retain the existing
security-before-payroll lock order through commit.

**Final source re-review:** the cancel-only shared security lock is now acquired
in `payroll-workspace.ts:516` before company membership and live permission checks,
and before the payroll lock, callback and replay. It is transaction-scoped and
held through commit, including localization's kind-specific callback. This
closes the reported withdrawal-during-wait race without changing other Payroll
actions. `tests/unit/hr-payroll-draft-authority.test.ts` covers shared-lock order
and permission denial before replay/mutation. **No residual source blocker from
this finding remains.** Root reports 64 tests across five unit files passing;
the reviewer did not execute these tests. Final build/runtime verification is
still a separate completion gate.

## Reviewed integrity boundaries

- Financial draft deletion uses a closed server-owned resource map, tenant-scoped
  row lock, live company permission before replay, maker checks for subledger,
  optimistic versions, immutable metadata and transaction-local audit generation
  (`banking/draft-deletion.ts`, Finance 48). Banking documents retain their prior
  update-authority semantics; a universal new delete privilege is not introduced.
- Reconciliation removal includes draft and in-progress, releases provisional
  matches, retains draft adjustments, refuses processed adjustments and preserves
  audit/source evidence. Adjustment removal checks its open parent, state and
  version, hides deleted children and recalculates the parent.
- Statement imports retain files, lines and events; active checksum uniqueness
  excludes removed drafts so users may upload a replacement. Linked statements
  and finalized imports remain protected. Parent/child locking prevents normal
  API mutations from racing deletion.
- Sales, Purchase and Stock use explicit `delete` audit actions with terminal
  cancellation, rather than erasing records. Normal reads exclude deleted
  evidence, source reservations use cancelled-state rules, and dependency checks
  precede deletion. Transfer instructions use an immutable audited tombstone.
- Manufacturing plan/order removal retains lines and change evidence, checks
  downstream stock/orders, and restores a converted source plan when its draft
  order is retired. Active order-to-plan uniqueness excludes tombstones.
- Budget version removal checks active descendants/control policies, retains
  lines/allocations and excludes tombstones in directory/detail/report readers.
- Fixed asset registration/event/depreciation removal retains acquisition and
  attachment evidence, protects active dependent records, and releases active
  acquisition/serial/depreciation reservations. The generated-column comparison
  excludes only catalog-declared generated fields; source policy/assignment
  values remain compared. This avoids the BEFORE-trigger generated-value trap.
- HR's locked attendance month exception only permits unchanged, unsubmitted
  workflow draft to cancelled with the next version; leave ledger and consumed
  overtime evidence still block it. Existing independent decisions are retained.
- Learning/performance/localization/payment and governed settlement/overtime
  drafts have retained terminal transitions. Learning/performance have no active
  dedicated UI route in the source inventory; API coverage is documented rather
  than inventing an unrelated screen. Ordinary masters and open/calculated payroll
  periods are outside the explicit business-document draft scope.

## Critical cross-domain additions reviewed

- Procurement 9 keeps immutable historical accounting links using the expanded
  primary key, retains operation uniqueness, locks the source document and new
  operation, refuses deleted operations, and allows only one active preparation.
  The changed conflict target matches the retained operation unique constraint.
- Sales 7 changes financial source uniqueness to active operations only. Its
  trigger early return is restricted to unchanged draft deletion metadata;
  Finance 48 still checks permission, draft state, immutable content and version.
- Source module order is compatible: Finance introduces deletion metadata before
  Procurement/Sales reference it; Inventory precedes Manufacturing; assets and
  budget run after their prerequisite sources. Existing duplicate runtime 0003
  migration identity remains an independently documented test-harness limitation.
- Shared confirmation helpers keep errors visible, prevent duplicate confirms,
  block dismissal while pending and retain failure/retry behavior. API eligibility
  remains authoritative. A temporary unintended HR encoding regression was
  reported to root and is absent in the subsequently searched source literals.

## Remaining verification gates

1. P1 source re-review is closed; include the new authority regression results
   with the final frozen-source verification evidence.
2. Run combined contracts/client check, compile, focused domain database suites,
   theme/diff checks and production web build against the final frozen source.
3. Review intercepted browser confirmation, cancellation, refusal, retry and
   success evidence, including narrow screens and light/dark modes.
4. Apply additive migrations with before/after business-data evidence, activate
   source-pinned API/web artifacts and verify the actual active build and health.
5. Produce a final family coverage matrix and phase verification; this source
   review alone does not mark any requirement or phase complete.

No live business-data mutation, test/build execution, production edit, generated
artifact edit, state-file edit or Git mutation was performed by this reviewer.
