import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { bankStatementImportSummarySchema } from "../../packages/contracts/src/banking/statement-imports";

for (const theme of ["light", "dark"] as const)
  for (const width of [1440, 768, 390]) {
    test(`deletes only draft statement imports: ${theme}, ${width}px`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript((value) => localStorage.setItem("nexora-theme-preference-v1", value), theme);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const items = ["draft", "validated", "finalized"].map((state) =>
        bankStatementImportSummarySchema.parse({
          id: `statement-${state}`,
          company_id: "company",
          bank_account_id: "bank",
          bank_account_name: "Operating Bank",
          statement_reference: state,
          statement_date_from: "2026-12-01",
          statement_date_to: "2026-12-04",
          original_filename: `${state}.csv`,
          file_format: "csv",
          detected_media_type: "text/csv",
          byte_size: 128,
          checksum_sha256: "a".repeat(64),
          state,
          counts: { total: 2, valid: 2, warning: 0, error: 0, duplicate: 0, excluded: 0, finalized: 0 },
          version: 2,
          created_by: "maker",
          created_at: "2026-12-04T00:00:00Z",
          finalized_by: state === "finalized" ? "checker" : null,
          finalized_at: state === "finalized" ? "2026-12-04T01:00:00Z" : null,
        }),
      );
      const attempts: string[] = [];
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
                permissions: ["banking.statement_import.read", "banking.statement_import.update"],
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
                  id: "bank",
                  reference: "BANK-001",
                  account_name: "Operating Bank",
                  bank_name: null,
                  account_number_masked: null,
                  currency: "USD",
                },
              ],
              mapping_profiles: [],
              date_formats: ["dd/MM/yyyy"],
              max_file_bytes: 26_214_400,
              max_rows: 1000,
            },
          });
        if (path.endsWith("/statement_imports") && request.method() === "GET")
          return route.fulfill({ json: { items, next_cursor: null } });
        if (request.method() === "DELETE") {
          expect(path).toBe("/api/v1/banking/statement_imports/statement-draft");
          expect(request.postDataJSON()).toEqual({ expected_version: 2, reason: "Deleted draft statement import." });
          expect(request.headers()["if-match"]).toBe('"2"');
          expect(request.headers()["x-csrf-token"]).toBe("c".repeat(43));
          attempts.push(request.headers()["idempotency-key"]!);
          if (rejectDelete)
            return route.fulfill({
              status: 409,
              json: {
                type: "about:blank",
                title: "Statement changed",
                status: 409,
                detail: "The statement changed. Reload and retry.",
                code: "STATEMENT_VERSION_CONFLICT",
              },
            });
          return route.fulfill({
            json: { id: "statement-draft", deleted: true, version: 3, audit_event_id: "audit-delete", replayed: false },
          });
        }
        if (request.method() !== "GET") throw new Error(`Unexpected write ${path}`);
        return route.fulfill({ json: { items: [], next_cursor: null } });
      });
      await page.goto("/#/banking/import-statement");
      const remove = page.getByRole("button", { name: "Delete draft statement draft", exact: true });
      await expect(remove).toHaveCount(1);
      await expect(page.getByRole("button", { name: /^Delete draft statement / })).toHaveCount(1);
      await remove.click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toContainText("Bank transactions will remain unchanged");
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      expect(attempts).toHaveLength(0);
      await remove.click();
      await dialog.getByRole("button", { name: "Delete draft statement", exact: true }).click();
      await expect(dialog.getByRole("alert")).toContainText("The statement changed");
      rejectDelete = false;
      if (theme === "light" && width === 1440)
        expect((await new AxeBuilder({ page }).include('[role="dialog"]').analyze()).violations).toEqual([]);
      await dialog.getByRole("button", { name: "Delete draft statement", exact: true }).click();
      await expect(dialog).not.toBeVisible();
      await expect(remove).toHaveCount(0);
      expect(attempts).toHaveLength(2);
      expect(attempts[0]).toBeTruthy();
      expect(attempts[1]).toBe(attempts[0]);
      await expect(page.getByText("statement-finalized", { exact: true })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
      expect(errors).toEqual([]);
      await page.screenshot({ path: testInfo.outputPath(`draft-delete-${theme}-${width}.png`), fullPage: true });
    });
  }
