import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  billPaymentTerms,
  salesDerivedDraftInputSchema,
  salesDocumentInputSchema,
  salesLookupQuerySchema,
  salesQuerySchema,
  type SalesDetail,
  type SalesDocument,
} from "@nexora/contracts";
import {
  amountField,
  choiceField,
  companyToday,
  dateField,
  linesOf,
  money,
  readableDate,
  recordField,
  sum,
  textField,
  times,
  valueOf,
  type ActionContext,
  type ActionDefinition,
  type ActionField,
  type ActionTarget,
  type FieldChoice,
  type FieldScope,
  type FieldValue,
  type FieldValues,
  type ReadBack,
  type RecordChoice,
} from "./fields.js";
import {
  findSalesDocument,
  salesAllowed,
  salesDocumentReadBack,
  salesEditable,
  salesKinds,
  salesStepTarget,
  type SalesStepKind,
} from "./sales-steps.js";

/**
 * Phase S (S3): every field of the Sales form, editing a draft or rejected document, and
 * recurring bills (the template, and an invoice generated from it for one customer and
 * billing period). The rules are the Sales module's own (normalize.ts, derive.ts): the
 * assistant asks what the screen asks and explains a refusal before anything is saved.
 */

type LookupKind = "customer" | "product" | "warehouse" | "project" | "location" | "currency" | "tax" | "source";
const shape = salesDocumentInputSchema.shape;
const lineShape = shape.lines.element.shape;

export async function salesLookup(
  action: ActionContext,
  kind: LookupKind,
  search: string,
  extra: Record<string, string> = {},
) {
  return (
    await action.sources.sales!.lookups(
      action.context,
      salesLookupQuerySchema.parse({ company_id: action.company, kind, search, limit: 25, ...extra }),
    )
  ).items;
}

export const salesChoice = (
  item: { id: string; code: string; name: string },
  meta?: Record<string, string>,
): RecordChoice => ({
  value: item.id,
  code: item.code,
  name: item.name,
  label: `${item.code} · ${item.name}`,
  ...(meta ? { meta } : {}),
});

// ——— Amounts ———

const scaled = (value: string) => {
  const negative = value.trim().startsWith("-");
  const [whole, fraction = ""] = value.trim().replace(/^-/, "").split(".");
  const amount = BigInt(whole || "0") * 10n ** 8n + BigInt((fraction + "00000000").slice(0, 8));
  return negative ? -amount : amount;
};
const exceeds = (a: string, b: string) => scaled(a) > scaled(b);
const minus = (a: string, b: string) => {
  const value = scaled(a) - scaled(b);
  const sign = value < 0n ? "-" : "";
  const absolute = value < 0n ? -value : value;
  const fraction = (absolute % 10n ** 8n).toString().padStart(8, "0").replace(/0+$/, "");
  return `${sign}${absolute / 10n ** 8n}${fraction ? `.${fraction}` : ""}`;
};

/** A line's amount after its own discount. */
const lineNet = (line: FieldValues) =>
  minus(times(line.quantity?.value ?? "0", line.price?.value ?? "0"), line.discount?.value ?? "0");

/** The items' total after line discounts and the document discount, as Sales works it out. */
export function salesNet(values: FieldValues) {
  return minus(sum(linesOf(values, "lines").map(lineNet)), values.discount_amount?.value ?? "0");
}

/** A discount larger than what it discounts, said as Sales would refuse it. */
export function discountProblem(values: FieldValues): string | undefined {
  const lines = linesOf(values, "lines");
  for (const [index, line] of lines.entries()) {
    const gross = times(line.quantity?.value ?? "0", line.price?.value ?? "0");
    if (line.discount && exceeds(line.discount.value, gross))
      return `Item ${index + 1}'s discount (${money(line.discount.value)}) is more than the item's amount (${money(gross)}). Change the discount.`;
  }
  const items = sum(lines.map(lineNet));
  if (values.discount_amount && lines.length && exceeds(values.discount_amount.value, items))
    return `The document discount (${money(values.discount_amount.value)}) is more than the items' total after their own discounts (${money(items)}). Change the discount.`;
  return undefined;
}

// ——— Fields shared by the forms ———

export function customerField(): ActionField {
  return recordField(
    "customer_id",
    "Customer",
    "Which customer is it for? Type the customer's code or name.",
    async (action, search) =>
      (await salesLookup(action, "customer", search)).map((item) =>
        salesChoice(item, item.currency ? { currency: item.currency } : undefined),
      ),
    { noun: "customer" },
  );
}

/** Currencies the Sales screen offers, the customer's usual one first. */
export function currencyField(): ActionField {
  return choiceField("currency", "Currency", "Which currency?", async (action, scope) => {
    const preferred = scope.values.customer_id?.meta?.currency ?? scope.values.customers?.meta?.currency;
    const currencies = (await salesLookup(action, "currency", "")).map((item) => item.code);
    return [...currencies]
      .sort((a, b) => Number(b === preferred) - Number(a === preferred))
      .map((code) => ({ label: code, value: code }));
  });
}

/** The project or location of the customer's latest sales document (else the company's), filled in by quick mode. */
const latestPlace = (key: "project_name" | "location_name") => async (action: ActionContext, scope: FieldScope) => {
  const customer = scope.values.customer_id?.value;
  for (const extra of [
    ...(customer
      ? [
          { kind: "order", customer_id: customer },
          { kind: "invoice", customer_id: customer },
        ]
      : []),
    { kind: "order" },
    { kind: "invoice" },
  ]) {
    const found = await action.sources.sales
      ?.list?.(action.context, salesQuerySchema.parse({ company_id: action.company, limit: 5, ...extra }))
      .catch(() => undefined);
    const name = found?.items.find((row) => row[key])?.[key];
    if (name) return name;
  }
  return undefined;
};

