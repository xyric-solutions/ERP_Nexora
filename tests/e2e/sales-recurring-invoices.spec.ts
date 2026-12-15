import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { SALES_COMPANY, signInToSales } from "./sales-session";

const billingDate = "2026-12-15";
const template = {
  id: "template",
  kind: "recurring",
  code: "RB-001",
  reference: "Office supplies",
  company_id: SALES_COMPANY,
  document_date: billingDate,
  version: 2,
  state: "approved",
  maker_id: "sales",
  maker_name: "Sales Maker",
  currency: "PKR",
  base_currency: "PKR",
  exchange_rate: "1",
  project_name: "Main office",
  location_name: "Lahore",
  warehouse_name: "Central warehouse",
  decimal_places: 2,
  net_amount: "100",
  tax_amount: "0",
  total_amount: "100",
  outstanding: null,
  posting_state: "unprepared",
  readiness: [],
  recurring_customers: [{ id: "customer", code: "CUS-001", name: "Test customer" }],
  recurrence: { enabled: true, frequency: "on_demand", start_date: billingDate, customer_ids: ["customer"] },
  lines: [
    {
      id: "line",
      track_inventory: true,
      description: "Supplies",
      product_code: "SKU-001",
      quantity: "1",
      unit: "Each",
      unit_price: "100",
      net_amount: "100",
      tax_amount: "0",
      total_amount: "100",
    },
  ],
};
const invoice = {
  ...template,
  id: "invoice",
  kind: "invoice",
  code: "INV-001",
  state: "draft",
  customer_name: "Test customer",
  recurrence: null,
  recurring_customers: [],
};
const invoiceDetail = {
  record: invoice,
  events: [],
  linked: [{ id: "delivery", code: "DLV-001", kind: "delivery", state: "draft" }],
};

for (const theme of ["light", "dark"] as const)
  for (const width of [1440, 768, 390])
    test(`creates an invoice and links its delivery from a customer template (${theme}, ${width}px)`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript((value) => localStorage.setItem("nexora-theme-preference-v1", value), theme);
      const { writes } = await signInToSales(page, ["sales.document.read", "sales.document.create"]);
      const requests: unknown[] = [];
      await page.route("**/api/v1/sales/documents**", (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.pathname.endsWith("/template/actions")) {
          requests.push(request.postDataJSON());
          expect(request.headers()["if-match"]).toBe('"2"');
          expect(request.headers()["idempotency-key"]).toBeTruthy();
          return route.fulfill({ json: invoiceDetail });
        }
        if (url.pathname.endsWith("/template"))
          return route.fulfill({ json: { record: template, events: [], linked: [] } });
        if (url.pathname.endsWith("/invoice")) return route.fulfill({ json: invoiceDetail });
        const items = url.searchParams.get("kind") === "recurring" ? [template] : [invoice];
        return route.fulfill({ json: { items, total: items.length } });
      });
      await page.goto("/#/sales/recurring-bills");
      await expect(page.getByRole("heading", { name: "Recurring Invoices", exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "New template" })).toBeVisible();
      await page.getByRole("button", { name: "RB-001" }).click();
      await expect(page.getByRole("heading", { name: /RB-001.*Office supplies/ })).toBeVisible();
      await page.getByLabel("Invoice date").fill(billingDate);
      const button = page.getByRole("button", { name: "Create invoice", exact: true });
      await expect(button).toBeEnabled();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(
        1,
      );
      const axe = await new AxeBuilder({ page }).include("main").analyze();
      expect(axe.violations.filter(({ impact }) => impact === "critical" || impact === "serious")).toEqual([]);
      await page.screenshot({ path: `tmp/recurring-invoices-evidence/template-${theme}-${width}.png`, fullPage: true });
      await button.click();
      await expect(page.getByRole("dialog").getByRole("button", { name: /DLV-001.*Draft/ })).toBeVisible();
      expect(requests).toEqual([
        expect.objectContaining({
          action: "generate_invoice",
          generation: { customer_id: "customer", document_date: billingDate, billing_period: billingDate },
        }),
      ]);
      expect(writes).toEqual([]);
    });
