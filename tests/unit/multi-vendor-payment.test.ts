import { describe, expect, it } from "vitest";
import type { PurchaseDocument, PurchasePaymentEntry } from "../../packages/contracts/src/index.js";
import {
  addBillAllocations,
  allocationError,
  entryRate,
  governedEntry,
  cardEntry,
  mergeVendorCards,
  previouslyPaid,
  removeBillAllocations,
  selectableBills,
  selectionState,
  spreadPayment,
  vendorAllocations,
  vendorCardsError,
  voucherDate,
  vendorTotals,
  voucherSummary,
} from "../../app/features/purchasing/model/multi-vendor-payment.js";

function bill(id: string, supplier: string, total: string, extra: Partial<PurchaseDocument> = {}): PurchaseDocument {
  return {
    id,
    code: id.toUpperCase(),
    kind: "bill",
    state: "approved",
    supplier_id: supplier,
    supplier_name: supplier,
    currency: "USD",
    total_amount: total,
    reserved_amount: "0.00",
    document_date: "2026-12-01",
    bill_date: "2026-12-01",
    due_date: "2026-12-31",
    reference: `INV-${id}`,
    allocations: [],
    lines: [],
    ...extra,
  } as unknown as PurchaseDocument;
}
const entry = (supplier: string, patch: Partial<PurchasePaymentEntry> = {}): PurchasePaymentEntry => ({
  supplier_id: supplier,
  amount: "0.00",
  mode: "bank_transfer",
  reference: "",
  wht_rate: "0",
  additional_wht: "0.00",
  ...patch,
});

const vendorA = [bill("a1", "vendor-a", "100.00"), bill("a2", "vendor-a", "250.00"), bill("a3", "vendor-a", "50.00")];
const vendorB = [bill("b1", "vendor-b", "400.00"), bill("b2", "vendor-b", "80.00")];
const all = [...vendorA, ...vendorB];

describe("Multi-vendor payment bill selection", () => {
  it("shows only the vendor's open bills in the bank currency and hides fully paid ones", () => {
    const paid = bill("a4", "vendor-a", "70.00", { outstanding_amount: "0" });
    const euro = bill("a5", "vendor-a", "90.00", { currency: "EUR" });
    const draft = bill("a6", "vendor-a", "90.00", { state: "draft" });
    const listed = selectableBills([...all, paid, euro, draft], "vendor-a", "USD", []);
    expect(listed.map((item) => item.id)).toEqual(["a1", "a2", "a3"]);
    expect(listed.some((item) => item.supplier_id !== "vendor-a")).toBe(false);
  });

  it("shows partly paid bills at their remaining balance", () => {
    const partial = bill("a7", "vendor-a", "300.00", { outstanding_amount: "200", reserved_amount: "50.00" });
    expect(previouslyPaid(partial)).toBe("150.00");
    const { allocations } = addBillAllocations([], [partial], [partial], null);
    expect(allocations).toEqual([{ bill_id: "a7", amount: "150.00" }]);
  });

  it("selects all, reflects some/all/none and deselects all of one vendor only", () => {
    const withB = addBillAllocations([], vendorB, [vendorB[0]!], null).allocations;
    const selected = addBillAllocations(withB, vendorA, vendorA, null).allocations;
    expect(selectionState(vendorA, selected)).toBe("all");
    expect(vendorAllocations(selected, all, "vendor-a").map((item) => item.amount)).toEqual([
      "100.00",
      "250.00",
      "50.00",
    ]);
    const cleared = removeBillAllocations(
      selected,
      vendorA.map((item) => item.id),
    );
    expect(selectionState(vendorA, cleared)).toBe("none");
    expect(cleared).toEqual(withB);
  });

  it("selects and deselects individual bills and reports a partial selection", () => {
    const one = addBillAllocations([], vendorA, [vendorA[1]!], null).allocations;
    expect(selectionState(vendorA, one)).toBe("some");
    const two = addBillAllocations(one, vendorA, [vendorA[0]!], null).allocations;
    expect(two.map((item) => item.bill_id)).toEqual(["a2", "a1"]);
    expect(removeBillAllocations(two, ["a2"]).map((item) => item.bill_id)).toEqual(["a1"]);
    // Selecting an already-selected bill never duplicates its allocation.
    expect(addBillAllocations(two, vendorA, [vendorA[0]!], null).allocations).toHaveLength(2);
  });

  it("caps new allocations by a manually entered gross payment amount", () => {
    const result = addBillAllocations([], vendorA, vendorA, "300.00");
    expect(result.capped).toBe(true);
    expect(result.allocations).toEqual([
      { bill_id: "a1", amount: "100.00" },
      { bill_id: "a2", amount: "200.00" },
    ]);
  });

  it("rejects allocations beyond the outstanding balance and invalid amounts", () => {
    const target = vendorA[0]!;
    expect(allocationError({ bill_id: "a1", amount: "100.00" }, target)).toBe("");
    expect(allocationError({ bill_id: "a1", amount: "60.00" }, target)).toBe("");
    expect(allocationError({ bill_id: "a1", amount: "100.01" }, target)).toMatch(/exceeds the outstanding/);
    expect(allocationError({ bill_id: "a1", amount: "90.00", discount: "20.00" }, target)).toMatch(/exceeds/);
    expect(allocationError({ bill_id: "a1", amount: "0" }, target)).toMatch(/greater than zero/);
    expect(allocationError({ bill_id: "a1", amount: "1.234" }, target)).toMatch(/two decimals/);
  });
});

