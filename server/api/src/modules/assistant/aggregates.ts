import {
  assistantEvidenceLimit,
  assistantTableLimit,
  assistantUnavailableMessage,
  bankAccountDirectoryQuerySchema,
  type AssistantAnswer,
  type AssistantEvidence,
  type AssistantTable,
} from "@nexora/contracts";
import type { BankingActorContext } from "../banking/source-repository.js";
import type { AssistantTotals, AssistantTotalsRow } from "../shared/assistant-totals.js";
import {
  aggregateGroupsOf,
  aggregateStatesOf,
  type AggregateGroup,
  type AggregateQuestion,
  type AggregateSource,
  type AggregateState,
  type ReportPeriod,
} from "./question.js";
import { fiscalReports } from "./fiscal-years.js";
import { companyToday, type AssistantSources } from "./records.js";
import { resolvePeriod } from "./report-answers.js";

/**
 * Grouped totals (plan F4), bank balances per currency (U1) and the consolidated
 * banking summary (U3). Every figure comes from a module's read-only totals hook,
 * which checks the user's read permission and company access; nothing is computed
 * from a partial list.
 */

const unavailable: AssistantAnswer = { status: "unavailable", message: assistantUnavailableMessage };

// ── Amounts ─────────────────────────────────────────────────────────────────

const scale = 8;
/** A decimal string as an integer of 10⁻⁸ units, rounded half up past the eighth place. */
export function units(value: string): bigint {
  const negative = value.startsWith("-");
  const [whole = "0", fraction = ""] = value.replace(/^[-+]/, "").split(".");
  let result = BigInt(whole || "0") * 10n ** BigInt(scale) + BigInt((fraction + "0".repeat(scale)).slice(0, scale));
  if ((fraction[scale] ?? "0") >= "5") result += 1n;
  return negative ? -result : result;
}
/** "PKR 1,234,567.89": grouped thousands, two decimals, rounded half up. */
export function formatAmount(value: string | bigint, currency: string | null) {
  const exact = typeof value === "bigint" ? value : units(value);
  const negative = exact < 0n;
  const magnitude = negative ? -exact : exact;
  const cents = (magnitude + 5n * 10n ** BigInt(scale - 3)) / 10n ** BigInt(scale - 2);
  const digits = cents.toString().padStart(3, "0");
  const whole = digits.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const text = `${negative && cents ? "-" : ""}${whole}.${digits.slice(-2)}`;
  return currency ? `${currency} ${text}` : text;
}
const formatQuantity = (value: string) => formatAmount(value, null).replace(/\.00$/, "");
const amounts = (list: readonly { currency: string; amount: string }[]) =>
  list.length ? list.map((entry) => formatAmount(entry.amount, entry.currency)).join("\n") : "—";
const plural = (count: number, one: string, many = one + "s") =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
/** "Fuel entry" → "fuel entries". */
const many = (one: string) => (one.endsWith("y") ? one.slice(0, -1) + "ies" : one + "s");

// ── What each source totals ─────────────────────────────────────────────────

type TotalsQuery = {
  company_id: string;
  group_by: string;
  from?: string | undefined;
  to?: string | undefined;
  states: readonly string[];
  order?: "highest" | "lowest" | "key" | undefined;
  limit: number;
};
type Spec = {
  /** Plural, as the answer names the documents ("posted bank payments"). */
  noun: string;
  one: string;
  /** The evidence source of one document. */
  document: (row: AssistantTotalsRow) => AssistantEvidence["source"];
  /** The document states each choice counts, and how the answer names them. */
  states: Partial<Record<AggregateState, { values: readonly string[]; word: string }>>;
  read: (
    sources: AssistantSources,
    context: BankingActorContext,
    query: TotalsQuery,
  ) => Promise<AssistantTotals> | undefined;
  /** What a document's date is, in words. */
  dated: string;
};

const bankStates = {
  default: { values: ["posted"], word: "posted" },
  posted: { values: ["posted"], word: "posted" },
  approved: { values: ["approved"], word: "approved (not yet posted)" },
  pending: { values: ["submitted", "approved"], word: "pending (waiting for approval or posting)" },
  draft: { values: ["draft"], word: "draft" },
  unposted: { values: ["draft", "submitted", "approved"], word: "unposted (draft, pending or approved)" },
  all: { values: [], word: "" },
} as const;
const purchaseStates = {
  default: { values: ["approved"], word: "approved" },
  approved: { values: ["approved"], word: "approved" },
  pending: { values: ["submitted"], word: "pending approval" },
  draft: { values: ["draft"], word: "draft" },
  all: { values: [], word: "" },
} as const;

