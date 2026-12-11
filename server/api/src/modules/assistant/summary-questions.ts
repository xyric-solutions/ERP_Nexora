import {
  assistantEvidenceLimit,
  journalDirectoryQuerySchema,
  type AssistantAnswer,
  type AssistantEvidence,
} from "@nexora/contracts";
import type { BankingActorContext } from "../banking/source-repository.js";
import { formatAmount } from "./aggregates.js";
import { readableDate } from "./actions/fields.js";
import { grouped } from "./live-figures.js";
import { capabilitiesMessage, isGreeting } from "./guards.js";
import { companyToday, quantity, type AssistantSources } from "./records.js";

/**
 * Fixes from the chatbot test report of 2026-12-10. Everything here is rule-based (fast, and never
 * sent to Gemini) and every figure is computed by a module's read-only hook on the server:
 *   - greetings and "what can you do?" (issue 11);
 *   - out of stock (nothing on hand) kept apart from below the low-stock level (issue 4), each with
 *     how many products match in all (issue 3);
 *   - supplier bills due for payment from Finance's payables, never purchase orders (issue 5);
 *   - customers ranked by what they owe (issue 6), and suppliers by what the company owes them;
 *   - creating a user, which the chat can't do, with the reason and the right page (issue 8);
 *   - "how many … and what total …" for a module: its count and total in one summary line (issues 1, 7).
 */

type Answered = Extract<AssistantAnswer, { status: "answered" }>;
/** Answers another question through the whole pipeline (used to compose a module's count and total). */
export type AskAgain = (question: string) => Promise<AssistantAnswer>;

const answered = (summary: string, extra: Partial<Answered> = {}): AssistantAnswer => ({
  status: "answered",
  summary,
  evidence: [],
  has_more: false,
  ...extra,
});
const plural = (count: number, one: string, many = `${one}s`) => `${grouped(count)} ${count === 1 ? one : many}`;
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const words = (value: string) => value.replaceAll("_", " ");
const normal = (question: string) =>
  question
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[.!?]+$/, "");
const list = (items: string[]) =>
  items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
/** Asks how to do something, or asks for something to be done: not a question about the data. */
const howTo =
  /\b(?:how (?:do|can|should|would) (?:i|we|you)|how to|where (?:do|can|is|are|should) (?:i|we)|steps? to)\b/i;
const request =
  /^(?:please |kindly |can you |could you |would you )?(?:add|create|make|new|record|register|enter|post|start|raise|open|update|change|edit|delete|remove|set|approve|submit|cancel|reject|pay)\b/i;
/** A document or master code such as "SUP-001" or "INV-2026-0001": that one record is asked about. */
const namedRecord = /\b[A-Z]{2,6}-\d{2,}/;

// ——— Stock: out of stock vs below the low-stock level (issues 3 and 4) ———

const outOfStock =
  /\b(?:out[- ]of[- ]stock|stock[- ]?outs?|(?:zero|no|nil|0) (?:stock|quantity|qty|units)(?: on hand| left| available)?|nothing (?:left )?(?:in stock|on hand)|(?:none|nothing) (?:left|on hand|available)|(?:have|has|with) (?:no|zero|0) (?:stock|quantity|on hand))\b/i;
const belowLevel =
  /\b(?:below|under|beneath|less than|lower than|at or below) (?:their |the |its )?(?:re-?order|low[- ]stock|minimum|min|safety)(?:[- ](?:stock|level|levels|point|points|quantity))*|(?:need|needs|needing|due) (?:to be )?(?:re-?order(?:ed|ing)?|re-?stock(?:ed|ing)?|replenish(?:ed|ment|ing)?)|low[- ](?:on[- ])?stock|re-?order (?:list|alerts?|report)|running low\b/i;
const stockSubject = /\b(?:items?|products?|goods|stock|skus?|materials?|inventory|what)\b/i;

