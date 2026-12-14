import {
  calculateTax,
  money,
  paymentTotals,
  purchaseAvailableAmount,
  scaled,
  type ProcurementOptions,
  type PurchaseDocument,
  type PurchasePaymentDetails,
  type PurchasePaymentEntry,
  type SavePurchaseRequest,
} from "@nexora/contracts";

/**
 * Multi-vendor payment voucher helpers. They only shape the draft being edited;
 * the procurement API recalculates and validates every amount before saving,
 * approval and Finance posting.
 */
export type Allocation = SavePurchaseRequest["allocations"][number];
export type WithholdingTax = NonNullable<ProcurementOptions["withholding_taxes"]>[number];
export interface VendorCard {
  key: string;
  supplier_id: string;
  bank_account_id?: string | undefined;
  payment_date?: string | undefined;
  reference?: string | undefined;
  /** Gross amount entered for the vendor, before or after its bills are selected. */
  amount?: string | undefined;
}

/** The voucher date is its latest vendor payment date, so nothing is dated before it is paid. */
export function voucherDate(cards: readonly VendorCard[], fallback: string): string {
  return (
    cards.reduce((latest, card) => ((card.payment_date ?? "") > latest ? card.payment_date! : latest), "") || fallback
  );
}

/** Saves entries in the order the vendors appear, so a reopened voucher keeps that order. */
export function inVendorOrder(
  entries: readonly PurchasePaymentEntry[],
  cards: readonly VendorCard[],
): PurchasePaymentEntry[] {
  const position = new Map(cards.map((card, index) => [card.supplier_id, index]));
  return [...entries].sort(
    (a, b) => (position.get(a.supplier_id) ?? cards.length) - (position.get(b.supplier_id) ?? cards.length),
  );
}

/** Applies a vendor section's bank, date and reference to that vendor's payment entry. */
export function cardEntry(entry: PurchasePaymentEntry, card: VendorCard | undefined): PurchasePaymentEntry {
  if (!card) return entry;
  return {
    ...entry,
    ...(card.bank_account_id ? { bank_account_id: card.bank_account_id } : {}),
    ...(card.payment_date ? { payment_date: card.payment_date } : {}),
    reference: card.reference ?? entry.reference,
  };
}

function amountOf(value: string | undefined): bigint {
  try {
    return scaled(value ?? "0", 2);
  } catch {
    return 0n;
  }
}

/** A governed rate fits the entry's two-decimal percentage, or the definition cannot be used here. */
export function entryRate(rate: string): string | null {
  const match = /^(\d{1,3})(?:\.(\d+))?$/.exec(rate.trim());
  if (!match) return null;
  const fraction = (match[2] ?? "").replace(/0+$/, "");
  if (fraction.length > 2) return null;
  const value = fraction ? `${Number(match[1])}.${fraction}` : String(Number(match[1]));
  return Number(value) <= 100 ? value : null;
}

/** Keeps additional withholding equal to its governed definition whenever the gross changes. */
export function governedEntry(entry: PurchasePaymentEntry, taxes: readonly WithholdingTax[]): PurchasePaymentEntry {
  const additional = entry.additional_wht_tax_definition_id
    ? taxes.find((tax) => tax.id === entry.additional_wht_tax_definition_id)
    : undefined;
  if (!additional) return entry;
  try {
    return { ...entry, additional_wht: calculateTax(entry.amount, additional.rate, 2) };
  } catch {
    return entry;
  }
}

export function billSupplier(bills: readonly PurchaseDocument[], billId: string) {
  return bills.find((bill) => bill.id === billId)?.supplier_id ?? null;
}

export function vendorAllocations(
  allocations: readonly Allocation[],
  bills: readonly PurchaseDocument[],
  supplier: string,
) {
  return allocations.filter((allocation) => billSupplier(bills, allocation.bill_id) === supplier);
}

export function allocatedTotal(allocations: readonly Allocation[]): string {
  return money(allocations.reduce((sum, allocation) => sum + amountOf(allocation.amount), 0n));
}

/** Previously settled or reserved by other approved payment instructions. */
export function previouslyPaid(bill: PurchaseDocument): string {
  const paid = amountOf(bill.total_amount) - amountOf(purchaseAvailableAmount(bill));
  return money(paid > 0n ? paid : 0n);
}

/**
 * Bills a vendor card offers: approved, same supplier and currency, and with an
 * open balance. Bills already allocated in this voucher stay visible to edit.
 */
