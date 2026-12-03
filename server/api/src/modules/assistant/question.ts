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
  | "balance";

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
  product: { names: ["product", "item"], prefixes: ["prd"], fields: ["name", "status", "on_hand", "low_stock"] },
  warehouse: { names: ["warehouse"], prefixes: ["wh"], fields: ["name", "status", "location"] },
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
  // Drafts are cited only by actions (an employee draft has no record page until approved).
} as const satisfies Record<Exclude<AssistantEvidence["source"], "employee-draft">, Entity>;

export type RecordSource = keyof typeof entities;
/** Each record source with its names (the first is its display name), code prefixes and readable fields. */
export const assistantEntities: Readonly<Record<RecordSource, Entity>> = entities;
export type RecordQuestion = {
  kind: "record";
  source: RecordSource;
  identifier: string;
  field: RecordField;
  additionalFields?: readonly RecordField[];
  followUp?: true;
};
export type DirectoryQuestion = {
  kind: "directory";
  action: "list" | "count";
  source: RecordSource;
  noun: string;
  createdByActor?: true;
  filter?: { field: RecordField; value: string } | { field: "date" | "created_date"; from: string; through: string };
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
  | { kind: "report"; report: "sales-orders"; basis: "created" | "dated"; period: ReportPeriod };
export type ListQuestion = {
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
  "^(?:(?:and )?(?:(?:what (?:is|are)|what's|what about) )?(?:its (" +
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

function normalize(question: string) {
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
  const requestedNames = asked.split(/, ?(?:and )?| and /).map((name) => name.replace(/^the /, ""));
  const requested: RecordField[] = [];
  for (const name of requestedNames) {
    const field = fields[name];
    const validDateSources = explicitDateSources[name];
    if (!field || !hasField(source, field) || (validDateSources && !validDateSources.includes(source))) return null;
    if (!requested.includes(field)) requested.push(field);
  }
  const [field, ...additionalFields] = requested;
  return {
    kind: "record",
    source,
    identifier,
    field: field!,
    ...(additionalFields.length ? { additionalFields } : {}),
  };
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

/** The field a follow-up asks about, when the question itself names no record. */
function continuationField(text: string) {
  const match = followUp.exec(text);
  const explicit = match?.[1] ?? match?.[2] ?? match?.[3];
  if (explicit) return explicit;
  const bare = bareFollowUp.exec(text)?.[1];
  if (bare) return bare;
  const timing = timingFollowUp.exec(text)?.[1] as "due" | "created" | "updated" | undefined;
  if (timing) return { due: "due date", created: "created date", updated: "updated date" }[timing];
  return totalFollowUp.test(text) ? "total" : undefined;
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
  "(active|inactive|draft|submitted|approved|posted|cancelled|archived|completed|pending approval)";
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

const periodSuffix = new RegExp(
  " ((?:(?:for|in|during|over|of|from) (?:the )?)?(?:(?:this|the current|current|last|the last|previous|the previous) (?:fiscal |financial |calendar )?(?:year|month|quarter)(?: to date)?|so far this (?:year|month)|(?:fiscal |financial )?(?:year|month|quarter) to date|ytd|mtd|qtd|fytd|between \\d{4}-\\d{2}-\\d{2} and \\d{4}-\\d{2}-\\d{2}|\\d{4}-\\d{2}-\\d{2} (?:to|through|until) \\d{4}-\\d{2}-\\d{2}|(?:" +
    monthNames.join("|") +
    ") \\d{4}|(?:fy|fiscal year|financial year) ?\\d{4}(?:[-/](?:\\d{2}|\\d{4}))?|\\d{4}))$",
);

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
    /^(?:budgets? (?:have )?(?:exceeded|overrun|overspent) (?:their )?(?:approved |allocated )?(?:amounts?|allocations?)|over[- ]budget (?:plans|budgets)|overspent budgets?|budget (?:overspend|overruns?))$/.test(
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
    !cutoff &&
    /^(?:(?:current )?(?:ledger )?balances? (?:of|for|in) (?:each|all|all our|our|the) bank accounts?|each bank account'?s (?:current )?(?:ledger )?balance)$/.test(
      topic,
    )
  )
    return { kind: "account-balances" };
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
  const own = owner === "my" || ownSuffix;
  if (own && source !== "bank-receipt") return null;
  if (ownSuffix) suffix = undefined;
  const request = {
    kind: "directory",
    action,
    source,
    noun: source === "bank-receipt" ? "bank receipts" : noun!,
    ...(own ? { createdByActor: true as const } : {}),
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

export function parseAssistantQuestion(
  question: string,
  prior: readonly string[] = [],
): RecordQuestion | DirectoryQuestion | ComparisonQuestion | ListQuestion | ReportQuestion | SearchQuestion | null {
  const text = normalize(question);
  const report = reportQuestion(text);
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
    const structured = directoryQuestion(text) ?? comparisonQuestion(text) ?? explicitRecord(text) ?? paraphrase(text);
    if (structured) return structured;
    const identifier = exactSearch.exec(text)?.[1]?.trim();
    if (identifier) return { kind: "search", identifier };
    // The wider phrasing matches keywords, so it only accepts one short request:
    // anything chained onto it (a second sentence, "and tell me…", "also…") is refused.
    return isSingleRequest(text) ? (employeesByUnit(text) ?? recordByWiderPhrasing(text) ?? topicIntent(text)) : null;
  }
  const continuations = [requested];
  for (const prompt of prior.slice().reverse()) {
    const previous = normalize(prompt);
    const target = explicitRecord(previous) ?? paraphrase(previous);
    if (target) {
      const source = entities[target.source].names[0];
      const identifier = '"' + target.identifier + '"';
      if (!continuations.every((field) => recordQuestion(source, identifier, field))) return null;
      const followUp = recordQuestion(source, identifier, requested);
      return followUp && { ...followUp, followUp: true };
    }
    const previousField = continuationField(previous);
    if (!previousField) break;
    continuations.push(previousField);
  }
  return null;
}
