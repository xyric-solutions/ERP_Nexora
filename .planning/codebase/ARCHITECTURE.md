# Architecture

**Analysis Date:** 2026-12-04

## Pattern Overview

**Overall:** Feature-first Next.js web client with a separate Express API and PostgreSQL domain repositories.

- The repository root is `E:/XS/Xyric Solutions LLP/prototype_ERP`; ownership and safety requirements are in `AGENTS.md`.
- `server/api/src/app.ts` mounts versioned domain routers; `server/api/src/server.ts` wires runtime dependencies.
- Browser code must call the API. Keep business authorization, audit, state transitions and database transactions in `server/api/src/modules`.
- This map concerns finance, banking, procurement, sales, inventory, manufacturing, budget and fixed assets. It does not establish deletion coverage for HR, fleet or other domains.
- Source inspection only: persisted source migrations are evidence of implementation, not proof that a deployed database has applied them.

## Layers

**Client:** Feature views in `app/features`; session state in `app/lib/session`; generated contracts client in `app/lib/api/generated.ts`; domain-specific clients such as `app/features/banking/api/banking-client.ts`.

**Contracts:** `packages/contracts/src` owns Zod request/response types and OpenAPI builders. Deletion contract changes must reach the generated client and domain API together.

**API:** `server/api/src/modules/<domain>/router.ts` handles authenticated request context, validation and service/repository dispatch. `server/api/src/app.ts` is the API mount authority.

**Persistence:** `server/api/src/modules/<domain>/source-repository.ts` owns scoped SQL and domain transactions. `packages/db/source-migrations/<domain>` owns schema constraints, triggers, audit tables and permissions.

**Posting:** `server/api/src/modules/finance/posting` is the financial posting boundary. Draft deletion must never reverse or delete posted accounting records.

## Data Flow

1. A register opens a persisted document through its feature adapter/client.
2. The API resolves the cookie session, active company and live permission context.
3. A domain repository locks the tenant/company-scoped record, checks state/version and validates dependencies.
4. A mutation and its durable audit/idempotency evidence commit in one transaction.
5. The client invalidates/reloads its register. Preserve selections, pagination and current company scope.

**State Management:** Persisted documents coexist with prototype stores. `app/features/sales/model/sales-store.ts` and legacy sales views are not the persistence authority; use `app/features/sales/views/persistent-sales-workspace.tsx` for live sales work.

## Persistent Document Coverage

All rows below are tenant/company scoped. Column names are database columns, not invented common aliases. A cancellation is a lifecycle transition and is not an existing draft-delete API.

