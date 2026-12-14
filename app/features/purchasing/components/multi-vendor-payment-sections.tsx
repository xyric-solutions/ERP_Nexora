"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown, Plus, Trash2 } from "lucide-react";
import {
  purchaseAvailableAmount,
  supplierMailingAddress,
  type ProcurementOptions,
  type PurchaseDocument,
  type PurchasePaymentDetails,
  type PurchasePaymentEntry,
  type SavePurchaseRequest,
  type Supplier,
} from "@nexora/contracts";
import { useSession } from "@/lib/session/session-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Table as NativeTable } from "@/components/ui/table";
import { purchaseError } from "../api/purchasing-api";
import { purchaseSelectClass } from "../model/purchase-workflow";
import {
  addBillAllocations,
  allocationError,
  entryRate,
  previouslyPaid,
  removeBillAllocations,
  selectableBills,
  selectionState,
  spreadPayment,
  vendorAllocations,
  vendorTotals,
  voucherSummary,
  type Allocation,
  type VendorCard,
} from "../model/multi-vendor-payment";
import { LabeledField } from "@/shared/ui/labeled-field";
import { SearchableSelect } from "@/shared/ui/searchable-select";
import { PurchaseRfqSupplier } from "./purchase-rfq-supplier";

const paymentModes = [
  ["bank_transfer", "Bank transfer"],
  ["cheque", "Cheque"],
  ["cash", "Cash"],
  ["online", "Online"],
  ["standing_order", "Standing order"],
  ["card", "Card"],
] as const;

export interface MultiVendorPaymentSectionsProps {
  company: string;
  input: SavePurchaseRequest;
  details: PurchasePaymentDetails | null;
  cards: VendorCard[];
  bills: PurchaseDocument[];
  suppliers: Supplier[];
  options: ProcurementOptions;
  manualAmounts: ReadonlySet<string>;
  disabled: boolean;
  /** Approval reserved these allocations, so bill balances already include this voucher. */
  reserved: boolean;
  onCardsChange: (cards: VendorCard[], removedSupplier?: string) => void;
  onAllocationsChange: (allocations: Allocation[]) => void;
  onEntryChange: (supplier: string, patch: Partial<PurchasePaymentEntry>) => void;
  onGrossChange: (supplier: string, manual: boolean) => void;
  onBillsLoaded: (bills: PurchaseDocument[]) => void;
}

/**
 * One collapsible section per vendor. Collapsing only hides a section: its
 * selections stay in the unsaved voucher held by the Purchase form.
 */
