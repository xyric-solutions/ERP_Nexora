# Application UI consistency audit — 30 November 2026

Status: design approved and shared/module presentation implementation complete.
Final route/state confirmation is in progress. The baseline findings below are
retained as before-change evidence, not a statement of the current interface.

## Implementation and verification

Centralized type, control geometry, density, radii, semantic status text and
overlay layers. Shared buttons, inputs, selectors, fields, tables, dialogs,
drawers and tabs now use those roles. Native selectors and record tables were
migrated across features without replacing their values, callbacks, validation
or children. Module boundaries no longer impose competing descendant styles.
Legacy styles remain in the components layer; print output is preserved.

The full production build passed. The complete unit suite passed **1,686 tests
in 214 files**. The populated browser suite passed **64 cases**, including
light/dark 390/768/1440px forms, selectors, list controls, linked records and
dialogs. These use intercepted API fixtures; they do not certify live posting.
Source comparison found no feature callback/value/native-validation changes.

The broader catalogue audit is checking 680 routes in six width/theme
combinations. Its first pass identified additional reusable contrast, tab-parent,
toggle-label, definition-list and keyboard-scroll defects; corrections are
included in the final candidate. Some initial synthetic responses matched a
dynamic API path before a static path, producing invalid response shapes. That
fixture defect was corrected; those failed captures are not screen acceptance.
The route register will distinguish rendered prototypes, empty/error states and
domain-specific populated tests. Do not infer 100% state coverage from it.

See [the runtime design contract](../design-system.md) and the
[implementation plan](../superpowers/plans/2026-11-30-ui-consistency-implementation.md).

## Scope and evidence

The current navigation catalogue contains **680 unique routes, 122 groups and
30 modules**. The source inventory covers **498 TS/TSX/CSS files**, including
347 TSX files and 18 stylesheets. These are catalogue/source counts, not a
percentage of visually verified screens. Six explicit App Router pages also
need acceptance: `/`, `/login`, `/register`, `/dashboard`, `/admin/identity`
and `/demos/organisation-masters`.

The [coverage register](ui-consistency-coverage.csv) includes every catalogue
route. A row remains pending until its actual content and relevant states have
been checked. Menu-hidden modules remain in scope without changing visibility,
permissions or workflows. Record-specific detail/editor/drawer states need
separate cases beyond the 680 menu entries.

Local evidence is under `tmp/ui-consistency-20261130/`:

- `source-inventory.json`: file list and per-feature primitive occurrences.
- `browser-baseline.mjs` and `browser-baseline.json`: reproducible browser audit,
  computed typography/control dimensions, Axe findings and coverage limitations.
- Thirty PNG captures: login and the first route of each of 14 menu-visible
  modules, at 1440px/light and 390px/dark.
- `impeccable-detector.json`: 35 heuristic findings, requiring contextual review.

The browser used synthetic sessions and intercepted all API traffic. Business
writes and external requests were blocked. Some modules rendered only a
permission-limited shell or a deliberate unavailable-data state; those captures
do **not** verify populated forms, tables or real authorization. No production or
business database was accessed. No backend service was started.

## Overall assessment

The implementation has a strong existing token foundation, but does not yet
express one consistent component system. Different modules override the same
controls, headings and tables. The existing theme audit's zero feature-view
exceptions is accurate for its limited checks and does not establish visual,
interaction, contrast or responsive consistency.

| Dimension | Initial assessment | Evidence limit |
| --- | --- | --- |
| Accessibility | Confirmed contrast and keyboard-scroll defects | Representative rendered surfaces only |
| Theming | Semantic tokens exist; component/theme integration needs repair | Manual theme/OS-theme permutations pending |
| Responsive behavior | No document overflow in 30 baseline captures | Tablet, zoom, dialogs and populated domain grids pending |
| Implementation integrity | Shared controls coexist with competing module rules | Whole-source inventory; representative manual tracing |
| Performance | Not scored | No representative interaction/Web Vitals measurements yet |

