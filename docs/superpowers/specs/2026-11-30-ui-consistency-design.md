# Nexora ERP UI consistency design

Date: 30 November 2026. Status: approved by the owner in chat; implementation active.

## Objective and boundaries

Unify the existing ERP presentation into one warm, restrained, readable enterprise
system. Preserve its amber/charcoal identity, sans font stack, business content,
navigation, feature-first architecture, live/mock distinctions and print output.
The [audit](../../architecture/ui-consistency-audit-2026-11-30.md) records current
evidence and the [coverage register](../../architecture/ui-consistency-coverage.csv)
accounts for all 680 catalogue routes across 30 modules.

No backend, database, API, generated contract/client, permissions, approval,
posting, calculation, data-fetching or workflow changes. Preserve public props,
callbacks, validation rules, identifiers, table state, keyboard actions and
existing route/nav visibility. Fixing labels, focus presentation and keyboard
accessibility of scroll containers is within the requested UI scope.

## Approaches considered

1. **Recommended: unify existing tokens and shared primitives, then migrate each
   module.** Preserves identity and behavior, makes exceptions reviewable and
   creates a stable standard for future screens. Requires systematic route/state
   verification rather than treating a global CSS change as completion.
2. **Global overrides only.** Fastest visible effect, but high specificity, portal
   gaps and feature exceptions remain; it cannot satisfy the requested outcome.
3. **Replace the visual system and screen structure.** Broad disruption, unnecessary
   dependency and regression risk; exceeds the requested consistency refinement.

## Approved visual contract

| Role | Standard |
| --- | --- |
| Palette | Existing amber actions, warm neutral surfaces and charcoal navigation; semantic success/warning/danger/info roles |
| Body | 14px, regular, 1.5 line height |
| Labels and dense records | 13px; labels medium/semibold, records regular |
| Supporting text | 12px with adequate contrast; reserve 11px for documented chart-axis/very dense metadata exceptions |
| Page heading | 24px semibold, 1.25 line height |
| Section heading | 16px semibold; dialog heading 18px semibold |
| Standard controls | 40px height; standard text actions and icon controls align |
| Compact controls | 32px, explicit documented density role |
| Large/touch controls | 44px minimum; touch layouts enlarge targets without hiding actions |
| Input typography | 14px desktop; 16px on mobile text entry to avoid browser auto-zoom |
| Radii | Controls 8px, panels/dialogs 12px, status chips/pictorial avatars pill/circle |
| Spacing | 4px base; 8px inline gaps, 16px field/panel rhythm, 24px section rhythm |
| Page inset | 24px desktop, 16px narrow; preserve 1760px maximum content token |
| Icons | 16px in controls, 20px navigation; consistent stroke and optical alignment |
| Elevation | Existing restrained shared shadow roles; overlays use one elevation hierarchy |

Apply roles, not identical dimensions to dissimilar content. Authentication can
use a documented larger title/44px action; printable documents and chart encodings
retain intentional exceptions. Buttons keep intrinsic widths for their labels,
with responsive full-width actions where space requires it. Do not force every
button to the same width or flatten necessary hierarchy.

Use accessible text roles for amber accents rather than action-fill or chart
series colors. Verify text at 4.5:1 (large text 3:1), essential component states
at 3:1 where applicable, and visible focus. Keep native selects where they best
serve the existing dense workflow; no new component dependency is planned.

## Shared ownership and implementation

- `app/shared/styles/typography.css`: type roles, weights and leading.
- `app/shared/styles/theme-colors.css`: semantic light/dark palette and accessible
  accent/status foregrounds; preserve brand artwork, chart meaning and paper roles.
- `app/shared/styles/tokens.css`: spacing, control sizes/density, radii, elevation
  and overlay layers. Carry density presentation into portals explicitly.
- `app/globals.css`: Tailwind semantic mappings and minimal global behavior;
  align dark variants to the existing `data-theme` authority. Preserve reset
  strategy and CSS import order; do not enable preflight globally.
- `app/components/ui`: Button, Input, Textarea, Select, Checkbox, RadioGroup,
  Badge, Dialog, AlertDialog, Sheet, Tabs, Tooltip and Menu presentation.
- `app/shared/ui`: retain WorkTable, WorkForm, FilterBar, SearchableSelect,
  WorkspaceHeader and LabeledField. Add shared field/error or surface helpers
  only when actual repeated feature usage justifies them.