async function stockList(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  out: boolean,
): Promise<AssistantAnswer | undefined> {
  const read = sources.inventory?.belowLowStockLevel;
  if (!read) return undefined;
  const rows = await read.call(sources.inventory, context, company, { outOfStock: out });
  const total = rows[0]?.total_count ?? rows.length;
  if (!total)
    return answered(
      out
        ? "No active stock-tracked product is out of stock: every one has some stock on hand."
        : "No active stock-tracked product is below its low-stock (reorder) level.",
    );
  const shown = rows.slice(0, assistantEvidenceLimit);
  const rest =
    total > shown.length
      ? ` Showing the first ${shown.length}, by product code; open Inventory › Products (or the stock reports) to see all ${grouped(total)}.`
      : "";
  const summary = out
    ? `${plural(total, "product is", "products are")} out of stock (active, stock-tracked goods with nothing on hand).${rest} Products that still have some stock but are below their reorder level are listed separately: ask "which items are below their reorder level?".`
    : `${plural(total, "product is", "products are")} below their low-stock (reorder) level. This includes products that still have some stock; ask "which items are out of stock?" for those with nothing on hand.${rest}`;
  return answered(summary, {
    evidence: shown.map((row) => ({
      source: "product",
      record_id: row.id,
      label: row.code,
      detail: `${row.name} · On hand: ${quantity(grouped(row.on_hand), row.unit)} · Low stock level: ${quantity(row.level ?? "—", row.unit)}`,
    })),
    has_more: total > shown.length,
  });
}

// ——— Supplier bills due for payment (issues 3 and 5) ———

const billWords = String.raw`(?:supplier|vendor|purchase|creditor)s?(?:'|’)?s? (?:bills?|invoices?)|bills?(?: from suppliers?)?|payables?`;
const billQuestion = new RegExp(
  String.raw`^(?!.*\b(?:customer|client|sales)\b).*\b(?:${billWords})\b.*\b(?:due|overdue|past due|late|unpaid|outstanding|open|owing|pending payment|to (?:be )?pa(?:y|id)|pay(?:ment)?)\b|^(?:what|which) (?:bills|invoices) (?:do|should|must) we pay\b`,
  "i",
);
const overdueWord = /\b(?:overdue|past due|late)\b/i;
const dueWord = /\b(?:due|to (?:be )?pa(?:y|id)|payment|pay)\b/i;

