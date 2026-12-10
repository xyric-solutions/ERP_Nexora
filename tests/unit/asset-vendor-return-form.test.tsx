// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AssetOptions } from "@nexora/contracts";
import { AssetVendorReturnForm } from "../../app/features/fixed-assets/components/asset-vendor-return-form";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let container: HTMLDivElement, root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const options = {
  base_currency: "USD",
  decimal_places: 2,
  categories: [],
  accounts: [],
  suppliers: [],
  employees: [],
  departments: [],
  branches: [],
  locations: [],
  projects: [],
  periods: [],
  credit_notes: [],
  refund_receipts: [],
} as unknown as AssetOptions;

const button = (text: string) =>
  [...container.querySelectorAll("button")].find((item) => item.textContent?.trim() === text);

async function renderForm(type: "return" | "refund", onCancel = vi.fn(), onSave = vi.fn()) {
  await act(async () =>
    root.render(
      <AssetVendorReturnForm
        company="company-1"
        type={type}
        options={options}
        assets={[]}
        detail={null}
        sources={[]}
        busy={false}
        onSelect={vi.fn()}
        onSave={onSave}
        onCancel={onCancel}
      />,
    ),
  );
  return { onCancel, onSave };
}

it("lays out a new Purchase Return like a bill and blocks saving until an asset is chosen", async () => {
  const { onCancel, onSave } = await renderForm("return");
  expect(container.textContent).toContain("Purchase Return · New draft · code assigned when saved");
  expect(container.textContent).toContain("Supplier and source");
  expect(container.textContent).toContain("Dates and credit terms");
  expect(container.textContent).toContain("Returned items");
  expect(container.textContent).toContain("Select an asset above to add it to this return.");
  const steps = [...container.querySelectorAll('[aria-label="Document status"] li')].map((item) => item.textContent);
  expect(steps).toEqual(["Draft", "Awaiting approval", "Approved", "Posted"]);
  expect(button("Save Draft")?.disabled).toBe(true);
  await act(async () => button("Cancel purchase return")!.click());
  expect(onCancel).toHaveBeenCalledOnce();
  expect(onSave).not.toHaveBeenCalled();
});

it("uses refund-specific sections for a Vendor Refund", async () => {
  await renderForm("refund");
  expect(container.textContent).toContain("Vendor Refund · New draft · code assigned when saved");
  expect(container.textContent).toContain("Supplier and return");
  expect(container.textContent).toContain("Dates and receipt");
  expect(container.textContent).toContain("Refund allocation");
  expect(button("Cancel vendor refund")).toBeDefined();
});
