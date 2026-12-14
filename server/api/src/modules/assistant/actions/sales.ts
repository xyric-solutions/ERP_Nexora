import { randomUUID } from "node:crypto";
import { salesDocumentInputSchema } from "@nexora/contracts";
import { dateField, linesOf, money, valueOf, type ActionDefinition, type ReadBack } from "./fields.js";
import {
  currencyField,
  customerField,
  discountProblem,
  dueDateField,
  locationField,
  paymentTermField,
  projectField,
  referenceField,
  salesClosingFields,
  salesLinesField,
  salesLinesInput,
  salesNet,
  salesOptionalInput,
  taxTreatment,
  validUntilField,
  warehouseField,
} from "./sales-forms.js";
import { salesAllowed } from "./sales-steps.js";

/**
 * Sales quotations, orders and invoices saved as drafts through the sales repository
 * (assistant plan, Phase 7, wave B; every form field in Phase S, S3). Customer, currency,
 * project, location, warehouse, each item, its unit and tax are chosen from the sales
 * lookups, so only records the sales screen offers can be picked.
 */
type Kind = "quotation" | "order" | "invoice";

const nouns: Record<Kind, string> = { quotation: "quotation", order: "sales order", invoice: "sales invoice" };
const sources = { quotation: "quotation", order: "sales-order", invoice: "sales-invoice" } as const;

function salesDefinition(kind: Kind): ActionDefinition {
  const noun = nouns[kind];
  return {
    id: `sales-${kind}.create`,
    mode: "create",
    record: sources[kind],
    noun,
    label: `New ${noun}`,
    permissions: ["sales.document.create", "sales.document.read"],
    available: (sources) => Boolean(sources.sales),
    fields: [
      customerField(),
      dateField("document_date", "Date", `What is the ${noun} date?`),
      currencyField(),
      projectField(),
      locationField(),
      warehouseField(),
      referenceField(),
      ...(kind === "quotation" ? [validUntilField()] : []),
      // Payment terms work out the due date; a due date is asked only without them.
      ...(kind === "invoice" ? [paymentTermField(), dueDateField((scope) => !scope.values.payment_term)] : []),
      salesLinesField(),
      ...salesClosingFields(),
    ],
    form: {
      schema: salesDocumentInputSchema,
      set: {
        company_id: "The company in use.",
        kind: `The document asked for (${noun}).`,
        expected_version: "Only for changes to an existing document.",
        "lines.id": "Given by the module to each new line.",
        "lines.description": "The product's name, as the screen fills it.",
        source_id:
          "A new document from scratch has none; one made from another is the sales-*.derive request (F3), which the module's derive fills.",
        "lines.source_line_id": "As above.",
        approver_id:
          "Named by the submit step (S1), as on the screen; only a quotation (or recurring bill) has a reviewer.",
        "lines.dimensions": "Not on the Sales screen: lines take the document's project and location.",
        template_id: "Only on an invoice generated from a recurring bill (sales-invoice.generate).",
        "lines.template_line_id": "As above.",
        billing_period: "As above.",
        recurrence: "Recurring bills only (sales-recurring.create).",
        ...(kind === "quotation" ? {} : { valid_until: "Quotations only, as on the screen." }),
        ...(kind === "invoice"
          ? {}
          : {
              due_date: "Invoices only, as on the screen.",
              payment_term: "Invoices only, as on the screen.",
            }),
      },
    },
    // "…, and confirm it": what confirming needs is asked now, not left out.
    ...(kind === "quotation" ? {} : { toConfirm: ["lines.0.tax", "no_tax_reason"] }),
    problem: (values) => discountProblem(values),
    totals: (values) => [
      { field: "Total before tax", value: `${valueOf(values, "currency") ?? ""} ${money(salesNet(values))}`.trim() },
      ...taxTreatment(values),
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
        ...salesOptionalInput(values),
        ...(values.valid_until ? { valid_until: values.valid_until.value } : {}),
        ...(values.payment_term ? { payment_term: values.payment_term.value } : {}),
        ...(values.due_date ? { due_date: values.due_date.value } : {}),
        lines: salesLinesInput(values),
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
          allowed: salesAllowed(record, action).join(","),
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
        ? "Next step: submit it for approval, naming its reviewer."
        : "Next step: whoever created it confirms it in Sales when it is ready.",
  };
}

export const salesActions: readonly ActionDefinition[] = [
  salesDefinition("quotation"),
  salesDefinition("order"),
  salesDefinition("invoice"),
];
