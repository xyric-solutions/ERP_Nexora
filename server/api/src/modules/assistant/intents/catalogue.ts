import { z } from "zod";
import {
  aggregateGroups,
  aggregateGroupsOf,
  aggregateSources,
  aggregateStates,
  aggregateStatesOf,
  assistantEntities,
  canRank,
  hasField,
  listPositionCountLimit,
  listPositionLimit,
  normalizeIdentifier,
  parsePeriod,
  rankFields,
  type AggregateQuestion,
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
  "sale_price",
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
  "banking-summary",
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
  "aggregate",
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

/** The model sometimes fills a field that does not apply with "": that is the same as leaving it out. */
const withoutBlanks = (value: unknown) =>
  value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).filter(([, field]) => field !== ""))
    : value;

/** The model's reply. Unknown or misspelled values fail here and the question is "not understood". */
export const understandingSchema = z.preprocess(
  withoutBlanks,
  z.object({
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
    /** A place in a directory list: 1 is the first record (with from_end, the last). */
    position: z.number().int().min(1).max(listPositionLimit).optional(),
    position_count: z.number().int().min(1).max(listPositionCountLimit).optional(),
    from_end: z.boolean().optional(),
    /** A number field the list is ranked by ("top 5 products by price"), highest first unless rank_order is lowest. */
    rank_field: z.enum(recordFields).optional(),
    rank_order: z.enum(["highest", "lowest"]).optional(),
    /** How many records of the ranking: 1 for "which product…", 10 for several without a number. */
    rank_count: z.number().int().min(1).max(listPositionCountLimit).optional(),
    /** Grouped totals: what is totalled, how it is grouped and which documents count. */
    aggregate_source: z.enum(aggregateSources).optional(),
    group_by: z.enum(aggregateGroups).optional(),
    aggregate_state: z.enum(aggregateStates).optional(),
    report: z.enum(reportKinds).optional(),
    measure: z.enum(reportMeasures).optional(),
    period: text(60).optional(),
    as_of: isoDate.optional(),
    topic: z.enum(listTopics).optional(),
    help_query: text(300).optional(),
    advice_topic: z.enum(adviceTopics).optional(),
    action_type: text(80).optional(),
  }),
);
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
    position: { type: "integer", minimum: 1, maximum: listPositionLimit },
    position_count: { type: "integer", minimum: 1, maximum: listPositionCountLimit },
    from_end: { type: "boolean" },
    rank_field: enumOf(recordFields),
    rank_order: enumOf(["highest", "lowest"]),
    rank_count: { type: "integer", minimum: 1, maximum: listPositionCountLimit },
    aggregate_source: enumOf(aggregateSources),
    group_by: enumOf(aggregateGroups),
    aggregate_state: enumOf(aggregateStates),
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
  | RecordQuestion
  | DirectoryQuestion
  | ComparisonQuestion
  | ListQuestion
  | ReportQuestion
  | SearchQuestion
  | AggregateQuestion;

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
      const { position, position_count, from_end, rank_field } = understanding;
      const ranked = rank_field !== undefined;
      // A ranking without a count shows the top ten.
      const positioned = ranked || position !== undefined || position_count !== undefined || from_end === true;
      // Only a list is read by position or ranked; a count is of the whole list.
      if (positioned && understanding.intent === "directory-count") return null;
      if (ranked && !canRank(source, rank_field)) return null;
      const request: DirectoryQuestion = {
        kind: "directory",
        action: understanding.intent === "directory-count" ? "count" : "list",
        source,
        noun: plural(displayName(source)),
        ...(positioned
          ? {
              position: {
                start: position ?? 1,
                count: position_count ?? (ranked && position === undefined ? (understanding.rank_count ?? 10) : 1),
                ...(from_end ? { fromEnd: true as const } : {}),
              },
            }
          : {}),
        ...(ranked
          ? { rank: { field: rank_field, ...(understanding.rank_order === "lowest" ? { lowest: true as const } : {}) } }
          : {}),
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
      if (report === "profit-loss" || report === "sales-total" || report === "banking-summary") {
        const period = understanding.period
          ? parsePeriod(understanding.period.toLowerCase())
          : parsePeriod("this fiscal year");
        if (!period) return null;
        if (report === "banking-summary")
          return {
            kind: "report",
            report,
            period: understanding.period ? period : { kind: "relative", unit: "month", offset: 0 },
          };
        return report === "sales-total"
          ? { kind: "report", report, period }
          : { kind: "report", report, measure: understanding.measure ?? "statement", period };
      }
      return { kind: "report", report, ...(understanding.as_of ? { asOf: understanding.as_of } : {}) };
    }
    case "aggregate": {
      const source = understanding.aggregate_source;
      if (!source) return null;
      const group = understanding.group_by ?? (understanding.rank_count ? "document" : "none");
      const state = understanding.aggregate_state ?? "default";
      if (!aggregateGroupsOf[source].includes(group) || !aggregateStatesOf[source].includes(state)) return null;
      const period = understanding.period ? parsePeriod(understanding.period.toLowerCase()) : undefined;
      if (period === null) return null;
      return {
        kind: "aggregate",
        source,
        group_by: group,
        ...(period ? { period } : {}),
        state,
        ...(understanding.rank_count
          ? {
              rank: {
                count: understanding.rank_count,
                ...(understanding.rank_order === "lowest" ? { lowest: true as const } : {}),
              },
            }
          : {}),
        measure: "amount",
      };
    }
    case "topic":
      return understanding.topic
        ? {
            kind: understanding.topic,
            ...(understanding.as_of &&
            (understanding.topic === "bank-balances" || understanding.topic === "account-balances")
              ? { asOf: understanding.as_of }
              : {}),
          }
        : null;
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
        `- ${source} (${assistantEntities[source].names.join(", ")}): fields ${assistantEntities[source].fields.join(", ")}` +
        (rankFields[source] ? `; ranked by ${rankFields[source]!.join(", ")}` : ""),
    )
    .join("\n");
  return `Record sources and the fields each one has:\n${sources}
Reports: ${reportKinds.join(", ")} (profit-loss takes measure: ${reportMeasures.join(", ")}; banking-summary is receipts, payments, transfers and net movement per bank account for a period).
Grouped totals (aggregate): ${aggregateSources.map((source) => `${source} by ${aggregateGroupsOf[source].join("/")}`).join("; ")}. aggregate_state: ${aggregateStates.join(", ")} (default is posted bank documents, approved purchase documents, posted sales, every fuel entry).
Topics: ${listTopics.join(", ")}.
Advice topics: ${adviceTopics.join(", ")}.`;
}
