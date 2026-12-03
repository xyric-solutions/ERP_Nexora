import { z } from "zod";
import {
  assistantEntities,
  hasField,
  normalizeIdentifier,
  parsePeriod,
  type ComparisonQuestion,
  type DirectoryQuestion,
  type ListQuestion,
  type RecordField,
  type RecordQuestion,
  type RecordSource,
  type ReportQuestion,
  type SearchQuestion,
} from "../question.js";

/**
 * Everything Gemini may select. Its reply is validated here and turned into the
 * same intents the rule-based parser produces, so execution, permissions and
 * evidence are unchanged. Identifiers are only lookup keys: records are found by
 * the server's own exact lookups, never taken from the model.
 */
export const recordFields = [
  "record",
  "name",
  "status",
  "total",
  "customer",
  "supplier",
  "date",
  "created_date",
  "updated_date",
  "due_date",
  "on_hand",
  "low_stock",
  "email",
  "phone",
  "currency",
  "risk",
  "bank_account",
  "payer",
  "department",
  "designation",
  "branch",
  "location",
  "project",
  "product",
  "quantity",
  "registration",
  "assigned_vehicle_registration",
  "odometer",
  "driver",
  "cost",
  "rate",
  "type",
  "description",
  "reference",
  "source_document",
  "balance",
] as const satisfies readonly RecordField[];
// Every RecordField is listed (a missing one fails to compile).
const allFieldsListed: Exclude<RecordField, (typeof recordFields)[number]> extends never ? true : never = true;
void allFieldsListed;

export const recordSources = Object.keys(assistantEntities) as [RecordSource, ...RecordSource[]];
export const reportKinds = [
  "financial-position",
  "budget-spend",
  "fixed-asset-value",
  "inventory-value",
  "profit-loss",
  "sales-total",
] as const;
export const reportMeasures = ["revenue", "expenses", "profit", "statement"] as const;
export const listTopics = [
  "pending-purchases",
  "overdue-invoices",
  "bank-balances",
  "account-balances",
  "registered-employees",
  "low-stock",
  "customer-count",
  "orders-created-this-month",
  "top-customer-sales",
  "unpaid-invoices",
] as const satisfies readonly ListQuestion["kind"][];
export const adviceTopics = ["cash-flow", "receivables", "payables", "inventory", "expenses", "sales"] as const;
export const intentNames = [
  "record",
  "directory-list",
  "directory-count",
  "search",
  "comparison",
  "report",
  "topic",
  "help",
  "advice",
  "action",
  "greeting",
  "off-topic",
  "unclear",
] as const;
export const scopes = ["data", "help", "advice", "action", "greeting", "off_topic", "unclear"] as const;

const text = (max: number) => z.string().trim().min(1).max(max);
const isoDate = z.iso.date();

/** The model's reply. Unknown or misspelled values fail here and the question is "not understood". */
export const understandingSchema = z.object({
  language: z.enum(["en", "other"]),
  scope: z.enum(scopes),
  intent: z.enum(intentNames),
  source: z.enum(recordSources).optional(),
  identifier: text(200).optional(),
  second_identifier: text(200).optional(),
  field: z.enum(recordFields).optional(),
  filter_field: z.enum(recordFields).optional(),
  filter_value: text(200).optional(),
  date_from: isoDate.optional(),
  date_to: isoDate.optional(),
  report: z.enum(reportKinds).optional(),
  measure: z.enum(reportMeasures).optional(),
  period: text(60).optional(),
  as_of: isoDate.optional(),
  topic: z.enum(listTopics).optional(),
  help_query: text(300).optional(),
  advice_topic: z.enum(adviceTopics).optional(),
  action_type: text(80).optional(),
});
export type Understanding = z.infer<typeof understandingSchema>;

const enumOf = (values: readonly string[]) => ({ type: "string", enum: [...values] });
const string = { type: "string" };
/** The same shape as JSON Schema, for Gemini's structured output. */
export const understandingJsonSchema = {
  type: "object",
  properties: {
    language: enumOf(["en", "other"]),
    scope: enumOf(scopes),
    intent: enumOf(intentNames),
    source: enumOf(recordSources),
    identifier: string,
    second_identifier: string,
    field: enumOf(recordFields),
    filter_field: enumOf(recordFields),
    filter_value: string,
    date_from: { type: "string", format: "date" },
    date_to: { type: "string", format: "date" },
    report: enumOf(reportKinds),
    measure: enumOf(reportMeasures),
    period: string,
    as_of: { type: "string", format: "date" },
    topic: enumOf(listTopics),
    help_query: string,
    advice_topic: enumOf(adviceTopics),
    action_type: string,
  },
  required: ["language", "scope", "intent"],
} as const;

