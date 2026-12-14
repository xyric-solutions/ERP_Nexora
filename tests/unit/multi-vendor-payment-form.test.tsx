// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PurchaseDocumentForm } from "../../app/features/purchasing/components/purchase-document-form.js";

const harness = vi.hoisted(() => ({
  api: {
    getPurchaseDocument: vi.fn(),
    getPurchaseFlow: vi.fn(),
    listPurchaseDocuments: vi.fn(),
    savePurchaseDocument: vi.fn(),
    actOnPurchaseDocument: vi.fn(),
    listPurchaseProducts: vi.fn(),
    listPurchaseApprovers: vi.fn(),
    listPurchaseSuppliers: vi.fn(),
    getTaxes: vi.fn(),
  },
}));
vi.mock("@/lib/session/session-provider", () => ({
  useSession: () => ({
    api: harness.api,
    csrfToken: () => "test-csrf",
    session: {
      user: {
        id: "maker",
        roles: ["purchase_maker"],
        permissions: [
          "procurement.document.read",
          "procurement.document.create",
          "procurement.document.action",
          "procurement.document.submit",
        ],
      },
    },
  }),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root, container: HTMLDivElement;

const document_ = (id: string, supplier: string, total: string) => ({
  id,
  company_id: "company-one",
  kind: "bill",
  code: id.toUpperCase(),
  supplier_id: supplier,
  supplier_name: supplier === "vendor-a" ? "Vendor A" : "Vendor B",
  source_id: null,
  invited_supplier_ids: [],
  document_date: "2026-12-01",
  bill_date: "2026-12-01",
  due_date: "2026-12-31",
  currency: "USD",
  reference: `INV-${id}`,
  notes: "",
  lines: [],
  allocations: [],
  state: "approved",
  version: 2,
  total_amount: total,
  created_by: "maker",
  updated_by: "maker",
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
  source_code: null,
  reserved_amount: "0.00",
  events: [],
});
const bills = [
  document_("bill-a1", "vendor-a", "100.00"),
  document_("bill-a2", "vendor-a", "60.00"),
  document_("bill-b1", "vendor-b", "400.00"),
  document_("bill-b2", "vendor-b", "80.00"),
];
const voucher = () => ({
  ...document_("mvp-one", "", "500.00"),
  kind: "multi_payment",
  code: "MVP-001",
  supplier_id: null,
  supplier_name: null,
  state: "draft",
  version: 1,
  reference: "",
  allocations: [
    { bill_id: "bill-a1", amount: "100.00" },
    { bill_id: "bill-b1", amount: "400.00" },
  ],
  payment_details: {
    bank_account_id: "bank-1",
    bank_account_name: "Main USD",
    entries: [
      {
        supplier_id: "vendor-a",
        supplier_name: "Vendor A",
        supplier_code: "SUP-A",
        amount: "100.00",
        mode: "bank_transfer",
        reference: "",
        wht_rate: "0",
        additional_wht: "0.00",
      },
      {
        supplier_id: "vendor-b",
        supplier_name: "Vendor B",
        supplier_code: "SUP-B",
        amount: "400.00",
        mode: "cheque",
        reference: "CHQ-9",
        wht_rate: "10",
        additional_wht: "0.00",
        wht_tax_definition_id: "wht-10",
      },
    ],
  },
});
const options = {
  currencies: [{ code: "USD", name: "US Dollar" }],
  execution_mode: "finance_linked" as const,
  bank_accounts: [{ id: "bank-1", account_name: "Main USD", account_number_masked: null, currency: "USD" }],
  withholding_taxes: [
    { id: "wht-5", code: "WHT-5", name: "Services", rate: "5.0000", currency: null },
    { id: "wht-10", code: "WHT-10", name: "Contracts", rate: "10.0000", currency: null },
  ],
};
const A = "SUP-A · Vendor A",
  B = "SUP-B · Vendor B";

async function settle(ms = 0) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}
function element<T extends Element>(selector: string): T {
  const found = container.querySelector<T>(selector);
  if (!found) throw new Error(`Missing ${selector}`);
  return found;
}
const byLabel = <T extends Element>(label: string) => element<T>(`[aria-label="${label}"]`);
function type(label: string, value: string) {
  const input = byLabel<HTMLInputElement>(label);
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function choose(label: string, value: string) {
  const select = byLabel<HTMLSelectElement>(label);
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, value);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function press(target: Element) {
  await act(async () => (target as HTMLElement).click());
  await settle();
}
const summary = () => byLabel<HTMLElement>("Voucher summary").textContent ?? "";
const vendor = (position: number, title: string) => byLabel<HTMLElement>(`Vendor ${position}: ${title}`);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("PointerEvent", MouseEvent);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  harness.api.getPurchaseDocument.mockImplementation(async (id: string) =>
    id === "mvp-one" ? voucher() : bills.find((bill) => bill.id === id),
  );
  harness.api.listPurchaseDocuments.mockImplementation(async (query: string) => {
    const supplier = new URLSearchParams(query.slice(1)).get("supplier_id");
    return { items: bills.filter((bill) => !supplier || bill.supplier_id === supplier), next_cursor: null };
  });
  harness.api.listPurchaseApprovers.mockResolvedValue({ items: [], next_cursor: null });
  harness.api.listPurchaseSuppliers.mockResolvedValue({ items: [], next_cursor: null });
  harness.api.listPurchaseProducts.mockResolvedValue({ items: [], next_cursor: null });
  harness.api.getTaxes.mockResolvedValue({ items: [], total: 0 });
  harness.api.savePurchaseDocument.mockImplementation(async (_id: string, input: Record<string, unknown>) => ({
    record: { ...voucher(), ...input, currency: "USD", version: 2 },
  }));
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function openDraft() {
  await act(async () =>
    root.render(
      <PurchaseDocumentForm
        company="company-one"
        kind="multi_payment"
        reference="mvp-one"
        options={options}
        suppliers={[]}
        onClose={vi.fn()}
        onNavigate={vi.fn()}
      />,
    ),
  );
  await settle(260);
}

describe("Multi-vendor payment voucher form", () => {
  it("reopens a saved draft with each vendor's bills, allocations and withholding preserved", async () => {
    await openDraft();
    expect(vendor(1, A)).toBeTruthy();
    expect(vendor(2, B)).toBeTruthy();
    expect(byLabel<HTMLInputElement>("Allocate BILL-A1").value).toBe("100.00");
    expect(byLabel<HTMLInputElement>("Allocate BILL-B1").value).toBe("400.00");
    // Each card lists only its own vendor's bills.
    expect(vendor(1, A).textContent).not.toContain("BILL-B1");
    expect(vendor(2, B).textContent).not.toContain("BILL-A1");
    expect(byLabel<HTMLSelectElement>(`Withholding tax definition for ${B}`).value).toBe("wht-10");
    // A: 100 net. B: 400 − 10% = 360. Bank = 460.
    expect(summary()).toContain("Total vendor allocations500.00");
    expect(summary()).toContain("Total withholding tax40.00");
    expect(summary()).toContain("Total net bank payment460.00");
    expect(summary()).toContain("Total vendors2");
    expect(summary()).toContain("Total bills selected2");
  });

  it("collapses and reopens a vendor section without losing its allocations", async () => {
    await openDraft();
    type("Allocate BILL-A1", "40.00");
    const toggle = vendor(1, A).querySelector<HTMLButtonElement>("button[aria-expanded]")!;
    await press(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById(toggle.getAttribute("aria-controls")!)!.hidden).toBe(true);
    // Other vendors stay open and the summary still counts the collapsed vendor.
    expect(vendor(2, B).querySelector("button[aria-expanded]")!.getAttribute("aria-expanded")).toBe("true");
    expect(summary()).toContain("Total vendor allocations440.00");
    await press(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(byLabel<HTMLInputElement>("Allocate BILL-A1").value).toBe("40.00");
  });

  it("selects all, deselects all and partly allocates one vendor's bills", async () => {
    await openDraft();
    const selectAll = byLabel<HTMLElement>(`Select all outstanding bills for ${A}`);
    expect(selectAll.getAttribute("aria-checked")).toBe("mixed");
    // The saved gross is a manual amount; raise it before adding another bill.
    type(`Gross payment amount for ${A}`, "160.00");
    await press(selectAll);
    expect(byLabel<HTMLInputElement>("Allocate BILL-A2").value).toBe("60.00");
    expect(byLabel<HTMLElement>(`Select all outstanding bills for ${A}`).getAttribute("aria-checked")).toBe("true");
    type("Allocate BILL-A2", "25.00");
    expect(summary()).toContain("Total vendor allocations525.00");
    type("Allocate BILL-A2", "75.00");
    expect(vendor(1, A).textContent).toContain("Allocation exceeds the outstanding balance.");
    await press(byLabel<HTMLElement>(`Select all outstanding bills for ${A}`));
    expect(byLabel<HTMLInputElement>("Allocate BILL-A1").disabled).toBe(true);
    expect(byLabel<HTMLInputElement>("Allocate BILL-B1").value).toBe("400.00");
    await press(byLabel<HTMLElement>("Select BILL-A2"));
    expect(byLabel<HTMLElement>(`Select all outstanding bills for ${A}`).getAttribute("aria-checked")).toBe("mixed");
  });

  it("applies independent withholding per vendor and saves governed definitions", async () => {
    await openDraft();
    await press(byLabel<HTMLElement>(`Apply withholding tax for ${A}`));
    choose(`Withholding tax definition for ${A}`, "wht-5");
    expect(byLabel<HTMLInputElement>(`Withholding rate for ${A}`).value).toBe("5");
    // A: 100 − 5 = 95. B unchanged at 360.
    expect(summary()).toContain("Total withholding tax45.00");
    expect(summary()).toContain("Total net bank payment455.00");
    await press([...container.querySelectorAll("button")].find((button) => button.textContent === "Save Draft")!);
    const [, saved] = harness.api.savePurchaseDocument.mock.calls[0]!;
    expect(saved.kind).toBe("multi_payment");
    expect(saved.allocations).toEqual(voucher().allocations);
    expect(saved.payment_details.entries).toEqual([
      expect.objectContaining({ supplier_id: "vendor-a", wht_rate: "5", wht_tax_definition_id: "wht-5" }),
      expect.objectContaining({ supplier_id: "vendor-b", wht_rate: "10", wht_tax_definition_id: "wht-10" }),
    ]);
    // Turning withholding off clears only that vendor.
    await press(byLabel<HTMLElement>(`Apply withholding tax for ${A}`));
    expect(summary()).toContain("Total withholding tax40.00");
  });

  it("saves each vendor's own payment date, bank and reference, with nothing but the approver at the top", async () => {
    await openDraft();
    expect(container.textContent).not.toContain("Payment currency");
    expect(container.querySelector('[aria-label="Bank *"]')).toBeNull();
    expect(byLabel<HTMLInputElement>(`Payment reference for ${B}`).value).toBe("CHQ-9");
    type(`Payment date for ${A}`, "2026-12-03");
    type(`Payment date for ${B}`, "2026-12-08");
    type(`Payment reference for ${A}`, "TRF-1");
    await press([...container.querySelectorAll("button")].find((button) => button.textContent === "Save Draft")!);
    const [, saved] = harness.api.savePurchaseDocument.mock.calls[0]!;
    // The voucher itself takes the latest vendor payment date.
    expect(saved.document_date).toBe("2026-12-08");
    expect(saved.payment_details.entries).toEqual([
      expect.objectContaining({ bank_account_id: "bank-1", payment_date: "2026-12-03", reference: "TRF-1" }),
      expect.objectContaining({ bank_account_id: "bank-1", payment_date: "2026-12-08", reference: "CHQ-9" }),
    ]);
  });

  it("takes one payment amount first, then spreads it over the bills selected", async () => {
    await openDraft();
    const gross = () => byLabel<HTMLInputElement>(`Gross payment amount for ${A}`);
    // No bill selected: the amount can still be entered first.
    await press(byLabel<HTMLElement>("Select BILL-A1"));
    // This fixture only knows the vendor's code from its saved entry, so the title is the name alone here.
    type("Gross payment amount for Vendor A", "130.00");
    expect(byLabel<HTMLInputElement>("Gross payment amount for Vendor A").value).toBe("130.00");
    await press(byLabel<HTMLElement>("Select all outstanding bills for Vendor A"));
    expect(byLabel<HTMLInputElement>("Allocate BILL-A1").value).toBe("100.00");
    expect(byLabel<HTMLInputElement>("Allocate BILL-A2").value).toBe("30.00");
    // Changing the amount respreads it when the field is left.
    await act(async () => gross().focus());
    type(`Gross payment amount for ${A}`, "90.00");
    await act(async () => gross().blur());
    expect(byLabel<HTMLInputElement>("Allocate BILL-A1").value).toBe("90.00");
    expect(byLabel<HTMLInputElement>("Allocate BILL-A2").disabled).toBe(true);
    expect(vendor(1, A).textContent).toContain("1 bill was not selected");
    expect(byLabel<HTMLInputElement>("Allocate BILL-B1").value).toBe("400.00");
    await press([...container.querySelectorAll("button")].find((button) => button.textContent === "Save Draft")!);
    const [, saved] = harness.api.savePurchaseDocument.mock.calls[0]!;
    expect(saved.payment_details.entries[0]).toMatchObject({ supplier_id: "vendor-a", amount: "90.00" });
  });

  it("removes a vendor with its allocations and refuses to save an incomplete voucher", async () => {
    await openDraft();
    await press(byLabel<HTMLElement>("Remove vendor 1"));
    expect(container.querySelector('[aria-label="Allocate BILL-A1"]')).toBeNull();
    expect(summary()).toContain("Total vendors1");
    await press(
      [...container.querySelectorAll("button")].find((button) => button.textContent === "Add another vendor")!,
    );
    expect(
      [...container.querySelectorAll("button")].find((button) => button.textContent === "Add another vendor")?.disabled,
    ).toBe(true);
    await press([...container.querySelectorAll("button")].find((button) => button.textContent === "Save Draft")!);
    expect(harness.api.savePurchaseDocument).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Select a vendor in every vendor section");
  });
});