async function supplierBills(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  question: string,
): Promise<AssistantAnswer | undefined> {
  const open = sources.subledger?.assistantOpenItems;
  if (!open) return undefined;
  const today = await companyToday(sources, context, company);
  const date = readableDate(today);
  const mode = overdueWord.test(question) ? "overdue" : dueWord.test(question) ? "due" : "open";
  const all = await open.call(sources.subledger, context, company, "payable", today, { limit: assistantEvidenceLimit });
  const chosen =
    mode === "open"
      ? all
      : await open.call(sources.subledger, context, company, "payable", today, {
          ...(mode === "overdue" ? { overdue: true } : { dueBy: today }),
          limit: assistantEvidenceLimit,
        });
  const count = chosen.totals.reduce((sum, row) => sum + row.items, 0);
  const amounts = chosen.totals.map((row) => formatAmount(row.outstanding, row.currency));
  const allCount = all.totals.reduce((sum, row) => sum + row.items, 0);
  const what =
    mode === "overdue"
      ? "overdue (past their due date)"
      : mode === "due"
        ? `due for payment (due on or before ${date})`
        : "unpaid";
  if (!count)
    return answered(
      `No supplier bill is ${what} as of ${date}.${allCount && mode !== "open" ? ` There ${allCount === 1 ? "is 1 open supplier bill" : `are ${grouped(allCount)} open supplier bills`}, none of them ${mode === "overdue" ? "overdue" : "due yet"}.` : ""}`,
    );
  const later = allCount - count;
  const laterTotals = all.totals
    .map((row) => {
      const taken = chosen.totals.find((part) => part.currency === row.currency);
      const difference = (Number(row.outstanding) - Number(taken?.outstanding ?? 0)).toFixed(2);
      return Number(difference) > 0 ? formatAmount(difference, row.currency) : undefined;
    })
    .filter((value): value is string => Boolean(value));
  const summary = [
    `${plural(count, "supplier bill is", "supplier bills are")} ${what}, ${mode === "overdue" ? "with " : ""}${list(amounts)}${mode === "overdue" ? " overdue" : " to pay"} in all.`,
    count > chosen.rows.length
      ? `The ${chosen.rows.length} with the earliest due dates are below; the full list is in Purchases › Supplier bills (or Finance › Payables ageing).`
      : "Earliest due date first.",
    mode === "due" && later > 0 && laterTotals.length
      ? `Another ${plural(later, "open bill")} (${list(laterTotals)}) ${later === 1 ? "falls" : "fall"} due later.`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
  return answered(summary, {
    evidence: chosen.rows.map((row): AssistantEvidence => ({
      source: "supplier-bill",
      record_id: row.document_id ?? row.id,
      label: row.code,
      detail: `${row.party_name} · Due ${row.due_date ? readableDate(row.due_date) : "—"} · ${mode === "overdue" ? "Overdue" : "Outstanding"}: ${formatAmount(row.outstanding, row.currency)}`,
    })),
    has_more: count > chosen.rows.length,
    table: {
      caption: `Supplier bills ${mode === "open" ? "unpaid" : mode} as of ${date}`,
      columns: ["Bill", "Supplier", "Due date", mode === "overdue" ? "Overdue" : "Outstanding"],
      rows: chosen.rows.map((row) => [
        row.code,
        `${row.party_name} (${row.party_code})`,
        row.due_date ? readableDate(row.due_date) : "—",
        formatAmount(row.outstanding, row.currency),
      ]),
    },
  });
}

// ——— Who owes the most, and whom the company owes the most (issue 6) ———

const customerRanking =
  /^(?!.*\bhow many\b).*(?:\b(?:which|what|who|top|largest|biggest|highest|most|maximum|list|show|rank)\b.*\b(?:customers?|clients?|debtors?)\b.*\b(?:owe|owes|owing|outstanding|receivables?|balances?|dues?|unpaid|debts?)\b|\b(?:top|largest|biggest|highest)\b.*\b(?:receivables?|debtors?)\b.*\b(?:by|per) (?:customer|client)\b|^who owes (?:us|the company)(?: the)? (?:most|more|money)\b|\b(?:customers?|clients?) (?:who|that) owe(?: us)?(?: the)? most\b)/i;
const supplierRanking =
  /^(?!.*\bhow many\b).*(?:\b(?:which|what|who|top|largest|biggest|highest|most|maximum|list|show|rank)\b.*\b(?:suppliers?|vendors?|creditors?)\b.*\b(?:owe|owed|owing|outstanding|payables?|balances?|dues?|unpaid)\b|^(?:who|which suppliers?) do we owe(?: the)? (?:most|money)\b)/i;

async function ranking(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  side: "receivable" | "payable",
): Promise<AssistantAnswer | undefined> {
  const balances = sources.subledger?.assistantPartyBalances;
  if (!balances) return undefined;
  const today = await companyToday(sources, context, company);
  const result = await balances.call(sources.subledger, context, company, side, today, 10);
  const owed = result.rows.filter((row) => Number(row.outstanding) > 0);
  const who = side === "receivable" ? "customer" : "supplier";
  if (!owed.length)
    return answered(
      side === "receivable"
        ? `No customer has an outstanding balance as of ${readableDate(today)}.`
        : `The company owes no supplier anything as of ${readableDate(today)}.`,
    );
  const value = (row: (typeof owed)[number]) =>
    formatAmount(row.outstanding, row.currency) +
    (row.currency !== result.baseCurrency ? ` (${formatAmount(row.carrying, result.baseCurrency)})` : "");
  const top = owed.slice(0, 5).map((row, index) => `${index + 1}. ${row.party_name} (${row.party_code}) ${value(row)}`);
  const foreign = owed.some((row) => row.currency !== result.baseCurrency);
  const summary = [
    side === "receivable"
      ? `Customers with the highest outstanding receivables as of ${readableDate(today)}: ${top.join("; ")}.`
      : `Suppliers the company owes the most as of ${readableDate(today)}: ${top.join("; ")}.`,
    `${plural(result.parties, `${who} balance`)} ${result.parties === 1 ? "is" : "are"} open in all, ranked by value in ${result.baseCurrency}${foreign ? " (balances in another currency are shown with their carrying value)" : ""}; each is the ${who}'s open invoices less unapplied credits.`,
    side === "receivable"
      ? 'For one customer\'s detail, ask "ageing of customer CUS-001".'
      : 'For one supplier\'s detail, ask "ageing of supplier SUP-001".',
  ].join(" ");
  return answered(summary, {
    // Customers are cited by their Finance directory record; supplier records have their own ids, so a table only.
    evidence:
      side === "receivable"
        ? owed.map((row) => ({
            source: "customer" as const,
            record_id: row.party_id,
            label: row.party_code,
            detail: `${row.party_name} · Outstanding: ${value(row)} · Overdue: ${formatAmount(row.overdue, row.currency)} · ${plural(row.items, "open item")}`,
          }))
        : [],
    has_more: result.parties > owed.length,
    table: {
      caption: `${side === "receivable" ? "Customers by outstanding receivables" : "Suppliers by amount owed"} as of ${readableDate(today)}`,
      columns: ["Rank", capital(who), "Open items", "Outstanding", "Overdue"],
      rows: owed.map((row, index) => [
        String(index + 1),
        `${row.party_name} (${row.party_code})`,
        grouped(row.items),
        value(row),
        formatAmount(row.overdue, row.currency),
      ]),
    },
  });
}

// ——— Creating a user (issue 8) ———

const createUser =
  /^(?:please |kindly |can you |could you |i want to |i need to |help me )?(?:create|add|make|register|invite|set ?up|onboard|open)\b.*\b(?:users?|user accounts?|logins?|system users?)\b(?!.*\b(?:role|permission)s? (?:report|list)\b)|^(?:new|another) users?\b/i;
const notAUser = /\b(?:customers?|employees?|suppliers?|vendors?)\b/i;

export const userCreationHelp: AssistantAnswer = {
  status: "help",
  message:
    'I can\'t create user accounts from the chat. A user account gives someone sign-in access and permissions, so for security it is created by an administrator on the Users page, where the person\'s access level and company roles are set at the same time. Open Administration › Users and choose Add user. You can ask me "how many users are there?" or "who has the Super Administrator role?" to check the current users and roles.',
  links: [{ label: "Administration › Users", module_id: "administration", page_id: "users" }],
};

// ——— A module's count and total together (issues 1 and 7) ———

const countCue = /\b(?:how many|count|number of|no\. of)\b/i;
const totalCue = /\b(?:total|totals|sum|overall|value|worth|amount|how much)\b/i;
/** Narrower questions (a period, a ranking, one record, a grouping) are left to the module's own answers. */
const narrower =
  /\b(?:by|per|each|wise|top|highest|lowest|largest|biggest|smallest|which|who|whose|this|last|next|previous|today|yesterday|tomorrow|month|week|year|quarter|between|since|until|during|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|\d{4}|overdue|due|pending|waiting|draft|approved|posted|active|inactive)\b/i;

type Topic = {
  name: string;
  test: RegExp;
  /** The module's own questions whose answers make up the count and the total, count first. */
  parts?: readonly string[];
  /** A count and total computed in one place. */
  read?: (
    sources: AssistantSources,
    context: BankingActorContext,
    company: string,
  ) => Promise<AssistantAnswer | undefined>;
};

async function journalTotals(sources: AssistantSources, context: BankingActorContext, company: string) {
  const read = sources.journals?.assistantJournalTotals;
  if (!read) return undefined;
  const rows = await read.call(sources.journals, context, journalDirectoryQuerySchema.parse({ company_id: company }));
  if (!rows.length) return answered("There are no journals in this company yet.");
  const count = rows.reduce((sum, row) => sum + row.journals, 0);
  const sumOf = (subset: typeof rows) => {
    const totals = new Map<string, number>();
    for (const row of subset) totals.set(row.currency, (totals.get(row.currency) ?? 0) + Number(row.debits));
    return [...totals].map(([currency, value]) => formatAmount(value.toFixed(2), currency));
  };
  const posted = rows.filter((row) => row.state === "posted");
  const postedCount = posted.reduce((sum, row) => sum + row.journals, 0);
  const byState = new Map<string, typeof rows>();
  for (const row of rows) byState.set(row.state, [...(byState.get(row.state) ?? []), row]);
  return answered(
    `${plural(count, "journal")} in this company (manual journals and ledger entries), with total debits of ${list(sumOf(rows))}.` +
      (postedCount && postedCount !== count
        ? ` Posted: ${plural(postedCount, "journal")} with total debits of ${list(sumOf(posted))}; the rest are not posted yet.`
        : "") +
      " Each journal's debits equal its credits, so this is also the total of credits.",
    {
      table: {
        caption: "Journals by status",
        columns: ["Status", "Journals", "Total debits"],
        rows: [...byState].map(([state, subset]) => [
          capital(words(state)),
          grouped(subset.reduce((sum, row) => sum + row.journals, 0)),
          sumOf(subset).join("; "),
        ]),
      },
    },
  );
}

async function manufacturingTotals(sources: AssistantSources, context: BankingActorContext, company: string) {
  const read = sources.manufacturing?.assistantOrderTotals;
  if (!read) return undefined;
  const rows = await read.call(sources.manufacturing, context, company);
  if (!rows.length) return answered("There are no manufacturing orders in this company yet.");
  const count = rows.reduce((sum, row) => sum + row.orders, 0);
  const perUnit = (subset: typeof rows) => {
    const totals = new Map<string, number>();
    for (const row of subset) totals.set(row.unit, (totals.get(row.unit) ?? 0) + Number(row.quantity));
    return [...totals].map(([unit, value]) => quantity(grouped(Number(value.toFixed(4))), unit));
  };
  const byState = new Map<string, typeof rows>();
  for (const row of rows) byState.set(row.state, [...(byState.get(row.state) ?? []), row]);
  const states = [...byState].map(
    ([state, subset]) => `${words(state)} ${grouped(subset.reduce((sum, row) => sum + row.orders, 0))}`,
  );
  return answered(
    `${plural(count, "manufacturing order")} in this company, for a total quantity of ${list(perUnit(rows))}. By status: ${list(states)}.`,
    {
      table: {
        caption: "Manufacturing orders by status",
        columns: ["Status", "Orders", "Total quantity"],
        rows: [...byState].map(([state, subset]) => [
          capital(words(state)),
          grouped(subset.reduce((sum, row) => sum + row.orders, 0)),
          perUnit(subset).join("; "),
        ]),
      },
    },
  );
}

const topics: readonly Topic[] = [
  {
    name: "administration",
    test: /\b(?:users?|roles?)\b/i,
    parts: ["How many users are there?", "How many roles are there?"],
  },
  {
    name: "hr",
    test: /\b(?:employees?|staff|headcount|workforce|payroll|salar(?:y|ies))\b/i,
    parts: ["How many employees are registered?", "What is the payroll total?"],
  },
  { name: "journals", test: /\bjournals?\b/i, read: journalTotals },
  {
    name: "assets",
    test: /\b(?:fixed )?assets?\b/i,
    parts: ["How many fixed assets are there?", "What is the total value of our fixed assets?"],
  },
  { name: "budget", test: /\bbudgets?\b/i, parts: ["List all budgets"] },
  {
    name: "manufacturing",
    test: /\b(?:manufacturing|production|work) orders?\b|\bmanufacturing\b/i,
    read: manufacturingTotals,
  },
  {
    name: "purchases",
    test: /\bpurchase orders?\b|\bPOs\b/i,
    parts: ["How many purchase orders are there?", "What is the total value of purchase orders?"],
  },
  {
    name: "fleet",
    test: /\b(?:vehicles?|fleet|fuel)\b/i,
    parts: ["How many vehicles are there?", "What is the total fuel cost?"],
  },
  {
    name: "inventory",
    test: /\b(?:inventory|stock|products?|items?)\b/i,
    parts: ["How many products are there?", "What is the total inventory value?"],
  },
];

/** The module a count-and-total question is about, or undefined when it isn't one. */
/** "Show HR summary", "overview of HR". */
const hrSummary =
  /\b(?:hr|human resources?|workforce) (?:summary|overview|figures|metrics)\b|\b(?:summary|overview|summari[sz]e)(?: of| for)?(?: the| our)? (?:hr|human resources?|workforce)\b/i;

function totalsTopic(text: string): Topic | undefined {
  if (howTo.test(text) || request.test(text) || namedRecord.test(text) || narrower.test(text)) return undefined;
  if (hrSummary.test(text)) return topics.find((topic) => topic.name === "hr");
  const counted = countCue.test(text);
  const totalled = totalCue.test(text);
  // "How many users and roles are there?" asks for two counts at once.
  if (!totalled && !(counted && /\band\b/i.test(text))) return undefined;
  return topics.find((topic) => topic.test.test(text));
}

/** Several answers as one: their summaries in order, the first list of records, the first table. */
function merge(parts: AssistantAnswer[]): AssistantAnswer | undefined {
  const done = parts.filter((part): part is Answered => part.status === "answered" && Boolean(part.summary));
  if (!done.length) return undefined;
  const listed = done.find((part) => part.evidence.length);
  const table = done.find((part) => part.table)?.table;
  return {
    status: "answered",
    summary: done.map((part) => part.summary).join("\n\n"),
    evidence: listed?.evidence ?? [],
    has_more: listed?.has_more ?? false,
    ...(table ? { table } : {}),
  };
}

// ——— Entry point ———

export async function answerSummaryQuestion(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  question: string,
  ask: AskAgain,
): Promise<AssistantAnswer | undefined> {
  const text = normal(question);
  if (!text) return undefined;
  if (isGreeting(text)) return { status: "help", message: capabilitiesMessage, links: [] };
  if (createUser.test(text) && !notAUser.test(text)) return userCreationHelp;
  if (howTo.test(text)) return undefined;
  if (!request.test(text) && !namedRecord.test(text)) {
    if (outOfStock.test(text) && stockSubject.test(text)) return stockList(sources, context, company, true);
    if (belowLevel.test(text) && !/\bhow many\b/i.test(text)) return stockList(sources, context, company, false);
    if (billQuestion.test(text) && !/\b(?:ageing|aging|how much do we owe|total)\b/i.test(text))
      return supplierBills(sources, context, company, text);
    if (customerRanking.test(text)) return ranking(sources, context, company, "receivable");
    if (supplierRanking.test(text)) return ranking(sources, context, company, "payable");
  }
  const topic = totalsTopic(text);
  if (!topic) return undefined;
  if (topic.read) return topic.read(sources, context, company);
  const parts: AssistantAnswer[] = [];
  for (const part of topic.parts ?? []) parts.push(await ask(part));
  return merge(parts);
}
