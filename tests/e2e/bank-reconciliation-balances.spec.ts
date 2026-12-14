import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { BankReconciliationDetail } from "@nexora/contracts";
import { calculateReconciliationBalances } from "../../server/api/src/modules/banking/reconciliations/matching.js";

const id = "bank-reconciliation-123e4567-e89b-42d3-a456-426614174000";
const importId = "123e4567-e89b-42d3-a456-426614174000";
const lines: BankReconciliationDetail["statement_lines"] = [
  { id: "payment", direction: "money_out", amount: "100", reference: "PAY-001" },
  { id: "receipt", direction: "money_in", amount: "200", reference: "RCPT-001" },
].map((line, index) => ({
  ...line,
  direction: line.direction === "money_out" ? "money_out" : "money_in",
  import_id: importId,
  source_row_number: index + 2,
  raw_row: { Date: "14/12/2026" },
  transaction_date: "2026-12-14",
  currency: "PKR",
  details: "Synthetic cash transaction",
  transaction_type: null,
  account_text: "Cash in hand",
  payment_mode: "Cash",
  row_fingerprint: String(index + 1).repeat(64),
  inclusion_state: "included",
  exclusion_reason: null,
  validation_state: "valid",
  duplicate_disposition: "not_applicable",
  issues: [],
  version: 1,
}));
const balances = calculateReconciliationBalances({
  currency: "PKR",
  currencyDecimals: 2,
  openingStatementBalance: "275000",
  closingStatementBalance: "275200",
  ledgerBalanceAtCutoff: "275000",
  statementLines: lines.map((line) => ({
    id: line.id,
    transactionDate: line.transaction_date!,
    direction: line.direction!,
    amount: line.amount!,
    currency: line.currency!,
    reference: line.reference,
    details: line.details,
  })),
  ledgerCandidates: [],
  confirmedStatementLineIds: new Set(),
  adjustmentCount: 0,
});
const detail: BankReconciliationDetail = {
  id,
  company_id: "company",
  bank_account_id: "cash",
  bank_account_name: "Cash in hand",
  method: "statement_import",
  import_id: importId,
  reconciliation_date: "2026-12-14",
  statement_date: "2026-12-14",
  period_start: "2026-12-01",
  period_end: "2026-12-14",
  statement_reference: "CASH-DEC",
  balances,
  state: "in_progress",
  prepared_by: "maker",
  submitted_by: null,
  approved_by: null,
  version: 2,
  created_at: "2026-12-14T00:00:00Z",
  submitted_at: null,
  approved_at: null,
  statement_lines: lines,
  ledger_candidates: [],
  matches: [],
  adjustments: [],
  timeline: [],
  ledger_population_hash: "a".repeat(64),
  ledger_calculated_at: "2026-12-14T00:00:00Z",
  self_decision_requires_override: false,
  super_admin_override_allowed: false,
};

for (const theme of ["light", "dark"] as const) {
  for (const width of [1440, 768, 390]) {
    test(`cash balance and explicit selection: ${theme}, ${width}px`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript((value) => localStorage.setItem("nexora-theme-preference-v1", value), theme);
      const writes: string[] = [];
      const pageErrors: string[] = [];
      page.on("pageerror", (error) => pageErrors.push(error.message));
      await page.route("**/api/v1/**", async (route) => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        if (request.method() !== "GET") {
          writes.push(path);
          return route.fulfill({ status: 400, json: { message: "Unexpected mutation" } });
        }
        if (path === "/api/v1/auth/session")
          return route.fulfill({
            json: {
              status: "authenticated",
              tenant_id: "tenant",
              active_company: { id: "company", code: "CO", name: "Test Company" },
              csrf_token: "c".repeat(43),
              idle_expires_at: "2099-01-01T00:00:00Z",
              absolute_expires_at: "2099-01-01T00:00:00Z",
              user: {
                id: "maker",
                email: "maker@example.invalid",
                display_name: "Maker",
                roles: [],
                permissions: [
                  "banking.reconciliation.read",
                  "banking.reconciliation.match",
                  "banking.reconciliation.submit",
                ],
              },
            },
          });
        if (path.endsWith(`/reconciliations/${id}`)) return route.fulfill({ json: detail });
        if (path.endsWith("/companies"))
          return route.fulfill({ json: { items: [{ id: "company", code: "CO", name: "Test Company" }] } });
        if (path.endsWith("/statement_import_options"))
          return route.fulfill({
            json: {
              bank_accounts: [],
              mapping_profiles: [],
              date_formats: ["dd/MM/yyyy"],
              max_file_bytes: 26214400,
              max_rows: 1000,
            },
          });
        return route.fulfill({ json: { items: [], next_cursor: null } });
      });
      await page.goto(`/#/banking/bank-reconciliation/${id}`);
      const section = page.locator('section[aria-labelledby="reconciliation-heading"]');
      await expect(section.getByRole("heading", { name: "Bank Reconciliation", exact: true })).toBeVisible();
      const card = (label: string) =>
        section
          .locator("article")
          .filter({ has: page.locator("span", { hasText: new RegExp(`^${label}$`) }) })
          .locator("strong");
      await expect(card("Calculated Balance")).toHaveText(/PKR\s275,100/);
      await expect(card("Difference")).toHaveText(/PKR\s100/);
      await expect(card("Status")).toHaveText("Not reconciled");
      await expect(section.getByLabel("Ledger comparison")).toContainText(/Ledger difference: PKR\s200/);
      await expect(section.locator('input[type="radio"]:checked')).toHaveCount(0);
      await section.getByRole("radio", { name: "Select statement line 2", exact: true }).check();
      await expect(section.getByRole("radio", { name: "Select statement line 2", exact: true })).toBeChecked();
      await expect(card("Status")).toHaveText("Not reconciled");
      await expect(
        section.getByRole("button", { name: "Reconcile / Submit for Approval", exact: true }),
      ).toBeDisabled();
      expect(writes).toEqual([]);
      expect(await section.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
      expect(
        (await new AxeBuilder({ page }).include('section[aria-labelledby="reconciliation-heading"]').analyze())
          .violations,
      ).toEqual([]);
      await page.screenshot({ path: testInfo.outputPath(`cash-balance-${theme}-${width}.png`), fullPage: true });
      await page.reload();
      await expect(section.locator('input[type="radio"]:checked')).toHaveCount(0);
      await expect(card("Status")).toHaveText("Not reconciled");
      expect(pageErrors).toEqual([]);
      expect(writes).toEqual([]);
    });
  }
}
