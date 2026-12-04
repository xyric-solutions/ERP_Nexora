# Testing Patterns

**Analysis Date:** 2026-12-04

## Test Framework

**Runner:**
- Vitest 5.0.3 for TypeScript unit, contract, integration, security, and performance suites; versions are declared in `package.json`.
- Configurations are split into `vitest.unit.config.ts`, `vitest.contract.config.ts`, `vitest.integration.config.ts`, `vitest.security.config.ts`, and `vitest.performance.config.ts`.
- Playwright 1.63.0 for browser tests in `playwright.config.ts`; legacy `.test.mjs` suites use Node's test runner after `legacy:build`.

**Assertion Library:**
- Vitest `expect`, Playwright `expect`, and Axe accessibility checks through `@axe-core/playwright`.
- API boundary tests use Supertest against `createApp`, without requiring a live HTTP process.

**Run Commands:**
```powershell
npm.cmd run test:unit -- tests/unit/banking-statement-import-register.test.tsx
npm.cmd run test:contract
npm.cmd run test:integration
npm.cmd run test:security
npm.cmd run test:e2e -- tests/e2e/bank-reconciliation-delete.spec.ts
npm.cmd run typecheck
npm.cmd run build --workspace @nexora/api
npm.cmd run build:web
```

## Test File Organization

**Location:**
- Tests live in dedicated root directories, with feature-oriented names rather than being colocated with production code.
- Some fixtures live beside integration suites; reusable source-authority fixtures are in `tests/integration/source-security-fixture.ts`.

**Naming:**
- `tests/unit/**/*.test.ts` and `.test.tsx`.
- `tests/integration/**/*.test.ts`, `tests/contract/**/*.test.ts`, and `tests/security/**/*.test.ts`.
- `tests/e2e/**/*.spec.ts`, selected by `playwright.config.ts`.

**Structure:**
```text
tests/
  unit/banking-statement-import-register.test.tsx
  unit/banking-statement-reconciliation-api-router.test.ts
  integration/banking-statement-import-authority.test.ts
  integration/sales-persistence.test.ts
  contract/sales.test.ts
  security/disposable-source-database.ts
  e2e/bank-reconciliation-delete.spec.ts
```

## Test Structure

**Suite Organization:**
```typescript
describe("Bank Statement Import work page", () => {
  beforeEach(() => { /* configure mocks and mount container */ });
  afterEach(async () => { /* unmount and reset mocks */ });
  it("confirms draft deletion, retains failed rows and retries with the same key", async () => {
    // render, open confirmation, simulate error, retry, assert removal
  });
});
```

**Patterns:**
- React component tests opt into jsdom with `// @vitest-environment jsdom`; the default unit environment is Node.
- Component suites use `createRoot`, React `act`, DOM queries, and explicit teardown; see `tests/unit/banking-statement-import-register.test.tsx`.
- Async helpers settle pending effects inside `act`. `packages/testing/src/index.ts` also provides `eventually` for bounded asynchronous assertions.
- Test negative behavior and retained state, rather than only checking the final success label.

## Mocking

**Framework:** Vitest `vi.fn`, `vi.mock`, and `vi.hoisted`.

**Patterns:**
```typescript
const harness = vi.hoisted(() => ({
  client: { statementImports: vi.fn(), deleteStatementImport: vi.fn() },
}));
vi.mock("../../app/features/banking/api/banking-client.js", () => ({
  BankingApiClient: class { constructor() { return harness.client; } },
}));
```

**What to Mock:**
- Component API adapters, session providers, transport failures, and browser API routes when exercising UI behavior without touching user data.
- Router tests stub repository/service dependencies while retaining actual Express middleware, request parsing, origin/CSRF checks, and error formatting.
- Browser deletion tests intercept `**/api/v1/**`; `tests/e2e/bank-reconciliation-delete.spec.ts` asserts DELETE payload, version header, and stable retry key.

**What NOT to Mock:**
- Do not use mock repository tests as evidence of database authority, transactionality, or audit invariants.
- Repository integration tests run real source migrations and PostgreSQL triggers on a disposable database.
- Keep real contract parsing in contract tests and real component state transitions in UI tests.

## Fixtures and Factories

**Test Data:**
- Build synthetic actor/company/record identities, often with `randomUUID`, to prevent cross-test collisions.
- `tests/integration/source-security-fixture.ts` creates governed users, role permissions/scopes, company access, and company currency state.
- `tests/integration/sales-persistence.test.ts` combines subledger, inventory, manufacturing, and source-security fixtures for linked-document behavior.
- Browser fixtures build records through shared schemas, such as `bankReconciliationSummarySchema` in `tests/e2e/bank-reconciliation-delete.spec.ts`.

**Location:**
- Domain fixtures include `tests/integration/subledger-fixture.ts`, `hr-learning-fixture.ts`, `hr-performance-fixture.ts`, and `fixed-assets-fixture.ts`.
- `tests/security/disposable-source-database.ts` validates the generated database name, creates a fresh database, and exposes cleanup that drops only that database.