export const projectField = (): ActionField => ({
  ...recordField(
    "project_id",
    "Project",
    "Which project is it for?",
    async (action, search) => (await salesLookup(action, "project", search)).map((item) => salesChoice(item)),
    { noun: "project" },
  ),
  usual: latestPlace("project_name"),
});

export const locationField = (): ActionField => ({
  ...recordField(
    "location_id",
    "Location",
    "Which location is it for?",
    async (action, search) => (await salesLookup(action, "location", search)).map((item) => salesChoice(item)),
    { noun: "location" },
  ),
  usual: latestPlace("location_name"),
});

/** Sales asks for it on deliveries and returns; elsewhere it is where the goods will ship from, if known. */
export function warehouseField(required = false): ActionField {
  return recordField(
    "warehouse_id",
    "Warehouse",
    required
      ? "Which warehouse do the goods move through?"
      : "Which warehouse will the goods ship from? Skip if it isn't decided yet.",
    async (action, search) => (await salesLookup(action, "warehouse", search)).map((item) => salesChoice(item)),
    { noun: "warehouse", required, skipped: "Not chosen yet" },
  );
}

export const referenceField = () =>
  textField(
    "reference",
    "Reference",
    "Is there a reference, such as the customer's PO number? Skip if none.",
    shape.reference,
  );

export const notesField = () => textField("notes", "Notes", "Any notes for the document? Skip if none.", shape.notes);

export const validUntilField = () =>
  dateField("valid_until", "Valid until", "Until when is the quotation valid?", { required: false });

const termLabel = (value: string | null | undefined) =>
  billPaymentTerms.find((term) => term.value === value)?.label ?? value ?? "";

/** The invoice's payment terms; skipped, Sales takes the customer's own terms. */
export function paymentTermField(): ActionField {
  return {
    ...choiceField(
      "payment_term",
      "Payment terms",
      "Which payment terms? Skip to use the customer's own terms or give a due date instead.",
      async () => billPaymentTerms.map((term) => ({ label: term.label, value: term.value })),
      false,
    ),
    skipped: "The customer's terms",
  };
}

/** A manual due date, asked only when no payment terms were chosen (terms work out the due date). */
export const dueDateField = (applies?: ActionField["applies"]) =>
  dateField("due_date", "Due date", "When is it due? Skip to use the customer's payment terms.", {
    required: false,
    ...(applies ? { applies } : {}),
    skipped: "From the customer's terms",
  });

export const documentDiscountField = (): ActionField => ({
  ...amountField(
    "discount_amount",
    "Document discount",
    "Any discount on the whole document, as an amount? Skip if none.",
    shape.discount_amount,
    { required: false },
  ),
  skipped: "None",
});

/**
 * Untaxed treatment: Sales lists every line without a tax as not ready until a reason is
 * recorded. Asked only when an item has no tax.
 */
export const noTaxReasonField = (applies?: ActionField["applies"]): ActionField => ({
  ...textField(
    "no_tax_reason",
    "Untaxed reason",
    "Some items have no tax. What is the approved reason for the untaxed treatment (for example, an exempt supply)? Skip to add it later: Sales lists it as missing until then.",
    z.string().trim().min(3).max(500),
    {
      required: false,
      hint: "Give a reason of 3 to 500 characters, or skip.",
      ...(applies ? { applies } : {}),
    },
  ),
  skipped: "Not given yet",
});

/** How the items are taxed, said before anything is saved: an untaxed item without a reason can't be confirmed. */
export function taxTreatment(values: FieldValues) {
  const lines = linesOf(values, "lines");
  if (!lines.length) return [];
  const without = lines.filter((line) => !line.tax).length;
  const taxes = [...new Set(lines.flatMap((line) => (line.tax ? [line.tax.display] : [])))].join(", ");
  const value = !without
    ? taxes
    : values.no_tax_reason
      ? `${taxes ? `${taxes}; the rest untaxed` : "Untaxed"}: ${values.no_tax_reason.display}`
      : `${taxes ? `${taxes}; ${without} ${without === 1 ? "item has" : "items have"} no tax` : "No tax chosen"}. Sales needs a tax or an untaxed reason before it can be confirmed (add either with Edit)`;
  return [{ field: "Tax treatment", value }];
}

const untaxed = (scope: FieldScope) => linesOf(scope.values, "lines").some((line) => !line.tax);

/** Units the product is sold in, carried on the product answer ("[{id,name}]", its own unit first). */
const unitsOf = (line?: FieldValues): FieldChoice[] => {
  try {
    return (JSON.parse(line?.product?.meta?.units ?? "[]") as { id: string; name: string }[]).map((unit) => ({
      label: unit.name,
      value: unit.id,
    }));
  } catch {
    return [];
  }
};

const unitField: ActionField = {
  key: "unit",
  label: "Unit",
  prompt: "Which unit is it sold in?",
  required: false,
  sends: "unit_id",
  input: "choice",
  skipped: "The product's own unit",
  // Only when the product is sold in more than one unit (its packs, or other units of its kind).
  applies: (scope) => unitsOf(scope.line?.values).length > 1,
  choices: async (_action, scope) => unitsOf(scope.line?.values),
  async parse(text, _action, scope) {
    const units = unitsOf(scope.line?.values);
    const wanted = text.trim().toLowerCase();
    const match = units.find((unit) => unit.value.toLowerCase() === wanted || unit.label.toLowerCase() === wanted);
    return match
      ? { value: match.value, display: match.label }
      : { error: `Choose one of: ${units.map((unit) => unit.label).join(", ")}.` };
  },
};