export function selectableBills(
  bills: readonly PurchaseDocument[],
  supplier: string,
  currency: string,
  allocations: readonly Allocation[],
): PurchaseDocument[] {
  const allocated = new Set(allocations.map((allocation) => allocation.bill_id));
  const seen = new Set<string>();
  const oldest = (bill: PurchaseDocument) => bill.due_date ?? bill.bill_date ?? bill.document_date;
  const offered = bills.filter((bill) => {
    if (seen.has(bill.id)) return false;
    seen.add(bill.id);
    if (bill.kind !== "bill" || bill.state !== "approved" || bill.supplier_id !== supplier) return false;
    if (allocated.has(bill.id)) return true;
    return bill.currency === currency && purchaseAvailableAmount(bill) !== "0.00";
  });
  // Oldest due first: one payment amount settles bills in this order.
  return offered.sort((a, b) => (oldest(a) < oldest(b) ? -1 : oldest(a) > oldest(b) ? 1 : 0));
}

export function selectionState(bills: readonly PurchaseDocument[], allocations: readonly Allocation[]) {
  const selected = bills.filter((bill) => allocations.some((allocation) => allocation.bill_id === bill.id)).length;
  return selected === 0 ? "none" : selected === bills.length ? "all" : "some";
}

/**
 * Adds bills at their open balance. When the vendor's gross payment was entered
 * manually, new allocations are capped by the gross still unallocated.
 */
export function addBillAllocations(
  allocations: readonly Allocation[],
  vendorBills: readonly PurchaseDocument[],
  add: readonly PurchaseDocument[],
  manualGross: string | null,
): { allocations: Allocation[]; capped: boolean; skipped: number } {
  const next = [...allocations];
  let remaining =
    manualGross === null
      ? null
      : amountOf(manualGross) -
        next
          .filter((allocation) => vendorBills.some((bill) => bill.id === allocation.bill_id))
          .reduce((sum, allocation) => sum + amountOf(allocation.amount), 0n);
  let capped = false,
    skipped = 0;
  for (const bill of add) {
    if (next.some((allocation) => allocation.bill_id === bill.id)) continue;
    let amount = amountOf(purchaseAvailableAmount(bill));
    if (amount <= 0n) continue;
    if (remaining !== null) {
      if (remaining <= 0n) {
        capped = true;
        skipped += 1;
        continue;
      }
      if (remaining < amount) {
        amount = remaining;
        capped = true;
      }
      remaining -= amount;
    }
    next.push({ bill_id: bill.id, amount: money(amount) });
  }
  return { allocations: next, capped, skipped };
}

/**
 * Spreads one vendor payment amount over that vendor's selected bills, oldest
 * first. The last bill may be partly paid; bills the amount cannot reach are
 * deselected. Any amount left over stays as the vendor's unallocated advance.
 */
export function spreadPayment(
  allocations: readonly Allocation[],
  vendorBills: readonly PurchaseDocument[],
  gross: string,
): { allocations: Allocation[]; skipped: number } {
  const mine = new Map(allocations.map((allocation) => [allocation.bill_id, allocation]));
  const vendor = new Set(vendorBills.map((bill) => bill.id));
  let remaining = amountOf(gross),
    skipped = 0;
  const spread = new Map<string, Allocation>();
  for (const bill of vendorBills) {
    const current = mine.get(bill.id);
    if (!current) continue;
    const open = amountOf(purchaseAvailableAmount(bill)) - amountOf(current.discount);
    const amount = open < remaining ? open : remaining;
    if (amount <= 0n) {
      skipped += 1;
      continue;
    }
    remaining -= amount;
    spread.set(bill.id, { ...current, amount: money(amount) });
  }
  return {
    allocations: allocations.flatMap((allocation) =>
      vendor.has(allocation.bill_id) ? (spread.get(allocation.bill_id) ?? []) : [allocation],
    ),
    skipped,
  };
}

export function removeBillAllocations(allocations: readonly Allocation[], remove: readonly string[]): Allocation[] {
  const ids = new Set(remove);
  return allocations.filter((allocation) => !ids.has(allocation.bill_id));
}

/** The allocation is a positive amount that, with its discount, stays within the bill's open balance. */
export function allocationError(allocation: Allocation, bill: PurchaseDocument | undefined): string {
  let amount: bigint, discount: bigint;
  try {
    amount = scaled(allocation.amount, 2);
    discount = scaled(allocation.discount ?? "0", 2);
  } catch {
    return "Enter a valid amount with up to two decimals.";
  }
  if (amount <= 0n) return "Enter an amount greater than zero.";
  if (bill && amount + discount > amountOf(purchaseAvailableAmount(bill)))
    return "Allocation exceeds the outstanding balance.";
  return "";
}

