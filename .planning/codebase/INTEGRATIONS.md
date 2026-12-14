# External Integrations

**Analysis Date:** 2026-12-04
**Focus:** Shared ERP document draft deletion boundaries; master records excluded.

## APIs and External Services

- Browser clients use the independent Express `/api/v1` service; Next.js must not duplicate these repositories or connect directly to infrastructure (`server/api/src/app.ts`, `AGENTS.md`).
- `server/api/src/server.ts` creates feature repositories and posting/storage dependencies; `server/api/src/app.ts` injects them into finance, banking, procurement, inventory, manufacturing, sales, HR, fixed assets, budget and fleet routers.
- Public contract changes flow through domain schemas in `packages/contracts/src/`, domain OpenAPI builders, `packages/contracts/src/openapi-c4.ts`, then `packages/contracts/src/generate-client-c4.ts`.
- Generated outputs are `openapi-v1.json` and `app/lib/api/generated.ts`; update both with `npm.cmd run api:generate` and validate with `npm.cmd run api:check`.
- `app/lib/api/generated.ts#NexoraApiClient` includes cookies and supplies mutation CSRF/idempotency headers; many versioned mutations also use `if-match`.
- `app/features/banking/api/banking-client.ts` and `app/features/hr/api/hr-client.ts` are existing domain adapters; document screens should keep current wrappers and state-refresh behavior.

## Data Storage

- PostgreSQL is the source of truth, accessed through `pg` pools and repository-owned transactions (`packages/db/package.json`, `server/api/src/server.ts`).
- Active source migrations live in `packages/db/source-migrations/`; `packages/db/src/source-migrations.ts` applies modules in dependency order and records each migration atomically.
- Tenant isolation includes transaction-local `nexora.tenant_id`, explicit tenant/company predicates, and row-level security; adding a registry or view must preserve all three.
- Redis supplies sessions/throttling and queues through `server/api/src/modules/auth/redis-session-store.ts`, other auth stores, and worker infrastructure. It is not a durable deletion ledger.
- S3-compatible storage is accessed via `packages/domain/src/storage/s3-object-storage.ts`; business documents may retain references to files, source documents and claimed uploads.
- `server/api/src/modules/fixed-assets/staged-document-cleanup.ts` only removes old unclaimed/unbound evidence. Its FK-aware policy must not be bypassed by a generic document/file delete.
- `packages/db/source-migrations/fixed_assets/0006_staged_documents.forward.sql` binds staged records to `procurement_document` and attachments to staged records through foreign keys.

## Authentication and Identity

- Web authentication is cookie/session based. `server/api/src/modules/banking/session-context.ts#loadBankingSessionContext` loads the cookie, authorizes CSRF mutations, enforces requested active company and tenant headers, reloads the actor and blocks impersonated mutations.
- `requireSelectedRecordCompany` in the same file hides ID-only record routes outside the selected company; family detail/delete routes must maintain this guard.
- `server/api/src/modules/security/company-authority.ts#companyAuthoritySql` checks active users, explicit unrevoked company access, latest effective role assignments, active role policies, permission definitions and tenant/company scope grants.
- Cached `actor.permissions` is only an initial check; repositories also query live company authority (including `bank_has_live_permission`) before changing records.
- `server/api/src/modules/shared/operational-transaction.ts#operationalTransaction` verifies tenant/permission, blocks impersonation, sets tenant/user transaction context, holds security/company advisory locks and rolls back conflicts.
- Ownership is family-specific: stock cancellation requires `maker_id`; commercial cancellation requires `maker_id`; journal deletion checks a dedicated permission without adding a maker restriction in that method. Do not invent one universal owner rule.
- Procurement cancellation authorization uses its `procurement.document.action` transaction authority; its current action method does not use the stock maker-only rule (`server/api/src/modules/procurement/source-repository.ts#action`).

## Idempotency, Audit and Concurrency

- `server/api/src/modules/shared/operational-transaction.ts#operationalAudit` appends to `platform_admin_audit_event` under a tenant audit advisory lock, chaining previous hashes and before/after digests inside the business transaction.
- `server/api/src/modules/hr/shared/audited-write.ts#auditedWrite` locks a caller-selected resource, validates the key, checks actor/path/fingerprint in `platform_admin_idempotency`, replays stored results, commits atomically and maps FK/integrity errors.
- That HR helper supplies transaction/idempotency mechanics; the operation callback still owns domain auditing, company authority, ownership and lifecycle validation.
- `server/api/src/modules/finance/journals/source-repository.ts#deleteDraft` fingerprints action/id/input, replays retained `manual_journal_event`, checks live permission/draft/version, records the delete event, cleans recurring occurrence linkage, then deletes the draft.
- `server/api/src/modules/inventory/stock-repository.ts#action` uses transactional replay, expected version, maker checks and audited cancellation. Use these domain methods rather than parallel hand-written lifecycle SQL.
- A shared deletion endpoint must perform permission/company checks for replay as well as fresh writes and bind key reuse to tenant, actor, operation, family, ID and request fingerprint.
- Locking/version checks must serialize deletion with submission, conversion, source selection and posting; a UI-only draft test is insufficient.

