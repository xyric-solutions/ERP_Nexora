import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { bankReconciliationSummarySchema } from "../../packages/contracts/src/banking/reconciliations";

for (const theme of ["light", "dark"] as const)
  for (const width of [1440, 768, 390]) {
    test(`Delete only in-progress reconciliations: ${theme}, ${width}px`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript((value) => localStorage.setItem("nexora-theme-preference-v1", value), theme);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const items = ["draft", "in_progress", "submitted", "approved"].map((state) =>
        bankReconciliationSummarySchema.parse({
          id: `reconciliation-${state}`,
          company_id: "company",
          bank_account_id: "bank",
          bank_account_name: "Operating Bank",
          method: "manual_tick",
          import_id: null,
          reconciliation_date: "2026-12-04",
          statement_date: "2026-12-04",
          period_start: "2026-12-04",
          period_end: "2026-12-04",
          statement_reference: state,
          state,
          prepared_by: "maker",
          submitted_by: state === "submitted" || state === "approved" ? "maker" : null,
          approved_by: state === "approved" ? "checker" : null,
          version: 2,
          created_at: "2026-12-04T00:00:00Z",
          submitted_at: state === "submitted" || state === "approved" ? "2026-12-04T01:00:00Z" : null,
          approved_at: state === "approved" ? "2026-12-04T02:00:00Z" : null,
          balances: {
            currency: "USD",
            opening_statement_balance: "0",
            statement_money_in: "0",
            statement_money_out: "0",
            reconstructed_statement_balance: "0",
            closing_statement_balance: "0",
            ledger_balance_at_cutoff: "0",
            unmatched_ledger_money_in: "0",
            unmatched_ledger_money_out: "0",
            adjusted_ledger_balance: "0",
            difference: "0",
            matched_count: 0,
            unmatched_statement_count: 0,
            unmatched_ledger_count: 0,
            adjustment_count: 0,
          },
        }),
      );
      const deleted: { id: string; key: string | undefined }[] = [];
      let rejectDelete = true;
      await page.route("**/api/v1/**", (route) => {
        const request = route.request(),
          path = new URL(request.url()).pathname;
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
                permissions: ["banking.reconciliation.read", "banking.reconciliation.match"],
              },
            },
          });
        if (path.endsWith("/companies"))
          return route.fulfill({ json: { items: [{ id: "company", code: "CO", name: "Test Company" }] } });
        if (path === "/api/v1/banking/reconciliations" && request.method() === "GET")
          return route.fulfill({ json: { items, next_cursor: null } });
        if (request.method() === "DELETE") {
          expect(path).toBe("/api/v1/banking/reconciliations/reconciliation-in_progress");
          expect(request.postDataJSON()).toEqual({
            expected_version: 2,
            reason: "Deleted in-progress reconciliation.",
          });
          expect(request.headers()["if-match"]).toBe('"2"');
          expect(request.headers()["x-csrf-token"]).toBe("c".repeat(43));
          deleted.push({ id: path, key: request.headers()["idempotency-key"] });
          if (rejectDelete)
            return route.fulfill({
              status: 409,
              json: {
                type: "about:blank",
                title: "Reconciliation changed",
                status: 409,
                detail: "The reconciliation changed. Reload and retry.",
                code: "RECONCILIATION_VERSION_CONFLICT",
              },
            });
          return route.fulfill({
            json: {
              id: "reconciliation-in_progress",
              deleted: true,
              version: 3,
              audit_event_id: "audit-delete",
              replayed: false,
            },
          });
        }
        if (request.method() !== "GET") throw new Error(`Unexpected write ${path}`);
        return route.fulfill({ json: { items: [], next_cursor: null } });
      });
      await page.goto("/#/banking/bank-reconciliation");
      const remove = page.getByRole("button", { name: "Delete reconciliation in_progress", exact: true });
      await expect(remove).toHaveCount(1);
      await expect(page.getByRole("button", { name: /^Delete reconciliation / })).toHaveCount(1);
      await remove.click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toContainText("Bank transactions will remain unchanged");
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      expect(deleted).toHaveLength(0);
      await remove.click();
      await dialog.getByRole("button", { name: "Delete reconciliation", exact: true }).click();
      await expect(dialog.getByRole("alert")).toContainText("The reconciliation changed");
      await expect(page.locator('button[aria-label="Delete reconciliation in_progress"]')).toHaveCount(1);
      rejectDelete = false;
      if (width === 1440 && theme === "light")
        expect((await new AxeBuilder({ page }).include('[role="dialog"]').analyze()).violations).toEqual([]);
      await dialog.getByRole("button", { name: "Delete reconciliation", exact: true }).click();
      await expect(dialog).not.toBeVisible();
      await expect(remove).toHaveCount(0);
      expect(deleted).toHaveLength(2);
      expect(deleted[0]!.key).toBeTruthy();
      expect(deleted[1]!.key).toBe(deleted[0]!.key);
      await expect(page.getByText("reconciliation-approved", { exact: true })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
      expect(errors).toEqual([]);
      await page.screenshot({ path: testInfo.outputPath(`delete-${theme}-${width}.png`), fullPage: true });
    });
  }
