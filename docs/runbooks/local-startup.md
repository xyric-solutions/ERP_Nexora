# Local startup (Windows)

## Current matched release — 2 December 2026

The approved Forgot password / Reset password implementation is deployed at
`http://localhost:3000/forgot-password` with the matching API on port 4000.
The pinned candidate is `tmp/password-recovery-release/release/source`, build
`fJOc0D_A2hdUgAiSdCBMF`; it includes the matching email-only worker. The latest
local restart wrapper now selects this candidate:

```powershell
powershell -NoProfile -File tmp/latest-local-runtime/start.ps1 -Service api
powershell -NoProfile -File tmp/latest-local-runtime/start.ps1 -Service web
```

**Real email recovery is not enabled yet.** The protected runtime has no
owner-provided SMTP settings or public HTTPS reset-link origin. Forgot-password
requests currently return the explicit `PASSWORD_RECOVERY_UNAVAILABLE` 503; no
reset email or password change is claimed. No email worker or financial worker
was started. See [SMTP setup and verification](password-recovery.md).

Security 34 and Runtime 3 were backed up, restored and rehearsed before live
application. All original columns/rows across 390 existing business tables
retained identical fingerprints. Other module versions, credentials, permissions,
stock, balances and the twelve Open fiscal periods were preserved. The database
backup and evidence are under ignored `tmp/backups/` and
`tmp/password-recovery-release/`. All twenty existing API readiness checks passed;
the original runtime role has scoped recovery grants and sees zero unscoped
recovery rows. Live desktop/mobile login and Forgot password checks passed,
with served assets matching the pinned build. Original-password sign-in was not
retested. The old port 3200 preview remains separate.

After the owner supplies settings, the protected SMTP configuration helper in
the SMTP runbook can be used, followed by an API restart and this guarded,
checksum-verified email-only starter:

```powershell
powershell -NoProfile -File tmp/password-recovery-release/start-email.ps1
```

The starter refuses unconfigured recovery. It loads the existing protected
configuration and starts only the pinned email delivery process. Verify delivery
to an intended test mailbox before reporting real provider delivery as working.
Do not start the general worker solely for email delivery. Automatic database
migrations remain disabled; use the backed-up source migration workflow for
future changes. The earlier dated release entries below are historical.

## Current matched release — 1 December 2026

The pending fiscal setup, product alignment, Organisation Structure project to
manpower integration, and stock transfer changes are active at
`http://localhost:3000` with the API at `http://localhost:4000`. Both services use
the checksum-pinned working-tree candidate `tmp/pending-activation/release/source`,
frontend build `2wDdwuoQALmRv6d-DQ2Lh`. The current restart wrapper selects this
candidate. With PostgreSQL, Redis and private MinIO already running:

```powershell
powershell -NoProfile -File tmp/latest-local-runtime/start.ps1 -Service api
powershell -NoProfile -File tmp/latest-local-runtime/start.ps1 -Service web
```

Helpers reject occupied ports and verify every pinned source/compiled file.
Protected configuration remains in the existing Windows-encrypted runtime store;
no root `.env` was created. Automatic migrations remain disabled and no worker
was started. Port 3200 remains the pre-existing separate preview; use port 3000
for this activated release.

The additive migration chain was backed up, restored and rehearsed before live
application: Platform 11 → 13, Security 30 → 33, Finance 43 → 45,
Inventory 7 → 9, HR 155 → 156 and Runtime 1 → 2. Other module versions were
preserved. Original columns/rows in all 380 pre-existing business tables matched
their backup fingerprints before and after activation, including credentials,
permissions, fiscal periods, journals, stock and balances. The original July
2026–June 2027 year already had all twelve periods Open and remains unchanged.
New registration/catalogue prerequisites create definitions and guards; they do
not initialize or replace existing company accounting records.

Readiness passed all twenty checks, including object storage. Scoped reads with
the existing runtime role resolve two Organisation Structure projects for stock
transfers and manpower requisitions. Attachment grants and row isolation passed;
anonymous business routes still reject access. Desktop/mobile login assets match
the pinned build with no JavaScript errors. Original-password sign-in was not
exercised; no password or session was manufactured. All 31 UI scenarios also
passed against this production build with isolated API fixtures, covering fiscal
setup, manpower integration, product alignment and stock transfers across themes
and screen widths. Backup, migration, checksum
and runtime evidence are under ignored `tmp/pending-activation/`, with the dump
under `tmp/backups/`. Retain additive migrations when reverting application code;
never restore rehearsal data over the business database.

