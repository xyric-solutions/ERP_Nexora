"use client";


import { Table as NativeTable } from "@/components/ui/table";
import { useEffect, useState } from "react";
import { Download, Minus, Plus, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DocumentViewerFrame, viewerToolbarButton } from "./document-viewer";
import { addressLines, customerPhone } from "../model/customer-model";
import { documentFacts, downloadInvoicePdf, INVOICE_ISSUER, type InvoicePdfInput } from "../model/invoice-pdf";
import { amountInWords, figure } from "../model/sales-format";
import { docCurrency } from "../model/sales-currency";

const A4_WIDTH = 794;

function fitZoom() {
  if (typeof window === "undefined") return 1;
  return Math.max(0.4, Math.min(1, Math.floor(((window.innerWidth - 32) / A4_WIDTH) * 100) / 100));
}

function InvoiceSheet({ invoice, customer, deliveryNo, received, balance, zoom }: InvoicePdfInput & { zoom: number }) {
  const sub = invoice.lines.reduce((sum, item) => sum + item.qty * item.rate, 0);
  const tax = invoice.lines.reduce((sum, item) => sum + (item.qty * item.rate * item.tax) / 100, 0);
  const total = sub + tax;
  const currency = docCurrency(invoice);
  const label = "mb-[0.35em] block text-[0.82em] font-bold uppercase tracking-[0.08em] text-[var(--nx-paper-muted)]";
  const quotation = invoice.kind === "quotation";
  const { title, facts } = documentFacts(invoice, deliveryNo);
  return (
    <article
      data-print-sheet
      aria-label={`${title} ${invoice.code}`}
      style={{ "--z": zoom } as React.CSSProperties}
      className="relative min-h-[calc(1123px*var(--z))] w-[calc(794px*var(--z))] bg-[var(--nx-paper)] px-[3.6em] py-[3.4em] text-[calc(12px*var(--z))] leading-[1.45] text-[var(--nx-paper-ink)] shadow-[0_6px_24px_var(--nx-shadow-color-overlay)]"
    >
      {!quotation && invoice.status === "Paid" ? (
        <div aria-hidden="true" className="absolute top-[13em] right-[4em] rotate-[-12deg] rounded-[0.4em] border-[0.22em] border-[var(--nx-success)] px-[0.9em] py-[0.3em] text-[1.9em] font-extrabold tracking-[0.12em] text-[var(--nx-success)] opacity-85">
          PAID
        </div>
      ) : null}
      <header className="flex justify-between gap-[2em] border-b-[0.17em] border-[var(--nx-paper-ink)] pb-[1.3em]">
        <div className="flex gap-[1em]">
          <div aria-hidden="true" className="grid size-[3em] shrink-0 place-items-center rounded-[0.35em] bg-[var(--nx-paper-ink)] text-[1.25em] font-extrabold text-[var(--nx-paper)]">N</div>
          <div>
            <strong className="block text-[1.45em]">{INVOICE_ISSUER.name}</strong>
            <span className="block text-[0.9em] text-[var(--nx-paper-muted)]">{INVOICE_ISSUER.address}</span>
            <span className="block text-[0.9em] text-[var(--nx-paper-muted)]">{INVOICE_ISSUER.registration}</span>
            <span className="block text-[0.9em] text-[var(--nx-paper-muted)]">{INVOICE_ISSUER.email}</span>
          </div>
        </div>
        <div className="text-right">
          <h2 className="m-0 text-[2em] font-semibold tracking-tight text-[var(--nx-paper-ink)]">{title}</h2>
          <span className="mt-[0.4em] inline-block rounded-[2em] border border-[var(--nx-paper-rule)] px-[0.7em] py-[0.15em] text-[0.82em] font-semibold uppercase tracking-[0.08em] text-[var(--nx-paper-muted)]">Prototype specimen</span>
        </div>
      </header>

      <section className="grid grid-cols-[1fr_1.1fr] gap-[2.4em] border-b border-[var(--nx-paper-rule)] py-[1.6em]">
        <div>
          <span className={label}>Bill to</span>
          <strong className="mb-[0.25em] block text-[1.3em]">{customer?.name ?? "—"}</strong>
          {customer ? (
            <>
              {addressLines(customer.billing).map((part) => (
                <span key={part} className="block text-[var(--nx-paper-muted)]">{part}</span>
              ))}
              <span className="block text-[var(--nx-paper-muted)]">NTN {customer.ntn || "—"}{customer.strn ? ` · STRN ${customer.strn}` : ""}</span>
              {customer.contactName || customerPhone(customer) ? (
                <span className="block text-[var(--nx-paper-muted)]">Attn: {[customer.contactName, customerPhone(customer)].filter(Boolean).join(" · ")}</span>
              ) : null}
            </>
          ) : null}
        </div>
        <dl className="m-0 grid grid-cols-2 gap-x-[1.6em] gap-y-[0.8em]">
          {facts.map(([term, value]) => (
            <div key={term}>
              <dt className="text-[0.82em] font-bold uppercase tracking-[0.08em] text-[var(--nx-paper-muted)]">{term}</dt>
              <dd className="m-0 mt-[0.1em] font-semibold">{value}</dd>
            </div>
          ))}
        </dl>
      </section>

      <NativeTable presentation="document" data-print-lines className="mt-[1.6em] w-full border-collapse tabular-nums [&_td]:border-b [&_td]:border-[var(--nx-paper-rule)] [&_td]:px-[0.6em] [&_td]:py-[0.8em] [&_td]:align-top [&_th]:border-b [&_th]:border-[var(--nx-paper-ink)] [&_th]:px-[0.6em] [&_th]:py-[0.7em] [&_th]:text-left [&_th]:text-[0.82em] [&_th]:font-bold [&_th]:uppercase [&_th]:tracking-[0.08em]">
        <thead>
          <tr>
            <th scope="col">#</th>
            <th scope="col">Description</th>
            <th scope="col" className="text-right!">Qty</th>
            <th scope="col">Unit</th>
            <th scope="col" className="text-right!">Rate</th>
            <th scope="col" className="text-right!">Tax %</th>
            <th scope="col" className="text-right!">Amount</th>
          </tr>
        </thead>
        <tbody>
          {invoice.lines.map((item, index) => (
            <tr key={`${item.sku}-${index}`}>
              <td className="text-[var(--nx-paper-muted)]">{index + 1}</td>
              <td>
                <strong className="block">{item.sku || "Charge"}</strong>
                <small className="block text-[0.9em] text-[var(--nx-paper-muted)]">{item.desc}</small>
              </td>
              <td className="text-right">{figure(item.qty)}</td>
              <td>{item.uom || "Each"}</td>
              <td className="text-right">{figure(item.rate, currency)}</td>
              <td className="text-right">{Number(item.tax).toFixed(1)}</td>
              <td className="text-right">{figure(item.qty * item.rate, currency)}</td>
            </tr>
          ))}
        </tbody>
      </NativeTable>

      <section data-print-close className="grid grid-cols-[1fr_minmax(15em,0.75fr)] gap-[2.6em] pt-[1.4em]">
        <div>
          <span className={label}>Amount in words</span>
          <div className="text-[1.25em] font-semibold leading-[1.35]">{amountInWords(total, currency)}</div>
          <p className="mt-[1em] mb-0 text-[0.9em] text-[var(--nx-paper-muted)]">
            {invoice.notes ? `${invoice.notes} ` : ""}
            {INVOICE_ISSUER.terms}
          </p>
        </div>
        <dl className="m-0 [&>div]:flex [&>div]:justify-between [&>div]:gap-[1em] [&>div]:border-b [&>div]:border-[var(--nx-paper-rule)] [&>div]:py-[0.45em] [&_dd]:m-0 [&_dd]:font-semibold [&_dt]:text-[var(--nx-paper-muted)]">
          <div><dt>Subtotal</dt><dd>{currency} {figure(sub, currency)}</dd></div>
          <div><dt>Sales tax</dt><dd>{currency} {figure(tax, currency)}</dd></div>
          <div className="mt-[0.3em] border-y-[0.17em]! border-[var(--nx-paper-ink)]!">
            <dt className="font-bold uppercase tracking-[0.08em] text-[var(--nx-paper-ink)]!">{quotation ? "Total" : "Total due"}</dt>
            <dd className="text-[1.35em] font-extrabold!">{currency} {figure(total, currency)}</dd>
          </div>
          {!quotation && received > 0 ? (
            <>
              <div><dt>Received</dt><dd>{currency} {figure(received, currency)}</dd></div>
              <div><dt>Balance due</dt><dd>{currency} {figure(balance, currency)}</dd></div>
            </>
          ) : null}
        </dl>
      </section>

      <footer data-print-footer className="mt-[2.6em] grid grid-cols-2 gap-[2.4em] border-t border-[var(--nx-paper-rule)] pt-[1.2em]">
        <div>
          <span className={label}>Remittance</span>
          <span className="block text-[0.9em] text-[var(--nx-paper-muted)]">{INVOICE_ISSUER.bank}</span>
          <span className="block text-[0.9em] text-[var(--nx-paper-muted)]">{INVOICE_ISSUER.account}</span>
          <span className="block text-[0.9em] text-[var(--nx-paper-muted)]">{quotation ? `Quote ${invoice.code} on your purchase order.` : `Quote ${invoice.code} on every payment.`}</span>
        </div>
        <div className="grid grid-cols-3 gap-[1.2em] self-end text-center text-[0.88em] text-[var(--nx-paper-muted)]">
          {["Prepared by", "Reviewed by", "Authorised signatory"].map((signature) => (
            <div key={signature}>
              <i className="mb-[0.5em] block border-t border-[var(--nx-paper-rule)]" />
              {signature}
            </div>
          ))}
        </div>
      </footer>
    </article>
  );
}

