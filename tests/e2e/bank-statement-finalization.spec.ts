import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { BankStatementImportDetail, BankStatementImportSummary } from "@nexora/contracts";

const importId = "123e4567-e89b-42d3-a456-426614174000";
const bankAccountId = "bank-account-1";
const csrfToken = "c".repeat(43);

for (const theme of ["light", "dark"] as const) {
  for (const width of [1440, 768, 390]) {
    test(`valid draft Finalize Statement: ${theme}, ${width}px`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript((value) => localStorage.setItem("nexora-theme-preference-v1", value), theme);
      const pageErrors: string[] = [];
      page.on("pageerror", (error) => pageErrors.push(error.message));
      let state: BankStatementImportSummary["state"] = "draft";
      let version = 1;
      const writes: string[] = [];
      const summary = (): BankStatementImportSummary => ({
        id: importId,
        company_id: "company",
        bank_account_id: bankAccountId,
        bank_account_name: "Operating bank",
        statement_reference: "FINALIZATION-REGRESSION",
        statement_date_from: "2026-12-13",
        statement_date_to: "2026-12-13",
        original_filename: "valid-statement.csv",
        file_format: "csv",
        detected_media_type: "text/csv",
        byte_size: 256,
        checksum_sha256: "a".repeat(64),
        state,
        counts: {
          total: 1,
          valid: 1,
          error: 0,
          warning: 0,
          duplicate: 0,
          excluded: 0,
          finalized: state === "finalized" ? 1 : 0,
        },
        version,
        created_by: "maker",
        created_at: "2026-12-14T00:00:00Z",
        finalized_by: state === "finalized" ? "maker" : null,
        finalized_at: state === "finalized" ? "2026-12-14T00:00:00Z" : null,
      });
      const detail = (): BankStatementImportDetail => ({
        ...summary(),
        mapping_profile_id: null,
        supersedes_import_id: null,
        mapping_snapshot: {
          file_format: "csv",
          delimiter: ",",
          encoding: "utf-8",
          worksheet: null,
          header_row: 1,
          date_format: "yyyy-MM-dd",
          amount_convention: "separate_debit_credit",
          signed_amount_direction: null,
          columns: {
            date: "Date",
            payment: "Payment",
            receipt: "Receipt",
            signed_amount: null,
            reference: "Ref No.",
            details: "Detail",
            transaction_type: "Transaction Type",
            account_text: "Account",
            payment_mode: "Payment Mode",
            running_balance: null,
          },
        },
        lines: [
          {
            id: "line-1",
            import_id: importId,
            source_row_number: 2,
            raw_row: { Date: "2026-12-13" },
            transaction_date: "2026-12-13",
            direction: "money_out",
            amount: "100.00000000",
            currency: "PKR",
            reference: "PAY-001",
            details: "Synthetic valid payment",
            transaction_type: "Debit",
            account_text: "Supplier",
            payment_mode: "Bank transfer",
            row_fingerprint: "b".repeat(64),
            inclusion_state: "included",
            exclusion_reason: null,
            validation_state: "valid",
            duplicate_disposition: "not_applicable",
            issues: [],
            version: 1,
          },
        ],
      });
      await page.route("**/api/v1/**", async (route) => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        if (path === "/api/v1/auth/session")
          return route.fulfill({
            json: {
              status: "authenticated",
              tenant_id: "tenant",
              active_company: { id: "company", code: "CO", name: "Test Company" },
              csrf_token: csrfToken,
              idle_expires_at: "2099-01-01T00:00:00Z",
              absolute_expires_at: "2099-01-01T00:00:00Z",
              user: {
                id: "maker",
                email: "maker@example.invalid",
                display_name: "Maker",
                roles: [],
                permissions: [
                  "banking.statement_import.read",
                  "banking.statement_import.update",
                  "banking.statement_import.finalize",
                  "banking.reconciliation.read",
                  "banking.reconciliation.match",
                ],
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
                  id: bankAccountId,
                  reference: "BA-001",
                  account_name: "Operating bank",
                  bank_name: "Demo Bank",
                  account_number_masked: "****1001",
                  currency: "PKR",
                },
              ],
              mapping_profiles: [],
              date_formats: ["yyyy-MM-dd"],
              max_file_bytes: 26214400,
              max_rows: 1000,
            },
          });
        if (path.endsWith(`/statement_imports/${importId}`)) return route.fulfill({ json: detail() });
        if (path.endsWith("/statement_imports") && request.method() === "GET")
          return route.fulfill({ json: { items: state === "finalized" ? [summary()] : [], next_cursor: null } });
        if (
          path.endsWith(`/statement_imports/${importId}/validate`) ||
          path.endsWith(`/statement_imports/${importId}/finalize`)
        ) {
          const action = path.split("/").at(-1)!;
          expect(request.method()).toBe("POST");
          expect(request.headers()["x-csrf-token"]).toBe(csrfToken);
          expect(request.headers()["idempotency-key"]).toMatch(new RegExp(`^web-bank-statement-${action}-`));
          expect(request.headers()["if-match"]).toBe(`"${version}"`);
          expect(request.postDataJSON()).toEqual({ expected_version: version });
          expect(state).toBe(action === "validate" ? "draft" : "validated");
          writes.push(action);
          state = action === "validate" ? "validated" : "finalized";
          version += 1;
          return route.fulfill({
            json: { id: importId, state, version, audit_event_id: `audit-${version}`, replayed: false },
          });
        }
        if (request.method() !== "GET") throw new Error(`Unexpected write ${path}`);
        return route.fulfill({ json: { items: [], next_cursor: null } });
      });
      await page.goto(`/#/banking/import-statement/${importId}`);
      const section = page.locator('section[aria-labelledby="bank-statement-import-heading"]');
      await expect(section.getByLabel("valid: 1", { exact: true })).toBeVisible();
      const finalize = section.getByRole("button", { name: "Finalize Statement", exact: true });
      await expect(finalize).toBeEnabled();
      await expect(finalize).toHaveAccessibleDescription(
        "Finalize Statement validates this draft and makes its rows available for reconciliation.",
      );
      await section.getByRole("checkbox", { name: "Include row 2", exact: true }).uncheck();
      await expect(finalize).toBeDisabled();
      await expect(finalize).toHaveAccessibleDescription("Apply your row changes before continuing.");
      await section.getByRole("checkbox", { name: "Include row 2", exact: true }).check();
      await expect(finalize).toBeEnabled();
      if (width === 1440)
        expect(
          (await new AxeBuilder({ page }).include('section[aria-labelledby="bank-statement-import-heading"]').analyze())
            .violations,
        ).toEqual([]);
      expect(await section.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
      await finalize.focus();
      await page.screenshot({ path: testInfo.outputPath(`valid-draft-${theme}-${width}.png`), fullPage: true });
      await finalize.click();
      await expect(page.getByRole("heading", { level: 1, name: "Reconciliation Balance" })).toBeVisible();
      expect(writes).toEqual(["validate", "finalize"]);
      expect(state).toBe("finalized");
      expect(decodeURIComponent(new URL(page.url()).hash)).toBe(
        `#/banking/bank-reconciliation/new/import/${importId}/${bankAccountId}`,
      );
      await expect(page.getByLabel("Statement reference", { exact: true })).toHaveValue("FINALIZATION-REGRESSION");
      await page.reload();
      await expect(page.getByRole("heading", { level: 1, name: "Reconciliation Balance" })).toBeVisible();
      await expect(page.getByLabel("Statement reference", { exact: true })).toHaveValue("FINALIZATION-REGRESSION");
      await page.goto(`/#/banking/import-statement/${importId}`);
      await expect(section.getByText("Statement ready for reconciliation", { exact: true })).toBeVisible();
      await expect(finalize).toHaveCount(0);
      await section.getByRole("button", { name: "Open Bank Reconciliation", exact: true }).click();
      await expect(page.getByRole("heading", { level: 1, name: "Reconciliation Balance" })).toBeVisible();
      await expect(page.getByLabel("Statement reference", { exact: true })).toHaveValue("FINALIZATION-REGRESSION");
      expect(writes).toEqual(["validate", "finalize"]);
      expect(pageErrors).toEqual([]);
    });
  }
}