/** A line for no product in particular: Sales keeps it as an "other charge" (nothing moves in stock). */
const noProduct = "none";
const noProductText = /^(?:no product|other charge|not a product)(?::\s*(.{1,200}))?$/i;

/** The product, with its sale price, currency and the units it can be sold in. */
function productField(): ActionField {
  const base = recordField(
    "product",
    "Product",
    "Which product or service? Type its code or name.",
    async (action, search) =>
      (await salesLookup(action, "product", search)).map((item) =>
        salesChoice(item, {
          name: item.name,
          ...(item.price ? { price: item.price } : {}),
          ...(item.currency ? { currency: item.currency } : {}),
        }),
      ),
    { noun: "product", sends: "product_id" },
  );
  return {
    ...base,
    // Quantity and price stated in one request without a product: kept as a charge line, shown to be changed.
    usual: async () => "No product",
    async parse(text, action, scope) {
      const charge = noProductText.exec(text.trim());
      if (charge)
        return {
          value: noProduct,
          display: "No product given (saved as an other charge; Edit to choose one)",
          meta: { name: charge[1]?.trim() || "Item (product not specified)" },
        };
      const picked = await base.parse(text, action, scope);
      if ("error" in picked || !action.sources.sales?.productUnits) return picked;
      try {
        const units = await action.sources.sales.productUnits(action.context, action.company, picked.value);
        return {
          ...picked,
          meta: {
            ...picked.meta,
            units: JSON.stringify(units.items.map((item) => ({ id: item.unit.id, name: item.unit.name }))),
          },
        };
      } catch {
        return picked;
      }
    },
  };
}

/** The items, as the Sales form takes them: product, unit, quantity, price, discount and tax. */
export function salesLinesField(): ActionField {
  return {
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
        `${line.product?.meta?.name ?? line.product?.display} · ${line.quantity?.display}${
          line.unit ? ` ${line.unit.display}` : ""
        } × ${line.price?.display}${line.discount ? ` less ${line.discount.display}` : ""}${
          line.tax ? ` · ${line.tax.display}` : ""
        }`,
      fields: [
        productField(),
        unitField,
        amountField("quantity", "Quantity", "How many?", lineShape.quantity),
        {
          ...amountField("price", "Unit price", "What is the unit price?", lineShape.unit_price, {
            // The product's sale price is offered when it is in the document's currency.
            async suggest(_action, scope) {
              const product = scope.line?.values.product?.meta;
              return product?.price && product.currency === scope.values.currency?.value
                ? [{ label: money(product.price), value: product.price }]
                : [];
            },
          }),
          sends: "unit_price",
        },
        {
          ...amountField(
            "discount",
            "Discount",
            "Any discount on this item, as an amount? Skip if none.",
            lineShape.discount_amount,
            { required: false },
          ),
          sends: "discount_amount",
          skipped: "None",
        },
        recordField(
          "tax",
          "Tax",
          "Which tax applies? Skip if none.",
          async (action, search, scope) =>
            (
              await salesLookup(action, "tax", search, {
                ...(scope.values.currency ? { currency: scope.values.currency.value } : {}),
                as_of: scope.values.document_date?.value ?? (await companyToday(action)),
              })
            ).map((item) => ({
              ...salesChoice(item),
              label: `${item.code} · ${item.name}${item.tax_rate ? ` (${Number(item.tax_rate)}%)` : ""}`,
            })),
          { noun: "tax", required: false, sends: "tax_definition_id" },
        ),
      ],
    },
  };
}

/** The line items to send, from the answers. */
export const salesLinesInput = (values: FieldValues) =>
  linesOf(values, "lines").map((line) => ({
    product_id: line.product!.value === noProduct ? null : line.product!.value,
    description: line.product!.meta?.name ?? line.product!.display,
    quantity: line.quantity!.value,
    ...(line.unit ? { unit_id: line.unit.value } : {}),
    unit_price: line.price!.value,
    discount_amount: line.discount?.value ?? "0",
    tax_definition_id: line.tax?.value ?? null,
  }));

/** The form's fields after the items: document discount, untaxed reason (when needed) and notes. */
export const salesClosingFields = (): ActionField[] => [
  documentDiscountField(),
  noTaxReasonField(untaxed),
  notesField(),
];

/** The optional form values every kind sends. */
export const salesOptionalInput = (values: FieldValues) => ({
  ...(values.warehouse_id ? { warehouse_id: values.warehouse_id.value } : {}),
  ...(values.reference ? { reference: values.reference.value } : {}),
  ...(values.notes ? { notes: values.notes.value } : {}),
  ...(values.discount_amount ? { discount_amount: values.discount_amount.value } : {}),
  ...(values.no_tax_reason ? { no_tax_reason: values.no_tax_reason.value } : {}),
});

// ——— Recurring bills ———

const frequencies: FieldChoice[] = [
  { label: "Weekly", value: "weekly" },
  { label: "Monthly", value: "monthly" },
  { label: "Quarterly", value: "quarterly" },
  { label: "Yearly", value: "yearly" },
];
const yesNo: FieldChoice[] = [
  { label: "Yes", value: "yes" },
  { label: "No", value: "no" },
];

