import { mkdir } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

test.beforeAll(async () => {
  await mkdir("tmp/password-recovery-evidence", { recursive: true });
});
for (const theme of ["light", "dark"])
  for (const width of [1440, 768, 390]) {
    test(`forgot and reset password: ${theme}, ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript((value) => localStorage.setItem("nexora-theme-preference-v1", value), theme);
      const writes: { path: string; body: Record<string, unknown> }[] = [],
        token = "r".repeat(43);
      let invalid = false,
        policy = false;
      await page.route("**/api/v1/**", async (route) => {
        const req = route.request(),
          path = new URL(req.url()).pathname;
        if (path === "/api/v1/auth/session")
          return route.fulfill({ status: 401, json: { code: "UNAUTHENTICATED", detail: "Sign in required" } });
        if (req.method() === "POST") writes.push({ path, body: req.postDataJSON() });
        if (path === "/api/v1/auth/forgot-password")
          return route.fulfill({
            status: 202,
            json: {
              status: "accepted",
              message: "If an eligible account matches that email, a password reset link will be sent.",
            },
          });
        if (path === "/api/v1/auth/reset-password")
          return route.fulfill(
            invalid
              ? {
                  status: 400,
                  json: {
                    code: "INVALID_PASSWORD_RESET",
                    detail: "This reset link is invalid, expired or already used. Request a new link.",
                  },
                }
              : policy
                ? {
                    status: 400,
                    json: {
                      code: "PASSWORD_POLICY_REJECTED",
                      detail: "Choose a different password that meets your organisation’s password policy.",
                    },
                  }
                : { json: { status: "password_reset" } },
          );
        return route.abort();
      });
      await page.goto("/login");
      await page.getByRole("link", { name: "Forgot password?", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Forgot password?", exact: true })).toBeVisible();
      await page.getByLabel("Email address", { exact: true }).fill("member@example.test");
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
      await page.screenshot({ path: `tmp/password-recovery-evidence/forgot-${theme}-${width}.png`, fullPage: true });
      await page.getByRole("button", { name: "Send reset link", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Check your email", exact: true })).toBeVisible();
      expect(writes[0]).toEqual({ path: "/api/v1/auth/forgot-password", body: { email: "member@example.test" } });
      await page.goto(`/reset-password#token=${token}`);
      await expect(page).toHaveURL(/\/reset-password$/);
      expect(
        await page.evaluate((value) => JSON.stringify({ ...localStorage, ...sessionStorage }).includes(value), token),
      ).toBe(false);
      await page.getByLabel("New password", { exact: true }).fill("A new secure phrase 2027!");
      await page.getByLabel("Confirm new password", { exact: true }).fill("A different phrase 2027!");
      await page.getByRole("button", { name: "Update password", exact: true }).click();
      await expect(page.locator('form [role="alert"]')).toContainText("do not match");
      expect(writes).toHaveLength(1);
      await page.getByLabel("Confirm new password", { exact: true }).fill("A new secure phrase 2027!");
      policy = true;
      await page.getByRole("button", { name: "Update password", exact: true }).click();
      await expect(page.locator('form [role="alert"]')).toContainText("password policy");
      policy = false;
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
      await page.screenshot({ path: `tmp/password-recovery-evidence/reset-${theme}-${width}.png`, fullPage: true });
      expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
      await page.getByRole("button", { name: "Update password", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Password updated", exact: true })).toBeVisible();
      expect(writes.at(-1)?.body).toEqual({ token, new_password: "A new secure phrase 2027!" });
      invalid = true;
      await page.goto(`/reset-password#token=${token}`);
      await page.getByLabel("New password", { exact: true }).fill("A new secure phrase 2027!");
      await page.getByLabel("Confirm new password", { exact: true }).fill("A new secure phrase 2027!");
      await page.getByRole("button", { name: "Update password", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Reset link unavailable", exact: true })).toBeVisible();
      await page.getByRole("link", { name: "Request a new link" }).click();
      await expect(page.getByLabel("Email address", { exact: true })).toBeVisible();
    });
  }
test("missing reset tokens cannot submit and unavailable email delivery shows an actionable error", async ({
  page,
}) => {
  await page.route("**/api/v1/**", (route) =>
    route.fulfill({
      status: 503,
      json: {
        code: "PASSWORD_RECOVERY_UNAVAILABLE",
        detail: "Password recovery is temporarily unavailable. Contact your administrator.",
      },
    }),
  );
  await page.goto("/reset-password");
  await expect(page.getByRole("heading", { name: "Reset link unavailable" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Update password" })).toHaveCount(0);
  await page.getByRole("link", { name: "Request a new link" }).click();
  await page.getByLabel("Email address").fill("member@example.test");
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(page.locator('form [role="alert"]')).toContainText("Contact your administrator");
});
