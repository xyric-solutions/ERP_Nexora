import assert from "node:assert/strict";
import * as contract from "@nexora/contracts";
import type { AccountLookup } from "./accounts.js";
import { corr, type Actors, type ActorContext } from "./actors.js";
import { scaleKey, type Checkpoint } from "./checkpoint.js";
import type { MasterIds, Repositories } from "./masters.js";
import type { MasterPlan } from "./plan-masters.js";
import type { PlannedPurchase } from "./plan-purchases.js";
import { toMoney } from "./random.js";
import { earlier, stage, type Timeline } from "./timeline.js";

const reason = "Assistant Scale Test procurement activity";

interface SavedPurchase {
  id: string;
  version: number;
  code: string;
  state: string;
  lines: contract.PurchaseDocument["lines"];
}

interface Context {
  progress: Checkpoint;
  actors: Actors;
  company_id: string;
  masters: MasterPlan;
  ids: MasterIds;
  repos: Repositories;
  account: AccountLookup;
}

const keep = (record: contract.PurchaseDocument): SavedPurchase => ({
  id: record.id,
  version: record.version,
  code: record.code,
  state: record.state,
  lines: record.lines,
});

/** A downstream line repeats the approved source line exactly and points back to it. */
function nextLines(source: SavedPurchase) {
  return source.lines.map((line) => ({
    source_line_id: line.id,
    item_code: line.item_code,
    ...(line.product_id ? { product_id: line.product_id, product_name: line.product_name } : {}),
    ...(line.nominal_account_id ? { nominal_account_id: line.nominal_account_id } : {}),
    description: line.description,
    quantity: line.quantity,
    uom: line.uom,
    unit_price: line.unit_price,
    tax_percent: line.tax_percent,
  }));
}

async function act(ctx: Context, actor: ActorContext, document: SavedPurchase, action: "submit" | "approve", key: string) {
  const result = await ctx.repos.procurement.action(
    actor,
    document.id,
    { company_id: ctx.company_id, expected_version: document.version, action, reason },
    key,
    corr(),
  );
  return keep(result.record);
}

/** Saves a purchase document, submits it, and (optionally) has the assigned checker approve it. */
async function saveAndDecide(ctx: Context, input: Record<string, unknown>, key: string, approve: boolean) {
  const saved = keep((await ctx.repos.procurement.save(ctx.actors.maker, null, contract.savePurchaseRequestSchema.parse({ company_id: ctx.company_id, ...input }), key, corr())).record);
  const submitted = await act(ctx, ctx.actors.maker, saved, "submit", `${key}-submit`);
  if (!approve) return submitted;
  const approved = await act(ctx, ctx.actors.checker, submitted, "approve", `${key}-approve`);
  assert.equal(approved.state, "approved", `${approved.code} was not approved`);
  return approved;
}

/** prepare → submit (maker) → approve (checker) → post (poster) for a bill or payment. */
async function postPayable(ctx: Context, document: SavedPurchase, key: string) {
  let operation = await ctx.repos.subledger.preparePurchase(
    ctx.actors.maker,
    document.id,
    { company_id: ctx.company_id, expected_version: document.version },
    scaleKey(key, "prepare"),
  );
  for (const [role, action] of [["maker", "submit"], ["checker", "approve"], ["poster", "post"]] as const)
    operation = await ctx.repos.subledger.action(
      ctx.actors[role],
      operation.id,
      { company_id: ctx.company_id, expected_version: operation.version, action, reason },
      scaleKey(key, action),
    );
  assert.equal(operation.state, "posted", `${document.code} did not post to payables`);
}

