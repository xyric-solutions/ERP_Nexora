import type { AssistantEvidence } from "@nexora/contracts";

export type RecordField =
  | "record"
  | "name"
  | "status"
  | "total"
  | "customer"
  | "supplier"
  | "date"
  | "created_date"
  | "updated_date"
  | "due_date"
  | "on_hand"
  | "low_stock"
  | "email"
  | "phone"
  | "currency"
  | "risk"
  | "bank_account"
  | "payer"
  | "department"
  | "designation"
  | "branch"
  | "location"
  | "project"
  | "product"
  | "quantity"
  | "registration"
  | "assigned_vehicle_registration"
  | "odometer"
  | "driver"
  | "cost"
  | "rate"
  | "type"
  | "description"
  | "reference"
  | "source_document"
  | "balance"
  | "sale_price";

export type Entity = { names: readonly string[]; prefixes: readonly string[]; fields: readonly RecordField[] };
const documentFields = [
  "status",
  "total",
  "date",
  "due_date",
  "currency",
  "created_date",
  "updated_date",
  "reference",
  "source_document",
] as const;
const saleFields = [...documentFields, "customer", "project", "location"] as const;
const purchaseFields = [...documentFields, "supplier"] as const;
const moneyFields = ["status", "total", "currency", "date"] as const;
const masterFields = ["name", "status", "email", "phone"] as const;

const entities = {
  "sales-order": { names: ["sales order"], prefixes: ["so"], fields: saleFields },
  "sales-invoice": { names: ["sales invoice", "customer invoice", "invoice"], prefixes: ["inv"], fields: saleFields },
  quotation: { names: ["sales quotation", "quotation"], prefixes: ["qtn"], fields: saleFields },
  "sales-delivery": { names: ["sales delivery", "delivery note"], prefixes: ["dlv"], fields: saleFields },
  "sales-return": { names: ["sales return"], prefixes: ["sr"], fields: saleFields },
  "sales-credit": { names: ["sales credit note", "credit note"], prefixes: ["scn"], fields: saleFields },
  "recurring-bill": { names: ["recurring bill"], prefixes: ["rb"], fields: saleFields },
  "purchase-order": { names: ["purchase order"], prefixes: ["po"], fields: purchaseFields },
  "purchase-request": {
    names: ["purchase requisition", "purchase request"],
    prefixes: ["prq"],
    fields: purchaseFields,
  },
  "purchase-quotation": {
    names: ["request for quotation", "purchase quotation", "rfq"],
    prefixes: ["rfq"],
    fields: purchaseFields,
  },
  "goods-receipt": { names: ["goods receipt"], prefixes: ["grn"], fields: purchaseFields },
  "supplier-bill": {
    names: ["purchase bill", "supplier bill", "supplier invoice"],
    prefixes: ["bill"],
    fields: purchaseFields,
  },
  "supplier-payment": { names: ["supplier payment", "purchase payment"], prefixes: ["pay"], fields: purchaseFields },
  "multi-supplier-payment": {
    names: ["multi-vendor payment", "multi-supplier payment"],
    prefixes: ["mvp"],
    fields: purchaseFields,
  },
  customer: { names: ["customer"], prefixes: ["cus", "cust", "ar"], fields: [...masterFields, "currency"] },
  supplier: { names: ["supplier", "vendor"], prefixes: ["sup"], fields: [...masterFields, "risk"] },
  product: {
    names: ["product", "item"],
    prefixes: ["prd"],
    fields: ["name", "status", "on_hand", "low_stock", "sale_price", "cost", "currency"],
  },
  warehouse: { names: ["warehouse"], prefixes: ["wh"], fields: ["name", "status", "location"] },
  "stock-transfer": {
    names: ["stock transfer", "inventory transfer", "warehouse transfer"],
    prefixes: ["st"],
    fields: ["status", "date", "reference", "location", "quantity"],
  },
  "stock-movement": { names: ["stock movement"], prefixes: ["stk"], fields: ["status", "date", "type"] },
  "bank-account": {
    names: ["bank account", "cash account"],
    prefixes: ["ba"],
    fields: ["name", "status", "balance", "currency"],
  },
  "bank-payment": { names: ["bank payment", "payment"], prefixes: ["bp"], fields: [...moneyFields, "bank_account"] },
  "bank-receipt": {
    names: ["bank receipt", "receipt"],
    prefixes: ["br"],
    fields: [...moneyFields, "bank_account", "payer"],
  },
  "bank-transfer": { names: ["bank transfer"], prefixes: ["bt"], fields: moneyFields },
  "bank-revaluation": {
    names: ["bank revaluation", "revaluation", "fx revaluation"],
    prefixes: ["brv"],
    fields: moneyFields,
  },
  "bank-reconciliation": {
    names: ["bank reconciliation", "reconciliation", "bank rec"],
    prefixes: [],
    fields: ["status", "bank_account", "balance", "total", "date"],
  },
  "bank-statement-import": {
    names: ["bank statement import", "statement import", "bank statement", "imported statement"],
    prefixes: [],
    fields: ["status", "bank_account", "total", "date"],
  },
  employee: {
    names: ["employee", "staff member"],
    prefixes: ["emp"],
    fields: ["name", "status", "department", "designation", "date", "branch"],
  },
  "manufacturing-order": {
    names: ["manufacturing order", "production order"],
    prefixes: ["mo"],
    fields: ["status", "product", "quantity", "date"],
  },
  "production-plan": { names: ["production plan"], prefixes: ["pp"], fields: ["status", "product", "quantity"] },
  "bill-of-materials": {
    names: ["bill of materials", "bom"],
    prefixes: ["bom"],
    fields: ["name", "product", "quantity"],
  },
  "fleet-vehicle": {
    names: ["fleet vehicle", "vehicle"],
    prefixes: ["veh"],
    fields: ["name", "status", "registration", "driver", "odometer"],
  },
  "fleet-driver": {
    names: ["fleet driver", "driver"],
    prefixes: ["drv"],
    fields: ["name", "status", "designation", "assigned_vehicle_registration"],
  },
  "fleet-fuel": {
    names: ["fleet fuel entry", "fuel entry"],
    prefixes: ["fue"],
    fields: ["total", "status", "date", "supplier", "quantity", "registration"],
  },
  "fleet-maintenance": {
    names: ["fleet maintenance entry", "maintenance entry"],
    prefixes: ["mnt"],
    fields: ["total", "status", "date", "supplier", "registration", "description"],
  },
  asset: {
    names: ["fixed asset", "asset"],
    prefixes: ["ast", "fa"],
    fields: ["name", "status", "cost", "currency", "date"],
  },
  "budget-version": {
    names: ["budget version", "budget"],
    prefixes: ["bgt", "bud"],
    fields: ["name", "status", "type", "currency", "total"],
  },
  "tax-definition": {
    names: ["tax definition", "tax"],
    prefixes: ["tax"],
    fields: ["name", "status", "type", "rate", "date"],
  },
  journal: { names: ["journal entry", "journal"], prefixes: ["jrn", "jv", "mj"], fields: [...moneyFields, "type"] },
  "expense-account": {
    names: ["expense account", "expense nominal"],
    prefixes: [],
    fields: ["name", "status", "type", "currency"],
  },
  "nominal-account": {
    names: ["nominal account", "ledger account", "gl account"],
    prefixes: [],
    fields: ["name", "status", "type", "currency"],
  },
  project: { names: ["reporting project", "project"], prefixes: ["prj"], fields: ["name", "status"] },
  location: { names: ["reporting location", "location", "city"], prefixes: ["loc", "cty"], fields: ["name", "status"] },
  // Drafts are cited only by actions (an employee draft has no record page until approved), and so
  // are HR's masters and organisation units (Phase H, H4).
} as const satisfies Record<Exclude<AssistantEvidence["source"], "employee-draft" | "user" | ActionOnlySource>, Entity>;
type ActionOnlySource =
  // S5: customer receipts are read by the assistant's own receipt questions.
  | "customer-receipt"
  // Phase A (A1): exchange rates and fiscal periods are read by the accounting questions.
  | "exchange-rate"
  | "fiscal-period"
  // A3: recurring journal templates, read by the accounting questions and their actions.
  | "recurring-journal"
  | "account-category"
  | "account-section"
  // A5: Finance's offsets, revaluations and reversals, read by the operation questions.
  | "subledger-operation"
  // Phase FA (FA1): depreciation runs and asset categories, read by the asset questions.
  | "asset-depreciation-run"
  | "asset-category"
  // Phase I: categories and units are cited by their actions.
  | "product-category"
  | "unit"
  | "hr-designation"
  | "hr-job-grade"
  | "hr-job"
  | "hr-cost-centre"
  | "hr-work-location"
  | "hr-organization-unit"
  | "hr-requisition"
  | "hr-job-opening"
  | "hr-candidate"
  | "hr-application"
  | "hr-offer"
  | "hr-attendance-correction"
  | "hr-overtime"
  | "hr-attendance-period"
  | "hr-shift"
  | "hr-shift-allocation"
  | "hr-leave-request"
  | "hr-leave-type"
  | "hr-leave-balance"
  | "hr-pay-component"
  | "hr-salary-structure"
  | "hr-payroll-adjustment"
  | "hr-loan"
  | "hr-payroll-run"
  | "hr-payroll-journal"
  | "hr-payroll-payment"
  | "hr-payslip"
  | "hr-onboarding"
  | "hr-probation"
  | "hr-resignation"
  | "hr-termination"
  | "hr-clearance";