- `app/shell`: stable navigation, header, breadcrumbs, content insets and mobile
  shell. Navigation headings must remain the same across modules.

Eliminate competing module descendant overrides as their consumers migrate.
Do not apply `moduleDesignClass` indiscriminately to every module. Keep feature
business state within its owner. Shared primitives may change presentation but
must not absorb domain permission or workflow decisions.

## Forms, tables and overlays

Forms share label/control/hint/error rhythm, required indicators, disabled and
read-only treatment, and stable message placement. Preserve original submission,
field names, validation timing, values, server errors and all current events.
Associate help/error text with controls while retaining existing IDs and ARIA.

Tables share header/row/cell roles, alignment, numeric tabular figures, selected,
hover, focus, empty/loading/error states and toolbar/pager spacing. Preserve
existing sorting, remote pagination, column visibility, filters, selected rows,
row actions and keyboard scrolling. Dense editable financial grids retain their
own documented compact table role; horizontal scrolling stays within a labeled
container, not on the whole document.

Dialogs/drawers use viewport-safe bounds, scrollable bodies, reachable actions,
consistent header/footer padding and overlay layers. Preserve focus trapping,
Escape/dismissal semantics, focus return, pending/disabled actions and nested
selector behavior. Check portal content in both themes and densities.

## Ordered delivery batches

1. Foundations and shell: settle tokens, repair contrast/theme authority and
   navigation drift; validate one reference list, form and overlay.
2. Shared controls and patterns: sizes/radii/states, fields/selects, modal/drawer
   viewport handling, table presentation and keyboard scroll.
3. Accounting, Banking, Sales and Purchases: lists, record details, entry grids,
   review/approval dialogs and print surfaces; preserve financial safeguards.
4. HR/Payroll, Administration/Security and master data: dense catalogs, employee
   forms, permission screens and all lifecycle states.
5. Inventory, Manufacturing, Fleet, Fixed Assets and Budget.
6. Dashboards, Reports, AI, Drill and every remaining shared-renderer/prototype
   module in the coverage register, including currently hidden navigation modules.
7. Route/state acceptance and one consolidated defect-fix pass, followed by a
   confirmation pass for affected cases. Do not keep polishing settled surfaces.

Each coherent batch remains buildable and records actual results in
`docs/architecture/remaining-ui-migration.md`. Retire CSS/imports only after `rg`
selector/parent-selector checks, including print attributes. No new feature CSS.

## Verification and definition of completion

Maintain route-to-renderer and state evidence instead of treating the 139-view
theme score as menu-screen coverage. Record unsupported/hidden/duplicate-renderer
cases with an explicit reason; shared rendering does not automatically mark a
route tested. Include record-specific screens and overlays beyond menu entries.

For each applicable route, verify 390px, 768px and 1440px, light and dark,
comfortable and compact density where supported, and relevant loading, empty,
error, populated, validation, selected, hover, focus and disabled states.
Use deterministic browser fixtures for destructive/financial interactions.
Never trigger real posting, approvals or writes to inspect presentation.

Cross-cutting acceptance includes keyboard-only navigation, popup collision and
focus return, 200% zoom, reduced-motion behavior, long labels, realistic table
data, print layouts and manual theme selection under both OS color preferences.
Screenshots alone are insufficient: assert DOM overflow, computed shared role
dimensions, accessible names/relationships and preserved action outcomes.

Run per completed UI batch:

```powershell
node scripts/audit-ui-theme.mjs --write
node scripts/audit-ui-theme.mjs --check
git diff --check
npm.cmd run build:web
```

Review the audit output and run focused existing unit/browser tests appropriate
to the migrated surfaces, plus lint/format/type checks. Add regression tests
only for meaningful preserved interactions or reproducible defects, not class
string snapshots. End with the full production build and catalogue consistency
check. Run the Impeccable detector on the finished changed targets and triage its
findings against deliberate status, chart and brand exceptions.

Completion requires all applicable coverage rows and additional state cases to
have evidence, all confirmed defects resolved, and exceptions documented with
reasons. Pending authenticated/domain states must be reported as incomplete;
neither a clean theme audit nor a successful build establishes 100% consistency.

## Review decision

The owner approved the recommended approach and visual contract in chat on
30 November 2026. Continue implementation and verification without further
design approval gates within this scope.
