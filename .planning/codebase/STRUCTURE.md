# Codebase Structure

**Analysis Date:** 2026-12-04

## Directory Layout

```text
prototype_ERP/
  AGENTS.md                     Repository ownership and safety rules
  app/                          Next.js App Router application
    shell/                      ERP navigation and workspace composition
    features/                   Feature-owned models, adapters, components, views
    components/ui/              Shared shadcn primitives
    shared/                     Shared types, semantic tokens and UI helpers
    lib/api/generated.ts        Generated API client
  server/api/src/               Independent Express API
    app.ts                      API mount points and middleware
    modules/                    Domain routers, services, repositories
  server/worker/                Async worker runtime
  packages/contracts/src/       Shared request/response schemas and OpenAPI
  packages/db/source-migrations/ Domain PostgreSQL migrations and safety triggers
  docs/architecture/            Architecture and migration tracking
  .planning/codebase/           Source architecture and coverage maps
  tmp/                          New local evidence/helpers only
```

## Directory Purposes

- `app/features` owns feature presentation and data adapters; add actions to the persisted register/detail already used by a feature.
- `server/api/src/modules` owns server-side lifecycle logic. Several domains keep service logic in `source-repository.ts`; preserve the local convention.
- `packages/db/source-migrations` owns append-only migration history. Add a forward migration for new deletion guards or columns; do not rewrite a historical guard in place.
- `packages/contracts/src` owns validation and public API schemas. `packages/contracts/src/generate-client-c4.ts` produces the web client in `app/lib/api/generated.ts`.
- `app/shared/ui` contains reusable presentation such as `work-table.tsx` and `company-record-detail.tsx`; domain-specific delete rules do not belong here.
- `app/components/ui` owns primitives such as dialog, button, input and checkbox. Reuse them for confirmation UI.

## Key File Locations

### Persistent registers and document surfaces