/**
 * Full-screen PDF view of an invoice or quotation with Download, Print and
 * zoom. There is deliberately no email action (meeting of 11 Nov 2026): the
 * user downloads the PDF and sends it themselves. `autoPrint` opens the
 * browser print dialog once the sheet has rendered.
 */
export function InvoicePdfViewer({
  input,
  customerLabel,
  onClose,
  autoPrint = false,
}: {
  input: InvoicePdfInput;
  customerLabel: string;
  onClose: () => void;
  autoPrint?: boolean;
}) {
  const [zoom, setZoom] = useState(fitZoom);

  useEffect(() => {
    const onResize = () => setZoom((current) => Math.min(current, fitZoom()));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    if (!autoPrint) return;
    const timer = window.setTimeout(() => window.print(), 150);
    return () => window.clearTimeout(timer);
  }, [autoPrint]);

  const toolbarButton = viewerToolbarButton;

  return (
    <DocumentViewerFrame
      label={`${input.invoice.kind === "quotation" ? "Quotation" : "Invoice"} ${input.invoice.code} PDF`}
      title={`${input.invoice.code}.pdf`}
      subtitle={`1 page · ${customerLabel}`}
      iconClassName="text-[var(--nx-emphasis-danger)]"
      onClose={onClose}
      tools={
        <>
        <div className="flex items-center gap-1">
          <Button type="button" size="icon" variant="outline" className={toolbarButton} aria-label="Zoom out" onClick={() => setZoom((value) => Math.max(0.4, Math.round((value - 0.1) * 10) / 10))}>
            <Minus />
          </Button>
          <span className="min-w-12 text-center text-xs" aria-live="polite">{Math.round(zoom * 100)}%</span>
          <Button type="button" size="icon" variant="outline" className={toolbarButton} aria-label="Zoom in" onClick={() => setZoom((value) => Math.min(1.6, Math.round((value + 0.1) * 10) / 10))}>
            <Plus />
          </Button>
        </div>
        <Button type="button" variant="outline" className={toolbarButton} onClick={() => downloadInvoicePdf(input)}>
          <Download /> Download
        </Button>
        <Button type="button" variant="outline" className={toolbarButton} onClick={() => window.print()}>
          <Printer /> Print
        </Button>
        </>
      }
    >
      <InvoiceSheet {...input} zoom={zoom} />
    </DocumentViewerFrame>
  );
}