/* The hooks are typed in their modules; the assistant passes the groups and states it validated. */
/* eslint-disable @typescript-eslint/no-explicit-any */
const specs: Record<AggregateSource, Spec> = {
  "bank-payment": {
    noun: "bank payments",
    one: "bank payment",
    document: () => "bank-payment",
    states: bankStates,
    read: (s, c, q) => s.payments?.assistantTotals?.(c, q as any),
    dated: "posting date",
  },
  "bank-receipt": {
    noun: "bank receipts",
    one: "bank receipt",
    document: () => "bank-receipt",
    states: bankStates,
    read: (s, c, q) => s.receipts?.assistantTotals?.(c, q as any),
    dated: "posting date",
  },
  "bank-transfer": {
    noun: "bank transfers",
    one: "bank transfer",
    document: () => "bank-transfer",
    states: bankStates,
    read: (s, c, q) => s.bankTransfers?.assistantTotals?.(c, q as any),
    dated: "posting date",
  },
  sales: {
    noun: "sales (customer invoices less credit notes)",
    one: "sales document",
    document: (row) => (/^scn/i.test(row.code ?? "") ? "sales-credit" : "sales-invoice"),
    states: { default: { values: [], word: "posted" }, posted: { values: [], word: "posted" } },
    read: (s, c, q) => s.sales?.assistantTotals?.(c, q as any),
    dated: "posting date",
  },
  "purchase-bill": {
    noun: "supplier bills",
    one: "supplier bill",
    document: () => "supplier-bill",
    states: purchaseStates,
    read: (s, c, q) => s.purchases?.assistantTotals?.(c, { ...(q as any), kind: "bill" }),
    dated: "document date",
  },
  "purchase-order": {
    noun: "purchase orders",
    one: "purchase order",
    document: () => "purchase-order",
    states: purchaseStates,
    read: (s, c, q) => s.purchases?.assistantTotals?.(c, { ...(q as any), kind: "order" }),
    dated: "document date",
  },
  "fleet-fuel": {
    noun: "fuel entries",
    one: "fuel entry",
    document: () => "fleet-fuel",
    states: { default: { values: [], word: "" } },
    read: (s, c, q) => s.fleet?.assistantFuelTotals?.(c, q as any),
    dated: "entry date",
  },
};
/* eslint-enable @typescript-eslint/no-explicit-any */

const groupNames: Record<AggregateGroup, string> = {
  none: "in total",
  bank_account: "bank account",
  nominal_account: "nominal account",
  method: "method",
  payer: "payer",
  from_account: "source account",
  to_account: "receiving account",
  account_pair: "account pair",
  customer: "customer",
  supplier: "supplier",
  vehicle: "vehicle",
  month: "month",
  document: "document",
  product: "product",
};
const groupEvidence: Partial<Record<AggregateGroup, AssistantEvidence["source"]>> = {
  bank_account: "bank-account",
  from_account: "bank-account",
  to_account: "bank-account",
  nominal_account: "nominal-account",
  customer: "customer",
  supplier: "supplier",
  vehicle: "fleet-vehicle",
  product: "product",
};

/** How a question with no period, or a period that has not started, is described. */
export async function periodWindow(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  period: ReportPeriod | undefined,
) {
  if (!period) return { label: "All dates", from: undefined, to: undefined };
  const today = await companyToday(sources, context, company);
  const resolved = await resolvePeriod(fiscalReports(sources), context, company, period, today);
  return resolved && { ...resolved, label: `${resolved.label} (${resolved.from} to ${resolved.to})` };
}

function capital(text: string) {
  return text.replace(/^./, (letter) => letter.toUpperCase());
}

// ── Grouped totals ──────────────────────────────────────────────────────────

