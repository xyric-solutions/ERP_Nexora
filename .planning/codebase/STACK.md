# Technology Stack

**Analysis Date:** 2026-12-04
**Focus:** ERP document drafts; masters are excluded. Read-only source investigation; no database or runtime changes.

## Languages

- TypeScript 5.9.3 owns the web, independent API, worker, shared contracts and repositories (`package.json`).
- PostgreSQL SQL/PLpgSQL owns persistent schema, row-level security, lifecycle and evidence guards (`packages/db/source-migrations/`).
- JavaScript and PowerShell own development, generation and local deployment helpers (`scripts/run-local.mjs`, `scripts/start-local.ps1`).

## Runtime

- Node.js is constrained to >=24 and <25; npm is >=11 and <12, with `npm@11.13.0` declared (`package.json`).
- npm workspaces cover `server/*` and `packages/*`; `package-lock.json` supplies the dependency lock.
- API execution uses compiled `server/api/dist/server.js`; development uses `tsx watch src/server.ts` (`server/api/package.json`).
- Root web scripts execute Next.js; root `build` performs type checking and a web production build (`package.json`).

## Frameworks

- Next.js 16.4.6 and React/React DOM 19.3.0 own the root App Router application (`package.json`, `app/`).
- Express 5.2.1 owns `/api/v1` routes independently of Next.js (`server/api/package.json`, `server/api/src/app.ts`).
- Tailwind 4.3.3 and shared shadcn-style primitives own presentation (`app/components/ui`, `app/globals.css`, `AGENTS.md`).
- Zod 4.6.7 defines shared request/response schemas and server input validation (`packages/contracts/package.json`).
- Vitest 5.0.3, Supertest 7.2.2 and Playwright 1.63.0 support unit/integration/contract/security/browser verification (`package.json`).
- TypeScript project builds compile shared packages and backend; Next.js builds the web (`package.json`, `server/api/package.json`).

## Key Dependencies

- `pg` 8.16.3 provides SQL pools/transactions; Drizzle ORM 0.45.3 is also declared (`packages/db/package.json`).
- `ioredis` 5.8.2 and BullMQ 6.3.11 support transient sessions, throttles and asynchronous jobs (`server/api/package.json`).
- `@nexora/contracts` supplies the shared API schemas; `@nexora/db` supplies the database pool and source migrator (`server/api/src/server.ts`).
- `@nexora/domain/storage` supplies S3-compatible object storage (`server/api/src/server.ts`, `packages/domain/src/storage/s3-object-storage.ts`).
- Pino 10.4.0 supplies API logging (`server/api/package.json`, `server/api/src/http/request-logging.ts`).

## Configuration and Build

- `server/api/src/config.ts` defines runtime configuration; configuration values and secret files were not inspected.
- `server/api/src/server.ts` constructs PostgreSQL-backed feature repositories and injects them into `createApp`; `server/api/src/app.ts` mounts domain routers.
- `packages/contracts/src/generate-client-c4.ts` emits `openapi-v1.json` and `app/lib/api/generated.ts`; `npm.cmd run api:generate` updates both and `npm.cmd run api:check` detects drift.
- `packages/contracts/src/openapi-c4.ts` composes API documentation. A new document deletion contract must be added there and in its domain schema/openapi modules before regeneration.
- `app/lib/api/generated.ts` exports `NexoraApiClient`, uses credentialed fetch, and passes CSRF/idempotency/version headers for domain mutations.
- Domain wrappers include `app/features/banking/api/banking-client.ts` and `app/features/hr/api/hr-client.ts`; feature views should use the API boundary.

## PostgreSQL Source Migration Architecture

- `packages/db/src/source-migrations.ts` loads numbered SQL files, rejects duplicate versions/changed identities, requires immediate predecessors and uses an advisory lock per module.
- Each source migration is executed in a transaction and must record the expected identity in `nexora_schema_migration` before commit.
- Module order is platform -> security -> workflow -> master_data -> finance -> procurement -> inventory -> manufacturing -> sales -> hr -> fixed_assets -> budget -> fleet -> runtime.
- A common registry can be created early in platform, but an early platform migration cannot safely create views over later modules' not-yet-created document tables on a fresh database.
- Family-specific views/triggers therefore belong after their tables; a later runtime migration can bind cross-module structures only once all dependent modules exist.
- Use `packages/db/source-migrations/`, not the separate historical `packages/db/migrations/`, for the active source-schema evolution (`packages/db/package.json`).

## Existing Draft Removal and Cancellation Building Blocks

- `server/api/src/modules/finance/journals/source-repository.ts#deleteDraft` requires `finance.journal.delete_draft`, a draft state, current live company permission and expected version; it retains a deletion event and physically removes the journal.
- That journal method resets `recurring_journal_occurrence` to `draft_deleted` and clears `manual_journal_id` before deletion. A shared deletion shortcut must preserve this side effect.
- `server/api/src/modules/inventory/stock-repository.ts#action` already cancels draft/rejected movements with maker ownership, current permission, version checks, idempotency and audit evidence.
- `server/api/src/modules/sales/actions.ts#changeSalesState` already cancels commercial sources using maker/live permission/version checks; its general cancel branch is broader than draft-only deletion.
- `server/api/src/modules/procurement/source-repository.ts#action` already cancels draft/rejected/submitted purchase documents and records workflow/audit evidence; a draft-deletion adapter must explicitly narrow the accepted state.
- Banking deletion uses family-specific retained deletion columns and guarded indexes in `packages/db/source-migrations/finance/0046_bank_reconciliation_deletion.forward.sql` and `0047_bank_statement_draft_deletion.forward.sql`.
- HR master deletion in `packages/db/source-migrations/hr/0135_hr_master_permanent_delete.forward.sql` is outside the requested document scope; do not reuse a master allowlist as a document inventory.

## Platform Requirements and Local Deployment

- `compose.yaml` pins PostgreSQL 18.7 Alpine, Redis 8.4 Alpine, a digest-pinned MinIO image, and Mailpit; API and web have separate images/services.
- Compose runs `packages/db/dist/migrate-source-cli.js` through the migration service and disables API auto-migration; ordering must be preserved when deploying a new deletion migration.
- `scripts/run-local.mjs` resolves the repository root, uses existing compiled API/worker files and starts web development on port 3000; it does not rebuild the API.
- `scripts/start-local.ps1` fingerprints backend sources, builds shared packages, rebuilds/starts the API stack when changed, and supervises a web dev server (default port 3005).
- Historical manifests `tmp/sales-approval-live/api-4000-runtime.json` and `web-3000-runtime.json` point to a pinned `tmp/sales-approval-live/release/source` snapshot. Editing root source alone does not prove that a pinned deployment changed.
- Those manifests are evidence of prior release topology, not verification of the currently running processes. Runtime inspection/redeployment was intentionally outside this mapping task.

---

*Source inspection only; no services, migrations, tests or production mutations were executed.*