## Coverage

**Requirements:** No numeric coverage threshold or coverage script is enforced in the inspected root scripts/configuration. Behavior, contract, source-authority, security, and browser evidence provide complementary checks.

**View Coverage:** A project coverage command/provider configuration is not detected in `package.json` or the inspected Vitest configs; do not claim coverage percentages from test counts.

## Test Types

**Unit Tests:**
- `tests/unit/banking-statement-import-register.test.tsx` covers permission visibility, only-draft trash action, cancel without mutation, failed delete retention, same-key retry, and successful removal.
- `tests/unit/banking-statement-reconciliation-api-router.test.ts` covers authenticated/versioned mutations with Supertest, including missing CSRF, idempotency, and `If-Match` rejection.
- `tests/unit/manual-journal-actions.test.ts` characterizes uncertain-response retry, concurrent activation protection, and lifecycle progress without duplicate saves/posting.

**Integration Tests:**
- `tests/integration/banking-statement-import-authority.test.ts` creates an isolated database and tests live company authority, impersonation rejection, version conflicts, idempotent replay, retained source/audit rows, direct tamper rejection, and unchanged accounting counts.
- `tests/integration/sales-persistence.test.ts` tests cancellation/dependency guards across derived documents. `tests/integration/procurement-workflow.test.ts` exercises action authority, including cancellation.
- `tests/integration/manufacturing-workflow.test.ts`, `stock-transfer-entry.test.ts`, `fixed-assets.test.ts`, and HR domain suites cover their own persisted lifecycles; their presence alone does not prove all draft-delete paths exist.
- Integration configuration disables file parallelism and sets 30-second test/hook timeouts; expensive suites can specify longer local timeouts.

**E2E Tests:**
- `playwright.config.ts` defaults to Chromium at `http://127.0.0.1:3200`, retains failed traces, and supports `PLAYWRIGHT_BASE_URL` plus `PLAYWRIGHT_USE_EXISTING_WEB=true` for pinned previews.
- `tests/e2e/bank-reconciliation-delete.spec.ts` runs light/dark at 1440/768/390 pixels, checks no page errors or viewport overflow, retries a conflict, tests cancel, and captures screenshots.
- That reconciliation test explicitly permits only `in_progress`, excluding `draft`; the global draft rule requires changing this characterization alongside implementation.
- Axe checks a representative confirmation dialog; continue actual keyboard and responsive checks rather than relying on Axe alone.

## Common Patterns

**Async Testing:**
```typescript
await expect(repository.delete(actor, id, input, key, correlationId))
  .rejects.toMatchObject({ status: 409, code: "STATEMENT_NOT_DELETABLE" });
```

**Error Testing:**
- Assert stable domain code/status at repository and HTTP boundaries, and a useful user-facing error at the view boundary.
- Check repeated requests produce one audit effect; compare idempotency keys, versions, audit counts, and retained evidence.
- Assert direct SQL mutation of protected evidence fails with the expected SQLSTATE, as in the statement-import authority suite.

## ERP-Wide Draft Delete Verification Matrix

- For each document family, cover its actual persisted state/version fields, permission key, owner restriction, company scope, and source dependencies.
- Test a valid draft, non-draft denial, stale version, missing/revoked authority, impersonation, other tenant/company, retry replay, and concurrent transition/delete.
- Verify removal from normal list/detail/source selection and preservation of audit/source evidence according to the domain's archival or cancellation semantics.
- Assert deletion cannot create/post/reverse bank, journal, stock, payroll, or accounting effects. Verify released reservations only through the domain workflow.
- Include browser trash icon visibility, accessible label, confirmation/cancel, double-click blocking, error/retry, and refreshed list/selection state.
- No inspected suite supplies a complete cross-ERP draft-delete matrix; domain-specific coverage must be extended when that document receives deletion support.

## Source Migration and Runtime Evidence

- Root integration scripts configure the local source-test PostgreSQL and Redis services. Some suites skip without bootstrap environment values; skipped tests are not passing authority verification.
- `tmp/draft-document-delete/vitest.integration.config.mts` adds `tmp/reconciliation-delete/isolated-migrations.mjs`, which excludes the duplicate runtime `0003_password_recovery_email.forward.sql` filename only for isolated verification. Record this exception when reporting those test results; it is not a live migration repair.
- `tmp/draft-document-delete/with-runtime.ps1` loads protected runtime configuration without emitting it and delegates read-only snapshots/controlled migration to `migrate-live.mjs`.
- Inspect `tmp/latest-local-runtime/start.ps1` and its release metadata before selecting a browser base URL; source build success does not prove the running app uses that artifact.
- Use read-only live readiness/routes plus intercepted browser mutations. Exercise real deletions only against disposable, synthetic records in isolated tests.
- Required UI handoff checks from `AGENTS.md` include `git diff --check`, `npm.cmd run build:web`, theme audit write/check, and evidence recorded in `docs/architecture/remaining-ui-migration.md`.

---

*Testing analysis: 2026-12-04*
