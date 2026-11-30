import { expect, test, type Page } from "@playwright/test";

/** Existing-company sign-in must retain the server-selected company and never
 * restart the retired browser-local organisation/password setup workflow.
 * Legacy setup-model validation remains covered in unit/organisation-setup.test.ts. */

const TENANT = "setup-e2e-tenant";

function session(permissions: string[]) {
  return {
    status: "authenticated",
    tenant_id: TENANT,
    csrf_token: "c".repeat(43),
    idle_expires_at: "2099-01-01T00:00:00Z",
    absolute_expires_at: "2099-01-01T00:00:00Z",
    user: { id: "owner", email: "owner@example.invalid", display_name: "Org Owner", roles: [], permissions },
    active_company: { id: "co-1", code: "CO-001", name: "Synthetic Traders" },
  };
}

async function mockApi(page: Page, permissions: string[]) {
  const passwordChanges: unknown[] = [];
  await page.route("**/api/v1/**", (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/api/v1/auth/session") return route.fulfill({ json: session(permissions) });
    if (path === "/api/v1/auth/change-password" && request.method() === "POST") {
      passwordChanges.push(request.postDataJSON());
      return route.fulfill({ json: session(permissions) });
    }
    return route.fulfill({ status: 404, json: { detail: "No fixture for this endpoint" } });
  });
  return { passwordChanges };
}

test("an active-company session enters its existing workspace without legacy local setup", async ({ page }) => {
  const { passwordChanges } = await mockApi(page, ["security.authorization.administer"]);
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto("/login");
  await expect(page).not.toHaveURL(/\/login/);
  await expect(page.getByRole("button", { name: "Search transactions and pages" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Set up your organisation" })).toHaveCount(0);
  expect(passwordChanges).toEqual([]);
  expect(
    await page.evaluate((tenant) => localStorage.getItem(`nexora.organisation-setup.v1:${tenant}`), TENANT),
  ).toBeNull();
  await page.reload();
  await expect(page.getByRole("button", { name: "Search transactions and pages" })).toBeVisible();
  expect(passwordChanges).toEqual([]);
});

test("users who are not Super Admin never see organisation setup", async ({ page }) => {
  await mockApi(page, ["hr.employee.record.read"]);
  await page.goto("/login");
  await expect(page).not.toHaveURL(/\/login/);
  await expect(page.getByRole("heading", { name: "Set up your organisation" })).toHaveCount(0);
});
