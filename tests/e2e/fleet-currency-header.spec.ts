import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

for (const { theme, width } of [
  { theme: "light", width: 1440 },
  { theme: "dark", width: 390 },
]) {
  test(`Fleet cost currency: ${theme}, ${width}px`, async ({ page }) => {
    const company = { id: "fleet-currency-company", code: "FC", name: "Synthetic Fleet company" };
    const writes: string[] = [],
      errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setViewportSize({ width, height: 1100 });
    await page.addInitScript((value) => localStorage.setItem("nexora-theme-preference-v1", value), theme);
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
            tenant_id: "fleet-currency-tenant",
            active_company: company,
            csrf_token: "c".repeat(43),
            idle_expires_at: "2099-01-01T00:00:00Z",
            absolute_expires_at: "2099-01-01T00:00:00Z",
            user: {
              id: "fleet-maker",
              email: "maker@example.invalid",
              display_name: "Fleet Maker",
              roles: ["fleet_maker"],
              permissions: [
                "fleet.vehicle.read",
                "fleet.fuel.read",
                "fleet.fuel.create",
                "fleet.maintenance.read",
                "fleet.maintenance.create",
              ],
            },
          },
        });
      if (path === "/api/v1/auth/companies") return route.fulfill({ json: { items: [company] } });
      if (path === "/api/v1/fleet/companies")
        return route.fulfill({ json: { items: [{ ...company, base_currency: "PKR" }] } });
      if (path === "/api/v1/fleet/lookups") return route.fulfill({ json: { items: [], next_cursor: null } });
      return route.fulfill({ status: 404, json: { detail: "No fixture" } });
    });
    for (const [route, id] of [
      ["add-fuel-entry", "fleet-fuel-currency"],
      ["add-maintenance-entry", "fleet-maintenance-currency"],
    ]) {
      await page.goto(`/#/fleet/${route}`);
      const currency = page.locator(`#${id}`);
      await expect(currency).toHaveValue("PKR");
      await expect(currency).toBeDisabled();
      const date = page.getByLabel("Date *", { exact: true });
      expect(
        await date.evaluate(
          (element, currencyId) =>
            Boolean(
              element.compareDocumentPosition(document.getElementById(currencyId)!) & Node.DOCUMENT_POSITION_FOLLOWING,
            ),
          id,
        ),
      ).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
      expect((await new AxeBuilder({ page }).include("form").analyze()).violations).toEqual([]);
      await page.screenshot({ path: `tmp/journal-currency/evidence/${route}-${theme}-${width}.png`, fullPage: true });
    }
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
}
