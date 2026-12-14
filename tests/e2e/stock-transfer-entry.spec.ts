import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

async function fixture(page: Page, readOnly = false) {
  const data = {
    posts: [] as Record<string, unknown>[],
    records: new Map<string, Record<string, unknown>>(),
    attachments: new Map<string, Record<string, unknown>[]>(),
    uploadKeys: [] as string[],
    failUpload: false,
    failStock: false,
  };
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request(),
      url = new URL(request.url()),
      path = url.pathname;
    if (path === "/api/v1/auth/session")
      return route.fulfill({
        json: {
          status: "authenticated",
          tenant_id: "transfer-tenant",
          active_company: { id: "company", code: "ONE", name: "Transfer company" },
          user: {
            id: "maker",
            email: "maker@example.invalid",
            display_name: "Inventory maker",
            roles: ["inventory_maker"],
            permissions: ["inventory.stock.read", ...(readOnly ? [] : ["inventory.item.create"])],
          },
          csrf_token: "c".repeat(43),
          idle_expires_at: "2099-01-01T00:00:00Z",
          absolute_expires_at: "2099-01-01T00:00:00Z",
        },
      });
    if (path === "/api/v1/inventory/companies" || path === "/api/v1/auth/companies")
      return route.fulfill({ json: { items: [{ id: "company", code: "ONE", name: "Transfer company" }] } });
    if (path === "/api/v1/inventory/lookups") {
      const kind = url.searchParams.get("kind");
      const items =
        kind === "organization_location"
          ? [
              { id: "location-main", code: "LCN-001", name: "Head office" },
              { id: "location-site", code: "LCN-002", name: "Project site" },
            ]
          : kind === "organization_project"
            ? url.searchParams.get("parent_id") === "location-site"
              ? [{ id: "project-site", code: "PRJ-002", name: "Site project" }]
              : [{ id: "project-main", code: "PRJ-001", name: "Main project" }]
            : kind === "warehouse"
              ? [
                  { id: "warehouse-main", code: "WH-001", name: "Main stores" },
                  { id: "warehouse-site", code: "WH-002", name: "Site stores" },
                ]
              : [
                  { id: "product-one", code: "PRD-001", name: "5 Way Valve", unit: "Each" },
                  {
                    id: "product-two",
                    code: "PRD-002",
                    name: "Long product name for industrial maintenance and engineering components",
                    unit: "Each",
                  },
                ];
      return route.fulfill({ json: { items, next_cursor: null } });
    }
    if (path === "/api/v1/inventory/units/product-choices") {
      const unit = {
        id: "unit-each",
        name: "Each",
        symbol: "ea",
        category: "count",
        precision: 4,
        numerator: "1",
        denominator: "1",
      };
      return route.fulfill({ json: { base: unit, items: [{ unit, numerator: "1", denominator: "1" }] } });
    }
    if (path === "/api/v1/inventory/transfers/availability") {
      expect(url.searchParams.get("company_id")).toBe("company");
      if (data.failStock) return route.fulfill({ status: 503, json: { detail: "Stock temporarily unavailable" } });
      return route.fulfill({
        json: {
          items: url.searchParams.getAll("product_ids").map((id) => ({
            product_id: id,
            quantity: url.searchParams.get("warehouse_id") === "warehouse-main" ? "12.5000" : "4.0000",
            unit: "Each",
          })),
        },
      });
    }
    const filePath = path.match(/^\/api\/v1\/inventory\/transfers\/([^/]+)\/attachments(?:\/([^/]+)\/content)?$/);
    if (filePath) {
      if (filePath[2])
        return route.fulfill({ contentType: "application/pdf", body: Buffer.from("%PDF-1.7\nTest document\n%%EOF") });
      if (request.method() === "POST") {
        data.uploadKeys.push(request.headers()["idempotency-key"]!);
        if (data.failUpload) {
          data.failUpload = false;
          return route.fulfill({ status: 503, json: { detail: "Document upload failed. Retry saving." } });
        }
        const file = {
          id: "file-one",
          transfer_id: filePath[1],
          file_name: "slip.pdf",
          content_type: "application/pdf",
          size_bytes: 29,
          checksum_sha256: "a".repeat(64),
          created_by: "maker",
          created_at: "2026-12-01T00:00:00Z",
        };
        data.attachments.set(filePath[1]!, [file]);
        return route.fulfill({ status: 201, json: file });
      }
      return route.fulfill({ json: { items: data.attachments.get(filePath[1]!) ?? [] } });
    }
    if (path === "/api/v1/inventory/transfers" || /^\/api\/v1\/inventory\/transfers\/transfer-\d+$/.test(path)) {
      if (request.method() === "GET")
        return route.fulfill({
          json: path.endsWith("transfers")
            ? { items: [...data.records.values()], next_cursor: null }
            : data.records.get(path.split("/").at(-1)!),
        });
      const body = request.postDataJSON() as Record<string, unknown>;
      const id = request.method() === "POST" ? `transfer-${data.records.size + 1}` : path.split("/").at(-1)!;
      if (request.method() === "POST") data.posts.push(body);
      const record = {
        ...body,
        id,
        code: `ST-${String(data.records.size + (data.records.has(id) ? 0 : 1)).padStart(3, "0")}`,
        version: Number(body.expected_version ?? 0) + 1,
        state: "draft",
        posted: false,
        from_warehouse_name: "Main stores",
        to_warehouse_name: "Site stores",
        created_at: "2026-12-01T00:00:00Z",
        updated_at: "2026-12-01T00:00:00Z",
      };
      data.records.set(id, record);
      return route.fulfill({
        status: request.method() === "POST" ? 201 : 200,
        json: { record, audit_event_id: "audit-transfer" },
      });
    }
    return route.fulfill({ status: 404, json: { detail: "No fixture for this endpoint" } });
  });
  return data;
}
async function choose(page: Page, label: string, code: string) {
  await page.getByLabel(label, { exact: true }).click();
  await page.getByRole("option", { name: new RegExp(code) }).click();
}
async function minimum(page: Page) {
  await choose(page, "From warehouse *", "WH-001");
  await choose(page, "To warehouse *", "WH-002");
  await page.getByLabel("Date *", { exact: true }).fill("2026-12-01");
  await choose(page, "Line 1 product *", "PRD-001");
  await page.getByLabel("Line 1 transfer quantity *", { exact: true }).fill("1.125");
}