An aggregate numerical health score would overstate this evidence; it is
intentionally withheld until populated surfaces and interaction performance
have been measured.

## Prioritized findings

### P1 — Text contrast fails in shared shell and dashboard/report states

Axe found `color-contrast` failures in 28 of 30 baseline captures, comprising
95 node occurrences, not 95 unique defects. Anonymous login passed the tested
Axe rules in both captures. Examples:

- `.nx-avatar-button`: 3.71:1, 11px bold text; required 4.5:1.
- Dashboard watch status: 2.73:1; dashboard management insight: 2.99:1.
- Report catalogue accent text: 2.47:1; selected category label: 2.22:1.
- Selected HR sidebar item text: 4.26:1.

Locations: `app/shell/styles/prototype-extra.css:775`, dashboard status rules
around lines 5509–5760, `app/features/reports/styles/reports-workspace.css`,
`app/shared/styles/theme-colors.css`, and shell selected navigation utilities.
WCAG 1.4.3. Resolve text roles independently of chart-series/fill colors; preserve
chart meaning, company selection and navigation behavior.

### P1 — A horizontal scroll region is not keyboard accessible

The 390px/dark AI route fails Axe `scrollable-region-focusable` at
`.overflow-x-auto`. WCAG 2.1.1. Identify the specific region in the evidence,
provide a labeled focusable scrolling container where needed, and retain
existing focus order. Do not make every layout wrapper focusable.

### P1 — Theme selector and utility variants have different authorities

`app/shared/theme/provider.tsx` applies `html[data-theme]`. Several primitives
use Tailwind `dark:` variants, but `app/globals.css` does not define a matching
custom dark variant. Manual dark selection and OS preference therefore need an
explicit integration check. `app/components/ui/button.tsx:14` also uses
`var(--secondary)` and `var(--foreground)` in its hover expression, while the
central mappings expose `--color-*`/`--nx-*`; baseline computed values for those
two unprefixed variables are empty. Repair references and verify all four
manual-theme/OS-theme combinations, including portalled content.

### P2 — A module design wrapper changes the entire shell

`app/shared/ui/module-design.tsx` enables a descendant override layer only for
Sales, Administration and Manufacturing. `app/shell/prototype-shell.tsx:722`
places that wrapper outside `.nx-prototype`, encompassing navigation as well as
content. Browser measurements show the same sidebar section headings changing
from 11px on Dashboard/HR to 16px on Sales. This is a verified cross-module
consistency defect. Move standards into their actual shared owners; migrate
dependent surfaces before retiring the override layer. Do not merely enable
all descendant overrides everywhere.

### P2 — Control dimensions and radii do not follow a coherent scale

`button.tsx` has default 40px, small 28px, large 36px and icon 32px variants;
the large variant is smaller than default. `input.tsx` uses 40px/token radius,
`select.tsx` uses 40px/28px and another radius, `workSelectClass` uses 36px,
and Sales document fields contain 34px overrides. Module-design overrides
introduce 7px buttons and 10px panels against global 10px/16px tokens. Login
uses a separate 44px/pill action style. These are source-confirmed policy
differences; not every height or shape is intrinsically defective. Define
documented standard/compact/large roles and migrate callers deliberately.

### P2 — Typography tokens are not the effective common hierarchy

Global body type is 13px, Tailwind `text-sm` is 14px, shared workspace titles
are 26px, global page titles 24px, report titles 30px and login titles 28px.
The inventory contains 1,538 `text-sm` and 1,067 `text-xs` occurrences, plus
direct 11px/13px and rem equivalents. Tokenized fonts alone do not unify
scale, weight, line height or hierarchy. Map typography roles centrally and
allow explicit documented authentication/chart/print roles where appropriate.

### P2 — Density and portal styling can diverge