export type RecordSource = keyof typeof entities;
/** Each record source with its names (the first is its display name), code prefixes and readable fields. */
export const assistantEntities: Readonly<Record<RecordSource, Entity>> = entities;
const documentTotals = [
  "sales-order",
  "sales-invoice",
  "quotation",
  "sales-delivery",
  "sales-return",
  "sales-credit",
  "recurring-bill",
  "purchase-order",
  "purchase-request",
  "purchase-quotation",
  "goods-receipt",
  "supplier-bill",
  "supplier-payment",
  "multi-supplier-payment",
] as const satisfies readonly RecordSource[];
/** The number fields each source's records can be ranked by ("top 5 products by price"). */
export const rankFields: Readonly<Partial<Record<RecordSource, readonly RecordField[]>>> = {
  product: ["sale_price", "cost", "on_hand"],
  "bank-account": ["balance"],
  ...Object.fromEntries(documentTotals.map((source) => [source, ["total"]])),
};
export function canRank(source: RecordSource, field: RecordField) {
  return rankFields[source]?.includes(field) ?? false;
}
export type RecordQuestion = {
  kind: "record";
  source: RecordSource;
  identifier: string;
  field: RecordField;
  additionalFields?: readonly RecordField[];
  followUp?: true;
};
/**
 * Part of a list, by position in the order Nexora lists the records: `start` 1 is
 * the first record, or with `fromEnd` the last; `count` records from there.
 */
export type ListPosition = { start: number; count: number; fromEnd?: true };
export const listPositionLimit = 1000;
export const listPositionCountLimit = 100;
export type DirectoryQuestion = {
  kind: "directory";
  action: "list" | "count";
  source: RecordSource;
  noun: string;
  createdByActor?: true;
  /** "My sales orders": the user's own documents were asked for, but only the company's can be listed. */
  ownNotListed?: true;
  filter?: { field: RecordField; value: string } | { field: "date" | "created_date"; from: string; through: string };
  /** Only these records of the list ("the first product", "the last 3 customers"). */
  position?: ListPosition;
  /** With a one-record position, only these fields of it ("and its stock?"). */
  fields?: readonly RecordField[];
  /**
   * The list ranked by a number field, highest first (or lowest), before any
   * position is taken from it: "top 5 products by price" is the first 5 by sale price.
   */
  rank?: { field: RecordField; lowest?: true };
  /** The fields were asked about the record the previous answer showed. */
  followUp?: true;
};
export type ComparisonQuestion = { kind: "comparison"; records: readonly [RecordQuestion, RecordQuestion] };
/**
 * Find one record by exact code or name. With `field`, the question named a
 * field but no record type ("email of Amber House"), so only `sources` that
 * have that field are searched and the field is answered for the single match.
 */
export type SearchQuestion = {
  kind: "search";
  identifier: string;
  field?: RecordField;
  sources?: readonly RecordSource[];
};
/**
 * A reporting period as the user said it. Relative periods are resolved when the
 * question is answered (from today's date and the company fiscal calendar).
 */
export type ReportPeriod =
  | { kind: "relative"; unit: "month" | "quarter" | "year" | "fiscal-year"; offset: 0 | -1 }
  | { kind: "range"; from: string; to: string }
  /** The fiscal year labelled with this starting calendar year (e.g. FY2025-26 → 2025). */
  | { kind: "fiscal-label"; startYear: number };
export type ReportQuestion =
  | {
      kind: "report";
      report: "financial-position" | "budget-spend" | "fixed-asset-value" | "inventory-value";
      asOf?: string;
    }
  | {
      kind: "report";
      report: "profit-loss";
      measure: "revenue" | "expenses" | "profit" | "statement";
      period: ReportPeriod;
    }
  | { kind: "report"; report: "sales-total"; period: ReportPeriod }
  /** Sales orders in a period, counted by creation date and by order date; `basis` is the one asked about. */
  | { kind: "report"; report: "sales-orders"; basis: "created" | "dated"; period: ReportPeriod }
  /** Receipts, payments, transfers and net movement per bank account for a period, with balances (U3). */
  | { kind: "report"; report: "banking-summary"; period: ReportPeriod };
export type ListQuestion = {
  /** Balances as of this date instead of today (bank balances only). */
  asOf?: string;
  kind:
    | "pending-purchases"
    | "overdue-invoices"
    | "bank-balances"
    | "account-balances"
    | "registered-employees"
    | "low-stock"
    | "customer-count"
    | "orders-created-this-month"
    | "top-customer-sales"
    | "unpaid-invoices";
};
const fields: Readonly<Record<string, RecordField>> = {
  name: "name",
  status: "status",
  state: "status",
  amount: "total",
  total: "total",
  "total amount": "total",
  customer: "customer",
  supplier: "supplier",
  vendor: "supplier",
  date: "date",
  "document date": "date",
  "posting date": "date",
  "order date": "date",
  "invoice date": "date",
  "joined on": "date",
  "join date": "date",
  "effective date": "date",
  "created date": "created_date",
  "creation date": "created_date",
  "updated date": "updated_date",
  "last updated date": "updated_date",
  "due date": "due_date",
  "on hand": "on_hand",
  "stock on hand": "on_hand",
  "on-hand quantity": "on_hand",
  "stock level": "on_hand",
  "low stock level": "low_stock",
  "reorder level": "low_stock",
  email: "email",
  "email address": "email",
  "contact email": "email",
  "email id": "email",
  phone: "phone",
  "phone number": "phone",
  "contact number": "phone",
  "mobile number": "phone",
  "telephone number": "phone",
  stock: "on_hand",
  "units in stock": "on_hand",
  "quantity in stock": "on_hand",
  "quantity on hand": "on_hand",
  currency: "currency",
  "default currency": "currency",
  "risk status": "risk",
  "bank account": "bank_account",
  payer: "payer",
  department: "department",
  designation: "designation",
  "job title": "designation",
  location: "location",
  project: "project",
  branch: "branch",
  product: "product",
  quantity: "quantity",
  "output quantity": "quantity",
  "planned quantity": "quantity",
  "order quantity": "quantity",
  registration: "registration",
  "registration number": "registration",
  "assigned vehicle registration": "assigned_vehicle_registration",
  odometer: "odometer",
  driver: "driver",
  cost: "cost",
  "acquisition cost": "cost",
  rate: "rate",
  "tax rate": "rate",
  type: "type",
  description: "description",
  reference: "reference",
  "source document": "source_document",
  "billing status": "status",
  litres: "quantity",
  balance: "balance",
  "ledger balance": "balance",
  price: "sale_price",
  "unit price": "sale_price",
  "per unit price": "sale_price",
  "price per unit": "sale_price",
  "sale price": "sale_price",
  "sales price": "sale_price",
  "selling price": "sale_price",
  "list price": "sale_price",
  "unit cost": "cost",
  "cost per unit": "cost",
  "cost price": "cost",
  "purchase price": "cost",
};
const explicitDateSources: Readonly<Record<string, readonly RecordSource[]>> = {
  "order date": ["sales-order", "purchase-order", "manufacturing-order"],
  "invoice date": ["sales-invoice"],
  "posting date": ["bank-payment", "bank-receipt", "bank-transfer", "journal"],
  "joined on": ["employee"],
  "join date": ["employee"],
  "effective date": ["tax-definition"],
};
const sourceEntries = Object.entries(entities) as [RecordSource, Entity][];
const names = new Map(sourceEntries.flatMap(([source, spec]) => spec.names.map((name) => [name, source])));
const prefixes = new Map(sourceEntries.flatMap(([source, spec]) => spec.prefixes.map((prefix) => [prefix, source])));
const plural = (word: string) => {
  if (word.endsWith(" city") || word === "city") return word.slice(0, -1) + "ies";
  if (word.endsWith("entry")) return word.slice(0, -1) + "ies";
  if (word.endsWith("tax")) return word + "es";
  return word + "s";
};
const directoryNames = new Map(
  sourceEntries.flatMap(([source, spec]) => spec.names.map((name) => [plural(name), source])),
);
directoryNames.delete("bill of materialss");
directoryNames.set("bills of materials", "bill-of-materials");
directoryNames.set("staff", "employee");
const sharedNames = new Map<string, readonly RecordSource[]>([
  ["payment", ["bank-payment", "supplier-payment", "multi-supplier-payment"]],
  ["receipt", ["bank-receipt", "goods-receipt"]],
  ["invoice", ["sales-invoice", "supplier-bill"]],
]);
const pattern = (values: Iterable<string>) =>
  [...values]
    .sort((a, b) => b.length - a.length)
    .map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|");
const fieldPattern = pattern(Object.keys(fields));
const fieldGroup = "(?:" + fieldPattern + ")(?:(?:, ?(?:and )?| and )(?:the )?(?:" + fieldPattern + "))*";
const namePattern = pattern(names.keys());
const identifierPattern = '"[^"]{1,100}"|[a-z0-9][a-z0-9./_-]{0,99}';
const recordPattern =
  "(?:(" + namePattern + ") (?:# ?)?|(?:# ?)?)(?:(?:number|code|reference) )?(" + identifierPattern + ")";
