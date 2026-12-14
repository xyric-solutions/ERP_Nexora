import { randomUUID } from "node:crypto";
import { purchaseLineSchema, purchaseQuerySchema, savePurchaseInputSchema } from "@nexora/contracts";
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
import {
  purchaseAnswerTotals,
  purchaseBudgetPeriodField,
  purchaseChargeFields,
  purchaseChargesInput,
  purchaseDimensionsField,
  purchaseDiscountProblem,
  purchaseDocumentDiscountField,
  purchaseLineDiscountField,
  purchaseLineNominalField,
  purchaseLinesInput,
  purchaseLineTaxField,
  purchaseNet,
  purchaseProductField,
  purchaseUnitField,
} from "./purchase-forms.js";
import { supplierChoices } from "./purchase-moves.js";
import { purchaseAllowed, purchaseSelfApproval } from "./purchase-steps.js";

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
    textField(
      "reference",
      "Reference",
      "Is there an external reference for it? Skip if none.",
      savePurchaseInputSchema.shape.reference,
      { hint: "Enter a reference of up to 128 characters." },
    ),
    {
      ...recordField(
        "supplier_id",
        "Preferred supplier",
        "Which supplier would you prefer? Type a code or name, or skip to leave it open.",
        (action, search) => supplierChoices(action, search),
        { noun: "supplier", required: false },
      ),
      skipped: "None",
    },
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
            line.unit?.display ?? line.product?.meta?.uom ?? line.uom?.display ?? ""
          } × ${line.price?.display}${line.discount ? ` less ${line.discount.display}` : ""}${
            line.tax ? ` · ${line.tax.display}` : ""
          }`,
        fields: [
          purchaseProductField(),
          textField("description", "Description", "Describe the item.", purchaseLineSchema.shape.description, {
            required: true,
            applies: noProduct,
          }),
          textField("uom", "Unit", "In what unit (for example Each, Box or Kg)?", purchaseLineSchema.shape.uom, {
            required: true,
            applies: noProduct,
          }),
          purchaseUnitField,
          amountField("quantity", "Quantity", "How many?", purchaseLineSchema.shape.quantity),
          {
            ...amountField(
              "price",
              "Estimated unit price",
              "What is the estimated unit price?",
              purchaseLineSchema.shape.unit_price,
            ),
            sends: "unit_price",
          },
          purchaseLineDiscountField,
          purchaseLineTaxField,
          purchaseLineNominalField,
        ],
      },
    },
    purchaseDocumentDiscountField,
    ...purchaseChargeFields,
    purchaseDimensionsField,
    purchaseBudgetPeriodField,
    textField(
      "notes",
      "Reason",
      "Why is it needed? Skip if you'd rather not say.",
      savePurchaseInputSchema.shape.notes,
    ),
  ],
  form: {
    schema: savePurchaseInputSchema,
    set: {
      company_id: "The company in use.",
      expected_version: "Only for changes to an existing document.",
      "lines.id": "Given by the module to each new line.",
      "lines.item_code": "Filled by the module from the chosen product.",
      "lines.product_name": "Filled by the module from the chosen product.",
      "lines.unit_snapshot": "Computed by the module from the line's unit.",
      "lines.tax_snapshot": "Computed by the module from the line's tax definition.",
      "lines.allocated_discount_amount": "Computed by the module from the document discount.",
      "additional_charges.tax_snapshot": "Computed by the module from the charge's tax definition.",
      invited_supplier_ids: "RFQs only.",
      bill_date: "Supplier bills only.",
      payment_term: "Supplier bills only.",
      allocations: "Supplier payments only.",
      payment_details: "Supplier payments only.",
      kind: "A purchase request.",
      source_id: "Requests don't start from another document.",
      "lines.source_line_id": "As above.",
      "lines.tax_percent": "The chosen tax's rate, as the screen fills it; 0 when no tax is chosen.",
      "lines.dimensions": "Asked once for the whole request (budget dimensions) and applied to every line.",
      "lines.budget_period_id": "Asked once for the whole request (spend period) and applied to every line.",
      "additional_charges.id": "Given by the assistant to the one charge the chat adds (more on the Purchases screen).",
      "additional_charges.source_charge_id": "Requests don't start from another document.",
      "additional_charges.tax_percent": "The chosen tax's rate; 0 when no tax is chosen.",
      "additional_charges.dimensions": "The request's budget dimensions, as for its lines.",
      "additional_charges.budget_period_id": "The request's spend period, as for its lines.",
      approver_id: "Chosen when it is submitted (the submit step asks who should approve it).",
    },
    later: {
      "lines.create_fixed_asset": "Phase FA: registering the item as a fixed asset.",
      "lines.asset_category_id": "Phase FA: as above.",
      "lines.asset_registration": "Phase FA: as above.",
    },
  },
  totals: (values) => {
    const totals = purchaseAnswerTotals(values);
    const currency = valueOf(values, "currency") ?? "";
    return [
      { field: "Estimated total", value: `${currency} ${money(totals?.total ?? estimate(values))}`.trim() },
      ...(totals && Number(totals.tax) > 0
        ? [{ field: "Of which tax", value: `${currency} ${money(totals.tax)}`.trim() }]
        : []),
    ];
  },
  problem: (values) => purchaseDiscountProblem(values),
  async execute(action, values, key) {
    const charges = purchaseChargesInput(values);
    const input = savePurchaseInputSchema.parse({
      company_id: action.company,
      kind: "request",
      document_date: valueOf(values, "document_date"),
      currency: valueOf(values, "currency"),
      ...(values.supplier_id ? { supplier_id: values.supplier_id.value } : {}),
      ...(values.due_date ? { due_date: values.due_date.value } : {}),
      ...(values.notes ? { notes: values.notes.value } : {}),
      ...(values.reference ? { reference: values.reference.value } : {}),
      ...(values.discount_amount ? { discount_amount: values.discount_amount.value } : {}),
      ...(charges ? { additional_charges: charges } : {}),
      lines: purchaseLinesInput(values),
    });
    return (await action.sources.purchases!.save(action.context, null, input, key, randomUUID())).record;
  },
  async readBack(action, id): Promise<ReadBack> {
    const record = await action.sources.purchases!.get(action.context, action.company, id);
    const amount = `${record.currency} ${money(record.total_amount)}`;
    return {
      name: `${record.supplier_name ? `for ${record.supplier_name} ` : ""}(${record.state}, estimated ${amount})`,
      evidence: {
        source: "purchase-request",
        record_id: record.id,
        label: record.code,
        detail: `${record.state === "draft" ? "Draft" : record.state} · ${record.supplier_name ? `${record.supplier_name} · ` : ""}${record.lines.length} item${record.lines.length === 1 ? "" : "s"} · ${amount}`,
      },
      facts: {
        lines: String(record.lines.length),
        supplier: record.supplier_id ?? "",
        // Before tax: the tax on each line depends on how Purchases spreads a document discount.
        net: purchaseNet(record),
        state: record.state,
        allowed: purchaseAllowed(record, action, await purchaseSelfApproval(action)).join(","),
      },
    };
  },
  expect: (values) => ({
    lines: String(linesOf(values, "lines").length),
    supplier: valueOf(values, "supplier_id") ?? "",
    net: purchaseAnswerTotals(values)?.net ?? estimate(values),
    state: "draft",
  }),
  nextStep:
    "Next step: submit it for approval (I ask who should approve it). Once approved, it can become an RFQ or a purchase order.",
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
      { noun: "approved request or RFQ", sends: "source_id" },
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
    dateField("due_date", "Expected by", "When do you expect delivery? Skip if there is no date.", {
      required: false,
    }),
    textField(
      "reference",
      "Reference",
      "Is there an external reference for it? Skip if none.",
      savePurchaseInputSchema.shape.reference,
      { hint: "Enter a reference of up to 128 characters." },
    ),
    textField("notes", "Notes", "Any notes or business purpose? Skip if none.", savePurchaseInputSchema.shape.notes),
  ],
  form: {
    schema: savePurchaseInputSchema,
    set: {
      company_id: "The company in use.",
      expected_version: "Only for changes to an existing document.",
      "lines.id": "Given by the module to each new line.",
      "lines.item_code": "Filled by the module from the chosen product.",
      "lines.product_name": "Filled by the module from the chosen product.",
      "lines.unit_snapshot": "Computed by the module from the line's unit.",
      "lines.tax_snapshot": "Computed by the module from the line's tax definition.",
      "lines.allocated_discount_amount": "Computed by the module from the document discount.",
      "additional_charges.tax_snapshot": "Computed by the module from the charge's tax definition.",
      invited_supplier_ids: "RFQs only.",
      bill_date: "Supplier bills only.",
      payment_term: "Supplier bills only.",
      allocations: "Supplier payments only.",
      payment_details: "Supplier payments only.",
      kind: "A purchase order.",
      lines: "Copied from the approved request or RFQ, as the order screen does; the module checks every line again.",
      additional_charges: "Copied from the source, as above.",
      discount_amount: "Copied from the source, as above.",
      currency: "The source's currency, as above.",
      approver_id: "The source request's approver, as the order screen does.",
    },
  },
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
      ...(values.due_date ? { due_date: values.due_date.value } : {}),
      ...(values.reference ? { reference: values.reference.value } : {}),
      ...(values.notes ? { notes: values.notes.value } : {}),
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
      facts: {
        source: record.source_id ?? "",
        state: record.state,
        allowed: purchaseAllowed(record, action, await purchaseSelfApproval(action)).join(","),
      },
    };
  },
  expect: (values) => ({ source: values.source!.value, state: "draft" }),
  nextStep:
    "Next step: submit it for approval. It goes to the request's approver; you can't approve your own order without self-approval rights.",
};