export function MultiVendorPaymentSections(props: MultiVendorPaymentSectionsProps) {
  const { cards, details, input, bills, disabled, onCardsChange } = props;
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const vendors = cards.map((card) => card.supplier_id).filter(Boolean);
  const summary = voucherSummary(details, input.allocations, bills, vendors);
  function setOpen(key: string, open: boolean) {
    setCollapsed((current) => {
      const next = new Set(current);
      if (open) next.delete(key);
      else next.add(key);
      return next;
    });
  }
  return (
    <section aria-label="Vendor payments" className="grid min-w-0 gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="grid gap-1">
          <h2 className="m-0 text-section leading-tight font-semibold">Vendor payments</h2>
          <p className="m-0 text-xs text-muted-foreground">
            Add each vendor, then select its outstanding bills. Every vendor keeps its own payment amount and
            withholding tax.
          </p>
        </div>
        {cards.length > 1 ? (
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setCollapsed(new Set())}>
              Expand all
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setCollapsed(new Set(cards.map((card) => card.key)))}
            >
              Collapse all
            </Button>
          </div>
        ) : null}
      </div>
      {cards.map((card, index) => (
        <VendorPaymentCard
          key={card.key}
          {...props}
          card={card}
          position={index + 1}
          open={!collapsed.has(card.key)}
          onOpenChange={(open) => setOpen(card.key, open)}
          unavailable={new Set(cards.filter((other) => other.key !== card.key).map((other) => other.supplier_id))}
        />
      ))}
      {!cards.length ? (
        <p className="m-0 rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
          No vendors added yet. Add a vendor to load its outstanding bills.
        </p>
      ) : null}
      <div>
        <Button
          type="button"
          variant="outline"
          disabled={disabled || cards.some((card) => !card.supplier_id)}
          onClick={() =>
            onCardsChange([
              ...cards,
              {
                key: `vendor-${crypto.randomUUID()}`,
                supplier_id: "",
                payment_date: new Date().toLocaleDateString("en-CA"),
              },
            ])
          }
        >
          <Plus aria-hidden="true" />
          {cards.length ? "Add another vendor" : "Add vendor"}
        </Button>
        {cards.some((card) => !card.supplier_id) ? (
          <p className="m-0 mt-1 text-xs text-muted-foreground">Select a vendor in the open section first.</p>
        ) : null}
      </div>
      <section
        aria-label="Voucher summary"
        className="grid min-w-0 gap-2 rounded-lg border border-border bg-card p-4"
        aria-live="polite"
      >
        <h3 className="m-0 text-sm font-semibold">Voucher summary · {input.currency || "currency from bank"}</h3>
        <dl className="m-0 grid grid-cols-[minmax(0,1fr)_auto] gap-x-6 gap-y-1.5 text-sm tabular-nums sm:max-w-md">
          {(
            [
              ["Total vendor allocations", summary.allocations],
              ["Total gross settlement", summary.gross],
              ["Total withholding tax", summary.withholding],
              ["Total net bank payment", summary.net],
              ["Total vendors", String(summary.vendors)],
              ["Total bills selected", String(summary.bills)],
            ] as const
          ).map(([label, value]) => (
            <div
              key={label}
              className={`col-span-2 grid grid-cols-subgrid ${label === "Total net bank payment" ? "border-t border-border pt-1.5 font-semibold" : ""}`}
            >
              <dt>{label}</dt>
              <dd className="m-0 text-right">{value}</dd>
            </div>
          ))}
        </dl>
        {!summary.complete && vendors.length ? (
          <p role="status" className="m-0 text-xs text-destructive">
            Some vendor amounts are incomplete or invalid; the totals exclude those vendors.
          </p>
        ) : null}
        <p className="m-0 text-xs text-muted-foreground">
          Net bank payment is gross settlement less withholding for each vendor. The server recalculates every amount
          when the voucher is saved, approved and posted.
        </p>
      </section>
    </section>
  );
}

