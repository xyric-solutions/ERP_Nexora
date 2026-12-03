import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

for (const theme of ["light", "dark"] as const) {
  for (const width of [1440, 768, 390]) {
    test(`approves and posts a transfer and displays receiving balance: ${theme}, ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript((value) => localStorage.setItem("nexora-theme-preference-v1", value), theme);
      let posted = false;
      const writes: string[] = [];
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.route("**/api/v1/**", async (route) => {
        const request = route.request(),
          path = new URL(request.url()).pathname;
        if (path === "/api/v1/auth/session")
          return route.fulfill({
            json: {
              status: "authenticated",
              tenant_id: "transfer-tenant",
              active_company: { id: "company", code: "ONE", name: "Transfer company" },
              csrf_token: "c".repeat(43),
              idle_expires_at: "2099-01-01T00:00:00Z",
              absolute_expires_at: "2099-01-01T00:00:00Z",
              user: {
                id: "poster",
                email: "poster@example.invalid",
                display_name: "Transfer poster",
                roles: ["bank_poster"],
                permissions: [
                  "banking.transfer.read",
                  "banking.transfer.approve",
                  "banking.transfer.post",
                  "banking.bank_account.read",
                ],
              },
            },
          });
        if (path === "/api/v1/banking/companies" || path === "/api/v1/auth/companies")
          return route.fulfill({ json: { items: [{ id: "company", code: "ONE", name: "Transfer company" }] } });
        if (
          path === "/api/v1/banking/transfers/bank-transfer-123e4567-e89b-42d3-a456-426614174000/decision" &&
          request.method() === "POST"
        ) {
          writes.push(path);
          expect(request.postDataJSON()).toEqual({ action: "approve", expected_version: 2, post_on_approval: true });
          expect(request.headers()["idempotency-key"]).toMatch(/^web-bank-transfer-approve-/);
          posted = true;
          return route.fulfill({
            json: {
              id: "bank-transfer-123e4567-e89b-42d3-a456-426614174000",
              reference: "BT-2026-000002",
              state: "posted",
              version: 4,
              journal_id: "journal-one",
              journal_entry_number: "JE-001",
            },
          });
        }
        if (request.method() !== "GET") {
          writes.push(path);
          return route.abort();
        }
        if (path === "/api/v1/banking/transfers/bank-transfer-123e4567-e89b-42d3-a456-426614174000")
          return route.fulfill({
            json: {
              id: "bank-transfer-123e4567-e89b-42d3-a456-426614174000",
              company_id: "company",
              reference: "BT-2026-000002",
              state: posted ? "posted" : "submitted",
              version: posted ? 4 : 2,
              posting_date: "2026-12-03",
              value_date: null,
              base_currency: "USD",
              base_total: "1000.00",
              source_totals: [{ currency: "USD", amount: "1000.00" }],
              lines: [],
              timeline: [],
              approver_history: [],
              accounting_preview: { base_currency: "USD", lines: [], debit_total: "1000.00", credit_total: "1000.00" },
              approver_user_id: "poster",
              approver_name: "Transfer poster",
              created_by: "maker",
              submitted_by: "maker",
              assigned_decision_allowed: true,
              delegated_self_approval_allowed: false,
              can_reassign_approver: false,
              super_admin_override_allowed: false,
              self_decision_requires_override: false,
              journal_entry_number: posted ? "JE-001" : null,
            },
          });
        if (path === "/api/v1/banking/transfers")
          return route.fulfill({
            json: {
              items: [
                {
                  id: "bank-transfer-123e4567-e89b-42d3-a456-426614174000",
                  reference: "BT-2026-000002",
                  company_id: "company",
                  posting_date: "2026-12-03",
                  version: posted ? 4 : 2,
                  source_bank_summary: "Js Bank (USD)",
                  destination_bank_summary: "Cash on hand",
                  source_totals: [{ currency: "USD", amount: "1000.00" }],
                  base_currency: "USD",
                  base_total: "1000.00",
                  line_count: 1,
                  state: posted ? "posted" : "submitted",
                },
              ],
              next_cursor: null,
            },
          });
        if (path === "/api/v1/banking/accounts")
          return route.fulfill({
            json: {
              items: [
                ["js", "Js Bank (USD)", "USD", posted ? "1109000.00" : "1110000.00"],
                ["cash", "Cash on hand", "PKR", posted ? "276000.00" : "0.00"],
              ].map(([id, name, currency, balance]) => ({
                id,
                reference: id,
                account_name: name,
                account_type: "current",
                identity_mode: "nominal_only",
                bank_name: null,
                branch: null,
                currency,
                ledger_account_id: id,
                ledger_account_code: id,
                ledger_account_name: name,
                ledger_balance: balance,
                available_balance: null,
                unreconciled_count: null,
                last_movement_on: posted ? "2026-12-03" : null,
                state: "active",
                version: 1,
              })),
              next_cursor: null,
            },
          });
        if (path === "/api/v1/banking/accounts/summary")
          return route.fulfill({
            json: {
              items: [
                { currency: "USD", ledger_balance: posted ? "1109000.00" : "1110000.00", account_count: 1 },
                { currency: "PKR", ledger_balance: posted ? "276000.00" : "0.00", account_count: 1 },
              ],
            },
          });
        return route.fulfill({ status: 404, json: { detail: "No fixture for this endpoint" } });
      });
      await page.goto("/#/banking/transfers");
      await expect(page.getByRole("cell", { name: "Waiting for approval", exact: true })).toBeVisible();
      expect(writes).toEqual([]);
      await page.getByRole("button", { name: "BT-2026-000002", exact: true }).click();
      const approve = page.getByRole("button", { name: "Approve & Post", exact: true });
      await expect(approve).toBeVisible();
      await approve.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `tmp/bank-approve-post/evidence/${theme}-${width}-approval.png`, fullPage: true });
      expect(writes).toEqual([]);
      await approve.click();
      await expect(page.getByText("Posted", { exact: true })).toBeVisible();
      await expect(page.getByText("JE-001", { exact: true })).toBeVisible();
      await page.goto("/#/banking/account-balances");
      const cash = page.getByRole("row").filter({ hasText: "Cash on hand" });
      await expect(cash).toContainText("276,000.00");
      await expect(page.getByRole("row").filter({ hasText: "Js Bank (USD)" })).toContainText("1,109,000.00");
      await cash.getByRole("cell", { name: /276,000\.00/ }).scrollIntoViewIfNeeded();
      await page.screenshot({
        path: `tmp/bank-approve-post/evidence/${theme}-${width}-balances.png`,
        fullPage: true,
      });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(
        1,
      );
      expect((await new AxeBuilder({ page }).include("[data-bank-workspace]").analyze()).violations).toEqual([]);
      expect(writes).toEqual(["/api/v1/banking/transfers/bank-transfer-123e4567-e89b-42d3-a456-426614174000/decision"]);
      expect(errors).toEqual([]);
    });
  }
}
