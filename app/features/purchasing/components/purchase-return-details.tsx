"use client";

import type { ReactNode } from "react";
import {
  supplierMailingAddress,
  type ProcurementOptions,
  type PurchaseDocument,
  type SavePurchaseRequest,
  type Supplier,
} from "@nexora/contracts";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { TransactionCurrencyField } from "@/shared/ui/transaction-currency-field";
import { WorkFormLayout } from "@/shared/ui/work-form";
import { PurchaseFormField as Field } from "./purchase-form-field";

/** Same two-column header as the Purchase Bill: vendor and source, then dates. */
export function PurchaseReturnDetailsForm({
  input,
  options,
  supplier,
  bill,
  disabled,
  supplierField,
  billField,
  onChange,
}: {
  input: SavePurchaseRequest;
  options: ProcurementOptions;
  supplier?: Supplier;
  bill?: PurchaseDocument;
  disabled: boolean;
  supplierField: ReactNode;
  billField: ReactNode;
  onChange: (patch: Partial<SavePurchaseRequest>) => void;
}) {
  return (
    <WorkFormLayout>
      <section
        aria-label="Purchase return details"
        className="min-w-0 overflow-hidden rounded-xl border border-border bg-card"
      >
        <div className="grid min-w-0 divide-y divide-border lg:grid-cols-5 lg:divide-y-0">
          <fieldset
            aria-label="Return vendor and source"
            disabled={disabled}
            className="m-0 grid min-w-0 content-start gap-3 border-0 bg-muted/30 p-4 lg:col-span-2 lg:border-r lg:border-solid lg:border-border"
          >
            <h2 className="m-0 mb-1 text-section leading-tight font-semibold">Vendor and source</h2>
            {supplierField}
            <Field label="Mailing address">
              <Textarea
                readOnly
                rows={3}
                className="min-h-20! resize-y"
                value={supplier ? supplierMailingAddress(supplier) : ""}
              />
            </Field>
            {billField}
          </fieldset>
          <fieldset
            aria-label="Return dates and reference"
            disabled={disabled}
            className="m-0 grid min-w-0 content-start gap-3 border-0 p-4 lg:col-span-3"
          >
            <h2 className="m-0 mb-1 text-section leading-tight font-semibold">Dates and reference</h2>
            <div className="grid min-w-0 gap-3 xl:grid-cols-2">
              <Field label="Return date *">
                <Input
                  required
                  type="date"
                  min={bill ? (bill.bill_date ?? bill.document_date) : undefined}
                  value={input.document_date}
                  onChange={(event) => onChange({ document_date: event.target.value })}
                />
              </Field>
              <TransactionCurrencyField
                id="purchase-return-currency"
                value={input.currency}
                options={options.currencies}
                disabled
              />
              <Field label="Vendor credit reference">
                <Input
                  maxLength={128}
                  value={input.reference}
                  onChange={(event) => onChange({ reference: event.target.value })}
                />
              </Field>
              <Field label="Bill date">
                <Input readOnly type="date" value={bill ? (bill.bill_date ?? bill.document_date) : ""} />
              </Field>
              <Field label="Supplier invoice">
                <Input readOnly value={bill?.reference ?? ""} />
              </Field>
              <Field label="Bill total">
                <Input readOnly value={bill ? `${bill.currency} ${bill.total_amount}` : ""} />
              </Field>
            </div>
          </fieldset>
        </div>
      </section>
    </WorkFormLayout>
  );
}
