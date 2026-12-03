import { randomUUID } from "node:crypto";
import { salesDocumentInputSchema, salesLookupQuerySchema } from "@nexora/contracts";
import {
  amountField,
  choiceField,
  companyToday,
  dateField,
  linesOf,
  money,
  recordField,
  sum,
  times,
  valueOf,
  type ActionContext,
  type ActionDefinition,
  type FieldValues,
  type ReadBack,
  type RecordChoice,
} from "./fields.js";

/**
 * Sales quotations, orders and invoices saved as drafts through the sales repository
 * (assistant plan, Phase 7, wave B). Customer, currency, project, location and each
 * item are chosen from the sales lookups, so only records the sales screen offers
 * can be picked.
 */
type Kind = "quotation" | "order" | "invoice";
type LookupKind = "customer" | "product" | "project" | "location" | "currency" | "tax";

async function lookup(action: ActionContext, kind: LookupKind, search: string, extra: Record<string, string> = {}) {
  return (
    await action.sources.sales!.lookups(
      action.context,
      salesLookupQuerySchema.parse({ company_id: action.company, kind, search, limit: 25, ...extra }),
    )
  ).items;
}

const asChoice = (item: { id: string; code: string; name: string }, meta?: Record<string, string>): RecordChoice => ({
  value: item.id,
  code: item.code,
  name: item.name,
  label: `${item.code} · ${item.name}`,
  ...(meta ? { meta } : {}),
});

const net = (values: FieldValues) =>
  sum(linesOf(values, "lines").map((line) => times(line.quantity?.value ?? "0", line.price?.value ?? "0")));

const nouns: Record<Kind, string> = { quotation: "quotation", order: "sales order", invoice: "sales invoice" };
const sources = { quotation: "quotation", order: "sales-order", invoice: "sales-invoice" } as const;

