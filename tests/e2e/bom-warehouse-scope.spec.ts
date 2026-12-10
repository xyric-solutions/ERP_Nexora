import { expect, test } from "@playwright/test";
import { bomInputSchema, productionPlanInputSchema } from "@nexora/contracts";

const company = { id: "bom-company", code: "BMC", name: "BOM Company" };
const warehouses = [
  { id: "wh-1", code: "WH-001", name: "Main warehouse", unit: null },
  { id: "wh-2", code: "WH-002", name: "Second warehouse", unit: null },
];
const dates = { created_at: "2026-12-07T00:00:00Z", updated_at: "2026-12-07T00:00:00Z" };
const raw = {
  product_id: "raw",
  product_code: "PRD-002",
  product_name: "Material",
  quantity: "2",
  unit: "Each",
  warehouse_id: "legacy-line",
  description: "Material",
};
const bom = {
  id: "bom",
  company_id: company.id,
  code: "BOM-001",
  product_id: "finished",
  product_code: "PRD-001",
  product_name: "Finished product",
  output_quantity: "1",
  unit: "Each",
  notes: "",
  template_name: "General recipe",
  warehouse_id: "legacy",
  currency: "USD",
  component_count: 1,
  lines: [raw],
  version: 1,
  ...dates,
};
const unit = {
  id: "each",
  code: "EA",
  company_id: company.id,
  name: "Each",
  symbol: "ea",
  category: "count",
  numerator: "1",
  denominator: "1",
  precision: 4,
  status: "active",
  standard: true,
  version: 1,
};
function recipe(warehouse: string | null, quantity: string) {
  const required = String(Number(quantity) * 2);
  return {
    bom_id: "bom",
    bom_code: bom.code,
    bom_version: 2,
    template_name: "General recipe",
    product_id: "finished",
    product_code: "PRD-001",
    product_name: "Finished product",
    output_quantity: "1",
    quantity,
    unit: "Each",
    warehouse_id: warehouse,
    currency: "USD",
    decimal_places: 2,
    lines: [
      {
        ...raw,
        category: "Raw material",
        bom_quantity: "2",
        quantity: required,
        standard_quantity: required,
        remark: "",
        unit_snapshot: null,
        warehouse_id: warehouse,
        warehouse_name: warehouses.find((item) => item.id === warehouse)?.name ?? null,
      },
    ],
    charges: [],
    estimated_charges: "0.00",
    notes: "",
  };
}
for (const theme of ["light", "dark"])
  for (const width of [390, 768, 1440]) {
    test(`General BOM and planning warehouses at ${width}px in ${theme} mode`, async ({ page }, testInfo) => {
      const bomSaves: ReturnType<typeof bomInputSchema.parse>[] = [],
        planSaves: ReturnType<typeof productionPlanInputSchema.parse>[] = [],
        balances: URL[] = [];
      await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript((value) => localStorage.setItem("nexora-theme-preference-v1", value), theme);
      await page.route("**/api/v1/**", (route) => {
        const url = new URL(route.request().url()),
          path = url.pathname,
          method = route.request().method();
        const respond = (json: unknown) => route.fulfill({ json });
        if (path.endsWith("/auth/session"))
          return respond({
            status: "authenticated",
            tenant_id: "bom-tenant",
            csrf_token: "c".repeat(43),
            idle_expires_at: "2099-01-01T00:00:00Z",
            absolute_expires_at: "2099-01-01T00:00:00Z",
            active_company: company,
            user: {
              id: "maker",
              email: "maker@example.invalid",
              display_name: "Maker",
              roles: ["super_administrator"],
              permissions: [
                "manufacturing.bom.read",
                "manufacturing.bom.create",
                "manufacturing.bom.update",
                "manufacturing.plan.read",
                "manufacturing.plan.create",
              ],
            },
          });
        if (path.endsWith("/manufacturing/companies")) return respond({ items: [company] });
        if (path.endsWith("/manufacturing/boms/bom")) {
          if (method === "PATCH") {
            const input = bomInputSchema.parse(route.request().postDataJSON());
            bomSaves.push(input);
            return respond({
              record: {
                ...bom,
                template_name: input.template_name,
                warehouse_id: null,
                lines: [{ ...raw, warehouse_id: null }],
                version: 2,
              },
              audit_event_id: "audit",
            });
          }
          return respond(bom);
        }
        if (path.endsWith("/units"))
          return respond({ base: unit, items: [{ unit, numerator: "1", denominator: "1" }] });
        if (path.endsWith("/manufacturing/material-balance")) {
          balances.push(url);
          return respond({
            product_id: "raw",
            category: "Raw material",
            unit: "Each",
            warehouse_id: null,
            on_hand: null,
            as_of: "2026-12-07",
          });
        }
        if (path.endsWith("/manufacturing/lookups"))
          return respond({
            items:
              url.searchParams.get("kind") === "warehouse"
                ? warehouses
                : [{ id: "finished", code: "PRD-001", name: "Finished product", unit: "Each" }],
            next_cursor: null,
          });
        if (path.endsWith("/manufacturing/requirements")) {
          const value = recipe(url.searchParams.get("warehouse_id"), url.searchParams.get("quantity") ?? "1");
          return respond({
            recipe: value,
            availability: [
              {
                product_id: "raw",
                warehouse_id: value.warehouse_id,
                warehouse_name: value.lines[0].warehouse_name,
                on_hand: value.warehouse_id ? "0" : null,
                required_quantity: value.lines[0].quantity,
                shortage: value.warehouse_id ? value.lines[0].quantity : null,
                as_of: "2026-12-07",
              },
            ],
          });
        }
        if (path.endsWith("/manufacturing/plans") && method === "POST") {
          const input = productionPlanInputSchema.parse(route.request().postDataJSON());
          planSaves.push(input);
          return respond({
            record: {
              id: "plan",
              company_id: company.id,
              code: "PP-001",
              product_id: input.product_id,
              product_code: "PRD-001",
              product_name: "Finished product",
              planned_quantity: input.planned_quantity,
              notes: input.notes,
              recipe: recipe(input.warehouse_id ?? null, input.planned_quantity),
              unit: "Each",
              state: "draft",
              manufacturing_order_id: null,
              manufacturing_order_code: null,
              version: 1,
              ...dates,
            },
            audit_event_id: "audit-plan",
          });
        }
        return respond({ items: [], next_cursor: null });
      });
      await page.goto("/#/manufacturing/bom-editor/bom");
      const editor = page.locator("form[data-work-form]");
      await expect(editor.getByRole("heading", { name: "BOM-001", exact: true })).toBeVisible();
      await expect(editor.getByLabel("Default material warehouse", { exact: true })).toHaveCount(0);
      await expect(editor.getByLabel("Material warehouse 1", { exact: true })).toHaveCount(0);
      await expect(editor.getByRole("columnheader", { name: "Warehouse", exact: true })).toHaveCount(0);
      await expect(editor.getByText("Raw material", { exact: true })).toBeVisible();
      await expect(editor.getByText("Select warehouse", { exact: true })).toHaveCount(0);
      expect(balances.every((url) => !url.searchParams.has("warehouse_id"))).toBe(true);
      await editor.getByLabel("Template name", { exact: true }).fill("General warehouse recipe");
      await editor.getByRole("button", { name: "Save", exact: true }).click();
      await expect.poll(() => bomSaves.length).toBe(1);
      expect(bomSaves[0]).not.toHaveProperty("warehouse_id");
      expect(bomSaves[0].lines[0]).not.toHaveProperty("warehouse_id");
      await editor.screenshot({ path: testInfo.outputPath("general-bom.png") });
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.goto("/#/manufacturing/production-plan");
      await editor.getByRole("combobox", { name: "Finished product", exact: true }).click();
      await page.getByRole("option", { name: /PRD-001/ }).click();
      const warehouse = editor.getByRole("combobox", { name: "Material warehouse", exact: true });
      for (const item of warehouses) {
        await warehouse.click();
        await page.getByRole("option", { name: new RegExp(item.code) }).click();
        await expect(editor.getByRole("cell", { name: item.name, exact: true })).toBeVisible();
      }
      await editor.getByRole("button", { name: "Save Production Planning", exact: true }).click();
      await expect.poll(() => planSaves.length).toBe(1);
      expect(planSaves[0].warehouse_id).toBe("wh-2");
      await expect(editor.getByRole("heading", { name: "PP-001", exact: true })).toBeVisible();
      await editor.screenshot({ path: testInfo.outputPath("planning-warehouse.png") });
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    });
  }