/** Several customers at once ("CUS-001, CUS-004 and Lahore Traders"), each found as a customer answer is. */
function customersField(): ActionField {
  const one = customerField();
  return {
    key: "customers",
    label: "Customers",
    prompt:
      "Which customers is it billed to? Name one or more by code or name, separated by commas (each gets their own invoice).",
    required: true,
    sends: "recurrence.customer_ids",
    choices: (action, scope) => one.choices!(action, scope),
    async parse(text, action, scope) {
      const names = text
        .split(/\s*(?:,|;|\band\b|&)\s*/i)
        .map((name) => name.trim())
        .filter(Boolean);
      if (!names.length) return { error: "Name at least one customer." };
      if (names.length > 100) return { error: "A recurring bill can have up to 100 customers." };
      const found: FieldValue[] = [];
      for (const name of names) {
        const picked = await one.parse(name, action, scope);
        if ("error" in picked) return { error: `${name}: ${picked.error}` };
        if (found.some((entry) => entry.value === picked.value))
          return { error: `${picked.display} is named twice: each customer is billed once per period.` };
        found.push(picked);
      }
      return {
        value: found.map((entry) => entry.value).join(","),
        display: found.map((entry) => entry.display).join(", "),
        meta: {
          count: String(found.length),
          ...(found[0]!.meta?.currency ? { currency: found[0]!.meta.currency } : {}),
        },
      };
    },
  };
}

const frequencyField = (): ActionField => ({
  ...choiceField("frequency", "Billing frequency", "How often is it billed?", async () => frequencies),
  sends: "recurrence.frequency",
});
const startField = (): ActionField => ({
  ...dateField(
    "start_date",
    "Billing starts",
    "From which date does billing start? Monthly, quarterly and yearly bills run on the 1st of each period from then.",
  ),
  sends: "recurrence.start_date",
});
const endField = (): ActionField => ({
  ...dateField("end_date", "Billing ends", "When does billing end? Skip if it runs until stopped.", {
    required: false,
    skipped: "Until stopped",
  }),
  sends: "recurrence.end_date",
});
const enabledField = (): ActionField => ({
  ...choiceField(
    "enabled",
    "Billing on",
    "Should billing be on once it is approved? Say no to keep it paused until it is resumed.",
    async () => yesNo,
    false,
  ),
  sends: "recurrence.enabled",
  skipped: "Yes",
});

function scheduleProblem(start?: string | null, end?: string | null) {
  return start && end && end < start ? "Billing can't end before it starts. Change the dates." : undefined;
}

const recurringCreate: ActionDefinition = {
  id: "sales-recurring.create",
  mode: "create",
  record: "recurring-bill",
  noun: "recurring bill",
  label: "New recurring bill",
  permissions: ["sales.document.create", "sales.document.read"],
  available: (sources) => Boolean(sources.sales),
  fields: [
    customersField(),
    dateField("document_date", "Date", "What is the recurring bill's date?"),
    currencyField(),
    projectField(),
    locationField(),
    warehouseField(),
    referenceField(),
    salesLinesField(),
    ...salesClosingFields(),
    frequencyField(),
    startField(),
    endField(),
    enabledField(),
  ],
  form: {
    schema: salesDocumentInputSchema,
    set: {
      company_id: "The company in use.",
      kind: "The document asked for (recurring bill).",
      customer_id: "A template has none: it bills each customer in its schedule (recurrence.customer_ids).",
      expected_version: "Only for changes to an existing document.",
      source_id: "A template is never made from another document.",
      "lines.id": "Given by the module to each new line.",
      "lines.description": "The product's name, as the screen fills it.",
      "lines.source_line_id": "As for source_id.",
      template_id: "Only on an invoice generated from a template (sales-invoice.generate).",
      "lines.template_line_id": "As above.",
      billing_period: "As above.",
      valid_until: "Quotations only, as on the screen.",
      due_date: "Invoices only: each generated invoice takes its customer's terms.",
      payment_term: "As above.",
      approver_id: "Named by the submit step (S1), as on the screen.",
      "lines.dimensions": "Not on the Sales screen: lines take the document's project and location.",
    },
  },
  problem: (values) =>
    discountProblem(values) ?? scheduleProblem(valueOf(values, "start_date"), valueOf(values, "end_date")),
  totals: (values) => [
    {
      field: "Each invoice before tax",
      value: `${valueOf(values, "currency") ?? ""} ${money(salesNet(values))}`.trim(),
    },
  ],
  notice:
    "A template bills nothing by itself: once approved, an invoice is generated from it for each customer and billing period. Templates with stocked goods need a sales order to deliver from instead.",
  async execute(action, values, key) {
    const input = salesDocumentInputSchema.parse({
      company_id: action.company,
      kind: "recurring",
      customer_id: null,
      document_date: valueOf(values, "document_date"),
      currency: valueOf(values, "currency"),
      project_id: valueOf(values, "project_id"),
      location_id: valueOf(values, "location_id"),
      ...salesOptionalInput(values),
      recurrence: {
        enabled: valueOf(values, "enabled") !== "no",
        frequency: valueOf(values, "frequency"),
        start_date: valueOf(values, "start_date"),
        end_date: valueOf(values, "end_date") ?? null,
        customer_ids: valueOf(values, "customers")!.split(","),
      },
      lines: salesLinesInput(values),
    });
    return (await action.sources.sales!.save(action.context, null, input, key, randomUUID())).record;
  },
  async readBack(action, id) {
    const back = await salesDocumentReadBack(action, id);
    const { record } = await action.sources.sales!.get(action.context, action.company, id);
    return {
      ...back!,
      facts: {
        ...back!.facts,
        customers: [...(record.recurrence?.customer_ids ?? [])].sort().join(","),
        frequency: record.recurrence?.frequency ?? "",
        lines: String(record.lines.length),
      },
    };
  },
  expect: (values) => ({
    customers: (valueOf(values, "customers") ?? "").split(",").sort().join(","),
    frequency: valueOf(values, "frequency") ?? "",
    lines: String(linesOf(values, "lines").length),
    state: "draft",
  }),
  nextStep: "Next step: submit it for approval, naming its reviewer; invoices are generated from it once approved.",
};

