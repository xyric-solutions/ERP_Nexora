// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { BomTemplateSections } from "../../app/features/manufacturing/components/bom-template-sections";

vi.mock("../../app/features/manufacturing/components/manufacturing-lookup", () => ({
  ManufacturingLookup: ({ label }: { label: string }) => (
    <button type="button" aria-label={label}>
      {label}
    </button>
  ),
}));
vi.mock("../../app/features/manufacturing/components/manufacturing-unit-select", () => ({
  ManufacturingUnitSelect: ({ label }: { label: string }) => <select aria-label={label} />,
}));
vi.mock("../../app/features/manufacturing/components/material-balance", () => ({
  MaterialBalanceCell: () => <span>Raw material category</span>,
}));
vi.mock("../../app/shared/ui/work-table", () => ({
  WorkTable: ({ children }: { children: React.ReactNode }) => <table>{children}</table>,
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("keeps the BOM editor warehouse-free even for legacy warehouse-specific inputs", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <BomTemplateSections
          company="company"
          input={{
            company_id: "company",
            product_id: "finished",
            output_quantity: "1",
            notes: "",
            warehouse_id: "legacy",
            lines: [{ product_id: "raw", quantity: "2", warehouse_id: "legacy-line" }],
          }}
          change={vi.fn()}
          known={{}}
          onKnown={vi.fn()}
          disabled={false}
          existing={false}
        />,
      ),
    );
    expect(container.querySelector('[aria-label="Default material warehouse"]')).toBeNull();
    expect(container.querySelector('[aria-label="Material warehouse 1"]')).toBeNull();
    expect([...container.querySelectorAll("th")].some((item) => item.textContent === "Warehouse")).toBe(false);
    expect(container.textContent).toContain("all company warehouses");
    expect(container.querySelector('[aria-label="Component quantity 1"]')).not.toBeNull();
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});
