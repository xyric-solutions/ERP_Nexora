import {
  bankAccountDirectoryQuerySchema,
  type AssistantAnswer,
  type ConnectedReport,
  type ConnectedReportQuery,
} from "@nexora/contracts";
import type { BankingActorContext } from "../banking/source-repository.js";
import { readableDate } from "./actions/fields.js";
import { formatAmount } from "./aggregates.js";
import { fiscalReports } from "./fiscal-years.js";
import { parsePeriod, periodPhrase } from "./question.js";
import { companyToday, type AssistantSources } from "./records.js";
import { resolvePeriod } from "./report-answers.js";

/**
 * The live Reports pages that read the API (Phase MD): each gets a question, answered by the same
 * server report the page runs (`ConnectedReports`), so the chat and the page agree. Mock reports are
 * never answered as if they were real: they are left to the "not available yet" answers. Banking's
 * balance, statement and cash questions, Finance's statements and ageing, and the asset and budget
 * reports have their own answers already.
 */

type Report = ConnectedReportQuery["report"];
interface Known {
  report: Report;
  /** The page's own name, as the Reports menu shows it. */
  title: string;
  /** What one row is, for "N …". */
  noun: [string, string];
  /** Balances as of a date rather than activity in a period. */
  asOf?: true;
  /** The page filters by one bank account: "bank book for Operating Bank". */
  byBank?: true;
  words: string;
}
const known: readonly Known[] = [
  {
    report: "bank-account-activity-report",
    title: "Bank Account Activity",
    noun: ["bank movement", "bank movements"],
    byBank: true,
    words: String.raw`bank (?:account )?activity|bank (?:account )?movements|bank book|bank ledger|cash book`,
  },
  {
    report: "bank-reconciliation-report",
    title: "Bank Reconciliation Status",
    noun: ["reconciliation", "reconciliations"],
    asOf: true,
    words: String.raw`bank reconciliation (?:status|report|summary)|reconciliation status`,
  },
  {
    report: "purchase-requisition-report",
    title: "Purchase Requisition Status",
    noun: ["purchase requisition", "purchase requisitions"],
    words: String.raw`purchase requisition (?:status|report|register)|(?:purchase )?requisitions? status`,
  },
  {
    report: "rfq-comparison-report",
    title: "RFQ & Supplier Quotation Comparison",
    noun: ["quotation line", "quotation lines"],
    words: String.raw`rfq(?: and supplier quotation)? comparison|(?:supplier )?quotation comparison|compare (?:supplier )?quotations`,
  },
  {
    report: "purchase-order-detail-report",
    title: "Purchase Order Details",
    noun: ["purchase order", "purchase orders"],
    words: String.raw`purchase order (?:details?|report|register)`,
  },
  {
    report: "purchase-receipt-report",
    title: "GRN & Pending Receipt Report",
    noun: ["receipt line", "receipt lines"],
    words: String.raw`(?:grn|goods receipt|pending receipt|receipt) report|grns? and pending receipts?|pending receipts? report`,
  },
  {
    report: "purchase-bill-detail-report",
    title: "Purchase Bill Details",
    noun: ["purchase bill", "purchase bills"],
    words: String.raw`purchase bill (?:details?|report|register)|purchase register|supplier bill (?:details?|register)`,
  },
  {
    report: "purchase-price-variance-report",
    title: "Purchase Price Variance",
    noun: ["price difference", "price differences"],
    words: String.raw`(?:purchase )?price variances?(?: report)?|ppv(?: report)?`,
  },
  {
    report: "three-way-match-report",
    title: "Three-way Match Exceptions",
    noun: ["match exception", "match exceptions"],
    words: String.raw`(?:three|3)[- ]way match(?:ing)?(?: exceptions?| report)?`,
  },
  {
    report: "supplier-outstanding-report",
    title: "Supplier Payments Outstanding",
    noun: ["open supplier item", "open supplier items"],
    asOf: true,
    words: String.raw`supplier payments outstanding|outstanding supplier payments|supplier payments due|supplier outstanding(?: report)?`,
  },
  {
    report: "supplier-advance-report",
    title: "Supplier Advances & Deposits",
    noun: ["open supplier advance", "open supplier advances"],
    asOf: true,
    words: String.raw`supplier advances?(?: (?:and|&) deposits?)?(?: report)?|advances? (?:to|paid to) suppliers?`,
  },
  {
    report: "supplier-performance-report",
    title: "Supplier Delivery & Quality Performance",
    noun: ["receipt line", "receipt lines"],
    words: String.raw`supplier (?:delivery |quality )?performance(?: report)?|supplier delivery (?:and|&) quality`,
  },
];