export async function readAggregate(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  intent: AggregateQuestion,
): Promise<AssistantAnswer> {
  const spec = specs[intent.source];
  const noun = spec.noun;
  // What can't be grouped or filtered this way is said plainly, with what can.
  if (!aggregateGroupsOf[intent.source].includes(intent.group_by)) {
    const choices = aggregateGroupsOf[intent.source]
      .filter((group) => group !== "none")
      .map((group) => groupNames[group]);
    return summaryOnly(
      `${capital(noun)} can't be totalled by ${groupNames[intent.group_by]}. They can be totalled by: ${choices.join(", ")}.`,
    );
  }
  const state = spec.states[intent.state];
  if (!state || !aggregateStatesOf[intent.source].includes(intent.state)) {
    const words = Object.values(spec.states)
      .map((entry) => entry.word.replace(/ \(.*\)$/, ""))
      .filter((word, index, all) => word && all.indexOf(word) === index);
    return summaryOnly(
      words.length > 1
        ? `${capital(noun)} can't be totalled as "${intent.state}". They can be totalled as: ${words.join(", ")}.`
        : `${capital(noun)} totals count ${words[0] ? `${words[0]} documents` : "every entry"} only.`,
    );
  }
  const dates = await periodWindow(sources, context, company, intent.period);
  if (!dates) return summaryOnly("That period hasn't started yet, so there is nothing to total.");
  const byMonth = intent.group_by === "month";
  const totals = await spec.read(sources, context, {
    company_id: company,
    group_by: intent.group_by,
    from: dates.from,
    to: dates.to,
    states: state.values,
    order: intent.rank?.lowest ? "lowest" : byMonth && !intent.rank ? "key" : "highest",
    limit: intent.rank?.count ?? assistantTableLimit,
  });
  if (!totals) return unavailable;
  const base = totals.base_currency;
  const what = `${state.word ? state.word + " " : ""}${noun}`;
  const period = `${dates.label}, by ${spec.dated}`;
  if (!totals.count)
    return summaryOnly(
      `${period}: there are no ${what}, so the total is ${formatAmount("0", base)}.${
        intent.state === "default" && spec.states.all
          ? ` Ask for "${noun} including drafts" to count every status.`
          : ""
      }`,
    );
  // The total, in the base currency, and in each document currency when there are others.
  const foreign =
    totals.amounts.length > 1 || (totals.amounts[0] && totals.amounts[0].currency !== base)
      ? ` In document currencies: ${totals.amounts.map((entry) => formatAmount(entry.amount, entry.currency)).join(", ")}, converted at the rate stored on each document.`
      : "";
  const unrated = totals.unrated
    ? ` ${plural(totals.unrated, "document has", "documents have")} no base-currency amount yet and ${totals.unrated === 1 ? "is" : "are"} left out of the base total.`
    : "";
  const litres = totals.quantity !== null ? ` Fuel: ${formatQuantity(totals.quantity)} litres.` : "";
  const total =
    totals.base_total !== null
      ? `${plural(totals.count, spec.one, many(spec.one))} ${state.word ? `(${state.word}) ` : ""}totalling ${formatAmount(totals.base_total, base)}`
      : `${plural(totals.count, spec.one, many(spec.one))}${state.word ? ` (${state.word})` : ""}`;
  const shown = totals.rows.length;
  const grouping =
    intent.group_by === "none"
      ? ""
      : intent.rank
        ? ` The ${shown === 1 ? "" : shown + " "}${intent.rank.lowest ? "smallest" : "largest"} ${
            intent.group_by === "document"
              ? shown === 1
                ? spec.one
                : noun.replace(/ \(.*\)$/, "")
              : `${groupNames[intent.group_by]}s`
          } by base amount, of ${totals.groups.toLocaleString("en-US")}.`
        : ` By ${groupNames[intent.group_by]}${byMonth ? "" : ", largest first"}${shown < totals.groups ? `; showing ${shown} of ${totals.groups.toLocaleString("en-US")}` : ""}.`;
  const summary = `${period}: ${total}.${foreign}${unrated}${litres}${grouping}`;
  return {
    status: "answered",
    summary,
    ...(intent.group_by !== "none" ? { table: totalsTable(intent, spec, totals) } : {}),
    evidence: totals.rows
      .filter((row) => row.record_id)
      .slice(0, assistantEvidenceLimit)
      .map((row) => ({
        source: intent.group_by === "document" ? spec.document(row) : groupEvidence[intent.group_by]!,
        record_id: row.record_id!,
        label: intent.group_by === "document" ? (row.code ?? row.label) : row.label,
        detail: `${intent.group_by === "document" ? "" : plural(row.count, spec.one, many(spec.one)) + " · "}${row.amounts.map((entry) => formatAmount(entry.amount, entry.currency)).join(" + ")}`,
      })),
    has_more: totals.groups > shown,
  };
}