export function schedulePurchases(timeline: Timeline, plan: PlannedPurchase[], ctx: Context) {
  const supplierId = (index: number) => ctx.ids.suppliers[index]!;
  const approver = ctx.actors.userIds.checker;
  const bank = ctx.ids.banks.find((row) => row.currency === "PKR")!;

  for (const purchase of plan) {
    const key = (step: string) => scaleKey(`purchase-${purchase.index}`, step);
    const at = (step: string) => `purchase:${purchase.index}:${step}`;

    timeline.add({
      date: purchase.requestDate,
      stage: stage.document,
      key: at("request"),
      run: () =>
        saveAndDecide(
          ctx,
          {
            kind: "request",
            approver_id: approver,
            document_date: purchase.requestDate,
            currency: "PKR",
            reference: `PR-${purchase.index + 1}`,
            lines: purchase.lines.map((line) => ({
              ...(line.product === null
                ? { nominal_account_id: ctx.account(line.expense!).id }
                : { product_id: ctx.ids.products[line.product] }),
              description: line.description,
              quantity: String(line.quantity),
              uom: line.product === null ? "Each" : ctx.masters.products[line.product]!.unit,
              unit_price: toMoney(line.price),
              tax_percent: "0",
            })),
          },
          key("request"),
          purchase.requestApproved,
        ),
    });

    if (purchase.rfqDate)
      timeline.add({
        date: purchase.rfqDate,
        stage: stage.derived,
        key: at("rfq"),
        run: () => {
          const request = earlier<SavedPurchase>(ctx.progress, at("request"));
          return saveAndDecide(
            ctx,
            {
              kind: "rfq",
              source_id: request.id,
              supplier_id: supplierId(purchase.supplier),
              invited_supplier_ids: purchase.invited.map(supplierId),
              approver_id: approver,
              document_date: purchase.rfqDate,
              currency: "PKR",
              lines: nextLines(request),
            },
            key("rfq"),
            true,
          );
        },
      });

    if (purchase.orderDate)
      timeline.add({
        date: purchase.orderDate,
        stage: stage.derived,
        key: at("order"),
        run: () => {
          const source = earlier<SavedPurchase>(ctx.progress, at(purchase.rfqDate ? "rfq" : "request"));
          return saveAndDecide(
            ctx,
            { kind: "order", source_id: source.id, supplier_id: supplierId(purchase.supplier), approver_id: approver, document_date: purchase.orderDate, currency: "PKR", lines: nextLines(source) },
            key("order"),
            purchase.orderApproved,
          );
        },
      });

    if (purchase.receiptDate)
      timeline.add({
        date: purchase.receiptDate,
        stage: stage.stock,
        key: at("receipt"),
        run: async () => {
          const order = earlier<SavedPurchase>(ctx.progress, at("order"));
          const receipt = await saveAndDecide(
            ctx,
            { kind: "receipt", source_id: order.id, supplier_id: supplierId(purchase.supplier), approver_id: approver, document_date: purchase.receiptDate, currency: "PKR", lines: nextLines(order) },
            key("receipt"),
            true,
          );
          const firstGoods = purchase.lines.find((line) => line.product !== null);
          if (firstGoods) {
            // Goods receipts move no stock by themselves; post the stock receipt explicitly.
            let movement = await ctx.repos.stock.create(
              ctx.actors.maker,
              contract.stockMovementInputSchema.parse({
                company_id: ctx.company_id,
                kind: "receipt",
                source_id: receipt.id,
                warehouse_id: ctx.ids.warehouses[ctx.masters.products[firstGoods.product!]!.warehouse],
                date: purchase.receiptDate,
                reason,
              }),
              key("stock"),
              corr(),
            );
            for (const [role, action] of [["maker", "submit"], ["checker", "approve"], ["poster", "post"]] as const)
              movement = await ctx.repos.stock.action(
                ctx.actors[role],
                movement.id,
                { company_id: ctx.company_id, expected_version: movement.version, action, reason },
                key(`stock-${action}`),
                corr(),
              );
            assert.equal(movement.state, "posted");
          }
          return receipt;
        },
      });

    const bill = purchase.bill;
    if (bill)
      timeline.add({
        date: bill.date,
        stage: stage.posting,
        key: at("bill"),
        run: async () => {
          const order = earlier<SavedPurchase>(ctx.progress, at("order"));
          const document = await saveAndDecide(
            ctx,
            {
              kind: "bill",
              source_id: order.id,
              supplier_id: supplierId(purchase.supplier),
              approver_id: approver,
              document_date: bill.date,
              bill_date: bill.date,
              payment_term: null,
              due_date: bill.dueDate,
              reference: bill.reference,
              currency: "PKR",
              lines: nextLines(order),
            },
            key("bill"),
            true,
          );
          await postPayable(ctx, document, `purchase-${purchase.index}-ap`);
          return document;
        },
      });

    for (const payment of purchase.payments)
      timeline.add({
        date: payment.date,
        stage: stage.settlement,
        key: at(`payment-${payment.index}`),
        run: async () => {
          const billed = earlier<SavedPurchase>(ctx.progress, at("bill"));
          const amount = toMoney(payment.amount);
          const document = await saveAndDecide(
            ctx,
            {
              kind: "payment",
              supplier_id: supplierId(purchase.supplier),
              approver_id: approver,
              document_date: payment.date,
              currency: "PKR",
              allocations: [{ bill_id: billed.id, amount }],
              payment_details: {
                bank_account_id: bank.bankAccountId,
                entries: [{ supplier_id: supplierId(purchase.supplier), amount, mode: "bank_transfer", reference: `PAY-${billed.code}`, wht_rate: "0", additional_wht: "0" }],
              },
            },
            scaleKey("supplier-payment", payment.index),
            true,
          );
          await postPayable(ctx, document, `supplier-payment-${payment.index}-ap`);
          return document;
        },
      });
  }
}
