import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { salesDocumentSchema } from "../../packages/contracts/src/sales/index";

for (const theme of ["light", "dark"] as const)
  for (const width of [1440, 768, 390]) {
    test(`deletes only owned Sales drafts: ${theme}, ${width}px`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript((value) => localStorage.setItem("nexora-theme-preference-v1", value), theme);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      let items = ["own", "other", "approved"].map((kind) =>
        salesDocumentSchema.parse({
          id: kind,
          code: `QTN-${kind}`,
          company_id: "company",
          kind: "quotation",
          customer_id: "customer",
          document_date: "2026-12-04",
          currency: "USD",
          project_id: "project",
          location_id: "location",
          version: 2,
          state: kind === "approved" ? "approved" : "draft",
          maker_id: kind === "other" ? "other" : "maker",
          net_amount: "100",
          tax_amount: "0",
          total_amount: "100",
          decimal_places: 2,
          base_currency: "USD",
          exchange_rate_id: null,
          exchange_rate: "1",
          exchange_rate_date: null,
          readiness: [],
          created_at: "2026-12-04T00:00:00Z",
          updated_at: "2026-12-04T00:00:00Z",
          recurring_customers: [],
          customer_code: "CUS-001",
          customer_name: "Test customer",
          project_name: "Project",
          location_name: "City",
          warehouse_name: null,
          source_code: null,
          source_kind: null,
          maker_name: "Maker",
          approver_name: null,
          posting_state: "unprepared",
          stock_operation_id: null,
          financial_operation_id: null,
          subledger_item_id: null,
          outstanding: null,
          lines: [
            {
              id: "line",
              product_id: null,
              description: "Service",
              quantity: "1",
              unit_price: "100",
              product_code: null,
              product_name: null,
              product_version: null,
              product_type: "service",
              track_inventory: false,
              invoice_policy: "ordered",
              unit: "Each",
              unit_snapshot: null,
              base_quantity: "1",
              fulfillment_source_id: null,
              fulfillment_source_line_id: null,
              net_amount: "100",
              tax_amount: "0",
              total_amount: "100",
              tax_snapshot: null,
              allocated_discount_amount: "0",
            },
          ],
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
                permissions: ["sales.document.read", "sales.document.create"],
              },
            },
          });
        if (path === "/api/v1/sales/overview") return route.fulfill({ json: { notices: [], navigation_counts: {} } });
        if (path === "/api/v1/sales/documents" && request.method() === "GET")
          return route.fulfill({ json: { items, total: items.length } });
        if (path === "/api/v1/sales/documents/own/actions" && request.method() === "POST") {
          expect(request.postDataJSON()).toMatchObject({
            company_id: "company",
            expected_version: 2,
            action: "delete",
          });
          expect(request.headers()["if-match"]).toBe('"2"');
          expect(request.headers()["x-csrf-token"]).toBe("c".repeat(43));
          attempts.push(request.headers()["idempotency-key"]!);
          if (rejectDelete)
            return route.fulfill({
              status: 409,
              json: {
                type: "about:blank",
                title: "Draft in use",
                status: 409,
                detail: "Delete the dependent draft first.",
                code: "DRAFT_IN_USE",
              },
            });
          items = items.filter((item) => item.id !== "own");
          return route.fulfill({ json: { deleted: true } });
        }
        if (request.method() !== "GET") throw new Error(`Unexpected write ${path}`);
        return route.fulfill({ json: { items: [], next_cursor: null } });
      });
      await page.goto("/#/sales/quotations");
      const remove = page.getByRole("button", { name: "Delete draft QTN-own", exact: true });
      await expect(remove).toBeVisible();
      await expect(page.getByRole("button", { name: /^Delete draft QTN-/ })).toHaveCount(1);
      await remove.click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      expect(attempts).toHaveLength(0);
      await remove.click();
      await dialog.getByRole("button", { name: "Delete draft", exact: true }).click();
      await expect(dialog.getByRole("alert")).toContainText("dependent draft");
      rejectDelete = false;
      if (theme === "light" && width === 1440)
        expect((await new AxeBuilder({ page }).include('[role="dialog"]').analyze()).violations).toEqual([]);
      await dialog.getByRole("button", { name: "Delete draft", exact: true }).click();
      await expect(remove).toHaveCount(0);
      await expect(page.getByRole("button", { name: "QTN-approved", exact: true })).toBeVisible();
      expect(attempts).toHaveLength(2);
      expect(attempts[0]).toBeTruthy();
      expect(attempts[1]).toBe(attempts[0]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
      expect(errors).toEqual([]);
      await page.screenshot({ path: testInfo.outputPath(`sales-draft-delete-${theme}-${width}.png`), fullPage: true });
    });
  }