// ——— An invoice generated from an approved recurring bill ———

interface Schedule {
  frequency: string;
  start: string;
  end: string | null;
}
const day = (text: string) => new Date(`${text}T00:00:00.000Z`);
const iso = (date: Date) => date.toISOString().slice(0, 10);

/** Whether a billing period is on the template's schedule, as Sales checks it. */
export function onSchedule(schedule: Schedule, period: string) {
  const at = day(period),
    start = day(schedule.start);
  if (schedule.end && period > schedule.end) return false;
  if (schedule.frequency === "weekly")
    return at.getTime() >= start.getTime() && (at.getTime() - start.getTime()) % (7 * 86400000) === 0;
  const months = (at.getUTCFullYear() - start.getUTCFullYear()) * 12 + at.getUTCMonth() - start.getUTCMonth();
  const step = schedule.frequency === "quarterly" ? 3 : schedule.frequency === "yearly" ? 12 : 1;
  const monthEnd = iso(new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 0)));
  return at.getUTCDate() === 1 && months >= 0 && months % step === 0 && monthEnd >= schedule.start;
}

/** The schedule's billing periods, from its start up to `until` (at most `limit`, the latest last). */
export function periodsUntil(schedule: Schedule, until: string, limit = 400): string[] {
  const periods: string[] = [];
  const start = day(schedule.start);
  const weekly = schedule.frequency === "weekly";
  const step = schedule.frequency === "quarterly" ? 3 : schedule.frequency === "yearly" ? 12 : 1;
  // Monthly periods begin on the 1st of the start's month (that month counts while it runs).
  let at = weekly ? start : new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1));
  for (let guard = 0; guard < 5000; guard++) {
    const period = iso(at);
    if (period > until || (schedule.end && period > schedule.end)) break;
    if (onSchedule(schedule, period)) periods.push(period);
    at = weekly
      ? new Date(at.getTime() + 7 * 86400000)
      : new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + step, 1));
  }
  return periods.slice(-limit);
}

/** The next billing period after `after` (undefined when the schedule has ended). */
export function nextPeriod(schedule: Schedule, after: string): string | undefined {
  const horizon = iso(new Date(day(after).getTime() + 400 * 86400000));
  return periodsUntil(schedule, horizon).find((period) => period > after);
}

const scheduleOf = (meta?: Record<string, string>): Schedule | undefined =>
  meta?.frequency && meta.start ? { frequency: meta.frequency, start: meta.start, end: meta.end || null } : undefined;

function templateField(): ActionField {
  const base = recordField(
    "source",
    "Recurring bill",
    "Which approved recurring bill is it from? Type its code.",
    async (action, search) =>
      (await salesLookup(action, "source", search, { source_kind: "recurring" })).map((item): RecordChoice => ({
        value: item.id,
        code: item.code,
        name: item.name,
        label: item.name ? `${item.code} · ${item.name}` : item.code,
        meta: { code: item.code },
      })),
    { noun: "approved recurring bill", sends: "source_id" },
  );
  return {
    ...base,
    async parse(text, action, scope) {
      const picked = await base.parse(text, action, scope);
      if ("error" in picked) return picked;
      const { record } = await action.sources.sales!.get(action.context, action.company, picked.value);
      const code = record.code;
      if (record.kind !== "recurring") return { error: `${code} isn't a recurring bill.` };
      if (record.state !== "approved")
        return { error: `${code} is ${record.state}: invoices are generated only from an approved recurring bill.` };
      if (!record.recurrence?.enabled) return { error: `${code} is paused. Resume it first (ask "resume ${code}").` };
      if (record.lines.some((line) => line.track_inventory))
        return {
          error: `${code} bills stocked goods, so Sales doesn't generate its invoices directly: the goods are invoiced from an approved sales order that delivers them.`,
        };
      return {
        ...picked,
        display: code,
        meta: {
          ...picked.meta,
          code,
          version: String(record.version),
          currency: record.currency,
          value: record.net_amount,
          frequency: record.recurrence.frequency,
          start: record.recurrence.start_date,
          end: record.recurrence.end_date ?? "",
          customers: JSON.stringify(
            record.recurring_customers.map((customer) => ({
              id: customer.id,
              label: `${customer.code} · ${customer.name}`,
            })),
          ),
        },
      };
    },
  };
}

const templateCustomers = (scope: FieldScope): FieldChoice[] => {
  try {
    return (JSON.parse(scope.values.source?.meta?.customers ?? "[]") as { id: string; label: string }[]).map(
      (customer) => ({ label: customer.label, value: customer.id }),
    );
  } catch {
    return [];
  }
};

function billedCustomerField(): ActionField {
  return {
    key: "customer_id",
    label: "Customer",
    prompt: "Which of its customers is this invoice for?",
    required: true,
    input: "choice",
    choices: async (_action, scope) => templateCustomers(scope),
    async parse(text, _action, scope) {
      const customers = templateCustomers(scope);
      const wanted = text.trim().toLowerCase();
      const match = customers.find(
        (customer) =>
          customer.value.toLowerCase() === wanted ||
          customer.label.toLowerCase() === wanted ||
          customer.label.toLowerCase().split(" · ").includes(wanted),
      );
      return match
        ? { value: match.value, display: match.label }
        : {
            error: `${scope.values.source?.display ?? "The recurring bill"} bills only: ${customers
              .map((customer) => customer.label)
              .join(", ")}.`,
          };
    },
  };
}

