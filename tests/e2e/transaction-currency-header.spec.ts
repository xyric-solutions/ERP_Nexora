import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

for (const theme of ["light", "dark"] as const) {
  for (const width of [1440, 390]) {
    test(`Journal currency header and existing cash: ${theme}, ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 960 });
      await page.addInitScript((value) => localStorage.setItem("nexora-theme-preference-v1", value), theme);
      const errors: string[] = [];
      const writes: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.route("**/api/v1/**", (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (request.method() !== "GET") {
          writes.push(url.pathname);
          return route.abort();
        }
        if (url.pathname === "/api/v1/auth/session")
          return route.fulfill({
            json: {
              status: "authenticated",
              tenant_id: "synthetic-currency-tenant",
              active_company: { id: "company-one", code: "ONE", name: "Currency test company" },
              csrf_token: "c".repeat(43),
              idle_expires_at: "2099-01-01T00:00:00Z",
              absolute_expires_at: "2099-01-01T00:00:00Z",
              user: {
                id: "maker",
                email: "maker@example.invalid",
                display_name: "Journal Maker",
                roles: ["finance_admin"],
                permissions: ["finance.journal.read", "finance.journal.create"],
              },
            },
          });
        if (url.pathname === "/api/v1/auth/companies")
          return route.fulfill({
            json: { items: [{ id: "company-one", code: "ONE", name: "Currency test company" }] },
          });
        if (url.pathname === "/api/v1/finance/journals/options") {
          const currency = url.searchParams.get("currency") ?? "USD";
          return route.fulfill({
            json: {
              companies: [{ id: "company-one", code: "ONE", name: "Currency test company" }],
              selected_company_id: "company-one",
              base_currency: "USD",
              decimal_places: 2,
              selected_currency: currency,
              transaction_decimal_places: 2,
              currencies: [
                { code: "USD", name: "US Dollar", decimal_places: 2 },
                { code: "AED", name: "UAE Dirham", decimal_places: 2 },
                { code: "PKR", name: "Pakistan Rupee", decimal_places: 2 },
              ],
              rate_snapshot: {
                rate_id: currency === "USD" ? null : "synthetic-rate",
                source_currency: currency,
                target_currency: "USD",
                rate: currency === "USD" ? "1" : "0.01",
                effective_date: currency === "USD" ? null : "2026-01-01",
              },
              nominals: [
                { id: "capital", code: "3100", name: "Capital", kind: "general", required_dimensions: [] },
                ...(currency === "PKR"
                  ? [
                      {
                        id: "existing-cash",
                        code: "230901",
                        name: "Cash on Hand",
                        kind: "bank",
                        required_dimensions: [],
                      },
                    ]
                  : []),
              ],
            },
          });
        }
        if (url.pathname === "/api/v1/finance/journals/posting_eligibility")
          return route.fulfill({
            json: {
              company_id: "company-one",
              journal_date: url.searchParams.get("journal_date"),
              eligible: true,
              blocker: null,
              period: null,
            },
          });
        if (url.pathname === "/api/v1/finance/journals")
          return route.fulfill({ json: { items: [], next_cursor: null } });
        return route.fulfill({ status: 404, json: { detail: "No test fixture" } });
      });
      await page.goto("/#/finance/manual-journal");
      const editor = page.locator("[data-manual-journal-editor]");
      await expect(editor).toBeVisible();
      const date = editor.locator("#journal-date");
      const currency = editor.locator("#journal-currency");
      const reference = editor.locator("#journal-reference");
      await expect(currency.locator('option:not([value=""])')).toHaveCount(3);
      await currency.selectOption("PKR");
      await currency.focus();
      await page.keyboard.press("Tab");
      await expect(reference).toBeFocused();
      await expect(editor.getByRole("status").filter({ hasText: "Enter amounts in" })).toContainText(
        "1 PKR = 0.01 USD",
      );
      const boxes = await Promise.all([date, currency, reference].map((control) => control.boundingBox()));
      if (width >= 640) {
        expect(boxes[0]!.x).toBeLessThan(boxes[1]!.x);
        expect(boxes[1]!.x).toBeLessThan(boxes[2]!.x);
        expect(Math.abs(boxes[0]!.y - boxes[2]!.y)).toBeLessThan(2);
      } else {
        expect(boxes[0]!.y).toBeLessThan(boxes[1]!.y);
        expect(boxes[1]!.y).toBeLessThan(boxes[2]!.y);
      }
      await editor.getByLabel("Nominal account line 1", { exact: true }).click();
      await page.getByRole("option").filter({ hasText: "Cash on Hand" }).click();
      await expect(editor.getByLabel("Nominal account line 1", { exact: true })).toHaveAttribute(
        "data-value",
        "existing-cash",
      );
      expect(await editor.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
      const accessibility = await new AxeBuilder({ page }).include("[data-manual-journal-editor]").analyze();
      expect(accessibility.violations).toEqual([]);
      await page.screenshot({ path: `tmp/journal-currency/evidence/header-${theme}-${width}.png`, fullPage: true });
      expect(errors).toEqual([]);
      expect(writes).toEqual([]);
    });
  }
}
