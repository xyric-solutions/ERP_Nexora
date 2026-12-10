"use client";
import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { TransactionCurrencyField } from "@/shared/ui/transaction-currency-field";
import { WorkForm } from "@/shared/ui/work-form";
import { Field, Select, moneyLabel, today } from "./asset-fields";
import { lifecycleAssetChoices, useAssetLifecycleDraft, type AssetLifecycleFormProps } from "./asset-lifecycle-form";

const conditions = ["new", "good", "fair", "damaged", "missing"].map((id) => ({
  id,
  name: id[0]!.toUpperCase() + id.slice(1),
}));
const steps = ["Draft", "Awaiting approval", "Approved", "Posted"] as const;

function Card({ title, children, className = "" }: { title: string; children: ReactNode; className?: string }) {
  return (
    <section className={`min-w-0 space-y-3 ${className}`}>
      <h2 className="m-0 text-section leading-tight font-semibold">{title}</h2>
      <div className="grid min-w-0 gap-3">{children}</div>
    </section>
  );
}

/**
 * Purchase Return / Vendor Refund entry laid out like the Purchase Bill form.
 * It shares the lifecycle draft state and payload, so validation and posting rules are unchanged.
 */
export function AssetVendorReturnForm({
  onCancel,
  ...props
}: AssetLifecycleFormProps & { type: "return" | "refund"; onCancel: () => void }) {
  const { company, type, options, assets, detail, busy, onSelect, onSave, onDirtyChange } = props;
  const dp = options.decimal_places,
    refund = type === "refund",
    label = refund ? "Vendor Refund" : "Purchase Return";
  const {
    asset,
    date,
    setDate,
    reason,
    setReason,
    values,
    set,
    evidence,
    setEvidence,
    error,
    submit,
    onChangeCapture,
  } = useAssetLifecycleDraft({ company, type, detail, onSave, onDirtyChange });
  const currency = asset?.base_currency ?? options.base_currency,
    source = detail?.source,
    creditNoteRequired = !!asset && (source?.source_type === "purchase_invoice" || source?.currency !== currency),
    postedReturns = (detail?.events ?? []).filter((event) => event.type === "return" && event.state === "posted"),
    selectedReturn = postedReturns.find((event) => event.id === values.return_event_id),
    amount = Number(values.amount || 0),
    carrying = Number(asset?.net_book_value ?? 0);

  return (
    <WorkForm onSubmit={submit} onChangeCapture={onChangeCapture} className="grid min-w-0 gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong className="text-base">{label} · New draft · code assigned when saved</strong>
        <Badge variant="outline">Draft</Badge>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={busy || !asset}>
            {busy ? "Saving…" : "Save Draft"}
          </Button>
          <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>
            {refund ? "Cancel vendor refund" : "Cancel purchase return"}
          </Button>
        </div>
        <ol aria-label="Document status" className="m-0 flex list-none flex-wrap gap-1 p-0 text-xs">
          {steps.map((step, index) => (
            <li
              key={step}
              aria-current={index === 0 ? "step" : undefined}
              className={`rounded-md border px-2 py-1 ${index === 0 ? "border-primary bg-accent font-semibold text-accent-foreground" : "border-border text-muted-foreground"}`}
            >
              {step}
            </li>
          ))}
        </ol>
      </div>
      <p className="m-0 text-xs text-muted-foreground">
        Saving creates a draft and opens its review, where it is submitted, approved and posted. Nothing is posted to
        Accounting until then.
      </p>

      <fieldset disabled={busy} className="m-0 grid min-w-0 gap-4 border-0 p-0">
        <div className="grid min-w-0 gap-6 rounded-lg border border-border bg-card p-4 lg:grid-cols-2">
          <Card title={refund ? "Supplier and return" : "Supplier and source"}>
            <Field label="Asset">
              <Select
                required
                value={asset?.id ?? ""}
                placeholder="Select an asset…"
                items={lifecycleAssetChoices(type, assets)}
                onChange={(e) => onSelect(e.target.value)}
              />
            </Field>
            <Field label="Supplier">
              <Input readOnly value={source?.supplier_name ?? (asset ? "Unassigned supplier" : "")} />
            </Field>
            {refund ? (
              <Field label="Posted vendor return">
                <Select
                  required
                  value={values.return_event_id ?? ""}
                  items={postedReturns.map((event) => ({
                    id: event.id,
                    code: event.code,
                    name: `${event.date} · ${moneyLabel(event.preview.amount, dp)}`,
                  }))}
                  onChange={(e) => set("return_event_id", e.target.value)}
                />
              </Field>
            ) : (
              <>
                <Field label="Purchase Bill">
                  <Input readOnly value={source ? (source.purchase_bill_reference ?? source.reference) : ""} />
                </Field>
                <Field label="Original acquisition">
                  <Input readOnly value={source ? `${source.reference} · ${source.entry_number}` : ""} />
                </Field>
              </>
            )}
          </Card>
          <Card title={refund ? "Dates and receipt" : "Dates and credit terms"}>
            <Field label={refund ? "Refund date" : "Return date"}>
              <Input
                type="date"
                required
                min={asset?.last_financial_date}
                max={today()}
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
            </Field>
            <TransactionCurrencyField
              id="asset-vendor-return-currency"
              value={currency}
              hint="Asset returns and refunds use the company base currency."
            />
            {refund ? (
              <Field label="Posted bank receipt / supplier refund">
                <Select
                  required
                  value={values.receipt_line_id ?? ""}
                  items={options.refund_receipts}
                  onChange={(e) => set("receipt_line_id", e.target.value)}
                />
              </Field>
            ) : (
              <>
                <Field label="Vendor credit note reference">
                  <Input
                    required
                    value={values.credit_note_reference ?? ""}
                    onChange={(e) => set("credit_note_reference", e.target.value)}
                  />
                </Field>
                {creditNoteRequired ? (
                  <Field label="Posted supplier credit note">
                    <Select
                      required
                      value={values.credit_note_item_id ?? ""}
                      items={options.credit_notes}
                      onChange={(e) => set("credit_note_item_id", e.target.value)}
                    />
                  </Field>
                ) : (
                  <>
                    <Field label="Vendor refund receivable account">
                      <Select
                        required={!values.credit_note_item_id}
                        value={values.refund_receivable_account_id ?? ""}
                        items={options.accounts.filter((row) => row.type === "asset")}
                        onChange={(e) => set("refund_receivable_account_id", e.target.value)}
                      />
                    </Field>
                    {asset && (
                      <Field label="Posted supplier credit note (required when original tax applies)">
                        <Select
                          value={values.credit_note_item_id ?? ""}
                          items={options.credit_notes}
                          onChange={(e) => set("credit_note_item_id", e.target.value)}
                        />
                      </Field>
                    )}
                  </>
                )}
                <Field label="Expected refund date">
                  <Input
                    type="date"
                    min={date}
                    value={values.expected_refund_date ?? ""}
                    onChange={(e) => set("expected_refund_date", e.target.value)}
                  />
                </Field>
              </>
            )}
          </Card>
        </div>

        <section
          aria-label={refund ? "Refund allocation" : "Returned items"}
          className="min-w-0 overflow-hidden rounded-lg border border-border bg-card"
        >
          <div className="border-b border-border px-3 py-2">
            <h2 className="m-0 text-section leading-tight font-semibold">
              {refund ? "Refund allocation" : "Returned items"}
            </h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] border-collapse text-sm">
              <thead className="bg-muted text-left">
                <tr>
                  {(refund
                    ? ["Asset code · name", "Posted return", "Return credit", `Refund allocation (${currency}) *`]
                    : [
                        "Asset code · name",
                        "Condition *",
                        "Quantity",
                        "Acquisition cost",
                        "Accumulated depreciation",
                        "Carrying amount",
                        `Net vendor credit (${currency}) *`,
                      ]
                  ).map((heading) => (
                    <th key={heading} scope="col" className="px-3 py-2 font-medium">
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {!asset ? (
                  <tr>
                    <td colSpan={refund ? 4 : 7} className="px-4 py-8 text-center text-muted-foreground">
                      Select an asset above to add it to this {refund ? "refund" : "return"}.
                    </td>
                  </tr>
                ) : (
                  <tr className="border-t border-border align-top">
                    <td className="px-3 py-2">
                      <span className="font-medium">{asset.code}</span> · {asset.details.name}
                    </td>
                    {refund ? (
                      <>
                        <td className="px-3 py-2">{selectedReturn?.code ?? "—"}</td>
                        <td className="px-3 py-2 tabular-nums">
                          {selectedReturn ? moneyLabel(selectedReturn.preview.amount, dp) : "—"}
                        </td>
                      </>
                    ) : (
                      <>
                        <td className="px-3 py-2">
                          <Select
                            required
                            aria-label="Physical condition"
                            value={values.condition ?? ""}
                            items={conditions}
                            onChange={(e) => set("condition", e.target.value)}
                          />
                        </td>
                        <td className="px-3 py-2">
                          <Input readOnly aria-label="Return quantity" value="1" className="w-20" />
                          <p className="m-0 mt-1 text-xs text-muted-foreground">Individually registered asset</p>
                        </td>
                        <td className="px-3 py-2 tabular-nums">{moneyLabel(asset.cost, dp)}</td>
                        <td className="px-3 py-2 tabular-nums">{moneyLabel(asset.accumulated_depreciation, dp)}</td>
                        <td className="px-3 py-2 tabular-nums">{moneyLabel(asset.net_book_value, dp)}</td>
                      </>
                    )}
                    <td className="px-3 py-2">
                      <Input
                        required
                        inputMode="decimal"
                        aria-label={refund ? `Refund allocation (${currency})` : `Net vendor credit (${currency})`}
                        value={values.amount ?? ""}
                        onChange={(e) => set("amount", e.target.value)}
                      />
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        <div className="grid min-w-0 gap-3 rounded-lg border border-border bg-muted/40 p-4 sm:grid-cols-[minmax(0,1fr)_minmax(16rem,24rem)]">
          <Card title="Remarks and evidence">
            <Field label="Reason / remarks">
              <Textarea
                required
                minLength={3}
                maxLength={500}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </Field>
            <Field label="Supporting document references">
              <Textarea
                value={evidence}
                onChange={(e) => setEvidence(e.target.value)}
                placeholder="One document reference per line"
              />
            </Field>
          </Card>
          <dl aria-label={`${label} totals`} className="m-0 grid content-start gap-2 text-sm">
            {!refund && (
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">Carrying amount</dt>
                <dd className="m-0 tabular-nums">{asset ? moneyLabel(asset.net_book_value, dp) : "—"}</dd>
              </div>
            )}
            <div className="flex justify-between gap-3 border-t border-border pt-2 font-semibold">
              <dt>{refund ? "Refund allocation" : "Net vendor credit"}</dt>
              <dd className="m-0 tabular-nums">
                {values.amount ? `${moneyLabel(values.amount, dp)} ${currency}` : "—"}
              </dd>
            </div>
            {!refund && asset && values.amount && Number.isFinite(amount) && (
              <div className="flex justify-between gap-3 text-xs text-muted-foreground">
                <dt>Indicative difference (final gain/loss is calculated on posting)</dt>
                <dd className="m-0 tabular-nums">{(amount - carrying).toFixed(dp)}</dd>
              </div>
            )}
          </dl>
        </div>

        <p className="m-0 text-xs text-muted-foreground">
          {refund
            ? "Link the actual posted bank receipt. This allocation creates no additional Bank or GL transaction."
            : "Invoice returns use the original supplier’s posted Accounting credit note, including tax. Direct Bank Payment returns recognize a separate refund receivable and retain the original payment."}
        </p>
        {error && (
          <p role="alert" className="m-0 text-sm text-destructive">
            {error}
          </p>
        )}
      </fieldset>
    </WorkForm>
  );
}