Older dated entries below are historical and their current-release pointers are
superseded by this section. Existing independent approval restrictions continue.

## Current matched stabilization release — 19 November 2026

The verified local business database is now at Finance **42** and Procurement
**8**. The reconciliation narrative correction and the previously approved
accounting/canonical-party prerequisites are active. All other module versions,
existing business fields, ledger balances, credentials, permissions and fiscal
periods were preserved. See the [verification and remaining acceptance
prerequisites](../architecture/integration-stabilization-phase1.md).

Ports 4000 and 3000 use the same pinned source at
`tmp/stabilization-phase1/release/source`, frontend build
`cK_78vAmcGo8cz8q_eKWK`. With the existing dependencies running, start a stopped
service using its checksum-verified private helper:

```powershell
powershell -NoProfile -File tmp/stabilization-phase1/start.ps1 -Service api
powershell -NoProfile -File tmp/stabilization-phase1/start.ps1 -Service web
```

The helper rejects occupied ports and verifies pinned compiled files. Automatic
migrations remain disabled. Do not run older release helpers or replace this
candidate with an arbitrary workspace build. Prepare and verify a new pinned
candidate for subsequent changes. No worker was enabled by stabilization.

Older dated release/setup entries below are historical; their source paths,
migration versions and activation-pending statements are superseded by this
current release. Existing account/approval restrictions still apply. Full AP/AR
testing requires the owner's approved policy and genuine customer/supplier setup.

## Taxes viewing access — independent assignment required (18 November 2026)

The owner explicitly approved company-scoped `finance.tax.read` for username
`shoaib` in Nexora R06 UAT Company only. The existing governed APIs created,
submitted, approved and activated **Company Tax Reader**
(`shoaib_company_tax_reader`, policy
`policy-ea242bcc-8b41-4f53-a6de-6aa36f4688ef`). Its only permission is
`finance.tax.read`; its scope contains only `nexora-r06-uat-company`.

The assignment request was rejected by the application's existing self-grant
rule: HTTP 403 `MAKER_CHECKER_VIOLATION`, "Self-grant requests are not permitted."
The role is active but unassigned; Taxes access has **not** been restored yet.
Five successful governed commands have retained audit events. No permission
checks were removed, and no password, company access, fiscal period, tax
definition or financial posting was changed.

A different authorized administrator must create/submit the assignment to
`user-shoaib-super-admin` and complete its normal approval workflow. Use
Administration → Users, select Shoaib and assign the existing Company Tax Reader
role; do not create a duplicate role or broaden its scope. One independent
administrator account was found in the current assignments. Do not impersonate
that administrator, invent credentials, or edit permission tables to bypass the
self-grant restriction. After assignment, refresh the session and verify the
Taxes directory/options return 200, tax editing stays disabled, and other
companies still return 403. Private handoff and command evidence are in
`tmp/login-recovery/tax-access-handoff.json` and
`tmp/login-recovery/tax-access-command-evidence.json`.

## Purchase / Bank integration — verified source, activation pending (18 November 2026)

The approved bridge and reports are implemented. The running business services
on ports 3000/4000 still use the compatible Unit of Measure release below. A
renewed release-scope question is pending: push source only, or also activate the
local database/API/web release. Do not interpret silence as activation approval.
No existing Purchase instructions were financially posted or supplier parties
created; credentials, company roles, July 2026–June 2027 and twelve Open periods
are unchanged.

The final additive schema chain was verified against a restored local backup:
Finance 39 → 40, Procurement 5 → 6 → 7, Fixed Assets 2 → 3–7; Inventory stays 3.
All 325 pre-existing table fingerprints were preserved. Do not start the latest
API against the older business schema. Automatic migrations remain disabled.
No live migration or service replacement has occurred for these extensions.

Local-only evidence and protected helpers are under
`tmp/purchase-bank-integration/`; backups stay under ignored `tmp/backups/`.
`backup-verification.json` records the archive checksum, exact migration hashes,
restore check and data preservation. The preview was checked on ports 3300/4100
against that restored database, preserving real browser Origin checks. It was
stopped after verification. Preview acceptance
does not alter the live API origin policy. Preview records are not production
posting evidence. Do not use a test-database initializer on the business database.

