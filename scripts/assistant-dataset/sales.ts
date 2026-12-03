import assert from "node:assert/strict";
import * as contract from "@nexora/contracts";
import { SourceSalesRepository } from "../../server/api/src/modules/sales/source-repository.js";
import { pool } from "./guard.js";
import { corr, type Actors, type ActorContext } from "./actors.js";
import { scaleKey, type Checkpoint } from "./checkpoint.js";
import type { MasterIds, Repositories } from "./masters.js";
import type { MasterPlan } from "./plan-masters.js";
import { invoiceTotal, type SalesLine, type SalesPlan } from "./plan-sales.js";
import { toMoney } from "./random.js";
import { earlier, stage, type Timeline } from "./timeline.js";

const reason = "Assistant Scale Test sales activity";

interface SavedDocument {
  id: string;
  version: number;
  code: string;
  lineIds: string[];
}

interface PostedInvoice extends SavedDocument {
  /** AR open item (equals the posting operation id); null when the invoice is not posted. */
  item: string | null;
}

interface Context {
  progress: Checkpoint;
  actors: Actors;
  company_id: string;
  masters: MasterPlan;
  ids: MasterIds;
  repos: Repositories;
  sales: SourceSalesRepository;
}

const saved = (detail: { record: { id: string; version: number; code: string; lines: { id: string }[] } }): SavedDocument => ({
  id: detail.record.id,
  version: detail.record.version,
  code: detail.record.code,
  lineIds: detail.record.lines.map((line) => line.id),
});

function dimensions(ctx: Context, customer: number) {
  return {
    project_id: ctx.ids.projects[customer % ctx.ids.projects.length]!,
    location_id: ctx.ids.locations[customer % ctx.ids.locations.length]!,
  };
}

function lineInputs(ctx: Context, lines: SalesLine[]) {
  return lines.map((line) => ({
    product_id: ctx.ids.products[line.product]!,
    description: ctx.masters.products[line.product]!.name,
    quantity: String(line.quantity),
    unit_price: toMoney(line.price),
  }));
}

/** Approves a draft as its maker (no named approver), returning the approved document. */
async function approve(ctx: Context, document: SavedDocument, key: string): Promise<SavedDocument> {
  const detail = await ctx.sales.action(
    ctx.actors.maker,
    document.id,
    contract.salesActionSchema.parse({ company_id: ctx.company_id, expected_version: document.version, action: "approve", reason }),
    key,
    corr(),
  );
  assert.equal(detail.record.state, "approved", `${document.code} was not approved`);
  return saved(detail);
}

/** A derived draft is read once and checkpointed, so a rerun never re-derives a different payload. */
async function derivedDraft(ctx: Context, key: string, source: SavedDocument, kind: contract.SalesKind, date: string, warehouse?: string) {
  return ctx.progress.step(`derive:${key}`, () =>
    ctx.sales.derive(ctx.actors.maker, source.id, {
      company_id: ctx.company_id,
      expected_version: source.version,
      kind,
      document_date: date,
      ...(warehouse ? { warehouse_id: warehouse } : {}),
    }),
  );
}

/** Runs the finance posting chain (prepare → submit → approve → post) for an approved invoice or credit. */
async function postToReceivables(ctx: Context, document: SavedDocument, key: string) {
  const { maker, checker, poster } = ctx.actors;
  let operation = await ctx.repos.subledger.prepareSales(
    maker,
    document.id,
    { company_id: ctx.company_id, expected_version: document.version, reason },
    scaleKey(key, "prepare"),
  );
  for (const [actor, action] of [[maker, "submit"], [checker, "approve"], [poster, "post"]] as const)
    operation = await ctx.repos.subledger.action(
      actor,
      operation.id,
      { company_id: ctx.company_id, expected_version: operation.version, action, reason },
      scaleKey(key, action),
    );
  assert.equal(operation.state, "posted", `${document.code} did not post to receivables`);
  return operation.id;
}

/** Runs submit (maker) → approve (checker) → post (poster) for a subledger operation. */
async function postOperation(ctx: Context, operation: { id: string; version: number }, key: string) {
  let current = operation;
  let state = "";
  for (const [actor, action] of [[ctx.actors.maker, "submit"], [ctx.actors.checker, "approve"], [ctx.actors.poster, "post"]] as [ActorContext, "submit" | "approve" | "post"][]) {
    const next = await ctx.repos.subledger.action(actor, current.id, { company_id: ctx.company_id, expected_version: current.version, action, reason }, scaleKey(key, action));
    current = next;
    state = next.state;
  }
  assert.equal(state, "posted", `${key} did not post`);
}

