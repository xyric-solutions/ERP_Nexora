import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

for (const theme of ["light", "dark"] as const) {
  for (const width of [1440, 768, 390]) {
    test(`Revaluation policy, preview and draft actions: ${theme}, ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1100 });
      await page.addInitScript((value) => localStorage.setItem("nexora-theme-preference-v1", value), theme);
      const writes: string[] = [],
        errors: string[] = [];
      let configured = false;
      let previewAttempts = 0;
      page.on("pageerror", (error) => errors.push(error.message));
      await page.route("**/api/v1/**", async (route) => {
        const request = route.request(),
          path = new URL(request.url()).pathname;
        if (path === "/api/v1/auth/session")
          return route.fulfill({
            json: {
              status: "authenticated",
              tenant_id: "revaluation-tenant",
              active_company: { id: "company", code: "ONE", name: "Example Company" },
              csrf_token: "c".repeat(43),
              idle_expires_at: "2099-01-01T00:00:00Z",
              absolute_expires_at: "2099-01-01T00:00:00Z",
              user: {
                id: "maker",
                email: "maker@example.invalid",
                display_name: "Bank Maker",
                roles: ["bank_maker"],
                permissions: [
                  "banking.revaluation.read",
                  "banking.revaluation.create",
                  "banking.revaluation_policy.read",
                  "banking.revaluation_policy.manage",
                  "finance.nominal.read",
                  "finance.company_currency.read",
                  "finance.company_currency_profile.read",
                  "finance.company_currency_rate.read",
                ],
              },
            },
          });
        if (path === "/api/v1/banking/companies" || path === "/api/v1/auth/companies")
          return route.fulfill({ json: { items: [{ id: "company", code: "ONE", name: "Example Company" }] } });
        if (path.endsWith("/currency-profile")) return route.fulfill({ json: { base_currency: "PKR" } });
        if (path === "/api/v1/finance/company-currency-rates") {
          const query = new URL(request.url()).searchParams;
          expect(query.get("source_currency")).toBe("AED");
          expect(query.get("effective_on_or_before")).toBeTruthy();
          expect(query.get("status")).toBe("active");
          expect(query.get("limit")).toBe("1");
          return route.fulfill({
            json: {
              items: [
                {
                  id: "rate",
                  company_id: "company",
                  source_currency: "AED",
                  target_currency: "PKR",
                  rate: "75.66998202",
                  effective_date: "2026-12-04",
                  status: "active",
                  version: 1,
                },
              ],
              next_cursor: null,
            },
          });
        }
        if (path === "/api/v1/finance/company-currencies")
          return route.fulfill({
            json: {
              items: [
                { id: "aed", currency_code: "AED", currency_name: "United Arab Emirates Dirham", is_base: false },
                { id: "usd", currency_code: "USD", currency_name: "US Dollar", is_base: false },
                { id: "pkr", currency_code: "PKR", currency_name: "Pakistan Rupee", is_base: true },
              ],
              next_cursor: null,
            },
          });
        if (path === "/api/v1/banking/revaluations/approvers")
          return route.fulfill({
            json: {
              items: [{ id: "checker", name: "Finance approver", eligible: true, self_approval: false }],
              selected: null,
              next_cursor: null,
            },
          });
        if (path === "/api/v1/finance/nominals")
          return route.fulfill({
            json: {
              items: [
                {
                  id: "gain",
                  code: "4001",
                  name: "Unrealized exchange gain",
                  is_header: false,
                  bank_account_id: null,
                  posting_classification: "ordinary",
                },
                {
                  id: "loss",
                  code: "5001",
                  name: "Unrealized exchange loss",
                  is_header: false,
                  bank_account_id: null,
                  posting_classification: "ordinary",
                },
              ],
              next_cursor: null,
            },
          });
        if (path === "/api/v1/banking/revaluation-policy") {
          if (request.method() === "POST") {
            writes.push(path);
            expect(request.postDataJSON()).toEqual({
              company_id: "company",
              unrealized_gain_nominal_id: "gain",
              unrealized_loss_nominal_id: "loss",
              status: "active",
              reason: "Configure bank revaluation policy",
            });
            expect(request.headers()["x-csrf-token"]).toBe("c".repeat(43));
            expect(request.headers()["idempotency-key"]).toMatch(/^web-bank-revaluation-policy-/);
            configured = true;
            return route.fulfill({ json: { id: "policy", version: 1, audit_event_id: "audit" } });
          }
          return configured
            ? route.fulfill({
                json: {
                  id: "policy",
                  company_id: "company",
                  status: "active",
                  version: 1,
                  unrealized_gain_nominal_id: "gain",
                  unrealized_gain_nominal_code: "4001",
                  unrealized_gain_nominal_name: "Unrealized exchange gain",
                  unrealized_loss_nominal_id: "loss",
                  unrealized_loss_nominal_code: "5001",
                  unrealized_loss_nominal_name: "Unrealized exchange loss",
                },
              })
            : route.fulfill({
                status: 404,
                json: {
                  code: "REVALUATION_POLICY_NOT_FOUND",
                  detail: "Configure the company Bank Revaluation policy.",
                },
              });
        }
        if (path === "/api/v1/banking/revaluations/preview") {
          writes.push(path);
          expect(request.postDataJSON()).toEqual({
            company_id: "company",
            currency: "AED",
            revaluation_date: "2026-12-04",
          });
          expect(request.headers()["x-csrf-token"]).toBe("c".repeat(43));
          expect(request.headers()["idempotency-key"]).toMatch(/^web-bank-revaluation-preview-/);
          if (!configured)
            return route.fulfill({
              status: 409,
              json: {
                code: "REVALUATION_POLICY_MISSING",
                detail: "Configure an active Bank Revaluation gain and loss policy before continuing.",
              },
            });
          previewAttempts += 1;
          if (previewAttempts === 1)
            return route.fulfill({
              status: 503,
              json: {
                code: "UNAVAILABLE",
                detail: "Preview temporarily unavailable. Retry Apply.",
              },
            });
          return route.fulfill({
            json: {
              company_id: "company",
              currency: "AED",
              base_currency: "PKR",
              revaluation_date: "2026-12-04",
              rate_snapshot: {
                rate_id: "rate",
                rate: "75.66998202",
                effective_date: "2026-12-04",
                revision_version: 1,
              },
              lines: [
                {
                  bank_account_id: "bank",
                  bank_account_code: "230906",
                  bank_account_name: "Transit Bank (AED)",
                  bank_name: "Example Bank",
                  currency: "AED",
                  foreign_balance: "0.00",
                  carrying_base_balance: "-250.75",
                  revalued_base_balance: "0.00",
                  adjustment: "250.75",
                  direction: "gain",
                },
              ],
              totals: {
                foreign_balance: "0.00",
                carrying_base_balance: "-250.75",
                revalued_base_balance: "0.00",
                total_gain: "250.75",
                total_loss: "0.00",
                net_gain_loss: "250.75",
              },
            },
          });
        }
        if (path === "/api/v1/banking/revaluations" && request.method() === "POST") {
          writes.push(path);
          expect(request.postDataJSON().approver_user_id).toBe("checker");
          return route.fulfill({ json: { id: "draft", state: "draft", version: 1 } });
        }
        if (request.method() !== "GET") {
          writes.push(path);
          return route.abort();
        }
        if (path === "/api/v1/banking/revaluations") return route.fulfill({ json: { items: [], next_cursor: null } });
        return route.fulfill({ status: 404, json: { detail: "No fixture" } });
      });
      await page.goto("/#/banking/revaluation/new");
      await expect(page.getByRole("heading", { name: "Add Bank Revaluation", exact: true })).toBeVisible();
      await expect(page.getByText(/Setup required:/)).toBeVisible();
      await expect(page.getByRole("textbox", { name: "Base to selected currency rate", exact: true })).toBeVisible();
      await expect(page.getByRole("textbox", { name: "Selected to base currency rate", exact: true })).toBeVisible();
      await expect(page.locator('#revaluation-currency option[value]:not([value=""])')).toHaveCount(3);
      await expect(page.locator('#revaluation-currency option[value="PKR"]')).toHaveText(
        /Base currency \(not revalued\)/,
      );
      await expect(page.locator('#revaluation-currency option[value="PKR"]')).toBeDisabled();
      await page.locator("#revaluation-currency").selectOption("AED");
      await page.locator("#revaluation-date").fill("2026-12-04");
      await expect(page.locator("#revaluation-selected-rate")).toHaveValue("75.66998202");
      await expect(page.locator("#revaluation-base-rate")).toHaveValue(/^0\.013215/);
      await expect(page.locator("#revaluation-selected-rate")).toHaveAttribute("readonly", "");
      await expect(page.getByRole("button", { name: "Apply", exact: true })).toBeEnabled();
      await expect(page.locator("#revaluation-apply-hint")).toContainText("Configure and activate");
      await page.getByRole("button", { name: "Apply", exact: true }).click();
      await expect(page.getByRole("alert").filter({ hasText: "Configure an active Bank Revaluation" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Save and Close", exact: true })).toBeDisabled();
      await page.screenshot({
        path: `tmp/bank-revaluation-apply-fix/evidence/${theme}-${width}-setup.png`,
        fullPage: true,
      });
      await page.locator("#revaluation-policy-gain").selectOption("gain");
      await page.locator("#revaluation-policy-loss").selectOption("loss");
      await page.locator("#revaluation-policy-reason").fill("Configure bank revaluation policy");
      await page.getByRole("button", { name: "Save and activate policy", exact: true }).click();
      await expect(page.getByText("Active · Gain 4001 · Loss 5001", { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Apply", exact: true }).click();
      await expect(page.getByText("Preview temporarily unavailable. Retry Apply.", { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Save and Close", exact: true })).toBeDisabled();
      await page.getByRole("button", { name: "Apply", exact: true }).click();
      await expect(page.getByText("1 AED = 75.66998202 PKR", { exact: true })).toBeVisible();
      await expect(page.getByText("Preview temporarily unavailable. Retry Apply.", { exact: true })).toHaveCount(0);
      await expect(page.getByRole("cell", { name: "Transit Bank (AED)" })).toBeVisible();
      await page.locator("#revaluation-approver").selectOption("checker");
      await page.locator("#revaluation-reference").fill("DEC-2026-AED");
      if (width === 390) {
        const footer = page.locator("[data-bank-revaluation-form] footer");
        const footerBox = await footer.boundingBox();
        const approverBox = await page.locator("#revaluation-approver").boundingBox();
        expect(footerBox!.y).toBeGreaterThan(approverBox!.y + approverBox!.height);
      }
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: `tmp/bank-revaluation-apply-fix/evidence/${theme}-${width}-preview.png`,
        fullPage: true,
      });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(
        1,
      );
      if (width < 960) {
        const region = page.getByRole("region", { name: "Revaluation bank balances scroll area", exact: true });
        await region.focus();
        await expect(region).toBeFocused();
        await page.keyboard.press("ArrowRight");
        await expect.poll(() => region.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
      }
      expect((await new AxeBuilder({ page }).include("[data-bank-revaluation-form]").analyze()).violations).toEqual([]);
      await page.getByRole("button", { name: "Save and New", exact: true }).click();
      await expect(page.locator("#revaluation-currency")).toHaveValue("");
      await expect(page.locator("#revaluation-base-rate")).toHaveValue("");
      await expect(page.locator("#revaluation-selected-rate")).toHaveValue("");
      await expect(page.getByRole("button", { name: "Save and Close", exact: true })).toBeDisabled();
      expect(writes).toEqual([
        "/api/v1/banking/revaluations/preview",
        "/api/v1/banking/revaluation-policy",
        "/api/v1/banking/revaluations/preview",
        "/api/v1/banking/revaluations/preview",
        "/api/v1/banking/revaluations",
      ]);
      expect(errors).toEqual([]);
    });
  }
}