Compact geometry is scoped to `.nx-prototype[data-density="compact"]`, with
a 30px control token. Most primitives still specify fixed utility heights;
dialogs/select popups are portalled outside that ancestor. Only the three
special modules currently propagate their own design rules to dialogs.
Validate actual compact/comfortable behavior and pass presentation context
to overlays without changing domain state or user preference semantics.

### P2 — Overlay viewport and stacking policy is incomplete

Shared dialog/alert-dialog popups use fixed centering and z-50 without a common
viewport-height/scrolling constraint. Menus/selects use z-1600; legacy overlays
use multiple other levels. This is a source risk, not a claimed reproduced
clipping failure. Test tall forms, nested selectors, mobile browser chrome,
200% zoom, focus return and body scroll before choosing central layer tokens.

### P2 — Forms and tables still have multiple presentation owners

The inventory counts 299 native button, 67 native input, 477 native select and
52 native table occurrences alongside 1,518 shared Button, 202 WorkTable,
217 LabeledField and 131 WorkForm/WorkFormLayout occurrences. Counts describe
JSX declarations, not rendered controls or defects. Native selects remain
permitted. Their styling should share the same standard, while handlers,
values, validation and keyboard semantics remain intact. WorkTable owns real
filter/paging state and must not be replaced during presentation work.

`LabeledField` supplies label/control linkage, but its hint currently has no
shared `aria-describedby` association. Audit error/hint relationships in callers;
avoid removing existing associations when introducing a reusable field wrapper.

### P2 — The legacy cascade remains substantial

There are 11,825 CSS lines, including 6,528 in `prototype-extra.css`.
Feature styles still own geometry and use tokenized but varied size rules.
The intentional absence of Tailwind preflight and the import ordering in
`app/layout.tsx` must be preserved during migration. No stylesheet/import may
be retired before selector and print-attribute usage checks.

### P3 — Motion and decorative detector findings need contextual review

The detector reports 24 side accents, seven rounded border accents and four
layout transitions. Status indicators and charts can legitimately use accents;
these are not 35 accepted design defects. Review the four transitions for
actual performance impact. The global reduced-motion rule uses 0.01ms durations;
replace only where a component-specific alternative preserves useful state
feedback. No performance failure has been measured yet.

## Existing strengths to preserve

- Central font, color, geometry and light/dark tokens already exist.
- Nineteen shared UI primitive files and substantial shared control adoption.
- Persistent theme preference and document-level native control focus styles.
- Existing table paging/filtering, form labels, responsive wrappers and print
  support, plus broad feature/browser test infrastructure.
- Current `catalogue:check` and theme audit pass; the baseline has no document
  overflow and no attempted business writes.

## Direction and next work

See the [proposed design and migration contract](../superpowers/specs/2026-11-30-ui-consistency-design.md).
Order: shared foundations and shell; controls/forms/overlays/tables; module
batches; complete route/state acceptance. Use Impeccable extract/typeset/layout,
harden/adapt, then polish within that approved scope. The user has already
requested all of this work; no new scope request is needed after design review.

## Commands and outcomes

- `node scripts/audit-ui-theme.mjs --check` — passed: 139 feature views, zero
  direct font/color exceptions; two all-source color lines require contextual
  handling, not an automatic 100% claim.
- `npm.cmd run catalogue:check` — passed; current catalogue matches source.
- `node C:/Users/LENOVO/.agents/skills/impeccable/scripts/detect.mjs --json app`
  — exit 2 with 35 heuristic findings; report saved and normalized to UTF-8.
- `node tmp/ui-consistency-20261130/browser-baseline.mjs` — completed all 30
  baseline captures; 28 runs have contrast findings and one of those also has
  a keyboard-scroll finding. This is a failing accessibility baseline.
- Full build and the focused 81 unit/68 integration tests passed immediately
  before this audit at commit `4b8159e`; they have not been rerun for these
  documentation-only additions.