const fieldOfRecord = new RegExp(
  "^(?:(?:what (?:is|are)|what's|who is|show me|show|tell me|give me) (?:the )?)?(" +
    fieldGroup +
    ") (?:of|for|on) (?:the )?" +
    recordPattern +
    "$",
);
const recordField = new RegExp(
  "^(?:(?:what (?:is|are)|what's|give me|tell me) (?:the )?)?" + recordPattern + "(?:'s)? (" + fieldGroup + ")$",
);
const showRecord = new RegExp("^(?:(?:show me|show|open|find|look up) (?:the )?)?" + recordPattern + "$");
const totalOfRecord = new RegExp("^how much (?:is|was) (?:the )?" + recordPattern + "$");
const employeeDepartment = new RegExp("^which department is " + recordPattern + " in$");
const recordTiming = new RegExp("^when (?:was|is|did) (?:the )?" + recordPattern + " (?:get )?(created|updated|due)$");
const receiptPayer = new RegExp("^who (?:paid|is the payer on) (?:the )?" + recordPattern + "$");
const namedIdentifier = '("[^"]{1,100}"|[\\p{L}\\p{N}][\\p{L}\\p{N}\\p{M} .&_/’\'-]{0,99})';
const namedRecordPattern = "(" + namePattern + ") (?:# ?|(?:number|code|reference|named|called) )?" + namedIdentifier;
const namedField = new RegExp(
  "^(?:(?:what (?:is|are)|what's|who is|show me|show|tell me|give me|can you (?:show|tell) me) (?:the )?)?(" +
    fieldGroup +
    ") (?:of|for|on) (?:the )?" +
    namedRecordPattern +
    "$",
  "u",
);
const namedRecord = new RegExp(
  "^(?:show me|show|open|find|look up|tell me about|give me (?:the )?details (?:for|of)|" +
    "what do we know about|where can i find|(?:can|could) you (?:show me|find|look up|check)) (?:the )?" +
    namedRecordPattern +
    "$",
  "u",
);
const followUp = new RegExp(
  "^(?:(?:and )?(?:(?:what (?:is|are)|what's|what about) )?(?:(?:its|his|her|their) (" +
    fieldGroup +
    ")|the (" +
    fieldGroup +
    ") (?:of|for) (?:it|that record))|and (?:the )?(" +
    fieldGroup +
    "))$",
);
const exactSearch =
  /^(?:(?:can|could|would) you (?:please )?)?(?:please )?(?:find|look up|search for|show(?: me)?) (?:the (?:record|entry) (?:named|called|with reference) )?"([^"]{1,100})"$/;

export function normalizeIdentifier(value: string) {
  return value.trim().toLowerCase();
}

export function normalize(question: string) {
  return normalizeIdentifier(
    question
      .replace(/[?.!]\s*$/, "")
      .replace(/[“”]/g, '"')
      .split('"')
      .map((part, index) => (index % 2 ? part : part.replaceAll("’", "'").replace(/\s+/g, " ")))
      .join('"'),
  );
}

function recordQuestion(named: string | undefined, value: string, asked?: string): RecordQuestion | null {
  const quoted = value.startsWith('"');
  const identifier = quoted ? value.slice(1, -1).trim() : value;
  const prefix = /^[a-z0-9]+-[a-z0-9./_-]+$/.test(value) ? value.split("-")[0] : undefined;
  const prefixed = quoted || !prefix ? undefined : prefixes.get(prefix);
  const source = named && !(prefixed && sharedNames.get(named)?.includes(prefixed)) ? names.get(named) : prefixed;
  if (!source || !identifier || (prefixed && source !== prefixed)) return null;
  if (!asked) return { kind: "record", source, identifier, field: "record" };
  const requested = requestedFields(source, asked);
  if (!requested) return null;
  const [field, ...additionalFields] = requested;
  return {
    kind: "record",
    source,
    identifier,
    field: field!,
    ...(additionalFields.length ? { additionalFields } : {}),
  };
}

/** The fields a phrase such as "status and total" names, when the source has every one of them. */
function requestedFields(source: RecordSource, asked: string): [RecordField, ...RecordField[]] | null {
  const requested: RecordField[] = [];
  for (const name of asked.split(/, ?(?:and )?| and /).map((part) => part.replace(/^the /, ""))) {
    const field = fields[name];
    const validDateSources = explicitDateSources[name];
    if (!field || !hasField(source, field) || (validDateSources && !validDateSources.includes(source))) return null;
    if (!requested.includes(field)) requested.push(field);
  }
  return requested.length ? (requested as [RecordField, ...RecordField[]]) : null;
}

export function hasField(source: RecordSource, field: RecordField) {
  return (entities[source].fields as readonly RecordField[]).includes(field);
}

function explicitRecord(text: string) {
  const timing = recordTiming.exec(text);
  if (timing) {
    const dateField = { created: "created date", updated: "updated date", due: "due date" }[
      timing[3] as "created" | "updated" | "due"
    ];
    return recordQuestion(timing[1], timing[2]!, dateField);
  }
  const payer = receiptPayer.exec(text);
  if (payer) return recordQuestion(payer[1], payer[2]!, "payer");
  const total = totalOfRecord.exec(text);
  if (total) return recordQuestion(total[1], total[2]!, "total");
  const department = employeeDepartment.exec(text);
  if (department) return recordQuestion(department[1], department[2]!, "department");
  const byField = fieldOfRecord.exec(text);
  if (byField) return recordQuestion(byField[2], byField[3]!, byField[1]);
  const byRecord = recordField.exec(text);
  if (byRecord) return recordQuestion(byRecord[1], byRecord[2]!, byRecord[3]);
  const summary = showRecord.exec(text);
  if (summary) {
    const result = recordQuestion(summary[1], summary[2]!);
    if (result) return result;
  }
  const byName = namedField.exec(text);
  if (byName) return recordQuestion(byName[2], byName[3]!, byName[1]);
  const recordByName = namedRecord.exec(text);
  return recordByName ? recordQuestion(recordByName[1], recordByName[2]!) : null;
}

const paraphrases = [
  ["where do things stand with", "status"],
  ["could you check the current status of", "status"],
  ["what's the grand total for", "total"],
  ["can you confirm the total for", "total"],
  ["what email do we have for", "email"],
  ["what phone number do we have for", "phone"],
  ["what department does nexora list for", "department"],
  ["what is the recorded ledger balance for", "balance"],
  ["how many units are in stock for", "on_hand"],
] as const satisfies readonly (readonly [string, RecordField])[];
const paraphraseFields = new Map<string, RecordField>(paraphrases);
const paraphrasedRecord = new RegExp("^(" + pattern(paraphraseFields.keys()) + ") (?:the )?" + recordPattern + "$");

function paraphrase(question: string) {
  const match = paraphrasedRecord.exec(normalize(question));
  if (!match) return null;
  const intent = recordQuestion(match[2], match[3]!);
  const field = paraphraseFields.get(match[1]!)!;
  return intent && hasField(intent.source, field) ? { ...intent, field } : null;
}

const bareFollowUp = new RegExp("^(?:and )?(?:what(?: is|'s| was)|who(?: is|'s| was)) the (" + fieldGroup + ")$");
const timingFollowUp = /^(?:and )?when (?:is|was) it (due|created|updated)$/;
const totalFollowUp = /^(?:and )?(?:how much (?:is|was) it|what does it come to)$/;
// "Which department is he in?" about the person the previous answer showed.
const pronounDepartment =
  /^(?:and )?(?:which|what) department (?:is|does) (?:he|she|it|they|this employee|that employee|this person) (?:in|work in|works in|belong to|belongs to)$/;

/** The field a follow-up asks about, when the question itself names no record. */
function continuationField(text: string) {
  const match = followUp.exec(text);
  const explicit = match?.[1] ?? match?.[2] ?? match?.[3];
  if (explicit) return explicit;
  const bare = bareFollowUp.exec(text)?.[1];
  if (bare) return bare;
  const timing = timingFollowUp.exec(text)?.[1] as "due" | "created" | "updated" | undefined;
  if (timing) return { due: "due date", created: "created date", updated: "updated date" }[timing];
  if (pronounDepartment.test(text)) return "department";
  return totalFollowUp.test(text) ? "total" : undefined;
}

/** The question asks for a field of "it", the one record the conversation is about ("And its status?"). */
export function asksAboutOneRecord(question: string) {
  return continuationField(normalize(question)) !== undefined;
}

// ── Wider phrasing (rule-based fallback) ─────────────────────────────────────
// Everything below runs only after the exact grammar above found nothing, so
// it never changes the meaning of a question that already parsed.

/** Fields a user may ask about by record name alone, without naming the record type. */
const nameOnlyFields = new Set<RecordField>(["email", "phone", "department", "designation", "on_hand"]);
const unnamedFieldOf = new RegExp(
  "^(?:(?:what (?:is|are)|what's|who is|show me|show|tell me|give me|find) (?:the )?)?(" +
    fieldGroup +
    ") (?:of|for) (?:the )?" +
    namedIdentifier +
    "$",
  "u",
);
const unnamedPossessive = new RegExp(
  "^(?:(?:what (?:is|are)|what's|show me|tell me) )?" + namedIdentifier + "'s (" + fieldGroup + ")$",
  "u",
);
// Lazy, so the trailing verb phrase ("work in", "are in stock") is never swallowed into the name.
const lazyName = '("[^"]{1,100}"|[\\p{L}\\p{N}][\\p{L}\\p{N}\\p{M} .&_/’\'-]{0,99}?)';
const departmentOfPerson = new RegExp(
  "^(?:which|what) department (?:is|does) " + lazyName + " (?:in|work in|works in|belong to|belongs to)$",
  "u",
);
const unitsInStock = new RegExp(
  "^how many (?:units of )?" + lazyName + " (?:are (?:there )?)?(?:in stock|do we have(?: in stock)?|are left|left)$",
  "u",
);
const stockAmount = new RegExp(
  "^how much stock (?:of|for) " + lazyName + " (?:do we have|is (?:there|left)|remains)$",
  "u",
);

function quoted(value: string) {
  return value.startsWith('"') ? value : '"' + value.trim() + '"';
}