/** "281.50000000" → "281.5", "280.00000000" → "280"; a whole number is left as it is. */
const plainRate = (rate: string) => (rate.includes(".") ? rate.replace(/0+$/, "").replace(/\.$/, "") : rate);

function summaryOnly(summary: string): AssistantAnswer {
  return { status: "answered", summary, evidence: [], has_more: false };
}

function totalsTable(intent: AggregateQuestion, spec: Spec, totals: AssistantTotals): AssistantTable {
  const base = totals.base_currency;
  const documents = intent.group_by === "document";
  // A base column only when some amounts are in another currency.
  const converted = totals.amounts.some((entry) => entry.currency !== base);
  const litres = totals.quantity !== null;
  const columns = [
    capital(groupNames[intent.group_by]),
    ...(documents ? [] : [intent.source === "fleet-fuel" ? "Entries" : "Documents"]),
    ...(litres ? ["Litres"] : []),
    "Amount",
    ...(converted ? [`In ${base ?? "base"}`] : []),
  ];
  const row = (
    label: string,
    entry: { count: number; amounts: AssistantTotalsRow["amounts"]; quantity: string | null; base: string | null },
  ) => [
    label,
    ...(documents ? [] : [entry.count.toLocaleString("en-US")]),
    ...(litres ? [entry.quantity === null ? "—" : formatQuantity(entry.quantity)] : []),
    amounts(entry.amounts),
    ...(converted ? [entry.base === null ? "No rate" : formatAmount(entry.base, base)] : []),
  ];
  return {
    caption: `${capital(spec.noun.replace(/ \(.*\)$/, ""))} by ${groupNames[intent.group_by]}`,
    columns,
    rows: totals.rows.map((entry) =>
      row(documents ? (entry.code ?? entry.label) : entry.label, { ...entry, base: entry.base_amount }),
    ),
    ...(!intent.rank && totals.groups > 1
      ? {
          total: row("Total", {
            count: totals.count,
            amounts: totals.amounts,
            quantity: totals.quantity,
            base: totals.base_total,
          }),
        }
      : {}),
  };
}

// ── Bank balances (U1) ──────────────────────────────────────────────────────

