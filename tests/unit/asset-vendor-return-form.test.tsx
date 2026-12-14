// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AssetDetail, AssetEvent, AssetOptions, FixedAsset } from "@nexora/contracts";
import { AssetVendorReturnForm } from "../../app/features/fixed-assets/components/asset-vendor-return-form";
import { VendorRefundForm } from "../../app/features/fixed-assets/components/vendor-refund-form";
import {
  NO_VENDOR,
  amountText,
  loadVendorAssets,
  minorUnits,
  returnCredits,
  sumAmounts,
} from "../../app/features/fixed-assets/model/vendor-return";

const harness = vi.hoisted(() => ({
  api: {
    getFixedAsset: vi.fn(),
    getFixedAssetWorkspace: vi.fn(),
    getFixedAssetSources: vi.fn(),
    listPurchaseSuppliers: vi.fn(),
  },
  session: { user: { id: "maker", permissions: [] } },
}));
vi.mock("@/shared/ui/searchable-select", async () => ({
  SearchableSelect: (await import("./searchable-select-double.js")).SearchableSelectDouble,
}));
vi.mock("@/lib/session/session-provider", () => ({
  useSession: () => ({ api: harness.api, session: harness.session, csrfToken: () => "test-csrf" }),
}));
// jsdom has no PointerEvent, which the checkbox primitive dispatches.
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, PointerEvent: MouseEvent });

let container: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const options = {
  base_currency: "PKR",
  decimal_places: 2,
  categories: [],
  accounts: [{ id: "refund-account", code: "1190", name: "Vendor refunds", type: "asset" }],
  suppliers: [{ id: "vendor-1", code: "SUP-001", name: "Vendor A" }],
  credit_notes: [{ id: "note-1", code: "APC-001", name: "Vendor A" }],
  refund_receipts: [{ id: "receipt-1", code: "JE-1 / 2", name: "Bank" }],
} as unknown as AssetOptions;
const asset = (id: string, rest: Partial<FixedAsset> = {}) =>
  ({
    id,
    code: id.toUpperCase(),
    supplier_id: "vendor-1",
    purchase_reference: "BILL-001",
    category_name: "Computers",
    details: { name: `Laptop ${id}`, serial_number: "S1", condition: "good" },
    status: "active",
    cost: "1000.00",
    net_book_value: "800.00",
    decimal_places: 2,
    version: 3,
    last_financial_date: "2026-01-31",
    ...rest,
  }) as unknown as FixedAsset;
const detail = (id: string, source: Record<string, unknown> = {}, rest: Partial<FixedAsset> = {}) =>
  ({
    asset: asset(id, rest),
    events: [],
    source: { source_type: "purchase_invoice", currency: "PKR", purchase_document_id: "bill-1", ...source },
  }) as unknown as AssetDetail;
const returned = (id: string, amount: string) =>
  ({
    id: `return-${id}`,
    code: `RET-${id}`,
    asset_id: id,
    type: "return",
    state: "posted",
    date: "2026-02-01",
    input: { type: "return", credit_note_reference: "CN-1" },
    preview: { amount },
  }) as unknown as AssetEvent;
const refund = (id: string, amount: string, state = "posted") =>
  ({
    id: `refund-${id}-${amount}`,
    asset_id: id,
    type: "refund",
    state,
    input: { type: "refund", return_event_id: `return-${id}`, amount },
  }) as unknown as AssetEvent;
const workspace = (assets: FixedAsset[], events: AssetEvent[] = [], next: number | null = null) => ({
  assets: { items: assets, total: assets.length, next_offset: next },
  events,
  runs: [],
});

const button = (text: string) =>
  [...container.querySelectorAll("button")].find((item) => item.textContent?.trim() === text)!;