| Domain/resource | Register/workspace | Detail/form/action location | API implementation location |
| --- | --- | --- | --- |
| Finance manual journals | `app/features/finance/views/finance-journals-workspace.tsx` | Same workspace contains delete dialog; helper `app/features/finance/lib/manual-journal-actions.ts`; client `app/features/finance/api/finance-journals-client.ts` | `server/api/src/modules/finance/router.ts`, `server/api/src/modules/finance/journals/service.ts`, `server/api/src/modules/finance/journals/source-repository.ts` |
| Bank payments | `app/features/banking/views/banking-payments.tsx` | `app/features/banking/views/banking-payment-detail.tsx`, `banking-payment-entry.tsx`; shared actions `app/features/banking/components/bank-entry-actions.tsx` | `server/api/src/modules/banking/router.ts`, `server/api/src/modules/banking/payments/service.ts`, `server/api/src/modules/banking/payments/source-repository.ts` |
| Bank receipts | `app/features/banking/views/banking-receipts.tsx` | `app/features/banking/views/banking-receipt-detail.tsx`, `banking-receipt-entry.tsx` | `server/api/src/modules/banking/router.ts`, `server/api/src/modules/banking/receipts/service.ts`, `server/api/src/modules/banking/receipts/source-repository.ts` |
| Bank transfers | `app/features/banking/views/banking-transfers.tsx` | `app/features/banking/views/banking-transfer-detail.tsx`, `banking-transfer-entry.tsx` | `server/api/src/modules/banking/router.ts`, `server/api/src/modules/banking/transfers/service.ts`, `server/api/src/modules/banking/transfers/source-repository.ts` |
| Bank revaluations | `app/features/banking/views/banking-revaluation-workspace.tsx` | Same workspace; policy is separate `app/features/banking/views/banking-revaluation-policy.tsx` | `server/api/src/modules/banking/revaluations/router.ts`, `service.ts`, `source-repository.ts` |
| Statement imports | `app/features/banking/views/banking-statement-import-register.tsx` | `app/features/banking/views/banking-statement-import.tsx`; client `app/features/banking/api/banking-client.ts` | `server/api/src/modules/banking/statement-reconciliation-router.ts`, `server/api/src/modules/banking/statements/service.ts`, `server/api/src/modules/banking/statements/source-repository.ts` |
| Reconciliations and adjustments | `app/features/banking/views/banking-reconciliation-register.tsx` | `app/features/banking/views/banking-reconciliation-worksheet.tsx`, `banking-reconciliation-live.tsx` | `server/api/src/modules/banking/reconciliations/source-repository.ts`, `adjustment-repository.ts`, `adjustment-service.ts`; routes in `server/api/src/modules/banking/statement-reconciliation-router.ts` |
| Currency subledger operations | `app/features/finance/views/multi-currency-workspace.tsx` | Same workspace; do not confuse currency setup consoles with operations | `server/api/src/modules/finance/subledger/router.ts`, `source-repository.ts`, `purchase-bridge.ts` |
| Procurement request/RFQ/order/receipt/bill/payment/multi-payment | `app/features/purchasing/views/purchase-workspace.tsx` | `app/features/purchasing/components/purchase-document-form.tsx`, `purchase-document-actions.tsx`; model `app/features/purchasing/model` | `server/api/src/modules/procurement/router.ts`, `source-repository.ts`, `audit-writer.ts`, `accounting-projection.ts` |
| Persistent sales quotation/order/delivery/invoice/return/credit/recurring | `app/features/sales/views/persistent-sales-workspace.tsx`, `persistent-sales-list.tsx` | `app/features/sales/components/persistent-sales-record.tsx`, `persistent-sales-form.tsx`; model `app/features/sales/model/persistent-sales.ts` | `server/api/src/modules/sales/router.ts`, `source-repository.ts`, `records.ts`, `actions.ts`, `lifecycle.ts` |
| Inventory transfers and warehouse operations | `app/features/inventory/views/inventory-operations-workspace.tsx` | `app/features/inventory/components/stock-transfer-form.tsx`, `stock-transfer-documents.tsx` | `server/api/src/modules/inventory/router.ts`, `source-repository.ts`, `transfer-attachments.ts` |
| Operational stock movements | `app/features/inventory/views/stock-workspace.tsx` | `app/features/inventory/components/stock-movement-form.tsx` | `server/api/src/modules/inventory/stock-router.ts`, `stock-repository.ts`, `stock-preview.ts`, `stock-costing.ts` |
| Production plans and manufacturing orders | `app/features/manufacturing/views/manufacturing-live-workspace.tsx` | `app/features/manufacturing/components/production-plan-form.tsx`, `manufacturing-order-form.tsx` | `server/api/src/modules/manufacturing/router.ts`, `source-repository.ts` |
| Budget versions, forecasts, scenarios and import previews | `app/features/budget/views/budget-workspace.tsx` | `app/features/budget/components/budget-entry.tsx`, `budget-dialogs.tsx`, `budget-overviews.tsx` | `server/api/src/modules/budget/router.ts`, `service.ts`, `source-repository.ts`, `governance.ts`, `files.ts` |
| Asset registrations, lifecycle events, depreciation | `app/features/fixed-assets/views/fixed-assets-workspace.tsx` | `app/features/fixed-assets/components/asset-registration-form.tsx`, `asset-lifecycle-form.tsx`, `asset-transaction-reviews.tsx` | `server/api/src/modules/fixed-assets/router.ts`, `service.ts`, `source-repository.ts`, `lifecycle.ts`, `depreciation.ts`, `purchase-registration.ts` |

### Contracts and schema anchors

- Journal contract: `packages/contracts/src/finance/journals.ts`; OpenAPI `packages/contracts/src/finance/journals-openapi.ts`; schema `packages/db/source-migrations/finance/0031_manual_journals.forward.sql` and hardening `0032_manual_journal_staging_hardening.forward.sql`.
- Banking contracts: `packages/contracts/src/banking/index.ts`, `transfers-openapi.ts`, `statement-imports.ts`, `reconciliations.ts`, `revaluations.ts`, `revaluations-openapi.ts`.
- Banking schema: `packages/db/source-migrations/finance/0005_finance_posting_bank_payments.forward.sql`, `0008_finance_posting_bank_receipts.forward.sql`, `0026_bank_transfers_and_fx_policy.forward.sql`, `0028_bank_statement_reconciliation.forward.sql`, `0030_bank_fx_revaluation.forward.sql`.
- Existing soft-deletion guards: `packages/db/source-migrations/finance/0046_bank_reconciliation_deletion.forward.sql` and `0047_bank_statement_draft_deletion.forward.sql`.
- Procurement contracts/schema: `packages/contracts/src/procurement/index.ts`, `openapi.ts`; `packages/db/source-migrations/procurement/0001_purchase_workflow.forward.sql` through accounting bridge `0007_purchase_accounting_links.forward.sql`.
- Sales contracts/schema: `packages/contracts/src/sales/index.ts`, `openapi.ts`; `packages/db/source-migrations/sales/0001_commercial_documents.forward.sql`, `0002_source_integrity.forward.sql`, `0003_posting_references.forward.sql`.
- Inventory contracts/schema: `packages/contracts/src/inventory/index.ts`, `stock.ts`, `stock-openapi.ts`; `packages/db/source-migrations/inventory/0002_warehouses_transfers.forward.sql`, `0004_posted_stock_ledger.forward.sql`, `0009_transfer_attachments.forward.sql`.
- Manufacturing contracts/schema: `packages/contracts/src/manufacturing/index.ts`, `openapi.ts`; `packages/db/source-migrations/manufacturing/0002_production_plans.forward.sql`, `0003_manufacturing_orders.forward.sql`, `0004_simplified_planning_flow.forward.sql`.
- Budget contracts/schema: `packages/contracts/src/budget/index.ts`, `openapi.ts`; `packages/db/source-migrations/budget/0001_budget_management.forward.sql`, `0002_budget_integrity.forward.sql`, `0003_budget_authority.forward.sql`.
- Asset contracts/schema: `packages/contracts/src/fixed-assets/index.ts`; `packages/db/source-migrations/fixed_assets/0001_fixed_asset_lifecycle.forward.sql`, `0002_asset_attachments.forward.sql`, `0003_purchase_registration_and_policies.forward.sql`, `0006_staged_documents.forward.sql`.
- Permission migrations reside in `packages/db/source-migrations/security`; existing journal delete permission is in `0020_finance_journal_permissions.forward.sql`.

