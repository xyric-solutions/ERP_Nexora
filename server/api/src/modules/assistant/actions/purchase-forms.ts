import { randomUUID } from "node:crypto";
import {
  billPaymentTerms,
  procurementLookupQuerySchema,
  purchaseChargeSchema,
  purchaseLineSchema,
  purchaseTermsSchema,
  purchaseTotals,
  savePurchaseInputSchema,
  taxQuerySchema,
  type ProcurementOptions,
} from "@nexora/contracts";
import {
  amountField,
  choiceField,
  dateField,
  linesOf,
  readableDate,
  recordField,
  textField,
  valueOf,
  type ActionContext,
  type ActionDefinition,
  type ActionField,
  type ActionTarget,
  type FieldChoice,
  type FieldValue,
  type FieldValues,
  type RecordChoice,
} from "./fields.js";
import {
  findPurchase,
  purchaseDocumentReadBack,
  purchaseEditable,
  purchaseKindOfPrefix,
  purchaseKinds,
  purchaseStepTarget,
  type PurchaseStepKind,
} from "./purchase-steps.js";

/**
 * Phase P (P4): every detail of a purchase request as the Purchases form takes it (line unit,
 * discount, tax and expense account; budget dimensions and period; document discount; an
 * additional charge), and editing a draft or rejected purchase document's details.
 */
type Document = Awaited<ReturnType<NonNullable<ActionContext["sources"]["purchases"]>["get"]>>;
const purchases = (action: ActionContext) => action.sources.purchases!;
const options = (action: ActionContext): Promise<ProcurementOptions> =>
  purchases(action).options(action.context, action.company);

// ——— Lookups ———

/** Recoverable purchase taxes, as the Purchases form lists them (none without Finance's tax access). */
async function purchaseTaxes(action: ActionContext, search: string, asOf?: string): Promise<RecordChoice[]> {
  if (!action.sources.tax?.list || !action.context.actor.permissions.includes("finance.tax.read")) return [];
  const directory = await action.sources.tax.list(
    action.context,
    taxQuerySchema.parse({
      company_id: action.company,
      module: "purchases",
      party: "supplier",
      status: "active",
      ...(asOf ? { as_of: asOf } : {}),
      search,
      limit: 100,
    }),
  );
  return directory.items
    .filter((tax) => tax.treatment === "recoverable" && tax.trigger === "recognition")
    .map((tax) => ({
      value: tax.id,
      code: tax.code,
      name: tax.name,
      label: `${tax.code} · ${tax.name} (${Number(tax.rate)}%)`,
      meta: { rate: Number(tax.rate).toFixed(2) },
    }));
}

/** Expense accounts a line or charge can be charged to (fixed-asset accounts come with Phase FA). */
async function expenseNominals(action: ActionContext, search: string): Promise<RecordChoice[]> {
  const wanted = search.trim().toLowerCase();
  return ((await options(action)).nominals ?? [])
    .filter((nominal) => nominal.type === "expense" && !nominal.fixed_asset)
    .filter((nominal) => !wanted || `${nominal.code} ${nominal.name}`.toLowerCase().includes(wanted))
    .map((nominal) => ({
      value: nominal.id,
      code: nominal.code,
      name: nominal.name,
      label: `${nominal.code} · ${nominal.name}`,
    }));
}

const taxRate = (value: FieldValue | null | undefined) => value?.meta?.rate ?? "0";

// ——— Line fields ———

/** Units the product is bought in, carried on the product answer ("[{id,name}]", its own unit first). */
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

