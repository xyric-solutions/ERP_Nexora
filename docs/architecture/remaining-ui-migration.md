# Remaining UI migration checklist

## 2026-12-15 - Recurring Invoices in Sales

- Renamed the Sales menu and register to Recurring Invoices. Existing
  `recurring-bills` links and template codes still resolve.
- Added on-demand billing and one-click generation from an active customer
  template. Stock items create linked invoice and delivery drafts through a
  confirmed sales order. Service templates create an invoice draft.
- Retained commercial approval, Stock and Finance posting, and the existing
  template review workflow. No feature stylesheet was added or retired.
- Browser evidence for light and dark mode at 1440, 768 and 390 pixels is under
  `tmp/recurring-invoices-evidence/`. The focused Chromium accessibility checks
  passed at each width. The theme audit found no new exceptions.

## 2026-12-14 - Readable bank account labels and select overflow

- Standardized account labels in Statement Import, bank transfer entry and FX
  transfer lines: name, currency and the masked account number when available.
  Missing masked numbers no longer expose generated references such as
  `bank-<UUID>`. The live statement subtitle follows the same rule.
- Shared `NativeSelect` single-value controls keep long selected text on one
  line with clipping/ellipsis; popup option text can wrap and the picker arrow
  cannot shrink. Multiple-selection/listbox controls retain their layout.
- Preserved account IDs, stored references, option values, form events,
  permissions and posting behavior. This is a presentation change only.
- Verification: 35 focused unit tests, scoped ESLint, UI theme audit and
  Impeccable detector passed. Browser/build evidence is recorded below after
  verification completes.

## 2026-12-11 - Asset Return and Vendor Refund entry

- Asset Return (`asset-vendor-return-form.tsx`) now mirrors Purchase Return: vendor, bill, one or more assets, dates,
  totals. Opened from a Purchase Bill, the vendor and bill are fixed and only that bill's assets are offered.
- Vendor Refund (`vendor-refund-form.tsx`) now mirrors Payment: vendor, posted bank receipt, refund amount first, then
  posted returns with open balances.
- Preserved: the lifecycle API, permissions, approval and posting rules. Each asset is still its own draft, saved with
  its own idempotency key; a retry after a partial failure resends only the lines not yet stored.
- `AlignedField`/`AlignedRow` moved to `app/shared/ui/aligned-field.tsx`; `PurchaseFormField` re-exports it.
- Remaining: in `tests/e2e/fixed-assets.spec.ts` the last two tests (product search totals, asset registration on a
  bill) still expect older Purchase form fields and fail independently of this change.

## 2026-12-04 - Deployed statement draft deletion repair

- Actual delete requests repeatedly returned HTTP 404: the deployed router
  lacked the statement-delete endpoint exposed by the register. The configured
  local database was on Finance 46, before the existing deletion migration.
- Applied Finance 47 through `migrateSourceModule`, targeting only the verified
  local runtime. Before/after digests confirm statement imports, lines, history
  and accounting records were unchanged. Evidence:
  `tmp/bank-statement-repair-2/migration-evidence.json`.
- Packaged the existing statement deletion implementation and compatible banking
  dependencies over the active API snapshot. Activated it on port 4000 with
  readiness and rollback checks. The runtime smoke test verifies DELETE and
  mapping PATCH reject anonymous requests with 401 rather than returning 404.
  Company scope, update permission, row versions, CSRF, idempotency,
  draft-only/unlinked restrictions and retained file/audit evidence remain.
  No existing statement was deleted automatically.
- The reported draft still has its original `dd/MM/yyyy` mapping and two stored
  errors for `04-12-26`; its event history contains only the upload. Its included
  error rows now offer **Fix mapping**, opening the editor instead of submitting
  an unchanged error row through **Apply**. Exclusion resolution retains Apply.
- Passed 51 focused unit tests, API compilation, scoped lint and formatting.
  All three repository integration tests passed in a new isolated database,
  including deletion, replay, authorization, direct-SQL guards, reload/remap and
  unchanged accounting. The standard integration command first failed on the
  existing duplicate `runtime 0003` migration. The existing isolated-test shim
  excludes only `0003_password_recovery_email.forward.sql`, retaining the
  established runtime 0003 and every Finance migration. Setup timeout increased
  from 60 to 180 seconds for full schema setup under concurrent builds;
  assertions are unchanged. Reproduction:

  ```powershell
  npm.cmd run test:unit -- tests/unit/banking-statement-import.test.tsx tests/unit/banking-statement-import-register.test.tsx tests/unit/banking-statement-import-service.test.ts tests/unit/banking-statement-reconciliation-api-router.test.ts
  npm.cmd run build --workspace @nexora/api
  $env:TEST_SOURCE_BOOTSTRAP_DATABASE_URL='postgresql://nexora@127.0.0.1:55433/nexora_source_test'
  node node_modules/vitest/vitest.mjs run --config tmp/bank-statement-repair-2/vitest.integration.config.mts tests/integration/banking-statement-import-authority.test.ts
  node tmp/bank-statement-repair-2/verify-runtime.mjs 4000
  ```

- Safe resume: refresh and delete an unwanted **Draft** from the register's
  trash action and confirmation. To retain and correct this draft, open it,
  choose **Fix mapping**, select **dd-MM-yyyy / dd-MM-yy (2000–2099)**, save
  the mapping and validate. Finalized or reconciliation-linked imports remain
  protected. Existing unrelated source changes were preserved.

- The production web build passed, including its full TypeScript check; build
  ID `uxYFFY1nz61_eHnpcYAyP`. The first build saw an unrelated HR offer type
  error during concurrent work; it was already corrected in the workspace
  before the successful rebuild. Scoped ESLint, Prettier, theme write/check and
  `git diff --check` passed. No stylesheet was added or retired.
  Activated this build on local ports 3000/3200; both login endpoints return
  200. The active API on 4000 again passes readiness and deployed-route checks.
- All 12 browser cases passed in light/dark at 1440/768/390px: six register
  deletion checks and six date-correction checks exercising **Fix mapping**,
  saving the correct date format and reload persistence. Browser API responses
  are intercepted; actual repository behavior is covered separately by the
  isolated database tests and the deployed-route smoke check. Axe reported no
  tested form/dialog violations; no page errors or page overflow occurred.
  Visually reviewed desktop light and phone dark deletion evidence under
  `tmp/bank-statement-repair-2/delete-browser/`; date-correction evidence is
  under `tmp/bank-statement-repair-2/date-browser/`, with desktop light also
  visually reviewed. Commands:

  ```powershell
  $env:NEXT_DIST_DIR='tmp/bank-statement-repair-2/build'
  npm.cmd run build:web
  $env:PLAYWRIGHT_BASE_URL='http://127.0.0.1:3000'
  $env:PLAYWRIGHT_USE_EXISTING_WEB='true'
  node node_modules/@playwright/test/cli.js test tests/e2e/bank-statement-draft-delete.spec.ts --workers=1 --max-failures=1 --output tmp/bank-statement-repair-2/delete-browser
  $env:PLAYWRIGHT_BASE_URL='http://127.0.0.1:3279'
  node node_modules/@playwright/test/cli.js test tests/e2e/bank-statement-date-correction.spec.ts --workers=1 --max-failures=1 --output tmp/bank-statement-repair-2/date-browser
  ```

## 2026-12-04 - Bank Revaluation currency visibility and Apply retry

- The form and register retain all active company currencies instead of filtering
  out the base currency. In the form, the base option is explicitly labelled
  `Base currency (not revalued)` and disabled, with an explanation below the
  basis. Foreign-currency revaluation and the server's base-currency rejection
  remain unchanged.
- Apply now submits the authenticated preview when a foreign currency/date is
  selected, including when the separate policy directory is missing or
  unavailable. Server policy/rate errors appear beside the basis and allow
  retry. A successful authoritative preview verifies the active policy for
  draft saving. Failed previews cannot enable saving a new draft. Policy
  changes still clear preview evidence; posting, approval, tenant/company
  authorization, CSRF, idempotency and audit requirements remain unchanged.
- Reused the existing shared controls, font tokens and semantic light/dark
  colours. No CSS, dependencies, API contracts or database migrations changed.
  Theme write/check report zero direct feature-view font/colour exceptions;
  existing shared artwork exceptions remain unchanged.
- All 19 workspace unit tests passed; the other seven
  focused calculation/routing/shell tests passed in the initial combined run.
  That run exposed a test setup omission (no currency selected in the policy
  conflict case), corrected before the successful workspace rerun. Scoped
  ESLint, test Prettier, theme write/check and `git diff --check` passed.
  The first normal build compiled successfully but its type check caught an
  unrelated HR Offer Management withdraw payload missing required fields. That
  source was subsequently corrected by concurrent workspace work. The normal
  production build then passed without suppressing type errors (build ID
  `E7imQ6uEEQLRWfqQU6Xlg`, isolated output below).
- All six Chromium fixture cases passed on the isolated production runtime at
  port 3280: light/dark at 1440/768/390px, three currency options including a
  disabled base option, missing-policy error beside Apply, policy setup,
  transient preview error/retry, successful preview and draft-only saving.
  They also assert zero page errors, page overflow and Axe violations, plus
  keyboard table scrolling. Visually reviewed desktop light preview and phone
  dark setup screenshots under `tmp/bank-revaluation-apply-fix/evidence/`.
- Concurrent work activated `tmp/bank-statement-repair-2/runtime` on local
  ports 3000/3200 (build `uxYFFY1nz61_eHnpcYAyP`); its compiled bundle includes
  this fix. All six browser cases also passed on port 3000, for 12 successful
  browser checks in total; that newer runtime was preserved. No API service was changed for this
  task. Browser requests are fixtures, not live database operations.
- Reproduction:

  ```powershell
  npm.cmd run test:unit -- tests/unit/banking-revaluation-workspace.test.tsx tests/unit/banking-revaluation-shell.test.tsx tests/unit/bank-revaluation-live-routing.test.ts tests/unit/bank-revaluation-calculation.test.ts
  $env:NEXT_DIST_DIR='tmp/bank-revaluation-apply-fix/build'
  npm.cmd run build:web
  $env:PLAYWRIGHT_BASE_URL='http://127.0.0.1:3000'
  $env:PLAYWRIGHT_USE_EXISTING_WEB='true'
  node node_modules/@playwright/test/cli.js test tests/e2e/bank-revaluation-layout.spec.ts --workers=1 --max-failures=1 --output tmp/bank-revaluation-apply-fix/live-web-evidence
  node node_modules/eslint/bin/eslint.js app/features/banking/views/banking-revaluation-workspace.tsx tests/unit/banking-revaluation-workspace.test.tsx tests/e2e/bank-revaluation-layout.spec.ts
  node node_modules/prettier/bin/prettier.cjs --check tests/unit/banking-revaluation-workspace.test.tsx tests/e2e/bank-revaluation-layout.spec.ts
  node scripts/audit-ui-theme.mjs --write
  node scripts/audit-ui-theme.mjs --check
  git diff --check
  ```
- Safe resume: use a foreign currency and Apply. If setup is required, select
  the company's intended gain/loss accounts and enter an audit reason before
  **Save and activate policy**, then retry Apply. No real gain/loss mappings,
  currency rates, bank records or financial postings were created for this fix.

## 2026-12-04 - Statement import date correction and Account guidance

- Confirmed the reported `bank-statement-template (1).csv` contains `04-12-26`.
  Its selected `dd/MM/yyyy` mapping cannot parse that value. The older downloaded
  template contains `4122026`; dates without separators must be corrected in the
  file and remain invalid rather than being inferred.
- Updated `banking-statement-import.tsx` with an editable mapping date format,
  original invalid date values, and Account examples. Account remains optional
  descriptive evidence, with no nominal code, account lookup or ledger posting.
- Updated the statement service to accept ISO calendar dates in CSV regardless
  of the regional format and generate ISO CSV template dates. The explicit
  day-first hyphen mapping also accepts `dd-MM-yy`, visibly labelled with the
  fixed 2000–2099 range. Other regional mappings retain their selected order;
  invalid calendar dates, CSV serial numbers and undelimited dates stay invalid.
  No contract, schema, dependency or database migration was needed.
- Preserved permissions, immutable originals, version checks, CSRF/idempotency,
  exclusion/duplicate handling, server validation and reconciliation-only
  finalization. No CSS was added or retired; shared controls and semantic tokens
  remain in use. The source theme audit reports zero direct feature-view font
  and colour exceptions; shared brand artwork exceptions remain unchanged.
- Passed 71 focused unit tests (parser, mapping, service, contracts, import UI
  and API router), `npm.cmd run typecheck`, API compilation, scoped ESLint, production web build,
  theme write/check and `git diff --check`. Reproduction:

  ```powershell
  npm.cmd run test:unit -- tests/unit/banking-statement-import-service.test.ts tests/unit/banking-statement-parser.test.ts tests/unit/banking-statement-import.test.tsx tests/unit/banking-statement-mapping.test.ts tests/unit/banking-statement-contracts.test.ts tests/unit/banking-statement-reconciliation-api-router.test.ts
  npm.cmd run build --workspace @nexora/api
  npm.cmd run typecheck
  $env:NEXT_DIST_DIR='tmp/bank-statement-date-fix/build'
  npm.cmd run build:web
  node scripts/audit-ui-theme.mjs --write
  node scripts/audit-ui-theme.mjs --check
  git diff --check
  ```

- All 12 mocked browser checks passed: date correction and upload/attachment
  retry at 1440/768/390px in light/dark, with no page errors or page overflow.
  Axe reported zero violations in the tested desktop forms. Visually reviewed
  desktop light and phone dark evidence under
  `tmp/bank-statement-date-fix/evidence/`. The correction checks exercise the
  real normalizer behind intercepted API responses; they are not a live
  database import. The original downloaded two-row CSV independently passes
  the packaged API parser with zero errors using the corrected mapping.
  Both packaged templates pass all four date formats. Reproduction:

  ```powershell
  $env:PLAYWRIGHT_BASE_URL='http://127.0.0.1:3278'
  $env:PLAYWRIGHT_USE_EXISTING_WEB='true'
  node node_modules/@playwright/test/cli.js test tests/e2e/bank-statement-date-correction.spec.ts tests/e2e/bank-statement-upload-form.spec.ts --workers=1 --max-failures=1 --output tmp/bank-statement-date-fix/evidence
  node tmp/bank-statement-date-fix/verify.mjs
  ```

- Activated the verified web build (`c6jvgFaB4YSNIRX-798iq`) on local ports
  3000/3200 and the API on 4000. The API candidate preserved the previous
  runtime and overlaid only the statement service; all 20 readiness checks
  passed. No migrations, bank record writes or financial posting were performed.
- Safe resume: refresh the existing draft, select **Edit mapping**, choose
  **dd-MM-yyyy / dd-MM-yy (2000–2099)**, **Save mapping**, then **Validate
  Statement**. Replace template examples with actual statement rows before
  importing real transactions. Existing unrelated working-tree edits remain.

## 2026-12-04 - Bank Revaluation setup and reference layout

- Refined `banking-revaluation-workspace.tsx` with a compact page header,
  revaluation basis, rate revision/effective date, reference/narration/approver,
  aligned account balances, totals, gain/loss summary and draft action footer.
  Added **Save and New** and **Save and Close** while retaining **Save draft**.
  Changed currency/date inputs invalidate old evidence, including existing drafts;
  failures retain entered values and do not navigate or clear the preview.
- Added `banking-revaluation-policy.tsx` and two additive banking client methods
  around the existing generated policy APIs. Missing/inactive policies expose
  searchable, company-scoped gain/loss account selection and an audit reason.
  Active policies remain collapsed. Read/manage/nominal permissions, read-only
  impersonation, distinct accounts, row versions, CSRF and idempotency are retained;
  errors show correlation references and version conflicts require a reload.
- Preserved server-authoritative company/base currency, effective-dated rate,
  all eligible account lines, calculation, draft/approval/posting/reversal and
  audit behavior. Rates are not edited or inferred, and rows are not deleted in
  the browser. No financial records, rates, migrations or account mappings were
  created in a live database. Actual gain/loss account selection remains pending.
- Reused shared controls, typography and semantic light/dark colours; no CSS was
  added or retired. The regenerated source audit has zero direct feature-view
  font/colour exceptions. Existing shared brand/logo SVG exceptions remain.
- Passed 20 focused unit tests with:

  ```powershell
  npm.cmd run test:unit -- tests/unit/banking-revaluation-workspace.test.tsx tests/unit/banking-revaluation-shell.test.tsx tests/unit/bank-revaluation-live-routing.test.ts tests/unit/bank-revaluation-calculation.test.ts
  ```

- The final production web build passed using the existing `NEXT_DIST_DIR`
  override to avoid another active root build. Build ID: `KHu_zZBL5GglCLviK47ln`.
  Scoped ESLint, new/changed test/component Prettier, theme write/check and
  `git diff --check` passed. The first root build attempt was blocked by an
  existing build lock; no other process was stopped or its output removed.
- All six mocked browser cases passed in light/dark at 1440/768/390 with zero
  page errors, zero page overflow and zero Axe violations on the form. Assertions
  cover policy setup, CSRF/idempotency, authoritative preview, draft-only writes,
  Save and New reset, keyboard horizontal scrolling, and a phone footer that
  does not overlap the form. Initial browser checks found the non-focusable
  table scroll area; it now reuses `WorkTable keyboardScroll` with tools disabled
  to preserve all preview rows. The phone footer scrolls normally; larger
  screens retain the existing sticky actions.
- Visually reviewed desktop light/dark, tablet and phone evidence under
  `tmp/bank-revaluation-refresh/evidence/`. Review-only production build server:
  `http://127.0.0.1:3244/#/banking/revaluation/new`; existing application services
  were not replaced. Browser fixtures are test-only and create no database facts.
  Reproduction commands (in addition to the unit command above):

  ```powershell
  $env:NEXT_DIST_DIR='tmp/bank-revaluation-refresh/next'
  npm.cmd run build:web
  $env:PLAYWRIGHT_BASE_URL='http://127.0.0.1:3244'
  $env:PLAYWRIGHT_USE_EXISTING_WEB='true'
  node node_modules/@playwright/test/cli.js test tests/e2e/bank-revaluation-layout.spec.ts --workers=1 --max-failures=1
  node node_modules/eslint/bin/eslint.js app/features/banking/api/banking-client.ts app/features/banking/views/banking-revaluation-workspace.tsx app/features/banking/views/banking-revaluation-policy.tsx tests/unit/banking-revaluation-workspace.test.tsx tests/e2e/bank-revaluation-layout.spec.ts
  node node_modules/prettier/bin/prettier.cjs --check app/features/banking/views/banking-revaluation-policy.tsx tests/unit/banking-revaluation-workspace.test.tsx tests/e2e/bank-revaluation-layout.spec.ts
  node scripts/audit-ui-theme.mjs --write
  node scripts/audit-ui-theme.mjs --check
  git diff --check
  ```
- Safe resume: activate the policy with user-selected company gain/loss accounts
  through the page, then Apply and save a draft. Independently authorize any real
  approval/posting. Other banking changes already in the working tree were retained.

## 2026-12-03 - Atomic transfer approval and posting

- Added **Approve & Post** to transfer entry/detail when the session has both
  permissions and posting authority. The optional versioned decision field
  `post_on_approval` combines approval and the existing posting operation inside
  one database transaction. It creates a real journal before showing success;
  insufficient funds, closed periods or permission failures roll back the decision.
  Approval-only clients and delegated makers retain separate authorized posting.
- Reused the same posting implementation for the combined and standalone actions.
  Company scoping, assigned approval, maker separation, governed administrator
  override evidence, CSRF, row versions, idempotency, charges, FX and reversal
  remain enforced. An independent approver with both permissions can also post
  the explicit combined action, as requested by the user. Ledger/bank locks precede
  the tenant audit-chain lock in both paths; approval and posting retain separate
  ordered audit events. Retries return the existing response without moving funds twice.
- The entry form retains posting errors and offers **Open submitted transfer**
  for authoritative review, preventing another draft save after submission.
  Existing approved records retain the register/detail **Post Transfer** actions.
  Shared controls and semantic tokens are reused; no stylesheet was added/retired.
- Activated the verified release at API 4000/web 3000 from
  `tmp/bank-approve-post/release/source`, build `gSPzTPu1mYLzxdGOZ4K6Q`.
  Preserved the concurrently deployed purchase request and sales fixes, including
  the existing sales migration file; no migration or historical posting ran during
  this rollout. The verified sales release remains available for rollback and the
  local restart wrapper selects this release. Live login, all 20 readiness checks,
  unauthorized transfer rejection and the served Approve & Post asset hash passed.
  A read-only check confirmed both reported older transfers still need explicit Post.
- Passed 73 focused unit tests, 11 isolated PostgreSQL transfer tests against the
  final candidate, and 12 mocked browser cases on that exact build. Coverage includes
  atomic approve/post, both native balances, charges, insufficient-funds and missing
  permission rollback, audit order, replay, mixed combined/standalone concurrent
  withdrawals, reversal, delegated approval, entry failures and legacy Post actions.
  Browser cases cover light/dark at 1440/768/390, zero page errors/overflow and zero
  Axe violations on Account Balances. Desktop approval and mobile balance evidence
  was visually reviewed under `tmp/bank-approve-post/evidence/`. Exact main checks:

  ```powershell
  npm.cmd run build
  npm.cmd run build --prefix tmp/bank-approve-post/release/source
  npm.cmd run test:unit -- tests/unit/banking-contracts.test.ts tests/unit/banking-transfers-list.test.tsx tests/unit/banking-transfer-detail.test.tsx tests/unit/bank-transfer-routing.test.ts tests/unit/banking-transfer-entry.test.tsx tests/unit/finance-posting.test.ts
  npm.cmd run test:integration --prefix tmp/bank-approve-post/release/source -- tests/integration/banking-transfers.test.ts
  $env:PLAYWRIGHT_BASE_URL='http://127.0.0.1:3233'
  $env:PLAYWRIGHT_USE_EXISTING_WEB='true'
  node node_modules/@playwright/test/cli.js test tests/e2e/bank-transfer-approval.spec.ts tests/e2e/bank-transfer-balances.spec.ts --workers=1 --max-failures=1
  npm.cmd run api:check
  node scripts/audit-ui-theme.mjs --write
  node scripts/audit-ui-theme.mjs --check
  git diff --check
  ```

- Scoped ESLint and Prettier checks passed. Existing unrelated formatting in the
  entry/OpenAPI files was retained. A candidate rebuild emitted the same seven
  generated CSS optimizer warnings documented below; rendered checks passed.
  The root integration command was also rerun and still fails during setup on
  duplicate Runtime migration version 3. The final candidate retains compatible
  deployed migration history and all 11 banking tests pass there. Earlier parallel
  cold-build runs exceeded the 60-second fixture setup; completed final runs passed.

## 2026-12-03 - Bank transfer posting and balance visibility

- Added an explicit authorized Post Transfer action to the transfer register,
  an awaiting-posting status, a prominent posting explanation/action in transfer
  details, and posted-only guidance on Account Balances. Posting uses the existing
  versioned API, CSRF protection, row version, idempotency, independent-poster
  checks, transactional journals and audit. Failed requests retain the approved
  state and reuse their posting key. Existing creation, approval, FX conversion,
  reversal, pagination, account navigation and balance refresh remain intact.
  Shared Button/Alert/Badge controls and semantic theme/font tokens are reused;
  no stylesheet was introduced or retired.
- Verified the reported live records read-only: BT-2026-000001 is approved for
  USD 1,000 plus a USD 10 charge, receiving PKR 275,000 at Meezan Bank;
  BT-2026-000002 is approved for USD 1,000, receiving PKR 276,000 at Cash on hand.
  Both have no journal and require the authorized user's explicit posting action.
  No historical transfer was automatically posted or balance manually rewritten.
- The active local ERP had been serving the password-recovery release, so source
  builds alone were not activating the funds checks. Prepared a targeted release
  from that baseline with only banking UI/posting changes, preserving its schema,
  contracts and protected configuration. Activated API 4000/web 3000 from
  `tmp/bank-balance-posting/release/source`, build `gBv41POgtPBEa-mKVlruR`;
  updated the local restart wrapper and retained the verified previous release.
  No migration was run. Live login, all 20 API readiness checks, unauthenticated
  transfer rejection and the exact served posting-JavaScript hash passed.
- Passed 45 focused unit tests, eight PostgreSQL transfer tests against the
  targeted release, and six browser tests against that exact build. Database
  coverage includes approval without balance impact, both account balances after
  posting, native-currency FX credits, charges, replay, reversal, rollback and
  concurrent withdrawals. Browser APIs are mocked: both themes at 1440/768/390,
  no page overflow and zero Axe violations on Account Balances. Desktop and
  mobile evidence was visually reviewed under `tmp/bank-balance-posting/evidence/`.
  Source and candidate production builds, scoped ESLint/Prettier, theme audit and
  diff check passed. Candidate CSS optimization emitted seven malformed
  utility warnings during one rebuild; the final rendered banking views passed
  the browser checks. Exact primary commands:

  ```powershell
  npm.cmd run test:unit -- tests/unit/banking-transfers-list.test.tsx tests/unit/banking-transfer-detail.test.tsx tests/unit/bank-transfer-routing.test.ts tests/unit/banking-transfer-entry.test.tsx tests/unit/finance-posting.test.ts
  npm.cmd run test:integration --prefix tmp/bank-balance-posting/release/source -- tests/integration/banking-transfers.test.ts
  npm.cmd run build
  npm.cmd run build --prefix tmp/bank-balance-posting/release/source
  npm.cmd run build:web --prefix tmp/bank-balance-posting/release/source
  $env:PLAYWRIGHT_BASE_URL='http://127.0.0.1:3230'
  $env:PLAYWRIGHT_USE_EXISTING_WEB='true'
  node node_modules/@playwright/test/cli.js test tests/e2e/bank-transfer-balances.spec.ts --workers=1 --max-failures=1
  node scripts/audit-ui-theme.mjs --write
  node scripts/audit-ui-theme.mjs --check
  git diff --check
  ```

- Remaining repository issue: the main checkout contains two Runtime 0003
  migrations (`password_recovery_email` and `small_table_statistics`), introduced
  by separate histories. The root integration suite stops before tests on this
  duplicate; it is not a bank posting failure. The targeted runtime retains the
  already-applied password-recovery migration set. Reconcile migration identities
  with deployed ledgers before applying the newer assistant migrations; do not
  renumber applied history or change the live ledger to bypass the guard.

## 2026-12-03 - Purchase request lines

- Simplified the request line table to product, description, unit, quantity and an
  accessible delete icon; request pricing, tax, accounting and adjustment controls
  are no longer displayed. Other purchase document forms retain those controls.
- Existing saved financial values and API contracts remain in place; changing a
  product unit continues to clear its saved price after confirmation.
- Activated the corrected UI on localhost:3000 using an isolated build based on
  the current banking release. The previous server was serving an older packaged
  snapshot. Verified the served request at 1440, 768 and 390 pixels in light/dark
  themes: five aligned columns, Unit before Quantity, no price/tax/discount
  controls, working delete action and no JavaScript errors. Browser checks used
  isolated API fixtures and made no business writes. Evidence and restart helper:
  `tmp/purchase-request-columns/activation-report.json`,
  `tmp/purchase-request-columns/browser-results.json`,
  `tmp/purchase-request-columns/{light,dark}-{1440,768,390}.png`,
  `tmp/purchase-request-columns/start-current.ps1`.

## 2026-12-02 - SMTP password recovery implementation

- Added the login's Forgot password link and `/forgot-password` and
  `/reset-password` pages. Reused AuthLayout, shared Input/Button and semantic
  theme tokens. New/confirm password, mismatch/policy errors, accepted/success,
  expired/missing/used-link and unavailable-delivery states are accessible and
  responsive. Reset tokens arrive in URL fragments, are removed from history
  and retained only in memory. Opening another emailed link on the same page
  resets the form and ignores stale request results. No stylesheet was added
  or retired, and existing sign-in/company-selection behavior is preserved.
- Added trusted-origin, bounded and rate-limited recovery APIs with contracts,
  OpenAPI and generated client together. Security 34 stores tenant-scoped token
  digests with fifteen-minute expiry and credential-version binding. Password
  update, token consumption, session invalidation, audit and confirmation enqueue
  are transactional. Existing shared organisation credentials retain their
  semantics; independent credentials remain independent. Requesting a link
  changes no credential or account status. Governed administrator reset and
  signed-in Change password remain supported.
- Runtime 3 extends the existing encrypted outbox without replacing legacy
  rows/deduplication. SMTP link and password-changed templates contain no new
  password. Added an email-only worker with schema/configuration guards; it
  enables no financial jobs. The protected Windows SMTP helper prompts for the
  password with concealed input, preserves prior configuration, validates the
  public HTTPS origin and adds that exact origin to the existing allowlist.
- Passed 34 focused unit/auth/session/SMTP tests, 19 integration tests (18 new
  recovery cases and the existing initial-password case), seven OpenAPI tests
  and seven browser scenarios: 67 tests. Recovery tests create/drop an isolated
  database and exercise actual loopback SMTP delivery and the delivered link,
  token races/reuse/expiry, policy, linked credentials, row isolation, existing
  session rejection, audit rollback and public API behavior. Browser fixtures
  cover both themes at 1440/768/390 pixels, zero Axe violations, no page overflow
  and token removal. Desktop/mobile screenshots were visually reviewed under
  `tmp/password-recovery-evidence/`. Initial verification corrected PostgreSQL
  legacy constraint-name discovery, isolated SMTP lease fixtures, scoped the
  form alert locator, and exposed/fixed same-page reset-link navigation.
- Production build, full typecheck, scoped ESLint/Prettier, generated API check,
  theme audit and diff check passed. Impeccable's bounded detector found no
  issues. Primary checks:

  ```powershell
  npm.cmd run test:unit -- tests/unit/password-recovery.test.ts tests/unit/worker-send-email.test.ts tests/unit/auth-change-password.test.ts tests/unit/tenant-authentication.test.ts tests/unit/tenant-sessions.test.ts tests/unit/password-change.test.ts
  npm.cmd run test:integration -- tests/integration/password-recovery.test.ts tests/integration/first-password-change.test.ts
  npm.cmd run test:contract -- tests/contract/openapi.test.ts
  npm.cmd run typecheck
  npm.cmd run build:web
  npm.cmd run api:check
  $env:PLAYWRIGHT_BASE_URL='http://127.0.0.1:3217'
  $env:PLAYWRIGHT_USE_EXISTING_WEB='true'
  node node_modules/@playwright/test/cli.js test tests/e2e/password-recovery.spec.ts --workers=1 --max-failures=1
  node scripts/audit-ui-theme.mjs --write
  node scripts/audit-ui-theme.mjs --check
  git diff --check
  ```

- Deployed the tested API/web/email-worker candidate locally after backup,
  restored-backup rehearsal and unchanged-data checks. Source:
  `tmp/password-recovery-release/release/source`, build
  `fJOc0D_A2hdUgAiSdCBMF`; Security 34 and Runtime 3 are applied. The latest local
  restart wrapper selects it. All 390 pre-existing business tables retained
  their original data, and twenty API readiness checks passed. Real runtime
  recovery grants/isolation and live login/Forgot password assets were verified.
  No live password, role, fiscal period, stock or ledger instruction changed.
- Remaining activation input: actual SMTP provider/credentials, authorised sender
  and public HTTPS app origin. The protected runtime is unconfigured, so recovery
  returns a clear 503 and the email-only worker stays stopped. No real provider
  email was sent or claimed. See `docs/runbooks/password-recovery.md` for secure
  setup and the required intended-mailbox verification. Private migration/runtime
  evidence is under `tmp/password-recovery-release/`. The temporary browser
  server is stopped after verification; the existing port 3200 preview is kept.

## 2026-12-01 - Activated pending ERP changes

- Activated the requested fiscal setup, product form alignment, manpower project
  integration and stock transfer changes as one pinned API/web candidate at
  `http://localhost:3000` / `http://localhost:4000`. Build:
  `2wDdwuoQALmRv6d-DQ2Lh`, source: `tmp/pending-activation/release/source`.
  The latest local restart wrapper selects it. The existing port 3200 preview
  was preserved; use port 3000 for the activated candidate.
- Discovered and reused the existing protected runtime configuration, without
  creating `.env` or changing credentials. Backed up the business database,
  verified restoration on a disposable database, rehearsed the exact pending
  chain, proved reruns make no changes, then applied it to the business database.
  Platform 13, Security 33, Finance 45 and Runtime 2 are current API prerequisites;
  Inventory 8–9 and HR156 enable the requested transfer and project integration.
  Other module versions are unchanged. All original columns/rows across 380
  existing tables retained identical fingerprints after migration and runtime
  checks; historical stock, accounting, approvals and permissions were preserved.
- All twenty API readiness checks passed, including private object storage.
  The non-superuser, non-RLS-bypass runtime role can read/insert attachment
  metadata while an unscoped read sees zero rows. Existing-account scoped reads
  returned two Organisation Structure projects for transfers and manpower
  requisitions; availability queries succeeded. Anonymous routes return 401.
  The existing July 2026–June 2027 fiscal year already had twelve Open periods;
  all remain Open. No financial or stock instruction was posted.
- Desktop/mobile login smoke checks passed with zero JavaScript errors; served
  scripts match the pinned build. Verification uses existing account permissions
  for scoped repository reads; original-password sign-in was not exercised.
  No password, permission, authentication session or business record was created
  for activation checks. Production build and full typecheck passed again.
- All 31 browser scenarios passed against the activated production web build
  with isolated API fixtures: six fiscal setup, six manpower integration, ten
  product alignment and nine stock transfer checks. Desktop/tablet/mobile,
  light/dark themes, accessibility, retries and read-only behavior passed. Live
  readiness/scoped reads were checked separately without mocked repositories.
  Generated API check, semantic theme audit and `git diff --check` also passed.
- Activation evidence, checksums, restored-backup rehearsal and protected startup
  helpers: `tmp/pending-activation/`. Browser evidence: `login-1440.png` and
  `login-390.png` there. The temporary verification database was removed. Restart
  instructions and rollback boundaries are in `docs/runbooks/local-startup.md`.
  Automatic migrations remain disabled and the worker remains stopped.

  ```powershell
  npm.cmd run typecheck
  npm.cmd run build:web
  powershell -NoProfile -File tmp/pending-activation/configure.ps1 -Script tmp/pending-activation/database.mjs -Action backup
  powershell -NoProfile -File tmp/pending-activation/configure.ps1 -Script tmp/pending-activation/database.mjs -Action rehearse
  node tmp/pending-activation/pin.mjs
  powershell -NoProfile -File tmp/pending-activation/configure.ps1 -Script tmp/pending-activation/database.mjs -Action migrate
  powershell -NoProfile -File tmp/pending-activation/start.ps1 -Service api
  powershell -NoProfile -File tmp/pending-activation/start.ps1 -Service web
  powershell -NoProfile -File tmp/pending-activation/configure.ps1 -Script tmp/pending-activation/verify-runtime.mjs
  powershell -NoProfile -File tmp/pending-activation/configure.ps1 -Script tmp/pending-activation/database.mjs -Action verify
  $env:PLAYWRIGHT_BASE_URL='http://localhost:3000'
  $env:PLAYWRIGHT_USE_EXISTING_WEB='true'
  node node_modules/@playwright/test/cli.js test tests/e2e/stock-transfer-entry.spec.ts tests/e2e/manpower-organization-projects.spec.ts tests/e2e/product-form-alignment.spec.ts tests/e2e/finance-journal-initial-periods.spec.ts --workers=1 --max-failures=1
  npm.cmd run api:check
  node scripts/audit-ui-theme.mjs --check
  git diff --check
  ```

  These evidence-producing commands describe the completed activation; do not
  rerun backup/pin against the same candidate directory or rerun migration with
  the old baseline. Use the restart commands in the runbook for stopped services.

## 2026-12-01 - Stock transfer reference layout and organisation context

- Reworked `stock-transfer-form.tsx` around the supplied reference: collapsible
  Location Details and Products Details, a single product table (Product,
  Details, UM Unit, In Stock, Transfer Qty and remove), exact entered-quantity
  totals, Add More, Notes, Attach Files, Cancel, Save and New, and Save and Close.
  Preserved existing semantic colours, typography, generated ST codes, product
  lookup, unit conversion, permissions, optimistic versions, idempotency,
  discard guards and the independent stock review/posting workflow. Both save
  actions persist drafts; neither posts stock. No stylesheet was added or retired.
- Added optional From/To Location and Project fields using Organisation Structure
  (Location = division, Project = branch), alongside the existing required
  warehouses. Project lookups filter by the selected location. INV008 adds the
  nullable context IDs and per-line details, company/type/hierarchy validation
  and foreign keys without relabelling historical data. Locations/projects
  describe transfer context; stock remains tracked by the selected warehouses.
- Added a bounded, company-authorised availability endpoint for up to 100 selected
  products in one request. In Stock uses posted ledger quantities in base units
  at the source warehouse and transfer date, with loading/error/retry states.
  The shared inventory form hook now supports Save and New and post-save work;
  defaults remain unchanged for warehouse forms. Dirty protection remains active
  while files upload, and partial upload failures retain the saved transfer ID
  and stable file request keys so retry does not create another transfer.
- INV009 and `transfer-attachments.ts` store immutable audited metadata and use
  the existing private object storage for bytes. Bounded multipart upload accepts
  PDF/PNG/JPEG with matching signatures, 10 MB per file and 20 files per draft.
  Downloads recheck transfer/company authority and use safe download headers.
  Object writes are removed on transaction failure. `stock-transfer-documents.tsx`
  retains authorised downloads in read-only views. API contracts, generated
  client, OpenAPI and runtime storage wiring were updated together.
- Preserved transfer approval hashes across INV008: empty additive context/details
  are omitted from posting source evidence, while meaningful new values remain
  included. Unit regression proves compatibility with pre-migration evidence;
  the full posted-stock/accounting suite passes. Historical audit events are
  untouched and no stock/GL data is backfilled.
- Passed 27 focused unit tests, 16 existing Inventory integration tests, five
  new PostgreSQL/private-MinIO integration tests, all 17 posted-stock/accounting
  integration tests, seven OpenAPI tests and nine browser scenarios. Browser
  coverage checked the complete workflow at 1440, 768 and 390 pixels in both
  themes, zero editor Axe violations, no page overflow, upload/stock retries,
  Save and New reset, no duplicate transfer after partial failure, saved context,
  and read-only download access. Initial layout checks exposed hidden-element
  overflow; the hidden file input and scroll-container positioning were corrected.
  Screenshots were visually reviewed: `tmp/stock-transfer-evidence/`.
- Production web build, full typecheck, scoped ESLint/Prettier, generated API
  check, theme audit and diff check passed. Impeccable's layout scan reported
  no findings. Exact primary checks:

  ```powershell
  npm.cmd run test:unit -- tests/unit/stock-transfer-entry.test.ts tests/unit/inventory-products.test.ts tests/unit/inventory-units.test.ts
  npm.cmd run test:integration -- tests/integration/inventory-products.test.ts
  npm.cmd run test:integration -- tests/integration/stock-transfer-entry.test.ts
  npm.cmd run test:integration -- tests/integration/posted-stock-ledger.test.ts
  npm.cmd run test:contract -- tests/contract/openapi.test.ts
  npm.cmd run typecheck
  npm.cmd run build:web
  npm.cmd run api:check
  $env:PLAYWRIGHT_BASE_URL='http://127.0.0.1:3216'
  $env:PLAYWRIGHT_USE_EXISTING_WEB='true'
  node node_modules/@playwright/test/cli.js test tests/e2e/stock-transfer-entry.spec.ts --workers=1 --max-failures=1
  node node_modules/@playwright/test/cli.js test tests/e2e/stock-transfer-entry.spec.ts --workers=1 --max-failures=1 --grep 'failures|read-only'
  node scripts/audit-ui-theme.mjs --write
  node scripts/audit-ui-theme.mjs --check
  git diff --check
  ```

- Activated by the matched-release entry above: Inventory migrations 8–9 and
  the updated API/web are running with the existing protected configuration and
  private object storage. Disposable test data was removed; the MinIO test
  container retains its original stopped state. Open Inventory / Stock Transfer /
  Add New on port 3000 to use the activated form.

## 2026-12-01 - Organisation projects in manpower requisitions

- Fixed the source mismatch: Organisation Structure's Project is stored as an
  organisation branch, while the requisition picker previously read only
  Finance reporting projects. The authorised HR project directory now returns
  both sources, retaining their original IDs and company scope. No project
  copies, code changes or historical data backfill are required.
- Requisitions send the existing `branch_id` for Organisation Structure projects
  and retain `project_id` for Finance projects. HR156 updates the database guard
  to accept either source while retaining active master, salary band, currency,
  hiring basis and company checks. Organisation projects also require a department
  within that project. Draft updates persist the branch; directory and offer
  projections display the organisation project's name. Contracts, OpenAPI and
  generated metadata were regenerated together.
- The manpower editor refreshes projects and organisation units on opening and
  window focus, ignores superseded refresh responses, and preserves entered
  values. Choosing a department fills its organisation project when no Finance
  project has been chosen. Choosing an organisation project narrows departments
  and clears a department outside it. Existing Finance selections, permissions,
  draft/approval workflows, controls, themes and responsive layout are preserved.
  No stylesheet was added or retired.
- Passed 56 focused unit tests, 11 disposable-database integration/migration
  tests, seven OpenAPI tests, and six browser cases at 1440, 768 and 390 pixels
  in both themes. Browser fixtures exercised actual Organisation Structure
  project/department creation forms, cross-tab refresh without lost job title,
  automatic project selection and the saved requisition payload. Integration
  tests exercised real persisted creation, replay, edit, submission, switching
  project sources, inactive/other-company rejection and hierarchy enforcement.
  Desktop/mobile screenshots were visually reviewed:
  `tmp/manpower-project-evidence/`.
- Production build, full typecheck, generated API check, test formatting, theme
  audit and diff check passed. Scoped ESLint found 53 pre-existing issues across
  `hr-client.ts`, the manpower view and HR source repository; baseline comparison
  found zero introduced findings. Other changed files/tests passed scoped lint.
  Initial browser failures were native-select locator assumptions; role-based
  locators passed the full run. Primary commands:

  ```powershell
  npm.cmd run test:unit -- tests/unit/hr-requisition-contract.test.ts tests/unit/hr-client.test.ts tests/unit/hr-api-router.test.ts
  npm.cmd run test:integration -- tests/integration/hr-requisition-organization-projects.test.ts tests/integration/hr-requisition-project-migration.test.ts
  npm.cmd run test:contract -- tests/contract/openapi.test.ts
  npm.cmd run typecheck
  npm.cmd run build:web
  npm.cmd run api:check
  $env:PLAYWRIGHT_BASE_URL='http://127.0.0.1:3216'
  $env:PLAYWRIGHT_USE_EXISTING_WEB='true'
  npx.cmd playwright test tests/e2e/manpower-organization-projects.spec.ts --workers=1 --max-failures=1
  node scripts/audit-ui-theme.mjs --write
  node scripts/audit-ui-theme.mjs --check
  git diff --check
  ```

- Activated by the matched-release entry above: HR156 and the updated API/web
  are running. The protected runtime configuration resolved the earlier missing
  `.env` startup limitation without creating an environment file. Existing-account
  scoped reads return both Organisation Structure projects. Reopen Recruitment /
  Manpower Requisitions in the project company on port 3000.

## 2026-12-01 - Product form box alignment

- ProductForm now opts into consistently stacked labels through WorkForm's
  `fieldLayout` option. Shared LabeledField and lookup fields inherit this option;
  the default adaptive layout remains unchanged for other forms. Aligned all
  product section grids at the top so Category's helper text does not move its
  neighboring controls. Product name/code follow the same column lines and
  panel insets as the detail fields, with the name spanning two desktop columns.
- Removed ProductForm's legacy select geometry overrides. Text inputs, native
  selects and searchable lookups now share the control-height token, including
  compact density and touch sizing. Multiline descriptions retain their height.
  Preserved field order, labels/hint associations, values, disabled states,
  tabs, validation, save callbacks, generated codes and unsaved-change guards.
  No stylesheet was added or retired; semantic colours and fonts are retained.
- Passed 12 existing product/form unit tests and 10 browser cases at 1920,
  1440, 1024, 768 and 390 pixels in both light and dark themes. Browser checks
  measured equal control heights/widths and row/column positions in General,
  Pricing and Inventory; verified name/code alignment, long supplier labels,
  keyboard order, read-only code, service-only disabled controls, retained
  values, no horizontal overflow and zero editor Axe violations. Browser APIs
  were synthetic and product writes were blocked. Screenshots were visually
  reviewed; evidence: `tmp/product-form-alignment/`.
- Full typecheck, production web build, scoped ESLint/Prettier, theme audit and
  diff check passed.
  Impeccable's source detector reported no findings. Primary commands:

  ```powershell
  npm.cmd run test:unit -- tests/unit/products-workspace.test.tsx tests/unit/inventory-products.test.ts tests/unit/compact-form-guidance.test.tsx
  npm.cmd run build:web
  npm.cmd run typecheck
  $env:PLAYWRIGHT_BASE_URL='http://127.0.0.1:3216'
  $env:PLAYWRIGHT_USE_EXISTING_WEB='true'
  npx.cmd playwright test tests/e2e/product-form-alignment.spec.ts --workers=1 --max-failures=2
  node scripts/audit-ui-theme.mjs --write
  node scripts/audit-ui-theme.mjs --check
  git diff --check
  ```

- Safe resume: load the updated web runtime and open Inventory / Add Product.
  The temporary browser server was stopped after verification. No source
  product or Finance business data was changed during this presentation task.

## 2026-12-01 - All twelve fiscal months Open by default

- User clarified that all twelve months must start Open. Applied this to manual
  fiscal-year creation and missing-month generation as well as the initial
  registration/company setup paths. Creation audit events record Open truthfully.
  Creating/generating Open periods requires live calendar-create and period-open
  authority. Existing explicit Soft Close/Lock/Reopen controls are retained.
- Company Setup preview and success messages now state that all twelve monthly
  periods are Open and ready for entry. No stylesheet changed or was retired.
  Existing company period statuses are not rewritten as a migration side effect.
- Updated calendar integration, security, unit and browser expectations. Closing
  tests now deliberately close their test periods before exercising posting
  guards. The integration suite creates its own disposable database rather than
  requiring an existing separately provisioned test database.
- Passed: 25 focused unit tests, 18 disposable PostgreSQL tests, two database
  security checks, full typecheck, production web build, scoped ESLint, theme
  audit and diff check.
  Live isolated browser acceptance also passed: twelve Open periods after
  creation and reload, desktop/mobile light/dark checks, reports and permission
  boundaries. Evidence: `tmp/accounting-menu-evidence/setup-*.png`; run log:
  `outputs/bank-reconciliation-e2e/playwright.log`. The first harness attempt
  stopped before testing because the local test MinIO service was off. Starting
  the existing test container resolved it; it was stopped again after acceptance.
  Commands:

  ```powershell
  npm.cmd run test:unit -- tests/unit/finance-fiscal-periods.test.tsx tests/unit/fiscal-calendars.test.ts tests/unit/fiscal-calendar-api.test.ts tests/unit/company-financial-setup.test.tsx
  npm.cmd run test:integration -- tests/integration/fiscal-calendars.test.ts tests/integration/fiscal-initial-setup.test.ts
  npx.cmd cross-env TEST_SOURCE_BOOTSTRAP_DATABASE_URL=postgresql://nexora@127.0.0.1:55433/nexora_source_test vitest run --config vitest.security.config.ts tests/security/fiscal-calendar-database-security.test.ts
  npm.cmd run build:web
  npm.cmd run typecheck
  npm.cmd run test:e2e:fiscal-setup
  node scripts/audit-ui-theme.mjs --write
  node scripts/audit-ui-theme.mjs --check
  git diff --check
  ```

## 2026-12-01 - Journal first-year period initialization

- Fixed organisation registration and new company accounting setup to create the
  first fiscal year with twelve Open monthly Finance periods. July 2026 starts
  on 2026-07-01 and ends on 2027-06-30. This replaces the incomplete initial
  setup that stored a fiscal calendar without posting periods.
- Journal draft, detail and approval views provide **Initialize first-year
  periods** for an authorized, non-impersonating Super Administrator when the
  posting date has no Finance period. The versioned API uses the stored company
  start month, an atomic transaction, company/calendar locks, idempotency and
  immutable audit events. It never reopens existing periods, fills a partial
  configuration, rewrites saved dates or automatically creates subsequent years.
- Updated the unposted status explanation. Preserved draft values, save/submit/
  approval behavior, separation of duties, financial posting checks and balances.
  No stylesheet was added or retired; shared semantic controls and tokens remain.
- Browser verification used synthetic API responses in light/dark themes at
  1440, 768 and 390 pixels: initialization cleared the blocker, retained the
  reference, descriptions and 100,000 debit/credit values, and made no journal
  write. All six checks and editor accessibility scans passed. Screenshots:
  `tmp/fiscal-initial-setup-evidence/`. Actual initialization/registration,
  authorization, concurrency, audit, closed/partial-period preservation, AP/AR
  and treasury posting were verified in disposable PostgreSQL databases.
- Safe resume: restart the API/web runtime to load these changes. For an older
  company with an empty first year, use the journal's initialization action, then
  continue the existing approval workflow. Established years, partial calendars
  and closed periods continue through Company Setup's explicit controls. No
  existing user company or journal was mutated during verification.
- Verification passed: 64 focused unit tests; 23 disposable PostgreSQL integration
  tests plus one targeted actual manual-journal posting/replay test; 29 contract
  tests; six browser tests with editor accessibility scans; typecheck, production
  build, generated API check, scoped ESLint/Prettier, diff and theme audits.
  Exact primary commands (run from the repository root):

  ```powershell
  npm.cmd run test:unit -- tests/unit/fiscal-calendar-api.test.ts tests/unit/journal-posting-status.test.tsx tests/unit/finance-journals-workspace.test.tsx tests/unit/manual-journal-actions.test.ts tests/unit/fiscal-calendars.test.ts
  npm.cmd run test:integration -- tests/integration/fiscal-initial-setup.test.ts tests/integration/business-nature-setup.test.ts
  npm.cmd run test:integration -- tests/integration/business-nature-setup.test.ts -t 'posts a manual journal'
  npm.cmd run test:contract
  npm.cmd run typecheck
  npm.cmd run api:check
  npm.cmd run build:web
  node scripts/audit-ui-theme.mjs --write
  node scripts/audit-ui-theme.mjs --check
  git diff --check
  $env:PLAYWRIGHT_BASE_URL='http://127.0.0.1:3216'
  $env:PLAYWRIGHT_USE_EXISTING_WEB='true'
  npx.cmd playwright test tests/e2e/finance-journal-initial-periods.spec.ts --workers=1
  ```

  The browser checks used a temporary server started with
  `node node_modules/next/dist/bin/next start --hostname 127.0.0.1 --port 3216`;
  it was stopped afterward. The new direct-posting test was run separately after
  the 23-test suite; fourteen unrelated tests were intentionally filtered out of
  that final targeted run. Earlier fixture/contract assertion failures were
  corrected and their affected suites rerun successfully.

## 2026-12-01 - Assistant report and source discovery verification

- The assistant now resolves report measures separately from question phrasing and routes them to company-scoped ledger, budget, fixed asset, HR, stock and banking queries. An exact name or reference in a search without a module can be resolved across the authorized source catalogue. Ambiguous or incomplete matches remain unavailable.
- The financial position cites posted journals. Inventory value cites the stock operations behind posted ledger movements. Fixed Assets uses the register's net book value, and Budget uses the latest approved baseline or revision per plan with recorded actuals and transfers. A plan without an approved comparison version is cited with that limitation when its record is available.
- Chrome reproduced all six reported failures before the change. The updated chat answered each original question, matched the source report or directory, and opened the exact record returned by the detail endpoint. The live evidence is in `tmp/assistant-synthetic/live-report-answers.json`.
- CUS-004, PRJ-003 and LOC-003 were created and edited through local ERP forms. Chrome verified the edited values, two-record comparison, single-record follow-up, and a company-scoped exact-name search without a module. Fresh-record evidence is in `tmp/assistant-synthetic/report-review-fresh-records.json`.
- The 39-source Chrome check passed, along with restricted-user and company-isolation checks. The desktop automation connection could not reach the open tab, so the live checks used a separate Chrome window with the same localhost database.

## 2026-12-01 - Full assistant review

- The assistant interprets common questions locally. It uses the same permission-checked company repositories for exact record lookups, multiple fields, comparisons of records of the same type, lists, counts, supported filters and follow-ups. Customer and supplier document filters resolve the party to a unique company record before querying by ID.
- Record summaries display available business fields. Exact field questions return the requested values. The chat preserves the existing citation routes and brings new answers into view. No stylesheets were retired.
- Lists display up to 20 source links. Exact counts use a repository total or a completed lookup. Missing, ambiguous and unsupported requests use the established unavailable response.
- Chrome verified a directory question and an exact record citation for each of the 39 source types. The exact route checks compared the record IDs returned by each detail endpoint. Evidence is in `tmp/assistant-synthetic/assistant-full-review-results.json`. The separate Chrome test session used the same localhost API and database. Desktop automation could not connect to the already-open browser tab.
- The Juniper Lantern Works customer CUS-003, project PRJ-002, and location LOC-002 were created and edited through the ERP forms. The assistant retrieved the original values and then the changes, with the same exact record links. Evidence is in `tmp/assistant-synthetic/fresh-record-results.json`.
- Local checks covered the Nexora-only response, unauthenticated requests, restricted module reads, a separate company and mismatched follow-up context. The production build, typecheck, theme audit, 1,704 unit tests, 29 contract tests and 47 PostgreSQL integration tests passed.
- Open-ended workflow advice and questions about prototype workspaces still require a persistent, authorized source of their own.

## 2026-12-01 - Assistant answers for customer and Sales reports

- The chat now recognizes customer counts, Sales Orders created this month, unpaid invoices, and the customer with the highest posted sales total. Aggregate answers display a summary above the existing record citations.
- Customer counts use the scoped directory total. Sales Orders use their stored creation timestamp. Unpaid invoices use positive posted receivables balances, including partial payment. Sales rankings use posted invoice totals less posted Sales credit notes in a single recorded base currency. Finance-derived answers require both Sales and Receivables read permissions.
- Results preserve the existing 20-citation limit and flag additional matches. The previous overdue invoice query and the required unavailable message remain available.

## 2026-12-01 - Local assistant dataset and workflow verification

- The Juniper Lantern Works synthetic test company contains PostgreSQL records for all 39 assistant sources. Chrome validated each factual answer, clicked its citation, and checked the exact ID returned by the source detail endpoint. Local checks also covered customer follow-ups, the Nexora-only fallback, a restricted user, and a different company. Evidence is under `tmp/assistant-synthetic/`.
- Banking account transactions now pass the authenticated user to PostgreSQL alongside the tenant. This allows currency row-level security to evaluate the authorized actor during account creation and approval. The lifecycle integration test runs with a non-owner database role.
- Production Planning and Manufacturing Order forms adopt the canonical recipe and version returned on save. Requirements previews respect the in-flight action, so a clean saved plan stays convertible. The patch uses the existing work form, buttons, and semantic theme tokens.
- Fixed Assets tables use the shared keyboard-scroll region and retain remote pagination. The duplicate region and focus stop were removed. No stylesheets were retired.
- The workspace restores saved display preferences before writing them back. This preserves the selected density when React replays mount effects.
- The exact record routes, four assistant list queries, and the persisted Sales customer creation and update were exercised against localhost. Employee Expense Claims and prototype-only workspaces still require persistent workflows before they can provide assistant evidence. The remaining catalogue needs route-level acceptance testing.
- The production build and typecheck passed with cached font assets. The 1,698 unit tests, 29 contract tests, 208 PostgreSQL integration tests, and 40 distinct module browser cases passed. Inventory and Fixed Assets passed light and dark browser checks at 390, 768, and 1440 pixels. See `tmp/assistant-synthetic/report.md` for the test results and source links.

## 2026-12-01 - AI Assistant coverage across live modules

- The existing chat and versioned assistant endpoint retrieve exact records by
  code, reference, or supported quoted name. The assistant supports live Sales
  and Purchase documents, Customers, Suppliers, Inventory records, Bank
  Payments, Receipts and Transfers, Employee records, Manufacturing orders,
  plans and BOMs, Fleet vehicles, drivers, fuel and maintenance entries, Fixed
  Assets, Budget versions, Tax definitions, nominal accounts, journals, and
  reporting Projects and Locations.
- Answers reuse each source repository's read permission and company authority.
  Follow-ups use up to eight turns from the same thread and check the resulting
  record ID against the preceding citation. Missing, ambiguous, unconnected or
  unauthorized records return the standard unavailable message.
- Assistant links open the existing persistent record routes. Company-scoped
  detail views cover Customer and Supplier directory records, reporting
  Projects and Locations, and Fleet fuel and maintenance entries. Tax links
  open the selected tax definition. Bank, Journal, Nominal and HR record
  lookups are scoped to the company selected in the session.
- Expense account evidence comes from Accounting. Expense Claims and other
  fixture-only modules need an authoritative backend before they can supply
  assistant evidence. Secondary AI governance views remain prototypes.
- The Budget transfer test uses fiscal periods beyond the database date so it
  exercises the application rule for open, unelapsed periods as the calendar
  changes.
- The production build, typecheck, 78 focused unit tests, 29 contract tests,
  targeted PostgreSQL integration suites, generated API check, theme audit
  and whitespace checks passed. The route test covered all 39 citation types.
  Edge followed 20 citations to exact API records backed by disposable
  PostgreSQL at 390, 768 and 1440 pixels. The same run verified chained Customer
  follow-ups, denied permissions, mismatched company requests and a deep link
  from another selected company. Evidence is in
  `tmp/assistant-expansion/browser-results.json`. No stylesheets were retired.

## 2026-12-01 - Evidence-based AI Assistant

- The AI Assistant chat uses the authenticated, read-only `POST /api/v1/assistant/questions`
  endpoint. The API requires the selected company and reuses the source modules'
  read permissions and company access checks. Chat history stores prompts by
  tenant, company and user. Reopened threads recheck their evidence with the API.
- Supported lookups include exact sales orders, sales invoices, purchase orders
  and products by code, plus overdue customer invoices, purchase orders waiting
  for approval, low-stock items and active bank and cash ledger balances. A
  follow-up can use the preceding explicit record reference from its own thread.
  Lists show up to 20 citations and indicate when more matches exist.
- Every factual answer links to its source record. The bank link opens a
  company-scoped, read-only account detail, and tracked product details display
  posted on-hand stock. Unsupported, absent, ambiguous and unauthorized data
  return the required unavailable message. Connection failures offer a retry.
  The secondary AI governance views remain prototypes.
- Production build, typecheck, generated API and Sales contract checks, focused
  unit tests, disposable PostgreSQL tests, theme audit and whitespace checks
  passed. Edge checked light and dark at 390, 768 and 1440 pixels using synthetic
  API responses. It covered empty and disabled states, the required fallback,
  retry, keyboard focus, an exact sales order link, history, and the exact bank
  account link at desktop width. Screenshots and results are under
  `tmp/assistant-verification/`. No stylesheets were retired or font and colour
  exceptions introduced. Connect future sources through authorized repositories
  and existing record routes.

## 2026-12-01 - AI Assistant chatboard

- The AI Assistant sidebar entry and Nexora AI toolbar shortcut open the
  approved chatboard with conversation history, New chat, and a message
  composer. The same component presents a collapsible history on narrow
  workspaces. It uses shared controls and the central Nexora theme tokens.
- The chat uses Nexora’s existing sample analysis and approval fixtures.
  Browser-tab history survives reloads and is scoped to the signed-in tenant,
  company, and user. Impersonation sessions use temporary in-memory history.
- Removed the old assistant drawer and the landing page’s modes, dashboards,
  reports, and action panels. Retired their unused selectors after checking
  active source references. My Work, Explain This Number, and saved routes
  for the nine secondary pages remain available.
- `npm.cmd run build:web`, 27 focused unit tests, the intelligence source
  regression test, focused ESLint, catalogue and theme checks, and
  `git diff --check` passed. Compiled CSS evidence is in
  `tmp/ai-chat-implementation/compiled-css-checks.json`. Visual comparison in
  the existing Chrome window remains pending because its automation
  connection was unavailable.

## 2026-12-01 - Direct AI Assistant navigation

- AI Assistant is the first sidebar entry. It opens the existing chat workspace
  directly from the full sidebar, desktop rail, or mobile menu. The nine
  secondary pages are hidden from navigation and global search. Their existing
  links from the assistant and saved routes still resolve.
- The shell uses its existing theme tokens and focus styles. The assistant
  still uses mock company data. No stylesheet was retired and this change
  adds no font or colour exceptions.
- Edge verification used a synthetic authenticated session at 390, 768, and
  1440 pixels in light and dark themes. It covered the first menu position,
  keyboard activation, chat submission, the source link, global search, and
  the collapsed desktop rail. Evidence is in `tmp/ai-assistant-navigation/`.
- The 13 shell navigation tests, focused ESLint, catalogue and theme checks,
  `git diff --check`, and `npm.cmd run build:web` passed. The production build
  used an isolated output directory and network access to fetch Geist Mono.

## 2026-12-01 - PR #14 integration

- Registration uses the shared NativeSelect for all four dropdowns. The work
  email check, new-account and linked-account password flows, field validation,
  and organisation-field value are retained.
- Chrome verified login-to-registration navigation, keyboard focus, dropdown
  selection, and both work-email states at 390, 768, and 1440 pixels in light
  and dark themes. The browser used synthetic API responses. Evidence is in
  `tmp/pr-14-browser-evidence/`.
- The web production build, typecheck, generated API check, theme audit, 1,686
  unit tests, 29 contract tests, and 39 focused PostgreSQL/Redis integration
  tests passed. The Finance 0045 upgrade also passed under the restricted
  migration role. Use the route coverage register below for the broader UI
  migration scope and remaining exceptions.

## 2026-11-30 - Application-wide UI consistency implementation

- Audited all 680 catalogue routes across 30 modules/122 groups and 498 initial
  application sources before implementation. Owner approved the visual contract.
  See [audit](ui-consistency-audit-2026-11-30.md),
  [coverage register](ui-consistency-coverage.csv), and
  [runtime design system](../design-system.md).
- Centralized typography, control/table geometry, density, radii, semantic text
  colors and portal layers. Updated shared primitives and module presentations;
  introduced native-select and native-table presentation wrappers. Removed
  competing module descendant overrides. No stylesheet was retired; legacy
  component rules remain below Tailwind utilities in the cascade. A4/paper tables,
  chart encodings, artwork and print data attributes remain deliberate exceptions.
- Preserved feature callbacks, bound values, native validation, route handlers,
  permissions, posting safeguards and data contracts. Server/API/database sources
  were not changed. Browser requests use synthetic fixtures; business writes and
  external requests are blocked.
- Verification passed: full production build and final web build; 1,686 unit
  tests in 214 files; 17 final field/native-control tests; all 64 populated
  browser cases. The corrected route pass covers every catalogue route at
  390/768/1440px in both themes (4,080 checks), with no JavaScript errors,
  document overflow or missing fixture paths. All 98 affected light/dark Axe
  checks, 42 entry/system-page checks, eight touch/error-retry checks and the
  theme/density/portal checks passed. See the audit for exact commands, initial
  resolved failures and the scope of the 398 final route-level Axe runs.
- Theme --write/--check, catalogue consistency and diff checks passed. Existing
  HR lint debt and legacy formatting remain documented; no new lint finding
  was introduced. Thirty-five pre-existing design heuristics were reviewed in
  context, including status/selection accents and existing width transitions.
- Handoff: keep the verified local build immutable under
  tmp/ui-consistency-20261130/final-accessibility-release. Build future changes
  separately. Follow the runtime design-system contract for new screens. The
  register distinguishes rendered prototype/fixture data, empty states and
  retained roadmap pages. It does not certify exhaustive live domain states or
  posting behavior. No stylesheet was retired, and business logic, backend/API,
  contracts, database, permissions and workflows remain unchanged.

## 2026-11-27 - Finance-created Bank nominal visibility

- Bank & Cash Accounts / Account Balances now display and filter nominal-created
  accounts using their saved account name when no separate bank name exists.
  The server applies the same fallback. Detailed bank names remain unchanged,
  and a selected Bank filter is retained when another filter produces no rows.
- Preserved existing nominal/bank identities, company and tenant authorization,
  lifecycle controls, posting rules and financial history. No CSS was retired.
  Read-only verification found Cash on hand 230901 active and available through
  the named Bank filter and both Payment/Receipt account selectors.
- Verification passed: 29 focused unit tests, nine isolated PostgreSQL nominal
  integration tests, API build, `npm.cmd run build:web`, focused ESLint/Prettier,
  `git diff --check`, and theme audit `--write` / `--check`. Six Chromium cases
  passed on preview and local port 3000 at 390/768/1440px in light/dark modes,
  covering Finance creation, Bank filtering, detail navigation and reload.
  Browser API responses are synthetic; the existing-account selector checks
  used the real database without business writes.
- Replaced the stale local web runtime, which referenced missing JavaScript
  chunks returning HTTP 500, with the verified isolated build under
  `tmp/bank-nominal-visibility-build`. The rebuilt API passed readiness with
  automatic migrations disabled. All 23 referenced web assets returned 200.
  Evidence: `tmp/bank-nominal-visibility/`, including responsive screenshots in
  `browser-live/`, `asset-verification.json` and `real-account-readback.json`.
- Safe resume: keep the running build directory immutable; build future
  candidates in a different directory before switching services. Other
  prototype Banking surfaces remain outside this focused visibility repair.

## 2026-11-27 - Check work email before showing signup passwords

- The signup form looks up a valid work email before rendering its password
  fields. An existing email switches to Current password. A new email shows the
  password and confirmation fields. Changes to the email invalidate the previous
  result, and the form keeps the manual existing-account path available.
- Security migration 0033 exposes a boolean-only lookup behind the registration
  API's origin validation and per-address and network limits. API contract,
  PostgreSQL integration and migration tests, the production build, and the UI
  theme audit passed.
- Chrome verified the pending, existing-email, and new-email states, case-insensitive
  re-entry, and completing a linked registration on mobile and desktop. Evidence
  is in `tmp/local-setup/registration-email-browser/`.

## 2026-11-27 - Shared sign-in for newly linked organisations

- The registration form keeps the organisation details when an existing email is
  reported and switches to a current-password field. The existing chooser lists
  the verified organisations before company selection. The form uses the shared
  auth layout, buttons, and semantic theme tokens.
- Security migration 0032 stores one verifier for linked memberships. The
  integration suite verified retries, password rotation, stale-session and chooser
  invalidation, and tenant isolation. API generation and contract checks, focused
  auth tests, the production build, and the UI audit passed.
- Chrome verified the duplicate email and incorrect password states on mobile and
  both choices and workspace entry on desktop through the production proxy.
  Evidence is in `tmp/local-setup/shared-organisations-browser/`. For Railway, run
  Security migration 0032 with the API before updating the web build.

## 2026-11-27 - Organisation registration field

- The optional **Orgnasation Field** dropdown uses the existing registration form
  controls and semantic theme tokens. Its selected value is saved on the tenant
  through the registration API. Platform migration 0013 adds the nullable field.
- Typecheck, the production web build, API generation and contract checks,
  PostgreSQL onboarding and migration tests, and the UI theme audit passed.
- Chrome verified the label, placement, and eleven options at 390, 768, and 1440
  pixels in light and dark themes. A test signup submitted the selected value and
  opened its new company. Evidence is in `tmp/local-setup/organisation-field-browser/`.
- The dropdown renders from the typed option labels after a contract export update
  left localhost with a stale development bundle. Chrome verified navigation from
  sign-in, reload, selection, and the outgoing signup field on port 3000 after a
  clean restart. Evidence is in `tmp/local-setup/registration-live-3000.png`.

## 2026-11-27 - Organisation registration

- `/register` submits via the generated client, displays pending and error states,
  and moves focus to the acknowledgement on success. The form uses the shared
  auth layout, fields, buttons, and semantic theme tokens.
- The registration API creates the first company and Super Admin in a tenant-scoped
  audited transaction. Existing sign-in and company selection were verified. The
  API contract suite, PostgreSQL migration and onboarding tests, typecheck,
  production web build, and UI theme audit passed.
- Chrome verified the production build through the same-origin proxy with an
  isolated PostgreSQL database. It covered 390, 768, and 1440 pixel layouts in
  light and dark themes, field validation, disabled pending controls, registration,
  and sign-in to the new company. Evidence is in `tmp/local-setup/registration-browser/`.
- Railway rollout starts with API and Security migration 0031, followed by the web
  build on the existing same-origin proxy.

## 2026-11-23 - Quotation creator approval save fix

- The Sales approver directory now excludes the authenticated creator in both
  its paged items and total count. The same active/company/live-permission
  checks still apply; `SALES_APPROVER_INVALID` still rejects a named self-reviewer.
  No public API schema or generated-client change was needed.
- The optional reviewer choice is labeled Creator approval (no reviewer), with
  a note that saving creates a draft and approval is a separate action. The UI
  filters self from outdated lookup results, disables a stale self selection and
  gives a specific pre-save explanation rather than sending an invalid request.
  Quotation and recurring entry share this control. No stylesheets were retired.
- Verification: the new PostgreSQL regression failed before the fix, then the
  full Sales persistence suite passed (22 tests). Five focused UI unit tests,
  API/web builds, focused ESLint, UI theme audit --write/--check, and diff checks
  passed. Six browser cases cover light/dark at 390/768/1440px, independent
  reviewer selection and switching back to creator approval, on port 3000.
  Evidence: `tmp/sales-approver-fix/browser/`.
- Current API build passed readiness on a preview port before activation on
  port 4000. The existing protected runtime configuration was reused without
  displaying values, and automatic migrations remained disabled. The web server
  was restarted with the updated build. Creator and independent approval remain
  separate from any accounting, stock or bank posting.


## 2026-11-23 - Sales units and customer receipts

- Yellow-theme follow-up: receipt invoice headers and all three save actions use
  Nexora's shared primary colours. The reference layout and draft/print behavior
  are unchanged. Verification: production build, focused ESLint, UI theme audit
  --write/--check, diff check, and six responsive light/dark browser cases on
  port 3000. Updated screenshots: `tmp/receipt-yellow-theme/`.

- Reference-layout correction: `customer-receipt-form.tsx` now uses three
  explicit inline label/control groups, a full-width invoice grid with a Nexora-yellow
  header, a half-width multiline Notes box and a bottom SR Detailed format
  selector with rounded Save and Print / Save and New / Save and Close actions.
  Extra accounting fields and credit-offset entry remain under Accounting options.
  Receipt-scoped Tailwind selectors override the shared Sales design surface's
  neutral table headers and button radii. Header and save actions now use the
  existing bg-primary/text-primary-foreground yellow theme in light/dark modes;
  the temporary blue-header role and green save overrides were removed. Fonts
  remain global.
- All three save actions create server-reviewed drafts. Print opens an accessible
  dialog of the returned saved draft, explicitly marked pending approval. New
  clears the entry after success; Close returns to receipt history. Failed saves
  retain entered values, and unchanged retries retain their idempotency key.
  Existing tenant authorization, allocation validation and posting safeguards
  remain on the server. No stylesheet was retired.
- Current verification: `npm.cmd run build:web`, focused ESLint and Prettier,
  `git diff --check`, theme audit --write/--check, 25 focused unit tests and six
  Chromium cases on the restarted port-3000 production server. Browser coverage
  includes light/dark at 390/768/1440px, actual header colours, inline alignment,
  print output, New/Close behaviour and a lost-response retry without duplicates.
  Evidence: `tmp/receipt-reference-complete/`, including `receipt.png` and
  `receipt-draft-print.png` in the 1440px light case. Safe resume: extend governed
  mode/withholding/discount contracts before enabling those controls.

- Follow-up: Sales Receipts and invoice-linked receipt entry now request a
  focused receipt presentation, matching the Purchase Payment page structure.
  The shared Finance heading and Currency accounting sections bar are omitted
  only on these receipt routes. Accounting pages retain their full navigation;
  receipt allocations, drafts, approval actions and history remain available.
  The production build, focused lint, theme audits and diff checks passed.
  Six responsive Chromium cases on the restarted port-3000 server assert the
  receipt bar is absent and the accounting page navigation remains visible.
  Evidence: `tmp/receipt-focused-page/`. No stylesheet was retired.

- The Sales product-unit field now uses the shared searchable selector with
  product-first/loading states and Retry units. Compatible options still come
  from the Sales-authorized API. Unit IDs, source locks, other-charge units and
  server validation are preserved.
- Operational customer settlements use the new finance component
  `customer-receipt-form.tsx`: customer mailing address, grouped bank/date/amount
  fields, reference, outstanding invoices, exact totals separated by currency,
  notes and bottom draft actions. Other settlement forms retain their behavior.
- Mode, receipt WHT, additional WHT and discount have no supported customer
  settlement contract and remain visibly unavailable. Save creates a reviewable
  draft with the existing approval/posting rules. Print/New/Close are implemented
  in the reference-layout correction above. No stylesheet was retired.
- Verification: 22 focused receipt/unit/routing tests; six mocked-API Chromium
  cases in light/dark at 390/768/1440px; TypeScript; focused ESLint; production
  web build; diff whitespace check; UI audit --write and --check. Evidence:
  `tmp/receipt-unit-browser-verified/`. The existing port-3000 web process was
  restarted after discovering it predated the build; the production-server
  receipt/unit browser case passed on port 3000. Runtime evidence:
  `tmp/receipt-live-port-3000/`. Zero direct feature-view font/colour
  exceptions; two existing source colour exceptions are unchanged. This source
  audit does not measure all menu screens.
- Safe resume: define governed withholding/discount and mode contracts before
  enabling those fields. Preserve draft review and independent approval.


## 2026-11-22 - Sales customer directory and profiles

- The Customers submenu now opens a searchable, paginated master directory with
  the same table columns and Add/Edit flow as Suppliers. The shared six-tab form
  covers identity, contacts and addresses, tax details, payment terms, bank
  accounts, and notes. The Receivables link opens balances, transactions,
  statements, and reviewed financial terms.
- Sales document registers use the Purchase work table and retain their existing
  document actions, route links, and server approval and posting rules.
- Sales migration `0005_customer_profiles` adds company-scoped encrypted profile
  storage. Existing customer IDs, codes, and accounting history stay linked to
  the canonical master. The financial account's default currency is assigned
  at creation. Profile payment terms remain distinct from reviewed credit and
  accounting terms.
- The local release passed the production build, generated API check, focused
  unit and PostgreSQL integration tests, and six live browser cases covering
  light and dark at 390, 768 and 1440 pixels. Relate browser screenshots and the
  migration backup to `tmp/customer-master-release/`. No stylesheet was retired.

## 2026-11-22 - Sales and Purchase form workflow

- Sales quotations, orders, deliveries, invoices and recurring bills share a
  native form and a Purchase-style editable line table. The table gives product,
  description, quantity, unit, price, discount and tax their own columns, with
  keyboard scrolling at narrow widths. The existing save and approval rules
  still apply to the Sales document types.
- Add Customer opens a dedicated page. Save and Cancel return to Customers,
  and the financial terms editor is available from that directory. The live
  customer API supports customer name and default currency on creation.
- Responsive browser checks cover adding and removing lines and other charges,
  save validation, customer save and cancel, and opening the Sales document and
  receipt forms. Evidence is under `tmp/sales-form-parity/`.

## 2026-11-20 - Sales form design aligned with Purchase

- The shared Sales document editor uses the Purchase-style action row, lifecycle
  labels, section spacing, and totals panel. The Sales receipt, financial draft,
  and prototype editors also use the shared work form surfaces and theme tokens.
- Add Customer and Add Supplier share the profile header, read-only code display,
  and action footer. Customer name and default currency save through the existing
  customer API. Financial terms and credit remain available through their existing
  review form. No stylesheet was retired.
- The focused Sales browser suite covers light and dark at 390, 768 and 1440px,
  customer save and cancel, receipt entry, and shared document editor routes.
  Screenshots are under `tmp/sales-form-design/final-browser/`. Representative
  failures in older Sales and Purchase browser suites also occurred on the
  previous release. Resume any wider browser-suite repair from the older company
  session and prototype-route fixtures.
- On 21 November, the Sales presentation changes were applied to the active
  operational release as a web-only build. All six browser cases passed on port
  3000. Release evidence is in `tmp/sales-form-live/web-3000-runtime.json` and
  `tmp/sales-form-live/browser-3000/`.

## 2026-11-20 - Persistent Sales integration released locally

- Normal quotation, order, delivery/return, invoice/credit, recurring, customer and
  receipt routes use generated APIs and canonical masters. Existing Sales cards,
  forms, tables and detail panels are preserved. Fixtures are confined to explicit
  `prototype:` references. Shell Sales badges and notices read actual activity.
- Added persistent Sales form/lookup/record/list/workspace and feature-owned
  activity, exact money and print helpers. Finance accepts a source focus and
  preserves its existing approval/posting workspace. Record Refresh exposes
  decisions made by another operator; settled invoices show their actual state.
- Browser acceptance exercises actual manufacturing stock into Sales and receipt
  to bank reconciliation. Evidence: `tmp/operational-sales-acceptance/` at
  1440/800/390 widths in light/dark. Desktop light and mobile dark were inspected;
  no document overflow or serious/critical Axe findings. A nested evidence-table
  wrapper was corrected and is covered by the final browser regression.
- Theme audit reports 137 view sources and zero direct font/colour exceptions.
  Monochrome browser print/PDF CSS is a deliberate export-only exception; normal
  interface colours and typography use shared semantic tokens. No legacy feature
  stylesheet is removed. These source counts do not establish route coverage.
- Safe release and current verification are recorded in
  `operational-integration-repair.md`; owner financial configuration remains pending.

## 2026-11-20 - Stock and actual manufacturing candidate checkpoint

Historical checkpoint below; its activation is completed by the combined release
recorded above and in `operational-integration-repair.md`.

- Added the API-backed Stock Movements & Valuation view and feature-owned setup,
  bounded lookup and actual-movement forms. Product on-hand and transfer state
  now display ledger results; approved manufacturing orders show actual issued
  batch/output progress. Existing layouts, links, permissions and master forms
  are retained. The shared table's keyboard-scroll option now also covers plain
  evidence tables with tools disabled. No stylesheet, font or palette was replaced.
- Real three-actor cookie-authenticated PostgreSQL/browser acceptance passes;
  the test asserts GL balance, WIP clearance, posted product quantities, reload
  persistence, six viewport/theme screenshots and no serious/critical Axe issue.
  Desktop/dark and mobile/light evidence was inspected at
  `tmp/posted-stock-acceptance/`. Table overflow stays within a keyboard-accessible
  region. The balance tab refreshes actual data after external workflow updates.
- Theme write/check reports zero direct feature-view font/colour exceptions
  across 135 view sources. The existing global artwork exception remains;
  source percentages do not prove coverage of every menu route.
- This candidate is not served on ports 3000/4000. Persistent Sales, the combined
  acceptance journey, business-copy migration rehearsal and owner configuration
  remain in the approved implementation plan. Retain the previous pinned runtime.

## 2026-11-20 - Purchase accounting setup access and readiness

- `purchase-accounting.tsx` now shows the actual missing company policy and all
  unlinked payment suppliers, disables preparation while prerequisites cannot be
  verified, and provides retry and a contextual link to existing full Accounting
  setup. `purchase-document-form.tsx` and the shell retain all existing routes
  and add the setup destination. Existing linked accounting remains reviewable.
- `multi-currency-workspace.tsx` no longer creates a financial supplier as a side
  effect of opening a bill. Explicit authorized adoption, Finance permissions,
  independent approval, posting, existing records and UI layout are retained.
  No stylesheet or shared control was retired; no palette or font was added.
- Theme write/check, production build, type checks, 1,637 unit tests, 43 database
  integration tests, 4 contract tests and 2 authenticated AP/AR browser journeys
  passed. Default-concurrency unit timeouts were resolved by a clean full rerun
  with two workers, without altering tests or timeouts.
- Actual-API screenshots at 1440, 820 and 390 pixels in light/dark themes are in
  `tmp/operational-integration-repair/evidence/`; desktop/light and mobile/dark
  were inspected. Source audits report zero direct feature-view font/colour
  exceptions; the existing global artwork exception remains. These source
  percentages do not establish coverage of every route.
- Port 3000 serves the verified pinned frontend. Remaining live configuration,
  commercial Sales and manufacturing/stock work is documented in
  [the repair handoff](operational-integration-repair.md). This batch does not
  establish complete ERP integration or owner accounting acceptance.

## 2026-11-19 - AP/AR financial readiness

- Extended the persistent financial workspace with reviewed payment terms,
  finite functional-currency customer credit, configuration readiness and bounded
  dimension selections. Added `party-financial-setup.tsx` using existing shared
  controls. New purchase bills can inherit reviewed supplier defaults; explicit
  manual dates and existing saved document terms remain intact.
- Preserved routes, company control-account policy, posting/approval permissions,
  original create/setup forms and existing layout order. No legacy stylesheet
  was retired. Mobile, Manufacturing and Fleet navigation stays hidden.
- Theme audit write/check: zero direct feature-view font or colour exceptions
  across 134 view sources. The existing application-wide artwork exception remains
  in `global-theme-audit.md`; these source percentages do not represent every menu.
- Authenticated real-API screenshots at desktop 1440, tablet 820 and mobile 390
  in both themes were captured under
  `tmp/ap-ar-readiness-phase2/evidence/financial-setup-*.png`. Desktop/light and
  mobile/dark captures were inspected. Setup forms fit narrow widths; no theme
  overrides or separate palette were added.
- Unit suite: 1,630 passed; financial PostgreSQL suites: 266 passed; contracts:
  27 passed. Required AR/AP browser journeys: 2 passed; existing multi-currency:
  2 passed; manual/CSV/Excel reconciliation: 3 passed. Production web build and
  source/type/drift/catalogue/theme checks passed. Final release evidence and
  business configuration prerequisites are in
  [the AP/AR handoff](ap-ar-readiness-phase2.md).

## 2026-11-19 - Stabilization runtime alignment

- Activated the compatible accounting/canonical-party API and existing approved
  frontend together. Supplier selection and the hidden Mobile, Manufacturing and
  Fleet entries are retained; no presentation classes or styles were changed.
- Full unit suite: 1,625 passed; financial database suites: 237 passed; contracts:
  26 passed. Type/build, drift/catalogue, targeted lint, theme and diff checks
  passed. Real-response desktop/mobile login checks passed; served scripts match
  the pinned release. Captures: `tmp/stabilization-phase1/live-login-*.png`.
- Current startup and remaining AP/AR acceptance prerequisites are documented in
  [the stabilization handoff](integration-stabilization-phase1.md). The earlier
  navigation-only runtime below is superseded by this matched release.

## 2026-11-19 - Mobile module hidden

- Added Mobile to the existing hidden-module list. Sidebar navigation and global
  search omit it; registered pages, deep links, permissions and feature code remain
  intact. No views or styles changed or retired.
- Verified: all 12 shell navigation tests, `npm.cmd run catalogue:check`,
  `npm.cmd run build:web`, `git diff --check` and theme audit write/check passed.
  Initially only the workspace build was updated; port 3000 still used the older
  production output. Reproduced the visible Mobile menu in Chromium, then built
  and activated a navigation-only release from the deployed HEAD source. The
  live port 3000 browser check now confirms Mobile is absent and its deep link
  remains available (API requests intercepted; no business-data writes). Runtime
  helper and evidence: `tmp/mobile-navigation-release/`. API/database unchanged.

## 2026-11-19 - Canonical supplier selection in financial workspaces

- `multi-currency-workspace.tsx` now links company suppliers through a bounded,
  authorized API directory with name/code search, loading/error/retry behavior and
  a read-only selected name. Existing forms, routes, shared controls, permissions,
  posting flows and explicit sample Sales routes are preserved. No styles retired.
- New financial suppliers get an audited inactive Purchasing profile; vendor
  activation still uses the existing authorized editor. API metadata exposes the
  canonical reference/status without altering financial IDs or posted history.
- Verified: 51 focused UI/unit tests, 138 database integration tests, 26 contract
  tests, two authenticated Chromium scenarios, type checks, targeted lint,
  production web build, diff checks and theme audit write/check. Zero direct
  feature-view font/color exceptions. Desktop/tablet/mobile light/dark captures
  are in `tmp/multi-currency-evidence/canonical-supplier-*`; desktop light and
  mobile dark were visually inspected.
- Business-data preflight, legacy identity decisions and release activation remain
  separate. See [canonical business-party handoff](canonical-business-parties.md).

## 2026-11-19 - Fleet menu simplification

- Hid Fleet Command Centre, Vehicles & Drivers, Assignments & Dispatch, Fuel &
  Road Costs, Maintenance & Components, Compliance & Incidents, and Cost,
  Controls & Reports with the existing group visibility setting. Vehicles,
  Drivers, Fuel, Maintenance and Fuel Efficiency remain visible. All 38 hidden
  prototype page destinations remain registered; no styles or workflows changed.
- `node --import tsx tmp/verify-fleet-navigation.mjs` passed for visible entries
  and every preserved deep link. Regenerated the navigation manifest and passed
  `npm.cmd run catalogue:check`. `npm.cmd run build:web`, all 12 shell navigation
  tests, `git diff --check` and theme audit write/check passed. No browser
  appearance check was performed for this configuration-only change.

## 2026-11-19 - Manufacturing menu simplification

- Hid Product Engineering, Planning, Production and Exceptions & Cost using the
  existing group visibility setting. Bill of Materials, Production Planning and
  Manufacturing Orders remain visible. All 16 prototype destinations and their
  deep links are preserved; no feature styles or business workflows changed.
- Shell navigation tests passed (12 tests); `node --import tsx
tmp/verify-manufacturing-navigation.mjs` verified the three visible entries and
  all preserved prototype deep links. `npm.cmd run build:web`, catalogue check
  (after regenerating the manifest), and `git diff --check` passed. Theme audit
  write/check passed with no feature-view font or colour exceptions.
  Browser appearance was not rechecked
  for this configuration-only change.

## 2026-11-19 - Sign-in and organisation setup

- Existing accounts go through company selection after sign-in and open the ERP
  once a company is selected. The Create an account link opens Organisation Setup
  at `/register`. Registration still validates the form locally because account
  provisioning is deferred in this environment.
- The root and compatible release production builds, focused ESLint, theme audit,
  and both account-entry browser tests passed. On the active local release,
  Shoaib signed in and opened the ERP after choosing a company. Organisation Setup
  opened through the registration link at widths of 390, 768, and 1440 pixels.
  Browser evidence is in `tmp/login-recovery/account-entry-verification.json`.
  This routing change requires no further UI migration.

## 2026-11-19 - Integration of the ERP branches on main

- Integrated Fleet and Manufacturing workspaces, the shared module presentation,
  and the Administration and Sales view updates. Retained the Budget and regional
  Tax routes, the persistent Sales currency routes, the Purchase Returns menu,
  and Banking navigation guards. Manufacturing prototype pages still use their
  existing stylesheet.
- The security migration chain retains Budget at 0024, Fleet at 0025, and Super
  Admin permission synchronization at 0026. Manufacturing permissions now run
  at 0027. The main migration chain was verified from a fresh database and from
  a database with Budget at 0024. A database whose 0024 entry is already
  `manufacturing_permissions` needs a separate reconciliation before deployment.
- TypeScript, the Next.js production build, the generated API and catalogue
  checks, the theme audit, 1,621 unit tests, 26 contract tests and 70 focused
  PostgreSQL integration tests passed. Chrome completed the Manufacturing BOM, planning, conversion
  and approval workflow at widths of 1440, 768 and 390 pixels against an isolated
  API and database. The browser run covered Manufacturing.
- The full-repository formatting check still flags inherited files. The focused
  formatting and lint checks for the migration, readiness and test updates
  passed. Resume any broader UI review from the resulting main branch.

## 2026-11-18 - Temporarily hidden workspace modules

- Owner-requested navigation hiding for Operations, Quality, CRM, Projects,
  Resources, Support, Expenses, Documents, Portals, Migration, Approvals,
  Configuration, Notifications, Integrations and (by follow-up request) Audit.
  A single navigation policy in
  `app/shell/config/module-access.ts` filters sidebar modules and global-search
  pages/records. Existing routes, data, API authorization and module-specific
  approval workflows remain unchanged. This is menu visibility, not access revocation.
- Preserved the top-bar notification bell, popup and full-centre link; the bell
  also remains visible below the small-screen breakpoint. No font, colour or
  stylesheet was introduced or retired. Other module menus remain available.
- Tests: `npm.cmd run test:unit -- tests/unit/prototype-shell-navigation.test.tsx
tests/unit/administration-workflow.test.ts` passed (28 tests). The shell test
  isolates its company selector because the real selector requires SessionProvider.
  The initial broader run also included the unchanged bank-reconciliation shell
  test, whose fixture still fails with `SessionProvider is missing`; that separate
  test was not modified or represented as passing.
- `npm.cmd run typecheck`, focused ESLint, theme audit `--write`/`--check`, and
  `git diff --check` passed. Production `npm.cmd run build:web` passed with
  `NEXT_DIST_DIR=tmp/budget-navigation-build` in the staged release. Only the web
  process was refreshed; the API/database were neither changed nor restarted.
  Live build `mBo6zUcOA-1lD8yxavpFH` and all 17 referenced scripts were verified,
  together with API database/Budget readiness and unauthenticated-request denial.
  Runtime/rollback evidence: `tmp/budget-deployment/runtime.json` and
  `tmp/navigation-visibility/previous-runtime.json`. No authenticated visual
  browser pass was performed for this visibility-only change.
- Audit follow-up is live as build `dB-vr37IPqqHqBb9JREoO` from
  `tmp/budget-audit-navigation-build`. The same 28 focused tests, focused lint,
  theme audit, formatting/whitespace checks and production build passed. Served
  build identity, all 17 scripts and API readiness were reverified. Audit routes,
  records and permissions and the top-bar notification entry remain intact.

## 2026-11-18 - Budget submenu workflow layouts

- Corrected excessive reuse of the Budget workspace template: each of the eleven
  existing menu IDs now leads with its own workflow. Dashboard planning/review
  panels, best/expected/worst scenario columns, the model library, allocation
  workbook, import stages, approval queue, forecast register, purchase ledger,
  spending availability, variance analysis and report catalogue have distinct
  content and actions. Filters and summary measures appear only where relevant.
- Added a compatible server-side version-kind filter for scenario/forecast lists
  and their pagination totals; source-version choices remain available separately.
  Preserved PostgreSQL persistence, permissions, approvals, accounting rules,
  imports/exports, navigation IDs and existing shared controls. Fixed generated
  version success messages across navigation and themed report/drill controls.
- Verification: 26 Budget management/control integration tests, three contract
  tests and the isolated authenticated browser workflow passed. The browser run
  covers empty states across eleven menus, persisted allocations, independent
  approval/self-approval denial, scenario creation, models, Excel import/export,
  forecast creation and read-only access. Desktop/tablet/mobile and light/dark
  evidence remains under `tmp/budget-evidence/`, including `page-*-desktop.png`
  and `page-*-mobile-dark.png`. Visual confirmation resolved the dark report
  button inheritance issue; the mechanical layout detector reported no findings.
- No new or retired stylesheets, dependencies, database migrations, role grants,
  financial postings or seeded business records are part of this correction.
  The existing company setup and deliberate control-activation requirements below
  still apply.
- Final checks passed: `npm.cmd run typecheck`, focused Budget ESLint,
  `npm.cmd run api:check`, theme audit `--write`/`--check`, `git diff --check`
  and the staged production `npm.cmd run build:web` with
  `NEXT_DIST_DIR=tmp/budget-page-layout-build`. The already authorized API/web
  refresh is complete; live build `6SpS7WCw_QWMn8UhkeXf_` serves all 17 referenced
  scripts and the dedicated page components. Live PostgreSQL reads passed for
  both existing companies; unauthorized-company access and unauthenticated API
  requests remain denied. Evidence: `tmp/budget-deployment/layout-http-verification.json`,
  `database-verification.json`, and `runtime.json`; the prior build is retained.

## 2026-11-18 - Connected Budget Management

- Replaced the eleven Budget & Planning prototype renderers with dedicated
  PostgreSQL-backed views. Preserved both menu groups and every page ID. Added
  compact fiscal allocation grids, dimension/account filters, models, scenario
  comparison, forecasts/EAC, workflow, transfer/exception decisions, commitment
  availability, variance commentary and real XLSX/CSV import/export.
- Added strict contracts/OpenAPI/generated client, `/api/v1/budget`, company
  authorization, independent approvals, immutable versions/audits, idempotent
  mutations and optimistic concurrency. Budget migrations 1-3 run after
  procurement/HR; Security 24 defines scoped permissions without implicit grants.
  Existing unmanaged allocations are preserved and explicitly reported.
- Purchasing now accepts expected spending periods and dimensions. Approved
  order commitments are separate from GL actuals; partial bill recognition and
  reversal adjust exposure atomically at the shared posting boundary. Settlement
  never recognizes an expense again. Warning/approval/block modes are explicit,
  and warning feedback is retained in Purchase audit replay results.
- Verified real save/reload, independent approval and denied self-approval,
  revisions, model application, XLSX preview/commit/reload, forecast/EAC, all eleven
  routes, read-only roles, and light/dark desktop/tablet/mobile layouts through
  the isolated browser harness. Evidence: `tmp/budget-evidence/`. The expanded
  browser run exposed and fixed a multipart boundary limit that rejected a valid
  single-file upload. The harness now preserves `next-env.d.ts` when cleaning up
  its own temporary Next output.
- Database coverage includes exact allocations, stale edits, retries, parallel
  code allocation, current grants, non-owner tenant/company RLS, approval history,
  balanced transfers, rolling forecasts, posted/reversed actuals, partial purchase
  recognition, rollback of blocked posting, competing approvals, source-bound
  exceptions across expected spending years, warning audit feedback and independent
  commitment closure. Reconciliation replays recognition/reversal history once;
  transfer authority checks all matching pools beyond the display page. Fresh
  and upgrade source migration tests pass. Budget contracts, arithmetic, workbook
  safety and affected purchase/posting/parser regression tests pass.
- Theme audit: 132 feature view sources, zero direct font/colour exceptions; this
  counts sources, not menu screens. The existing monochrome HR print exception
  remains. All new presentation uses shared typography, semantic tokens and
  Tailwind/shadcn controls; no feature stylesheet was added or retired.
- Production build: `NEXT_DIST_DIR=tmp/budget-verification-build-20261118` with
  `npm.cmd run build:web` passed; typecheck, focused ESLint, formatting, API and
  catalogue checks and diff whitespace checks passed. The pre-existing Purchase
  Returns menu expectation in `purchase-workflow.test.ts` remains separate.
- Local activation completed after explicit owner approval: rehearsed source
  migrations applied, API/web switched to `tmp/budget-deployment/source`, and 16
  Budget permissions added to the existing administrator policy for its two
  existing companies with a security audit. Runtime readiness reports both
  database and Budget healthy. Served build and actual-company Budget repository
  reads were verified; existing table data was preserved. Controls remain
  disabled/unconfigured until an approved baseline and policy are activated and
  legacy exposure is reconciled. No budget or financial journal was seeded.
  The first company has 12 fiscal periods/136 eligible accounts and four approved
  purchases awaiting reconciliation; the second still needs fiscal periods and
  chart accounts. Safe resume: `tmp/budget-deployment/runtime.json` and the
  implementation plan; isolated acceptance continues to use disposable PostgreSQL.
  Interactive reconciliation is limited to 2,000 purchase documents and 2,000
  recognition/reversal journals; larger legacy datasets need a scoped migration
  before activation. No UI stylesheet was added or retired.

## 2026-11-18 - Regional tax configuration across source modules

- Extended Accounting > Taxes with a company tax settings panel, supplier/customer
  labels and visibility switches, tax reporting year end and a region master.
  Added GST/ADT/FED/WHT/GST Withheld category filters, region and print-label
  fields, separate base/additional rate inputs and a searchable shared region
  selector. Retained existing tax create/edit/status/history, bounded account
  search and register pagination. No stylesheet or palette was added or retired.
- Source modules use effective-date and party-filtered definitions. Purchase
  lines, charges, supplier withholding and customer Accounting documents consume
  the same configuration. Asset-category purchase lines now accept governed
  Fixed Assets recoverable definitions through approval and real GL posting;
  ordinary lines and charges remain limited to Purchases definitions. Payroll
  continues through the shared resolver and explicit deduction/basis bindings.
- Added Finance migration 41 for company regions, immutable configuration
  revisions and definition metadata. Existing rate remains the combined applied
  percentage; additional rate is an included portion, not a second application
  or a compounded tax. Server authority, exact arithmetic, code allocation,
  idempotency, optimistic versions, audit, RLS and source posting controls remain.
  No live rates, permission grants, journals or fiscal periods were changed.
- Verified `npm.cmd run typecheck`; focused ESLint over every changed application,
  contract, API and test file; `npm.cmd run api:check`; tax unit tests (6), tax
  contract tests (2), tax management/payroll integration tests (17); and the
  complete isolated tax browser workflow. Browser checks cover settings save and
  reload, seven reference regions, searchable regional FED creation and editing,
  read-only access, existing history/status workflows, and light/dark desktop,
  tablet, mobile and landscape form bounds. Screenshots in
  `tmp/tax-management-evidence/` and `tmp/tax-layout-evidence/` were inspected.
  The first browser run exposed a missing label association on the additional
  rate input; moved its help into the shared field hint and reran successfully.
- Theme audit write/check: 131 feature view sources, zero direct font or colour
  exceptions; the existing monochrome HR print exception remains. This is a
  source audit, not a percentage of menu screens. Build output is isolated in
  `tmp/tax-configuration-20261118-build`. The supplied reference is adapted to the
  global ERP font and semantic light/dark tokens.
- Final verification commands passed:
  - `npm.cmd run test:unit -- tests/unit/tax-management.test.ts` (6).
  - `npm.cmd run test:contract -- tests/contract/tax-management.test.ts` (2).
  - `npm.cmd run test:integration -- tests/integration/tax-management.test.ts tests/integration/tax-payroll-posting.test.ts` (17).
  - `npm.cmd run test:e2e:taxes` (1 complete workflow, 41.7 seconds).
  - `npm.cmd run typecheck`, `npm.cmd run api:check`, focused `npx.cmd eslint`,
    `node scripts/audit-ui-theme.mjs --write` / `--check`, `git diff --check`.
  - `npm.cmd run build:web` with `NEXT_DIST_DIR=tmp/tax-configuration-20261118-build`.
- Rollout: apply the additive Finance 41 migration through the existing source
  migration workflow, then deploy/restart API and web together. Verification used
  disposable databases; the shared running database and services were not
  migrated or restarted. Existing company administrators can then save regions,
  labels and actual company/module-specific rates. Tax reporting year end does
  not replace the separately governed Finance fiscal calendar.

## 2026-11-18 — Purchase accounting bridge and connected reports

- Added the compact accounting panel inside the existing Purchase details/form,
  source-focused Finance review, and read-only Purchase-owned Bank outgoing rows.
  No duplicate Bank voucher or payment-entry workflow. Reports use existing shared
  controls and keyboard-scrollable WorkTable; no feature stylesheet was added or
  retired. Journal review names nominal accounts without a Dimensions column.
- Fifteen previously prototype report routes now use company-scoped persistent
  adapters. Existing live Supplier Statement/Ageing and financial reports remain;
  seventeen Purchase/Bank/Supplier report routes were checked. Full-filter CSV,
  print-page disclosure and focus/visibility revalidation use real API data.
  Missing quotation/quality/comparable-price evidence is explicit, not fabricated.
- Preserved server authorization, maker/checker, source and operation versions,
  idempotency, AP/control reconciliation, posting atomicity, reversal and native
  currency rules. Required supplier linking is manual Finance setup. Existing
  Purchase payments remain unposted; no roles, login or fiscal periods changed.
- Passed 81 integration tests across five suites, five focused unit tests,
  23 contract tests and 11 Bank payment/reconciliation database-security tests.
  Full typecheck, generated API check, touched-file ESLint, theme write/check,
  production build and diff check passed. A stale test fixture was corrected to
  provide its required reconciliation date; production constraints were retained.
- Preview browser evidence: 29 checks, all seventeen routes, twelve light/dark
  desktop/tablet/phone cases at 1440/768/390px, zero scoped Axe violations, page
  errors or business writes. CSV, print and focus refresh passed. Real Purchase,
  Bank and July–June calendar data remained identical. Private screenshots and
  results: `tmp/purchase-bank-integration/preview-browser-verification.json`.
  A final visual check replaced the generic “Unposted” label for aggregate rows
  without a single linked journal with an em dash.
- Theme audit covers 131 feature view source files with zero feature font/colour
  exceptions; it is not a claim about all menu routes. Source is complete. Local
  business activation remains pending the renewed release-scope clarification;
  verify the final candidate after activation before marking the release live.

## 2026-11-17 - Compact Journal workspace and review tables

- Compacted the register, manual editor, detail, approval/final review, reversal,
  recurring template editor and generation history. Journal-owned control sizing
  is 32px, field gaps and table padding are smaller, and both drawer families use
  the available width. Shared ERP controls and stylesheets are unchanged.
- Register filters respond to their container width. The reference search no
  longer collapses beside fixed-width selects and dates. Existing server filters,
  local table tools, pagination, display precision and actions remain available.
- Removed Dimensions headers/cells from detail and shared approval/reversal line
  tables, including posted/reversed detail. Persisted dimensions and conditional
  required inputs beneath the nominal selector remain intact. No approval,
  final-review, validation, permission, idempotency or posting rule changed.
- Recurring fields now have associated labels. Read-only line tables provide a
  named, keyboard-focusable scroll region at narrow widths; the narrowly scoped
  lint exception documents this WCAG keyboard-scrolling requirement.
- Passed 40 focused unit tests and all 10 expanded Chromium cases at
  1440/768/559/390/320px in light/dark, covering manual, detail, approval, posted
  detail, reversal and recurring forms. Final checks found no Axe violations,
  form overflow or business writes. Initial checks exposed the legacy control
  height, tablet action width, recurring labels and keyboard scrolling, now fixed.
- Root and compatible production builds, typecheck, changed-file lint, browser
  test formatting, theme write/check and diff check pass. The compatible build
  emits 15 generated-cache CSS optimizer warnings; source font/palette exceptions
  remain zero. Journal non-render statements in 15 functions are unchanged.
- Six real-data preview and six live cases passed with unchanged Journal/Bank data and all
  twelve FY July 2026-June 2027 periods still Open. Private browser/release
  evidence is in `tmp/journal-compact/` and `tmp/journal-layout-evidence/`.
- Active compatible frontend: `tmp/journal-compact-final-build`, ID
  `2c4YRsVHQ5beFK1oeIEs_`, web 18488. API 25556 and its schema are unchanged.
  The local launcher now checks an exclusive loopback socket instead of stale
  Windows Listen rows with OwningProcess=0. No migration, permission grant,
  journal posting, balance change or worker startup accompanied this UI release.
- Commands: `npm.cmd run test:unit -- tests/unit/finance-journals-workspace.test.tsx tests/unit/manual-journal-actions.test.ts tests/unit/journal-posting-status.test.tsx`;
  `playwright.cmd test tests/e2e/finance-journal-layout.spec.ts --workers=1`;
  `npm.cmd run build:web` in root and compatible release; `npm.cmd run typecheck`;
  changed-file ESLint; `node scripts/audit-ui-theme.mjs --write` and `--check`;
  browser-test Prettier check; `git diff --check`. Existing Markdown formatting
  warnings were also confirmed on HEAD; unrelated document formatting is retained.

## 2026-11-17 - Journal and Bank reliability repair

- Added a feature-owned posting-status notice to the existing Manual Journal,
  detail and approval views. Submitted badges now say Awaiting approval; the
  notice explains actual period blockers and unposted ledger/Bank effects.
  No duplicate form, refresh button or CSS file.
- Added a company/date read-only Journal eligibility API using existing currency/
  period authority. Approval refreshes eligibility; posting retains its atomic
  checks. Validation, final review, permissions, self-approval, idempotency, draft
  save and recovery of existing submitted records are preserved.
- SQL date projections preserve Journal/recurring dates, posting commands,
  recurring generation and Bank last movement. The template insert supplies its
  required creation timestamp. No historical data rewrite or worker startup.
- Passed 65 focused unit tests; 7 OpenAPI contract tests; the expanded 2-test
  Journal suite under UTC and Asia/Karachi; and all 10 Chromium cases across
  light/dark at 1440/768/559/390/320px with zero Axe violations. The first browser
  pass found low contrast from destructive description opacity; the new notice
  now uses semantic foreground text and passed the confirmation.
- Both production builds, typecheck, changed-file lint, helper/new-test formatting,
  contract generation/check, theme write/check and diff check pass. The compatible
  build reports 14 generated-cache CSS optimization warnings. No new source font/
  palette exception. Evidence: `tmp/journal-bank-reliability/` and
  `tmp/journal-layout-evidence/`.
- Real-API acceptance passed 12 preview and 12 live company/theme/width cases:
  unchanged Journal versions/amounts/states, corrected displayed dates, fresh Bank
  reads on return, fiscal defaults, no overflow/page errors and no business writes.
  July-June and November Soft Closed remain unchanged.
- Active compatible build: `tmp/journal-bank-reliability-build`, ID
  `PSy2nsWoHy5j9KLDht-ZH`; API 25556, web 29416. No migrations. Purchase/AP, stock
  and Sales integration work remains in `2026-11-17-integration-audit.md`; the
  broader Purchase/Asset rollout remains pending.

## 2026-11-17 - Journal approval feedback and July–June defaults

- Repaired the apparent inactive Approve & Close action. It remains clickable
  outside pending requests and validates line descriptions, dimensions, balance,
  explicit final review and override reasons together. Errors are visible and
  focused in the drawer. No confirmation is implied by clicking the button; the
  existing mutation helper, permissions and posting rules remain unchanged.
- Removed the hardcoded January proposal from Finance fiscal setup. Stored company
  calendars determine the next year, and initial setup supplies the first-year
  month. With neither source, the proposal remains empty. The calendar covering
  today is selected by default; explicit selections and typed proposals remain.
- Live inspection confirmed the current company year already spans 1 July 2026
  through 30 June 2027. November is Soft Closed independently of that year range.
  No dates or period statuses were changed; reopening November awaits the owner's
  explicit choice. Organisation setup remains the existing browser prototype
  preference for first-year proposals; persisted calendars remain API authority.
- Passed 55 focused tests using `npm.cmd run test:unit -- tests/unit/finance-fiscal-defaults.test.ts tests/unit/finance-fiscal-periods.test.tsx tests/unit/fiscal-calendars.test.ts tests/unit/manual-journal-actions.test.ts tests/unit/finance-journals-workspace.test.tsx`.
  All 10 `playwright.cmd test tests/e2e/finance-journal-layout.spec.ts --workers=1`
  cases passed, including clickable approval, focused errors, dimensions and Axe
  at five light/dark widths. Both production builds, typecheck, changed-file lint,
  helper/new-test/browser-test formatting, theme write/check and diff check pass.
  The compatible build retains its 13 generated-cache CSS optimizer warnings.
- Active compatible frontend: `tmp/journal-repair-build`, ID
  `yzUiqCrb20qKW2veAAgcw`. Private evidence: `tmp/journal-repair/`.
  Read-only preview and live acceptance each passed 12 company/theme/width cases
  plus real fiscal-year default checks, with zero Axe violations, overflow, page
  errors or business writes. Routine guarded startup remains healthy.
  No API/schema/credential changes, synthetic business records or live postings.
  Preserve the Purchase currency repair and the pending Purchase/Assets boundary.

## 2026-11-17 - Compact Manual Journal and governed actions

- Updated the existing Finance Journal drawer/shared editor. Removed the Required
  Dimensions column and empty placeholders; required inputs remain beneath the
  nominal selector. Five desktop columns and responsive line cards retain exact
  amounts, dimension/account-change validation and Add/Remove behavior. Local
  header margin resets, smaller gaps/padding and totals reduce empty space.
- The manual footer contains only Save Draft and Approve & Close when permitted.
  Retained close/Escape and unsaved guards; active requests block drawer closure.
  Draft deletion moved to a detail disclosure with its existing capability,
  reason and confirmation. `manualJournalActionVisibility` and the workspace's
  optional `actionVisibility` prop control presentation without granting authority.
- The Finance-owned action helper saves current edits, submits the returned
  version and uses server capabilities for approval. Final confirmation and
  administrator reasons remain required; other preparers receive Awaiting approval.
  IDs, versions and idempotency keys survive partial failures within the editor;
  uncertain requests lock editing for retry. Newer unreviewed revisions cannot be
  posted. Failed actions remain visible in the drawer, with entered lines retained.
- Passed 42 focused tests using `npm.cmd run test:unit -- tests/unit/manual-journal-actions.test.ts tests/unit/finance-journal-form.test.ts tests/unit/finance-journals-contracts.test.ts tests/unit/finance-journals-workspace.test.tsx`.
  The existing two finance staging-hardening integration tests also passed using
  the isolated `tsx tmp/manual-journal/verify-finance.ts` harness. Its fresh database
  needed EUR adoption from the reference catalogue; no business database was used.
- Passed all 10 cases in `playwright.cmd test tests/e2e/finance-journal-layout.spec.ts --workers=1`
  with an existing preview server. Updated stale session/company-directory fixtures;
  the missing directory initially opened a topbar error that blocked tablet clicks.
  Final coverage includes dimensions, line editing, validation, close guard and Axe
  at 1440/768/559/390/320px in light/dark. Real-data preview checks passed 12
  company/theme/width cases without business writes or page errors.
- Both `npm.cmd run build:web` production builds passed with isolated outputs.
  The compatible build retains 13 generated-cache CSS optimizer warnings; the root
  build had none. `npm.cmd run typecheck`, touched-file ESLint, helper/new-test/E2E
  formatting, theme audit write/check and `git diff --check` passed. No CSS retired,
  API/contract/schema/credential changes, new dependencies or live postings.
- Active compatible web build: `tmp/manual-journal-compact-build`, ID
  `7nVCXi48nkj28-5O0D4op`. The API retains the Purchase currency context repair;
  the Bank/Inventory layouts and pending Purchase/Assets rollout boundary remain.
  Private browser/release evidence: `tmp/manual-journal/`; browser regression
  screenshots: `tmp/journal-layout-evidence/`. Use the guarded startup runbook.
  Live acceptance also passed all 12 cases with unchanged login, zero Axe
  violations/outer overflow and zero business writes/page errors. The existing
  API process and guarded routine-start health checks remain healthy.

## 2026-11-17 - Purchase currency fetching

- Repaired the existing shared Procurement options source: transactions now supply
  authenticated user context alongside tenant context. Company-currency RLS had
  correctly returned no rows when the user setting was missing. No form, currency
  list, permission, API contract or accounting calculation was duplicated/changed.
- Reproduced the empty list with a failing restricted-role integration test, then
  passed all 31 tests in `npm.cmd run test:integration -- tests/integration/procurement-workflow.test.ts`.
  The regression covers company/user/tenant denial and settings cleared after
  commit/rollback on a reused connection. An initial full run timed out in fixture
  setup; the isolated retry passed. All fixture mutations use disposable databases.
- `npm.cmd run test:unit -- <eight tests/unit/purchase-*.test.ts[x] files>` passed
  85 of 86 tests. The existing workflow-navigation expectation omits Purchase
  Returns and fails independently of this backend-only change; it remains unchanged.
  Root and compatible `npm.cmd run build --workspace @nexora/api`,
  `npm.cmd run typecheck`, changed-file ESLint, integration-test Prettier check and
  `git diff --check` passed. No frontend source changed or web rebuild was needed.
- Live read-only acceptance covered both companies, five document forms, both
  payment forms and supplier currency options. Purchase currencies now match the
  existing Inventory options: USD/AED/PKR and USD/PKR respectively. Base-first
  defaults and bank-derived payment currency remain; login succeeds unchanged.
  No business writes or page errors occurred. Evidence: `tmp/purchase-currency/`.
- Applied only this context repair to the compatible API source and compiled it.
  The guarded API restart retained the compact Bank/Inventory web build, database
  schema and credentials; readiness and routine-start health checks passed.
  Keep the separate Purchase/Assets extension rollout pending as before.

## 2026-11-17 - Compact Bank menus and linked pages

- Applied the approved Inventory density to all seven Bank menus and existing
  linked entry/detail pages. A feature-owned layout, enabled only on Bank routes,
  resets legacy margins, uses 18px headings, reduces panel/form gaps to 12px,
  and gives directory controls 36px heights and rows 6px vertical padding.
  Balance summaries are smaller; editable transaction controls retain their sizes.
- Preserved handlers, API contracts, permissions, lifecycle states, calculations,
  global company selection and existing login. AST comparison of the 19 modified
  existing source files confirms presentation-only differences. No business records
  were written, migrations applied or CSS files retired. Revaluation headers now
  use matching semantic colours; wide Bank tables use existing keyboard scrolling.
- Passed 96 unit tests across 16 files and all 30 Bank Chromium tests. Browser
  fixtures now include the current active-company contract and Transfer date field.
  Real-data preview checks covered both companies' seven menus and 26 linked
  pages. The final 42 light/dark desktop/tablet/mobile cases have no outer overflow:
  41 passed Axe immediately, and the remaining Reconciliation tablet case passed
  after its finite button transition settled. Original findings remain in evidence.
- Root and compatible production builds, typecheck, touched-file ESLint,
  helper/header/test formatting, theme audit write/check and diff check pass.
  Compatible build emitted 13 generated-cache CSS optimization warnings; the root
  build had none. Whole-Bank lint also found 10 pre-existing label warnings in the
  unchanged batch-entry, reconciliation-worksheet and historical statement files.
- Active compatible frontend: `tmp/bank-compact-final-build`, ID
  `JXLcwu_wh60i_uKqRhsdf`, inside `tmp/units-of-measure/release/source`.
  The existing API and schema remain. Local evidence: `tmp/bank-compact/`, including
  presentation proof, browser reports and the settled accessibility confirmation.
  Live acceptance passed unchanged sign-in, all seven menus, payment/receipt/
  transfer entry navigation and isolation from Inventory; no business writes or
  page errors occurred. The guarded routine starter also passed its health check.
- Reproduction commands: `npm.cmd run test:unit -- <tests/unit/banking-*.test.tsx>`,
  `playwright.cmd test tests/e2e/bank-compact-forms.spec.ts tests/e2e/bank-transfer-menu.spec.ts --workers=1`
  with `PLAYWRIGHT_USE_EXISTING_WEB=true` and `PLAYWRIGHT_BASE_URL=http://127.0.0.1:3219`,
  `npm.cmd run build:web` (isolated root and compatible output directories),
  `npm.cmd run typecheck`, `eslint <changed TS/TSX files>`,
  `prettier --check <helper/header/two browser specs>`,
  `node scripts/audit-ui-theme.mjs --write`,
  `node scripts/audit-ui-theme.mjs --check` and `git diff --check`.
- Safe resume: retain these compact Bank/Inventory layouts and use the guarded
  starter in the local runbook. The separate Purchase/Assets rollout remains pending.

## 2026-11-17 - Compact UOM, Warehouse and Stock Transfer

- Extended the approved Products density to the existing Inventory operations and
  UOM views. Headers wrap titles/descriptions/actions together, filters use 36px
  controls, and browser heading/paragraph margins are reset locally. Table cells
  use 6px vertical padding; UOM names and codes share a wrapping line.
- Tightened the converter and existing UOM/Warehouse/Transfer form headers and
  field gaps. Kept every field, handler, error/loading/empty state, permission,
  server query, pagination action, exact conversion and draft-only safeguard.
  Row actions retain visible focus and a minimum 24px target. No CSS retired.
- Passed 26 unit tests, all 13 Inventory Chromium tests, repository typecheck,
  touched-file ESLint, view/test formatting, theme audit write/check and diff check.
  Browser regressions now check operation header/action alignment, table padding,
  compact UOM row height, and Axe in both operation directories at all six
  light/dark width combinations. Both production web builds pass; the compatible
  build retains its existing 11 generated-cache CSS optimization warnings.
- Compatible build: `tmp/inventory-compact-build`, ID
  `ubDuowtqa_Hc7dfYfoMUU`, in `tmp/units-of-measure/release/source`. Frontend
  only; the existing API process, schema, credentials and business records remain.
  Previous build/artifacts are retained. Live evidence: `tmp/inventory-compact/`;
  isolated browser evidence remains in `tmp/inventory-operations-evidence/`.
- Live acceptance: unchanged real login, all three creation forms in both companies,
  kg/gram conversion and 18 page/theme/width cases (1440/768/390px) pass with zero
  Axe violations or outer overflow. No synthetic business records were saved.
- Safe resume: retain the compact Inventory layouts and use the current guarded
  compatible starter from the local runbook. Purchase/Assets rollout stays separate.

## 2026-11-17 - Products spacing and card size follow-up

- Corrected inherited browser margins on Products headings, descriptions, result
  counts and price details; Tailwind Preflight remains intentionally disabled.
- Title, description and actions share a compact wrapping row. Filters use 36px
  controls and smaller gaps. Desktop cards stay 224px wide and wrap; phone cards
  fill the available width. The existing live product measures 224 x 118px on
  desktop, with 40px from the filter bottom to the first card.
- Preserved real product data, Add New/detail navigation, filters, grid/list modes,
  pagination, permissions, currency setup and global company behavior. No API,
  schema, credentials, financial calculations or stylesheets changed.
- Verification: four Products unit tests and all 13 Inventory Chromium tests pass.
  Existing responsive regressions now enforce smaller card dimensions, compact
  result spacing and desktop title/action alignment. Theme tests initialize the
  saved preference before rendering. Six live light/dark width checks pass Axe
  and document-overflow checks; Add New works in both companies, unchanged login
  succeeds and Unit of Measure conversion remains available.
- Typecheck, touched-file ESLint/Prettier, theme audit write/check and diff check
  pass. Tracked and compatible production web builds pass; the latter retains
  its existing 11 generated-cache CSS optimization warnings.
- Browser evidence: `tmp/products-compact/` and the existing Inventory E2E
  evidence folders. Localhost now serves build `xjdFtz8TEJaJvK1GNm_8w` from
  `tmp/products-compact-build` inside the current compatible source. The API
  process is unchanged. Guarded startup reads this build from the runtime
  manifest; the previous build remains available.
- Safe resume: keep this compact layout and use the current compatible starter
  in the local runbook. Any future Purchase/Assets rollout remains separate.

## 2026-11-17 — Inventory Unit of Measure

- Added the Unit of Measure submenu, compact searchable directory, one Add New Unit
  action, shared master form and live converter. Reused Product/Purchase/Transfer
  forms for managed unit selection, product contents and entered/base equivalents.
- Preserved the single global company context, unsaved guards, real API data,
  server permissions, immutable history and existing financial/posting boundaries.
  Definitions are retained; custom unit codes are allocated transactionally.
- Final verification: 57 unit, 61 integration (including 15 migration regressions),
  7 contract and 13 Chromium tests; typecheck, touched-file lint, new-file formatting,
  generated client/catalogue checks, API/web builds, theme write/check and diff check.
  Six light/dark desktop/tablet/mobile cases have zero Axe violations/outer overflow.
  Final themed row buttons and active submenu have explicit browser regressions.
- Zero direct feature font/colour exceptions. A local lint exception permits keyboard
  focus on the labelled horizontal scroll region, consistent with Purchase and
  required by the mobile keyboard-access test. No feature CSS was added or retired.
- Evidence: `tmp/inventory-operations-evidence/*-units.png`. Prepared compatible
  build: `tmp/units-of-measure/release/source/tmp/uom-complete-build`; its existing
  generated-cache scanning produces CSS optimizer warnings, recorded in the plan.
- Activated on localhost after explicit owner approval: restore-verified backup,
  Inventory 3 only, Procurement 5 / Assets 2 retained, and 321 existing table
  fingerprints preserved. Both companies pass real-login/conversion/form checks;
  six live responsive light/dark cases have zero Axe violations/outer overflow.
  Evidence and current guarded startup helpers: `tmp/units-of-measure/`.
- Safe resume: use the current compatible startup helper in the local runbook.
  Preserve the existing login and do not apply unrelated pending migrations.

## 2026-11-17 — Products creation, compact cards and global company context

- Fixed Inventory's missing transaction-local user context, which hid valid
  company currencies under runtime RLS and disabled Add New. Product create/edit,
  automatic codes, currency validation, permissions, idempotency and audit remain.
  Settings failures retain retry feedback independently of product-list loading.
- Compacted the existing Product cards and restored grid continuation. Preserved
  list view, search, filters, stock-state labels, master forms and no-posting rules.
- Added one real session-company control in the persistent top bar, with loading,
  retry/error feedback, unsaved-form cancellation and successful-switch record
  navigation reset. Removed repeated context selectors from Inventory, Purchase
  and Accounting hierarchy views/forms and repeated context captions in Assets,
  Taxes and multi-currency views. Business-data company fields remain.
- Passed **57 unit**, **14 integration** and **11 Chromium** tests, full typecheck,
  touched-file ESLint/targeted formatting, production builds, theme audit
  write/check, detector and whitespace checks. The restricted-role regression
  reproduced the old failure before the fix and verifies revoked/denied access.
- Live unchanged-account sign-in, Add New in both companies, real company switch,
  unsaved cancellation and wrong-company HTTP 403 passed. Products list/form passed
  six light/dark width combinations (1440/768/390px), including an expanded tablet
  sidebar, with zero Axe violations, overflow, page errors or Inventory failures.
  Checked seven other workpages for one top-row company control. Visually reviewed
  desktop/tablet/mobile evidence: `tmp/products-global-company/evidence/`.
- Localhost uses the guarded compatible source/API with automatic migrations
  disabled. No credentials, schema, business products or financial records were
  changed by acceptance; create/save/reload used disposable test data. Full
  Purchase/Assets activation retains its separate migration gate. No dependency
  or stylesheet was added/retired. The compatible build retains its earlier eight
  CSS optimizer warnings; tracked builds have no application build warnings.
- Exact commands, current build paths and handoff:
  `docs/superpowers/plans/2026-11-17-products-create-and-global-company.md` and
  `docs/runbooks/local-startup.md`.

## 2026-11-17 — Purchase selector default correction

- Fixed the existing Purchase Form's empty product value selecting custom entry
  automatically. Blank lines now show one searchable selector. Custom metadata
  opens only on explicit selection or for existing saved custom metadata;
  selecting a directory item hides it. API payloads retain real product IDs/null.
- Preserved shared controls, theme/typography, directory search, independent line
  state, custom-item persistence, validation and accounting. No new component,
  dependency, stylesheet or CSS retirement.
- Passed 37 focused unit tests, one real-API Purchase Chromium test, typecheck,
  touched-file ESLint/Prettier, theme audit write/check, whitespace checks and
  production builds for tracked and compatible frontend sources.
- Localhost serves the corrected compatible frontend. Unchanged-account sign-in,
  real catalogue search/selection, explicit custom entry and independent new
  lines passed. Six light/dark views at 1440/768/390px had zero Axe violations,
  page errors, failed purchase requests or page overflow. Desktop/mobile evidence
  was visually reviewed: `tmp/product-selector/evidence/`.
- Latest tracked build: `tmp/product-selector-root-build`. Full totals and asset
  activation retains the database rollout gate below. The frontend correction
  did not restart the API or save business documents. Compatible-copy CSS scanning
  emitted eight optimizer warnings; browser checks found no affected styles.
  The tracked build had no application build warnings. Exact commands are in the
  existing Purchase plan.

## 2026-11-17 — Purchase product selection and amount summary

- Reused the existing real-directory product/service dropdown with its embedded
  code/name search, keyboard selection, custom items, error/retry and pagination.
  No duplicate product search control, form, stylesheet or dependency was added.
- Updated the existing Purchase Form with line discounts, an expandable overall
  discount/freight/expense section and a distinct live Total Purchase Amount
  summary. Incomplete amounts do not reuse a stale saved total. Existing approval,
  source identity, Purchase Return and individual asset detail actions remain.
- Shared exact-decimal calculations now cover persisted adjustments, discounted
  tax snapshots, partial source allocation, installment schedules, AP matching,
  charge expense debits, individual asset costs and CSV output. Procurement 0006
  is additive; old records, versions and audit evidence survive the tested upgrade.
- Passed **66 focused unit**, **91 integration**, **7 contract** and **11 Chromium**
  tests, full typecheck, production build, touched-file ESLint, API/catalogue checks,
  theme audit write/check and whitespace review. Purchase acceptance included six
  light/dark combinations at 1440/768/390px with zero Axe violations or page
  overflow. Desktop and mobile screenshots were visually reviewed.
- Exact commands and results: `docs/superpowers/plans/2026-11-17-purchase-search-and-totals.md`.
  Private browser evidence: `tmp/purchase-totals/evidence/`. No CSS was retired;
  shared semantic colours and typography remain in use.
- The tested release is `tmp/purchase-totals-final-build`. Localhost still uses
  the prior compatible release. Automatic review requires explicit authorization
  for protected rollout-helper updates, a private database backup/restore check,
  procurement 0006 and the earlier approved asset migrations before activation.
  Login details and business data were not changed by this implementation.

## 2026-11-16 — Fixed Assets workpage consolidation

- Classes and Policies is first and Asset Register second. Their single primary
  actions are **Add New Asset Class and Policy** and **Add New Asset**.
  Transfer and Assignment is a history workpage with an **Asset Transfer** action,
  current location/project context and a cancelable destination form.
- Removed separate asset creation/details/acquisition/approval sidebar entries
  using hidden internal routes. Register records retain status-driven independent
  submission, approval and activation. Existing deep links and source references
  remain usable; no editable status field bypasses lifecycle rules.
- Asset vendor returns/refunds now open under Purchase. Approved Bills provide a
  **Purchase Return** entry with a source-bill check; the Purchase Returns workpage
  also handles direct bank-acquired assets. Old asset return/refund links redirect
  to Purchase; asset histories and existing credit/refund services remain intact.
- Preserved shared Tailwind/shadcn controls, semantic typography/colours,
  permissions, source allocations and posting controls. The compatible local
  frontend includes existing opt-in table keyboard support after live tablet
  acceptance found its older scroll region could not receive focus.
- Passed **38 unit**, **25 integration**, **10 Chromium** tests, typecheck,
  production builds, touched-file ESLint, catalogue generation/check, theme audit
  write/check and diff checks. Live verification passed **18** responsive
  light/dark views with zero Axe violations and no page overflow, plus menu,
  create/cancel, transfer and Purchase return navigation checks in both companies.
- Evidence and exact commands:
  `docs/superpowers/plans/2026-11-16-fixed-assets-workpage-consolidation.md` and
  ignored `tmp/asset-workpages-release/evidence/`. Static audit: zero direct
  font/colour exceptions across 129 feature views (not a menu-screen percentage).
- Local workpages are updated. The integrated database extension below retains
  its separate rollout gate. General stock/non-asset Purchase Returns are outside
  this asset-return relocation.

## 2026-11-16 — Fixed Assets header actions

- Removed the redundant **Asset register** shortcut and **Refresh** button from
  the shared Fixed Assets workspace header. The existing permission-controlled
  **Register asset** action and sidebar navigation remain available. Browser
  reload and automatic data reload after mutations are unchanged.
- Preserved existing Tailwind/shadcn controls, global typography/colour tokens,
  routes, registration and all accounting workflows. No stylesheet was changed.
- Passed current-source `npm.cmd run build:web` with
  `NEXT_DIST_DIR=tmp/asset-header-current-build`, touched-file ESLint, theme audit
  `--write`/`--check` and `git diff --check`. The separate header-only release
  also passed `npm.cmd run typecheck` and `npm.cmd run build:web`.
- Live browser checks passed at 1440/768/390px in light and dark themes: one
  create action, both redundant actions absent, no page overflow or header Axe
  violations, browser reload fetched asset data, and the create action opened
  registration. Evidence: `tmp/asset-header-release/evidence/` and
  `tmp/asset-header-release/verification.json` (ignored local artifacts).
- The running release received only this header change. The integrated extension
  below retains its separate rollout requirements; its latest build includes
  this cleanup.

## 2026-11-16 — Integrated Fixed Assets purchase and policy extension

- Updated Purchase Bill entry with classified nominals, explicit automatic
  registration and a shared per-unit asset dialog. Added typed category fields,
  private staged files, editable category templates and company Asset Policies.
- Extended the register columns and retained the `assets` route as Fixed Asset
  Register. Added eight detail tabs, purchase provenance, current-basis valuation
  and daily/monthly/quarterly/annual summaries, full linked-journal totals,
  maintenance/assignment history, private attachments and paged audit evidence.
- All new presentation uses Tailwind, central font/colour roles and existing
  shared controls. Existing styles remain in use; no feature stylesheet was added
  or retired. The shared WorkTable has an opt-in keyboard scroll region, enabled
  by the asset adapter; narrow section grids constrain their own table scroll.
- Preserved routes, table preferences/pagination/export, live company authority,
  independent approvals, source allocations, immutable posting/reversal history,
  legacy monthly policies and the independent API boundary. Purchase approval
  remains non-posting; AP posting creates linked asset drafts atomically.
- Verification: the focused six-file PostgreSQL/MinIO/Finance integration run
  passed **55 tests**; scheduler rejection/retry and 401-asset batching were also
  rerun successfully (**7 tests**). Calculation tests passed **23**, all contract
  tests passed **23**, and Chromium acceptance passed **8**. Browser coverage
  includes live API persistence, private vehicle uploads, maker/checker/posting,
  keyboard access, light/dark at 1440/768/390px, Axe and page overflow.
- `npm.cmd run typecheck`, `npm.cmd run build:web` with
  `NEXT_DIST_DIR=tmp/integrated-assets-ready-build`, touched-file ESLint,
  `npm.cmd run api:check`, `npm.cmd run catalogue:check`,
  `node scripts/audit-ui-theme.mjs --write`, `--check` and `git diff --check`
  passed. Feature-view audit: 0 font and 0 colour exceptions across 128 views.
- Browser evidence: `tmp/fixed-assets/evidence/register-{theme}-{width}.png`,
  `detail-{theme}-{width}.png`, `policies-{theme}-{width}.png`, and
  `purchase-asset-details.png`. These are local test artifacts, excluded from Git.
- Local rollout is **pending explicit backup approval**: automatic approval review
  rejected copying the recovered business database into `tmp/backups` and a
  disposable restore-verification database without that authorization. Current
  localhost services and business data remain on the prior deployed version.
  Prepared scripts and resume commands are in `docs/runbooks/local-startup.md`.
  Dedicated worker startup/live acceptance will follow that approved rollout;
  the full financial-posting worker remains separate.

Functional/technical details: `docs/architecture/fixed-assets-workflow.md`.

## 2026-11-14 - PostgreSQL Fixed Assets implementation

- Replaced generic owned-asset prototype routes with the connected workspace in
  `app/features/fixed-assets`: category policies, posted-source registration,
  maker/checker approval and activation, physical edits, transfers, maintenance,
  verification and current exception reporting, impairment, disposal, vendor
  returns/refunds, depreciation preview/post/reversal and persisted reports.
  Full functional/technical handoff: `docs/architecture/fixed-assets-workflow.md`.
- Added scoped contracts/generated client, `/api/v1/assets`, source repository,
  exact calculations, lifecycle/depreciation/report services, private file storage
  and additive security 0023 / finance 0039 / fixed_assets 0001-0002 migrations.
  The module consumes existing company masters and FinancePostingService.
  Registration/improvements allocate existing acquisition debits without posting
  them again. Purchase remains instruction-only; Accounting recognizes approved
  classified asset/expense bill lines. Original journal and assignment evidence
  survives all asset lifecycle actions.
- Financial lifecycle previews include required depreciation through the effective
  date, under configured full-month/actual-day policy, with additional posting
  authority and atomic rollback. Partial returns/refunds, current verification
  exceptions and company GL reconciliation use actual PostgreSQL balances.
- UI uses semantic Tailwind and existing shadcn controls, with a feature table
  wrapper retaining shared table controls, remote pagination and internal scrolling.
  No feature stylesheet was added or retired. Preserved existing routes, cookie/
  CSRF, tenant/company scopes, source approvals, idempotency and no duplicate
  acquisition safeguards. Lease accounting remains explicitly a separate prototype.
- Shared fixes: moved the existing HR multipart parser to `server/api/src/http`
  and corrected Busboy's exact part-count boundary; unexpected/extra/oversized
  content remains rejected. Gave the shell assistant a permanent accessible name
  and mapped light subtle text to the existing muted semantic token after Axe
  detected insufficient contrast. No environment values or dependencies changed.
- Passed unit command: `npm.cmd run test:unit -- fixed-assets-calculations.test.ts administration-contracts.test.ts bank-currency-settlement.test.tsx prototype-shell-navigation.test.tsx purchase-document-form.test.tsx purchase-workflow.test.ts tax-management.test.ts`
  (98 tests). Asset/storage/multipart integration: `npm.cmd run test:integration -- fixed-assets.test.ts fixed-assets-attachments.test.ts single-file-multipart.test.ts`
  (29 tests, including 23 asset scenarios).
- Existing integration regressions: `npm.cmd run test:integration -- procurement-workflow.test.ts multi-currency-subledger.test.ts tax-management.test.ts`
  (61 tests), plus `npx.cmd tsx tmp/currency-integration/banking-regression.ts`
  (20 Bank Payment/Receipt tests in a fresh disposable database).
- Contract command: `npm.cmd run test:contract -- openapi.test.ts multi-currency-subledger.test.ts tax-management.test.ts`
  (16 tests). Updated the explicit OpenAPI path inventory for 16 asset paths plus
  three existing baseline paths previously omitted. The Administration assertion
  now preserves the two inactive retired `costing`/`tax` catalogue identities while
  checking active navigation and the new Fixed Assets permission tiers.
- Chromium command: `npx.cmd cross-env NEXORA_ASSETS_E2E=true TEST_SOURCE_BOOTSTRAP_DATABASE_URL=postgresql://nexora@127.0.0.1:55433/nexora_source_test PLAYWRIGHT_BASE_URL=http://127.0.0.1:3299 PLAYWRIGHT_USE_EXISTING_WEB=true playwright test tests/e2e/fixed-assets.spec.ts --workers=1 --reporter=list`
  (7 passed). Real API/PostgreSQL/MinIO registration/upload/approval/activation/
  depreciation/reload, plus register/dashboard at 1440/768/390px, light/dark.
  Register Axe and page overflow checks passed; screenshots inspected in
  `tmp/fixed-assets/evidence/register-{light,dark}-{1440,768,390}.png`.
- Passed `npm.cmd run typecheck`, `npm.cmd run build:web`, targeted ESLint,
  targeted `npx.cmd prettier --check`, `npm.cmd run api:check`,
  `npm.cmd run catalogue:check`, `git diff --check`, and
  `node scripts/audit-ui-theme.mjs --write` / `--check`. Audit: 0/128 direct
  feature-view font/color exceptions; this is not a count of all menu screens.
  `npx.cmd tsx tmp/fixed-assets/check-migration.ts` applied and replayed all source
  migrations without bypassing checksums in a disposable database.
- Rollout blocker: this checkout has no `.env`; its local API helper expects an
  unavailable PostgreSQL service on 55435. The intended existing ERP environment
  must be identified and configured before business migration/deployment and owner
  acceptance. No business database was reset, replaced or silently seeded. The
  isolated 3299 preview was stopped; the pre-existing 3000 server was preserved.

## 2026-11-13 - Purchase and Sales bank currency integration

- Purchase payment forms and the shared Accounting settlement/advance form now
  show bank-derived currency read-only. Operational Sales and supplier accounting
  views hide accounting policy, valuation and bank-deal controls; the Accounting
  workspace retains those controls. Customer/supplier account creation remains
  available through separately labelled actions. Non-bank documents preserve document currency.
- Hidden standalone Sales Currency Accounts and Supplier Currency Accounts menu
  entries retain compatible routes and the approved-Bill accounting handoff.
  Generated navigation catalogue and API/client remain synchronized.
- API requests may omit bank-based currency; stored responses remain canonical.
  Both repositories derive currency from the tenant/company-authorized bank and
  reject conflicting input. Purchase FX snapshots reuse Accounting's rate authority
  and existing JSON/audit storage, with stale-rate rejection before approval.
- Preserved: bank payment/receipt behavior, Purchase instruction-only approvals,
  same-currency procurement allocations, Accounting cross-currency settlements,
  maker/checker, idempotency, GL posting, historical records and explicit non-posting
  Sales samples. No CSS files were retired, dependencies added, environment values
  changed, or new currency tables/services created.
- Verified: 99 focused unit tests; 7 currency/subledger contract tests; 28 Purchase
  and 22 subledger integration tests; 20 existing bank payment/receipt integration
  tests in a fresh disposable database; isolated Accounting/Sales browser workflow.
  `npm.cmd run typecheck`, `npm.cmd run build:web`, targeted ESLint,
  `npm.cmd run api:check`, `npm.cmd run catalogue:check`,
  `node scripts/audit-ui-theme.mjs --write`, its `--check` mode, and
  `git diff --check` passed. UI detector returned no findings.
- Purchase browser checks passed the complete single-/multi-vendor approval,
  supplier save/cancel, and guided PR-to-Bill workflows. Six focused Payment form
  checks passed at 1440/768/390px in light/dark, including PKR/AED/USD bank switches,
  read-only currency, Axe accessibility and no page overflow. Their screenshots
  are `tmp/purchase-workflow-evidence/bank-currency-payment-{light,dark}-{1440,768,390}.png`.
  The synthetic browser session now uses the current active-company contract and
  real company-access repository; canceled navigation lookups are handled explicitly.
- Browser evidence: `tmp/multi-currency-evidence/sales-receipt-{desktop,tablet,mobile}-{light,dark}.png`;
  the real Accounting browser workflow verifies receipt posting, FX valuation,
  history/reload and zero GL reconciliation difference. Feature-view theme audit
  remains 0/127 font overrides and 0/127 ordinary-UI color overrides.
- Existing unrelated contract failure: `tests/contract/openapi.test.ts` expects 380
  paths while GitHub baseline `f3c1b31` already contains 383. The missing assertions
  are `/auth/change-password`, `/admin/modules`, and
  `/hr/payroll_records/{recordId}/revision`. Generated snapshot equality and
  `npm.cmd run api:check` pass. No production path was removed to satisfy this test.
- Separate browser issue: the broader Purchase visual suite stops at the untouched
  supplier-bank editor with 23px horizontal overflow at 1440px. Its existing tests
  remain in place; the six changed-surface Payment checks pass independently.

## 2026-11-16 - Searchable Sales Product / service selection

- Replaced the native product select in the shared Sales LineItemsEditor with
  the existing SearchableSelect. Clicking the field opens and focuses a search
  input above the options. Search matches product code or name without case
  sensitivity; selection closes the popup and displays the chosen product.
  This applies to quotations, sales orders, invoices and recurring bill forms.
- Reused the existing Sales catalogue and chooseItem handler. Other charge,
  description, unit, tax, foreign-currency rate conversion, quantities, totals,
  and line add/remove behavior are preserved. No API, catalogue, shared dropdown
  implementation or stylesheet was changed for this follow-up.
- Verification: focused Vitest run (searchable-select, sales-workflow,
  sales-recurring) passed 3 files / 40 tests. New integration assertions cover
  opening/focusing search, lookup by SKU and name, product selection and total,
  another line remaining unchanged, FX conversion and no-match recovery.
  Targeted ESLint, theme audit --write/--check and git diff --check passed.
  npm.cmd run build:web passed using tmp/module-design-build, including
  TypeScript and all static pages; next-env.d.ts was restored after the build.
- Browser screenshots were not captured in this follow-up; the previous browser
  review was blocked by the Computer Use stop/unavailable browser host. Resume
  visual verification on Sales > Quotations > New > Products & services.

## 2026-11-16 - Sales, Administration and Manufacturing design rollout

- Reference: the existing review in tmp/nexora-uiux-review/index.html and its
  32-destination coverage.json. No new design artifact was created. Earlier
  line-heading and Projects search changes alone did not implement this design.
- Shared presentation: module-design.tsx scopes the review's typography, neutral
  cards, compact tables, controls, tabs and badges to Sales, Administration and
  Manufacturing. The shell provides this context to feature pages and overlays;
  Dialog, AlertDialog and Sheet keep it through portals. Other modules retain
  their existing presentation. Existing legacy CSS remains because active
  prototype routes still use it; no stylesheet was deleted or added.
- Sales: quotation defaults now match the six review columns (Quotation,
  Customer, Valid until, Amount, Status, Next step). Codes include their date;
  verbose approval/source/reference information remains available in Columns.
  Next-step buttons open the relevant quotation or linked order. Columns lives
  beside search/status filters across the lists. Delivery, receipts and customer
  defaults are reduced; all optional data remains available. Display preferences
  use a versioned storage key so old wide-column defaults cannot hide this rollout.
  Entry forms, recurring forms, invoice/customer/fulfilment drawers and decision,
  discard, payment and batch dialogs share the new presentation. Quotation
  workflow details are expandable. Qty/Rate/Tax retain left alignment and matching
  header/input padding. Calculations and existing workflow permissions are unchanged.
- Administration: common page/panel/metric/status styling applies to Dashboard,
  Tenant Directory, Organisation/companies, Structure, Users, Access Levels and
  Activity Log. User drawers now use Details, Companies, Access and Review (or
  Account actions) tabs; mounted fields retain values across tabs, and validation
  returns to the relevant section. Module access is searchable without changing
  grants. Users show compact access summaries. Activity search and a read-only
  before/after dialog use the existing session audit data and omit secret keys.
- Manufacturing: BOM/planning/order live lists have a combined search/status/
  columns toolbar and compact tables. Their forms use consistent headings and
  sticky action bars; BOM components use a single aligned grid. Release and
  variance prototype pages receive neutral panels/tabs/KPIs. The other review
  destinations (overview, routing, work centres, demand, MRP, requirements,
  capacity, issue, WIP, completion, scrap/rework, subcontracting and reports)
  inherit the same design through their existing generic renderers. Workflow/
  readiness controls remain available in an expandable section. Duplicate
  illustrative pagination is hidden for Manufacturing; WorkTable retains its
  working pagination. Native unsaved-change prompts are retained.
- No endpoint, database, posting, authorization or audit-write behavior changed.
  Existing live Manufacturing services remain live; prototype manufacturing
  concepts and browser-session Sales/Administration data remain clearly labelled.
  Artifact sample counts/records and proposed backend capabilities were not copied.
- Verification: 11 focused Vitest files / 99 tests passed, including compact
  quotation columns, record preservation, linked-order and keyboard navigation,
  scope isolation, access search, drawer tab value retention and invalid-form
  navigation, existing Sales workflows, shared tables and Projects lookup.
  TypeScript and targeted ESLint passed. Theme audit --write and --check passed
  with zero direct feature-view font/colour exceptions (128 view files); the
  existing monochrome print exception remains. git diff --check passed.
- Final production verification: npm.cmd run build:web passed with
  NEXT_DIST_DIR=tmp/module-design-build, including TypeScript and all eight
  static page generations. Network access was used only to fetch the existing
  Google font after the sandboxed build could not reach it. next-env.d.ts was
  restored and has no diff; the development runtime was not restarted.
- An additional administration-contracts run exposed an existing catalogue test
  mismatch: contracts still include Tax and Costing while the navigation catalogue
  redirects those modules. Those files are unchanged by this UI task; 21 other
  assertions in that file passed. Access contracts were not altered to mask it.
- Browser evidence: native Chrome showed the new six-column quotation table with
  all eight records and the refreshed Administration Users/create drawer in dark
  theme at 1280 x 672; a narrow restored window also showed the wrapped toolbar
  and table scroll containment. Screenshots were displayed by Computer Use,
  not saved as files. No business record, credential or permission was saved.
  The user then stopped Computer Use with physical Escape; after 'continue',
  the tool still reported that stop and an unavailable browser host.
- Remaining / safe resume: complete route-by-route visual comparison for all
  Manufacturing screens and remaining Sales/Admin overlays, plus light theme,
  tablet/mobile, focus/error/empty/disabled states. Shared implementation is in
  place, but full pixel parity across every artifact mode is not yet verified.
  Review native Manufacturing discard prompts separately if custom dialogs are
  desired. Do not describe this as a complete backend feature migration.

## 2026-11-16 - Line heading alignment and Projects inline lookup

- In the shared Sales line editor, aligned Qty, Rate and Tax headings with the
  left edge of their existing input boxes, following the marked screenshot.
  Column order, values, add/remove handlers, currency conversion and tax/total
  calculations are unchanged. No stylesheets were added or retired.
- In Projects & Professional Services prototype forms only, replaced the static
  Project / client and advanced Project / contract picks with a project lookup.
  Users type a code or name in the selection input itself. The existing generated
  Master Data API supplies company-scoped results with debounced search, cursor
  pagination, retry and stale-response protection. Existing project records,
  including inactive records returned by that API, remain searchable. No API,
  permissions, database, posting or prototype save actions were changed.
- Added opt-in inline search to the shared SearchableSelect. Its default popup
  search mode remains unchanged for all existing callers. The Projects component
  owns its lookup state; selection labels survive result refreshes, and options
  and selection do not cross company scope. Controls use existing semantic theme
  tokens and primitives, with required, loading, error, empty and focus states.
- Verification: `npx.cmd tsc --noEmit --pretty false` passed; targeted ESLint
  passed. Focused Vitest run covering searchable-select, project-service-field,
  sales-workflow and sales-recurring passed 4 files / 39 tests. Checks cover
  same-input search/selection, scoped server search, pagination, scope changes,
  retry, existing dropdown behavior and Sales workflow calculations.
- Theme audit `--write` and `--check` passed: zero direct font or colour
  exceptions across 128 feature view files; the existing print exception remains.
  Browser evidence is unavailable: the computer-use inventory reported that the
  browser access host was unavailable. Desktop/tablet/mobile visual checks and
  light/dark browser verification remain pending; no screenshot evidence claimed.
- Production build: the first isolated `build:web` attempt could not fetch the
  existing Geist Mono Google Font. The network-enabled `npm.cmd run build:web`
  retry passed using `NEXT_DIST_DIR=tmp/project-search-build`, including Next's
  TypeScript checks and static page generation. `git diff --check` passed.
  Generated Next environment paths were restored; `next-env.d.ts` has no diff.
- Safe resume: verify the changed fields in a running browser. This batch does
  not implement the earlier all-module design artifact or migrate other screens.

### Localhost follow-up verification, 2026-11-16

- Confirmed the running ERP is Next dev on `127.0.0.1:3005` from this repository.
  Port 3000 belongs to a different project and was not changed or restarted.
- Native Chrome inspection succeeded despite the browser connector inventory
  reporting an unavailable host. At `/#/sales/quotations/new`, scrolled to the
  line editor and visually confirmed Qty, Rate and Tax headings start at their
  corresponding input columns. At `/#/projects/add-project`, typed `PRJ` into
  Project / client, observed `PRJ-001 · Xyric` from the existing directory,
  selected it, and confirmed its label remained in the same input after closing.
- Observed at 1280 × 672 in the existing dark theme. Screenshots were displayed
  by computer-use for inspection; no screenshot files were saved. No form saves,
  submissions, project creation, permission changes or business-data writes were
  performed. The form was left open on the selected project for the user.
- These changes are inside the entry forms, not the quotation list or Projects
  dashboard. No additional application code or runtime restart was needed during
  this verification. Light theme and tablet/mobile browser checks remain pending.

## 2026-11-12 - Accounting menu cleanup and company fiscal setup

- Removed the complete Ledgers & Close and Group & Reporting navigation groups
  from `app/shell/config/prototype-data.ts`. Remaining Accounting groups are
  Chart of Accounts, Taxes, Reporting Master Data and Journals. Existing GL,
  trial balance, statement, audit and drill-down bookmarks resolve to Reports;
  Intercompany/Consolidation open the Report Catalogue because exact equivalents
  are not implemented there. No new report functionality is claimed.
- Added `company-financial-setup.tsx` under Finance views, routed through
  Configuration > Core Setup > Company Setup. Default view embeds the existing
  fiscal calendar controls; the other view retains company currency setup.
  Removed obsolete direct Accounting render branches and fiscal-page shell flag.
  Old fiscal/period-close bookmarks resolve here. FX Revaluation resolves to the
  unified currency workspace's valuation view.
- Fiscal form shows editable start and read-only end derived from the existing
  twelve-month rule. Reused semantic tokens/shared controls; its confirmation
  dialog is bounded and layered above the shell. Reviewed desktop/mobile and
  light/dark screenshots under `tmp/accounting-menu-evidence/`. No CSS retired.
- Preserved tenant/company scoping, server calendar validation, creation,
  period controls, immutable history, lifecycle and financial posting safeguards.
  No live data, permissions, schema, API contracts, API or worker services changed
  as part of this navigation work. This is company configuration, not a newly
  implemented account-registration wizard.
- Verification: focused unit command with `company-financial-setup`,
  `prototype-shell-navigation`, `company-currency-live-routing`,
  `finance-currency-console` and `fiscal-calendars` passed 5 files/26 tests.
  `npm.cmd run test:e2e:fiscal-setup` passed 1 Chromium test against a disposable
  migrated database: real create of twelve monthly periods, persisted selection
  after reload, calculated July-June year end, Reports routing, removed menu
  groups, narrow-screen overflow, both themes and restricted-user read guard.
  The harness provisions and cleans its own synthetic company data. Initial
  attempts exposed fixture currency prerequisites and login/company-transition
  waits; the harness now uses its existing currency-aware fixture and explicitly
  restores the selected company session before checking the workspace.
- Focused ESLint, `catalogue:check`, `git diff --check`, theme `--write`/`--check`
  passed. Theme audit: 120 feature views with zero direct font/colour exceptions;
  the one existing HR print exception remains.
- `npm.cmd run build:web` with
  `NEXT_DIST_DIR=tmp/accounting-menu-cleanup-20261112-build` and
  `npm.cmd run typecheck` passed. Restored generated `next-env.d.ts` staging paths;
  verified no diff in that file. Focused Prettier check passed.
- Verified canary port 3018, then activated this build on localhost:3000 and
  repeated accounting, tax and unified-currency browser probes. All passed with
  no browser/static-asset errors. Build ID `HaRzqiwFZeacd0GIalEnC`; only the web
  process restarted. Release probes use intercepted read-only session/API
  fixtures and make no real financial writes; database-backed persistence was
  separately verified by the isolated E2E test above. Evidence:
  `tmp/accounting-menu-evidence/release-{3018,3000}.json` and matching desktop/
  mobile light/dark screenshots. API/worker PIDs and live business data unchanged.
  Safe resume: future account-registration onboarding can reuse Company Setup;
  irregular year lengths and dedicated group-consolidation reports remain
  separate feature work.

## 2026-11-12 - Single Currencies & Transfer FX workspace

- Added `finance-currency-console.tsx` under Finance views. Retained one sidebar
  item at Accounting > Reporting Master Data > Currencies & Transfer FX; removed
  the separate Multi-currency Accounting item. The existing `currencies-fx`
  address opens currency setup, with an internal Balances & transactions view at
  `currencies-fx/accounting`. Old `finance/multi-currency` bookmarks resolve to
  that accounting view. Canonical addresses are used after explicit view changes.
- Preserved `FinanceCurrencies` forms, rate maintenance, status handling and Bank
  Transfer FX policy. Added an embedded option to this view and
  `MultiCurrencyWorkspace` that removes only duplicate headings while retaining
  actions and transaction state. Customer/supplier and GL/report entry points
  remain unchanged. Currency dialogs now use bounded sizing above the shell.
  Screenshot review found an existing white-on-pale currency table header;
  replaced its conflicting colours with shared muted/foreground tokens.
- Preserved domain calculations, generated API contracts, company isolation,
  approval/posting lifecycle, idempotency and reconciled reporting. No backend
  implementation or database migrations changed in this consolidation.
- With explicit recipient/scope approval, added only the five missing
  `finance.subledger.*` permissions to Shoaib's existing Super Administrator role
  in the same two approved UAT companies. Updated normalized/compatibility
  projections together and verified actual workspace reads in both companies
  (base USD), plus live company authority for all five keys. Audit event:
  `992cb330-b5a8-44af-9940-73a7741e5315`. Other roles, passwords, unrelated grants,
  rates, mappings and financial records were not changed. Evidence:
  `tmp/currency-access-repair.json`. Initial automatic approval review required
  specific multicurrency approval; no grant ran until the user supplied it.
- Verification: 18 focused unit tests across four files cover one currency menu,
  legacy aliases, internal view switching and the existing embedded activation
  form. The real isolated multicurrency browser workflow passed (59.3s): setup
  view access, legacy entry, three actors, invoice, partial/final settlement,
  valuation, historical/reconciled reports and responsive themes. Initial browser
  assertions incorrectly expected legacy hashes to rewrite immediately and
  counted a collapsed menu group; corrected these assumptions and reran the
  complete workflow successfully. The isolated fixture gained read-only setup
  grants; no live operator roles were modified.
- Changed-file ESLint, Prettier, navigation catalogue, theme audit write/check
  (119 feature views, zero direct font/colour exceptions; existing HR print
  exception retained), typecheck, production builds and diff checks passed.
  Production UI probes use synthetic read-only session/API fixtures; the complete
  acceptance test uses real isolated APIs. Probe checks include one menu, both
  internal views, the retained form, light/dark mobile/desktop bounds and 4.5:1
  minimum table-header contrast. Evidence is in `tmp/unified-currency-evidence/`;
  transaction evidence remains in `tmp/multi-currency-evidence/`.
- Local web activation uses a separate immutable release directory and canary
  checks on port 3018 before switching port 3000, with rollback metadata in
  `tmp/unified-currency-runtime-before.json`. API/worker were not restarted.
  Active release metadata is in `tmp/localhost-postpull-runtime-20261112.json`.
  Reload the browser for the consolidated menu. No source styling migration
  remains for this requested surface.

## 2026-11-12 - Tax theme alignment and bounded form

- Matched the Taxes console and form to the ERP's existing neutral surfaces and
  amber primary/brand tokens. Removed the tax-only blue/glow overrides and their
  15 unused token declarations after confirming no active consumers remained.
  No feature stylesheet was added or retired; shared global typography and
  Dialog/Input/Button primitives remain unchanged.
- Reproduced the overlap on the previously served production build: dialog layer
  50 was below sidebar layer 60, and the submit button bottom was at 1036px in a
  720px viewport. The form now uses popup/backdrop layers 161/160, a viewport-bound
  width/height, fixed header/actions and an independently scrolling field area.
  Status/history dialogs also sit above the shell. Nested field grids, wrapping
  account navigation and full-width native selects prevent narrow-screen overflow.
  Initial focus uses Base UI's supported `initialFocus` reference on Tax Name;
  the generated read-only code is removed from the tab order.
- Preserved tax create/edit/deactivate/reactivate/history, validation, account
  eligibility and context clearing, retry keys, effective dates, company isolation,
  administrator-only writes and all financial posting behavior.
- Expanded `tests/e2e/tax-management.spec.ts`: eight light/dark form checks across
  desktop 1440x1000, tablet 900x1100, mobile 390x844 and landscape 844x390. Verify
  bounded geometry, visible action buttons, dialog/backdrop/sidebar ordering,
  no horizontal form overflow and primary-action colour consistency. Existing
  real create/edit/deactivate/reload/history/read-only and API denial flows pass.
- Verification passed: `npm.cmd run test:e2e:taxes` (one complete browser workflow,
  28.3s); targeted ESLint and Prettier checks; `npm.cmd run build:web` with
  `NEXT_DIST_DIR=tmp/tax-theme-form-20261112-build`; `npm.cmd run typecheck`;
  theme audit write/check (118 views, zero direct font/colour exceptions; existing
  HR print exception retained); and `git diff --check`. Initial checks caught the
  lint-disallowed autoFocus prop and an inert-background test locator; replaced
  them with the dialog focus API and an explicitly hidden-inclusive colour probe,
  then reran the affected checks successfully.
- Inspected desktop/mobile screenshots in `tmp/tax-layout-evidence/`. Activated
  the separately built release on localhost:3000 only after canary checks on 3018,
  with prior-build rollback metadata preserved. Six additional read-only browser
  checks on each served build cover light/dark desktop, mobile and 150% root text
  sizing; all passed. Release UI probes use an intercepted synthetic session and
  directory, while the complete browser acceptance flow uses real isolated APIs.
  Evidence: `release-3000.json` and `release-3000-*.png` in the same directory.
  API/worker, live permissions and business data were unchanged. Restore point:
  `tmp/tax-runtime-before.json`; active release is recorded in
  `tmp/localhost-postpull-runtime-20261112.json`. Reload the browser for new assets.

## 2026-11-12 - Local tax API and access activation repair

- Investigated the real company-tax permission denial after activating the web
  build. The local database had five pending source migrations and the existing
  Super Administrator role had none of the three new tax permissions. The
  previous web-only activation did not complete backend rollout.
- Created and validated a PostgreSQL custom-format backup before applying the
  additive migrations: Security 21/22, Finance 37/38 and HR 152. Confirmed no
  migrations remain pending. Backup metadata is `tmp/tax-activation-backup.json`.
- Compiled the API (`npm.cmd run build --workspace @nexora/api`), verified it on
  temporary port 4018, then restarted only the repository's local API on port
  4000 with its existing runtime configuration. Readiness returns HTTP 200;
  anonymous access to the new tax directory returns HTTP 401. Web/worker and
  existing sign-in configuration were preserved. No tax rates, mappings,
  journals or credentials were created or changed.
- Prepared `tmp/repair-local-tax-access.mjs` and verified its default read-only
  planning mode. Proposed recipient: Shoaib's existing Super Administrator role
  (`policy-super-administrator`) in tenant `nexora-r06-uat`; only tax read/manage
  and nominal mapping administration, scoped to its existing two UAT companies.
  Normalized grants and compatibility permissions are updated together, with
  immutable audit evidence and authenticated-account/company checks after apply.
- Access grant status: **applied after explicit user approval** confirming
  Shoaib's existing Super Administrator authority. Added only `finance.tax.read`,
  `finance.tax.manage` and `finance.tax_mapping.admin` to that existing policy,
  with company scopes for `nexora-r06-uat-company` and
  `nexora-r06-uat-company-two`. Preserved other grants, assignments and passwords.
  Updated compatibility permissions alongside normalized grants; immutable audit
  event: `a3f31647-06d1-4d0a-b7ba-524dcc06e1b0`.
- Verified the real authenticated-account projection includes all three keys and
  the Super Administrator role. Actual tax repository reads and mapping-admin
  options succeed in both companies (`can_manage=true`); the first has 16
  eligible nominals, while the second needs company nominal setup before a tax
  can be mapped. No tax definitions or financial entries were created.
- Verification: `python tmp/run-local-api-task.py
tmp/repair-local-tax-access.mjs --apply` and
  `python tmp/run-local-api-task.py tmp/verify-local-tax-access.mjs` passed.
  Wrong company, wrong tenant and missing-read-permission checks remain HTTP-403
  equivalent domain denials; only the six approved company-scope rows exist.
  `npm.cmd run test:integration -- tests/integration/tax-management.test.ts`
  passed all 11 tests in disposable databases. `git diff --check` passed. Evidence
  is recorded in `tmp/tax-access-repair.json`, `tax-access-verification.json` and
  `tax-api-activation.json`. Reloading the web page restores fresh permissions
  through the normal session endpoint; no password reset or sign-in bypass was
  introduced.

## 2026-11-12 - Localhost menu runtime activation

- Investigated the user's unchanged sidebar on `http://localhost:3000`. The web
  process was explicitly serving `tmp/localhost-postpull-20261112-build`, so new
  builds in `.next` did not update the running application.
- Verified `.next` on temporary port 3018, then replaced only the repository's
  port-3000 web process using its existing runtime configuration. Preserved the
  previous build and rollback metadata in `tmp/tax-runtime-before.json`; updated
  the local runtime manifest to the new PID/build. API and worker were not
  restarted, and no database or permission changes were made.
- Browser smoke checks passed on both ports: Accounting module visible; no
  Costing, Finance or standalone Tax module; exactly one Taxes leaf opens the
  Unified Tax Management Console. No page errors or failed Next assets. These
  checks use an intercepted synthetic read-only session/directory to verify the
  actual served web build, not live tax persistence or company grants.
- Evidence: `tmp/tax-runtime-evidence/localhost-3000-accounting-taxes.png` and
  `localhost-3000.json`. Commands: `python tmp/refresh-tax-web-runtime.py canary`
  and `python tmp/refresh-tax-web-runtime.py activate`. Existing API readiness
  endpoint remained HTTP 200. Tax API/migration activation requirements below
  remain unchanged. An already-open browser must reload to load the new assets.

## 2026-11-12 ? Accounting and unified Tax Management Console

- Renamed the Finance module's visible shell labels to Accounting, retained stable
  internal route/permission identifiers, removed standalone Costing/Tax registries
  and dedicated report groups, and added one direct Taxes leaf. Legacy Tax links
  normalize to the console; retired Costing links show an unavailable state.
  Dashboard/AI Costing launchers are retired. Existing Banking, Sales, Purchases,
  HR, cost-centre and inventory behavior is preserved.
- Added `tax-management-console.tsx` and `tax-definition-form.tsx`, shared labelled
  fields, server pagination/search, administrator-only configuration controls,
  versioned history, active/inactive state, searchable company nominals and explicit
  module/treatment/trigger controls. Added shared semantic console-blue tokens;
  no feature stylesheet was added or retired. Global typography remains unchanged.
- Purchase line entry and live currency accounting now expose governed tax selection;
  independent review remains required for financial posting. Payroll configuration
  links explicit components and preserves existing statutory calculation/review.
- Browser evidence: `tmp/tax-management-evidence/{desktop-light,desktop-dark,
tablet-dark,mobile-light,mobile-dark}.png`. Desktop 1440?1000, tablet 900?1100,
  mobile 390?844. Browser tests exercise create, edit, deactivate, reload, history,
  read-only role restrictions, API cross-company denial and CSRF enforcement.
  Screenshot review caught native table spacing/overflow, corrected using a
  horizontally scrolling table and semantic Tailwind spacing. A page-overflow
  assertion is included. An initial exact-label selection failure was corrected
  using the shared labelled-field primitive; the complete browser flow then passed.
- Source audit covers 118 feature views (not a menu-screen percentage), with zero
  direct font/colour exceptions; the existing HR monochrome print exception remains.
  Resolved dialog-portal font inheritance with the global sans token and reset
  native fieldset chrome. The modal evidence is `definition-form.png`.
- Verification passed: full unit suite (175 files / 1,346 tests), then 60 focused
  tax/Payroll unit checks after the final formula change; 22 contract tests;
  11 tax configuration/posting/security integration checks, one real Payroll tax
  accrual test and the existing 19 multicurrency integration tests; existing
  Payroll journal/run regressions; eight currency database security checks;
  tax-console and multicurrency browser workflows; typecheck, production build,
  generated API parity, navigation catalogue, changed-file lint/format and theme
  audit. Direct tax isolation uses a non-owner database role. Tax browser coverage
  includes dynamic module/account clearing and retaining a selected nominal while
  searching. Initial test failures were fixed and the relevant checks rerun.
- Activation remains environment-specific: source migrations Security 22, Finance
  38 and HR 152, explicit company grants and actual nominal/rate configuration.
  Only synthetic disposable local data was changed. Fixed Assets posting and
  statutory filing are outside this change; see the Finance migration guide.

## 2026-11-12 — Persistent multicurrency financial workflows

- Added `app/features/finance/views/multi-currency-workspace.tsx`: currency-separated
  customer/vendor balances and ageing, invoices/credits/advances, partial and batch
  allocations, bank conversion evidence/fees/rounding, AR/AP valuation, independent
  approval/posting/reversal, policy setup, statements, FX, GL, TB, P&L and balance
  sheet. All authoritative calculations and posting occur in the independent API.
- Finance/report routes, Sales financial defaults and customer/vendor currency
  accounts now use the generated API client. Approved Purchase bills can prepare
  linked accounting drafts. Original Sales quotation/order/profile demonstrations
  remain available in explicitly labelled sample routes; their forms and navigation
  are preserved. Sample actions never change posted balances. Existing Banking
  FX valuation and its next-period reversal policy are preserved.
- Reused Tailwind semantic colours/fonts and shared shadcn controls/WorkTable.
  No stylesheet was added or retired. Corrected label associations, stale-company
  data guards, table keys, full-filter totals and server pagination. Company financial
  reports explain their complete-ledger scope. Company rate entry/correction now
  preserves exact typed decimal text instead of normalizing invalid rates.
- Browser evidence: `tmp/multi-currency-evidence/desktop-light.png`,
  `desktop-dark.png`, `tablet-dark.png`, `mobile-dark.png`, `mobile-light.png`.
  Reviewed desktop/tablet/mobile light/dark output; the closed mobile drawer must
  finish its transition before capture. Tables scroll horizontally at narrow widths.
  Development screenshots can contain the Next development indicator. The initial
  duplicate-cell keys were corrected and the browser console was rechecked.
- Verified: full unit suite (`npm.cmd run test:unit -- --maxWorkers=2`), contracts
  (`npm.cmd run test:contract`), generated-client parity (`npm.cmd run api:check`),
  disposable integration/security suites, real browser lifecycle with maker/checker/
  poster and reload/history/reconciliation, preserved Banking revaluation browser
  lifecycle, changed-file ESLint/Prettier, root type checking, production web build,
  catalogue generate/check, theme audit write/check and `git diff --check`.
  The default-concurrency unit run timed out under concurrent browser/build load;
  the bounded run passed all 1,343 tests. Multicurrency integration has 19 cases;
  Banking revaluation has 10; currency database security has 8; contracts have 20.
- Theme audit: 117 feature view sources, zero direct font/colour exceptions.
  The existing monochrome HR print candidate remains outside this change. This is
  a source audit count, not a percentage of all menu screens.
- Activation remains environment-specific: apply security 0021/Finance 0037,
  grant governed company permissions, map accounts and reconcile opening data.
  No shared database, real financial data, environment secret or deployment was
  changed. See `docs/migrations/FIN-PG-01-finance-postgresql.md`. Consolidation,
  cash-flow/budget analytics and automatic migration of legacy Sales samples are
  outside this approved multicurrency scope.

## 2026-11-12 — Administration UI review pass

- Audited every Administration screen, the user/tenant drawers, the one-time password
  dialog, the no-access panel and `/register` at 1440 / 820 / 390 px in light and dark
  (84 screenshots, `tmp/admin-ui-audit/shots/`, script `tmp/admin-ui-audit/capture.spec.ts`).
- Fixed: tables rendered unstyled (bare `WorkTable` with `tools={false}`) → shared
  `AdminTable`/`AdminPanel`/`EmptyRow` in `components/admin-page.tsx`; page double-indented
  against the breadcrumb (frame padding removed); oversized search icon and ragged filter
  row on Users; KPI cards borrowed from module dashboards ("Open source detail") → plain
  `StatTile`s; Access Levels module list overflowing at tablet → grouped single-column lists;
  Users and Activity Log become card lists below `lg`; dashboard table fits 390 px; an
  `sr-only` header label widened the page at tablet (scroll wrapper now `relative`);
  drawers and dialogs opened under the tablet sidebar → `z-[1300/1301]` like other features;
  register selects lost their background to the unlayered `.nx-prototype :where(select)`
  rule and the Super Admin section was cramped.
- Prototype notice is now one compact warning line. No horizontal page overflow at any
  captured size. Theme audit 0 exceptions; no literal colours.
- Not covered by screenshots: hover/focus states were checked in code only (shadcn
  primitives and `focus-visible` rings), not visually.

## 2026-11-12 — Simplified Administration module (prototype data)

- Administration menu replaced with Dashboard, Tenant Directory, Organisation
  (Companies, Structure) and Users & Access (Users, Access Levels, Activity Log).
  Retired pages redirect; `/admin/identity` opens Administration → Users. The
  Identity & Access sidebar button and its now-unused `.nx-sidebar__section--identity`
  rule were removed (selector verified unused with `rg`). The governed security panels
  stay in code behind `#/identity/access`.
- New `app/features/administration/` built with Tailwind + shadcn primitives only, no
  feature stylesheet. Users, access, tenant profile and activity log are **prototype**
  browser-session data (notice shown on each screen); Companies and Structure are live.
- Navigation now hides modules the session has no permission for and shows a
  "You don't have access" panel for direct URLs. Mock modules stay visible.
- Finance label → "Accounting" (id `finance` kept). `/register` page and account-menu
  Change password added; login layout helpers moved to `app/login/auth-layout.tsx`.
- Verification: see `docs/plans/administration-module-plan.md` §8 (typecheck, build,
  theme audit 0 exceptions, unit + e2e). Manual light/dark and tablet/mobile visual
  review not yet done.
- Resume point: Administration API repository + migrations (plan Phase 2/3), then switch
  `administration-client.ts` from the prototype store to the generated client.

## 2026-11-12 — Required Project and Location on every Sales transaction

- New `components/project-location-fields.tsx`: required Project and Location
  searchable selects loading the signed-in company's **active** masters from
  `/api/v1/master_data/{projects|locations}` (same records as Banking/HR), cached
  per company, with loading, no-access (401/403) and retry states; a read-only
  variant, `contextRows` for detail panels and a dialog for one-click actions.
- Added to: quotation/order/invoice form (incl. from order and from template),
  recurring template form, receipt/customer payment/return sheet, Batch › Invoice
  Receipts, Batch › Receipts and Payments (one pair per batch), Sale Return
  dialog, Pick & Pack / Delivery panel, and a prompt on Confirm Order for older
  approved quotations. Derived records inherit from their source and stay editable.
- Rules enforced in `sales-workflow.ts` (`contextErrors`/`requireContext`) on
  every save, post, batch, confirm, delivery, return and template invoice, so no
  path skips them. Records store `{ id, code, name }`. Shown on invoice, receipt,
  order and quotation details and as optional list columns.
- Not given the fields (no new transaction is created): Combined Accounts Offset
  batches, approval decision and delete dialogs, and the Customer master form.
- Seed records predate the rule: editable drafts/templates must be completed
  before posting; Confirm Order on an approved seed quotation asks for both.
- Verification: `tsc --noEmit`, ESLint, theme audit write/check, `git diff --check`,
  `catalogue:check`, `npm.cmd run build:web` passed. Sales unit tests 29/29 (4 new
  rule tests). `tests/e2e/sales-project-location.spec.ts` (10) and the updated
  `sales-recurring-bills.spec.ts` (8) pass against dev server 3005 with installed
  Chrome; screenshots in `tmp/project-location-evidence/`. Pre-existing axe findings
  outside this change and excluded in the spec: shell AI trigger name, avatar,
  search-shortcut and breadcrumb contrast, scrollable Document lifecycle strip.
  Full `test:unit`: the 3 failures already present on HEAD, plus
  `import-boundaries` timing out at 5 s under full-suite load (passes alone in <1 s).
- Live API work still needed: the Sales API must re-validate both ids as active
  masters of the company on the server.

## 2026-11-12 — Recurring invoice templates (Sales › Recurring Bills)

- `sales-recurring-view.tsx` rebuilt: template list with Due now / Active /
  Batch / Paused tiles, + New Template (single or batch), template side sheet
  (create, edit, Pause/Resume, activity) and a batch Create Invoices sheet.
  Tailwind and shared primitives only; no new stylesheet.
- `RecurringBill` now holds scope, customer list, lines, currency, reference,
  notes, Weekly/Monthly frequency and per-period billed customers. The four
  seeded templates (RB-001…004, including a batch) keep the old values.
- Invoice form (`sales-document-entry.tsx`) gains a `fromTemplate` prefill
  (route `sales/invoices/new:RB-…[@customerId]`) with a Save & Post button. Its
  line table moved unchanged into `components/line-items-editor.tsx`, shared with
  the template form. `saveDocument` marks template customers billed and advances
  the period. `GuardedSheet`, `Section` and `useReportDirty` are now exported
  from `money-forms.tsx` for reuse; Receipts behaviour is unchanged.
- Verification: `tsc --noEmit`, ESLint on sales/shell/tests, theme audit
  write/check, `git diff --check`, `catalogue:check` and `npm.cmd run build:web`
  passed. `tests/unit/sales-recurring.test.ts` (8) and the existing sales workflow
  tests pass. `tests/e2e/sales-recurring-bills.spec.ts` passed all 8 cases against
  the dev server on 3005 with installed Chrome (single and batch flows; light/dark
  at 1440/768/390 px with axe and overflow checks; no API writes). Screenshots:
  `tmp/recurring-evidence/`. Full `test:unit` has 3 failures
  (`prototype-shell-navigation` Banking group, two `finance-currencies-view`) that
  fail identically on HEAD `eab35f7`; not caused by this batch.

## 2026-11-12 — Recurring Bills and Customers moved into Sales

- Sales menu is now: Quotations, Sales Orders, Pick, Pack & Delivery, Invoices,
  Recurring Bills, Receipts, Customers. The Revenue and Customers modules were
  removed from `prototype-data.ts`; page ids and views are unchanged.
- `findPrototypePage` aliases `revenue:*` to `sales:recurring-bills` and
  `customers:*` to `sales:customers` (after the retired-page redirect table, whose
  customer entries now point at `sales`). `SALES_MODULE_PAGES`, `ROUTE_BY_KIND`
  and the Sales workspace `go`/`openNew` now route both pages to `sales`.
- Behaviour notes: Recurring Bills was limited to service/trading companies by the
  old Revenue module; it now follows Sales (all company modes). Save toasts on these
  pages read "Sales updated successfully".
- `git diff --check`, `tsc --noEmit`, `catalogue:check`, theme audit `--check`,
  route-resolution script `tmp/nav-audit/routes.cjs` and `npm.cmd run build:web` passed.
  Not yet verified in a browser.

## 2026-11-12 — Sales menu restored after the branch merge

- Merge `eab35f7` changed `g()` in `app/shell/config/prototype-data.ts` to
  `(id, label, pages, hiddenFromNavigation, inline)`. Revenue and Customers were
  converted to `false, true`, but the Sales "selling" group kept a single `true`,
  which now meant hidden. Quotations, Sales Orders, Pick, Pack & Delivery,
  Invoices and Receipts therefore vanished from the sidebar, module drawer and
  search (still reachable by URL). The group is now `false, true` (visible, inline).
- `docs/parity/prototype-manifest.json` regenerated; only the Sales group's
  `hiddenFromNavigation` flag changed.
- Audit: a script (`tmp/nav-audit/audit.cjs`) compared navigation-visible pages
  across merge bases, both branch parents and HEAD. Every other page that is no
  longer visible was removed or hidden deliberately on its owning branch (Banking
  sub-groups and the Chart of Accounts pages hidden in main, Sales/Revenue/Customers
  sub-pages retired by the simplified Sales workflow, Purchases/Suppliers/Inventory
  consolidated in main, HR Performance/Learning/Settlement removed on the HR branch).
  No file present in either merge parent is missing from HEAD except those 20 HR files,
  which `7010cad` had deleted.
- `git diff --check`, `tsc --noEmit`, `catalogue:check`, theme audit `--check` and
  `npm.cmd run build:web` passed.

## 2026-11-11 — One continuous payment form

- `purchase-payment-details.tsx` now uses one Payment details heading and a
  uniform surface. Removed the supplier-panel tint, supplier/payment headings,
  column/mobile dividers and the separator below Bank. Supplier fields remain
  left and payment fields right on desktop, stacking on mobile. Accessible group
  names, shared controls, disabled states and every callback remain intact.
- Fully allocated supplier bills remain visible with status and zero open
  balance; their selection stays disabled. No paid/settled-bank state was invented
  for the instruction-only workflow. Existing allocations, WHT, bank-driven
  currency, partial payments and same-currency bank changes are preserved.
- Targeted ESLint/Prettier, theme audit write/check, design detector and
  `git diff --check` passed. `npm.cmd run build:web` passed with
  `NEXT_DIST_DIR=tmp/purchase-unified-form-build`, including TypeScript. No new
  API, database, dependency, stylesheet or font change was required.
- `npm.cmd exec playwright -- test tests/e2e/purchase-payment-layout.spec.ts
--workers=1 --output tmp/purchase-unified-form-results` passed all six
  light/dark 1440/768/390px cases, including the single heading, uniform
  borderless groups, visible fully allocated zero-balance rows, disabled selection,
  axe, overflow, partial allocations and bank-currency transitions. Screenshots:
  `tmp/purchase-payment-evidence/`. Refreshed web on 3000 only; readiness and all
  22 web assets passed. API/database and live business data were untouched.

## 2026-11-11 — Payment currency follows the bank

- Removed due/expected date, currency selection and external reference from
  `purchase-payment-details.tsx`. Payment-specific Ref. No., date, amounts,
  withholding and allocation controls remain. Bill dates/terms are unchanged.
- The bank selector lists eligible company accounts across supported currencies.
  `purchase-document-form.tsx` updates bank and currency atomically. A currency
  change clears allocations, old entry amounts and manual-amount overrides;
  switching banks in the same currency preserves allocations and entered values.
  Inactive/unsupported-currency and historical unavailable-bank safeguards remain.
  Existing hidden metadata is preserved; editing document date clears its unused
  legacy due date so a hidden value cannot block payment editing. The server's
  bank/currency and company/tenant validation remain authoritative. No API,
  schema, dependency or stylesheet change was needed for this refinement.
- Verification: 30 tests passed with `npm.cmd run test:unit --
tests/unit/purchase-document-form.test.tsx tests/unit/purchase-payment-amounts.test.ts
--maxWorkers=1`; targeted ESLint/Prettier, theme audit write/check, design detector
  and `git diff --check` passed. `npm.cmd run build:web` passed with
  `NEXT_DIST_DIR=tmp/purchase-bank-currency-build`, including TypeScript.
- `npm.cmd exec playwright -- test tests/e2e/purchase-payment-layout.spec.ts
--workers=1 --output tmp/purchase-bank-currency-results` passed all six light/dark
  1440/768/390px cases, including absent controls, USD/EUR switching, incompatible
  allocation clearing, same-currency preservation and unsupported-bank exclusion.
  Axe and overflow checks passed; screenshots remain under
  `tmp/purchase-payment-evidence/`. Refreshed local web on 3000 only; API/database
  were not restarted or migrated. Readiness and all 22 web assets passed.

## 2026-11-11 — Bill dates, payment terms and compact voucher forms

- Added `purchase-bill-details.tsx` and feature-scoped `purchase-form-field.tsx`.
  Bill and payment forms now share aligned label/control rows, supplier details
  on the left and compact transaction fields on the right. Bills retain their
  approved-order selector/search, inherited approval, line editing and print
  behavior. Existing payment selection, partial allocations, WHT and bank
  snapshots remain. No CSS files, fonts, dependencies or palettes were added.
- Bills now persist separate document/bill dates and either a manual due date
  or a payment term. Presets match the supplied reference: immediate; 15/21/30/45
  days; following month end; ten days after next month end; and 30% now/balance
  60 days. Shared UTC calendar/decimal helpers display exact installment dates
  and amounts. The server recalculates due dates and validates them on approval;
  the saved final due date cannot be spoofed by a client. Manual dates use bill
  date as their lower bound, allowing overdue invoices entered later.
- Procurement migration 5 adds nullable bill date/term columns and preserves
  historical records. Older clients retain saved values when omitting the new
  fields; new legacy bills fall back to document date. Non-bill date rules,
  tenant/company permissions, audit, versions and idempotency remain. Updated
  contract/OpenAPI, payment bill-date column and CSV date/term/schedule exports.
  Installment schedules do not execute or schedule bank transfers. For rollback,
  retain the additive columns and historical data rather than dropping them.
- Verification passed: `npm.cmd run test:unit --
tests/unit/purchase-document-form.test.tsx tests/unit/purchase-payment-amounts.test.ts
tests/unit/purchase-bill-payment-terms.test.ts tests/unit/purchase-export.test.ts
--maxWorkers=1` (45 tests); `npm.cmd run test:integration --
tests/integration/procurement-workflow.test.ts tests/integration/postgres-migrations.test.ts`
  (39 tests); `npm.cmd run test:contract -- tests/contract/openapi.test.ts
--maxWorkers=1 --testTimeout=15000` (7 tests). Typecheck, targeted ESLint/Prettier,
  API generation/check, theme audit write/check, design detector and diff checks
  passed. Build: `NEXT_DIST_DIR=tmp/purchase-bill-terms-build npm.cmd run build:web`.
- The isolated production browser run passed 12 tests across
  `purchase-payment-layout.spec.ts`, `purchase-flow-layout.spec.ts` and
  `purchase-workflow.spec.ts`, filtered to `Supplier-driven|creates suppliers|
guides an authorized creator|Purchase stage context`. Includes axe, light/dark,
  1440/768/390px payment layouts, 1440/390px bill layouts, real single/multi
  payment approval and saving/approving/reopening a bill with 30-day terms.
  Evidence remains under `tmp/purchase-payment-evidence/` and
  `tmp/purchase-flow-evidence/`; results under `tmp/purchase-bill-terms-results/`.
- Applied only procurement migration 5 to the existing local ERP and refreshed
  web/API on 3000/4000 with automatic migrations disabled. Readiness and all
  22 referenced web assets passed. No live business bill/payment was created or
  approved during deployment. Receipt/return semantics remain separate pending work.

## 2026-11-11 — Supplier-driven payment allocation and layout

- Updated `purchase-document-form.tsx` and `purchase-payment-details.tsx`:
  removed the payment bill-search field; supplier selection loads its approved
  bills, including fully reserved bills. Checkboxes allocate open balances and
  keep automatic gross totals; an explicitly entered gross amount caps subsequent
  selections to its remaining amount. Partial amounts and discounts stay editable.
  Fully reserved and incompatible-currency bills remain visible but cannot be
  newly allocated. Supplier/currency changes clear incompatible selections, and
  old pagination responses cannot replace the current supplier's bills.
- Desktop now places approver, supplier and mailing address on the left, with
  dates, currency, references, bank, mode and amounts on the right. Tablet/mobile
  stack the panels above a keyboard-scrollable bill table. Added selected-row
  emphasis, a selected count and a semantic net-bank summary. Scoped important
  utilities counter legacy address-height and hovered-cell overrides. Existing
  typography/theme tokens and shared controls remain; no stylesheet was retired.
- Added optional `supplier_id` to the validated document-directory contract and
  repository query, filtering before pagination under existing tenant/company
  authorization. Documented the parameter and regenerated OpenAPI/client output
  (the generic client signature remains unchanged). No migration, dependency,
  permission grant or bank posting was added. Saved snapshots, approval/audit,
  idempotency, multi-supplier minimums and the instruction-only boundary remain.
  Status labels describe reservations accurately rather than asserting bank payment.
- Verification passed: `npm.cmd run test:unit --
tests/unit/purchase-document-form.test.tsx tests/unit/purchase-payment-amounts.test.ts
--maxWorkers=1` (29 tests); `npm.cmd run test:integration --
tests/integration/procurement-workflow.test.ts` (22 tests, isolated database);
  `npm.cmd run test:contract -- tests/contract/openapi.test.ts --maxWorkers=1
--testTimeout=15000` (7 tests); `npm.cmd run typecheck`; targeted ESLint/Prettier;
  `npm.cmd run api:check`; `git diff --check`; and `npm.cmd run build:web` with
  `NEXT_DIST_DIR=tmp/purchase-payment-layout-build`. Theme audit `--write` and
  `--check` passed with no feature-view exceptions; the Impeccable scan was clear.
- Browser checks passed: the six new `purchase-payment-layout.spec.ts` cases
  cover light/dark at 1440/768/390px, automatic/partial/capped allocations,
  disabled fully reserved/currency rows, supplier switching, pagination,
  accessible labels, axe and overflow. Existing stage-layout checks passed four
  cases; real isolated single/multi approval and guided Purchase workflows passed
  two cases. An initial overlapping browser run collided in the default trace
  output; a separate run also hit the existing route-handler cleanup race. The
  final eight-case run passed using `--output tmp/purchase-payment-layout-results`.
  Final screenshots: `tmp/purchase-payment-evidence/allocation-{light,dark}-{1440,768,390}.png`.
- Refreshed the existing local web on 3000 and API on 4000 with their preserved
  process configuration and automatic migrations disabled. Both are ready; web
  assets were verified. No live business document was created or approved.
  Receipt/return party semantics remain the separate pending design decision.

## 2026-11-10 — Build and GitHub snapshot verification

- User requested a production build, commit and push of the current ERP work to
  `shoaib_nexora`. The existing branch matched `origin/shoaib_nexora` before
  committing. The snapshot includes the accumulated Purchasing, Inventory,
  Banking, Finance, shared UI, API/contracts/migrations and regression coverage.
  Git ignores exclude build output, temporary runtime helpers and local secrets.
- `npm.cmd run build` passed, including workspace type checking and the standard
  Next.js production build. The standard build restored portable `.next` type
  imports in `next-env.d.ts`; temporary build paths are not committed.
- Initial full unit verification found outdated Inventory prototype-fixture and
  portal-dialog selectors, plus an I/O timeout under parallel build/lint load.
  Updated the two test harnesses without changing product behavior. The complete
  `npm.cmd run test:unit -- --maxWorkers=4` rerun passed all 164 files/1,260 tests.
- `npm.cmd run test:contract -- --maxWorkers=1 --testTimeout=15000` passed all
  17 tests after the initial parallel OpenAPI snapshot read exceeded five seconds.
  `npm.cmd run test:security` passed five runnable tests; 58 environment-dependent
  tests were skipped. API generation, route catalogue, theme and staged whitespace
  checks passed. Credential-pattern review found no matches in candidate files.
- Repository-wide hygiene remains a known limitation: `npm.cmd run lint` reports
  294 errors/four warnings, and `npm.cmd run format:check` reports 122 files.
  Comparing every changed TS/TSX source with HEAD found 94 lint errors in both
  revisions and no additional errors; other findings are in unchanged files.
  No lint rules were disabled and no unrelated bulk formatting was performed.

## 2026-11-10 — Payment approval without an entered reason

- Removed the payment-only reason field, approval-blocking condition and repeated
  Super Admin reason warning from `purchase-document-form.tsx`. Payment and
  Multi-vendor Payment now use the same approval path as other Purchase forms.
  Rejection and cancellation reveal their existing required reason/confirmation
  only when selected. Action callbacks and shared button props remain compatible.
- Removed the matching server rejection of blank payment approval reasons.
  Existing default audit description and system-origin override evidence remain;
  exact live permissions, assignment, self-approval/override, impersonation,
  lifecycle/version/idempotency and allocation/posting checks are unchanged.
  Updated contract documentation and regenerated client/OpenAPI. No migration,
  dependency, stylesheet, permission grant or financial posting was added.
- Verification: 34 form/workflow unit tests, 21 Purchase integration tests and
  6 OpenAPI contract tests passed. Integration coverage includes normal single/
  multi approvals without text, Super Admin approval/override audit/replay for
  both payment kinds, rejection/cancellation validation and concurrent limits.
  Typecheck, targeted ESLint/Prettier, API generation check, theme audit and diff
  check passed. Isolated production build
  `NEXT_DIST_DIR=tmp/purchase-payment-approval-build` passed. The targeted browser
  run of `purchase-workflow.spec.ts` and `purchase-flow-layout.spec.ts`, with
  grep `creates suppliers|guides an authorized creator|Purchase stage context`,
  passed six tests: real single/multi approval with no reason input, guided flow,
  and light/dark 1440/390px stage layouts. No source style overrides were added;
  the Impeccable detector returned no findings.
- Refreshed the existing local ERP web PID 72532 on 3000 and API PID 43292 on
  4000, preserving configuration and the instruction-only boundary. No business
  voucher was approved or changed in the live local database. Web/API readiness
  and all 22 referenced static assets returned HTTP 200. The temporary 3227
  preview was stopped. No migration was required. The earlier receipt/return
  party clarification remains the safe resume point for that separate work.

## 2026-11-10 — Shared Purchase payment fields

- Added `purchase-payment-details.tsx` and extended the existing document form:
  searchable company bank and supplier selectors; complete mailing addresses;
  per-supplier gross amount, mode, reference, WHT percentage, additional WHT,
  calculated WHT/net bank amount and unallocated balance. Outstanding bills now
  show dates, identifiers, invoice reference, due date, original/open amounts,
  discount, payment, settled total and totals footer. No stylesheet was added.
- Procurement contracts/generated client/OpenAPI, repository and additive
  migration 4 persist the details and canonical masked bank/supplier snapshots.
  Server decimal checks include discounts in reservation caps and prevent excess
  allocations/withholding. Legacy edits omitting new fields preserve them.
  Multi-vendor saves/approvals remain one atomic document. Existing codes,
  exact scoped permissions, audit/version/idempotency and instruction-only
  accounting boundary are preserved. Exports include supplier payment rows.
- Confirmed both partial and full linked returns. Receipt/return voucher menus,
  source links and balance effects remain unfinished pending whether VCR means
  a supplier refund or a customer receipt; no placeholder financial actions were
  introduced. WHT is a transaction-entered percentage of gross with half-up
  cent rounding; no statutory rates or prototype tax data were introduced.
- Verification so far: full `npm.cmd run typecheck`, 59 focused unit tests,
  34 Purchase/migration integration tests, 6 OpenAPI contract tests,
  `npm.cmd run api:check`, targeted ESLint/Prettier, Impeccable detector (empty),
  required theme audit and isolated production build
  `NEXT_DIST_DIR=tmp/purchase-payment-details-build` passed. The final full
  Purchase browser command (both `purchase-workflow.spec.ts` and
  `purchase-flow-layout.spec.ts`, one worker, isolated local database/API)
  passed all 13 tests, including save/reopen, full encrypted-profile mailing
  addresses, keyboard access, Axe, 1440/768/390px and light/dark. Initial test
  runs exposed a save/reload test race and a skipped batch heading level; the
  test now waits for the saved record URL and supplier headings use h2.
  Evidence: `tmp/purchase-workflow-evidence/payment-{light,dark}-{width}.png`.
- Applied only Procurement migration 4 to the existing local ERP; no business
  vouchers or permissions were changed. Refreshed local web PID 40568 on 3000
  and API PID 60760 on 4000 with existing configuration (automatic global
  migrations disabled on that API process to avoid unrelated pending changes).
  Web/API readiness and all 22 referenced static assets returned HTTP 200.
  The temporary 3227 preview was stopped. Theme `--check` and diff checks pass
  (the existing migration-document CRLF normalization warning remains).
- Source shape: fonts and colors use existing controls/tokens in light/dark;
  no direct font or color exceptions were introduced. Safe resume: resolve the
  pending receipt-party question, then implement linked partial/full money
  returns and both requested four-category menus against the real API.

## 2026-11-10 — Receive Products action wording

- Updated `purchase-document-actions.tsx` and its form caller: the receipt's
  combined draft action and primary decision say Receive Products; its close
  action says Receive & Close. The toolbar is an accessible labelled group.
  Other stages keep their existing labels.
- Existing callbacks, receipt matching, inherited approver, access checks,
  lifecycle/audit/version/idempotency and posting boundaries are unchanged.
  The first action continues to Bill when allowed; the second closes explicitly.
  Updated existing browser locators to target the toolbar and avoid confusing
  the stage-navigation Receive Products action with receipt confirmation.
  Shared Tailwind/shadcn controls, fonts and semantic colors are retained.
  No API/schema, stylesheet or dependency change is required.
- Verification: 22 existing form/tracker unit tests passed. Targeted ESLint,
  Prettier, Impeccable detector, required theme audit `--write`/`--check`,
  `git diff --check` and production build with
  `NEXT_DIST_DIR=tmp/purchase-receive-label-build` passed.
- Targeted browser run passed six tests with existing preview/local bootstrap:
  `npx.cmd playwright test tests/e2e/purchase-workflow.spec.ts tests/e2e/purchase-flow-layout.spec.ts --workers=1 --max-failures=1 --grep 'creates suppliers|guides an authorized creator|Purchase stage context'`.
  Exercises Receive & Close in independent receipt decisions, Receive Products
  in the assigned-creator path through Bill, and existing light/dark desktop/
  phone layout and accessibility checks. No API restart or migration is needed.
- Active web PID 22904 serves `tmp/purchase-receive-label-build` on port 3000;
  API PID 56644 on port 4000 is preserved. Readiness and all 22 referenced static
  assets returned 200. Preview PID 29536 was stopped. Refresh the helper's
  pre-activation PID/build assertions before a future activation.

## 2026-11-10 — PR approver inheritance and approval without reason entry

- Changed `purchase-document-form.tsx` and `purchase-document-actions.tsx`:
  approver selection is shown on editable PRs only in Request-to-Bill. Later
  forms inherit the PR approver and show no selector or approval-reason input.
  Authorized normal and Super Admin approval buttons work without entering text.
  Reject/Cancel disclose a separate reason and explicit confirmation on demand.
  Existing payment-instruction approver/reason behavior is retained.
- `SourceProcurementRepository` resolves the PR assignment through a bounded,
  company/tenant-scoped ancestor lookup on document reads/saves/actions. An
  explicit downstream reassignment is rejected. Legacy flows without a PR
  assignment fall back to the earliest assigned ancestor; unchanged legacy draft
  assignments normalize when saved. Submitted records enforce the effective
  assignment when acting and audit the resulting assignment and decision in one
  new version. No historical record, code or audit event is rewritten directly.
- Updated the compatible Purchase action/document contracts and regenerated
  client/OpenAPI artifacts. Approval accepts an omitted/empty reason; the server
  supplies a factual description for immutable workflow/change/override evidence.
  Override metadata identifies a system-generated reason. Shared override
  authority/writer checks are unchanged. Rejection/cancellation and payment
  approval still require reasons. No migration, grant or dependency was added.
- Access, live actor/assignment checks, self-approval/override authority,
  CSRF/version/idempotency, supplier/product snapshots, exports, stage navigation
  and posting boundaries are preserved. Shared Tailwind/shadcn controls and
  semantic tokens are retained; no stylesheet was added or retired.
- Verification: 39 focused unit, 18 Procurement integration and six
  OpenAPI contract tests passed. Includes full inherited-assignment chain,
  attempted reassignment, wrong actor, automatic Super Admin evidence/replay,
  missing payment reason, PR-only selector and rejection confirmation. Type
  checking, targeted lint/formatting, generated API consistency, theme audit and
  production `NEXT_DIST_DIR=tmp/purchase-pr-approver-build` passed.
- Final browser command with explicit local test bootstrap and existing preview:
  `npx.cmd playwright test tests/e2e/purchase-workflow.spec.ts tests/e2e/purchase-flow-layout.spec.ts --workers=1 --max-failures=1`
  passed 13 tests. Covers one PR selection through the complete assigned-creator
  flow, independent approval without text, supplier carry-forward, payment
  boundaries, partial receipts and light/dark 1440/768/390px forms. No Axe
  violations were reported on tested surfaces. Evidence remains in
  `tmp/purchase-flow-evidence/` and `tmp/purchase-workflow-evidence/`.
- Activated web PID 18720 on port 3000 and API PID 56644 on port 4000. Readiness
  returned 200 and all 22 referenced assets loaded. Preview PID 72852 was stopped.
  Safe resume: current build is `tmp/purchase-pr-approver-build`; refresh runtime
  helper old-process assertions before further activation. No migration remains.

## 2026-11-10 — One searchable RFQ Supplier field

- Replaced the RFQ invitation checklist in `purchase-document-form.tsx` with
  `purchase-rfq-supplier.tsx`, using the shared `SearchableSelect` and bounded
  `usePurchaseDirectory` hook. The Supplier dropdown contains name/code search,
  loading/error/retry states and pagination. Inactive/blocked suppliers remain
  unavailable. The RFQ no longer has a separate search row; the approved Purchase
  Request dropdown contains its own search and continuation action.
- The RFQ editor selects one supplier, persists its supplier ID plus the compatible
  single invitation ID, and carries that supplier into its Order. Changing the
  Purchase Request preserves the selected supplier while copying source lines.
  Historical multi-supplier RFQs keep all saved selections on unrelated edits;
  explicitly selecting a Supplier replaces that list. A sole historical invitation
  also carries into the Order. No API/schema migration or dependency was added.
- Existing access checks, lifecycle actions, audit/version/idempotency behavior,
  product snapshots/export columns and posting boundaries are preserved. Shared
  font/color tokens and controls are reused; no stylesheet was added or retired.
- Verification: 36 focused unit tests and 17 Procurement integration tests passed,
  including missing supplier validation, historical RFQ preservation and rejection
  of an Order with a different supplier. `npm.cmd run typecheck`, targeted ESLint,
  Prettier, `npm.cmd run api:check`, the Impeccable detector, theme audit
  `--write`/`--check` and `git diff --check` passed. Production build passed with
  `NEXT_DIST_DIR=tmp/purchase-rfq-supplier-build`.
- Browser command with explicit existing preview and local bootstrap:
  `npx.cmd playwright test tests/e2e/purchase-workflow.spec.ts tests/e2e/purchase-flow-layout.spec.ts --workers=1 --max-failures=1`
  passed 13 tests. The real-API flow persists the single supplier and checks the
  inherited Order supplier. RFQ tests at 1440/768/390px in light/dark themes use
  embedded supplier/Request searches, replace one selected supplier with another,
  preserve it while choosing a Request, copy source lines, check page overflow
  and report no Axe violations on the tested form. Evidence:
  `tmp/purchase-workflow-evidence/rfq-supplier-{theme}-{width}.png`.
- Activated locally on port 3000 (web PID 52768); API PID 39220 on port 4000 was
  preserved. Web/API readiness returned 200 and all 22 referenced static assets
  returned 200. Preview PID 60484 was stopped. Safe resume: active build is
  `tmp/purchase-rfq-supplier-build`; refresh the helper's old-process assertions
  before any future activation. No migration remains.

## 2026-11-10 — Compact stages and immediate assigned creator approval

- Updated `purchase-document-form.tsx`, `purchase-document-actions.tsx` and
  `purchase-flow-header.tsx`. Authorized assigned creators can explicitly Save,
  Approve & Continue through Request/RFQ/Order/Receive Products/Bill. Save Draft
  and Submit for Approval retain their separate meanings. Existing submitted
  records also allow immediate permitted assigned creator approval.
- Ordinary assigned self-approval uses the displayed standard audit reason when
  no reason is entered. Super Admin overrides still require an entered reason.
  Independent approval, rejection, cancellation and payment instructions retain
  their reason requirements. Server permissions, audit, CSRF, versioning and
  posting boundaries are preserved; no policy grants or API/schema changes.
- Partial submission/approval failures retain the submitted document and reuse
  the approval retry key. Added regression coverage for this recovery, explicit
  override reasons and the payment boundary.
- Stage cards use one action row with labelled, titled plus buttons for another
  record. Desktop cards measure about 94px high; the responsive card dimensions,
  keyboard table scrolling, mixed receipt statuses and no page overflow are
  checked in light/dark browser fixtures. Evidence remains under
  `tmp/purchase-flow-evidence/`. Shared semantic fonts/colors and controls are
  retained; no stylesheet, dependency or shared primitive was added or retired.
- Verification: 33 focused unit tests, 16 Procurement integration tests and six
  OpenAPI contract tests passed. `npm.cmd run typecheck`, targeted ESLint,
  Prettier, the Impeccable detector, theme audit `--write`/`--check`,
  `git diff --check` and production `npm.cmd run build:web` passed. Final isolated
  build: `NEXT_DIST_DIR=tmp/purchase-compact-flow-build`.
- Final browser command, with explicit local bootstrap and existing preview:
  `npx.cmd playwright test tests/e2e/purchase-workflow.spec.ts tests/e2e/purchase-flow-layout.spec.ts --workers=1 --max-failures=1`
  passed 13 tests. Includes real-API assigned creator submission/approval through
  Bill, separate export columns, independent/payment workflows and light/dark
  1440/768/390px forms. The final Bill assertion waits for Approved rather than
  treating the intermediate Submitted state as completed approval. Axe checks
  reported no violations on the tested surfaces.
- Activated this build on local port 3000 (web PID 64860); existing API PID 39220
  on port 4000 was preserved. Web/API readiness returned 200 and all 22 referenced
  static assets loaded successfully. Temporary preview PID 72024 was stopped.
  Safe resume: current active build is `tmp/purchase-compact-flow-build`; runtime
  helper activation PID assertions describe the pre-activation process and must
  be refreshed before any future activation. No further migration is required.

## 2026-11-10 — One Purchase workflow workspace

- Refined `purchase-document-form.tsx` and `purchase-workspace.tsx` around one
  consistent workspace. Added `purchase-flow-header.tsx`,
  `purchase-document-actions.tsx`, `use-purchase-flow.ts` and feature-owned stage
  labels/helpers. The five-stage Request/RFQ/Order/Receive Products/Bill tracker
  shows the active form, root Request code and actual per-stage status counts.
  A separate document-state strip and lifecycle toolbar stay at the top. No
  shared palette, font, feature stylesheet or dependency was added or retired.
- Each stage opens its existing records or prepares an eligible source-linked
  form. Multiple records open a chooser, and bounded pagination supports larger
  flows. Partial receipts and multiple bills remain separate; an approved receipt
  is not described as full completion. Refresh status reloads the active document
  without leaving the workspace. Stage switching/refresh guard unsaved edits.
  Submission to another approver stays open; final Approve Bill stays on the Bill.
  Close and Approve & Close remain explicit exits.
- Added documented/generated `GET /api/v1/procurement/documents/{id}/flow` in the
  existing API/contracts boundary. It follows ancestry to the root Request and
  returns paginated summaries plus counts for the complete tree, enforcing live
  tenant/company read authority. Tokens bind root/company/tenant/page size.
  No database migration or new permission is required for this refinement.
- Existing creation/decision permissions, maker-checker/self-approval rules,
  reasons, idempotency, optimistic versions, audit evidence, approved-document
  immutability, source copying, receipt/bill matching and CSV/print code-name
  separation are preserved. Stock/AP/GL/bank execution remains outside this UI.
- Corrected inherited list markers with scoped Tailwind resets. Read-only table
  scroll containers are labelled and keyboard-focusable outside the disabled
  control fieldsets; line inputs, metadata, notes and add/remove controls remain
  locked. Two opening-tag-only `jsx-a11y/no-noninteractive-tabindex` exceptions
  document the WCAG 2.1.1 scroll-region requirement. They do not suppress descendant
  checks or browser accessibility tests.
- Verification: `npm.cmd run test:unit --
tests/unit/purchase-document-form.test.tsx tests/unit/purchase-flow-header.test.tsx
tests/unit/purchase-workflow.test.ts tests/unit/purchase-export.test.ts
tests/unit/purchase-suppliers.test.tsx` passed **30 tests**; final focused form
  and tracker reruns passed **10** and **4** tests. `npm.cmd run test:integration
-- tests/integration/procurement-workflow.test.ts` passed **16 tests**, including
  ancestry from Bill, exact partial-receipt counts, unrelated-flow exclusion,
  scoped pagination and permission/company/tenant boundaries. `npm.cmd run
test:contract -- tests/contract/openapi.test.ts` passed **6 tests**.
- `npm.cmd run typecheck`, targeted ESLint/Prettier, `npm.cmd run api:check`,
  theme audit `--write`/`--check` and `git diff --check` passed. Audit: 114 feature
  view sources, zero direct font/colour exceptions; the design detector returned
  `[]`. `$env:NEXT_DIST_DIR='tmp/purchase-flow-workspace-build'; npm.cmd run
build:web` passed with TypeScript.
- With existing-web mode on port 3227, `NEXORA_PURCHASE_E2E=true` and an explicit
  disposable local bootstrap database, `npx.cmd playwright test
tests/e2e/purchase-workflow.spec.ts tests/e2e/purchase-flow-layout.spec.ts
--workers=1` passed **13/13**. Tests cover the full real API/database workflow,
  keeping final Bill approval in place, reopening previous stages, chooser behavior,
  both themes at desktop/tablet/phone widths, keyboard table scrolling, separate
  CSV/print columns and zero axe violations. The final Bill assertion waits for
  the asynchronous approval instead of relying on navigation to another page.
- Reviewed desktop/phone Bill screenshots in `tmp/purchase-flow-evidence/`.
  The verified web build is active on port 3000, API readiness on port 4000 is
  HTTP 200, all 22 referenced assets are available, and the preview was stopped.
  Safe resume: refresh Purchases and open any linked Request-to-Bill record.

## 2026-11-10 — Purchase product identity and guided approval

- Updated `purchase-document-form.tsx` with searchable product code/name and
  company approver controls, using the existing shared searchable selector,
  shadcn controls and semantic Tailwind tokens. Descriptions remain independent.
  Product identity/code/name/unit are resolved by the API and retained through
  linked RFQ, Order, Receipt and Bill snapshots. Custom/service and historical
  lines remain supported. No stylesheet was added or retired.
- Save Draft and the existing independent submission/approval path are retained.
  Save & Continue submits and opens explicit self review when the selected actor
  has authority; another approver leaves a submitted record in the register.
  Approve & Continue opens the next source-linked form. Reasons, version checks,
  idempotency, impersonation restrictions, audit evidence and receipt/bill quantity
  matching remain enforced. No stock, AP, GL or bank execution was introduced.
- Procurement migration 3 adds nullable assigned approvers and the explicit
  `procurement.document.self_approve` permission catalogue entry. It grants no
  roles implicitly. The API rechecks live company scope and maker history;
  ordinary self-approval and audited Super Admin override stay distinct. Legacy
  updates omitting approver assignment retain it. Product/approver directories
  are bounded and their continuation tokens bind company, tenant and filters.
- Purchase document and loaded-register CSV exports now use saved API data,
  including the shell export action. Product Code, Product Name and Description
  are separate columns; spreadsheet formula prefixes are neutralized. CSV opens
  in Excel; native XLSX generation is not added. Print/browser PDF columns also
  separate code and name. Register exports explicitly cover loaded rows.
- Verification passed: **24 unit**, **30 database/migration**, **6 contract**
  tests; the additional assigned-approver compatibility assertion passed in a
  focused rerun. Exact commands: `npm.cmd run test:unit --
tests/unit/purchase-document-form.test.tsx tests/unit/purchase-workflow.test.ts
tests/unit/purchase-export.test.ts tests/unit/purchase-suppliers.test.tsx`,
  `npm.cmd run test:integration -- tests/integration/procurement-workflow.test.ts
tests/integration/postgres-migrations.test.ts`, and `npm.cmd run test:contract
-- tests/contract/openapi.test.ts`. `npm.cmd run typecheck`, targeted ESLint and
  Prettier, `npm.cmd run api:check`, `git diff --check`, and theme audit
  `--write`/`--check` passed (114 feature views, zero direct font/colour exceptions).
  The design detector returned `[]`.
- `$env:NEXT_DIST_DIR='tmp/purchase-guided-approval-final-build'; npm.cmd run
build:web` passed. With `PLAYWRIGHT_USE_EXISTING_WEB=true`,
  `PLAYWRIGHT_BASE_URL=http://127.0.0.1:3225`, `NEXORA_PURCHASE_E2E=true` and the
  explicit disposable local bootstrap database, `npx.cmd playwright test
tests/e2e/purchase-workflow.spec.ts --workers=1` passed **9/9**. It exercises
  the complete assigned self-review-to-Bill flow, explicit submitted/approved
  database states, separate CSV/print columns, retained independent approvals
  through payment instructions, and light/dark layouts at 1440/768/390px. Purchase
  Request and Supplier axe checks had zero violations. A previous teardown race
  and an ambiguous native-option test locator were corrected before the final run.
- Reviewed desktop/phone screenshots in `tmp/purchase-workflow-evidence/`.
  The additive migration is applied to the verified local ERP service database;
  the final web build is active on port 3000 and API readiness on port 4000 is
  HTTP 200. Safe resume: refresh Purchases; grant the new self-approval permission
  only to intended users with approval and company access through governed role
  administration. Existing Super Admin override authority remains available.

## 2026-11-08 — Compact Journals header

- `finance-journals-workspace.tsx` removes the duplicate Home/Finance breadcrumb,
  introductory prose, oversized currency badge and persistent precision-help row.
  A compact Journals title, base currency and inline Company/Decimals/New Journal
  controls replace the tall introductory area. The shell breadcrumb remains.
  The precision guidance remains associated with its control for screen readers
  and is available as a native tooltip. Controls reflow on narrow screens.
- Company scope, currency context, decimal preference persistence, entry/posting
  precision, create permissions, Transactions/Recurring tabs and the full Journal
  editor are preserved. No API, database, shared palette or stylesheet changes.
- `npm.cmd run test:unit -- tests/unit/finance-journals-workspace.test.tsx
tests/unit/finance-journal-form.test.ts` passed **16/16**. Targeted ESLint,
  Prettier, `git diff --check`, theme audit `--write`/`--check` and the design
  detector (`[]`) passed. No new font/colour exception was introduced.
- `$env:NEXT_DIST_DIR='tmp/journal-compact-header-build'; npm.cmd run build:web`
  passed with TypeScript. With existing-web mode on local port 3224,
  `npm.cmd run test:e2e -- tests/e2e/finance-journal-layout.spec.ts --max-failures=1`
  passed **10/10** in light/dark at 1440/768/559/390/320px. Tests verify the
  compact header height (at most 48px on desktop, 80px on tablet and 124px on
  phones), retained company/decimal controls, zero axe violations in the header
  and editor, and the previous full-form/line/unsaved-change behavior. No API
  writes occurred. The drawer bounds check waits for its opening animation.
- Header screenshots in `tmp/journal-layout-evidence/header-*.png` were reviewed
  on desktop light/dark and phone light. The verified build is active on port
  3000 (HTTP 200), and the preview was stopped. Safe resume: refresh Journals.

## 2026-11-07 — Full Manual Journal form visibility

- `finance-journals-workspace.tsx` now overrides the Sheet's side-specific width
  constraints, allowing the Journal drawer to use the viewport up to 80rem.
  The previous ordinary width utilities lost to the shared side variants: the
  browser regression reproduced a 384px form at a 1440px viewport.
- Journal lines remain a six-column table on wide screens and stack into labelled
  editable lines below 1280px. Debit, Credit, dimensions, removal, Add More and
  save/cancel controls are reachable without sideways scrolling. Totals fit narrow
  widths and identify debit/credit explicitly. The scrollable body has bounded
  width and the header remains outside its vertical scroll.
- `SheetContent` accepts optional `portalClassName`; only the Journal opts into
  the existing 1300 overlay layer through a portal stacking context. This prevents
  sidebar interception and keeps nested account dropdowns in the same layer.
  Other Sheet users retain their defaults. No feature CSS was added or retired.
- Validation messages use the full semantic destructive text colour; the inherited
  90% colour blend failed contrast at 4.45:1 on the light surface. This is scoped
  to the Journal error list and preserves the global palette.
- Existing field values, draft/save APIs, decimal handling, account filtering,
  required dimensions, add/remove handlers, permissions, lifecycle actions and
  unsaved-change confirmation remain unchanged. No API, posting or database work
  was required; browser checks intercept all API calls and prohibit writes.
- `npm.cmd run test:unit -- tests/unit/finance-journals-workspace.test.tsx
tests/unit/finance-journal-form.test.ts` passed **16/16**. Targeted ESLint and
  Prettier, `git diff --check`, theme audit `--write`/`--check`, and the design
  detector (`[]`) passed. No new direct font/colour exception was introduced.
  `$env:NEXT_DIST_DIR='tmp/journal-full-form-build'; npm.cmd run build:web`
  passed with TypeScript.
- With existing-web mode on local port 3222, `npm.cmd run test:e2e --
tests/e2e/finance-journal-layout.spec.ts --max-failures=1` passed **10/10**:
  light/dark at 1440/768/559/390/320px, viewport bounds, all line fields,
  account dropdowns, required dimensions, add/remove state, error visibility,
  accessible save/cancel and unsaved-change confirmation. Axe reported no
  violations. No API writes occurred. Screenshots are in
  `tmp/journal-layout-evidence/`; desktop light, phone light and tablet dark
  were visually reviewed.
- The verified build is active on local port 3000 (HTTP 200); its temporary
  preview was stopped. Safe resume: refresh Finance → Journals and open
  New Journal. Backend posting behavior and shared Sheet defaults are unchanged.

## 2026-11-06 — Detailed Purchase supplier profile

- Suppliers is now the eighth visible Purchase submenu. `PurchaseSuppliers`
  retains its bounded directory search and opens a dedicated editor composed by
  `supplier-profile-fields.tsx`: Overview, Contacts & Addresses, Tax Details,
  Payment Terms, Bank Accounts and Internal Notes. Direct Add Supplier routes
  open the form; Save/Cancel return to the directory. No stylesheet was added or
  retired. Existing shared controls, fonts and semantic theme tokens are reused.
- Additional details persist through the versioned Procurement API and additive
  Procurement 2 migration. Profiles containing banking details use the existing
  configured encryption key with AES-256-GCM, including audit/retry storage.
  Server-assigned SUP codes, permissions/company isolation, CSRF, optimistic
  concurrency, idempotency, unsaved-change protection and purchase workflows
  remain intact. Bank details do not execute payments; commercial terms are
  reference information and do not rewrite purchase documents.
- Focused `test:unit` runs for supplier profile/crypto/editor, purchase workflow,
  purchase form and shell navigation passed **43/43**. `test:integration` for
  procurement workflow and PostgreSQL migrations passed **27/27**; OpenAPI
  `test:contract` passed **6/6**. Full `npm.cmd run typecheck`, targeted ESLint,
  Prettier checks, API/catalogue checks and theme `--write`/`--check` passed.
  `$env:NEXT_DIST_DIR='tmp/supplier-profile-release-build'; npm.cmd run build:web`
  passed, including TypeScript. Theme audit retains zero direct exceptions across
  114 feature views; no new shared exception was introduced.
- Browser evidence is in `tmp/purchase-workflow-evidence/supplier-*.png`:
  Overview, Bank Accounts and error states in light/dark at 1440/768/390px.
  Desktop light Overview and mobile dark Bank Accounts were visually reviewed.
  Tablet light errors and desktop dark Bank Accounts were also reviewed.
  With `NEXORA_PURCHASE_E2E=true`, an explicit local bootstrap database and
  existing-web mode on port 3220, `npm.cmd run test:e2e --
tests/e2e/purchase-workflow.spec.ts --max-failures=1` passed **8/8**. Includes
  encrypted profile persistence/reload, direct-route Save/Cancel, the complete
  Purchase workflow, no page overflow and zero axe violations in the supplier
  form at all six theme/width combinations.
  Browser checks exercise real API/SQL persistence with disposable local test
  databases; no synthetic supplier is inserted into the service database.
- Local Procurement 2 migration preserved existing supplier identities/versions
  and all other module ledgers. Safe resume: refresh Purchase → Suppliers.
  The verified release build is active on port 3000 and the updated API on 4000;
  both returned HTTP 200 for readiness, and supplier access without a session
  returned HTTP 401. Temporary previews were stopped.
  Existing unrelated migrations and financial posting integrations remain outside
  this batch.

## 2026-11-06 — FX workflow and exchange-rate controls at the top

- `banking-transfer-entry.tsx` now renders a single Workflow context section
  directly below company/posting/value-date controls for every transfer layout.
  Project, Location / City and Approver therefore precede the FX transfer fields.
  `bank-fx-transfer-line.tsx` places the exchange-rate section directly below
  its heading and above From/To accounts and amounts. DOM and keyboard order
  follow the visible order; borders were moved with the sections.
- Existing account filtering, quote/amount precision, estimates, saved evidence,
  workflow state, charges, multiple lines, permissions and mutation callbacks
  remain unchanged. No server, contract, database, CSS or financial-data change.
- `npm.cmd run test:unit -- tests/unit/banking-transfer-entry.test.tsx` passed
  **13/13**. Targeted ESLint, Prettier, `git diff --check`, theme audit
  `--write`/`--check` and the design detector (`[]`) passed. Theme audit retains
  zero direct feature exceptions across 114 views. Existing responsive browser
  coverage now explicitly asserts a single workflow section above the FX quote,
  and the FX quote above From Bank, for both themes at 1440/768/390px.
- `$env:NEXT_DIST_DIR='tmp/fx-transfer-top-controls-build'; npm.cmd run build:web`
  passed with TypeScript. With existing-web mode on port 3218,
  `npm.cmd run test:e2e -- tests/e2e/bank-transfer-menu.spec.ts --max-failures=1`
  passed **6/6**. Desktop/mobile screenshots in `tmp/bank-transfer-menu-evidence/`
  were visually reviewed. Fixtures intercept API calls; no financial data writes.
  The tested artifact is active and HTTP-ready on port **3000**; preview stopped.
  Safe resume: hard refresh the FX transfer form. API and calculation logic remain
  unchanged; no backend integration test was repeated for this layout-only change.

## 2026-11-06 — FX transfer form aligned with the account-to-account reference

- Added `BankFxTransferLine` for FX creation and existing cross-currency draft
  editing: paired From/To account sections, source amount, read-only receiving
  amount, editable forward rate, reciprocal quote, then mode/reference/date/detail.
  Account controls use the existing bounded selector and same-company currency
  filtering. Layout uses two columns on desktop/tablet and stacks on mobile.
  Workflow context follows the FX amounts; company/posting/value-date controls,
  optional source-currency bank charges and multiple lines remain available.
- The receiving amount is a clearly labelled live estimate when an explicit
  quote is entered. Blank quotes retain configured-rate fallback. The server
  confirms saved receiving amounts and applies currency precision; the estimate
  is never sent as financial evidence. Saved evidence is discarded when its
  account pair, document date, amount or quote changes. Small reciprocal rates
  show `< 0.01` with a detailed title rather than suggesting a zero rate.
- `bank-transfer-entry.ts` owns reusable editable-line types, existing modes and
  patterns, exact integer preview arithmetic, reciprocals and grouped totals.
  Source totals now accumulate full eight-place amounts before display rounding.
  Moved the unchanged two-decimal formatter from Finance into
  `app/shared/lib/decimal-display.ts` because Banking now shares it. Source amounts
  and rates still reach the API as the original strings, including 18-place quotes.
  Approval, independent server revalidation, CSRF, idempotency, audit and posting
  boundaries remain unchanged. Same-currency creation keeps its existing table.
- Focused view/model/shared-display suites passed **50/50** using `npm.cmd run
test:unit -- tests/unit/banking-transfer-entry.test.tsx
tests/unit/bank-fx-transfer-preview.test.ts tests/unit/currency-rate-display.test.ts
tests/unit/finance-currencies-view.test.tsx`. The final FX suites passed **31/31**
  again after the reciprocal display adjustment. Tests cover exact large totals,
  invalid inputs, readonly estimates, metadata/fees, multiple lines, stale saved
  evidence, account filtering and unchanged full-precision mutation payloads.
- `npm.cmd run test:integration -- tests/integration/banking-transfers.test.ts`
  passed **6/6** in disposable databases, including save/approval/post/reversal
  controls. Targeted ESLint/Prettier, `git diff --check`, theme audit
  `--write`/`--check` and the design detector (`[]`) passed. Theme audit remains
  zero direct feature exceptions across 114 views. No CSS or server/contract/
  schema change. TypeScript identified an unreachable FX-only message in the
  preserved standard-transfer branch; removed it without casts or suppressions.
- Preview browser checks with existing-web mode on port 3218 passed **12/12**:
  `npm.cmd run test:e2e -- tests/e2e/bank-transfer-menu.spec.ts
tests/e2e/bank-transfer-policy-setup.spec.ts
tests/e2e/company-currency-rate-save.spec.ts --max-failures=1`.
  These cover light/dark at 1440/768/390px, aligned amount fields, full-width
  quote controls, two-decimal receiving estimates, no body overflow, setup
  permissions and currency-rate saving. Fixtures intercept API calls; no real
  company rate, transfer or journal was created. Desktop/mobile evidence under
  `tmp/bank-transfer-menu-evidence/` was visually reviewed as one batch.
- The final build `$env:NEXT_DIST_DIR='tmp/fx-transfer-form-build'; npm.cmd run
build:web` passed with TypeScript. After the small-inverse display adjustment,
  `npm.cmd run test:e2e -- tests/e2e/bank-transfer-menu.spec.ts --max-failures=1`
  passed **6/6** again. One desktop/mobile confirmation batch shows the final
  rate display, aligned amounts and complete metadata/actions without body
  overflow. Final formatting, theme audit `--check` and `git diff --check` passed.
  The tested artifact is active on port **3000**, with its process/artifact and
  HTTP readiness verified. The task preview on 3218 was stopped; API unchanged.
  Safe resume: hard refresh, then Bank → Transfers → Add New → FX Transfer.

## 2026-11-06 — Two-decimal currency rate display

- Company currency list and immutable rate history now display exactly two
  decimal places, including `1.00` for the base rate. Exact source rates remain
  available in the cell title and in add/correction inputs. Small rates such as
  `0.0036` display as `0.00` in read-only cells; they retain their original value
  when edited, saved or used by the API. No stored rate or calculation changed.
- `app/features/finance/lib/currency-rate-display.ts` rounds decimal strings
  with integer arithmetic, avoiding floating-point errors even at the maximum
  supported whole/fraction precision. The formatter is presentation-only.
- `npm.cmd run test:unit -- tests/unit/currency-rate-display.test.ts
tests/unit/finance-currencies-view.test.tsx` passed **19/19**, covering decimal
  padding, half-up rounding, carry, large rates, malformed values, two-decimal
  list/history display, exact correction inputs and unchanged save payloads.
- Targeted ESLint/Prettier, `git diff --check`, theme audit `--write`/`--check`
  and the design detector (`[]`) passed. Theme audit retains zero direct feature
  exceptions across 114 views. No CSS, contracts, server or database changes.
- `$env:NEXT_DIST_DIR='tmp/currency-display-build'; npm.cmd run build:web` passed
  with TypeScript. With existing-web mode, `npm.cmd run test:e2e --
tests/e2e/company-currency-rate-save.spec.ts --max-failures=1` passed **4/4** on
  preview port 3218 and **4/4** on active port 3000. Typed/restored PKR entries
  still submit `0.0036`, then reload as `0.00` with the full API value in the cell
  title. Browser API calls use fixtures; no business records were created.
  Desktop/mobile evidence: `tmp/currency-display-evidence/`, visually reviewed.
  Preview stopped; build active on port 3000. Safe resume: hard refresh the
  currency work page; add/correction inputs retain full precision.

## 2026-11-06 — Recurring currency save: restored browser input

- Reproduced a second disabled-button path with a failing view regression:
  a browser-restored input value can be visible without an input/change event
  updating React state. This is a verified failure mode; the user's actual
  browser address/state could not be inspected because computer-use startup
  failed in this session. Several older local ERP previews are still running.
- `company-currencies-workspace.tsx` now uses native form submission and reads
  the actual named rate/date controls through `FormData`. The button depends on
  management permission, company/currency context and busy state; country is
  still required for base setup/activation. Native required-field validation and
  the shared request schemas block invalid submissions before the API call.
  Decimal precision, CSRF, server authorization and idempotency are preserved.
  Errors and restored entries remain inside the dialog after a failed save.
- `npm.cmd run test:unit -- tests/unit/finance-currencies-view.test.tsx` passed
  **9/9**. The restored-input test failed before the fix. Invalid zero, negative,
  exponential and overprecision rates, missing dates, API conflicts, activation,
  base setup and read-only access remain covered. Shared contract/authority tests
  passed **13/13** with `npm.cmd run test:unit --
tests/unit/company-currency-contracts.test.ts
tests/unit/company-currency-authority.test.ts`.
- `$env:NEXT_DIST_DIR='tmp/currency-rate-submit-build'; npm.cmd run build:web`
  passed with TypeScript. Targeted ESLint/Prettier, theme audit `--write`/`--check`,
  the design detector (`[]`) and `git diff --check` passed. Theme audit remains
  zero direct feature exceptions across 114 views. No CSS, API, database schema
  or permission changes were needed.
- With `PLAYWRIGHT_USE_EXISTING_WEB=true` and the preview base URL on port 3218,
  `npm.cmd run test:e2e -- tests/e2e/company-currency-rate-save.spec.ts
--max-failures=1` passed **4/4**. Light desktop and dark mobile cases each test
  typed and restored **1 PKR = 0.0036 USD**, effective **2026-11-06**, exact request
  values, dialog closure and refreshed data. Browser API calls use fixtures;
  no actual company rate or bank transaction was created from the screenshot.
  Evidence: `tmp/currency-rate-save-evidence/*-typed-ready.png` and
  `*-restored-ready.png`, visually reviewed at desktop/mobile widths.
- `npm.cmd run test:integration -- tests/integration/company-currencies.test.ts`
  passed **7/7** against disposable databases, preserving persistence/audit,
  authorization, base-currency locking and isolation checks. The tested build is
  active on local port **3000**; the same browser command passed **4/4** again
  with `PLAYWRIGHT_BASE_URL=http://127.0.0.1:3000`. The task preview on port 3218
  was stopped. Existing API/runtime data and older unrelated previews were left
  intact. Safe resume: open `http://localhost:3000/#/finance/currencies-fx`, hard
  refresh, and save the desired rate through the authorized form. The user's
  actual browser URL remains unconfirmed; older preview ports serve older builds.

## 2026-11-06 — Currency rate Save and Close validation

- Reproduced the disabled Add Rate button with a failing regression. Both the
  click handler and disabled-button expression incorrectly required `countryCode`,
  although the existing-currency rate dialog does not show a country selector.
  This was form validation; existing rate-management permissions remain unchanged.
- `company-currencies-workspace.tsx` now validates each form mode against its
  actual shared request schema and management permission. Base/activation still
  require country mapping; Add Rate requires company, currency, positive decimal
  rate and a valid effective date. Rate-only users no longer fetch country mappings.
  Failed saves retain the input and show actionable errors inside the open dialog.
- The final focused view suite `npm.cmd run test:unit --
tests/unit/finance-currencies-view.test.tsx` passed **8/8**, including successful
  country-free save, zero/negative/exponential-rate rejection, missing-date
  rejection, in-dialog failure feedback, retained input and read-only restrictions.
  Supporting currency contract and authority checks also passed in the initial
  **20-test** run with `tests/unit/company-currency-contracts.test.ts` and
  `tests/unit/company-currency-authority.test.ts`. `npm.cmd run test:integration --
tests/integration/company-currencies.test.ts` passed **7/7** in disposable databases.
- `$env:NEXT_DIST_DIR='tmp/currency-rate-save-build'; npm.cmd run build:web` passed
  including TypeScript. Targeted ESLint/Prettier and `git diff --check` passed;
  theme audit `--write` and `--check` retain zero direct feature exceptions across
  114 views, and the design detector returned `[]`. No CSS, API contract, server
  permission, database schema or financial-period changes were required.
- `npm.cmd run test:e2e -- tests/e2e/company-currency-rate-save.spec.ts
--max-failures=1` with existing-web mode passed **2/2** on port 3217 and **2/2**
  after activating the same artifact on port 3000. Light desktop and dark mobile
  checks use the user's exact screenshot values, **1 PKR = 0.0036 USD**, effective
  **2026-11-05**. They verify enabled Save and Close, the exact request, dialog
  closure, refreshed work-page data and no country lookup. An initial browser
  selector omitted the required-field marker; corrected and rerun. Browser reads
  and writes are intercepted fixtures; no company valuation rate or transaction
  was silently created from the screenshot. Evidence: `tmp/currency-rate-save-evidence/`.
- The fixed web artifact is active locally; the existing API remains unchanged.
  The task preview was stopped. Safe resume: refresh the user's currency page,
  re-enter the desired rate/date and save through the normal authorized API.

## 2026-11-06 — Company Transfer/FX policy configuration and setup diagnostics

- Configured the actual **R06-UAT** company policy through the existing authorized
  repositories using the live Super Admin account. Mappings are **420106 Currency
  Exchange Gains** (revenue), **710707 Realised Exchange Losses**, **710705 Round
  Off**, and **710702 Bank Charges** (expenses), with base-currency rounding
  tolerance **0.01**. All four accounts are active. The existing loss/rounding
  drafts were explicitly reviewed as ordinary and activated with audit history;
  Bank Charges was reused. Only the missing revenue gain account was created.
  Existing unrelated draft accounts, codes and classifications were preserved.
- Actual policy version is **1** with one immutable policy event. Read-only
  verification confirms zero transfers and zero journals: no financial bank
  transaction was created or posted by this setup work.
- Transfer options now expose optional `fx_policy_configured` in the shared
  contract/OpenAPI. The form explains missing setup before saving, provides
  authorized Finance navigation and a Refresh setup action, and blocks mutations
  while setup is missing or refreshing. Refresh preserves entered form values;
  company-option requests ignore stale responses. Older option fixtures/clients
  that omit the new field remain compatible. Server enforcement remains mandatory.
- Missing valuation-rate errors identify the currency pair and effective date,
  explain the company setup location and distinguish the entered bank quote from
  the valuation rate. Finance policy saves now display actionable API errors.
- `npm.cmd run test:unit -- tests/unit/banking-transfer-entry.test.tsx
tests/unit/banking-api-router.test.ts tests/unit/banking-contracts.test.ts
tests/unit/bank-payment-shell-navigation.test.tsx` passed **60/60**.
  `npm.cmd run test:integration -- tests/integration/banking-transfers.test.ts
tests/integration/finance-currencies.test.ts` passed **7/7** in disposable
  databases; this includes policy readiness, persistence/audit, missing-rate
  diagnostics and the FX approval/posting/reversal lifecycle. `npm.cmd run
test:contract -- tests/contract/openapi.test.ts` passed **6/6**.
- `npm.cmd run typecheck`, `npm.cmd run api:check`, targeted ESLint and Prettier,
  `git diff --check`, and the production build with
  `$env:NEXT_DIST_DIR='tmp/transfer-policy-build'; npm.cmd run build:web` passed.
  Theme audit `--write`/`--check` reported zero direct feature exceptions across
  114 views; the design detector returned `[]`. No CSS or schema migration was added.
- With `PLAYWRIGHT_BASE_URL=http://127.0.0.1:3216` and
  `PLAYWRIGHT_USE_EXISTING_WEB=true`, `npm.cmd run test:e2e --
tests/e2e/bank-transfer-menu.spec.ts tests/e2e/bank-transfer-policy-setup.spec.ts
--max-failures=1` passed **8/8**. Browser API reads were fixtures and writes were
  blocked. Existing FX light/dark and responsive checks remain; new administrator
  and maker checks cover setup permissions, disabled saving and refresh without
  losing input. Final active-port setup smoke passed **2/2** using
  `npm.cmd run test:e2e -- tests/e2e/bank-transfer-policy-setup.spec.ts
--max-failures=1`. Evidence: `tmp/bank-transfer-menu-evidence/policy-setup-*.png`.
- Updated API and web artifact are active on local ports 4000 and 3000; task
  previews were stopped. No role grants, accounting periods or exchange-rate
  values were changed. Database module heads remain unchanged.
- **Remaining actual prerequisites:** PKR is active but has no approved company
  valuation rate to USD (and no existing tenant PKR rate to reuse). The user was
  asked for the approved quote and effective date; no illustrative or market
  rate was invented. November 2026 is `soft_close`, while October remains open.
  Preserve these accounting controls until the owner explicitly requests the
  period workflow. FX drafts still require the approved valuation rate; posting
  additionally requires an eligible accounting period. Safe resume: apply the
  supplied rate using `SourceFinanceCurrencyRepository.createCompanyCurrencyRate`,
  preserving the source-to-base direction and date, then verify the transfer path.

## 2026-11-06 — Entered exchange rates on FX Transfers

- FX lines now expose an optional **Exchange rate** field with an explicit quote
  direction: **1 source currency = entered rate destination currency**. It sits
  in a compact area below the line. Changing either bank clears the quote; edits
  restore the saved rate. Blank retains the existing configured-rate behavior.
  Saved receiving-amount evidence is invalidated when the entered rate changes.
- `conversion_rate` is an optional positive decimal string with up to 20 integer
  and 18 fractional digits in the shared Transfer input/output contract and
  regenerated OpenAPI. Existing clients can omit it. The API calculates the
  receiving amount with exact decimal arithmetic and destination-currency rounding.
  It rejects same-currency quotes, amounts that round to zero and significant
  precision beyond the currency's supported scale.
- Governed source/destination rates continue to value the bank movements in the
  company base currency. The difference follows the existing FX gain/loss or
  rounding policy; bank charges remain separate in source currency. Entering a
  quote does not change the company currency-rate master or bypass approval.
- Additive Finance migration **36** adds nullable `bank_transfer_line.conversion_rate`
  and immutable `bank_transfer_event.fx_evidence` snapshots. A database trigger
  checks that a quoted receiving amount matches the exact rate. Existing records
  retain null quotes; historical event facts are not rewritten. Existing tenant
  isolation, company scope, CSRF, idempotency, versioning and lifecycle guards remain.
- Header-only draft edits exposed two existing round-trip issues, now fixed in
  the Transfer repository: SQL date-only values remain text to avoid timezone
  shifts, and insignificant trailing zeros are normalized before native-currency
  precision validation. Directory ordering still uses the underlying indexed date.
- `npm.cmd run test:unit -- tests/unit/bank-transfer-conversion-contract.test.ts
tests/unit/banking-transfer-entry.test.tsx tests/unit/banking-transfer-detail.test.tsx
tests/unit/banking-transfer-service.test.ts tests/unit/banking-transfers-list.test.tsx
tests/unit/banking-api-router.test.ts tests/unit/banking-contracts.test.ts
tests/unit/bank-transfer-routing.test.ts` passed **79/79**.
- `npm.cmd run test:integration -- tests/integration/banking-transfers.test.ts`
  passed **5/5**, including negotiated gains/losses, immutable quotes, inconsistent
  receiving-amount rejection, audit evidence, header-only edit preservation,
  idempotency, posting and reversal in disposable databases. The PostgreSQL
  migration suite `tests/integration/postgres-migrations.test.ts` passed **15/15**.
  Initial runs caught missing migration registration, an incorrect replay-flag
  test assumption and the two round-trip defects above; corrected and rerun.
- `npm.cmd run test:contract -- tests/contract/openapi.test.ts` passed **6/6**.
  With the explicit local test database, `npm.cmd run test:security --
tests/security/bank-transfer-database-security.test.ts` passed **3/3**.
  `npm.cmd run typecheck`, final API compilation, `npm.cmd run api:check`, targeted
  ESLint and Prettier passed. The production build with
  `$env:NEXT_DIST_DIR='tmp/bank-fx-rate-final-build'; npm.cmd run build:web` passed.
- Theme audit `--write` and `--check` report zero direct feature-view exceptions
  across 114 views. The design detector returned `[]`; no CSS was added or retired.
  Only Finance advanced in the actual local database, from 35 to 36; HR remains
  at the established 131 baseline and all other module heads are unchanged.
- With `PLAYWRIGHT_BASE_URL=http://127.0.0.1:3215` and
  `PLAYWRIGHT_USE_EXISTING_WEB=true`, `npm.cmd run test:e2e --
tests/e2e/bank-transfer-menu.spec.ts --max-failures=1` passed **6/6** against the
  final artifact. It covers the entered quote, explicit direction, compact row,
  both creation choices and currency filtering in light/dark at 1440/768/390px.
  The mobile transaction table retains its existing horizontal scroll behavior.
  Browser reads use fixtures and writes are blocked; lifecycle posting tests use
  disposable databases. Evidence: `tmp/bank-transfer-menu-evidence/`.
- The verified artifact is active on port 3000; the updated API is on port 4000.
  Final browser smoke command on port 3000 with the same existing-web environment,
  `npm.cmd run test:e2e -- tests/e2e/bank-transfer-menu.spec.ts --grep
'light, 1440px|dark, 390px' --max-failures=1`, passed **2/2**. No business bank
  transactions were created or posted. Task preview processes were stopped.
  Safe resume: keep company valuation rates configured even when entering a bank
  quote; no external bank execution or currency-master override was introduced.

## 2026-11-06 — Bank Transfer and FX creation choices

- Bank Transfers now has an accessible **Add New** dropdown with **Transfer**
  and **FX Transfer**. Both reuse the existing API-backed entry form, dirty guard,
  idempotency, permissions, approval and separate posting actions.
- Transfer creation offers receiving accounts in the source currency; FX creation
  offers accounts in another currency. Source selection is required first, and
  changing it clears an incompatible destination. Missing compatible accounts
  have a visible explanation. Existing edit links and generic creation links
  retain their supported currency combinations; no stored records are reclassified.
- FX still uses server-resolved, dated currency rates and the existing transfer
  policy. This change adds no negotiated-rate override or financial posting logic,
  changes no API contract or schema, and grants no additional permissions.
- Verification: `npm.cmd run test:unit -- tests/unit/bank-transfer-routing.test.ts
tests/unit/banking-transfer-entry.test.tsx` passed **15/15**; `npm.cmd run
test:unit -- tests/unit/banking-transfers-list.test.tsx
tests/unit/banking-transfer-detail.test.tsx tests/unit/banking-transfer-service.test.ts
tests/unit/bank-payment-shell-navigation.test.tsx` passed **7/7**.
- Production build: `$env:NEXT_DIST_DIR='tmp/bank-transfer-menu-build'; npm.cmd
run build:web` passed, including TypeScript. With `PLAYWRIGHT_BASE_URL` pointing
  to the isolated preview and `PLAYWRIGHT_USE_EXISTING_WEB=true`, `npm.cmd run
test:e2e -- tests/e2e/bank-transfer-menu.spec.ts --max-failures=1` passed **6/6**:
  keyboard menu opening, both entry routes, account currency filtering, light/dark
  at 1440/768/390px, no page overflow or page errors. Browser API reads were
  intercepted fixtures; no bank records were saved or posted. An initial test
  selector used button instead of the control's actual combobox role; corrected
  and rerun. Evidence: `tmp/bank-transfer-menu-evidence/`.
- The same artifact is active on local port 3000. Final active-port command with
  the same browser environment: `npm.cmd run test:e2e --
tests/e2e/bank-transfer-menu.spec.ts --grep 'light, 1440px|dark, 390px'
--max-failures=1` passed **2/2**. The isolated preview was stopped afterward.
- Targeted ESLint and Prettier checks passed. Theme audit `--write` and `--check`
  reported zero direct feature font/colour exceptions across 114 views; Impeccable
  detector returned `[]`; `git diff --check` passed. No feature CSS was added or
  retired. This menu-only batch preceded the entered-rate enhancement documented
  above; its configured-rate limitation is superseded by that enhancement.

## 2026-11-05 — Product defaults, Warehouse and Stock Transfer

- Product General now exposes Income account and Expense account, Manufacture
  beside Sales/Purchase, Location/City and Default Warehouse. The existing stock
  asset mapping remains in Accounting. Services cannot be marked for manufacture.
  Existing prices, supplier, opening-plan, validation and access behavior remain.
- Inventory exposes exactly Products, Stock Transfer and Warehouse. The two new
  work pages support real search, pagination, Add New and populated edit forms.
  Warehouses include automatic codes, location, contact/address and active status.
  Transfer drafts include source/destination, date/reference, stock product lines,
  exact quantities and server-derived product units. Shared form lifecycle code
  retains failed input, optimistic versions, retry keys and unsaved guards.
- Inventory source migration 2 adds location/warehouse foreign keys, warehouse
  organization profiles, transfer headers/lines and immutable operation evidence.
  Warehouse organization identities stay synchronized. Header and line changes
  require matching audit snapshots; identities cannot be deleted or renumbered.
  Same-company references, active warehouse/product checks, scoped current
  authorization, CSRF/origin, If-Match and idempotency remain server-enforced.
  Existing Inventory permissions are reused without new role grants; see
  `docs/architecture/inventory-products.md` for their precise scope.
- Verification: `npm.cmd run test:unit -- tests/unit/inventory-products.test.ts
tests/unit/purchase-workflow.test.ts tests/unit/purchase-document-form.test.tsx
tests/unit/prototype-shell-navigation.test.tsx tests/unit/bank-payment-shell-navigation.test.tsx`
  passed **25/25**. `npm.cmd run test:integration --
tests/integration/inventory-products.test.ts tests/integration/procurement-workflow.test.ts
tests/integration/postgres-migrations.test.ts` passed **39/39** in disposable
  databases. `npm.cmd run test:contract -- tests/contract/openapi.test.ts` passed
  **6/6**. `npm.cmd run typecheck` and final API/contracts/database compilation
  passed. The production web build with
  `NEXT_DIST_DIR=tmp/inventory-operations-build npm.cmd run build:web` passed,
  including TypeScript. The tested artifact is promoted without rebuilding it.
- `NEXORA_INVENTORY_E2E=true`, an explicit local bootstrap test database,
  `PLAYWRIGHT_USE_EXISTING_WEB=true` and `npm.cmd run test:e2e --
tests/e2e/inventory-products.spec.ts --max-failures=1` passed **11/11** on the
  preview: product manufacture/account/location persistence, warehouse creation/
  reload/edit, same-warehouse rejection, transfer create/edit with immutable line
  evidence, read-only and missing-record safeguards, light/dark at 1440/768/390px.
  Browser sessions alone are synthetic; routes, SQL, authorization and audit are
  real. Evidence: `tmp/inventory-products-evidence/` and
  `tmp/inventory-operations-evidence/`. Final active-port evidence additionally
  checks each new work page's local table overflow before its creation form.
  The final run on port 3000 passed **11/11**, waiting for real Warehouse and
  Transfer rows before capturing light/dark work-page screenshots.
- Focused ESLint, Prettier, `npm.cmd run api:check`, catalogue check and
  `git diff --check` passed. Theme audit write/check reports zero direct feature
  font/colour exceptions over 114 feature view files; this is not a percentage
  of all menu screens. The previously recorded shared colour exception remains.
  The UI detector returned no findings. No feature CSS was added or retired.
- The test setup was corrected to use the existing Location manage capability.
  A denial assertion was adjusted for a synchronous rejection, and bounded
  product selection now uses search instead of assuming all records fit in the
  first result set. Coverage and authorization checks were retained.
- Local activation: web **3000**, PID **44652**, build
  `tmp/inventory-operations-build`; API **4000**, PID **44156**, helper
  `tmp/inventory-operations-api.mjs`. Only Inventory 2 was applied to
  `nexora_postmerge_service`; Finance remains 35, Procurement 1 and HR 131.
  Existing Super Admin access was verified read-only. No sample product,
  warehouse or transfer rows were imported; preview servers were stopped.
- Remaining/safe resume: transfers are explicitly unposted drafts. Saving does
  not move/reserve stock, post a journal or create a manufacturing order.
  Stock ledger/availability, governed transfer posting, posted openings and
  manufacturing execution require their own workflows. Historical HR warehouse
  units are retained without automatic Inventory-profile conversion. Existing
  product opening values remain unposted plans. Keep the accounting-event and
  approval boundaries when implementing future posting.

## 2026-11-05 — Database-backed Inventory Products

- Inventory now exposes only **Products**, with hidden creation/detail routes and
  preserved item URL aliases. The new `app/features/inventory` workspace has
  searchable, filtered, paginated grid/list views, Add New and one product form
  combining General, Pricing, Inventory and Accounting. It supports goods and
  services, company currency, automatic stable codes, supplier/account lookups,
  descriptions, tax/discount defaults and opening stock plans. Legacy Inventory
  styles were not removed; no new feature CSS was added.
- Inventory 1 adds company-scoped product records and immutable change snapshots
  linked to the platform audit chain. Contracts, OpenAPI and generated client use
  the independent authenticated API. Saves preserve tenant/company isolation,
  current exact-permission policies, CSRF/origin, If-Match, idempotency, barcode
  uniqueness and transactional numbering. Existing Reference Master/Purchase
  company authorization SQL is now shared without changing its predicates.
- The form retains failed edits and guards unsaved navigation; read-only users
  can inspect every tab. Missing products cannot become writable blank forms.
  Company changes are disabled during edits. Shared semantic tokens and shadcn
  controls preserve light/dark, focus, disabled, loading, empty and error states.
  Browser-default fieldset borders were removed and description sizing restored
  using Tailwind. Cards use three desktop columns and stable product-code order.
- Verification: `npm.cmd run test:unit -- tests/unit/inventory-products.test.ts
tests/unit/purchase-workflow.test.ts tests/unit/purchase-document-form.test.tsx
tests/unit/prototype-shell-navigation.test.tsx tests/unit/bank-payment-shell-navigation.test.tsx`
  passed **24/24**. `npm.cmd run test:integration --
tests/integration/inventory-products.test.ts tests/integration/procurement-workflow.test.ts
tests/integration/postgres-migrations.test.ts` passed **35/35** in disposable
  PostgreSQL databases. `npm.cmd run test:contract -- tests/contract/openapi.test.ts`
  passed **6/6**. Initial test expectations for OpenAPI path order and the shared
  audit trigger error code were corrected; no safeguards were removed.
- With `NEXORA_INVENTORY_E2E=true`, the explicit local bootstrap test database,
  `PLAYWRIGHT_USE_EXISTING_WEB=true` and `PLAYWRIGHT_BASE_URL=http://127.0.0.1:3000`,
  `npm.cmd run test:e2e -- tests/e2e/inventory-products.spec.ts --max-failures=1`
  passed **10/10** on the final active web build: persisted create/reload/edit,
  supplier selection, failed-save recovery, unsaved changes, read-only tabs,
  missing records and light/dark at 1440/768/390px without horizontal overflow.
  The first browser run required an alert locator to distinguish the form error
  from Next.js's route announcer. Sessions alone are synthetic in the isolated
  test listener. Final browser evidence: `tmp/inventory-products-evidence/`.
- `npm.cmd run typecheck` passed; API/contracts/database compilation passed after
  the final changes. `NEXT_DIST_DIR=tmp/inventory-products-final-build npm.cmd run
build:web` passed including TypeScript. Focused ESLint and Prettier checks,
  `npm.cmd run api:check`, `npm.cmd run catalogue:check`, `git diff --check` and
  `node scripts/audit-ui-theme.mjs --write` / `--check` passed. The UI detector
  returned no findings. Theme audit: 0 direct feature font/colour exceptions over
  113 feature view files; this is not a percentage of all menu screens. The
  previously recorded shared source colour exception remains outside this batch.
- Local activation: web port **3000**, PID **66716**, build
  `tmp/inventory-products-final-build`; API port **4000**, PID **44152**, helper
  `tmp/inventory-products-api.mjs`, real session/authentication infrastructure.
  Only Inventory 1 was applied to `nexora_postmerge_service`: Finance remains 35,
  Procurement 1 and HR 131. No sample products or suppliers were imported. A
  read-only check confirms Shoaib's existing Super Admin has product read/save
  access to two companies and three company currencies; no grants were added.
- Remaining/safe resume: opening values are explicitly **unposted plans**, not
  on-hand balances or journals. Warehouse stock ledger, governed stock opening/
  receipt posting, quantity updates/replenishment, variants/combos, images and
  FBR submission are separate unfinished workflows. Do not infer stock from the
  product master or bypass the accounting event boundary. See
  `docs/architecture/inventory-products.md` for contracts and persistence rules.

## 2026-11-05 — Unified database-backed Purchases

- Replaced the Purchase/Supplier prototype screens with the persisted
  `app/features/purchasing` workspace, supplier form and common document form.
  Purchases now opens directly to seven entries: Purchase Request, Request for
  Quotation, Purchase Order, Receive Products, Bills, Payment and Multi-vendor
  Payment. Suppliers are managed from the Purchases header. The separate module
  and redundant group layer are removed; old Supplier/detail links still resolve
  inside Purchases. Form routes remain hidden from navigation, and generated
  prototype records are excluded from Purchase global-search results.
- Strict shared contracts/OpenAPI/generated client connect the forms to the
  independent Purchase API and new Procurement 1 source migration. Party/vendor
  identities, live company/role scopes, CSRF/origin checks, version preconditions,
  idempotency, transactional numbering, workflow approval/action tables and
  append-only platform/override/change audit evidence are retained or reused.
  Saving stabilizes the document URL; approval uses the populated creation form.
  Partial receipts copy their actual quantities into Bills. Approval serializes
  quantity and payment allocation consumption, including concurrent requests.
- Verification: `npm.cmd run test:unit -- tests/unit/purchase-workflow.test.ts
tests/unit/purchase-document-form.test.tsx tests/unit/prototype-shell-navigation.test.tsx
tests/unit/bank-payment-shell-navigation.test.tsx` passed 20/20.
  `npm.cmd run test:contract -- tests/contract/openapi.test.ts` passed 6/6.
  `npm.cmd run test:integration -- tests/integration/procurement-workflow.test.ts
tests/integration/postgres-migrations.test.ts` passed 26/26 in disposable
  PostgreSQL databases. Initial tests exposed stale source migration-head
  expectations and a browser test that switched sessions before approval
  navigation completed; these were corrected while retaining their coverage.
- `NEXORA_PURCHASE_E2E=true`, an explicit local bootstrap test database,
  `PLAYWRIGHT_USE_EXISTING_WEB=true` and `npm.cmd run test:e2e --
tests/e2e/purchase-workflow.spec.ts --max-failures=1` passed 7/7 on the preview:
  the full real-API/PostgreSQL workflow plus light/dark at 1440/768/390px.
  The same suite was repeated against the updated local web on port 3000.
  Synthetic sessions are used only in the isolated test listener; the deployed
  local service keeps its existing authentication/session infrastructure.
  Screenshots are in `tmp/purchase-workflow-evidence/`.
- `NEXT_DIST_DIR=tmp/purchase-workflow-final-build npm.cmd run build:web` passed
  including TypeScript. API/contracts/database TypeScript compilation, focused
  ESLint, Prettier, `npm.cmd run api:check`, catalogue check, UI theme audit
  write/check, UI detector (no findings) and `git diff --check` passed. No feature
  CSS was added or retired. The theme audit has no direct feature font/color
  exceptions; its existing shared source exception is outside this scope.
- Only Procurement 1 was applied to `nexora_postmerge_service`. Finance remains
  35 and HR remains 131; other existing migration versions and data are unchanged.
  The local API is on port 4000 (PID 63468), with the prior configuration and
  readiness behavior plus Purchase readiness. The local web is on port 3000
  (PID 21672). Health, required authentication, Shoaib's existing Super Admin
  Purchase/company authority and live read-only directories/options were checked.
  No permission grant, prototype data import or business document insertion was
  performed in the service database.
- Posting boundary: these are persisted operational records and payment
  instructions. Approval does not post stock/AP/GL, execute a bank transfer or
  mark Bills paid. The forms state this explicitly. Further posting integration
  must use the owning stock/Finance/Bank workflow. See
  [Purchase workflow](purchase-workflow.md) for rules, tests and the safe resume
  boundary. Rolling back the web/API runtime can leave the additive Purchase
  tables intact; do not delete recorded Purchase data to roll back presentation.

## 2026-11-05 — Compact Bank entry forms

- Payment and Receipt now use a plain, compact `BankEntryHeader`, with Company,
  Bank, Posting date and Value date in one desktop row. Project, Location / City
  and Approver share the same transaction card. Transfer uses the same header
  and grouping, retains its persisted reference in the edit title, and has fixed
  allocation columns so long account labels cannot expand the whole table.
- The nominal directory availability message is beside the line-entry table;
  the ordinary search notice is an inline row. Empty/search/error information,
  refresh and authorized Chart of Accounts navigation remain available. Optional
  reference information follows the lines, keeping the main entry path short.
- The shared prototype transaction renderer used by Deposit, Bank Charges,
  Interest, Cheque Issued and Cheque Received has smaller plain section headers
  and denser responsive field groups. These routes remain explicitly prototypes;
  this presentation change does not enable financial mutations or posting.
- Existing API contracts, company scoping, account eligibility, amounts, required
  dimensions, validation, save/submit/approval permissions, idempotency keys,
  unsaved-change handling and explicit no-posting safeguards are preserved.
  No backend, database, dependency or legacy stylesheet was changed or retired.
- Verification: `npm.cmd run test:unit --
tests/unit/banking-payment-entry.test.tsx tests/unit/banking-receipt-entry.test.tsx
tests/unit/banking-transfer-entry.test.tsx` passed 43/43, covering existing workflows and the
  persisted transfer reference. `PLAYWRIGHT_BASE_URL=http://127.0.0.1:3207
PLAYWRIGHT_USE_EXISTING_WEB=true npm.cmd run test:e2e --
tests/e2e/bank-compact-forms.spec.ts --max-failures=2` passed 24/24: eight entry
  types, light/dark, 1440/768/390px, header density, aligned fields, adding/removing
  lines, totals, available footer actions and no document overflow. Browser API
  fixtures block every business write. The first tablet run exposed an absolute
  screen-reader table label escaping its cell; positioning its header cell fixes
  the overflow while preserving its accessible name.
- Browser evidence: `tmp/bank-compact-evidence/` contains desktop, tablet and
  mobile screenshots for all eight entry types in both themes. UI theme audit
  write/check reports zero direct feature font/color exceptions. A pre-existing
  shared source color exception remains outside this Bank scope. The changed
  controls continue to use the shared font, semantic theme tokens and controls.
- Final `NEXT_DIST_DIR=tmp/bank-compact-forms-release-build npm.cmd run build:web`
  passed, including TypeScript. Focused ESLint and Prettier on the seven changed
  UI sources and two test files passed, as did the UI detector (no findings) and
  `git diff --check`. The local web now serves this build on port 3000 (PID 66384);
  its existing API connection/environment were preserved. The API and database
  were not restarted or changed. Eight active-web smoke cases passed with
  `PLAYWRIGHT_BASE_URL=http://127.0.0.1:3000 PLAYWRIGHT_USE_EXISTING_WEB=true
npm.cmd run test:e2e -- tests/e2e/bank-compact-forms.spec.ts
--grep 'light, 1440px|dark, 390px' --max-failures=1`.
- Safe resume: this batch covers eight transaction-entry forms. Separate Bank
  setup/reconciliation/revaluation retain their existing governed layouts and
  behavior. Keep wide transaction grids locally scrollable at narrow widths.

## 2026-11-05 — Approval in the creation form

- The user requested the normal creation form for draft/pending records, with
  Approve & Close and Close at the bottom, replacing the separate Nominal
  summary/posting-review screen. `FinanceNominalDetail` now reuses
  `FinanceNominalForm` for these states while retaining existing routes and
  active-record details. Fields, stable codes, automatically derived Category,
  company scope, bank restrictions and editable/read-only capabilities remain.
- Imported draft account use is a single form field using the existing explicit
  classification API. The separate review panel, checkbox and save-review button
  are absent from draft/pending forms. No classification is silently assigned:
  general accounts may proceed through the existing authorized activation path;
  module-controlled accounts remain subject to their owning module.
- Approve & Close uses server decision capabilities when offered, otherwise the
  established Super Admin activation path. Metadata edits and account-use changes
  preserve returned versions; classification and activation have separate stable
  retry keys so a successful classification is not repeated after activation
  fails. A concurrent record-version change requires reopening the form. No new
  endpoint, schema migration, permission grant or posting behavior was added.
- Category/Section approval uses the same creation form. For authorized approvers,
  Approve & Close submits a saved draft and then approves it through the existing
  API lifecycle. A failed decision retains the pending version and decision key;
  retry does not resubmit. Submit-only users keep their existing Submit action.
  Form Close/navigation preserve unsaved-change protection, including the shared
  Banking nominal bridge. Read-only/legacy records no longer display the false
  assertion that their user is not an authorized Super Admin.
- Verification: `npm.cmd run test:unit --
tests/unit/finance-nominal-review.test.tsx tests/unit/finance-nominal-form.test.tsx
tests/unit/finance-hierarchy-workspaces.test.tsx
tests/unit/finance-nominal-directory.test.tsx` passed 38/38. Tests cover populated
  pending fields, direct footer approval, permission/capability restrictions,
  classification/activation partial-failure retry, blocked module-controlled
  accounts, concurrent version changes and draft hierarchy submission/decision
  retry without resubmission. Initial legacy Submit-action assertions were updated
  to retain coverage for submit-only users and cover the new approver footer.
- `NEXT_DIST_DIR=tmp/finance-creation-approval-final-build npm.cmd run build:web`
  passed, including TypeScript. Focused ESLint and Prettier, UI theme audit
  write/check, the UI detector (no findings) and `git diff --check` passed.
  `PLAYWRIGHT_BASE_URL=http://127.0.0.1:3205 PLAYWRIGHT_USE_EXISTING_WEB=true
npm.cmd run test:e2e -- tests/e2e/finance-master-consistency.spec.ts` passed 6/6
  in light/dark at 1440/768/390px. Includes the imported draft form, explicit
  account-use selection, disabled module-controlled approval, absence of the old
  panel, activation retry without repeating classification, Category/Section one-button
  approval, Close without mutation and existing active-record edits. Synthetic
  routes intercept writes; no live nominal was approved by these tests. Initial
  browser failure was an old dialog-scoped error locator, corrected for the form.
- Inspected desktop/light and mobile/dark evidence in
  `tmp/finance-creation-approval-evidence/`. Activated the final bundle with
  `python tmp/preview-creation-approval.py activate`: web PID 66468 on 3000,
  all 22 assets returned 200. API PID 48416 and Finance migration 35 remain;
  no API restart, database migration, permission or existing record change was
  needed. Keep `tmp/finance-creation-approval-final-build` while active. Logs:
  `tmp/finance-creation-approval-3000.*.log`; helper PID guard refers to the
  consumed previous web process and must be revalidated before reuse.
- Active-app smoke with `PLAYWRIGHT_BASE_URL=http://127.0.0.1:3000
PLAYWRIGHT_USE_EXISTING_WEB=true npm.cmd run test:e2e --
tests/e2e/finance-master-consistency.spec.ts --grep 'light, 1440px|dark, 390px'`
  passed 2/2; API readiness remained 200 and the final diff check passed.

## 2026-11-05 — Category and Section approval workflow (confirmed)

- User confirmed extending new interactive Categories and Sections to draft →
  pending approval → active. Existing active/inactive records and catalogue
  adoption keep their lifecycle. Names, codes, parents, scope, aggregate counts,
  lazy expansion, neutral rows and no-posting safeguards are preserved.
- `finance-hierarchy-workspaces.tsx` now offers Save Draft, Submit for approval,
  read-only pending review, Approve & Close, Reject & Close with a reason, and
  Close without mutation. Draft/pending/rejected filters and Review row actions
  open the existing separate forms. Failed decisions retain fields and retry
  keys; unsaved edits must be saved before submission. The shell now recognises
  Category/Section routes as Finance master pages, including notification titles.
- Shared hierarchy contracts and generated OpenAPI describe workflow state,
  self-decision metadata and submit/approve/reject commands. The hierarchy API
  rechecks normal permissions, live Super Admin company authority, expected
  versions and valid transitions; pending/rejected records cannot be renamed or
  directly activated. Self decisions use the existing governed override writer.
- Additive Finance migration `0035_hierarchy_approval_workflow.forward.sql`
  records append-only tenant-scoped lifecycle evidence bound to existing master
  audit events. Its deferred account guard checks only enrolled headers. Existing
  guard functions are retained; ordinary Nominal mutations do not query the new
  workflow table. Section code policy creation happens in the approval transaction
  after activation, preserving the active-header database guard. No business
  records are backfilled or financial journals posted.
- Verification: `node tmp/verify-hierarchy-approval.mjs --schema-only` passed
  additive migration/legacy-header checks. `node tmp/verify-hierarchy-approval.mjs`
  passed 13/13 integration tests in an identity-verified disposable database,
  removed afterward. Includes lifecycle, stable codes, override/audit binding,
  tenant/company authority, stale versions, concurrent replay, failed-evidence
  rollback, immutable history and codes, rejection and no journal posting.
- `npm.cmd run test:unit -- tests/unit/finance-hierarchy-workspaces.test.tsx
tests/unit/finance-contracts.test.ts tests/unit/finance-nominal-review.test.tsx
tests/unit/finance-nominal-form.test.tsx tests/unit/finance-nominal-directory.test.tsx
tests/unit/prototype-shell-navigation.test.tsx` passed 64/64. Full
  `npm.cmd run typecheck`, scoped ESLint/Prettier, `npm.cmd run api:generate`,
  `npm.cmd run api:check`, `npm.cmd run test:contract -- tests/contract/openapi.test.ts`
  (6/6), theme audit write/check, the UI detector (no findings) and
  `git diff --check` passed. Finance migration ledger expectations now include 35;
  the full cross-module migration snapshot suite was not run (its pre-existing
  HR expectations remain separate).
- Production build `NEXT_DIST_DIR=tmp/finance-hierarchy-approval-build
npm.cmd run build:web` passed. Browser suite with
  `PLAYWRIGHT_BASE_URL=http://127.0.0.1:3202 PLAYWRIGHT_USE_EXISTING_WEB=true
npm.cmd run test:e2e -- tests/e2e/finance-master-consistency.spec.ts` passed 6/6
  in light/dark at 1440/768/390px, including Category/Section submission, review,
  Close without a decision, failed approval/retry, success navigation and existing
  Nominal/edit behavior. Synthetic routes intercept mutations. Initial failures
  identified missing fixture permissions and an overly broad alert locator;
  corrected fixtures/assertions passed. Desktop/light and mobile/dark evidence
  was inspected under `tmp/finance-hierarchy-approval-evidence/`.
- After correcting the Finance notification route classification, the final
  production build `NEXT_DIST_DIR=tmp/finance-hierarchy-approval-final-build
npm.cmd run build:web` passed including TypeScript. The same 6/6 browser cases
  passed again with `PLAYWRIGHT_BASE_URL=http://127.0.0.1:3203`, including the
  Finance success-title assertion. Final preview PID 55676 on 3203; all 22 assets
  returned 200. Final formatting, theme check and `git diff --check` passed.
- User explicitly approved deploying Finance 35 to local database
  `nexora_postmerge_service` and restarting the local API/web app, resolving the
  earlier exact-target approval block. Ran
  `python tmp/activate-hierarchy-approval-api.py activate` successfully: Finance
  is now 35, account status counts and all other migration ledgers are unchanged
  (HR remains 131). Canary passed before replacement; active API PID 48416 on
  4000 reports readiness 200. Automatic migrations remain disabled.
- `python tmp/preview-hierarchy-approval-final.py activate` activated the verified
  final bundle on port 3000, PID 60248. All 22 static assets returned 200.
  Final read-only checks confirmed Finance 35 and unauthenticated hierarchy
  access returns 401. Active-app smoke command
  `PLAYWRIGHT_BASE_URL=http://127.0.0.1:3000 PLAYWRIGHT_USE_EXISTING_WEB=true
npm.cmd run test:e2e -- tests/e2e/finance-master-consistency.spec.ts
--grep 'light, 1440px|dark, 390px'` passed 2/2. These desktop/light and
  mobile/dark cases intercept mutations; no live business records were created
  or approved during deployment verification.
- Safe resume: keep `tmp/finance-hierarchy-approval-final-build` while active.
  API startup retains `tmp/reference-dialog-api.mjs` with the current compiled
  modules; the pending HR rollout remains separate. Deployment helper PID guards
  refer to the consumed previous runtimes and must be revalidated before reuse.
  Logs: `tmp/hierarchy-approval-api-4000.*.log` and
  `tmp/finance-hierarchy-approval-3000.*.log`. No deployment work remains for this
  batch.

## 2026-11-05 — Plain Chart of Accounts rows and nominal review

- Removed pale yellow row fills, amber metadata/action borders and fixed dark
  ink from `finance-master-row.tsx`. Categories, Sections and Nominals now use
  the shared theme surface, foreground and neutral borders in both themes.
  Compact spacing, responsive wrapping, keyboard expansion, lazy reads, counts,
  filters, immutable codes, company scope and permission checks are preserved.
  No stylesheet, shared palette, API or database behavior was changed.
- Draft and pending Nominal titles and Review actions open the existing record
  details. Draft editing remains an explicit Edit action. Review has a separate
  Close button; a successful Approve & Close returns to the directory. Failures
  retain the review and confirmation, display the error and preserve the retry
  key. Decisions still use server capabilities, CSRF and expected versions.
- Categories and Sections currently expose only active/inactive statuses and
  activate on creation. Extending them to draft/pending approval requires a
  server lifecycle, contracts, migration and audit changes. That scope decision
  was requested from the user and remains pending; no cosmetic approval action
  was added to records that lack an approval lifecycle.
- Verification: `npm.cmd run test:unit --
tests/unit/finance-nominal-review.test.tsx
tests/unit/finance-nominal-directory.test.tsx
tests/unit/finance-hierarchy-workspaces.test.tsx
tests/unit/finance-nominal-form.test.tsx` passed 28/28. Focused ESLint and
  Prettier checks, `git diff --check`, theme audit write/check and the Impeccable
  detector passed (no detector findings; no direct feature-view font/colour
  exceptions). `NEXT_DIST_DIR=tmp/finance-plain-build npm.cmd run build:web`
  passed including TypeScript.
- `PLAYWRIGHT_BASE_URL=http://127.0.0.1:3201
PLAYWRIGHT_USE_EXISTING_WEB=true npm.cmd run test:e2e --
tests/e2e/finance-master-consistency.spec.ts` passed 6/6 at 1440/768/390px in
  light/dark themes. Covers row surface/contrast/bounds, nested and main lists,
  keyboard expansion, existing edits, draft/pending review, Close without a
  decision, failed approval/retry and return to the list after approval.
  Synthetic API routes intercept decisions; no business records were changed.
  The initial browser run failed to connect because preview startup preceded
  build completion; rerunning after the completed build passed.
- Inspected desktop/light and mobile/dark screenshots under
  `tmp/finance-plain-evidence/`. Updated controlled live Nominal workflow test
  navigation expectations, but did not run those credential-dependent scenarios.
  Activated the verified local build on port 3000 (PID 21296); all 22 web assets
  returned 200. API runtime retained. Helper: `tmp/preview-finance-plain.py`;
  logs: `tmp/finance-plain-3000.*.log`. Keep `tmp/finance-plain-build` while active.
  Safe resume: resolve the Category/Section lifecycle decision before adding
  approval states or endpoints.

## 2026-11-04 — Nominal edit form and audited Section changes

- Authorized Nominal row titles and Edit actions now open the separate, populated
  edit form in both nested Categories/Sections and the main directory. Open still
  shows details. The form uses a bounded, responsive two-column layout, editable
  name/Section, read-only code/company and automatically derived Category/type.
  Existing unavailable Sections remain visible during edits; options loads cannot
  replace them with another Section. Failed saves retain input and retry keys.
- Section changes are versioned, transactional and audited on the API. Targets
  must be active ordinary Sections of the same accounting type and company.
  Used accounts, Bank hierarchy moves, duplicate target names, forged categories,
  stale versions and unauthorized changes fail closed. Codes remain stable;
  account type, posting ownership and lifecycle state are preserved. Company-level
  names/Sections on adopted ordinary nominals may change while the approved
  catalog and original mapping remain immutable, including subsequent posting
  classification reviews. No financial transaction or automatic activation occurs.
- Updated the shared Finance contract, generated OpenAPI output, options query,
  master change transaction and additive Finance migration
  `0034_audited_nominal_section_edits.forward.sql`. The migration extends immutable
  master evidence with the target Section and guards every account parent change.
  Existing migration files were not modified. Bank/header source identities and
  all existing authorization, CSRF, idempotency and audit protections remain.
- Moved detail Edit/Refresh actions into the header, tightened summary spacing,
  and shortened posting-review explanations without removing confirmation or
  activation safeguards. Shared yellow primary buttons and pale compact list rows
  retain the requested theme. No dependency or stylesheet was added/retired.
- Verification: 57/57 tests passed via `npm.cmd run test:unit --
tests/unit/finance-nominal-form.test.tsx tests/unit/finance-nominal-api.test.ts
tests/unit/finance-nominal-directory.test.tsx tests/unit/finance-hierarchy-workspaces.test.tsx
tests/unit/finance-posting-review.test.tsx tests/unit/finance-contracts.test.ts`.
  `node tmp/verify-nominal-edit.mjs` passed 11/11 database integration tests in a
  newly created, identity-verified disposable local database, removed afterward.
  Tests cover guarded moves, actual journal usage, audit evidence, stable codes,
  replay, duplicates, cross-type/company rejection and adopted control accounts.
  `npm.cmd run test:contract -- tests/contract/openapi.test.ts` passed 6/6;
  `npm.cmd run api:generate`, `npm.cmd run api:check`, API TypeScript build,
  focused ESLint/Prettier, theme audit write/check and `git diff --check` passed.
- `NEXT_DIST_DIR=tmp/finance-edit-build npm.cmd run build:web` passed including
  TypeScript. Browser suite `tests/e2e/finance-master-consistency.spec.ts` passed
  6/6 at 1440/768/390px in both themes: nested/main Edit form navigation,
  name changes, Section selection, automatic read-only Category, stable codes,
  separate detail view, keyboard expansion and compact row contrast/bounds.
  Synthetic GET fixtures abort mutations. Inspected screenshots are under
  `tmp/finance-edit-evidence/` (forms), with list evidence retained under
  `tmp/finance-compact-evidence/`.
  The dark desktop browser smoke also passed against active port 3000. Finance's
  schema-ledger test expectations now include migration 34; the full cross-module
  migration snapshot was not run and still contains its pre-existing HR 130
  expectations, separate from the pending HR rollout.
- Deployed only Finance 34 to the active local API database using the official
  module migration runner; HR remains at 131 and other module ledgers are unchanged.
  No business records were changed. API canary and active readiness returned 200;
  API PID 2268 on 4000, web PID 34140 on 3000, all 22 web assets returned 200.
  Runtime helpers/logs: `tmp/activate-nominal-edit-api.py`,
  `tmp/activate-finance-edit.py`, `tmp/nominal-edit-api-*`, `tmp/finance-edit-3000.*`.
  Safe resume: keep `tmp/finance-edit-build` while active. The API retains the
  deployed `tmp/reference-dialog-api.mjs` startup baseline with current compiled
  modules and automatic migrations disabled; pending HR rollout is still separate.

## 2026-11-04 — Compact pale yellow Chart of Accounts rows

- Refined the shared `finance-master-row.tsx` renderer for Categories, Sections
  and Nominals: pale yellow headers, inline names/subtitles, smaller type and
  padding, neutral borders and compact list gaps. Desktop headers are 40px tall
  for the standard content; longer names and narrow layouts wrap naturally.
  Central `--nx-record-row-background` and `--nx-record-row-hover` roles keep
  the requested pale yellow in both themes, with existing dark action text.
  Shared primary buttons and other modules retain their existing theme.
- Preserved expansion, keyboard focus, lazy reads, Open/Edit navigation,
  permissions, company scope, filters, record codes, forms and all feedback.
  Expanded content keeps the theme surface for readable loading/error states.
  No API, database, dependency or posting behavior changed.
- Verification: `npm.cmd run test:unit --
tests/unit/finance-hierarchy-workspaces.test.tsx
tests/unit/finance-nominal-directory.test.tsx` passed 14/14 tests.
  `NEXT_DIST_DIR=tmp/finance-compact-build npm.cmd run build:web` passed,
  including TypeScript. Focused ESLint and Prettier checks passed for the shared
  row, both views and updated browser test. Theme audit write/check and
  `git diff --check` passed with no direct feature-view colour/font exceptions.
- `npm.cmd run test:e2e -- tests/e2e/finance-master-consistency.spec.ts` passed
  6/6 against the built preview: light/dark at 1440/768/390px, all three lists,
  compact header bounds, pale-background luminance, text/badge/action contrast
  > =4.5:1, keyboard expansion and separate edit/detail navigation. Synthetic
  > read-only fixtures block mutations. Inspected desktop/mobile screenshots:
  > `tmp/finance-compact-evidence/`.
- Activated the verified build on port 3000 (PID 69852), with all 22 static
  assets returning HTTP 200. API runtime retained. Helper/logs:
  `tmp/activate-finance-compact.py`, `tmp/finance-compact-3000.*.log`.
  Safe resume: retain `tmp/finance-compact-build` while it is the active web
  output; the pending independent API/HR rollout caveat below still applies.

## 2026-11-04 — Consistent yellow Chart of Accounts rows

- Added feature-owned `app/features/finance/components/finance-master-row.tsx`.
  Categories, Sections and Nominals now use the same shared Button primary
  variant, semantic yellow/brand tokens, responsive row spacing, badges and
  outlined actions. Replaced the unstyled native disclosure buttons responsible
  for the grey blocks. The central palette and other modules are unchanged;
  no stylesheet or dependency was added or retired.
- Sections now reuse the existing expandable Section disclosure from Categories,
  including lazy Nominal reads, loading/error/empty states, retry and load-more.
  Main Nominals use matching rows grouped by Category/Section, with Open and
  authorized Edit callbacks to the existing separate detail/edit routes. The
  Bank approval directory retains its existing table and decision workflow.
- Preserved company scope, filters, sorting/pagination, totals, record codes,
  status/version data, read-only restrictions, separate forms and posting guards.
  Fixed failed expansion retries retaining their error cache, and invalidated
  pending Nominal responses when company/search changes so earlier scope data
  cannot overwrite the current expansion. Company clearing resets visible rows.
  No API contract, database migration or live financial behavior changed.
- `npm.cmd run test:unit -- tests/unit/finance-hierarchy-workspaces.test.tsx
tests/unit/finance-nominal-directory.test.tsx tests/unit/finance-nominal-form.test.tsx
tests/unit/finance-posting-review.test.tsx tests/unit/finance-contracts.test.ts`:
  48/48 passed. Coverage includes standalone Section expansion, retry recovery,
  stale company responses, Nominal Open/Edit, denied edits and existing forms/
  approval behavior. Focused ESLint, Prettier, theme write/check and
  `git diff --check` passed. The design detector returned no findings for these
  Finance surfaces. Theme audit: no direct feature-view font/colour exceptions.
- `NEXT_DIST_DIR=tmp/finance-yellow-build npm.cmd run build:web` passed, including
  application TypeScript. `npm.cmd run test:e2e --
tests/e2e/finance-master-consistency.spec.ts` passed all six cases against both
  the preview and active web deployment: light/dark at 1440/768/390px, all three
  lists, mouse/keyboard expansion, lazy reads, real computed semantic-yellow
  backgrounds, text contrast >=4.5:1 and separate Open/Edit form navigation.
  Browser traffic uses synthetic read-only fixtures and aborts mutations; no
  live business records were changed. Screenshots: `tmp/finance-yellow-evidence/`.
- Activated the verified build on port 3000 (web PID 20880); all 22 static assets
  returned HTTP 200. Existing API process/configuration was retained. Runtime
  helper/logs: `tmp/activate-finance-yellow.py`, `tmp/finance-yellow-3000.*.log`.
  Safe resume: refresh existing tabs; keep `tmp/finance-yellow-build` intact while
  it is the active `NEXT_DIST_DIR`. The independent pending API/HR rollout caveat
  recorded below remains unchanged.

## 2026-11-04 — Remove repeated screen information

- Removed the shared company/role/industry summary chips, technical API/database
  toolbar labels, disabled preview-state control and duplicate breadcrumb group.
  Shared page introductions retain the title and actions without repeating the
  module name/description or showing connection-status badges. Meaningful
  prototype, read-only, unfinished-page and record-status labels remain.
- Applied the same header cleanup to the shared Commerce, Manufacturing, AI,
  Reports, Dashboard and master-form renderers, plus Banking registers, Finance
  master headings, HR Dashboard/Benefits and Identity. Removed disabled export
  placeholders and their endpoint explanations from Bank lists; Account Balances
  no longer reserves a column for implementation commentary. Unavailable values
  still say Unavailable. Preserved company scope, labels, filters, navigation,
  working actions, validation/errors, approvals and no-posting controls.
- Verified removed selector usage with `rg` before pruning context-summary,
  toolbar label/note and print-selector rules. No stylesheet was retired; legacy
  responsive toolbar selectors remain harmless until that toolbar is migrated.
- `npm.cmd run test:unit -- tests/unit/prototype-page-intro.test.tsx
tests/unit/prototype-shell-navigation.test.tsx tests/unit/banking-payments-list.test.tsx
tests/unit/banking-receipts-list.test.tsx tests/unit/finance-hierarchy-workspaces.test.tsx
tests/unit/reference-master-workspace.test.tsx tests/unit/identity-workspace-components.test.ts
tests/unit/bank-payment-shell-navigation.test.tsx tests/unit/bank-receipt-routing.test.ts
tests/unit/bank-reconciliation-shell-navigation.test.tsx`: 43/43 passed.
  Updated two older list-test label lookups to follow the existing `label.control`
  association instead of depending on the former nested span/input markup.
- `NEXT_DIST_DIR=tmp/ui-copy-cleanup-build npm.cmd run build:web` passed, including
  application TypeScript. Built separately from the active output to avoid stale
  runtime chunks. Theme `--write`/`--check` and `git diff --check` passed, with zero
  direct feature-view font/colour exceptions. The existing shared print
  exceptions remain documented by the theme audit.
- Focused ESLint passes for shell, Banking, Finance, HR, Identity and the new/
  updated unit tests. The six older shared-renderer files retain 32 existing
  `jsx-a11y/label-has-associated-control` errors; `node tmp/verify-header-lint.mjs`
  compared each finding against committed source: 32 before, 32 after, zero
  introduced. The design detector reports two existing unrelated accent-border
  warnings; no broad lint-clean or visual-redesign claim.
- `npm.cmd exec tsx -- tmp/verify-screen-copy-cleanup.ts`: 140 settled-route checks
  passed across representative routes in all 35 modules, two themes and
  1440/390px. Browser checks use synthetic session/Bank API fixtures and perform
  no live business writes. Evidence: `tmp/screen-copy-cleanup-evidence/results.json`
  and screenshots alongside it. This is representative route coverage, not a
  claim that all menu routes or backend workflows were retested.
- Activated the verified output on port 3000 (web PID 50276) using the existing
  launch environment retained in memory. All 22 page assets returned HTTP 200;
  the unchanged API on port 4000 remains ready with all checks `ok`. Runtime
  helper/logs: `tmp/activate-ui-copy-cleanup.py`, `tmp/ui-copy-cleanup-3000.*.log`.
- Safe resume: refresh existing tabs to load the cleaned headers. The web runs
  with `NEXT_DIST_DIR=tmp/ui-copy-cleanup-build`; keep its output intact until a
  replacement build is verified. The separate API/HR rollout caveat below remains
  unchanged. Continue any further feature-specific text cleanup by retaining
  task guidance, error/empty states and real workflow limitations.

## 2026-11-04 — Project and Location creation

- `reference-master-workspace.tsx` now opens a shared Dialog from **Add new**.
  Name is the only editable creation field; Code is read-only and allocated on
  save as `PRJ-001` / `LOC-001`. Existing details/edit/status workflows, company
  scope, permissions, dirty-state reporting and audited API writes are preserved.
- The API accepts omitted codes while retaining explicit-code compatibility.
  Allocation is serialized per tenant/company/kind in the existing transaction,
  includes inactive records and replays idempotently. No migration, dependency
  or stylesheet was added or retired.
- Passed 19 focused unit/API tests, six OpenAPI checks and 15 real PostgreSQL
  integration tests in a disposable isolated database. Workspace typecheck,
  production build, focused lint, API generation check, theme write/check and
  `git diff --check` passed. Theme audit reports no direct feature-view
  colour/font exceptions; shared print exceptions remain as documented.
- Browser interaction checks passed for both forms in light/dark at
  1440/768/390px: initial Name focus, read-only Code, empty/whitespace-disabled
  creation, Enter submission, list refresh, cancellation and Escape dismissal.
  Screenshots: `tmp/reference-creation-evidence/`. Browser checks use API fixtures;
  server allocation, concurrency, retry and audit behavior use real PostgreSQL.
- Runtime activation follow-up: the reported inline form came from the stale
  November 3 web/API processes. Restarted the verified repository services on
  ports 3000/4000 with their exact original environment retained in memory;
  no secrets were printed/saved and no migrations or business writes ran.
  Current local PIDs: web 16372, API 6024. All 22 page assets return HTTP 200;
  API readiness is HTTP 200 with every check `ok`, and served OpenAPI requires
  only `company_id` and `name` for creation.
- A canary of the full pending API startup failed its newer HR readiness floor.
  The confirmed live database remains at the separately deployed HR131 floor;
  HR132/133 enable payroll/Banking behavior and were not applied for this fix.
  The scoped API entry `tmp/reference-dialog-api.mjs` is transpiled from the
  committed startup baseline and imports current compiled modules. It retains
  the existing deployed readiness checks; the pending stricter source check
  and migrations remain unchanged for their own coordinated rollout.
  Runtime preparation/activation helpers and logs are under
  `tmp/prepare-reference-api-runtime.mjs`, `tmp/activate-reference-dialog.py`
  and `tmp/reference-dialog-*.log`. Canary processes were stopped afterward.
- Re-ran `PLAYWRIGHT_USE_EXISTING_WEB=true PLAYWRIGHT_BASE_URL=http://127.0.0.1:3000
npm run test:e2e -- tests/e2e/reference-master-creation.spec.ts` against the
  active web deployment: 12/12 browser scenarios passed. The interaction suite
  still uses API fixtures, so it creates no live business records. Evidence
  remains in `tmp/reference-creation-evidence/`; existing authorization and
  transactional allocation integration coverage is unchanged.
- Safe resume: retain the running scoped startup until the independent pending
  HR/payroll schema deployment is coordinated. A full API deployment from current
  `server.ts` requires its stricter HR floor. The live Bank workflow browser suite
  was adapted to generated codes; that full financial journey was not run for
  this master-data-only change. Refresh existing browser tabs to load the dialog.

## 2026-11-11 — Employee Lifecycle improvements (policies, cases, changes, loans)

- Lifecycle Policies: name + policy text only (effective date defaults to the
  creation day on the server); All / Active / Deactivated filter; drawer with
  delete/edit (drafts) and Deactivate (approved/active). Policy upgrades panel
  removed from this page (API kept). Migration 0150 adds
  `description`, `deactivated_by/at`; new `POST …/{policyId}/deactivate`.
- Lifecycle cases: `state` query filter; new `reject` decision and `rejected`
  state (0150 recreates the case guard and unique indexes so a rejected case
  does not block a new one); checklist items need only be marked done (no
  evidence). Onboarding filters All / Offer / Draft / Submitted / Approved /
  Rejected — "Offer" lists hires from accepted offers without an onboarding
  case. Probation: "+ Start review", workflow strip, Employee / Review /
  Approval groups. Resignation / Termination / Exit Clearance: All / Draft /
  Approved / Cancelled; edit and delete icons always visible (enabled for drafts).
- Employee Changes: Transfers (`employee-movements`) and Promotions
  (`employee-promotions`) pages in `hr-employee-changes-workspace.tsx`;
  transfer/promotion lists accept `status` (default pending). Prepare changes
  remains under People > Employment Assignments.
- Loan Benefits: Loans and Advances tabs; migration 0151 adds
  `hr_employee_loan.loan_kind`; codes LN-/ADV- previewed read-only; recovery
  component lists active fixed deduction components. Benefit rules UI removed.
- Verified: app tsc, `build:web`, API build, `api:check`, unit suite (only the
  pre-existing user-management failures), integration suites for lifecycle
  cases, policies, transfers, promotions, loans and payroll workspace on the
  test DB, theme audit, catalogue check.
- Remaining: no browser screenshots; transfer/promotion requests have no
  cancel/delete API; promotions carry no salary/department change by design;
  Payroll > Loans & Advances still lists both kinds together.

## 2026-11-11 — HR & Payroll restructure: Employee Lifecycle, retired areas

- Removed from navigation, routing, landing summaries and the parity manifest:
  Performance Management, Learning & Development, Benefits & Self-service
  (Statutory Deductions, Employee Self-service, HR & Payroll Report Centre),
  Reporting, Compliance & Audit, Final Settlements and Offboarding. Their web
  views/components were deleted (performance, learning, report-governance,
  personal leave/corrections, settlement entitlements/payroll/correction UI,
  learning certificate, performance fixture). Server API modules, contracts and
  database tables are intentionally kept; no data was removed.
- Employee Lifecycle groups: Policy & Joining (Lifecycle Policies, Onboarding,
  Probation Reviews), Employee Changes, Loan Benefits (`loans-benefits`, moved
  from Benefits; loans/advances + benefit rules tabs), Resignations &
  Offboarding (Resignations, Termination, Exit Clearance). Lifecycle pages no
  longer render a second `PageIntro` title under the section tabs.
- Lifecycle cases (`hr-lifecycle-cases-workspace.tsx`): search at the top with
  `+ Create case` beside it, compact full-width rows (`HrClickableRow`), record
  drawer with edit icon, delete icon (cancels the draft, confirmed) and
  Submit/Approve/Return in the footer. Probation Reviews no longer offers Create
  case. Onboarding/Exit Clearance forms use a compact checklist; employee and
  approved-exit pickers use `SearchableSelect`. `apply_exit` (offboarding) is no
  longer offered in the UI.
- Lifecycle Policies: searchable compact register, detail drawer with
  edit/delete for drafts and Submit/Approve/Activate. New API:
  `PATCH|DELETE /api/v1/hr/employment_lifecycle_policies/{policyId}` (draft only,
  manage permission, idempotent, audited; delete refused when referenced).
- Dropdowns: `Select`, `DropdownMenu` and `SearchableSelect` popups now sit at
  `z-[1600]` (above HR drawers/dialogs), use collision padding, grow to the
  longest option up to the available width and wrap long option labels.
  Employee-change maker drawers (Manage assignment & hire, transfer, promotion,
  manager, work location, placement) use at most two columns with full-width,
  shrinkable selects; Employment setup spans both columns.
- Verified: `npx tsc --noEmit`, `npm.cmd run build:web` (pass), ESLint on
  touched files (only pre-existing findings remain), `node
scripts/audit-ui-theme.mjs --check` (0 exceptions), manifest tests pass.
- Remaining: browser screenshots of the redesigned pages were not captured;
  e2e mobile screenshot baselines for removed pages (`offboarding`,
  `hr-report-centre`) must be regenerated for `clearance` and
  `lifecycle-policies`; `tests/hr-lifecycle-phase4.test.mjs` and
  `tests/hr-reporting-phase5.test.mjs` still import stale `app/<file>` paths;
  the new lifecycle-policy integration test needs the test database.

## 2026-11-10 — Sign-in company selection; company pickers removed

- Sign-in (`app/login/page.tsx`) is compact (logo + name, "Sign in", fields) so
  the button is visible without scrolling. After the password (and any
  organization / first-password step) it shows **Choose a company**: the user's
  active companies with an unrevoked `security_user_company_access` grant, as a
  list. Choosing one enters the ERP; the back arrow signs out completely and
  returns to username / password. Header **Sign out** (and Identity & Access)
  leaves the company only, returning to the company list.
- API: `GET /api/v1/auth/companies`, `PUT /api/v1/auth/session/company`
  (CSRF; access re-checked), `DELETE /api/v1/auth/session/company`. The Redis
  session record stores `activeCompanyId` (kept on rotation);
  `SessionResponse.active_company` is optional/nullable (compatible).
  `createActiveCompanyGuard` (app.ts, before module routers) rejects any request
  whose query/body `company_id` differs from the chosen company with
  403 `COMPANY_SCOPE_MISMATCH`. Exempt: `/auth`, `/security` (grants are managed
  across companies), `/health`, `/jobs`. Module company-access checks still
  apply; path-parameter company ids are not inspected by the guard.
- Web: `app/lib/session/active-company.ts` narrows every company directory
  (`HrApiClient.companies`, `BankingApiClient.companies`, fiscal-calendar and
  reference-master company lists) to the chosen company; screens no longer
  render a company picker (HR, Payroll, Banking, Finance, Master data, landing
  toolbars, self-service Benefits / Check In / My Attendance). Security admin
  panels keep their company selectors because they grant access to companies.
- Verified: see the batch handoff in the session; unit tests
  `tenant-sessions` and `active-company-guard`.

## 2026-11-10 — Attendance & Leave: Check In / Out and My Attendance

- Navigation (`time-workspace-navigation.ts`) now orders the sections Daily
  Attendance, Leave Setup, Shift Setup, Month-end & Payroll. Daily Attendance
  starts with the new **Check In / Out** page; "Attendance Corrections" is
  labelled **Corrections** (route `attendance-corrections` unchanged). Month-end
  starts with the new **My Attendance** page.
- New views: `hr-attendance-check-in-workspace.tsx` (employee's own check-in and
  check-out with suggested times 9/10/11 AM and 5/6/7 PM plus Now, on-site or
  remote mode, notes) and `hr-my-attendance-workspace.tsx` (From/To range, summary
  tiles, Monday-first calendar, records table, CSV export). Shared pieces live in
  `components/hr-attendance-records.tsx`; the HR Monthly Attendance employee
  dialog reuses the tiles and table when the user has `hr.attendance.punch.read`.
- Live API: `GET /api/v1/hr/self_service/attendance`,
  `POST /api/v1/hr/self_service/attendance/punches` (employee binding is the
  authority; idempotent, audited, period-lock enforced) and
  `GET /api/v1/hr/attendance_records` (HR, attendance + punch read). Migration
  HR144 adds `work_mode` and `note` to `hr_attendance_punch`.
- Day rules (`server/api/src/modules/hr/self-attendance.ts`): 7h or more is
  Completed, 4h to under 7h is Early leave, under 4h is Half day; a check-in
  after 11:00 is Late. The work date and times use the employee's shift time zone
  for today, else the database session zone; overnight shifts are not split.
- Verified: typecheck, unit and integration tests (new
  `hr-self-attendance` suites plus attendance/leave suites), `git diff --check`,
  theme audit (zero exceptions), catalogue check and `npm.cmd run build:web`.
  Browser evidence: jsdom-rendered screens with the built CSS in Edge, light and
  dark at 1280px and 390px. Not yet checked with a signed-in session in the
  running app.
- Follow-up (same day): Check In / Out cards are compact rows (editable time,
  Now, suggested times) with one **Save** below them and this month's records
  table underneath. Saving again replaces today's self-recorded time:
  `POST /api/v1/hr/self_service/attendance/day` records a new punch and an
  immutable `hr_attendance_punch_amendment` row (migration HR147); every punch
  reader (daily attendance, month close, self records) skips replaced punches.
  Device-recorded punches stay HR-corrected only.
- Follow-up 2: the all-employee **Attendance** page (`daily-attendance`) now
  carries `permission: "hr.attendance.read"` in the workspace definition, and
  `HrOperationsWorkspace` hides permission-gated pages from the landing cards and
  section tabs for roles without it (admins/HR/managers keep it; the API already
  rejects the list without it). My Attendance drops the records table (Check In
  / Out shows it) and the Current month / Show attendance buttons: From / To
  apply on change and **Export** downloads exactly that loaded range.
- Follow-up 3: **Attendance → Payroll Inputs** is retired as a menu page. It was
  a read-only list of a locked month's `hr_payroll_input` rows, which are copied
  from the same processed close-run rows Attendance Period Close already lists.
  Period Close now shows a "Locked · frozen as payroll inputs" notice instead of
  the cross-link; `attendance-payroll-inputs` stays a hidden alias that opens
  Period Close. The API endpoint `GET /api/v1/hr/attendance_payroll_inputs`
  and `HrApiClient.payrollInputs` are unchanged (contract kept). Its landing
  summary loader and e2e journey step were removed; catalogue regenerated.
- Safe resume: the Daily Attendance screen already reads these punches; a
  configurable per-company rule set (presets, 7h minimum, late time) would
  replace the constants in `attendanceRecordRules`.

## 2026-11-06 — HR drawer content layout and footer actions

- `hr-detail-tile.tsx` now defines the drawer anatomy: `HrDetailSummary` (code,
  status pill, context line), `HrDetailFigures` (key counts, optional progress),
  `HrDetailGroup`/`HrDetailTile` (fixed 9.5rem label column, "Not recorded" empty
  state, `mono`/`hint`), `HrDetailSection`, `HrDetailNote`, `HrDetailAudit`,
  `HrStatusPill` and `hrDisplayDate`. Status tones use `--nx-success/warning/danger`.
- `HrMasterSheet` footer: every action sits bottom-right and uses the primary
  (yellow) treatment; the Add Employee wizard spacer was removed.
- Converted drawers: job openings, manpower requisitions, recruitment pipeline,
  candidates, interviews, offers, offer to employee, employee record, employee
  drafts, shifts, shift assignments, job grades, configured masters, master
  catalogues, organisation structure, organisation-masters demo. Forms inside
  these drawers are grouped under section titles with short fields two per row.
- Preserved: handlers, permissions, API calls, footers' contents, form state and
  validation. Drawers show only fields their API returns.
- Verified: `tsc --noEmit`, `git diff --check`, theme audit `--write`/`--check`
  (zero exceptions) and `npm.cmd run build:web` passed. Browser check of the
  drawers (light/dark, mobile) still to do.
- Safe resume: new HR drawers should compose these helpers rather than custom
  label/value markup.

## 2026-11-06 — Narrower HR record drawer

- `HrMasterSheet` (shared by every HR & Payroll drawer, including `HrRecordDrawer`)
  now caps at `sm:max-w-[34rem]` (544px) instead of `sm:max-w-2xl` (672px). Below
  640px it remains full width.
- Kept the interview summary and attendance evidence metrics at two columns
  inside the drawer so they are not squeezed into four 112px columns.
- Theme audit (`--write`/`--check`) passed with zero exceptions; `git diff --check`
  and `npm.cmd run build:web` passed. No browser evidence captured for this batch.
- Not changed: Finance journal editors and the Identity & Access sheet use their
  own widths. No stylesheets retired.
- Safe resume: if a drawer form looks cramped, cap its grid at two columns rather
  than widening the shared sheet.

## 2026-11-11 — Thousands separators on money entry fields

- Added shared `AmountInput` (`app/shared/ui/amount-input.tsx`) and helpers
  (`app/shared/model/amount-format.ts`, tests in `tests/unit/amount-format.test.ts`).
  Money fields group thousands while typing (1,000 · 10,000 · 1,000,000), keep the
  caret in place, accept pasted "PKR 12,500.00", and emit the unformatted raw value
  via `onValueChange(raw, amount)`. With `name`, a hidden input posts the raw value.
  Negatives only with `allowNegative`; precision via `decimals` (default 2).
- Converted: Sales (receipt/payment amount, allocations, bulk receipts, opening
  balance, credit limit, line rate, FX rate); Banking (18 fields: entry line amounts,
  transfer amount/charge, reconciliation balances, statement filters, overdraft, rates);
  Finance (currency rates, journal debit/credit, FX rounding tolerance); HR (salary
  bands, requisition salary, offer gross, settlement rates/corrections, payroll
  statutory money fields, adjustments, loans, structure amounts, learning cost);
  Commerce rates/freight/expenses; Master-data limits, cost, prices, MRP; shell
  prototype rate line; shared module-view amount filters.
- Preserved: raw values reach validation/API unchanged (no commas), existing decimal
  limits (8 for bank amounts, 18 for currency rates, 4 for HR money), labels/ids/aria.
- Deliberately left as numeric inputs: quantities, percentages, days, minutes, counts.
- Verification: tsc 0 errors; unit tests 1105 passed, 2 failing in
  `user-management-components.test.ts` (security users — untouched, pre-existing);
  lint counts unchanged versus HEAD on touched files; theme audit clean; `build:web` passed.
- Resume point: browser check of each converted screen in light/dark at
  desktop/tablet/mobile widths.

## 2026-11-11 — Sales UI audit fixes (Sales, Revenue, Customers)

Browser walkthrough of every Sales/Revenue/Customers screen at 1440, 820 and
390 px plus dark mode (`tmp/sales-ui-audit/audit.mjs`, screenshots in
`tmp/sales-ui-audit/shots`).

- **Receipt Preview/Print opened off-centre** (reported): the voucher viewer
  was rendered inside the receipt side panel, so it lived in the panel's z-50
  stacking context under the shell sidebar (z 60), which covered its left half
  and the toolbar title. New `components/document-viewer.tsx`
  (`DocumentViewerFrame`) is a portalled Base UI dialog used by both the
  receipt voucher and the invoice/quotation PDF viewer: centred over the whole
  window, focus moves to Close, Escape closes only the viewer and leaves the
  panel open, `data-print-viewer` print rules unchanged. The voucher now
  scales to fit phones like the invoice PDF.
- **Side panels and dialogs under the sidebar**: Sales sheets, dialogs and
  discard prompts used the primitives' default z-50, so the sidebar stayed
  undimmed and clickable. `salesLayer` in `sales-ui.tsx` sets panels to
  z-160/161 (shell modal layer), dialogs over panels to 170/171, viewer 175;
  toasts (180) stay on top.
- **Panel header gap**: `SheetTitle`/`SheetDescription` and dialog titles kept
  the browser's default h2/p margins (~15 px each). Sales usages now pass
  `m-0` (HR already uses `m-0!`). The shared primitives were not changed.
- **New Invoice / New Quotation scrolled sideways on tablet and phone**: an
  `sr-only` table header escaped its `overflow-x-auto` wrapper. All Sales
  table scroll wrappers are now `relative`.
- **Lists**: money and date cells no longer break onto two lines
  (`ListColumn.nowrap`; right-aligned columns never wrap). Invoices list: Issued
  by and Received are optional in Filter so Status fits at 1440 px. Batch
  sheets are wider (`max-w-5xl`) so their grid is not clipped. Page headers sit
  beside their actions only from `xl`, so action buttons no longer stack.
- Preserved: routes, panels, handlers, discard guard, auto-print, print
  output, column chooser storage, all mock workflows (no posting).
- Verified: browser checks above (preview centred/covers shell/Escape,
  delete dialog above panel, invoice PDF covers shell, no horizontal page
  overflow, no console errors), `tsc`, eslint (sales), sales unit tests 16/16,
  `git diff --check`, UI theme audit 0 exceptions, `npm run build:web`.
- Not changed (outside Sales scope): the shared `Sheet`/`Dialog` primitives
  still default to z-50 and browser heading margins; other features override
  locally. The Nexora AI launcher (z 1350) floats above all overlays by design.

## 2026-11-11 — Sales document currencies

- `app/shared/constants/countries.ts`: `CURRENCIES` is now the full active
  ISO 4217 list (154 codes, checked against `Intl.supportedValuesOf`), plus
  `currencyDigits` (ISO minor units: JPY 0, KWD 3), `currencyName` and
  `currencyLabel`. Customer preferred/bank currency selects use it unchanged.
- Quotations, orders, invoices and Receipts documents carry optional
  `currency` + `fxRate` (PKR per 1 unit). Missing = PKR, so existing records
  and fixtures are unchanged. New `components/currency-fields.tsx` (searchable
  currency + rate) is used by the document form and the receipt form.
- Rules (`model/sales-currency.ts`, `sales-workflow.ts`): a document's amounts
  stay in its currency; exposure, open balance, money on account, credit limits
  and list metric tiles are PKR at each document's rate. Receipts allocate and
  offset only within the same currency; returns use the original's currency;
  an invoice from an order keeps the order's currency. Batch Receipts/Payments
  rows are PKR; Batch Invoice Receipts posts one receipt per customer and
  currency at the invoice rate. Catalogue (PKR) prices convert at the rate.
- Verified: tsc, eslint (sales + shared constants), sales unit tests 16/16,
  full unit suite (2 pre-existing failures in
  `tests/unit/user-management-components.test.ts`, Security, untouched),
  `git diff --check`, UI audit 0 exceptions, `npm run build:web`.
- Remaining: browser evidence (light/dark, mobile) for the currency fields;
  rates are typed by hand in the prototype — the live flow should default them
  from the Finance currency-rate API for the document date and post FX
  gains/losses on settlement server-side.

## 2026-11-11 — Sales Create Invoice form and list pagination

- Create Invoice (fulfilment panel, Pick, Pack & Delivery "Delivered" tab,
  sales order record) now opens `DocumentEntry` prefilled from the delivered
  order via `invoiceDraftFromOrder`; the invoice is saved and linked only on
  Save (`saveDocument` → `linkInvoiceToOrder`). `createInvoiceFromOrder` is
  kept as draft + save for tests. Customer is locked to the order's customer.
- `list-view-options.tsx`: finalized pager (`ListPager` + `usePagedRows` with
  a filter reset key) under all six Sales lists; rows per page moved from the
  Filter menu into the pager; default 10 rows.
- Verified: `tsc --noEmit`, eslint on `app/features/sales`, sales unit tests
  (12 passed, one new), `git diff --check`, UI audit `--write`/`--check`
  (0 exceptions), `npm run build:web`. Browser evidence still to capture:
  light/dark and mobile width for the pager and the prefilled invoice form.
- Still mock: Sales has no API; invoice creation remains session-only.

## 2026-11-11 — Sales review decisions (quotation approval, receipts, sale return, filter)

From the Sales Module Quotation and Invoice Review (11 Nov 2026) and the reference
screenshots. All Tailwind + shadcn primitives; no stylesheet added or retired.
Workflow detail: `docs/architecture/sales-simplified-workflow.md`.

- **Model** (`app/features/sales/model`): quotation `Open` → `Draft`, optional
  `approver`, self-approval, named-approver decisions (reason only for reject /
  changes), no auto order on approval, Confirm Order, Reset to Draft, delete
  drafts only. Orders are `Draft | Confirmed`; Packed/Delivered/Invoiced are
  derived fulfilment (`fulfilmentStage`). Receipts page documents typed
  Receipt/Customer payment/Return receipt/Return payment (RCT/CPY/RRC/RPY) with
  Draft/Posted, multi-invoice allocation, on-account money, reversals, offsets,
  batch posting and duplicate detection. Sale returns are multi-line and credit
  the invoice. New `sales-approvers.ts` directory. Fixtures migrated.
- **New shared Sales components**: `list-view-options.tsx` (Filter: column
  chooser + rows per page + pager, applied to every Sales list),
  `discard-guard.tsx` (discard prompt), `money-forms.tsx` (receipt/payment/return
  forms and batch sheets), `money-voucher.tsx` (Print/Preview voucher).
- **Views**: Receipts rebuilt (Add New ▾ / Batch ▾ hover menus, record action
  bar, Draft → Posted stepper, ribbon, duplicate warning); invoice panel is
  read-only with no header actions and a **Receive Payment** footer button
  (payment form removed); Sale Return moved to **Add New ▾** on the Invoices
  page (shared `components/action-menu.tsx`, also used by Receipts); quotation record (Approve/Submit/approver decisions, Confirm Order,
  Reset to Draft, Delete, Preview/Download PDF/Print, quotation band); order
  record (Draft/Confirmed + fulfilment pill, order band, delete draft); entry
  form Approver field; delivery, customers and recurring lists use the Filter.
  Add New/Batch menus moved from Recurring Bills to Receipts.
- **Retired**: `views/sales-control-views.tsx` (Sales Returns, Pricing &
  Discounts, Sales Approvals, Sales Reports) after `rg` confirmed no other
  users; the Returns & Control menu group; redirects added for the old ids.
- **Verified**: `tsc --noEmit` (0 errors); ESLint on `app/features/sales`,
  `app/shell/config/prototype-data.ts` and the new test (clean);
  `vitest tests/unit/sales-workflow.test.ts` (11 passed); `git diff --check`;
  `node scripts/audit-ui-theme.mjs --write` and `--check` (0 font / 0 colour
  exceptions); `npm.cmd run build:web` passed (after disk space was freed).
  Not yet browser-checked: login needs the local API, database and credentials.
- **Resume point**: browser-check Quotations,
  Sales Orders, Pick Pack & Delivery, Invoices (Add New › Sale Return), Receipts (Add New,
  Batch, record actions) and the Filter menu at desktop/tablet/mobile in light
  and dark. Access & Control page (per-module User/Manager/Admin) is still to
  design. Everything remains mock data; nothing posts to ledger, stock or bank.

## 2026-11-11 — Sales Receipts page under Invoices

- New `app/features/sales/views/sales-receipts-view.tsx` (Tailwind + shadcn
  Sheet/Button, no stylesheet): Receipts list with metrics, search and
  customer/method/source filters; receipt side panel; New Receipt side panel.
- Menu: `sales/receipts` added after Invoices; Invoices page header gains a
  **Receipts** button. `RCT-` codes route to the receipt panel. Retired
  customer-receipt deep links now redirect to Receipts instead of Invoices.
- Shared `components/payment-fields.tsx` now renders the payment inputs for both
  the invoice panel and New Receipt; `patchPayment`, `openInvoices` and a
  `source` argument added to `recordInvoicePayment` (default "Invoice", so
  existing Save Receipt behaviour is unchanged).
- Verified: `tsc --noEmit`, ESLint on `app/features/sales`, `git diff --check`,
  theme audit --write/--check (0 exceptions), `npm run build:web`.
  Not yet browser-checked (light/dark, mobile widths).
- Still mock data; nothing posts to the ledger or bank. No stylesheets retired.

## 2026-11-10 — International customer form, customer panel, panel close on save

- Customer form rebuilt (`app/features/sales/components/customer-*.tsx`,
  `views/sales-customers-view.tsx`): only Overview mandatory; international
  phone (searchable calling-code selector), structured billing/shipping
  addresses with country selector and postal validation, tax + flexible
  identification, extended payment terms & credit, multi-field bank accounts
  (masked in summaries), notes and session-only attachments.
- Customer list now shows type, contact, opening balance, outstanding, credit
  limit and status; clicking a row opens a right-side panel (status, opening
  balance, all sections). Old full-page customer record removed (deep links to
  CUS- codes open the panel). Opening balance now feeds outstanding balance and
  credit exposure.
- Invoices: Save invoice / Create Invoice return to the list with no panel open;
  Save Receipt closes the panel on success only.
- Shared: `app/shared/constants/countries.ts`,
  `app/shared/model/international-validation.ts`; optional `valueLabel` and
  `searchPlaceholder` props added to `SearchableSelect` (backward compatible).
- Verified: `tsc --noEmit`, focused ESLint, theme audit --check (0 exceptions),
  `npm run build:web`, and an Edge walkthrough (15 checks, light/dark, 390px, no
  console errors). Evidence: `tmp/customer-form-check/`.
- Known: flag emoji render as two-letter codes on Windows. Still mock data; no
  Customer API. No stylesheets retired.

## 2026-11-10 — Simplified Sales, Revenue and Customers workspace

- Added `app/features/sales` (Tailwind + shadcn primitives, no feature
  stylesheet) implementing the approved "Nexora Simple Sales" artifact: Purchase-
  style lists, entry forms and records with one next action; Delivery dialog;
  invoice PDF viewer with real PDF download and sheet-only printing; Customer
  Receipts; tabbed customer form; Returns & Control pages; Recurring Bills.
- Sales, Revenue and Customers menus rebuilt in `prototype-data.ts`; new
  `inline` menu groups (no "Selling" header) and `retiredPageRedirects` for old
  deep links. Sidebar now renders each page link once (previously every group
  listed its pages twice) and shows waiting counts on Pick, Pack & Delivery and
  Sales Approvals. Commercial workspace now serves Purchases/Suppliers only.
- Preserved: routes for all other modules, record deep links via `recordRef`,
  keyboard row opening, focus states, light/dark tokens. Mock data only; no API.
- Verified: `tsc --noEmit`, focused ESLint, theme audit (0 exceptions),
  `git diff --check`, `npm run build:web`, and an Edge walkthrough on
  localhost:3001 covering the full quotation→receipt flow, over-limit approval,
  validation, five legacy redirects, dark theme and 390px width (no overflow,
  no console errors). Evidence: `tmp/sales-impl-check/`.
- No stylesheets retired. Safe resume: build the Customer API, then swap the
  session store for a feature data adapter. Details:
  `docs/architecture/sales-simplified-workflow.md`.

## 2026-11-02 — Sidebar search icon contrast

- Set expanded and collapsed sidebar search SVGs to the semantic sidebar text
  colour explicitly, preserving filtering, focus and navigation behavior.
- Browser checks passed for both icons in light/dark themes and filter interaction.
  Evidence: `tmp/search-icon-evidence/`. Theme audit passed with zero direct
  feature-view colour/font exceptions. Production build, shell lint and
  `git diff --check` passed. No stylesheets retired.
- Safe resume: retain the sidebar foreground role for icons on its dark surface.

## 2026-11-02 — Nexora branding, footer toggle and text-sized icons

- Centralized visible naming as Nexora, removed the sidebar subtitle, and added
  a shared folded-N mark plus matching favicon. Replaced module code tiles and
  header/dashboard glyphs with outline vectors at the surrounding text size.
- Moved desktop collapse/expand to one circular lower-edge double-chevron
  control, retaining state/keyboard behavior and mobile menu controls. Added
  scroll clearance; preserved routes, APIs, record state and activity badges.
- Passed eight browser scenarios in both themes/four widths, 10 focused tests,
  production build, focused lint, theme audit and diff checks. No stylesheet
  retired; favicon amber is a deliberate brand-art exception.
- Changed surfaces, evidence and safe resume point:
  `docs/architecture/nexora-branding-polish.md`.

## 2026-11-02 — Navigation/search fixes and reference graph style

- Moved rail expansion into the header, made collapsed module search expand and
  focus its filter, corrected sidebar search contrast/autocomplete/focus, and
  aligned tablet state with visible navigation. Compact header controls avoid
  overlap when tablet navigation is expanded. Removed the obsolete floating
  reopen selector after usage verification; retained the active shell stylesheet.
- Global search now uses shared Dialog focus/keyboard behavior. Charcoal module
  flyouts use readable full-width links and current-route highlighting. Removed
  mock-only review rows and navigation page counts without changing live API
  master controls, route guards or source/prototype labeling.
- Shared graph categories now use the approved reference's warm palette in both
  themes, monotone line joins and slimmer rings. Preserved data, labels, status
  roles, series assignment and accessible table equivalents. Palette gates and
  no-overshoot tests cover the rendering changes.
- Passed eight browser scenarios at four widths/both themes, six palette gates,
  12 focused tests, production build, focused lint, theme audit and diff checks.
  Evidence, changed surfaces and safe resume point:
  `docs/architecture/navigation-chart-reference-polish.md`.

## 2026-11-02 — Reference warm theme and responsive filters

- Adapted the user-selected `Nexora_ERP/design-templates/dashboard-v1` palette
  through central tokens: charcoal sidebar, off-white workspace, white cards,
  amber actions, olive text and a coordinated charcoal dark mode. Removed old
  role-level palette overrides. Updated shared geometry, typography, controls,
  overlays and featured dashboard metrics; preserved the ERP's own workflows.
- Added shared `FilterBar`, persistent select labels and accessible date names.
  Search/status/date/clear behavior and saved views remain unchanged. Bounded
  commercial grids, AI answer content and table-position containment resolve
  mobile document overflow while preserving local table scrolling.
- Migrated fixed ordinary UI colours in 12 feature views to semantic roles.
  Kept categorical chart meaning, ordinal ramps, deliberate artwork and print
  output; no stylesheet retired. Theme audit now has zero font/colour view
  exceptions, with deliberate standalone print exceptions documented separately.
- Production build, workspace typecheck, 34 focused tests, central-component
  lint, theme audit and diff checks pass. Functional filter acceptance passes
  12 light/dark desktop/tablet/mobile contexts. Expanded lint retains 25 existing
  label/effect-state findings in legacy renderers; no clean global lint claim.
- Final browser sweep passed 160 settled-route checks covering representative
  routes in every module plus HR/Identity details in both themes at 1440/390px,
  with no page errors or document overflow. Core text/action contrast pairs pass
  4.5:1. Evidence: `tmp/reference-theme-evidence/results.json`.
- Scope, palette, evidence and safe resume point:
  `docs/architecture/reference-theme-adoption.md`.

## 2026-11-02 — Identity & Access sheets and full-width registers

- Added feature-owned `identity-sheet.tsx` using shared Sheet primitives for
  user creation/detail/edit, role creation/edit, assignment/approval confirmations,
  immutable details, access-review campaigns, delegation/impersonation requests,
  session-policy drafts and Bank self-approval grants. Registers use available
  width; user and campaign detail no longer reserve permanent right columns.
- Preserved existing authority and API callbacks, independent approval/override
  controls, audit/version behavior and wizard storage. Fixed route remounts
  resetting user edit mode, Back retaining an old selected user, and restoring
  wizard selections before authorized options loaded. Added shared-contract
  validation for policy values and explicit reason/confirmation for grant revoke.
  No stylesheet was added or retired.
- Passed 48 UI/unit cases and 25 security integration cases; the last-admin test
  now uses rolled-back fixture isolation, and the named disposable administrator
  fixture restores version history safely between tests. Targeted browser checks
  verify edit conflict recovery, history and saved drafts at three widths.
- Final isolated browser sweep passed 88 checks across 11 views in both themes
  at 1440/820/390/320px, including grant management sheets, with no page errors
  or document overflow. Evidence: `tmp/identity-sheet-evidence/results.json`.
- Full workspace typecheck, production build, focused lint, theme write/check
  and patch whitespace checks pass. Existing theme exceptions are unchanged.
  Details/safe resume point: `docs/architecture/identity-sheet-migration.md`.

## 2026-11-02 — Restart merged HR enhancement branch

- Fetched origin and verified `shoaib_nexora` matches remote commit `749c06a`
  (HR page enhancement, PR #3). The merged shell contained duplicated drawer
  JSX, `connectedWorkspace` and search declarations that prevented compilation.
  Repaired `app/shell/prototype-shell.tsx`, retaining compact HR workspaces,
  hidden-page filtering and current navigation-page highlighting.
- Full workspace typecheck and production `build:web` passed after repair;
  theme write/check and `git diff --check` passed with existing exceptions
  unchanged. No stylesheets retired. Restarted local API against the existing
  isolated UAT database and refreshed the local web runtime; no data migration
  or business-record changes performed. Merge repairs remain local changes.

## 2026-11-02 — Full-width lifecycle policy register

- Removed the persistent authoring/approval side panels from
  `hr-lifecycle-policies-workspace.tsx`. Company selection and Create draft
  policy now share a responsive toolbar; the policy table fills the available
  workspace width and scrolls locally on narrow screens.
- Submission, approval and activation each open the shared right-side record
  drawer for the selected policy, with a required reason, company/name/version
  context, busy guard and inline errors. Success closes the drawer and refreshes
  the register. Existing API calls, CSRF/idempotency, independent reviewer and
  super-admin override restrictions, separate activation and policy upgrades
  remain intact. Creation retains its existing drawer and automatic code.
- No feature stylesheet added or retired. Browser checks passed at
  1440/820/390/320px in light/dark: full-width register, no document overflow,
  create and submission drawer open/close, and required submission reason.
  No business records were submitted by this UI check. Evidence and screenshots:
  `tmp/lifecycle-layout-evidence/results.json`.
- Production `build:web`, focused ESLint, theme audit write/check and
  `git diff --check` passed. Theme audit retains zero font and 12 existing colour
  source exceptions. This batch covers the lifecycle-policy page; other
  workspace layouts retain their existing behavior.

## 2026-11-02 — Employee drafts width and vertical record layout

- Removed the obsolete two-column list/detail grid from
  `hr-employee-drafts-workspace.tsx`; the list now fills the available workspace
  width, while review remains in the existing right drawer. Company/search
  controls fit narrow screens; the table retains local horizontal scrolling.
- Updated `hr-employee-record-workspace.tsx` to stack placement, work profile and
  related navigation vertically. Fields use individual rows, reset inherited
  definition margins and wrap long email values. API calls, permissions,
  submission actions and record navigation remain unchanged. No CSS retired.
- Browser verification passed 16 page layout checks plus eight drawer open/close
  checks in light/dark at 1440/820/390/320px, with no page errors or document
  overflow. Screenshots/results: `tmp/employee-layout-evidence/`. Production
  `build:web`, theme audit write/check and `git diff --check` passed. The audit
  retains zero font and 12 existing feature colour source exceptions.
- Focused lint reports five existing effect-state/label findings in these
  views; no loading or mutation logic was refactored for this presentation fix.

## 2026-11-02 — HR Banking completion and fictional work queues

- Activated `HrPayrollPaymentWorkspace` for Payment Batch and replaced the
  explicitly deferred HTTP handlers with authenticated, validated no-store reads
  and CSRF/idempotent mutations. Salary review uses the shared responsive record
  drawer. Journal navigation preserves company/month; posted salary evidence
  opens its actual Bank Payment. The loan drawer also links to Bank Payments.
- Added HR132–133 to restore deferred obligation/evidence guards and require
  distinct Banking actors and exact carrying-value parity. Added a feature
  readiness check so unupgraded installations remain unavailable. Existing
  payroll, Finance, Banking, loan and payslip lifecycles remain owned by their
  original services; unsupported FX and confirmed-settlement corrections remain
  blocked. No feature stylesheets were added or retired.
- Promoted Payment Batch for this verified scope. The generated inventory now
  distinguishes 76 connected data/workflow routes and 11 navigation hubs, with no
  unlinked HR catalogue routes. Details: `docs/architecture/hr-banking-completion.md`.
- Added a repeatable API-only fictional HR seed with eight employees (four active,
  two pending approval, two drafts), organisation/master setup, contacts,
  recruitment screening work, shifts/leave, learning and Performance records.
  Separate maker/reviewer sessions completed 88 API operations. Rerun confirmed
  no duplicates. See `docs/architecture/hr-demo-data.md` and the receipt manifest
  at `tmp/hr-demo-data/manifest.json`.
- Actual browser salary preparation, independent approval, Banking posting and
  confirmation passed 48 checks in both themes at 1440/820/390/320px, including
  native required input validation, conflict feedback in the drawer, forbidden
  maker self-approval, exact zero outstanding and Banking evidence links. No
  horizontal overflow or runtime errors occurred. Evidence:
  `tmp/hr-banking-evidence/results.json` and screenshots.
- Final full HR sweep passed 192 checks across 87 routes at desktop/mobile
  widths with no runtime errors or horizontal document overflow. Evidence:
  `tmp/hr-banking-route-sweep/results.json`. Fixed the operational employee
  directory to exclude retained profile-draft assignments, preserving separate
  draft and immutable history workflows; added a regression assertion.
- Verification passed: 96 integration cases across Banking/Payroll/HR foundation
  and offer handoff, 83 focused unit/API cases, two catalogue regressions, full
  workspace typecheck, production `build:web`, focused lint and standalone seed
  script types, generated API/catalogue checks, theme audit write/check and
  `git diff --check`. Theme findings remain zero font and 12 existing feature
  colour source exceptions. Only the isolated UAT database received HR132–133;
  other environments require the standard migration workflow before activation.
- Expanded lint still reports 31 existing findings in the monolithic HR
  repository and offer-handoff test (unused variables and prefer-const). Focused
  workflow lint passes; repository-wide lint is not claimed clean. Details are
  recorded in `docs/architecture/hr-banking-completion.md`.

## 2026-11-02 — Automatic HR codes and API coverage inventory

- Extended automatic code entry to employees and offer handoff, shifts, leave
  types, Payroll components/structures/loans, lifecycle policies, training
  programmes and monetary overtime policies. Organisation master forms retain
  their existing previews but now request final server allocation at save.
- Added the shared API allocator and additive HR migration 131. Allocation is
  scoped to the existing uniqueness rules, serialized inside the authorized
  mutation transaction and replay-safe. All historical and inactive codes are
  retained; external evidence and statutory/currency/country identifiers remain
  editable. No feature stylesheets were added or retired.
- Generated Payroll component codes work in formulas using `[PAY-001]`; legacy
  formulas and subtraction keep their meaning. Updated the contract and generated
  API documentation. Details: `docs/architecture/hr-automatic-record-codes.md`.
- Corrected stale Learning, Benefits, Lifecycle policy, Compliance and workspace
  renderer labels in the generated HR parity inventory. Added an explicit
  `api_integration` column and `docs/parity/hr-api-coverage.md`: 75 API-connected
  views, 1 read-only API view, 11 navigation hubs, 0 mock/unlinked active routes.
  This source wiring inventory is not production certification of all workflows.
- Browser verification passed 48 read-only checks across eight create drawers,
  both themes and 1440/820/390px widths. Automatic code fields were read-only;
  drawers fit the viewport with no horizontal overflow or runtime errors.
  Evidence: `tmp/hr-auto-code-evidence/results.json` and screenshots.
- Migration 131 is applied to the isolated UAT/test database. Deployment to any
  other database requires its normal migration run before this API/UI batch.
- Verification passed: full workspace type-check, production `build:web`, 24
  allocator integration cases (including every allocation source, concurrency,
  rollback, replay and retained inactive records), existing Payroll/Learning and
  Shift/Leave integration suites, 46 Payroll arithmetic/formula unit cases,
  catalogue regression tests, generated API/catalogue checks, theme audit and
  `git diff --check`. The shared allocator, inventory generator and primary
  code-entry surfaces pass focused lint. Existing employee/offer/shift screen
  label and effect lint findings remain recorded in `tmp/hr-auto-code-lint.json`.
  Theme exceptions remain unchanged at 0 font and 12 feature-view colour files.
- Reloaded the local API with the compiled backend against the migrated isolated
  UAT database. API readiness and the web root both returned HTTP 200.

## 2026-11-02 — Remaining HR add/update record drawers

- Moved the remaining embedded HR create/edit surfaces into the shared
  `HrRecordDrawer` right-side sheet. The completed batch covers Payroll records,
  Payroll runs, statutory and overtime setup, Performance records and contributor
  assessments, Learning records and attendance evidence, Lifecycle cases and
  policies, employee policy-upgrade requests, benefit and encashment rules,
  personal leave drafts, and governed disclosure policies/report exports.
- Preserved the existing API clients, schemas, payloads, permission and eligibility
  guards, idempotency handling, record versions, validation, notices, errors and
  success refresh behavior. Drawers cannot be dismissed while a save is active;
  successful mutations close through each screen's existing success path.
- Kept searches, company/month selectors, calculators, read-only evidence,
  approval/decision confirmations and posting controls in their original page or
  confirmation-dialog context. This batch changes editor presentation only and
  does not bypass segregation of duties or turn prototype actions into live
  financial posting.
- Authenticated browser verification passed 36 responsive assertions across six
  live seeded routes in light and dark themes at 1440px, 820px and 390px. Each
  tested drawer stayed right-aligned, fit the viewport and introduced no document
  or drawer horizontal overflow. Mutating HR requests were intercepted, so no
  records or workflow states changed. Evidence is in
  `tmp/remaining-hr-drawer-evidence/results.json` and its screenshots.
- The current seed did not expose eligible create actions for Onboarding, company
  benefit rules or personal leave in either theme; those drawers were converted,
  formatted, type-checked, linted and production-built but their state-dependent
  triggers were not bypassed for browser testing.
- Focused lint, TypeScript, production `build:web`, theme audit and diff checks
  passed. The feature-view theme audit remains at 0 font exceptions and 12 existing
  semantic-colour exceptions; no page-specific font or colour override was added.

## 2026-11-02 — Complete compact HR workspace navigation

- Extended the approved compact Organisation / People / Recruitment pattern to
  every remaining HR section. Payroll, Performance Management, Learning &
  Development, Employee Lifecycle, Benefits & Self-service, and Reporting,
  Compliance & Audit now each have one short sidebar entry and a searchable,
  grouped workspace hub. The expanded HR sidebar and mobile module drawer no
  longer render long nested page lists.
- Added six live workspace routes: `payroll-workspace`, `performance-workspace`,
  `learning-workspace`, `employee-lifecycle-workspace`,
  `benefits-self-service-workspace`, and `hr-compliance-workspace`. All existing
  81 HR page routes remain available through hub cards, workspace filters, global
  search, direct URLs and existing in-screen links. No API contract, permission,
  lifecycle transition, payroll control, form payload or record state changed.
- Preserved the existing Organisation master sheets and People / Recruitment
  record drawers for add, view and update actions. Existing forms and approval
  confirmations in Payroll, Performance, Learning, Lifecycle, Benefits and
  Compliance remain owned by their current screens; the navigation migration did
  not replace working mutations with static UI or introduce unsupported editing.
- Responsive authenticated browser verification passed 192 checks: all 87 HR
  catalogue routes at 1440px and 390px, all six new hubs at both widths, six
  representative connected child screens, all 11 compact sidebar entries and
  absence of nested legacy HR page lists. Every route rendered content without
  document-level horizontal overflow or browser runtime errors. Visual inspection
  passed for the desktop Payroll hub and mobile Employee Lifecycle hub. Evidence:
  `tmp/hr-all-workspace-evidence/results.json`, `payroll-hub-desktop.png`, and
  `lifecycle-hub-mobile.png`.
- Production web build (including TypeScript), generated catalogue, theme audit,
  focused lint and diff validation passed. The audit remains scoped to feature
  view source files; existing central colour exceptions are unchanged and are not
  presented as an all-menu-screen completion percentage.

## 2026-10-30 — People and Recruitment record drawers

- Added `HrRecordDrawer`, reusing the Organisation & Masters sheet presentation.
  It provides a right-side desktop drawer, full-width mobile layout, independently
  scrolling form body, labelled heading, close controls, in-drawer feedback and
  busy-state dismissal guards. Existing state, form validation, APIs, permissions
  and approval requirements remain owned by their original components.
- People: employee creation now opens over the directory; contacts, emergency
  contacts, draft review/submission, personal corrections and correction decisions
  use drawers. Assignment/hire, transfer, promotion, manager change, work-location
  change and organisation-placement forms use the same pattern. Employee and
  movement approval review panels also open in drawers; their existing final
  confirmations remain separate and stack above the review drawer.
- Recruitment: requisition/opening/candidate creation and row details, application
  creation/stage decisions, interview scheduling/rescheduling/outcomes/evaluations,
  assessments and candidate selection, offer preparation/editing/actions and
  employee draft creation from an offer use drawers. Retained all existing read-only
  records, search/filter forms and eligibility guards. No unsupported editing or
  deletion of append-only employee history was introduced.
- Removed duplicated editor headings and compacted the shared sheet title margins.
  Record drawers use a higher overlay layer; nested approval confirmations remain
  above them. Generated codes and the existing Organisation & Masters flow remain
  unchanged. Job-opening saves now also guard duplicate clicks and dismissal while
  the request is in progress.
- Browser verification passed 58 focused checks in both themes at 1440, 820 and
  390px: right alignment, internal/page overflow, employee-route dismissal, required
  validation, busy/escape protection, unchanged candidate payload and a simulated
  successful save. Every HR mutation in this run was intercepted in the browser;
  no database records or workflow states were changed. Evidence:
  `tmp/hr-drawer-evidence/results.json` and drawer screenshots.
- The selected employee had no eligible active assignment, so five conditional
  movement triggers per theme were explicitly skipped. Conditional interview,
  offer-handoff and approval forms were converted and build-checked but their full
  business transitions were not exercised against live records. Eligibility and
  authorization were preserved rather than bypassed to make actions visible.
- The broader 214-check Organisation & Masters / People / Recruitment navigation
  and responsive sweep passed again. Production web build with TypeScript, theme
  audit, catalogue consistency, diff checks and focused lint for both shared drawer
  components passed. Older HR effect/label lint findings remain recorded in
  `tmp/hr-drawer-lint-current.json`; this is not a claim that all legacy HR lint or
  end-to-end business lifecycle testing is complete.

## 2026-10-30 — HR dashboard and compact Recruitment workspace

- Refreshed the HR Dashboard with a company selector, coordinated navy header,
  six live metric shortcuts, accurate workforce status bars, review actions and
  shortcuts to People, Recruitment and Organisation & Masters. No illustrative
  counts or trends were introduced. Failed requests show an error instead of
  zero metrics; switching company clears stale counts and ignores older responses.
- Recruitment now has one sidebar entry in the expanded menu and module drawer:
  `/#/hr/recruitment-workspace`. All seven existing routes are organised into
  Plan & Publish, Candidates & Selection, and Offer & Join. Search, stage tabs,
  direct links and return navigation preserve access to every existing screen.
- Preserved all existing recruitment APIs, permissions, forms, transitions and
  approval requirements. Requisition/opening/candidate selection now has real
  keyboard-accessible buttons. Removed redundant technical introductions from
  those three pages; retained relevant validation and workflow prerequisites.
- Applied semantic borders, wrapping controls and bounded table layouts across
  Recruitment. Fixed nested hire/transfer/promotion/manager/location approval
  panels that could widen Employee Approvals on tablet and mobile.
- Browser verification passed 214 checks: all 31 routes across Organisation &
  Masters, People and Recruitment in light/dark at 1440, 820 and 390px; four
  recruitment create-form open/cancel flows in both themes at all three widths;
  dashboard metric navigation and Recruitment search/navigation in both themes.
  Three additional checks passed for dashboard API failure, refresh recovery/live
  headcount parity and clearing old company metrics during loading. No business
  records or workflow states were changed by this verification.
- Evidence: `tmp/hr-recruitment-evidence/results.json`, `dashboard-recovery.json`,
  dashboard/hub/form screenshots and `dashboard-layout-inspection.png`. Desktop
  and mobile screenshots were inspected; the sidebar also returns to its full
  desktop position after a mobile viewport change.
- Production web build (including TypeScript), catalogue consistency, theme audit
  and diff checks passed. Dashboard and new Recruitment workspace have clean
  focused lint. The seven older Recruitment views retain exactly their baseline
  lint findings (label-component recognition, effect-state rules and two dependency
  warnings); no new findings were introduced. Comparison is recorded in
  `tmp/recruitment-lint-baseline.json`. Broader lint cleanup and business lifecycle
  integration testing remain separate work; visual checks do not certify posting,
  approvals or hiring mutations.

## 2026-10-30 — People workspace and employee navigation

- Replaced thirteen expanded People sidebar links with one People entry in both
  the inline sidebar and collapsed-module drawer. Entry: `/#/hr/people-workspace`.
- Seven workspace shortcuts are grouped under Employee Records, Joining &
  Approvals, and Workforce & Insights. Contacts, emergency contacts, documents,
  assignments and history are grouped as record tabs; Employee Overview appears
  in context after opening a person. Existing thirteen URLs and screen actions
  remain available through the workspace and global search.
- Preserved the authorized employee/company across profile links using shared
  API context helpers, including employees outside the initial 100 directory
  results. No database access or business writes were introduced in navigation.
- Removed redundant shell context and page introductions on People routes.
  Contained accessible table headers inside directory/drafts/approvals/positions
  scroll regions and made the directory search toolbar wrap on narrow screens.
- Browser checks passed all thirteen routes in light and dark themes at 1440px
  and 390px, plus ten employee-context checks (five related tabs per theme).
  Evidence: `tmp/people-evidence/results.json`, `hub-light.png`, `hub-dark.png`,
  `hub-mobile-light.png`, `hub-mobile-dark.png`, and employee-history screenshots.
  Checks were read-only; no employee records or workflow states were changed.
- New components/helpers passed focused lint; TypeScript, generated catalogue,
  theme audit, production web build and diff checks passed. Existing governance,
  approvals, assignment/lifecycle permissions and data writes remain in their
  established screens and server APIs.

## 2026-10-30 — Navy dark-theme foundation

- Reworked the central dark palette around navy canvas, surfaces, overlays,
  sidebar and borders, with lighter coordinated blue accents and focus states.
  Updated the role override so it cannot reintroduce the previous teal sidebar.
- Browser verification passed dark Jobs workspace, edit sheet and 390px layout;
  primary action text contrast measured 8.72:1 and there was no page overflow.
  Evidence: `tmp/master-theme-evidence/navy-dark-workspace.png`,
  `navy-dark-sheet.png`, and `navy-dark-mobile.png`. Workspace screenshot visually
  inspected; production build, theme audit and diff validation passed.

## 2026-10-30 — Sidebar cleanup and appearance dismissal

- Light-theme ERP navigation uses the central navy sidebar palette. Removed the
  active designation card and environment footer from the shared ERP shell.
- Appearance selections (Light, Dark, System, including reselecting the current
  preference) close the menu and return focus to its trigger.
- Browser checks passed all five theme-selection cases, absent sidebar cards,
  expected navy token and no mobile overflow. Evidence:
  `tmp/master-theme-evidence/navy-sidebar-light.png` and `navy-sidebar-mobile.png`.
  Shared-theme lint, production web build and theme audit passed.

## 2026-10-30 — Organisation & Masters theme parity

- Fixed the grey record-name background at its source: shared Button link variant
  now explicitly uses transparent normal and hover backgrounds. Browser defaults
  were visible because Tailwind Preflight is intentionally disabled in this app.
- Added explicit semantic border tokens to all eight master workspaces, hub controls,
  table surfaces, hierarchy, detail panels, compensation fields, sheet separators
  and the archive confirmation footer. Borders no longer inherit bright text colour.
- Browser checks passed for all eight pages in both light and dark themes (16
  combinations): transparent record links at rest/hover/focus, semantic navigation
  borders, view-to-edit flow, disabled generated codes, and no page overflow at
  1440px or 390px. No business records were saved by these checks.
- Evidence: `tmp/master-theme-evidence/results.json`, `work-locations-light.png`,
  `work-locations-dark.png`, `edit-light.png`, and `edit-dark.png`. Screenshots
  were visually inspected. Focused ESLint, theme audit, production web build
  (including TypeScript), and diff checks passed.

## 2026-10-30 — Compact Organisation & Masters layout

- Removed shell breadcrumbs and role/company-mode context badges on Organisation &
  Masters routes. Reduced top padding; title and All masters now share one row.
- Removed redundant introductory/governance panels from all eight master pages;
  company selection, search, status filters, forms and validation remain available.
  Configured-master statistics now use one inline counts row instead of large cards.
- Focused lint, production build, theme audit and diff checks passed. Authenticated
  desktop/mobile checks confirmed no highlighted shell blocks, no horizontal page
  overflow, and working Add sheets. At 1440px the Cost Centres heading starts at
  76px and its table at 345px from the viewport top. Screenshots:
  `tmp/live-masters-evidence/compact-cost-centres-1440.png` and
  `tmp/live-masters-evidence/compact-cost-centres-390.png`.

## 2026-10-30 — Approved Organisation & Masters workspace applied

- Live entry: `/#/hr/organisation-masters`. The HR sidebar and collapsed-module
  drawer each show one Organisation & Masters entry. All eight existing page
  routes remain available through workspace cards, tabs, breadcrumbs and search.
- The approved three-group layout now reads authorized company records and real
  counts. Search, category filters, card/list views and company selection are wired;
  the selected authorized company is remembered within the browser session.
- Existing right-side sheets provide add, view and edit. Confirmed Delete archives
  via the existing audited status API; Active is the default filter, Inactive /
  archived makes records available for restoration. Organization hierarchy and
  work-location dependency checks remain enforced by their APIs. Legal company
  records continue to be administered outside this child-unit workspace.
- Automatic codes retain the approved `DSG-001` convention. Edits retain existing
  codes, and inactive codes participate in next-code calculation. AGENTS.md records
  the app-wide convention for future work; existing unrelated modules were not
  renumbered. Current HR previews calculate from loaded codes; concurrent server
  reservation remains a future hardening task, documented in the working agreement.
- Live browser verification passed for add/view/edit/archive/restore on every page.
  Eleven clearly named Navigation QA records (including three from an earlier
  partial run) were created only in Nexora R06 UAT Company Two and left inactive.
  Follow-up checks passed archive visibility, Delete cancellation, restore,
  company continuity, compact sidebar, card/list/category/search navigation,
  in-sheet validation, and 1440/768/390px layouts. Narrow organization tree has no
  horizontal overflow. Dark mobile sheet was visually inspected.
- Evidence: `tmp/live-masters-evidence/result.json`, `filters-result.json`,
  `hub-desktop-final.png`, `final-sheet-1440.png`, `final-sheet-768.png`,
  `final-sheet-390.png`, and `dark-mobile-sheet.png`.
- Production web build, frontend TypeScript, focused ESLint, generated catalogue,
  theme audit and diff validation passed. Existing unrelated theme audit candidates
  remain listed in `global-theme-audit.md`. The standalone demo remains available
  for comparison; live behavior is on the ERP hash routes above.

## 2026-10-30 — Organisation & Masters navigation concept

- Separate preview at `/demos/organisation-masters`, backed by static illustrative data.
- One sidebar entry opens eight master pages grouped into Organisation, Job Structure,
  and Employment Setup. Includes search, group filters, card/list switching, sample
  directories, breadcrumbs, and record view sheets. Existing ERP navigation is unchanged.
- Browser checks passed at 1440px, 768px, and 390px: no horizontal page overflow,
  search-to-directory navigation and record-sheet opening/closing passed.
- Evidence: `tmp/organisation-demo-1440.png`, `tmp/organisation-demo-768.png`,
  and `tmp/organisation-demo-390.png`. Focused ESLint, production web build and theme
  audit passed. New demo uses shared font and semantic theme colours; existing audit
  candidates remain listed in `global-theme-audit.md`.
- Approved by the user and integrated into live masters; see the checkpoint above.
  No business records were written by this standalone preview.

Current checkpoint: Category-scoped employee Payroll jurisdiction overrides and separately reviewed revocations are delivered, including same-country cross-branch resolution, published mid-month allocation, immutable calculation evidence, explicit revoked-state display and stale-submission protection. Whole-account cost-centre journal mappings remain delivered. Normal and isolated schemas are HR130. HR navigation remains 73 Live, 2 Payroll In progress, 1 Payment Batch Read-only, 0 prototype screens. Employee-level/proportional or other required dimension allocations, non-parity loan carrying-value/FX allocation and general posted-Payroll corrections remain. Cross-country execution and additional legal allocation bases need their own reviewed contracts. Banking integration is separately owned. These are menu statuses, not a completion percentage.

## 2026-10-22 — Bank Transfer approval-flow parity

- Transfer Submit for Approval now persists and opens the authoritative detail
  screen. Eligible same-user governed Super Admin/delegated approval remains a
  separate explicit Approve & Close action and revalidates server state before
  deciding; approval still does not post the Transfer.
- Transfer entry/detail/list/filter now present `submitted` as `Waiting for
approval` and `draft` as `Draft`. Existing API permissions, company scope,
  maker-checker override evidence, idempotency and audit controls are preserved.
- No feature CSS or dependency changed. Focused 18 unit tests, full typecheck,
  scoped lint, diff check and production web build passed. No live Transfer was
  created for verification; continue localhost UAT through the normal form.

## 2026-10-22 — live Finance fiscal calendars / period close

- Added `app/features/finance/views/finance-fiscal-periods.tsx`; existing Fiscal
  Periods and Period Close routes share this real API-backed workspace. ERP shell
  marks it live Finance, retains company context, not companyless master data.
- Existing shared primitives/Tailwind only; no dependency or stylesheet retired.
  Preview, status/version table, batch confirmation/reasons, loading/error/denied
  states, success feedback and immutable history included. URL company/year context
  survives refresh but is never authority. Financial submission/posting guards and
  existing Bank/HR behavior preserved. History latest100; older records retained.
- Verified unit458, contracts12, targeted PostgreSQL integration47/security16,
  calendar browser3 and existing Bank context browser6 cases passed; typecheck,
  generated API check, scoped lint and production build passed. See Finance plan
  for initial concurrent-browser failures and final sequential verification.
- R06 UAT existing 2026 calendar now has twelve Open monthly periods through
  authenticated audited setup, no financial-record changes. Earlier zero-period
  notes below are historical. Regular twelve-month years only; no all-date bypass.

## 2026-10-21 — Bank searchable directory popups / Finance period feedback

- Payment/Receipt Nominal selectors and shared Project, Location/City and
  Approver selectors now use `app/shared/ui/searchable-select.tsx` (installed
  Base UI + shared Button/Input). Separate search boxes removed; search and
  directory pagination are inside the popup. Existing company-scoped APIs,
  eligibility checks, retained selections, validation and 40px sizing preserved.
- No CSS retired or new dependency. Immediate loading during nominal debounce
  prevents stale-result selection. Document Reference stays hidden but existing
  stored values remain preserved on edit.
- Closed/missing-period failures now distinguish a successfully saved draft
  from blocked submission/approval. No Finance control was bypassed. Source has
  zero financial periods; October configuration awaits user authorization.
- Verified: 48 focused component tests, 20 PostgreSQL integration tests,
  14 database-security tests, 12 contract tests, 9 real-API browser tests;
  typecheck, scoped lint/format, API generation check and production build passed.
  Full unit suite initially 438/438; final repeat 437/438 due to pre-existing
  intermittent DelegationPanel test (isolated 4/4). See current Bank handoff.
  Full repository lint remains at the inherited 112 errors / 1 warning; scoped
  lint for the changed files is clean. Temporary test APIs stopped; normal
  web 3000 / API 4000 remain healthy.
- Earlier zero-activation notes below are historical: 131 reviewed imported
  ordinary nominals are now active; 96 documented exceptions remain unchanged.

## 2026-10-21 — Bank entry line sizing / Details follow-up

- Payment and Receipt grids no longer show Document Reference. Loaded legacy
  references are preserved when editing; plain-text Details and Receipt payer
  fields remain. Line inputs/selects/Details initially share 40px height, with
  fixed proportional columns and horizontal overflow on narrow screens.
- No shared primitives/CSS retired or changed. Existing validation, company
  isolation, persistence, approval and posting safeguards intentionally unchanged.
- Verification: 36 component tests and 2 isolated real-API browser tests passed;
  browser checks measure equal control heights and verify nominal persistence.
  Source remains 227 inactive/unclassified imports, not a disconnected API.
  Resume per the latest follow-up in the Bank workflow context handoff; do not
  guess classifications to populate the selector.

## 2026-10-21 — Chart of Accounts direct Super Admin master workflow

- Added `app/features/finance/views/finance-hierarchy.tsx` using existing shared
  Card/Alert/Button/Input/Label and Tailwind/native selects. Existing Section
  Management route now owns company Categories/Sections with real API CRUD/status
  operations, read-only ordinary-user state, validation/error/empty/loading/success.
- Updated nominal forms/detail, company adoption permission visibility and shared
  Bank nominal availability guidance for direct Super Admin activation. No feature
  CSS was added/retired. Existing financial entry/posting and central reference
  catalog navigation/identity were preserved.
- Browser verified category create/edit/deactivate/reactivate plus ordinary read
  isolation; separate browser verification covers direct nominal activation and
  Payment/Receipt selection, save and refresh against isolated PostgreSQL.
- Build/typecheck and exact final results/safe resume are in the latest checkpoint
  of `docs/superpowers/plans/2026-10-21-bank-workflow-context-implementation-plan.md`.
  No blanket source classification/activation: all 227 still require ownership
  review; all 102 headers already active. Continue broader CSS migration separately.

## Goal

Complete the gradual migration from feature-scoped `nx-*` CSS to Tailwind utilities and shared shadcn/ui primitives, without changing routes, data, permissions, mock workflows, or user-visible business behaviour.

The current target is now a full Tailwind presentation migration. Feature CSS remains temporarily only while its corresponding markup is being converted and visually verified; a stylesheet is removed only when no active selector depends on it.

The codebase is already organised for this work:

- `app/shared` owns cross-feature tokens, reusable UI and types.
- `app/shell` owns the ERP navigation shell and workspace composition.
- `app/features/<feature>` owns its models, views, components and feature styles.
- `apps/web/src/components/ui` owns the shared shadcn/ui primitives.

## Non-negotiable rules

1. Work one feature at a time. Do not mix unrelated feature changes in one batch.
2. Preserve all existing action handlers, links, navigation targets, keyboard interactions, access checks and mock-data behaviour.
3. Prefer an existing component from `apps/web/src/components/ui` before introducing a new one.
4. Put a component in `app/shared/ui` only when it is genuinely reused across independent features. Otherwise keep it inside its feature.
5. Do not duplicate business fixtures, calculations or TypeScript types while changing visual code.
6. Keep CSS import order centralised in `app/layout.tsx` until a feature stylesheet has been completely removed.
7. Remove a CSS rule or stylesheet only after all of its selectors are no longer used. Never delete a stylesheet merely because some controls were converted.
8. After every completed feature batch, run:

   ```powershell
   npm.cmd --prefix apps\web run build
   ```

9. Before declaring a feature complete, check both the source and styles for the old selectors:

   ```powershell
   rg -n 'nx-' app\features\<feature>
   ```

10. Rebuild Docker only after a meaningful batch is verified:

```powershell
docker compose build web
docker compose up -d --force-recreate --no-deps web
```

## Completed work

- Feature-first source structure and ownership boundaries.
- Shared shadcn/ui foundation, Tailwind setup, global token bridge and shared primary action controls.
- Login and Identity & Access UI action controls.
- Shared reporting controls and dashboard primary actions.
- Shared reporting-period balance-forward control now uses the common shadcn checkbox primitive.
- Banking, HR, reports, master-data, manufacturing and commerce workflow action controls.
- Shell search, confirmation, notifications, help dialogs and shared form footer actions.
- Generic prototype list search and row-selection controls now use the shared shadcn input and checkbox primitives.
- Generic prototype form blueprints, editable line entries and supporting-evidence fields now use shared shadcn input and textarea primitives.
- Generic and profile-based report date filters and profile form fields now use shared shadcn inputs and textareas.
- Generic shell settings now use shared shadcn inputs, textarea and checkboxes; shell and shared TSX files no longer contain native input or textarea controls.
- Central CSS registration through `app/layout.tsx`.
- Shared module data-table row selection and status presentation now use the common shadcn checkbox and badge primitives.
- Shared module filter-bar search, action, icon and pagination controls now use common shadcn input and button primitives while retaining responsive shell layout classes.
- Dashboard chart-header drill-down actions now use the shared shadcn button primitive; KPI, alert and shortcut controls remain specialized interactive cards and rows.
- Dashboard role hero layout, role-context panel and dashboard-context badges now use Tailwind utilities with responsive behavior retained.
- Dashboard KPI grid and card presentation now use Tailwind utilities, while retaining the existing Sparkline and drill-down behavior.
- Dashboard comparison is already on shared Tailwind table primitives; dashboard visual headers now use the shared badge primitive.
- Dashboard role deep-dive metric and signal grids now use Tailwind utilities; `role-deep-dive-intelligence.css` has been retired after confirming no remaining selector usage.
- Dashboard executive headline, ranking and operations grids now use Tailwind utilities; `executive-dashboard-intelligence.css` has also been retired with dashboard charts and drill-down actions preserved.
- Banking account-list filters, statement reconciliation toggle and reusable nominal-account selector now use shared shadcn primitives.
- Banking transaction form text, date, amount, attachment and notes fields now use shared shadcn input and textarea primitives.
- Banking reconciliation worksheet statement fields, adjustment inputs, search and movement-selection controls now use shared shadcn input and checkbox primitives.
- Banking transaction direction choices, reconciliation tabs and transaction-detail tabs now use shared shadcn button primitives while retaining their current selected-state styling.
- Banking statement date, query and amount filters now use shared shadcn inputs; reconciliation candidate selection now uses the shared Base UI-backed radio-group primitive.
- Banking batch-entry metadata and editable transaction-line text, date and amount fields now use shared shadcn inputs; batch validation and live journal calculations remain unchanged.
- The reusable searchable Chart of Accounts selector is now Tailwind/shadcn-based, including selected-account presentation, debit/credit markers, search panel, empty state and validation messaging.
- Banking transaction form sections, responsive field grid, required/error/help states and wide field groups now use Tailwind utilities while retaining the same validation and journal-preview behavior.
- Banking statement filters, period presets and unreconciled toggle are now Tailwind-based while retaining the same account, date, query, type, nominal and amount filter state.
- Banking transaction/account detail headers, action groups, status badges and summary cards, plus statement totals and table states, are now Tailwind-based with drill actions and journal calculations unchanged.
- Banking batch-entry header, metadata, funding-account and line-heading panels, plus the reconciliation workspace shell, headline, controls, summary and responsive split layout, are now Tailwind-based. Entry, matching, balance and approval state logic remains unchanged.
- The banking batch line-entry table, validation/action/effect panels, reconciliation statement and match panels, and manual worksheet headline, method selector, controls and balance equation are now Tailwind-based. Editable rows, radio match selection and reconciliation arithmetic remain unchanged.
- HR master record tabs and HR reporting date/search fields now use shared shadcn primitives while existing role-aware reporting filters remain unchanged.
- HR attendance date/display fields, lifecycle search/filter actions and payroll read-only period display now use shared shadcn controls.
- HR reporting domain filters, report-back navigation and permission-aware export controls now use shared shadcn buttons.
- HR reporting chart-header action and report-table pagination now use shared shadcn buttons; report dashboards, analytics, catalogue, detail, audit and compliance layouts now use Tailwind utilities, and `hr-reporting.css` has been retired after selector verification.
- HR lifecycle hero actions, family navigation and detail-panel actions now use shared shadcn buttons; the complete lifecycle workspace, register, workflow indicators and detail panel now use Tailwind utilities, and `hr-lifecycle.css` has been retired after selector verification.
- HR attendance grids, notices, salary and loan panels, payroll workflow tracks, lifecycle and reporting pages are now Tailwind-based. All three HR feature stylesheets (`hr.css`, `hr-lifecycle.css`, `hr-reporting.css`) have been retired after cross-project selector verification.
- Commerce list workspaces now use shared input, checkbox and button primitives for search, filtering, saved views, bulk actions and pagination; document links and row menus retain their specialized layouts.
- Commerce transaction controls, document toolbars, record-preview tabs and footer actions now use shared shadcn buttons and textarea controls; workflow diagrams, record cards and related-document links remain specialized.
- Commerce document-entry commands and tabs, header dates/references, party lookup, supporting-information fields and memo textareas now use shared shadcn controls; editable line grids remain specialized for dense transaction entry.
- Commerce product/service and expense allocation line grids now use shared shadcn inputs and buttons while preserving their dense table geometry, totals and calculation state.
- Commerce document attachments, summary adjustments, reviewer notes, decision comments and notification choice now use shared shadcn input, textarea, checkbox and button primitives; retained legacy entry markup is not mounted by the workspace router.
- Commerce shared page headers, workflow stages, page shells, KPI cards and complete list-screen chrome (filters, saved views, bulk actions, empty state and pagination) now use Tailwind utilities. The document-entry action bar, lifecycle strip, record summary and document-detail tabs are also Tailwind-based; the remaining document grids and specialized workspace panels retain their feature CSS until their layouts are migrated.
- Commerce printable document templates now use Tailwind utilities, with print-only hooks retained through data attributes in the shared print stylesheet. `document-template.css` has been retired after selector verification.
- Commerce enterprise transaction controls now use Tailwind utilities for their lifecycle, command bar, tabs, readiness, approval, accounting and audit surfaces. `enterprise-transaction-control.css` has been retired after cross-project selector verification.
- Commerce document workbench grids, accounting preview, supporting-information panel and collaboration rail now use Tailwind utilities while retaining the shared dense entry-table primitives. `document-workbench.css` has been retired after cross-project selector verification.
- The shared form-legibility contract has moved from the commerce tree into the permitted Tailwind global entry, preserving native-control, primary-action and error states. `form-contrast.css` has been retired after selector verification.
- Shared full-screen form context, responsive field grids, dense transaction entry, review rails and sticky action docks are now Tailwind-based. The remaining banking, batch-entry, commerce and master-data wrappers were detached after their own layout styles were confirmed, and `form-workspace.css` has been retired after cross-project selector verification.
- Master-data setup navigation, validation action, form-error dismissal and boolean toggles now use shared shadcn buttons and checkboxes; detailed field layouts remain feature-specific pending visual regression.
- Master-data identity, contact, address, tax-registration and bank-detail text fields now use shared shadcn inputs; fixed-option selects remain native to preserve established entry workflows.
- Master-data field rendering now recursively normalizes nested native inputs and textareas to shared primitives; contacts and attachments also use shared input, checkbox and button controls.
- Master-data page header, completion state, error state, reusable fields, toggle cards, section headers, responsive grid, review-rail placement, navigation and sticky action dock now use Tailwind utilities; its legacy stylesheet is retained for the remaining review cards and dense data-entry structures.
- Manufacturing BOM and order catalogue search/export controls plus activity-rail actions now use shared shadcn primitives; BOM/MO process tables and lifecycle controls remain intentionally specialized.
- Manufacturing BOM and production-order tab navigation, variance actions and corrective-action textarea now use shared shadcn controls; the production tables, lifecycle indicators and process cards remain specialized.
- Manufacturing BOM headers, revision/product metadata, planning details and production-order schedule fields now use shared shadcn inputs and textareas; dense component and variance cells remain specialized for table-entry geometry.
- Reports catalogue search and common report-workspace actions, table search and pagination now use shared shadcn controls; report-browser navigation and insight cards retain their purpose-built interactive layouts.
- AI command, policy, source-confidence, evaluation, audit, My Work, assistant and explain-number panels now use shared shadcn controls for standard actions and inputs.

## Remaining work, in execution order

### Phase 1 - shared foundations

Target files:

- `app/shared/ui/module-views.tsx`
- `app/shared/ui/analytics-charts.tsx`
- `app/shared/ui/reporting-period-controls.tsx`
- `app/shared/styles/*.css`
- `app/shell/prototype-content.tsx`
- `app/shell/prototype-shell.tsx`
- `app/shell/styles/prototype-extra.css`

Tasks:

- Replace remaining repeated inputs, selects, checkboxes, tabs, tables, badges, alerts and empty states with shared shadcn/ui components or small shared wrappers.
- Convert shell layout, modal, toast, command-palette and navigation styling to Tailwind classes in small visual sections.
- Retain stable CSS variables in the global token files until each consuming feature has been migrated.
- Do not migrate chart geometry or print styling in this phase.

Completion criteria:

- Shared controls have one reusable implementation.
- Shell interactions behave the same at desktop and narrow widths.
- No duplicate common control implementation is introduced.

Current safe resume point:

- `app/shared/ui/module-views.tsx` has completed its table checkbox and status-badge conversion.
- `app/shared/ui/module-views.tsx` has completed its filter-bar search, actions, icon controls and pagination conversion.
- Dashboard interactive controls have been reviewed: generic actions use shared primitives, while specialized card and row controls retain their semantic layouts.
- Dashboard role hero, context panel and badges have been migrated to Tailwind.
- Dashboard role KPI presentation has been migrated to Tailwind with existing data and interactions retained.
- Dashboard shared controls, hero, KPI grid, comparison, chart-header action and visual-header badges are complete.
- Drill-through breadcrumbs, back navigation, print/return controls and pagination now use shared shadcn buttons; chart segments and transaction links remain specialized drill targets.
- The remaining dashboard visual surface consists of 96 feature-specific chart/card selectors. These are intentionally retained for chart geometry, data bar widths and keyboard-accessible card layouts; they should be migrated in the final CSS-removal phase only with visual regression testing.
- Generic shell, shared, list, report, form and settings text-entry controls are migrated to shared shadcn inputs, textareas and checkboxes.
- Next, audit the remaining native banking-statement and reconciliation controls, then continue with the dense feature-grid controls that cannot safely be changed by bulk replacement.

### Phase 2 - dashboard and drill-down

Target directories:

- `app/features/dashboard`
- `app/features/drill`

Tasks:

- Convert dashboard cards, filters, scorecards, tables and chart wrappers to Tailwind utilities.
- Keep chart data, SVG geometry, drill URLs and analytics calculations unchanged.
- Convert dashboard-only stylesheet rules only after their view selectors have been removed.
- Preserve report-period selection, role context and drill-through actions.

Completion criteria:

- Dashboard view styles no longer depend on feature `nx-*` selectors.
- Drill-down routes and record context are unchanged.

### Phase 3 - banking

Target directory:

- `app/features/banking`

Tasks:

- Convert statement grids, reconciliation workspaces, batch-entry rows, transaction details and forms.
- Use shared `Table`, `Input`, `Select`, `Checkbox`, `Dialog`, `Badge`, `Card` and `Button` primitives where applicable.
- Preserve reconciliation matching, date filters, validation messages and mock transaction state.
- Remove `banking.css`, `banking-grid.css` and `banking-reconciliation.css` only after all selectors are unused.

Completion criteria:

- Banking workflows remain functionally identical.
- No banking-specific legacy style selectors remain in TSX.

Current safe resume point:

- Bank account-list filters, statement actions and the reusable account selector are migrated to shared controls.
- Banking transaction form text, date, amount and notes fields are migrated with their existing validation and state updates retained.
- Reconciliation worksheet selection and adjustment controls are migrated with all matching and reconciliation calculations retained.
- Banking shared controls are complete for this phase. Native selects and radio choices remain intentionally because their workflow-specific option/routing behavior is already accessible and stable.
- Banking statement filters and reconciliation candidate selection are now also shared primitives; banking TSX contains no native input, textarea, checkbox or radio JSX.
- Next, audit the remaining dense master-data, commerce and manufacturing field grids; preserve selectors that encode table geometry or workflow state.

### Phase 4 - HR

Target directory:

- `app/features/hr`

Tasks:

- Convert master, attendance, lifecycle, payroll and reporting layouts in that order.
- Preserve approval, leave, attendance lock, payroll approval and export restrictions.
- Keep the existing role and authorization handling intact.
- Retire the three HR feature stylesheets only after their selectors have been fully replaced. **Completed:** all three were removed after cross-project selector verification.

Completion criteria:

- All HR workflows retain current validation and disabled states.
- No HR visual change bypasses current permission logic.

Current safe resume point:

- HR master record tabs and HR reporting date/search controls are migrated to shared primitives.
- HR attendance, lifecycle and payroll common input/control migrations are complete with their existing workflows retained.
- HR reporting is fully Tailwind-based; exports and reporting permissions remain governed by the same checks.
- HR lifecycle has been fully migrated to Tailwind and its stylesheet retired without changing lifecycle transitions, record selection or action rules.
- Next, migrate the remaining HR attendance, payroll and reporting presentation layouts, preserving controls whose layout communicates workflow state.

### Phase 5 - commerce, master data and manufacturing

Target directories:

- `app/features/commerce`
- `app/features/master-data`
- `app/features/manufacturing`

Tasks:

- Convert document forms, record preview panels, approval screens and transaction controls.
- Convert master-data forms and their sticky action regions.
- Convert BOM, manufacturing-order and variance layouts.
- Keep lifecycle transitions and decision actions unchanged.

Completion criteria:

- Forms retain labels, validation hints, keyboard focus and submission behaviour.
- All destructive/rejection actions remain visually distinct and require the existing confirmation path.

Current safe resume point:

- The common-control pass is complete for commerce list screens, master-data setup navigation and manufacturing catalogues.
- Next, review commerce document forms and transaction controls, then master-data detailed field groups and manufacturing BOM/MO tabs with visual regression testing.

### Phase 6 - AI, reports, finance and fleet surfaces

Target directories:

- `app/features/ai`
- `app/features/reports`
- `app/features/finance`
- `app/features/fleet`

Tasks:

- Convert the remaining workspace panels and report layouts.
- Keep information hierarchy, read-only mock-data notices and no-posting safeguards visible.
- Where a feature has only a model today, leave it unchanged; do not manufacture an unnecessary visual layer.

Completion criteria:

- All current views use Tailwind/shadcn for their UI layer where suitable.
- No feature is given a new dependency solely for styling.

Current safe resume point:

- Reports and AI standard controls are migrated, including embedded intelligence surfaces.
- Finance and fleet currently expose models only, so no UI was created for them.
- Next, review remaining specialized report, AI, commerce, HR and manufacturing layouts before starting Phase 7 stylesheet removal.

### Phase 7 - CSS removal and visual regression pass

Tasks:

- Remove only fully obsolete feature CSS files and their matching imports from `app/layout.tsx`.
- Keep global design tokens, print styles and any intentional CSS required for complex charts until an equivalent exists.
- Check login, dashboard, Identity & Access, banking, HR, commerce, reports, manufacturing and mobile navigation in both light and dark mode.
- Verify focus states, disabled states, alerts, tables, dialogs, forms and narrow-screen overflow.
- Run the production build and rebuild the web container.

Completion criteria:

- No obsolete stylesheets remain imported.
- The build passes.
- Navigation, authentication, Identity & Access, and all mock workflow interactions still work.

## Definition of done

The HR Employee Approvals workspace was added with Tailwind and shared UI
primitives; it introduces no feature CSS. Its API-backed queue, detail and
decision flow passed targeted HR tests and the web production build. Live
browser verification remains part of the HR delivery plan.

The HR Employee Contacts workspace also uses Tailwind and shared UI primitives
without adding feature CSS. It presents only API-authorized email/phone contact
records and does not fall back to mock sensitive data.

The adjacent HR Emergency Contacts workspace follows the same Tailwind/shared
primitive approach, with a separate permission boundary and no feature CSS.

The HR Employee Documents workspace also uses Tailwind/shared primitives with
an API-backed, permission-scoped metadata register. It intentionally exposes no
file path, object-storage key, upload action or download action until the secure
storage workflow is implemented.

The HR Employment Assignments workspace is a Tailwind/shared-primitive,
API-backed, read-only effective-dated timeline. It introduces no feature CSS
and deliberately leaves activation and employee movement mutations unavailable
until their governed approval workflows are built.

The HR Employee Status History workspace is also Tailwind/shared-primitive and
API-backed. It presents only scoped immutable status evidence; it has no mock
fallback, actor identifiers, or state-changing control.

The HR Lifecycle Policies workspace is Tailwind/shared-primitive and API-backed
with company scope and bounded policy projections. Authorized policy managers
can create an idempotent, auditable **draft** using the fixed initial
pre-employment/employed definition and approval-required Hire transition.
Authorized managers can also submit a draft with a required reason. An
independent approver can approve a pending policy with maker/checker separation;
approval intentionally does not activate the policy. Activation remains
unavailable until its governed workflow is implemented.

The migration is complete only when every active screen has been reviewed, common controls are shared, feature boundaries remain intact, obsolete feature CSS has been removed deliberately, and `npm.cmd --prefix apps\\web run build` passes after the final change.

## Banking production-integration handoff — 2026-10-19

The following approved Banking surfaces are now API-backed and use PostgreSQL
without a prototype-data fallback:

- `/#/banking/account-balances` and `/#/banking/bank-accounts` — company-scoped
  account summaries, posted-ledger balances, bounded server filtering, sorting
  and pagination;
- `/#/banking/add-bank-account` — encrypted Bank Account draft creation and
  optional submission for independent approval;
- `/#/banking/bank-account-approvals` — pending queue, masked review and
  maker/checker decision; and
- the account-detail workspace opened from a live Account Balances row —
  masked persisted detail plus governed deactivate/close controls.

These surfaces retain the approved layout and shared Tailwind/shadcn controls.
They expose loading, empty, error, success and permission states and are marked
**Backend connected** only after the real Chromium maker/checker acceptance
flow passed. Export remains disabled because there is no export API.

Bank Payments is now production-integrated for its list, entry and persisted
detail routes:

- `/#/banking/bank-payments` uses the live company-scoped API directory;
- `/#/banking/add-bank-payment` persists reload-safe multi-line drafts and
  submits them for independent approval; and
- `/#/banking/transaction-detail/{bank-payment-id}` performs governed approval,
  explicit Finance posting and compensating reversal with immutable audit and
  journal links.

Chromium acceptance passed with distinct maker, checker and poster identities,
the governed `shoaib` self-approval override, restricted-session denial and a
390px viewport. The production build also passed. The shared transaction-detail
page intentionally retains its prototype path for legacy transfer, charge,
interest, cheque and deposit references; persisted receipt IDs use the live
receipt detail workspace on that same route family.

Bank Receipts is now production-integrated for its list, entry and persisted
detail routes:

Other Banking pages, including receipts, transfers, statement import,
reconciliation, charges/interest, cheques/deposits and Treasury, remain
explicitly prototype surfaces. The next production Banking slice is Bank
Receipts and must reuse the delivered Finance posting boundary.

### HR Recruitment Pipeline

Recruitment Pipeline now renders an API-backed application board, scoped search
and pagination, candidate/opening application form, governed stage decisions,
and immutable history. It uses Tailwind and shared Button, Badge, Input,
Textarea, Alert and Skeleton primitives with semantic theme colors. No legacy
styles were retired. Existing HR routes and company/permission boundaries are
preserved. Light/dark browser checks passed at 1440px and 390px, including API
loading, form opening and search; no browser errors or page overflow occurred.
Populated workflow behavior is covered by isolated PostgreSQL/API integration
tests. Next safe UI slice: Interviews & Evaluations, preserving the server
selection-evidence gate and shared theme tokens.

### HR Interviews & Evaluations

Delivered the API-backed application selector, interview rounds, scheduling and
rescheduling forms, outcome decisions, signed-in panel scorecards, assessment
decisions, readiness blockers and evidence activity. Shared Tailwind tokens and
shadcn controls support light/dark modes. Existing Pipeline gates now require
real scheduling/completion evidence, and its Evaluation hint points to the
delivered workspace. No legacy CSS was removed.

Populated Chromium acceptance against an isolated PostgreSQL/API stack passed
scheduling, rescheduling, cancellation, evaluation submission, assessment
decision and selection. Light/dark screenshots passed at 1440px and 390px with
no page overflow or browser errors. Fifteen recruitment integration tests cover
HTTP security, company/tenant scope, concurrency, immutable evidence and stage
gates. Next safe UI slice: Offer Management using the selected-application
authority; retain the accepted-offer gate before employee creation.

Interview refresh now preserves in-progress scorecards during other evidence
actions. Populated browser acceptance verifies ratings and typed strengths
survive an assessment decision before the scorecard is submitted. Activity
labels identify the action and recorded actor for review.

### HR Offer Management

Delivered the live offer register, selected-application context, draft editor,
approval actions, compensation-exception acknowledgement, generated-letter
preview/download, delivery/response evidence and immutable activity history.
Shared Tailwind tokens and shadcn controls support both themes. The register
scrolls within a bounded area to keep details reachable on desktop and mobile.
Draft refresh preserves typed terms; submitted terms remain read-only.

Populated Chromium acceptance passed creation/editing, submission, audited
super-admin exception approval, exact-decimal letter download, delivery
recording and acceptance. Light/dark checks passed at 1440px and 390px with no
page overflow or browser errors. Twenty-three recruitment integration tests
cover real API/DB scope, approval separation, immutable terms/history, expiry,
precision, headcount races and existing interview/pipeline workflows. No legacy
CSS was retired. Next safe slice: Create Employee from Offer using accepted
offer terms and the established employee draft/approval/hire authorities.

### HR Create Employee from Offer

Delivered the accepted-offer handoff register and immutable source summary,
employee draft form, approval progress, agreed assignment action and existing
governed hire panel. Shared Tailwind tokens and shadcn controls support light and
dark modes, keyboard focus, explicit failures and empty prerequisites. Typed
employee details survive refresh. Offers link directly to this handoff screen.

Future profile assignments stay reachable through the authorized assignment API;
SQL date text preserves exact joining dates across timezones. Initial assignment
and hire dates must match accepted terms. Duplicate identities and repeated
requests cannot create another employee; hire approval alone advances recruitment.

Populated Chromium acceptance passed draft, profile approval, agreed assignment,
hire request and approval at 1440px and 390px in both themes without page overflow
or browser errors. Sixteen affected integration tests and 36 HR router unit tests
passed, alongside typecheck, API/catalogue parity, production build and whitespace
checks. No legacy CSS retired. Next safe menu slice: Shifts & Rules.

### HR Shifts & Rules

Delivered the company-scoped live shift register and rule editor using Tailwind
semantic tokens and shared shadcn controls. Both themes include explicit empty,
permission, loading, stale-version, protected-reference and successful-save states.
The editor supports fixed/multiple/night/flexible working windows, paid/unpaid
breaks, thresholds, weekly off days, active work-location search and IANA timezone
selection. Weekly cycles choose configured member shifts and provide an anchored
server-resolved date preview. Protected rules can be copied to a new code.

Refresh preserves draft input, current/future assignment and rotation references
protect history, and Work Locations cannot be closed under active shifts. Browser
acceptance passed creation/editing, status changes, paid breaks, overnight shifts,
rotations, reference errors and copy workflow in light/dark at 1440px/390px without
page overflow or browser errors. Shift + foundation integration: 27 passed; HR
router unit tests: 36 passed. Typecheck, API/catalogue parity, production build and
whitespace checks passed. No legacy CSS removed.

Next safe menu slice: Shift Assignments using the shared shift records and
effective-dated employee/department/branch allocation authority. Keep precedence,
company/location checks, employment eligibility and historical evidence on the API.

### HR Shift Assignments

Delivered the live company allocation register, scope/date/shift editor, explicit
replacement confirmation, end/cancel forms, immutable history and related-record
navigation. Employee preview shows effective placement, scoped priority, fallback
choices and the resolved weekly-rotation member for a date. Bidirectional links
connect Shifts & Rules. Shared Tailwind tokens and shadcn controls support light /
dark themes, narrow layouts, keyboard focus and explicit error/empty/loading states.

Draft input survives refresh. Versioned replacement retains previous intervals;
closing/cancellation cannot rewrite finalized attendance. Employment coverage,
site, organisation availability and shift-rule protections remain server-owned.
Browser acceptance covered all create/replace/end/cancel/preview/history flows at
1440px and 390px in both themes without page overflow or browser errors. The
allocation + shift + HR foundation integration suites passed 37 tests; the HR
router unit suite passed 36. Typecheck, API/catalogue parity, production build and
whitespace checks passed. No legacy CSS retired.

Next safe menu slice: Daily Attendance. Reuse the dated operational-placement and
shift-resolution authority, raw punch evidence and existing attendance-period
locks. Keep derivation, corrections and approval boundaries distinct.

### HR Daily Attendance

Delivered the live company/date attendance register, search/clear/refresh,
bounded navigation, current-page metrics and raw-evidence review. Mobile rows
use accessible cards with directly available review actions; desktop keeps a
dense scrollable table. Semantic Tailwind tokens and shared shadcn controls
cover both themes, loading, empty, denied and error states. Dark status text
contrast and detail typography were corrected. No legacy CSS retired.

The UI reads the independent API and never substitutes fixtures. The server
owns effective placements, shift precedence/rotation, timezone windows, punch
pairing, approved corrections, exact leave-day evidence and anomaly flags.
Raw evidence has separate permission gating; refreshing does not mutate locked
attendance or payroll. Counts explicitly describe the current page.

Validation passed: ten attendance integration tests, fifteen derivation/rotation
unit tests, existing HR regression suites, real authenticated Chrome workflows
in light/dark at 1440px and 390px, typecheck, generated API/catalogue parity,
production build and git diff --check. Next safe slice: Monthly Attendance using
the same daily derivation, with bounded date ranges and finalized input history
kept distinct from operational calculations.

### HR Monthly Attendance

Delivered live monthly search/filter/pagination, employee summaries, a dated
calendar, selected-day evidence and contextual Daily Attendance navigation.
Finalized locked-month summaries have a separate permission and remain distinct
from operational totals. New responsive Tailwind/shadcn UI uses a dense desktop
table, mobile cards and a seven-column calendar with short mobile codes, legend,
weekday alignment and full accessible day labels. Daily Attendance now shares
status/formatting components and accepts a validated navigation reference.
No legacy CSS removed.

Validation passed: 18 monthly/daily PostgreSQL integration tests, 54 focused
unit tests, real authenticated Chrome actions and contextual links, light/dark
layouts at 1440/768/390px without page overflow/browser errors, typecheck,
API/catalogue parity, production build and whitespace checks. Shared batch
loading avoids employee/day request loops. Next safe screen: Attendance
Corrections, retaining approvals, immutable punches and locked-month protections.

### HR Attendance Corrections

Delivered the live request register, employee/date evidence lookup, draft editor,
manager/HR decision form, versioned history, explicit override confirmation and
contextual Daily Attendance navigation. Shared controls and semantic tokens cover
light/dark, permission/error/empty/loading states, dense desktop tables and mobile
cards. The native datetime control now fits narrow/tablet columns, with explicit
shift-timezone UTC offsets for reliable overnight/DST inputs. Refresh preserves
draft text; server-derived action availability remains authoritative. No legacy
CSS removed.

Verification passed: 32 attendance PostgreSQL integration tests, 58 focused unit
tests, production build, typecheck, generated API/catalogue parity, whitespace
checks and real browser workflows at 1440/768/390px. Browser acceptance covers
explicit governed super-admin overrides; ordinary three-actor approval is proven
in integration, with the independent multi-user browser gate retained separately.
Next safe screen: Overtime. Preserve approval, monetary-policy, period lock and
payroll-settlement boundaries.

### HR attendance completion — Overtime, Period Close and Payroll Inputs

Delivered three live API workspaces using shared Tailwind/shadcn controls and
semantic theme tokens. They share company/month navigation, responsive summary
cards, paginated registers, evidence/exception drill-through and immutable daily
payroll input traces. Forms have stable labels, explicit override confirmation,
version/hash capture and refresh-preserved text. Keyed API reads ignore stale
responses; company/month switching is disabled while editing. No legacy CSS or
existing attendance views were removed.

Attendance & Shifts is now 8/8 API-connected; total HR coverage is 37/76 (48.7%),
with 39 prototype pages remaining. Validation passed: 80 PostgreSQL integration
tests, 68 focused unit tests, authenticated connected browser workflow, final
live-label/local API reads, responsive light/dark layouts at 1440/768/390 pixels,
typecheck, focused ESLint, generated API/catalogue checks, production web build
and whitespace checks. Browser mutation records were isolated synthetic data.
Monetary payroll posting and controlled post-lock adjustments remain future
Payroll work; v5 attendance inputs do not calculate or pay salaries.

Next safe phase: all six Time & Leave pages together. Preserve approved per-day
leave/ledger authority, fractional-day reconciliation, actor separation, employee
placement scope and locked attendance protections. See the delivery plan's latest
attendance completion section for backend contracts and acceptance boundaries.

### HR Time & Leave — connected six-screen delivery

Delivered live Leave Types, Leave Balances, Leave Requests, Add Leave Request and
Leave Approval workspaces, plus the Time & Leave Attendance route using the
existing live daily view. Shared form fields, keyed data reads, status/metrics and
decision history now live in hr-workspace-controls.tsx and are reused by attendance
completion. Responsive cards, working-day calendars, immutable ledger history,
source drill-through and explicit override/cancellation decisions preserve ERP
connections. Native fieldset borders and dense control typography were normalized;
date controls fit 320px layouts. No legacy CSS was removed.

Exact full/half-day leave now connects through approvals, usage/reservations,
attendance corrections and finalized paid/unpaid payroll inputs. Historical closed
placements retain valid date coverage. Approved cancellation uses independently
authorized reversing entries and still respects locked attendance periods.
Entitlement postings are explicit authorized actions; recurring automated jobs and
verified gender-profile authority are separate extensions, not silently simulated.

Validation passed: 96 integration and 75 focused unit tests, complete authenticated
browser workflow, final local API reads, Live labels, origin/authentication/CSRF
checks, light/dark layouts at 1440/768/390/320px without page overflow, typecheck,
focused ESLint, generated contract/catalogue parity, production build and whitespace
checks. Browser mutations used isolated synthetic data. Local schema is HR53.

Current coverage: 43/76 HR menu screens API-connected (56.6%), 33 prototype.
Time & Leave is 6/6; Attendance & Shifts remains 8/8. Next safe phase is the ten
Payroll pages together, with locked v5 attendance inputs, real monetary policy,
approval/posting separation and Finance integration. See the delivery plan's latest
section for scope and production acceptance boundaries.

## 20 October 2026 — connected Payroll configuration and approval foundation

Payroll now renders the connected HrPayrollWorkspace for all ten menu pages.
The old deterministic Payroll renderer no longer takes precedence. No mock
amounts, demonstration calculations, journal proposals or bank confirmations are
presented as persisted business records.

**This is a partial Payroll delivery, not completion of the whole module.**
Five pages have live configuration/approval workflows:

| Page              | Delivered behavior                                                                                                                                                                                        |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pay Components    | Company accounting account validation, fixed/formula metadata, bounded arithmetic grammar validation, immutable terms, activation/deactivation and dependency checks. Formula execution is not delivered. |
| Salary Structures | Explicit currency, exact fixed amounts or validated formula overrides, unique ordered components, immutable composition and dependency validation.                                                        |
| Salary Revisions  | New effective-dated compensation assignment drafts, frozen component snapshots, submit, independent approve/reject and maker cancellation. Overlapping approved assignments are blocked.                  |
| Payroll Inputs    | Exact one-off adjustment drafts, submit and independent approval/rejection, plus navigation to the existing locked attendance input authority.                                                            |
| Loans & Advances  | Draft/submit/independent decision, exact interest-free recovery schedules with no lost remainder. Approval does not disburse funds, activate a loan or consume an instalment.                             |

The other five pages (Payroll Runs, Payroll Review & Approval, Payroll Journal,
Payment Batch, Payslips & Payment Handoff) are **connected read-only inspectors**
of the existing period/result, journal, batch and immutable release authorities.
Payslips show released results only. Their menu status is explicitly Read only,
their heading is Connected · read only, and their pending execution work is
visible. They have no fake Calculate, Post, Pay or Release action. Connected
read-only pages do not show the prototype/no-API toolbar. Their existing Finance
and bank authorities have not been bypassed.

HR54 is additive: versions and governed flags preserve legacy records as
read-only; new structures carry explicit currency; the workspace has immutable
transactional events. Every new write checks tenant/company/action permissions,
trusted origin/CSRF, impersonation, exact expected version and evidence hash,
company serialization, idempotency, and platform audit. The final SQL update
also predicates on the reviewed version. Decisions include the maker, submitter
and currently bound employee user in the actor separation check. An explicitly
confirmed self-decision still requires a real governed super-administrator role
and override grant; a forged role in context fails the authority writer.
Salary/adjustment/loan terms cannot be backdated across a calculated/finalized
Payroll period. Configuration, salary snapshots and workflow evidence remain
immutable. Existing database exclusion constraints prevent approved salary overlap.

The interface uses shared Tailwind/shadcn controls, semantic theme tokens, compact
record cards, accessible field labels, record drill-through, workflow history,
paginated/searchable reads, and stable forms and decision evidence during refresh.
Employee options follow the form's effective date. Filters which would move a
draft or review to another company/period are disabled until it is closed. Live
API pages use API loading/error states instead of prototype simulation controls.
No legacy feature CSS or unrelated business records were deleted.

Validation: 49 affected PostgreSQL integration tests (22 Payroll, 16 Time & Leave,
11 Attendance completion) and 65 unit/API tests (22 Payroll arithmetic/contracts,
7 Payroll route boundary and 36 existing HR routes) passed: **114 unique tests**.
Cases include normal independent approval, explicit real browser override, forged
override rejection, immutable history/terms, concurrent replay, stale evidence,
salary overlap/currency/employee scope, account ownership, reactivation dependencies,
calculated-period protection, exact loan remainder, authentication, origin, CSRF,
bounded contracts and unavailable posting actions. Browser writes used a dedicated
synthetic company in the isolated test database. All ten views and five unsaved
editors passed light/dark checks at 1440/768/390/320 pixels without page overflow
or browser exceptions; refresh retained typed data. Normal multi-user browser
sign-in acceptance remains separate: independent actors were verified through
repository integration tests, while the browser used a real explicit override.
Typecheck, focused ESLint, API/catalogue parity, production web build and whitespace
checks passed. The local database is HR54; local browser checks are read-only.

Coverage is now **48/76 Live menu screens (63.2%), five additional connected
read-only Payroll screens, and 23 remaining prototype screens**. API access on
53/76 screens is not a claim that 69.7% of production HR requirements are complete.
Payroll has five connected workflows and five connected inspectors; it remains
in development. The earlier 43/76 figure describes the previous phase.

Safe resume remains **Payroll as one module**. Complete salary successor approval
which explicitly closes a prior open-ended approved assignment without corrupting
its historical coverage; the current workspace safely rejects that overlap.
Complete governed Payroll policy configuration and period execution, safe decimal
formula evaluation, exact salary segment proration against attendance_close_v5,
released monetary overtime/employee arrangements, explicit jurisdiction and sealed
statutory execution evidence, adjustment/loan consumption, calculation/recalculation
evidence and independent review/approval. Then complete the existing Finance
approval/journal binding, journal posting, governed encrypted payment-profile/batch
handoff, bank confirmation and payslip release boundaries. Test those mutations
end-to-end before promoting the five read-only screens. Do not move on to Performance
or call Payroll complete while these execution workflows are outstanding.

## 20 October 2026 — salary successors, exact calculation foundation and global typography

Salary Revisions now supports an explicitly selected approved predecessor.
Draft creation captures its exact version/hash. Independent successor approval
atomically ends the predecessor on the calendar day before the new salary starts,
records both histories/platform audits and approves the successor. The old salary
stays approved for its historical range; original component amounts and approvals
are retained. A rejected successor does not change the old salary. Version/hash
checks, frozen Payroll period gates, original overlap exclusions and deferred
database constraints protect the transition. Closed salary history is immutable.
HR55 adds the references/closure constraints; HR56 repairs the development
month-end interval expression. Both fresh and incremental migrations use the
correct expression. The generic Payroll adapter now distinguishes PostgreSQL
calendar DATE values from timestamps, avoiding timezone-induced previous-day
display and closure errors. Browser acceptance exercised the actual successor
editor, submission, real governed override and preserved predecessor history with
synthetic test records only.

The server-only payroll-calculation module provides exact rational monetary
arithmetic, four explicit rounding modes, a bounded arithmetic/function parser,
and fixed monthly salary calculation across approved effective salary segments.
Frozen attendance days must reconcile exactly, and every day needs one salary.
Formula components reference the unprorated contractual component base, then
attendance/employment proration is applied once. The engine identifies its
rounding stage as salary_segment_component. Unknown variables, division by zero,
unsupported compensation bases, duplicate dates/components, negative component
amounts, uncovered/overlapping salaries and invalid money precision fail closed.

**The mathematical engine is not yet connected to Payroll Runs or persisted
statutory/Finance/payment execution. This does not complete the requested Payroll
phase.** The five execution screens remain explicitly read-only, and their
catalogue status has not been promoted. Remaining work is still governed policy
configuration, released statutory/monetary overtime execution and evidence,
adjustment/loan consumption, persisted calculation/recalculation, independent
run review/approval, Finance approval/posting integration, encrypted payment
handoff/confirmation and payslip release. No tax jurisdiction/rates or bank
confirmation were guessed and no financial authority was bypassed.

Global sans-serif typography is corrected centrally. The existing Source Sans 3
and Geist Mono font variables now attach to html, where the root typography
tokens resolve, instead of only to body. The legacy serif/display aliases and
Tailwind sans/serif utilities consume --nx-font-sans. Monospace code/identifier
styling retains --nx-font-mono. No individual page font overrides were added.
The already selected application font is preserved. Future font changes use
app/layout.tsx and app/shared/styles/typography.css; semantic colours remain in
app/shared/styles/theme-colors.css and the Tailwind token mapping in app/globals.css.
There is no new theme settings interface or per-page font configuration.

Verification passed: 51 affected database integration tests and 87 unit/API tests
(138 unique tests), typecheck, focused ESLint, production web build, generated
API/catalogue parity and whitespace checks. Salary browser acceptance passed
at 1440/768/390/320 pixels in both themes. Global font checks inspect computed
body, heading and form-control families on login and representative Payroll,
Leave, Organisation, Banking and dashboard screens; light/dark and all four
widths passed without page overflow or browser exceptions. Local migration is
HR56. Normal web/API remain on 3000/4000; browser mutations used the isolated DB.
Screen coverage remains 48 Live, five connected read-only and 23 prototype.
The next work remains completing Payroll execution, not another HR module.

## 20 October 2026 — persisted Payroll runs and approved input assembly

Payroll Runs and Payroll Review & Approval now use the independent versioned API
through HrPayrollRunsWorkspace. Their menu/search/catalogue status is **In progress**,
with CONNECTED_API_IN_PROGRESS evidence. These two screens support mutations and
are no longer described as read-only. Payroll Journal, Payment Batch and Payslips
remain connected read-only views. No unfinished financial workflow was promoted
to Live. Current HR menu counts: **48 Live, two connected In progress, three
connected read-only, 23 prototype (76 total)**. These are screen categories, not a
weighted estimate of overall HR completion.

The implemented run path is governed policy creation, period opening from locked
attendance_close_v5 inputs, persisted fixed monthly salary calculation, immutable
recalculation, maker submission and independently controlled return for correction.
Policy precision must match active Finance currency; its net payable mapping must
be an active company liability account. Results retain frozen attendance references,
approved effective salary snapshots, component lines, salary segments, engine and
rounding evidence. Header/daily paid/unpaid quantities must reconcile exactly.
The synchronous boundary is 500 employees and 1000 approved one-off inputs;
larger populations fail explicitly pending durable worker execution.

Approved one-off earnings and deductions are now included using the period salary
currency and explicit rounding policy. Original four-decimal input values and
approval evidence are retained. Calculation does not consume them. Final approval
and source consumption share one transaction, version predicates, immutable source
history and platform audit. The deferred database constraint prevents a consumption
commit without current-run approval. Pending inputs, employees outside published
attendance and deductions exceeding gross pay fail closed. Existing calculated-
period correction protections remain intact. Recalculation keeps earlier results.

HR57 adds governed run/policy state and execution evidence; HR58 adds input
consumption invariants; HR59 repairs the polymorphic trigger's record-field access
so component and structure activation continue working. Local and isolated test
databases are at HR59. The normal web/API remain available on 3000/4000 with the
current API compiled and restarted. The temporary 4101 test API is stopped after
verification. No synthetic business records were written to the normal database.

Verification passed: 71 affected database integration tests and 90 unit/API tests
(161 unique tests), typecheck, focused ESLint, production web build, generated API
and catalogue parity, and git diff --check. Browser acceptance used synthetic
isolated data for policy/open/calculate/recalculate/submit/return, an explicit
governed administrator review override, disabled statutory approval, preserved
form context on refresh, light/dark themes and 1440/768/390/320-pixel layouts.
Screenshots were inspected. Normal API authenticated run reads return 200,
anonymous reads return 401, and both screens load without the mock toolbar.
The two additional database consumption tests verify the persistence invariant;
they do not substitute for a real statutory executor or prove public final approval.

**The entire Payroll phase is still incomplete.** Final approval is deliberately
blocked without verified sealed statutory execution that reconciles to immutable
result lines. Remaining implementation is released statutory and monetary overtime
execution, governed loan recovery, the successful statutory-backed public approval
path, Finance journal approval/posting, encrypted payment handoff/confirmation and
payslip release. Existing localization SQL and older completion documents are not
evidence that these runtimes exist under server/api. The next work stays in Payroll;
do not start another HR module or claim final Payroll readiness from this batch.

## 20 October 2026 — global styling audit and next module order

The user explicitly confirmed the sequence: finish the complete Payroll execution
phase first, then implement **Performance Management as one connected module**.
The scope includes all four menu pages: Performance Cycles, Goals & KPIs,
Performance Reviews and Performance Outcomes. They currently render prototype
fixtures; none is promoted to Live by this planning update. Treat cycle dates and
rating scales, employee goals and weights, self/manager review, independent
calibration/acknowledgement and governed outcomes as one lifecycle. Approved pay
or movement outcomes must create linked Payroll/Lifecycle transactions; review
screens must not directly change salaries or placements. Verify tenant/company
scope, actor separation, histories, source versions, idempotency, API contracts,
UI states and responsive light/dark styling together before reporting completion.

The root AGENTS.md now requires inspecting global font/theme/colour consistency
on every page/component task, resolving affected overrides, preserving explicit
artwork/print exceptions and recording browser evidence. The repeatable audit is
scripts/audit-ui-theme.mjs; its generated findings are in
docs/architecture/global-theme-audit.md. The initial static baseline is 0/62
feature view files with direct non-token font families (0.00%), and 5/62 with
direct fixed colours (8.06%). Across 204 application source files, ten files have
47 candidate colour lines, including shared controls. This is not a percentage
of the 802 rendered routes: shared renderers, dependencies and runtime states
need route-level inspection. No broad colour replacement or unrelated business
logic change was performed during this audit. The root sans/mono font setup,
semantic theme tokens and existing UI behavior are preserved.

## 20 October 2026 — monetary overtime integrated into Payroll results

The supported monetary overtime path now runs inside the existing Payroll
calculation transaction. It reconciles frozen daily/category quantities to approved
requests, retained operational rule identity/hash and effective salary snapshots.
Each day requires exactly one approved employee monetary arrangement and an
effective released policy/option, matching currency precision, permitted
compensation/payment basis and an active earning expense mapping. The operational
attendance multiplier is never used as the monetary multiplier.

The engine uses exact rational arithmetic with explicit intermediate precision,
ordinary-hour conversion, monetary multiplier, rounding mode/stage and final
currency scale. Fixed selected earning components use their approved contractual
snapshot amounts, without attendance proration being applied a second time.
Explicit direct contractual rates are also supported. Direct-hourly conversion
cannot reinterpret a monthly selected component as an hourly amount. Daily,
weekly, monthly and annual conversion math requires an explicit divisor and a
matching salary payment basis. The existing Payroll base engine still supports
fixed monthly salaries only; pure overtime arithmetic tests for other bases do
not imply those compensation models work in the full run. Custom-step conversion
and formula-based selected components remain explicit unsupported cases, never
guessed or silently omitted.

Period rounding uses deterministic cumulative deltas within the employee/option
group. Tests verify two one-minute claims produce 7.76 with per-day rounding and
7.75 with period rounding, with retained per-day evidence summing exactly to each
result. Recalculation creates a fresh immutable result and evidence set.

Result items and hr_payroll_ot_evidence retain request, operational rule, released
policy version/option, arrangement, salary assignment/segment, basis components,
rate, minutes/hours, multiplier, conversion, rounding and calculation hashes.
The shared run response now includes optional overtime evidence per line. The
Payroll Runs/Review employee drilldown displays that evidence with semantic tokens
and the global font, including long policy/arrangement identifiers on small screens.

HR60 seals released policy identity and child insertions and approved arrangement
selections while preserving draft changes. HR61 also guards updates that attempt
to reparent a draft child into sealed authority. Tests exercise immutability and
the reparenting bypass. Normal and isolated databases are now HR61. The current
normal API was compiled/restarted on 4000; web remains on 3000. Browser writes
used only synthetic isolated data. The temporary 4101 API is stopped after checks.

Verification passed: 83 database integration tests and 107 unit/API tests
(190 unique tests), typecheck, focused ESLint, generated API/catalogue parity,
production web build and git diff --check. The additional overtime coverage is
12 database and 17 arithmetic tests. Browser acceptance calculates a real saved
result from synthetic released monetary authority, inspects its rate/authority
evidence and checks both themes at 1440/768/390/320 pixels with no page overflow
or browser exceptions. Screenshots were inspected. Normal run API reads return
200 when authenticated and 401 anonymously; both connected screens load.
The global theme audit remains 0% direct font exceptions and 8.06% direct colour
exceptions among 62 feature view source files; no new override was introduced.

**Payroll as a whole is still incomplete and is not promoted to Live.** The
monetary policy/employee arrangement management API and editor are not delivered
by this batch; tests provision their authorities directly as synthetic fixtures.
Continue that governed setup boundary, then statutory resolution/execution and
setup inputs, loan recovery, successful statutory-backed public approval,
Finance approval/journal posting, encrypted payment handoff/confirmation and
payslip release. The three Finance/payment/payslip screens remain read-only.
Performance Management remains the next whole module only after Payroll passes
its completion gates. Menu totals remain 48 Live, two In progress, three connected
read-only and 23 prototype; these are not a weighted completion percentage.

## 20 October 2026 — governed monetary overtime setup API and screens

Pay Components now contains an expandable **Monetary overtime policies & employee
arrangements** workspace. It preserves the existing pay-component editor and all
other Payroll navigation. Company policy drafts capture effective dates, approved
source reference, fixed monthly earning basis or explicit contractual hourly basis,
earning expense component, currency/precision, ordinary hours, monetary multiplier
and intermediate/final rounding. Employee drafts inherit the released policy terms
and capture an explicit direct rate only when that policy requires one.

The connected lifecycle is policy draft → maker submission → independent approval
→ release, then employee arrangement draft → maker submission → independent
compensation approval → existing Payroll calculation/evidence. Policy creation
uses setup.manage, review/release uses period.approve, arrangement creation uses
salary.manage and arrangement approval uses salary.approve, with the corresponding
read permissions. This reuses existing reviewed permissions; it does not grant
financial authority through a new automatic role assignment. Makers and employee
beneficiaries cannot decide their own records without an explicit actual governed
administrator override. Override evidence, source snapshots, reasons, per-record
history and platform audits commit together with idempotent mutations.

All setup requests use the independent API and shared contracts/OpenAPI/generated
client. Reads are company scoped and paginated; employee/component/released-policy
lookups are bounded and disclose truncation. Validation checks active company
expense mappings, fixed earning snapshots, placement coverage, policy dates,
matching approved salary/currency precision and calculated-period correction
boundaries. Overlapping released policies or approved employee arrangements fail
atomically. Historical imported records remain read-only. Current supported
management is fixed monthly compensation with selected fixed earnings or an
explicit direct contractual hourly overtime rate; unsupported custom/formula
conversion is not presented as ready. Draft editing and automatic successor closure
of an existing open-ended released policy/approved arrangement are not supplied by
this batch; new records must have non-overlapping explicit ranges. Historical terms
are not silently rewritten to accommodate a new record.

HR62 adds governed setup markers, workflow versions, policy currency and lifecycle
guards. Submitted policy/selection children are protected against edits, deletion
and movement into or out of reviewed parents. The normal and isolated databases
are at HR62. The compiled normal API is restarted on 4000, with web on 3000.
The temporary 4101 browser-test API is stopped after verification. Synthetic
browser mutation records remain confined to the isolated database.

Visual inspection caught native input text using a browser colour inside portal
dialogs. Shared Input/Textarea and outline/ghost Button defaults now explicitly
use semantic foreground tokens; the shared dialog backdrop uses --nx-overlay-scrim.
This fixes portal controls without per-page font or colour palettes. Browser
checks assert that visible dialog input/select/textarea computed colours match
the global token in light/dark themes at 1440/768/390/320 pixels. Policy and
arrangement forms, audited overrides, retained history and the resulting Payroll
net calculation pass end-to-end. Screenshots were inspected. Representative
Payroll, Leave, Organisation, Banking and dashboard font/layout checks also pass.
The stale configuration notice now points to the implemented calculation screens.

Verification: **99 database integration tests and 111 unit/API tests (210 unique)**,
typecheck, focused lint including affected shared controls, generated API/catalogue
parity, production web build, theme audit and git diff --check passed. Normal
policy/arrangement reads return 200, anonymous reads 401, and the expanded setup
screen loads; normal smoke checks perform no business writes. Sixteen new
integration tests cover the complete management-to-calculation path and four
new route tests cover bounded reads, validation, idempotency forwarding, CSRF
and trusted origins.

The updated static audit counts 0/63 direct font exceptions (0.00%) and 5/63 view
files containing fixed colours (7.94%). The view percentage changed because one
new view file was added, not because those five existing views were repaired.
The shared dialog colour exception was repaired: nine application files now
contain colour candidates, down from ten. These are source-file measures, not
verified percentages of the 802 menu routes.

**Payroll is still unfinished.** Next implement statutory setup/resolution/
execution and retained reconciliation evidence, governed loan recovery, the
successful statutory-backed public approval flow, Finance approval/journal posting,
encrypted payment handoff/confirmation and payslip release. Keep the three
Finance/payment/payslip screens read-only until their mutations are delivered and
verified. Performance Management remains the next whole module after Payroll's
completion gates. Menu counts remain 48 Live, two In progress, three connected
read-only and 23 prototype; no overall completion percentage is inferred.

## 20 October 2026 — published statutory runtime and Payroll evidence

Payroll Runs now executes the supported `safe_formula_v1` published-rule contract
after fixed monthly salary, monetary overtime and approved one-off inputs. Exact
arithmetic, explicit currency precision/rounding and reviewed positive, boundary
and non-applicable vectors are checked before any statutory output is retained.
Negative deductions exceeding earnings, unsupported schemas/engines/stacking,
missing accounting mappings and non-reproducing vectors block final approval;
they never become an assumed zero tax calculation.

Resolution requires a stable approved legal-employer profile, active country and
legal-entity references, monthly company currency configuration, effective employee
placement, reviewed work-location jurisdiction, complete active jurisdiction chain
and approved activated packs with immutable import releases. Required subnational
context is enforced. Different jurisdiction branches, employee overrides and
within-period changes remain explicit blockers pending segmented resolution.
Unimported activations are inspected and rejected rather than silently omitted.
Declaration/EOBI-base/YTD inputs are resolved only when referenced, with approved
facts, explicit tax-year recognition states and retained provenance. No country
rates or company statutory assumptions are embedded in this executor.

Ready results retain immutable sealed snapshot, pack/rule order, inputs, sources,
rounding/output hashes and result-line reconciliation. Final approval checks the
engine marker and exact result hash. Approved adjustment consumption is tested
through the real independent repository approval transaction, including replay
without double consumption. This is repository integration evidence, not a claim
that production statutory-backed HTTP approval has been delivered.

Synthetic acceptance packs require an explicit in-process repository test mode.
The normal API never enables it from a request or environment variable and rejects
synthetic releases/evidence for final approval. Synthetic percentages in fixtures
have no legal meaning. No production statutory pack or live company localization
data was created, and the existing publisher/importer management boundary still
needs a supported production release/setup workflow.

Payroll Runs and Review & Approval now show employer contributions separately
from employee net, per-employee statutory state, verified rule/pack counts and
retained snapshot fingerprints. Synthetic evidence has a visible testing label;
unresolved results retain specific warnings. Shared semantic controls, global
sans typography, responsive layout and both themes are preserved. The generic
configuration notice now reflects supported calculations and unfinished execution.

Verification: 82 Payroll database integration tests and 129 unit/API tests
(211 unique focused tests), typecheck, focused lint, generated API/catalogue
parity, production web build, theme audit and git diff --check. Browser checks
cover both changed routes, light/dark and 1440/768/390/320 pixel widths, visible
employer totals, evidence expansion and rejection of synthetic approval. Screenshots
were inspected. Normal API smoke checks are read-only; fixtures remain in the
isolated database. No schema migration was required (existing HR62 database).

Global source audit remains 0/63 view font overrides and 5/63 view files with fixed
colour candidates (7.94%); this does not measure all menu routes. No menu status
is promoted and no overall Payroll completion percentage is inferred.

**Payroll remains unfinished.** Continue production localization publishing and
governed company/work-location/declaration/parameter setup, segmented and unsupported
statutory engines, governed loan disbursement/recovery, production statutory-backed
HTTP approval, Finance approval/journal posting, encrypted payment handoff and
confirmation, and payslip release. Finance/payment/payslip mutation controls remain
read-only. Performance Management follows after Payroll completion gates.

## 20 October 2026 — governed statutory setup through API and screens

Pay Components now includes Statutory company & employee setup with six connected
sections: legal employer, monthly payroll currency, work-location jurisdictions,
published-pack activation, employee declarations and explicit contribution bases.
Draft requests use HR63's tenant/company-scoped review table. Submission preserves
the terms; independent approval materializes the existing shared statutory records
in the same audited/idempotent transaction. Rejection leaves business authority
unchanged. Existing canonical records remain reference data, not editable fixtures.

Declaration revisions must name the latest approved predecessor and start later.
Approved declarations/bases retain their native evidence hashes and independent
review requirements; administrator self-approval remains unavailable for them.
Other context decisions can use the existing explicit audited administrator
override. Approved managed legal/configuration/location/activation records and
request terms/history cannot be changed in place. Effective ranges are explicit;
automatic closure/correction of an open-ended approved context is not delivered.

Validation checks active country/jurisdiction/entity/currency data, company work
locations, employee placement, compatible reviewed profiles and released pack
provenance. Required subnational work-location context is enforced. Currency
configuration overlap and declaration successor conflicts are rechecked at
approval, with transaction rollback preserving the submitted request on failure.
Lookup results are bounded and include country filtering and employee search.

Draft/submitted statutory setup covering a calculated period blocks final approval.
Approving setup after a preliminary calculation also requires recalculation; actual
approval/calculation timestamps avoid transaction-start ordering errors. Submitted
and finalized Payroll periods reject context changes until their review/correction
workflow permits them. Payroll approval gates now link directly to statutory setup.

Normal API activation accepts compatible production import releases only. Test
fixtures use the existing explicit in-process repository test mode, and no public
request or environment variable enables it. No production legal rates, packs,
company facts or declarations were invented. Publishing/importing a reviewed
production rule artifact is still a separate missing management boundary.

Verification: 90 focused Payroll database integration tests and 135 unit/API tests
(225 unique), typecheck, focused lint, generated API/catalogue parity, production
web build, global theme audit and git diff --check. Integration proves all six
setup kinds through canonical materialization and a sealed synthetic Payroll run,
including overlap rollback, stale fingerprints, company/permission boundaries,
declaration successors, pending-review gates and recalculation after approval.
Six HTTP tests cover sessions, bounded reads, CSRF/origins, idempotency forwarding,
reviewed decisions and rejection of unknown execution-mode fields.

Chrome checks cover five draft/submission forms, three explicit audited context
approvals, independent-review notices, country filtering, and exclusion of synthetic
pack options. Legal, declaration and contribution forms were checked in light/dark
at 1440/768/390/320 pixels with global font/control-colour and overflow assertions.
Screenshots were inspected; the wide-dialog breakpoint was corrected and long forms
include a bottom close action. Normal API checks are read-only; HR63 is applied to
both local and isolated databases. Browser business mutations use isolated companies.

The source theme audit is 0/64 view font exceptions (0.00%) and 5/64 view colour
candidate files (7.81%). The denominator increased with this view; the five existing
colour exceptions were not repaired. These figures do not measure all menu routes.

**Payroll remains unfinished as a whole.** Continue the production publisher/import
workflow, unsupported/segmented statutory resolution, governed loan disbursement
and recovery, production statutory-backed HTTP approval, Finance approval/journal
posting, encrypted payment handoff/confirmation and payslip release. The three
financial execution screens remain read-only; no menu state or overall completion
percentage is promoted. Performance Management follows Payroll completion.

## 20 October 2026 — reviewed rule publication and statutory-backed HTTP approval

Rule publishing is now part of statutory setup. It accepts a bounded, self-contained
safe_formula_v1 bundle with explicit source-document fingerprints, rule definitions
and positive/boundary/non-applicable test cases. The same execution schemas are
shared through contracts, the documented API and generated client. Formula/vector
verification runs before create/submit/approve and again at privileged import.

The maker submits; a different reviewer requires Payroll period approval plus
platform.localization.activate. Administrator self-review is unavailable. Normal
API requests create/review proposals only: they never gain catalog publisher
authority. The new payroll:publish command requires DATABASE_PUBLISHER_URL for a
registered publisher or migration owner and the exact approved artifact hash.
It has no API credential fallback and does not alter/register database principals.
Least-privilege publisher registration/grants and operator steps are documented in
docs/architecture/statutory-rule-publishing.md.

HR64 adds immutable tenant/company-scoped publication acknowledgements and extends
the governed request kind. It also prevents changing submitted identities during
approval. The importer writes catalog identity/version/rules/vectors, immutable
release, acknowledgement and workspace history in one transaction; replay returns
the original result, and changed content cannot overwrite a published version.
Publisher identity is database-derived. Publishing does not activate a company pack
or invalidate an existing run until an actual reviewed activation changes its inputs.

The screen distinguishes approved/awaiting publisher from actually published,
shows canonical JSON and artifact/version fingerprints, and retains source/review
history. The editor and evidence view use bounded JSON areas, shared controls,
global fonts/colours and responsive dialogs. Synthetic classification remains visible
and requires an explicit publisher flag; it is excluded from production activation.

Verification: 97 Payroll database integration tests and 146 unit/API tests
(243 focused tests), typecheck, focused lint, API/catalogue parity, production web
build, global theme audit and git diff --check. New tests cover failed/replayed
publication, source/fingerprint/company boundaries, malformed vectors, unregistered
database rejection, and a registered non-owner publisher with minimal grants and
no UPDATE authority over approval requests. A production-classification path test
uses explicitly artificial data only in the isolated database and proves the normal
executor through successful independent HTTP final approval/replay. It asserts no
country rates or legal correctness and installs no normal-company rule data.

Chrome verifies draft/review/submission, an independent reviewer, the actual
publisher CLI, retained publication evidence and exclusion of that synthetic pack
from production options. Editor and evidence were checked in light/dark at
1440/768/390/320 pixels with global font/control-colour and overflow assertions;
screenshots were inspected. Normal local API smoke is read-only. HR64 is applied to
both local and isolated databases. The source audit remains 0/64 font exceptions
and 5/64 view colour candidates (7.81%); these are source measures, not route coverage.

This completes the supported rule-publishing workflow, not Payroll as a whole.
No production legal rates, company activations or publisher credentials were
invented. Remaining work includes unsupported/segmented statutory engines and
context correction, governed loan disbursement/recovery, Finance approval and journal
posting, payment handoff/confirmation and payslip release. Financial execution views
remain read-only; Performance Management follows Payroll completion. No menu status
or overall completion percentage is promoted.

## 20 October 2026 — governed loan disbursement and Payroll instalment recovery

Loans & advances now connects independent approval, the existing posted Bank
Payments workflow, actual bank confirmation and fixed monthly Payroll recovery.
Schedules use active Finance currency minor units without floating-point loss.
The screen lists up to 25 exact authorized payment matches, retains bank/journal/
receivable evidence and shows approved Payroll recoveries and scheduled balances.
Shared controls, global sans/semantic colours and responsive grids are preserved.

Confirmation requires company-scoped Banking read authority plus Payroll loan
approval, matching loan reference/employee/principal/currency and a receivable asset
account. Makers/employees cannot self-confirm or override this check. Immutable
disbursement evidence and activation commit together; replay rechecks authority.
Calculated Payroll prevents late funding. Linked Bank Payments cannot be reversed
under unresolved recovery history, including concurrent database writes.

Calculation retains exact instalment/source/account fingerprints in immutable
results and maps the deduction credit to the actual loan receivable. Recalculation
does not consume inputs. Final approval checks current evidence and atomically
consumes each instalment; the last settles the Payroll schedule. This commits a
Payroll deduction; it does not assert that a General Ledger journal is posted.
Overdue/unverified loans, inactive sources, missing attendance, currency/precision
mismatch and excessive deductions block rather than being omitted or capped.

HR65–67 are applied to normal local and isolated databases. HR67 also preserves
the generic trigger's component/structure status actions; the wider regression
suite caught and corrected its polymorphic field access. The earlier loan test now
expects PKR minor-unit schedules; four-decimal arithmetic remains covered separately.
Operator steps and supported limits are in docs/architecture/payroll-loan-recovery.md.

Verification: 110 focused Payroll/Banking database integration tests and 173 unit/API
tests (283 unique), followed by 31 loan/run checks after final authority hardening;
typecheck, focused lint, API/catalogue parity, production web build, theme audit and
git diff --check. Actual HTTP checks exercise authentication, CSRF, invalid evidence,
independent disbursement and final approval/replay with real business repositories.
Browser confirmation, exact payment selection and retained funded evidence were
checked in Chrome light/dark at 1440/768/390/320 pixels, including root/detail
overflow and global font/control-colour assertions; screenshots were inspected.
Normal local API smoke is read-only; financial acceptance writes use isolated data.
The source theme audit remains 0/64 font exceptions and 5/64 colour candidate views
(7.81%), across 206 application source files; these figures do not measure routes.

This completes the supported fixed, interest-free funding/recovery workflow.
Interest, catch-up, partial recovery, waivers, loan/schedule corrections and reversals
remain explicit unsupported workflows. Payroll as a whole remains unfinished:
continue Payroll journal review and Finance posting, then payment handoff/confirmation
and payslip release, alongside remaining segmented statutory/context correction
work. The financial execution views remain read-only and no menu status or overall
completion percentage is promoted. Performance Management follows Payroll completion.

## 20 October 2026 — governed Payroll journal and actual Finance accrual

Payroll Journal now has a dedicated connected screen and documented shared API:
preview, prepare, independent acceptance/rejection and separate General Ledger
posting. It derives the complete current approved run without accepting money,
accounts or FX values from the browser. Each employee's header/items, sealed
statutory execution, employer contributions, net pay and exact loan consumption
must reconcile before preparation. Rejected proposals retain immutable lines and
can be followed by a newly reviewed revision; historical proposals remain read-only.

The proposal freezes source/run fingerprints, posting date, currency/base currency
and Finance rate identity/value. Company-scoped Finance/Workflow permissions are
revalidated before every mutation and idempotent replay. Makers, submitters and
bound employees cannot self-review; a separate poster also excludes the Payroll
approver and journal acceptor. Administrator self-decision overrides are unavailable.
Acceptance advances the period to posting_ready; actual Finance posting atomically
creates the accounting event, numbered General Ledger entry, immutable acceptance
binding, posted Payroll states, audit/history and replay acknowledgement. This uses
the existing Finance posting service and its accounting authorities, not a duplicate
ledger or an invented generic Workflow approval instance.

Earnings and employer contributions debit expense. Deductions, contributions and
net pay credit their retained controls; a consumed loan instalment credits its funded
receivable asset. Actual bank principal less posted Payroll recovery is verified in
the ledger. Posting does not consume loan inputs again. Source/posted line multiset
comparison rejects balanced duplicate lines, and reviewed lines cannot be appended.
Direct Payroll Finance reversal remains blocked pending a governed correction flow.

HR68–72 are applied to both normal local and isolated databases. Preview readers use
explicit non-locking Finance authority reads; write callers retain locking defaults
and the common rate-authority lock order. Closed/ambiguous periods, inactive or
misclassified accounts, changed FX authority, unsealed/unsupported sources and base
rounding imbalance block execution. Required accounting dimensions need a governed
allocation mapping. Non-parity foreign-currency loan carrying values need an FX
allocation workflow; no accounting allocation or balancing adjustment is guessed.
Supported synchronous limits are 500 employees, 10000 result items and 1000 journal
lines. Posting dates currently stay within the Payroll month and no later than today.
Operator steps and limits are in docs/architecture/payroll-journal-posting.md.

Verification covers 121 focused Payroll/Banking database integration tests and 214
unit/API tests (335 unique), with targeted reruns after final safeguards. Tests prove
normal statutory-executor HTTP acceptance/posting, authentication/CSRF/validation,
independent actor/company scope, replay/revocation, concurrent posting, real ledger
balances, closed-period rollback, immutable evidence, duplicates and historical rows.
Production-classification arithmetic fixtures are isolated test data only; they assert
no legal rates or country compliance and add no normal-company business transactions.
Typecheck, focused lint, API/catalogue parity, production web build, global theme
write/check audit and git diff --check pass. Normal local smoke is read-only.

Chrome verifies preparation and actual posting, retained source/entry evidence and
primary-action contrast in light/dark at 1440/768/390/320 pixels, including root/view
overflow and global font/control-colour assertions. Screenshots were inspected;
button foregrounds explicitly follow the shared action-text token. All new UI uses
shared controls, semantic colours and the global sans font. Source audit: 0/65 font
exceptions (0.00%), 5/65 view colour candidates (7.69%), 207 application source files,
9 colour-candidate files/46 lines overall. The five existing colour exceptions remain;
the denominator changed with this view. These are source measures, not route coverage.

Payroll Journal alone moves from read-only to Live and its catalogue renderer now
matches the actual workspace. HR menu counts are 49 Live, 2 In progress, 2 read-only
and 23 prototype screens (76 total). This is not an overall completion percentage.
Continue encrypted Payroll payment handoff/release and confirmation, then payslip
release, plus remaining statutory segmentation/context corrections and the explicitly
blocked dimension/FX/correction workflows. Payment and payslip views remain read-only;
Performance Management follows completion of Payroll as a whole.

## 2026-10-21 — Payslips complete; Banking integration explicitly deferred

The user assigned Banking to another developer. This supersedes the previous
payment-release priority: leave Banking development and payment linking deferred,
then deliver the next independent Payroll screen. Payment Batch remains read-only.
The new payment-integration endpoints explicitly return an authenticated 409
HR_PAYMENT_BANKING_INTEGRATION_DEFERRED; no payment action is enabled in the UI.
This turn's Banking service posting/reversal additions were removed without
discarding existing work. HR76 deactivates the salary allocation/reversal triggers
introduced during the earlier experiment. Applied migrations HR73–75 remain as
schema history and preparation for an agreed future handoff. Their acceptance
cases are explicitly parked, not counted as passing current-phase coverage.

Payslips now uses a dedicated API workspace, bounded company/month/search/status
queries, current posted results, exact earnings/deduction/employer reconciliation,
independent selected-employee release (1–50 per command), source fingerprints,
atomic audit/publication writes, immutable publication snapshots and idempotent
replay with current authorization checks. The Payroll maker/submitting actor and
bound employees cannot self-publish through an override. All private reads require
company-scoped payslip/result authority and send Cache-Control: no-store.
HR77 adds the frozen document boundary and DB provenance/independence guards.

Preview, Open, Download and Print work from the real API. A released document
freezes employee/company labels, immutable calculation lines/totals and Finance
accrual references. A later employee rename does not rewrite the published slip.
Historical releases retain immutable result amounts and identify current labels
where no original publication snapshot existed. Payslip release leaves the Payroll
state posted and creates no Banking transactions. The document explicitly states
that publication does not establish payment. Delivery here is an escaped standalone
HTML download with print-to-PDF support in the browser; it is not a signed PDF,
email notification or a completed employee self-service portal.

Verification: 37 Payroll integration tests pass (6 new Payslip, 11 accrual and 20
run cases); 94 focused unit/API tests pass, including exact reconciliation, escaped
printable output, privacy/auth, CSRF, no-store, immutable labels, stale/foreign IDs,
revoked authority on replay and competing releases. Focused lint, typecheck,
generated API/catalogue parity, production web build, global theme audit and
git diff --check are required for handoff. Chrome verifies preview, real release,
Open, downloaded HTML and print invocation, plus root/workspace overflow, shared
sans font/control colours and primary action contrast in light/dark at
1440/768/390/320 pixels. Screenshots were visually inspected. Normal local smoke
is read-only: Payslip API 200, guest 401, no-store, payment-link 409 and connected
screen; no normal-company salary/payment/publication facts are created by testing.

Global source audit: 0/67 font exceptions (0.00%), 5/67 view colour candidates
(7.46%), 210 application source files and 10 colour-candidate files/47 lines.
The added colour declaration belongs to the deliberately monochrome standalone
print document; the interactive page uses semantic shared colours. This is source
coverage, not a percentage of menu screens. The dormant payment view is included
in the source denominator and is not an active Live route.

Payslips alone moves from read-only to Live and is titled Payslips, with the
catalogue renderer matching HrPayslipsWorkspace. HR menu: 50 Live, 2 In progress,
1 read-only and 23 prototype screens (76 total). This is not an overall HR
completion percentage. Payroll is not declared wholly finished: Banking payment
integration is intentionally deferred; published legal pack setup, segmented
statutory/context corrections, required dimension/FX allocations and governed
Payroll corrections retain their documented limits. Next non-Banking delivery
can proceed to Performance Management; coordinate the payment contract only after
the Banking owner's handoff. No external bank transfer or message was sent.

Final handoff checks (2026-10-21): all 37 focused Payroll integration and 94
unit/API tests passed (131 total), focused lint/typecheck passed, the final
production web build passed, generated API/catalogue checks passed, shared-theme
write/check audit passed and git diff --check passed. HR77 is installed on both
the isolated and normal local databases. Normal API 4000 and web 3000 are running;
normal read-only smoke passed (200 / guest 401 / no-store / deferred link 409).
Banking remains a separate owner's task; only the new Payslips route is Live.

## 2026-10-21 — Connected Performance Management staff workflow

Delivered Performance Cycles, Goals & KPIs, Performance Reviews and Performance
Outcomes as one connected API workspace. The dedicated renderer now takes
precedence over the old lifecycle prototype; the menu and generated catalogue
match the actual runtime renderer. The four pages are Live after verification.
Banking and the deferred Payroll payment link are outside this phase and remain
owned by the other developer. No Banking source was changed during this phase.

Cycles have ordered start/end/review dates, activation, draft cancellation and
closure controls. Company employee eligibility uses employment history overlapping
the cycle. Goals have measurable targets, due dates and exact basis-point weights,
independent approval and audited reopening before review submission. All active
employee goals must be approved and total exactly 100% before a review can proceed.
Reviews retain approved goal IDs/versions/terms, observed-achievement evidence,
integer ratings, the exact weighted score and rating-model identity. Submission
waits for the cycle end; an independent officer publishes the immutable result.
Goal changes invalidate draft review evidence, and submitted/published reviews
freeze their goals. Outcomes require a published review, a company follow-up owner,
plan and due date, independent approval and explicit completion evidence. A cycle
cannot close with an unreviewed employee, unpublished review or unfinished outcome.

Dedicated company-scoped read/manage/review/publish permissions are checked against
current active account/role/policy/grants, including before idempotent replay.
Existing all-authority administrator policies receive the new permissions; ordinary
roles need explicit assignment. HR80 preserves the authentication boundary's
normalized/compatibility permission parity. The boundary rejects impersonated
mutations, stale versions, cross-company references, self-decisions, browser-supplied
scores or money, hidden overrides and duplicate employee reviews/outcomes. Writes,
audit events and idempotent acknowledgements are atomic. HR78–80 preserve tenant
RLS, company foreign keys, immutable final evidence/events and database source/score
checks. Private workspace responses send Cache-Control: no-store.

Supported scope is an HR staff manager-review workflow with a fixed five-point
weighted model and one combined follow-up outcome per published review. Optional
employee self-assessment/acknowledgement, 360-degree reviews, configurable scales,
multiple appraisal panels and automated training enrolment are separate future
capabilities. These are not represented as delivered by the Live page labels.
Promotion recommendations do not alter employee assignments or compensation;
those need their own governed employee-movement/Payroll approvals. This phase
does not claim all HR work, or every possible Performance feature, is complete.
Interactive reads are bounded (50 records/page, 50 goals/employee, latest 100 cycle
choices, 2000 cycle records, 500 goal sets/published review choices); oversized
cycles show an explicit notice and are not silently presented as complete.

Verification: 10 Performance integration tests and 6 completed-Payslip regression
tests pass, plus 22 Performance unit/API tests (38 focused tests). Coverage includes
the complete cycle-to-completed-outcome path, exact weights/scores, independent
decisions, goal revision/staleness, immutable publication/audits, company boundaries,
revocation on replay, racing publication, future-period submission and administrator
authorization parity. Chrome verifies actual activation/goal approval/publication/
outcome approval/completion plus Review/Outcome draft saves. All four pages and
draft forms were checked in light/dark at 1440/768/390/320 pixels, with overflow,
global sans, control-colour and primary-action assertions. Final screenshots were
visually inspected; phone search fields stack and published goal details use retained
human-readable names/weights. The existing draft Cycle/Goal forms are also inspected
in the responsive browser pass. No test data is inserted into normal company workflows.

Global source audit: 0/68 view font exceptions (0.00%), 5/68 colour candidates
(7.35%), 211 application source files, 10 overall colour-candidate files/47 lines.
The five existing view colour exceptions remain. These are source-file measures,
not a measured percentage of 802 menu routes. New interactive controls use shared
primitives, semantic colours and the global sans font, with no new feature CSS.
Typecheck, focused lint, generated API/catalogue parity, production build, theme
write/check audit and git diff --check are required before final handoff.

HR menu after this phase: 54 Live, 2 In progress, 1 read-only and 19 prototype
pages (76 total). This is not an overall HR completion percentage. Safe next
non-Banking phase: Learning & Development — Training Programmes, Requests,
Sessions, Completion & Certificates — while retaining the documented Payroll
statutory/FX/dimension/correction limits and deferred Banking ownership boundary.

Final Performance handoff (2026-10-21): all 38 focused tests, final typecheck,
focused lint, production web build, generated API/catalogue checks, theme
write/check audit and git diff --check pass. HR80 is applied in both databases.
Normal real-login smoke verifies all four API/screen reads (200), anonymous
assessment read 401 and no-store, without inserting normal company records.
The API and web remain available on 4000 and 3000; the isolated API is stopped.

Local access activation is deliberately narrower than a general permission
rollout: only existing user-shoaib-super-admin, the sole active assignee of
policy-super-administrator in nexora-r06-uat, receives four Performance
permissions with company scopes for nexora-r06-uat-company. Its existing 54
Security administration permissions were verified read-only. No credentials,
other users/tenants, Banking rights or additional company scopes were changed.
The normalized and compatibility projections remain consistent. Automatic
approval rejected a proposed all-tenant grant; that migration was never installed
or executed. The explicitly scoped local alternative was separately approved,
applied and smoke-tested. Other company/tenant role assignments require their
normal Security administration process. Do not infer a completed multi-tenant
permission rollout from the isolated test bootstrap or the Live screen status.

## Performance completion and Employee Lifecycle phase — 21 October 2026

Performance now includes employee-owned self appraisals, invited named peer
feedback, sealed contribution versions in the manager review, independent
publication/calibration and employee acknowledgement. Non-HR employees have an
ownership-filtered inbox; company access and effective identity bindings are
rechecked before writes/replay. The model remains weighted five-point. Learning
enrolment and anonymous/configurable rating extensions are not implied.

Employee Lifecycle now has connected Onboarding, Probation Reviews, Movements,
Resignations, Termination Cases, Exit Clearance and Offboarding pages, alongside
the existing policy administration. Final Settlements remains In-progress:
exact manually reviewed statement approval works, while entitlement automation,
financial posting and payment integration remain outstanding. No payment/loan
recovery is fabricated. Existing Hire-only policies are preserved and block
unsupported transitions pending a governed upgrade. See hr-employee-lifecycle.md.

HR migrations 81–86 add tenant-isolated contribution/acknowledgement and Lifecycle
case evidence with immutable history, approval/source checks and active linked
account clearance controls. New policy drafts authorize confirmation and exits;
no existing approved policy is rewritten. Payroll eligibility preserves historical
employment after exit. No new role grants, Banking source changes or normal
company business records are created by verification. Learning & Development is
explicitly deferred until the end, per the user's updated sequence.

Validation: 31 focused HTTP/contract/Performance unit tests and 25 integration
tests across Performance, Lifecycle, Hire and Promotion pass, including ownership,
revocation, replay, concurrent decisions, exact money, legacy-policy rollback,
future exit dates, historical Payroll and real Security account clearance.
Chrome exercised appraisal submission/acknowledgement and all seven Lifecycle
approval/closure actions against the isolated database. Device checks cover both
themes at 1440/768/390/320; movement selectors were fixed after a detected phone
overflow. API/client generation, typecheck, focused lint, production build,
catalogue parity, theme audit and normal read-only smoke are recorded at handoff.

Theme audit source scope: 70 feature view TSX files, 0 font exceptions and 5 colour
candidates (7.14%); 213 application source files, 10 colour candidate files / 47
lines overall. These are source-file figures, not a percentage of menu screens.
New views use the global sans font, semantic tokens and shared controls.

Final local handoff: the normal database is HR86, API 4000 and web 3000.
Normal real-login verification passed twelve private reads (four Performance,
Performance inbox and seven Lifecycle sections), no-store headers and anonymous
401 checks, plus all eight connected Lifecycle routes. Ten new runtime table
privileges were verified. No normal business data was created or approved.
The final browser check passed all Lifecycle details/editors and both movement
tabs in light/dark at 1440/768/390/320 with no page errors or page overflow.
Absolute screen-reader labels in approval tables are now contained by their
existing scroll containers; table content remains horizontally scrollable.
Focused lint, typecheck, production build, API parity, catalogue parity, theme
write/check and git diff --check pass. Global source theme figures remain
0/70 font exceptions and 5/70 colour candidates (7.14%). Seven additional menu
pages are Live; Final Settlements is explicitly In-progress. Existing policy
configuration limitations and deferred financial posting/payment are unchanged.

## Governed employee policy upgrades - 21 October 2026

The legacy Hire-only policy blocker now has a connected, independently approved
upgrade workflow inside Lifecycle Policies. HR87 retains original Hire authority
and employment history while resolving an approved replacement for subsequent
confirmation and exits. It includes immutable decisions, effective-date and
state mapping checks, affected-case snapshots, concurrency/version checks,
current scope checks and safe replay. It does not replace the company default
for future Hires or automatically migrate normal employment records.

Validation: 13 focused HTTP unit tests and 18 integration tests pass (31 total),
including legacy confirmation-to-offboarding, stale evidence, concurrent
approvals, revocation, independent decisions and unchanged original history.
Chrome exercised request, approve, reject and cancel against isolated fixtures
and checked both themes at 1440/768/390/320. Typecheck, focused lint and the
production web build pass. Normal local rollout is HR87 with API 4000/web 3000;
read-only authenticated API/screen checks passed without normal business writes.

Theme audit: 71 feature views, zero font exceptions, five colour candidates
(7.04%); 214 app source files, ten colour candidate files / 47 lines. These are
source-file figures. Final Settlements remains In-progress with entitlement
automation, Finance posting and payment integration outstanding. Banking was
untouched and Learning & Development remains deferred until the end.

## Settlement calculation and Payroll/Finance handoff - 21 October 2026

Completed the non-Banking handoff for approved Final Settlements: reviewed
quantity/rate calculation with exact minor units, immutable source-to-adjustment
links, explicit exclusions, independent Payroll approval and actual Payroll
result/Finance journal progress. A reversed journal is distinguished from posting.
Rejected inputs can be replaced without losing their history; existing live or
consumed inputs cannot be duplicated. Company/month survive navigation into
Payroll inputs and Finance. HR88-89 contain the additive schema/approval guards.

Validation: 23 focused unit/HTTP tests plus 58 integration tests across settlement,
Lifecycle, policy upgrades, Payroll workspace and Payroll journals pass (81 total).
The production-classified synthetic isolated test carries the exact entitlement
through Payroll approval/consumption into a real Finance journal. Rates and
business records are artificial fixtures, not normal-company statutory authority.
Chrome verified calculation save, preparation and rejected-input replacement
in both themes at 1440/768/390/320, plus company/month navigation to both targets.
Typecheck, focused lint, production build, generated API parity, catalogue parity,
theme write/check and git diff --check pass at handoff. Normal local runtime is
HR89/API4000/web3000; verification uses read-only normal business access.

Theme source audit: 72 feature views, zero font exceptions, five colour candidates
(6.94%); 217 app source files, ten colour candidate files / 47 lines. Existing
colour exceptions are unchanged. This is a source-file audit, not a screen-count
completion percentage. The new UI uses shared controls and semantic tokens.

Final Settlements remains In-progress: automatic entitlement determination from
legal/service/leave policy and balance consumption remain future work. Banking
payment/reconciliation is deferred until the other developer's module is merged.
No Banking source changes, normal grants, settlement approvals or financial
postings were made by rollout. Learning & Development remains last. Resume with
governed entitlement policy/source integration, then Banking integration after
its owner's merge; preserve the completed Payroll/Finance path.

## Governed leave encashment and shared UI correction - 21 October 2026

Completed fixed company-rate paid-leave encashment in Final Settlements: independent
company-rule approval, effective dates, minimum service, capped unreserved ledger
days, protected source lines and atomic leave consumption on independent statement
approval. The existing Payroll/Finance path is preserved; a production-classified
synthetic isolated fixture verifies generated entitlement through actual posting.
No statutory rate is supplied or inferred from those artificial fixtures.

Shared backend helpers now own normalized company authority, leave balances and
settlement totals. Shared HR currency presentation uses exact arithmetic. The
shared Base UI Tabs orientation styles were corrected, with Employee History and
its phone selectors checked. Encashment screens use Tailwind/shared primitives and
semantic tokens, and leave screens explain settlement allocation separately from
leave usage and payment. Banking source was untouched.

Validation: 83 focused integration tests across encashment, Time & Leave,
Lifecycle, policy upgrades, settlement handoff, Payroll and Finance journals pass;
30 focused unit/HTTP tests pass (113 total). Chrome exercised rule creation,
independent approval/rejection, protected draft calculation and statement approval
with an actual leave-ledger deduction. Light/dark widths 1440/768/390/320 pass,
including existing Employee History tabs and the visible leave-ledger allocation.
Typecheck, focused lint, production build, API/catalogue parity, theme write/check
and git diff --check pass at handoff. Normal local database is HR93 with API4000
and web3000; normal verification is read-only with no new grants or business
approvals. Mutation/browser fixtures are confined to isolated PostgreSQL55433.

Theme audit source scope: 73 feature views, zero font exceptions, five existing
colour candidates (6.85%); 219 app source files, ten colour candidate files / 47
lines. These are source-file figures, not a percentage of completed ERP screens.

Final Settlements remains In-progress. Other benefit policies, salary-derived
rates, approved-encashment reversal and jurisdiction-specific entitlement rules
remain. Banking payment/reconciliation is deferred until the other developer's
merge; Learning & Development remains last. Resume with those named entitlement
gaps while preserving source protection, leave/Payroll locks and shared styling.

## Independent pre-Payroll statement correction - 21 October 2026

Current screen status: Lifecycle Policies, Onboarding, Probation Reviews,
Transfers/Promotions & Movements, Resignations, Termination Cases, Exit Clearance
and Offboarding Control Centre are Live (8 of 9 menu pages). Final Settlements is
In-progress. The 8/9 figure is approximately 89% by screen count, not an estimate
of total implementation effort or production readiness.

Open an approved Final Settlements statement and choose Request statement
correction. Record the contractual error and obtain a separate officer's review.
While review is pending, Payroll handoff and offboarding pause. Approve correction
and restore leave cancels the entire statement and adds exact positive ledger
entries matching every consumed encashment source. Original lines, amounts,
source editor, approval evidence and negative ledger entries are preserved.
Create a replacement draft for the same approved exit, calculate/review its
entitlements and obtain independent statement approval before offboarding.
Reject statement correction leaves the original statement approved; a later
request has its own independent reviewer. The latest 25 reviews are shown and all
decisions remain retained in the database/audit history. Amounts on a cancelled
statement are explicitly labelled as original audit values; its Payroll handoff
is disabled and explains the replacement step.

This workflow is restricted to active employment with an approved, uncompleted
exit, no statement Payroll links (including exclusions/rejected links), and no
calculated or finalized exit-month/later Payroll. It does not void an actual
Payroll/Finance obligation. Corrections after Payroll handoff, frozen Payroll or
completed offboarding remain separate work. A pending review can still be rejected
after Payroll freezes; restoration stays blocked. Attendance may already be
closed: only exact, provenance-guarded encashment restorations are permitted;
ordinary attendance/leave sources remain sealed.

HR94-95 add forced tenant RLS, immutable review terms/decisions, independent
decisions, append-only restoration provenance, duplicate protection and deferred
atomic commit checks. The shared leave reader now reports net allocated settlement
days and includes matching future restorations in historical availability. Current
normalized company permissions are checked before idempotency replay. Employees
cannot request/decide their own correction and the requester cannot decide it.
Lifecycle reason, CSRF, expected version, audit and idempotency controls remain.
No new endpoint or parallel calculation/balance authority was introduced.

Validation: 92 integration tests across eight connected Lifecycle, leave, Payroll
and Finance suites passed, plus 30 unit/HTTP tests. Chrome exercised request,
independent approval and rejection with actual exact leave effects. Both themes
and widths 1440/768/390/320 passed without page errors or root overflow. Typecheck,
focused lint, production web build, API/catalogue parity, theme write/check and
git diff --check passed. Shared Tailwind controls, global sans typography and
semantic colors are preserved; no feature CSS was added. Theme audit remains
73 feature view files, 0 font exceptions and 5 existing color candidates (6.85%);
these are source-file figures, not menu-screen completion percentages.

The Docker development services were found stopped on resume and restored using
their existing containers/volumes. Both local databases are HR95. Normal API4000
and web3000 run the current code; normal verification is read-only. Test/browser
mutations and demo-account provisioning were confined to isolated PostgreSQL55433.
No normal permission grants, employee approvals, Payroll posting or Banking
changes were made by this phase.

Remaining: gratuity/severance/notice and other settlement benefit policies,
salary-derived encashment bases, jurisdiction-specific entitlement rules and
corrections after Payroll handoff/finalization or completed offboarding. Banking
payment/reconciliation waits for its owner; Learning & Development remains last.
Next safe implementation batch is governed company benefit policies, retaining
explicit company configuration and independent approval rather than assuming
legal entitlements or default rates. Final Settlements stays In-progress.

## Governed company settlement benefits - 21 October 2026

Final Settlements now includes Company settlement benefits with Calculate benefit
and Benefit rules tabs. Create a company policy draft for gratuity, severance,
notice or another contractual benefit. Choose earning or deduction, an explicit
currency amount, fixed-amount or completed-service-year basis, capped whole-year
units, minimum service days, eligible exit types, bounded effective dates and a
signed company policy reference. A separate officer must approve or reject it.
Submitted terms are immutable. Only one approved rule per company/category may
cover a date, even when its exit-type scope differs; use non-overlapping policy
periods rather than ambiguous concurrent rules. No statutory/legal rate or
entitlement is supplied by this feature.

Open an approved exit's draft statement, select a rule and review service dates,
calendar days, completed anniversary years, capped units, rate and exact amount.
Fixed amounts use one unit. Partial years are not rounded up or prorated. Add or
refresh the generated category line; repeated calculation retains one current
line while preserving previous source snapshots. Separate categories may contain
earnings and recoveries with exact reconciled net totals. Review manual lines to
avoid counting the same obligation twice. Generated amounts, directions, rates and
source references cannot be edited or detached. Drafts may remove/refresh them.
Rule history retains currency precision even when a currency later becomes inactive.

Submission and independent statement approval recheck approved policy, current
employment, operational placement, exit scope/dates, currency and Payroll evidence.
Changed evidence requires draft refresh. Review is serialized against Payroll;
calculated/finalized Payroll requires its correction process. Source calculators
and the employee cannot approve the statement or derived Payroll inputs. Current
normalized authority is checked before idempotency replay. Statement approval does
not create leave entries, post Finance or pay the employee. The existing governed
Payroll handoff supplies actual input/result/journal progress. Whole-statement
correction before Payroll handoff also supports these benefit lines, preserving
original amounts and approvals without changing leave balances.

HR96 adds forced tenant RLS for company rules and immutable source evidence,
non-overlapping approved periods, independent decisions, exact category/source
guards and derived Payroll approval protection. Contracts, documented versioned
API, generated client, HR adapter and screen are updated together. Rules use the
existing Lifecycle policy permissions; no new normal grants or business approvals
were made. Banking code and payment/reconciliation remain with the other owner.

The new view uses shared controls/Tailwind, semantic colors and global sans
typography. Visual review found primary button foreground and inactive-tab browser
defaults conflicting with themes; these were fixed in the shared Button/Tabs
primitives. Both semantic token colors and existing Employee History tabs were
verified after theme/resize transitions. No feature CSS was introduced or removed.

Verification: 102 distinct focused integration cases passed across nine connected
Lifecycle/leave/Payroll/Finance suites (101 in the full run plus the added mixed
earning/deduction case in the ten-case benefit suite). The generated benefit was
consumed by actual Payroll and posted to a real Finance journal using artificial
production-classified statutory fixtures, which are not legal rates. All 34 focused
unit/HTTP cases passed (136 total). Chrome exercised rule creation, independent
approval/rejection, calculation/protected editor and independent statement approval;
fixed/service forms and all affected layouts passed light/dark at
1440/768/390/320 without page errors or root overflow. Shared Employee History's
three tabs passed the same themes/widths. Typecheck, focused lint, production web
build, API/catalogue parity, theme write/check and git diff --check passed.

Theme audit: 74 feature view source files, zero font exceptions and five existing
color candidates (6.76%); 220 app source files, ten color candidate files/47 lines.
These source-file counts are not screen-completion or ERP-readiness percentages.
Both local databases are HR96; normal API4000/web3000 run current code. Normal
verification is read-only. Mutations and browser records were confined to isolated
PostgreSQL55433. Browser fixtures use distinct names to fit the existing 100-company
picker; that directory remains bounded and unpaged, a separate shared-picker limit.

Lifecycle remains 8/9 menu screens Live; Final Settlements stays In-progress.
Remaining: salary-derived benefit/encashment bases, partial-year/company formula
policies, jurisdiction-specific entitlement rules and corrections after Payroll
handoff/finalization or completed offboarding. Banking payment/reconciliation waits
for its owner's merge. Learning & Development remains last. Next safe batch is
salary-derived settlement calculations with retained approved salary authority,
explicit divisors/bases and independent policy approval; preserve exact money,
source protection and shared theme controls.

## Approved-salary company benefit basis - 21 October 2026

In Final Settlements > Company settlement benefits > Benefit rules, choose
Approved monthly salary components as the rate source. Select active fixed earning
components and enter an explicit integer multiplier and divisor from the signed
company policy. No divisor, statutory percentage or legal benefit amount is
assumed. The existing quantity basis supports a single award or capped completed
calendar service years. Fixed company currency rules remain compatible.

Calculation resolves exactly one independently approved, governed fixed monthly
salary covering the approved exit date, in the rule currency. It uses the salary
assignment's captured component amounts. Formula, hourly, daily, weekly, annual,
custom and non-governed legacy salary conversions are not inferred. Missing or
inactive components, fractional currency amounts beyond supported precision,
submitted salary changes and unsupported/oversized amounts block generation.
The preview shows salary ID/version/effective dates, component amounts, exact
basis and policy factors. A rounded reference rate is labelled as display only;
the final amount is calculated from the exact basis and rounded half up once.
For example, a synthetic 3,100,000-minor-unit basis × 2 units ÷ 3 is 2,066,667
minor units, rather than multiplying a previously rounded unit rate.

Salary setup/read authority is required to calculate, submit/approve, view retained
salary-source statement evidence or prepare its Payroll handoff. Normalized current
company grants are rechecked before replay. Rule configuration/decisions require
Payroll setup read in addition to the existing Lifecycle policy permissions.
Rules show their included component scope; generated lines retain the exact
factor, approved salary reference, component names and immutable source snapshot.
The shared settlement calculator/contract now supports bounded rational factors
with integer arithmetic; existing two-argument fixed/leave calculations preserve
their behavior. Read-only generated editors and statement details show factors.

Source capture and independent statement approval share a database salary-proof
function, with forced tenant scope and Payroll serialization. Draft statements must
refresh after an approved salary revision. Once a salary-based statement is
approved, salary changes affecting its reviewed source cannot be submitted or
approved until that statement is independently corrected. Payroll surfaces this
as a specific correction instruction. The existing pre-handoff statement correction
cancels it without changing leave and retains its original salary evidence. Salary
evidence is checked again before Payroll handoff; no stale source is silently
substituted. Actual input approval, Payroll consumption and Finance posting remain
separate, with calculator/employee exclusion and immutable provenance preserved.

HR97-98 add salary proof and correction guards plus explicit Payroll guidance.
No normal permission grants, salary changes, employee decisions, Payroll postings
or Banking changes were made by rollout. Both databases are HR98, normal API4000
and web3000 serve current code, and normal verification is read-only. Test/browser
mutations are restricted to isolated PostgreSQL55433.

Validation: 109 integration tests across ten connected salary-benefit, company
benefit, correction, encashment, Lifecycle, policy, leave, Payroll and Finance
suites passed. This includes actual generated salary-benefit consumption and
Finance posting using artificial production-classified statutory fixtures; those
fixtures are not legal rates. All 37 focused unit/HTTP tests passed (146 total).
Browser tests covered salary-rule creation, independent approval/rejection,
source calculation/protected editor and independent statement approval. Single
award and service-year forms, salary evidence and affected layouts passed both
themes at 1440/768/390/320 with no page errors or root overflow. Typecheck, focused
lint, production web build, API/catalogue parity, theme write/check and
git diff --check passed. Runtime salary-proof privileges and forced tenant RLS
were verified. Normal authenticated reads returned 200/no-store, anonymous reads
401, with eight connected Lifecycle routes checked without business writes.

All UI additions use shared Tailwind controls, global sans typography and semantic
theme tokens. No feature stylesheet or extra palette was added. Audit remains
74 feature view source files, zero font exceptions and five existing color
candidates (6.76%); 220 app source files, ten color candidate files/47 lines.
These are source-file figures, not completed-screen percentages.

Lifecycle remains 8/9 menu pages Live. Final Settlements remains In-progress for
salary-based leave encashment, partial-year/company formula policies, jurisdiction-
specific entitlement rules and corrections after Payroll handoff/finalization or
completed offboarding. Banking payment/reconciliation waits for its owner and
Learning & Development remains last. Next safe batch is salary-derived paid-leave
encashment using the same salary authority, explicit company divisors/factors,
single-rounding arithmetic and existing immutable leave-consumption/reversal path.

## Salary-based paid-leave encashment - 21 October 2026

Completed this batch: Final Settlements > Leave encashment > Company rules now
supports Approved monthly salary components as its rate source. Select the fixed
earning components and explicitly enter the multiplier and divisor from the signed
company policy. Fixed currency daily rules remain supported. No statutory divisor,
rate or eligibility is assumed. Independently approve the company rule before use.

Calculate leave shows the posted balance, protected pending/future days, capped
eligible days, approved salary ID/version/effective dates, captured component
amounts and exact formula. The reference daily rate is rounded for display only.
The final total uses exact minor-unit integer arithmetic and rounds half up once.
For example, the synthetic company policy basis 3,100,000 minor units / 30 x
10.2500 days yields 1,059,167 minor units. Multiplying a previously rounded daily
rate would produce an incorrect amount. Four-decimal days are retained exactly.

The same shared salary authority used by company benefits resolves exactly one
governed, independently approved fixed monthly salary covering the exit date.
Captured components must be active fixed earnings in the rule currency. Missing
components, unsupported rates/currency precision, formula conversions, submitted
salary changes and unsupported totals block generation. Salary read plus setup
read is checked for preview, retained statement evidence, statement decisions,
Payroll handoff and idempotent replay. Policy rule configuration and decisions
also require current company Payroll setup read. Permission grants are unchanged.

Immutable source lines retain salary/component evidence and explicit factors.
Drafts must refresh after salary changes. Independent statement approval consumes
the exact days atomically; source calculators and the employee cannot approve
derived obligations. Approved salary-based settlements require independent
correction before a salary revision covering the source can submit or approve.
Pre-handoff correction cancels the statement and restores the exact encashed days
through the existing positive reversal ledger, preserving original evidence.
Payroll handoff checks salary freshness again; actual adjustment approval,
consumption and Finance posting retain separate approvals and immutable links.
No payment or Banking completion is implied.

HR99 adds salary-aware rule/source/statement approval and salary-change guards,
reusing the database salary proof function. Both local databases are HR99. Normal
API4000 and web3000 serve the connected implementation. Normal verification made
no business writes; rule/statement/Payroll/Finance test mutations used isolated
PostgreSQL55433. Banking files were not changed by this batch.

Validation: 116 integration tests across eleven connected suites plus 39 focused
unit/HTTP checks passed (155 total). Checks cover exact fractional-day rounding,
current salary permissions and replay, stale source refresh, protected lines and
database evidence, independent approval, exact correction restoration, salary
change blocking and actual Payroll consumption through Finance posting. Synthetic
production-classified Payroll fixtures do not establish legal rates. Chrome
exercised rule creation, independent approval/rejection, salary calculation,
protected statement editor and statement approval. Affected forms and evidence
passed light/dark at 1440/768/390/320 with no page errors or root overflow; captured
desktop/mobile views were inspected. Typecheck, focused lint, production web build,
API/catalogue parity, theme write/check and git diff --check passed. Normal
authenticated reads returned 200/no-store, guests 401, and eight connected
Lifecycle routes passed without normal business writes. Runtime salary-proof
execution privileges and forced tenant RLS on encashment tables were verified.

Salary factors, component selection and evidence now use shared HR components
across company benefits and leave encashment. All affected UI uses Tailwind,
semantic global theme colors and the global sans font; no feature CSS was added.
Audit: 74 feature view source files, zero font exceptions, five existing color
candidates (6.76%); 221 app source files and ten color candidate files/47 lines.
These source-file figures do not measure completed menu screens. The existing
bounded company picker remains a separate limitation for very large company lists.

Lifecycle remains 8/9 menu pages Live. Final Settlements remains In-progress for
partial-year/company formula policies, jurisdiction-specific entitlement rules and
correction after Payroll handoff/finalization or completed offboarding. The next
batch is explicit company benefit formula/partial-year policy support, with the
company's approved calculation basis. Banking awaits its owner; Learning &
Development remains last. Salary-based leave encashment is complete for the
supported approved fixed monthly salary basis described above.

## Service-day company formulas and rejected-input correction - 21 October 2026

Company benefits now support a single award, capped completed calendar years or
capped actual service days. Service-day policy requires an explicit elapsed
(exit minus employment start) or inclusive (both endpoints) convention. The
approved company multiplier/divisor converts a fixed company reference amount or
captured approved monthly salary basis into the final entitlement. A company can
therefore express a partial-year policy using its explicitly approved year-day
divisor, without rounding years or daily amounts before the final calculation.
Fixed reference factors are also available for awards/years. Mixed salary and
fixed rate factors, ambiguous day counting and out-of-range caps are rejected.
Day caps are bounded to 36,500; award/year caps retain their existing bounds.
No statutory divisor, eligibility or legal entitlement is inferred.

Preview shows actual service dates/days, quantity convention, capped units and
salary/component evidence where applicable. Immutable lines retain exact factors
and sources. Rule creation/independent decisions, normalized current company
authority, version/idempotency checks, salary privacy and stale-source detection
remain enforced. Existing fixed and completed-year snapshots remain compatible.
HR100 extends rule/source guards and unit bounds additively.

Statement correction can now proceed after a Payroll handoff only when every
generated input is independently rejected and Payroll remains open. Draft inputs
must first be submitted and rejected in Payroll by a separate reviewer. Zero-value
exclusions may remain; nonzero exclusions representing externally processed
amounts continue to block restoration. Source links, rejected inputs, original
statement and calculation history are never deleted. Existing separate correction
approval cancels the statement and restores its exact encashed days atomically.
Active/consumed inputs, calculated/finalized Payroll and completed offboarding
remain protected. HR101-102 add rejected-input support and nonzero-exclusion
protection; the same checks run in the API and database.

Validation: 122 distinct integration checks across thirteen connected suites and
39 focused unit/HTTP checks passed (161 total). The broad run had one legacy
eligibility wording mismatch; restoring the old completed-year message resolved
it and all ten company-benefit checks passed on rerun. The other twelve suites
passed the broad run. Checks include salary and fixed-reference partial years,
elapsed/inclusive counting, caps, exact single rounding, rule/source forgery,
Payroll rejection before statement correction, preserved immutable links, exact
leave restoration and refusal of nonzero external references through API and DB.
Chrome exercised fixed-reference and salary partial-year forms plus source
calculation in light/dark at 1440/768/390/320. Captures were visually inspected;
no page errors or root overflow occurred. Required production build, typecheck,
focused lint, generated client/API and catalogue parity, theme write/check and
git diff --check passed. Normal verification is read-only and includes salary
source controls, authenticated no-store responses, anonymous rejection and eight
connected Lifecycle routes. Both local databases are HR102; API4000/web3000 are
running. All financial test mutations used isolated PostgreSQL55433.

Affected controls continue using Tailwind and shared semantic themes/global sans
font. The shared rate-factor fields now support explicit policy or salary labels;
the new factor toggle has a unique associated accessible label. No feature CSS or
palette was added. Audit remains 74 view source files with zero font exceptions,
five existing color candidates (6.76%); 221 app source files, ten color candidate
files/47 lines. These figures are source audits, not completed-screen percentages.
Banking's pre-existing changes were preserved; no Banking work was included.

Remaining scope: Final Settlements remains In-progress, with Lifecycle still
8/9 menu pages Live. A governed post-finalization/paid-Payroll adjustment and
post-offboarding correction workflow is not implemented by this batch. These
require compensating financial records and statutory reassessment, rather than
editing finalized results or restoring leave against an active obligation.
Country/jurisdiction and approved company statutory/partial-year policies were
requested from the user; actual statutory rates/eligibility must not be invented.
The configurable service-day formula capability is complete, but no company
policy has been installed automatically. Banking remains deferred to its owner,
and Learning & Development remains last.

## Administrator-configured country settlement policies - 21 October 2026

Delivered country-specific policy configuration for both Company settlement
benefits and Leave encashment. Admins with current company Lifecycle Policy
manage permission can create country or regional rules using the existing fixed
amount, approved monthly salary component, award, service-year or service-day
calculation controls applicable to that calculator. Creation remains a draft;
the author submits it and a separate authorized policy officer approves/rejects.
No new normal permission grants or statutory rates were installed.

To configure: open Final Settlements, then Company settlement benefits > Benefit
rules or Leave encashment > Company rules. Create a rule and complete Country
applicability: choose a country from the shared catalogue, an explicit Legal
employer or Employee work location basis, whole-country/regional coverage and
the reviewed authority/document reference. Complete the signed company policy
reference, rates/factors, service limits and dates before independent approval.
Country references come from the central Platform catalogue; approved effective
employer/location profiles use the existing Payroll localization workflow. New
country reference releases remain centrally governed. Rule creation is generic
for registered countries; no country-specific rates are embedded in HR code.

An effective approved legal-employer or employee work-location profile determines
applicability at the approved exit date. Citizenship/nationality is not used as a
jurisdiction substitute. References and ancestry must be active and cover the
rule/date range. Work-location rules require the real operational assignment;
missing/ambiguous profiles, inactive/cyclic ancestry, required missing regions
or unresolved approved employee jurisdiction overrides block calculation.

Policy priority is regional ancestry, then whole country, then company default.
A default cannot bypass a matching, more specific approved rule. The preview
shows the applicable policy and provides Use applicable rule when another rule
is selected. Same-scope approved periods cannot overlap. Country policies for one
company benefit category or leave type must use one consistent profile basis
over overlapping dates; cross-border assumptions are not silently resolved.
Independent country/regional scopes can coexist in the same effective period.

Country context, selected/eligible policy set, approved profile and jurisdiction
ancestry are retained in the immutable calculation source. Preview, independent
statement approval and Payroll handoff use one shared tenant-scoped resolver and
database proof. Changed evidence requires refresh/correction. Statement review
and retained history expose the original captured date, country, hierarchy,
policy, authority reference and profile ID without reading live replacements.
Salary evidence still requires current salary read authority. Retained evidence
uses the existing source-authority read with compact projections, avoiding extra
per-case queries or transferring unrelated policy/salary snapshots.

Once generated inputs are active or consumed in Payroll, a policy cannot be
backdated over that statement's generated benefit/leave obligations. Use a
future effective period, or independently reject unprocessed inputs and correct
the statement first. Nonzero external processing references also preserve this
boundary. Actual finalized/paid obligations require governed compensating
financial corrections. Future policy approval preserves posted Payroll/Finance
history. Rule approval and handoff share company serialization so a concurrent
handoff cannot evade this check.

HR103-106 add scoped exclusion keys, active reference validation, bounded
hierarchy/rule resolution, immutable source/approval/handoff proof and Payroll
obligation protection. Existing fixed rules and sources retain their original
terms and fingerprints when no country policy applies. Forced tenant RLS remains
on all benefit/encashment rule and source tables. New proof functions execute as
the caller, and runtime execution/table privileges were verified without grants.
Both local databases are HR106; API4000 and web3000 serve the implementation.
Normal verification is read-only; all rule/statement/Payroll/Finance acceptance
mutations used isolated PostgreSQL55433. Banking was not modified by this work.

Verification: 141 distinct integration checks across sixteen connected country,
localization, settlement, salary, leave, Payroll and Finance suites plus 39 focused
unit/HTTP checks passed (180 total). The initial broad run passed 140 checks;
focused reruns cover the additional backdating case, retained proof projection,
salary privacy and subsequent obligation guard. A test-only future-date alias was
corrected and its actual Payroll/Finance case passed on rerun. Coverage includes
separate country scopes, regional priority, country mismatch, missing evidence,
invalid/conflicting references, source forgery, stale review/handoff, exact leave
consumption/restoration, real Finance posting, rejected-input recovery and future
policy approval without changing posted obligations. Synthetic acceptance rates
and regions do not establish legal entitlements.

Chrome exercised benefit and encashment country-rule creation, independent policy
approval, calculations and captured statement evidence in light/dark at
1440/768/390/320. Created scope terms were read back from the API. Country lookup
preserves entered rates/components/dates and active tabs; resetting country scope
clears its jurisdiction controls. Captures were visually inspected with no page
errors or root overflow. Production build, typecheck, focused lint, generated
client/API and catalogue parity, theme write/check and git diff --check passed.
Normal authenticated endpoints return 200/no-store, anonymous requests 401; both
country forms and eight connected Lifecycle routes passed without business writes.

UI additions use shared Tailwind controls and global semantic colors/sans font.
No feature CSS or palette was added. Theme audit: 74 feature view files, zero font
exceptions, five existing color candidates (6.76%); 222 app source files and ten
color candidate files/47 lines. These are source-file figures, not completed-menu
percentages. Country choices are bounded to 250 and per-country jurisdiction
options to 500, ordered national/subnational before local. The resolver bounds
policy cohorts to 500 and ancestry to 32 entries.

Country-specific configuration support is complete for these supported formulas
and applicability bases. Actual authority references, rates and eligibility must
be entered and independently approved for the company. Final Settlements remains
In-progress solely for the previously identified finalized/paid Payroll and
post-offboarding correction workflows; this batch does not implement them.
Lifecycle remains 8/9 menu pages Live. Banking remains deferred to its owner;
Learning & Development remains last.

### 2026-10-21 — Financial correction review after Payroll or offboarding

Completed the **review stage** of compensating final-settlement corrections. In
Final Settlements, open an approved statement whose exit Payroll has been
calculated/finalized, whose inputs were consumed, or whose employment has actually
ended. Authorized officers can propose full corrected amounts for every retained
line and attach a supporting authority/reference. The server derives each signed
difference and the net difference using exact integer minor units. Deductions
reduce the net difference; a negative difference is presented for recovery review.
Unchanged lines are retained, and a wholly unchanged proposal is rejected.

A different authorized officer approves or rejects the review. Approval is
explicitly **awaiting separate Payroll correction**: it does not recalculate tax,
post Finance, create a Payroll adjustment, pay money, restore leave, reactivate
employment or rewrite the original approved statement. This is a review of
proposed differences and supporting evidence, not an alternate benefit-policy
calculator or permission to bypass the retained approved source formulas.

HR107–108 add a forced tenant-RLS review ledger and source-context reader. The
snapshot retains the original statement/evidence and actual employment, Payroll
input/result/run and Finance journal states. Evidence changes prevent approval;
the reviewer can reject and request a fresh proposal. SQL guards independently
verify the original line amounts and exact differences, prevent source/request
tampering and affected-employee decisions, and preserve decisions. Company locks
and a partial unique index permit one unresolved review per original statement;
an approved review remains unresolved financially and cannot be stacked. Existing
statement handoff and exit-state mutations cannot bypass an unresolved correction.

The existing versioned Lifecycle API gains request_financial_correction and
decide_financial_correction actions, plus financial_corrections in statement
responses. Current normalized company and Payroll setup/input/result read grants,
Lifecycle action/approval and salary-source privacy are checked before idempotent
replay. Browser mutations retain CSRF/origin enforcement. Approval/rejection and
their complete original/proposed evidence are recorded in the review ledger and
the standard audit boundary; rejected requests remain visible.

Verification: 44 distinct database integration checks across seven suites and 39
focused unit/API checks passed (83 total). These include actual authoritative
offboarding, a consumed salary-derived settlement through actual Payroll and
Finance posting, stale decisions after posting, revoked-grant replay, duplicate
requests, direct SQL source/difference tampering, immutable history and unchanged
original obligations. Five new review checks passed after the isolated fixture
was corrected to use a unique subject account. Acceptance data is synthetic and
does not establish any statutory rate. Banking/paid-payment execution was not
tested or changed.

Chrome completed proposal, independent approval and rejection, with light/dark
checks at 1440/768/390/320, no page errors or root/section horizontal overflow,
and the global sans font. Proposal, decision and saved-state captures were
visually inspected. The screen uses existing Tailwind/shadcn controls and semantic
tokens, with no feature CSS or font override. Production web build, typecheck,
focused lint, API generation/parity, catalogue parity, theme audit and diff check
passed. Theme audit: 74 feature view files, zero direct font exceptions, five
existing colour candidates (6.76%); 223 app source files, ten colour-candidate
files/47 lines. These are source-file figures, not completed-screen percentages.

Both local databases are HR108. The normal API is restarted on port 4000, with
the web on 3000. Normal Final Settlements/Offboarding authenticated reads return
200/no-store and anonymous reads 401; current response contracts and the page
were checked without business writes. Runtime table/function privileges and
forced tenant RLS were verified without changing grants.

**Next required phase:** execute an approved correction through a supplemental
Payroll/statutory calculation and independently governed Finance adjustment,
including negative recovery handling, payment reconciliation after Banking is
merged, and any separately authorized leave correction. No Payroll reopening or
financial reversal is implied by a review approval. Final Settlements therefore
remains In-progress; Lifecycle is still **8/9 menu pages Live**. Banking remains
with its existing owner; Learning & Development remains last.

### 2026-10-21 — Lifecycle completion and company/session recovery (HR116)

Employee Lifecycle now has **9/9 API-backed menu screens marked Live** within the
agreed non-Banking scope. Final Settlements is no longer a prototype or a
review-only correction screen. Banking payment reconciliation, actual collection
of paid recoveries and external obligations without governed Payroll provenance
remain separate dependencies; no payment is invented or confirmed by this work.

The blank company list was reproduced: a valid fresh login returned both
authorized companies, while an expired cookie left cached workspace state visible.
The shared generated API client now notifies the session boundary on protected
401 responses. The workspace returns to sign-in; stale requests cannot clear a
newer successful login, and identity changes remount feature caches. Login errors,
403 permissions and infrastructure failures retain their own behavior. Policy,
case and movement selectors provide readable loading/empty/error states and retry.
All nine normal Lifecycle routes loaded their company lists after rollout.

HR109–116 deliver an immutable supplemental Payroll execution ledger linked to
independently reviewed settlement corrections. Officers review taxable treatment
and a Finance posting date, calculate with the original sealed production tax
rules/declarations, independently approve, and post only balanced account
differences through the actual Finance service. Later finalized employee months
are recalculated from their retained YTD provenance. Posted overlays feed future
ordinary Payroll YTD reads and invalidate later calculated/unreviewed runs that
need recalculation. Payroll runs show original and supplemented totals separately;
the Finance/Payroll dashboard includes posted supplements. Original results,
consumed inputs, salary/loan evidence, journals and published payslips are retained.

Repeated corrections use the last processed amounts as their baseline. Approved
reviews become processed only with their actual posted execution. Version/hash
checks, company locks, current normalized permission checks before replay,
independent reviewers/posters, source-author/calculator exclusions, beneficiary
exclusions and audit history apply throughout. The original approver is correctly
distinguished from a draft editor. Finance-only reversal is blocked because it
would leave Payroll tax carry-forwards unchanged; use a compensating correction.

Encashment corrections retain four-decimal days, exact source rates/factors,
half-up rounding and the approved cap. They check actual available/reserved leave.
Independent Finance posting and signed leave correction entries commit atomically;
rejection or failure changes neither money nor leave. Successor corrections may
restore or consume the reviewed difference without rewriting original consumption.
Country-proof comparison accepts only administrative placement closure backed by
the actual employment exit event; changed placement/jurisdiction evidence remains
blocked. Ended employment is never reactivated by financial correction.

Verification: **134 distinct integration checks across 16 suites plus 125
unit/API checks across 11 suites passed (259 checks)**. The five supplement
integration scenarios were rerun after the author/approver distinction was fixed.
Coverage includes repeated monetary and leave corrections, real offboarding,
retained country applicability, source tampering, revoked-permission replay,
stale rates, protected history, closed Finance rollback, YTD arithmetic and
connected summary totals. Acceptance rates/data are synthetic, not legal rules.
Chrome completed calculation, independent approval, actual Finance posting,
day-based proposal and actual Finance/leave posting. Light/dark checks at
1440/768/390/320 showed no page errors or root/section horizontal overflow and
used the global font. Captures were visually inspected.

Production build, typecheck, focused lint, API generation/parity, catalogue
generation/parity, theme audit and diff checks passed. Shared alerts and the
session banner use semantic theme tokens; affected Finance legacy presentation
was moved to Tailwind/shared controls. No feature CSS was added. Theme audit:
74 feature view files, zero direct font exceptions, five existing colour
candidates (6.76%); 224 app source files, nine colour-candidate files/46 lines.
These figures measure source files, not completed menu percentages.

Both local databases are HR116. Normal rollout changed only HR migrations;
runtime privileges and forced tenant RLS were verified without ad-hoc grants.
The normal web/API remain on 3000/4000. Eleven normal authenticated reads returned
200/no-store and anonymous reads 401, without business writes. All nine company
selectors, expired-session recovery and transient-failure retry passed normally.
The temporary test API is stopped. Banking implementation was untouched;
Learning & Development remains last as previously requested.

Operational limits are explicit: original changed obligations must have real
consumed Payroll provenance, and affected original accruals must be posted before
their supplement. Excluded/unproven external amounts cannot become fabricated
Payroll inputs. Paid/closed negative recoveries wait for Banking provenance and
receivable classification. Current Finance periods/rates/accounts must permit
posting; source changes require rejection/recalculation. Synchronous execution is
bounded to 120 affected finalized employee months and 600 earlier history rows.

## 2026-10-21 — Benefits & Self-service connected phase

The four Benefits & Self-service menu routes now render API-backed workspaces:

- Loans, Benefits & Gratuity reuses the existing governed loan and repayment schedule workflow and the same independently approved company/country benefit rules used by Final Settlements. Standalone rule maintenance opens on Benefit rules; employee calculations remain attached to actual approved exits and retained salary evidence.
- Statutory Deductions reuses the governed legal-employer, work-jurisdiction, declaration, contribution-base, pack publication and activation workflow. No duplicate rates, invented legislation or separate deduction calculation is introduced.
- Employee Self-service uses a new employee-owned API boundary. Active account, effective Security employee binding, explicit current company access and actual employment relationship are checked on each read. Caller-selected employee IDs are rejected, including for administrators. Only immutable, hash-verified published payslips can be opened/downloaded; employer-wide Payroll permissions are not required. Current exact leave balances, overlapping monthly requests, approved loans and published monthly pay use the existing source ledgers. Pagination, empty/error/unbound states and refresh are supported.
- HR & Payroll Report Centre exposes live workforce and Payroll overviews and permission-filtered links to the owning detailed operational workspaces. It does not expose the prototype report catalogue or fake export buttons. The separate Compliance/Secure Export section remains the next delivery.

Delivery bounds: self-service is a personal viewing/download workspace in this phase. Employee-initiated leave submission and personal-data changes still use the existing HR process; the screen states this explicitly. Secure bulk report exports and wider compliance reports are not represented as delivered. Banking integrations remain with the other developer; Learning & Development remains deferred. No Banking or Finance posting files were changed in this phase. No new database migration was required (existing HR116 sources reused).

Validation: 36 integration checks across self-service (7), loans, localization setup and benefits; 12 HTTP/session unit checks; focused lint; full typecheck; generated API/catalogue parity; global theme audit; production build. Chrome verified all four routes, actual published payslip Open/Download and light/dark layouts at 1440, 768, 390 and 320 pixels. No route/root horizontal overflow or JavaScript errors. Shared workforce and Finance company selectors were corrected for narrow widths. Global font tokens are inherited; no feature stylesheet, literal palette or page-specific font was added.

## 2026-10-21 - Employee leave self-service

Employees can now review their own effective shift calendar, policy and exact available balance; select full or half days; save an immutable draft; submit it to the existing reporting-manager/HR queue; and cancel their own draft or pending request. The personal screen opens request detail, displays allowed actions and decision history, refreshes its company/month records after mutations, and explains why approved leave must be cancelled by an independent HR officer.

The four new /api/v1/hr/self_service leave endpoints reuse TimeLeave and AttendanceCompletion instead of adding a parallel request or ledger. Contracts, OpenAPI and generated clients are updated together. Employee IDs, HR approval actions and self-approval overrides are rejected on the personal boundary. Server-side authority checks require the same active user, effective employee binding, current company access and approved employment. Writes check ownership inside the transaction before idempotent replay, lock the current binding/account/access rows, reject impersonated writes, and use existing Attendance serialization, evidence hashes, expected versions, immutable audit and idempotency records. No HR permission is injected into the employee actor.

Only the owned employee appears in personal calendar options. Same-company requests belonging to other employees return 404. Active employment eligibility is explicit in the personal workspace response; historical or impersonated sessions cannot be shown actionable personal controls. Ended/archived reporting-manager account bindings are excluded from routing. Existing manager/HR decisions remain independent, post actual daily leave usage atomically, and use the same employee/company records as Attendance and Payroll. Pending cancellation releases reservations; approved leave does not gain a personal reversal path.

Verified-document policies remain enforced. Where a document is required, the personal form explains the requirement and directs the employee to the existing HR verification workflow. Employees cannot attach arbitrary document IDs or self-verify evidence. Personal-data corrections and governed bulk compliance exports remain next work. Banking and Finance posting files were not modified; Learning & Development remains deferred. Existing HR116 tables, triggers and runtime privileges were sufficient; no applied migration was changed.

Validation: 32 integration checks across personal leave (9), existing Time & Leave (16) and the personal portal (7); 22 HTTP/session unit checks; full typecheck, focused lint, generated API/catalogue parity, theme audit and production build. Browser acceptance used a newly provisioned isolated employee with no HR permissions: actual full-day draft, submission, pending cancellation, exact restoration to 10.0000 days, half-day draft and denied employer-wide read. Light/dark at 1440/768/390/320 had no root/section horizontal overflow, JavaScript errors or font overrides. New UI uses shared Tailwind/shadcn controls and semantic global tokens. Normal-company checks remain read-only.

### Normal environment verification - 2026-10-21

The pending normal API restart is complete. Web remains on port 3000 and the updated API serves port 4000. Read-only Chrome checks against the normal environment verified the personal portal returns 200 with no-store and explicit leave eligibility, unauthorized company calendar access returns 403, anonymous personal leave endpoints return 401, and the screen renders without JavaScript errors. The unbound administrator sees the employee-account linking guidance; no other employee is selected through administrator authority. No normal business records were created or modified. The isolated API used for acceptance testing was stopped after verification.

## Personal-data corrections and governed reporting — 2026-10-21

This checkpoint supersedes earlier notes listing these workflows as future work.

- Employee Self-service gains Personal details: seven allowed name, birth-date and personal-contact fields, current recorded values, reviewed proposals, submission/cancellation, paginated history and visible decision reasons. Work email/login, assignments, employee number, tax identifiers and Banking remain separate governed workflows. No employer-wide permission is injected into the employee session.
- Employee Approvals gains an independent Personal data corrections review tab. HR compares original/proposed values and records supporting verification references and a versioned decision. Approval requires current company access, current normalized role grants, active approved employment and unchanged profile/contact/version evidence. A requester or affected employee cannot approve their own correction. Approval atomically closes/replaces personal contacts, updates the canonical profile and appends its immutable version. Closing an obsolete personal contact also clears its canonical projection through the shared contact trigger. Stale requests must be rejected and resubmitted rather than overwriting concurrent changes.
- Compliance Configuration authors bounded disclosure policies (1–5,000 rows, 1–168 hours and explicit supported reports). A different authorized officer approves/rejects each immutable proposal. Statutory rates and country packs remain in the existing Payroll configuration; this screen adds no invented legal rules.
- Secure Export Centre supports employee-directory and finalized Payroll-result reports. Payroll totals come from current finalized Finance-posted runs and the existing effective settlement-correction projection. Personal email/phone, birth dates, bank details and tax identifiers are excluded. Additional report types are not implied by these three Live menu entries.
- Export creation retains authorization metadata, source hash and row count. A POST download rechecks current company/role/report authority, requester ownership, approved policy, expiry and unchanged source, including idempotent retries. CSV is regenerated in memory and returned without server file storage or report rows/bytes in receipts, audit payloads or idempotency records. Exports are capped at 2 MB and 20 receipts per actor/company/hour; date ranges and pagination are bounded. Formula-like CSV cells are neutralized and quoted. A changed policy/source or expired authorization requires a fresh receipt.
- Report Audit Log lists actual policy decisions, receipt creation and authorized downloads. Denials stay in API/security logs. No artificial audit events or report data are shown. The Report Centre links to these screens subject to current permissions.
- Shared HrCompanyScope centralizes retry/loading/error/empty/company behavior for the touched Benefits and reporting screens. New screens use Tailwind and shared shadcn controls, semantic colors and the global sans font; no feature CSS or local font/palette was added. Existing directory picker retains its 100-company bound; larger tenant directories need a separate pagination enhancement.

API: five new versioned personal_corrections/report_governance endpoints, shared strict contracts, OpenAPI and generated clients. Commands require session/CSRF/trusted origin, current authority before idempotent replay, independent decisions, serialization, expected versions and immutable platform audit. HR117–120 are additive migrations; no applied migration was modified. HR120 backfills only active existing super-administrator policies with the six exact reporting permissions and matching normalized scope/compatibility projections under each tenant context. Tenant-registry FORCE RLS is restored in the same migration transaction before commit; normal API runtime remains non-superuser/non-BYPASSRLS, with all four new tables forced to tenant RLS. Other roles require explicit grants through the existing Security workflow.

Verification: 58 distinct integration checks across governance (26), employee-owned leave (9), Time & Leave (16) and personal portal (7); 41 HTTP/session checks across governance (19), personal leave, portal and session expiry. The finalized Payroll fixture posts through the existing Finance workflow and its actual CSV totals are checked against canonical result records. Contact removal, stale-source decisions, idempotent retries, unauthorized-company replay, expiry, policy replacement, immutable history and CSV injection are covered. Full typecheck, production Next build, generated API/catalogue parity, focused lint for new services/views/tests, theme audit and git diff whitespace checks passed. The existing large source-repository/client files still have unrelated baseline lint findings; newly introduced unused imports were removed.

Isolated Chrome acceptance: a fresh employee without HR permissions submits a real name/phone correction; a separate officer approves it in the HR review screen; the employee sees the applied result. The officer approves a different maker's disclosure policy, creates an actual directory receipt, downloads CSV and sees the access event. Five routes and form/pending/review/export states were checked in light/dark at 1440/768/390/320: no root/section horizontal overflow, font overrides or JavaScript errors. Mobile screenshots were visually reviewed. Artifacts: D:/Xyric Work/ERP_Nexora/tmp/recovered-hr-work/hr-governance-phase/browser-result.json and matching PNGs. Theme audit: 0/78 direct feature-view font exceptions; 5/78 existing direct color-exception files (6.41%), none introduced by this phase. These are source-file percentages, not ERP menu-screen coverage.

Normal rollout: preflight confirmed only intended HR migrations pending; normal and isolated schemas are HR120. API restarted on port 4000; web remains port 3000. Read-only normal Chrome checks verified company-backed correction review and all three reporting sections return 200/no-store, unassigned company returns 403, anonymous endpoints return 401 and four UI routes render without JavaScript errors. No normal employee, policy or export business records were created during acceptance. Temporary isolated API is stopped after checks. Existing Banking and Finance posting diffs remain unchanged at 64/42 and 17/7 lines respectively.

Safe resume: extend the report catalogue only through owning API/domain permissions and retained source evidence. Banking payout/settlement linkage awaits the other developer's module. Learning & Development remains deferred at the user's request. Do not mark remaining prototype screens complete solely because their shell is reachable.

## Learning & Development delivery — 2026-10-22

The user's current instruction authorizes Learning & Development; its earlier deferral is superseded for this phase. All four Learning routes are now Live after schema/API/workflow/browser/build verification. The existing Payroll limits and separately owned Banking work remain outside this change.

- Training Programmes provides versioned drafts and independent publication, immutable published rules, category, delivery mode, provider, required training minutes, estimated participant cost/currency, learning objectives, mandatory status, minimum attendance, optional assessment pass mark, certificate validity and active prerequisite programmes. Open requests/sessions block archival. Estimates support HR review and create no Accounting, Payroll or Banking posting.
- Training Requests supports personal requests and authorized HR requests, draft editing, submission to the current effective reporting-manager account, separate manager and HR decisions, rejection/cancellation, expected versions and retained decision history. A requester/affected employee cannot approve their own request, and the manager cannot also provide HR approval. Optional approved Performance goal/outcome references must match the company/employee and require current Performance read authority; Learning-only readers are not given the Performance catalogue.
- Training Sessions schedules ordered absolute-time lessons and capacity, checks the required programme duration, accepts matching approved requests, enforces current approved employment/prerequisites, rejects duplicate seats and employee schedule overlaps, and retains withdrawals. Future lessons do not offer attendance or completion actions; enrolled requests are removed from the available-seat selector. Attendance records actual minutes, explicit zero-minute absences, optional assessment score and verified evidence references. Over-crediting minutes and future attendance are rejected. Sessions close only after lessons finish and participants are completed or withdrawn.
- Completion & Certificates freezes source/evidence snapshots and derives attendance percentage and pass/fail from published programme rules. A separate certifier must differ from the proposal author, actual assessor and affected employee. Finalization atomically completes participation, fulfils its approved request and issues a certificate only on a pass; failed learning stays in history. A submitted proposal can be independently returned as voided before correction, retaining the old evidence. Revocation blocks downloads and restores mandatory gaps; fulfilled requests permit renewal/retake requests without rewriting prior learning. Expiry and prerequisite checks use retained validity windows. Certificate completion/expiry dates are UTC and are verified independently of PostgreSQL session timezone.
- Employee Self-service gains My learning with owned programme/request/session/completion views, request submission and authorized internal certificate downloads, without adding HR-wide permissions. The nested tab selection remains controlled during mutations so a save cannot leave an empty personal panel. Shared busy state protects company/month/tab changes during writes. The personal API rejects unrelated employee selectors and employer-wide reads.

Backend: versioned /api/v1/hr/learning reads/actions and authorized certificate reads, shared strict contracts, generated client and OpenAPI, one independent API service and forced-tenant-RLS records/events. Seven normalized Learning permissions are seeded only to active existing super-administrator policies; ordinary operators need explicit Security grants. Company access and normalized role/ownership authority are rechecked before idempotent replay. Manager retries remain valid after state advancement only while the current routed manager retains authority. Certification retries consult immutable assessor evidence, avoiding duplicate decisions/certificates after participation completes. Expected versions, company serialization, CSRF/origin/session checks, immutable platform audit and one event per record version cover writes. HR121–123 are additive migrations; applied migrations were not edited.

The persistence guard retains published terms and identities, restricts legal transitions and independent decisions, and requires exact immutable change evidence. Deferred completion constraints reconcile the participant, fulfilled request, finished lesson schedule, actual attendance, assessment, pass/fail, certificate expiry and independent assessor. UTC completion dates have a dedicated Pacific/Niue database-session regression. Failed, revoked, expired and pending completion states cannot be downloaded as valid certificates.

UI uses shared Tailwind/shadcn controls, company picker, semantic theme tokens and the global sans font. No feature stylesheet or local palette was introduced. The standalone internal certificate renderer escapes record HTML, sanitizes and uses the actual global font, and identifies its retained record rather than claiming external accreditation or exposing a public verification URL. Downloaded copies state that current validity must be checked in ERP. Native date/time inputs display local entry times; lessons are stored as absolute instants. The existing 100-company picker bound remains an earlier shared-directory limitation, not a new Learning pagination guarantee.

Validation: 81 distinct automated checks — 50 integration (Learning 17, personal portal 7, existing corrections/reporting governance 26) and 31 HTTP/session/document checks (Learning API 17, certificate HTML security 2, existing personal portal/session 12). Learning coverage includes personal ownership, real manager/HR routing, published-rule immutability, capacity and future-attendance protection, derived pass/fail, return-for-correction, revocation/renewal, prerequisite/Performance guards, current-access idempotency, immutable history, forged/impersonated actors, UTC timezone behavior and manager/certifier retry safety. Full typecheck, focused ESLint, production Next build, generated API/catalogue parity, theme write/check and git diff whitespace checks passed. Existing unrelated lint findings in large legacy source/client files were not represented as a clean full-repository lint run.

Isolated Chrome acceptance used distinct employee, reporting-manager, evidence-recorder and certifier accounts: real programme creation and independent publication, finished-lesson attendance/assessment entry, completion proposal, independent certificate issue/HTML download, a subsequent personal request, manager then HR approval, future session creation/scheduling and actual enrolment. The personal employer-wide read is denied. Four HR routes plus the personal portal, editor/review/register states were checked in light/dark at 1440/768/390/320: no root/section horizontal overflow, font overrides or JavaScript errors. Narrow screenshots were visually inspected. Artifacts: D:/Xyric Work/ERP_Nexora/tmp/recovered-hr-work/learning-phase/browser-result.json and matching PNGs. Theme audit: 0/79 direct feature-view font exceptions and 5/79 pre-existing direct color-exception files (6.33%); these measure source files, not all ERP routes.

Normal rollout: preflight allowed only HR121–123; normal/isolated schemas are HR123, tenant-registry FORCE RLS is restored, and the non-superuser/non-BYPASSRLS runtime has required privileges on both new forced-RLS tables. The compiled API is restarted on 4000 and web remains 3000. Read-only normal acceptance checks all four Learning API sections for 200/no-store and all four routes for real company-backed loading; unassigned company is denied and anonymous Learning/certificate reads require login. No normal training business records were seeded. The temporary isolated API is stopped after verification.

Remaining HR scope: Payroll Runs and Payroll Review & Approval retain In-progress labels and their documented production statutory/FX/dimension/correction limits. Payment Batch remains Read-only pending the separately owned Banking integration. Learning has no remaining prototype menu entries. Further Payroll/Banking acceptance and additional report types must be assessed against their owning domain rather than inferred from these menu counts. Existing Banking/Finance posting diffs are preserved (64/42 and 17/7 lines respectively at final review).

## 2026-10-22 — Payroll return and comparison UI

Payroll Runs and Payroll Review & Approval now share HrPayrollRunComparison: exact retained-run totals and differences, amount/evidence-only categories, revision/filter selection, bounded paging and immutable fingerprint drilldown. Returned-period guidance explains required input approval/recalculation; actor-specific submission/review buttons follow the existing server decision evaluator. Earlier/current/net-change values use separate responsive rows, and approved originals no longer show a preliminary hint. Shared controls, semantic tokens and global sans typography are used throughout; no stylesheet was added or removed.

Verification: 117 distinct focused integration/API/calculation checks, full typecheck, focused ESLint, generated API/catalogue parity, production build, theme write/check and git diff --check. Chrome executes the complete production-executor correction/recalculation/comparison/approval flow with independent actors; light/dark at 1440/768/390/320 have no root/workspace overflow or JavaScript errors and inherit the global font. The normal instance is checked read-only for real company loading and both Payroll routes. Screenshots/artifacts are under D:/Xyric Work/ERP_Nexora/tmp/recovered-hr-work/payroll-review-phase. Source audit remains 0/79 direct view font exceptions and 5/79 existing color-exception views (6.33%); the new shared comparison makes 232 application source files.

Safe resume: the two Payroll screens remain In progress for advanced statutory/context segmentation, required dimension/FX allocations and general posted-Payroll corrections. Payment Batch remains Read-only under separate Banking ownership; Learning remains delivered. Review the latest HR delivery checkpoint before continuing. Preserve the Banking/Finance posting edits and global token/font rules.

## 2026-10-22 — Dated statutory evidence and rule-authoring guidance

Payroll Runs and Review & Approval now expose each retained statutory context period and its source fingerprints inside the employee evidence card. Publisher guidance in Pay Components explains the optional reviewed monthly allocation basis, before-rounding behavior and full/partial vector inputs; source rates and policies remain independently governed. Existing settlement corrections now replay all frozen context groups and YTD evidence without rewriting original results. Both views retain existing company selectors, action handlers, approval rules, error/empty states and protected financial workflows. No stylesheet, fixed palette or font override is introduced.

Verification: 80 integration and 137 focused unit/API/calculation checks (223 distinct), full typecheck, focused lint, generated API/catalogue parity, production build, theme write/check and diff whitespace checks. Chrome verifies actual two-version publication/execution, dated evidence, correction/recalculation/comparison and final independent approval, plus publisher guidance, in both themes at 1440/768/390/320. Root/workspace/dialog overflow and inherited global fonts are checked; screenshots are inspected. Artifacts: D:/Xyric Work/ERP_Nexora/tmp/recovered-hr-work/statutory-context-phase. Source audit remains 0/79 view font exceptions, 5/79 existing direct color-exception views (6.33%) and 232 application source files. These figures do not measure all ERP route completeness.

Safe resume: normal/isolated schemas HR127. Continue governed dimension mapping, scoped jurisdiction overrides and Payroll correction/FX work within the owning domains. Banking remains separately owned; preserve its existing edits and Payment Batch Read-only state. The two Payroll menus remain In progress. Check the latest HR delivery checkpoint before extending calculation or posting semantics.

## Payroll Journal cost-centre preparation and review

HR128 adds required whole-account cost-centre selectors, literal company catalogue search, preserved selected labels, a cost-centre column on reviewed lines and explicit allocation-scope guidance. No feature stylesheet, palette or font override was added. The existing shared form, table, button, input and semantic token controls remain the presentation authority. Existing company/month/posting-date selection, immutable evidence/history and independently authorized actions are preserved.

Chrome verified preparation, independent review and posted journal at 1440/768/390/320 px in light/dark, including required selection, filtered empty catalogue, preserved labels, focus, disabled controls and errors; root/workspace widths and global font match with no page errors. Screenshots under `tmp/recovered-hr-work/payroll-dimensions-phase/cost-centre-{preparation,independent-review,posted}-{light,dark}.png` were inspected. API4000/web3000 passed normal read-only smoke with populated company selectors. The production build and 165 automated checks passed. Theme source audit remains 79 feature view files, 0 direct font exceptions and 5 existing colour-exception views (6.33%); 232 application source files include 9 colour-candidate files/46 lines. These source-file counts are not screen-completion percentages.

Safe resume: keep the whole-account allocation boundary visible. Do not infer employee-level splits, other Finance dimension values, country rules or Banking ownership. Preserve normal/isolated HR128 evidence and global controls during further Payroll work. Existing Banking/Finance diffs remain 64/42 and 17/7 lines respectively.

## Payroll Runs and Review live-status completion

Payroll Runs and Payroll Review & Approval are now Live for the supported API-backed production scope after their calculation, return/recalculation, comparison, independent approval, retained statutory/jurisdiction evidence and Finance-journal handoff paths passed focused unit, integration, type, build, catalogue and theme checks. The routes retain responsive Tailwind/shadcn presentation, semantic tokens, global typography, permission/error/empty states and immutable audit behavior; no feature stylesheet or mock fallback was added.

This menu completion is not an assertion of universal Payroll coverage. Unsupported employee/proportional dimensions, non-parity loan FX, general post-posting corrections, cross-country execution and additional legal allocation laws remain explicit fail-closed domain boundaries. Payment Batch remains Read-only under Banking ownership. Safe resume is the owning backend contract for one of those bounded capabilities, not further presentation work on the two completed screens.

## Employee Payroll jurisdiction setup, revocation and retained evidence

Added two governed sections inside the existing Pay Components setup surface, with bounded company employee/placement/category/reference lookups, clear category/ancestor scope guidance, exact copied revocation dates and independent-review messaging. Approved request history and current revoked fact state are displayed separately. The legal basis uses shared Textarea with native length validation. Payroll results display frozen category/jurisdiction/date/approval references, while changed setup removes stale submission until recalculation. No page stylesheet, fixed palette or custom font was introduced.

Chrome verified actual authoring, independent approval, calculation, revocation, explicit revoked status, stale submission block and recalculation/approval. Dialogs and evidence passed light/dark 1440/768/390/320 widths with no root/workspace/dialog overflow or page errors and with the global sans font. Screenshots under `tmp/recovered-hr-work/payroll-jurisdiction-phase/jurisdiction-{authoring,calculated,revocation,revoked-record}-{light,dark}.png` were inspected. Production build, full typecheck, focused lint, API/catalogue parity and 246 distinct automated checks passed. Normal API/web read-only smoke covers both sections and populated company selectors. Theme audit remains 79 feature view files, 0 direct font exceptions and 5 existing colour-exception views (6.33%); 232 application source files contain 9 colour-candidate files/46 lines. These counts are not percentages of menu screens.

Safe resume: preserve the same-country category boundary, exact published allocation policy, immutable historical approval/fact distinction and HR129–130 evidence/submission guards. Do not infer cross-country rules or employee-level accounting splits. Payroll retains its remaining delivery labels and Banking remains separately owned. Banking/Finance source diffs were preserved at 64/42 and 17/7 lines respectively.

- `/#/banking/bank-receipts` uses a bounded, company-scoped PostgreSQL-backed
  directory with Bank Account, lifecycle, date, search, sort and cursor state;
- `/#/banking/add-bank-receipt` persists reload-safe multi-line drafts, payer
  snapshots and submission through the typed Banking client; and
- `/#/banking/transaction-detail/{bank-receipt-id}` performs independent
  approval, explicit Finance posting and linked compensating reversal.

Chromium acceptance passed for the distinct maker/checker/poster workflow, the
governed `shoaib` self-approval exception, restricted-session denial and 390px
usability. PostgreSQL evidence confirmed balanced journals, immutable original
posting evidence, zero net Bank control movement after reversal and a linked
approval-override event. Export, print, attachments and customer/invoice
allocation remain explicitly unavailable because governed endpoints do not yet
exist for those capabilities.

Bank Nominal / master-data integration batch (2026-10-20):

- Added `app/features/finance/views/finance-nominals.tsx` and its typed API
  adapter. Banking Add Bank Account and Finance Add Nominal use one Tailwind /
  shared shadcn form. Name, generated nominal code, description and Currency
  Master replace mandatory external bank/branch/account-number inputs.
- Added live nominal directory/detail/history and governed decision dialogs;
  Bank Account detail routes resolve nominal-only accounts to that workspace.
  Legacy detailed account behavior remains available, with a separate legacy
  approval queue. Payments/Receipts/Account Balances tolerate absent external
  banking identifiers. No stylesheets were retired and no HR views changed.
- Backend/database tests cover canonical identity, approval, selector eligibility,
  audit history, company-scope permissions and balanced Payment/Receipt posting.
  Production build, type checks and phase-owned lint passed during the batch.
  Browser acceptance is pending: credentials were unavailable. The new browser
  test is `tests/e2e/bank-nominals.spec.ts`; do not report it as passed.
- Resume from the latest checkpoint in
  `docs/superpowers/plans/2026-10-20-bank-nominal-master-data-implementation-plan.md`.
  Complete its reconciliation account selector and isolated acceptance gates
  before declaring this slice finished. The full Bank module is NOT complete.

Other Banking pages, including transfers, statement import, reconciliation,
charges/interest, cheques/deposits and Treasury, remain explicitly prototype
surfaces. The next candidate production Banking slice is Bank Transfers and
requires a separate approved design and implementation plan.

Bank approval and action-feedback follow-up (2026-10-20, user-confirmed):

- Active Bank nominal/account, Payment and Receipt mutations now use a shared
  feedback context connected to the existing shell notification stack. Success
  messages appear only after API confirmation and survive navigation. No CSS
  was removed or added; no HR view changed.
- Approval does not request a reason, including super-admin approval. Rejection
  inputs appear only when rejecting and remain server-validated. Automatic
  approval evidence is explicit and audited; reversal safeguards are unchanged.
- Nominal “Approve & Close” closes its confirmation dialog on success. Chromium
  verified persisted creation/update/submission/approval/deactivation/rejection
  notifications, a reason-free approval, reload persistence and no success on an
  injected failed update. Payment/Receipt component tests cover their reason and
  success/error behavior; database tests cover their actual persisted lifecycles.
- Focused verification: 58 unit/API/component tests, 29 integration tests,
  26 security tests and one Chromium workflow passed. Production build,
  typecheck, generated API consistency, Bank-owned lint and whitespace passed.
  This does not close the wider Bank module or all BN acceptance gates.

Bank Payment/Receipt entry workspace (2026-10-20, user-approved):

- Updated both API-connected entry forms to the reference seven-column grid:
  Date, Ref. No., Mode, Nominal Account, Details, Amount and Remove. Company
  and posting date remain visible; Bank is above the grid. Receipt payer and
  required dimensions are preserved. Document references, optional value date
  and accounting preview are expandable. No stylesheets retired; no HR changes.
- Shared Bank-only split completion actions retain draft/submission and add
  authorized super-admin Approve & Close using existing versioned APIs. Server
  eligibility is checked after submission, retry keys survive failed decisions,
  partial progress is retained, and no posting API is called.
- WHT deduction is deferred to Supplier Payments; future WHT Remittance settles
  withheld liabilities. No placeholder WHT menu, tax rates or schema added.
  Approver routing, delegated self-approval and Project/City master selectors
  remain later phases rather than silently changing current approval policy.
- Verification: 56 focused Bank unit/component tests, four persisted lifecycle
  tests on the isolated test database, two read-only Chromium workflows,
  typecheck, focused lint, whitespace and production build passed. Browser
  checks used live directories but blocked all Bank financial writes.
- Resume: configure eligible offset nominals and fiscal periods for the chosen
  local test company before full browser save/approve/post acceptance. The
  default browser company currently reports no eligible offset nominals.
  See docs/superpowers/specs/2026-10-20-bank-entry-workspace-design.md.
  Do not mark the whole Bank module complete from this screen update.

Shared Finance nominal master (2026-10-20, approved implementation):

- Chart of Accounts overview now uses the same PostgreSQL-backed directory as
  Nominals instead of finance-profile fixture rows. The shared form supports
  ordinary asset/liability/equity/revenue/expense nominal creation; Banking's
  Add Bank Account remains restricted to Cash & Bank. No new stylesheet,
  presentation framework or HR change was introduced.
- Payment and Receipt forms search the scoped API by nominal name/code beyond
  the first 100 results and preserve selected identities. Required dimensions,
  receipt payer identity, approval controls and explicit posting are preserved.
- Finance migrations 11/12, scoped lifecycle/audit/idempotency and database
  guards are in place. Existing Bank behavior remains covered by regressions.
- Verified: 107 unit/component tests, 36 isolated integration tests, 19 database
  security tests, one real Chromium ordinary-nominal-to-Payment-draft workflow,
  API generation consistency, typecheck, focused lint, whitespace and web build.
  Source application health is ready. No journal or posting period was created.
- Resume: see docs/superpowers/plans/2026-10-20-shared-nominal-master-implementation-plan.md.
  Business catalog import needs review of docs/architecture/nominal-catalog-import-review.md;
  synthetic UAT section setup is not a production Chart of Accounts adoption.
  Other Finance reports and wider Bank prototype pages remain outside this batch.

Business Chart of Accounts reference follow-up (2026-10-20):

- The user's supplied four screenshots supersede the old 23-row prototype
  proposal. Recorded the 14-category mapping and 78-section transcription in
  docs/architecture/nominal-catalog-import-review.md for source validation.
- No screenshot-derived business records were inserted. Nominal pages are
  downscaled and contain overlapping codes (711314 and 711306); obtain exports
  or original-resolution files before certifying the complete import manifest.
- Confirm destination company/currencies and resolve the existing single
  Cash & Bank policy before importing section 2309. Preserve account IDs,
  historical events and control-account posting restrictions.
- Payment layout and persisted approver/project/location routing requests
  remain pending; this documentation checkpoint does not complete them.

Central Chart of Accounts approach (2026-10-20, user approved):

- Use a tenant-owned central definition template with separate company account
  identities; do not share company balances, transactions or Bank facilities.
- Written design: docs/superpowers/specs/2026-10-20-central-chart-template-design.md.
  Written specification is now user-confirmed. CT-01 stores the workbook's
  14 categories, 78 sections and 234 distinct nominals centrally without picking
  a destination company or inventing currencies. CT-02 adds Master Data browsing;
  CT-03/04 handle explicit company adoption and existing financial governance.
- CT-01 is implemented: Finance migration 13, immutable tenant-owned catalog,
  explicit template permissions, bounded generated import/read/publish APIs and
  authenticated source import. Published metadata is 14/78/234 with 237 source
  references; replay adds no duplicates. No company adoption has run.
- Verified 44 isolated integration tests, 13 unit/API tests, 19 database-security
  regressions, API consistency, typecheck, focused lint, web build and whitespace.
  Fresh API sessions and new database connections verified persistence; no
  application/DB reboot was performed. HR and Bank readiness are healthy.
- CT-02 complete: Central Master Data navigation, live template tabs, server
  search/category/section filters, pagination, source/detail evidence, drill-down,
  permission/loading/empty/error states and responsive layout. Section Management
  opens central Sections; company accounts stay separate and cross-linked.
- CT-02 verified: 21 unit/API/component tests, eight isolated integration tests,
  one read-only Chromium workflow, final desktop/mobile visual review, API
  consistency, typecheck, owned lint, whitespace and web build. No new migration,
  company adoption or financial writes in this UI phase.
- Legacy catalogue generation/check remains blocked by pre-existing imports of
  missing app/hr-core-data.ts and old root paths. No fake parity output or HR
  rewrite; actual new navigation was verified in Chromium.
- CT-03 preview implemented and browser-verified through normal API/PostgreSQL.
  Accessible company/currency selectors, proposed counts, paginated identity checks,
  stable snapshot hash and explicit conflicts; no apply/write action. Nine isolated
  template integration tests passed. Existing R06 UAT is user-confirmed for testing;
  NO new business company. Current preview proposes 227 ordinary drafts and seven
  Bank references, blocked on existing UAT-BN-CB versus template section 2309.
- Next: obtain explicit preserve-existing-Bank mapping decision, implement atomic
  company mapping/governed drafts, then CT-04 classification and activation. Do not
  replace Bank policy/reparent accounts or present references as approved offsets.

Latest Excel-alignment checkpoint (supersedes the pending Bank decision above):

- User approved the Excel business section code and written migration design.
  Finance 14 evidence and privileged local operation are applied. Existing section
  is now 2309 / Cash and Bank with its ID unchanged; all Bank leaves/history stay
  intact. New allocations use 2309xx, reserving 01–07 for workbook identities.
- Fresh API preview: zero conflicts, two header matches, 227 proposed ordinary
  drafts, seven Bank references. No company/accounts or financial transactions
  created by this correction. Source HR/Bank readiness remains healthy.
- Seven integration files passed (51 tests) plus 19 security regressions.
  Exact commands/evidence and next steps are in the central chart delivery plan.
- Next: atomic company adoption/mappings and governed drafts, then classification/
  activation. Do not represent pending drafts or references as approved offsets.

Company Chart adoption/review checkpoint (2026-10-20):

- CT-03 delivered and applied: existing R06 UAT has all 326 source mappings,
  227 persisted ordinary drafts, and seven explicit Bank references. No new
  company, guessed Bank currency, transaction or automatic approval.
- Existing setup preview now supports confirmed company draft adoption with real
  saved/already-adopted/error/retry states. Nominal detail has explicit posting
  review and confirmed notifications; normal Finance submission/approval follows.
  Unreviewed/module-controlled records are blocked from manual activation.
- Finance company pages now display truthful Live Finance API context, not mock
  company/role/state controls. Other module shell behavior was preserved. Existing
  Input labels received explicit IDs for accessibility; no new CSS/dependency.
- Central checklist records Finance 15–17, backup, exact test commands and failures
  corrected without suppressions. Actual business classification/approval and
  seven Bank definitions' setup remain operator acceptance, not automatic import.

- Finance 18 completes the Bank-reference setup UI/API integration: select an
  approved Excel Bank definition in the existing form, preserve source code/name,
  explicitly select currency, then use normal Bank draft/approval. Configured
  definitions are disabled and bindings are immutable/audited. Custom numbering
  remains separate. No actual Bank references were created automatically.
- Live-account context labels also cover Bank Accounts, Setup, Detail and
  Approvals only; unrelated Bank prototype screens and HR were not relabelled.
- Final focused verification: 58 integration, 27 unit/API/component and 19 security
  tests; two Chromium workflows; typecheck, owned lint, API check, build and
  whitespace. Actual posting classifications/currencies/approvals remain operator
  decisions, not absent persistence or missing setup controls.

## 2026-10-21 — CoA directory isolation and Bank entry fields

- Preserved the existing database-connected central template/company adoption.
  Fixed stale company/filter/pagination responses in the CoA directory, immediate
  row/cursor clearing on selection change, and directory reset on tenant/user/
  permission changes. Added six focused directory regressions.
- Both Bank forms now expose value date with posting controls and plain optional
  document-reference inputs in Details. Free-text descriptions, API payloads,
  receipt payer, accounting dimensions, approval auditing and explicit posting
  are unchanged. No stylesheet/dependency/migration or business activation added.
- Read-only Chromium verified the persisted central catalog and both Bank forms
  with desktop/narrow layouts, real API directories and financial writes blocked.
- Selectable approvers, authorized delegated self-approval, persisted project/city
  masters and authenticated active-company context remain the next backend-led
  slice, not completed by these presentation refinements. HR statutory work
  locations must not be repurposed without a reviewed ownership decision.
- Exact test/check results and the next safe boundary are recorded in the central
  chart implementation plan's 2026-10-21 continuation checkpoint.

## 2026-10-21 — approved Bank-context shared master backend

- Written Bank-context specification approved; WC-01a database/contracts/repository
  and WC-01b API/OpenAPI/generated-client portions delivered. Separate shared
  Project/Location records preserve HR statutory master ownership. Local UAT has
  additive master_data migrations 1–2, with backup and unchanged financial counts.
- This is backend delivery only: existing Bank entry UI is preserved. Shared
  management navigation/screens, typed Bank selectors and selected/delegated
  approver UI/persistence remain unfinished. No placeholder actions were exposed.
- Next agent should follow
  `docs/superpowers/plans/2026-10-21-bank-workflow-context-implementation-plan.md`:
  finish WC-01b management UI and browser acceptance, then WC-02 and WC-03. User
  already approved the written design; do not restart the approval loop.

## 2026-10-21 — shared master management and Bank workflow context

- Supersedes the backend-only checkpoint above: existing Finance navigation now
  exposes Reporting Master Data Projects and Locations / Cities. Shared Tailwind/
  shadcn workspace implements real company-scoped list/search/pagination, create,
  persisted detail, edit and status with explicit permissions, retry/version/dirty
  handling and loading/empty/error/denied/success states. No mock fallback/CSS added.
- Payment/Receipt entry grids now use real searchable Project/Location/Approver
  selectors and persist typed IDs through the generated API. Single-company users
  see an authenticated caption; multi-company selection remains authorized/explicit.
  Existing nominal/date/description/partial-save/idempotency behavior is preserved.
- Detail views show names/assigned checker, restrict decision affordances and keep
  dense tables locally scrollable at narrow widths. Approval still does not post.
  Shared masters do not replace HR statutory locations or affect HR workflows.
- Executed verification: full unit 411, selected integration 46, full security 41,
  HR approval integration 3, contract 12; four real API/PostgreSQL Chromium flows,
  mobile layout assertion/inspection, typecheck, scoped lint, generated API check,
  production build and whitespace. Latest caption-focused unit rerun passed 32.
- WC-03 remains partial: ordinary delegated self-approval/Identity management and
  audited submitted-record reassignment are not implemented. Safe resume, exact
  commands, schema/backup evidence, permission setup and acceptance limitations:
  `docs/superpowers/plans/2026-10-21-bank-workflow-context-implementation-plan.md`.
- Final compatibility guard is additive Finance 21: old free-text dimensions do
  not block compensating reversal. Two new isolated trigger probes and the final
  four-file/19-test Bank/migration regression passed. Broad shell lint still has
  11 inherited prototype label-association errors; feature-owned scoped lint
  passed, not a claim that whole-repository lint is clean.

## 2026-10-21 — WC-03 governance completed (supersedes partial checkpoint)

- Identity & Access Roles & Permissions now includes Bank Self-approval: real
  company/kind-scoped grant issue/revoke, searchable eligible users, versioned
  history and explicit global-administrator plus read/manage permission checks.
- Bank Payment/Receipt entries support explicitly delegated self approvers;
  detail screens include audited administrator reassignment and assignment history.
  Normal independent approval/global override and separate Finance posting remain.
  Grant revocation blocks future self decisions, not immutable past approvals.
- Explicit Project/Location read/manage authorization is enforced by UI/API and
  serialized against Identity revocation. Tailwind/shared primitives reused; no
  new CSS or dependencies, no source business grants/data activation.
- Observed checks: 420 unit, 68 selected integration, 41 security, 12 contract,
  six real Chromium/API/PostgreSQL workflows, 390px Bank detail checks, typecheck,
  API consistency, feature-owned lint, production build and whitespace all passed.
  Whole-repository lint was run and remains blocked by 112 inherited errors /
  one warning across unrelated legacy surfaces; no suppression or broad refactor.
- Additive source schema: Finance 23 / Security 16; source readiness healthy,
  financial/master counts unchanged, new governance tables empty. Operator manual
  UAT and intentional source permission/grant assignment remain. Full evidence,
  isolated harness, migration/backup details and safe resume are recorded in
  `docs/superpowers/plans/2026-10-21-bank-workflow-context-implementation-plan.md`.

## 2026-10-21 — Bank nominal selector diagnostics and recovery

- Payment/Receipt nominal selectors already used the real company Chart of
  Accounts API/query. Source R06-UAT has zero eligible offsets: imported nominals
  remain governed drafts, other ordinary accounts inactive, active leaves protected.
  No account was bulk activated and no eligibility/permission rule was bypassed.
- Both entry views now reuse a shared Tailwind/shadcn availability alert with
  server-derived company counts, review navigation, refresh, separate search-miss
  messaging, failure retry and selected-option preservation on search failure.
  No CSS retired/added; existing draft lifecycle, dirty guard, audit and posting
  controls intentionally preserved.
- Shared Bank directory projection reuses existing account records and adds
  optional metadata; contracts/OpenAPI/client regenerated. Tests cover the real
  catalog review/independent approval → both selectors → saved/reopened exact IDs.
- Actual unit/integration/security/contract results: **427 / 69 / 41 / 12 passed**;
  new real-browser catalog scenario, typecheck, API consistency, production build,
  feature-owned lint and whitespace passed. See workflow handoff for final browser
  regression results, isolated setup and inherited lint limitations.
- Operator review/approval of intended source nominals remains necessary; a
  successful import is not financial activation. Full investigation and next
  action are in the existing Bank workflow context implementation handoff.

## 2026-10-22 — Bank Receipts full-flow parity checkpoint

- Reviewed the current Bank Receipts directory, add/edit workspace, persisted
  detail, shell routing, generated-client boundary and lifecycle tests directly
  against the accepted Bank Payments implementation. The current working tree
  already contains the required functional parity: company/account/state/date
  filtering, search/sort/pagination, multi-line drafts, payer snapshots,
  workflow context, validation, save/reload, submission, governed decisions,
  explicit Finance posting, compensating reversal and responsive states.
- Preserved Receipt-specific accounting direction: Bank control is debited and
  nominal allocations are credited. The approved entry refinement replaces the
  separate Received from and optional narration controls with one required Details
  textarea. Its value is written to both existing `payer_name` and `narration`
  fields so persisted/API compatibility and payer snapshots remain intact; older
  drafts reopen from narration with payer name as the fallback. No permission,
  API contract, migration, posting rule, source business data, dependency or
  feature stylesheet changed in this parity review.
- Formatted the Receipt directory and its list regression test to repository
  standards. Focused Receipt UI rerun passed 32/32; the Payment/Receipt comparison
  baseline passed 54/54; targeted persisted Payment/Receipt integration passed
  20/20. After the single-Details refinement, the focused Receipt UI rerun again
  passed 32/32. Scoped ESLint/Prettier, TypeScript checking and the production
  Next.js build passed. Lifecycle Playwright was not run because no explicitly
  isolated synthetic harness was started; the suite performs financial mutations
  and must not be pointed at the shared/source API.
- Safe next surface: Bank Transfer. Reuse Bank Payments' accepted visual and
  interaction structure, but first inspect the existing transfer contracts,
  persistence and posting semantics. Do not infer that Receipt completion makes
  a prototype transfer action financially live.

## 2026-10-22 — production Bank Transfer and Currency Master

- Bank Transfer now uses versioned contracts and the independent API service from
  repository through live directory, screenshot-aligned multi-line entry and
  persisted detail. It supports same-company Bank Account movements, governed
  effective-dated cross-currency rates, explicit approval, separate posting,
  compensating reversal, idempotency, audit evidence and optimistic concurrency.
- The Transfer grid keeps exactly one Details control per line and displays the
  linked source Bank control nominal. Narrow layouts scroll locally rather than
  compressing the accounting fields. The former fixture Transfer list/form/detail
  fallbacks are no longer routed for this surface.
- Finance navigation now exposes Currencies & Transfer FX. The immutable global
  catalog contains 20 major currencies; tenant adoption remains explicit. The
  live screen manages currency status, effective-dated rates and company FX gain,
  loss, rounding and bank-charge nominal policy through the API. No source tenant
  is auto-enrolled and no role receives the new permissions automatically.
- Additive schema heads are Platform 10, Security 17 and Finance 26. Payment,
  Receipt and Finance posting rate lookup now ignores inactive or superseded rate
  revisions. No feature CSS or dependency was added.
- Transfer entry now includes the same governed Project, Location / City and
  assigned Approver controls used by Bank Payments and Receipts. Persisted detail
  exposes assignment evidence and supports versioned approver reassignment with
  the immutable timeline retained. The directory uses bounded cursor pagination.
- Currency Master now exposes immutable rate correction: the operator supplies a
  replacement quote and reason, the previous active revision becomes superseded,
  and status changes require an explicit reason. Transfer/FX policy continues to
  select only live, posting-capable Chart of Accounts nominals.
- Fresh disposable PostgreSQL tests now execute the complete Transfer lifecycle
  (create, submit, independent approve, explicit post and compensating reversal)
  and the Currency lifecycle (catalog adoption, rate creation/correction and FX
  policy creation). Separate database-security suites assert forced RLS,
  immutable evidence triggers, lifecycle guards and the explicit permission
  catalog. The Transfer test exposed and fixed persisted numeric scale
  normalization before journal posting.
- Browser acceptance for the 390px directory and screenshot-aligned entry is now
  encoded in `tests/e2e/bank-transfers.spec.ts`; execution remains environment-
  gated by the existing synthetic Banking credentials.
- Repository completion evidence for this follow-up: full unit 480/480,
  contracts 12/12, fresh migrations plus Transfer/Currency disposable-database
  lifecycles 15/15, and database-enabled security 46/46 after excluding the
  fiscal-calendar suite that explicitly requires its own named isolated fixture.
  Generated API consistency, full TypeScript checking, scoped lint, the
  production Next.js build and whitespace validation also passed. The Transfer
  Playwright scenario compiles and enumerates successfully; its live execution is
  credential-gated.
- Deployment-only work remains intentionally external: apply migrations to the
  selected target, assign permissions to approved roles, deliberately adopt each
  tenant currency, configure company nominals/policy and run the credential-gated
  browser acceptance against that isolated environment. No shared or live tenant
  was mutated by this batch.

## 2026-10-23 — BR-08 live Bank Statement Import

- Replaced the routed Import Statement prototype with a responsive Tailwind and
  shadcn screen backed exclusively by the versioned Banking API. The screen now
  loads permitted companies, Bank Accounts, saved mapping profiles and server
  limits; uploads bounded CSV/XLSX files; downloads sample templates; restores a
  persisted import after refresh; and previews up to 1,000 server-parsed rows.
- Native-bank mapping supports CSV/Excel format options, header/date/amount
  conventions, all supported column bindings and optional profile persistence.
  Per-row inclusion, exclusion reasons, duplicate disposition, validation issues
  and aggregate counts remain server authoritative and version guarded.
- Validation and finalization use CSRF-protected, idempotent API mutations.
  Finalization is permission gated, disabled during read-only impersonation and
  explicitly stages included rows for reconciliation without posting the ledger.
  The statement import ID and Bank Account ID are retained in the reconciliation
  route so the live BR-10 workspace can consume the exact finalized source.
- Preserved the existing shell, fixture reconciliation register and unrelated
  Banking views. No stylesheet, dependency, database migration, deployment or
  production data change was introduced.
- Verification: focused UI/routing/client/contract/parser/mapping/service tests
  passed 44/44; full TypeScript checking, targeted ESLint and Prettier, production
  Next.js build and `git diff --check` passed.
- Safe resume point: BR-09. Replace the fixture statement history/register with
  the bounded live import directory and persisted detail while retaining the new
  BR-08 import route and avoiding any BR-10 reconciliation-workspace redesign.

## 2026-10-23 — BR-09 live statement and reconciliation register

- The routed Bank Statement now loads permitted companies and Bank Accounts,
  bounded finalized-import history and the selected persisted statement rows
  through the Banking API. It retains account/import/date/search controls,
  currency-aware totals, empty/error/permission states and cursor-bounded import
  history. Starting reconciliation preserves the selected finalized import ID.
- The reconciliation register now uses the live bounded directory with company,
  Bank Account, lifecycle, method, statement-date and search filters. It renders
  Draft, In progress, Waiting for approval and Approved consistently, aggregates
  loaded open items/differences by currency, and navigates with persisted IDs.
- Live routes import the new statement implementation directly; the legacy
  fixture statement module and fixture data remain untouched and unrouted after
  usage verification. Reconciliation worksheet/detail replacement is deliberately
  deferred to BR-10.
- Focused BR-08/BR-09 UI and route regression tests passed 13/13; targeted ESLint
  and Prettier passed. Safe resume point:
  BR-10 live matching workspace and persisted reconciliation detail.

## 2026-10-23 — BR-10 live reconciliation and matching workspace

- New and persisted reconciliation routes now use the versioned Banking API.
  Creation retains the finalized import/Bank Account route context, captures the
  statement period and balances, and opens the server-issued aggregate ID.
- The persisted workspace renders authoritative statement rows and posted Bank
  ledger candidates side by side. It exposes deterministic suggestion refresh,
  suggestion confirmation/rejection, explicit manual matching and reasoned
  unmatch operations with CSRF, idempotency and optimistic versions preserved.
- Server-returned statement, ledger, adjusted-ledger and difference balances are
  displayed without client-side accounting reconstruction. Submission is gated
  on zero difference and no unmatched statement lines; approval remains a
  separate server transition with independent-approver/audited-override guidance.
- Bank-only adjustment creation uses the selected statement line's immutable
  amount and a company nominal. Draft submission, independent decision, explicit
  Finance posting and compensating reversal remain distinct permission-gated
  actions. Approval alone never posts a journal.
- Legacy prototype fixtures are isolated behind explicitly named legacy modules;
  live shell routes import the API-backed statement/register/workspace directly.
  Focused workspace tests passed 5/5 and the reconciliation boundary, matching
  and adjustment regression set passed 14/14. Safe resume point: BR-11 isolated
  security and browser acceptance harness.

## 2026-10-23 — BR-11/BR-12 acceptance and controlled UAT cutover

- Added a fully isolated localhost acceptance harness for CSV and XLSX import,
  persisted refresh, mapping reuse, reconciliation matching, zero-difference
  submission and independent approval. Every run creates and removes only its
  validated random PostgreSQL database and MinIO namespace; Railway and the
  shared local database are untouched.
- Added governed, rerunnable Shoaib UAT provisioning. Two distinct tenant Security
  administrators create and approve one company-scoped overlay containing the 19
  new Banking permissions. Shoaib's existing tenant-scoped Super Administrator
  override is verified separately and is never copied into the overlay or added
  to a shared role.
- Added `docs/runbooks/bank-statement-reconciliation-operations.md` for parser
  limits, immutable-object retention, cleanup monitoring, readiness, workflow
  monitoring and safe resume. Automated provisioning creates no financial or
  synthetic statement data.

## 2026-10-23 — Manual reconciliation and imported ending-balance evidence

- Extended the live reconciliation workspace with separate reconciliation and
  statement-ending dates, server-derived opening balances, searchable manual
  transaction selection, available/selected receipt and payment totals,
  calculated balance, difference and governed submission for approval.
- Manual selections now use the authenticated, CSRF-protected, idempotent and
  version-guarded Banking API. Selection evidence and current state are stored
  company-scoped; approved reconciliations remain immutable and require an
  independent approver unless the existing audited Super Admin override applies.
- CSV and XLSX mapping profiles may optionally map a running-balance column. The
  latest eligible imported balance/date is retained as statement evidence and
  offered to the reconciliation form. PDF extraction remains intentionally out
  of scope because no reliable parser is configured.
- No feature stylesheet was added or retired. The screen uses Tailwind and the
  existing shadcn `Button`, `Input`, `Checkbox`, `Badge` and `Alert` primitives.
- The Reconciliation register, create route and persisted detail route now use
  only the API-backed components. The shell no longer falls back to fixture
  records and identifies the page as `backend connected`.
- Finance 0029 was applied to the explicitly approved localhost UAT database
  `nexora_source_test` at `127.0.0.1:55433`. A migration compatibility defect
  was corrected by defining the shared company-actor guard before the new
  manual-selection triggers. An immediate rerun made no changes.
- Focused routing, UI, API, readiness and migration tests passed 51/51; type
  checking, API contract synchronization, the API build and the production web
  build passed. The database-backed financial integration suite remains gated
  until it can use its disposable database harness or synthetic-data mutation
  is explicitly approved for a target.
- Safe resume point: complete authenticated browser UAT on localhost and, with
  an approved disposable database, run the reconciliation database security and
  integration suites.
- Live routes have no silent fixture fallback. The older statement and worksheet
  modules remain only as explicit compatibility proxies while unrelated Banking
  prototype surfaces still import shared legacy models; retire those fixtures in
  a separate selector/import-verified cleanup batch.
- BR-01 through BR-12 are implemented. The approved localhost target now reports
  Security 18, Finance 29 and Platform 10. No Railway deployment, production
  migration or provisioning rerun was performed in this cutover batch.

## 2026-10-23 — Live Import Statement work page and form alignment

- The base Import Statement route now renders a company-scoped, API-backed work
  page with Bank and Reference filters, bounded page sizes, cursor navigation,
  selection controls, persisted status and detail navigation. `Add New` opens a
  separate upload route; server-issued import IDs reopen persisted review.
- Directory rows now expose nullable From/To dates calculated by PostgreSQL from
  eligible existing statement lines. The contract, OpenAPI document and generated
  browser client were updated together; no schema migration was required.
- The upload form now follows the approved ERP reference with a compact Search
  panel, Bank/Date/File/template/upload flow, separate statement reference and a
  visible empty transaction table before upload. Single-company sessions remain
  automatically scoped without an unnecessary selector.
- CSV/XLSX security limits, native-bank mappings, row inclusion and duplicate
  decisions, CSRF, idempotency, optimistic versions, audit history, immutable
  finalization and reconciliation-only posting semantics were preserved. Audited
  imports have no delete action.
- Safe resume point: authenticated localhost visual UAT of the work page and
  upload/review form. Database-mutating integration coverage still requires the
  repository's disposable database harness or a separately approved target.

## 2026-10-26 — FXR-05 company currency work page and setup

- Finance Currencies and Configuration / Company, Fiscal & Currency now route
  to one company-scoped, API-backed workspace. The screen uses bounded search,
  status filtering, pagination, rate history and the approved country/base/FX
  table layout; no fixture fallback is used.
- The Add New form uses the shared searchable selector, automatically chooses a
  country's primary currency, exposes alternate legal mappings, and labels the
  rate direction explicitly as `1 FX = X BASE` with an effective date.
- Companies without a financial currency profile can configure their mandatory
  base currency before posting. The UI treats an existing profile as read-only;
  database/service locks remain authoritative after financial activity.
- Existing Bank Transfer FX policy editing remains available in a separate
  permission-gated panel. No feature stylesheet was added or retired; the work
  page uses Tailwind and shared shadcn primitives.
- Safe resume point: FXR-06 revaluation preview and draft authority. The new
  generated client methods become live when FXR-09 registers authenticated
  production routes; no persistent database migration or deployment occurred.

## 2026-10-26 — FXR-10 live Bank Revaluation work page and form

- Bank / Revaluation now routes directly to a company-scoped, API-backed work
  page. Currency, bank, lifecycle, date and reference filters use bounded API
  queries; cursor pagination, persisted vouchers and reversal state replace the
  generic prototype transaction form.
- The screenshot-aligned form loads active company currencies, performs a
  read-only authoritative Apply preview and displays rate evidence, effective
  date, bank-account calculations and base-currency totals. Save creates or
  updates a draft only.
- Persisted records survive deep links and expose permission/state-appropriate
  submit, approve/reject, post and reversal controls. Every mutation reloads the
  authoritative detail and immutable audit events; posted journal and scheduled
  reversal evidence are visible and no deletion action is exposed.
- Same-maker approval is explicitly identified as requiring the server's
  audited Super Admin override. All financial mutation controls are disabled
  during impersonation. No feature stylesheet was added or retired.
- Drafts now select from a bounded company-scoped directory of currently
  eligible approvers. The selected approver is persisted before submission and
  revalidated by the server; revoked or cross-company authority fails closed.
- Focused workspace and shell tests passed 5/5, the full TypeScript check and
  production web build passed, and the focused new files pass ESLint. Existing
  unrelated accessibility lint findings remain in `prototype-content.tsx`.
- Safe resume point: FXR-11 reporting integration and full security/regression
  acceptance. No persistent database migration, deployment or commit occurred.

## 2026-10-26 - FXR-11/FXR-12 acceptance and controlled UAT handoff

- Verified the reporting boundary consumes posted base-currency journal
  amounts and includes Revaluation/reversal journals in their posting periods.
  Full focused FXR, migration, database-security, contract, type-check and
  production-build gates passed against disposable databases.
- Added governed, rerunnable Bank Revaluation UAT provisioning. Two distinct
  Security administrators create and approve one company-scoped overlay with
  the 15 FXR permissions; Shoaib's existing tenant-wide override is verified
  separately and is never copied into the overlay.
- The provisioning regression proves reruns create no duplicate role,
  assignment, version or audit event and no rate, Bank Account, Revaluation,
  journal or accounting event. The new operations runbook documents cutover,
  worker monitoring and safe recovery.
- All FXR engineering tasks are complete. Safe resume point: obtain explicit
  approval of the exact localhost database host, port, name, user, tenant,
  company, Security maker, Security checker and Shoaib IDs; then apply Platform
  11, Security 19 and Finance 30 and run the governed provisioning command.
  No persistent database migration, deployment or commit occurred.
- Isolated browser acceptance now passes with three distinct authenticated
  actors through preview, draft, submit, independent approval, post and reload.
  Its random database, bucket and temporary web directory are removed after
  each run.

## 2026-10-26 - Banking 1Bill catalogue removal

- Removed the unused `one-bill` / `1Bill` entry from the Banking & Treasury
  navigation catalogue. There was no dedicated component, API or database
  behavior behind the generic prototype entry, so no live Banking workflow was
  changed or deleted.
- Synchronized the committed prototype manifest and reduced its page count by
  one. Bank Payments, Receipts, Transfers, Reconciliation, Import Statement and
  Revaluation remain unchanged.
- The existing catalogue generator cannot currently execute because it still
  imports obsolete root-level HR files. Safe resume point: repair those stale
  generator imports separately before relying on `catalogue:generate`; do not
  reintroduce the removed 1Bill entry.

## 2026-10-27 - Company currency country selection persistence

- The Add New Currency dialog now retains the selected country's complete
  mapping snapshot when a cleared remote search reloads a bounded result page
  that does not contain that country. The selected label, primary currency and
  alternate legal mappings remain available without changing API contracts or
  finance rules.
- Focused jsdom coverage reproduces the filtered Pakistan result followed by an
  unfiltered page without Pakistan and verifies the retained PKR selection and
  submission payload. No browser visual evidence was required because layout,
  styling and interaction semantics were unchanged.
- The existing fixed amber and sky utilities in the Company Currencies view
  remain listed as theme-audit candidates; this behavior-only fix introduced no
  font or colour override.

## 2026-10-29 - Database-connected Finance Journals

- All six Finance / Journals routes now use one live, company-scoped workspace:
  Journal Register, Manual Journal, Journal Detail, Journal Approval & Posting,
  Journal Reversal and Recurring Journals. The historical fixture profiles are
  no longer active for these route IDs.
- The UI uses the generated `/api/v1/finance` client, shared shadcn controls and
  semantic theme utilities. It preserves responsive tables, labelled controls,
  empty/error/permission states, draft dirty-state protection and server-owned
  lifecycle capabilities.
- Manual drafts are base-currency only. Final posting requires read-only review
  confirmation; permanent deletion is exposed only for drafts with a reason;
  reversal is exposed only for posted Manual Journals. Bank and Payroll sources
  remain owned by their originating modules.
- The register now supports server-backed state, source, nominal, reference and
  date filters with cursor pagination. Approval and reversal queues are also
  cursor-paginated, show explicit loading/empty states and enforce the server
  capability response before exposing a lifecycle action.
- Manual and recurring forms validate debit/credit totals with exact scaled
  integers at the company base-currency precision and collect every dimension
  required by the selected nominal. Permanent deletion, self-approval override,
  reversal and recurring activation/inactivation require explicit confirmation
  or a governed operator reason.
- Recurring templates are limited to monthly or quarterly schedules and create
  drafts only. The screen exposes occurrence history, attempts, failure codes
  and exhausted retries. The worker is enabled only when
  `JOURNAL_RECURRING_ACTOR_ID` is configured with live company-scoped Journal
  creation and recurring-management authority.
- Verification completed: focused Journal unit/UI/worker/contract tests 18/18,
  Journal lifecycle plus Bank Payment, Bank Receipt and HR posting integration
  tests 42/42, isolated Finance Posting tests 7/7 and migration tests 15/15.
  Full TypeScript, focused ESLint, generated-client consistency, theme audit and
  production web build passed. The isolated Finance Posting database was
  removed after the run; no shared/UAT database migration or Journal data
  creation occurred.

## 2026-10-30 - Searchable Manual Journal bank nominals

- Manual Journal lines now use the shared searchable selector and include
  governed, active Bank Account ledgers whose currency matches the company base
  currency. Bank choices are labelled explicitly; ordinary nominal behavior and
  required-dimension handling are preserved.
- Recurring Journal templates remain restricted to ordinary nominals in both
  the screen and server validation. Foreign-currency, inactive, header, system
  and non-postable Bank accounts remain excluded.
- No feature stylesheet was added or retired. Finance migration 33 and the
  searchable selector were activated on the localhost ERP database and port 3000. Authenticated browser acceptance remains outstanding because the
  computer-use helper could not initialize.

## 2026-10-30 - Journal self-approval and decimal display

- Corrected the approval capability response so an explicit, company-scoped
  self-approval grant does not also require a Super Administrator override.
  Actual overrides still require authority and a reason, with clear guidance
  beside the approval controls; final review confirmation remains mandatory.
- Added a per-user browser preference for 0–8 display decimals, defaulting to
  two, across Journal totals and line displays. Editable amounts show the full
  original value while focused. Exact integer-based display rounding never
  changes the stored value, validation precision or mutation payload.
- Focused UI tests cover authorized approval, required override reasons,
  preference persistence and unchanged save payloads. Disposable-database
  coverage exercises both approval paths and their audit flags. No production
  or user-entered Journal was posted by these checks. No new migration is
  required for this approval/display change.

## 2026-11-02 - Unified Journals workspace

- Consolidated the six Finance Journal menu entries into one visible **Journals**
  entry. Transactions and recurring templates now use tabs inside the same
  workspace; the legacy page IDs remain hidden route aliases so saved links
  continue to open the matching tab or drawer.
- Manual Journal creation/editing and Journal detail now use the shared
  right-side Sheet. Approval/posting and compensating reversal are contextual
  actions for the selected Journal, with the existing server capabilities,
  confirmation, version, idempotency, self-approval and source-ownership
  safeguards preserved.
- Added register presets for awaiting approval and posted Manual Journals.
  Recurring template creation/editing and generation history also use drawers;
  recurring output remains draft-only and Bank nominals remain excluded.
- No feature stylesheet, API contract, database migration or dependency was
  added for this consolidation. The UI theme audit remains at 0 font exceptions
  and 12 documented colour exceptions across 101 feature views.
- Verification passed: 12 focused Journal workspace unit tests, repository
  typecheck, targeted ESLint, UI theme audit check, `git diff --check`, and the
  Next.js 16.3.8 production web build. Interactive browser evidence could not
  be captured: the computer-use helper failed to initialize, and the local
  development server then hit an existing Turbopack `next/font` resolver error;
  the production build was unaffected. Safe resume point: authenticated desktop
  and narrow-width visual acceptance of the open transaction and recurring
  drawers when the local development runtime is available.

## 2026-11-03 - Bank and HR density and alignment pass

- Tightened the active Bank workspace rhythm across Account Balances, account
  governance, Payments and Receipts. Filter labels are now visible and
  baseline-aligned, table rows and summary panels are more compact, and
  responsive wrapping plus existing search, sorting, pagination and governed
  actions remain unchanged.
- Added one semantic Bank Account capsule reused by Bank lists. It uses the
  centralized warning surface, border and text roles to provide the approved
  pale amber treatment in light mode and muted gold treatment in dark mode,
  with keyboard focus and interactive hover states where the capsule opens a
  record.
- Added one shared labelled-field primitive and adopted it in the HR workspace
  controls, company scope, dashboard and employee directory. Shared HR panels,
  metrics and right-side master sheets now use a consistent compact rhythm;
  attendance, correction, offer, shift and shift-assignment workspace shells
  align descendant labels without global selectors or changes outside HR.
- Business behavior was intentionally preserved: API calls, permissions,
  financial and HR lifecycle controls, routes, validation, state transitions,
  pagination, drawers and no-posting safeguards were not changed. No
  dependency, feature stylesheet, contract or migration was added.
- Verification passed: repository TypeScript, focused ESLint for the new
  components and core changed Bank/HR files, UI theme audit write/check (0 font
  exceptions and 0 feature-view colour exceptions across 110 views),
  `git diff --check`, and the Next.js 16.3.8 production web build. A broader
  lint run still reports 62 existing effect-state and label-association
  findings in legacy HR workspace code whose logic and label markup were not
  changed by this presentation pass.
- Browser evidence remains outstanding because the Windows browser automation
  helper exited during initialization and again after its required reset/retry.
  Safe resume point: authenticated desktop and narrow-width checks of Bank
  Account Balances plus representative HR dashboard, directory and shift
  screens on the existing localhost runtime.

## 2026-11-03 - Shared sidebar duplicate-menu correction

- Removed an obsolete second render path from the shared expanded-module
  sidebar. Every permitted child page now appears once; route handling,
  permission and mode scoping, nesting, expansion state, active styling,
  status badges and hidden route aliases are unchanged.
- Added a shell-level jsdom regression that compares the expanded Bank group
  with its visible catalogue entries and rejects duplicate labels. The test
  reproduced 14 rendered links instead of 7 before the fix and passes after it.
- Verification passed: 6 focused/adjacent navigation tests, targeted ESLint,
  repository TypeScript checks, UI theme audit write/check, `git diff --check`,
  and the Next.js 16.3.8 production web build. The rebuilt server on port 3000
  returns HTTP 200 with all 22 referenced assets available; API readiness on
  port 4000 remains HTTP 200.
- Browser automation failed during initialization and after its required reset,
  so new authenticated screenshot evidence remains outstanding. Safe resume
  point: visually sample one expanded group in Bank and one non-Bank module on
  the running localhost site; no further code migration is required for this
  correction.

## 2026-11-03 - Bank navigation consolidation

- Removed `Transaction Entry`, `Bank Accounts`, and `Treasury & Instruments`
  from Bank navigation through a reusable group visibility flag. The primary
  `Bank` group and its seven pages remain unchanged.
- Preserved the hidden groups' page catalogue entries, route resolution,
  components, permissions, API behavior and internal action targets. The shared
  sidebar, module drawer and navigation search omit hidden groups without
  deleting their workflows.
- Added regression coverage proving the Bank sidebar exposes only the primary
  group while direct route lookup still resolves Bank Account Setup and
  Treasury Reports.
- Verification passed: focused navigation tests, targeted ESLint, repository
  TypeScript checks, UI theme audit write/check, `git diff --check` and the
  Next.js 16.3.8 production build. The restarted web service on port 3000
  returns HTTP 200 with all 22 referenced assets available; API readiness on
  port 4000 remains HTTP 200. Safe resume point: authenticated visual sampling
  of the consolidated Bank menu when browser automation is available.

## 2026-11-03 - Chart of Accounts workspaces

- Replaced the mixed Chart of Accounts menu with three visible company work
  pages: Categories, Sections and Nominals. Category, Section and Nominal forms,
  Nominal detail, the legacy overview/section aliases and Central Master Data
  remain routable but are hidden from the sidebar.
- Added a collapsed Category hierarchy with exact server-calculated Section and
  Nominal totals, expandable Section rows and bounded lazy Nominal loading. The
  Sections directory groups persisted codes beneath bold Category headings.
  Separate Category and Section forms reuse the existing governed mutation
  contracts and preserve immutable code, parent and accounting-type rules.
- Reused the reviewed `nexora-standard-coa` catalogue and existing company
  adoption records (14 standard Categories and 78 standard Sections) rather
  than duplicating screenshot data. Company-created additions remain visible;
  no account was renumbered, reparented, reclassified, approved or posted.
- Made every interactive Chart of Accounts code read-only and automatic.
  Categories now receive company-scoped `CAT-###` codes, Sections receive the
  next code in their accounting-type band, and Nominals retain their existing
  Section-based allocation. Transaction-scoped locks prevent concurrent
  duplicates; inactive codes remain reserved and exhausted bands fail safely.
- Verification passed: 33 focused workspace/navigation/contract regression unit
  tests, 9 isolated direct-master integration tests, 17 contract tests,
  catalogue and contract/client generation checks, repository TypeScript,
  targeted ESLint, the UI theme audit (111 views, 0 font and 0 feature-view
  colour exceptions), `git diff --check`, and the Next.js 16.3.8 production web
  build. A read-only database comparison confirmed all 14 approved Categories
  and 78 approved Sections for the UAT company. Safe resume point: authenticated
  desktop and narrow-width visual sampling of Category and Section expansion.

## 2026-11-11 - Shared work-page filters, columns, pagination and forms

- Added shared `WorkTable`, `WorkPagination`, `WorkOffsetPagination`, `WorkForm`
  and `WorkFormLayout` presentation, with route-scoped column/page-size preferences.
  Updated shared labeled fields and the HR/Identity record drawers for consistent
  create/edit presentation. The user confirmed that form styling is in scope.
- Migrated 142 existing table declarations, 117 native forms and 34 governed
  editor layouts. These are source declarations, not a count or percentage of
  menu screens. Banking, Purchasing, Inventory, Finance, HR, Security, shared
  module lists and prototype work views consume the shared controls.
- Added text and field filters, a checkbox column menu, reset, and a bottom pager
  with 10/25/50/100 rows (default 25). Preserved existing company/status/date/server
  search, domain row actions, selection state, group headings and footer totals.
  Removed duplicate and inert pagers; Nominal cards and table views share one
  server pager. Cursor directories show known counts with `+` while more exist.
- HR APIs capped at 50 rows compose a 100-row page through two bounded authorized
  reads in the existing feature adapter. Failed second batches reject the page;
  changed source hashes require refresh. No API contracts, schemas, migrations,
  authorization rules or financial posting behavior changed in this batch.
- Deliberate exclusions: editable transaction lines, complete print/source
  documents, hidden chart tables and the assistant chat composer. Form inputs are
  never paginated. Matching loaded records print across screen page boundaries.
  Existing feature CSS remains because active selectors still depend on it.
- Additional column/text filters on server-backed lists explicitly cover loaded
  rows; existing API search remains available for the full authorized directory.
  No background scan attempts to load the entire company dataset.
- Verification: `npm.cmd run test:unit -- --maxWorkers=4` passed 1,287 tests in
  167 files. The final shared-control/HR-page checks passed 14 tests. Repository
  `npm.cmd run typecheck` and `npm.cmd run build:web` passed (isolated output:
  `tmp/work-pages-final-build`). New shared files passed ESLint/Prettier; a
  comparison of 141 affected source files found no new lint regressions against
  252 existing errors. This does not claim a clean repository-wide lint run.
- Theme audit `--write` and `--check` passed: 114 feature-view source files with
  zero direct font/colour exceptions; the existing shared colour exception is
  unchanged. Structural comparison retained every original table/form and all
  domain functions; only two superseded local Pagination helpers were retired.
- Browser evidence: `tests/e2e/work-list-controls.spec.ts` and
  `tests/e2e/purchase-payment-layout.spec.ts` cover 10 read-only scenarios using
  synthetic API fixtures. Lists are checked at 1440/390px in light/dark; payment
  allocation also covers 768px. The tests exercise sizes, next/previous, cursor
  boundaries, field/text filters, columns, allocation, bank currency, zero writes,
  zero page errors, no page overflow, and zero scoped axe violations. Screenshots:
  `tmp/work-list-light-1440.png`, `tmp/work-list-light-390.png`,
  `tmp/work-list-dark-1440.png`, `tmp/work-list-dark-390.png`.
- Remaining: this is representative route-level browser coverage, not visual
  certification of every menu route. Existing prototype data sources, server
  filter capabilities and documented migration exceptions remain in place.
- Local handoff: refreshed web port 3000 from the final isolated build. HTTP
  200, all 22 referenced Next.js assets HTTP 200, and API readiness on port 4000
  HTTP 200. Stopped the temporary port-3200 preview; retained evidence under
  `tmp/`. No business-data writes were performed during browser verification.

## 2026-11-04 - HR icon-only back, edit and delete actions

- Added `app/features/hr/components/hr-icon-buttons.tsx` (`HrBackButton`,
  `HrEditButton`, `HrDeleteButton`): icon-only shadcn `Button`s whose previous
  wording is kept as `aria-label` and hover `title`.
- Back navigation in the four HR hub shells (Organisation & Masters, People,
  Recruitment, and `HrOperationsWorkspace`, which serves Attendance & Shifts,
  Time & Leave, Payroll, Performance, Learning, Lifecycle, Benefits and
  Reporting) is now an icon at the left of the page title instead of a labelled
  button on the right.
- Organisation Structure, Designations/Jobs, Job Grades and configured master
  drawers now order footer actions as Deactivate/Activate, Add child (structure
  only), Edit icon, Delete icon. `HrMasterArchiveButton` keeps its confirmation
  dialog; only its trigger became a trash icon.
- Organisation Structure detail tiles are compact (three per row from `sm`,
  smaller padding and type, truncated values with a title).
- Edit draft (attendance corrections, performance), Edit draft terms (offers),
  Edit rules (shifts) and line removal (learning lessons, lifecycle settlement
  lines, payroll structure components) now use the edit/delete icons.
- Unchanged by design: text-only "Back to directory" (employee record), "Back
  to requests" (leave planner) and "Back to permitted reports" (mock reporting
  fallback), which have no back icon; unreachable mock views
  (`hr-*-screens.tsx`, `organisation-masters-demo.tsx`) and the unused
  non-sheet master views.
- No API, contract, migration, permission or handler behaviour changed.
- Verification passed: `tsc --noEmit`, targeted ESLint (no new findings; the
  44 existing findings in attendance corrections, offers and shifts are
  unchanged), UI theme audit `--write`/`--check` (0 font and 0 colour view
  exceptions across 110 views), `git diff --check`, and the Next.js 16.3.8
  production web build. Safe resume point: authenticated desktop, tablet and
  mobile visual acceptance of the HR hub headers and master drawers.

## 2026-11-04 - Organisation & Masters hub, status filters and Employment Setup

- The Organisation & Masters hub no longer shows the page search box or the
  All masters / Organisation / Job Structure / Employment Setup group filters;
  every master page is listed directly in its group, with the card/list toggle
  and company selector unchanged.
- `HrMasterStatusFilter` (shared by Organisation Structure, Designations, Jobs,
  Job Grades, Cost Centres, Work Locations and Employment Setup) now orders
  All records, Active, Inactive / archived, and marks the selected option
  with the same `default` (primary) button variant as the hub tabs. Every page
  still defaults to Active.
- Employment Types and Employee Categories are presented as one
  **Employment Setup** page (`#/hr/employment-setup`). This is a presentation
  merge only, as chosen by the owner: both remain separate API master types
  with their own codes (ET-/EC-), configuration (Payment route / Pay cycle)
  and references from employees, offers, requisitions, leave and settlements.
  `HrConfiguredMasterSheetWorkspace` now accepts several definitions; the
  merged register shows Kind, Payment route and Pay cycle columns, and the
  add drawer asks for the kind. The old page IDs remain hidden route aliases
  (`resolveOrganisationMasterPageId`) so saved links open Employment Setup.
- Regenerated `docs/parity/*` with `npm run catalogue:generate`; the manifest
  also picked up earlier un-regenerated `hiddenFromNavigation` drift.
- No API, contract, migration or permission change. Verification passed:
  `tsc --noEmit`, ESLint on changed files (no findings), `catalogue:check`,
  UI theme audit `--write`/`--check` (0 font, 0 colour view exceptions),
  `git diff --check`, and the production web build. Safe resume point:
  authenticated visual acceptance of the hub and Employment Setup register,
  including creating one record of each kind.

## 2026-11-04 - Employment Setup single master (HR134 UI batch)

- Supersedes the presentation-only merge above. Employment Setup is now one
  API master kind (`employment_setup`, server-allocated `ES-nnn` codes; see
  `docs/architecture/hr-employment-setup-merge.md`). There is no Kind field,
  column or detail tile anywhere.
- `HrConfiguredMasterSheetWorkspace` takes one definition again; the
  multi-definition support was removed and the single configuration field was
  generalised to a `fields` list (`default_nominal`, `working_pattern`,
  `payment_route`, `pay_cycle`). Cost Centres and Work Locations still send
  `configuration_key`/`configuration_value` with unchanged control IDs,
  columns and messages; Employment Setup sends `payment_route` + `pay_cycle`
  (both required). Employment Setup register: Code, Name, Payment route,
  Pay cycle, Description, Status; drawer: auto code, Name, Payment route,
  Pay cycle, Description; detail tiles Code, Status, Payment route, Pay cycle;
  footer Deactivate/Activate, Edit icon, Delete (archive) icon.
- Shared labels live in `app/features/hr/model/employment-setup.ts`
  (payment route / pay cycle options, label helpers, picker label
  `ES-001 · Name · Payroll / Monthly`). `hr-master-code.ts` gains `ES`.
- Hub item `employment-setup` uses the single type `employment_setup`, so the
  hub count logic is back to one request per page. Hidden aliases
  `employment-types` / `employee-categories` still resolve to Employment Setup.
- Retired the unused legacy `hr-configured-master-workspace.tsx` (no imports in
  app/, tests/, scripts/ or docs).
- Downstream forms now use one Employment setup reference: Hire maker
  (profile-draft picker, active setups loaded separately), Hire approvals,
  Transfer maker (copies the source assignment's setup), Employee assignments,
  Employee record (Employment setup, Payment route, Pay cycle), Manpower
  requisitions (picker + detail), Offer management (editable draft term
  defaulting to the requisition's setup), Offer-to-employee handoff and Leave
  policies ("Eligible employment setups" from the directory's
  `employment_setups`).
- Verification: `npx tsc --noEmit -p tsconfig.json` (0 errors) and
  `npm run typecheck` passed; ESLint findings on changed files equal HEAD;
  Prettier clean on authored files; `npm run test:unit` 1084 passed / 2 known
  failures in `user-management-components.test.ts`; `catalogue:check` passed;
  UI theme audit `--write`/`--check` (0/109 font, 0/109 colour);
  isolated production build (`NEXT_DIST_DIR=tmp/next-build-check`) passed;
  `git diff --check` clean. Live API: ES-002 "Contract Weekly"
  (accounts_payable / weekly) created for `nexora-r06-uat-company`.
- Safe resume point: owner visual acceptance of the Employment Setup register
  and the Hire, Requisition, Offer and Leave policy pickers in light/dark and
  at desktop/tablet/mobile widths. Mock prototype files (`hr-*-screens.tsx`,
  `hr-core-data.ts`, etc.) still use the old type/category wording.

## 2026-11-04 - Organisation & Masters: Deactivated wording and permanent delete

- All seven Organisation & Masters areas (Organisation Structure, Work
  Locations, Cost Centres, Designations, Job Grades, Jobs, Employment Setup)
  show inactive records as **Deactivated** through the shared
  `HrMasterStatusBadge`; the shared status filter reads All records / Active /
  Deactivated and summaries say "Deactivated".
- The archive-style Delete on active records (`HrMasterArchiveButton`) was
  removed; Deactivate is the only soft state. The component was replaced by
  `HrMasterDeleteButton`, a permanent delete with confirmation.
- Deactivated records show a Delete icon on their row (outside the row button
  in the Organisation Structure tree) and in the detail drawer footer
  (Activate, Edit, Delete). Calls `DELETE /api/v1/hr/masters/:id`,
  `/job_grades/:id` or `/organization_units/:id` (HR135). The server refuses
  active records (409 `HR_MASTER_DELETE_ACTIVE`), records still referenced
  (409 `HR_MASTER_IN_USE`), units with children, company units and retired
  legacy kinds; the page shows the server's reason and the record stays
  deactivated. Deletes are audited (`hr_master_deletion` keeps the full
  before-state) and codes are never reissued (`retireHrCode`).
- Verification passed: `tsc --noEmit`, ESLint on changed UI files (no new
  findings), Prettier, UI theme audit `--write`/`--check` (0/109),
  `catalogue:check`, `api:check`, unit tests (1085 passed; the 2 failures in
  `user-management-components.test.ts` pre-date this work and touch no changed
  file), production web build, `git diff --check`, and a live API check that
  deleting the active ES-001 is refused with 409. Safe resume point:
  authenticated visual acceptance of the Deactivated filter and delete icons in
  all seven areas, including deleting an unused deactivated record.

## 2026-11-04 - Job Grades: currency synced from Finance company currencies

- New HR-scoped read `GET /api/v1/hr/job_grade_currencies?company_id=`
  (`listHrJobGradeCurrencies`) returns `{ items: [{ currency_code,
currency_name, is_base }] }`: the company's active currencies from Finance
  (`company_currency` + active `currency`, name from the selected
  country/currency mapping), base first then by code, bounded to 300. It needs
  `hr.master.read` plus company access (403 `PERMISSION_DENIED` /
  `COMPANY_ACCESS_DENIED`), so HR users do not need Finance permissions.
- Job-grade create/update now validate on the server that `currency_code` is
  an active company currency; otherwise 409
  `HR_JOB_GRADE_CURRENCY_NOT_CONFIGURED`. An update that keeps the grade's
  existing currency unchanged is still accepted, so legacy grades stay editable.
- `hr-job-grades-sheet-workspace.tsx`: the free-text Currency input is now a
  native Tailwind select loaded per company (and refreshed when the drawer
  opens). New grades default to the base currency (else the first). Options
  read `PKR — Pakistani Rupee (base)`; a legacy currency is shown as
  `EUR (not configured)`. With no configured currencies the select is disabled,
  helper text points to Finance → Company currencies, and create is blocked.
  Server problem details are shown on save failure. Everything else in the
  drawer is unchanged.
- Verification: contracts/server `tsc -b`, `tsc --noEmit`, ESLint (no new
  findings vs HEAD), Prettier on authored files, unit tests, integration tests
  (`hr-job-grade-currencies` plus existing job-grade suites), `api:check`, UI
  theme audit (0/109), `git diff --check`, and a live API read for
  `nexora-r06-uat-company` (USD base, PKR). Safe resume point: authenticated
  visual acceptance of the currency dropdown in Add/Edit Job Grade.

## 2026-11-04 - HR area order, simpler hubs, and Attendance & Leave merge

- HR sidebar order is now Organisation & Masters, Recruitment, People,
  Attendance & Leave, Payroll, Performance Management, Learning &
  Development, Employee Lifecycle, Benefits & Self-service, Reporting,
  Compliance & Audit (10 areas).
- Recruitment and People landing pages no longer show a search box or the
  group filter/stage buttons; every page is listed as a card under its group.
  Inner pages keep their section and page tabs, and the back icon.
- Attendance & Shifts and Time & Leave are merged into **Attendance &
  Leave** (`attendanceLeaveWorkspace`, landing `#/hr/attendance-workspace`)
  with sections Shift Setup, Leave Setup, Daily Attendance, Leave Requests,
  Month-end & Payroll (13 working pages). The duplicate Time & Leave
  "Attendance" page (same screen as Daily Attendance) and the old landing are
  hidden aliases (`resolveTimePageId`: `time-leave-workspace` →
  `attendance-workspace`, `attendance` → `daily-attendance`). HR dashboard,
  AI and leave-detail links now open Daily Attendance directly. The shared
  `HrOperationsWorkspace` gained an optional `finder: false` used only here.
  No API, migration or permission change; `hr.attendance.*` and `hr.leave.*`
  still govern their pages. Catalogue segments keep M11/M12 per page.
- Verification passed: `tsc --noEmit`, ESLint (no new findings), Prettier,
  route resolution check for all 14 pages and both aliases, UI theme audit,
  `catalogue:check`, `api:check`, unit tests (1087 passed; 2 known
  pre-existing failures in user-management-components), production build,
  `git diff --check`. `tests/e2e/baseline.spec.ts` still expects 67 HR
  screens (register has had 87+ since before this work) and needs its
  screenshots re-baselined. Safe resume point: visual acceptance of the
  Attendance & Leave landing, the five sections and the Job Grade currency
  dropdown.

## 2026-11-04 - Attendance & Leave: single Leave Setup section and Leave Request

- Attendance & Leave now has four sections: Shift Setup; Leave Setup (Leave
  Types, Leave Balances, Leave Request, Leave Approval); Daily Attendance;
  Month-end & Payroll.
- "Leave Requests" and "Add Leave Request" were the same screen (the add page
  is the request list with the add form open), so the menu shows one item,
  **Leave Request** (`leave-requests`). Its "+ Add leave request" button and
  the Leave Balances request link still open the add form at
  `#/hr/leave-request`, now a hidden page whose tab highlight falls under
  Leave Request (`timeNavigationPageId`).
- Verification: route resolution for all 13 visible pages and 3 hidden
  addresses, `tsc --noEmit`, ESLint, Prettier, `catalogue:check`, production
  build and `git diff --check` passed. No API or permission change.

## 2026-11-05 - Compact HR landing cards

- New shared `app/features/hr/components/hr-nav-card.tsx` (`HrNavCard`):
  icon and page name on one line with the arrow at the right, description
  below, optional meta line; `layout="row"` for list views. Cards use `p-4`,
  `gap-3` grids and `space-y-6` between sections in every hub.
- Used by all HR landing pages: Organisation & Masters (keeps record counts,
  access-required disabled state and the card/list toggle), Recruitment,
  People, and `HrOperationsWorkspace` (Attendance & Leave, Payroll,
  Performance, Learning, Employee Lifecycle, Benefits & Self-service,
  Reporting). The HR Report Centre report selector uses the same header
  layout while keeping its selected state.
- Verification: `tsc --noEmit`, ESLint and Prettier (no new findings), UI
  theme audit, unit tests (2 known pre-existing failures), production build,
  `catalogue:check`, `git diff --check`. Visual acceptance in light/dark at
  desktop, tablet and mobile widths is the resume point.

## 2026-11-05 - Inner HR pages without section rows; Monthly Attendance drawer

- Inner pages of every HR hub (`HrOperationsWorkspace` areas, Recruitment,
  People) no longer show the row of main section buttons under the page
  title; the page tabs of the current section and the left back icon remain.
- Monthly Attendance: the table fits the available width (no 1050px
  minimum, no horizontal scrollbar, tighter cells); the "Review month"
  button and actions column are removed; clicking a row (or Enter/Space on
  a focused row, or tapping a mobile card) opens the employee month in the
  shared right-side drawer (`HrMasterSheet`, new optional `size="wide"`),
  replacing the panel that opened below the list. The count column is
  labelled "Needs review" to match the mobile card.
- Verification: `tsc --noEmit`, ESLint (no new findings; 4 pre-existing in
  the monthly view), Prettier, UI theme audit, unit tests (2 known
  pre-existing failures), production build, `catalogue:check`,
  `git diff --check`. Visual acceptance of the drawer and table widths at
  desktop/tablet/mobile is the resume point.

## 2026-11-05 - Daily Attendance matches Monthly Attendance

- Daily Attendance table fits the available width (no 950px minimum, no
  horizontal scrollbar, tighter cells) and has no Review/actions column;
  clicking a row (Enter/Space when focused, or tapping a mobile card) opens
  the attendance evidence in the shared right-side drawer (`HrMasterSheet`
  `size="wide"`) with the employee, date and time zone in the drawer header.
  The "Close details" button is replaced by the drawer close control; the
  "Review shift assignments" navigation link stays inside the drawer.
- Verification: `tsc --noEmit`, ESLint (4 pre-existing findings, none new),
  Prettier, UI theme audit, unit tests (2 known pre-existing failures),
  production build, `git diff --check`.

## 2026-11-05 - HR inner pages show the parent section and its tabs only

- New shared `app/features/hr/components/hr-section-header.tsx`: back icon,
  the parent section name as the heading, and only that section's pages as
  tabs (open page = primary/yellow button, others outline, `aria-current`).
- Used by Organisation & Masters (now one group per header, e.g.
  Organisation / Job Structure / Employment Setup), Recruitment (tabs were
  secondary/ghost, now the shared yellow active state), People (HR and
  Finance/Payroll dashboards now also show "Workforce & Insights") and
  `HrOperationsWorkspace` (Attendance & Leave).
- Payroll, Performance, Learning, Employee Lifecycle, Benefits &
  Self-service and Compliance inner pages are now wrapped by
  `PrototypeContent` in `HrOperationsWorkspace` (lookup
  `findHrSectionWorkspaceForPage`), so they get the same header. The old
  in-page rows that mixed pages from several sections were removed from the
  Payroll workspace, Payroll Runs, Performance, Learning and Lifecycle cases
  views. Those rows were disabled while a draft/dialog was busy and Payroll
  buttons were disabled without read permission; the destination pages
  still enforce permissions, but the header tabs are not locked during an
  unsaved edit (same as the sidebar).
- In-page content tabs (self-service, loans/benefits, personal learning) are
  unchanged.
- Verification: `tsc --noEmit`, ESLint on changed files, UI theme audit
  (`--write`/`--check`), production build, `git diff --check`. Signed-in
  browser check of every HR section at desktop/tablet/mobile is the resume
  point.

## 2026-11-05 - HR landings: no finder, numbered main sections

- `HrOperationsWorkspace` landing pages (Payroll, Performance Management,
  Learning & Development, Employee Lifecycle, Benefits & Self-service,
  Reporting, Compliance & Audit) no longer show the search bar or the
  "All pages"/section filter buttons; all sections are listed like
  Organisation & Masters. The unused `finder` option was removed (Attendance
  & Leave already had it off).
- New shared `HrGroupHeading` (in `hr-section-header.tsx`) gives every HR
  landing the numbered main-section heading (1, 2, 3...) previously only in
  Organisation & Masters: Organisation & Masters, People, Recruitment and all
  `HrOperationsWorkspace` hubs including Attendance & Leave.
- Verification: `tsc --noEmit`, ESLint on changed files, UI theme audit,
  production build, `git diff --check`. Signed-in browser check is the
  resume point.

## 2026-11-05 - HR field labels and New Application drawer

- Job Grades sheet: the "Whole number from 1 to 999." helper under Grade
  level is removed (input min/max/step and server validation unchanged);
  "Optional compensation band" legend is now "Compensation band".
- "(optional)" label markers removed across HR & Payroll field labels
  (employee draft, contacts, emergency contacts, candidate directory, offer
  management, offer-to-employee, shift assignments, attendance completion,
  learning, leave types). Fields stay optional; no validation changed. The
  interviews assessment status "Required/Optional" is data, not a field
  label, and is unchanged.
- Recruitment Pipeline New Application drawer: one "Candidate name" and one
  "Opening title" field (searchable input + server-backed suggestion list,
  up to 100 matches, narrowed as you type) replace the separate find inputs,
  selects and "Find matching options" button; the in-form cross and the
  bottom "Close drawer" button are removed (header cross remains, Cancel
  stays). `HrRecordDrawer` gains `closeFooter` (default true; other drawers
  unchanged).
- Manpower Requisition form changes followed in the HR136 batch below.
- Verification: `tsc --noEmit`, ESLint (no new findings vs HEAD), UI theme
  audit, production build, `git diff --check`.

## 2026-11-05 - HR136 Manpower Requisition: Project, hiring basis, currencies

- User decisions: keep Job Title and Designation; Branch is replaced by a
  Finance reporting Project and the offer derives its branch; a fixed
  hiring basis field; currency picker of company currencies while the
  existing grade-currency rule stays.
- Migration `packages/db/source-migrations/hr/0136_requisition_project_hiring_basis.forward.sql`
  (additive): `branch_id` becomes nullable, `project_id` (composite FK to
  `erp_project` of the same company) and `hiring_basis` (permanent,
  temporary, project_based, contract, internship, part_time) are added.
  Legacy rows keep their branch with NULL project/basis; the scope trigger
  requires project + basis on INSERT and an active same-company project.
  Rollback runbook is in the migration header.
- Contract: create request takes `project_id` + `hiring_basis` (`branch_id`
  optional, legacy); requisition/offer context expose nullable branch plus
  project and hiring basis. New read-only `GET /api/v1/hr/requisition_projects`
  (hr.employee.read + company access) mirrors `job_grade_currencies`.
  OpenAPI snapshot and generated client regenerated.
- Offer context branch = requisition branch, else the department's parent
  branch; an offer is blocked with a clear message when neither exists (the
  existing offer check already required department-under-branch).
- Form: Project and Hiring basis replace Branch; Job grade options read
  "Grade N" (name appended only when two grades share a level); Currency is
  a dropdown of company currencies, defaulted from the grade, and a
  mismatch is explained before saving. List/detail show project and hiring
  basis; offer screens show "Branch not set" instead of a blank.
- Verification: integration `hr-requisition-project-migration`,
  `hr-employment-setup-migration` (now pinned through HR135),
  `postgres-migrations` (HR latest 136) all pass against the test database;
  unit tests for the route, client and contract pass; full unit suite has
  the 2 known user-management failures; contract suite's path-list
  assertion was already stale (snapshot equality passes); `api:check`,
  `tsc`, ESLint (no new findings), UI audit, production build,
  `git diff --check`.
- Resume point: apply HR136 to the local/UAT database (`npm run db:migrate
--workspace @nexora/db`), configure Finance projects per company, then a
  signed-in check of create requisition -> approve -> opening -> offer.

## 2026-11-05 - HR landings: live card details, compact list view

- Every HR & Payroll landing (Organisation & Masters, People, Recruitment,
  Attendance & Leave and the six operations hubs) now renders through the
  shared `HrLandingPage` (`app/features/hr/components/hr-landing.tsx`):
  title, company picker (shared remembered company), Card/List toggle
  (remembered per browser via `useSyncExternalStore`) and numbered sections.
  The "7 master pages" count is removed.
- `HrNavCard` cards keep icon, name and arrow on one line and replace the
  generic description and record count with 2–3 live facts from the
  authorized API (`model/hr-landing-summaries.ts` for Organisation, People
  and Recruitment; `model/hr-operations-landing-summaries.ts` for the
  operations hubs, typed so every page needs a loader). States: loading
  skeleton, "No records yet", "Details unavailable" (failed/forbidden read),
  "Access required", "Select a company". Reads are bounded; full pages show
  "100+" and partial pages never show state breakdowns.
- List view rows show only icon and name in a compact row.
- Known cost: the Payroll landing reads the latest run's journal and payment
  batch workspaces (no limit parameter on those endpoints); Performance and
  Learning workspace reads include side lists. Consider dedicated summary
  endpoints if these landings become slow.
- Verification: `tsc --noEmit`, ESLint on changed files, unit tests
  (new `hr-landing-summaries.test.ts`; 2 known user-management failures),
  UI theme audit, production build, `git diff --check`. Signed-in browser
  check of each landing in both views is the resume point.

## 2026-11-05 - HR landing section headings without descriptions

- `HrGroupHeading` shows only the number and section name; the sentence
  under each main section is removed on every HR & Payroll landing. The
  group descriptions stay in the navigation models (unused by the UI).
- Verification: `tsc --noEmit`, ESLint, UI theme audit, production build,
  `git diff --check`.

## 2026-11-05 - HR landing cards share one fixed size

- Every HR landing card is the Employee Directory size: icon/name/arrow
  line plus exactly two reserved detail lines (`h-12`, one line each,
  ellipsis with full text on hover). Names truncate instead of wrapping;
  loading, empty, unavailable and access states use the same frame.
- `details()` keeps at most two facts; the HR Dashboard card folds setup
  gaps into its first line and uses "Pending: N approvals · N movements".
- Verification: summary unit tests, `tsc --noEmit`, ESLint, UI theme
  audit, production build, `git diff --check`.

## 2026-11-05 - HR137 requisition location; one-line setup notice

- New requisition drawer: the job-grade and project setup notices are one
  compact line ("Setup required: ..."), and Job title sits beside a new
  Location picker (On-site, Hybrid, Remote, Client site - the Work Location
  master's working-pattern values, now shared via
  `app/features/hr/model/work-arrangement.ts`, also used by the Work
  Locations master form; its "On site" label reads "On-site").
- Migration `hr/0137_requisition_work_arrangement.forward.sql` (additive):
  nullable `work_arrangement` with an allowed-values check; legacy rows stay
  NULL. The create contract requires `work_arrangement`; list/detail show it.
- Verification: integration (HR136/HR137 upgrade, postgres-migrations at
  HR137, HR134), contract unit test, full unit suite (2 known
  user-management failures), `api:check`, `tsc`, ESLint (no new findings),
  UI theme audit, production build, `git diff --check`.
- Resume point: apply HR136 and HR137 to the local/UAT database.

## 2026-11-05 - Narrower HR & Payroll module drawer

- The collapsed-sidebar module drawer for HR & Payroll is 240px wide from
  the md breakpoint (`md:w-60!` in `prototype-shell.tsx`); other modules
  keep 360px (their links carry an archetype tag), and the mobile bottom
  sheet stays full width.
- Verification: `tsc --noEmit`, UI theme audit, production build,
  `git diff --check`.

## 2026-11-05 - Add Employee moves to Employee Records

- `people-navigation.ts`: Add Employee is now the second card and tab of
  Employee Records (after Employee Directory); Joining & Approvals keeps
  Employee Drafts and Employee Approvals. Page id, route and the "+ Add
  Employee" button are unchanged.
- Verification: `tsc --noEmit`, landing summary unit tests, production
  build, `git diff --check`.

## 2026-11-05 - Employee record areas move into Employee Directory

- Employee Records tabs are only Employee Directory and Add Employee
  (`tabs` in `people-navigation.ts`). Contacts, Emergency Contacts,
  Documents, Assignments and History (`tools`) are header actions beside
  "+ Add Employee" on Employee Directory and on each of those pages (the
  open one is highlighted, Employee Directory stays the active tab). Page
  ids, routes, employee pickers and the Overview's related-record links are
  unchanged.
- Verification: `tsc --noEmit`, ESLint, UI theme audit, production build,
  `git diff --check`.

## 2026-11-05 - Add Employee opens on demand; no add button in the directory

- Employee Directory no longer shows "+ Add Employee" (the Add Employee
  section owns it).
- Add Employee page (`views/hr-add-employee-workspace.tsx`) shows a short
  panel with "+ Add Employee"; the existing `HrEmployeeDraftForm` drawer
  mounts only after that click and closes back to the page. After a draft
  is created a status line links to Employee Drafts. The directory is no
  longer rendered behind the form.
- Verification: `tsc --noEmit`, ESLint, Prettier, UI theme audit,
  production build, `git diff --check`.

## 2026-11-05 - Employee record areas in the Add Employee drawer; no "Close drawer"

- Employee Records header no longer lists Contacts, Emergency Contacts,
  Documents, Assignments and History. The Add Employee drawer
  (`HrEmployeeDraftForm`, `onOpenRecordArea`) has an "Employee records"
  section: Add contact, Add emergency contact, Add document, Add
  assignment, View history (`employeeRecordAreaActions`), each opening the
  existing page with its employee picker; those pages keep Add Employee as
  the active tab (`toolsTab`). The drawer notes that contacts, emergency
  contacts and documents need an approved, active employee (the server
  requires an active employee scope for those writes).
- `HrRecordDrawer` no longer renders the bottom "Close drawer" button
  anywhere (the `closeFooter` option is removed); the header cross closes
  every HR drawer.
- Verification: `tsc --noEmit`, ESLint, unit suite (2 known
  user-management failures), UI theme audit, production build,
  `git diff --check`.

## 2026-11-05 - Employee Directory rows open the overview in a drawer

- `HrEmployeeDirectory` (prop now `onNavigate`) drops the Open button and
  actions column; each row is keyboard accessible (`role="button"`,
  Enter/Space) and opens the employee overview in the shared wide
  `HrMasterSheet`, matching Monthly/Daily Attendance. The overview reuses
  `HrEmployeeRecordWorkspace` with `presentation="drawer"` (status and
  Refresh on one line; no Back to directory). The `employee-record` page
  route and its related-record links are unchanged.
- Verification: `tsc --noEmit`, ESLint (only pre-existing
  set-state-in-effect findings), UI theme audit, production build,
  `git diff --check`.

## 2026-11-05 - Employee Approvals categorized; active HR area highlighted

- Employee Approvals page: "Employee approvals" and "Personal data
  corrections" are two highlighted tiles (icon, name, one-line hint; the
  open one uses the primary border/tint) built on the existing Tabs.
- Inside Employee approvals, an "Approval types" navigator groups queues
  into Joining (Employee drafts, Hire), Movements (Transfers, Promotions)
  and Reporting & placement (Manager changes, Work locations, Organisation
  placement), each with its live pending count (same list endpoints the
  panels use, "50+" at the page size, refreshed after any decision). Only
  the selected queue renders; permissions, panels, decisions and audit are
  unchanged. Lifecycle movements still embeds the same workspace.
- Sidebar: the open HR & Payroll area (e.g. People) uses the sidebar accent
  text, tint and inset bar like the active submenu link.
- Verification: `tsc --noEmit`, ESLint (only pre-existing findings), unit
  suite (2 known user-management failures), UI theme audit, production
  build, `git diff --check`.

## 2026-11-05 - Employee Directory drawer matches the other drawers

- The employee drawer uses the standard `HrMasterSheet` width (no longer
  `size="wide"`).
- `HrEmployeeRecordWorkspace presentation="drawer"` now renders status and
  Refresh, then labelled two-column tiles (new shared
  `components/hr-detail-tile.tsx`, same style as the Organisation & Masters
  drawers) grouped as Employment, Pay setup and Work profile, and compact
  Related records buttons. The full-page overview is unchanged.
- No Edit/Delete icons (user decision): active employees change only
  through governed corrections, assignments and exit cases.
- Verification: `tsc --noEmit`, ESLint (only pre-existing findings), UI
  theme audit, production build, `git diff --check`.

## 2026-11-05 - Shifts & Rules list rows open a detail drawer

- Removed the "Consistent working rules across the company" banner with its
  Refresh and Assign shifts buttons (Shift Assignments stays in the side menu).
- New shift sits at the end of the Company / Search / Status filter row,
  replacing the Search button; Enter in the search box still searches.
- Company shifts render as a table (Shift, Type, Working hours, Time zone,
  Status) styled like the Employee Directory; no shift is auto-selected.
- A row (click, Enter or Space) opens the standard-width `HrMasterSheet` with
  `HrDetailGroup`/`HrDetailTile` tiles, break policy or weekly rotation,
  availability (status change) and rule history; Copy and Edit rules sit in
  the drawer footer. The editor still opens as the elevated `HrRecordDrawer`.
- Attendance & Leave: the "Daily Attendance" page under the Daily Attendance
  section is labelled "Attendance"; the Overtime / Period close / Payroll
  inputs switcher was removed from the month-end and overtime screens.
- Verification: ESLint (only pre-existing findings), UI theme audit,
  production build, `git diff --check`. Browser check pending.

## 2026-11-05 - Shift Assignments list rows open a detail drawer

- Same pattern as Shifts & Rules: removed "The right shift, for the right
  people and dates" banner with its Refresh and Manage shift rules buttons.
- Company now sits in one filter row with Search / Scope / State, ending with
  New assignment (replaces the Search button; Enter still searches). In
  Employee preview only Company and New assignment show.
- Recorded allocations render as a table (Assigned to + reference, Scope,
  Shift, Effective, State); no allocation is auto-selected.
- A row opens the standard-width `HrMasterSheet`: Assignment tiles, recorded
  reason, identity note, End or cancel form (inline, unchanged validation)
  and allocation history; a Related reference closes the drawer and filters
  the list.
- New shared `HrDetailSection` in `components/hr-detail-tile.tsx`, also used
  by the Shifts & Rules drawer.
- Verification: ESLint (only pre-existing findings), UI theme audit,
  production build, `git diff --check`. Browser check pending.

## 2026-11-05 - Recruitment toolbars, rows and detail drawers

- Candidate Directory: removed Add candidate and its create drawer (only
  entry point; user decision). Company / Search / Status / Search unchanged.
- Recruitment Pipeline: removed the "A clear path from application to
  evaluation" banner and Refresh; Add application replaces Apply filters in
  the toolbar. Stage applies on change; search applies on Enter.
- Interviews & Evaluations: removed the banner and Refresh; Company, Find
  application and Application sit in one row (Search button dropped, Enter
  searches); Previous/Next moved below the application workspace.
- Offer Management: removed the banner and Refresh; Prepare offer replaces
  Apply filters (status applies on change). The Offer register is a table;
  a row opens the standard `HrMasterSheet` with terms/placement tiles,
  exception and acceptance notes, Update offer (inline, same actions),
  generated letter and history; Edit draft terms is in the drawer footer.
- Create Employee from Offer: removed the banner and Refresh; lists all
  offers (new Offer status filter, default All) as rows. Accepted offers
  open the full handoff in the drawer (terms, progress, assignment/hire
  panel, inline Create employee draft); other offers show their summary and
  a link to Offer Management, since the server allows creation only after
  acceptance.
- Shared `model/hr-offer-display.ts` (offer states and money format).
- Verification: ESLint (no new findings; Candidate Directory 6 -> 2), UI
  theme audit, production build, `git diff --check`. Browser check pending.

## 2026-11-05 - Monthly Attendance refresh; pipeline drawer; local DEMO recruitment data

- Monthly Attendance (Attendance & Leave > Month-end & Payroll): removed the
  Refresh button only; heading, filters and data loading unchanged.
- Recruitment Pipeline: application details moved from the inline side panel
  into the standard `HrMasterSheet` drawer (tiles, inline stage update,
  history); no card is auto-selected, so the drawer opens on click.
- Local DEMO data (local DB only, not a migration): `tmp/recruitment-dummy/
seed.ts` (gitignored) creates records through the API repositories with
  audit and fixed idempotency keys (re-runs replay). Company "Nexora R06 UAT
  Company": 1 opening JOP-2026-584261 "Frontend Developer (DEMO)" (open, from
  approved requisition MRQ-2026-0F0133), 4 candidates "(Demo)" with
  @example.com emails, 2 applications (Ayesha Khan, Bilal Raza) at Applied.
  Prerequisites the company lacked were added as DEMO: designation DSG-001,
  banded grade GRD-002 (USD 1500-3000), project DEMO-PRJ-001. The local DB
  was migrated to HR 137 (0136 requisition project column was missing).
- Verification: ESLint (only pre-existing findings), UI theme audit,
  production build, `git diff --check`, repository list reads show the
  records. Browser click-through pending.

## 2026-11-06 - HR138 Project/Location hierarchy; jobs by department; recruitment layouts

- Organisation Structure: Company -> Project -> Location -> Department. Stored
  types are unchanged: `branch` is shown as Project (new codes PRJ-) and
  `division` as Location (new codes LCN-); existing DIV-/BR- codes keep their
  values and counters, so the first new Location in a tenant can be LCN-002.
  Business unit and Warehouse are no longer offered in the Type dropdown;
  existing records still display. Shared rules and labels live in
  `app/features/hr/model/organization-hierarchy.ts` (mirrors the API rule in
  `assertOrganizationParentType`: Location may sit under a Project; Project no
  longer under a Location). "Add child" is hidden on Departments.
- HR138 migration (`packages/db/source-migrations/hr/0138_*`): placement
  coherence ranks branch (Project) above division (Location); requisitions gain
  optional `work_location_id` (own trigger, checked only when set/changed) and
  the business reason may be blank. Rollback steps are in the file header.
- Hierarchy-aware workflows: hire and transfer panels list departments anywhere
  beneath the chosen Project (were direct children only); placement change
  panels order Project/Location/Department and show legacy levels only when
  used; offers derive the Project through a Location and validate by ancestry.
- Cost Centres: Default nominal is an optional dropdown fed by
  `GET /api/v1/hr/cost_centre_nominals` (active, postable, non-bank Finance
  nominals, approved where governed). The server rejects a new/changed nominal
  that is not in that set; existing free-text values stay readable.
- Designations are worded as employee positions; Jobs carry a required
  Department (existing `owning_org_unit_id`), validated server-side as an active
  department of the company. Editing a job without the field keeps it.
- Manpower Requisitions: grouped form (Role / Where the role works / Salary
  range / Requirements); Location from Work Locations with the city from the
  active address profile (`GET /api/v1/hr/requisition_work_locations`); Job type
  is the existing work arrangement (On-site/Hybrid/Remote; Client site only on
  older records); Currency above side-by-side Minimum/Maximum salary; Business
  reason optional with no "Optional" label. "Requested positions" was kept (it
  is the approved headcount cap enforced on Job Openings) and renamed Headcount.
- Job Openings: Positions to fill (shows remaining approved headcount on the
  requisition) and Advertising channels (where it is published; nothing is
  posted automatically); title pre-fills from the requisition.
- Recruitment Pipeline: Candidate and Opening title are dropdowns of active
  candidates and open, unfilled, unexpired openings; nine stages are grouped as
  In progress / Outcome / Closed with clickable count chips; the board wraps
  instead of scrolling sideways; outcome groups appear only when populated.
- Interviews & Evaluations: candidate-wise layout. Left: candidates with their
  applications and stages. Right: candidate header and readiness tiles, every
  interview round as a card (schedule, panel, per-member evaluation status,
  outcome/reschedule/evaluate actions, scorecards), assessments, selection
  readiness and evidence activity. All existing actions and forms unchanged.
- Verification: API/web `tsc`, ESLint (no new findings vs HEAD), unit tests
  (HR suites pass; landing-summary test updated to the new wording),
  repository checks against a throwaway clone of the local DB (19/19: hierarchy
  rules and codes, placement coherence, nominal options and rejection, job
  department, requisition with location and blank reason, application in
  Applied, offer project derivation), UI theme audit, `git diff --check`,
  production build. Pre-existing failures not caused by this batch:
  `tests/contract/openapi.test.ts` path list (already stale) and
  `tests/unit/user-management-components.test.ts`. Browser click-through at
  desktop/tablet/mobile widths and light/dark is pending.

## 2026-11-06 - Add Employee steps, employee record files and one drawer layout

- HR139 (`packages/db/source-migrations/hr/0139_*`): employee documents carry an
  uploaded file (private object storage, `storage_key` never exposed) with file
  name, media type, size and SHA-256; documents stay append-only except one
  audited removal; replacements supersede. New `hr_employee_employment_history`
  (company, position, period, skills, last salary/currency) with tenant RLS.
- API (`server/api/src/modules/hr/employees/employee-records.ts`, routes in the
  HR router, OpenAPI and generated client): employee number preview; draft
  withdraw (delete of an unsubmitted draft, audit kept); contact and emergency
  contact edit (close + replace) and remove; document upload/replace
  (multipart, 10 MB, PDF/HTML/JPEG/PNG/JSON/CSV/text with content checks),
  content download (HTML served with a sandbox CSP) and remove; employment
  history list/create/update/remove. Contacts, emergency contacts and documents
  now accept drafts in the actor's draft company scope (read-only while pending
  approval). Approved employees keep governed profile edits (Personal Data
  Corrections) and cannot be deleted.
- Add Employee (`views/hr-employee-wizard.tsx`): one drawer, five steps (basic,
  contacts, emergency contacts, documents, employment history) with Previous /
  Next; the read-only employee number preview sits at the top; Create saves the
  draft and every entry; partial failures keep the saved draft and the failed
  rows for retry. The same drawer edits drafts (Employee Drafts) and approved
  employees (Employee Directory) with Save changes. `hr-employee-draft-form.tsx`
  and `employeeRecordAreaActions` were removed (no remaining references).
- Employee Directory: compact rows with an Edit icon at the row end; the
  overview drawer no longer shows the five Related records buttons. Employee
  Drafts: Edit and Delete icons at the row end and in the review drawer footer.
- One drawer layout for HR & Payroll (`components/hr-master-sheet.tsx`): one
  width (sm:max-w-2xl) and full height; compact header with the page's section
  name (`HrDrawerSectionProvider` in the shell) and the record name only (the
  description is screen-reader only); one bottom action area without the top
  border. `HrDrawerActions` renders a drawer's action row there (48 rows moved
  across 29 files) and falls back in place outside drawers; submit buttons keep
  submitting their form. `HrDetailTile`/`HrDetailGroup`/`HrDetailList` are now
  vertical label/value rows; Organisation Structure, Cost Centres, Work
  Locations, Employment Setup, Designations, Jobs, Job Grades, Manpower
  Requisitions and Job Openings use them, with Created by / Created / Last
  updated where the API provides them (org units read the creator from the
  audit log).
- Verification: API and web `tsc`, ESLint (new files clean; no new findings in
  changed files vs HEAD), unit tests (new `hr-employee-wizard.test.tsx`: step
  gating, data kept across steps, full Create sequence, partial-failure retry,
  drawer action submit bridge), 22 repository checks against a throwaway clone
  with real MinIO (orphan test objects removed afterwards), UI theme audit,
  `git diff --check`, `api:check`, production build. Pre-existing failures:
  OpenAPI path-list test and `user-management-components.test.ts`. Browser
  click-through at desktop/tablet/mobile and light/dark is pending.

## 2026-11-06 - Organisation & Masters actions live in the record drawer

- Delete is offered only inside a record's detail drawer (Organisation
  Structure, Work Locations, Cost Centres, Employment Setup, Designations, Jobs,
  Job Grades); the listing rows no longer carry delete icons. Delete works for
  active records too: the API deactivates and deletes in one transaction (the
  HR135 database guards still delete only inactive rows), so any remaining
  reference (child units, placements, offers, assignments, leave rules, payroll
  evidence) rolls back and leaves the record unchanged.
- Organisation Structure drawer: "Add location"/"Add department" removed; Edit
  and Delete icons in the footer for every unit. New units are added from the
  toolbar. Employment Setup also offers "+ Add Employment Setup" in its drawer
  footer (`addFromDrawer`).
- Removed helper lines: cost-centre default nominal ("Proposed payroll
  allocation …"), designation and job title helpers, job department hint (kept
  only when no department exists), job-grade currency "Synced from …" (kept for
  errors, no currencies or a retired currency), auto-code hints, work-location
  and employment-setup field helpers, org-structure hierarchy hint.
- Verification: web/API `tsc`, ESLint (no new findings), unit tests, 6
  repository delete checks against a throwaway clone (active leaf delete,
  parent refused and unchanged, in-use employment setup refused and unchanged),
  UI theme audit, `git diff --check`, production build. Browser check pending.

## 2026-11-06 - Recruitment edits, candidate/pipeline/interview drawers, four-step employee form

- API (`server/api/src/modules/hr/recruitment-records.ts`, shared
  `shared/audited-write.ts`): requisition edit (draft only), state moves
  (Draft↔Submitted, Approved→Cancelled when no active openings,
  Rejected/Cancelled→Draft; Approve/Reject keep the independent approver) and
  delete (draft/rejected/cancelled without openings); job opening edit with any
  state, including reopening a cancelled opening (the opening trigger re-checks
  approved headcount), and delete without applications; candidate edit
  (including Active/Deactivated) and delete without applications. Employees:
  direct status moves between Active/Probation/Confirmed/Suspended (status
  history + audit; exits stay in the lifecycle workflow) and soft delete
  (inactive, hidden from the directory) refused when payroll history exists.
- Requisitions and Job Openings drawers: Edit and Delete icons in the footer;
  Edit includes Status. Candidate Directory: All records / Active / Deactivated
  filter, detail rows, Deactivate/Edit/Delete in the footer, no row icons.
- Recruitment Pipeline: stage filter row and an aligned table instead of
  grouped cards; the application drawer shows detail rows, stage changes via
  Edit (notes optional). Add application setup alert is a one-line heading.
- Interviews & Evaluations: full-width candidate rows; the interview record
  (rounds, evaluations, assessments, readiness, activity) opens in the drawer.
- Prepare Offer: the bordered card, header and helper notes are gone; context
  is shown as detail rows.
- Employee form: four optional steps (Basic, Contact incl. emergency contacts,
  Documents, Employment history); only first/last name are needed to Create;
  approved employees get a Status field. Employee Directory rows have no icons;
  Edit and Delete sit in the drawer footer. Add Employee lists the company's
  added employees with "+ Add Employee"; the new employee opens in its drawer.
  Employment Setup no longer offers Add inside its drawer.
- Verification: API/web `tsc`, ESLint (no new findings), unit tests (wizard
  tests updated to four optional steps), 13 repository checks against a
  throwaway clone (draft edit, state moves and refusals, delete rules, reopening
  the cancelled DEMO opening, candidate deactivate/reactivate/delete, employee
  status moves and soft delete), `api:check`, UI theme audit, `git diff
--check`, production build. Browser check pending.

## 2026-11-10 - HR detail rows borderless; form fields top-aligned

- `HrDetailTile` (app/features/hr/components/hr-detail-tile.tsx) no longer
  draws a dashed separator between label/value rows; no replacement border.
- Every grid-based field label/wrapper in app/features/hr now carries
  `content-start`, so a field without a hint/error no longer drifts down next
  to one that has it (e.g. Headcount / Target start on manpower requisitions).
  Applies to the shared `Field` in hr-workspace-controls.tsx and the inline
  labels across 50 HR & Payroll views/components.
- Verification: UI theme audit, `git diff --check`, production build.
  Browser check pending.
- Field helper text removed from HR forms (no replacement): Job Openings
  (Positions to fill, Advertising channels), Manpower Requisitions (Headcount,
  Work location), Recruitment Pipeline (Candidate, Job opening) and the
  employee form (File, End date, Skills; `Field` lost its `hint` prop).
  Kept: validation errors, conditional notices (e.g. no departments yet,
  missing permission), drawer descriptions, delete confirmations, and data
  hints on detail tiles/metrics. Headcount over-limit validation unchanged.

## 2026-11-10 - Add Employee drawer layout

- hr-employee-wizard.tsx: the add/edit sub-forms are no longer `<fieldset>`s with
  a floated `<legend>` (the legend took a grid cell, leaving gaps beside Type and
  under Add contact, and the tinted rounded box is gone). Each step is a titled
  section with a count, saved rows (type icon, Primary / Not saved pills), then a
  plain "Add …" heading and a two-column grid in which every row is filled.
- Contacts: Type is a Phone / Email radio switch beside Usage; the Primary
  checkbox and Add button share the last row. Same pattern for emergency
  contacts, documents (single tinted file row) and previous employment
  (currency + amount joined as one Previous salary field beside Skills; button
  renamed "Add previous employment").
- Basic information: Company and Joining date share the first row. Employee
  number is a read-only chip instead of a disabled input. Stepper has a
  connecting progress line. Native selects now match Input height (h-10).
- No "Optional" markers or helper lines were added. Steps, fields, validation,
  permissions, save/create flow and footer actions are unchanged.
- Verification: wizard unit tests (4/4, updated for the chip, joined salary
  field and button name), tsc, ESLint, UI theme audit, `git diff --check`,
  production build. Browser check pending.

## 2026-11-10 - Explanatory paragraphs removed across HR & Payroll

- Removed ~140 always-visible explanatory/rule paragraphs from HR & Payroll
  forms, drawers, panels and section intros (e.g. the Add shift assignment
  priority note and interval rules), plus fixed dialog-only explanations
  (offer send/approve, statutory override/revocation/EOBI/reviewer notes,
  settlement line source notes, country-default note). No replacement text.
- Kept on purpose: one-line page subtitles under page titles, prototype/demo
  labels, permission and missing-setup notices, empty states, list-limit
  notices ("showing first N"), legacy-record notices, blockers, the 1–5 rating
  scale legend, the formula syntax example, the minor-currency-units entry
  instruction, and live data lines. Timezone notes shortened to "Times in …".
- Verification: tsc, ESLint (no new findings; one now-unused import removed),
  unit tests 1103/1105 (2 failing in user-management-components, outside HR and
  untouched), UI theme audit, `git diff --check`, production build. Browser
  check pending.

## 2026-11-10 - Employee Approvals: type dropdown, row-click drawers

- Employee Approvals now opens directly (the shell imports
  `HrEmployeeApprovalsWorkspace`); the "Personal data corrections" tab and the
  `HrPeopleApprovalsWorkspace` wrapper were removed. `HrPersonalCorrections`
  itself is unchanged and still used for employee self-service in Benefits;
  its `mode="review"` (HR review queue) currently has no menu entry.
- The seven approval queues moved from a three-column button grid into an
  "Approval type" dropdown (shadcn `DropdownMenu` radio items, grouped as
  Joining / Movements / Reporting & placement, with pending counts) beside the
  Company select. The workspace and per-panel Refresh buttons were removed;
  queues and counts still reload after each decision.
- New `app/features/hr/components/hr-clickable-row.tsx`: a table row that
  opens the review drawer on click or Enter/Space. Used by the draft queue and
  all six panels; the Review button column was dropped. The organisation
  placement panel's "Pending request" select became the same table.
- Verification: tsc, ESLint (no new findings; the 3 existing findings in the
  workspace are unchanged), UI theme audit, `git diff --check`, production
  build. Browser check pending (needs a signed-in session).

## 2026-11-10 - Add Employee stepper matches the approved mockup

- Native `<button>`s are not reset by Tailwind here (no preflight), and an
  unlayered legacy rule `button, input, select, textarea { font: inherit; }`
  beats layered utilities. The step buttons therefore showed the browser's grey
  outset button and ignored `text-xs`/`font-semibold`. Fixed with explicit
  `appearance-none border-0 bg-transparent p-0` and `!` on font size/weight
  (same for the Phone/Email switch).
- Steps sit in a full-width band (rules above and below), 30px circles, filled
  amber + tick when done, ring on current, 12px single-line labels, bold current.
  Currency half of Previous salary widened so "Currency" is not clipped.
- Verification: rendered the real component (jsdom dump) with the built CSS in
  Edge at drawer width, dark theme, steps 2 and 4; wizard tests 4/4, tsc, ESLint,
  UI theme audit, `git diff --check`, production build. Evidence PNGs in
  tmp/stepper-check/ (gitignored).

## 2026-11-10 - Workforce & Insights: HR, Finance/Payroll and Positions layouts

- New `app/features/hr/components/hr-stat-tile.tsx`: `HrStatTile` (compact
  KPI tile, optional icon/link), `HrInsightHeader` (eyebrow + text-xl title)
  and `HrCompanySelect`. Replaces the three local `Metric` cards / large
  headers.
- HR Dashboard: title reduced from text-3xl, gradient header, subtitle, Live
  badge and Refresh removed; six compact tiles in one row on desktop.
  Workforce composition is now a stacked series-colour bar with a legend
  (count and %), and both bottom cards share one height. The People /
  Recruitment / Organisation & Masters shortcut buttons were removed (they
  duplicate the sidebar). Action centre rows show a count pill.
- Finance & Payroll Dashboard: "Authoritative read model" alert, subtitle,
  Live badge and Refresh removed. Latest period is a full-width 4-column
  summary; period history is a full-width table with status pills, Run
  number, Deductions column and confirmed-payment counts. Closed periods use
  a neutral pill.
- Sample history: `app/features/hr/model/finance-payroll-sample.ts` (6 PKR
  periods May-Oct 2026) is shown only when `NODE_ENV === "development"` and
  the company has no real periods, with a "Sample data" pill. Never sent to
  the API and inert in production builds. Remove once demo periods are seeded
  through the governed payroll workflow.
- Positions & Organisation: "Current effective workforce positions" alert,
  Search/Clear/Refresh buttons removed; the search box filters as you type
  (350 ms debounce, same API search). Compact tiles.
- Verification: tsc, ESLint (no new findings; one existing label finding in
  Positions fixed), UI theme audit, `git diff --check`, production build.
  Browser check pending (needs a signed-in session).

## 2026-11-10 - Shifts & Rules list and drawer actions

- hr-shifts-workspace.tsx: "Shift code" is now the first list column (mono,
  no-wrap); the Shift column shows the name only, so rows are one line and the
  table minimum width dropped (min-w-200 -> min-w-180).
- Drawer: "Copy to new shift" removed; the Availability section (status change
  reason textarea + Deactivate/Reactivate) removed. A direct Deactivate
  (Reactivate for deactivated shifts) button sits next to the Edit icon, as in
  Employment Setup. The API still requires a reason (min 8), so the button
  sends a fixed audit reason "Deactivated from Shifts & Rules." /
  "Reactivated from Shifts & Rules."; actor and time are recorded server-side,
  and server-side blocks (current/future assignments, rotations) still apply.
- Status filter options: All / Active / Deactivated; list badge reads
  "Deactivated" for inactive shifts. The copy editor path remains in code but
  is no longer reachable from the UI.
- Verification: rendered list and drawer (jsdom dump + built CSS in Edge, dark),
  tsc, ESLint (no new findings), UI theme audit, `git diff --check`, production
  build. No unit tests cover this workspace.

## 2026-11-10 - Status categories and one-row toolbars (Shifts, Leave)

- HrMasterStatusFilter (shared All records / Active / Deactivated buttons) now
  accepts optional `options`/`label`; default behaviour unchanged for Masters.
- Shifts & Rules: Status dropdown replaced by HrMasterStatusFilter beneath the
  toolbar (default Active, like Masters); toolbar uses the Masters layout
  (Company | Search | New shift).
- Leave Types / Leave Balances / Leave Request / Leave Approval: the shared top
  panel ("As of date" + Refresh) removed; each page has one toolbar row
  (Company | Search, applied as you type | page action). Data is read as of
  today (deep-link `as_of` still honoured). Search buttons and the separate
  "Leave balance control" heading removed.
- Leave Types: All records / Active / Deactivated beneath the toolbar (default
  Active). The API has no status filter, so the list loads 50 per page and is
  filtered on the page.
- Leave Request / Approval: workflow status filter moved from a dropdown into
  the same button row (All, Draft, Pending manager, Pending HR, Approved,
  Rejected, Cancelled). Balances have no status, so no category row.
- Verification: rendered pages (jsdom + built CSS in Edge, dark), tsc, ESLint
  (no new findings), unit tests 1103/1105 (2 pre-existing user-management
  failures), UI theme audit, `git diff --check`, production build.

## 2026-11-10 - Workforce & Insights redesign (from the reviewed artifact)

- API (compatible addition): `HrDashboardSummary.recent_joiner_list` (max 8,
  newest first, current assignments joined in the last 90 days; employee,
  number, designation, department, joined_on). Contract, repository query,
  `openapi-v1.json` and router unit-test fixture updated together; tenant and
  company scope unchanged (same `hr.employee.read` read).
- HR Dashboard: status composition is one aligned bar per status
  (`HrInlineBar`, brand ink, count + %) instead of a stacked multi-colour bar
  (the series tokens fail CVD checks as a categorical set). Action-centre rows
  carry a one-line note. New "Recent joiners" table.
- Finance & Payroll: the eight KPI cards were replaced by
  `hr-finance-payroll-panels.tsx` — latest-period panel (gross / deductions /
  net, 4-step progress: Calculated, Approved, Journal posted, Paid), a
  "Payroll health" list (salary coverage bar, review/journal/payment queues,
  period count) and a single-series net payroll trend (bars from zero,
  hover/focus tooltip; the history table is its table view).
- Positions & Organisation: header with title, search and company; tiles with
  icons; department distribution is an aligned table (bar, people, share,
  jobs, managers) whose rows filter the register (removable chip); register
  rows open an `HrMasterSheet` drawer with an "Open employee record" action.
  Dev-only sample (`model/positions-organization-sample.ts`, 18 rows) shows
  when a company has no current assignments and no search is applied.
- `hr-approval-queue-row.tsx` renamed to `hr-clickable-row.tsx`
  (`HrClickableRow`), now also used by Positions & Organisation.
- Verification: tsc, ESLint (no new findings), HR router unit tests 39/39,
  contract tests 16/17 (the failing openapi path-list assertion expects 203
  paths vs 342 and predates this change; the snapshot file itself matches),
  `api:check`, UI theme audit, `git diff --check`, production build. Browser
  check pending (needs a signed-in session; restart the API to load the
  rebuilt contracts).

## 2026-11-10 - Refresh buttons removed across HR & Payroll

- Removed every manual Refresh button in HR & Payroll views: attendance
  completion, attendance corrections, daily attendance, employee directory,
  employee drafts, employee record, employment policy upgrades, job openings,
  lifecycle cases, payroll (records, runs, run comparison, journal, payment,
  payslips, statutory/localization setup, overtime setup), performance,
  settlement leave evidence and the HR reporting header.
- Company scope, Benefits, Learning, Personal corrections and Report
  governance kept their button only for the load-error case, labelled Retry,
  so a failed load can still recover without reloading the page.
- Data still reloads after every save/decision (the internal revision keys
  are unchanged). `HrPayrollRunComparison` lost its unused `onRefresh` prop.
- Not changed: the Add Employee "Replace file" icon button and the shared
  non-HR prototype dashboard template in `app/shell/prototype-content.tsx`.
- Verification: tsc, ESLint (no unused symbols), UI theme audit,
  `git diff --check`, production build. Browser check pending.

## 2026-11-10 - Shift Assignments and Leave pages: rows, drawers, filters

- Shift Assignments: scope labels show Project (department) and Location
  (branch); stored API values unchanged. Reference is the first column and rows
  are one line. State dropdown replaced by All records / Active / Deactivated
  (Active = active + scheduled, Deactivated = ended + cancelled, filtered on the
  loaded page). Employee preview removed (component deleted).
- Leave Types: one table row per type (code, name, pay, entitlement, approval,
  status). Row opens a drawer with the policy; footer has Deactivate/Activate
  (one click, fixed audit reason) and the Edit icon (new policy version
  editor). "New policy version" button, inline header and "Close editor"
  removed. Add form uses two columns (name full width).
- Leave Balances: one table row per employee/leave type; "Open ledger" and the
  inline ledger panel removed. Row opens a drawer with balance + ledger entries;
  footer has Create leave request and Post balance entry (form opens in the
  same drawer). Ledger postings stay immutable (no edit/delete).
- Add Leave Request: "Back to requests" and "View leave policies" removed;
  fields two per row.
- Leave Request / Leave Approval: status is a dropdown in the toolbar row
  (company and search narrowed); requests are table rows; review opens in a
  drawer with workflow actions in the footer and the decision form in the same
  drawer. A draft's cancel action is shown as a delete (trash) icon.
- Not supported by the API (left out): delete for leave types, edit/delete of
  balance postings, edit of saved leave drafts.
- Verification: rendered all pages and drawers (jsdom + built CSS in Edge,
  dark), tsc, ESLint (no new findings), unit tests 1103/1105 (2 pre-existing
  user-management failures), UI theme audit, `git diff --check`, production
  build.
- Leave Balances drawer (follow-up): "Create leave request" shortcut removed;
  "Post balance entry" is now the Edit (pencil) icon labelled "Adjust balance",
  opening the same posting form. User chose no delete icon: ledger lines stay
  immutable and corrections are adjustment postings.

## 2026-11-10 - Daily Attendance, Attendance Corrections and Overtime cleanup

- Daily Attendance: removed the "A clear view of every working day" banner,
  the Search/Clear buttons (search filters as you type, 350 ms) and the four
  count cards. The record drawer footer has an Edit icon ("Correct this day",
  needs `hr.attendance.correction.create`) that opens Attendance Corrections
  with a new correction pre-filled for that employee and date
  (`{"new_correction": {...}}` page reference). No Delete icon: daily rows are
  derived from shifts and raw punches, which are never deleted.
- Attendance Corrections: removed the "Correct the day. Preserve the
  evidence." banner, the Search/Clear buttons (live search) and the four
  cards; "New correction" now sits at the end of the filter row. The editor's
  "Close editor" and "Cancel editing" buttons and duplicate heading were
  removed (the drawer's close icon remains).
- Overtime: the "Operational rules" button and drawer were removed (rule
  creation is no longer reachable from this screen). "New overtime request"
  moved into the company / attendance month row. Requests open in a record
  drawer on click; footer has an Edit icon (own draft only) and a Delete icon
  (cancel, reason required, server `cancel` action) plus the workflow actions.
  No Close buttons remain; decisions are confirmed inline in the drawer.
- API (additive): `POST /api/v1/hr/attendance_overtime/{id}/replace`
  (`ReplaceHrOvertimeRequest`) and `HrOvertimeDetail.can_edit`. Overtime terms
  are immutable in the database (`guard_hr_overtime_workflow`), so editing
  cancels the draft and creates the corrected draft in one transaction under
  the same idempotency, period-lock, evidence-hash and `hr.attendance.overtime.create`
  checks; both steps are written to the request history and audit log. Contract,
  OpenAPI (`openapi-v1.json`), generated client, HR client and a router unit
  test were updated together.
- Verification: tsc (web and API), ESLint (no new findings vs HEAD), HR router
  unit tests 40/40, `api:check`, UI theme audit, `git diff --check`,
  production build. Not yet run: API integration test against PostgreSQL for
  the replace flow, and a browser check (restart the API first).

## 2026-11-10 - Month-end payroll: Monthly Attendance, Attendance Closure, Payroll Inputs

- Monthly Attendance: removed the "Every day, one connected monthly view"
  banner, Search/Clear buttons (search filters as you type) and the four
  totals cards. The employee drawer footer has "Close attendance period"
  (needs `hr.attendance.period.read`), which opens Attendance Closure for the
  same company and month, where the period is processed and locked.
- Attendance Closure / Payroll Inputs (`CloseAndInputs`): the large period
  panel (description, four metric cards, action buttons) became
  `AttendancePeriodBar` - one row with month, status pill, employees,
  exceptions, version and processed/locked date, plus the next action. Clicking
  it opens the period drawer (`AttendancePeriodDetails`) whose footer holds the
  Open / Process review / Lock actions; the reason form is confirmed inline
  (no separate action drawer, no Cancel button). "Process / refresh review"
  is now "Process review".
- The expandable month-end employee cards became `AttendanceEmployeeTable`
  rows (covered, paid, unpaid, leave, overtime, corrections, status); a row
  opens `AttendanceEmployeeDetails` in a drawer: totals strip, month tiles,
  daily trace table with per-day link to Daily Attendance, linked records and
  the evidence hash.
- `History` (hr-workspace-controls) is now an always-visible vertical timeline
  (action, date/time, actor, reason, override note). It is shared, so the
  Overtime, leave and personal-leave drawers use the same design.
- New file `app/features/hr/components/hr-attendance-month-end.tsx`; the old
  `DailyTrace` / `EmployeeInputs` in the completion workspace were removed.
- Verification: tsc, ESLint (no new findings vs HEAD), UI theme audit,
  `git diff --check`, production build. Browser check pending.

## 2026-11-10 - Drawer Cancel buttons, employee lists, month-end screens

- Removed drawer "Cancel" buttons that only closed the drawer (X remains):
  candidates, configured masters, employee wizard, interviews, job grades,
  job openings editor, lifecycle policies, manpower requisitions, master
  catalogue, offers, organisation structure, performance contribution and
  decision, recruitment pipeline editor, shift assignments, shifts, leave
  balance posting, finance journals drawer. Kept: confirmation dialogs,
  cancel-record actions (e.g. job opening "Cancel"), in-drawer step resets
  (pipeline stage edit, security user-detail modes), full-page banking forms.
- Add Employee / Employee Drafts (shared list): single-line rows (number,
  name, work email, joined, created); row click opens the drawer; Review/Edit/
  Delete row icons removed (Edit/Delete stay in the drawer footer).
- Employee Approvals: single-line rows; drawer uses HrDetailSummary +
  HrDetailGroup/HrDetailTile (same as drafts); Super-admin override warning
  removed from this drawer (display only; the independent-approver notice and
  approval rules are unchanged).
- Monthly Attendance: employee month opens in a centred Dialog with blurred
  overlay and the top X; "Close attendance period" footer button removed.
- Attendance Period Close: period bar button reset (appearance/border/bg,
  text-foreground) so its text follows the theme; "Open period" removed from
  the bar (still available in the period drawer). Payroll Inputs: "Go to
  attendance closure" removed.
- Verification: rendered drafts list, monthly modal, period bar (light/dark)
  with built CSS in Edge; tsc, ESLint (no new unused findings), unit tests
  1104/1106 (2 pre-existing user-management failures), production build.

## 2026-11-10 - HR140 Location -> Project -> Department

- Organisation Structure now reads Company -> Location -> Project ->
  Department (stored types unchanged: `division` = Location, `branch` =
  Project). "Add organization unit" asks only for a name for a Location; a
  Project also needs a Location; a Department needs a Location and then a
  Project filtered to that Location. The parent is derived from those picks.
- API `assertOrganizationParentType`: Location under company (or legacy
  business unit), Project under Location, Department under Project. Edits that
  keep the current parent are not re-checked, so units placed under the
  earlier order can still be renamed; moving them must follow the new order.
- HR140 migration: placement coherence ranks Location above Project; holiday
  and requisition branch checks accept a Project anywhere in the company.
- Verification: `tsc` (API), `npm run build:web`, HR unit tests (57/57),
  theme audit `--check`, migration applied locally (hr 140). Browser
  click-through of the new form not yet recorded.

## 2026-11-10 - Leave Requests / Leave Approval split

- Leave Requests: filter pills All / Draft / Submitted (shared
  `HrMasterStatusFilter`); Add Leave Request lives only here. The editor's
  Submit saves the draft, re-reads it for its version and evidence hash, then
  runs the existing `submit` action; "Save as draft" keeps it as a draft. If
  submission is refused, the saved draft reopens. The drawer offers only
  Submit / Cancel request / Delete draft.
- Leave Approval: lists every submitted request (`submitted_only=true`, i.e.
  `submitted_by is not null`) with pills All / Pending by Manager / Pending by
  HR / Approved / Rejected / Cancelled. The drawer footer offers Approve /
  Reject (and Cancel approved leave) only when the server's
  `allowed_actions` include them; manager -> HR ordering, actor separation and
  permissions are unchanged server rules. No Add action on this page.
- Contract: `hrLeaveRequestQuerySchema.submitted_only` (default false),
  OpenAPI parameter and `openapi-v1.json` snapshot updated.
- Verification: app + API `tsc`, HR unit tests (93/93), OpenAPI snapshot
  match, `build:web`, theme audit `--check`. Not yet run: leave integration
  tests (need the 55433 test database) and a browser click-through.

## 2026-11-10 - Leave Pending status; offer workflow Draft -> Approved -> Employee

- Leave Approval: pills Pending / Approved / Rejected (default Pending);
  `status=pending` covers both server stages (manager -> HR routing is
  unchanged). Cancelled requests are excluded from both leave lists
  (`exclude_cancelled`). Drawer footer: Approve / Reject / Keep pending.
  Leave Requests keeps All / Draft / Submitted; requesters no longer cancel
  submitted requests (Delete draft remains).
- Offers: statuses Draft, Submitted, Approved, Rejected, Withdrawn. Server
  transitions: submit (draft), approve / reject_approval (submitted),
  withdraw (draft/submitted/approved, refused once an employee exists).
  generate / record_sent / accept / decline / expire are refused; earlier
  records keep their stored state and show under All. Approved offers (and
  converted ones) reserve opening headcount.
- Offer Management: filter pills; Prepare offer lists real applications at
  Selected ("candidate · opening · reference") and shows server blockers;
  drawer footer actions Edit / Submit / Approve / Reject / Withdraw /
  Create employee (opens Create Employee from Offer on that offer).
- Create Employee from Offer: Approved offers only (legacy Accepted still
  convert); one "Create employee" action (automatic number, generated
  reason, no re-entry); duplicate conversion refused by the existing
  handoff uniqueness.
- Employee Directory: employees created from an offer are listed as Draft
  (`source: "offer"`) with the offer's designation, department, job title
  and salary (salary only with `hr.payroll.salary.read`) until their hire
  produces an active assignment; Edit opens the draft wizard.
- Demo data (local only, `tmp/` is ignored): `tmp/demo/seed-recruitment-offers.sql`
  creates five Selected demo applications with one offer per status.
  `tmp/demo/offer-flow-smoke.ts` runs prepare -> submit -> approve ->
  create employee -> directory/duplicate/withdraw checks against the
  local database (passed; it used the super-admin approval override).
- Verification: app + API `tsc`, HR unit tests 93/93, OpenAPI snapshot,
  `build:web`, theme audit. Not run: integration tests (55433 test DB) and
  a browser click-through.

## 2026-11-10 — Offer pages split by status, compact offer rows

- Offer Management shows only offers being prepared: filters All / Draft /
  Submitted (All = draft + submitted, server `stage=preparation`).
- Create Employee from Offer shows only decided offers: filters All /
  Approved / Rejected / Withdrawn (All = every state after submitted,
  including earlier generated/sent/accepted records; `stage=decided`).
  The page still opens on Approved.
- Prepare offer lists only Selected applications without an open or
  approved offer (`available_for_offer=true`, the same rule as the server
  blocker), so the "offer already exists" blocker no longer appears for
  candidates already offered.
- Both offer tables are denser: `px-3 py-1.5` cells, candidate and offer
  reference on one line, narrower minimum width.
- Contract/OpenAPI: `stage` on `listHrOffers`, `available_for_offer` on
  `listHrApplications`; snapshot regenerated. Both optional and backward
  compatible.
- Verification: contracts build, app + API `tsc`, `build:web`,
  `git diff --check`, theme audit --check, and a repository check against
  the local database (`tmp/demo/offer-filters-smoke.ts`). Not run: browser
  click-through.

## 2026-11-10 — Joining & Approvals filters, Add Employee placement, recruitment filters

- Employee Drafts (Joining & Approvals and Add Employee pages): filters All /
  Draft / Submitted (`status` on `listHrEmployeeDrafts`, default `draft` for
  older callers). Submitted = `pending_approval`; those rows open read-only
  (no Edit / Delete / Submit). Status column added.
- Approvals > Employee drafts: filters All / Approved / Rejected (`state` on
  `listHrEmployeeDraftApprovals`; default `pending` keeps the queue counts).
  All includes pending items, listed first. Decided approvals open read-only
  with the decision, time and reason. Other approval types are unchanged.
- Add Employee, Basic information: Location (organisation unit `division`)
  and Project (`branch`) dropdowns from Organisation Structure. Projects are
  narrowed to the chosen location; choosing a project fills its location.
  Stored on `hr_employee_draft_scope.location_id/project_id` (migration HR143,
  additive, validated by the scope trigger and the repository: active units
  in the company, project under the location). Shown in the draft drawer.
- Manpower Requisitions: State dropdown replaced by All / Approved / Rejected
  pills that reload immediately. All still lists drafts and submitted
  requisitions so they remain reachable for editing and submission.
- Job Openings: All / Open / On hold / Closed pills under the Company /
  Create opening row (client-side; All hides cancelled openings). The Cancel
  action and the Cancelled editor option were removed for live openings.
- Known pre-existing issue (not changed): resubmitting a rejected employee
  draft fails because `hr_employee_draft_approval` is unique per employee.
- Verification: HR143 applied locally, contracts build, app + API `tsc`,
  `build:web`, `git diff --check`, theme audit, unit tests 1104/1106 (two
  pre-existing user-management failures), wizard test extended for
  Location/Project, repository smoke `tmp/demo/joining-filters-smoke.ts`.
  Not run: browser click-through, integration tests.

## 2026-11-10 — Pay Design pages simplified, optional structure fields and reasons

- Pay Components, Salary Structures and Salary Revisions keep only the
  Company / Payroll month / Search toolbar and the records: the page heading,
  workspace notices and the three summary cards are hidden on these pages
  (other Payroll pages are unchanged).
- Pay Components: the overtime setup is shown directly (no collapsible) and
  renamed for clarity — "Overtime pay", tabs "Overtime policies" / "Employee
  assignments", buttons "New overtime policy" / "Assign employee to policy";
  "New Component" became "New pay component". Statutory setup stays a
  collapsible section.
- Record editor: the "Close editor" header and the "Close details" button are
  removed (the drawer's own close remains); helper text removed; Save is
  right-aligned.
- New Structure: every field optional (contract + server). A blank name uses
  the automatic code, currency may be empty, rows without a component are
  dropped, a fixed component defaults to 0 and a formula component to its own
  formula.
- Reason is optional for every Payroll record create/action and for overtime
  policies/assignments (no "Optional" label). When blank the server records a
  standard reason (e.g. "Salary structure created.", "Approved."), so audit
  events stay non-blank. Migration HR145 relaxes
  `hr_payroll_workspace_event_reason_check` from 5 to 1 character (applied
  locally as a direct ALTER because HR144 from parallel work is not yet in the
  ledger; the runner applies HR145 normally after HR144).
- OpenAPI snapshot not regenerated in this batch: `openapi-v1.json` currently
  also carries uncommitted parallel work; regenerate it once that lands.
- Verification: contracts build, app + API `tsc`, `build:web`, theme audit,
  unit tests 1104/1106 (two pre-existing user-management failures), and a
  rolled-back repository check (`tmp/demo/payroll-optional-smoke.ts`: empty
  structure saved as SAL-001 with a standard audit reason). Not run: browser
  click-through, integration tests.

## 2026-11-10 — Payroll area: compact pages, drawers, codes and policies

- All Payroll pages open under the section tabs only: the second page title,
  status chip and description (`PageIntro`) were removed for payroll pages.
- Pay Components / Salary Structures / Salary Revisions / Payroll Inputs /
  Loans: toolbar (Company, Payroll month, Search) and records only — no
  heading, notices or summary cards; "Locked attendance inputs" removed from
  Payroll Inputs (New Adjustment kept). Codes for new pay components (PAY-),
  structures (SAL-) and loans (LN-) are shown immediately and read-only from
  a new `code_previews` field on the payroll options API (final code still
  reserved transactionally on save). Salary revision currency is read-only,
  taken from the chosen structure.
- Payroll Runs / Review & Approval: toolbar adds a search; no heading or metric
  cards; Attendance close / Statutory setup / Salary authorities shortcuts
  removed (the blocking list itself stays). "Payroll policy" is the primary
  (yellow) action and opens a drawer; policies are listed in a compact table;
  a policy opens in the drawer with Edit / Delete at the bottom. Employee
  results are a compact table; the calculation evidence opens in the drawer.
  All action buttons sit at the bottom of their drawers; reason optional.
- Payroll policies: new run actions `policy_update` / `policy_delete`, allowed
  only while no payroll period uses the policy (server check under the company
  payroll lock; migration HR146 narrows `protect_governed_payroll_policy` to
  used policies). Policies report `in_use`. Run action reasons are optional
  with standard audit reasons.
- Payroll Journal: shortcuts and four cards removed; one-row table (the API
  returns one journal per company/month) with All / Pending / Approved /
  Rejected pills (client-side: Pending = preview/prepared, Approved =
  accepted/posted); drawer footer offers the server-allowed prepare / accept /
  reject / post actions. No edit/delete exists for journals in the backend.
- Payment Batch: cards, Open Payroll Journal, Employee Salary Payments section
  and Audit History removed; Bank Payments kept; one-row table opening the
  drawer with server-allowed prepare / approve / reject and per-employee bank
  confirmation. No edit/delete exists for payment batches in the backend.
- Payslips: Company / Payroll month / Search / Publication status in one row,
  cards removed, compact table opening a drawer (download/print at bottom).
- Verification: contracts build, app + API `tsc`, eslint on changed files,
  `build:web`, theme audit, unit tests 1110/1112 (two pre-existing
  user-management failures), HR146 trigger check in a rolled-back transaction.
  Not run: browser click-through; full policy create/edit/delete through the
  API (the local company has no liability account).

## 2026-11-11 — HR landing view toggle beside the page title

- `app/features/hr/components/hr-landing.tsx`: the card/list view toggle now
  sits on the same row as the page title (right-aligned) instead of on its own
  row, removing the empty band above the first numbered section. Applies to
  every `HrLandingPage` (Organisation & Masters, People, Recruitment,
  Operations). Toggle is hidden while the session loads or when signed out,
  as before. `organisation-masters-demo.tsx` (demo route) left unchanged.
- Verification: `git diff --check`, app `tsc`, `build:web`, theme audit
  `--write`/`--check` passed. Not run: browser screenshot at narrow widths.

## 2026-11-11 — One row height for HR & Payroll tables

- Standard (from the Organisation & Masters sheets): `text-sm` table, `px-4 py-3`
  cells. Defined in `app/features/hr/components/hr-table.ts` (`hrCell`,
  `hrDataTableClass`).
- 28 HR files normalized: per-cell `py-1.5/py-2/py-2.5/py-4/p-3` → `py-3`,
  `px-2/px-3/px-5` → `px-4`; shared `th`/`td` constants in payroll runs,
  journal, payslips, attendance month-end and positions updated the same way;
  one `text-[13px]` table → `text-sm`. Reporting `reportTableClass` cells
  changed from fixed `h-9`/`h-11` + `px-2.5` to `px-4 py-3`.
- 28 HR tables moved off legacy `nx-data-table` (11px text, 11/12px padding)
  to `hrDataTableClass` (attendance, lifecycle, master, payroll screens).
  `nx-data-table` CSS retained: banking, commerce and shared shell
  (`prototype-content.tsx`) still use it.
- Intentional exceptions: empty-state rows keep `py-6/8/10`; the 31-day
  attendance calendar grid (`hr-attendance-screens.tsx`) stays dense; edge
  insets `sm:pl-5/sm:pr-5` kept; `organisation-masters-demo.tsx` untouched;
  generic shell/shared tables (`prototype-content.tsx`, `module-views.tsx`)
  are cross-module and unchanged.
- Verification: `git diff --check`, app `tsc`, `build:web`, theme audit
  `--write/--check` passed; eslint on changed files shows only pre-existing
  findings (hooks/labels/unused `HrNotice`). Compiled CSS confirmed to contain
  the descendant variants. Not run: browser screenshots per screen.

## 2026-11-11 — Search + 15-row pages; themed native dropdowns

- New `app/features/hr/components/hr-list-controls.tsx`: `HR_PAGE_SIZE = 15`,
  `matchesSearch`, `useHrPage` (client-side page that resets on search/filter/
  company change), `HrPagination` ("16–30 of 42", Previous/Next, hidden at ≤15),
  `HrSearchField`.
- Organisation Structure (`hr-organization-structure-sheet-workspace.tsx`):
  search toolbar (name, code, unit type) beside "+ Add organization unit";
  matches keep their ancestors visible; top-level branches paged 15 at a time.
- Job Openings: search (reference, title, requisition, channels, closing,
  state) beside "+ Create opening"; table paged at 15.
- Employee Approvals: search beside the Approval type dropdown, passed to the
  drafts table and all six panels (hire, transfer, promotion, manager,
  work location, organisation placement) via a new optional `search` prop;
  each paged at 15. Lists still load up to 50 records from the API (unchanged),
  so search/paging cover those loaded records.
- Dropdowns: `app/globals.css` gives every native single `<select>` the
  customizable-select look (`appearance: base-select`) matching the Approval
  type menu — popover panel, rounded rows, accent hover, trailing check,
  chevron that flips; hover/open borders primary. Native values, keyboard,
  validation and change events are unchanged. Gated by `@supports`; Firefox/
  Safari keep native lists. Applies app-wide (344 selects). Closed-control
  styling from component classes still wins.
- Verification: `git diff --check`, app `tsc`, `build:web`, theme audit
  `--write/--check` (back to baseline 1 literal line) passed; eslint on
  changed files shows only pre-existing findings. Edge 157 screenshots of the
  open picker in light and dark confirmed; select heights identical with and
  without base-select. Not run: signed-in click-through of the three pages.

## 2026-11-11 — Pipeline stage filters; payroll toolbar actions

- Recruitment Pipeline: stage pills and the Stage dropdown now offer only
  All / Selected / Rejected / Withdrawn (`filterStages`). Row badges and the
  "Stage change" drawer still use the full workflow stages.
- Payroll workspace (`hr-payroll-workspace.tsx`, used by Payroll Inputs and
  the other payroll record sections): the "New …" button moved into the
  month/search toolbar row; Payroll month column narrowed to 9.5–11rem.
- Payroll Runs: "Payroll policy" moved into the same toolbar row with a
  narrowed month; period actions (open, calculate, submit, return, approve)
  stay beside the period status.
- Verification: `git diff --check`, app `tsc`, `build:web`, theme audit
  passed; eslint shows only pre-existing findings. Edge 157 render of the
  toolbar at 1100px and 390px: month value fits (176px), button on the row
  at desktop, stacked on mobile.

## 2026-11-11 — Dropdown look v2 (tinted chosen option)

- `app/globals.css` native select picker: bordered rounded-xl panel, 36px
  semibold rows, neutral hover (`foreground/9%`), chosen option tinted
  `--nx-brand-soft` with `--nx-brand` text and check; open trigger gets a
  primary border, `--nx-focus-ring` glow and a brand-coloured flipped chevron.
- `app/components/ui/dropdown-menu.tsx` `DropdownMenuRadioItem` (only user:
  Employee Approvals "Approval type") matches: same row size, neutral
  highlight, tinted checked state. Approval type trigger/panel/labels aligned.
  Checkbox items and other menu items unchanged.
- Verification: `git diff --check`, `tsc`, `build:web`, theme audit passed;
  Edge 157 screenshots of the open picker in light and dark.

## 2026-11-11 — Every HR & Payroll reason is optional

- Contracts (`packages/contracts/src/hr/index.ts`): new `optionalReason(max)`
  (`trim().max().overwrite(v => v || HR_DEFAULT_REASON).default(...)`) on all
  72 request reasons plus the shared interview reason. Blank/missing reasons
  are recorded as `HR_DEFAULT_REASON` ("No reason was entered.", 22 chars),
  which satisfies every existing DB reason check (strictest min 12), so no
  migration was needed. Response schemas unchanged. `openapi-v1.json`
  regenerated (88 lines, reason defaults only; no path changes).
- Server: settlement exclusion reason (`settlement-payroll.ts`) and offer
  compensation-exception reason (`validateOfferTerms`) now record the standard
  reason instead of rejecting a blank one; the contract exclusion refine only
  requires an empty reason on included lines.
- UI (40 HR files): removed `required` on reason fields, blank-reason
  button guards, blank-reason handler checks/messages and the
  "(required)/(if applicable)" offer label. No "Optional" wording added.
  Typed reasons shorter than a table's existing minimum (5–12 chars) are still
  rejected as before; only blank is new.
- Tests: router/performance unit tests updated (over-long reason still
  rejected; blank reason parses to the standard text).
- Verification: app + API `tsc`, API build, `build:web`, theme audit,
  `git diff --check` passed; unit 1110/1113 → only the pre-existing
  user-management failures remain (plus contract test path-list drift that
  predates this change). Not run: signed-in click-through of each form.

## 2026-11-11 — "Find" boxes replaced by searchable dropdowns

- `app/shared/ui/searchable-select.tsx` restyled to the shared dropdown look
  (glowing open border, flipping brand chevron, tinted selected row, neutral
  highlight, search box at the top of the list); now accepts `id`,
  `searchPlaceholder`, `className`, and remembers the chosen label when a
  search or reload omits it. Banking/Finance users of it get the same look.
- Find box + Find button removed; Employee (or target) is one searchable
  dropdown whose typed text searches the server after 300 ms:
  Attendance Corrections, Attendance Completion (overtime), Payroll record
  editor (salaries/adjustments/loans), Leave request form, Shift Assignments
  target, Shifts work location. "Showing the first 100…" notes removed.
- Performance: toolbar "Employee options search / Find employee" removed;
  Employee and Responsible employee are searchable dropdowns over the loaded
  list (server search would reload the workspace and unmount the open form).
- Payroll Journal: "Find a company cost centre" removed; each account's cost
  centre is a searchable dropdown over the loaded (≤500) centres.
- Interviews: "Find panel account / Find panel" replaced by a search box at
  the top of the panel checklist (as you type); "Find candidate" list search
  renamed "Search" and applies as you type (Search button removed).
  Offer → Employee "Find an offer" renamed "Search", applies as you type.
- List-filter toolbars that already say "Search" were left as they are.
- Verification: app `tsc`, `build:web`, theme audit, `git diff --check`;
  searchable-select + banking unit tests 52/52; Edge 157 render of the open
  dropdown in light/dark. Not run: signed-in click-through of each form.

## 2026-11-11 — Correction & overtime drafts save freely; Check in / Check out

- Attendance corrections (server `source-repository.ts`): creating/editing a
  draft no longer stops on evidence blockers (future date, missing shift,
  locked period…). The 12-hour shift-window and UTC-offset-mismatch checks
  are removed entirely. Blockers, future-time check and attendance
  re-evaluation still apply at submit/approve. DB checks kept (times required
  by correction type; check-out after check-in).
- Correction form: "Stated in/out" → "Check in/out" (form, detail, legacy
  table); UTC offset inputs removed — the offset is derived from the shift
  timezone (browser zone if no shift) via `offsetForLocal` (DST-safe,
  verified); "Times in …" and "Choose an employee to load…" lines removed;
  Save enabled whenever evidence is loaded.
- Overtime (`attendance-completion.ts`): drafts (create/replace) skip blockers
  and eligible-minute limits; only an operational overtime rule (required by
  the DB: `operational_rule_id NOT NULL` + insert trigger) and fresh evidence
  are checked. Submit/approve unchanged. UI Save enabled when evidence loads;
  minutes input max 1440.
- No screen existed to create operational overtime rules (local DB had 0).
  The overtime drawer now shows "Add <category> overtime rule" (minimum
  minutes, daily cap) when the day has no rule and the user holds
  `hr.attendance.overtime_rule.manage`, calling the existing API.
- Verification: app + API `tsc`, `build:web`, theme audit, diff check;
  attendance/overtime unit tests 55/55; API healthy after restart. Not run:
  signed-in save of a correction/overtime draft.

## 2026-11-11 — No "Review" buttons: rows open the side drawer

- Attendance Corrections: Review column/button and the fixed 1000px table
  width (horizontal scrollbar) removed; rows (and mobile cards) open the
  record in the side drawer. Drawer footer: edit icon (drafts) and delete
  icon = cancel draft with confirmation (the API has no hard delete; cancel
  keeps history). Workflow decisions sit inline in the drawer (the nested
  "Review correction action" drawer is gone); cancel moved to the icon.
- Employment Policy Upgrades: "Review upgrade" and per-row action buttons
  removed; rows open a drawer with Approve/Reject (inline reason form),
  evidence, and a delete icon for cancelling a pending request.
- Overtime pay setup: "Review monetary record" removed; the whole card opens.
- Settlement benefit rules: "Review" action column removed; rows open a
  drawer with Submit/Approve/Reject and the decision form.
- Overtime request: Save waits for an operational rule (the inline
  "Add … overtime rule" sits in the same drawer).
- Not changed: navigation/step buttons that start with "Review" (e.g. "Review
  shift assignments", "Review approval" in settlement correction steps,
  lifecycle "Review approvals" tab) and the prototype Payroll Screens page.
- Verification: app `tsc`, `build:web`, theme audit, diff check, eslint (no
  new findings), related unit tests 117/117. Not run: signed-in click-through.

## 2026-11-11 — Payroll: payment routes, employee cost centres, default nominals (HR148)

- Migration `0148_payroll_employee_cost_centres` (additive): `hr_payroll_result.cost_center_id`
  (FK hr_master_record); `hr_payroll_accrual_dimension_lines()`; journal amount
  reconciliation compares per-account totals; dimension trigger keeps v1 rules and adds
  v2 (`payroll_accrual_employee_cost_centres_v2`): every line (account, amount, cost
  centre) must equal the frozen employee split; tagged cost centres must be active.
  Applied locally with `DATABASE_MIGRATION_URL`.
- `server/api/src/modules/hr/payroll-population.ts`: each employee's placement for the
  payroll month (assignment covering month end) → payment route, cost centre, default
  nominal; default nominal codes must resolve to active, postable expense accounts.
- Payroll run calculation: employees whose employment setup route is
  `accounts_payable` are excluded (payroll and stipend included; no setup = included as
  before); clear errors if an AP employee has approved adjustments/loans or if nobody is
  on Payroll. Cost centre (and route/nominal) frozen on each result and in the hash and
  execution evidence. A cost centre's default nominal replaces the expense account of
  that employee's earning lines (employer statutory contributions keep their component
  accounts).
- Payroll journal: expense debits split by frozen cost centre (tagged
  `dimensions.cost_center`); liabilities and net pay stay whole. Results without a cost
  centre (all runs before HR148) produce identical v1 lines, so existing proposals still
  verify. Finance whole-account mappings apply only to untagged lines; the journal screen
  asks for a cost centre only for accounts that still have untagged lines. The
  "every attendance employee" check counts only employees paid through Payroll.
- Tests: unit (accrual split, mapping precedence, inactive centre) 216/216 payroll unit
  tests; integration on a fresh test DB: journal 11/11, dimensions 10/10 (new v2 test
  incl. tamper rejection and Finance posting), runs 23/23 (new: AP exclusion, default
  nominal, invalid nominal), review 12/12, statutory 10/10, encashment 9/9.
  Pre-existing, unrelated: jurisdiction "mid-month override" (fails identically without
  this change) and two supplemental-settlement tests whose currency-rate cleanup is
  rejected by Finance rate-version rules.
- Not changed: no UI yet shows which employees were left out as AP; no AP supplier
  invoice is generated from HR (contractor pay still goes through Purchases/AP).

## 2026-11-11 — Employment Setup merged into Cost Centre (HR149)

- See `docs/architecture/hr-employment-setup-merge.md` (HR149 section) for the
  data migration, fail-closed rules and rollback outline.
- UI: Cost Centre form gains Payment route and Pay cycle; Employment Setup page,
  navigation group and landing card removed (alias → Cost Centres); hire,
  offer and requisition forms use the cost centre (label shows its terms);
  offer/employee views show "Payment terms"; leave policy eligibility lists
  cost centres.
- Verification: app + API `tsc`, API build, `build:web`, theme audit, diff
  check; unit 1114/1118 (remaining: 2 pre-existing user-management, 1 flaky
  dependency-direction timeout that passes alone, 1 landing test since fixed);
  integration on fresh DB: HR149 proof 5/5, payroll runs 23/23, governed
  promotion/transfer/hire master fixtures updated; HR149 rehearsed on a copy
  of the local DB, then applied locally (R06-CC payroll/monthly, ES-001/002
  archived, 5/5 requisitions with cost centre).
- Pre-existing/unrelated failures left as found: recruitment fixtures lack an
  HR136 project/hiring basis; drafts-status and transfer-status filters from
  parallel uncommitted work; master-delete message/org-unit cases.

## Sales quotations approval pass (10 Nov 2026)

- Changed: `app/features/sales` model (types, constants, fixtures, workflow,
  store counts), `sales-dialogs.tsx` (QuotationDecisionDialog/Buttons),
  `sales-ui.tsx` (stopped tone, new status tones), document entry/list/record,
  Sales Approvals, and new `views/sales-quotation-record.tsx`.
- Tailwind + shadcn primitives only; no new stylesheet. Theme audit: 0 font,
  0 colour exceptions.
- Verified: `tsc --noEmit`, eslint on the sales feature, workflow rule script,
  `git diff --check`, `npm run build:web`. Not yet verified in a browser at
  desktop/tablet/mobile widths or in dark mode.
- Resume point: browser pass over Quotations list, quotation record (each
  status), New Quotation form and Sales Approvals.

## Sales single-approval workflow pass (10 Nov 2026)

- Changed: sales model (single Management approval that auto-confirms the order,
  pick & pack step, invoice payments, notifications), new
  `components/fulfilment-panel.tsx` and `components/invoice-panel.tsx` (shadcn
  `Sheet`), rewritten order record and Pick, Pack & Delivery view, Sales
  Approvals limited to quotations and returns, shell bell shows sales
  notifications. Retired: `views/sales-receipts-view.tsx` (Customer Receipts
  page, no remaining imports), `CreditDialog`, `DeliveryDialog`.
- Verified: `tsc --noEmit`, eslint (sales + shell), workflow rule script,
  theme audit (0 exceptions), `git diff --check`, `npm run build:web`.
  Not yet verified in a browser.
- Resume point: browser pass over quotation approval, Pick, Pack & Delivery
  panel, invoice panel (desktop/tablet/mobile, light/dark), and the bell.

## 2026-11-12 — Branch integration: hr-employment-setup and abdullah_nexora into shoaib_nexora

- Merged `hr-employment-setup` (HR & Payroll redesign, sign-in company selection) and
  `abdullah_nexora` (Sales workspace, shared `AmountInput`) into `shoaib_nexora`.
  `hr_module_nexora` was already fully contained in `shoaib_nexora`.
- HR views keep the HR-branch redesign; main's shared `WorkTable` / `WorkForm` controls
  are re-applied. Tables paged by `HrPagination` or a server pager use `paging={false}`;
  payslip document tables stay plain. Server-paged HR lists whose request limit and
  pager step disagreed after the merge now use `WorkOffsetPagination`, with the page
  size driving the request limit.
- Banking, finance and master-data screens keep main's layouts without company pickers.
  Purchasing, inventory and chart-hierarchy company lists are narrowed to the signed-in
  company (`inActiveCompany`) so they never trigger `COMPANY_SCOPE_MISMATCH`.
- `AmountInput` is applied to the HR-branch money fields (job-grade bands, requisition
  salary range, offer gross, payroll amounts/principal and structure item amounts) and to
  main's bank transfer amount, bank charge and company currency rate fields.
- Shell: `g()` takes `hiddenFromNavigation` then `inline`; sidebar groups support inline
  Sales groups, Sales badge counts and the HR active-group highlight together.
- Verified without installing dependencies: no conflict markers, no imports of deleted
  modules, a no-lib TypeScript parse/undeclared-name check of all changed TS/TSX files,
  `git diff --check`, theme audit `--check`, prototype manifest `--check`.
- Not yet run: full `npm run typecheck`, unit/integration tests, `npm run build:web` and a
  browser pass. Resume point: install dependencies, run those checks, then browser-check
  HR lists (page-size switching), banking/finance company scope and the Sales menu.

## 2026-11-11 — Employee Lifecycle status filters

- Onboarding: removed the "Offer" status tab (hired offers are still listed
  first in the create picker); onboarding has no Cancelled outcome, so the
  draft delete (cancel) action is hidden and legacy cancelled cases are not
  listed — an unwanted case is Rejected instead. API unchanged.
- Resignation / Termination / Exit Clearance: added a Submitted tab
  (All, Draft, Submitted, Approved, Cancelled).
- Lifecycle Policies: tabs are All records, Pending (draft, pending approval,
  approved-not-activated), Active, Deactivated.
- Verification: `build:web`, eslint on both views, theme audit `--check`,
  `git diff --check`. Data checked via the API repositories; no browser pass yet.
- Known gap (not fixed): DEMO employee assignments still reference archived
  Employment Setup ES-001 (HR149), so approving any promotion or transfer fails
  in `validate_hr_assignment_scope()` with a generic "context is no longer
  valid" message. Assignments need re-pointing (or the approval path must stop
  copying `employment_setup_id`).
- Remaining: Termination and Exit Clearance have no Rejected tab, although
  rejected cases exist (visible under All).

## 2026-11-11 — Loan / Advance Requests: edit drafts, status tabs (HR152)

- Backend: migration `hr/0152_draft_loan_revision` lets a draft loan/advance
  change employee, principal, currency, start month, instalments and recovery
  component while it stays a draft (version +1); code, kind, creator and
  approval evidence stay immutable, and approved/active/settled loans remain
  locked. New `POST /api/v1/hr/payroll_records/{recordId}/revision`
  (`reviseHrPayrollLoanSchema`, preparer only, idempotent, audited as
  `revise`). `GET /hr/payroll_workspace` accepts `state`
  (draft/submitted/approved/rejected; loans only; approved includes
  active/settled). Contract, OpenAPI JSON and generated client regenerated.
- UI (`hr-benefits-workspace.tsx`): status tabs All / Draft / Submitted /
  Approved / Rejected; edit icon beside delete on drafts opens the same form
  pre-filled; edit and delete are enabled only for the request's preparer
  (delete previously showed for everyone and failed on the server).
- Verification: HR152 applied locally and on a fresh test DB; integration
  `hr-payroll-loan-revision` (new, 4), `hr-payroll-loans`, `hr-payroll-workspace`
  40/40; unit `hr-payroll-api` 37/37; `api:check`; API + web `tsc`;
  `build:web`; theme audit; `git diff --check`. No browser pass yet.
- Pre-existing/unrelated: `tests/contract/openapi.test.ts` snapshot lists 204
  paths vs 352 generated (finance journals etc. missing); 24 unused-import
  lint errors in `app/features/hr/api/hr-client.ts`.

## 2026-11-13 — Second branch integration into shoaib_nexora

- Merged the latest `abdullah_nexora` (Administration module, direct Sales delivery) and
  `hr-employment-setup` (editable draft loans/advances, lifecycle status tabs) on top of
  main's unified taxes and multi-currency accounting. All branches are contained in
  `shoaib_nexora`; the feature branches were deleted after the merge.
- Sales: Recurring Bills, Customers and main's new Currency Accounts page all sit in the
  Sales module; old `revenue:*` and `customers:*` links redirect, and
  `customers:currency-balances` still opens Currency Accounts.
- Migration numbering: main's `hr/0152_unified_tax_components` keeps 0152; the HR branch's
  draft loan revision is renumbered to `hr/0153_draft_loan_revision` (records version 153).
  A database that already applied the HR branch's version 152 must be recreated or have that
  ledger row corrected before migrating. `postgres-migrations` expectations now match the
  files on disk (finance 38, security 22, hr 153).
- Shell: the sidebar module search removed on the HR branch stays removed (the header
  "Search transactions and pages" remains); main's permission-based module visibility is kept.
- Verified without installing dependencies: no conflict markers, no-lib TypeScript
  parse/undeclared-name check of changed files, `git diff --check`, theme audit `--check`,
  prototype manifest `--check`, OpenAPI JSON validity. Not yet run: `npm run typecheck`,
  unit/integration tests, `npm run build:web`, browser pass.

## Manufacturing live pages (2026-11-13)

- Live: Bill of Materials (`boms`, `bom-editor`), Production Planning (`production-plans`, `production-plan`),
  Manufacturing Orders (`production-orders`, `add-production-order`, `production-order-detail`) in
  `app/features/manufacturing/views/manufacturing-live-workspace.tsx`, Tailwind + shared primitives only, no new stylesheet.
- Still prototype (legacy `manufacturing-workspace.tsx` + its CSS): `release-production-order`, `production-variance`
  and every other Manufacturing menu page. The CSS stays until those pages migrate.
- Simplified flow (requested later on 2026-11-13, migration `manufacturing/0004`): Production Planning takes a
  finished product + production quantity (no BOM required), Save Production Planning, then one-click Convert to
  Manufacturing Order; a draft order is confirmed and approved in one step (Confirm & Approve, needs
  `manufacturing.order.approve`). Plan/order BOM and ingredient integration is deferred; Bill of Materials stays a
  standalone screen.
- Evidence: `tests/e2e/manufacturing-workflow.spec.ts` (plan -> save -> convert -> confirm & approve) passing on
  2026-11-13; theme audit 0 exceptions.

## 2026-11-13 — Payroll: row lists, overtime policy move, loans de-duplicated

- Pay Components, Salary Revisions and Payroll Inputs (`hr-payroll-workspace.tsx`) now list
  records as standard HR rows (`WorkTable` + `HrClickableRow` + `HrStatusPill`); the row opens
  the existing record drawer. Salary Structures keeps its card list and New Structure form.
- Overtime policy (`HrPayrollOvertimeSetup`: policies + employee assignments) moved from Pay
  Components to Attendance & Leave › Overtime, below the request list, and converted to rows.
  Shown when the user holds `hr.payroll.setup.read` or `hr.payroll.salary.read`.
- Payroll Runs: Payroll policy is its own section with a "New payroll policy" button, placed
  before the period actions. Employee results and "Required before final approval" were removed
  from Payroll Runs only; Payroll Review & Approval (same component, `review`) is unchanged.
- Payroll › Loans & Advances removed from navigation; `hr:employee-loans` redirects to Employee
  Lifecycle › Loan Requests, which already covers create/revise/submit/approve/reject/cancel and
  Banking disbursement confirmation. Loan/advance recovery reports now link there.
- Reason fields reworded by context (e.g. "Purpose", "Basis for the salary change", "Note for
  the approver", "Why is it rejected?"); history rows hide the stored default "No reason was
  entered." API contracts unchanged (reasons remain optional).
- Verification: web `tsc`, eslint on changed files, `git diff --check`, theme audit
  `--write`/`--check`, vitest unit (8 files / 96 tests: payroll workspace, loans, overtime,
  attendance completion, landing summaries, shell navigation), `npm run build:web`.
  No browser pass yet. Legacy `tests/*.test.mjs` HR suites fail before and after (they import
  retired `app/hr-*-data.ts` paths).

## 2026-11-13 — HR & Payroll create-form standard and universal record codes (HR154)

Standard for every Add / New / Create drawer (and the same form in edit mode):

1. Auto-generated code, read-only (`HrRecordCodeField`, `app/features/hr/components/hr-create-form.tsx`).
2. Name, or the record's primary identifying field (employee, contact name, title…).
3. Remaining fields, **one field per full-width row** (`HrFormRows`); no `sm:/md:grid-cols-*`
   or side-by-side inputs. A single option list (weekly off days, panel members) may stay inline.

Codes are real, saved and unique:

- Migration `hr/0154_universal_record_codes`: nullable `code` + format CHECK + unique index for
  interviews, assessments, overtime rules, leave postings, the 5 movement requests, profile-draft
  assignments, lifecycle cases, contacts, emergency contacts, documents, employment history,
  salary assignments, payroll adjustments, OT arrangements, statutory setup requests, payroll
  policies and periods. MRQ/JOP/CAN/APL/OFR reference CHECKs also accept `PREFIX-###`; overtime
  request references gained a unique index. Historical rows keep NULL / their old references.
- `record-codes.ts` gained 37 kinds (typed against the contract enum `hrRecordCodeKindSchema`);
  every create path reserves its code inside the create transaction with `allocateNewHrCode`.
  Edits that write a superseding row (contacts, emergency contacts, document replace) keep the
  original code. The sequence regex is capped at 9 digits so legacy hex references never count.
- New read-only endpoint `GET /api/v1/hr/record_code_preview?company_id&kind` (any `hr.*`
  permission + company access) feeds the form preview from the same counter; the server still
  allocates the final code on save. Contracts, OpenAPI and the generated client were updated.
- Saved codes are now returned for contacts, emergency contacts, documents, employment history,
  lifecycle cases and interviews, so their edit forms show the stored code ("Not assigned" for
  pre-HR154 rows) instead of a preview.

Forms converted (≈45): Organisation masters (cost centres, work locations, designations, jobs,
job grades, org units), Recruitment (requisition, opening, application, interview, assessment,
offer; candidate edit), People (Add Employee wizard + contact/emergency/document/history
sub-forms, contacts, emergency contacts, transfers/promotions and the 5 maker panels,
assignment + hire), Time & Leave (shift, shift allocation, leave type, leave request, leave
posting, overtime request/rule, correction), Lifecycle (policies, onboarding/probation/
resignation/termination/clearance cases), Payroll (component, structure, salary, adjustment,
loan/advance, overtime policy/assignment, statutory setup, payroll policy/period). Drawer
decision forms (disbursement/payment confirmation, approval action, allocation end, overtime
decision) are single-column too.

Verification: API + web `tsc`, `git diff --check`, eslint on new/rewritten files (other files keep
their pre-existing set-state-in-effect/label findings, unchanged vs HEAD), theme audit `--write`/
`--check` (0 exceptions), `npm run build:web`, migration applied to the test DB, integration
`hr-record-codes` 65/65 (40 new). Affected HR integration suites pass apart from 9 pre-existing
fixture failures (requisitions without project/hiring basis, branch directly under company,
date/timezone attendance checks, draft-list status) that fail independently of codes.

Remaining / resume point:

- Apply migration 154 to the local DB (`db:migrate` with the migration role) before using the
  local app — create actions will fail on the missing `code` columns until then.
- Browser pass (light/dark, desktop/tablet/mobile) of the converted drawers.
- Payroll policy edit has no code row (the workspace contract exposes no policy code yet);
  lists do not yet show the new code columns for movement requests, salary, adjustments, etc.

## HR155 — Employee Lifecycle list standard, statuses and rejected-record re-approval (2026-11-13)

Scope: Employee Lifecycle (Lifecycle Policies, Onboarding, Probation Reviews, Resignations,
Terminations, Exit Clearance), Transfers, Promotions, Loan Requests / Advance Requests.

- List standard (`app/features/hr/components/hr-table.ts`: `hrListCell`, `hrListHead`, `hrListCode`,
  `hrListText`): compact single-line rows, columns Code → Name (employee lists: Employee Code →
  Employee Name) → details → Status last. No code is stacked under a name.
  - Policies: Code | Name | Description | Version | Effective from | Status.
  - Cases: Code | Employee Code | Employee Name | Checklist / Review date / Last working day |
    (Outcome) | Updated | Status. Transfers/Promotions: Code | Employee Code | Employee Name |
    Current | New | Effective | Status. Loans: Code | Employee Code | Employee Name | Amount |
    Recovery component | Instalments | Outstanding | Status. Pre-HR154 rows show "—" for Code.
- Statuses: Policies filter All records / Pending (draft + awaiting) / Approved (approved +
  active) / Rejected; deactivated policies appear under All records. Every case section uses All /
  Draft / Submitted / Approved / Rejected. "Cancelled" is no longer shown: deleting a draft
  removes it from the list (stored as `cancelled` for the audit trail; the API excludes it from
  `state=all`). The checklist "Open" pill is now "Not done".
- Codes: `HrRecordCodeField` never shows "Generated on save"; it retries the preview and shows the
  real next code ("Code unavailable" only after three failures). The local fallback was caused by
  migration 154 not being applied locally.
- Re-approval (server-enforced, migration `0155_rejected_record_reapproval`): rejected →
  approved for lifecycle cases, lifecycle policies (new `rejected` status via the optional
  `decision` on `approval_decision`), transfers, promotions and loans/advances. Normal validations
  apply (independent approver, checklist complete, probation confirmation, clearance account
  check, transfer/promotion effective date and active source assignment, loan period/component).
  The officer who rejected may re-approve; the maker/submitter/employee may not. A duplicate live
  case blocks re-approval. History: case events, `hr_payroll_workspace_event`, platform audit
  (`hr.employment_lifecycle_policy.reject` / `.approve` with `reapproval`), and on transfers and
  promotions the original rejection stays in `rejected_by/rejected_at/rejection_reason`.
  Drawers show "Re-approve"; Delete/Edit stay visible (disabled when the workflow forbids them).

Verification: `npm run typecheck`, `git diff --check`, eslint (no new findings vs HEAD), theme
audit `--write`/`--check` (0 exceptions), `npm run build:web`, migrations applied to local and
test DBs (hr=155), new integration tests (policy reject/re-approve, case re-approval + duplicate
guard + history, transfer re-approval with preserved rejection, loan re-approval with fresh
schedule) pass with lifecycle, settlement, transfer, promotion, policy-upgrade, approval-override
and loan suites; HR unit tests 491/491 (stale wizard preview mock fixed). Still failing and not
touched here: `hr-supplemental-settlement` (Finance exchange-rate snapshot), recruitment/master
fixture failures listed above, OpenAPI path-list snapshot.

Remaining / resume point:

- Re-approval in the other HR & Payroll workflows (each needs its own guard migration): manager
  change, work location change, organisation placement change, hire approvals, offers, leave,
  overtime requests, attendance corrections, localization records, overtime pay setup, payroll
  adjustments, settlement benefit/encashment rules, report export policy, policy upgrades,
  personal corrections. Manpower requisitions need server/UI only (no DB guard). Payroll journal
  replaces rejected proposals by design — decide before changing.
- Browser pass (light/dark, desktop/tablet/mobile) of the updated lists and drawers.
- Decide whether pre-HR154 lifecycle/transfer/promotion rows should be back-filled with codes.

## 2026-11-13 — HR detail drawers match the create forms; reasons optional

- `HrDetailTile` (`app/features/hr/components/hr-detail-tile.tsx`) now renders each saved field
  like its create-form input: label above, value inside an Input-identical bordered box
  (`hrFieldBoxClass` / `hrFieldLabelClass`), one field per row; `HrDetailList`/`HrDetailGroup`
  stack rows with the form spacing (gap-4). `HrDetailSummary` (code + status), `HrDetailFigures`,
  tables, history and the fixed bottom action bar are unchanged.
- Custom `<dt>/<dd>` detail lists converted to tiles: the six approval panels, four change maker
  panels, payroll record drawer, payslip, overtime policy review, payroll run results, attendance
  corrections, daily attendance evidence, statutory setup review, approved-employee summary,
  overtime request and interview scorecards. Page-level dashboards, KPI strips and comparison
  tables keep their layouts; the employee record page and month-end panel use tiles too.
- Reasons are optional everywhere in HR & Payroll: approval panels no longer block on an empty
  decision reason; lifecycle summaries, learning justification and settlement notes accept blanks
  (contracts store "No reason was entered." where the database needs text). The "Optional"
  assessment badge was removed (only "Required" shows).
- Verification: web `tsc`, `git diff --check`, theme audit (0 exceptions), HR unit tests
  (39 files / 491 tests), `npm run build:web`. No browser pass yet.

# 2026-11-18 — Local tax permission repair

- Applied the explicitly owner-authorized, one-time repair to Shoaib's existing
  administrator policy in the active local compatibility release. Added
  `finance.tax.read`, `finance.tax.manage`, and `finance.tax_mapping.admin`, each
  limited to `nexora-r06-uat-company` and `nexora-r06-uat-company-two`.
- Recorded security audit event `a784a3c3-a21b-4297-b4bf-691ce7ff3ceb` as an owner
  repair, without claiming independent application approval. No passwords,
  company assignments, role assignments, or financial records were changed.
- Verified fresh authentication permissions, live tax repository reads and
  management authorization for both companies, and denied unapproved-company,
  missing-read-permission, and mismatched-tenant requests. The existing session
  refreshes permissions on its next request; refresh the Tax page.
- This maintenance change grants access in the running release; deployment of
  the new tax configuration screen and finance migration 0041 remains separate.


# 2026-11-21 - BOM templates and category configuration

- Added category Configuration under Products, managed category selection/filtering,
  sectioned BOM templates and versioned requirements in planning/orders. Reused
  semantic Tailwind/shadcn controls, dense tables and company-scoped lookups.
- Actual material issue fills approved recipes; actual cost allocation retains
  review/posting controls. Existing records and legacy unmapped labels remain.
- Theme audit reports zero feature font/colour exceptions. Browser acceptance and
  production release evidence are recorded in [BOM integration](bom-template-integration.md).

## 2026-11-21 — BOM save and dropdown repair

- Replaced material/charge Remove text with labelled trash-icon buttons, preserving
  the final-material safeguard. Inventory product lookups now use the shared
  portalled search menu without changing surrounding field geometry.
- Authenticated browser checks passed at 1440/800/390 widths, including Escape,
  viewport bounds and row deletion; existing stock/GL acceptance also passed.
- Fixed Manufacturing's missing database user context without changing RLS or
  accounting controls. Preserved the deployed Sales UI and all 122 checked
  business tables. Build, theme audit, lint, formatting and regressions passed.
- Evidence and commands: [BOM save/dropdown repair](bom-save-dropdown-fix.md).
  No feature stylesheet was changed or retired.

## 2026-11-23 - Release validation

- Kept the dedicated receipt layout limited to the explicit Sales receipt routes;
  generic operational settlement screens retain their existing allocation form.
- Verified the affected settlement, receipt and approver unit tests (23 passed),
  customer/Sales database integration tests (23 passed), API generation checks
  and the complete production build. Existing posting and approval guards remain.
- Updated the explicit OpenAPI path expectation for the customer master endpoints.
- Final release checks passed: 1,667 unit tests in 210 files; 29 contract tests
  in 7 files; changed-source formatting/lint; generated API check; theme audit
  write/check; staged diff whitespace check. Responsive browser evidence remains
  under `tmp/sales-approver-fix/browser/` and the receipt workflow evidence paths
  recorded above.

## 2026-11-25 - Purchase payment visibility

- Removed the embedded Purchase-owned outgoing payments report and its unused
  import from `banking-payments.tsx`. Purchase documents stay in the Purchase
  Payments workflow; direct Bank Payments retain their list, filters and actions.
- Left posting, journal history, Bank balance reports, reconciliation and reversal
  logic unchanged. Added exact balance assertions for Purchase payments with and
  without withholding: drafts do not affect cash, posting reduces Bank closing
  balance by the net credit, and no duplicate Bank Payment voucher is created.
- Verified five Bank Payments unit tests, fourteen Purchase/Bank database
  integration tests, targeted ESLint, `npm.cmd run build:web`, theme audit
  write/check and `git diff --check`. No stylesheets changed or retired.
- Production browser smoke checks passed in light/dark at 390, 768 and 1440px,
  using mocked directory/session responses. The direct Bank payment is visible
  and no Purchase report is mounted or requested. Evidence:
  `tmp/purchase-payment-visibility/{light,dark}-{390,768,1440}.png`.
- No API contract, database migration or new financial posting behavior is needed.

## 2026-11-25 - Compact form guidance cleanup

- Removed the Sales reviewer/save instructions, routine header descriptions,
  static field instructions and repeated footer guidance across Banking, Finance,
  Sales, Purchasing, Fleet, Fixed Assets, Inventory, Manufacturing, Master Data
  and role forms. Shared profile headers/sections no longer render descriptions;
  WorkspaceHeader omits descriptions inside WorkForm/WorkFormLayout only.
- Omitted vacant message/footer/helper containers, retaining labels, codes,
  actions, required markers, validation, lifecycle states, calculations, units,
  record summaries, empty states and unavailable/prototype feature notices.
  No business logic or posting/approval guards changed; no stylesheets retired.
- Verification passed: `npm.cmd run typecheck`, `npm.cmd run build:web`,
  `npm.cmd run test:unit -- --maxWorkers=4 --reporter=dot` (211 files, 1,671 tests),
  six Sales form/customer/receipt browser workflows at 390/768/1440 in light/dark,
  theme audit write/check and `git diff --check`. Regression tests cover absent
  helper rows, preserved errors/actions and read-only codes.
- ESLint passed for other changed files. Five label-association errors in
  banking-batch-entry.tsx and master-data-form.tsx reproduce on their committed
  versions; these legacy findings remain. Files with a clean formatting baseline
  were formatted; legacy dense source was preserved to avoid unrelated churn.
- The scoped design detector reports the pre-existing Sales callout border only;
  report: `tmp/form-guidance-cleanup/design-detector.json`. Browser evidence:
  `tmp/form-guidance-cleanup/browser/`, including quotation-compact.png at each
  size/theme. Preserve the previous Purchase payment ownership fix on resume.
## 2026-11-27 - Persistent company accounting setup

- Companies now opens a shared-control setup sheet backed by the Finance API,
  with database business-nature and country/currency choices. New company and
  chart records are persisted transactionally in PostgreSQL. Existing company
  setup is read back from the database; it does not use browser master lists.
- Preserved HR company identities, Finance hierarchy, manual nominal creation,
  bank-definition workflow, permissions, credit review and financial maker/checker
  controls. No legacy stylesheet was retired and no new palette/font was added.
- Verification: production build, full typecheck, 1,675 unit tests, 29 contracts,
  14 new PostgreSQL scenarios, targeted accounting regressions (including six
  transfer regressions rerun after treasury approval), 21 database
  security tests, six browser checks at 390/834/1440 in light/dark, dialog a11y,
  changed-file lint/format, theme audit write/check and diff check passed.
- Browser evidence: `tmp/business-setup-evidence/`. The browser tests use API
  transport fixtures; real HTTP/database integration is tested separately.
- Technical report: `docs/architecture/business-nature-accounting-technical-report.md`.
  Safe resume: restore Railway login/project access, perform production read-only
  preflight and deploy migration 0044/API/web together. Treasury-policy defaults
  were explicitly approved and implemented with zero rounding tolerance, existing
  permissions and immutable audit evidence; `/register` remains the existing
  tenant-signup prototype.

## 2026-12-03 - Sales approval and optional tax

- Updated `persistent-sales-record.tsx` so approval and submission work with an
  empty action note; the API receives a standard audit reason. Explicit notes
  retain validation. Rejection, cancellation, correction and accounting still
  require an entered reason. Creator and assigned-reviewer authority is preserved.
- Updated the Sales form and lookup: the creator option includes the signed-in
  user's name (including Super Admin), other eligible reviewers display their
  names, and untaxed treatment notes are labelled optional. Selecting the creator
  retains the existing unassigned-reviewer path; independent self review is blocked.
- Removed mandatory untaxed notes from Sales normalization. Sales migration 0006
  retains tax snapshot/amount validation while permitting zero-tax lines without
  a note. Its readiness helper ignores only the exact retired tax warning on
  existing documents, without changing records, versions or audit snapshots.
  Stock/Finance posting controls and selected-tax resolution remain unchanged.
- Verification passed: `npm.cmd run typecheck`, `npm.cmd run build:web`, the four
  Sales unit suites (44 tests), changed-file ESLint, theme audit write/check,
  `git diff --check`, and all six `sales-form-layout.spec.ts` browser scenarios at
  390/768/1440px in light/dark mode. Browser evidence is under
  `tmp/sales-approval/browser/`, using API transport fixtures and a fresh build
  served on port 3214; the first run was stopped after detecting the old build
  still served on port 3200. No stylesheets were added or retired.
- The standard Sales integration command is blocked during fixture setup by two
  existing runtime migration 0003 files. A test-only directory filter under
  `tmp/sales-approval/` excludes `0003_password_recovery_email.forward.sql` while
  retaining all Sales migrations. The isolated command
  `npx.cmd vitest run --config tmp/sales-approval/vitest.integration.config.mts tests/integration/sales-persistence.test.ts`
  passes all 25 PostgreSQL scenarios, including creator/named untaxed approval,
  historical readiness, taxed accounting/credits, authorization and immutable audit.
  The unrelated runtime migration files were not changed.
- Safe resume: resolve the runtime migration numbering conflict, then apply Sales
  migration 0006 before deploying/restarting the updated API and web. No existing
  business database was migrated and no financial document was posted by this work.

### Local activation follow-up

- The initial handoff changed source only. The user was still reaching older
  pinned builds: web from `tmp/purchase-request-columns/current-release/source`
  and API from `tmp/bank-balance-posting/release/source`.
- Created `tmp/sales-approval-live/release/source` from those active releases,
  preserving their Purchase and Banking fixes, and overlaid only the five Sales
  source files and Sales migration 0006. Built API and web successfully with
  `powershell -NoProfile -ExecutionPolicy Bypass -File tmp/sales-approval-live/build.ps1`.
- Applied only Sales migration 0006 through `migrateSourceModule(..., 'sales',
  {throughVersion: 6})` using the existing protected local runtime configuration.
  Confirmed the Sales business-record count and digest did not change. This
  bypasses the unrelated runtime migration-number conflict without editing it.
- Switched local web port 3000 and API port 4000 to this release and updated
  `tmp/latest-local-runtime/start.ps1` so restart uses the same release. Build ID:
  `_6JoMl5FJ-g90848G3o-V`. Preview ports 3254/4054 were stopped after verification.
- Verified `node tmp/sales-approval-live/verify-browser.mjs http://127.0.0.1:3000`
  (four light/dark desktop/mobile cases). The fixtures use actual QTN-001 details
  read locally; browser writes are intercepted. Approval is enabled with an empty
  note, sends the standard audit reason, and the dropdown shows Shoaib by name.
- Verified `node tmp/sales-approval-live/verify-live.mjs`: served Sales bundle hash
  matches the new build, all 20 API readiness checks pass, unauthenticated Sales
  requests remain 401. `verify-quotation.mjs` validates actual QTN-001 approval,
  zero tax, full database constraints and an audit entry inside a rolled-back
  transaction. QTN-001 remains draft version 1; no business approval was committed.
- The live independent-reviewer directory is empty: Shoaib is currently the only
  available creator-approval option. Other accounts must already have active
  company access and Sales approval permission to appear as independent reviewers.
- Evidence and restart/rollback metadata: `tmp/sales-approval-live/`. Users should
  refresh `http://localhost:3000`; the unrelated old test server on 3200 was left
  untouched. No remote deployment, permission grant or financial posting occurred.

### Second local activation follow-up

- Replaced the remaining stale web listener on port 3200 (old process 19984)
  with the same verified Sales release used on 3000. Both local web addresses
  now serve the updated dropdown and approval button.
- Found a separate live transport failure: the API allowed origins on port 3000
  but returned no CORS approval headers for localhost/127.0.0.1 port 3200.
  Updated only the local release configuration helper to append those two exact
  loopback origins, retaining the existing allowlist, cookies and CSRF checks.
  Restarted API 4000 and refreshed the local launcher runtime metadata.
- `node tmp/sales-approval-live/verify-browser.mjs http://127.0.0.1:3200` passes
  all four light/dark desktop/mobile cases. The workflow requests are fixtures;
  no business approval was committed by the browser checks.
- `node tmp/sales-approval-live/verify-origins.mjs --check` passes real API
  preflight checks for both hostname forms on 3000/3200. An unrelated external
  origin still receives no allow-origin header.
- `node tmp/sales-approval-live/verify-transport.mjs` passes four real browser
  cross-origin POST checks against API 4000 without mocked transport: each
  receives a readable 401 response with no session, proving CORS works while
  authentication remains enforced. `verify-live.mjs` and rolled-back actual
  QTN-001 approval/database-constraint validation also pass after restart.
- Preview API 4054 was stopped. Evidence is under `tmp/sales-approval-live/`.
  Port 3200 is no longer an old test build; both 3000 and 3200 are now supported
  local web listeners. Refresh any browser tab that has older JavaScript loaded.

## 2026-12-03 - Purchase request field alignment and unit labels

- Purchase request Approver now uses `LabeledField`, matching the date fields'
  label spacing, control height and single-column width. Payment forms retain
  their existing horizontal Approver layout, eligibility and selection behavior.
- `ProductUnitSelect` shows a unit name once when its symbol only differs in
  capitalization (for example `Kg`). The redundant base-unit quantity below the
  selector is hidden; genuine conversions from another unit retain their quantity
  and precision feedback. Unit IDs, API contracts and selection callbacks remain
  unchanged. No stylesheets were added or retired.
- Verification passed: `npm.cmd run build`, final `npm.cmd run build:web`,
  `npm.cmd run test:unit -- tests/unit/product-unit-select.test.tsx tests/unit/purchase-document-form.test.tsx`
  (34 tests), changed-file ESLint, Prettier, theme audit write/check, the Impeccable
  detector (no findings) and `git diff --check`.
- Browser geometry and interaction checks passed at 1440/768/390px in light/dark
  themes on the fresh preview and both activated local web addresses (3000/3200).
  They verify equal field dimensions, desktop/tablet alignment, a single `Kg`
  label, aligned Unit/Quantity controls, selection, deletion, no page overflow and
  no JavaScript errors. API transport fixtures prevent business writes.
- Both local web listeners now use the verified standalone build
  `x11HJLoTlR9HpwiBy6M_i` under `tmp/purchase-field-alignment/runtime`.
  The latest local launcher selects that web runtime; the API launcher and API
  process were preserved. All 20 real API readiness checks remain `ok`.
- Evidence, startup helper and previous listener metadata are under
  `tmp/purchase-field-alignment/`, with browser results in `3000/` and `3200/`.
  Safe resume: refresh either local web address. The unrelated duplicate runtime
  migration version 3 remains outstanding; this UI change needs no migration.

## 2026-12-03 - Compact RFQ product lines

- Updated `purchase-document-form.tsx`: Request for Quotation now shares the
  Purchase Request five-column layout (Product code/name, Description, Unit,
  Quantity, Actions). Removed RFQ line account, unit price, tax and line discount
  controls. Purchase Order and Bill pricing/account controls remain available.
- Shared Purchase line delete actions now use the existing Trash2 icon and
  icon-sized Button with an accessible Delete line label/title. Preserved the
  last-line guard, row deletion callback, source line/unit identities, budget
  dimensions, inherited nominal/amount/tax/discount data, document totals,
  document-level adjustments, approval workflows and print attributes. No CSS
  files were added or retired and no API/schema/posting behavior changed.
- Added RFQ save/deletion regression coverage and moved the existing editable
  line-price/discount calculation scenario to Order, where those controls remain.
  `npm.cmd run test:unit -- tests/unit/purchase-document-form.test.tsx tests/unit/product-unit-select.test.tsx`
  passes 35 tests. `npm.cmd run typecheck`, `npm.cmd run build:web`, targeted
  ESLint, Prettier check, theme audit write/check and `git diff --check` pass.
- `playwright test tests/e2e/purchase-flow-layout.spec.ts --workers=1` passes all
  ten scenarios on the packaged production build: RFQ at 390/768/1440 in both
  themes and the existing linked Bill/Receipt workflows. The initial new fixture
  incorrectly returned the request-only expected_version field; it was corrected
  and the entire suite rerun successfully. RFQ cases verify five visible columns,
  keyboard scrolling, icon deletion, last-line guard, and saved data preservation.
- Packaged the verified standalone web runtime under `tmp/rfq-line-cleanup/`,
  switched both local web listeners (3000/3200), and updated only the web branch
  of `tmp/latest-local-runtime/start.ps1`. Build ID: `Gn1EJNQzb5HUDG5E_qCoT`.
  Desktop/light on 3000 and mobile/dark on 3200 each pass an additional live
  browser smoke test. API 4000, database records and financial posting were not
  changed. Browser writes are fixtures; no business document was saved by testing.
- Evidence: `tmp/rfq-line-cleanup/{browser,live-3000,live-3200}/`; rollback metadata
  and the previous launcher are retained beside the packaged runtime. The latest
  existing approver alignment and product-unit selector behavior were preserved.
  Safe resume: use this local web release on either port; the API remains on the
  existing Bank approve/post release. Refresh any tab holding the previous bundle.

## 2026-12-03 - Purchase Order columns and calculated line amounts

- Updated `purchase-document-form.tsx`: removed the PO line account override and
  placed Unit before Quantity. PO columns are Product code/name, Description,
  Unit, Quantity, Unit price, Discount, Tax %, Amount, Actions. Line discount has
  its own column. Existing RFQ/Request layouts and Bill account controls remain.
- The read-only line Amount uses `purchaseTotals(...).lines[index].total`, the
  existing exact-decimal calculation shared with the server. It includes line
  discount, allocated document discount, tax and rounding, excludes separate
  charges, and displays an em dash on incomplete/invalid document amounts.
  Existing product/source/unit/account references, save contracts, document
  adjustments, tax lookup controls, deletion guards and print data were preserved.
- Verification passed: `npm.cmd run test:unit -- tests/unit/purchase-document-form.test.tsx tests/unit/purchase-amounts.test.ts tests/unit/product-unit-select.test.tsx`
  (52 tests), `npm.cmd run typecheck`, `npm.cmd run build:web`, changed-file ESLint,
  Prettier checks, theme audit write/check and `git diff --check`.
- `playwright test tests/e2e/purchase-flow-layout.spec.ts --workers=1` passes 16
  scenarios: PO and RFQ at 390/768/1440px in light/dark and existing linked
  Bill/Receipt flows. Checks cover nine PO columns, no account selector, separate
  discount cell, live amount recalculation/invalid input, saved references and
  amounts, source unit order, row deletion, keyboard scrolling and page overflow.
  Axe on the PO form reports no violations.
- Activated the packaged standalone web build on both local ports 3000/3200 and
  updated the web launcher branch to `tmp/po-line-layout/start.ps1`. Build ID:
  `GJv4fYLm40Wvxdd4dbUvs`. Additional desktop/light (3000) and mobile/dark (3200)
  PO browser checks pass, including `(12 × 12.50 - 2.50) + 10% tax = USD 162.25`.
  Evidence and rollback metadata: `tmp/po-line-layout/`. Browser requests use
  fixtures; no live business document, account assignment or posting was changed.
- No new CSS, dependencies, database migration, contract change or API deployment
  was needed. API 4000 stays on its existing release. The preview on port 3266
  was stopped after validation; refresh existing tabs to load the new web bundle.

## 2026-12-03 - Bill columns and automatic purchase accounting

- Bills now reuse the Order's nine-column presentation: Product code/name,
  Description, Unit, Quantity, Unit price, Discount, Tax %, Amount, Actions.
  Discount has its own cell; Amount uses the shared `purchaseTotals` line total,
  including line discount, allocated document discount, tax and rounding.
- Removed the Bill line nominal-account selector. Existing account IDs remain
  in saved inputs and the server's account resolution is unchanged. Asset category
  selection and asset-registration controls remain available. Source locks on
  Bill unit price, discount and tax, tax lookup controls, quantity editing, budget
  dimensions, lifecycle actions, printable data and existing RFQ/Order work were
  preserved. No API, migration, dependency or stylesheet change was needed.
- Passed `npm.cmd run build` (typecheck and production build),
  `npm.cmd run test:unit -- tests/unit/purchase-document-form.test.tsx tests/unit/product-unit-select.test.tsx`
  (37 tests), changed-file ESLint, Prettier check, theme audit write/check,
  Impeccable detector (no findings), and `git diff --check`.
- `playwright test tests/e2e/purchase-flow-layout.spec.ts --workers=1` passed all
  18 fixture-based scenarios against the packaged production build. Six Bill
  cases cover 390/768/1440px in light/dark, the nine columns, separate Discount,
  calculated Amount, hidden account control, inherited locks, accessibility,
  responsive scrolling and linked Bill/Receipt navigation. The unit regression
  also verifies recalculation, invalid input and preservation of a hidden account
  on save. No browser test writes reached a business API.
- Activated standalone build `WTMPH3jIA7xebOoAcL5Xs` on local ports 3000/3200;
  all six Bill cases passed again on each address. Updated only the local web
  launcher to `tmp/bill-line-layout/start.ps1`. API 4000 was preserved and its 20
  readiness checks remain `ok`. Evidence, source baseline and rollback metadata
  are under `tmp/bill-line-layout/`; the temporary preview on 3265 was stopped.
  Safe resume: refresh either local web address to load the new bundle.

## 2026-12-04 - Delete in-progress Bank Reconciliations

- Added an Actions column and accessible trash button to the live reconciliation
  register. Only `in_progress` rows expose Delete to users with the existing
  `banking.reconciliation.match` management permission, outside impersonation.
  A shared Dialog confirms the action, retains the row on failure and reuses the
  idempotency key on retry. Draft, submitted and approved rows have no delete action.
- Added documented `DELETE /api/v1/banking/reconciliations/{id}` contracts,
  generated client, feature adapter, service and repository support. The API
  enforces authentication, company/tenant permission, CSRF/origin, If-Match,
  idempotency and current lifecycle state. Submitted or processed adjustments
  prevent deletion. No posted journal or bank transaction is removed.
- Finance migration 0046 adds deletion metadata and database guards. Reconciliation
  headers, captured populations, selections, matches, draft adjustments and audit
  history are retained. Provisional matches are rejected and draft adjustments
  retired atomically so the imported statement and period can be reused. Deleted
  evidence cannot be mutated or restored through ordinary writes. Banking API
  readiness now requires Finance 0046. No stylesheet or dependency was added.
- Passed `npm.cmd run build`, generated API `npm.cmd run api:check`, targeted
  ESLint/Prettier checks, theme audit write/check, Impeccable detector (no findings),
  and `git diff --check`. Reconciliation unit command
  `npm.cmd run test:unit -- tests/unit/banking-reconciliation tests/unit/banking-statement-reconciliation-api-router.test.ts tests/unit/bank-reconciliation`
  passes 45 tests across 10 files.
- The standard integration command fails during setup on the existing duplicate
  runtime migration 0003. No migration history was edited. The disposable-database
  command `npx.cmd vitest run --config tmp/reconciliation-delete/vitest.integration.config.mts tests/integration/banking-reconciliation-authority.test.ts`
  (with the existing test bootstrap database setting) passes both PostgreSQL
  scenarios. They verify status/permission/impersonation/version restrictions,
  deletion replay and conflicting keys, retained immutable evidence, same-import
  and period reuse, draft-adjustment retention and processed-adjustment rejection,
  and unchanged journal/accounting-event counts, alongside existing approval tests.
- `playwright test tests/e2e/bank-reconciliation-delete.spec.ts --workers=1`
  passes six cases against packaged production build `nOYa87jMkxisGuGpX7rZF`
  at 390/768/1440px in light/dark. Dialog Axe checks pass. The initial run had an
  incorrect assertion that used an accessibility query for a background row while
  its modal was open; the assertion was corrected and the complete suite passed.
  Browser writes are intercepted fixtures. Evidence: `tmp/reconciliation-delete/browser-final/`.
- Activated after the reported delete failure: correlation reference
  `c163bda2-78f0-473f-8524-67975cb1b69c` identifies a DELETE returning generic 404
  from the previous API release, whose router lacks the new deletion endpoint.
  Refreshed the Finance-45 snapshot, verified the prepared artifact/migration
  hashes, applied only Finance 0046 and compared all 13 table checksums. Existing
  reconciliation, statement, journal and accounting records remain unchanged.
- Verified the pinned API on preview 4056, switched API 4000 to
  `tmp/reconciliation-delete/api-release/source` and updated only the API branch
  of `tmp/latest-local-runtime/start.ps1`. Both web services retain the latest
  Bank Transfer delete-icon build and already contain the reconciliation UI.
  All 20 readiness checks pass. Rollback metadata and verification results are
  under `tmp/reconciliation-delete/`; the API preview was stopped.
- Re-ran the 45 focused unit/API tests and `npm.cmd run api:check` successfully.
  The disposable PostgreSQL integration run initially timed out in its 60-second
  setup hook; the same command passed both scenarios on retry (58.62 seconds).
  Six fixture browser cases pass again on web 3000. The requested reconciliation
  remains in progress and undeleted; retry its Delete action in the live UI.

## 2026-12-04 - Bank Transfer row alignment and separate bank charges

- Updated `banking-transfer-entry.tsx` to top-align the table's body cells,
  overriding the shared record table's middle alignment. Bank charges now have
  their own column beside Amount, with the charge input at the same height and
  top position as Date, From Bank, Reference, Mode, To Bank, Details and Amount.
  Column widths and horizontal scrolling keep the date and amount fields usable
  on narrow screens. Exchange-rate and footer spans now cover all nine columns.
- Preserved optional add/remove charges, source-currency hints, saved charge
  values, transfer totals, account filtering, permissions, approval and posting
  safeguards. FX cards and the shared table primitive were left unchanged.
- Passed transfer unit tests (16), `npm.cmd run typecheck`,
  `npm.cmd run build:web`, changed-file ESLint, test-file Prettier checks,
  `node scripts/audit-ui-theme.mjs --write` / `--check` and `git diff --check`.
  The six fixture-based `bank-transfer-menu.spec.ts` browser cases pass at
  390/768/1440px in light/dark, covering equal control heights/top positions,
  separate charge/amount cells, charge removal/reset, date clipping, page
  overflow, existing FX behavior and Axe accessibility checks on the line table.
- Activated standalone build `2T11uN2KUMdECOEIFergx` on local ports 3000/3200.
  Additional desktop/light (3000) and mobile/dark (3200) browser checks passed;
  the temporary preview on 3273 was stopped after validation.
  Evidence, release hashes, launcher and rollback metadata are under
  `tmp/bank-transfer-columns/`. No API deployment, migration or live financial
  write was performed. Safe resume: refresh either local web address.

## 2026-12-04 - Bank Transfer delete icon

- Replaced the Transfer table's text Delete action with the existing Lucide
  trash icon and shared Button icon size. Preserved the accessible label,
  added a tooltip and retained the existing handler and last-line/read-only
  guards. The separate Bank charges column and row alignment are unchanged.
- Passed `npm.cmd run test:unit -- tests/unit/banking-transfer-entry.test.tsx`
  (16 tests), `npm.cmd run build:web` with isolated
  `NEXT_DIST_DIR=tmp/bank-transfer-delete-icon/build`, changed-file ESLint,
  theme audit write/check and `git diff --check`. The first shared-output build
  was stopped for isolation; the isolated production build and type checks passed.
- The packaged preview verified an icon-only button, accessible label/tooltip,
  deletion from two rows and protection of the final row, with all business
  requests intercepted. Build `NoGwlgiCsbcB4XWct19Ev` is running on local ports
  3000/3200; desktop/light and mobile/dark icon checks passed on both addresses.
  Evidence and local runtime helpers are under `tmp/bank-transfer-delete-icon/`.
  The preview on 3273 was stopped. API 4000 and financial data were unchanged.

## 2026-12-04 - Bank statement upload validation and templates

- Moved Statement Ref. No. before the attachment and Upload controls. Missing
  bank/reference/file validation now names and focuses the field. A chosen Excel
  attachment remains selected for retry. Explicit Excel/CSV download actions and
  standard-column, single-bank and transfer direction guidance replace the
  file-extension-dependent sample action. Shared semantic controls/theme remain.
- Fixed bounded XLSX parsing for package-absolute worksheet paths, empty formatted
  rows, native ISO dates and Excel's 1900/1904 serial date systems. Invalid dates,
  the fictitious 1900 leap day, unsafe paths, ZIP limits and existing authorization,
  duplicate review, exact monetary calculations and no-posting behavior remain.
- Evaluated Payment/Receipt nominal account, date, method, reference, description,
  dimensions and approval requirements, and Transfer bank/currency/direction fields.
  The upload remains statement evidence rather than a payment/receipt/transfer
  posting import. Updated the existing statement/reconciliation operations runbook.
- Prepared outputs/bank-import-20261204/bank-statement-template.xlsx and CSV with
  standard headers. Excel has a blank Statement worksheet and a separate guide
  with four synthetic examples. Rendered both sheets and verified a filled
  disposable copy through the real parser/normalizer: dates, amounts, references
  and money-in/out directions all passed, with no demo rows in the delivered
  Statement worksheet. The original bank_feed.xlsx was not supplied.
- Passed full npm.cmd run build, final isolated npm.cmd run build:web using
  NEXT_DIST_DIR=tmp/bank-import-template/build, API build, 53 focused import unit
  tests, 6 budget consumer tests, changed-file ESLint and Prettier, theme audit
  write/check and git diff --check. Six fixture browser checks passed in light/dark
  at 1440/768/390px, covering downloads, focus/errors, attachment preservation,
  multipart request/CSRF, page overflow and Axe. Live-address checks on 3000 and
  3200 also passed with intercepted financial requests.
- Activated web build XLR-Zp_hB8dK968J7sCvw on local ports 3000/3200 and the
  two-module import API overlay on 4000 from the latest active API baseline.
  API readiness is ok. This batch applied no migrations and imported/posted no
  bank records. Preview ports 3276/4068 were stopped. Runtime pins, rollback
  metadata and browser evidence are under tmp/bank-import-template/.
  Safe resume: refresh the local app, enter the statement reference, fill the
  template's Statement sheet, select Standard columns, upload and review rows.

## 2026-12-04 - Prefilled bank statement download examples

- The in-app CSV and XLSX download endpoints now include two editable example
  transactions: Debit/Payment 100.00 and Credit/Receipt 200.00, dated on the UTC
  download day. Each has a clearly marked example reference and replace-before-
  upload description. Headers, Standard columns and one positive amount per row
  remain unchanged. CSV uses `dd/MM/yyyy`; XLSX uses formatted native date cells
  and numeric amounts, valid with all four supported date-format selections.
- `DATE_INVALID` now explains that the date is missing/invalid and names the
  expected text format, with native-date guidance for XLSX. Existing uploaded
  transaction dates are never guessed or overwritten. Updated the statement
  operations runbook with format and example-replacement instructions.
- Passed API TypeScript build, 43 focused service/parser/router unit tests,
  changed-file ESLint/Prettier and `git diff --check`. Tests round-trip both
  template formats through the real parser/normalizer and verify both directions,
  amounts, current dates and absence of tenant data. Independent openpyxl reading
  confirms three worksheet rows, native Excel dates and numeric debit/credit cells.
- Activated the one-module statements/service API overlay on 4000 from the
  existing bank-import-template baseline. All 20 readiness checks pass; both web
  addresses keep their existing build and use this API for fresh downloads.
  Reconciliation deletion and the preceding native Excel parser fixes are
  preserved. No migration, import or accounting write was performed. Evidence,
  generated verification files and rollback helpers: `tmp/bank-template-examples/`.

## 2026-12-04 - Bank Revaluation exchange-rate boxes and Apply guidance

- Added the missing read-only base-to-selected and selected-to-base rate inputs
  in `banking-revaluation-workspace.tsx`, using shared Input controls and semantic
  theme tokens. Rates load from the company-scoped active rate directory, bounded
  to one result effective on or before the valuation date. The applied server
  snapshot takes priority; the exact-decimal reciprocal is informational only.
  Delayed lookups cannot replace rates for a newer selection. Users without rate
  directory permission still receive the rates through the authorized preview.
- Added an accessible hint beside Apply identifying missing currency/date,
  unverified policy or required policy activation. Missing-rate guidance points
  to Finance / Currencies. Preserved all API contracts, policy controls, draft
  saving, permissions, approval/posting safeguards and existing working changes.
  No stylesheet or shared primitive was changed or retired.
- Passed `npm.cmd run test:unit -- tests/unit/banking-revaluation-workspace.test.tsx
  tests/unit/bank-revaluation-live-routing.test.ts tests/unit/banking-revaluation-shell.test.tsx`
  (20 tests), `npm.cmd run typecheck`, and `npm.cmd run build:web` with
  `NEXT_DIST_DIR=tmp/bank-revaluation-rates/build`. Changed-file ESLint,
  test-file Prettier checks, theme audit write/check and `git diff --check` passed.
- All six `bank-revaluation-layout.spec.ts` browser cases passed on the isolated
  preview and active port 3000 in light/dark at 1440/768/390px, including Axe,
  disabled Apply guidance, both rates before/after Apply, error/retry, request
  scope/CSRF/idempotency, draft-only saving, reset and horizontal keyboard scroll.
  Desktop/light and phone/dark also passed on port 3200. Visually reviewed desktop
  light and phone dark screenshots under `tmp/bank-revaluation-rates/evidence/`.
  No new theme exceptions were found.
- Activated local web build `9Bn9i5NbE1csUruqGRREJ` on ports 3000/3200. Local
  launchers and rollback metadata remain under `tmp/bank-revaluation-rates/`.
  API 4000 was not restarted. Browser business requests were intercepted; no
  company rate, policy, bank record, journal or database migration was written.
  Safe resume: refresh Nexora, select a currency/date, configure the company
  gain/loss policy if prompted, then Apply. Rate maintenance stays in the
  governed Finance / Currencies workflow.


## 2026-12-04 - Confirmed deletion of ERP document drafts

- Added shared confirmed trash controls across Banking, Finance subledger, Sales,
  Purchasing, Stock/transfers, Manufacturing, budget versions, fixed assets and
  active HR/payroll draft views. Existing employee/requisition/lifecycle/leave,
  and manual-journal draft deletion/cancellation remains available. Fleet entries
  and payroll periods have no persisted draft lifecycle; their rules are preserved.
  API-only HR proposal workflows have draft cancellation where no active view
  exists. Ordinary masters/configuration retain their existing rules.
- Preserved company/tenant and maker policies, live permissions, concurrency,
  idempotency, immutable audit evidence and consumed/posted protections. Failed
  deletion stays visible for retry; successful deletion refreshes the register.
  Source reservations can be reused without erasing their historical links.
  Removed no stylesheet and introduced no new font or palette override.
- Shared controls changed: `DraftDeleteButton`, `HrConfirmDeleteButton`. Domain
  registers changed in Banking, budget, Finance, assets, HR, Inventory,
  Manufacturing, Purchasing and persistent Sales. Asset refresh uses state plus
  its existing cancellable loading effect. All use semantic Tailwind/shadcn UI.
- Final typecheck, API build, generated-client check, 23 contract cases,
  focused domain unit/database suites and production web build passed. All 12
  final production-preview browser cases passed in light/dark at 1440/768/390px,
  including eligibility, confirmation/cancel, refusal/retry, version/CSRF, Axe and
  overflow. Active desktop-light/phone-dark checks cover ports 3000 and 3200.
  Browser mutations were intercepted. Desktop-light Bank and phone-dark Sales
  screenshots were visually inspected; evidence is under
  `tmp/erp-draft-deletion-final/{browser,active-3000,active-3200}/`.
- Theme audit write/check reports zero direct feature-view font/color exceptions
  across 141 view source files. Whitespace check passed. Changed-file style
  comparison found zero introduced lint findings across 152 files; existing HR
  offer/source lint and HR contracts/source formatting debt remain identical to
  HEAD. Exact findings are in `tmp/erp-draft-deletion/style-evidence.json`.
- Applied additive Finance48, Procurement9, Inventory10, Manufacturing6, Sales7,
  HR157, FixedAssets8 and Budget4. Before/after record counts and digests matched
  for 254 existing business tables; no deletion events or financial posting were
  produced by deployment. Active local build is `nHP_dMzwvCgiSmSMGIR6M` on
  3000/3200; API 4000 is healthy. Pinned manifests, rollback launchers and route
  evidence are under `tmp/erp-draft-deletion-final/`.
- Full coverage and exact verification are recorded in
  `.planning/phases/01-erp-draft-deletion/01-05-SUMMARY.md`. Safe resume: refresh
  Nexora, open a draft register and use the trash icon. Linked/consumed drafts
  continue to explain the dependent record that must be handled first. No real
  company document was deleted for verification.

## 2026-12-04 - Transaction currency headers and existing Cash on Hand

- Manual Journal now uses Date / Currency / Ref. No. Company currency options
  include USD, AED and PKR. Selecting PKR returns the existing Cash on Hand
  nominal 230901; no replacement account or historical reclassification is made.
  Native line amounts, rate evidence, rounded base totals and persisted details
  follow server currency authority. Changed or missing rates fail visibly.
- Shared `TransactionCurrencyField` uses semantic Tailwind and shared controls.
  No stylesheet was added or retired. Existing form callbacks, bank ownership,
  approval, draft, idempotency and no-posting safeguards were preserved.

| Entry surface | Currency behavior |
| --- | --- |
| Manual Journal | Select active company currency; same-currency cash/bank accounts; effective company rate |
| Recurring Journal | Fixed company base currency |
| Banking payment, receipt and batch | Fixed selected cash/bank currency |
| Banking transfer | Source currency display; each line retains destination currency and FX controls |
| Statement import and reconciliation | Fixed selected bank currency |
| Revaluation basis | Date precedes existing foreign-currency selector; base currency remains visible and unavailable for revaluation |
| Persistent and prototype Sales documents | Existing selector moved beside date/reference; source locks retained |
| Customer receipts and Sales money forms | Existing supported account/transaction currency behavior retained beside date/reference |
| Purchase request/RFQ/order/receipt/return | Existing selector after document date, before external reference |
| Purchase bill | Currency after document date, before supplier invoice reference |
| Purchase payment and batch payment | Existing fixed Payment currency after document date; selected bank remains its authority |
| Asset registration and lifecycle | Fixed asset/company base currency; original source FX evidence retained |
| Budget version, stock movement, payroll payment | Fixed workflow/company valuation or payroll currency |
| Fleet fuel and maintenance costs | Fixed company base currency from the company-scoped Fleet API; supplier billing remains separate |

- Finance49 is additive. Local backup and before/after count/digest evidence are
  under `tmp/journal-currency/`. All checked financial rows matched across the
  migration and read-only acceptance. An existing live authorized account loaded
  options through the real repository; all three currencies and the unchanged PKR
  cash nominal were returned with a valid company rate. No owner Journal or other
  financial transaction was created, posted or reversed for verification.
- Targeted unit suites passed: 193 cases across Journal contracts/actions/forms,
  Banking payment/receipt/transfer/import/revaluation, Purchase, customer receipts
  and payroll payment. Purchase's final dedicated-header rerun passed 34 cases.
  Two real database Journal lifecycle tests passed, including legacy base entries,
  eligibility, missing/stale rates, scale, base-rounding imbalance, FX posting,
  replay and original-rate reversal. Full integration bootstrap remains blocked by
  the pre-existing duplicate runtime migration 0003; the bounded temporary config
  migrates real domain schemas on disposable port 55433 while retaining runtime2.
  No financial repository or posting service was mocked in that run.
- `npm.cmd run typecheck`, API compilation, `npm.cmd run api:check`, seven OpenAPI
  contract tests, affected-file ESLint, theme audit write/check and whitespace
  verification passed. Production preview build and responsive browser evidence
  are under `tmp/journal-currency/`; final activation and browser results follow.
- The final 193-case form suite passed serially (`--maxWorkers=1
  --no-file-parallelism`). A simultaneous browser/unit run had hit five-second
  timeouts and overlapping React `act` cleanup; the clean serial rerun passed
  without changing application behavior or test timeouts. Nine Fleet contract
  cases also passed. The Purchase payment browser fixture now supplies an active
  company and selects a bank before allocating currency-matching bills.
- Final production build `auNYF0M8HIB5XXrvOjp4N` is active on local ports 3000
  and 3200; API 4000 reports `journal_currency: ok`. The launcher's stale
  `$LASTEXITCODE` check initially interrupted activation after successful API
  startup. The recorded baseline was recovered, the check was corrected, and
  activation completed with consistent runtime metadata and healthy services.
- Browser verification passed all 42 distinct preview cases: Revaluation6,
  Purchase flow18, Purchase payment6, Sales6, Journal4 and Fleet2. Final packaged
  Journal/Fleet verification passed six cases, including keyboard tab order, all
  three currency choices, existing PKR Cash on Hand selection, fixed Fleet
  currency, light/dark desktop/phone layout, no horizontal overflow and Axe.
  Eight active-port checks passed: six on 3000 (Journal, Fleet, Revaluation)
  and two Journal checks on 3200. These browser business requests were intercepted.
  Final Journal desktop-light and phone-dark screenshots were visually reviewed;
  screenshots are under `tmp/journal-currency/evidence/`.
- Safe resume: refresh Nexora; in Manual Journal select PKR before choosing
  Cash on Hand. Use the company's governed Currencies workflow for rate changes.
  Local migration, pinned manifests, active/previous metadata, logs and backup
  are retained under `tmp/journal-currency/`. Do not restore the old base-only
  Journal API after foreign-currency Journal records exist.

## 2026-12-07 - RFQ field alignment and helper removal

- Aligned the Purchase header Currency label spacing with its neighboring date
  and reference controls. RFQ product cells use top alignment so description,
  unit and quantity boxes share the same baseline even with additional content.
- Removed the RFQ-only Budget period & dimensions expander and the duplicate
  base-quantity text below Unit (for example `1 Kg`). Other Purchase document
  budget controls and unit evidence remain available. Existing RFQ budget,
  dimensions, unit snapshots, quantities, source links and saved pricing remain
  in the document payload. No financial or persistence rules changed.
- All 34 `purchase-document-form.test.tsx` cases passed with
  `npm.cmd run test:unit -- tests/unit/purchase-document-form.test.tsx --maxWorkers=1`.
  Affected-file ESLint, theme audit write/check, mechanical UI scan and
  `git diff --check` passed. No stylesheet was added or retired and no new
  typography/color exception was introduced. Browser and activation evidence
  is retained under `tmp/rfq-box-alignment/`.
- Final RFQ checks passed in light/dark at 1440/768/390px: header and row control
  bounds align within one pixel, both helper sections are absent, horizontal
  keyboard scrolling still works, and draft saving retains source/accounting
  metadata. Desktop-light and phone-dark screenshots were visually inspected.
  Production build `S3mmc9OS9zgJlpB5A13Mw` passed before the concurrent tax release.
- A separate `PurchaseLineTaxSelect` edit arrived during the second build. The
  broader Order comparison encountered its changed `Tax` header versus the old
  `Tax %` expectation; that independent UI/test work was left intact. The current
  shared-source RFQ regression passed (one case, 35 unrelated cases skipped).
  An older-baseline isolated build was prepared, then cancelled when the parallel
  release was found to include the completed RFQ changes. No older candidate was
  activated over the tax work.
- Active release is `SssKRvcgLNMW9q27dqMOH` from
  `tmp/purchase-tax-combobox/runtime`. All six RFQ cases passed on port 3000 and
  desktop-light/phone-dark passed on 3200. API runtime 4000 was unchanged. These
  browser business requests were intercepted; no owner record was saved or posted.
  Safe resume: refresh Nexora and reopen the RFQ. Retain the current shared release;
  do not activate the older RFQ-only snapshot under `tmp/rfq-box-alignment/`.


## 2026-12-07 - Purchase line tax combobox and column alignment

- Replaced the stacked tax percentage, external tax search and native tax select
  in purchase lines with `PurchaseLineTaxSelect`, using the existing shared
  inline-search `SearchableSelect`. The same visible field searches configured
  taxes, offers a validated manual percentage and supports No tax. Search text
  alone does not change the selected tax or calculated amount. Retained saved
  taxes and inherited/locked Bill and receipt terms remain protected. Existing
  tax-directory permission and manual-only access rules are preserved.
- Purchase line tables use the document presentation of the shared Table,
  explicit top cell alignment, a wider tax column and safe horizontal scrolling.
  This removes the record-table vertical centering overrides that compounded
  the stacked-control overlap. Unit/Quantity order, discount/amount columns,
  product accounting, budget details, totals and delete actions remain intact.
  No stylesheet, shared primitive, font or palette was changed or retired.
- Passed `npx.cmd vitest run --config vitest.unit.config.ts
  tests/unit/purchase-document-form.test.tsx` (36 tests), focused ESLint and
  Prettier checks for both purchase components and the two test files,
  `git diff --check`, and theme audit `--write`/`--check` (zero direct feature-view
  font/color exceptions across 141 view source files). Production
  `npm.cmd run build:web` passed, including TypeScript, with
  `NEXT_DIST_DIR=tmp/purchase-tax-combobox/build` and the existing API proxy.
- Six `purchase-tax-combobox.spec.ts` cases passed on the production preview:
  light/dark at 1440/768/390px. Checks cover exactly one accessible visible tax
  input, no separate native select/search, column containment/top alignment,
  configured/manual/no-tax calculations, independent rows, invalid-rate refusal,
  Escape restoring selection, Axe and document overflow. Initial strict flow
  fixture projection and hidden accessibility-input counting were corrected;
  no production contract or accessibility behavior was relaxed.
- Desktop-light and phone-dark screenshots were visually reviewed. Browser
  evidence is under `tmp/purchase-tax-combobox/browser-final/`; active-address
  smoke evidence is under `active-3000/` and `active-3200/`. All browser business
  mutations were intercepted; no company tax, purchase or accounting record was
  written. No API restart or database migration was needed.
- Activated source-pinned local web build `SssKRvcgLNMW9q27dqMOH` on ports
  3000/3200 from the latest journal-currency baseline. Rollback starters, prior
  runtime metadata and hashes are retained in `tmp/purchase-tax-combobox/`.
  Safe resume: refresh Purchase Order/Bills and use the tax field's arrow or
  type a tax name/code or percentage, then select the matching option.


## 2026-12-07 - Remove supplier-default Bill payment term option

- Removed only the ?Use reviewed supplier financial terms? choice and its
  obsolete supplier-default selector branch from `purchase-bill-details.tsx`.
  New Bills explicitly default to Specific due date, with an editable due-date
  field. Saved explicit terms, all eight remaining scheduled choices, their
  labels/calculations and the rest of the Bill form remain unchanged. The tax
  combobox and preceding purchase layout fixes are preserved. No shared style,
  font, palette, API contract or database migration changed.
- Passed the affected form and payment-term unit suites (50 tests), scoped
  ESLint/Prettier, `git diff --check`, theme audit write/check and production
  `npm.cmd run build:web` including TypeScript, with
  `NEXT_DIST_DIR=tmp/purchase-bill-term/build`.
- Four browser cases passed on the production preview in light/dark at
  1440/390px; desktop-light passed again on active port 3000 and phone-dark on
  3200. Checks verify exact remaining options, removed-option absence, editable
  manual dates, unchanged immediate/15-day calculations, contained controls,
  Axe and overflow. Test setup initially used a wrong route and measured a
  display-contents wrapper; both fixture/assertion issues were corrected.
- Visually reviewed the desktop Bill screenshot with the short default label
  contained in its field. Evidence, pins and rollback helpers are under
  `tmp/purchase-bill-term/{browser-passed,active-3000,active-3200}/`.
  Activated local build `30xotBNMH-ckCu1_sCtJD` on 3000/3200. All business
  requests in browser tests were intercepted; no purchase/financial records
  were written, and API 4000 was not restarted. Safe resume: refresh Bills.

## 2026-12-07 - Sales receipt register and form alignment

- Sales -> Receipts now opens the existing register/work page, with an
  authorized Add New action opening the receipt form. Cancel and Save and Close
  return to the register. Explicit new-entry links and invoice-linked receipt
  entry continue to open the form directly.
- Removed Mailing Address and its unnecessary customer-address fetch from
  `customer-receipt-form.tsx`. Reused the shared stacked `LabeledField` and a
  responsive equal-width grid (three/two/one columns). Date, Currency and
  Ref. No. remain consecutive. The bank still controls currency; allocations,
  exact decimal totals, notes, print, draft saving and approval/posting guards
  remain unchanged. No stylesheet, API contract or database migration changed.
- Verification passed:
  - `npm.cmd run test:unit -- tests/unit/customer-receipt-form.test.tsx tests/unit/bank-currency-settlement.test.tsx --maxWorkers=1 --no-file-parallelism`
    (20 tests). Updated four older settlement assertions to the already-shared
    disabled currency dropdown; the initial run exposed those stale assertions.
  - `npx.cmd eslint app/features/finance/components/customer-receipt-form.tsx app/features/finance/views/multi-currency-workspace.tsx app/features/sales/views/persistent-sales-workspace.tsx tests/unit/customer-receipt-form.test.tsx tests/unit/bank-currency-settlement.test.tsx tests/e2e/sales-form-layout.spec.ts`.
    Scoped Prettier check, `git diff --check`, theme audit `--write`/`--check`
    and the Impeccable detector passed (no detector findings).
  - `npm.cmd run build:web`, with `NEXT_DIST_DIR=tmp/sales-receipt-layout/build`
    and the existing local API proxy, passed compilation and TypeScript.
  - `node node_modules/@playwright/test/cli.js test tests/e2e/sales-form-layout.spec.ts --workers=1 --output=tmp/sales-receipt-layout/browser-preview`
    passed six fixture-backed cases at 390/768/1440px, light/dark, on preview
    3291. Checked register-first entry, Add New/Cancel, address removal, all ten
    control widths/heights and row/column alignment, document overflow, exact
    balances, retry idempotency, Save and New/Print/Close and existing Sales forms.
    Desktop-light and phone-dark passed again on active ports 3000 and 3200.
- Visually reviewed desktop-light receipt/register and phone-dark receipt
  screenshots. Evidence and rollback helpers are under
  `tmp/sales-receipt-layout/{browser-preview,active-3000,active-3200}/`.
  Activated build `Oq4AEhmeXSK42DTBSvgxH` on 3000/3200 after checking source
  pins and preserving the preceding Bill payment-term and tax fixes. Browser
  business requests were intercepted; no financial records were written and
  API 4000 was not restarted. Safe resume: refresh Sales -> Receipts.
- The full source-pin guard passed immediately before activation. A final
  guard subsequently detected a new, independent edit to
  `purchase-document-form.tsx`; that later Purchasing work is not in this
  packaged release. It was preserved without rebuilding or overwriting it.
  Receipt-only source pins still match the verified active build.


## 2026-12-07 - Quantity-focused Receive Products entry

- Receive Products lines now show product identity/read-only description, inherited
  Unit, editable Quantity and the existing trash action. Unit precedes Quantity.
  Hidden only on receiving: price, tax, line discount, asset/account/budget controls,
  conversion helper, additional charges/discount panel and financial totals.
  Order/Bill/RFQ/Request presentation, document/source fields, notes, approval,
  source locks and partial-receipt validation remain unchanged.
- Commercial terms remain in the request model and existing server workflow.
  The new regression verifies a partial receipt retains account/category/budget
  fields, source price/tax and unit while allocating source discounts/charges from
  the existing consumption metadata. No financial calculation or API changed.
  Description is displayed from the approved order rather than editable on receipt.
- Changed `purchase-document-form.tsx` and its focused unit/browser tests; no
  stylesheet, shared primitive, font or palette was changed or retired.
- Passed `npx.cmd vitest run --config vitest.unit.config.ts
  tests/unit/purchase-document-form.test.tsx` (38 tests), focused ESLint/Prettier,
  `git diff --check`, semantic theme audit write/check (zero direct feature-view
  font/color exceptions across 141 source files), and production
  `npm.cmd run build:web` including TypeScript, with
  `NEXT_DIST_DIR=tmp/purchase-receiving-quantity/build`.
- All six `purchase-receiving-quantity.spec.ts` browser cases passed in light/dark
  at 1440/768/390px. They verify exact columns/order, only Quantity editable per
  row, absence of commercial fields/totals, fractional receiving, line removal,
  last-line protection, Axe and page overflow. Desktop-light and phone-dark also
  passed on active local ports 3000 and 3200 respectively. Desktop screenshot was
  visually inspected; evidence is in `tmp/purchase-receiving-quantity/browser/`
  and `active-3000/`, `active-3200/`.
- Activated pinned build `rkINIW6Xf0kopd8Pg-Np2` from the latest
  sales-receipt-layout baseline. Rollback metadata and runtime helpers remain
  under `tmp/purchase-receiving-quantity/`. Browser writes were intercepted; no
  real receipt, stock, accounting record or migration was written. API 4000 was
  not restarted. Safe resume: refresh Receive Products and enter received Qty.

## 2026-12-07 - Persist customer receipt payment modes

- Replaced the disabled Mode placeholder in `customer-receipt-form.tsx` with
  Bank transfer, Cheque, Cash, Online, Direct debit and Card. Shared labels/options
  now live in `app/shared/constants/receipt-methods.ts`, also used by Banking
  receipt entry. Preserved the form grid, currency authority and existing controls.
- Added optional, enum-validated `receipt_method` to the settlement contract;
  the existing API validates and stores it in the operation JSON payload and
  audit input. Generated OpenAPI/client outputs together. Older operations and
  clients without a mode remain compatible. No migration or posting-rule change
  was needed. The selected mode appears in saved operation review and draft
  printing; Save and New/Close and Cancel reset it, while retries preserve it.
- Passed verification:
  - `npm.cmd run test:unit -- tests/unit/customer-receipt-form.test.tsx tests/unit/bank-currency-settlement.test.tsx tests/unit/subledger-receipt-mode.test.ts tests/unit/banking-receipt-entry.test.tsx --maxWorkers=1 --no-file-parallelism`
    (45 tests); `npm.cmd run test:contract -- tests/contract/openapi.test.ts`
    (7 tests); `npm.cmd run api:check`.
  - `node node_modules/vitest/vitest.mjs run --config tmp/receipt-payment-mode/vitest.persistence.config.ts --maxWorkers=1 --no-file-parallelism`
    (6 tests with the existing test bootstrap URL). Each method saved, retried
    idempotently and reloaded as a draft with no receipt journal. The disposable
    database was removed. This configuration uses the exact packaged API and
    its deployed migration set, avoiding an unrelated duplicate runtime 0003 in
    the working tree. The initial candidate-source harness lacked a root
    tsconfig; switching it to the actual compiled candidate resolved that setup
    failure without altering domain checks.
  - `npm.cmd run build:web` with `NEXT_DIST_DIR=tmp/receipt-payment-mode/build`
    passed compilation and TypeScript. Scoped ESLint/Prettier, theme audit
    write/check, `git diff --check` and the UI detector passed (no findings).
  - Six `sales-form-layout.spec.ts` browser cases passed on preview 3292 in
    light/dark at 390/768/1440px; desktop-light and phone-dark passed again on
    active 3000/3200. Checked all mode choices, preserved alignment, mode request
    payloads, retry/reset behavior, printed Cheque mode and existing Sales flows.
- Visually reviewed phone-dark receipt and desktop draft-print evidence in
  `tmp/receipt-payment-mode/browser-preview/`. API candidate 4012 and active
  API 4000 readiness passed. Activated web build `oiab8lX6OjKjSJ91GlgWj` on
  3000/3200 and the backward-compatible schema on API 4000. The API package
  preserves the journal-currency baseline and overlays only the receipt schema;
  source pins also preserve the newer Receive Products release. Rollback
  metadata/helpers and active-browser evidence are under
  `tmp/receipt-payment-mode/`. Browser business mutations were intercepted;
  actual persistence tests used only the disposable database. Safe resume:
  refresh Sales -> Receipts, Add New, then select Mode.

## 2026-12-07 - General BOMs and planning warehouse selection

- Removed the default and per-material warehouse controls from
  `bom-template-sections.tsx`; `bom-form.tsx` no longer carries legacy warehouse
  values into edits. BOM material rows show category/unit, with stock and shortage
  checks remaining on warehouse-specific planning. Existing shared styles,
  quantities, units, estimates, permissions and save behavior are preserved.
- `template-requirements.ts` saves BOM warehouse references as null and builds
  new material requirements exclusively from the warehouse selected in planning
  or direct order entry. Legacy BOM defaults cannot override this choice or
  block planning after their warehouse becomes unavailable. Existing saved plan
  and order recipe snapshots are retained; no bulk rewrite or migration ran.
  Deprecated input fields remain accepted for older clients but are ignored,
  with this documented in the manufacturing contract/OpenAPI.
- Verification passed:
  - `npm.cmd run test:unit -- tests/unit/bom-warehouse-scope.test.tsx tests/unit/bom-template-requirements.test.ts tests/unit/manufacturing-contracts.test.ts --maxWorkers=1 --no-file-parallelism`
    (21 tests), `npm.cmd run test:contract -- tests/contract/openapi.test.ts`
    (7 tests), and `npm.cmd run api:check` after generation.
  - `node node_modules/vitest/vitest.mjs run --config tmp/bom-warehouse-scope/vitest.persistence.config.ts --maxWorkers=1 --no-file-parallelism`
    (6 integration tests with the existing disposable database bootstrap).
    Checked null BOM warehouse persistence, one BOM used at two warehouses,
    material quantities/shortages, invalid warehouse rejection, legacy default
    isolation, conversion, approval and immutable snapshots. The initial legacy
    fixture attempts correctly hit version/audit guards; the final regression
    uses read-only legacy recipe input and normal audited saves, without
    disabling guards or altering audited records. Test databases were removed.
    The configuration uses the compiled API candidate and deployed migration
    set, avoiding the unrelated duplicate working-tree runtime migration 0003.
  - Contracts/API compilation and `npm.cmd run build:web` passed, including
    TypeScript, with `NEXT_DIST_DIR=tmp/bom-warehouse-scope/build`. Scoped
    ESLint/Prettier, theme audit write/check, `git diff --check` and the UI
    detector passed (no detector findings).
  - Six `bom-warehouse-scope.spec.ts` browser cases passed on preview 3293:
    light/dark at 390/768/1440px. Checked warehouse-free legacy BOM editing,
    warehouse-free save payloads, category display, planning warehouse switching,
    selected-warehouse save payloads and page overflow. Desktop-light passed
    again on active 3000 and phone-dark on active 3200. Browser writes were
    intercepted; database tests used only disposable records.
- Visually reviewed desktop BOM and phone planning evidence under
  `tmp/bom-warehouse-scope/browser-preview/`; active evidence is in `active-3000/`
  and `active-3200/`. Activated web build `klwqKJBLmSBDV8nAVzQLY` on 3000/3200
  and the isolated manufacturing module update on API 4000, preserving the
  receipt-mode and preceding releases. Readiness and source pins passed;
  rollback metadata/helpers remain in `tmp/bom-warehouse-scope/`. Safe resume:
  refresh Manufacturing, create the general BOM, then select Material warehouse
  in Production Planning.

## Purchase Return register-first entry (2026-12-10)

- Purchases → Purchase Returns now opens its register (returns, filters and
  paging) with an **Add Purchase Return** button, matching Bills. The return
  form opens only from that button, or directly when arriving from a Purchase
  Bill's Purchase Return action or an asset-specific return link. **Cancel
  purchase return** closes the form, leaving bill or asset context. Saving a
  draft closes the form and opens its review.
- Changed `app/features/fixed-assets/views/fixed-assets-workspace.tsx`: the
  transfer-only open state is generalized to `entryOpen`/`entryGated`
  (transfer plus purchase-context returns). Asset Transfer behavior is unchanged;
  Vendor Refunds and non-purchase lifecycle pages still show their forms inline.
- Verification: `npm.cmd run typecheck`, `npm.cmd run build:web`, related unit
  tests (25 passed), scoped ESLint/Prettier, theme audit check and
  `git diff --check` passed. `tests/e2e/fixed-assets.spec.ts` gained
  register-first assertions but was not run: it needs the isolated
  `NEXORA_ASSETS_E2E` stack (web 3299, MinIO 59000), which was not running.
  Safe resume: run that spec with the documented Chromium command.
- Follow-up (2026-12-10): Vendor Refunds uses the same register-first entry.
  It has an **Add Vendor Refund** button and **Cancel vendor refund**; an
  asset-specific refund link still opens the form directly. The spec asserts
  both pages; the e2e run is still pending on the isolated stack.
- Follow-up (2026-12-10): Purchase Returns and Vendor Refunds are now full
  work pages like Bills. The title has Add Purchase Return / Add Vendor Refund
  and Export loaded rows top-left. KPI cards show total, drafts, awaiting
  approval, posted and posted value, plus refund outstanding for refunds. A
  filter bar has search, status, supplier, date range and Refresh. The register
  has reference, asset, date, amount, status and actions. Asset-register
  filters no longer appear on these pages.
  - API (additive): `assetQuerySchema.event_state` filters lifecycle events;
    `GET /api/v1/assets/workspace` returns optional `event_summary` (all-page
    counts by state, total and posted amounts) when `event_type` is given.
    OpenAPI regenerated; `api:check` passed. The generated client is unchanged
    because its types come from contracts.
  - Verification: typecheck, `build`, `api:check`, scoped ESLint/Prettier and
    theme audit passed. New assertions in `tests/integration/fixed-assets.test.ts`
    did not run: fixture setup stops on the committed duplicate runtime migration
    `0003` (`password_recovery_email` / `small_table_statistics`). That is
    pre-existing and was left untouched. No browser verification yet; the
    deployed web (3000) and API (4000) builds predate this change.
  - Safe resume: resolve the runtime 0003 duplicate, run the integration and
    `NEXORA_ASSETS_E2E` specs, deploy the API before the web build (older API
    rejects `event_state`), then check both pages at 1440/768/390px light/dark.
- Local release (2026-12-10): web build `855TOwGWnRgT0CNXAHGl8` is active on
  3000/3200 from `tmp/purchase-returns-release/runtime`. The API on 4000 is the
  previous `bom-warehouse-scope` API release plus only the fixed-assets
  lifecycle/service and contract overlays (no new migrations). Previews
  4014/3294 passed readiness before activation. Rollback: the previous launcher
  and runtime pointers are saved in `tmp/purchase-returns-release/previous-*`.
  The KPI summary query was run read-only on the local PostgreSQL database
  (no return/refund events exist yet). Browser review of both pages is pending.

## Multi-vendor payment voucher with bill-wise allocation (2026-12-10)

- Phase 2 (implementation) of the multi-vendor payment specification. The
  existing `multi_payment` (`MVP-`) instruction, its server validation, advisory
  locks and grouped Finance posting were reused; no tables were added.
- API/contracts (additive, compatible):
  - `purchasePaymentEntrySchema` gains optional `wht_tax_definition_id` and
    `additional_wht_tax_definition_id`. Save/approval resolves each through
    `resolveTax` (purchases · withholding · settlement) and requires the main
    rate and both amounts to equal the governed definition.
  - `procurementOptionsSchema.withholding_taxes` lists active purchases
    settlement withholding definitions, so buyers without `finance.tax.read`
    can choose them.
  - `purchase-bridge.ts` posts each supplier's own definition and falls back to
    the group-level Finance mapping, so existing vouchers still post and
    different vendors can use different rates in one journal.
  - OpenAPI regenerated (`api:check` passes); the generated client is unchanged.
    On Windows, `api:generate` failed with EPERM because a running process held
    the outputs; it was run with a preload that copies instead of renames.
- UI: `multi-vendor-payment-sections.tsx` (vendor cards) and
  `model/multi-vendor-payment.ts` (pure helpers) replace the flat bill table for
  `multi_payment` only. Each card has a vendor picker (vendors already in the
  voucher are disabled), its own outstanding bills (fully paid hidden,
  previously paid/outstanding shown), Select All with an indeterminate state,
  partial allocations with inline over-balance errors, gross amount, mode,
  reference and a per-vendor withholding toggle with governed definitions.
  Cards collapse without losing data. A voucher summary shows allocations,
  gross, withholding, net bank payment, vendors and bills. The payment header
  adds Payment reference. Shared changes: `Checkbox` gains an indeterminate
  style; `PurchaseRfqSupplier` gains optional `label` and `unavailable`.
- Preserved: the single-supplier Payment form and its table, the
  approve-then-post-in-Finance split, server recalculation, reservations and
  locking, discounts, advances for unallocated gross, and legacy vouchers
  without per-vendor definitions.
- Verification: contracts/API `tsc -b`, web `tsc --noEmit`, scoped ESLint,
  `git diff --check`, `audit-ui-theme --check` (0 exceptions) and
  `build:web` passed. The purchasing unit suite passed (38/38 for the form when
  run alone; two unrelated search tests timed out only under the parallel run).
- Safe resume (Phase 3): unit tests for the helpers and cards; integration
  tests for per-vendor definitions, different rates, GL/AP postings and
  concurrency (integration fixtures may still stop on the runtime `0003`
  duplicate noted above); deploy the API before the web build; then browser
  checks at 1440/768/390px, light/dark.
- Purchase Return / Vendor Refund entry form (2026-12-10): the Bill-style
  `AssetVendorReturnForm` (`app/features/fixed-assets/components/asset-vendor-return-form.tsx`).
  - Header shows "Purchase Return · New draft · code assigned when saved" with
    a Draft badge, plus Save Draft and Cancel actions and status steps (Draft,
    Awaiting approval, Approved, Posted).
  - Sections: Supplier and source (asset, supplier, Purchase Bill, original
    acquisition), Dates and credit terms, Returned items table (condition,
    quantity, cost, depreciation, carrying amount, net vendor credit), and
    remarks/evidence with totals.
  - Refunds use Supplier and return, Dates and receipt, and Refund allocation.
  - The draft state and payload moved into `useAssetLifecycleDraft`, shared
    with `AssetLifecycleForm`. Other lifecycle pages are unchanged; API payloads
    and validation are identical. E2E labels updated (Return date, Save Draft).
  - Unit test `tests/unit/asset-vendor-return-form.test.tsx` passes. A
    full-suite unit run showed timeouts in unrelated files that pass when
    re-run alone or with a longer timeout.
- Phase 3 (verification, 2026-12-10):
  - New unit tests: `tests/unit/multi-vendor-payment.test.ts` (13: vendor-only
    bills, fully/partly paid, Select All/none/some, individual selection,
    manual-gross capping, over-balance errors, WHT on/off, different rates per
    vendor, advance, governed rates, draft restore, duplicate/empty/no-bill/
    single-vendor blocking) and `tests/unit/multi-vendor-payment-form.test.tsx`
    (5: reopen draft with allocations and WHT, collapse/reopen without data
    loss, Select All/deselect/partial, per-vendor WHT saved with definitions,
    vendor removal and incomplete-save blocking). All 18 pass.
  - Full unit suite: 2293 passed, 4 failed. Two purchase-form search tests time
    out only under the parallel run (38/38 alone); `banking-readiness` and
    `hr-readiness` expect old migration versions (pre-existing, unrelated).
  - Integration (written, not run): `purchase-bank-integration.test.ts` gains a
    per-vendor case (options list definitions, rate mismatch rejected, two
    vendors at 10% and 5% post one journal: bank credit 56.00, withholding 4.00,
    both bills settled). The suite cannot start: committed runtime migrations
    `0003_password_recovery_email` and `0003_small_table_statistics` share
    version 3. By decision it was left untouched.
  - e2e `purchase-workflow.spec.ts` now drives vendor sections (Add vendor,
    vendor picker, Select BILL-xxx, per-vendor WHT) and was not run (same
    migration blocker).
  - Browser check not done (browser access declined). A preview of this tree
    runs on API 4024 / web 3224 via `tmp/mvp-preview/start-preview.ps1`
    (live 3000/3200/4000 untouched); stop with the PIDs in `pids.json`.
  - Safe resume: fix the runtime 0003 numbering, run the integration and e2e
    specs, deploy API before web, then check 1440/768/390px light/dark.

### Runtime migration 0003 duplicate fixed (2026-12-10)

- `runtime/0003_small_table_statistics` renumbered to
  `runtime/0007_small_table_statistics` (records `('runtime', 7, ...)`).
  `packages/db/src/source-migrations.ts` now reconciles a ledger that recorded
  it as version 3: under the module advisory lock, before reading the ledger,
  it moves that row to version 7 when version 7 is not already present. The
  local `nexora_local_recovery` ledger holds runtime 1-3 with 3 =
  `password_recovery_email`, so it is unaffected.
- `server/worker/src/email-worker.ts` readiness check now names
  `password_recovery_email` together with runtime version 3.
- `purchase-bank-integration.test.ts` fixture funds its banks with posted
  opening journals (bank funds checks from 0e16e34 had made 11 cases fail) and
  the July-June calendar case grants `finance.period.reopen`.
- Integration results: `password-recovery` 19/19 (including the new
  renumbering reconciliation case), `purchase-bank-integration` 16/16
  (including per-vendor WHT posting: bank 56.00, WHT 4.00, both bills
  settled), `procurement-workflow` 31/31 (including concurrent payment
  approval against one bill).
- `postgres-migrations`: runtime now matches (7). Four cases still fail on
  stale counts for other modules (budget, finance, fixed_assets, hr,
  inventory, manufacturing, procurement, sales, security); pre-existing and
  not changed here.
- Still pending: e2e `purchase-workflow.spec.ts` and a browser check of the
  vendor sections at 1440/768/390px light/dark.

### Multi-vendor payment Phase 3 completed (2026-12-11)

- e2e `purchase-workflow.spec.ts`: 15/15 pass on disposable PostgreSQL,
  including axe and overflow checks at 1440/768/390px light/dark. Stale steps
  were corrected (requisitions are unpriced since 5844fc0; submit waits for
  approved sources). Evidence: `tmp/purchase-workflow-evidence/payment-*.png`.
- Defects found in the browser and fixed: collapsed vendor sections stayed
  visible and mailing addresses showed twice (no Tailwind preflight, so a
  display utility outranks `hidden`); the vendor toggle used the native button
  style (dark contrast failure); the vendor name was squashed on mobile; the
  toggle lacked a heading; an approved voucher reported its own reservation as
  an over-allocation.
- 56 focused unit tests, scoped ESLint, the theme audit and `build:web` pass.
- The e2e API proxy can occasionally fail with "Route is already handled" when
  a page navigates mid-request; a rerun passes.
- Remaining: stale migration-count expectations for other modules
  (`postgres-migrations`, `banking-readiness`, `hr-readiness`); deploy the API
  before the web build.

### Multi-vendor payment: date, bank and reference per vendor (2026-12-11)

- The top of the voucher holds only the approver. Each vendor section has its
  own payment date, bank and payment reference; there is no currency field.
  The first bank sets the voucher currency and later banks must match it.
- Entries gain optional `bank_account_id` and `payment_date` (no migration;
  older vouchers fall back to the voucher bank and date). The voucher date is
  the latest vendor payment date. The API validates both.
- Finance still posts one journal, on one date, with one bank credit per bank.
  A bank fee is refused when a voucher uses more than one bank.
- Verified: 62 focused unit tests, 48 integration tests
  (`purchase-bank-integration`, `procurement-workflow`), 15/15 purchase e2e,
  `api:check`, theme audit and `build:web`.
- Each vendor's payment amount is entered first; selecting bills spreads it over
  them, oldest due first, and changing it respreads. 65 unit tests and 15/15 e2e pass.

## Purchase Returns for products (11 Dec 2026)

- Purchases > Purchase Returns now lists product returns (`PRT-001`). The form mirrors the Purchase Bill: vendor, mailing address and bill on the left, dates and references on the right, then products, totals and notes. Picking a product also picks its bill; one return covers one bill.
- The bill owns price, tax, discount share, nominal and currency. The server caps each quantity at billed minus approved returns. Additional charges are not returned.
- Asset returns moved to the Asset Returns tab (`purchase-asset-returns`); Vendor Refunds are unchanged.
- After approval, Finance prepares an `APC` credit note linked to the posted bill. A return never reopens a budget commitment.
- Migration `procurement/0010_purchase_returns` is required and must be applied before saving a return.
- Not available yet: the credit note for stock-tracked goods. Finance refuses it until a vendor stock-return movement exists, so returned goods cannot stay on hand at cost.
- Evidence: `purchase-return.test.ts`, `purchase-bank-integration.test.ts`, and the return case in `tests/e2e/purchase-workflow.spec.ts` (Axe; 1440, 768 and 390 px).

## Reconciliation statement arithmetic and selection (14 Dec 2026)

- `BankingReconciliationWorkspace` now displays the reconstructed statement balance and its own difference. Opening PKR 275,000 + receipts 200 - payments 100 produces PKR 275,100; an ending balance of 275,200 leaves PKR 100. The adjusted ledger balance and existing ledger difference remain visible in a separate comparison.
- The API adds optional `statement_difference`, calculated with fixed-point arithmetic; the existing `difference` contract keeps its ledger meaning. Submission and approval require both differences to be zero and all statement rows matched. No schema migration or posting behavior changed.
- Statement and ledger radios start unselected. Choosing a row prepares a match; it does not mark the transaction reconciled. Unique exact matching, audited manual ticks, permission checks and independent final approval remain intact. The summary distinguishes Not reconciled, Ready to submit, Awaiting approval and Completed.
- The reconciliation ID wraps on narrow screens. The back button uses the shared primitive, and each evidence table has distinct scroll and pagination labels. No new font or colour exceptions; no stylesheet retired.
- Verification: 29 unit tests (`banking-reconciliation-matching`, `banking-reconciliation-workspace`, `work-table`), 7 OpenAPI contract tests, and 5 integration tests (`banking-reconciliation-authority`, `banking-reconciliation-adjustments`) pass. The adjustment fixture now funds its bank with an outstanding book receipt so posting tests respect the existing funds check.
- `npm.cmd run build:web`, `npx.cmd tsc -b --pretty false server/api`, scoped ESLint, `npm.cmd run api:check`, `git diff --check`, and theme audit `--write` / `--check` pass. Windows refused the generator's atomic rename; the unchanged generator output was written through a temporary repository-local copy, then passed `api:check`.
- Six Playwright cases pass at 1440/768/390 px in light/dark, including axe, overflow, no initial selection, no mutation on selection and reload behavior. Evidence: `tmp/bank-reconciliation-balance-fix/browser-final/`. Two desktop smoke cases also pass against active port 3000; API readiness through the web proxy returns 200.
- Reloaded API 4000 from the current compiled root and web 3000 from `tmp/bank-reconciliation-balance-fix/runtime-v3`. The preserved runtime configuration was used because the root `.env` is absent. Updated the stale local launcher metadata. No business transactions or reconciliation selections were changed.

## Finalized statement handoff to reconciliation (14 Dec 2026)

- The statement import uses **Finalize Statement** and explains how imported rows relate to posted vouchers. **Open Bank Reconciliation** is available on finalized imports for users with reconciliation read access and carries the statement and account into the worksheet.
- Verified with 33 focused unit tests and six mocked-API Chromium cases at 1440, 768 and 390 px in light and dark. The browser cases check reopening after finalization, preservation of the selected statement and account, and zero additional writes on reopening. Evidence is under `tmp/bank-statement-workflow-browser/`.
- The web build and theme audit passed. The view uses shared controls and semantic theme tokens. Existing posting and reconciliation rules continue to apply.