| Resource family | Tables, state/version/owner | API entry point | Current delete/cancel coverage and safe hook |
| --- | --- | --- | --- |
| Manual and recurring-generated journals | `manual_journal`, `manual_journal_line`, `manual_journal_event`; `state=draft/submitted/posted/reversed`, `row_version`, `maker_user_id`; migration `packages/db/source-migrations/finance/0031_manual_journals.forward.sql` | `DELETE /api/v1/finance/journals/:journalId` in `server/api/src/modules/finance/router.ts` | Implemented hard deletion of draft content with audit tombstone and idempotent replay in `server/api/src/modules/finance/journals/source-repository.ts::deleteDraft`; permission `finance.journal.delete_draft`, expected version and company scope checked. Recurring occurrence becomes `draft_deleted`; keep this specialized behavior. |
| Bank payments | `bank_payment`, `bank_payment_line`, `bank_payment_event`; `state=draft/submitted/approved/rejected/posted/reversed`, `row_version`, `created_by`; migration `packages/db/source-migrations/finance/0005_finance_posting_bank_payments.forward.sql` | `/api/v1/banking/payments`, `/:paymentId/submit`, `/decision`, `/post`, `/reverse` in `server/api/src/modules/banking/router.ts` | No document DELETE route detected. Add guarded draft operation through `server/api/src/modules/banking/payments/service.ts` and `server/api/src/modules/banking/payments/source-repository.ts`, retaining events and purchase/payroll context. |
| Bank receipts | `bank_receipt`, `bank_receipt_line`, `bank_receipt_event`; same six states, `row_version`, `created_by`; migration `packages/db/source-migrations/finance/0008_finance_posting_bank_receipts.forward.sql` | `/api/v1/banking/receipts` and lifecycle routes in `server/api/src/modules/banking/router.ts` | No document DELETE route detected. Domain hooks: `server/api/src/modules/banking/receipts/service.ts` and `server/api/src/modules/banking/receipts/source-repository.ts`; inspect linked settlements before hiding/deleting. |
| Bank transfers | `bank_transfer`, `bank_transfer_line`, `bank_transfer_event`; same six states, `row_version`, `created_by`; migration `packages/db/source-migrations/finance/0026_bank_transfers_and_fx_policy.forward.sql` | `/api/v1/banking/transfers` in `server/api/src/modules/banking/router.ts` | No document DELETE route detected. Use `server/api/src/modules/banking/transfers/service.ts` and `server/api/src/modules/banking/transfers/source-repository.ts`; preserve FX policy and two-bank posting guards. |
| Bank FX revaluation documents | `bank_revaluation`, `bank_revaluation_line`, `bank_revaluation_event`; same six states, `row_version`, `maker_user_id`; migration `packages/db/source-migrations/finance/0030_bank_fx_revaluation.forward.sql` | `/api/v1/banking/revaluations` via `server/api/src/modules/banking/revaluations/router.ts` | No document DELETE route detected. Use `server/api/src/modules/banking/revaluations/service.ts` and `server/api/src/modules/banking/revaluations/source-repository.ts`; preserve reversal schedule and journal evidence. |
| Statement imports | `bank_statement_import`, `bank_statement_line`, `bank_statement_import_event`; `state=uploaded/draft/validated/finalized/rejected`, `row_version`, `created_by` | `DELETE /api/v1/banking/statement_imports/:id` in `server/api/src/modules/banking/statement-reconciliation-router.ts` | Current working tree contains soft draft deletion in `server/api/src/modules/banking/statements/source-repository.ts` and migration `packages/db/source-migrations/finance/0047_bank_statement_draft_deletion.forward.sql`: deletion metadata, audit evidence, dependency guards and active-only uniqueness. Do not assume uploaded/validated records are draft-eligible. |
| Reconciliation worksheets | `bank_reconciliation` and ledger/match/manual-selection children; `state=draft/in_progress/submitted/approved`, `row_version`, `prepared_by` | `DELETE /api/v1/banking/reconciliations/:id` in `server/api/src/modules/banking/statement-reconciliation-router.ts` | Soft deletion of `in_progress` worksheet is implemented in `server/api/src/modules/banking/reconciliations/source-repository.ts`; migration `packages/db/source-migrations/finance/0046_bank_reconciliation_deletion.forward.sql` retains evidence and retires only draft child adjustments. Existing API eligibility is not a generic `state=draft` rule. |
| Reconciliation adjustments | `bank_reconciliation_adjustment`, `bank_reconciliation_adjustment_event`; `state=draft/submitted/approved/posted/reversed`, `row_version`, `created_by`; schema `packages/db/source-migrations/finance/0028_bank_statement_reconciliation.forward.sql` | `/api/v1/banking/reconciliations/:id/adjustments/:adjustmentId/<action>` in `server/api/src/modules/banking/statement-reconciliation-router.ts` | No standalone document DELETE route detected. `deleted_at` retirement is constrained to deletion of its parent worksheet in migration 0046. Add separate behavior only with matching database guard changes in `server/api/src/modules/banking/reconciliations/adjustment-repository.ts`. |
| Multi-currency subledger operations | `finance_subledger_operation`; `type=recognition/settlement/offset/revaluation/reversal`, `state=draft/submitted/approved/rejected/posted`, `version`, `maker_id`; migration `packages/db/source-migrations/finance/0037_multi_currency_subledger.forward.sql` | `/api/v1/finance/subledger/operations` and `/:id/actions` in `server/api/src/modules/finance/subledger/router.ts` | No document DELETE route detected. Hook `server/api/src/modules/finance/subledger/source-repository.ts`; protect linked purchase/sales documents, items, settlement effects and immutable audit tables. |
| Procurement documents | `procurement_document`; `kind=request/rfq/order/receipt/bill/payment/multi_payment`, `state=draft/submitted/approved/rejected/cancelled`, `row_version`, `created_by`; `procurement_change` is evidence; schema `packages/db/source-migrations/procurement/0001_purchase_workflow.forward.sql` | `/api/v1/procurement/documents`, PATCH `/:id`, POST `/:id/actions` in `server/api/src/modules/procurement/router.ts` | Cancel exists; document DELETE does not. `guard_procurement_record` prohibits physical deletion. Hook `server/api/src/modules/procurement/source-repository.ts`; preserve source chains, bill allocations, budget commitments and accounting links. `0006_purchase_adjustments.forward.sql` adds amounts, not return/credit document kinds. |
| Sales documents | `sales_document`, `sales_document_line`; `kind=quotation/order/delivery/invoice/return/credit/recurring`, `state=draft/submitted/approved/rejected/cancelled`, `row_version`, `maker_id`; audit `sales_document_audit`; schema `packages/db/source-migrations/sales/0001_commercial_documents.forward.sql` | `/api/v1/sales/documents`, `/:id/actions`, `/:id/derive`, `/:id/accounting`, `/:id/stock` in `server/api/src/modules/sales/router.ts` | Cancel/revise/pause/resume exist in `server/api/src/modules/sales/actions.ts`; no document DELETE detected. Database guard prohibits physical deletion; audit FKs retain the parent. Hook `server/api/src/modules/sales/source-repository.ts` with `records.ts` query filtering and lifecycle helper changes. |
| Inventory transfer instructions | `inventory_transfer`, `inventory_transfer_line`, `inventory_operation_change`; `state=draft` only, `row_version`, `created_by`; schema `packages/db/source-migrations/inventory/0002_warehouses_transfers.forward.sql` | `/api/v1/inventory/transfers` in `server/api/src/modules/inventory/router.ts` | No draft delete/cancel route detected; DB guard retains records. Hook `server/api/src/modules/inventory/source-repository.ts`; distinguish instruction from linked posted stock operation and protect `inventory_transfer_attachment` files from migration `0009_transfer_attachments.forward.sql`. |
| Stock movements | `inventory_stock_operation`; `kind=opening/receipt/transfer/manufacturing_issue/manufacturing_completion/delivery/return/reversal`, `state=draft/submitted/approved/rejected/cancelled/posted/reversed`, `version`, `maker_id`; schema `packages/db/source-migrations/inventory/0004_posted_stock_ledger.forward.sql` | `/api/v1/inventory/stock/operations`, `/:id/actions` in `server/api/src/modules/inventory/stock-router.ts` | Cancel exists only for unsubmitted draft and its maker in `server/api/src/modules/inventory/stock-repository.ts`; no document DELETE detected. Do not conflate cancelled movement with deleted transfer instruction. Preserve cost layers, stock ledger and finance posting evidence. |
| Production plans | `manufacturing_plan`, `manufacturing_plan_line`; `state=draft/converted`, `row_version`, `created_by`; schema `packages/db/source-migrations/manufacturing/0002_production_plans.forward.sql` | `/api/v1/manufacturing/plans`, `/:id/convert` in `server/api/src/modules/manufacturing/router.ts` | No DELETE/cancel route detected. Hook `server/api/src/modules/manufacturing/source-repository.ts`; DB retains records; converted plans link to orders and must remain immutable. |
| Manufacturing orders | `manufacturing_order`, `manufacturing_order_line`; `state=draft/submitted/returned/approved`, `row_version`, `created_by`; schema `packages/db/source-migrations/manufacturing/0003_manufacturing_orders.forward.sql`, transitions updated by `0004_simplified_planning_flow.forward.sql` | `/api/v1/manufacturing/orders`, `/:id/actions` in `server/api/src/modules/manufacturing/router.ts` | No DELETE/cancel route detected. Same repository hook; preserve plan source, approval and stock issue/completion dependencies. Returned is distinct from draft. |
| Budget versions | `budget_version`, `budget_line`; `kind=baseline/revision/scenario/forecast`, `state=draft/submitted/approved/rejected`, `version`, `created_by`; plan has `owner_id`; schema `packages/db/source-migrations/budget/0001_budget_management.forward.sql` | `/api/v1/budget/versions`, PATCH `/:id`, POST `/:id/actions` in `server/api/src/modules/budget/router.ts` | No DELETE/cancel route detected. `guard_budget_document` prohibits physical deletion. Hook `server/api/src/modules/budget/source-repository.ts` plus `governance.ts`; consider parent versions, active baseline, generated managed allocations and commitments. |
| Budget import previews | `budget_import`; `state=preview/committed`, `version`, `created_by`; same budget migration | `/api/v1/budget/imports`, `/:id/commit` in `server/api/src/modules/budget/router.ts` | No DELETE route detected. Preview is temporary preparation but is not the literal draft state. Hook `server/api/src/modules/budget/files.ts`; explicitly decide preview eligibility rather than broadening draft deletion silently. |
| Asset registrations | `fixed_asset_record`; `status=draft/submitted/approved/active/fully_depreciated/returned/disposed`, `version`, `created_by`; schema `packages/db/source-migrations/fixed_assets/0001_fixed_asset_lifecycle.forward.sql` | `/api/v1/assets/records`, PATCH `/:id`, POST `/:id/actions` in `server/api/src/modules/fixed-assets/router.ts` | No document DELETE detected; DB guard prohibits deletion. Hook `server/api/src/modules/fixed-assets/source-repository.ts` and `purchase-registration.ts`; preserve acquisition source reservations, attachments and posted asset history. |
| Asset lifecycle event drafts | `fixed_asset_event`; `type=transfer/maintenance/verification/impairment/disposal/return/refund`, `state=draft/submitted/approved/rejected/posted`, `version`, `maker_id`; same fixed asset schema | `/api/v1/assets/events`, `/:id/actions` in `server/api/src/modules/fixed-assets/router.ts` | No document DELETE detected; event guard prohibits deletes including drafts. Hook `server/api/src/modules/fixed-assets/lifecycle.ts` and `refunds.ts`; preserve asset version, credit/refund links and posted effects. |
| Depreciation drafts | `fixed_asset_depreciation_run`; `state=draft/submitted/approved/rejected/posted/reversed`, `version`, `maker_id`; same fixed asset schema | `/api/v1/assets/depreciation`, `/:id/actions` in `server/api/src/modules/fixed-assets/router.ts` | No document DELETE detected; run guard prohibits deletes. Hook `server/api/src/modules/fixed-assets/depreciation.ts`; depreciation effect, lifecycle and journal links must remain intact. |

