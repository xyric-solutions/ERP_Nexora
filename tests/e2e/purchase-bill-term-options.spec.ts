import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

for (const theme of ["light", "dark"] as const)
  for (const width of [1440, 390])
    test(`Bill keeps explicit payment terms only: ${theme}, ${width}px`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 960 });
      await page.addInitScript((value) => localStorage.setItem("nexora-theme-preference-v1", value), theme);
      const errors: string[] = [],
        writes: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.route("**/api/v1/**", (route) => {
        const request = route.request(),
          path = new URL(request.url()).pathname;
        if (request.method() !== "GET") {
          writes.push(path);
          return route.abort();
        }
        if (path === "/api/v1/auth/session")
          return route.fulfill({
            json: {
              status: "authenticated",
              tenant_id: "bill-term-test",
              active_company: { id: "company-one", code: "ONE", name: "Bill test company" },
              csrf_token: "c".repeat(43),
              idle_expires_at: "2099-01-01T00:00:00Z",
              absolute_expires_at: "2099-01-01T00:00:00Z",
              user: {
                id: "maker",
                email: "maker@example.invalid",
                display_name: "Purchase Maker",
                roles: ["purchase_maker"],
                permissions: [
                  "procurement.document.read",
                  "procurement.document.create",
                  "procurement.document.action",
                ],
              },
            },
          });
        if (["/api/v1/auth/companies", "/api/v1/procurement/companies"].includes(path))
          return route.fulfill({ json: { items: [{ id: "company-one", code: "ONE", name: "Bill test company" }] } });
        if (path === "/api/v1/procurement/options")
          return route.fulfill({
            json: { currencies: [{ code: "USD", name: "US Dollar" }], execution_mode: "instruction_only" },
          });
        if (path === "/api/v1/procurement/documents") return route.fulfill({ json: { items: [], next_cursor: null } });
        return route.fulfill({ status: 404, json: { detail: "No fixture" } });
      });
      await page.goto("/#/purchases/add-purchase-bill");
      const term = page.getByLabel("Payment term", { exact: true });
      await expect(term).toBeVisible();
      await expect(term).toHaveValue("");
      await expect(term.locator("option")).toHaveText([
        "Specific due date",
        "Immediate Payment",
        "15 Days",
        "21 Days",
        "30 Days",
        "45 Days",
        "End of Following Month",
        "10 Days after End of Next Month",
        "30% Now, Balance 60 Days",
      ]);
      await expect(
        page.getByRole("option", { name: "Use reviewed supplier financial terms", exact: true }),
      ).toHaveCount(0);
      const due = page.getByLabel("Due date", { exact: true });
      await expect(due).toBeEditable();
      await page.getByLabel("Bill date *", { exact: true }).fill("2026-12-07");
      await term.selectOption("days_15");
      await expect(due).toHaveValue("2026-12-22");
      await expect(due).not.toBeEditable();
      await term.selectOption("immediate");
      await expect(due).toHaveValue("2026-12-07");
      await term.selectOption("");
      await expect(due).toBeEditable();
      await due.fill("2026-12-31");
      await expect(due).toHaveValue("2026-12-31");
      expect(
        await term.evaluate((element) => {
          const box = element.getBoundingClientRect();
          let wrapper = element.parentElement!;
          while (getComputedStyle(wrapper).display === "contents") wrapper = wrapper.parentElement!;
          const parent = wrapper.getBoundingClientRect();
          return box.left >= parent.left - 1 && box.right <= parent.right + 1;
        }),
      ).toBe(true);
      expect((await new AxeBuilder({ page }).include('[aria-label="Bill details"]').analyze()).violations).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      expect(errors).toEqual([]);
      expect(writes).toEqual([]);
      await page.screenshot({ path: testInfo.outputPath(`bill-terms-${theme}-${width}.png`), fullPage: true });
    });
