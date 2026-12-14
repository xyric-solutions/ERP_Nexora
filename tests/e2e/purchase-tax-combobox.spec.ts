import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { purchaseDocumentSchema, purchaseFlowDocumentSchema } from "../../packages/contracts/src/procurement";
import { taxDefinitionSchema } from "../../packages/contracts/src/finance/taxes";

for (const theme of ["light", "dark"] as const)
  for (const width of [1440, 768, 390])
    test(`Purchase line tax stays in one aligned box: ${theme}, ${width}px`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 960 });
      await page.addInitScript((value) => localStorage.setItem("nexora-theme-preference-v1", value), theme);
      const errors: string[] = [],
        writes: string[] = [],
        searches: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const order = purchaseDocumentSchema.parse({
        id: "order-one",
        company_id: "company-one",
        kind: "order",
        code: "PO-001",
        state: "draft",
        version: 1,
        supplier_id: "supplier-one",
        supplier_name: "Test supplier",
        source_id: "rfq-one",
        source_code: "RFQ-001",
        document_date: "2026-12-07",
        currency: "USD",
        total_amount: "30.00",
        created_by: "maker",
        updated_by: "maker",
        created_at: "2026-12-07T00:00:00Z",
        updated_at: "2026-12-07T00:00:00Z",
        lines: [1, 2].map((index) => ({
          id: `line-${index}`,
          description: `Rice ${index}`,
          product_name: `Rice ${index}`,
          item_code: `PRD-00${index}`,
          quantity: String(index),
          uom: "Kg",
          unit_price: "10.00",
          tax_percent: "0",
        })),
      });
      const source = purchaseDocumentSchema.parse({
        ...order,
        id: "rfq-one",
        code: "RFQ-001",
        kind: "rfq",
        state: "approved",
        source_id: null,
        source_code: null,
      });
      const tax = taxDefinitionSchema.parse({
        id: "gst",
        company_id: "company-one",
        code: "GST-18",
        version: 1,
        revision: 1,
        name: "General sales tax",
        tax_type: "GST",
        rate: "18",
        print_label: "GST",
        description: "Input tax",
        module: "purchases",
        treatment: "recoverable",
        trigger: "recognition",
        account_id: "tax-account",
        account_code: "1200",
        account_name: "Recoverable tax",
        effective_date: "2026-01-01",
        status: "active",
      });
      await page.route("**/api/v1/**", (route) => {
        const request = route.request(),
          url = new URL(request.url()),
          path = url.pathname;
        if (request.method() !== "GET") {
          writes.push(path);
          return route.abort();
        }
        if (path === "/api/v1/auth/session")
          return route.fulfill({
            json: {
              status: "authenticated",
              tenant_id: "tax-test",
              active_company: { id: "company-one", code: "ONE", name: "Tax test company" },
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
                  "finance.tax.read",
                ],
              },
            },
          });
        if (["/api/v1/auth/companies", "/api/v1/procurement/companies"].includes(path))
          return route.fulfill({ json: { items: [{ id: "company-one", code: "ONE", name: "Tax test company" }] } });
        if (path === "/api/v1/procurement/options")
          return route.fulfill({
            json: { currencies: [{ code: "USD", name: "US Dollar" }], execution_mode: "instruction_only" },
          });
        if (path === "/api/v1/procurement/documents/order-one") return route.fulfill({ json: order });
        if (path === "/api/v1/procurement/documents/rfq-one") return route.fulfill({ json: source });
        if (path.endsWith("/flow"))
          return route.fulfill({
            json: {
              root_id: order.id,
              root_code: order.code,
              items: [purchaseFlowDocumentSchema.strip().parse(order)],
              stages: [],
              next_cursor: null,
            },
          });
        if (path === "/api/v1/procurement/documents")
          return route.fulfill({ json: { items: [source], next_cursor: null } });
        if (path === "/api/v1/finance/taxes") {
          searches.push(url.searchParams.get("search") ?? "");
          return route.fulfill({
            json: { items: url.searchParams.get("module") === "purchases" ? [tax] : [], total: 1 },
          });
        }
        return route.fulfill({ status: 404, json: { detail: "No fixture" } });
      });
      await page.goto("/#/purchases/add-purchase-order/order-one");
      const taxBox = page.getByRole("combobox", { name: "Line 1 tax", exact: true });
      await expect(taxBox).toBeVisible();
      const cell = taxBox.locator("xpath=ancestor::td");
      await expect(cell.locator('input:not([aria-hidden="true"]):visible')).toHaveCount(1);
      await expect(cell.locator("select")).toHaveCount(0);
      await expect(page.getByLabel("Search purchase tax definitions", { exact: true })).toHaveCount(0);
      const table = page.getByRole("region", { name: "Products and services table", exact: true });
      const geometry = await table
        .locator("tbody tr")
        .first()
        .evaluate((row) => {
          const boxes = [
            ...row.querySelectorAll<HTMLInputElement>('input:not([aria-hidden="true"]):not([type="hidden"])'),
          ]
            .filter((input) => input.getBoundingClientRect().width > 10)
            .map((input) => ({
              input: input.getBoundingClientRect(),
              cell: input.closest("td")!.getBoundingClientRect(),
            }));
          return {
            contained: boxes.every(({ input, cell }) => input.left >= cell.left - 1 && input.right <= cell.right + 1),
            aligned: boxes.every(({ input }) => Math.abs(input.top - boxes[0].input.top) < 2),
          };
        });
      expect(geometry).toEqual({ contained: true, aligned: true });
      await taxBox.fill("GST");
      await expect(page.getByRole("option", { name: /GST-18/ })).toBeVisible();
      expect(await page.getByLabel("Line 1 amount", { exact: true }).textContent()).toContain("10.00");
      await page.getByRole("option", { name: /GST-18/ }).click();
      await expect(taxBox).toHaveValue(/18%/);
      await expect(page.getByLabel("Line 1 amount", { exact: true })).toHaveText("USD 11.80");
      await taxBox.fill("12.5");
      await page.getByRole("option", { name: "Apply 12.5% manual tax", exact: true }).click();
      await expect(taxBox).toHaveValue("Manual tax · 12.5%");
      await expect(page.getByLabel("Line 1 amount", { exact: true })).toHaveText("USD 11.25");
      const second = page.getByRole("combobox", { name: "Line 2 tax", exact: true });
      await second.fill("No tax");
      await page.getByRole("option", { name: "No tax · 0%", exact: true }).click();
      await expect(second).toHaveValue("No tax · 0%");
      await expect(taxBox).toHaveValue("Manual tax · 12.5%");
      await taxBox.fill("101");
      await expect(page.getByRole("option", { name: /Apply 101/ })).toHaveCount(0);
      await taxBox.press("Escape");
      await expect(taxBox).toHaveValue("Manual tax · 12.5%");
      await taxBox.fill("No tax");
      await page.getByRole("option", { name: "No tax · 0%", exact: true }).click();
      await expect(page.getByLabel("Line 1 amount", { exact: true })).toHaveText("USD 10.00");
      expect((await new AxeBuilder({ page }).include('[aria-label="Purchase lines"]').analyze()).violations).toEqual(
        [],
      );
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      expect(errors).toEqual([]);
      expect(writes).toEqual([]);
      expect(searches.length).toBeGreaterThan(0);
      await page.screenshot({ path: testInfo.outputPath(`purchase-tax-${theme}-${width}.png`), fullPage: true });
    });
