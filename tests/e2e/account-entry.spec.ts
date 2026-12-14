import { expect, test } from "@playwright/test";
import { superAdminPermissionKey } from "@nexora/contracts";

test("an existing Super Admin chooses a company without setting up the organisation", async ({ page }) => {
  const company = { id: "entry-company", code: "ENT", name: "Existing Company" };
  const session = {
    status: "authenticated",
    tenant_id: "entry-tenant",
    csrf_token: "c".repeat(43),
    idle_expires_at: "2099-01-01T00:00:00Z",
    absolute_expires_at: "2099-01-01T00:00:00Z",
    user: {
      id: "entry-admin",
      email: "admin@example.invalid",
      display_name: "Existing Admin",
      roles: ["super_administrator"],
      permissions: [superAdminPermissionKey],
    },
    active_company: null,
  };
  await page.route("**/api/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/v1/auth/login") return route.fulfill({ json: session });
    if (path === "/api/v1/auth/companies") return route.fulfill({ json: { items: [company] } });
    if (path === "/api/v1/auth/session/company") {
      return route.fulfill({ json: { ...session, active_company: company } });
    }
    return route.fulfill({ status: 401, json: { detail: "No session" } });
  });

  await page.goto("/login");
  await page.getByLabel("Username or email", { exact: true }).fill("entry-admin");
  await page.getByLabel("Password", { exact: true }).fill("fixture-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();

  await expect(page.getByRole("heading", { name: "Choose a company" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Set up your organisation" })).toHaveCount(0);
  await page.getByRole("button", { name: "Open Existing Company", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator(".nx-sidebar")).toBeVisible();
});

test("Create an account opens organisation setup", async ({ page }) => {
  await page.route("**/api/v1/auth/session", (route) => route.fulfill({ status: 401 }));
  await page.goto("/login");
  await page.getByRole("link", { name: "Create an account", exact: true }).click();

  await expect(page).toHaveURL(/\/register$/);
  await expect(page.getByRole("heading", { name: "Set up your organisation" })).toBeVisible();
  await expect(page.getByLabel("Organisation name", { exact: true })).toBeVisible();
});

test("editing keeps a session active without renewing an idle tab", async ({ page }) => {
  const start = new Date("2026-12-14T08:00:00Z").getTime();
  const idleWindowMs = 60_000;
  let now = start;
  let idleDeadline = start + idleWindowMs;
  let sessionRequests = 0;
  let failNextSessionRequest = false;
  const company = { id: "activity-company", code: "ACT", name: "Activity Company" };
  await page.clock.install({ time: new Date(start) });

  async function advance(milliseconds: number) {
    now += milliseconds;
    await page.clock.fastForward(milliseconds);
  }

  await page.route("**/api/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/v1/auth/companies") return route.fulfill({ json: { items: [company] } });
    if (path === "/api/v1/assistant/conversations") return route.fulfill({ json: { items: [] } });
    if (path !== "/api/v1/auth/session") return route.fulfill({ status: 404 });
    sessionRequests += 1;
    if (failNextSessionRequest) {
      failNextSessionRequest = false;
      return route.fulfill({ status: 503, json: { code: "AUTH_UNAVAILABLE" } });
    }
    if (now >= idleDeadline) return route.fulfill({ status: 401, json: { code: "INVALID_SESSION" } });
    idleDeadline = now + idleWindowMs;
    return route.fulfill({
      json: {
        status: "authenticated",
        tenant_id: "activity-tenant",
        csrf_token: "c".repeat(43),
        idle_expires_at: new Date(idleDeadline).toISOString(),
        absolute_expires_at: new Date(start + 8 * 3_600_000).toISOString(),
        user: { id: "activity-user", email: "editor@example.invalid", display_name: "Editor", roles: [], permissions: [] },
        active_company: company,
      },
    });
  });

  await page.goto("/#/ai/ai-assistant");
  const composer = page.getByRole("textbox", { name: "Message Nexora" });
  await expect(composer).toBeVisible();
  const initialSessionRequests = sessionRequests;
  await advance(31_000);
  expect(sessionRequests).toBe(initialSessionRequests);

  const sessionResponse = (status: number) => page.waitForResponse((response) =>
    response.url().endsWith("/auth/session") && response.status() === status,
  );
  failNextSessionRequest = true;
  await Promise.all([sessionResponse(503), composer.press("a")]);
  await expect(composer).toHaveValue("a");
  await advance(16_000);
  await Promise.all([sessionResponse(200), composer.press("b")]);
  await advance(31_000);
  await Promise.all([sessionResponse(200), composer.press("c")]);
  await expect(composer).toHaveValue("abc");

  await advance(idleWindowMs + 1);
  expect(sessionRequests).toBe(initialSessionRequests + 3);
  await composer.press("d");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
});