const lead = String.raw`^(?:please |can you |could you )?(?:show(?: me)? |run |open |give me |get |list |what(?:'s| is| are) )?(?:the |our |a |my )?`;
const patterns = known.map(
  (entry) =>
    [
      new RegExp(
        String.raw`${lead}(?:${entry.words})(?: report)?${entry.byBank ? String.raw`(?: (?:for|of|on) (?<bank>.{1,120}?))?` : ""}(?: (?:for|in|during|over|as of|on) )?(?: ?(?<period>${periodPhrase}))?[.!?]?$`,
        "i",
      ),
      entry,
    ] as const,
);

function understand(question: string) {
  const text = question.trim().replace(/\s+/g, " ");
  for (const [pattern, entry] of patterns) {
    const match = pattern.exec(text);
    if (!match) continue;
    let { bank, period } = match.groups ?? {};
    // "bank book for last month": the words after "for" are the period, not a bank.
    if (bank && !period && parsePeriod(bank.toLowerCase())) [bank, period] = [undefined, bank];
    return { entry, period, bank };
  }
  return undefined;
}
export const isReportQuestion = (question: string) => understand(question) !== undefined;

const help = (message: string): AssistantAnswer => ({ status: "help", message, links: [] });
const plural = (count: number, [one, many]: [string, string]) =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
const statusOf = (error: unknown) =>
  error && typeof error === "object" && "status" in error ? Number((error as { status: unknown }).status) : undefined;
const permissionOf: Partial<Record<Report, string>> = {
  "bank-account-activity-report": "banking.bank_account.read",
  "bank-reconciliation-report": "banking.reconciliation.read",
  "supplier-outstanding-report": "finance.subledger.report",
  "supplier-advance-report": "finance.subledger.report",
};

/** A cell as the page shows it: amounts grouped with their currency's decimals, words as words. */
function cell(report: ConnectedReport, row: ConnectedReport["rows"][number], key: string) {
  const column = report.columns.find((entry) => entry.key === key)!;
  const value = row.values[key] ?? "";
  if (column.kind === "text") return value.replace(/_/g, " ").slice(0, 200) || "—";
  if (value === "") return "—";
  const decimals = report.totals.find((total) => total.currency === row.currency)?.decimal_places ?? 2;
  return Number(value).toLocaleString("en-US", {
    minimumFractionDigits: column.kind === "amount" ? decimals : 0,
    maximumFractionDigits: column.kind === "amount" ? decimals : 4,
  });
}

