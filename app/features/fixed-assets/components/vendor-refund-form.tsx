"use client";
import { useEffect, useState, type FormEvent } from "react";
import { assetEventInputSchema, type AssetDetail } from "@nexora/contracts";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Table as NativeTable } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { useSession } from "@/lib/session/session-provider";
import { AlignedField as Field, AlignedRow } from "@/shared/ui/aligned-field";
import { LabeledField } from "@/shared/ui/labeled-field";
import { SearchableSelect } from "@/shared/ui/searchable-select";
import { WorkForm } from "@/shared/ui/work-form";
import { moneyLabel, today } from "./asset-fields";
import { VendorDocumentHeader } from "./vendor-document-header";
import { draftError, useDraftKeys, useVendorAddress, type VendorDocumentProps } from "./use-vendor-document";
import {
  NO_VENDOR,
  amountText,
  loadVendorAssets,
  minorUnits,
  returnCredits,
  sumAmounts,
  vendorChoices,
  type ReturnCredit,
} from "../model/vendor-return";

/**
 * Vendor Refund entry laid out like Payment: vendor, bank receipt, amount, then the returns it covers.
 * Each return keeps its own refund draft, linked to the receipt already posted in Banking.
 */
export function VendorRefundForm({
  company,
  options,
  assets,
  initial,
  busy,
  onCancel,
  onSave,
  onDirtyChange,
}: VendorDocumentProps & { initial: AssetDetail | null }) {
  const { api } = useSession();
  const dp = options.decimal_places,
    currency = options.base_currency;
  const [vendor, setVendor] = useState(initial ? (initial.asset.supplier_id ?? NO_VENDOR) : ""),
    [loaded, setLoaded] = useState<{ vendor: string; credits: ReturnCredit[] } | null>(null),
    [date, setDate] = useState(today()),
    [receipt, setReceipt] = useState(""),
    [reference, setReference] = useState(""),
    [typedAmount, setTypedAmount] = useState<string | null>(null),
    [allocations, setAllocations] = useState<Record<string, string>>({}),
    [notes, setNotes] = useState(""),
    [error, setError] = useState("");
  const { keyFor, touch } = useDraftKeys(onDirtyChange);
  const address = useVendorAddress(company, vendor, options);

  useEffect(() => {
    if (!vendor) return;
    let cancelled = false;
    const load = (event_type: string) =>
      loadVendorAssets(api, company, vendor, { status: "returned", event_type, event_state: "posted" });
    Promise.all([load("return"), load("refund")])
      .then(([returned, refunded]) => {
        if (!cancelled)
          setLoaded({ vendor, credits: returnCredits(returned.assets, returned.events, refunded.events, dp) });
      })
      .catch((caught) => {
        if (cancelled) return;
        setLoaded({ vendor, credits: [] });
        setError(draftError(caught));
      });
    return () => {
      cancelled = true;
    };
  }, [api, company, dp, vendor]);

  const credits = loaded?.vendor === vendor ? loaded.credits : [],
    loading = !!vendor && loaded?.vendor !== vendor,
    selected = credits.filter((credit) => credit.event_id in allocations),
    allocated = sumAmounts(
      selected.map((credit) => allocations[credit.event_id]!),
      dp,
    ),
    // Until an amount is typed, the refund simply follows the returns ticked below.
    amount = typedAmount ?? (selected.length && allocated !== null ? amountText(allocated, dp) : ""),
    received = minorUnits(amount, dp),
    unallocated = received !== null && allocated !== null ? received - allocated : null;
  const label = (value: bigint | null) => (value === null ? "—" : moneyLabel(amountText(value, dp), dp));

  function drop(eventId: string) {
    setAllocations((current) => Object.fromEntries(Object.entries(current).filter(([event]) => event !== eventId)));
  }
  function include(credit: ReturnCredit, checked: boolean) {
    touch();
    setError("");
    if (!checked) return drop(credit.event_id);
    let share = credit.open;
    if (typedAmount !== null) {
      if (unallocated === null) return setError("Enter a valid refund amount before selecting returns.");
      if (unallocated <= 0n) return setError("Increase the refund amount before selecting another return.");
      if (unallocated < share) share = unallocated;
    }
    setAllocations((current) => ({ ...current, [credit.event_id]: amountText(share, dp) }));
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    if (!receipt) return setError("Select the bank receipt for this refund.");
    if (unallocated === null) return setError("Enter valid refund amounts.");
    if (unallocated !== 0n)
      return setError(
        unallocated > 0n
          ? "The refund amount is more than the selected returns. Select more returns or reduce the amount."
          : "The selected returns are more than the refund amount.",
      );
    const over = selected.find((credit) => (minorUnits(allocations[credit.event_id]!, dp) ?? 0n) > credit.open);
    if (over) return setError(`The refund for ${over.code} is more than its open balance.`);
    try {
      const drafts = selected.map((credit) => ({
        key: keyFor(credit.asset.id),
        input: assetEventInputSchema.parse({
          type: "refund",
          company_id: company,
          asset_id: credit.asset.id,
          expected_version: credit.asset.version,
          date,
          reason: notes,
          evidence: reference.trim() ? [{ reference, description: "Refund reference" }] : [],
          return_event_id: credit.event_id,
          receipt_line_id: receipt,
          amount: allocations[credit.event_id],
        }),
      }));
      await onSave(drafts, (saved) => {
        const done = selected.find((credit) => credit.asset.id === saved);
        if (!done) return;
        const share = minorUnits(allocations[done.event_id]!, dp) ?? 0n;
        setTypedAmount((current) => {
          const value = current === null ? null : minorUnits(current, dp);
          return value === null ? current : amountText(value - share, dp);
        });
        drop(done.event_id);
      });
    } catch (caught) {
      setError(draftError(caught));
    }
  }

  return (
    <WorkForm
      aria-label="Vendor Refund form"
      aria-busy={busy}
      onSubmit={(event) => void submit(event)}
      onChangeCapture={touch}
      className="grid min-w-0 gap-3"
    >
      <VendorDocumentHeader label="Vendor Refund" busy={busy} ready={selected.length > 0} onCancel={onCancel} />
      <section aria-label="Refund details" className="min-w-0 overflow-hidden rounded-xl border border-border bg-card">
        <h2 className="m-0 px-4 pt-4 text-section leading-tight font-semibold">Refund details</h2>
        <div className="grid min-w-0 gap-4 p-4 lg:grid-cols-5 lg:gap-6">
          <fieldset
            aria-label="Vendor"
            disabled={busy}
            className="m-0 grid min-w-0 content-start gap-3 border-0 p-0 lg:col-span-2"
          >
            <AlignedRow label="Vendor *">
              <SearchableSelect
                label="Vendor *"
                required
                value={vendor}
                placeholder="Select vendor"
                searchLabel="Search vendors"
                disabled={busy}
                options={vendorChoices(options, [...assets, ...(initial ? [initial.asset] : [])])}
                onValueChange={(value) => {
                  touch();
                  setVendor(value);
                  setAllocations({});
                  setError("");
                }}
              />
            </AlignedRow>
            <Field label="Mailing address">
              <Textarea readOnly rows={3} className="min-h-24! resize-y" value={address} />
            </Field>
          </fieldset>
          <fieldset
            aria-label="Dates and bank details"
            disabled={busy}
            className="m-0 grid min-w-0 content-start gap-3 border-0 p-0 lg:col-span-3"
          >
            <Field label="Refund date *">
              <Input
                required
                type="date"
                max={today()}
                value={date}
                onChange={(event) => setDate(event.target.value)}
              />
            </Field>
            <Field label="Refund currency">
              <Input readOnly value={currency} />
            </Field>
            <AlignedRow label="Bank receipt *">
              <SearchableSelect
                label="Bank receipt *"
                required
                value={receipt}
                placeholder="Select the posted bank receipt"
                searchLabel="Search bank receipts"
                disabled={busy}
                options={options.refund_receipts.map((row) => ({ value: row.id, label: `${row.code} · ${row.name}` }))}
                onValueChange={(value) => {
                  touch();
                  setReceipt(value);
                }}
              />
            </AlignedRow>
            {!options.refund_receipts.length ? (
              <p className="m-0 text-xs text-muted-foreground">
                No posted bank receipt is available. Record the money received in Banking first.
              </p>
            ) : null}
            <div className="grid min-w-0 items-start gap-3 sm:grid-cols-2">
              <Field label="Refund amount *">
                <Input
                  required
                  inputMode="decimal"
                  value={amount}
                  onChange={(event) => setTypedAmount(event.target.value || null)}
                />
              </Field>
              <Field label="Ref. No.">
                <Input maxLength={200} value={reference} onChange={(event) => setReference(event.target.value)} />
              </Field>
            </div>
            <div
              className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 rounded-lg bg-accent px-4 py-3 text-sm tabular-nums"
              aria-live="polite"
            >
              <span>Unallocated balance: {label(unallocated)}</span>
              <span className="font-semibold">
                Refund received: {label(received)} {currency}
              </span>
            </div>
          </fieldset>
        </div>
      </section>

      <section
        aria-label="Return allocations"
        className="min-w-0 overflow-hidden rounded-lg border border-border bg-card"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
          <div className="grid gap-1">
            <h2 className="m-0 text-section leading-tight font-semibold">Vendor returns</h2>
            <p className="m-0 text-xs text-muted-foreground">Select the posted asset returns this refund covers.</p>
          </div>
          <Badge variant="outline" aria-live="polite">
            {selected.length} selected
          </Badge>
        </div>
        {/* eslint-disable jsx-a11y/no-noninteractive-tabindex -- WCAG 2.1.1: labelled scroll regions need keyboard focus. */}
        <div
          role="region"
          aria-label="Return allocations table"
          tabIndex={0}
          className="overflow-x-auto outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          {/* eslint-enable jsx-a11y/no-noninteractive-tabindex */}
          <fieldset disabled={busy} className="m-0 min-w-0 border-0 p-0">
            <NativeTable className="w-full min-w-[1000px] border-collapse text-sm">
              <thead className="bg-muted text-left">
                <tr>
                  {[
                    "Include",
                    "Return date",
                    "Return ID",
                    "Asset",
                    "Bill ID",
                    "Credit reference",
                    "Return amount",
                    "Open balance",
                    "Refund",
                  ].map((heading) => (
                    <th key={heading} scope="col" className="whitespace-nowrap px-3 py-2 font-medium">
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {credits.map((credit) => {
                  const share = allocations[credit.event_id];
                  return (
                    <tr
                      key={credit.event_id}
                      data-selected={share !== undefined ? "true" : undefined}
                      className="border-t border-border data-[selected=true]:[&>td]:bg-accent!"
                    >
                      <td className="px-3 py-2">
                        <Checkbox
                          aria-label={`Include ${credit.code}`}
                          checked={share !== undefined}
                          disabled={busy || (share === undefined && credit.open === 0n)}
                          onCheckedChange={(checked) => include(credit, checked === true)}
                        />
                      </td>
                      <td className="whitespace-nowrap px-3 py-2">{credit.date}</td>
                      <td className="whitespace-nowrap px-3 py-2">{credit.code}</td>
                      <td className="px-3 py-2">
                        {credit.asset.code} · {credit.asset.details.name}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2">{credit.asset.purchase_reference ?? "—"}</td>
                      <td className="px-3 py-2">{credit.credit_reference}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{label(credit.amount)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{label(credit.open)}</td>
                      <td className="px-3 py-2">
                        <Input
                          className="min-w-28"
                          inputMode="decimal"
                          aria-label={`Refund ${credit.code}`}
                          disabled={share === undefined}
                          value={share ?? ""}
                          onChange={(event) =>
                            setAllocations((current) => ({ ...current, [credit.event_id]: event.target.value }))
                          }
                        />
                      </td>
                    </tr>
                  );
                })}
                {!credits.length ? (
                  <tr>
                    <td colSpan={9} className="px-3 py-6 text-center text-muted-foreground">
                      {!vendor
                        ? "Select a vendor to load its returns."
                        : loading
                          ? "Loading vendor returns…"
                          : "This vendor has no posted asset returns."}
                    </td>
                  </tr>
                ) : null}
              </tbody>
              <tfoot className="border-t border-border bg-muted font-medium">
                <tr>
                  <td colSpan={8} className="px-3 py-2">
                    Totals · {currency}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">{label(allocated)}</td>
                </tr>
              </tfoot>
            </NativeTable>
          </fieldset>
        </div>
        <p className="m-0 border-t border-border px-3 py-2 text-xs text-muted-foreground">
          Edit Refund for a partial refund. Fully refunded returns stay visible.
        </p>
      </section>
      <LabeledField label="Notes / business purpose *">
        <Textarea
          required
          rows={2}
          minLength={3}
          maxLength={500}
          disabled={busy}
          value={notes}
          onChange={(event) => setNotes(event.target.value)}
        />
      </LabeledField>
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-y border-border py-3">
        <span className="text-sm text-muted-foreground">{selected.length} return allocation(s)</span>
        <strong className="text-lg tabular-nums">
          Total {currency} {label(allocated)}
        </strong>
      </div>
      <p className="m-0 text-xs text-muted-foreground">
        Links the bank receipt already posted in Banking. No extra bank or ledger entry is created.
      </p>
      {error ? (
        <p role="alert" className="m-0 text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </WorkForm>
  );
}
