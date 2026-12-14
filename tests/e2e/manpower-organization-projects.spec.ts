import { expect, test } from "@playwright/test";

// Browser fixtures verify the real editor payloads and cross-tab refresh.
// The paired integration test verifies persistence, audit and company guards.
for (const theme of ["light", "dark"] as const) {
  for (const width of [1440, 768, 390]) {
    test(`organisation project reaches a manpower requisition at ${width}px in ${theme}`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 1000 });
      await context.addInitScript((value) => localStorage.setItem("nexora-theme-preference-v1", value), theme);
      const units = [
        {
          id: "location-one",
          parent_id: "company-one",
          type: "division",
          code: "LCN-001",
          name: "Head office",
          status: "active",
        },
      ];
      let saved: Record<string, unknown> | undefined;
      let payload: Record<string, unknown> | undefined;
      let projectReads = 0;
      await context.route("**/api/v1/**", async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        const path = url.pathname.replace("/api/v1/hr/", "");
        if (url.pathname === "/api/v1/auth/session")
          return route.fulfill({
            json: {
              status: "authenticated",
              tenant_id: "project-test-tenant",
              active_company: { id: "company-one", code: "ONE", name: "Test company" },
              user: {
                id: "maker",
                email: "maker@example.invalid",
                display_name: "HR maker",
                roles: [],
                permissions: [
                  "hr.employee.read",
                  "hr.employee.create",
                  "hr.organization.read",
                  "hr.organization.update",
                  "hr.master.read",
                ],
              },
              csrf_token: "c".repeat(43),
              idle_expires_at: "2099-01-01T00:00:00Z",
              absolute_expires_at: "2099-01-01T00:00:00Z",
            },
          });
        if (path === "companies")
          return route.fulfill({ json: { items: [{ id: "company-one", code: "ONE", name: "Test company" }] } });
        if (path === "organization_units") {
          if (request.method() === "POST") {
            const body = request.postDataJSON();
            expect(body.company_id).toBe("company-one");
            expect(body.code).toBe("AUTO");
            const id = body.type === "branch" ? "organization-project" : "accounts-department";
            units.push({ ...body, id, status: "active", code: body.type === "branch" ? "PRJ-001" : "DEPT-001" });
            return route.fulfill({
              status: 201,
              json: { id, company_id: "company-one", audit_event_id: "audit-unit", replayed: false },
            });
          }
          return route.fulfill({ json: { items: units } });
        }
        if (path === "requisition_projects") {
          projectReads++;
          return route.fulfill({
            json: {
              items: units
                .filter((unit) => unit.type === "branch")
                .map(({ id, code, name }) => ({ id, code, name, source: "organization" })),
            },
          });
        }
        if (path === "masters")
          return route.fulfill({
            json: {
              items: [
                { id: "designation", type: "designation", name: "Accountant", status: "active" },
                {
                  id: "cost-center",
                  type: "cost_center",
                  name: "Project payroll",
                  status: "active",
                  payment_route: "payroll",
                  pay_cycle: "monthly",
                },
              ],
            },
          });
        if (path === "job_grades")
          return route.fulfill({
            json: {
              items: [
                {
                  id: "grade",
                  grade_level: 1,
                  name: "Grade one",
                  status: "active",
                  currency_code: "PKR",
                  band_minimum: "100",
                  band_midpoint: "150",
                  band_maximum: "200",
                },
              ],
            },
          });
        if (path === "job_grade_currencies")
          return route.fulfill({
            json: { items: [{ currency_code: "PKR", currency_name: "Pakistani Rupee", is_base: true }] },
          });
        if (path === "requisition_work_locations") return route.fulfill({ json: { items: [] } });
        if (path === "record_code_preview")
          return route.fulfill({
            json: { code: `${url.searchParams.get("kind") === "requisition" ? "MRQ" : "PRJ"}-001` },
          });
        if (path === "manpower_requisitions") {
          if (request.method() === "POST") {
            payload = request.postDataJSON();
            saved = {
              ...payload,
              id: "requisition-one",
              reference: "MRQ-001",
              state: "draft",
              branch_id: payload!.branch_id,
              project_id: null,
              project: "Client project",
              branch: "Client project",
              department: "Accounts & Finance",
              designation: "Accountant",
              job_grade: "Grade one",
              created_at: "2026-12-01T00:00:00Z",
              created_by: "maker",
            };
            return route.fulfill({
              status: 201,
              json: {
                id: "requisition-one",
                reference: "MRQ-001",
                state: "draft",
                company_id: "company-one",
                audit_event_id: "audit-requisition",
                replayed: false,
              },
            });
          }
          return route.fulfill({ json: { items: saved ? [saved] : [] } });
        }
        return route.fulfill({ status: 404, json: { message: "No fixture for this endpoint" } });
      });

      await page.goto("/#/hr/manpower-requisitions");
      await page.getByRole("button", { name: "+ New requisition", exact: true }).click();
      const editor = page.getByRole("dialog", { name: "Add requisition", exact: true });
      await editor.getByLabel("Job title", { exact: true }).fill("Project accountant");
      await expect(editor.getByRole("combobox", { name: "Project", exact: true })).toHaveText("No active projects");
      const beforeCreate = projectReads;

      const setup = await context.newPage();
      await setup.setViewportSize({ width, height: 1000 });
      await setup.goto("/#/hr/org-structure");
      await setup.getByRole("button", { name: "+ Add organization unit", exact: true }).click();
      const unitEditor = setup.getByRole("dialog", { name: "Add organization unit", exact: true });
      await unitEditor.getByRole("combobox", { name: "Unit type", exact: true }).selectOption("branch");
      await unitEditor.getByRole("combobox", { name: "Location", exact: true }).selectOption("location-one");
      await unitEditor.getByLabel("Project name", { exact: true }).fill("Client project");
      await unitEditor.getByRole("button", { name: "Save changes", exact: true }).click();
      await expect(unitEditor).toHaveCount(0);
      await setup.getByRole("button", { name: "+ Add organization unit", exact: true }).click();
      await unitEditor.getByRole("combobox", { name: "Unit type", exact: true }).selectOption("department");
      await unitEditor.getByRole("combobox", { name: "Location", exact: true }).selectOption("location-one");
      await unitEditor.getByRole("combobox", { name: "Project", exact: true }).selectOption("organization-project");
      await unitEditor.getByLabel("Department name", { exact: true }).fill("Accounts & Finance");
      await unitEditor.getByRole("button", { name: "Save changes", exact: true }).click();
      await expect(unitEditor).toHaveCount(0);
      await setup.close();
      await page.bringToFront();
      // Headless browser focus varies by platform; dispatch the same window event.
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect.poll(() => projectReads).toBeGreaterThan(beforeCreate);
      await expect(editor.getByRole("combobox", { name: "Project", exact: true }).locator("option")).toHaveCount(2);
      await expect(editor.getByLabel("Job title", { exact: true })).toHaveValue("Project accountant");
      await editor.getByRole("combobox", { name: "Department", exact: true }).selectOption("accounts-department");
      await expect(editor.getByRole("combobox", { name: "Project", exact: true })).toHaveValue(
        "organization:organization-project",
      );
      await editor.getByRole("combobox", { name: "Designation", exact: true }).selectOption("designation");
      await editor.getByRole("combobox", { name: "Job grade", exact: true }).selectOption("grade");
      await editor.getByRole("combobox", { name: "Cost centre", exact: true }).selectOption("cost-center");
      await editor.getByRole("combobox", { name: "Hiring basis", exact: true }).selectOption("project_based");
      await editor.getByRole("combobox", { name: "Job type", exact: true }).selectOption("on_site");
      await editor.getByLabel("Target start", { exact: true }).fill("2026-12-31");
      await editor.getByLabel("Business reason", { exact: true }).fill("Project recruitment");
      await editor.getByRole("combobox", { name: "Project", exact: true }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: `tmp/manpower-project-evidence/${theme}-${width}.png` });
      await editor.getByRole("button", { name: "Save draft", exact: true }).click();
      await expect(editor).toHaveCount(0);
      expect(payload).toMatchObject({
        company_id: "company-one",
        branch_id: "organization-project",
        department_id: "accounts-department",
      });
      expect(payload).not.toHaveProperty("project_id");
      await expect(page.getByRole("button", { name: "MRQ-001", exact: true })).toBeVisible();
    });
  }
}
