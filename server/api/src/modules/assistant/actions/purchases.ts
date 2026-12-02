import { randomUUID } from "node:crypto";
import { procurementLookupQuerySchema, purchaseLineSchema, savePurchaseInputSchema } from "@nexora/contracts";
import {
  amountField,
  choiceField,
  dateField,
  linesOf,
  money,
  recordField,
  sum,
  textField,
  times,
  valueOf,
  type ActionDefinition,
  type FieldValues,
  type ReadBack,
} from "./fields.js";

/** Purchase requests saved as drafts through the procurement repository (assistant plan, Phase 7, wave B). */
const estimate = (values: FieldValues) =>
  sum(linesOf(values, "lines").map((line) => times(line.quantity?.value ?? "0", line.price?.value ?? "0")));
const noProduct = (scope: { line?: { values: FieldValues } | undefined }) => !scope.line?.values.product;

export const purchaseRequestCreate: ActionDefinition = {
  id: "purchase-request.create",
  mode: "create",
  noun: "purchase request",
  label: "New purchase request",
  permissions: ["procurement.document.create", "procurement.document.read"],
  available: (sources) => Boolean(sources.purchases),
  fields: [
    dateField("document_date", "Date", "What is the request date?"),
    choiceField("currency", "Currency", "Which currency are the prices in?", async (action) =>
      (await action.sources.purchases!.options(action.context, action.company)).currencies.map((currency) => ({
        label: currency.code,
        value: currency.code,
      })),
    ),
    dateField("due_date", "Needed by", "When is it needed by? Skip if there is no date.", { required: false }),
    {
      key: "lines",
      label: "Items",
      prompt: "",
      required: true,
      async parse() {
        return { error: "" };
      },
      lines: {
        noun: "item",
        max: 20,
        describe: (line) =>
          `${line.product?.meta?.name ?? line.description?.display} · ${line.quantity?.display} ${
            line.product?.meta?.uom ?? line.uom?.display ?? ""
          } × ${line.price?.display}`,
        fields: [
          recordField(
            "product",
            "Product",
            "Which product? Type its code or name, or skip for an item that is not in the catalogue.",
            async (action, search) =>
              (
                await action.sources.purchases!.products(
                  action.context,
                  procurementLookupQuerySchema.parse({ company_id: action.company, search, limit: 25 }),
                )
              ).items.map((item) => ({
                value: item.id,
                code: item.code,
                name: item.name,
                label: `${item.code} · ${item.name}`,
                meta: { name: item.name, uom: item.uom },
              })),
            { noun: "product", required: false },
          ),
          textField("description", "Description", "Describe the item.", purchaseLineSchema.shape.description, {
            required: true,
            applies: noProduct,
          }),
          textField("uom", "Unit", "In what unit (for example Each, Box or Kg)?", purchaseLineSchema.shape.uom, {
            required: true,
            applies: noProduct,
          }),
          amountField("quantity", "Quantity", "How many?", purchaseLineSchema.shape.quantity),
          amountField(
            "price",
            "Estimated unit price",
            "What is the estimated unit price?",
            purchaseLineSchema.shape.unit_price,
          ),
        ],
      },
    },
    textField(
      "notes",
      "Reason",
      "Why is it needed? Skip if you'd rather not say.",
      savePurchaseInputSchema.shape.notes,
    ),
  ],
  totals: (values) => [
    { field: "Estimated total", value: `${valueOf(values, "currency") ?? ""} ${money(estimate(values))}`.trim() },
  ],
  async execute(action, values, key) {
    const input = savePurchaseInputSchema.parse({
      company_id: action.company,
      kind: "request",
      document_date: valueOf(values, "document_date"),
      currency: valueOf(values, "currency"),
      ...(values.due_date ? { due_date: values.due_date.value } : {}),
      ...(values.notes ? { notes: values.notes.value } : {}),
      lines: linesOf(values, "lines").map((line) => ({
        ...(line.product ? { product_id: line.product.value } : {}),
        description: line.product?.meta?.name ?? line.description!.value,
        uom: line.product?.meta?.uom ?? line.uom!.value,
        quantity: line.quantity!.value,
        unit_price: line.price!.value,
        tax_percent: "0",
      })),
    });
    return (await action.sources.purchases!.save(action.context, null, input, key, randomUUID())).record;
  },
  async readBack(action, id): Promise<ReadBack> {
    const record = await action.sources.purchases!.get(action.context, action.company, id);
    const amount = `${record.currency} ${money(record.total_amount)}`;
    return {
      name: `(${record.state}, estimated ${amount})`,
      evidence: {
        source: "purchase-request",
        record_id: record.id,
        label: record.code,
        detail: `${record.state === "draft" ? "Draft" : record.state} · ${record.lines.length} item${record.lines.length === 1 ? "" : "s"} · ${amount}`,
      },
      facts: { lines: String(record.lines.length), total: record.total_amount, state: record.state },
    };
  },
  expect: (values) => ({ lines: String(linesOf(values, "lines").length), total: estimate(values), state: "draft" }),
  nextStep:
    "Next step: open it in Purchases, choose an approver and submit it for approval. Once approved, it can become an RFQ or a purchase order.",
};