/** A record named by code ("prd-001") or by name for a known record type. */
function namedTarget(source: RecordSource, value: string, field: string) {
  const code = /^[a-z0-9]+-[a-z0-9./_-]+$/.test(value) ? recordQuestion(undefined, value, field) : null;
  return code ?? recordQuestion(entities[source].names[0], quoted(value), field);
}

/** "<field> of <name>": answer from the one record type with that field, or search those that have it. */
function fieldByName(fieldName: string, value: string): RecordQuestion | SearchQuestion | null {
  const field = fields[fieldName];
  if (!field || !nameOnlyFields.has(field)) return null;
  const candidates = sourceEntries.filter(([source]) => hasField(source, field)).map(([source]) => source);
  if (!candidates.length) return null;
  if (candidates.length === 1) return namedTarget(candidates[0]!, value, fieldName);
  return { kind: "search", identifier: value.replace(/^"|"$/g, "").trim(), field, sources: candidates };
}

function recordByWiderPhrasing(text: string): RecordQuestion | SearchQuestion | null {
  const department = departmentOfPerson.exec(text);
  if (department) return namedTarget("employee", department[1]!, "department");
  const units = unitsInStock.exec(text) ?? stockAmount.exec(text);
  if (units) return namedTarget("product", units[1]!, "on hand");
  const byField = unnamedFieldOf.exec(text);
  if (byField) return fieldByName(byField[1]!, byField[2]!);
  const possessive = unnamedPossessive.exec(text);
  return possessive ? fieldByName(possessive[2]!, possessive[1]!) : null;
}

const peopleUnit =
  /^(?:(how many (?:employees|staff|people) (?:are there |do we have |work |are working |are )?(?:in|at|for))|who (?:works|is working) (?:in|at|for)|(?:list|show(?: me)?|which) (?:all )?(?:the )?(?:employees|staff) (?:are )?(?:in|at|from)) (?:the |our )?(.+?)(?: (department|branch))?$/;

function employeesByUnit(text: string): DirectoryQuestion | ListQuestion | null {
  const match = peopleUnit.exec(text);
  if (!match) return null;
  const value = match[2]!.replace(/^"|"$/g, "").trim();
  const field = match[3] === "branch" ? "branch" : "department";
  const action = match[1] ? "count" : "list";
  // "How many people work for us" asks about the whole company, not a unit.
  if (/^(?:us|me|you|nexora|(?:this|our|the) company|company)$/.test(value))
    return action === "count" ? { kind: "registered-employees" } : null;
  return value ? { kind: "directory", action, source: "employee", noun: "employees", filter: { field, value } } : null;
}

const has = (text: string, pattern: RegExp) => pattern.test(text);

function isSingleRequest(text: string) {
  return (
    !/[.?!;:]\s/.test(text) &&
    !/\b(?:also|as well|and (?:what|who|which|tell|show|give|how|list|please|ignore))\b/.test(text) &&
    text.split(" ").length <= 14
  );
}

