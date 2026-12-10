import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import type { BankStatementMappingSnapshot } from "@nexora/contracts";
import { normalizeBankStatementRows } from "../../server/api/src/modules/banking/statements/service";

for (const theme of ["light", "dark"] as const) {
  for (const width of [1440, 768, 390]) {
    test(`corrects the original short-year statement dates: ${theme}, ${width}px`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript((value) => localStorage.setItem("nexora-theme-preference-v1", value), theme);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      let mapping: BankStatementMappingSnapshot = {
        file_format: "csv",
        delimiter: ",",
        encoding: "utf-8",
        worksheet: null,
        header_row: 1,
        date_format: "dd/MM/yyyy",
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
        },
      };
      const values = {
        Date: "04-12-26",
        Payment: "100.00",
        Receipt: "",
        "Ref No.": "PAY-001",
        Detail: "Supplier payment",
        "Transaction Type": "Debit",
        Account: "ABC Supplies",
        "Payment Mode": "Bank transfer",
      };
      let version = 1;
      const writes: string[] = [];
      const importId = "123e4567-e89b-42d3-a456-426614174000";
      const dateFormats = ["dd/MM/yyyy", "MM/dd/yyyy", "yyyy-MM-dd", "dd-MM-yyyy"];
      await page.route("**/api/v1/**", async (route) => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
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
                  reference: "BA-001",
                  account_name: "Operating bank",
                  bank_name: "Demo Bank",
                  account_number_masked: "****1001",
                  currency: "PKR",
                },
              ],
              mapping_profiles: [],
              date_formats: dateFormats,
              max_file_bytes: 26214400,
              max_rows: 1000,
            },
          });
        if (path.endsWith(`/statement_imports/${importId}/mapping`)) {
          expect(request.method()).toBe("PATCH");
          expect(request.headers()["x-csrf-token"]).toBe("c".repeat(43));
          expect(request.headers()["idempotency-key"]).toBeTruthy();
          const body = request.postDataJSON();
          expect(body.expected_version).toBe(version);
          expect(body.mapping.date_format).toBe("dd-MM-yyyy");
          expect(body.mapping.columns.date).toBe("Date");
          mapping = body.mapping;
          writes.push(path);
          version += 1;
          return route.fulfill({
            json: { id: importId, state: "draft", version, audit_event_id: "event", replayed: false },
          });
        }
        if (path.endsWith(`/statement_imports/${importId}`)) {
          const [line] = normalizeBankStatementRows(
            { format: "csv", worksheet: null, headers: Object.keys(values), rows: [{ sourceRowNumber: 2, values }] },
            mapping,
            "PKR",
          );
          return route.fulfill({
            json: {
              id: importId,
              company_id: "company",
              bank_account_id: "bank",
              bank_account_name: "Operating bank",
              statement_reference: "DEC-2026",
              original_filename: "bank-statement-template (1).csv",
              file_format: "csv",
              detected_media_type: "text/csv",
              byte_size: 256,
              checksum_sha256: "a".repeat(64),
              state: "draft",
              version,
              counts: {
                total: 1,
                valid: line.validationState === "valid" ? 1 : 0,
                warning: 0,
                error: line.validationState === "error" ? 1 : 0,
                duplicate: 0,
                excluded: 0,
                finalized: 0,
              },
              created_by: "maker",
              created_at: "2026-12-04T00:00:00Z",
              finalized_by: null,
              finalized_at: null,
              mapping_profile_id: null,
              supersedes_import_id: null,
              mapping_snapshot: mapping,
              lines: [
                {
                  id: "line-1",
                  import_id: importId,
                  source_row_number: 2,
                  raw_row: values,
                  transaction_date: line.transactionDate,
                  direction: line.direction,
                  amount: line.amount,
                  currency: "PKR",
                  reference: line.reference,
                  details: line.details,
                  transaction_type: line.transactionType,
                  account_text: line.accountText,
                  payment_mode: line.paymentMode,
                  row_fingerprint: line.rowFingerprint,
                  inclusion_state: "included",
                  exclusion_reason: null,
                  validation_state: line.validationState,
                  duplicate_disposition: "not_applicable",
                  issues: line.issues,
                  version: 1,
                },
              ],
            },
          });
        }
        if (request.method() !== "GET") throw new Error(`Unexpected write ${path}`);
        return route.fulfill({ json: { items: [], next_cursor: null } });
      });
      await page.goto(`/#/banking/import-statement/${importId}`);
      const section = page.locator('section[aria-labelledby="bank-statement-import-heading"]');
      await expect(section.getByLabel("error: 1", { exact: true })).toBeVisible();
      await expect(section.getByText("File value: 04-12-26")).toBeVisible();
      await expect(section.getByText("Account is optional:", { exact: false })).toBeVisible();
      await expect(section.getByRole("button", { name: "Post and Close", exact: true })).toBeDisabled();
      await section.getByRole("button", { name: "Fix mapping", exact: true }).click();
      const format = section.getByRole("combobox", { name: "Mapping date format", exact: true });
      await expect(format.getByRole("option", { name: "dd-MM-yyyy / dd-MM-yy (2000–2099)", exact: true })).toHaveCount(
        1,
      );
      await format.selectOption("dd-MM-yyyy");
      await section.getByRole("button", { name: "Save mapping", exact: true }).click();
      await expect(section.getByLabel("error: 0", { exact: true })).toBeVisible();
      await expect(section.getByLabel("valid: 1", { exact: true })).toBeVisible();
      await expect(section.getByRole("cell", { name: "2026-12-04", exact: true })).toBeVisible();
      await expect(section.getByRole("cell", { name: "ABC Supplies", exact: true })).toBeVisible();
      await page.reload();
      await expect(section.getByLabel("valid: 1", { exact: true })).toBeVisible();
      await section.getByRole("button", { name: "Edit mapping", exact: true }).click();
      await expect(format).toHaveValue("dd-MM-yyyy");
      await expect(section.getByRole("button", { name: "Post and Close", exact: true })).toBeDisabled();
      await expect(format).toBeEnabled();
      await format.focus();
      if (width === 1440)
        expect(
          (await new AxeBuilder({ page }).include('section[aria-labelledby="bank-statement-import-heading"]').analyze())
            .violations,
        ).toEqual([]);
      expect(await section.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
      await page.screenshot({
        path: testInfo.outputPath(`statement-date-correction-${theme}-${width}.png`),
        fullPage: true,
      });
      expect(writes).toHaveLength(1);
      expect(errors).toEqual([]);
    });
  }
}
