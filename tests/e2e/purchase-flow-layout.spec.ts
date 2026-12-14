import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import {
  purchaseDocumentSchema,
  purchaseFlowSchema,
  supplierSchema,
  savePurchaseRequestSchema,
} from "../../packages/contracts/src/procurement/index.js";

const company = "flow-company";
const line = {
  item_code: "PRD-001",
  product_id: "product-one",
  product_name: "Control valve",
  description: "Supply control valves",
  quantity: "10",
  uom: "Each",
  unit_price: "10.00",
  tax_percent: "0",
};
const base = {
  company_id: company,
  document_date: "2026-11-10",
  currency: "USD",
  version: 3,
  created_by: "flow-maker",
  updated_by: "flow-checker",
  created_at: "2026-11-10T00:00:00Z",
  updated_at: "2026-11-10T00:00:00Z",
  supplier_name: "Synthetic supplier",
  source_code: null,
  total_amount: "100.00",
  approver_id: "flow-checker",
  approver_name: "Purchase Checker",
};
const records = [
  purchaseDocumentSchema.parse({
    ...base,
    id: "prq-one",
    code: "PRQ-001",
    kind: "request",
    state: "approved",
    lines: [{ ...line, id: "prq-line" }],
  }),
  purchaseDocumentSchema.parse({
    ...base,
    id: "rfq-one",
    code: "RFQ-001",
    kind: "rfq",
    state: "approved",
    source_id: "prq-one",
    source_code: "PRQ-001",
    invited_supplier_ids: ["supplier-one"],
    lines: [{ ...line, id: "rfq-line", source_line_id: "prq-line" }],
  }),
  purchaseDocumentSchema.parse({
    ...base,
    id: "po-one",
    code: "PO-001",
    kind: "order",
    state: "approved",
    source_id: "rfq-one",
    source_code: "RFQ-001",
    supplier_id: "supplier-one",
    lines: [{ ...line, id: "po-line", source_line_id: "rfq-line" }],
  }),
  purchaseDocumentSchema.parse({
    ...base,
    id: "grn-one",
    code: "GRN-001",
    kind: "receipt",
    state: "approved",
    source_id: "po-one",
    source_code: "PO-001",
    supplier_id: "supplier-one",
    total_amount: "40.00",
    lines: [{ ...line, id: "grn-line", source_line_id: "po-line", quantity: "4" }],
  }),
  purchaseDocumentSchema.parse({
    ...base,
    id: "grn-two",
    code: "GRN-002",
    kind: "receipt",
    state: "draft",
    source_id: "po-one",
    source_code: "PO-001",
    supplier_id: "supplier-one",
    total_amount: "60.00",
    lines: [{ ...line, id: "grn-two-line", source_line_id: "po-line", quantity: "6" }],
  }),
  purchaseDocumentSchema.parse({
    ...base,
    id: "bill-one",
    code: "BILL-001",
    kind: "bill",
    state: "submitted",
    source_id: "po-one",
    source_code: "PO-001",
    reference: "SYNTHETIC-INVOICE",
    supplier_id: "supplier-one",
    total_amount: "40.00",
    lines: [{ ...line, id: "bill-line", source_line_id: "po-line", quantity: "4" }],
  }),
];
const flow = purchaseFlowSchema.parse({
  root_id: "prq-one",
  root_code: "PRQ-001",
  items: records.map(
    ({ id, code, kind, state, source_id, source_code, document_date, supplier_name, total_amount, currency }) => ({
      id,
      code,
      kind,
      state,
      source_id,
      source_code,
      document_date,
      supplier_name,
      total_amount,
      currency,
    }),
  ),
  stages: ["request", "rfq", "order", "receipt", "bill"].map((kind) => {
    const items = records.filter((record) => record.kind === kind);
    return {
      kind,
      total: items.length,
      draft: items.filter((record) => record.state === "draft").length,
      submitted: items.filter((record) => record.state === "submitted").length,
      approved: items.filter((record) => record.state === "approved").length,
      rejected: 0,
      cancelled: 0,
    };
  }),
  next_cursor: null,
});
const supplier = supplierSchema.parse({
  company_id: company,
  id: "supplier-one",
  code: "SUP-001",
  name: "Synthetic supplier",
  version: 1,
  risk_status: "normal",
});

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "wait" });
});

