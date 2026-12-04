import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { createMinimalXlsx } from "../unit/bank-statement-xlsx-fixture";

const headers = [
  "Date",
  "Payment",
  "Receipt",
  "Transaction Type",
  "Account",
  "Payment Mode",
  "Ref No.",
  "Detail",
  "Running Balance",
];

for (const theme of ["light", "dark"] as const)
  for (const width of [1440, 768, 390]) {
    test(`Statement upload reference and attachment: ${theme}, ${width}px`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript((value) => localStorage.setItem("nexora-theme-preference-v1", value), theme);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const uploads: string[] = [];
      const formats: string[] = [];
      await page.route("**/api/v1/**", (route) => {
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
                  id: "bank",
                  reference: "BA-001",
                  account_name: "Operating bank",
                  bank_name: "Demo Bank",
                  account_number_masked: "****1001",
                  currency: "PKR",
                },
              ],
              mapping_profiles: [],
              date_formats: ["dd/MM/yyyy", "yyyy-MM-dd"],
              max_file_bytes: 26214400,
              max_rows: 1000,
            },
          });
        if (path.includes("/statement_import_templates/")) {
          const format = path.split("/").at(-1)!;
          formats.push(format);
          return route.fulfill({
            contentType:
              format === "csv" ? "text/csv" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            body: format === "csv" ? headers.join(",") + "\r\n" : createMinimalXlsx({ rows: [headers] }),
          });
        }
        if (path.endsWith("/statement_imports") && request.method() === "POST") {
          expect(request.headers()["x-csrf-token"]).toBe("c".repeat(43));
          expect(request.headers()["idempotency-key"]).toBeTruthy();
          uploads.push(request.postData() ?? "");
          return route.fulfill({
            status: 400,
            json: {
              type: "about:blank",
              title: "Statement file rejected",
              status: 400,
              code: "STATEMENT_FILE_INVALID",
              detail: "Synthetic file rejection for attachment retry verification.",
            },
          });
        }
        if (request.method() !== "GET") throw new Error(`Unexpected write ${path}`);
        return route.fulfill({ json: { items: [], next_cursor: null } });
      });
      await page.goto("/#/banking/import-statement/new");
      const section = page.locator('section[aria-labelledby="bank-statement-import-heading"]');
      await expect(section.getByRole("combobox", { name: "Bank", exact: true })).toHaveValue("bank");
      for (const [label, format] of [
        ["Download Excel template", "xlsx"],
        ["Download CSV template", "csv"],
      ]) {
        const download = page.waitForEvent("download");
        await section.getByRole("button", { name: label, exact: true }).click();
        expect((await download).suggestedFilename()).toBe(`bank-statement-template.${format}`);
      }
      expect(formats).toEqual(["xlsx", "csv"]);
      await section.getByLabel("Statement file").setInputFiles({
        name: "bank_feed.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        buffer: createMinimalXlsx({
          rows: [
            headers,
            ["04/12/2026", "1250", "", "Payment", "Demo supplier", "Bank transfer", "DEMO-PAY-001", "Payment", ""],
          ],
        }),
      });
      const upload = section.getByRole("button", { name: "Upload", exact: true });
      const reference = section.getByRole("textbox", { name: "Statement reference" });
      await upload.click();
      await expect(reference).toBeFocused();
      await expect(reference).toHaveAttribute("aria-invalid", "true");
      await expect(section.getByRole("alert")).toContainText("Your selected file has been kept");
      expect(uploads).toHaveLength(0);
      expect(
        await reference.evaluate((element) =>
          Boolean(
            element.compareDocumentPosition(document.querySelector('input[type="file"]')!) &
            Node.DOCUMENT_POSITION_FOLLOWING,
          ),
        ),
      ).toBe(true);
      await reference.fill("DEC-2026");
      await upload.click();
      await expect(section.getByRole("alert")).toContainText("Synthetic file rejection");
      expect(uploads).toHaveLength(1);
      expect(uploads[0]).toContain('filename="bank_feed.xlsx"');
      expect(uploads[0]).toContain("DEC-2026");
      expect(
        await section.getByLabel("Statement file").evaluate((element: HTMLInputElement) => element.files?.[0]?.name),
      ).toBe("bank_feed.xlsx");
      if (width === 1440 && theme === "light")
        expect(
          (await new AxeBuilder({ page }).include('section[aria-labelledby="bank-statement-import-heading"]').analyze())
            .violations,
        ).toEqual([]);
      expect(await section.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`statement-upload-${theme}-${width}.png`), fullPage: true });
      expect(errors).toEqual([]);
    });
  }