export async function answerReportQuestion(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  question: string,
): Promise<AssistantAnswer | undefined> {
  const asked = understand(question);
  if (!asked || !sources.connectedReports) return undefined;
  const { entry } = asked;
  const today = await companyToday(sources, context, company);
  let from: string | undefined;
  let asOf = today;
  let when = "";
  if (asked.period) {
    const parsed = parsePeriod(asked.period.toLowerCase());
    const window = parsed && (await resolvePeriod(fiscalReports(sources), context, company, parsed, today));
    if (!window) return help(`I couldn't read "${asked.period}" as a period, or it hasn't started yet.`);
    asOf = window.to < today ? window.to : today;
    if (!entry.asOf) from = window.from;
    when = entry.asOf
      ? ` as of ${readableDate(asOf)}`
      : `, ${window.label} (${readableDate(window.from)} to ${readableDate(asOf)})`;
  }
  // One bank account, found by its name, bank or reference as the Bank Accounts list finds it.
  let bank: { id: string; name: string } | undefined;
  if (asked.bank) {
    const found = await sources.banking?.listAccounts(
      context,
      bankAccountDirectoryQuerySchema.parse({ company_id: company, search: asked.bank, limit: 5 }),
    );
    const items = found?.items ?? [];
    const exact = items.filter((item) => item.account_name.toLowerCase() === asked.bank!.toLowerCase());
    const pick = exact.length === 1 ? exact[0] : items.length === 1 ? items[0] : undefined;
    if (!pick)
      return help(
        items.length
          ? `More than one bank account matches "${asked.bank}": ${items.map((item) => item.account_name).join(", ")}. Say which one.`
          : `I couldn't find a bank account called "${asked.bank}". Ask "list bank accounts" to see their names.`,
      );
    bank = { id: pick.id, name: pick.account_name };
  }
  let report: ConnectedReport;
  try {
    report = await sources.connectedReports.run(context, {
      company_id: company,
      report: entry.report,
      as_of: asOf,
      ...(from ? { from } : {}),
      ...(bank ? { bank_id: bank.id } : {}),
      limit: 20,
      offset: 0,
    });
  } catch (error) {
    if (statusOf(error) === 403 || statusOf(error) === 401)
      return help(
        `The ${entry.title} report needs ${permissionOf[entry.report] ?? "procurement.document.read"}, which you don't have. Ask an administrator for access.`,
      );
    throw error;
  }
  if (!when)
    when =
      entry.asOf || !report.from
        ? ` as of ${readableDate(report.as_of)}`
        : `, ${readableDate(report.from)} to ${readableDate(report.as_of)}`;
  if (bank) when = ` for ${bank.name}${when}`;
  const page = `Reports › ${entry.title}`;
  if (!report.total_rows)
    return {
      status: "answered",
      summary: `${entry.title}${when}: nothing to show: no ${entry.noun[1]}. ${report.notes[0] ?? ""}`.trim(),
      evidence: [],
      has_more: false,
    };
  // Totals per currency for the money columns, as the page's footer shows them.
  const amountColumns = report.columns.filter((column) => column.kind === "amount");
  const totals = report.totals
    .map((total) =>
      amountColumns
        .filter((column) => total.values[column.key] !== undefined)
        .slice(0, 3)
        .map((column) => `${column.label} ${formatAmount(total.values[column.key]!, total.currency)}`)
        .join(", "),
    )
    .filter(Boolean);
  // Four columns at most, always keeping the first two money columns so the figures are visible.
  const money = amountColumns.slice(0, 2);
  const words = report.columns.filter((column) => column.kind !== "amount").slice(0, 4 - money.length);
  const shown = report.columns.filter((column) => money.includes(column) || words.includes(column));
  const single = report.totals.length === 1 && money.length ? report.totals[0]! : undefined;
  return {
    status: "answered",
    summary: `${entry.title}${when}: ${plural(report.total_rows, entry.noun)}${
      report.total_rows > report.rows.length ? `; the first ${report.rows.length} are listed` : ""
    }.${totals.length ? ` Totals: ${totals.join("; ")}.` : ""} ${report.notes[0] ?? ""} The full report is on ${page}.`.trim(),
    evidence: [],
    has_more: report.total_rows > report.rows.length,
    table: {
      caption: `${entry.title}${when}`.slice(0, 200),
      columns: ["Code", "Name", ...shown.map((column) => column.label.slice(0, 60))],
      rows: report.rows.map((row) => [
        row.code || "—",
        `${row.name}${report.totals.length > 1 ? ` (${row.currency})` : ""}`.slice(0, 200),
        ...shown.map((column) => cell(report, row, column.key)),
      ]),
      ...(single
        ? {
            total: [
              "Total",
              single.currency,
              ...shown.map((column) =>
                column.kind === "amount" && single.values[column.key] !== undefined
                  ? Number(single.values[column.key]).toLocaleString("en-US", {
                      minimumFractionDigits: single.decimal_places,
                      maximumFractionDigits: single.decimal_places,
                    })
                  : "",
              ),
            ],
          }
        : {}),
    },
  };
}