function VendorPaymentCard({
  company,
  input,
  details,
  bills,
  suppliers,
  options,
  manualAmounts,
  disabled,
  reserved,
  cards,
  card,
  position,
  open,
  unavailable,
  onOpenChange,
  onCardsChange,
  onAllocationsChange,
  onEntryChange,
  onGrossChange,
  onBillsLoaded,
}: MultiVendorPaymentSectionsProps & {
  card: VendorCard;
  position: number;
  open: boolean;
  unavailable: ReadonlySet<string>;
  onOpenChange: (open: boolean) => void;
}) {
  const { api } = useSession();
  const bodyId = useId();
  const supplierId = card.supplier_id;
  const supplier = suppliers.find((item) => item.id === supplierId);
  const entry = details?.entries.find((item) => item.supplier_id === supplierId);
  const savedName =
    entry?.supplier_name ?? supplier?.name ?? bills.find((bill) => bill.supplier_id === supplierId)?.supplier_name;
  const code = entry?.supplier_code ?? supplier?.code;
  const title = supplierId ? `${code ? `${code} · ` : ""}${savedName ?? "Supplier"}` : "Select a vendor";
  const [retry, setRetry] = useState(0);
  // The result is keyed by its request, so loading and errors derive from it without resetting state in the effect.
  const requestKey = `${company}:${supplierId}:${retry}`;
  const [loaded, setLoaded] = useState<{ key: string; cursor: string | null; error: string } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const current = loaded?.key === requestKey ? loaded : null;
  const loading = (!!supplierId && !current) || loadingMore;
  const loadError = current?.error ?? "";
  useEffect(() => {
    if (!supplierId) return;
    let active = true;
    api
      .listPurchaseDocuments(
        `?${new URLSearchParams({ company_id: company, kind: "bill", state: "approved", supplier_id: supplierId, limit: "100" })}`,
      )
      .then((result) => {
        if (!active) return;
        onBillsLoaded(result.items);
        setLoaded({ key: requestKey, cursor: result.next_cursor, error: "" });
      })
      .catch((caught) => {
        if (active) setLoaded({ key: requestKey, cursor: null, error: purchaseError(caught) });
      });
    return () => {
      active = false;
    };
    // onBillsLoaded is a stable state merge in the form; reloading on its identity would refetch on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, company, supplierId, requestKey]);
  async function loadMore() {
    if (!current?.cursor) return;
    setLoadingMore(true);
    try {
      const result = await api.listPurchaseDocuments(
        `?${new URLSearchParams({ company_id: company, kind: "bill", state: "approved", supplier_id: supplierId, limit: "100", cursor: current.cursor })}`,
      );
      onBillsLoaded(result.items);
      setLoaded({ key: requestKey, cursor: result.next_cursor, error: "" });
    } catch (caught) {
      setLoaded({ key: requestKey, cursor: current.cursor, error: purchaseError(caught) });
    } finally {
      setLoadingMore(false);
    }
  }
  const allocations = supplierId ? vendorAllocations(input.allocations, bills, supplierId) : [];
  const vendorBills = supplierId ? selectableBills(bills, supplierId, input.currency, input.allocations) : [];
  const totals = vendorTotals(entry, allocations);
  const state = selectionState(vendorBills, allocations);
  const manualGross = manualAmounts.has(supplierId) ? card.amount || (entry?.amount ?? null) : null;
  const grossAtFocus = useRef("");
  const [notice, setNotice] = useState("");
  const taxes = (options.withholding_taxes ?? []).filter((tax) => !tax.currency || tax.currency === input.currency);
  const whtActive =
    !!entry &&
    (!!entry.wht_tax_definition_id ||
      !!entry.additional_wht_tax_definition_id ||
      Number(entry.wht_rate) > 0 ||
      Number(entry.additional_wht) > 0);
  const [whtEnabled, setWhtEnabled] = useState(whtActive);
  const showWht = whtEnabled || whtActive;

  function select(add: readonly PurchaseDocument[]) {
    const result = addBillAllocations(input.allocations, vendorBills, add, manualGross);
    reportSkipped(result.skipped);
    onAllocationsChange(result.allocations);
  }
  function reportSkipped(count: number) {
    setNotice(
      count
        ? `The payment amount is fully used, so ${count === 1 ? "1 bill was" : `${count} bills were`} not selected. Increase the amount to include more.`
        : "",
    );
  }
  /** After the amount changes, spread it over the bills already selected. */
  function settleGross(value: string) {
    if (value === grossAtFocus.current) return;
    if (!value.trim()) {
      onGrossChange(supplierId, false);
      updateCard({ amount: undefined });
      return;
    }
    if (!/^\d{1,12}(\.\d{1,2})?$/.test(value) || !(Number(value) > 0) || !allocations.length) return;
    const result = spreadPayment(input.allocations, vendorBills, value);
    reportSkipped(result.skipped);
    onAllocationsChange(result.allocations);
  }
  function updateAllocation(billId: string, patch: Partial<Allocation>) {
    onAllocationsChange(
      input.allocations.map((allocation) => (allocation.bill_id === billId ? { ...allocation, ...patch } : allocation)),
    );
  }
  function updateCard(patch: Partial<VendorCard>) {
    onCardsChange(cards.map((item) => (item.key === card.key ? { ...item, ...patch } : item)));
  }
  // A voucher has one currency, so every vendor's bank must match the banks already chosen.
  const banks = options.bank_accounts ?? [];
  const voucherCurrency = banks.find((bank) =>
    cards.some((other) => other.key !== card.key && other.bank_account_id === bank.id),
  )?.currency;
  const eligibleBanks = banks.filter(
    (bank) =>
      options.currencies.some((currency) => currency.code === bank.currency) &&
      (!voucherCurrency || bank.currency === voucherCurrency),
  );
  const bankOptions = [
    ...eligibleBanks.map((bank) => ({
      value: bank.id,
      label: `${bank.account_name}${bank.account_number_masked ? ` · ${bank.account_number_masked}` : ""} · ${bank.currency}`,
    })),
    ...(card.bank_account_id && !eligibleBanks.some((bank) => bank.id === card.bank_account_id)
      ? [
          {
            value: card.bank_account_id,
            label: `${entry?.bank_account_name ?? details?.bank_account_name ?? "Saved bank account"} · unavailable`,
            disabled: true,
          },
        ]
      : []),
  ];
  function changeVendor(next: string) {
    if (next === supplierId) return;
    onCardsChange(
      cards.map((item) => (item.key === card.key ? { ...item, supplier_id: next, amount: undefined } : item)),
      supplierId || undefined,
    );
    onOpenChange(true);
  }

  return (
    <section
      aria-label={`Vendor ${position}: ${title}`}
      className="min-w-0 overflow-hidden rounded-lg border border-border bg-card"
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
        <h3 className="m-0 min-w-0 grow basis-full font-normal sm:basis-0">
          <button
            type="button"
            aria-expanded={open}
            aria-controls={bodyId}
            onClick={() => onOpenChange(!open)}
            className="flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md border-0 bg-transparent p-0 text-left text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ChevronDown
              aria-hidden="true"
              className={`size-4 shrink-0 transition-transform ${open ? "" : "-rotate-90"}`}
            />
            <span className="min-w-0">
              <span className="block text-xs text-muted-foreground">Vendor {position}</span>
              <span className="block truncate text-sm font-semibold">{title}</span>
            </span>
          </button>
        </h3>
        <dl className="m-0 flex flex-wrap gap-x-5 gap-y-1 text-xs tabular-nums">
          <div>
            <dt className="text-muted-foreground">Bills</dt>
            <dd className="m-0 font-medium">{totals.bills}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Allocated</dt>
            <dd className="m-0 font-medium">{totals.allocated}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Withholding</dt>
            <dd className="m-0 font-medium">{totals.wht ?? "—"}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Net payment</dt>
            <dd className="m-0 font-semibold">{totals.net ?? "—"}</dd>
          </div>
        </dl>
        {!disabled ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={`Remove vendor ${position}`}
            onClick={() =>
              onCardsChange(
                cards.filter((item) => item.key !== card.key),
                supplierId || undefined,
              )
            }
          >
            <Trash2 aria-hidden="true" />
          </Button>
        ) : null}
      </div>
      {/* Without Tailwind preflight a display utility outranks the hidden attribute. */}
      <div
        id={bodyId}
        hidden={!open}
        className={`min-w-0 gap-4 border-t border-border p-4 ${open ? "grid" : "hidden"}`}
      >
        <fieldset disabled={disabled} className="m-0 grid min-w-0 gap-3 border-0 p-0 md:grid-cols-2 xl:grid-cols-4">
          <div className="grid min-w-0 gap-1.5 md:col-span-2">
            <span className="text-label leading-tight font-medium">Vendor {position} *</span>
            <PurchaseRfqSupplier
              company={company}
              label={`Vendor ${position} *`}
              value={supplierId}
              name={savedName ?? null}
              suppliers={suppliers}
              disabled={disabled}
              unavailable={unavailable}
              onValueChange={changeVendor}
            />
          </div>
          {supplierId ? (
            <div className="grid min-w-0 gap-1.5 md:col-span-2">
              <span className="text-label leading-tight font-medium">Mailing address</span>
              <p className="m-0 min-h-9 text-sm whitespace-pre-line text-muted-foreground">
                {entry?.mailing_address || (supplier ? supplierMailingAddress(supplier) : "") || "Not recorded"}
              </p>
            </div>
          ) : null}
        </fieldset>
        {supplierId && details ? (
          <fieldset
            disabled={disabled}
            aria-label={`Payment date and bank for ${title}`}
            className="m-0 grid min-w-0 items-start gap-3 border-0 p-0 md:grid-cols-2 xl:grid-cols-4"
          >
            <LabeledField label="Payment amount *">
              <Input
                aria-label={`Gross payment amount for ${title}`}
                inputMode="decimal"
                required
                placeholder="0.00"
                value={card.amount ?? entry?.amount ?? ""}
                onFocus={(event) => {
                  grossAtFocus.current = event.target.value;
                }}
                onChange={(event) => {
                  onGrossChange(supplierId, true);
                  updateCard({ amount: event.target.value });
                }}
                onBlur={(event) => settleGross(event.target.value)}
              />
            </LabeledField>
            <LabeledField label="Payment date *">
              <Input
                type="date"
                required
                aria-label={`Payment date for ${title}`}
                value={card.payment_date ?? ""}
                onChange={(event) => updateCard({ payment_date: event.target.value })}
              />
            </LabeledField>
            <div className="grid min-w-0 gap-1.5">
              <span className="text-label leading-tight font-medium">Bank *</span>
              <SearchableSelect
                label={`Bank for ${title}`}
                required
                disabled={disabled}
                value={card.bank_account_id ?? ""}
                placeholder="Select company bank account"
                options={bankOptions}
                onValueChange={(bank) => updateCard({ bank_account_id: bank })}
              />
            </div>
            <LabeledField label="Payment reference">
              <Input
                aria-label={`Payment reference for ${title}`}
                maxLength={128}
                value={card.reference ?? ""}
                onChange={(event) => updateCard({ reference: event.target.value })}
              />
            </LabeledField>
          </fieldset>
        ) : null}
        {supplierId ? (
          entry ? (
            <fieldset
              disabled={disabled}
              aria-label={`Payment and withholding for ${title}`}
              className="m-0 grid min-w-0 gap-3 border-0 p-0"
            >
              <div className="grid min-w-0 items-start gap-3 md:grid-cols-2 xl:grid-cols-4">
                <LabeledField label="Mode *">
                  <NativeSelect
                    aria-label={`Payment mode for ${title}`}
                    className={purchaseSelectClass}
                    value={entry.mode}
                    onChange={(event) => {
                      const mode = paymentModes.find(([value]) => value === event.target.value)?.[0];
                      if (mode) onEntryChange(supplierId, { mode });
                    }}
                  >
                    {paymentModes.map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </NativeSelect>
                </LabeledField>
                <div className="grid min-w-0 gap-1.5 self-end pb-2">
                  <label className="flex items-center gap-2 text-sm font-medium">
                    <Checkbox
                      aria-label={`Apply withholding tax for ${title}`}
                      checked={showWht}
                      onCheckedChange={(checked) => {
                        setWhtEnabled(!!checked);
                        if (!checked)
                          onEntryChange(supplierId, {
                            wht_rate: "0",
                            wht_tax_definition_id: undefined,
                            additional_wht: "0.00",
                            additional_wht_tax_definition_id: undefined,
                          });
                      }}
                    />
                    Apply withholding tax
                  </label>
                </div>
              </div>
              {showWht ? (
                <div className="grid min-w-0 items-start gap-3 rounded-lg border border-border p-3 md:grid-cols-2 xl:grid-cols-4">
                  <LabeledField label="Withholding tax">
                    <NativeSelect
                      aria-label={`Withholding tax definition for ${title}`}
                      className={purchaseSelectClass}
                      value={entry.wht_tax_definition_id ?? ""}
                      onChange={(event) => {
                        const tax = taxes.find((item) => item.id === event.target.value);
                        onEntryChange(
                          supplierId,
                          tax
                            ? { wht_tax_definition_id: tax.id, wht_rate: entryRate(tax.rate) ?? entry.wht_rate }
                            : { wht_tax_definition_id: undefined },
                        );
                      }}
                    >
                      <option value="">
                        {taxes.length ? "Select withholding tax" : "No withholding tax configured"}
                      </option>
                      {taxes.map((tax) => (
                        <option key={tax.id} value={tax.id} disabled={entryRate(tax.rate) === null}>
                          {tax.code} · {tax.name} · {tax.rate}%
                        </option>
                      ))}
                      {entry.wht_tax_definition_id && !taxes.some((tax) => tax.id === entry.wht_tax_definition_id) ? (
                        <option value={entry.wht_tax_definition_id} disabled>
                          Saved definition · unavailable
                        </option>
                      ) : null}
                    </NativeSelect>
                  </LabeledField>
                  <LabeledField label="Rate (%)">
                    <Input
                      aria-label={`Withholding rate for ${title}`}
                      inputMode="decimal"
                      readOnly={!!entry.wht_tax_definition_id}
                      value={entry.wht_rate}
                      onChange={(event) => onEntryChange(supplierId, { wht_rate: event.target.value })}
                    />
                  </LabeledField>
                  <LabeledField label="Additional withholding tax">
                    <NativeSelect
                      aria-label={`Additional withholding definition for ${title}`}
                      className={purchaseSelectClass}
                      value={entry.additional_wht_tax_definition_id ?? ""}
                      onChange={(event) =>
                        onEntryChange(
                          supplierId,
                          event.target.value
                            ? { additional_wht_tax_definition_id: event.target.value }
                            : { additional_wht_tax_definition_id: undefined, additional_wht: "0.00" },
                        )
                      }
                    >
                      <option value="">None</option>
                      {taxes.map((tax) => (
                        <option key={tax.id} value={tax.id} disabled={tax.id === entry.wht_tax_definition_id}>
                          {tax.code} · {tax.name} · {tax.rate}%
                        </option>
                      ))}
                    </NativeSelect>
                  </LabeledField>
                  <LabeledField label="Additional amount">
                    <Input
                      aria-label={`Additional withholding amount for ${title}`}
                      inputMode="decimal"
                      readOnly={!!entry.additional_wht_tax_definition_id}
                      value={entry.additional_wht}
                      onChange={(event) => onEntryChange(supplierId, { additional_wht: event.target.value })}
                    />
                  </LabeledField>
                  {!entry.wht_tax_definition_id && Number(entry.wht_rate) > 0 ? (
                    <p className="m-0 text-xs text-muted-foreground md:col-span-2 xl:col-span-4">
                      Without a governed definition, Finance must map this rate to a withholding definition before
                      posting.
                    </p>
                  ) : null}
                </div>
              ) : null}
              <div
                className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 rounded-lg bg-accent px-4 py-3 text-sm tabular-nums"
                aria-live="polite"
              >
                <span>Allocated: {totals.allocated}</span>
                <span>Withholding: {totals.wht ?? "—"}</span>
                {totals.advance && totals.advance !== "0.00" ? (
                  <span>Unallocated advance: {totals.advance}</span>
                ) : null}
                <span className="font-semibold">
                  Net payment: {totals.net ?? "—"} {input.currency}
                </span>
                {totals.error ? (
                  <span role="alert" className="text-destructive">
                    {totals.error}
                  </span>
                ) : null}
              </div>
            </fieldset>
          ) : (
            <p className="m-0 text-sm text-muted-foreground">
              {details
                ? "Enter the payment amount, then select the bills it pays. The amount fills the oldest bills first."
                : "Bank and withholding details were not recorded on this instruction."}
            </p>
          )
        ) : null}
        {supplierId ? (
          <section aria-label={`Outstanding bills for ${title}`} className="grid min-w-0 gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="m-0 text-sm font-semibold">Outstanding bills</h4>
              <Badge variant="outline" aria-live="polite">
                {allocations.length} of {vendorBills.length} selected
              </Badge>
            </div>
            {/* eslint-disable jsx-a11y/no-noninteractive-tabindex -- WCAG 2.1.1: labelled scroll regions need keyboard focus. */}
            <div
              role="region"
              aria-label={`Outstanding bills table for ${title}`}
              tabIndex={0}
              className="overflow-x-auto rounded-md border border-border outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {/* eslint-enable jsx-a11y/no-noninteractive-tabindex */}
              <fieldset disabled={disabled} className="m-0 min-w-0 border-0 p-0">
                <NativeTable className="w-full min-w-[960px] border-collapse text-sm">
                  <thead className="bg-muted text-left">
                    <tr>
                      <th scope="col" className="w-10 px-3 py-2">
                        <Checkbox
                          aria-label={`Select all outstanding bills for ${title}`}
                          disabled={!vendorBills.length || !input.currency}
                          checked={state === "all"}
                          indeterminate={state === "some"}
                          onCheckedChange={() =>
                            state === "all"
                              ? onAllocationsChange(
                                  removeBillAllocations(
                                    input.allocations,
                                    vendorBills.map((bill) => bill.id),
                                  ),
                                )
                              : select(vendorBills)
                          }
                        />
                      </th>
                      {[
                        "Bill No.",
                        "Supplier invoice",
                        "Bill date",
                        "Due date",
                        "Bill amount",
                        reserved ? "Paid or reserved" : "Previously paid",
                        "Outstanding",
                        "Discount",
                        "Current allocation",
                      ].map((label) => (
                        <th key={label} scope="col" className="whitespace-nowrap px-3 py-2 font-medium">
                          {label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {vendorBills.map((bill) => {
                      const allocation = allocations.find((item) => item.bill_id === bill.id);
                      const problem = allocation && !reserved ? allocationError(allocation, bill) : "";
                      return (
                        <tr
                          key={bill.id}
                          data-selected={allocation ? "true" : undefined}
                          className="border-t border-border data-[selected=true]:[&>td]:bg-accent!"
                        >
                          <td className="px-3 py-2">
                            <Checkbox
                              aria-label={`Select ${bill.code}`}
                              checked={!!allocation}
                              onCheckedChange={(checked) =>
                                checked
                                  ? select([bill])
                                  : onAllocationsChange(removeBillAllocations(input.allocations, [bill.id]))
                              }
                            />
                          </td>
                          <td className="whitespace-nowrap px-3 py-2 font-medium">{bill.code}</td>
                          <td className="px-3 py-2">{bill.reference || "—"}</td>
                          <td className="whitespace-nowrap px-3 py-2">{bill.bill_date ?? bill.document_date}</td>
                          <td className="whitespace-nowrap px-3 py-2">{bill.due_date ?? "—"}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{bill.total_amount}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{previouslyPaid(bill)}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{purchaseAvailableAmount(bill)}</td>
                          <td className="px-3 py-2">
                            <Input
                              className="min-w-24"
                              aria-label={`Discount ${bill.code}`}
                              inputMode="decimal"
                              disabled={!allocation}
                              value={allocation?.discount ?? (allocation ? "0.00" : "")}
                              onChange={(event) => updateAllocation(bill.id, { discount: event.target.value })}
                            />
                          </td>
                          <td className="px-3 py-2">
                            <Input
                              className="min-w-28"
                              aria-label={`Allocate ${bill.code}`}
                              aria-invalid={problem ? true : undefined}
                              aria-describedby={problem ? `${bodyId}-${bill.id}-error` : undefined}
                              inputMode="decimal"
                              disabled={!allocation}
                              value={allocation?.amount ?? ""}
                              onChange={(event) => updateAllocation(bill.id, { amount: event.target.value })}
                            />
                            {problem ? (
                              <span id={`${bodyId}-${bill.id}-error`} className="mt-1 block text-xs text-destructive">
                                {problem}
                              </span>
                            ) : null}
                          </td>
                        </tr>
                      );
                    })}
                    {!vendorBills.length ? (
                      <tr>
                        <td colSpan={10} className="px-3 py-6 text-center text-muted-foreground">
                          {loading
                            ? "Loading outstanding bills…"
                            : !input.currency
                              ? "Select this vendor's bank first to show bills in its currency."
                              : `No outstanding ${input.currency} bills for this vendor.`}
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </NativeTable>
              </fieldset>
            </div>
            {loadError ? (
              <p role="alert" className="m-0 text-sm text-destructive">
                {loadError}{" "}
                <Button type="button" variant="link" onClick={() => setRetry((value) => value + 1)}>
                  Retry loading bills
                </Button>
              </p>
            ) : null}
            {current?.cursor ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="w-fit"
                disabled={loading}
                onClick={() => void loadMore()}
              >
                {loading ? "Loading bills…" : "Load more bills"}
              </Button>
            ) : null}
            {notice ? (
              <p role="status" className="m-0 text-sm text-muted-foreground">
                {notice}
              </p>
            ) : null}
            <p className="m-0 text-xs text-muted-foreground">
              Fully paid bills are hidden; partly paid bills show only their remaining balance. Edit Current allocation
              for a partial payment.
            </p>
          </section>
        ) : null}
      </div>
    </section>
  );
}
