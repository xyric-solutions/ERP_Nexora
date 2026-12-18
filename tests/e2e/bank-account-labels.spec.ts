import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const cashId = "bank-fce07795-a341-4f99-86e2-c3f840ff5df8";
const longName = "Regional operations cash account with a deliberately long descriptive name for overflow coverage";

for (const theme of ["light", "dark"] as const)
  for (const width of [1440, 768, 390]) {
    test(`bank account names stay readable: ${theme}, ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript((value) => localStorage.setItem("nexora-theme-preference-v1", value), theme);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.route("**/api/v1/**", (route) => {
        const path = new URL(route.request().url()).pathname;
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
                permissions: ["banking.statement_import.read", "banking.statement_import.create"],
              },
            },
          });
        if (path.endsWith("/companies"))
          return route.fulfill({ json: { items: [{ id: "company", code: "CO", name: "Test Company" }] } });
        if (path.endsWith("/statement_import_options"))
          return route.fulfill({
            json: {
              bank_accounts: [
                {
                  id: cashId,
                  reference: cashId,
                  account_name: "Cash on hand",
                  bank_name: null,
                  account_number_masked: null,
                  currency: "PKR",
                },
                {
                  id: "bank-operating",
                  reference: "BA-001",
                  account_name: "Operating account",
                  bank_name: "Test Bank",
                  account_number_masked: "**** 1001",
                  currency: "PKR",
                },
                {
                  id: "bank-long",
                  reference: "bank-internal-long",
                  account_name: longName,
                  bank_name: null,
                  account_number_masked: null,
                  currency: "PKR",
                },
              ],
              mapping_profiles: [],
              date_formats: ["dd/MM/yyyy", "yyyy-MM-dd"],
              max_file_bytes: 26_214_400,
              max_rows: 1000,
            },
          });
        if (route.request().method() !== "GET") throw new Error(`Unexpected mutation: ${path}`);
        return route.fulfill({ json: { items: [], next_cursor: null } });
      });
      await page.goto("/#/banking/import-statement/new");
      const bank = page.getByRole("combobox", { name: "Bank", exact: true });
      await expect(bank).toBeEnabled();
      await bank.selectOption(cashId);
      await expect(bank.locator("option:checked")).toHaveText("Cash on hand · PKR");
      await expect(bank).toHaveValue(cashId);
      await expect(bank).not.toContainText(cashId);
      await bank.focus();
      await page.keyboard.press("Space");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await expect(bank).toHaveValue("bank-operating");
      await expect(bank.locator("option:checked")).toHaveText("Operating account · PKR · **** 1001");
      await bank.selectOption("bank-long");
      const geometry = await bank.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          whiteSpace: style.whiteSpace,
          overflow: style.overflowX,
          scrollHeight: element.scrollHeight,
          clientHeight: element.clientHeight,
        };
      });
      expect(geometry.whiteSpace).toBe("nowrap");
      expect(geometry.overflow).toBe("hidden");
      expect(geometry.scrollHeight).toBeLessThanOrEqual(geometry.clientHeight + 1);
      await bank.click();
      await expect(bank.locator('option[value="bank-long"]')).toBeVisible();
      await page.screenshot({ path: `tmp/bank-account-labels/${theme}-${width}-open.png` });
      await page.keyboard.press("Escape");
      await bank.selectOption(cashId);
      await page.screenshot({ path: `tmp/bank-account-labels/${theme}-${width}.png`, fullPage: true });
      if (width === 1440)
        expect((await new AxeBuilder({ page }).include('select[aria-label="Bank"]').analyze()).violations).toEqual([]);
      expect(errors).toEqual([]);
    });
  }