function salesDefinition(kind: Kind): ActionDefinition {
  const noun = nouns[kind];
  return {
    id: `sales-${kind}.create`,
    mode: "create",
    noun,
    label: `New ${noun}`,
    permissions: ["sales.document.create", "sales.document.read"],
    available: (sources) => Boolean(sources.sales),
    fields: [
      recordField(
        "customer_id",
        "Customer",
        "Which customer is it for? Type the customer's code or name.",
        async (action, search) =>
          (await lookup(action, "customer", search)).map((item) =>
            asChoice(item, item.currency ? { currency: item.currency } : undefined),
          ),
        { noun: "customer" },
      ),
      dateField("document_date", "Date", `What is the ${noun} date?`),
      choiceField("currency", "Currency", "Which currency?", async (action, scope) => {
        const preferred = scope.values.customer_id?.meta?.currency;
        const currencies = (await lookup(action, "currency", "")).map((item) => item.code);
        // The customer's usual currency first.
        return [...currencies]
          .sort((a, b) => Number(b === preferred) - Number(a === preferred))
          .map((code) => ({ label: code, value: code }));
      }),
      recordField(
        "project_id",
        "Project",
        "Which project is it for?",
        async (action, search) => (await lookup(action, "project", search)).map((item) => asChoice(item)),
        { noun: "project" },
      ),
      recordField(
        "location_id",
        "Location",
        "Which location is it for?",
        async (action, search) => (await lookup(action, "location", search)).map((item) => asChoice(item)),
        { noun: "location" },
      ),
      ...(kind === "quotation"
        ? [dateField("valid_until", "Valid until", "Until when is the quotation valid?", { required: false })]
        : []),
      ...(kind === "invoice"
        ? [
            dateField("due_date", "Due date", "When is it due? Skip to use the customer's payment terms.", {
              required: false,
            }),
          ]
        : []),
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
            `${line.product?.meta?.name ?? line.product?.display} · ${line.quantity?.display} × ${line.price?.display}${
              line.tax ? ` · ${line.tax.display}` : ""
            }`,
          fields: [
            recordField(
              "product",
              "Product",
              "Which product or service? Type its code or name.",
              async (action, search) =>
                (await lookup(action, "product", search)).map((item) =>
                  asChoice(item, {
                    name: item.name,
                    ...(item.price ? { price: item.price } : {}),
                    ...(item.currency ? { currency: item.currency } : {}),
                  }),
                ),
              { noun: "product" },
            ),
            amountField(
              "quantity",
              "Quantity",
              "How many?",
              salesDocumentInputSchema.shape.lines.element.shape.quantity,
            ),
            amountField(
              "price",
              "Unit price",
              "What is the unit price?",
              salesDocumentInputSchema.shape.lines.element.shape.unit_price,
              {
                // The product's sale price is offered when it is in the document's currency.
                async suggest(_action, scope) {
                  const product = scope.line?.values.product?.meta;
                  return product?.price && product.currency === scope.values.currency?.value
                    ? [{ label: money(product.price), value: product.price }]
                    : [];
                },
              },
            ),
            recordField(
              "tax",
              "Tax",
              "Which tax applies? Skip if none.",
              async (action, search, scope) =>
                (
                  await lookup(action, "tax", search, {
                    ...(scope.values.currency ? { currency: scope.values.currency.value } : {}),
                    as_of: scope.values.document_date?.value ?? (await companyToday(action)),
                  })
                ).map((item) => ({
                  ...asChoice(item),
                  label: `${item.code} · ${item.name}${item.tax_rate ? ` (${Number(item.tax_rate)}%)` : ""}`,
                })),
              { noun: "tax", required: false },
            ),
          ],
        },
      },
    ],
    totals: (values) => [
      { field: "Total before tax", value: `${valueOf(values, "currency") ?? ""} ${money(net(values))}`.trim() },
    ],
    async execute(action, values, key) {
      const input = salesDocumentInputSchema.parse({
        company_id: action.company,
        kind,
        customer_id: valueOf(values, "customer_id"),
        document_date: valueOf(values, "document_date"),
        currency: valueOf(values, "currency"),
        project_id: valueOf(values, "project_id"),
        location_id: valueOf(values, "location_id"),
        ...(values.valid_until ? { valid_until: values.valid_until.value } : {}),
        ...(values.due_date ? { due_date: values.due_date.value } : {}),
        lines: linesOf(values, "lines").map((line) => ({
          product_id: line.product!.value,
          description: line.product!.meta?.name ?? line.product!.display,
          quantity: line.quantity!.value,
          unit_price: line.price!.value,
          tax_definition_id: line.tax?.value ?? null,
        })),
      });
      return (await action.sources.sales!.save(action.context, null, input, key, randomUUID())).record;
    },
    async readBack(action, id): Promise<ReadBack> {
      const { record } = await action.sources.sales!.get(action.context, action.company, id);
      const amount = `${record.currency} ${money(record.total_amount)}`;
      return {
        name: `for ${record.customer_name} (${record.state}, ${amount})`,
        evidence: {
          source: sources[kind],
          record_id: record.id,
          label: record.code,
          detail: `${record.state === "draft" ? "Draft" : record.state} · ${record.customer_name} · ${amount}`,
        },
        facts: {
          customer: record.customer_id ?? "",
          lines: String(record.lines.length),
          state: record.state,
        },
        ...(record.readiness.length ? { note: `Before it can go ahead: ${record.readiness.join(" ")}` } : {}),
      };
    },
    expect: (values) => ({
      customer: valueOf(values, "customer_id") ?? "",
      lines: String(linesOf(values, "lines").length),
      state: "draft",
    }),
    nextStep:
      kind === "quotation"
        ? "Next step: open it in Sales, choose an approver and submit it for approval."
        : `Next step: review it in Sales and approve it when it is ready.`,
  };
}

export const salesActions: readonly ActionDefinition[] = [
  salesDefinition("quotation"),
  salesDefinition("order"),
  salesDefinition("invoice"),
];
