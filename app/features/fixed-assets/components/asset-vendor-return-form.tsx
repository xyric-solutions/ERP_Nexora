"use client";
import { useEffect, useState, type FormEvent } from "react";
import { Trash2 } from "lucide-react";
import { assetEventInputSchema, type AssetDetail, type FixedAsset } from "@nexora/contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table as NativeTable } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { useSession } from "@/lib/session/session-provider";
import { AlignedField as Field, AlignedRow } from "@/shared/ui/aligned-field";
import { LabeledField } from "@/shared/ui/labeled-field";
import { SearchableSelect } from "@/shared/ui/searchable-select";
import { TransactionCurrencyField } from "@/shared/ui/transaction-currency-field";
import { WorkForm } from "@/shared/ui/work-form";
import { Select, moneyLabel, today } from "./asset-fields";
import { VendorDocumentHeader } from "./vendor-document-header";
import { draftError, useDraftKeys, useVendorAddress, type VendorDocumentProps } from "./use-vendor-document";
import {
  DIRECT_PURCHASE,
  NO_VENDOR,
  amountText,
  loadVendorAssets,
  minorUnits,
  purchaseKey,
  returnable,
  sumAmounts,
  vendorChoices,
} from "../model/vendor-return";

const conditions = ["new", "good", "fair", "damaged", "missing"].map((id) => ({
  id,
  name: id[0]!.toUpperCase() + id.slice(1),
}));
interface ReturnLine {
  detail: AssetDetail;
  condition: string;
  amount: string;
}
const newLine = (detail: AssetDetail): ReturnLine => {
  const { asset } = detail,
    cost = minorUnits(asset.cost, asset.decimal_places);
  return {
    detail,
    condition: asset.details.condition,
    amount: cost === null ? "" : amountText(cost, asset.decimal_places),
  };
};

/**
 * Asset Return entry laid out like Purchase Return: vendor, bill, then the assets going back.
 * Each asset keeps its own lifecycle draft, so validation, approval and posting rules are unchanged.
 */
