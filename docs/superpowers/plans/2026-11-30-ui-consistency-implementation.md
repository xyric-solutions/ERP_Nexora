# UI consistency implementation

Approved scope: [design](../specs/2026-11-30-ui-consistency-design.md).
Evidence: `tmp/ui-consistency-20261130/` and
`docs/architecture/ui-consistency-coverage.csv`.

## Work sequence

- [x] Inventory current sources/routes, run theme/catalogue checks, capture baseline.
- [x] Obtain owner approval for visual contract.
- [x] Centralize typography, geometry, density, semantic status text and overlay layers.
- [x] Align shared controls, fields, forms, tables, dialogs, menus and native selects.
- [x] Remove module-dependent shell typography and radius overrides.
- [x] Migrate module presentation, preserving handlers/state/props and print data attributes.
- [x] Add meaningful regression coverage for theme selection, field associations,
      portal density, shell stability and keyboard access.
- [x] Build each coherent batch and record actual verification.
- [ ] Exercise all catalogue routes plus domain record/overlay states using safe fixtures.
- [ ] Fix confirmed browser defects in one consolidated pass and confirm affected cases.
- [ ] Update the route/state register and document any genuinely blocked acceptance.

## Safety and review

Change only presentation sources, focused UI tests and documentation. Keep API,
contracts/generated clients, server, migrations, permissions and workflow code
unchanged. Do not migrate or start backend services. Use synthetic browser
sessions with intercepted requests for financial interactions. Never infer
populated-screen acceptance from permission-denied or unavailable-data fixtures.

Do not remove stylesheets without complete selector/usage checks. Existing
work-table sorting/filtering/paging and native form submission must remain intact.
Inspect the final diff for handlers, state, calculations or permissions changes.

## Checks

Per batch: relevant lint/format/unit/browser tests, `git diff --check`,
`node scripts/audit-ui-theme.mjs --write`, `--check`, and `npm.cmd run build:web`.
Final: `npm.cmd run build`, catalogue consistency, design detector triage and
the route/state acceptance report. Keep captures/helpers inside repository `tmp/`.