export interface VendorTotals {
  allocated: string;
  bills: number;
  gross: string | null;
  wht: string | null;
  net: string | null;
  advance: string | null;
  error: string;
}

export function vendorTotals(
  entry: PurchasePaymentEntry | undefined,
  allocations: readonly Allocation[],
): VendorTotals {
  const allocated = allocatedTotal(allocations);
  if (!entry)
    return { allocated, bills: allocations.length, gross: null, wht: null, net: null, advance: null, error: "" };
  try {
    const totals = paymentTotals(entry, allocated);
    return {
      allocated,
      bills: allocations.length,
      gross: totals.gross,
      wht: money(scaled(totals.wht, 2) + scaled(totals.additional_wht, 2)),
      net: totals.net,
      advance: totals.unallocated,
      error: "",
    };
  } catch (caught) {
    return {
      allocated,
      bills: allocations.length,
      gross: null,
      wht: null,
      net: null,
      advance: null,
      error: caught instanceof Error ? caught.message : "Enter valid payment amounts.",
    };
  }
}

export interface VoucherSummary {
  allocations: string;
  gross: string;
  withholding: string;
  net: string;
  vendors: number;
  bills: number;
  complete: boolean;
}

/** Bank payment = Σ vendor net; vendor net = gross − withholding; gross = allocations + any advance. */
export function voucherSummary(
  details: PurchasePaymentDetails | null,
  allocations: readonly Allocation[],
  bills: readonly PurchaseDocument[],
  vendors: readonly string[],
): VoucherSummary {
  let gross = 0n,
    withholding = 0n,
    net = 0n,
    complete = true;
  for (const supplier of vendors) {
    const entry = details?.entries.find((item) => item.supplier_id === supplier);
    const totals = vendorTotals(entry, vendorAllocations(allocations, bills, supplier));
    if (!totals.gross || !totals.wht || !totals.net) {
      complete = false;
      continue;
    }
    gross += scaled(totals.gross, 2);
    withholding += scaled(totals.wht, 2);
    net += scaled(totals.net, 2);
  }
  return {
    allocations: allocatedTotal(allocations),
    gross: money(gross),
    withholding: money(withholding),
    net: money(net),
    vendors: vendors.length,
    bills: allocations.length,
    complete,
  };
}

/** Saved vendors first (in card order), then any supplier only present through its allocations. */
export function mergeVendorCards(
  cards: readonly VendorCard[],
  allocations: readonly Allocation[],
  bills: readonly PurchaseDocument[],
  entries: readonly PurchasePaymentEntry[],
  voucher: { bank_account_id?: string | undefined; payment_date?: string | undefined } = {},
): VendorCard[] {
  const result = [...cards];
  const present = new Set(cards.map((card) => card.supplier_id).filter(Boolean));
  const implied = [
    ...entries.map((entry) => entry.supplier_id),
    ...allocations.map((allocation) => billSupplier(bills, allocation.bill_id)),
  ];
  for (const supplier of implied) {
    if (!supplier || present.has(supplier)) continue;
    present.add(supplier);
    const entry = entries.find((item) => item.supplier_id === supplier);
    result.push({
      key: `vendor-${supplier}`,
      supplier_id: supplier,
      bank_account_id: entry?.bank_account_id ?? voucher.bank_account_id,
      payment_date: entry?.payment_date ?? voucher.payment_date,
      reference: entry?.reference ?? "",
    });
  }
  return result;
}

/** A complete voucher names each vendor once and allocates at least one bill to each. */
export function vendorCardsError(
  cards: readonly VendorCard[],
  allocations: readonly Allocation[],
  bills: readonly PurchaseDocument[],
): string {
  if (cards.some((card) => !card.supplier_id))
    return "Select a vendor in every vendor section, or remove the empty section.";
  const ids = cards.map((card) => card.supplier_id);
  if (new Set(ids).size !== ids.length) return "Each vendor can appear only once in a payment voucher.";
  if (cards.some((card) => !card.bank_account_id || !card.payment_date))
    return "Select the bank and payment date for every vendor.";
  if (cards.some((card) => !vendorAllocations(allocations, bills, card.supplier_id).length))
    return "Select at least one outstanding bill for every vendor, or remove that vendor.";
  if (cards.length < 2) return "A multi-vendor payment requires at least two vendors.";
  return "";
}