export function AssetVendorReturnForm({
  company,
  options,
  assets,
  initial,
  purchaseBillId,
  busy,
  onCancel,
  onSave,
  onDirtyChange,
}: VendorDocumentProps & { initial: AssetDetail | null; purchaseBillId?: string }) {
  const { api } = useSession();
  const dp = options.decimal_places,
    startAsset = initial && returnable(initial.asset) ? initial : null;
  const [vendor, setVendor] = useState(startAsset ? (startAsset.asset.supplier_id ?? NO_VENDOR) : ""),
    [bill, setBill] = useState(startAsset ? purchaseKey(startAsset.asset) : ""),
    [lines, setLines] = useState<ReturnLine[]>(startAsset ? [newLine(startAsset)] : []),
    [loaded, setLoaded] = useState<{ vendor: string; assets: FixedAsset[] } | null>(null),
    [billLoading, setBillLoading] = useState(!!purchaseBillId),
    [adding, setAdding] = useState(false),
    [date, setDate] = useState(today()),
    [creditReference, setCreditReference] = useState(""),
    [creditNote, setCreditNote] = useState(""),
    [receivable, setReceivable] = useState(""),
    [expectedRefund, setExpectedRefund] = useState(""),
    [reason, setReason] = useState(""),
    [evidence, setEvidence] = useState(""),
    [error, setError] = useState("");
  const { keyFor, touch } = useDraftKeys(onDirtyChange);
  const address = useVendorAddress(company, vendor, options);

  useEffect(() => {
    if (!purchaseBillId) return;
    let cancelled = false;
    api
      .getFixedAssetSources("?" + new URLSearchParams({ company_id: company, source_id: purchaseBillId, limit: "100" }))
      .then((result) => {
        if (cancelled) return;
        const source = result.items.find((item) => item.purchase_document_id === purchaseBillId);
        if (source?.purchase_bill_reference) {
          setVendor(source.supplier_id ?? NO_VENDOR);
          setBill(source.purchase_bill_reference);
        } else setError("This Purchase Bill has no posted asset purchase yet, so there is nothing to return.");
      })
      .catch((caught) => {
        if (!cancelled) setError(draftError(caught));
      })
      .finally(() => {
        if (!cancelled) setBillLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [api, company, purchaseBillId]);
  useEffect(() => {
    if (!vendor) return;
    let cancelled = false;
    loadVendorAssets(api, company, vendor)
      .then((result) => {
        if (!cancelled) setLoaded({ vendor, assets: result.assets });
      })
      .catch((caught) => {
        if (cancelled) return;
        setLoaded({ vendor, assets: [] });
        setError(draftError(caught));
      });
    return () => {
      cancelled = true;
    };
  }, [api, company, vendor]);

  const vendorAssets = loaded?.vendor === vendor ? loaded.assets.filter(returnable) : [],
    loading = billLoading || (!!vendor && loaded?.vendor !== vendor),
    bills = [...new Set([...(bill ? [bill] : []), ...vendorAssets.map(purchaseKey)])],
    choices = vendorAssets.filter(
      (asset) => (!bill || purchaseKey(asset) === bill) && !lines.some((line) => line.detail.asset.id === asset.id),
    ),
    source = lines[0]?.detail.source,
    currency = options.base_currency,
    // Invoice and foreign-currency purchases must be corrected by Accounting's own supplier credit note.
    creditNoteRequired = !!source && (source.source_type === "purchase_invoice" || source.currency !== currency),
    earliest = lines.reduce(
      (latest, { detail }) => (detail.asset.last_financial_date > latest ? detail.asset.last_financial_date : latest),
      "",
    );
  const total = (pick: (line: ReturnLine) => string) => {
    const value = sumAmounts(lines.map(pick), dp);
    return value === null ? "—" : `${currency} ${moneyLabel(amountText(value, dp), dp)}`;
  };

  function clearLines() {
    setLines([]);
    setCreditNote("");
    setReceivable("");
    setError("");
  }
  async function addAsset(id: string) {
    if (!id || adding) return;
    setAdding(true);
    setError("");
    try {
      const detail = await api.getFixedAsset(id, company);
      if (purchaseBillId && detail.source?.purchase_document_id !== purchaseBillId)
        throw new Error("This asset was not bought on this Purchase Bill.");
      touch();
      setBill(purchaseKey(detail.asset));
      setLines((current) =>
        current.some((line) => line.detail.asset.id === id) ? current : [...current, newLine(detail)],
      );
    } catch (caught) {
      setError(draftError(caught));
    } finally {
      setAdding(false);
    }
  }
  function updateLine(id: string, patch: Partial<Pick<ReturnLine, "amount" | "condition">>) {
    setLines((current) => current.map((line) => (line.detail.asset.id === id ? { ...line, ...patch } : line)));
  }
  function removeLine(id: string) {
    setLines((current) => current.filter((line) => line.detail.asset.id !== id));
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    try {
      const drafts = lines.map(({ detail: { asset }, condition, amount }) => ({
        key: keyFor(asset.id),
        input: assetEventInputSchema.parse({
          type: "return",
          company_id: company,
          asset_id: asset.id,
          expected_version: asset.version,
          date,
          reason,
          evidence: evidence
            .split("\n")
            .filter((reference) => reference.trim())
            .map((reference) => ({ reference, description: "" })),
          amount,
          condition,
          credit_note_reference: creditReference,
          ...(creditNote ? { credit_note_item_id: creditNote } : {}),
          ...(receivable ? { refund_receivable_account_id: receivable } : {}),
          ...(expectedRefund ? { expected_refund_date: expectedRefund } : {}),
        }),
      }));
      await onSave(drafts, removeLine);
    } catch (caught) {
      setError(draftError(caught));
    }
  }

  return (
    <WorkForm
      aria-label="Asset Return form"
      aria-busy={busy}
      onSubmit={(event) => void submit(event)}
      onChangeCapture={touch}
      className="grid min-w-0 gap-3"
    >
      <VendorDocumentHeader label="Asset Return" busy={busy} ready={lines.length > 0} onCancel={onCancel} />
      <section
        aria-label="Asset return details"
        className="min-w-0 overflow-hidden rounded-xl border border-border bg-card"
      >
        <div className="grid min-w-0 divide-y divide-border lg:grid-cols-5 lg:divide-y-0">
          <fieldset
            aria-label="Return vendor and source"
            disabled={busy}
            className="m-0 grid min-w-0 content-start gap-3 border-0 bg-muted/30 p-4 lg:col-span-2 lg:border-r lg:border-solid lg:border-border"
          >
            <h2 className="m-0 mb-1 text-section leading-tight font-semibold">Vendor and source</h2>
            <AlignedRow label="Vendor *">
              <SearchableSelect
                label="Vendor *"
                required
                value={vendor}
                placeholder={billLoading ? "Loading the bill…" : "Select vendor"}
                searchLabel="Search vendors"
                disabled={busy || !!purchaseBillId}
                options={vendorChoices(options, [...assets, ...(startAsset ? [startAsset.asset] : [])])}
                onValueChange={(value) => {
                  touch();
                  setVendor(value);
                  setBill("");
                  clearLines();
                }}
              />
            </AlignedRow>
            <Field label="Mailing address">
              <Textarea readOnly rows={3} className="min-h-20! resize-y" value={address} />
            </Field>
            <AlignedRow label="Purchase bill *">
              <SearchableSelect
                label="Purchase bill *"
                required
                value={bill}
                placeholder={vendor ? "Select a purchase bill" : "Select the vendor first"}
                searchLabel="Search purchase bills"
                loading={loading}
                disabled={busy || !vendor || !!purchaseBillId}
                options={bills.map((value) => ({
                  value,
                  label: value === DIRECT_PURCHASE ? "Direct bank purchase (no bill)" : value,
                }))}
                onValueChange={(value) => {
                  touch();
                  setBill(value);
                  clearLines();
                }}
              />
            </AlignedRow>
          </fieldset>
          <fieldset
            aria-label="Return dates and reference"
            disabled={busy}
            className="m-0 grid min-w-0 content-start gap-3 border-0 p-4 lg:col-span-3"
          >
            <h2 className="m-0 mb-1 text-section leading-tight font-semibold">Dates and reference</h2>
            <div className="grid min-w-0 gap-3 xl:grid-cols-2">
              <Field label="Return date *">
                <Input
                  required
                  type="date"
                  min={earliest || undefined}
                  max={today()}
                  value={date}
                  onChange={(event) => setDate(event.target.value)}
                />
              </Field>
              <TransactionCurrencyField id="asset-return-currency" value={currency} disabled />
              <Field label="Vendor credit reference *">
                <Input
                  required
                  maxLength={160}
                  value={creditReference}
                  onChange={(event) => setCreditReference(event.target.value)}
                />
              </Field>
              <Field label="Bill date">
                <Input readOnly type="date" value={source?.invoice_date ?? source?.date ?? ""} />
              </Field>
              <Field label="Supplier invoice">
                <Input readOnly value={source?.vendor_invoice_reference ?? ""} />
              </Field>
              <Field label="Expected refund date">
                <Input
                  type="date"
                  min={date}
                  value={expectedRefund}
                  onChange={(event) => setExpectedRefund(event.target.value)}
                />
              </Field>
              {lines.length ? (
                <Field label={creditNoteRequired ? "Posted credit note *" : "Posted credit note"}>
                  <Select
                    required={creditNoteRequired}
                    value={creditNote}
                    placeholder="Select credit note"
                    items={options.credit_notes}
                    onChange={(event) => {
                      setCreditNote(event.target.value);
                      if (event.target.value) setReceivable("");
                    }}
                  />
                </Field>
              ) : null}
              {lines.length && !creditNoteRequired ? (
                <Field label="Refund receivable account *">
                  <Select
                    required={!creditNote}
                    value={receivable}
                    placeholder="Select account"
                    items={options.accounts.filter((row) => row.type === "asset")}
                    onChange={(event) => {
                      setReceivable(event.target.value);
                      if (event.target.value) setCreditNote("");
                    }}
                  />
                </Field>
              ) : null}
            </div>
          </fieldset>
        </div>
      </section>

      <section
        aria-label="Assets to return"
        className="min-w-0 overflow-hidden rounded-lg border border-border bg-card"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
          <h2 className="m-0 text-section leading-tight font-semibold">Assets to return</h2>
          <div className="w-full sm:w-96">
            <SearchableSelect
              label="Add asset to return"
              value=""
              disabled={busy || adding || loading || !vendor}
              placeholder={
                !vendor
                  ? "Select the vendor first"
                  : loading || adding
                    ? "Loading assets…"
                    : choices.length
                      ? "Add asset to return"
                      : "No more assets to return"
              }
              searchLabel="Search assets to return"
              options={choices.map((asset) => ({
                value: asset.id,
                label: `${asset.code} · ${asset.details.name}${bill ? "" : ` · ${asset.purchase_reference ?? "Direct bank purchase"}`}`,
              }))}
              onValueChange={(value) => void addAsset(value)}
            />
          </div>
        </div>
        {/* eslint-disable jsx-a11y/no-noninteractive-tabindex -- WCAG 2.1.1: labelled scroll regions need keyboard focus. */}
        <div
          role="region"
          aria-label="Assets to return table"
          tabIndex={0}
          className="overflow-x-auto outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          {/* eslint-enable jsx-a11y/no-noninteractive-tabindex */}
          <fieldset disabled={busy} className="m-0 min-w-0 border-0 p-0">
            <NativeTable className="w-full min-w-[1000px] border-collapse text-sm [&_td]:align-top">
              <thead className="bg-muted text-left">
                <tr>
                  {[
                    "Asset code · name",
                    "Description",
                    "Condition *",
                    "Quantity",
                    "Purchase cost",
                    "Book value",
                    "Return amount *",
                    "Actions",
                  ].map((heading) => (
                    <th key={heading} scope="col" className="px-2 py-2 font-medium">
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {lines.map(({ detail: { asset }, condition, amount }, index) => (
                  <tr key={asset.id} className="border-t border-border">
                    <td className="p-2">
                      <span className="font-medium">{asset.code}</span> · {asset.details.name}
                    </td>
                    <td className="p-2 text-muted-foreground">
                      {[asset.category_name, asset.details.serial_number].filter(Boolean).join(" · ")}
                    </td>
                    <td className="p-2">
                      <Select
                        required
                        aria-label={`Line ${index + 1} condition`}
                        value={condition}
                        items={conditions}
                        onChange={(event) => updateLine(asset.id, { condition: event.target.value })}
                      />
                    </td>
                    <td className="p-2 tabular-nums">1</td>
                    <td className="p-2 tabular-nums">{moneyLabel(asset.cost, dp)}</td>
                    <td className="p-2 tabular-nums">{moneyLabel(asset.net_book_value, dp)}</td>
                    <td className="p-2">
                      <Input
                        required
                        inputMode="decimal"
                        aria-label={`Line ${index + 1} return amount`}
                        className="min-w-28"
                        value={amount}
                        onChange={(event) => updateLine(asset.id, { amount: event.target.value })}
                      />
                    </td>
                    <td className="p-2">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Delete line ${index + 1}`}
                        title={`Delete line ${index + 1}`}
                        onClick={() => {
                          touch();
                          removeLine(asset.id);
                        }}
                      >
                        <Trash2 aria-hidden="true" />
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </NativeTable>
          </fieldset>
        </div>
        {!lines.length ? (
          <p className="m-0 px-3 py-6 text-sm text-muted-foreground">
            Select the vendor, then add the assets you are returning.
          </p>
        ) : null}
      </section>

      <section
        aria-label="Total Return Amount"
        className="grid min-w-0 gap-3 rounded-lg border border-border bg-muted/40 p-4 sm:grid-cols-[minmax(0,1fr)_minmax(16rem,24rem)]"
      >
        <div>
          <h2 className="m-0 text-section leading-tight font-semibold">Total Return Amount</h2>
          <p className="m-0 mt-1 text-sm text-muted-foreground">
            {lines.length} asset(s) · {currency}
          </p>
        </div>
        <dl className="m-0 grid grid-cols-[1fr_auto] gap-x-6 gap-y-2 text-sm" aria-live="polite" aria-atomic="true">
          {(
            [
              ["Purchase cost", total((line) => line.detail.asset.cost)],
              ["Book value", total((line) => line.detail.asset.net_book_value)],
              ["Grand Total", total((line) => line.amount)],
            ] as const
          ).map(([label, value]) => (
            <div
              key={label}
              className={`col-span-2 grid grid-cols-subgrid ${label === "Grand Total" ? "mt-1 border-t border-border pt-3 text-lg font-semibold" : ""}`}
            >
              <dt>{label}</dt>
              <dd className="m-0 text-right tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
      </section>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <LabeledField label="Reason for return / notes *">
          <Textarea
            required
            rows={2}
            minLength={3}
            maxLength={500}
            disabled={busy}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </LabeledField>
        <LabeledField label="Supporting document references">
          <Textarea
            rows={2}
            disabled={busy}
            placeholder="One document reference per line"
            value={evidence}
            onChange={(event) => setEvidence(event.target.value)}
          />
        </LabeledField>
      </div>
      <p className="m-0 text-xs text-muted-foreground">
        Each asset is saved as its own return draft. Accounts and the asset register change only when Finance posts the
        approved return.
      </p>
      {error ? (
        <p role="alert" className="m-0 text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </WorkForm>
  );
}