const field = (label: string) => {
  const named = container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`);
  if (named) return named;
  const target = [...container.querySelectorAll("label")].find((item) => item.textContent === label)!.htmlFor;
  return document.getElementById(target) as HTMLInputElement;
};
async function type(label: string, value: string) {
  const control = field(label);
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(control), "value")!.set!.call(control, value);
    control.dispatchEvent(new Event(control.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  });
}
const choices = (label: string) =>
  [...(field(label) as unknown as HTMLSelectElement).options].filter((item) => item.value);
const choose = (label: string, option: RegExp) =>
  type(label, choices(label).find((item) => option.test(item.textContent ?? ""))!.value);
const submit = () =>
  act(async () => {
    container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
const common = { company: "company-1", options, assets: [], busy: false };

describe("vendor return amounts", () => {
  it("keeps company precision and rejects half-typed values", () => {
    expect(minorUnits("10.5", 2)).toBe(1050n);
    expect(minorUnits("10.50000000", 2)).toBe(1050n);
    expect(minorUnits("10.555", 2)).toBeNull();
    expect(minorUnits("", 2)).toBeNull();
    expect(amountText(5n, 2)).toBe("0.05");
    expect(amountText(1050n, 0)).toBe("1050");
    expect(sumAmounts(["1", "x"], 2)).toBeNull();
  });
  it("leaves only the part of a posted return that posted refunds have not covered", () => {
    const [credit] = returnCredits(
      [asset("a")],
      [returned("a", "1000.00")],
      [refund("a", "250"), refund("a", "100", "draft")],
      2,
    );
    expect([credit!.amount, credit!.open]).toEqual([100000n, 75000n]);
  });
  it("loads every register page and picks out assets without a vendor", async () => {
    harness.api.getFixedAssetWorkspace
      .mockResolvedValueOnce(workspace([asset("a")], [], 100))
      .mockResolvedValueOnce(workspace([asset("b", { supplier_id: null })]));
    const result = await loadVendorAssets(harness.api, "company-1", NO_VENDOR);
    expect(result.assets.map((item) => item.id)).toEqual(["b"]);
    expect(harness.api.getFixedAssetWorkspace.mock.calls[1]![0]).toContain("offset=100");
  });
});

describe("Asset Return form", () => {
  const render = (props: Partial<Parameters<typeof AssetVendorReturnForm>[0]> = {}) =>
    act(async () =>
      root.render(<AssetVendorReturnForm {...common} initial={null} onCancel={vi.fn()} onSave={vi.fn()} {...props} />),
    );

  it("is laid out like a Purchase Return and cannot be saved without an asset", async () => {
    const onCancel = vi.fn();
    await render({ onCancel });
    for (const text of [
      "Asset Return · New draft · code assigned when saved",
      "Vendor and source",
      "Dates and reference",
      "Assets to return",
      "Total Return Amount",
      "Select the vendor, then add the assets you are returning.",
    ])
      expect(container.textContent).toContain(text);
    expect(button("Save Draft").disabled).toBe(true);
    await act(async () => button("Cancel asset return").click());
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("saves one return per selected asset of the same bill", async () => {
    harness.api.getFixedAssetWorkspace.mockResolvedValue(
      workspace([
        asset("a"),
        asset("b"),
        asset("c", { purchase_reference: "BILL-002" }),
        asset("d", { status: "returned" }),
      ]),
    );
    harness.api.getFixedAsset.mockImplementation(async (id: string) => detail(id));
    const onSave = vi.fn().mockResolvedValue(undefined);
    await render({ onSave });
    await choose("Vendor *", /Vendor A/);
    await choose("Add asset to return", /^A · /);
    // Picking the first asset fixes the bill, so only that bill's remaining assets are offered.
    expect(choices("Add asset to return").map((item) => item.textContent)).toEqual(["B · Laptop b"]);
    await choose("Add asset to return", /^B · /);
    await type("Line 2 return amount", "600");
    expect(container.querySelector('[aria-label="Total Return Amount"]')!.textContent).toContain("PKR 1,600.00");
    await type("Vendor credit reference *", "CN-9");
    await type("Posted credit note *", "note-1");
    await type("Reason for return / notes *", "Faulty units");
    await submit();
    const drafts = onSave.mock.calls[0]![0];
    expect(drafts.map((draft: { input: object }) => draft.input)).toMatchObject([
      { type: "return", asset_id: "a", expected_version: 3, amount: "1000.00", credit_note_item_id: "note-1" },
      { type: "return", asset_id: "b", amount: "600", credit_note_reference: "CN-9", reason: "Faulty units" },
    ]);
    expect(new Set(drafts.map((draft: { key: string }) => draft.key)).size).toBe(2);
  });

  it("keeps the unsaved assets, and their keys, when a save stops part-way", async () => {
    const onSave = vi.fn().mockImplementationOnce(async (_drafts, saved) => {
      saved("a");
      throw new Error("Connection lost");
    });
    onSave.mockResolvedValue(undefined);
    harness.api.getFixedAssetWorkspace.mockResolvedValue(workspace([asset("a"), asset("b")]));
    harness.api.getFixedAsset.mockImplementation(async (id: string) => detail(id, { source_type: "bank_payment" }));
    await render({ initial: detail("a", { source_type: "bank_payment" }), onSave });
    await choose("Add asset to return", /^B · /);
    await type("Vendor credit reference *", "CN-9");
    await type("Refund receivable account *", "refund-account");
    await type("Reason for return / notes *", "Faulty units");
    await submit();
    expect(container.querySelector('[role="alert"]')!.textContent).toBe("Connection lost");
    await submit();
    const [first, second] = onSave.mock.calls.map((call) => call[0]);
    expect(second).toHaveLength(1);
    expect(second[0]).toEqual(first[1]);
    expect(second[0].input).toMatchObject({ asset_id: "b", refund_receivable_account_id: "refund-account" });
  });

  it("opens from a Purchase Bill with its vendor and bill fixed", async () => {
    harness.api.getFixedAssetSources.mockResolvedValue({
      items: [{ purchase_document_id: "bill-1", purchase_bill_reference: "BILL-002", supplier_id: "vendor-1" }],
      next_offset: null,
    });
    harness.api.getFixedAssetWorkspace.mockResolvedValue(workspace([asset("a")]));
    await render({ purchaseBillId: "bill-1" });
    expect(field("Purchase bill *").value).toBe("BILL-002");
    expect(field("Vendor *").value).toBe("vendor-1");
    expect(field("Vendor *").disabled).toBe(true);
    // An asset from another bill is not offered.
    expect(choices("Add asset to return")).toEqual([]);
  });

  it("rejects an asset without a purchase source when opened from a Purchase Bill", async () => {
    harness.api.getFixedAssetSources.mockResolvedValue({
      items: [{ purchase_document_id: "bill-1", purchase_bill_reference: "BILL-001", supplier_id: "vendor-1" }],
      next_offset: null,
    });
    harness.api.getFixedAssetWorkspace.mockResolvedValue(workspace([asset("a")]));
    harness.api.getFixedAsset.mockResolvedValue({ ...detail("a"), source: null });

    await render({ purchaseBillId: "bill-1" });
    await choose("Add asset to return", /^A · /);

    expect(container.querySelector('[role="alert"]')?.textContent).toBe("This asset was not bought on this Purchase Bill.");
    expect(button("Save Draft").disabled).toBe(true);
  });
});

describe("Vendor Refund form", () => {
  async function open(onSave = vi.fn().mockResolvedValue(undefined)) {
    harness.api.getFixedAssetWorkspace.mockImplementation(async (query: string) =>
      workspace(
        [asset("a", { status: "returned" }), asset("b", { status: "returned" })],
        query.includes("event_type=return")
          ? [returned("a", "1000.00"), returned("b", "500.00")]
          : [refund("a", "400")],
      ),
    );
    await act(async () =>
      root.render(<VendorRefundForm {...common} initial={null} onCancel={vi.fn()} onSave={onSave} />),
    );
    await choose("Vendor *", /Vendor A/);
    return onSave;
  }

  it("is laid out like a Payment and lists the vendor's returns with open balances", async () => {
    await open();
    for (const text of ["Vendor Refund · New draft", "Refund details", "Vendor returns", "0 selected", "600.00"])
      expect(container.textContent).toContain(text);
    expect(button("Save Draft").disabled).toBe(true);
    await act(async () => field("Include RET-a").click());
    expect(field("Refund RET-a").value).toBe("600.00");
    expect(field("Refund amount *").value).toBe("600.00");
  });

  it("spreads one refund amount over the returns that are ticked", async () => {
    const onSave = await open();
    await type("Refund amount *", "700");
    await act(async () => field("Include RET-a").click());
    expect(container.textContent).toContain("Unallocated balance: 100.00");
    await type("Notes / business purpose *", "Refund received");
    await choose("Bank receipt *", /JE-1/);
    await submit();
    expect(container.querySelector('[role="alert"]')!.textContent).toContain("more than the selected returns");
    await act(async () => field("Include RET-b").click());
    expect(field("Refund RET-b").value).toBe("100.00");
    await type("Ref. No.", "TRX-7");
    await submit();
    expect(onSave.mock.calls[0]![0].map((draft: { input: object }) => draft.input)).toMatchObject([
      { type: "refund", asset_id: "a", return_event_id: "return-a", receipt_line_id: "receipt-1", amount: "600.00" },
      { asset_id: "b", return_event_id: "return-b", amount: "100.00", evidence: [{ reference: "TRX-7" }] },
    ]);
  });

  it("refuses a refund above the open balance or without a bank receipt", async () => {
    const onSave = await open();
    await act(async () => field("Include RET-a").click());
    await type("Notes / business purpose *", "Refund received");
    await submit();
    expect(container.querySelector('[role="alert"]')!.textContent).toContain("Select the bank receipt");
    await choose("Bank receipt *", /JE-1/);
    await type("Refund RET-a", "900");
    await submit();
    expect(container.querySelector('[role="alert"]')!.textContent).toContain("more than its open balance");
    expect(onSave).not.toHaveBeenCalled();
  });
});