/** Synonyms for the fixed company-wide questions. */
function topicIntent(text: string): ListQuestion | null {
  const purchasing = /\b(?:purchase|supplier|vendor|bills?)\b/;
  if (
    has(
      text,
      /\b(?:low on stock|running low|low[- ]stock|out of stock|need(?:s)? (?:to be )?reorder(?:ed|ing)?|below (?:their |the |its )?(?:reorder|minimum|low[- ]stock) levels?)\b/,
    )
  )
    return { kind: "low-stock" };
  if (
    has(text, /\b(?:pos?|purchase orders?)\b/) &&
    has(
      text,
      /\b(?:pending|awaiting|waiting|unapproved|not (?:yet )?approved|for approval|need(?:s|ing)? (?:approval|approving|to be approved))\b/,
    )
  )
    return { kind: "pending-purchases" };
  if (!has(text, purchasing) && has(text, /\b(?:overdue|past due|late (?:invoices|payments))\b/))
    return { kind: "overdue-invoices" };
  if (
    !has(text, purchasing) &&
    has(
      text,
      /\b(?:(?:unpaid|outstanding|open) (?:customer |sales )?invoices|owes? us|receivables?|ha(?:s|ve)(?:n't| not) paid(?: us)?)\b/,
    )
  )
    return { kind: "unpaid-invoices" };
  if (
    (has(text, /\bcustomers?\b/) &&
      has(
        text,
        /\b(?:top|biggest|largest|best|most valuable|highest(?:[- ]spending)?|(?:buys?|bought|spends?|spent) the most)\b/,
      )) ||
    has(text, /^who (?:buys|bought|spends|spent) the most\b/)
  )
    return { kind: "top-customer-sales" };
  if (
    has(text, /\bhow much (?:cash|money)\b/) ||
    (has(text, /\b(?:cash|bank)\b/) && has(text, /\b(?:balances?|position)\b/))
  )
    return { kind: "bank-balances" };
  return null;
}

const filterFields = [
  "status",
  "department",
  "designation",
  "branch",
  "currency",
  "type",
  "customer",
  "supplier",
  "product",
  "location",
  "project",
] as const satisfies readonly RecordField[];
const directorySubject = "(" + pattern(directoryNames.keys()) + ")";
const directoryState =
  "(active|inactive|draft|submitted|approved|rejected|posted|reversed|cancelled|archived|completed|pending approval)";
const stateOnly = new RegExp("^" + directoryState + "$");
const browse = new RegExp(
  "^(?:(how many|count|what is the number of|what's the number of)|(?:please )?(?:(?:can|could) you (?:please )?)?(?:list|show(?: me)?|find|which|what)) " +
    "(?:all )?(?:(the|our|my) )?(?:" +
    directoryState +
    " )?" +
    directorySubject +
    "(?: (.+))?$",
);
const attributeFilter = new RegExp(
  "^(?:that (?:have|has)|with|where|in) (?:the )?(" + pattern(filterFields) + ") (?:is |of )?" + namedIdentifier + "$",
  "u",
);
const relatedParty = new RegExp(
  "^(?:(?:are |were )?for|belong to) (?:the )?(customer|supplier|vendor) " + namedIdentifier + "$",
  "u",
);
const directoryEnding =
  /^(?:(?:do we (?:currently )?have)|are there|are listed|are there in nexora|are in nexora|in nexora|in this company|do we have in nexora)$/;
const dateRange =
  /^(?:(?:were )?(created|dated) )?(?:between (\d{4}-\d{2}-\d{2}) and (\d{4}-\d{2}-\d{2})|(?:on )?(\d{4}-\d{2}-\d{2}))$/;

function isoDate(value: string) {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value;
}

const monthNames = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];
const relativePeriods: readonly [RegExp, Extract<ReportPeriod, { kind: "relative" }>][] = [
  [
    /^(?:this|the current|current) (?:fiscal|financial) year(?: to date)?$|^(?:fiscal|financial) year to date$|^fytd$/,
    { kind: "relative", unit: "fiscal-year", offset: 0 },
  ],
  [
    /^(?:last|the last|previous|the previous) (?:fiscal|financial) year$/,
    { kind: "relative", unit: "fiscal-year", offset: -1 },
  ],
  [
    /^(?:this|the current|current) month(?: to date)?$|^(?:so far )?this month$|^month to date$|^mtd$/,
    { kind: "relative", unit: "month", offset: 0 },
  ],
  [/^(?:last|the last|previous|the previous) month$/, { kind: "relative", unit: "month", offset: -1 }],
  [
    /^(?:this|the current|current) quarter(?: to date)?$|^quarter to date$|^qtd$/,
    { kind: "relative", unit: "quarter", offset: 0 },
  ],
  [/^(?:last|the last|previous|the previous) quarter$/, { kind: "relative", unit: "quarter", offset: -1 }],
  [
    /^(?:this|the current|current) (?:calendar )?year(?: to date)?$|^(?:so far )?this year$|^year to date$|^ytd$/,
    { kind: "relative", unit: "year", offset: 0 },
  ],
  [/^(?:last|the last|previous|the previous) (?:calendar )?year$/, { kind: "relative", unit: "year", offset: -1 }],
];

/** Parses a period phrase such as "last month", "in march 2026", "between 2026-01-01 and 2026-03-31" or "fy2025-26". */
export function parsePeriod(phrase: string): ReportPeriod | null {
  const text = phrase.replace(/^(?:for|in|during|over|of|from) (?:the )?/, "").trim();
  for (const [pattern, period] of relativePeriods) if (pattern.test(text)) return period;
  const range = /^(?:between )?(\d{4}-\d{2}-\d{2}) (?:and|to|through|until) (\d{4}-\d{2}-\d{2})$/.exec(text);
  if (range)
    return isoDate(range[1]!) && isoDate(range[2]!) && range[1]! <= range[2]!
      ? { kind: "range", from: range[1]!, to: range[2]! }
      : null;
  const month = new RegExp("^(" + monthNames.join("|") + ") (\\d{4})$").exec(text);
  if (month) {
    const index = monthNames.indexOf(month[1]!);
    const year = Number(month[2]);
    const last = new Date(Date.UTC(year, index + 1, 0)).getUTCDate();
    const prefix = `${year}-${String(index + 1).padStart(2, "0")}`;
    return { kind: "range", from: `${prefix}-01`, to: `${prefix}-${last}` };
  }
  const fiscal = /^(?:fy|fiscal year|financial year) ?(\d{4})(?:[-/](\d{2}|\d{4}))?$/.exec(text);
  if (fiscal) return { kind: "fiscal-label", startYear: Number(fiscal[1]) };
  const year = /^(\d{4})$/.exec(text);
  return year ? { kind: "range", from: `${year[1]}-01-01`, to: `${year[1]}-12-31` } : null;
}

/** A period phrase as `parsePeriod` reads it ("this month", "for last quarter", "in march 2026"). */
export const periodPhrase =
  "(?:(?:for|in|during|over|of|from) (?:the )?)?(?:(?:this|the current|current|last|the last|previous|the previous) (?:fiscal |financial |calendar )?(?:year|month|quarter)(?: to date)?|so far this (?:year|month)|(?:fiscal |financial )?(?:year|month|quarter) to date|ytd|mtd|qtd|fytd|between \\d{4}-\\d{2}-\\d{2} and \\d{4}-\\d{2}-\\d{2}|\\d{4}-\\d{2}-\\d{2} (?:to|through|until) \\d{4}-\\d{2}-\\d{2}|(?:" +
  monthNames.join("|") +
  ") \\d{4}|(?:fy|fiscal year|financial year) ?\\d{4}(?:[-/](?:\\d{2}|\\d{4}))?|\\d{4})";
const periodSuffix = new RegExp(" (" + periodPhrase + ")$");

const measures: readonly [RegExp, "revenue" | "expenses" | "profit" | "statement" | "sales"][] = [
  [
    /^(?:(?:the|our|a|full) )*(?:p ?& ?l|p and l|pnl|profit (?:and|&) loss(?: statement| account| report)?|income statement)$/,
    "statement",
  ],
  [/^(?:(?:the|our|total|net|gross|operating) )*(?:revenue|income|turnover|earnings)$/, "revenue"],
  // Sales revenue is what customers were invoiced, less credit notes; revenue above also counts other
  // income such as interest and rent.
  [
    /^(?:(?:the|our|total|gross|net) )*sales(?: total| amount| value| figure| revenue| income| turnover)?$|^(?:(?:the|our|total) )*(?:revenue|income) from sales$|^how much (?:did we sell|have we sold|sales did we (?:make|do))$/,
    "sales",
  ],
  [
    /^(?:(?:the|our|net|gross|total) )*(?:profit(?: or loss)?|loss|net income|bottom line)$|^how much (?:profit|money) (?:did|have) we (?:make|made)$|^(?:did|have) we (?:make|made) a profit$/,
    "profit",
  ],
  [
    /^(?:(?:the|our|total|operating) )*(?:expenses|expenditure|costs|spending)$|^how much (?:did|have) we spen[dt]$/,
    "expenses",
  ],
];

/** Revenue, profit, expenses, P&L and total sales for a period ("revenue this month", "profit for fy2025-26"). */
function financialPeriodQuestion(topic: string): ReportQuestion | null {
  const suffix = periodSuffix.exec(topic);
  const measureText = (suffix ? topic.slice(0, suffix.index) : topic).trim();
  const measure = measures.find(([pattern]) => pattern.test(measureText))?.[1];
  if (!measure) return null;
  // Without a period, financial figures default to the current fiscal year to date.
  const period = suffix ? parsePeriod(suffix[1]!) : ({ kind: "relative", unit: "fiscal-year", offset: 0 } as const);
  if (!period) return null;
  return measure === "sales"
    ? { kind: "report", report: "sales-total", period }
    : { kind: "report", report: "profit-loss", measure, period };
}

// Interpret the requested measure and scope independently of the user's opening phrasing.
function reportQuestion(text: string): ReportQuestion | ListQuestion | null {
  const subject = text
    .replace(/^(?:(?:can|could|would) you )?(?:please )?/, "")
    .replace(
      /^(?:what (?:is|are|was|were)|what's|show(?: me)?|give me|summari[sz]e|list|report on|calculate|tell me|which) /,
      "",
    )
    .replace(/^(?:the |our )+/, "")
    .replace(/ (?:of (?:our|the|this) company|for (?:our|the|this) company|using (?:available|nexora) records)+$/, "");
  const cutoff = / as of (\d{4}-\d{2}-\d{2})$/.exec(subject);
  if (cutoff && !isoDate(cutoff[1]!)) return null;
  const topic = (cutoff ? subject.slice(0, cutoff.index) : subject).replace(
    / (?:of|for) (?:our|the|this) company$/,
    "",
  );
  const asOf = cutoff ? { asOf: cutoff[1]! } : {};
  if (/^(?:company'?s )?(?:current )?(?:financial position|balance sheet)(?: summary)?$/.test(topic))
    return { kind: "report", report: "financial-position", ...asOf };
  if (
    /^(?:budgets? (?:have )?(?:exceeded|overrun|overspent) (?:their )?(?:approved |allocated )?(?:amounts?|allocations?)|over[- ]budget (?:plans|budgets)|overspent budgets?|budget (?:overspend|overruns?)|budget (?:vs\.?|versus|against|compared (?:to|with)) actuals?(?: (?:by account|for finance|in finance))?|actuals? (?:vs\.?|versus|against|compared (?:to|with)) budgets?)$/.test(
      topic,
    )
  )
    return { kind: "report", report: "budget-spend", ...asOf };
  if (
    !cutoff &&
    /^(?:(?:current |total )?(?:value|net book value) of (?:our |the )?fixed assets|(?:current |total )?fixed asset (?:value|valuation|net book value))$/.test(
      topic,
    )
  )
    return { kind: "report", report: "fixed-asset-value" };
  if (
    /^(?:(?:current |total )?(?:value|valuation) of (?:our |the )?(?:inventory|stock)|(?:current |total )?(?:inventory|stock) (?:value|valuation))$/.test(
      topic,
    )
  )
    return { kind: "report", report: "inventory-value", ...asOf };
  if (
    /^(?:(?:current )?(?:ledger )?balances? (?:of|for|in) (?:each|all|all our|our|the) bank accounts?|each bank account'?s (?:current )?(?:ledger )?balance)$/.test(
      topic,
    )
  )
    return { kind: "account-balances", ...asOf };
  // "Total bank balance", "cash in all banks as of 2026-11-30": per currency, with a grand total (U1).
  if (
    /^(?:(?:current |total |overall |combined )?(?:bank|cash|bank and cash) balances?(?: (?:in|of|across) (?:all )?(?:our )?(?:bank )?accounts)?|total (?:cash|money) (?:in|at) (?:all )?(?:the |our )?banks?|(?:current |total )?cash position)$/.test(
      topic,
    )
  )
    return { kind: "bank-balances", ...asOf };
  if (
    !cutoff &&
    /^(?:how many (?:registered )?(?:employees|staff) (?:are (?:currently )?registered|do we (?:currently )?have|are there)|(?:how many|count|number of) registered employees|employees? headcount|employee count|staff count|registered employee count)$/.test(
      topic,
    )
  )
    return { kind: "registered-employees" };
  return cutoff ? null : financialPeriodQuestion(topic);
}

// "Created" is when an order was entered in Nexora; "dated" or "placed" is its order date.
const salesOrderPeriod =
  /^(?:how many|count(?: the)?|(?:what is|what's) the number of|number of) sales orders (?:were |have been |are |was |did we )?(created|entered|added|recorded|dated|placed|booked|raised|receive|get)(?: (?:so far|to date))? (.+)$/;

/** "How many sales orders were created this month", "… are dated last month", "… placed in november 2026". */
function salesOrderPeriodQuestion(text: string): ReportQuestion | null {
  const match = salesOrderPeriod.exec(text);
  if (!match) return null;
  const period = parsePeriod(match[2]!);
  if (!period || period.kind === "fiscal-label" || (period.kind === "relative" && period.unit === "fiscal-year"))
    return null;
  const basis = /^(?:created|entered|added|recorded)$/.test(match[1]!) ? "created" : "dated";
  return { kind: "report", report: "sales-orders", basis, period };
}

function directoryQuestion(text: string): DirectoryQuestion | null {
  const match = browse.exec(text);
  if (!match) return null;
  const [, count, owner, state, noun, trail] = match;
  const source = directoryNames.get(noun!)!;
  const action = count ? "count" : "list";
  let suffix = trail?.replace(/ (?:do we (?:currently )?have|are there)$/, "");
  const ownSuffix = suffix !== undefined && /^(?:that )?i (?:created|entered|recorded)$/.test(suffix);
  // Named master records (products, customers, employees…) belong to the company, not
  // to one user: "my products" are the company's products. Documents keep "my" as
  // "the ones I created", which only bank receipts can answer; for other documents the
  // answer covers the company and says so.
  const companyWide = owner === "my" && !ownSuffix && hasField(source, "name");
  const own = (owner === "my" && !companyWide) || ownSuffix;
  if (ownSuffix) suffix = undefined;
  const request = {
    kind: "directory",
    action,
    source,
    noun: source === "bank-receipt" ? "bank receipts" : noun!,
    ...(own ? (source === "bank-receipt" ? { createdByActor: true as const } : { ownNotListed: true as const }) : {}),
  } as const;
  if (!suffix || directoryEnding.test(suffix))
    return !state || hasField(source, "status")
      ? { ...request, ...(state ? { filter: { field: "status", value: state } } : {}) }
      : null;
  if (state) return null;
  const range = dateRange.exec(suffix);
  if (range) {
    const field = range[1] === "created" ? "created_date" : "date";
    const from = range[2] ?? range[4]!;
    const through = range[3] ?? from;
    return hasField(source, field) && isoDate(from) && isoDate(through) && from <= through
      ? { ...request, filter: { field, from, through } }
      : null;
  }
  const related = relatedParty.exec(suffix);
  const attribute = attributeFilter.exec(suffix);
  const explicitState = /^(?:are |that are )?(.+)$/.exec(suffix)?.[1];
  if (explicitState && stateOnly.test(explicitState) && hasField(source, "status"))
    return { ...request, filter: { field: "status", value: explicitState } };
  const matchFilter = related ?? attribute;
  const field = matchFilter ? fields[matchFilter[1]!] : undefined;
  if (
    !field ||
    !hasField(source, field) ||
    (field === "customer" && source === "recurring-bill") ||
    (field === "supplier" &&
      (source === "multi-supplier-payment" ||
        !entities[source].prefixes.some((prefix) => ["po", "prq", "rfq", "grn", "bill", "pay"].includes(prefix))))
  )
    return null;
  const value = matchFilter![2]!.replace(/^"|"$/g, "").trim();
  return value ? { ...request, filter: { field, value } } : null;
}

const comparison = new RegExp("^compare (.+?) (?:and|with|to) (.+?) (?:by|on|for) (" + fieldGroup + ")$");
function comparisonQuestion(text: string): ComparisonQuestion | null {
  const match = comparison.exec(text);
  if (!match) return null;
  const [, left, right, requested] = match;
  const first = explicitRecord("show " + left);
  const second = explicitRecord("show " + right);
  if (!first || !second || first.source !== second.source || first.identifier === second.identifier) return null;
  const [name] = entities[first.source].names;
  const firstField = recordQuestion(name, '"' + first.identifier + '"', requested);
  const secondField = recordQuestion(name, '"' + second.identifier + '"', requested);
  return firstField && secondField ? { kind: "comparison", records: [firstField, secondField] } : null;
}

// ── Positions in a list ("the first product", "the last 3 customers") ────────
// A position counts in the order Nexora lists the records. After a list answer, a
// position without a record type ("the second one") refers to that list, keeping
// its filter.

const ordinalWords = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"];
export const countWords: Readonly<Record<string, number>> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  twenty: 20,
};
/** Words that name no record type: the position refers to the previous list. */
const genericNouns = new Set(["one", "ones", "record", "records", "entry", "entries", "result", "results"]);
const positionRequest =
  "^(?:(?:and|so|ok|okay|now|then),? )?(?:(?:can|could|would) you (?:please )?)?(?:please )?" +
  "(?:(?:(?:show|give|get|open|display|find)(?: me)?|tell me about|what (?:is|was|about)|what's|which is|who is|how about) )?" +
  "(?:the |our |my )?(?:very )?";
const listTail = "(?: of them| (?:in|on|from|of) (?:the |that |this |your |my )?(?:list|results))?$";
const singlePosition = new RegExp(
  positionRequest +
    "(" +
    ordinalWords.join("|") +
    "|last|next|previous|\\d{1,4}(?:st|nd|rd|th))(?: (?:" +
    directoryState +
    " )?(" +
    namePattern +
    "|one|record|entry|result))?" +
    listTail,
);
const manyPosition = new RegExp(
  positionRequest +
    "(first|last) (\\d{1,4}|" +
    Object.keys(countWords).join("|") +
    ")(?: (?:" +
    directoryState +
    " )?(" +
    pattern(directoryNames.keys()) +
    "|ones|records|entries|results))?" +
    listTail,
);

/** The list the previous question asked for, without any position or fields it picked from it. */
function previousList(prior: readonly string[]) {
  if (!prior.length) return null;
  const previous = parseAssistantQuestion(prior.at(-1)!, prior.slice(0, -1));
  if (previous?.kind !== "directory") return null;
  const list: DirectoryQuestion = { ...previous, action: "list" };
  delete list.position;
  delete list.fields;
  delete list.followUp;
  return { list, position: previous.position };
}

function positionalQuestion(text: string, prior: readonly string[]): DirectoryQuestion | null {
  const one = singlePosition.exec(text);
  const many = one ? null : manyPosition.exec(text);
  if (!one && !many) return null;
  const word = (one ?? many)![1]!;
  const amount = many?.[2];
  const state = one ? one[2] : many![3];
  const noun = one ? one[3] : many![4];
  const previous = previousList(prior);
  // "Item" names products, but after another list it means an entry of that list.
  const generic = !noun || genericNouns.has(noun) || (previous !== null && (noun === "item" || noun === "items"));
  const named = generic ? undefined : (names.get(noun!) ?? directoryNames.get(noun!));
  if (!generic && !named) return null;
  const list: DirectoryQuestion | undefined = named
    ? previous?.list.source === named
      ? previous.list
      : { kind: "directory", action: "list", source: named, noun: plural(entities[named].names[0]) }
    : previous?.list;
  if (!list) return null;
  const sameList = list === previous?.list;
  let filter = list.filter;
  if (state) {
    if (!hasField(list.source, "status") || (filter && filter.field !== "status")) return null;
    filter = { field: "status", value: state };
  }
  let position: ListPosition;
  if (amount !== undefined) {
    const count = countWords[amount] ?? Number(amount);
    if (count < 1 || count > listPositionCountLimit) return null;
    position = { start: 1, count, ...(word === "last" ? { fromEnd: true as const } : {}) };
  } else if (word === "next" || word === "previous") {
    // A step from the one record the previous answer picked, in the same list.
    const from = sameList && !state ? previous?.position : undefined;
    if (!from || from.count !== 1) return null;
    const step = (word === "next" ? 1 : -1) * (from.fromEnd ? -1 : 1);
    const start = from.start + step;
    if (start < 1 || start > listPositionLimit) return null;
    position = { start, count: 1, ...(from.fromEnd ? { fromEnd: true as const } : {}) };
  } else if (word === "last") {
    position = { start: 1, count: 1, fromEnd: true };
  } else {
    const ordinal = ordinalWords.indexOf(word);
    const start = ordinal >= 0 ? ordinal + 1 : Number.parseInt(word, 10);
    if (!(start >= 1 && start <= listPositionLimit)) return null;
    position = { start, count: 1 };
  }
  return { ...list, action: "list", ...(filter ? { filter } : {}), position };
}

// ── Rankings ("top 5 products by price", "the cheapest item") ────────────────
// A ranking reads the whole list, orders it by a number field and takes the top
// (or bottom) records. Without a count, a singular noun asks for one record.

const rankDefaultCount = 10;
const rankLead =
  "^(?:(?:can|could|would) you (?:please )?)?(?:please )?" +
  "(?:(?:show|list|give|get|find|display|tell)(?: me)? |what (?:is|are) |what's |which (?:is|are) |which |what )?" +
  "(?:the |our |my )?";
const rankCount = "(\\d{1,3}|" + Object.keys(countWords).join("|") + ")";
const rankNoun = "(" + pattern([...names.keys(), ...directoryNames.keys()]) + ")";
const rankState = "(?:" + directoryState + " )?";
const rankCurrency = "(?: (?:in|priced in) ([a-z]{3}))?$";
const highWords = "highest|top|biggest|largest|greatest|most|maximum";
const lowWords = "lowest|bottom|smallest|least|minimum";
/** "Top 5 products by price", "bottom 3 sales orders by total", "top products by lowest cost". */
const rankedBy = new RegExp(
  rankLead +
    "(?:(top|bottom|highest|lowest) )?(?:" +
    rankCount +
    " )?" +
    rankState +
    rankNoun +
    " (?:by|on|in terms of|ranked by|sorted by|based on) (?:their |the |its )?(?:(highest|lowest) )?(" +
    fieldPattern +
    ")" +
    rankCurrency,
);
/** "Which product has the highest price", "the 5 items with the lowest stock". */
const rankedWith = new RegExp(
  rankLead +
    "(?:" +
    rankCount +
    " )?" +
    rankState +
    rankNoun +
    " (?:with|having|that (?:has|have)|has|have|had) the (" +
    highWords +
    "|" +
    lowWords +
    ") (" +
    fieldPattern +
    ")" +
    rankCurrency,
);
/** "The 5 most expensive products", "cheapest item". */
const rankedPrice = new RegExp(
  rankLead +
    "(?:top )?(?:" +
    rankCount +
    " )?(most expensive|priciest|costliest|highest[- ]priced|cheapest|least expensive|lowest[- ]priced)(?: " +
    rankCount +
    ")? " +
    rankState +
    rankNoun +
    rankCurrency,
);

function rankedQuestion(question: string): DirectoryQuestion | null {
  // "Our most expensive product right now" ranks what is recorded today, as every ranking does.
  const text = question.replace(/(?:,? (?:right now|currently|at the moment|now|today|please))+$/, "");
  let count: string | undefined, state: string | undefined, noun: string, field: RecordField | undefined;
  let lowest: boolean, currency: string | undefined;
  const by = rankedBy.exec(text);
  const withMatch = by ? null : rankedWith.exec(text);
  const priced = by || withMatch ? null : rankedPrice.exec(text);
  if (by) {
    const [, word, amount, byState, byNoun, direction, asked, byCurrency] = by;
    // A list "by price" with no top, bottom or count is not a ranking request.
    if (!word && !amount && !direction) return null;
    [count, state, noun, field, currency] = [amount, byState, byNoun!, fields[asked!], byCurrency];
    lowest = direction ? direction === "lowest" : word === "bottom" || word === "lowest";
  } else if (withMatch) {
    const [, amount, withState, withNoun, direction, asked, withCurrency] = withMatch;
    [count, state, noun, field, currency] = [amount, withState, withNoun!, fields[asked!], withCurrency];
    lowest = new RegExp("^(?:" + lowWords + ")$").test(direction!);
  } else if (priced) {
    const [, before, adjective, after, pricedState, pricedNoun, pricedCurrency] = priced;
    if (before && after) return null;
    [count, state, noun, field, currency] = [before ?? after, pricedState, pricedNoun!, "sale_price", pricedCurrency];
    lowest = /cheapest|least|lowest/.test(adjective!);
  } else return null;
  const singular = names.has(noun) && !directoryNames.has(noun);
  const source = names.get(noun) ?? directoryNames.get(noun);
  if (!source || !field || !canRank(source, field)) return null;
  const amount = count === undefined ? (singular ? 1 : rankDefaultCount) : (countWords[count] ?? Number(count));
  if (amount < 1 || amount > listPositionCountLimit) return null;
  if (state && currency) return null;
  if (state && !hasField(source, "status")) return null;
  if (currency && !hasField(source, "currency")) return null;
  const filter = state
    ? { field: "status" as const, value: state }
    : currency
      ? { field: "currency" as const, value: currency }
      : undefined;
  return {
    kind: "directory",
    action: "list",
    source,
    noun: plural(entities[source].names[0]),
    ...(filter ? { filter } : {}),
    rank: { field, ...(lowest ? { lowest: true as const } : {}) },
    position: { start: 1, count: amount },
  };
}

// ── Grouped totals (F4: "bank payments by account this month", "top 10 bank receipts") ──
// Each part of the question is read and removed in turn (period, grouping, ranking,
// status, what is totalled); what is left may only be filler words, so a question
// with anything else in it (a name, a code, a condition) is never answered as a total.

export const aggregateSources = [
  "bank-payment",
  "bank-receipt",
  "bank-transfer",
  "sales",
  "purchase-bill",
  "purchase-order",
  "fleet-fuel",
] as const;
export type AggregateSource = (typeof aggregateSources)[number];
export const aggregateGroups = [
  "none",
  "bank_account",
  "nominal_account",
  "method",
  "payer",
  "from_account",
  "to_account",
  "account_pair",
  "customer",
  "supplier",
  "vehicle",
  "month",
  "document",
  // Phase S (S4): sales by product (each posted line's share of its document).
  "product",
] as const;
export type AggregateGroup = (typeof aggregateGroups)[number];
/**
 * Which documents are totalled: `default` is each source's settled state (posted bank
 * documents, approved purchase documents, posted sales, every fuel entry).
 */
export const aggregateStates = ["default", "posted", "approved", "pending", "draft", "unposted", "all"] as const;
export type AggregateState = (typeof aggregateStates)[number];
export const aggregateGroupsOf: Readonly<Record<AggregateSource, readonly AggregateGroup[]>> = {
  "bank-payment": ["none", "bank_account", "nominal_account", "method", "month", "document"],
  "bank-receipt": ["none", "bank_account", "nominal_account", "method", "payer", "month", "document"],
  "bank-transfer": ["none", "from_account", "to_account", "account_pair", "month", "document"],
  sales: ["none", "customer", "product", "month", "document"],
  "purchase-bill": ["none", "supplier", "product", "month", "document"],
  "purchase-order": ["none", "supplier", "product", "month", "document"],
  "fleet-fuel": ["none", "vehicle", "month", "document"],
};
export const aggregateStatesOf: Readonly<Record<AggregateSource, readonly AggregateState[]>> = {
  "bank-payment": aggregateStates,
  "bank-receipt": aggregateStates,
  "bank-transfer": aggregateStates,
  sales: ["default", "posted"],
  "purchase-bill": ["default", "approved", "pending", "draft", "all"],
  "purchase-order": ["default", "approved", "pending", "draft", "all"],
  "fleet-fuel": ["default"],
};
export type AggregateQuestion = {
  kind: "aggregate";
  source: AggregateSource;
  /** As asked: a grouping the source does not have is answered with the ones it has. */
  group_by: AggregateGroup;
  /** Without one, every date. */
  period?: ReportPeriod;
  state: AggregateState;
  /** The top (or bottom) groups by base amount; without it every group, largest first (months in order). */
  rank?: { count: number; lowest?: true };
  /** The figure asked for: amounts (always shown), how many, or litres of fuel. */
  measure: "amount" | "count" | "quantity";
};

const otherPayments =
  /\b(?:supplier|vendor|purchase|customer|salary|salaries|payroll|employee|staff|loan|tax) payments?\b/;
const otherReceipts = /\b(?:goods|customer|purchase|stock|grn) receipts?\b/;
const otherTransfers = /\b(?:stock|inventory|warehouse|asset|employee|staff|budget) transfers?\b/;
const otherSales = /\bsales (?:orders?|returns?|quotations?|quotes?|deliver(?:y|ies)|credit notes?|tax(?:es)?)\b/;

/** What is totalled, and the words that named it (removed before the filler check). */
function aggregateSourceOf(text: string): [AggregateSource, RegExp] | null {
  const sources: [AggregateSource, RegExp, RegExp?][] = [
    [
      "fleet-fuel",
      /\b(?:fleet )?fuel(?: entries| entry| costs?| expenses?| spend(?:ing)?| consumption| usage| bills?)?\b/,
    ],
    [
      "bank-transfer",
      /\b(?:(?:bank|inter-?account|internal|account) )?transfers?(?: between (?:our |the )?(?:bank )?accounts)?\b/,
      otherTransfers,
    ],
    [
      "bank-receipt",
      /\b(?:bank )?receipts?\b|\bmoney (?:received|in)\b|\b(?:receive|received|collect|collected)\b/,
      otherReceipts,
    ],
    ["bank-payment", /\b(?:bank )?payments?\b|\bmoney (?:paid|out)\b|\b(?:pay|paid)\b/, otherPayments],
    ["purchase-order", /\bpurchase orders?\b/],
    ["purchase-bill", /\b(?:purchases|purchase bills?|(?:supplier|vendor) bills?|(?<!recurring )bills)\b/],
    ["sales", /\b(?:sales(?: invoices)?|sold)\b/, otherSales],
  ];
  for (const [source, words, other] of sources)
    if (words.test(text)) return other?.test(text) ? null : [source, new RegExp(words.source, "g")];
  return null;
}

const groupWords: readonly [RegExp, AggregateGroup | "account"][] = [
  [
    /\b(?:by |per )?(?:account pairs?|(?:from|source) and (?:to|destination) accounts?|from (?:which )?account to (?:which )?account)\b/,
    "account_pair",
  ],
  [/\b(?:by|per|for each|each) (?:destination|receiving|target|to) (?:bank )?accounts?\b/, "to_account"],
  [/\b(?:by|per|for each|each) (?:source|sending|from) (?:bank )?accounts?\b/, "from_account"],
  [
    /\b(?:by|per|for each|each) (?:nominal|expense|ledger|gl|income|general ledger) (?:accounts?|heads?|codes?)\b|\b(?:nominal|expense|ledger|gl|head)[- ]?wise\b|\bby (?:expense )?(?:heads?|categor(?:y|ies))\b/,
    "nominal_account",
  ],
  [/\b(?:by|per|for each|each) (?:bank )?accounts?\b|\b(?:bank )?account[- ]?wise\b|\baccount by account\b/, "account"],
  [/\b(?:by|per) (?:payment |receipt |transfer )?(?:methods?|modes?)\b|\b(?:method|mode)[- ]?wise\b/, "method"],
  [/\b(?:by|per|for each|each) payers?\b|\bpayer[- ]?wise\b/, "payer"],
  [/\b(?:by|per|for each|each) customers?\b|\bcustomer[- ]?wise\b/, "customer"],
  [/\b(?:by|per|for each|each) (?:suppliers?|vendors?)\b|\b(?:supplier|vendor)[- ]?wise\b/, "supplier"],
  [/\b(?:by|per|for each|each) vehicles?\b|\bvehicle[- ]?wise\b/, "vehicle"],
  [/\b(?:by|per|for each|each) (?:products?|items?)\b|\b(?:product|item)[- ]?wise\b/, "product"],
  [/\b(?:by|per|for each|each) months?\b|\bmonth[- ]?wise\b|\bmonthly\b|\bmonth by month\b/, "month"],
];
/** "Top 5 customers by sales": the ranked noun is the grouping. */
const rankedGroups: Readonly<Record<string, AggregateGroup | "account">> = {
  customers: "customer",
  customer: "customer",
  suppliers: "supplier",
  supplier: "supplier",
  vendors: "supplier",
  vendor: "supplier",
  vehicles: "vehicle",
  vehicle: "vehicle",
  products: "product",
  product: "product",
  payers: "payer",
  payer: "payer",
  accounts: "account",
  account: "account",
  "bank accounts": "account",
  "bank account": "account",
  months: "month",
  month: "month",
};
const rankNumber = "(\\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|twenty)";
const rankWords = "(top|largest|biggest|major|highest|greatest|bottom|smallest|lowest|least)";
const rankPattern = new RegExp(
  "\\b(?:the )?(?:" +
    rankNumber +
    " )?" +
    rankWords +
    "(?: " +
    rankNumber +
    ")?(?: (bank accounts?|accounts?|customers?|suppliers?|vendors?|vehicles?|products?|payers?|months?)(?: by)?)?\\b",
);
const stateWords: readonly [RegExp, AggregateState][] = [
  [/\b(?:including drafts|of any status|any status|in any state|all statuses|every status)\b/, "all"],
  [/\b(?:not yet posted|unposted|not posted)\b/, "unposted"],
  [
    /\b(?:pending(?: approval)?|awaiting approval|waiting for approval|submitted|unapproved|not yet approved)\b/,
    "pending",
  ],
  [/\bdrafts?\b/, "draft"],
  [/\bposted\b/, "posted"],
  [/\bapproved\b/, "approved"],
];
const totalWords =
  /\b(?:totals?|totalled|sum(?:med)?|how much|amount|value|breakdown|broken down|split|grouped|summary|summari[sz]e)\b/;
const countWords2 = /\b(?:how many|count|number of)\b/;
const quantityWords = /\b(?:litres?|liters?|consumption|quantity|volume)\b/;
const fillerWords = new Set(
  (
    "a all also and any are as at be been breakdown broken by can could count did display do does down " +
    "each entries entry figure figures for from get give grouped has have how i in is it its list made " +
    "make many me much my number of on our please report see show so split spent spend sum summary " +
    "summarise summarize tell that the their them there these this those to total totalled totals up " +
    "value values want was we were what which with would you your amount amounts documents nexora company " +
    "far date wise per overall altogether combined grand money"
  ).split(" "),
);

/** "Bank payments by account this month", "top 10 bank receipts", "fuel by vehicle last month". */
export function aggregateQuestion(question: string): AggregateQuestion | null {
  let text = question
    .replace(/[,;:]/g, " ")
    .replace(/'s\b/g, "")
    .replace(/^(?:(?:can|could|would) you |please )+/, "")
    .replace(/\s+/g, " ")
    .trim();
  // A code or a quoted name points at records, not totals.
  if (/"|\b[a-z]{2,5}[-/]\d/.test(text)) return null;
  const found = aggregateSourceOf(text);
  if (!found) return null;
  const [source, sourceWords] = found;
  let period: ReportPeriod | undefined;
  const periodMatch = new RegExp("\\b(" + periodPhrase + ")\\b").exec(text);
  if (periodMatch) {
    const parsed = parsePeriod(periodMatch[1]!);
    if (!parsed) return null;
    period = parsed;
    text = text.replace(periodMatch[0], " ");
  }
  let group: AggregateGroup | "account" | undefined;
  for (const [pattern, value] of groupWords) {
    const match = pattern.exec(text);
    if (match) {
      group = value;
      text = text.replace(match[0], " ");
      break;
    }
  }
  let rank: AggregateQuestion["rank"];
  const ranked = rankPattern.exec(text);
  if (ranked) {
    const [, before, word, after, noun] = ranked;
    if (before && after) return null;
    const count = before ?? after;
    // "The top customer" is one; "the top customers" are ten.
    const single = noun !== undefined && !noun.endsWith("s");
    // "Top customer by sales" with no period keeps its own answer, which also names ties.
    if (single && count === undefined && source === "sales" && !period) return null;
    const amount = count === undefined ? (single ? 1 : 10) : (countWords[count] ?? Number(count));
    if (amount < 1 || amount > listPositionCountLimit) return null;
    rank = { count: amount, ...(/bottom|smallest|lowest|least/.test(word!) ? { lowest: true as const } : {}) };
    if (noun) {
      if (group) return null;
      group = rankedGroups[noun]!;
    }
    text = text.replace(ranked[0], " ");
  }
  let state: AggregateState = "default";
  for (const [pattern, value] of stateWords) {
    const match = pattern.exec(text);
    if (match) {
      state = value;
      text = text.replace(match[0], " ");
      break;
    }
  }
  const measure = quantityWords.test(text) ? "quantity" : countWords2.test(text) ? "count" : "amount";
  const asksTotal = totalWords.test(text) || measure !== "amount";
  // Something must say this is about totals: a grouping, a ranking, a period or a total word.
  if (!group && !rank && !period && !asksTotal) return null;
  // "How many bank payments are pending": a plain count stays a directory question.
  if (measure === "count" && !group && !rank && !period) return null;
  text = text
    .replace(sourceWords, " ")
    .replace(/\b(?:how many|how much|number of|litres?|liters?|consumption|quantity|volume|month[- ]wise)\b/g, " ");
  const leftover = text.split(/[\s-]+/).filter((word) => word && !fillerWords.has(word));
  if (leftover.length) return null;
  const resolved: AggregateGroup =
    group === "account"
      ? source === "bank-transfer"
        ? "from_account"
        : "bank_account"
      : group === "customer" && source === "bank-receipt"
        ? "payer"
        : (group ?? (rank ? "document" : "none"));
  return {
    kind: "aggregate",
    source,
    group_by: resolved,
    ...(period ? { period } : {}),
    state,
    ...(rank ? { rank } : {}),
    measure,
  };
}

/** "Banking summary this month", "consolidated bank report for last quarter", "payments and receipts by account". */
const bankingSummaryPattern = new RegExp(
  "^(?:(?:show|give|get|prepare|run|create|generate)(?: me)? |what(?: is|'s) )?(?:the |our |a )?(?:(?:consolidated|overall|full|complete|monthly) )?" +
    "(?:(?:banking|bank|cash) (?:summary|report|overview|activity(?: report)?|movement(?: report)?|position report)|consolidated (?:banking |bank )?report|" +
    "(?:bank )?(?:payments|receipts) and (?:bank )?(?:payments|receipts)(?: and transfers)? (?:by|per) (?:bank )?account|cash ?flow summary)" +
    "(?: (" +
    periodPhrase +
    "))?$",
);
export function bankingSummaryQuestion(text: string): ReportQuestion | null {
  const match = bankingSummaryPattern.exec(text.replace(/[,;:]/g, " ").replace(/\s+/g, " ").trim());
  if (!match) return null;
  const period = match[1] ? parsePeriod(match[1]) : ({ kind: "relative", unit: "month", offset: 0 } as const);
  return period ? { kind: "report", report: "banking-summary", period } : null;
}

export function parseAssistantQuestion(
  question: string,
  prior: readonly string[] = [],
):
  | RecordQuestion
  | DirectoryQuestion
  | ComparisonQuestion
  | ListQuestion
  | ReportQuestion
  | SearchQuestion
  | AggregateQuestion
  | null {
  const text = normalize(question);
  const report = reportQuestion(text) ?? bankingSummaryQuestion(text);
  if (report) return report;
  if (
    /^(?:how many customers (?:do we (?:currently )?have|are there)|(?:what is|what's) (?:our |the )?(?:current |total )?customer count|count (?:all )?(?:our )?customers)$/.test(
      text,
    )
  )
    return { kind: "customer-count" };
  if (
    /^(?:(?:show|list)(?: me)? (?:all |the )?sales orders (?:created )?this month|(?:which|what) sales orders were created this month)$/.test(
      text,
    )
  )
    return { kind: "orders-created-this-month" };
  const orders = salesOrderPeriodQuestion(text);
  if (orders) return orders;
  if (
    /^(?:(?:which|what) customer has the (?:highest|most) (?:total )?sales|(?:who is|who's) (?:our |the )?top customer by (?:total )?sales)$/.test(
      text,
    )
  )
    return { kind: "top-customer-sales" };
  if (
    /^(?:(?:show|list)(?: me)? (?:all |the )?(?:unpaid|outstanding) (?:(?:customer|sales) )?invoices|(?:which|what) (?:(?:customer|sales) )?invoices (?:are (?:still )?(?:unpaid|outstanding)|have (?:an )?outstanding balance))$/.test(
      text,
    )
  )
    return { kind: "unpaid-invoices" };
  if (
    /^(?:(?:which|what) purchase orders (?:are )?(?:waiting for|pending|awaiting) approval|(?:show|list)(?: me)? (?:the )?purchase orders (?:waiting for|pending|awaiting) approval)$/.test(
      text,
    )
  )
    return { kind: "pending-purchases" };
  if (
    /^(?:(?:which|what) (?:(?:customer|sales) )?invoices are overdue|(?:show|list)(?: me)? (?:the )?overdue (?:(?:customer|sales) )?invoices)$/.test(
      text,
    )
  )
    return { kind: "overdue-invoices" };
  if (
    /^(?:(?:what is|what's|show(?: me)?) (?:our |the )?(?:current )?cash position|(?:show|list)(?: me)? (?:the )?(?:current )?(?:bank(?: and cash)?|cash) (?:account |ledger )?balances)$/.test(
      text,
    )
  )
    return { kind: "bank-balances" };
  if (
    /^(?:which (?:items|products) are below (?:their |the )?(?:reorder|low stock) level|(?:show|list)(?: me)? (?:low stock (?:items|products)|(?:items|products) below (?:their |the )?(?:reorder|low stock) level))$/.test(
      text,
    )
  )
    return { kind: "low-stock" };

  const requested = continuationField(text);
  if (!requested) {
    const structured =
      aggregateQuestion(text) ??
      rankedQuestion(text) ??
      positionalQuestion(text, prior) ??
      directoryQuestion(text) ??
      comparisonQuestion(text) ??
      explicitRecord(text) ??
      paraphrase(text);
    if (structured) return structured;
    const identifier = exactSearch.exec(text)?.[1]?.trim();
    if (identifier) return { kind: "search", identifier };
    // The wider phrasing matches keywords, so it only accepts one short request:
    // anything chained onto it (a second sentence, "and tell me…", "also…") is refused.
    return isSingleRequest(text) ? (employeesByUnit(text) ?? recordByWiderPhrasing(text) ?? topicIntent(text)) : null;
  }
  const continuations = [requested];
  for (let index = prior.length - 1; index >= 0; index--) {
    const previous = normalize(prior[index]!);
    const target = explicitRecord(previous) ?? paraphrase(previous);
    if (target) {
      const source = entities[target.source].names[0];
      const identifier = '"' + target.identifier + '"';
      if (!continuations.every((field) => recordQuestion(source, identifier, field))) return null;
      const followUp = recordQuestion(source, identifier, requested);
      return followUp && { ...followUp, followUp: true };
    }
    // "Show me the first product", then "and its stock?": the same one record of the list.
    const picked = rankedQuestion(previous) ?? positionalQuestion(previous, prior.slice(0, index));
    if (picked) {
      const asked = requestedFields(picked.source, requested);
      if (picked.position?.count !== 1 || !asked || !continuations.every((f) => requestedFields(picked.source, f)))
        return null;
      return { ...picked, fields: asked, followUp: true };
    }
    const previousField = continuationField(previous);
    if (!previousField) break;
    continuations.push(previousField);
  }
  return null;
}