for (const theme of ["light", "dark"] as const)
  for (const width of [1440, 768, 390]) {
    test(`stock transfer screenshot workflow: ${theme}, ${width}px`, async ({ page }) => {
      test.setTimeout(60_000);
      await page.setViewportSize({ width, height: 1100 });
      await page.addInitScript((value) => localStorage.setItem("nexora-theme-preference-v1", value), theme);
      const data = await fixture(page);
      await page.goto("/#/inventory/add-stock-transfer");
      await expect(page.getByRole("heading", { name: "Add Stock Transfer", exact: true })).toBeVisible();
      await expect(page.getByLabel("Total transfer quantity", { exact: true })).toHaveText("0");
      await choose(page, "From location", "LCN-001");
      await choose(page, "From project", "PRJ-001");
      await choose(page, "To location", "LCN-002");
      await choose(page, "To project", "PRJ-002");
      await minimum(page);
      await expect(page.getByLabel("Line 1 in stock", { exact: true })).toHaveText("12.5000 Each");
      await page.getByLabel("Line 1 details", { exact: true }).fill("Deliver to project stores");
      await page.getByLabel("Ref No.", { exact: true }).fill("MOVE-REF");
      await page.getByLabel("Notes", { exact: true }).fill("Handle with care");
      await page.getByRole("button", { name: "Add More", exact: true }).click();
      await choose(page, "Line 2 product *", "PRD-002");
      await page.getByLabel("Line 2 transfer quantity *", { exact: true }).fill("0.875");
      await expect(page.getByLabel("Total transfer quantity", { exact: true })).toHaveText("2");
      await page.getByRole("button", { name: "Remove line 2", exact: true }).click();
      await expect(page.getByLabel("Total transfer quantity", { exact: true })).toHaveText("1.125");
      await page.getByLabel("Attach files", { exact: true }).setInputFiles({
        name: "slip.pdf",
        mimeType: "application/pdf",
        buffer: Buffer.from("%PDF-1.7\nTest document\n%%EOF"),
      });
      await expect(page.getByText("slip.pdf", { exact: false })).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      const geometry = await page.evaluate(() => ({
        width: window.innerWidth,
        scroll: document.documentElement.scrollWidth,
        overflow: [...document.querySelectorAll("body *")]
          .filter((node) => node.getBoundingClientRect().right > window.innerWidth + 1)
          .slice(0, 12)
          .map((node) => ({ tag: node.tagName, class: node.className, right: node.getBoundingClientRect().right })),
      }));
      expect(geometry.scroll, JSON.stringify(geometry)).toBeLessThanOrEqual(geometry.width + 1);
      const form = page.locator("form[data-work-form]");
      await form.screenshot({ path: `tmp/stock-transfer-evidence/${theme}-${width}.png` });
      expect((await new AxeBuilder({ page }).include("form[data-work-form]").analyze()).violations).toEqual([]);
      await page.getByRole("button", { name: "Save and New", exact: true }).click();
      await expect.poll(() => data.uploadKeys.length).toBe(1);
      await expect(page.getByLabel("Ref No.", { exact: true })).toHaveValue("");
      await expect(page.getByLabel("Notes", { exact: true })).toHaveValue("");
      expect(data.posts[0]).toMatchObject({
        from_location_id: "location-main",
        from_project_id: "project-main",
        to_location_id: "location-site",
        to_project_id: "project-site",
      });
      expect(data.posts[0]).not.toHaveProperty("state");
      await minimum(page);
      await page.getByRole("button", { name: "Save and Close", exact: true }).click();
      await expect(page).toHaveURL(/#\/inventory\/stock-transfers$/);
      expect(data.posts).toHaveLength(2);
      expect(data.posts[1]).not.toHaveProperty("expected_version");
      expect(data.records.size).toBe(2);
    });
  }

test("upload and stock failures stay retryable without duplicate transfers or lost fields", async ({ page }) => {
  const data = await fixture(page);
  data.failStock = true;
  data.failUpload = true;
  await page.goto("/#/inventory/add-stock-transfer");
  await minimum(page);
  await expect(page.getByText("Stock could not be loaded.", { exact: false })).toBeVisible();
  data.failStock = false;
  await page.getByRole("button", { name: "Retry stock", exact: true }).click();
  await expect(page.getByLabel("Line 1 in stock", { exact: true })).toHaveText("12.5000 Each");
  await page.getByLabel("Notes", { exact: true }).fill("Keep this note");
  await page.getByLabel("Attach files", { exact: true }).setInputFiles({
    name: "slip.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.7\nTest document\n%%EOF"),
  });
  await page.getByRole("button", { name: "Save and Close", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Document upload failed" })).toBeVisible();
  await expect(page.getByLabel("Notes", { exact: true })).toHaveValue("Keep this note");
  await page.getByRole("button", { name: "Save and Close", exact: true }).click();
  await expect(page).toHaveURL(/#\/inventory\/stock-transfers$/);
  expect(data.posts).toHaveLength(1);
  expect(data.records.size).toBe(1);
  expect(data.uploadKeys).toHaveLength(2);
  expect(data.uploadKeys[0]).toBe(data.uploadKeys[1]);
});

test("read-only stock transfer entry cannot save or attach files", async ({ page }) => {
  const data = await fixture(page, true);
  await page.goto("/#/inventory/add-stock-transfer");
  await expect(page.getByRole("heading", { name: "Add Stock Transfer", exact: true })).toBeVisible();
  await expect(page.getByLabel("From warehouse *", { exact: true })).toBeDisabled();
  await expect(page.getByLabel("Attach files", { exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Save and Close", exact: true })).toHaveCount(0);
  expect(data.posts).toHaveLength(0);
});

test("read-only existing transfers retain context and allow authorized document downloads", async ({ page }) => {
  const data = await fixture(page, true);
  data.records.set("transfer-1", {
    id: "transfer-1",
    company_id: "company",
    code: "ST-001",
    version: 1,
    state: "draft",
    posted: false,
    from_warehouse_id: "warehouse-main",
    to_warehouse_id: "warehouse-site",
    from_warehouse_name: "Main stores",
    to_warehouse_name: "Site stores",
    from_location_id: "location-main",
    from_location_name: "Head office",
    from_project_id: "project-main",
    from_project_name: "Main project",
    transfer_date: "2026-12-01",
    reference: "MOVE-REF",
    notes: "Saved transfer",
    lines: [
      {
        product_id: "product-one",
        product_code: "PRD-001",
        product_name: "5 Way Valve",
        unit: "Each",
        quantity: "1.1250",
        details: "Deliver to stores",
      },
    ],
  });
  data.attachments.set("transfer-1", [
    {
      id: "file-one",
      transfer_id: "transfer-1",
      file_name: "slip.pdf",
      content_type: "application/pdf",
      size_bytes: 29,
      checksum_sha256: "a".repeat(64),
      created_by: "maker",
      created_at: "2026-12-01T00:00:00Z",
    },
  ]);
  await page.goto("/#/inventory/add-stock-transfer/transfer-1");
  await expect(page.getByLabel("Line 1 details", { exact: true })).toHaveValue("Deliver to stores");
  await expect(page.getByLabel("From project", { exact: true })).toContainText("Main project");
  const button = page.getByRole("button", { name: "Download slip.pdf", exact: true });
  await expect(button).toBeEnabled();
  const download = page.waitForEvent("download");
  await button.click();
  expect((await download).suggestedFilename()).toBe("slip.pdf");
  expect(data.posts).toHaveLength(0);
});