describe("Multi-vendor payment withholding and totals", () => {
  const allocations = [
    { bill_id: "a1", amount: "100.00" },
    { bill_id: "a2", amount: "150.00" },
    { bill_id: "b1", amount: "400.00" },
  ];

  it("computes net payment without withholding when it is disabled", () => {
    const totals = vendorTotals(
      entry("vendor-a", { amount: "250.00" }),
      vendorAllocations(allocations, all, "vendor-a"),
    );
    expect(totals).toMatchObject({ allocated: "250.00", gross: "250.00", wht: "0.00", net: "250.00", advance: "0.00" });
  });

  it("applies different withholding rates per vendor and reconciles the bank payment", () => {
    const details = {
      bank_account_id: "bank",
      entries: [
        entry("vendor-a", { amount: "250.00", wht_rate: "4.5", wht_tax_definition_id: "wht-a" }),
        entry("vendor-b", { amount: "400.00", wht_rate: "10", additional_wht: "2.00" }),
      ],
    };
    const summary = voucherSummary(details, allocations, all, ["vendor-a", "vendor-b"]);
    // A: 250 − 11.25 = 238.75. B: 400 − 40 − 2 = 358. Bank = 596.75.
    expect(summary).toEqual({
      allocations: "650.00",
      gross: "650.00",
      withholding: "53.25",
      net: "596.75",
      vendors: 2,
      bills: 3,
      complete: true,
    });
  });

  it("treats gross above the allocations as a supplier advance and rejects allocations above gross", () => {
    const vendor = vendorAllocations(allocations, all, "vendor-a");
    expect(vendorTotals(entry("vendor-a", { amount: "300.00" }), vendor).advance).toBe("50.00");
    const invalid = vendorTotals(entry("vendor-a", { amount: "200.00" }), vendor);
    expect(invalid.error).toMatch(/exceed the gross amount/);
    const summary = voucherSummary(
      { bank_account_id: "bank", entries: [entry("vendor-a", { amount: "200.00" })] },
      vendor,
      all,
      ["vendor-a"],
    );
    expect(summary.complete).toBe(false);
  });

  it("uses only governed rates that fit a two-decimal percentage", () => {
    expect(entryRate("5.0000")).toBe("5");
    expect(entryRate("4.50")).toBe("4.5");
    expect(entryRate("12.125")).toBeNull();
    expect(entryRate("101")).toBeNull();
  });

  it("keeps additional withholding equal to its governed definition when the gross changes", () => {
    const taxes = [{ id: "extra", code: "WHT-X", name: "Extra", rate: "1.5", currency: null }];
    const value = governedEntry(
      entry("vendor-a", { amount: "333.33", additional_wht_tax_definition_id: "extra" }),
      taxes,
    );
    expect(value.additional_wht).toBe("5.00");
    expect(governedEntry(entry("vendor-a", { amount: "10.00", additional_wht: "1.00" }), taxes).additional_wht).toBe(
      "1.00",
    );
  });
});