## Domain Constraints and Downstream Effects

- Sales: `packages/db/source-migrations/sales/0002_source_integrity.forward.sql` retains lines, validates source lineage, and prevents approved source correction/cancellation with live downstream documents, stock operations or unreversed accounting operations.
- Sales: `server/api/src/modules/sales/actions.ts` is an existing cancellation adapter, but allows cancellation beyond draft state. A delete-draft wrapper must assert draft state under the same transaction first.
- Procurement: `server/api/src/modules/procurement/source-repository.ts#action` drives workflow instances, audits and state/version changes; approval additionally reserves budget. A generic hide flag must not leave workflow/source availability inconsistent.
- Inventory: `server/api/src/modules/inventory/stock-repository.ts` queries noncancelled operations when preventing duplicate source/reversal drafts. A new hidden flag would not release those reservations unless every such query is updated.
- Manufacturing: `packages/db/source-migrations/manufacturing/0003_manufacturing_orders.forward.sql` rejects record DELETE, seals converted plans/approved orders, restricts lifecycle transitions and uses deferred evidence triggers; orders link to plans/BOMs/products and stock operations link to orders.
- Manufacturing: `server/api/src/modules/manufacturing/source-repository.ts#convertPlan` creates a draft order and marks its source plan converted. Hiding that order alone cannot safely restore source plan availability.
- Payroll: `packages/db/source-migrations/hr/0058_payroll_adjustment_consumption.forward.sql` seals consumed adjustments and requires their reviewed current payroll result/period evidence to agree at commit.
- HR: `packages/db/source-migrations/hr/0048_attendance_close_source_locking.forward.sql` and later payroll/settlement provenance migrations mean apparent draft documents require source-consumption checks, not only status checks.
- Fixed assets: `packages/db/source-migrations/fixed_assets/0001_fixed_asset_lifecycle.forward.sql` rejects asset DELETE and links asset events/depreciation to journals, accounting events and source lines; draft assets are not interchangeable with deleteable purchase drafts.
- Budget/fleet document coverage requires explicit classification in `server/api/src/modules/budget/source-repository.ts` and `server/api/src/modules/fleet/source-repository.ts`; master plans, vehicles, drivers, policies and draft-bearing transactions must not be conflated.
- Banking: `packages/db/source-migrations/finance/0046_bank_reconciliation_deletion.forward.sql` changes partial uniqueness/exclusion rules and protects deleted parents/adjustments; `0047_bank_statement_draft_deletion.forward.sql` similarly controls import checksum reuse and immutable retained rows.

## Shared Registry and Active-View Assessment

- **Conclusion:** A shared audit-retained registry can centralize deletion metadata, but registry insertion plus active list views is insufficient to implement safe cross-ERP deletion.
- Current repositories and SQL triggers read base tables directly. Filtering only register/detail views would leave hidden drafts eligible for source lookup, counts, duplicate checks, scheduled work or direct ID mutations.
- Foreign keys continue referencing hidden rows; unique/exclusion constraints continue reserving codes/checksums/source slots unless deliberately redesigned. A view does not change either property.
- Existing retained/audited cancellation adapters are the safer reuse point where available, with draft-only guards and normal active-list policy. Cancellation must remain explicit in the retained lifecycle/audit result.
- Families without cancellation need an additive family-specific migration and adapter covering protected state, dependencies, source release, immutable evidence, lists/detail/lookups, workers, exports and uniqueness semantics.
- A shared coordinator can dispatch a closed document-family allowlist to those adapters and return consistent deletion results; it must not accept arbitrary table names or include master records.
- If a registry is adopted, enforce unique tenant/company/family/ID identity, immutable actor/reason/time/version evidence, tenant RLS, a retained idempotent result and atomic domain transition plus audit insertion.
- Active views are a useful defense only after every active consumer uses them or equivalent predicates, while historical audit access remains separately authorized. No such complete registry/view coverage was found in this inspection.

## Monitoring, Deployment and Environment Boundaries

- API request logging/correlation flows through `server/api/src/http/request-context.ts` and `request-logging.ts`; deletion evidence should retain the correlation ID.
- `compose.yaml` separates migrations/API/web and pins PostgreSQL/Redis/MinIO services; root source edits require rebuilding the compiled API/image and applying source migrations before new routes are exercised.
- `scripts/run-local.mjs` starts compiled backend files; `scripts/start-local.ps1` builds shared packages and conditionally rebuilds backend images. Neither proves that an unrelated pinned release currently serves new source.
- `tmp/sales-approval-live/api-4000-runtime.json` and `web-3000-runtime.json` record a historical paired pinned release on ports 4000/3000. Verify current process/image/source build identity before attributing browser behavior to repository changes.
- Runtime configuration names are defined in `server/api/src/config.ts` and compose files. No `.env` files, credentials, live databases or running services were inspected or changed.
- No external incoming webhook or outbound callback was established as part of draft deletion. Downstream effects identified here are internal workflow, source-consumption, posting, storage and worker dependencies.

---

*Integration map based on source inspection; runtime deployment state and database migration state remain unverified.*