/** Runs the stock chain for an approved delivery or return. */
async function postStock(ctx: Context, document: SavedDocument, date: string, key: string) {
  let movement = await ctx.sales.prepareStock(
    ctx.actors.maker,
    document.id,
    { company_id: ctx.company_id, expected_version: document.version, reason, date },
    scaleKey(key, "stock"),
    corr(),
  );
  for (const [role, action] of [["maker", "submit"], ["checker", "approve"], ["poster", "post"]] as const)
    movement = await ctx.repos.stock.action(
      ctx.actors[role],
      movement.id,
      { company_id: ctx.company_id, expected_version: movement.version, action, reason },
      scaleKey(key, `stock-${action}`),
      corr(),
    );
  assert.equal(movement.state, "posted", `${document.code} stock did not post`);
}

export function scheduleSales(timeline: Timeline, plan: SalesPlan, base: Omit<Context, "sales">) {
  const ctx: Context = { ...base, sales: new SourceSalesRepository(pool) };
  const { company_id } = ctx;
  const customerId = (index: number) => ctx.ids.customers[index]!;
  const currency = (customer: number) => ctx.masters.customers[customer]!.currency;

  for (const quotation of plan.quotations)
    timeline.add({
      date: quotation.date,
      stage: stage.document,
      key: `sales:quotation:${quotation.index}`,
      run: async () => {
        const key = scaleKey("quotation", quotation.index);
        let document = saved(
          await ctx.sales.save(
            ctx.actors.maker,
            null,
            contract.salesDocumentInputSchema.parse({
              company_id,
              kind: "quotation",
              customer_id: customerId(quotation.customer),
              currency: currency(quotation.customer),
              document_date: quotation.date,
              valid_until: null,
              no_tax_reason: "Scale Test quotation without tax",
              ...dimensions(ctx, quotation.customer),
              lines: lineInputs(ctx, quotation.lines),
            }),
            key,
            corr(),
          ),
        );
        if (quotation.outcome !== "draft") document = await approve(ctx, document, scaleKey("quotation", quotation.index, "approve"));
        return document;
      },
    });

  for (const order of plan.orders)
    timeline.add({
      date: order.date,
      stage: stage.derived,
      key: `sales:order:${order.index}`,
      run: async () => {
        const key = scaleKey("order", order.index);
        const input =
          order.quotation === null
            ? contract.salesDocumentInputSchema.parse({
                company_id,
                kind: "order",
                customer_id: customerId(order.customer),
                currency: currency(order.customer),
                document_date: order.date,
                no_tax_reason: "Scale Test order without tax",
                warehouse_id: order.warehouse === null ? null : ctx.ids.warehouses[order.warehouse],
                ...dimensions(ctx, order.customer),
                lines: lineInputs(ctx, order.lines),
              })
            : await derivedDraft(ctx, key, earlier<SavedDocument>(ctx.progress, `sales:quotation:${order.quotation}`), "order", order.date);
        let document = saved(await ctx.sales.save(ctx.actors.maker, null, input, key, corr()));
        if (order.approved) document = await approve(ctx, document, scaleKey("order", order.index, "approve"));
        return document;
      },
    });

  for (const delivery of plan.deliveries) {
    timeline.add({
      date: delivery.date,
      stage: stage.stock,
      key: `sales:delivery:${delivery.index}`,
      run: async () => {
        const key = scaleKey("delivery", delivery.index);
        const order = earlier<SavedDocument>(ctx.progress, `sales:order:${delivery.order}`);
        const input = await derivedDraft(ctx, key, order, "delivery", delivery.date, ctx.ids.warehouses[delivery.warehouse]);
        const document = await approve(ctx, saved(await ctx.sales.save(ctx.actors.maker, null, input, key, corr())), scaleKey("delivery", delivery.index, "approve"));
        await postStock(ctx, document, delivery.date, key);
        return document;
      },
    });
    const returned = delivery.return;
    if (returned)
      timeline.add({
        date: returned.date,
        stage: stage.stock,
        key: `sales:return:${returned.index}`,
        run: async () => {
          const key = scaleKey("return", returned.index);
          const source = earlier<SavedDocument>(ctx.progress, `sales:delivery:${delivery.index}`);
          const draft = await derivedDraft(ctx, key, source, "return", returned.date, ctx.ids.warehouses[delivery.warehouse]);
          // Return one unit of the first delivered line.
          const input = { ...draft, lines: draft.lines.slice(0, 1).map((line) => ({ ...line, quantity: "1" })) };
          const document = await approve(ctx, saved(await ctx.sales.save(ctx.actors.maker, null, input, key, corr())), scaleKey("return", returned.index, "approve"));
          await postStock(ctx, document, returned.date, key);
          return document;
        },
      });
  }

  for (const invoice of plan.invoices) {
    timeline.add({
      date: invoice.date,
      stage: stage.posting,
      key: `sales:invoice:${invoice.index}`,
      run: async (): Promise<PostedInvoice> => {
        const key = scaleKey("invoice", invoice.index);
        const base =
          invoice.order === null
            ? contract.salesDocumentInputSchema.parse({
                company_id,
                kind: "invoice",
                customer_id: customerId(invoice.customer),
                currency: invoice.currency,
                document_date: invoice.date,
                no_tax_reason: "Scale Test invoice without tax",
                ...dimensions(ctx, invoice.customer),
                lines: lineInputs(ctx, invoice.lines),
              })
            : await derivedDraft(ctx, key, earlier<SavedDocument>(ctx.progress, `sales:order:${invoice.order}`), "invoice", invoice.date);
        // An explicit due date with no payment term keeps ageing deterministic.
        const input = { ...base, due_date: invoice.dueDate, payment_term: null };
        let document = saved(await ctx.sales.save(ctx.actors.maker, null, input, key, corr()));
        if (!invoice.posted) return { ...document, item: null };
        document = await approve(ctx, document, scaleKey("invoice", invoice.index, "approve"));
        const item = await postToReceivables(ctx, document, `invoice-${invoice.index}-ar`);
        return { ...document, item };
      },
    });

    for (const settlement of invoice.settlements)
      timeline.add({
        date: settlement.date,
        stage: stage.settlement,
        key: `sales:settlement:${settlement.index}`,
        run: async () => {
          const posted = earlier<PostedInvoice>(ctx.progress, `sales:invoice:${invoice.index}`);
          assert(posted.item, "Settlements need a posted invoice");
          const bank = ctx.ids.banks.find((row) => row.currency === invoice.currency);
          assert(bank, `No ${invoice.currency} bank for settlements`);
          const key = `settlement-${settlement.index}`;
          const operation = await ctx.repos.subledger.create(
            ctx.actors.maker,
            contract.subledgerSettlementSchema.parse({
              company_id,
              type: "settlement",
              date: settlement.date,
              reason: `Customer payment for ${posted.code}`,
              reference: `RCPT-${posted.code}`,
              party_id: customerId(invoice.customer),
              side: "receivable",
              bank_account_id: bank.bankAccountId,
              payment_currency: invoice.currency,
              payment_amount: toMoney(settlement.amount),
              allocations: [{ item_id: posted.item, amount: toMoney(settlement.amount) }],
            }),
            scaleKey(key, "create"),
          );
          await postOperation(ctx, operation, key);
          return operation.id;
        },
      });

    const credit = invoice.credit;
    if (credit)
      timeline.add({
        date: credit.date,
        stage: stage.adjustment,
        key: `sales:credit:${credit.index}`,
        run: async () => {
          const posted = earlier<PostedInvoice>(ctx.progress, `sales:invoice:${invoice.index}`);
          assert(posted.item, "Credit notes need a posted invoice");
          const key = scaleKey("credit", credit.index);
          const draft = await derivedDraft(ctx, key, posted, "credit", credit.date);
          const input = { ...draft, lines: draft.lines.slice(0, 1).map((line) => ({ ...line, quantity: "1" })) };
          const document = await approve(ctx, saved(await ctx.sales.save(ctx.actors.maker, null, input, key, corr())), scaleKey("credit", credit.index, "approve"));
          const creditItem = await postToReceivables(ctx, document, `credit-${credit.index}-ar`);
          // A posted credit note is a separate negative item; an offset applies it to the invoice.
          const offsetKey = `credit-${credit.index}-offset`;
          const offset = await ctx.repos.subledger.create(
            ctx.actors.maker,
            contract.subledgerOffsetSchema.parse({
              company_id,
              type: "offset",
              date: credit.date,
              reason: `Apply ${document.code} to ${posted.code}`,
              party_id: customerId(invoice.customer),
              side: "receivable",
              allocations: [
                { item_id: posted.item, amount: toMoney(credit.amount) },
                { item_id: creditItem, amount: toMoney(credit.amount) },
              ],
            }),
            scaleKey(offsetKey, "create"),
          );
          await postOperation(ctx, offset, offsetKey);
          return document;
        },
      });
  }
}

export const salesTotals = { invoiceTotal };
