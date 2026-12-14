"use client";

import { useCallback, useEffect, useState } from "react";
import { stockTransferInputSchema, type StockTransferInput, type TransferAvailability } from "@nexora/contracts";
import { ChevronDown, Paperclip, Plus, Trash2 } from "lucide-react";
import { useSession } from "@/lib/session/session-provider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { LabeledField } from "@/shared/ui/labeled-field";
import { WorkForm, WorkFormLayout } from "@/shared/ui/work-form";
import { ProductLookup } from "./product-lookup";
import { ProductUnitSelect } from "./product-unit-select";
import { useInventoryForm } from "./use-inventory-form";
import { transferQuantityTotal } from "../model/stock-transfer";
import { StockTransferDocuments } from "./stock-transfer-documents";

export function StockTransferForm({
  company,
  recordRef,
  onClose,
  onDirtyChange,
}: {
  company: string;
  recordRef?: string;
  onClose: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const { api, session, csrfToken } = useSession();
  const [names, setNames] = useState<Record<string, string | null>>({});
  const [products, setProducts] = useState<Record<number, { name: string | null; unit: string }>>({});
  const [stock, setStock] = useState<{ key: string; items: TransferAvailability["items"]; error: boolean } | null>(
    null,
  );
  const [stockRetry, setStockRetry] = useState(0);
  const [pendingFiles, setPendingFiles] = useState<{ file: File; key: string }[]>([]);
  const [fileError, setFileError] = useState("");
  const [fileRefresh, setFileRefresh] = useState(0);
  const permitted =
    !!session?.user.permissions.includes("inventory.item.create") &&
    !!session.user.permissions.includes("inventory.stock.read") &&
    !session.impersonation;
  const load = useCallback(
    async (id: string, scope: string) => {
      const record = await api.getStockTransfer(id, scope);
      return {
        record,
        input: stockTransferInputSchema.strip().parse({
          ...record,
          expected_version: record.version,
          lines: record.lines.map((line) => ({
            product_id: line.product_id,
            quantity: line.unit_snapshot?.entered_quantity ?? line.quantity,
            details: line.details ?? "",
            ...(line.unit_snapshot ? { unit_id: line.unit_snapshot.unit_id } : {}),
          })),
        }),
      };
    },
    [api],
  );
  const persist = useCallback(
    (id: string | null, input: StockTransferInput, key: string) => api.saveStockTransfer(id, input, csrfToken(), key),
    [api, csrfToken],
  );
  const form = useInventoryForm<StockTransferInput, Awaited<ReturnType<typeof api.getStockTransfer>>>({
    company,
    recordRef,
    formPage: "add-stock-transfer",
    initial: () => ({
      company_id: company,
      from_warehouse_id: "",
      to_warehouse_id: "",
      from_location_id: null,
      from_project_id: null,
      to_location_id: null,
      to_project_id: null,
      transfer_date: new Date().toISOString().slice(0, 10),
      reference: "",
      notes: "",
      lines: [{ product_id: "", quantity: "1", details: "" }],
    }),
    load,
    persist,
    schema: stockTransferInputSchema,
    canWrite: permitted,
    onClose,
    onDirtyChange,
    afterSave: async (record) => {
      for (const pending of pendingFiles) {
        await api.uploadTransferAttachment(record.id, company, pending.file, csrfToken(), pending.key);
        setPendingFiles((current) => current.filter((item) => item.key !== pending.key));
        setFileRefresh((value) => value + 1);
      }
    },
  });
  const canWrite = permitted && (!form.record || ["draft", "rejected", "cancelled"].includes(form.record.state));
  const productIds = [...new Set(form.input.lines.map((line) => line.product_id).filter(Boolean))].sort();
  const stockQuery = new URLSearchParams({
    company_id: company,
    warehouse_id: form.input.from_warehouse_id,
    as_of: form.input.transfer_date,
  });
  productIds.forEach((id) => stockQuery.append("product_ids", id));
  const queryString = stockQuery.toString();
  const hasProducts = productIds.length > 0;
  const stockKey = JSON.stringify([queryString, stockRetry]);
  useEffect(() => {
    if (!form.input.from_warehouse_id || !hasProducts || !form.input.transfer_date) return;
    let active = true;
    const timer = setTimeout(() => {
      void api.getTransferAvailability(`?${queryString}`).then(
        (result) => {
          if (active) setStock({ key: stockKey, items: result.items, error: false });
        },
        () => {
          if (active) setStock({ key: stockKey, items: [], error: true });
        },
      );
    }, 200);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [api, form.input.from_warehouse_id, form.input.transfer_date, hasProducts, queryString, stockKey]);
  const change = <K extends keyof StockTransferInput>(key: K, value: StockTransferInput[K]) =>
    form.change((current) => ({ ...current, [key]: value }));
  const lineChange = (index: number, patch: Partial<StockTransferInput["lines"][number]>) =>
    form.change((current) => ({
      ...current,
      lines: current.lines.map((line, n) => (n === index ? { ...line, ...patch } : line)),
    }));
  function remove(index: number) {
    setProducts(
      Object.fromEntries(
        form.input.lines
          .filter((_, n) => n !== index)
          .map((_, n) => {
            const previous = n >= index ? n + 1 : n;
            return [
              n,
              products[previous] ?? {
                name: form.record?.lines[previous]?.product_name ?? null,
                unit: form.record?.lines[previous]?.unit ?? "",
              },
            ];
          }),
      ),
    );
    form.change((current) => ({ ...current, lines: current.lines.filter((_, n) => n !== index) }));
  }
  if (form.loading)
    return (
      <WorkFormLayout>
        <p role="status">Loading stock transfer…</p>
      </WorkFormLayout>
    );
  if (form.loadFailed)
    return (
      <WorkFormLayout>
        <Alert variant="destructive">
          <AlertDescription>
            {form.error}
            <div className="mt-3 flex gap-2">
              <Button type="button" variant="outline" onClick={form.reload}>
                Retry
              </Button>
              <Button type="button" variant="outline" onClick={form.close}>
                Close
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      </WorkFormLayout>
    );

  return (
    <WorkForm
      fieldLayout="stacked"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void form.save(true);
      }}
      className="min-w-0 space-y-5"
    >
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="m-0 text-section font-semibold leading-tight">
            {form.record ? "Stock Transfer" : "Add Stock Transfer"}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">{form.record?.code ?? "Transfer code assigned on save"}</p>
        </div>
        <Badge variant="outline">{form.dirty ? "Unsaved draft" : (form.record?.state ?? "Draft")}</Badge>
      </header>
      {form.error ? (
        <Alert variant="destructive">
          <AlertDescription>{form.error}</AlertDescription>
        </Alert>
      ) : null}
      <fieldset disabled={form.saving || !canWrite} className="m-0 min-w-0 space-y-6 p-0">
        <legend className="sr-only">Stock transfer details</legend>
        <details open className="group min-w-0">
          <summary className="flex cursor-pointer list-none items-center gap-2 border-b border-border pb-3 text-base font-semibold focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
            <ChevronDown aria-hidden="true" className="size-5 transition-transform group-not-open:-rotate-90" />
            Location Details
          </summary>
          <div className="grid min-w-0 gap-5 pt-4 xl:grid-cols-2">
            {(["from", "to"] as const).map((side) => {
              const title = side === "from" ? "From" : "To";
              const locationKey = `${side}_location_id` as const;
              const projectKey = `${side}_project_id` as const;
              const warehouseKey = `${side}_warehouse_id` as const;
              return (
                <section key={side} aria-label={`${title} stock location`} className="min-w-0 space-y-3">
                  <h3 className="m-0 text-sm font-semibold">{title}</h3>
                  <div className="grid min-w-0 gap-3 sm:grid-cols-3">
                    <ProductLookup
                      company={company}
                      surface="transfers"
                      kind="organization_location"
                      label={`${title} location`}
                      value={form.input[locationKey] ?? null}
                      name={names[locationKey] ?? form.record?.[`${side}_location_name`] ?? null}
                      onChange={(id, name) => {
                        form.change((current) => ({ ...current, [locationKey]: id, [projectKey]: null }));
                        setNames((current) => ({ ...current, [locationKey]: name, [projectKey]: null }));
                      }}
                    />
                    <ProductLookup
                      key={form.input[locationKey] ?? "all"}
                      company={company}
                      surface="transfers"
                      kind="organization_project"
                      label={`${title} project`}
                      parentId={form.input[locationKey] ?? undefined}
                      value={form.input[projectKey] ?? null}
                      name={names[projectKey] ?? form.record?.[`${side}_project_name`] ?? null}
                      onChange={(id, name) => {
                        change(projectKey, id);
                        setNames((current) => ({ ...current, [projectKey]: name }));
                      }}
                    />
                    <ProductLookup
                      company={company}
                      surface="transfers"
                      kind="warehouse"
                      label={`${title} warehouse *`}
                      value={form.input[warehouseKey] || null}
                      name={names[warehouseKey] ?? form.record?.[`${side}_warehouse_name`] ?? null}
                      onChange={(id, name) => {
                        change(warehouseKey, id ?? "");
                        setNames((current) => ({ ...current, [warehouseKey]: name }));
                      }}
                    />
                  </div>
                </section>
              );
            })}
          </div>
          <div className="grid min-w-0 gap-3 pt-4 sm:grid-cols-2 xl:grid-cols-4">
            <LabeledField label="Date *">
              <Input
                type="date"
                value={form.input.transfer_date}
                onChange={(event) => change("transfer_date", event.target.value)}
              />
            </LabeledField>
            <LabeledField label="Ref No." className="xl:col-span-2">
              <Input
                maxLength={160}
                value={form.input.reference}
                onChange={(event) => change("reference", event.target.value)}
              />
            </LabeledField>
            <LabeledField label="Transfer code">
              <Input readOnly value={form.record?.code ?? "Assigned on save"} />
            </LabeledField>
          </div>
        </details>
        <details open className="group min-w-0">
          <summary className="flex cursor-pointer list-none items-center gap-2 border-b border-border pb-3 text-base font-semibold focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
            <ChevronDown aria-hidden="true" className="size-5 transition-transform group-not-open:-rotate-90" />
            Products Details
          </summary>
          <div className="relative mt-4 overflow-x-auto rounded-md border border-border">
            <table
              className="w-full min-w-240 table-fixed border-collapse text-left text-sm"
              aria-label="Transfer products"
            >
              <colgroup>
                <col className="w-[28%]" />
                <col className="w-[25%]" />
                <col className="w-[15%]" />
                <col className="w-[14%]" />
                <col className="w-[13%]" />
                <col className="w-[5%]" />
              </colgroup>
              <thead className="bg-muted text-foreground">
                <tr>
                  {["Product", "Details", "UM Unit", "In Stock", "Transfer Qty", "Actions"].map((heading) => (
                    <th
                      scope="col"
                      key={heading}
                      className="border-b border-r border-border px-3 py-3 font-semibold last:border-r-0"
                    >
                      {heading === "Actions" ? <span className="sr-only">Actions</span> : heading}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {form.input.lines.map((line, index) => {
                  const balance =
                    stock?.key === stockKey
                      ? stock.items.find((item) => item.product_id === line.product_id)
                      : undefined;
                  const stockLabel =
                    !line.product_id || !form.input.from_warehouse_id
                      ? "—"
                      : stock?.key !== stockKey
                        ? "Loading…"
                        : stock.error
                          ? "Unavailable"
                          : balance
                            ? `${balance.quantity} ${balance.unit}`
                            : "Unavailable";
                  return (
                    <tr
                      key={index}
                      className="border-b border-border last:border-b-0 [&>td]:border-r [&>td]:border-border [&>td]:p-2 [&>td]:align-top [&>td:last-child]:border-r-0"
                    >
                      <td>
                        <ProductLookup
                          hideLabel
                          company={company}
                          surface="transfers"
                          kind="product"
                          label={`Line ${index + 1} product *`}
                          value={line.product_id || null}
                          name={products[index]?.name ?? form.record?.lines[index]?.product_name ?? null}
                          onChange={(id, name, unit) => {
                            lineChange(index, { product_id: id ?? "", unit_id: undefined });
                            setProducts((current) => ({ ...current, [index]: { name, unit: unit ?? "" } }));
                          }}
                        />
                      </td>
                      <td>
                        <Input
                          aria-label={`Line ${index + 1} details`}
                          maxLength={1000}
                          value={line.details ?? ""}
                          onChange={(event) => lineChange(index, { details: event.target.value })}
                        />
                      </td>
                      <td>
                        {line.product_id ? (
                          <ProductUnitSelect
                            surface="transfers"
                            company={company}
                            product={line.product_id}
                            quantity={line.quantity}
                            value={line.unit_id}
                            fallback={products[index]?.unit ?? form.record?.lines[index]?.unit ?? ""}
                            label={`Line ${index + 1} unit`}
                            disabled={!canWrite}
                            onChange={(id) => lineChange(index, { unit_id: id })}
                          />
                        ) : (
                          <Input aria-label={`Line ${index + 1} unit`} readOnly value="Select a product" />
                        )}
                      </td>
                      <td className="bg-muted/40">
                        <output
                          aria-label={`Line ${index + 1} in stock`}
                          className="flex min-h-(--nx-control-height) items-center justify-end px-1 tabular-nums"
                        >
                          {stockLabel}
                        </output>
                      </td>
                      <td>
                        <Input
                          aria-label={`Line ${index + 1} transfer quantity *`}
                          className="text-right tabular-nums"
                          type="number"
                          min="0.0001"
                          step="0.0001"
                          value={line.quantity}
                          onChange={(event) => lineChange(index, { quantity: event.target.value })}
                        />
                      </td>
                      <td>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          disabled={!canWrite || form.input.lines.length === 1}
                          aria-label={`Remove line ${index + 1}`}
                          onClick={() => remove(index)}
                        >
                          <Trash2 aria-hidden="true" />
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="border-t border-border">
                  <th scope="row" colSpan={4} className="px-3 py-3 text-right">
                    Total transfer qty
                  </th>
                  <td className="px-3 py-3 text-right font-semibold tabular-nums">
                    <output aria-label="Total transfer quantity">
                      {transferQuantityTotal(
                        form.input.lines.filter((line) => line.product_id).map((line) => line.quantity),
                      )}
                    </output>
                  </td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
            <Button
              type="button"
              variant="outline"
              disabled={!canWrite || form.input.lines.length >= 100}
              onClick={() =>
                form.change((current) => ({
                  ...current,
                  lines: [...current.lines, { product_id: "", quantity: "1", details: "" }],
                }))
              }
            >
              <Plus aria-hidden="true" />
              Add More
            </Button>
            <p className="m-0 text-xs text-muted-foreground">
              In Stock shows posted quantities in base units as at the transfer date.
            </p>
          </div>
          {stock?.key === stockKey && stock.error ? (
            <p role="alert" className="mt-2 text-sm text-destructive">
              Stock could not be loaded.{" "}
              <Button type="button" variant="link" onClick={() => setStockRetry((value) => value + 1)}>
                Retry stock
              </Button>
            </p>
          ) : null}
        </details>
        <div className="grid min-w-0 gap-5 lg:grid-cols-2">
          <LabeledField label="Notes">
            <Textarea
              rows={4}
              className="min-h-28!"
              maxLength={4000}
              value={form.input.notes}
              onChange={(event) => change("notes", event.target.value)}
            />
          </LabeledField>
          <section aria-label="Supporting documents" className="min-w-0 space-y-3">
            <label className="inline-flex min-h-(--nx-control-height) cursor-pointer items-center gap-2 rounded-md px-3 font-medium text-foreground focus-within:outline-2 focus-within:outline-ring">
              <Paperclip aria-hidden="true" className="size-4" />
              Attach Files
              <input
                className="sr-only"
                type="file"
                aria-label="Attach files"
                accept=".pdf,.png,.jpg,.jpeg"
                multiple
                disabled={!canWrite || form.saving}
                onChange={(event) => {
                  const files = [...(event.target.files ?? [])];
                  event.target.value = "";
                  if (
                    pendingFiles.length + files.length > 20 ||
                    files.some(
                      (file) => !file.size || file.size > 10 * 1024 * 1024 || !/\.(pdf|png|jpe?g)$/i.test(file.name),
                    )
                  ) {
                    setFileError("Choose PDF, PNG or JPEG files up to 10 MB each; at most 20 files per transfer.");
                    return;
                  }
                  setFileError("");
                  setPendingFiles((current) => [
                    ...current,
                    ...files.map((file) => ({ file, key: `transfer-file-${crypto.randomUUID()}` })),
                  ]);
                  if (files.length) form.change((current) => ({ ...current }));
                }}
              />
            </label>
            <p className="m-0 text-xs text-muted-foreground">
              PDF, PNG or JPEG · Up to 10 MB each. Files upload when you save.
            </p>
            {fileError ? (
              <p role="alert" className="text-sm text-destructive">
                {fileError}
              </p>
            ) : null}
            {pendingFiles.length ? (
              <ul className="m-0 list-none space-y-2 p-0">
                {pendingFiles.map((pending) => (
                  <li key={pending.key} className="flex items-center justify-between gap-3 text-sm">
                    <span className="min-w-0 truncate">
                      {pending.file.name} <span className="text-muted-foreground">· Pending</span>
                    </span>
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      aria-label={`Remove ${pending.file.name}`}
                      onClick={() => {
                        setPendingFiles((current) => current.filter((item) => item.key !== pending.key));
                        form.change((current) => ({ ...current }));
                      }}
                    >
                      <Trash2 aria-hidden="true" />
                    </Button>
                  </li>
                ))}
              </ul>
            ) : null}
          </section>
        </div>
      </fieldset>
      {form.record ? (
        <StockTransferDocuments company={company} transfer={form.record.id} refresh={fileRefresh} />
      ) : null}
      <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-5">
        <Button type="button" variant="outline" disabled={form.saving} onClick={form.close}>
          Cancel
        </Button>
        {canWrite ? (
          <div className="flex flex-wrap gap-3">
            <Button type="button" disabled={form.saving} onClick={() => void form.save(false, true)}>
              {form.saving ? "Saving…" : "Save and New"}
            </Button>
            <Button type="submit" disabled={form.saving}>
              Save and Close
            </Button>
          </div>
        ) : null}
      </footer>
      <p className="m-0 text-sm text-muted-foreground">
        {form.record?.posted
          ? "Posted stock transfer. Use a controlled reversal for corrections."
          : "Saved as a draft. Stock balances change after independent review and posting in Stock Movements."}
      </p>
    </WorkForm>
  );
}