## Naming Conventions

- Domain file names are kebab-case, e.g. `source-repository.ts`; UI views are feature-owned, not moved into central shell routing files.
- Public API paths are not uniform: banking uses `statement_imports`, finance uses `recurring-journals`, fixed assets uses `/assets/records`. Preserve each existing contract.
- Version/owner names differ: journals use `row_version` and `maker_user_id`; procurement `row_version` and `created_by`; stock `version` and `maker_id`; reconciliation `row_version` and `prepared_by`. Do not assume one SQL shape across domains.
- DB names use snake_case; migrations are numbered forward SQL files. Use the next available domain version and check concurrent work before naming one.

## Where to Add New Code

**Draft-delete behavior:** Add schema, guard, scoped domain mutation, contract/OpenAPI, generated-client operation, register/detail UI and domain tests as one coherent domain change. Use the coverage matrix in `.planning/codebase/ARCHITECTURE.md` to distinguish implemented DELETE from cancellation.

**Confirmation UI:** Reuse `app/components/ui` primitives; keep domain eligibility and linked-document explanation in the owning feature. A common dialog can share presentation but must not invent common deletion permission or state rules.

**Persistent list filtering:** Update the owning repository's list, detail and report projections as well as any downstream source lookup. Soft-deleted records must remain available for audit/idempotency without reappearing in selectable draft lists.

**Tests:** Inspect existing tests under `tests/` and the owning domain before adding API integration coverage. Tests should cover company isolation, unauthorized actors, non-draft state, stale version, retries and linked records.

**Theme/docs:** UI changes require `node scripts/audit-ui-theme.mjs --write`, findings review, `node scripts/audit-ui-theme.mjs --check`, `git diff --check`, `npm.cmd run build:web`, and an update to `docs/architecture/remaining-ui-migration.md` per `AGENTS.md`.

## Special Directories

- `tmp/recovered-hr-work` is historical recovery material only; never execute or copy its installer scripts into live sources.
- `tmp` holds new local scripts and evidence; keep Nexora work within this repository.
- `node_modules/next/dist/docs` is the local authoritative Next.js guide and must be consulted before application code changes per `AGENTS.md`.
- `.planning/codebase` contains maps, not runtime code. The source map does not verify database migration deployment or UI behavior.

## Scope Boundaries and Gaps

- `app/features/finance/views/finance-hierarchy.tsx`, currency/tax consoles, `app/features/banking/views/banking-account-governance.tsx`, product/customer/supplier/warehouse masters, manufacturing BOMs, budget plan/model/policy setup and asset categories are configuration/master maintenance. Their editable state is not authorization to delete all ERP drafts.
- `app/features/sales/views/sales-workspace.tsx` and `app/features/manufacturing/views/manufacturing-workspace.tsx` coexist with persistent/live workspaces. Confirm shell dispatch before altering a view.
- `server/api/src/modules/fixed-assets/staged-document-cleanup.ts` handles unclaimed upload cleanup; it is not a business document deletion endpoint.
- Existing gaps are document deletion across banking payment/receipt/transfer/revaluation, standalone reconciliation adjustment, subledger operation, procurement, sales, transfer instruction, stock movement, production plan/order, budget version/import, asset registration/event/depreciation. Cancellation in some domains does not close this gap.
- HR and fleet document families require their own source mapping before any claim of ERP-wide coverage.

---

*Structure analysis: 2026-12-04.*