Before activation, confirm the selected scope, revalidate candidate source/build
and migration hashes, stop only the identified old services, apply the exact
verified chain and start the pinned candidate with protected configuration.
Check health, sign-in, roles, fiscal periods, original Purchase/Bank values and
read-only reports. Keep additive migrations if reverting the application; never
overwrite business evidence with the rehearsal database.

Purchase approval remains commercial approval. An authorized Finance user must
link each real supplier, configure AP/tax/discount/advance mappings as applicable,
prepare Bill recognition, obtain independent approval and post it before payment
settlement. Preparing a Purchase payment creates one linked accounting draft;
its final governed post creates one journal and Bank credit atomically. Missing
company-scoped Finance permissions remain explicit setup blockers. Startup and
verification never grant roles or post historical instructions.

The earlier Purchase discount/freight and integrated Fixed Assets extensions are
included in the candidate and its required migration chain. Their old rollout
commands are superseded by this verified chain; they have not been activated on
the business database. See the [implementation and checks](../superpowers/plans/2026-11-18-purchase-bank-reporting-integration.md).

## Unit of Measure release (17 November 2026)

The owner-approved Unit of Measure release is active on localhost. Its verified
backup restored successfully before applying only Inventory migration 3.
Procurement remains at 5 and Fixed Assets at 2; the separate extension above
remains pending. Existing credentials, records and permissions are preserved.

With the recovered Docker dependencies running, start the current release with:

```powershell
powershell -NoProfile -File tmp/units-of-measure/start-live-runtime.ps1
```

This guarded private helper uses `tmp/units-of-measure/release/source`, production
web build `tmp/journal-compact-final-build` (ID `2c4YRsVHQ5beFK1oeIEs_`), and its
compiled API. The compact Products/UOM/Warehouse/Stock Transfer and all Bank
menus follow-ups change only the frontend; the Unit of Measure API/schema remain.
The approved compact Manual Journal editor is also active: Save Draft and
Approve & Close reuse the existing governed APIs; required dimensions remain
conditional beneath the account selector, and optional actions have Finance-owned
visibility configuration. No journals are posted by startup or verification.
Approve & Close now displays and focuses missing requirements instead of silently
remaining disabled. Fiscal-year proposals follow the stored company calendar or
saved first-year setup month. The current July 2026–June 2027 year is unchanged.
The owner explicitly requested opening every month of that year: all twelve are
now Open, with eleven audited reopenings and October retained as already Open.
Opening the periods did not post existing Journals or change Bank balances.
The 17 November Journal/Bank reliability repair is also active in the compatible
API and frontend. Journal/recurring and Bank last-movement dates retain calendar
days. The Journal API exposes read-only period eligibility; forms distinguish
Awaiting approval and actual period blockers from posted Bank effects. Approval
refreshes the check and posting still validates inside its transaction. The
reliability repair did not post Journals or change Bank balances. No migration,
permission grant, financial posting or worker startup was performed. Both builds,
focused tests and 12 preview plus 12 live read-only cases passed. Private runtime
and rollback evidence is under `tmp/journal-bank-reliability/`. The
Journal compaction follow-up is live throughout the register, manual/recurring
forms, details, final review and reversal. Dimensions columns are removed from
read-only line tables; required input validation and stored data remain intact.
The compatible build has 15 generated-cache CSS optimization warnings. Private
evidence is under `tmp/journal-compact/`. The launcher probes an exclusive loopback
socket because Windows can return stale Listen rows with OwningProcess=0.

The compatible API also includes the 17 November Purchase currency-fetch repair:
Procurement transactions set both authenticated tenant and user context so the
existing company-currency security policy returns the permitted options. The
repair requires no schema migration, credential change or frontend replacement.
Automatic migrations remain disabled. `-Restart` validates artifacts and known process identities
before restarting. The previous Products compatible startup entry points now
forward to this release. See the [executed release evidence](../superpowers/plans/2026-11-17-inventory-units-release.md).

## Recovered workstation environment (16 November 2026)

The 17 November Products/global-company correction is live in the compatible
API and frontend. Inventory supplies transaction-local user context for currency
RLS; Add New works, cards are compact, and the top row owns operating-company
selection. The earlier single product/service selector correction remains. That
Products correction preserved the existing schema and login credentials. The full totals/
asset extension above retains its separate rollout gate. Private provenance,
runtime and browser reports: `tmp/products-global-company/`.

