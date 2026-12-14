import { bankAccountDirectoryQuerySchema, decimal, type AssistantAnswer } from "@nexora/contracts";
import type { BankingActorContext } from "../banking/source-repository.js";
import { formatAmount } from "./aggregates.js";
import { previousMonths } from "./insights/packs.js";
import { companyToday, type AssistantSources } from "./records.js";
import { profitAndLoss } from "./report-answers.js";
import { dashboardSampleNote } from "./live-figures.js";

/**
 * Phase MD: "how is the business doing?" — the headline figures, each read live
 * from the module that owns it (bank ledger balances, posted receivables and
 * payables, posted stock, posted income and expenses, posted sales). Nothing is
 * taken from a dashboard card's sample data. A figure the user may not read is
 * left out and said so; it is never estimated.
 */
const pattern = new RegExp(
  String.raw`^(?:please |can you |could you )?(?:show(?: me)? |give me |what(?:'s| is| are) |open )?(?:the |our |my |a )?(?:` +
    [
      String.raw`(?:company |business |management |executive |main |erp )?dashboard(?: (?:figures|numbers|kpis?|summary|overview))?`,
      String.raw`(?:company |business |main |top |headline )?kpis?`,
      String.raw`key (?:performance )?(?:indicators|figures|numbers|metrics)`,
      String.raw`headline (?:figures|numbers)`,
      String.raw`(?:business|company) (?:overview|snapshot|health(?: check)?|summary|at a glance|performance)`,
      String.raw`overview of (?:the|our) (?:business|company)`,
      String.raw`how(?:'s| is) (?:the|our) (?:business|company) (?:doing|performing|going)`,
      String.raw`how are we (?:doing|performing)`,
    ].join("|") +
    String.raw`)(?: (?:today|right now|now|this month))?[.!?]?$`,
  "i",
);

/**
 * Test report 2026-12-10: "Summarize the key metrics on the CEO Executive Dashboard" names a dashboard
 * and asks for its figures; it is answered with the same live headline figures.
 */
const namedDashboard =
  /^(?!.*\b(?:how (?:do|can|should) i|where (?:is|are|can|do)|add|create|change|edit|customi[sz]e)\b).*\b(?:summar(?:y|i[sz]e)|key (?:metrics|figures|numbers)|metrics|kpis?|figures|numbers|overview|highlights)\b.*\bdashboard\b/i;

export const isDashboardQuestion = (question: string) => {
  const text = question.trim().replace(/\s+/g, " ");
  return pattern.test(text) || namedDashboard.test(text);
};

const statusOf = (error: unknown) =>
  error && typeof error === "object" && "status" in error ? Number((error as { status: unknown }).status) : undefined;
/** One section's figures, or the reason they are missing: access refused is said, never guessed around. */
async function section<T>(read: () => Promise<T>): Promise<T | "refused" | undefined> {
  try {
    return await read();
  } catch (error) {
    const status = statusOf(error);
    if (status === 401 || status === 403) return "refused";
    throw error;
  }
}
const readable = (iso: string) =>
  new Date(iso + "T00:00:00Z").toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
const monthName = (iso: string) =>
  new Date(iso + "T00:00:00Z").toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });

export async function answerDashboardQuestion(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  question: string,
): Promise<AssistantAnswer | undefined> {
  if (!isDashboardQuestion(question)) return undefined;
  const today = await companyToday(sources, context, company);
  const rows: [string, string][] = [];
  const refused: string[] = [];
  const lines: string[] = [];

  // Cash: posted ledger balances of the active bank and cash accounts, per currency.
  const accounts = await section(async () =>
    sources.banking?.listAccounts(context, bankAccountDirectoryQuerySchema.parse({ company_id: company, limit: 100 })),
  );
  if (accounts === "refused") refused.push("bank balances");
  else if (accounts?.items.length) {
    const byCurrency = new Map<string, bigint>();
    for (const account of accounts.items)
      byCurrency.set(
        account.currency,
        (byCurrency.get(account.currency) ?? 0n) + decimal(account.ledger_balance, 8, true),
      );
    const cash = [...byCurrency].map(([currency, total]) => formatAmount(total, currency));
    rows.push(["Cash and bank", cash.join("; ")]);
    lines.push(`cash and bank ${cash.join(" and ")}`);
  }

  // Receivables and payables: posted open items, with the share more than 90 days overdue.
  for (const side of ["receivable", "payable"] as const) {
    const name = side === "receivable" ? "Customers owe" : "Owed to suppliers";
    const totals = await section(async () => sources.subledger?.ageingTotals?.(context, company, side, today));
    if (totals === "refused") {
      refused.push(side === "receivable" ? "receivables" : "payables");
      continue;
    }
    const open = (totals?.currencies ?? []).filter((row) => decimal(row.outstanding, 8, true) !== 0n);
    if (!open.length) continue;
    const owed = open.map((row) => formatAmount(row.outstanding, row.currency));
    const late = open
      .filter((row) => decimal(row.days_over_90, 8, true) !== 0n)
      .map((row) => formatAmount(row.days_over_90, row.currency));
    rows.push([name, owed.join("; ")]);
    if (late.length) rows.push([`${name}, over 90 days overdue`, late.join("; ")]);
    lines.push(`${side === "receivable" ? "customers owe" : "suppliers are owed"} ${owed.join(" and ")}`);
  }

  // Stock: posted stock value in the base currency.
  const stock = await section(async () => sources.stock?.valuationSummary?.(context, company, today));
  if (stock === "refused") refused.push("stock value");
  else if (stock?.rows[0]) {
    const value = formatAmount(stock.rows[0].total, stock.currency);
    rows.push(["Stock on hand", value]);
    lines.push(`stock on hand ${value}`);
  }
  const low = await section(async () => sources.inventory?.belowLowStockLevel(context, company));
  if (low === "refused") refused.push("low stock");
  else if (low?.length)
    rows.push(["Products below their low-stock level", (low[0]?.total_count ?? low.length).toLocaleString("en-US")]);

  // Income and expenses: this month to date and last month, from posted ledger entries.
  const reports = sources.financeReports;
  if (reports?.run) {
    const [last] = previousMonths(today, 1);
    const periods = [
      { label: `This month (${monthName(today)}) to date`, from: today.slice(0, 8) + "01", to: today },
      { label: `Last month (${monthName(last!.from)})`, from: last!.from, to: last!.to },
    ];
    for (const [index, period] of periods.entries()) {
      const result = await section(() => profitAndLoss(reports, context, company, period.from, period.to));
      if (result === "refused") {
        refused.push("profit and loss");
        break;
      }
      if (!result) continue;
      const net = result.revenue - result.expenses;
      rows.push([`${period.label}: revenue`, formatAmount(result.revenue, result.currency)]);
      rows.push([`${period.label}: expenses`, formatAmount(result.expenses, result.currency)]);
      rows.push([`${period.label}: ${net < 0n ? "net loss" : "net profit"}`, formatAmount(net, result.currency)]);
      if (index === 1)
        lines.push(
          `last month's ${net < 0n ? "net loss" : "net profit"} was ${formatAmount(net < 0n ? -net : net, result.currency)} on revenue of ${formatAmount(result.revenue, result.currency)}`,
        );
    }
  }

  // Sales: posted sales invoices last month, in the base currency.
  const [lastMonth] = previousMonths(today, 1);
  const sales = await section(async () =>
    sources.sales?.salesTotal?.(context, company, lastMonth!.from, lastMonth!.to),
  );
  if (sales === "refused") refused.push("sales");
  else if (sales?.[0] && sales[0].currencies === 1)
    rows.push([
      `Sales invoiced last month (${monthName(lastMonth!.from)})`,
      formatAmount(sales[0].total, sales[0].base_currency),
    ]);

  if (!rows.length)
    return {
      status: "help",
      message: refused.length
        ? `You don't have access to the figures a business overview needs (${refused.join(", ")}). Ask an administrator for read access.`
        : "There are no posted figures for this company yet, so there is nothing to summarise.",
      links: [],
    };
  const opening = lines.length ? lines.join("; ") : "the figures are below";
  return {
    status: "answered",
    summary:
      `As of ${readable(today)}, from posted entries: ${opening.charAt(0).toLowerCase() + opening.slice(1)}.` +
      (refused.length ? ` Not included, because you don't have access: ${refused.join(", ")}.` : "") +
      ` Ask about any line for the detail, for example "receivables ageing" or "profit and loss last month".` +
      (/dashboard/i.test(question) ? ` ${dashboardSampleNote}` : ""),
    evidence: [],
    has_more: false,
    table: { caption: `Business overview as of ${readable(today)}`, columns: ["Figure", "Value"], rows },
  };
}