describe("One payment amount spread over selected bills", () => {
  const older = bill("a1", "vendor-a", "100.00", { due_date: "2026-11-01" });
  const newer = bill("a2", "vendor-a", "60.00", { due_date: "2026-12-01" });
  it("offers the oldest due bill first and fills bills in that order", () => {
    const offered = selectableBills([newer, older], "vendor-a", "USD", []);
    expect(offered.map((item) => item.id)).toEqual(["a1", "a2"]);
    const result = addBillAllocations([], offered, offered, "130.00");
    expect(result.allocations).toEqual([
      { bill_id: "a1", amount: "100.00" },
      { bill_id: "a2", amount: "30.00" },
    ]);
    expect(result.skipped).toBe(0);
    expect(addBillAllocations([], offered, offered, "100.00")).toMatchObject({ skipped: 1 });
  });
  it("respreads a changed amount, drops unreachable bills and leaves other vendors alone", () => {
    const current = [
      { bill_id: "b1", amount: "400.00" },
      { bill_id: "a1", amount: "100.00" },
      { bill_id: "a2", amount: "60.00" },
    ];
    expect(spreadPayment(current, [older, newer], "120.00")).toEqual({
      allocations: [current[0], { bill_id: "a1", amount: "100.00" }, { bill_id: "a2", amount: "20.00" }],
      skipped: 0,
    });
    expect(spreadPayment(current, [older, newer], "50.00")).toEqual({
      allocations: [current[0], { bill_id: "a1", amount: "50.00" }],
      skipped: 1,
    });
    // More than the bills need: the remainder is the vendor's advance, never an over-allocation.
    expect(spreadPayment(current, [older, newer], "500.00").allocations).toEqual(current);
  });
});

describe("Multi-vendor payment vendor sections", () => {
  it("restores saved vendors from allocations and entries when a draft is reopened", () => {
    const cards = mergeVendorCards(
      [],
      [
        { bill_id: "b1", amount: "400.00" },
        { bill_id: "a1", amount: "100.00" },
      ],
      all,
      [
        { ...entry("vendor-a"), bank_account_id: "bank-2", payment_date: "2026-12-05", reference: "CHQ-1" },
        entry("vendor-b"),
      ],
      { bank_account_id: "bank-1", payment_date: "2026-12-01" },
    );
    expect(cards.map((card) => card.supplier_id)).toEqual(["vendor-a", "vendor-b"]);
    // Each vendor restores its own bank, date and reference; older vouchers fall back to the voucher's.
    expect(cards[0]).toMatchObject({ bank_account_id: "bank-2", payment_date: "2026-12-05", reference: "CHQ-1" });
    expect(cards[1]).toMatchObject({ bank_account_id: "bank-1", payment_date: "2026-12-01" });
    expect(voucherDate(cards, "2026-12-01")).toBe("2026-12-05");
    expect(voucherDate([], "2026-12-01")).toBe("2026-12-01");
    expect(cardEntry(entry("vendor-a"), cards[0])).toMatchObject({
      bank_account_id: "bank-2",
      payment_date: "2026-12-05",
      reference: "CHQ-1",
    });
    // Existing cards keep their order and keys; implied vendors are not duplicated.
    const kept = mergeVendorCards(
      [{ key: "k", supplier_id: "vendor-b" }],
      [{ bill_id: "a1", amount: "1.00" }],
      all,
      [],
    );
    expect(kept.map(({ key, supplier_id }) => ({ key, supplier_id }))).toEqual([
      { key: "k", supplier_id: "vendor-b" },
      { key: "vendor-vendor-a", supplier_id: "vendor-a" },
    ]);
  });

  it("blocks duplicates, empty sections, vendors without bills and single-vendor vouchers", () => {
    const allocations = [
      { bill_id: "a1", amount: "100.00" },
      { bill_id: "b1", amount: "400.00" },
    ];
    const paid = { bank_account_id: "bank-1", payment_date: "2026-12-01" };
    const valid = [
      { key: "1", supplier_id: "vendor-a", ...paid },
      { key: "2", supplier_id: "vendor-b", ...paid },
    ];
    expect(vendorCardsError([valid[0]!, { ...valid[1]!, bank_account_id: "" }], allocations, all)).toMatch(
      /bank and payment date/,
    );
    expect(vendorCardsError([valid[0]!, { ...valid[1]!, payment_date: "" }], allocations, all)).toMatch(
      /bank and payment date/,
    );
    expect(vendorCardsError(valid, allocations, all)).toBe("");
    expect(vendorCardsError([...valid, { key: "3", supplier_id: "vendor-a" }], allocations, all)).toMatch(/only once/);
    expect(vendorCardsError([...valid, { key: "3", supplier_id: "" }], allocations, all)).toMatch(/Select a vendor/);
    expect(vendorCardsError(valid, allocations.slice(0, 1), all)).toMatch(/at least one outstanding bill/);
    expect(vendorCardsError(valid.slice(0, 1), allocations.slice(0, 1), all)).toMatch(/at least two vendors/);
  });
});