With the recovered Docker dependencies running, start this verified compatible
release from the repository root using its private helper. It reuses protected
configuration and explicitly disables automatic migrations. It does not start
workers or alter credentials, permissions, financial settings or schema. Do not
start the latest root API against the older recovered database.

```powershell
powershell -NoProfile -File tmp/products-global-company/start-compatible-runtime.ps1
```

The compatible starter above now forwards to the current Unit of Measure release
described above. Older recovery helpers below remain historical recovery tools
and select an earlier frontend/root API; do not use them for routine startup.

The current workstation was recovered from
`tmp/backups/before-tax-activation-20261112T105321Z.dump`, created on 12 November
2026. Its previous `nexora_postmerge_service` database used the test stack's
temporary filesystem and was absent after Docker stopped. The original archive
is retained unchanged; records created after that backup are not recovered.

The recovered environment uses the existing root web app on
`http://localhost:3000/login` and API on `http://127.0.0.1:4000`. PostgreSQL runs on
`127.0.0.1:55435`, with database `nexora_local_recovery` in Docker volume
`nexora-local-recovery-postgres-data`. Private object storage runs on port 59002
with volume `nexora-local-recovery-minio-data`. Sessions use the local Redis
instance on port 56380, database 6. The API uses the restricted `nexora_app` role.

With Docker Desktop running, start these recovered services using the
workstation-local helper:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tmp/login-recovery/start-runtime.ps1
```

The ignored `tmp/login-recovery` directory contains the helpers, recovery and
verification reports, and Windows DPAPI-encrypted runtime credentials. Keep it
private and preserve it for restarts; its encrypted credentials are bound to the
current Windows account. It is not a portable deployment configuration. No
`.env` file was created or changed. The helpers preserve account passwords and
permissions, record the login-index recovery in the security audit, and do not
start financial posting workers. The SQL archive does not contain uploaded file
bytes. No encrypted banking, supplier, employee-bank or payroll-export records
were present in the recovered database.

The general Compose/logon setup below remains available but requires its own
configured `.env`; it is separate from this recovered workstation runtime.

## General Compose/logon setup

The local Nexora stack starts automatically at Windows logon.

| Piece | Where | Port |
| --- | --- | --- |
| Web (Next.js dev) | started by `scripts/start-local.ps1` | `127.0.0.1:3005` |
| API | `compose.yaml` service `api` | `127.0.0.1:4000` |
| PostgreSQL / Redis / MinIO | `compose.yaml` | `55435` / `56380` / `59000` |

## How it works

`scripts/install-local-autostart.ps1` registers the per-user scheduled task
**Nexora Local Stack** (trigger: at logon, 20 s delay, no time limit). The task
runs `scripts/start-local.ps1`, which:

1. waits for Docker Desktop (launching it if needed);
2. incrementally rebuilds `packages/*/dist`, so the web app never imports stale
   `@nexora/contracts` exports after a pull;
3. runs `docker compose up -d --wait api` (pending migrations run first), adding
   `--build` only when `server/`, `packages/`, `docker/`, `compose.yaml` or the
   lockfile changed since the last successful build;
4. starts `next dev` on port 3005 and restarts it if it exits.

Port 3005 is used because 3000/3001 are taken by other local projects; the
`.env` `API_ALLOWED_ORIGINS` value must include `http://127.0.0.1:3005` and
`http://localhost:3005`.

## Operating it

```powershell
# Install or update the logon task (run once per machine / after moving the repo)
powershell -ExecutionPolicy Bypass -File scripts/install-local-autostart.ps1

# Start now without logging off
Start-ScheduledTask -TaskName 'Nexora Local Stack'

# Logs
Get-Content tmp/logs/startup.log          # current startup run
Get-ChildItem tmp/logs/web-*.log          # Next.js output per run

# Remove the autostart
Unregister-ScheduledTask -TaskName 'Nexora Local Stack' -Confirm:$false
```

The first start after pulling backend changes rebuilds the images and takes
several minutes; later starts take well under a minute.

## Not started automatically

The `worker` service is excluded. Its bank-revaluation reversal job posts
financial entries and requires an approved `BANK_REVALUATION_REVERSAL_ACTOR_ID`,
which `compose.yaml` does not yet pass to the worker container. Configure that
deliberately before starting the worker.
