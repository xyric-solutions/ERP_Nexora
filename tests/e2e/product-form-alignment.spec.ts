import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

async function alignedFields(page: Page, labels: string[], columns: number) {
  const boxes = await Promise.all(
    labels.map(async (label) => {
      const control = page.getByLabel(label, { exact: true });
      await expect(control).toBeVisible();
      return (await control.boundingBox())!;
    }),
  );
  for (const [index, box] of boxes.entries()) {
    expect(Math.abs(box.height - boxes[0]!.height), `${labels[index]} height`).toBeLessThan(1);
    expect(Math.abs(box.width - boxes[0]!.width), `${labels[index]} width`).toBeLessThan(1);
    expect(Math.abs(box.x - boxes[index % columns]!.x), `${labels[index]} column`).toBeLessThan(1);
    expect(Math.abs(box.y - boxes[Math.floor(index / columns) * columns]!.y), `${labels[index]} row`).toBeLessThan(1);
  }
  return boxes;
}

for (const theme of ["light", "dark"] as const) {
  for (const width of [1920, 1440, 1024, 768, 390]) {
    test(`product controls align: ${theme}, ${width}px`, async ({ page }) => {
      test.setTimeout(60_000);
      await page.setViewportSize({ width, height: 1100 });
      await page.addInitScript((value) => localStorage.setItem("nexora-theme-preference-v1", value), theme);
      const errors: string[] = [],
        writes: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.route("**/api/v1/**", async (route) => {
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
              tenant_id: "product-layout-tenant",
              active_company: { id: "company-one", code: "ONE", name: "Synthetic product company" },
              csrf_token: "c".repeat(43),
              idle_expires_at: "2099-01-01T00:00:00Z",
              absolute_expires_at: "2099-01-01T00:00:00Z",
              user: {
                id: "product-maker",
                email: "maker@example.invalid",
                display_name: "Product Maker",
                roles: ["inventory_maker"],
                permissions: ["inventory.item.read", "inventory.item.create"],
              },
            },
          });
        if (path === "/api/v1/auth/companies" || path === "/api/v1/inventory/companies")
          return route.fulfill({
            json: { items: [{ id: "company-one", code: "ONE", name: "Synthetic product company" }] },
          });
        if (path === "/api/v1/inventory/options")
          return route.fulfill({
            json: {
              currencies: [{ code: "PKR", name: "Pakistani rupee" }],
              units: ["Each", "Box"],
              measurement_units: [],
              stock_mode: "posted_ledger",
            },
          });
        if (path === "/api/v1/inventory/lookups")
          return route.fulfill({
            json: {
              items: [
                {
                  id: "lookup-one",
                  code: "SUP-001",
                  name: "Long supplier name for industrial components, maintenance and engineering services",
                },
              ],
              next_cursor: null,
            },
          });
        return route.fulfill({ status: 404, json: { detail: "No synthetic fixture for this endpoint." } });
      });
      await page.goto("/#/inventory/add-product");
      await expect(page.getByRole("heading", { name: "New product", exact: true })).toBeVisible();
      await page.getByLabel("Product name *", { exact: true }).fill("5 Way Valve");
      await page.getByLabel("Product type", { exact: true }).selectOption("service");
      await expect(page.getByRole("checkbox", { name: "Manufacture", exact: true })).toBeDisabled();
      const columns = width >= 1280 ? 3 : width >= 640 ? 2 : 1;
      const details = [
        "Product type",
        "Category *",
        "Unit",
        "Internal reference",
        "Barcode",
        "Preferred supplier",
        "Invoicing policy",
        "Status",
      ];
      const boxes = await alignedFields(page, details, columns);
      const name = (await page.getByLabel("Product name *", { exact: true }).boundingBox())!;
      const code = (await page.getByLabel("Product code", { exact: true }).boundingBox())!;
      expect(Math.abs(name.height - code.height)).toBeLessThan(1);
      expect(Math.abs(name.height - boxes[0]!.height)).toBeLessThan(1);
      expect(Math.abs(name.x - boxes[0]!.x)).toBeLessThan(1);
      if (columns > 1) {
        expect(Math.abs(name.y - code.y)).toBeLessThan(1);
        expect(Math.abs(code.x - boxes[columns - 1]!.x)).toBeLessThan(1);
        expect(Math.abs(code.width - boxes[0]!.width)).toBeLessThan(1);
      }
      for (const label of ["Product name *", "Product code", ...details]) {
        const control = page.getByLabel(label, { exact: true });
        const labelBox = await page
          .locator("label")
          .filter({ hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`) })
          .boundingBox();
        const controlBox = await control.boundingBox();
        expect(labelBox!.y + labelBox!.height, `${label} stays above control`).toBeLessThanOrEqual(controlBox!.y);
      }
      await page.getByLabel("Preferred supplier", { exact: true }).click();
      await page.getByRole("option", { name: /SUP-001/ }).click();
      await alignedFields(page, details, columns);
      await page.getByLabel("Internal reference", { exact: true }).focus();
      await page.keyboard.press("Tab");
      await expect(page.getByLabel("Barcode", { exact: true })).toBeFocused();
      expect(await page.locator("form").evaluate((form) => form.scrollWidth - form.clientWidth)).toBeLessThanOrEqual(1);
      const accessibility = await new AxeBuilder({ page }).include("form[data-work-form]").analyze();
      expect(accessibility.violations).toEqual([]);
      await page.screenshot({ path: `tmp/product-form-alignment/${theme}-${width}-general.png`, fullPage: true });
      await page.getByRole("tab", { name: "Pricing", exact: true }).click();
      await alignedFields(
        page,
        ["Currency *", "Sale price / unit", "Cost / unit", "Sale discount (%)", "Purchase discount (%)"],
        columns,
      );
      await page.getByRole("tab", { name: "Inventory", exact: true }).click();
      await expect(page.getByRole("checkbox", { name: "Track inventory by quantity", exact: true })).toBeDisabled();
      await alignedFields(
        page,
        ["Low stock level", "Bin location", "Weight (kg)", "Large pack size", "Small pack size"],
        columns,
      );
      await page.getByRole("tab", { name: "Accounting", exact: true }).click();
      await expect(page.getByLabel("Stock asset account", { exact: true })).toBeVisible();
      await page.getByRole("tab", { name: "General", exact: true }).click();
      await expect(page.getByLabel("Product name *", { exact: true })).toHaveValue("5 Way Valve");
      await expect(page.getByLabel("Product code", { exact: true })).toHaveJSProperty("readOnly", true);
      expect(writes).toEqual([]);
      expect(errors).toEqual([]);
    });
  }
}
