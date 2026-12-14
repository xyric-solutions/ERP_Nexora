// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { productUnitsSchema } from "@nexora/contracts";
import { ProductUnitSelect } from "../../app/features/inventory/components/product-unit-select";

const harness = vi.hoisted(() => ({ getProductUnits: vi.fn() }));
vi.mock("@/lib/session/session-provider", () => ({
  useSession: () => ({ api: harness }),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let container: HTMLDivElement, root: Root;
const kg = {
  id: "kg",
  company_id: "company",
  code: "UOM-001",
  name: "Kg",
  symbol: "kg",
  category: "mass",
  standard: true,
  version: 1,
};
const choices = productUnitsSchema.parse({
  base: kg,
  items: [
    { unit: kg, numerator: "1", denominator: "1" },
    { unit: { ...kg, id: "tonne", name: "Tonne", symbol: "t" }, numerator: "1000", denominator: "1" },
  ],
});
beforeEach(() => {
  vi.clearAllMocks();
  harness.getProductUnits.mockResolvedValue(choices);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});
async function render(value?: string, quantity = "1", onChange = vi.fn()) {
  await act(async () =>
    root.render(
      <ProductUnitSelect
        company="company"
        product="product"
        surface="purchases"
        label="Line 1 unit"
        quantity={quantity}
        value={value}
        fallback="Kg"
        onChange={onChange}
      />,
    ),
  );
}
it("shows the base unit once without a repeated quantity underneath", async () => {
  await render();
  expect(container.querySelector("select")?.selectedOptions[0]?.textContent).toBe("Kg");
  expect(container.querySelector("p")).toBeNull();
  expect(harness.getProductUnits).toHaveBeenCalledWith("company", "product", "purchases");
});
it("retains distinct unit symbols and meaningful base conversions", async () => {
  await render("tonne", "2");
  expect(container.querySelector("select")?.selectedOptions[0]?.textContent).toBe("Tonne (t)");
  expect(container.querySelector('[aria-live="polite"]')?.textContent).toBe("2000 Kg");
});
it("clears the conversion hint when returning to the base unit and preserves selection callbacks", async () => {
  const onChange = vi.fn();
  await render("tonne", "2", onChange);
  const select = container.querySelector("select")!;
  await act(async () => {
    select.value = "kg";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(onChange).toHaveBeenCalledWith("kg", "Kg");
  await render("kg", "2", onChange);
  expect(container.querySelector("p")).toBeNull();
});
