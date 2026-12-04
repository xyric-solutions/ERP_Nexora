# Coding Conventions

**Analysis Date:** 2026-12-04

## Naming Patterns

**Files:**
- Use feature-first kebab-case filenames, such as `app/features/banking/views/banking-statement-import-register.tsx` and `server/api/src/modules/banking/statements/source-repository.ts`.
- Keep contracts under their domain in `packages/contracts/src/`; use existing generators for `app/lib/api/generated.ts` and `openapi-v1.json`.
- Source migrations use a four-digit module version and `.forward.sql`, for example `packages/db/source-migrations/finance/0047_bank_statement_draft_deletion.forward.sql`.

**Functions:**
- Use camelCase and explicit verbs: `loadBankingSessionContext`, `verifyVersionPrecondition`, `deleteStatementImport` in the banking router and adapter.
- Keep repository operations on a domain repository rather than executing database queries in a React view.

**Variables:**
- Use camelCase internally; preserve snake_case public contract and database fields such as `expected_version`, `company_id`, and `audit_event_id`.
- Keep request identity (`idempotencyKey`) separate from record identity and optimistic version.

**Types:**
- Use PascalCase interfaces/types, such as `BankingActorContext` and `DeleteBankStatementImportRequest`.
- Infer public payload types from Zod schemas, as in `packages/contracts/src/banking/statement-imports.ts`.

## Code Style

**Formatting:**
- `./.prettierrc.json` specifies 120 columns, semicolons, double quotes, and trailing commas.
- Format changed files selectively; root `package.json` also offers repository-wide `format` and `format:check` commands.

**Linting:**
- `eslint.config.mjs` combines TypeScript, React, React Hooks, JSX accessibility, and Next core-web-vitals rules.
- Labels recognize shared `Input`, `AmountInput`, `Textarea`, `Checkbox`, `NativeSelect`, and related controls.
- `tmp/`, generated build outputs, coverage, and browser results are lint-ignored; ignoring temporary files is not production validation.
- `tsconfig.base.json` enforces strict typing, unchecked indexed access, exact optional properties, and no emit on error for server/package projects. The root web configuration has explicit overrides in `tsconfig.json`.

## Import Organization

**Order:**
1. Node built-ins where required, for example `node:crypto`.
2. External packages, React, Vitest, and workspace packages.
3. Local domain modules and helpers.

**Path Aliases:**
- `@/*` and `@prototype/*` resolve to `app/*` in `tsconfig.json` and `vitest.unit.config.ts`.
- NodeNext server/package imports generally use explicit `.js` suffixes even when the source is TypeScript.
- Use `import type` for type-only dependencies, following `server/api/src/modules/banking/statements/source-repository.ts`.

## Error Handling

**Patterns:**
- Parse requests at API boundaries with strict schemas. Do not trust hidden buttons or client calculations as authority.
- Domain errors carry status, code, and safe message; routers translate `BankingApiError` into `HttpError` in `server/api/src/modules/banking/statement-reconciliation-router.ts`.
- `server/api/src/http/errors.ts` emits `application/problem+json` with correlation ID and stable code, and hides unknown internal error details.
- Preserve retryable form state after API failure. `app/features/banking/views/banking-statement-import-register.tsx` retains the row/dialog and displays the error until a successful deletion.
- Translate expected integrity/concurrency database errors intentionally; the statement repository maps relevant SQLSTATE codes to a domain conflict.

## Logging

**Framework:** Pino through `packages/observability`, consumed by `server/api/src/http/errors.ts`.

**Patterns:**
- Attach correlation ID and request path to error logs; do not add secret values, raw session cookies, or uploaded user data to debugging output.
- Retain business audit events separately from operational logs. A successful draft removal returns `audit_event_id` in `packages/contracts/src/banking/statement-imports.ts`.

## Comments

**When to Comment:**
- Explain invariants, historical constraints, or isolation boundaries; avoid narrating straightforward JSX.
- Temporary verification exceptions must state their scope, as in `tmp/reconciliation-delete/isolated-migrations.mjs`.

**JSDoc/TSDoc:**
- No universal documentation-comment requirement is visible in the sampled repositories and tests. Preserve local style and document changed public behavior in existing runbooks.

## Function Design

**Size:** Keep feature business logic in the domain service/repository; UI handlers coordinate loading, confirmation, errors, and refresh.

**Parameters:**
- Mutations carry authenticated actor context, validated input, stable idempotency key, and correlation ID; see `SourceBankStatementImportRepository.delete`.
- Include `expected_version` in request payload and matching `If-Match` on versioned HTTP mutations.

**Return Values:**
- Parse domain outputs through shared contracts and return the new version, audit evidence identity, and replay status.
- Do not equate removal from a visible list with a hard database delete.

## Module Design

**Exports:**
- Use named exports and domain adapter methods. `app/features/banking/api/banking-client.ts` wraps the generated client for feature consumers.
- Keep generated API client/OpenAPI changes synchronized with schemas and generators in `packages/contracts/src/generate-client-c4.ts` and `packages/contracts/src/openapi-c4.ts`.

**Barrel Files:**
- `packages/contracts/src/index.ts` and workspace package entry points expose shared contracts. Avoid duplicate handwritten request types in individual views.

## Draft Deletion Conventions

- Preserve tenant/company and role scopes in every query. `bank_has_live_permission` is checked at mutation time, beyond permissions carried in the session.
- Set transaction-local tenant/user context and hold the existing security advisory lock, following the statement repository transaction helper.
- Lock the target row, verify version and lifecycle, then change metadata and append audit evidence inside the same transaction.
- Preserve idempotent replay with the original key after uncertain responses. Do not generate a fresh key for every retry.
- Domain dependency guards remain authoritative: linked reconciliations block statement-import removal, and Sales source/derived dependencies are enforced by `server/api/src/modules/sales/actions.ts`.
- Distinguish business document drafts from chart, policy, account, and other configuration drafts; domain transitions differ.
- Existing cancellation is domain-specific. Do not replace it with a generic status update without checking source reservations, linked records, payroll effects, and immutable evidence.
- Keep document codes stable and never reuse an archived document's historical identity.

## UI and Runtime Verification Conventions

- Use shared shadcn primitives in `app/components/ui` and semantic theme utilities; do not add a feature stylesheet for a delete dialog.
- Use a trash icon with an accessible, record-specific label, explicit confirmation, pending state, and error feedback. Existing HR patterns live in `app/features/hr/components/hr-confirm-delete-button.tsx`.
- Preserve default focus, Escape/cancel behavior, keyboard access, selection, and error/retry state.
- Follow `AGENTS.md`: run theme audit write/check, inspect light/dark and narrow widths, and record evidence in `docs/architecture/remaining-ui-migration.md`.
- A built source tree is distinct from the active pinned runtime. Inspect `tmp/latest-local-runtime/start.ps1` and corresponding metadata before release; do not overwrite a newer module overlay from another task.
- Keep temporary scripts, release artifacts, evidence, and migration snapshots inside `tmp/` in this repository.

---

*Convention analysis: 2026-12-04*
