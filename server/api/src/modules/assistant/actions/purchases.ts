import { randomUUID } from "node:crypto";
import {
  procurementLookupQuerySchema,
  purchaseLineSchema,
  purchaseQuerySchema,
  savePurchaseInputSchema,
} from "@nexora/contracts";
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
  type ActionContext,
  type ActionDefinition,
  type FieldValues,
  type ReadBack,
  type RecordChoice,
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

// ——— Purchase orders (wave C): only from an approved purchase request or RFQ ———

type Source = Awaited<ReturnType<NonNullable<ActionContext["sources"]["purchases"]>["get"]>>;

/** Approved requests and RFQs a purchase order can start from. */
async function orderSources(action: ActionContext, search: string): Promise<RecordChoice[]> {
  const lists = await Promise.all(
    (["request", "rfq"] as const).map((kind) =>
      action.sources.purchases!.list(
        action.context,
        purchaseQuerySchema.parse({ company_id: action.company, kind, state: "approved", search, limit: 25 }),
      ),
    ),
  );
  return lists
    .flatMap((list) => list.items)
    .map((document) => ({
      value: document.id,
      code: document.code,
      name: document.code,
      label: `${document.code} · ${document.supplier_name ?? (document.kind === "rfq" ? "quotation" : "no supplier yet")} · ${
        document.lines.length
      } item${document.lines.length === 1 ? "" : "s"} · ${document.currency} ${money(document.total_amount)}`,
      meta: {
        supplier: document.supplier_id ?? "",
        invited: document.kind === "rfq" ? document.invited_supplier_ids.join(",") : "",
      },
    }));
}

/** The supplier an order goes to when its source names exactly one. */
const sourceSupplier = (meta: Record<string, string> | undefined) =>
  meta?.supplier || (meta?.invited && !meta.invited.includes(",") ? meta.invited : "");

export const purchaseOrderCreate: ActionDefinition = {
  id: "purchase-order.create",
  mode: "create",
  noun: "purchase order",
  label: "New purchase order",
  permissions: ["procurement.document.create", "procurement.document.read", "procurement.vendor.read"],
  available: (sources) => Boolean(sources.purchases),
  async prepare(action) {
    if ((await orderSources(action, "")).length) return undefined;
    return {
      status: "help",
      message:
        'A purchase order starts from an approved purchase request or RFQ, and there is none in this company yet. I can create a purchase request for you: say "Raise a purchase request". Once it is approved, ask me for the purchase order again.',
      links: [],
    };
  },
  fields: [
    recordField(
      "source",
      "From",
      "Which approved purchase request or RFQ is it for? Type its code.",
      (action, search) => orderSources(action, search),
      { noun: "approved request or RFQ" },
    ),
    recordField(
      "supplier_id",
      "Supplier",
      "Which supplier is the order for?",
      async (action, search, scope) => {
        const invited = scope.values.source?.meta?.invited?.split(",").filter(Boolean) ?? [];
        const directory = await action.sources.purchases!.suppliers(
          action.context,
          purchaseQuerySchema.parse({ company_id: action.company, search: invited.length ? "" : search, limit: 50 }),
        );
        const wanted = search.toLowerCase();
        return (
          directory.items
            .filter((supplier) => supplier.status === "active" && supplier.risk_status !== "blocked")
            // An RFQ's order goes to one of the suppliers it invited.
            .filter((supplier) => !invited.length || invited.includes(supplier.id))
            .filter((supplier) => !wanted || `${supplier.code} ${supplier.name}`.toLowerCase().includes(wanted))
            .map((supplier) => ({
              value: supplier.id,
              code: supplier.code,
              name: supplier.name,
              label: `${supplier.code} · ${supplier.name}`,
            }))
        );
      },
      {
        noun: "supplier",
        applies: (scope) => Boolean(scope.values.source) && !sourceSupplier(scope.values.source?.meta),
      },
    ),
    dateField("document_date", "Date", "What is the order date?"),
  ],
  async execute(action, values, key) {
    const source: Source = await action.sources.purchases!.get(action.context, action.company, values.source!.value);
    // The order copies the approved source as the purchase order screen does; the module checks every line again.
    const input = savePurchaseInputSchema.parse({
      company_id: action.company,
      kind: "order",
      source_id: source.id,
      supplier_id: values.supplier_id?.value ?? (sourceSupplier(values.source?.meta) || null),
      approver_id: source.request_approver_id ?? source.approver_id ?? null,
      currency: source.currency,
      document_date: values.document_date!.value,
      ...(source.discount_amount ? { discount_amount: source.discount_amount } : {}),
      ...(source.additional_charges?.length
        ? {
            additional_charges: source.additional_charges.map((charge) => ({
              ...charge,
              id: `charge-${randomUUID()}`,
              source_charge_id: charge.id,
            })),
          }
        : {}),
      lines: source.lines.map((line) => ({ ...line, id: `line-${randomUUID()}`, source_line_id: line.id ?? null })),
    });
    return (await action.sources.purchases!.save(action.context, null, input, key, randomUUID())).record;
  },
  async readBack(action, id): Promise<ReadBack> {
    const record = await action.sources.purchases!.get(action.context, action.company, id);
    const amount = `${record.currency} ${money(record.total_amount)}`;
    return {
      name: `to ${record.supplier_name ?? "the supplier"} from ${record.source_code ?? "its source"} (${record.state}, ${amount})`,
      evidence: {
        source: "purchase-order",
        record_id: record.id,
        label: record.code,
        detail: `${record.state === "draft" ? "Draft" : record.state} · ${record.supplier_name ?? ""} · ${amount}`,
      },
      facts: { source: record.source_id ?? "", state: record.state },
    };
  },
  expect: (values) => ({ source: values.source!.value, state: "draft" }),
  nextStep:
    "Next step: open it in Purchases and submit it for approval. It goes to the request's approver; you can't approve your own order without self-approval rights.",
};