function periodField(): ActionField {
  const base = dateField(
    "billing_period",
    "Billing period",
    "Which billing period is it for? Give the period's first day.",
  );
  return {
    ...base,
    async choices(action, scope) {
      const schedule = scheduleOf(scope.values.source?.meta);
      if (!schedule) return [];
      const today = await companyToday(action);
      const due = periodsUntil(schedule, today, 2);
      const next = nextPeriod(schedule, today);
      return [...due, ...(next ? [next] : [])].map((period) => ({ label: readableDate(period), value: period }));
    },
    async parse(text, action, scope) {
      const parsed = await base.parse(text, action, scope);
      if ("error" in parsed) return parsed;
      const schedule = scheduleOf(scope.values.source?.meta);
      if (schedule && !onSchedule(schedule, parsed.value)) {
        const next = nextPeriod(schedule, parsed.value);
        return {
          error: `${readableDate(parsed.value)} isn't one of its billing periods (${schedule.frequency} from ${readableDate(schedule.start)}${
            schedule.end ? ` to ${readableDate(schedule.end)}` : ""
          }).${next ? ` The next one is ${readableDate(next)}.` : ""}`,
        };
      }
      return parsed;
    },
  };
}

const generateInvoice: ActionDefinition = {
  id: "sales-invoice.generate",
  mode: "create",
  noun: "sales invoice",
  label: "Generate an invoice from a recurring bill",
  record: "sales-invoice",
  permissions: ["sales.document.create", "sales.document.read"],
  available: (sources) => Boolean(sources.sales?.derive),
  fields: [
    templateField(),
    billedCustomerField(),
    periodField(),
    dateField("document_date", "Invoice date", "What is the invoice date? It can't be before the billing period."),
  ],
  form: {
    schema: z.strictObject({ ...salesDerivedDraftInputSchema.shape, source_id: z.string() }),
    set: {
      company_id: "The company in use.",
      expected_version: "The recurring bill's version when it was read; a change since is refused by the module.",
      kind: "Always an invoice.",
      warehouse_id: "None: a recurring bill with stocked goods is refused (they are invoiced from a sales order).",
    },
  },
  problem(values) {
    const period = valueOf(values, "billing_period");
    const date = valueOf(values, "document_date");
    const schedule = scheduleOf(values.source?.meta);
    if (period && date && date < period)
      return `The invoice date can't be before its billing period (${readableDate(period)}). Change the date.`;
    if (schedule && date && date < schedule.start)
      return `The invoice date can't be before billing starts (${readableDate(schedule.start)}). Change the date.`;
    if (schedule?.end && date && date > schedule.end)
      return `The invoice date can't be after billing ends (${readableDate(schedule.end)}). Change the date.`;
    return undefined;
  },
  notice: "The invoice copies the recurring bill's items, prices, taxes and discounts, as the Sales screen does.",
  totals: (values) => {
    const meta = values.source?.meta;
    return meta
      ? [{ field: "Value before tax", value: `${meta.currency ?? ""} ${money(meta.value ?? "0")}`.trim() }]
      : [];
  },
  async execute(action, values, key) {
    const source = values.source!;
    const draft = await action.sources.sales!.derive(action.context, source.value, {
      company_id: action.company,
      expected_version: Number(source.meta?.version),
      kind: "invoice",
      customer_id: valueOf(values, "customer_id")!,
      billing_period: valueOf(values, "billing_period")!,
      document_date: valueOf(values, "document_date")!,
    });
    return (await action.sources.sales!.save(action.context, null, draft, key, randomUUID())).record;
  },
  async readBack(action, id): Promise<ReadBack> {
    const back = (await salesDocumentReadBack(action, id))!;
    const { record } = await action.sources.sales!.get(action.context, action.company, id);
    return {
      ...back,
      facts: {
        ...back.facts,
        template: record.template_id ?? "",
        customer: record.customer_id ?? "",
        period: record.billing_period ?? "",
      },
    };
  },
  expect: (values) => ({
    template: valueOf(values, "source") ?? "",
    customer: valueOf(values, "customer_id") ?? "",
    period: valueOf(values, "billing_period") ?? "",
    state: "draft",
  }),
  nextStep: "Next step: whoever created it confirms it in Sales, then its accounting is prepared and posted.",
};

// ——— Editing a draft or rejected document ———

const text = (value: string | null | undefined): FieldValue | null => (value ? { value, display: value } : null);
const dated = (value: string | null | undefined): FieldValue | null =>
  value ? { value, display: readableDate(value) } : null;

/** The fields of a kind that can be changed on a draft, as the Sales form shows them. */
function editFields(kind: SalesStepKind): ActionField[] {
  const commercial = ["quotation", "order", "invoice"].includes(kind);
  return [
    ...(commercial ? [customerField()] : []),
    dateField("document_date", "Date", "What is the new date?"),
    ...(commercial || kind === "recurring" ? [currencyField()] : []),
    projectField(),
    locationField(),
    warehouseField(kind === "delivery" || kind === "return"),
    referenceField(),
    ...(kind === "quotation" ? [validUntilField()] : []),
    ...(kind === "invoice" ? [paymentTermField(), dueDateField()] : []),
    documentDiscountField(),
    noTaxReasonField(),
    notesField(),
    ...(kind === "recurring" ? [customersField(), frequencyField(), startField(), endField(), enabledField()] : []),
  ];
}