for (const kind of ["rfq", "order"] as const)
  for (const theme of ["light", "dark"] as const)
    for (const width of [1440, 768, 390]) {
      test(`${kind === "rfq" ? "RFQ quantity-only lines" : "PO calculated line columns"}: ${theme}, ${width}px`, async ({
        page,
      }, testInfo) => {
        await page.setViewportSize({ width, height: 1000 });
        await page.addInitScript((value) => localStorage.setItem("nexora-theme-preference-v1", value), theme);
        let draft = purchaseDocumentSchema.parse({
          ...records[kind === "rfq" ? 1 : 2],
          id: `${kind}-draft`,
          code: kind === "rfq" ? "RFQ-002" : "PO-002",
          state: "draft",
          lines: [
            {
              ...line,
              id: `${kind}-line-one`,
              source_line_id: kind === "rfq" ? "prq-line" : "rfq-line",
              nominal_account_id: "product-account",
              discount_amount: "1.00",
              ...(kind === "rfq"
                ? {
                    uom: "Kg",
                    budget_period_id: "saved-period",
                    dimensions: { department: "saved-department" },
                    unit_snapshot: {
                      unit_id: "kg",
                      unit_name: "Kg",
                      base_unit_id: "kg",
                      base_unit_name: "Kg",
                      entered_quantity: "10",
                      base_quantity: "10",
                      numerator: "1",
                      denominator: "1",
                      unit_precision: 2,
                      base_precision: 2,
                    },
                  }
                : {}),
            },
            { ...line, id: `${kind}-line-two`, source_line_id: kind === "rfq" ? "prq-line" : "rfq-line" },
          ],
        });
        const saved: ReturnType<typeof savePurchaseRequestSchema.parse>[] = [];
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        await page.route("**/api/v1/**", (route) => {
          const request = route.request(),
            url = new URL(request.url()),
            path = url.pathname;
          if (path === "/api/v1/auth/session")
            return route.fulfill({
              json: {
                status: "authenticated",
                tenant_id: "flow-tenant",
                active_company: { id: company, code: "FLOW", name: "Synthetic Purchase company" },
                csrf_token: "c".repeat(43),
                idle_expires_at: "2099-01-01T00:00:00Z",
                absolute_expires_at: "2099-01-01T00:00:00Z",
                user: {
                  id: "flow-maker",
                  email: "maker@example.invalid",
                  display_name: "Purchase Maker",
                  roles: ["purchase_maker"],
                  permissions: [
                    "procurement.document.read",
                    "procurement.document.create",
                    "procurement.document.action",
                    "procurement.document.submit",
                    "procurement.vendor.read",
                  ],
                },
              },
            });
          if (path.endsWith("/companies"))
            return route.fulfill({
              json: { items: [{ id: company, code: "FLOW", name: "Synthetic Purchase company" }] },
            });
          if (path === "/api/v1/procurement/options")
            return route.fulfill({
              json: {
                currencies: [{ code: "USD", name: "US Dollar" }],
                execution_mode: "instruction_only",
                budget_dimensions: { departments: [], projects: [], cost_centres: [], branches: [], periods: [] },
                nominals: [
                  { id: "product-account", code: "5001", name: "Product expense", type: "expense", fixed_asset: false },
                ],
              },
            });
          if (path === `/api/v1/procurement/documents/${draft.id}` && request.method() === "PATCH") {
            const input = savePurchaseRequestSchema.parse(request.postDataJSON());
            saved.push(input);
            const { expected_version, ...fields } = input;
            expect(expected_version).toBe(draft.version);
            draft = purchaseDocumentSchema.parse({ ...draft, ...fields, version: draft.version + 1 });
            return route.fulfill({ json: { record: draft, audit_event_id: "fixture-rfq-save" } });
          }
          if (request.method() !== "GET") return route.abort();
          if (path === "/api/v1/procurement/suppliers")
            return route.fulfill({ json: { items: [supplier], next_cursor: null } });
          if (path.endsWith("/flow")) return route.fulfill({ json: flow });
          if (path === `/api/v1/procurement/documents/${draft.id}`) return route.fulfill({ json: draft });
          const source = records.find((record) => path === `/api/v1/procurement/documents/${record.id}`);
          if (source) return route.fulfill({ json: source });
          if (path === "/api/v1/procurement/documents")
            return route.fulfill({
              json: {
                items: records.filter(
                  (record) => record.kind === url.searchParams.get("kind") && record.state === "approved",
                ),
                next_cursor: null,
              },
            });
          return route.fulfill({ json: { items: [], next_cursor: null } });
        });
        await page.goto(`/#/purchases/${kind === "rfq" ? "add-rfq" : "add-purchase-order"}/${kind}-draft`);
        const form = page.getByRole("form", {
          name: `${kind === "rfq" ? "Request for Quotation" : "Purchase Order"} form`,
          exact: true,
        });
        const table = form.getByRole("region", { name: "Products and services table", exact: true });
        await expect(form.getByLabel("Line 1 quantity", { exact: true })).toHaveValue("10");
        expect(await table.locator("th:visible").allTextContents()).toEqual([
          "Product code · name",
          "Description *",
          "Unit *",
          "Quantity *",
          ...(kind === "order" ? ["Unit price", "Discount", "Tax %", "Amount"] : []),
          "Actions",
        ]);
        expect(await table.locator("tbody tr").first().locator("td:visible").count()).toBe(kind === "order" ? 9 : 5);
        for (const label of [
          "nominal account",
          ...(kind === "rfq" ? ["unit price", "discount", "tax percent", "tax definition"] : []),
        ])
          await expect(form.getByLabel(`Line 1 ${label}`, { exact: true })).toHaveCount(0);
        if (kind === "order") {
          await expect(form.getByLabel("Line 1 amount", { exact: true })).toHaveText("USD 99.00");
          expect(
            await form
              .getByLabel("Line 1 discount", { exact: true })
              .evaluate((element) => element.closest("td")?.cellIndex),
          ).not.toBe(
            await form
              .getByLabel("Line 1 unit price", { exact: true })
              .evaluate((element) => element.closest("td")?.cellIndex),
          );
        }
        const unit = await form.getByLabel("Line 1 unit", { exact: true }).boundingBox();
        const quantity = await form.getByLabel("Line 1 quantity", { exact: true }).boundingBox();
        expect(unit!.x + unit!.width).toBeLessThanOrEqual(quantity!.x);
        if (kind === "rfq") {
          await expect(form.getByText("Budget period & dimensions", { exact: true })).toHaveCount(0);
          await expect(form.getByLabel("Line 1 unit", { exact: true }).locator("..").locator("p")).toHaveCount(0);
          const description = await form.getByLabel("Line 1 description", { exact: true }).boundingBox();
          expect(Math.abs(description!.y - unit!.y)).toBeLessThanOrEqual(1);
          expect(Math.abs(unit!.y - quantity!.y)).toBeLessThanOrEqual(1);
          expect(Math.abs(unit!.height - quantity!.height)).toBeLessThanOrEqual(1);
          if (width >= 1024) {
            const headers = await Promise.all(
              ["Document date *", "Currency", "External reference", "Due / expected date"].map((label) =>
                form.getByLabel(label, { exact: true }).boundingBox(),
              ),
            );
            for (const box of headers) expect(Math.abs(box!.y - headers[0]!.y)).toBeLessThanOrEqual(1);
          }
        }
        const remove = form.getByRole("button", { name: "Delete line 2", exact: true });
        await expect(remove.locator("svg")).toHaveCount(1);
        await expect(remove).toHaveText("");
        if (width === 390) {
          await table.focus();
          await page.keyboard.press("ArrowRight");
          await expect.poll(() => table.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
        if (kind === "order" && width === 1440 && theme === "light")
          expect(
            (await new AxeBuilder({ page }).include('form[aria-label="Purchase Order form"]').analyze()).violations,
          ).toEqual([]);
        await form.screenshot({ path: testInfo.outputPath(`${kind}-${theme}-${width}.png`) });
        await remove.click();
        await expect(form.getByRole("button", { name: "Delete line 1", exact: true })).toBeDisabled();
        await form.getByLabel("Line 1 quantity", { exact: true }).fill("12");
        if (kind === "order") {
          await form.getByLabel("Line 1 unit price", { exact: true }).fill("12.50");
          await form.getByLabel("Line 1 discount", { exact: true }).fill("2.50");
          await form.getByLabel("Line 1 tax percent", { exact: true }).fill("10");
          await expect(form.getByLabel("Line 1 amount", { exact: true })).toHaveText("USD 162.25");
          await form.getByLabel("Line 1 unit price", { exact: true }).fill("");
          await expect(form.getByLabel("Line 1 amount", { exact: true })).toHaveText("—");
          await form.getByLabel("Line 1 unit price", { exact: true }).fill("12.50");
          await form.getByLabel("Line 1 amount", { exact: true }).scrollIntoViewIfNeeded();
          await expect(form.getByLabel("Line 1 amount", { exact: true })).toHaveText("USD 162.25");
          await form.screenshot({ path: testInfo.outputPath(`order-calculated-${theme}-${width}.png`) });
        }
        await form.getByRole("button", { name: "Save Draft", exact: true }).click();
        await expect.poll(() => saved.length).toBe(1);
        expect(saved[0]!.lines).toEqual([
          expect.objectContaining({
            id: `${kind}-line-one`,
            source_line_id: kind === "rfq" ? "prq-line" : "rfq-line",
            product_id: "product-one",
            quantity: "12",
            nominal_account_id: "product-account",
            unit_price: kind === "rfq" ? "10.00" : "12.50",
            discount_amount: kind === "rfq" ? "1.00" : "2.50",
            tax_percent: kind === "rfq" ? "0" : "10",
          }),
        ]);
        expect(errors).toEqual([]);
      });
    }

for (const theme of ["light", "dark"] as const)
  for (const width of [1440, 768, 390]) {
    test(`Purchase stage context and linked partial receipts: ${theme}, ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript((value) => localStorage.setItem("nexora-theme-preference-v1", value), theme);
      const writes: string[] = [],
        errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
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
              tenant_id: "flow-tenant",
              active_company: { id: company, code: "FLOW", name: "Synthetic Purchase company" },
              csrf_token: "c".repeat(43),
              idle_expires_at: "2099-01-01T00:00:00Z",
              absolute_expires_at: "2099-01-01T00:00:00Z",
              user: {
                id: "flow-checker",
                email: "checker@example.invalid",
                display_name: "Purchase Checker",
                roles: ["purchase_checker"],
                permissions: [
                  "procurement.document.read",
                  "procurement.document.create",
                  "procurement.document.action",
                  "procurement.document.submit",
                  "procurement.document.approve",
                  "procurement.vendor.read",
                ],
              },
            },
          });
        if (path === "/api/v1/procurement/companies")
          return route.fulfill({
            json: { items: [{ id: company, code: "FLOW", name: "Synthetic Purchase company" }] },
          });
        if (path === "/api/v1/procurement/options")
          return route.fulfill({
            json: {
              currencies: [{ code: "USD", name: "US Dollar" }],
              can_self_approve: false,
              execution_mode: "instruction_only",
              nominals: [
                { id: "product-account", code: "5001", name: "Product expense", type: "expense", fixed_asset: false },
              ],
            },
          });
        if (path === "/api/v1/procurement/suppliers")
          return route.fulfill({ json: { items: [supplier], next_cursor: null } });
        if (path.endsWith("/flow")) return route.fulfill({ json: flow });
        if (path === "/api/v1/procurement/documents")
          return route.fulfill({
            json: {
              items: records.filter(
                (record) =>
                  (!url.searchParams.get("kind") || record.kind === url.searchParams.get("kind")) &&
                  (!url.searchParams.get("state") || record.state === url.searchParams.get("state")),
              ),
              next_cursor: null,
            },
          });
        const record = records.find((item) => path === `/api/v1/procurement/documents/${item.id}`);
        if (record) return route.fulfill({ json: record });
        return route.fulfill({ status: 404, json: { detail: "No fixture for this endpoint" } });
      });
      await page.goto("/#/purchases/add-purchase-bill/bill-one");
      const billForm = page.getByRole("form", { name: "Bills form", exact: true });
      const billLines = billForm.getByRole("region", { name: "Products and services table", exact: true });
      await expect(billForm.getByLabel("Line 1 amount", { exact: true })).toHaveText("USD 40.00");
      expect(await billLines.locator("th:visible").allTextContents()).toEqual([
        "Product code · name",
        "Description *",
        "Unit *",
        "Quantity *",
        "Unit price",
        "Discount",
        "Tax %",
        "Amount",
        "Actions",
      ]);
      expect(await billLines.locator("tbody tr").first().locator("td:visible").count()).toBe(9);
      await expect(billForm.getByLabel("Line 1 nominal account", { exact: true })).toHaveCount(0);
      await expect(billForm).not.toContainText("Default purchase accounting");
      const unitBox = await billForm.getByLabel("Line 1 unit", { exact: true }).boundingBox();
      const quantityBox = await billForm.getByLabel("Line 1 quantity", { exact: true }).boundingBox();
      expect(unitBox!.x + unitBox!.width).toBeLessThanOrEqual(quantityBox!.x);
      const priceCell = await billForm
        .getByLabel("Line 1 unit price", { exact: true })
        .evaluate((element) => element.closest("td")?.cellIndex);
      const discountCell = await billForm
        .getByLabel("Line 1 discount", { exact: true })
        .evaluate((element) => element.closest("td")?.cellIndex);
      expect(discountCell).toBe(priceCell! + 1);
      for (const field of ["unit price", "discount", "tax percent"])
        await expect(billForm.getByLabel(`Line 1 ${field}`, { exact: true })).toBeDisabled();
      const progress = page.getByRole("region", { name: "Purchase workflow progress", exact: true });
      await expect(progress).toContainText("Purchase flow · PRQ-001");
      await expect(progress).toContainText("Latest stage with records: Bill");
      await expect(progress.locator('[aria-current="step"]')).toContainText("Bill");
      // Keep stage cards compact even when a stage offers both Open and Create.
      for (const card of await progress.locator('ol[aria-label="Purchase stages"] > li').all()) {
        expect((await card.boundingBox())!.height).toBeLessThanOrEqual(width >= 768 ? 120 : 140);
      }
      await expect(page.locator('[aria-label="Document status"] [aria-current="step"]')).toHaveText(
        "Awaiting approval",
      );
      await expect(page.getByLabel("Approval / action reason", { exact: true })).toHaveCount(0);
      await expect(page.getByLabel("Purchase approver", { exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Approve Bill", exact: true })).toBeEnabled();
      for (const label of ["Purchase stages", "Document status"]) {
        expect(
          await page
            .getByRole("list", { name: label, exact: true })
            .evaluate((element) => getComputedStyle(element).listStyleType),
        ).toBe("none");
      }
      if (width < 768) {
        const scroll = page.getByRole("region", { name: "Products and services table", exact: true });
        await scroll.focus();
        await expect(scroll).toBeFocused();
        await page.keyboard.press("ArrowRight");
        await expect.poll(() => scroll.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
        await scroll.evaluate((element) => {
          element.scrollLeft = 0;
        });
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(
        1,
      );
      expect((await new AxeBuilder({ page }).include('form[aria-label="Bills form"]').analyze()).violations).toEqual(
        [],
      );
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: `tmp/purchase-flow-evidence/bill-${theme}-${width}.png`, fullPage: true });
      await progress.getByRole("button", { name: "Open Receive Products (2)", exact: true }).click();
      await expect(page.getByLabel("Linked stage documents", { exact: true })).toContainText("GRN-001 · Approved");
      await expect(page.getByLabel("Linked stage documents", { exact: true })).toContainText("GRN-002 · Draft");
      await page
        .getByLabel("Linked stage documents", { exact: true })
        .getByRole("button", { name: /GRN-001 · Approved/ })
        .click();
      await expect(page.getByRole("form", { name: "Receive Products form", exact: true })).toBeVisible();
      await expect(page.getByLabel("Line 1 quantity", { exact: true })).toHaveValue("4");
      await expect(page.getByRole("heading", { name: "Purchase workflow", exact: true })).toBeVisible();
      await expect(page.getByRole("region", { name: "Purchase workflow progress" })).toContainText(
        "Latest stage with records: Bill",
      );
      expect(writes).toEqual([]);
      expect(errors).toEqual([]);
    });
  }