/** The catalogue product, with the units it can be bought in. */
export function purchaseProductField(): ActionField {
  const base = recordField(
    "product",
    "Product",
    "Which product? Type its code or name, or skip for an item that is not in the catalogue.",
    async (action, search) =>
      (
        await purchases(action).products(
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
    { noun: "product", required: false, sends: "product_id" },
  );
  return {
    ...base,
    async parse(text, action, scope) {
      const picked = await base.parse(text, action, scope);
      const units = action.sources.products?.units;
      if ("error" in picked || !units) return picked;
      try {
        const choices = await units.choices(action.context, action.company, picked.value, "purchases");
        return {
          ...picked,
          meta: {
            ...picked.meta,
            units: JSON.stringify(choices.items.map((item) => ({ id: item.unit.id, name: item.unit.name }))),
          },
        };
      } catch {
        return picked;
      }
    },
  };
}

/** Another unit of the product (its packs, or other units of its kind), as the screen offers them. */
export const purchaseUnitField: ActionField = {
  key: "unit",
  label: "Unit",
  prompt: "Which unit is it bought in?",
  required: false,
  sends: "unit_id",
  input: "choice",
  skipped: "The product's own unit",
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

export const purchaseLineDiscountField: ActionField = {
  ...amountField(
    "discount",
    "Discount",
    "Any discount on this item, as an amount? Skip if none.",
    purchaseLineSchema.shape.discount_amount,
    { required: false },
  ),
  sends: "discount_amount",
  skipped: "None",
};

export const purchaseLineTaxField: ActionField = {
  ...recordField(
    "tax",
    "Tax",
    "Which tax applies? Skip if none.",
    (action, search, scope) => purchaseTaxes(action, search, scope.values.document_date?.value),
    { noun: "purchase tax", required: false, sends: "tax_definition_id" },
  ),
  skipped: "No tax",
};

export const purchaseLineNominalField: ActionField = {
  ...recordField(
    "nominal",
    "Expense account",
    "Which expense account is it charged to? Skip to use the usual one.",
    (action, search) => expenseNominals(action, search),
    { noun: "expense account", required: false, sends: "nominal_account_id" },
  ),
  skipped: "The usual account",
};

/** The line items to send, from the answers (prices are estimates, tax at the chosen tax's rate). */
export const purchaseLinesInput = (values: FieldValues) =>
  linesOf(values, "lines").map((line) => ({
    ...(line.product ? { product_id: line.product.value } : {}),
    description: line.product?.meta?.name ?? line.description!.value,
    uom: line.unit?.display ?? line.product?.meta?.uom ?? line.uom!.value,
    ...(line.unit ? { unit_id: line.unit.value } : {}),
    quantity: line.quantity!.value,
    unit_price: line.price!.value,
    ...(line.discount ? { discount_amount: line.discount.value } : {}),
    ...(line.tax ? { tax_definition_id: line.tax.value } : {}),
    tax_percent: taxRate(line.tax),
    ...(line.nominal ? { nominal_account_id: line.nominal.value } : {}),
    ...(dimensionsOf(values) ? { dimensions: dimensionsOf(values) } : {}),
    ...(values.budget_period ? { budget_period_id: values.budget_period.value } : {}),
  }));

// ——— Document fields ———

const dimensionKinds = [
  ["department", "Department", "departments"],
  ["project", "Project", "projects"],
  ["cost_centre", "Cost centre", "cost_centres"],
  ["branch", "Branch", "branches"],
] as const;
type Dimensions = Partial<Record<(typeof dimensionKinds)[number][0], string>>;

const dimensionsOf = (values: FieldValues): Dimensions | undefined => {
  const meta = values.dimensions?.meta?.ids;
  return meta ? (JSON.parse(meta) as Dimensions) : undefined;
};

/**
 * Budget dimensions, asked once for the whole document and applied to every line and charge
 * ("DEPT-001, PRJ-002"): one department, project, cost centre and branch at most.
 */
export const purchaseDimensionsField: ActionField = {
  key: "dimensions",
  label: "Budget dimensions",
  prompt:
    "Should it be tagged to a department, project, cost centre or branch for budgets? Type their codes or names, separated by commas, or skip.",
  required: false,
  sends: "lines.dimensions",
  skipped: "None",
  async parse(text, action) {
    const references = (await options(action)).budget_dimensions;
    if (!references) return { error: "Budgets aren't set up for purchases in this company: skip this question." };
    const chosen: Dimensions = {};
    const shown: string[] = [];
    for (const part of text
      .split(/\s*(?:,|;|\band\b)\s*/i)
      .map((entry) => entry.trim())
      .filter(Boolean)) {
      const wanted = part.toLowerCase();
      const matches = dimensionKinds.flatMap(([key, label, list]) =>
        references[list]
          .filter((item) =>
            [item.code, item.name, `${item.code} · ${item.name}`].some((entry) => entry.toLowerCase() === wanted),
          )
          .map((item) => ({ key, label, item })),
      );
      if (matches.length !== 1)
        return {
          error: matches.length
            ? `"${part}" names more than one department, project, cost centre or branch. Use its code.`
            : `I couldn't find a department, project, cost centre or branch "${part}". Use its code, or skip.`,
        };
      const { key, label, item } = matches[0]!;
      if (chosen[key]) return { error: `Give one ${label.toLowerCase()} at most.` };
      chosen[key] = item.id;
      shown.push(`${label} ${item.code} · ${item.name}`);
    }
    if (!shown.length) return { error: "Type a code or name, or skip." };
    return { value: Object.values(chosen).join(","), display: shown.join("; "), meta: { ids: JSON.stringify(chosen) } };
  },
};

export const purchaseBudgetPeriodField: ActionField = {
  ...recordField(
    "budget_period",
    "Spend period",
    "Which budget period is the spend expected in? Skip to use the due date or document date.",
    async (action, search, scope) => {
      const wanted = search.trim().toLowerCase();
      // Offered from the period of the document's date (or its due date) onwards.
      const from = scope.values.due_date?.value ?? scope.values.document_date?.value ?? "";
      return ((await options(action)).budget_dimensions?.periods ?? [])
        .filter((period) => wanted || period.end >= from)
        .sort((a, b) => a.start.localeCompare(b.start))
        .map((period) => ({
          value: period.id,
          code: period.start.slice(0, 7),
          name: `P${period.number}`,
          label: `${period.start.slice(0, 7)} · P${period.number}`,
        }))
        .filter((period) => !wanted || period.label.toLowerCase().includes(wanted));
    },
    { noun: "budget period", required: false, sends: "lines.budget_period_id" },
  ),
  skipped: "From the due date or document date",
};

export const purchaseDocumentDiscountField: ActionField = {
  ...amountField(
    "discount_amount",
    "Document discount",
    "Any discount on the whole document, as an amount? Skip if none.",
    purchaseTermsSchema.shape.discount_amount,
    { required: false },
  ),
  skipped: "None",
};

const charged = (scope: { values: FieldValues }) => Boolean(scope.values.charge_type);

/** One additional charge (freight or other); more are added on the Purchases screen. */
export const purchaseChargeFields: readonly ActionField[] = [
  {
    ...choiceField(
      "charge_type",
      "Additional charge",
      "Is there a freight or other charge to add? Skip if none.",
      async () => [
        { label: "Freight", value: "freight" },
        { label: "Other", value: "other" },
      ],
      false,
    ),
    sends: "additional_charges.type",
    skipped: "None",
  },
  {
    ...textField(
      "charge_description",
      "Charge description",
      "Describe the charge.",
      purchaseChargeSchema.shape.description,
      {
        applies: charged,
      },
    ),
    sends: "additional_charges.description",
  },
  {
    ...amountField(
      "charge_amount",
      "Charge amount",
      "What is the charge's amount?",
      purchaseChargeSchema.shape.amount,
      {
        applies: charged,
      },
    ),
    sends: "additional_charges.amount",
  },
  {
    ...recordField(
      "charge_tax",
      "Charge tax",
      "Which tax applies to the charge? Skip if none.",
      (action, search, scope) => purchaseTaxes(action, search, scope.values.document_date?.value),
      { noun: "purchase tax", required: false, sends: "additional_charges.tax_definition_id", applies: charged },
    ),
    skipped: "No tax",
  },
  {
    ...recordField(
      "charge_nominal",
      "Charge account",
      "Which expense account is the charge charged to? Skip to use the usual one.",
      (action, search) => expenseNominals(action, search),
      { noun: "expense account", required: false, sends: "additional_charges.nominal_account_id", applies: charged },
    ),
    skipped: "The usual account",
  },
];

export const purchaseChargesInput = (values: FieldValues) =>
  values.charge_type
    ? [
        {
          id: `charge-${randomUUID()}`,
          type: values.charge_type.value,
          description: valueOf(values, "charge_description")!,
          amount: valueOf(values, "charge_amount")!,
          ...(values.charge_tax ? { tax_definition_id: values.charge_tax.value } : {}),
          tax_percent: taxRate(values.charge_tax),
          ...(values.charge_nominal ? { nominal_account_id: values.charge_nominal.value } : {}),
          ...(dimensionsOf(values) ? { dimensions: dimensionsOf(values) } : {}),
          ...(values.budget_period ? { budget_period_id: values.budget_period.value } : {}),
        },
      ]
    : undefined;

/** Purchases' own breakdown of the answers (undefined while a discount is larger than what it discounts). */
export function purchaseAnswerTotals(values: FieldValues) {
  try {
    return purchaseTotals(purchaseLinesInput(values), {
      ...(values.discount_amount ? { discount_amount: values.discount_amount.value } : {}),
      additional_charges: values.charge_type
        ? [{ id: "charge", amount: valueOf(values, "charge_amount") ?? "0", tax_percent: taxRate(values.charge_tax) }]
        : [],
    });
  } catch {
    return undefined;
  }
}

/** A discount larger than what it discounts, said as Purchases would refuse it. */
export function purchaseDiscountProblem(values: FieldValues): string | undefined {
  for (const [index, line] of linesOf(values, "lines").entries()) {
    try {
      purchaseTotals([
        {
          quantity: line.quantity?.value ?? "0",
          unit_price: line.price?.value ?? "0",
          tax_percent: "0",
          discount_amount: line.discount?.value ?? "0",
        },
      ]);
    } catch {
      return `Item ${index + 1}'s discount (${line.discount?.display}) is more than the item's amount. Change the discount.`;
    }
  }
  if (linesOf(values, "lines").length && !purchaseAnswerTotals(values))
    return `The document discount (${values.discount_amount?.display}) is more than the items' total after their own discounts. Change the discount.`;
  return undefined;
}

/** The amount before tax Purchases works out: items less discounts, plus charges (no rounding by tax). */
export const purchaseNet = (record: Pick<Document, "lines" | "discount_amount" | "additional_charges">) => {
  try {
    return purchaseTotals(record.lines, {
      discount_amount: record.discount_amount,
      additional_charges: record.additional_charges,
    }).net;
  } catch {
    return "";
  }
};

// ——— Editing a draft or rejected purchase document ———

const text = (value: string | null | undefined): FieldValue | null => (value ? { value, display: value } : null);
const dated = (value: string | null | undefined): FieldValue | null =>
  value ? { value, display: readableDate(value) } : null;
const termLabel = (value: string) => billPaymentTerms.find((term) => term.value === value)?.label ?? value;

const referenceEdit = textField(
  "reference",
  "Reference",
  "What is the new reference? Skip to clear it.",
  savePurchaseInputSchema.shape.reference,
  { required: false, hint: "Enter a reference of up to 128 characters." },
);
const notesEdit = textField(
  "notes",
  "Notes",
  "What should the notes say? Skip to clear them.",
  savePurchaseInputSchema.shape.notes,
  { required: false },
);

/** The details of a kind that can be changed on a draft, as the Purchases form shows them. */
function editFields(kind: PurchaseStepKind): ActionField[] {
  switch (kind) {
    case "request":
      return [
        dateField("document_date", "Date", "What is the request date?"),
        choiceField("currency", "Currency", "Which currency are the prices in?", async (action) =>
          (await options(action)).currencies.map((currency) => ({ label: currency.code, value: currency.code })),
        ),
        dateField("due_date", "Needed by", "When is it needed by? Skip to clear it.", { required: false }),
        referenceEdit,
        purchaseDocumentDiscountField,
        notesEdit,
      ];
    case "rfq":
    case "order":
      return [
        dateField("document_date", "Date", `What is the ${purchaseKinds[kind].noun}'s date?`),
        dateField(
          "due_date",
          kind === "rfq" ? "Quotes due" : "Expected by",
          kind === "rfq"
            ? "By when should the quotes come in? Skip to clear it."
            : "When is delivery expected? Skip to clear it.",
          { required: false },
        ),
        referenceEdit,
        notesEdit,
      ];
    case "receipt":
      return [
        dateField("document_date", "Date", "On what date were the goods received?", { notFuture: true }),
        referenceEdit,
        notesEdit,
      ];
    case "bill":
      return [
        dateField("bill_date", "Bill date", "What is the date on the supplier's invoice?", { notFuture: true }),
        {
          ...choiceField(
            "payment_term",
            "Payment term",
            "Which payment term? Purchases works out the due date from it.",
            async () => billPaymentTerms.map((term) => ({ label: term.label, value: term.value })),
          ),
        },
        dateField("due_date", "Due date", "What is the due date? (A date typed here replaces the payment term.)"),
        { ...referenceEdit, prompt: "What is the supplier's invoice number?", required: true },
        notesEdit,
      ];
    case "payment":
    case "multi_payment":
      return [dateField("document_date", "Date", "What is the payment date?"), notesEdit];
  }
}

function currentValues(record: Document): FieldValues {
  return {
    document_date: dated(record.document_date),
    bill_date: dated(record.bill_date ?? null),
    currency: text(record.currency),
    due_date: dated(record.due_date),
    payment_term: record.payment_term ? { value: record.payment_term, display: termLabel(record.payment_term) } : null,
    reference: text(record.reference),
    notes: text(record.notes),
    discount_amount:
      Number(record.discount_amount ?? "0") > 0
        ? { value: record.discount_amount!, display: record.discount_amount! }
        : null,
  };
}

const stateWords: Record<string, string> = {
  submitted: "waiting for approval",
  approved: "approved",
  cancelled: "cancelled",
};

function purchaseUpdate(kind: PurchaseStepKind): ActionDefinition {
  const info = purchaseKinds[kind];
  const fields = editFields(kind);
  return {
    id: `${info.record}.update`,
    mode: "update",
    record: info.record,
    noun: info.noun,
    label: `Change ${info.noun}`,
    permissions: ["procurement.document.create", "procurement.document.read"],
    available: (sources) => Boolean(sources.purchases?.list),
    fields,
    async load(action, identifier) {
      const record = await findPurchase(action, kind, identifier);
      if (!record) return undefined;
      return { ...purchaseStepTarget(record, false), values: currentValues(record) } satisfies ActionTarget;
    },
    missing: (identifier) =>
      `I couldn't find a ${info.noun} "${identifier.trim()}". Name it by its code, such as ${info.prefix}-001.`,
    async ready(_action, target) {
      const record = (target.record as { record: Document }).record;
      if (["draft", "rejected"].includes(record.state)) return undefined;
      return `${record.code} is ${stateWords[record.state] ?? record.state}, so it can't be edited: only a draft or rejected ${info.noun} can (Purchases' rule).${
        record.state === "submitted"
          ? ` If it needs changing, ask its approver to reject it, then edit it.`
          : record.state === "approved"
            ? ` An approved ${info.noun} is final in Purchases.`
            : ""
      }`;
    },
    problem(values, target) {
      const record = (target?.record as { record: Document } | undefined)?.record;
      if (!record || !values.discount_amount) return undefined;
      return purchaseNet({ ...record, discount_amount: values.discount_amount.value })
        ? undefined
        : `The document discount (${values.discount_amount.display}) is more than the items' total after their own discounts. Change the discount.`;
    },
    async execute(action, values, key, target) {
      const record = (target!.record as { record: Document }).record;
      const has = (field: string) => field in values;
      const optional = (field: string) => valueOf(values, field) ?? null;
      const input = savePurchaseInputSchema.parse({
        ...purchaseEditable(record),
        ...(has("document_date") && values.document_date ? { document_date: values.document_date.value } : {}),
        // A bill's date is its document date, as the bill screen keeps them together.
        ...(has("bill_date") && values.bill_date
          ? { bill_date: values.bill_date.value, document_date: values.bill_date.value }
          : {}),
        ...(has("currency") && values.currency ? { currency: values.currency.value } : {}),
        // Terms work out the due date; a due date typed by hand replaces the terms.
        ...(has("payment_term") && values.payment_term
          ? { payment_term: values.payment_term.value, due_date: null }
          : {}),
        ...(has("due_date") && !has("payment_term")
          ? { due_date: optional("due_date"), ...(kind === "bill" ? { payment_term: null } : {}) }
          : {}),
        ...(has("reference") ? { reference: valueOf(values, "reference") ?? "" } : {}),
        ...(has("notes") ? { notes: valueOf(values, "notes") ?? "" } : {}),
        ...(has("discount_amount") ? { discount_amount: valueOf(values, "discount_amount") ?? "0" } : {}),
        expected_version: record.version,
      });
      await purchases(action).save(action.context, record.id, input, key, randomUUID());
      return { id: record.id };
    },
    async readBack(action, id) {
      const back = await purchaseDocumentReadBack(action, id);
      const record = await purchases(action).get(action.context, action.company, id);
      const now = currentValues(record);
      return {
        ...back,
        facts: {
          ...back.facts,
          ...Object.fromEntries(
            fields.map((field) => [
              field.key,
              field.key === "discount_amount"
                ? String(Number(record.discount_amount ?? "0"))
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
            key === "discount_amount" ? String(Number(value?.value ?? "0")) : (value?.value ?? ""),
          ]),
      ),
    notice: `Only the details shown change; its items stay as they are (change items on the Purchases screen).`,
    nextStep: info.chooses
      ? "Next step: submit it for approval (I ask who should approve it)."
      : "Next step: submit it for approval; it goes to the request's approver.",
  };
}

export const purchaseUpdateActions: readonly ActionDefinition[] = (
  Object.keys(purchaseKinds) as PurchaseStepKind[]
).map(purchaseUpdate);

/** "Change the reference of PO-003 to Q-77": the detail named, by the words people use for it. */
export const purchaseEditWords: readonly (readonly [RegExp, string])[] = [
  [/^(?:date|document date|order date|request date|receipt date|payment date)$/, "document_date"],
  [/^(?:bill date|invoice date)$/, "bill_date"],
  [/^(?:reference(?: number)?|supplier'?s? (?:invoice|reference)(?: number)?|invoice number)$/, "reference"],
  [/^notes?$|^remarks?$|^reason$/, "notes"],
  [/^(?:due date|needed by(?: date)?|expected (?:by|date)|delivery date|quotes? due(?: date)?)$/, "due_date"],
  [/^(?:payment )?terms?$|^payment terms$/, "payment_term"],
  [/^(?:document |overall )?discount$/, "discount_amount"],
  [/^currency$/, "currency"],
];

const lead = String.raw`^(?:please |can you |could you |i want to |i need to |i'd like to |let'?s )?`;
const editWords = String.raw`(?:purchase request|purchase requisition|requisition|request for quotation|rfq|purchase order|order|po|goods receipt(?: note)?|grn|receipt|supplier bill|vendor bill|purchase invoice|purchase bill|bill|supplier payment|vendor payment|payment|multi[- ](?:vendor|supplier) payment)`;
const purchaseCode = String.raw`((?:PRQ|RFQ|PO|GRN|BILL|PAY|MVP)-\d{3,10})`;
const editWhole = new RegExp(
  String.raw`${lead}(?:edit|change|update|modify|amend|correct|fix) (?:the )?(?:${editWords} )?(?:no\.? |number |#)?${purchaseCode}[.!?]?$`,
  "i",
);
const editDetail = new RegExp(
  String.raw`${lead}(?:change|update|set|correct|fix|amend) (?:the )?([a-z' ]+?) (?:of|on|for) (?:the )?(?:${editWords} )?(?:no\.? |number |#)?${purchaseCode}(?: to (.+?))?[.!?]?$`,
  "i",
);
const payComponent = /\bpay(?:roll)? component\b/i;

/**
 * "Edit PRQ-003", "change purchase order PO-015", "change the reference of PO-003 to Q-77": a
 * draft's details changed (P4). PAY- is also the HR pay component prefix: a request naming a pay
 * component is left to Payroll.
 */
export function matchPurchaseEditRequest(
  question: string,
): { definition: ActionDefinition; request: { identifier: string; fields?: Record<string, string> } } | undefined {
  const message = question.trim().replace(/\s+/g, " ");
  if (payComponent.test(message)) return undefined;
  const whole = editWhole.exec(message);
  const detail = whole ? undefined : editDetail.exec(message);
  const code = (whole?.[1] ?? detail?.[2])?.toUpperCase();
  if (!code) return undefined;
  const kind = purchaseKindOfPrefix(code);
  const definition = kind && purchaseUpdateActions.find((entry) => entry.id === `${purchaseKinds[kind].record}.update`);
  if (!definition) return undefined;
  if (!detail) return { definition, request: { identifier: code } };
  const key = purchaseEditWords.find(([pattern]) => pattern.test(detail[1]!.trim().toLowerCase()))?.[1];
  if (!key || !definition.fields.some((field) => field.key === key)) return undefined;
  return { definition, request: { identifier: code, ...(detail[3] ? { fields: { [key]: detail[3] } } : {}) } };
}