export type DataIntent =
  RecordQuestion | DirectoryQuestion | ComparisonQuestion | ListQuestion | ReportQuestion | SearchQuestion;

const identifier = (value: string) => normalizeIdentifier(value.replace(/^["'“”]+|["'“”]+$/g, ""));
/** Whether a value looks like a code of the source ("CUS-001" for customers). */
function isCodeOf(source: RecordSource, value: string) {
  const prefix = /^([a-z]+)[-/]?\d/.exec(identifier(value))?.[1];
  return Boolean(prefix && assistantEntities[source].prefixes.includes(prefix));
}
const displayName = (source: RecordSource) => assistantEntities[source].names[0]!;
const plural = (name: string) =>
  name.endsWith("s") ? name : name.endsWith("y") ? name.slice(0, -1) + "ies" : name + "s";

/** The data intent the model chose, checked against what each source supports; null when it does not fit. */
export function dataIntent(understanding: Understanding): DataIntent | null {
  const { source, field } = understanding;
  switch (understanding.intent) {
    case "record": {
      if (!source || !understanding.identifier) return null;
      const requested = field ?? "record";
      // A name read as a customer may be a supplier (and the other way round): unless it
      // is a code of that source, look it up across the sources that have the field.
      if ((source === "customer" || source === "supplier") && !isCodeOf(source, understanding.identifier))
        return dataIntent({ ...understanding, intent: "search", field: requested });
      if (requested !== "record" && !hasField(source, requested)) return null;
      return { kind: "record", source, identifier: identifier(understanding.identifier), field: requested };
    }
    case "comparison": {
      if (!source || !understanding.identifier || !understanding.second_identifier || !field || field === "record")
        return null;
      if (!hasField(source, field)) return null;
      const [first, second] = [identifier(understanding.identifier), identifier(understanding.second_identifier)];
      if (first === second) return null;
      return {
        kind: "comparison",
        records: [
          { kind: "record", source, identifier: first, field },
          { kind: "record", source, identifier: second, field },
        ],
      };
    }
    case "search":
      return understanding.identifier
        ? {
            kind: "search",
            identifier: identifier(understanding.identifier),
            ...(field && field !== "record"
              ? { field, sources: recordSources.filter((candidate) => hasField(candidate, field)) }
              : {}),
          }
        : null;
    case "directory-list":
    case "directory-count": {
      if (!source) return null;
      const request: DirectoryQuestion = {
        kind: "directory",
        action: understanding.intent === "directory-count" ? "count" : "list",
        source,
        noun: plural(displayName(source)),
      };
      const filterField = understanding.filter_field;
      if (!filterField) return understanding.date_from ? withDates(request, "date", understanding) : request;
      if (filterField === "date" || filterField === "created_date")
        return withDates(request, filterField, understanding);
      if (filterField === "record" || !hasField(source, filterField) || !understanding.filter_value) return null;
      return { ...request, filter: { field: filterField, value: identifier(understanding.filter_value) } };
    }
    case "report": {
      const report = understanding.report;
      if (!report) return null;
      if (report === "profit-loss" || report === "sales-total") {
        const period = understanding.period
          ? parsePeriod(understanding.period.toLowerCase())
          : parsePeriod("this fiscal year");
        if (!period) return null;
        return report === "sales-total"
          ? { kind: "report", report, period }
          : { kind: "report", report, measure: understanding.measure ?? "statement", period };
      }
      return { kind: "report", report, ...(understanding.as_of ? { asOf: understanding.as_of } : {}) };
    }
    case "topic":
      return understanding.topic ? { kind: understanding.topic } : null;
    default:
      return null;
  }
}

function withDates(
  request: DirectoryQuestion,
  field: "date" | "created_date",
  understanding: Understanding,
): DirectoryQuestion | null {
  const from = understanding.date_from;
  const through = understanding.date_to ?? from;
  if (!from || !through || from > through || !hasField(request.source, field)) return null;
  return { ...request, filter: { field, from, through } };
}

/** The catalogue as the model sees it: sources with their names and readable fields. */
export function catalogueDescription() {
  const sources = recordSources
    .map(
      (source) =>
        `- ${source} (${assistantEntities[source].names.join(", ")}): fields ${assistantEntities[source].fields.join(", ")}`,
    )
    .join("\n");
  return `Record sources and the fields each one has:\n${sources}
Reports: ${reportKinds.join(", ")} (profit-loss takes measure: ${reportMeasures.join(", ")}).
Topics: ${listTopics.join(", ")}.
Advice topics: ${adviceTopics.join(", ")}.`;
}
