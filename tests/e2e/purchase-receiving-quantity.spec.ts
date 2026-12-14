import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { purchaseDocumentSchema, purchaseFlowDocumentSchema } from "../../packages/contracts/src/procurement";

for (const theme of ["light", "dark"] as const)
  for (const width of [1440, 768, 390])
    test(`Receive Products shows Unit then Quantity only: ${theme}, ${width}px`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 960 });
      await page.addInitScript((value) => localStorage.setItem("nexora-theme-preference-v1", value), theme);
      const errors: string[] = [],
        writes: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const order = purchaseDocumentSchema.parse({
        id: "order-one",
        company_id: "company-one",
        kind: "order",
        code: "PO-001",
        state: "approved",
        version: 1,
        supplier_id: "supplier-one",
        supplier_name: "Test supplier",
        source_id: null,
        source_code: null,
        document_date: "2026-12-07",
        currency: "USD",
        total_amount: "30.00",
        created_by: "maker",
        updated_by: "maker",
        created_at: "2026-12-07T00:00:00Z",
        updated_at: "2026-12-07T00:00:00Z",
        source_consumption: { receipt: { lines: [], charges: [] }, bill: { lines: [], charges: [] } },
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
      const receipt = purchaseDocumentSchema.parse({
        ...order,
        id: "receipt-one",
        code: "GRN-001",
        kind: "receipt",
        state: "draft",
        source_id: order.id,
        source_code: order.code,
        lines: order.lines.map((line) => ({ ...line, id: `receipt-${line.id}`, source_line_id: line.id })),
      });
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
              tenant_id: "receiving-test",
              active_company: { id: "company-one", code: "ONE", name: "Receipt test company" },
              csrf_token: "c".repeat(43),
              idle_expires_at: "2099-01-01T00:00:00Z",
              absolute_expires_at: "2099-01-01T00:00:00Z",
              user: {
                id: "maker",
                email: "maker@example.invalid",
                display_name: "Receipt Maker",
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
          return route.fulfill({ json: { items: [{ id: "company-one", code: "ONE", name: "Receipt test company" }] } });
        if (path === "/api/v1/procurement/options")
          return route.fulfill({
            json: { currencies: [{ code: "USD", name: "US Dollar" }], execution_mode: "instruction_only" },
          });
        if (path === "/api/v1/procurement/documents/order-one") return route.fulfill({ json: order });
        if (path === "/api/v1/procurement/documents/receipt-one") return route.fulfill({ json: receipt });
        if (path.endsWith("/flow"))
          return route.fulfill({
            json: {
              root_id: order.id,
              root_code: order.code,
              items: [purchaseFlowDocumentSchema.strip().parse(receipt)],
              stages: [],
              next_cursor: null,
            },
          });
        if (path === "/api/v1/procurement/documents")
          return route.fulfill({ json: { items: [order], next_cursor: null } });
        if (path === "/api/v1/finance/taxes") return route.fulfill({ json: { items: [], total: 0 } });
        return route.fulfill({ status: 404, json: { detail: "No fixture" } });
      });
      await page.goto("/#/purchases/add-goods-receipt/receipt-one");
      const table = page.getByRole("region", { name: "Products and services table", exact: true });
      await expect(page.getByLabel("Line 1 quantity", { exact: true })).toBeVisible();
      await expect(table.locator("thead th:not(.hidden)")).toHaveText([
        "Product code · name",
        "Description",
        "Unit *",
        "Quantity *",
        "Actions",
      ]);
      for (const label of [
        "description",
        "unit price",
        "tax",
        "tax percent",
        "discount",
        "nominal account",
        "asset category",
        "amount",
      ])
        await expect(table.getByLabel(`Line 1 ${label}`, { exact: true })).toHaveCount(0);
      await expect(page.getByText("Discounts and additional charges", { exact: true })).toHaveCount(0);
      await expect(page.getByText("Budget period & dimensions", { exact: true })).toHaveCount(0);
      await expect(page.getByRole("region", { name: "Total Purchase Amount", exact: true })).toHaveCount(0);
      const unit = page.getByLabel("Line 1 unit", { exact: true }),
        qty = page.getByLabel("Line 1 quantity", { exact: true });
      await expect(unit).toHaveValue("Kg");
      await expect(unit).toBeDisabled();
      expect(await unit.evaluate((element) => element.closest("td")!.cellIndex)).toBeLessThan(
        await qty.evaluate((element) => element.closest("td")!.cellIndex),
      );
      await expect(table.locator("tbody tr").first().locator("input:enabled:visible")).toHaveCount(1);
      await qty.fill("0.5");
      await expect(qty).toHaveValue("0.5");
      await expect(page.getByLabel("Line 2 quantity", { exact: true })).toHaveValue("2");
      await page.getByRole("button", { name: "Delete line 2", exact: true }).click();
      await expect(page.getByLabel("Line 2 quantity", { exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Delete line 1", exact: true })).toBeDisabled();
      expect((await new AxeBuilder({ page }).include('[aria-label="Purchase lines"]').analyze()).violations).toEqual(
        [],
      );
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      expect(errors).toEqual([]);
      expect(writes).toEqual([]);
      await page.screenshot({ path: testInfo.outputPath(`receiving-${theme}-${width}.png`), fullPage: true });
    });