function currentValues(record: SalesDocument): FieldValues {
  const named = (id: string | null, label: string | null): FieldValue | null =>
    id ? { value: id, display: label ?? id } : null;
  const values: FieldValues = {
    customer_id: named(
      record.customer_id,
      record.customer_code ? `${record.customer_code} · ${record.customer_name}` : record.customer_name,
    ),
    document_date: dated(record.document_date),
    currency: text(record.currency),
    project_id: named(record.project_id, record.project_name),
    location_id: named(record.location_id, record.location_name),
    warehouse_id: named(record.warehouse_id, record.warehouse_name),
    reference: text(record.reference),
    valid_until: dated(record.valid_until),
    payment_term: record.payment_term ? { value: record.payment_term, display: termLabel(record.payment_term) } : null,
    due_date: dated(record.due_date),
    discount_amount:
      Number(record.discount_amount) > 0
        ? { value: record.discount_amount, display: money(record.discount_amount) }
        : null,
    no_tax_reason: text(record.no_tax_reason),
    notes: text(record.notes),
  };
  if (record.recurrence) {
    values.customers = {
      value: record.recurrence.customer_ids.join(","),
      display: record.recurring_customers.map((customer) => `${customer.code} · ${customer.name}`).join(", "),
    };
    values.frequency = {
      value: record.recurrence.frequency,
      display: frequencies.find((entry) => entry.value === record.recurrence!.frequency)?.label ?? "",
    };
    values.start_date = dated(record.recurrence.start_date);
    values.end_date = dated(record.recurrence.end_date);
    values.enabled = record.recurrence.enabled ? { value: "yes", display: "Yes" } : { value: "no", display: "No" };
  }
  return values;
}

const stateWords: Record<string, string> = {
  submitted: "waiting for its reviewer",
  approved: "approved",
  cancelled: "cancelled",
};

function salesUpdate(kind: SalesStepKind): ActionDefinition {
  const info = salesKinds[kind];
  const fields = editFields(kind);
  return {
    id: `${info.record}.update`,
    mode: "update",
    record: info.record,
    noun: info.noun,
    label: `Change ${info.noun}`,
    permissions: ["sales.document.create", "sales.document.read"],
    available: (sources) => Boolean(sources.sales?.list),
    fields,
    async load(action, identifier) {
      const detail = await findSalesDocument(action, kind, identifier);
      if (!detail) return undefined;
      return { ...salesStepTarget(detail), values: currentValues(detail.record) } satisfies ActionTarget;
    },
    missing: (identifier) =>
      `I couldn't find a ${info.noun} "${identifier.trim()}". Name it by its code, such as ${info.prefix}-001.`,
    async ready(action, target) {
      const record = (target.record as SalesDetail).record;
      if (!["draft", "rejected"].includes(record.state)) {
        const revisable = salesAllowed(record, action).includes("revise");
        return `${record.code} is ${stateWords[record.state] ?? record.state}, so it can't be edited: only a draft or rejected ${info.noun} can.${
          revisable
            ? ` Revise it back to draft first (ask "revise ${record.code}").`
            : record.state === "approved"
              ? ` An approved ${info.noun} is corrected by cancelling it and making a new one.`
              : ""
        }`;
      }
      if (record.maker_id !== action.context.actor.userId)
        return `Only ${record.maker_name}, who created ${record.code}, can edit it (Sales' rule).`;
      return undefined;
    },
    problem(values, target) {
      const record = (target?.record as SalesDetail | undefined)?.record;
      if (!record) return undefined;
      if (record.source_id && ("customer_id" in values || "currency" in values))
        return `${record.code} was made from ${record.source_code ?? "another document"}, so its customer and currency stay as they are there.`;
      if ("start_date" in values || "end_date" in values) {
        const start = "start_date" in values ? valueOf(values, "start_date") : record.recurrence?.start_date;
        const end = "end_date" in values ? valueOf(values, "end_date") : record.recurrence?.end_date;
        const problem = scheduleProblem(start, end);
        if (problem) return problem;
      }
      if (values.discount_amount) {
        const items = sum(
          record.lines.map((line) => minus(times(line.quantity, line.unit_price), line.discount_amount ?? "0")),
        );
        if (exceeds(values.discount_amount.value, items))
          return `The document discount (${money(values.discount_amount.value)}) is more than the items' total after their own discounts (${money(items)}). Change the discount.`;
      }
      return undefined;
    },
    async execute(action, values, key, target) {
      const record = (target!.record as SalesDetail).record;
      const base = salesEditable(record);
      const has = (field: string) => field in values;
      const optional = (field: string) => valueOf(values, field) ?? null;
      const recurrence =
        base.recurrence &&
        (has("customers") || has("frequency") || has("start_date") || has("end_date") || has("enabled"))
          ? {
              ...base.recurrence,
              ...(has("customers") && values.customers ? { customer_ids: values.customers.value.split(",") } : {}),
              ...(has("frequency") && values.frequency ? { frequency: values.frequency.value } : {}),
              ...(has("start_date") && values.start_date ? { start_date: values.start_date.value } : {}),
              ...(has("end_date") ? { end_date: optional("end_date") } : {}),
              ...(has("enabled") ? { enabled: valueOf(values, "enabled") !== "no" } : {}),
            }
          : base.recurrence;
      const input = salesDocumentInputSchema.parse({
        ...base,
        ...(has("customer_id") && values.customer_id ? { customer_id: values.customer_id.value } : {}),
        ...(has("document_date") && values.document_date ? { document_date: values.document_date.value } : {}),
        ...(has("currency") && values.currency ? { currency: values.currency.value } : {}),
        ...(has("project_id") && values.project_id ? { project_id: values.project_id.value } : {}),
        ...(has("location_id") && values.location_id ? { location_id: values.location_id.value } : {}),
        ...(has("warehouse_id") ? { warehouse_id: optional("warehouse_id") } : {}),
        ...(has("reference") ? { reference: valueOf(values, "reference") ?? "" } : {}),
        ...(has("notes") ? { notes: valueOf(values, "notes") ?? "" } : {}),
        ...(has("no_tax_reason") ? { no_tax_reason: valueOf(values, "no_tax_reason") ?? "" } : {}),
        ...(has("discount_amount") ? { discount_amount: valueOf(values, "discount_amount") ?? "0" } : {}),
        ...(has("valid_until") ? { valid_until: optional("valid_until") } : {}),
        // Terms work out the due date; a due date typed by hand replaces the terms.
        ...(has("payment_term") ? { payment_term: optional("payment_term"), due_date: null } : {}),
        ...(has("due_date") && !has("payment_term") ? { due_date: optional("due_date"), payment_term: null } : {}),
        recurrence,
        expected_version: record.version,
      });
      await action.sources.sales!.save(action.context, record.id, input, key, randomUUID());
      return { id: record.id };
    },
    async readBack(action, id) {
      const back = (await salesDocumentReadBack(action, id))!;
      const { record } = await action.sources.sales!.get(action.context, action.company, id);
      const now = currentValues(record);
      return {
        ...back,
        facts: {
          ...back.facts,
          ...Object.fromEntries(
            fields.map((field) => [
              field.key,
              field.key === "customers"
                ? [...(record.recurrence?.customer_ids ?? [])].sort().join(",")
                : field.key === "discount_amount"
                  ? record.discount_amount
                  : (now[field.key]?.value ?? ""),
            ]),
          ),
        },
      };
    },
    // Every changed detail must read back as entered (a due date only when typed by hand).
    expect: (values) =>
      Object.fromEntries(
        Object.entries(values)
          .filter(([key]) => !(key === "due_date" && "payment_term" in values))
          .map(([key, value]) => [
            key,
            key === "customers"
              ? (value?.value ?? "").split(",").sort().join(",")
              : key === "discount_amount"
                ? (value?.value ?? "0")
                : (value?.value ?? ""),
          ]),
      ),
    notice: `Only the details shown change; its items stay as they are (change items on the Sales screen).`,
    nextStep:
      kind === "quotation" || kind === "recurring"
        ? "Next step: submit it for approval, naming its reviewer."
        : "Next step: whoever created it confirms it in Sales when it is ready.",
  };
}

