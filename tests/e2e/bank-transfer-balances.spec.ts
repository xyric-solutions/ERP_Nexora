import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

for (const theme of ["light", "dark"] as const) {
  for (const width of [1440, 768, 390]) {
    test(`posts an approved transfer and displays receiving balance: ${theme}, ${width}px`, async ({ page }) => {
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
                permissions: ["banking.transfer.read", "banking.transfer.post", "banking.bank_account.read"],
              },
            },
          });
        if (path === "/api/v1/banking/companies" || path === "/api/v1/auth/companies")
          return route.fulfill({ json: { items: [{ id: "company", code: "ONE", name: "Transfer company" }] } });
        if (path === "/api/v1/banking/transfers/transfer-one/post" && request.method() === "POST") {
          writes.push(path);
          expect(request.postDataJSON()).toEqual({ expected_version: 3 });
          expect(request.headers()["idempotency-key"]).toMatch(/^web-bank-transfer-post-/);
          posted = true;
          return route.fulfill({
            json: {
              id: "transfer-one",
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
        if (path === "/api/v1/banking/transfers")
          return route.fulfill({
            json: {
              items: [
                {
                  id: "transfer-one",
                  reference: "BT-2026-000002",
                  company_id: "company",
                  posting_date: "2026-12-03",
                  version: posted ? 4 : 3,
                  source_bank_summary: "Js Bank (USD)",
                  destination_bank_summary: "Cash on hand",
                  source_totals: [{ currency: "USD", amount: "1000.00" }],
                  base_currency: "USD",
                  base_total: "1000.00",
                  line_count: 1,
                  state: posted ? "posted" : "approved",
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
      await expect(page.getByRole("cell", { name: "Approved · awaiting posting", exact: true })).toBeVisible();
      expect(writes).toEqual([]);
      const post = page.getByRole("button", { name: "Post transfer BT-2026-000002", exact: true });
      await post.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: `tmp/bank-balance-posting/evidence/${theme}-${width}-approved.png`,
        fullPage: true,
      });
      await post.click();
      await expect(page.getByRole("cell", { name: "Posted", exact: true })).toBeVisible();
      await page.goto("/#/banking/account-balances");
      const cash = page.getByRole("row").filter({ hasText: "Cash on hand" });
      await expect(cash).toContainText("276,000.00");
      await expect(page.getByRole("row").filter({ hasText: "Js Bank (USD)" })).toContainText("1,109,000.00");
      await cash.getByRole("cell", { name: /276,000\.00/ }).scrollIntoViewIfNeeded();
      await page.screenshot({
        path: `tmp/bank-balance-posting/evidence/${theme}-${width}-balances.png`,
        fullPage: true,
      });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(
        1,
      );
      expect((await new AxeBuilder({ page }).include("[data-bank-workspace]").analyze()).violations).toEqual([]);
      expect(writes).toEqual(["/api/v1/banking/transfers/transfer-one/post"]);
      expect(errors).toEqual([]);
    });
  }
}