export async function readBankBalances(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  options: { asOf?: string | undefined; perAccount: boolean },
): Promise<AssistantAnswer> {
  const today = await companyToday(sources, context, company);
  const asOf = options.asOf ?? today;
  if (asOf > today) return summaryOnly(`${asOf} is in the future, so there is no balance for it yet.`);
  const totals = await sources.banking?.assistantBalanceTotals?.(context, company, asOf);
  if (!totals) return unavailable;
  // The accounts themselves, with today's balances (only when the balances asked for are today's).
  const accounts =
    asOf === today
      ? await sources.banking?.listAccounts(
          context,
          bankAccountDirectoryQuerySchema.parse({ company_id: company, state: "active", limit: 100 }),
        )
      : undefined;
  const base = totals.base_currency;
  const count = totals.items.reduce((sum, item) => sum + item.account_count, 0);
  if (!count) return summaryOnly("There are no active bank accounts in this company.");
  const single = totals.items.length === 1 ? totals.items[0]! : undefined;
  const when = asOf === today ? `as of today (${asOf})` : `as of ${asOf}`;
  const accountsWord = plural(count, "active bank account");
  let summary: string;
  if (single)
    summary = `Total bank balance ${when}: ${formatAmount(single.ledger_balance, single.currency)} across ${accountsWord}, from posted ledger entries.`;
  else {
    const perCurrency = totals.items
      .map((item) => `${formatAmount(item.ledger_balance, item.currency)} (${plural(item.account_count, "account")})`)
      .join(", ");
    const conversions = totals.items
      .filter((item) => item.currency !== base && item.rate)
      .map(
        (item) =>
          `${formatAmount(item.ledger_balance, item.currency)} at ${plainRate(item.rate!)} (rate of ${item.rate_date}) = ${formatAmount(item.base_amount!, base)}`,
      )
      .join("; ");
    summary =
      `Bank balances ${when} across ${accountsWord}, from posted ledger entries: ${perCurrency}.` +
      (totals.base_total !== null
        ? ` Converted to ${base} at the latest company rates on or before ${asOf}: ${conversions}. Grand total: ${formatAmount(totals.base_total, base)}.`
        : ` There is no ${base ?? "base-currency"} rate for ${totals.missing_rates.join(", ")} on or before ${asOf}, so there is no grand total in ${base ?? "the base currency"}.`);
  }
  const table: AssistantTable | undefined = single
    ? undefined
    : {
        caption: `Bank balances by currency, ${when}`,
        columns: ["Currency", "Accounts", "Balance", "Rate", `In ${base ?? "base"}`],
        rows: totals.items.map((item) => [
          item.currency,
          String(item.account_count),
          formatAmount(item.ledger_balance, item.currency),
          item.currency === base ? "—" : item.rate ? `${plainRate(item.rate)} (${item.rate_date})` : "No rate",
          item.base_amount === null ? "—" : formatAmount(item.base_amount, base),
        ]),
        ...(totals.base_total !== null
          ? { total: ["Total", String(count), "", "", formatAmount(totals.base_total, base)] }
          : {}),
      };
  const evidence: AssistantEvidence[] = (accounts?.items ?? []).slice(0, assistantEvidenceLimit).map((row) => ({
    source: "bank-account",
    record_id: row.id,
    label: row.account_name,
    detail: `${row.bank_name ? row.bank_name + " · " : ""}Ledger balance: ${formatAmount(row.ledger_balance, row.currency)}`,
  }));
  return {
    status: "answered",
    summary: summary + (options.perAccount && asOf !== today ? " Balances per account are shown only for today." : ""),
    ...(table ? { table } : {}),
    evidence,
    has_more: (accounts?.items.length ?? 0) > assistantEvidenceLimit || Boolean(accounts?.next_cursor),
  };
}

// ── Consolidated banking summary (U3) ───────────────────────────────────────