export const salesUpdateActions: readonly ActionDefinition[] = (Object.keys(salesKinds) as SalesStepKind[]).map(
  salesUpdate,
);
export const salesRecurringActions: readonly ActionDefinition[] = [recurringCreate, generateInvoice];

/** "Change the reference of SO-003 to PO-77": the detail named, by the words people use for it. */
export const salesEditWords: readonly (readonly [RegExp, string])[] = [
  [/^(?:date|document date|order date|invoice date|quotation date)$/, "document_date"],
  [/^reference(?: number)?$|^(?:customer'?s )?po(?: number)?$/, "reference"],
  [/^notes?$|^remarks?$/, "notes"],
  [/^due date$/, "due_date"],
  [/^(?:payment )?terms?$|^payment terms$/, "payment_term"],
  [/^(?:validity|valid until|expiry(?: date)?)$/, "valid_until"],
  [/^warehouse$/, "warehouse_id"],
  [/^(?:document |overall )?discount$/, "discount_amount"],
  [/^customer$/, "customer_id"],
  [/^currency$/, "currency"],
  [/^project$/, "project_id"],
  [/^location$/, "location_id"],
  [/^(?:frequency|billing frequency)$/, "frequency"],
  [/^(?:end date|billing end|end)$/, "end_date"],
  [/^(?:start date|billing start|start)$/, "start_date"],
];

const lead = String.raw`^(?:please |can you |could you |i want to |i need to |i'd like to |let'?s )?`;
const editWords = String.raw`(?:sales |customer )?(?:quotation|quote|order|delivery|delivery note|invoice|return|credit note|credit memo|recurring bill|recurring invoice|template)`;
const salesCode = String.raw`((?:QTN|SO|DLV|INV|SR|SCN|RB)-\d{3,10})`;
const editWhole = new RegExp(
  String.raw`${lead}(?:edit|change|update|modify|amend|correct|fix) (?:the )?(?:${editWords} )?(?:no\.? |number |#)?${salesCode}[.!?]?$`,
  "i",
);
const editDetail = new RegExp(
  String.raw`${lead}(?:change|update|set|correct|fix|amend) (?:the )?([a-z' ]+?) (?:of|on|for) (?:the )?(?:${editWords} )?(?:no\.? |number |#)?${salesCode}(?: to (.+?))?[.!?]?$`,
  "i",
);

/**
 * "Edit SO-003", "change quotation QTN-015", "change the reference of SO-003 to PO-77":
 * a draft's details changed (S3). The definition with the document (and the detail, when
 * named); undefined when the message isn't such a request.
 */
export function matchSalesEditRequest(
  question: string,
): { definition: ActionDefinition; request: { identifier: string; fields?: Record<string, string> } } | undefined {
  const text = question.trim().replace(/\s+/g, " ");
  const whole = editWhole.exec(text);
  const detail = whole ? undefined : editDetail.exec(text);
  const code = (whole?.[1] ?? detail?.[2])?.toUpperCase();
  if (!code) return undefined;
  const kind = (Object.keys(salesKinds) as SalesStepKind[]).find(
    (entry) => salesKinds[entry].prefix === code.split("-")[0],
  );
  const definition = kind && salesUpdateActions.find((entry) => entry.id === `${salesKinds[kind].record}.update`);
  if (!definition) return undefined;
  if (!detail) return { definition, request: { identifier: code } };
  const key = salesEditWords.find(([pattern]) => pattern.test(detail[1]!.trim().toLowerCase()))?.[1];
  if (!key || !definition.fields.some((field) => field.key === key)) return undefined;
  return { definition, request: { identifier: code, ...(detail[3] ? { fields: { [key]: detail[3] } } : {}) } };
}
