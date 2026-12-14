import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

for (const theme of ["light", "dark"] as const) {
  for (const width of [1440, 768, 390]) {
    test(`initialize first-year periods in a retained journal: ${theme}, ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 978 });
      await page.addInitScript((value) => localStorage.setItem("nexora-theme-preference-v1", value), theme);
      let initialized = false;
      const writes: { path: string; body: unknown }[] = [];
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.route("**/api/v1/**", async (route) => {
        const request = route.request(),
          url = new URL(request.url()),
          path = url.pathname;
        if (request.method() !== "GET") {
          writes.push({ path, body: request.postDataJSON() });
          if (path !== "/api/v1/master_data/fiscal_calendars/initial_setup") return route.abort();
          expect(request.headers()["x-csrf-token"]).toBe("c".repeat(43));
          expect(request.headers()["idempotency-key"]).toMatch(/^initial-fiscal-year-/);
          initialized = true;
          return route.fulfill({ json: {} });
        }
        if (path === "/api/v1/auth/session")
          return route.fulfill({
            json: {
              status: "authenticated",
              tenant_id: "synthetic-july-tenant",
              active_company: { id: "company-one", code: "ONE", name: "Synthetic July company" },
              csrf_token: "c".repeat(43),
              idle_expires_at: "2099-01-01T00:00:00Z",
              absolute_expires_at: "2099-01-01T00:00:00Z",
              user: {
                id: "synthetic-admin",
                email: "admin@example.invalid",
                display_name: "Synthetic administrator",
                roles: ["super_administrator"],
                permissions: [
                  "finance.journal.read",
                  "finance.journal.create",
                  "platform.approval.override",
                  "platform.fiscal_calendar.create",
                  "platform.fiscal_calendar.read",
                  "platform.accounting_period.read",
                  "finance.period.reopen",
                ],
              },
            },
          });
        if (path === "/api/v1/auth/companies")
          return route.fulfill({
            json: { items: [{ id: "company-one", code: "ONE", name: "Synthetic July company" }] },
          });
        if (path === "/api/v1/finance/journals/options")
          return route.fulfill({
            json: {
              companies: [{ id: "company-one", code: "ONE", name: "Synthetic July company" }],
              selected_company_id: "company-one",
              base_currency: "PKR",
              decimal_places: 2,
              nominals: [],
            },
          });
        if (path === "/api/v1/finance/journals/posting_eligibility")
          return route.fulfill({
            json: {
              company_id: "company-one",
              journal_date: url.searchParams.get("journal_date"),
              eligible: initialized,
              blocker: initialized
                ? null
                : { code: "FINANCE_PERIOD_UNAVAILABLE", message: "No Finance period covers the posting date." },
              period: null,
            },
          });
        if (path === "/api/v1/finance/journals") return route.fulfill({ json: { items: [], next_cursor: null } });
        return route.fulfill({ status: 404, json: { detail: "No synthetic fixture for this endpoint." } });
      });
      await page.goto("/#/finance/manual-journal");
      const dialog = page.getByRole("dialog", { name: "New Manual Journal", exact: true });
      await expect(dialog).toBeVisible();
      await page.getByLabel("Date *", { exact: true }).fill("2026-12-01");
      await page.getByLabel("Ref. No.", { exact: true }).fill("Opening Capital");
      await page.getByLabel("Description line 1", { exact: true }).fill("OC");
      await page.getByLabel("Description line 2", { exact: true }).fill("OC");
      await page.getByLabel("Debit line 1", { exact: true }).fill("100000.00");
      await page.getByLabel("Credit line 2", { exact: true }).fill("100000.00");
      const initialize = dialog.getByRole("button", { name: "Initialize first-year periods", exact: true });
      await expect(initialize).toBeVisible();
      await initialize.scrollIntoViewIfNeeded();
      expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
      await page.screenshot({ path: `tmp/fiscal-initial-setup-evidence/${theme}-${width}-before.png`, fullPage: true });
      const accessibility = await new AxeBuilder({ page }).include("[data-manual-journal-editor]").analyze();
      expect(accessibility.violations).toEqual([]);
      await initialize.click();
      await expect(initialize).toHaveCount(0);
      await expect(dialog.getByText("No Finance period covers the posting date.", { exact: true })).toHaveCount(0);
      await expect(page.getByLabel("Ref. No.", { exact: true })).toHaveValue("Opening Capital");
      await expect(page.getByLabel("Description line 1", { exact: true })).toHaveValue("OC");
      await expect(page.getByLabel("Debit line 1", { exact: true })).toHaveValue("100,000.00");
      await expect(page.getByLabel("Credit line 2", { exact: true })).toHaveValue("100,000.00");
      expect(writes).toEqual([
        {
          path: "/api/v1/master_data/fiscal_calendars/initial_setup",
          body: { company_id: "company-one", posting_date: "2026-12-01" },
        },
      ]);
      expect(errors).toEqual([]);
      await page.screenshot({ path: `tmp/fiscal-initial-setup-evidence/${theme}-${width}-after.png`, fullPage: true });
    });
  }
}