## Key Abstractions

- `server/api/src/modules/shared/operational-transaction.ts` is a reusable transaction/context pattern; use domain authority checks rather than bypassing guards with arbitrary SQL.
- `server/api/src/modules/banking/workflow-context.ts` binds bank documents to source contexts. Check payment-group and salary obligations before adding deletion semantics.
- `server/api/src/modules/procurement/accounting-projection.ts`, `server/api/src/modules/finance/subledger/purchase-bridge.ts`, `server/api/src/modules/sales/financial-source.ts`, `server/api/src/modules/sales/stock-source.ts` bridge source documents to downstream domains.
- Immutable evidence ledgers are separate from editable document state. Keep idempotency replay and audit lookup possible after a document disappears from active registers.

## Entry Points

- `server/api/src/app.ts` mounts `/api/v1/finance`, `/api/v1/banking`, `/api/v1/procurement`, `/api/v1/sales`, `/api/v1/inventory`, `/api/v1/inventory/stock`, `/api/v1/manufacturing`, `/api/v1/budget`, `/api/v1/assets`.
- `app/features/*/views/*workspace.tsx` and domain register/detail views are the UI entry points; concrete locations are listed in `.planning/codebase/STRUCTURE.md`.

## Error Handling

- `server/api/src/modules/finance/journals/source-repository.ts::deleteDraft` demonstrates permission failure, state conflict, 412 expected-version mismatch, and idempotency conflict.
- Keep domain error types and the standard API problem response. A hidden button does not replace server authorization.
- Additive soft deletion needs read/list/detail/export/dependency filtering, active-only uniqueness, child mutation guards and a durable audit event, not only a DELETE route.

## Cross-Cutting Concerns

**Authentication:** Cookie session and active company guard are wired in `server/api/src/app.ts`.
**Validation:** Reuse `packages/contracts/src` request schemas, including reason and expected version; do not create drifting frontend copies.
**Audit:** Follow each domain's immutable evidence tables; physical deletion is intentionally disallowed by many current SQL triggers.
**Scope:** Masters/configuration are not document drafts: bank accounts/policies/mapping profiles, chart hierarchy/nominals/currencies/taxes, suppliers/customers/products/units/warehouses, BOM templates, budget plans/models/policies, and asset categories/policies have separate lifecycle meaning.
**Preparation:** `fixed_asset_staged_document` in `packages/db/source-migrations/fixed_assets/0006_staged_documents.forward.sql` is upload preparation, not a business document. `server/api/src/modules/fixed-assets/staged-document-cleanup.ts` removes expired unclaimed objects, not persisted asset drafts.

---

*Architecture analysis: 2026-12-04. This is a source coverage map, not a claim of complete draft deletion implementation.*
