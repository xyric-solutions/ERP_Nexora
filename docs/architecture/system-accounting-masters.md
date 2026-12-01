# System accounting masters

Approved design, 30 November 2026.

PostgreSQL owns the versioned system chart catalogue. The approved screenshot
manifest supplies 14 categories, 78 sections and 234 distinct nominal definitions
(237 source occurrences). Company accounts retain their existing identities,
balances, lifecycle, currency and audit history. A permanent binding records the
relationship between a company account and a system definition. New companies
receive the full catalogue through the existing governed chart adoption workflow.

System catalogue publication belongs to the database migration principal; tenant
administrators cannot change another tenant's defaults. Authorized company master
edits and activation/deactivation continue through existing audited APIs. Catalogue
releases and company bindings cannot be deleted. New releases do not overwrite
company customizations or existing posting policies.

Implementation plan:

1. Add and seed system catalogue tables through an additive Finance migration;
   retain the approved source manifest and its source-row provenance.
2. Read defaults from PostgreSQL, create immutable tenant snapshots, adopt company
   accounts and attach permanent system bindings in the same transaction.
3. Map compatible existing records without changing account IDs, codes or posted
   references. Record ambiguous legacy records for explicit review.
4. Initialize new-tenant accounting during the existing operator registration
   transaction. Existing company setup continues through the authenticated API.
5. Expose the canonical account bindings to downstream modules and reuse existing
   AP/AR, payroll and inventory account validation and posting engines.
6. Verify fresh and upgraded PostgreSQL schemas, retry/concurrent provisioning,
   cross-company isolation, core deletion protection, and unchanged history.

The source FX gain accounts are expense-classified contra-expense accounts.
Eligibility permits revenue or expense for gain roles while preserving strict
asset/liability/revenue/expense requirements for other roles.

Deployment requires an authenticated, explicitly identified production target.
Production rollout and read-back must not be represented by local test results.

Implementation details:

- Finance migration 0045 persists the approved manifest, normalized definitions,
  role mappings, company bindings and immutable mapping review results. Exact,
  unambiguous legacy identities are linked without updating their account rows.
  Migration links identify Finance 45 and the database principal; they do not
  impersonate a user or fabricate a user approval event. Backfill respects the
  migration principal's existing RLS visibility.
- `POST /api/v1/finance/business_setup/system_chart_mapping` completes company
  mapping under live Super Admin authority, normal CSRF/session/origin checks and
  company access. With only `company_id`, it maps exact matches. Optional
  `mappings: [{node_key,account_id}]` plus a required reason resolve legacy codes
  without renumbering them. Types and mapped parents must agree. Existing permanent
  links cannot be replaced. Missing/conflicting definitions are returned for review.
- New default company setups use the complete database catalogue. Previously
  initialized companies keep their configuration. The old packaged revision-1
  small baseline is not reused for new companies. Explicitly published custom
  revisions remain available for existing-company setup and preservation.
- AP/AR uses the same company policy and canonical party identities as before.
  New product mappings default to Stock 230101, Revenue 410101 and Purchases
  510204 when unspecified. New payroll policies can inherit payable 120603;
  explicit mappings and existing products/policies/results are preserved.
- Seven Cash/Bank definitions remain reference records until the existing explicit
  bank/cash creation workflow supplies the facility and currency. No bank
  facilities, opening balances or financial postings are fabricated by setup.
- Existing company master edit/status APIs remain authoritative. Published system
  definitions change through a new migration-owned release. Account codes and
  types become protected once bound; labels, status and other permitted fields
  retain their audited company workflows.
- Operator tenant bootstrap provisions accounting in the same transaction as
  the first company and administrator. Public `/register` supports new and
  linked organisations, whose administrators configure their chart through
  the existing Finance setup flow. New users inherit their company's records
  through existing company access grants.

Rollout: apply the normal source migration chain using the trusted migration
connection, deploy the API and web application, then run
`scripts/audit-accounting-masters.ts` with the existing explicit database and
tenant/company/actor environment configuration. The read-only report now includes
catalogue totals and binding provenance alongside posted-line and balance hashes.
Review unmapped legacy identities through the authenticated mapping API before
enabling new module policies. Never overwrite existing AP/AR, payroll or stock
policies to force them onto new defaults. Keep the additive migration in place
when rolling back application code; it does not rewrite any historical ledger.

Verification completed on 30 November 2026:

- 68 integration tests passed on actual PostgreSQL 18.7. The suites cover fresh
  schemas, Finance 44 upgrades, exact and reviewed legacy aliases, immutable
  references, concurrent/idempotent provisioning, RLS, publication authority,
  transaction-bound setup authority, future catalogue revisions, real AP/AR and
  treasury posting, inventory, and Payroll accrual posting. Disposable databases
  were removed by the test fixtures after verification.
- 81 focused unit tests passed. Workspace type checking, the production Next.js
  build, generated API consistency, ESLint on all changed TypeScript files, and
  `git diff --check` passed. No UI components or styles were changed.
- Production access was rechecked: Railway returned `invalid_grant`/Unauthorized
  and no linked project. No production database inspection, migration, deployment
  or financial posting was performed. A production dashboard URL and restored
  Railway authentication remain required for rollout and read-back.

Exact test/build commands:

```powershell
npm.cmd run test:integration -- tests/integration/system-accounting-masters.test.ts tests/integration/postgres-migrations.test.ts tests/integration/business-nature-setup.test.ts tests/integration/inventory-products.test.ts tests/integration/hr-payroll-journal.test.ts
npm.cmd run test:unit -- tests/unit/business-setup-api.test.ts tests/unit/finance-chart-template-contracts.test.ts tests/unit/finance-chart-template-api.test.ts tests/unit/finance-generated-client.test.ts tests/unit/inventory-products.test.ts tests/unit/hr-payroll-workspace.test.ts tests/unit/hr-payroll-journal.test.ts
npm.cmd run typecheck
npm.cmd run api:check
npm.cmd run build
git diff --check
```

The pre-existing `.env.example` modification was left untouched. The older report
remains historical evidence and links to this implementation for current behavior.