export async function readBankingSummary(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  period: ReportPeriod,
): Promise<AssistantAnswer> {
  const dates = await periodWindow(sources, context, company, period);
  if (!dates) return summaryOnly("That period hasn't started yet, so there is nothing to summarise.");
  const query = { company_id: company, from: dates.from, to: dates.to, states: ["posted"], limit: 100 } as const;
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const dayBefore = new Date(Date.parse(dates.from! + "T00:00:00Z") - 86_400_000).toISOString().slice(0, 10);
  const [receipts, payments, outgoing, incoming, opening, balances] = await Promise.all([
    sources.receipts?.assistantTotals?.(context, { ...query, group_by: "bank_account" } as any),
    sources.payments?.assistantTotals?.(context, { ...query, group_by: "bank_account" } as any),
    sources.bankTransfers?.assistantTotals?.(context, { ...query, group_by: "from_account" } as any),
    sources.bankTransfers?.assistantTotals?.(context, { ...query, group_by: "to_account" } as any),
    sources.banking?.assistantBalanceTotals?.(context, company, dayBefore),
    sources.banking?.assistantBalanceTotals?.(context, company, dates.to!),
  ]);
  /* eslint-enable @typescript-eslint/no-explicit-any */
  if (!receipts || !payments || !outgoing || !incoming) return unavailable;
  const base = receipts.base_currency ?? payments.base_currency ?? balances?.base_currency ?? null;
  // One row per bank account that moved, in the account's own currency.
  type Line = {
    label: string;
    id: string;
    figures: [Map<string, bigint>, Map<string, bigint>, Map<string, bigint>, Map<string, bigint>];
  };
  const lines = new Map<string, Line>();
  const add = (totals: AssistantTotals, column: 0 | 1 | 2 | 3) => {
    for (const row of totals.rows) {
      const line = lines.get(row.key) ?? {
        label: row.label,
        id: row.record_id ?? row.key,
        figures: [new Map(), new Map(), new Map(), new Map()],
      };
      for (const entry of row.amounts)
        line.figures[column].set(
          entry.currency,
          (line.figures[column].get(entry.currency) ?? 0n) + units(entry.amount),
        );
      lines.set(row.key, line);
    }
  };
  add(receipts, 0);
  add(payments, 1);
  add(incoming, 2);
  add(outgoing, 3);
  const show = (figures: Map<string, bigint>) =>
    figures.size ? [...figures].map(([currency, value]) => formatAmount(value, currency)).join("\n") : "—";
  const net = (line: Line) => {
    const result = new Map<string, bigint>();
    line.figures.forEach((figures, column) => {
      for (const [currency, value] of figures)
        result.set(currency, (result.get(currency) ?? 0n) + (column === 0 || column === 2 ? value : -value));
    });
    return result;
  };
  const baseOf = (totals: AssistantTotals) => (totals.base_total === null ? null : units(totals.base_total));
  const [received, paid, arrived, left] = [baseOf(receipts), baseOf(payments), baseOf(incoming), baseOf(outgoing)];
  const allRated = [received, paid, arrived, left].every((value) => value !== null);
  const movement = allRated ? received! - paid! + arrived! - left! : null;
  const sorted = [...lines.values()].sort((a, b) => a.label.localeCompare(b.label));
  const table: AssistantTable | undefined = sorted.length
    ? {
        caption: `Posted bank activity by account, ${dates.label}`,
        columns: ["Bank account", "Receipts", "Payments", "Transfers in", "Transfers out", "Net movement"],
        rows: sorted
          .slice(0, assistantTableLimit)
          .map((line) => [line.label, ...line.figures.map(show), show(net(line))]),
        ...(allRated
          ? {
              total: [
                `Total in ${base}`,
                formatAmount(received!, base),
                formatAmount(paid!, base),
                formatAmount(arrived!, base),
                formatAmount(left!, base),
                formatAmount(movement!, base),
              ],
            }
          : {}),
      }
    : undefined;
  const figures = allRated
    ? ` Receipts ${formatAmount(received!, base)} (${plural(receipts.count, "receipt")}), payments ${formatAmount(paid!, base)} (${plural(payments.count, "payment")}), transfers between accounts ${formatAmount(left!, base)} (${plural(outgoing.count, "transfer")}). Net movement ${formatAmount(movement!, base)}${
        arrived !== left
          ? `, including ${formatAmount(arrived! - left!, base)} of exchange differences on transfers`
          : ""
      }.`
    : " Some documents have no base-currency amount yet, so the totals are shown per account only.";
  // The ledger balances of active accounts at both ends of the period, per currency. They
  // also move with postings made outside Banking (customer receipts, supplier payments,
  // payroll), so the change is shown beside the documents above, never derived from them.
  const change =
    opening && balances
      ? balances.items
          .map((item) => {
            const before = opening.items.find((entry) => entry.currency === item.currency)?.ledger_balance ?? "0";
            const moved = units(item.ledger_balance) - units(before);
            return `${formatAmount(before, item.currency)} → ${formatAmount(item.ledger_balance, item.currency)} (${moved >= 0n ? "+" : ""}${formatAmount(moved, null)})`;
          })
          .join("; ")
      : "";
  const closing = balances
    ? ` Ledger balances of active bank accounts from ${opening?.as_of ?? dates.from} to ${balances.as_of}: ${change || balances.items.map((item) => formatAmount(item.ledger_balance, item.currency)).join(", ")}${
        balances.base_total !== null && balances.items.length > 1
          ? `; ${formatAmount(balances.base_total, balances.base_currency)} in all at the latest company rates`
          : ""
      }. Balances also change with postings made outside Banking, such as customer receipts, supplier payments and payroll.`
    : "";
  const label = dates.label.replace(/^./, (letter) => letter.toLowerCase());
  const summary = sorted.length
    ? `Banking summary for ${label}, from posted bank receipts, payments and transfers.${figures}${closing}`
    : `Banking summary for ${label}: no bank receipts, payments or transfers have been posted in this period.${closing}`;
  return {
    status: "answered",
    summary,
    ...(table ? { table } : {}),
    evidence: sorted.slice(0, assistantEvidenceLimit).map((line) => ({
      source: "bank-account",
      record_id: line.id,
      label: line.label,
      detail: `Net movement: ${show(net(line)).replace(/\n/g, " + ")}`,
    })),
    has_more: sorted.length > assistantEvidenceLimit,
  };
}
