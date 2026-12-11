import {
  companyCurrencyDirectoryQuerySchema,
  companyCurrencyRateDirectoryQuerySchema,
  financeNominalDirectoryQuerySchema,
  journalDirectoryQuerySchema,
  recurringJournalDirectoryQuerySchema,
  type AssistantAnswer,
  type AssistantEvidence,
  type FiscalCalendar,
  type SubledgerReport,
} from "@nexora/contracts";
import type { BankingActorContext } from "../banking/source-repository.js";
import { parseDate, readableDate } from "./actions/fields.js";
import { formatAmount, units } from "./aggregates.js";
import { fiscalCalendars, fiscalReports } from "./fiscal-years.js";
import { parsePeriod, periodPhrase } from "./question.js";
import { companyToday, type AssistantSources } from "./records.js";
import { resolvePeriod } from "./report-answers.js";

/**
 * Accounting questions (assistant plan, Phase A, A1), read through Finance's own repositories with
 * the user's permissions. Rule-based: nothing here is sent to Gemini.
 * - The trial balance and the balance sheet as of a date (Finance's own reports).
 * - One account's balance as of a date, and its activity in a period: opening balance, debits,
 *   credits and closing balance, with the journals that touched it (D15: nominal balances).
 * - The general ledger for a period, summarised per account.
 * - Journals waiting to be posted, and drafts.
 * - Exchange rates (today, on a date, history) and the company's currencies.
 * - The current fiscal year, whether a period is open, and which periods are open or closed
 *   (from the company's active calendars: D17).
 */

type Row = SubledgerReport["rows"][number];
type Reports = NonNullable<AssistantSources["financeReports"]>;
type Nominal = Awaited<ReturnType<NonNullable<AssistantSources["nominals"]>["list"]>>["items"][number];

const help = (message: string): AssistantAnswer => ({ status: "help", message, links: [] });
const answered = (summary: string, evidence: AssistantEvidence[] = [], has_more = false): AssistantAnswer => ({
  status: "answered",
  summary,
  evidence,
  has_more,
});
const refused = (error: unknown) =>
  Boolean(error && typeof error === "object" && "status" in error && [401, 403].includes(Number(error.status)));
const clientError = (error: unknown) =>
  error && typeof error === "object" && "status" in error && Number(error.status) >= 400 && Number(error.status) < 500
    ? String((error as { message?: unknown }).message ?? "")
    : undefined;
const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
const normal = (question: string) =>
  question
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[.!?]+$/, "");
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const limit = 20;

// ——— What is asked ———

type Kind =
  | { kind: "trial-balance"; asOf?: string | undefined }
  | { kind: "balance-sheet"; asOf?: string | undefined }
  | { kind: "ledger"; period?: string | undefined }
  | {
      kind: "account";
      what: "balance" | "activity" | "journals";
      target: string;
      asOf?: string | undefined;
      period?: string | undefined;
    }
  | { kind: "journals"; drafts: boolean }
  | { kind: "recurring"; status?: "active" | "inactive" | undefined; target?: string }
  | { kind: "rate"; currency?: string; to?: string; when?: string; history: boolean }
  | { kind: "currencies"; base: boolean }
  | { kind: "fiscal-year" }
  | { kind: "period"; target: string; asked: "open" | "closed" | "post" }
  | { kind: "periods"; filter?: "open" | "closed"; year?: number; calendars?: true }
  | { kind: "not-live"; message: string };

/**
 * Accounting reports Nexora has only as prototype screens (Reports › Accounting Reports): the
 * assistant says so plainly instead of guessing from other data (plan Phase A, A7).
 */
const live = "Ask for the trial balance, the balance sheet or the profit and loss, which are live.";
const notLive: readonly (readonly [RegExp, string])[] = [
  [
    /\b(?:cash ?flow statements?|statements? of cash ?flows?|cash ?flow (?:report|analysis)|(?:indirect|direct) cash ?flow)\b/i,
    `A cash flow statement isn't available in Nexora yet: the Cash Flow Statement report is still a prototype. ${live} For cash moving through the banks, ask "cash flow summary".`,
  ],
  [
    /\b(?:journal (?:register|book|listing report)|day ?book|posting audit(?: report)?)\b/i,
    'A journal register report isn\'t available in Nexora yet: the Journal Register & Posting Audit report is still a prototype. Ask "list journals", "draft journals" or "journals pending approval", or for one journal by its MJ- number.',
  ],
  [
    /\b(?:financial ratios?|(?:current|quick|acid[- ]test|liquidity|solvency|gearing|leverage|debt[- ](?:to[- ])?equity|profitability|efficiency) ratios?|ratio analysis|return on (?:equity|assets|capital employed))\b/i,
    `Financial ratios aren't available in Nexora yet: the Financial Ratios & Trends report is still a prototype. ${live}`,
  ],
  [
    /\b(?:chart of accounts? templates?|coa templates?|account templates?)\b/i,
    'Chart of accounts templates aren\'t available in Nexora yet. Ask "list nominal accounts" or "show account categories" for the company\'s chart of accounts.',
  ],
];

/** Requests (create, post, close…) belong to the actions; never answered here. */
const request =
  /^(?:please |can you |could you |i want to |i need to |let'?s )?(?:create|add|make|new|edit|change|update|set|delete|remove|submit|approve|reject|post|cancel|reverse|record|draft(?! (?:manual )?journals?$)|prepare|close|reopen|deactivate|activate|correct|enter)\b/i;
const lead = String.raw`^(?:please )?(?:(?:show|give|get|tell|list|display|run|pull|see)(?: me)? |what(?:'s| is| are) |can i see |i need )?(?:the |our |a |an )?`;
const dateTail = String.raw`(?: (?:as (?:of|at|on)|on|at) (.+))?`;
const accountWords = String.raw`(?:the )?(?:account |nominal (?:account )?|gl account |ledger account )?`;
const period = `(${periodPhrase})`;

const patterns: readonly [RegExp, (match: RegExpExecArray) => Kind][] = [
  [new RegExp(`${lead}(?:trial balance|tb)${dateTail}$`, "i"), (m) => ({ kind: "trial-balance", asOf: m[1] })],
  [
    new RegExp(`${lead}(?:balance sheet|statement of financial position)${dateTail}$`, "i"),
    (m) => ({ kind: "balance-sheet", asOf: m[1] }),
  ],
  [
    new RegExp(`${lead}(?:general ledger|gl)(?: (?:summary|activity|movements?))?(?: ${period})?$`, "i"),
    (m) => ({ kind: "ledger", period: m[1] }),
  ],
  [
    new RegExp(`${lead}(?:current |closing )?balance (?:of|on|in|for) ${accountWords}(.+?)${dateTail}$`, "i"),
    (m) => ({ kind: "account", what: "balance", target: m[1]!, asOf: m[2] }),
  ],
  [
    new RegExp(`${lead}(?:(?:account |nominal )?(\\d{3,12})|(.+?) account) balance${dateTail}$`, "i"),
    (m) => ({ kind: "account", what: "balance", target: (m[1] ?? m[2])!, asOf: m[3] }),
  ],
  [
    new RegExp(
      // Phase MD: "general ledger detail for 230201" is the live General Ledger Detail report for one account.
      `${lead}(?:ledger|account ledger|general ledger(?: detail)?|gl detail|activity|account activity|movements?|transactions|postings|entries) (?:for|of|on|in) ${accountWords}(.+?)(?: ${period})?$`,
      "i",
    ),
    (m) => ({ kind: "account", what: "activity", target: m[1]!, period: m[2] }),
  ],
  [
    new RegExp(
      `${lead}(?:manual )?journals? (?:for|on|to|against|posted to|touching|hitting) ${accountWords}(.+?)(?: ${period})?$`,
      "i",
    ),
    (m) => ({ kind: "account", what: "journals", target: m[1]!, period: m[2] }),
  ],
  [
    new RegExp(
      `${lead}(?:(pending|unposted|draft|submitted)(?: manual)? journals?|(?:manual )?journals? (?:waiting|pending|awaiting)(?: for)?(?: (?:approval|posting|to be posted))?|(?:manual )?journals? (?:not (?:yet )?posted|(in) drafts?))$|^how many (?:manual )?journals? are (?:pending|waiting(?: for (?:approval|posting))?|not (?:yet )?posted|(in) drafts?)$`,
      "i",
    ),
    (m) => ({ kind: "journals", drafts: /draft/i.test(m[0]) }),
  ],
  // A3: recurring journal templates, all or by status, and one by its name.
  [
    new RegExp(
      `${lead}(?:(active|inactive) )?recurring journals?(?: templates?)?(?: (?:that are |which are )?(active|inactive))?$|^how many (?:(active|inactive) )?recurring journals?(?: templates?)?(?: (?:are there|do we have|have we set up))?$`,
      "i",
    ),
    (m) => ({ kind: "recurring", status: (m[1] ?? m[2] ?? m[3])?.toLowerCase() as "active" | "inactive" | undefined }),
  ],
  [
    new RegExp(`${lead}recurring journal(?: template)?(?: called| named)? ["“']?(.+?)["”']?$`, "i"),
    (m) => ({ kind: "recurring", target: m[1]! }),
  ],
  [
    /^(?:what|which) currencies (?:do we|does (?:the|this|our) company|are)\b.*$|^(?:show |list )?(?:the |our )?(?:company'?s? )?currencies(?: (?:we use|in use|enabled|active))?$/i,
    () => ({ kind: "currencies", base: false }),
  ],
  [
    /^what(?:'s| is) (?:our|the company'?s|the|this company'?s) (?:base|functional|home|reporting) currency$|^(?:show )?(?:the |our )?base currency$/i,
    () => ({ kind: "currencies", base: true }),
  ],
  [
    /^(?:what|which)(?:'s| is)? (?:the |our )?(?:current |this )?(?:fiscal|financial) year(?: (?:is it|are we in|now))?$|^(?:which|what) (?:fiscal|financial) year are we in$|^(?:show )?(?:the |our )?current (?:fiscal|financial) year$|^when does (?:the |our |this )?(?:current )?(?:fiscal|financial) year (?:start|end|begin)$/i,
    () => ({ kind: "fiscal-year" }),
  ],
  [
    /^is (?:the )?(?:accounting |fiscal )?(?:period (?:for |of )?)?(.+?) (?:period )?(?:still )?(open|closed|locked|soft[- ]closed)$/i,
    (m) => ({ kind: "period", target: m[1]!, asked: /open/i.test(m[2]!) ? "open" : "closed" }),
  ],
  [
    /^can (?:i|we|you) (?:still )?post (?:entries |journals )?(?:to|in|into|on|for|dated) (.+)$/i,
    (m) => ({ kind: "period", target: m[1]!, asked: "post" }),
  ],
  // Phase MD: the fiscal calendars themselves, and one year's periods.
  [
    /^(?:show |list |what are |which are )?(?:the |our |all )?(?:company'?s )?(?:fiscal|financial|accounting) (?:calendars?|years)(?: (?:set up|we have|in nexora))?$|^(?:which|what|how many) (?:fiscal|financial) years (?:are there|do we have|exist)$/i,
    () => ({ kind: "periods", calendars: true }),
  ],
  [
    /^(?:show |list )?(?:the |all )?(?:accounting |fiscal |financial )?periods (?:of|for|in) (?:the )?(?:fiscal |financial )?(?:year )?FY ?(\d{4})(?:[-/](?:\d{2}|\d{4}))?$|^(?:show |list )?(?:the )?FY ?(\d{4})(?:[-/](?:\d{2}|\d{4}))? (?:accounting |fiscal )?periods$/i,
    (m) => ({ kind: "periods", year: Number(m[1] ?? m[2]) }),
  ],
  [
    /^(?:which|what) (?:accounting |fiscal |financial )?periods? (?:are|is) (?:still )?(open|closed|locked|soft[- ]closed)\b.*$|^(?:show |list )?(?:the |all )?(open|closed|locked) (?:accounting |fiscal |financial )?periods$|^(?:show |list )?(?:the )?(?:accounting |fiscal |financial )?periods?(?: status(?:es)?)?$|^(?:show )?(?:the )?period status(?:es)?$/i,
    (m) => {
      const word = m[1] ?? m[2];
      return {
        kind: "periods",
        ...(word ? { filter: /open/i.test(word) ? ("open" as const) : ("closed" as const) } : {}),
      };
    },
  ],
];

const currencyNames: Record<string, string> = {
  dollar: "USD",
  dollars: "USD",
  euro: "EUR",
  euros: "EUR",
  pound: "GBP",
  pounds: "GBP",
  dirham: "AED",
  dirhams: "AED",
  riyal: "SAR",
  riyals: "SAR",
  rupee: "PKR",
  rupees: "PKR",
};
const currencyWord = String.raw`([a-z]{3}|dollars?|euros?|pounds?|dirhams?|riyals?|rupees?)`;
const rateQuestion = new RegExp(
  String.raw`^(?:${lead.slice(1)})?(?:today'?s |current |latest |the )?(?:${currencyWord}(?: ?(?:to|\/|-) ?${currencyWord})? (?:exchange |fx |conversion |currency )?rates?|(?:exchange|fx|conversion|currency) rates? (?:of|for) ${currencyWord}(?: (?:to|against) ${currencyWord})?|(?:exchange|fx|currency) rates)(?: (history|trend|over time|changes))?(?: (?:today|now|(?:as (?:of|at|on)|on|for|at) (.+?)))?(?: (history|trend|over time))?$`,
  "i",
);

function kindOf(text: string): Kind | undefined {
  if (!text || request.test(text)) return undefined;
  const missing = notLive.find(([pattern]) => pattern.test(text));
  if (missing) return { kind: "not-live", message: missing[1] };
  for (const [pattern, read] of patterns) {
    const match = pattern.exec(text);
    if (match) return read(match);
  }
  const rate = rateQuestion.exec(text);
  if (rate) {
    const code = (word?: string) => (word ? (currencyNames[word.toLowerCase()] ?? word.toUpperCase()) : undefined);
    const currency = code(rate[1] ?? rate[3]);
    const to = code(rate[2] ?? rate[4]);
    return {
      kind: "rate",
      ...(currency ? { currency } : {}),
      ...(to ? { to } : {}),
      ...(rate[6] ? { when: rate[6] } : {}),
      history: Boolean(rate[5] ?? rate[7]) || /\b(?:history|trend|over time|changes)\b/i.test(text),
    };
  }
  return undefined;
}

export const isAccountingQuestion = (question: string) => kindOf(normal(question)) !== undefined;

// ——— Answering ———

export async function answerAccountingQuestion(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  question: string,
): Promise<AssistantAnswer | undefined> {
  const asked = kindOf(normal(question));
  if (!asked) return undefined;
  if (asked.kind === "not-live") return help(asked.message);
  const today = await companyToday(sources, context, company);
  try {
    switch (asked.kind) {
      case "trial-balance":
        return await trialBalanceAnswer(sources, context, company, today, asked.asOf);
      case "balance-sheet":
        return await balanceSheetAnswer(sources, context, company, today, asked.asOf);
      case "ledger":
        return await ledgerAnswer(sources, context, company, today, asked.period);
      case "account":
        return await accountAnswer(sources, context, company, today, asked);
      case "journals":
        return await journalsAnswer(sources, context, company, asked.drafts);
      case "recurring":
        return await recurringAnswer(sources, context, company, asked);
      case "rate":
        return await rateAnswer(sources, context, company, today, asked);
      case "currencies":
        return await currenciesAnswer(sources, context, company, asked.base);
      case "fiscal-year":
        return await fiscalYearAnswer(sources, context, company, today);
      case "period":
        return await periodAnswer(sources, context, company, today, asked.target, asked.asked);
      case "periods":
        return await periodsAnswer(sources, context, company, today, asked.filter, asked.year, asked.calendars);
    }
  } catch (error) {
    if (refused(error)) return help(accessMessage(asked.kind));
    const message = clientError(error);
    if (message) return help(message);
    throw error;
  }
}

function accessMessage(kind: Kind["kind"]) {
  switch (kind) {
    case "trial-balance":
    case "balance-sheet":
    case "ledger":
    case "account":
      return "The accounting reports can't be read with your access in this company: they need finance.subledger.report (and finance.nominal.read to find an account).";
    case "journals":
      return "Journals can't be read with your access in this company: they need finance.journal.read.";
    case "recurring":
      return "Recurring journals can't be read with your access in this company: they need finance.recurring_journal.read.";
    case "rate":
    case "currencies":
      return "The company's currencies and exchange rates can't be read with your access: they need finance.company_currency.read and finance.company_currency_rate.read.";
    default:
      return "Fiscal periods can't be read with your access in this company: they need platform.fiscal_calendar.read and platform.accounting_period.read.";
  }
}

/** "as of 30 Nov 2026": a date the question gave, or today. */
function asOfDate(raw: string | undefined, today: string): string | AssistantAnswer {
  if (!raw) return today;
  const value = raw.trim().toLowerCase().replace(/^the /, "");
  if (/^(?:today|now)$/.test(value)) return today;
  const date = parseDate(value, today);
  if (date) return date;
  const month = parsePeriod(value);
  if (month?.kind === "range") return month.to < today ? month.to : today;
  return help(`I couldn't read "${raw}" as a date. Give one such as 30 Nov 2026 or 2026-11-30.`);
}

async function periodWindow(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  today: string,
  raw: string | undefined,
  fallback = "this month",
) {
  const parsed = parsePeriod((raw ?? fallback).toLowerCase());
  if (!parsed) return help(`I couldn't read "${raw}" as a period. Say, for example, "last month" or "November 2026".`);
  const window = await resolvePeriod(fiscalReports(sources), context, company, parsed, today);
  return window ?? help(`That period hasn't started yet, or no fiscal year covers it.`);
}

/** Every row of one of Finance's reports (100 at a time). */
async function report(
  reports: Reports,
  context: BankingActorContext,
  company: string,
  kind: "trial_balance" | "balance_sheet",
  asOf: string,
) {
  const rows: Row[] = [];
  let base = "";
  for (let offset = 0; offset < 10_000; offset += 100) {
    const page = await reports.run(context, { company_id: company, report: kind, as_of: asOf, limit: 100, offset });
    base = page.base_currency;
    rows.push(...page.rows);
    if (offset + 100 >= page.total_rows) break;
  }
  return { rows, base };
}

const sideOf = (balance: bigint, base: string) =>
  `${balance < 0n ? "Cr" : "Dr"} ${formatAmount(balance < 0n ? -balance : balance, base)}`;
const typeWord: Record<string, string> = {
  asset: "Asset",
  liability: "Liability",
  equity: "Equity",
  revenue: "Revenue",
  expense: "Expense",
};
const accountRow = (row: { id: string; code: string; name: string }) =>
  !/^[a-z-]+$/.test(row.id) && row.code !== "RETAINED";
const accountEvidence = (row: { id: string; code: string; name: string }, detail: string): AssistantEvidence => ({
  source: "nominal-account",
  record_id: row.id,
  label: `${row.code} ${row.name}`,
  detail,
});
const byMagnitude = (a: bigint, b: bigint) => {
  const left = a < 0n ? -a : a;
  const right = b < 0n ? -b : b;
  return left === right ? 0 : left > right ? -1 : 1;
};

async function trialBalanceAnswer(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  today: string,
  raw?: string,
) {
  const reports = sources.financeReports;
  if (!reports?.run) return undefined;
  const asOf = asOfDate(raw, today);
  if (typeof asOf !== "string") return asOf;
  const { rows, base } = await report(reports, context, company, "trial_balance", asOf);
  const balances = rows
    .map((row) => ({ row, balance: units(row.balance) }))
    .filter((entry) => entry.balance !== 0n)
    .sort((a, b) => byMagnitude(a.balance, b.balance));
  const debit = balances.filter((entry) => entry.balance > 0n).reduce((sum, entry) => sum + entry.balance, 0n);
  const credit = balances.filter((entry) => entry.balance < 0n).reduce((sum, entry) => sum - entry.balance, 0n);
  if (!balances.length)
    return answered(`Trial balance as of ${readableDate(asOf)}: nothing has been posted to the ledger by then.`);
  const types = ["asset", "liability", "equity", "revenue", "expense"]
    .map((type) => {
      const total = balances.filter((entry) => entry.row.type === type).reduce((sum, entry) => sum + entry.balance, 0n);
      return total ? `${typeWord[type]} ${sideOf(total, base)}` : "";
    })
    .filter(Boolean);
  return answered(
    `Trial balance as of ${readableDate(asOf)}, from posted ledger entries: ${plural(balances.length, "account")} with a balance. Debit balances ${formatAmount(debit, base)}, credit balances ${formatAmount(credit, base)}: ${
      debit === credit ? "it balances" : `out of balance by ${formatAmount(debit - credit, base)}`
    }. By type: ${types.join("; ")}.`,
    balances
      .slice(0, limit)
      .map((entry) =>
        accountEvidence(entry.row, `${typeWord[entry.row.type] ?? entry.row.type}: ${sideOf(entry.balance, base)}`),
      ),
    balances.length > limit,
  );
}

async function balanceSheetAnswer(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  today: string,
  raw?: string,
) {
  const reports = sources.financeReports;
  if (!reports?.run) return undefined;
  const asOf = asOfDate(raw, today);
  if (typeof asOf !== "string") return asOf;
  const { rows, base } = await report(reports, context, company, "balance_sheet", asOf);
  const sum = (type: string) =>
    rows.filter((row) => row.type === type).reduce((total, row) => total + units(row.balance), 0n);
  const assets = sum("asset");
  const liabilities = -sum("liability");
  const equity = -sum("equity");
  const earnings = rows.find((row) => row.code === "RETAINED");
  const earned = earnings ? -units(earnings.balance) : 0n;
  if (!rows.length)
    return answered(`Balance sheet as of ${readableDate(asOf)}: nothing has been posted to the ledger by then.`);
  const lines = rows
    .filter((row) => accountRow(row) && units(row.balance) !== 0n)
    .sort((a, b) => byMagnitude(units(a.balance), units(b.balance)));
  return answered(
    `Balance sheet as of ${readableDate(asOf)}, from posted ledger entries. Assets ${formatAmount(assets, base)}. Liabilities ${formatAmount(liabilities, base)}. Equity ${formatAmount(equity, base)}${
      earnings
        ? `, including ${formatAmount(earned, base)} of ${earned < 0n ? "accumulated losses" : "accumulated earnings"} from posted income and expenses`
        : ""
    }. ${
      assets === liabilities + equity
        ? "Assets equal liabilities plus equity."
        : `Assets differ from liabilities plus equity by ${formatAmount(assets - liabilities - equity, base)}.`
    }`,
    lines.slice(0, limit).map((row) => {
      const balance = units(row.balance);
      const shown = row.type === "asset" ? balance : -balance;
      return accountEvidence(row, `${typeWord[row.type] ?? row.type}: ${formatAmount(shown, base)}`);
    }),
    lines.length > limit,
  );
}

/** Each account's opening balance, debits, credits and closing balance in a window, from two trial balances. */
async function movements(reports: Reports, context: BankingActorContext, company: string, from: string, to: string) {
  const dayBefore = new Date(Date.parse(`${from}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const [before, after] = await Promise.all([
    report(reports, context, company, "trial_balance", dayBefore),
    report(reports, context, company, "trial_balance", to),
  ]);
  const opening = new Map(before.rows.map((row) => [row.id, row]));
  return {
    base: after.base || before.base,
    rows: after.rows.map((row) => {
      const earlier = opening.get(row.id);
      const debits = units(row.debit) - (earlier ? units(earlier.debit) : 0n);
      const credits = units(row.credit) - (earlier ? units(earlier.credit) : 0n);
      return {
        row,
        opening: earlier ? units(earlier.balance) : 0n,
        debits,
        credits,
        closing: units(row.balance),
      };
    }),
  };
}

async function ledgerAnswer(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  today: string,
  raw?: string,
) {
  const reports = sources.financeReports;
  if (!reports?.run) return undefined;
  const window = await periodWindow(sources, context, company, today, raw);
  if ("status" in window) return window;
  const { rows, base } = await movements(reports, context, company, window.from, window.to);
  const moved = rows
    .filter((entry) => entry.debits || entry.credits)
    .sort((a, b) => byMagnitude(a.debits + a.credits, b.debits + b.credits));
  const debits = moved.reduce((sum, entry) => sum + entry.debits, 0n);
  const credits = moved.reduce((sum, entry) => sum + entry.credits, 0n);
  const when = `${window.label} (${readableDate(window.from)} to ${readableDate(window.to)})`;
  if (!moved.length) return answered(`General ledger, ${when}: nothing was posted in this period.`);
  return answered(
    `General ledger, ${when}, from posted ledger entries: ${plural(moved.length, "account")} moved, with debits ${formatAmount(debits, base)} and credits ${formatAmount(credits, base)}. Each account below shows its opening balance, the period's debits and credits, and its closing balance; the line-by-line entries are in Finance › General ledger.`,
    moved
      .slice(0, limit)
      .map((entry) =>
        accountEvidence(
          entry.row,
          `Opening ${sideOf(entry.opening, base)} · debits ${formatAmount(entry.debits, base)} · credits ${formatAmount(entry.credits, base)} · closing ${sideOf(entry.closing, base)}`,
        ),
      ),
    moved.length > limit,
  );
}

/** One account by code or name; undefined when nothing (or only a bank account, for a balance) is meant. */
async function findAccount(sources: AssistantSources, context: BankingActorContext, company: string, target: string) {
  const nominals = sources.nominals;
  if (!nominals) return {};
  const cleaned = target
    .trim()
    .replace(/^(?:the|our) /i, "")
    .replace(/ (?:account|nominal)$/i, "")
    .trim();
  if (!cleaned) return {};
  const page = await nominals.list(
    context,
    financeNominalDirectoryQuerySchema.parse({ company_id: company, search: cleaned, limit: 50 }),
  );
  const items = page.items.filter((item) => item.company_id === company);
  const lower = cleaned.toLowerCase();
  const exact = items.filter((item) => item.code.toLowerCase() === lower || item.name.toLowerCase() === lower);
  if (exact.length === 1) return { account: exact[0]! };
  const candidates = exact.length ? exact : items;
  if (candidates.length === 1) return { account: candidates[0]! };
  return candidates.length ? { many: candidates } : {};
}

async function accountAnswer(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  today: string,
  asked: Extract<Kind, { kind: "account" }>,
) {
  const reports = sources.financeReports;
  if (!reports?.run || !sources.nominals) return undefined;
  const coded = /^\d{3,12}$/.test(asked.target.trim());
  const { account, many } = await findAccount(sources, context, company, asked.target);
  if (many) {
    if (!coded && asked.what === "balance" && many.every((item) => item.bank_account_id)) return undefined;
    return help(
      `"${asked.target}" matches ${plural(many.length, "account")}: ${many
        .slice(0, 8)
        .map((item) => `${item.code} ${item.name}`)
        .join(", ")}${many.length > 8 ? ", …" : ""}. Name one by its code, such as "balance of ${many[0]!.code}".`,
    );
  }
  if (!account)
    return coded ? help(`I couldn't find an account with the code ${asked.target.trim()} in this company.`) : undefined;
  // A bank account's balance is answered in its own currency by Banking.
  if (asked.what === "balance" && account.bank_account_id && !coded) return undefined;
  const name = `${account.code} ${account.name}`;
  if (account.is_header)
    return help(
      `${name} is a heading in the chart of accounts: nothing is posted to it directly. Ask for one of its accounts by code.`,
    );
  if (asked.what === "balance") {
    const asOf = asOfDate(asked.asOf, today);
    if (typeof asOf !== "string") return asOf;
    const { rows, base } = await report(reports, context, company, "trial_balance", asOf);
    const row = rows.find((entry) => entry.id === account.id || entry.code === account.code);
    if (!row || units(row.balance) === 0n)
      return answered(
        `${name} (${typeWord[account.type] ?? account.type}) has a balance of ${formatAmount(0n, base)} as of ${readableDate(asOf)}${
          row ? ": its debits and credits so far are equal" : ": nothing has been posted to it by then"
        }.`,
        [accountEvidence(account, `${typeWord[account.type] ?? account.type} · ${capital(account.account_status)}`)],
      );
    const balance = units(row.balance);
    return answered(
      `${name} (${typeWord[account.type] ?? account.type}) has a balance of ${sideOf(balance, base)} as of ${readableDate(asOf)}, from posted ledger entries (debits ${formatAmount(row.debit, base)}, credits ${formatAmount(row.credit, base)} in all).`,
      [accountEvidence(account, `${typeWord[account.type] ?? account.type}: ${sideOf(balance, base)}`)],
    );
  }
  const window = await periodWindow(sources, context, company, today, asked.period);
  if ("status" in window) return window;
  const when = `${window.label} (${readableDate(window.from)} to ${readableDate(window.to)})`;
  const journals = await accountJournals(sources, context, company, account, window.from, window.to);
  if (asked.what === "journals") {
    if (!journals)
      return help("Journals can't be read with your access in this company: they need finance.journal.read.");
    return answered(
      journals.items.length
        ? `${journals.more ? `The first ${journals.items.length} journals` : plural(journals.items.length, "journal")} touching ${name}, ${when}.`
        : `No journal touched ${name}, ${when}.`,
      journals.items,
      journals.more,
    );
  }
  const { rows, base } = await movements(reports, context, company, window.from, window.to);
  const entry = rows.find((item) => item.row.id === account.id || item.row.code === account.code);
  const opening = entry?.opening ?? 0n;
  const closing = entry?.closing ?? 0n;
  return answered(
    `${name}, ${when}, from posted ledger entries: opening balance ${sideOf(opening, base)}, debits ${formatAmount(entry?.debits ?? 0n, base)}, credits ${formatAmount(entry?.credits ?? 0n, base)}, closing balance ${sideOf(closing, base)}.${
      journals
        ? journals.items.length
          ? ` ${journals.more ? `The first ${journals.items.length} journals` : plural(journals.items.length, "journal")} touching it are listed.`
          : " No journal touched it in this period."
        : ""
    }`,
    journals?.items ?? [],
    journals?.more ?? false,
  );
}

const journalState: Record<string, string> = {
  draft: "Draft",
  submitted: "Submitted, waiting to be posted",
  posted: "Posted",
  reversed: "Reversed",
};
type JournalItem = Awaited<ReturnType<NonNullable<AssistantSources["journals"]>["list"]>>["items"][number];
const journalEvidence = (journal: JournalItem): AssistantEvidence => ({
  source: "journal",
  record_id: journal.id,
  label: journal.display_number,
  detail: `${readableDate(journal.journal_date)} · ${journalState[journal.state] ?? capital(journal.state)} · ${formatAmount(journal.total, journal.currency)}${
    journal.reference_number ? ` · Ref ${journal.reference_number}` : ""
  }`,
});

async function accountJournals(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  account: Nominal,
  from: string,
  to: string,
) {
  const journals = sources.journals;
  if (!journals) return undefined;
  try {
    const page = await journals.list(
      context,
      journalDirectoryQuerySchema.parse({
        company_id: company,
        nominal_id: account.id,
        date_from: from,
        date_to: to,
        limit,
      }),
    );
    return { items: page.items.map(journalEvidence), more: Boolean(page.next_cursor) };
  } catch (error) {
    if (refused(error)) return undefined;
    throw error;
  }
}

async function journalsAnswer(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  drafts: boolean,
) {
  const journals = sources.journals;
  if (!journals) return undefined;
  const read = async (state: "draft" | "submitted") => {
    const query = journalDirectoryQuerySchema.parse({ company_id: company, state, source: "manual", limit: 100 });
    const page = await journals.list(context, query);
    const total = journals.count ? await journals.count(context, query) : page.items.length;
    return { items: page.items, total };
  };
  const [submitted, draft] = await Promise.all([read("submitted"), read("draft")]);
  const names = (items: JournalItem[]) => items.map((item) => item.display_number).join(", ");
  if (drafts)
    return answered(
      draft.total
        ? `${plural(draft.total, "manual journal")} ${draft.total === 1 ? "is" : "are"} still a draft (not submitted): ${names(draft.items.slice(0, 10))}${draft.total > 10 ? ", …" : ""}.`
        : "No manual journal is a draft.",
      draft.items.slice(0, limit).map(journalEvidence),
      draft.total > limit,
    );
  const draftNote = draft.total
    ? ` ${plural(draft.total, "draft")} ${draft.total === 1 ? "is" : "are"} not submitted yet: ${names(draft.items.slice(0, 10))}${draft.total > 10 ? ", …" : ""}.`
    : "";
  return answered(
    submitted.total
      ? `${plural(submitted.total, "manual journal")} ${submitted.total === 1 ? "is" : "are"} submitted and waiting to be posted.${draftNote}`
      : `No manual journal is waiting to be posted.${draftNote}`,
    [...submitted.items, ...draft.items].slice(0, limit).map(journalEvidence),
    submitted.total + draft.total > limit,
  );
}

// ——— Recurring journals (A3) ———

type Template = Awaited<
  ReturnType<NonNullable<NonNullable<AssistantSources["journals"]>["listRecurring"]>>
>["items"][number];
const templateTotal = (template: Template) => template.lines.reduce((total, line) => total + units(line.debit), 0n);
const templateEvidence = (template: Template): AssistantEvidence => ({
  source: "recurring-journal",
  record_id: template.id,
  label: template.name,
  detail: `${capital(template.schedule)} · ${capital(template.status)} · ${formatAmount(templateTotal(template), template.base_currency)} · ${
    template.next_scheduled_date ? `next draft ${readableDate(template.next_scheduled_date)}` : "no further dates"
  }`,
});
const templateLine = (template: Template) =>
  `${template.name} (${template.schedule}, ${template.status}, ${formatAmount(templateTotal(template), template.base_currency)}${
    template.status === "active" && template.next_scheduled_date
      ? `, next draft ${readableDate(template.next_scheduled_date)}`
      : ""
  })`;
const occurrenceWords: Record<string, string> = {
  draft_created: "draft made",
  pending: "waiting to be made",
  failed: "failed",
  draft_deleted: "draft deleted",
  exhausted: "gave up after retries",
};

async function recurringAnswer(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  asked: Extract<Kind, { kind: "recurring" }>,
) {
  const journals = sources.journals;
  if (!journals?.listRecurring) return undefined;
  const all: Template[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 20; page += 1) {
    const found = await journals.listRecurring(
      context,
      recurringJournalDirectoryQuerySchema.parse({ company_id: company, limit: 100, ...(cursor ? { cursor } : {}) }),
    );
    all.push(...found.items);
    if (!found.next_cursor) break;
    cursor = found.next_cursor;
  }
  if (asked.target) {
    const wanted = asked.target.trim().toLowerCase();
    const exact = all.filter((template) => template.name.toLowerCase() === wanted);
    const matches = exact.length ? exact : all.filter((template) => template.name.toLowerCase().includes(wanted));
    if (matches.length !== 1)
      return help(
        matches.length
          ? `Several recurring journals match "${asked.target.trim()}": ${matches.map((template) => template.name).join(", ")}. Name one exactly.`
          : `I couldn't find a recurring journal "${asked.target.trim()}". ${
              all.length
                ? `Its recurring journals are ${all
                    .slice(0, 8)
                    .map((template) => template.name)
                    .join(", ")}${all.length > 8 ? ", …" : ""}.`
                : "None is set up in this company yet."
            }`,
      );
    const template = matches[0]!;
    const occurrences = journals.listOccurrences
      ? (await journals.listOccurrences(context, template.id, 50)).items
      : [];
    const made = occurrences.filter((occurrence) => occurrence.state === "draft_created");
    const failed = occurrences.filter((occurrence) => ["failed", "exhausted"].includes(occurrence.state));
    const history = occurrences.length
      ? ` ${plural(made.length, "draft")} made${made[0] ? `, the latest for ${readableDate(made[0].scheduled_date)}` : ""}${
          failed.length
            ? `; ${plural(failed.length, "date")} failed (${failed
                .slice(0, 3)
                .map(
                  (occurrence) =>
                    `${readableDate(occurrence.scheduled_date)}: ${occurrenceWords[occurrence.state]}${occurrence.last_error_code ? `, ${occurrence.last_error_code}` : ""}`,
                )
                .join("; ")})`
            : ""
        }.`
      : " No draft has been made from it yet.";
    return answered(
      `${template.name} is a ${template.schedule} recurring journal, ${template.status}, from ${readableDate(template.start_date)}${
        template.end_date ? ` to ${readableDate(template.end_date)}` : " with no end date"
      }: ${formatAmount(templateTotal(template), template.base_currency)} over ${plural(template.lines.length, "line")} (${template.narration}). ${
        template.status === "active"
          ? template.next_scheduled_date
            ? `Its next draft is made on ${readableDate(template.next_scheduled_date)}.`
            : "It has no further dates to run on."
          : "It is inactive, so no drafts are made."
      }${history}`,
      [templateEvidence(template)],
    );
  }
  const shown = asked.status ? all.filter((template) => template.status === asked.status) : all;
  const word = asked.status ? `${asked.status} recurring journal` : "recurring journal";
  if (!shown.length)
    return answered(
      all.length
        ? `No recurring journal is ${asked.status}. ${plural(all.length, "recurring journal")} ${all.length === 1 ? "is" : "are"} set up: ${all.map(templateLine).join("; ")}.`
        : 'No recurring journal is set up in this company yet. Ask "create a recurring journal" to add one.',
      all.slice(0, limit).map(templateEvidence),
    );
  return answered(
    `${plural(shown.length, word)}: ${shown.slice(0, 10).map(templateLine).join("; ")}${shown.length > 10 ? "; …" : ""}.`,
    shown.slice(0, limit).map(templateEvidence),
    shown.length > limit,
  );
}

// ——— Currencies and rates ———

type Currency = Awaited<
  ReturnType<NonNullable<AssistantSources["currencies"]>["listCompanyCurrencies"]>
>["items"][number];
const rateText = (rate: string) => {
  const [whole = "0", fraction = ""] = rate.split(".");
  const trimmed = fraction.replace(/0+$/, "");
  return `${Number(whole).toLocaleString("en-US")}.${trimmed.padEnd(2, "0")}`;
};

async function companyCurrencies(sources: AssistantSources, context: BankingActorContext, company: string) {
  const currencies = sources.currencies!;
  return (
    await currencies.listCompanyCurrencies(
      context,
      companyCurrencyDirectoryQuerySchema.parse({ company_id: company, limit: 100 }),
    )
  ).items;
}

async function rateAnswer(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  today: string,
  asked: Extract<Kind, { kind: "rate" }>,
) {
  const currencies = sources.currencies;
  if (!currencies) return undefined;
  const list = await companyCurrencies(sources, context, company);
  const base = list.find((entry) => entry.is_base);
  if (!base) return help("This company has no base currency set yet (Finance › Company currencies).");
  const others = list.filter((entry) => !entry.is_base && entry.status === "active");
  const wanted = asked.currency ?? (asked.to && asked.to !== base.currency_code ? asked.to : undefined);
  const date = asOfDate(asked.when, today);
  if (typeof date !== "string") return date;
  if (wanted && !list.some((entry) => entry.currency_code === wanted)) {
    // "Tax rate", "VAT rate": not a currency at all — left to the other answers.
    if (
      !/^(?:USD|EUR|GBP|AED|SAR|CNY|JPY|INR|CAD|AUD|CHF|PKR|QAR|KWD|OMR|BHD|TRY|MYR|SGD|HKD|NZD|ZAR|SEK|NOK|DKK)$/.test(
        wanted,
      )
    )
      return undefined;
    return help(
      `${wanted} isn't one of this company's currencies. Its currencies are ${list.map((entry) => `${entry.currency_code}${entry.is_base ? " (base)" : ""}`).join(", ")}.`,
    );
  }
  if (wanted === base.currency_code)
    return help(`${base.currency_code} is the company's base currency: amounts in it need no exchange rate.`);
  const targets = wanted ? list.filter((entry) => entry.currency_code === wanted) : others;
  if (!targets.length)
    return answered(`The company uses only its base currency, ${base.currency_code}: there are no exchange rates.`);
  const evidence: AssistantEvidence[] = [];
  const lines: string[] = [];
  for (const currency of targets.slice(0, 10)) {
    const rates = (
      await currencies.listCompanyCurrencyRates(
        context,
        companyCurrencyRateDirectoryQuerySchema.parse({
          company_id: company,
          source_currency: currency.currency_code,
          effective_on_or_before: date,
          status: "active",
          limit: asked.history ? 12 : 1,
        }),
      )
    ).items;
    if (!rates.length) {
      lines.push(
        `There is no active ${currency.currency_code} rate on or before ${readableDate(date)}. Add one in Finance › Exchange rates.`,
      );
      continue;
    }
    const latest = rates[0]!;
    if (asked.history) {
      const oldest = rates[rates.length - 1]!;
      const change = units(latest.rate) - units(oldest.rate);
      lines.push(
        `${currency.currency_code} to ${base.currency_code}, the last ${plural(rates.length, "rate")} up to ${readableDate(date)}: from ${rateText(oldest.rate)} on ${readableDate(oldest.effective_date)} to ${rateText(latest.rate)} on ${readableDate(latest.effective_date)} (${change >= 0n ? "up" : "down"} ${formatAmount(change < 0n ? -change : change, null)}).`,
      );
      evidence.push(...rates.map((rate) => rateEvidence(rate, base.currency_code)));
    } else {
      lines.push(
        `1 ${currency.currency_code} = ${rateText(latest.rate)} ${base.currency_code}, effective ${readableDate(latest.effective_date)}${
          date === today ? " (the latest rate on or before today)" : ` (the rate in force on ${readableDate(date)})`
        }.`,
      );
      evidence.push(rateEvidence(latest, base.currency_code));
    }
  }
  return answered(lines.join(" "), evidence.slice(0, limit), evidence.length > limit);
}

const rateEvidence = (
  rate: { id: string; source_currency: string; rate: string; effective_date: string; status: string },
  base: string,
): AssistantEvidence => ({
  source: "exchange-rate",
  record_id: rate.id,
  label: `1 ${rate.source_currency} = ${rateText(rate.rate)} ${base}`,
  detail: `Effective ${readableDate(rate.effective_date)} · ${capital(rate.status)}`,
});

async function currenciesAnswer(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  baseOnly: boolean,
) {
  if (!sources.currencies) return undefined;
  const list = await companyCurrencies(sources, context, company);
  const base = list.find((entry) => entry.is_base);
  const describe = (entry: Currency) =>
    `${entry.currency_code} (${entry.currency_name}${entry.is_base ? ", base" : ""}${entry.status !== "active" ? `, ${entry.status}` : ""}${
      !entry.is_base && entry.latest_rate
        ? `; latest rate ${rateText(entry.latest_rate)}${base ? ` ${base.currency_code}` : ""} from ${readableDate(entry.latest_rate_effective_date!)}`
        : ""
    })`;
  if (baseOnly)
    return answered(
      base
        ? `The company's base currency is ${base.currency_code} (${base.currency_name}): every ledger amount is also kept in it.`
        : "This company has no base currency set yet (Finance › Company currencies).",
    );
  if (!list.length) return answered("This company has no currencies set up yet (Finance › Company currencies).");
  return answered(`The company's currencies: ${list.map(describe).join(", ")}.`);
}

// ——— Fiscal years and periods ———

export const fyLabel = (calendar: FiscalCalendar) => `FY${calendar.year}-${String(calendar.year + 1).slice(2)}`;
type Period = Awaited<ReturnType<NonNullable<AssistantSources["calendars"]>["detail"]>>["periods"][number];
const periodWords: Record<string, string> = {
  open: "open: entries can be posted to it",
  soft_close: "soft-closed: nothing can be posted to it until it is reopened",
  closed: "closed and locked: nothing can be posted to it, and reopening it needs a reason and Super Admin authority",
};
const periodStatus: Record<string, string> = { open: "Open", soft_close: "Soft-closed", closed: "Closed (locked)" };
const monthName = (date: string) => readableDate(date).replace(/^\d+ /, "");
const periodEvidence = (calendar: FiscalCalendar, period: Period): AssistantEvidence => ({
  source: "fiscal-period",
  record_id: period.id,
  label: `${fyLabel(calendar)} period ${period.period_number} · ${monthName(period.period_start)}`,
  detail: `${readableDate(period.period_start)} to ${readableDate(period.period_end)} · ${periodStatus[period.status] ?? period.status}`,
});

async function calendarsWithPeriods(sources: AssistantSources, context: BankingActorContext, company: string) {
  const calendars = await fiscalCalendars(sources, context, company);
  if (!calendars) {
    // Distinguish "no access" from "not wired": try once to surface a refusal.
    if (sources.calendars) await sources.calendars.list(context, { company_id: company, limit: 1 });
    return undefined;
  }
  const sorted = [...calendars].sort((a, b) => a.year - b.year);
  const details = await Promise.all(
    sorted.map(async (calendar) => ({
      calendar,
      periods: (await sources.calendars!.detail(context, company, calendar.id)).periods,
    })),
  );
  return details;
}

const covering = <T extends { calendar: FiscalCalendar }>(list: T[], date: string) =>
  list
    .filter((entry) => entry.calendar.period_start <= date && date <= entry.calendar.period_end)
    .sort(
      (a, b) =>
        Number(b.calendar.status === "active") - Number(a.calendar.status === "active") ||
        b.calendar.year - a.calendar.year,
    )[0];

async function fiscalYearAnswer(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  today: string,
) {
  if (!sources.calendars) return undefined;
  const list = await calendarsWithPeriods(sources, context, company);
  if (!list) return undefined;
  const current = covering(list, today);
  if (!current)
    return answered(
      `No fiscal calendar covers today (${readableDate(today)}), so nothing dated today can be posted. ${
        list.length
          ? `The company's fiscal years: ${list.map((entry) => `${fyLabel(entry.calendar)} (${readableDate(entry.calendar.period_start)} to ${readableDate(entry.calendar.period_end)}, ${entry.calendar.status})`).join(", ")}.`
          : "Set one up in Finance › Fiscal periods."
      }`,
    );
  const { calendar, periods } = current;
  const period = periods.find((entry) => entry.period_start <= today && today <= entry.period_end);
  const open = periods.filter((entry) => entry.status === "open").length;
  return answered(
    `The current fiscal year is ${fyLabel(calendar)}: ${readableDate(calendar.period_start)} to ${readableDate(calendar.period_end)} (${calendar.status}). ${
      period
        ? `Today (${readableDate(today)}) is in period ${period.period_number}, ${monthName(period.period_start)}, which is ${periodWords[period.status] ?? period.status}.`
        : `Its periods for today haven't been generated yet.`
    } ${periods.length ? `${open} of its ${periods.length} periods are open.` : "No periods have been generated for it yet."}`,
    period ? [periodEvidence(calendar, period)] : [],
  );
}

/** "December 2026", "this month", "last month", "15 Nov 2026", "period 6". */
export function periodDate(target: string, today: string): string | undefined {
  const text = target
    .trim()
    .toLowerCase()
    .replace(/^(?:the )?(?:month of |period (?:of |for )?)?/, "");
  if (/^(?:today|now|this month|the current month|current month|this period|the current period)$/.test(text))
    return today;
  if (/^(?:last|the last|previous|the previous) (?:month|period)$/.test(text)) {
    const [y, m] = today.split("-").map(Number) as [number, number];
    return new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 10);
  }
  const date = parseDate(text, today);
  if (date) return date;
  const month = parsePeriod(text);
  return month?.kind === "range" ? month.from : undefined;
}

async function periodAnswer(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  today: string,
  target: string,
  asked: "open" | "closed" | "post",
) {
  if (!sources.calendars) return undefined;
  // "Is period 6 open": the question's pattern has already taken the word "period".
  const numbered = /^(?:the )?(?:period )?(\d{1,2})$/i.exec(target.trim());
  const date = numbered ? undefined : periodDate(target, today);
  if (!numbered && !date) return undefined;
  const list = await calendarsWithPeriods(sources, context, company);
  if (!list) return undefined;
  const year = covering(list, date ?? today);
  const period = numbered
    ? year?.periods.find((entry) => entry.period_number === Number(numbered[1]))
    : year?.periods.find((entry) => entry.period_start <= date! && date! <= entry.period_end);
  if (!year || !period)
    return answered(
      `No fiscal period covers ${date ? readableDate(date) : target}, so nothing can be posted to it.${
        list.length
          ? ` The company's fiscal years: ${list.map((entry) => `${fyLabel(entry.calendar)} (${readableDate(entry.calendar.period_start)} to ${readableDate(entry.calendar.period_end)})`).join(", ")}.`
          : ""
      }`,
    );
  const isOpen = period.status === "open";
  const verdict =
    asked === "post"
      ? isOpen
        ? "Yes."
        : "No."
      : asked === "open"
        ? isOpen
          ? "Yes."
          : "No."
        : isOpen
          ? "No."
          : "Yes.";
  return answered(
    `${verdict} ${fyLabel(year.calendar)} period ${period.period_number}, ${monthName(period.period_start)} (${readableDate(period.period_start)} to ${readableDate(period.period_end)}), is ${periodWords[period.status] ?? period.status}.`,
    [periodEvidence(year.calendar, period)],
  );
}

async function periodsAnswer(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  today: string,
  filter?: "open" | "closed",
  year?: number,
  calendars?: true,
) {
  if (!sources.calendars) return undefined;
  const all = await calendarsWithPeriods(sources, context, company);
  if (!all) return undefined;
  if (!all.length) return answered("This company has no fiscal calendar yet: set one up in Finance › Fiscal periods.");
  // "Periods of FY2025-26": that year only; a year the company doesn't have is said with the ones it has.
  const list = year === undefined ? all : all.filter((entry) => entry.calendar.year === year);
  if (!list.length)
    return answered(
      `This company has no fiscal year FY${year}-${String(year! + 1).slice(2)}. Its fiscal years: ${all.map((entry) => fyLabel(entry.calendar)).join(", ")}.`,
    );
  const counts = list.map(({ calendar, periods }) => {
    const by = (status: string) => periods.filter((entry) => entry.status === status).length;
    const parts = [
      by("open") ? `${by("open")} open` : "",
      by("soft_close") ? `${by("soft_close")} soft-closed` : "",
      by("closed") ? `${by("closed")} closed` : "",
    ].filter(Boolean);
    return `${fyLabel(calendar)} (${readableDate(calendar.period_start)} to ${readableDate(calendar.period_end)}, ${calendar.status}): ${
      periods.length
        ? parts.length === 1 && periods.length > 1
          ? `all ${periods.length} ${parts[0]!.replace(/^\d+ /, "")}`
          : parts.join(", ")
        : "no periods generated"
    }`;
  });
  const matching = list.flatMap(({ calendar, periods }) =>
    periods
      .filter((entry) =>
        filter === "open" ? entry.status === "open" : filter === "closed" ? entry.status !== "open" : true,
      )
      .map((period) => ({ calendar, period })),
  );
  // The current year's periods first.
  const current = covering(list, today);
  matching.sort(
    (a, b) =>
      Number(b.calendar.id === current?.calendar.id) - Number(a.calendar.id === current?.calendar.id) ||
      a.period.period_start.localeCompare(b.period.period_start),
  );
  const lead =
    filter === "closed"
      ? matching.length
        ? `${plural(matching.length, "period")} ${matching.length === 1 ? "is" : "are"} closed or soft-closed.`
        : "No period is closed or soft-closed."
      : filter === "open"
        ? matching.length
          ? `${plural(matching.length, "period")} ${matching.length === 1 ? "is" : "are"} open.`
          : "No period is open: nothing can be posted until one is reopened."
        : calendars
          ? `The company has ${plural(list.length, "fiscal year")}, each with its own calendar (Finance › Fiscal periods). The current one is ${covering(list, today) ? fyLabel(covering(list, today)!.calendar) : "none: no fiscal year covers today"}.`
          : year !== undefined
            ? ""
            : "Fiscal periods by year.";
  return answered(
    `${lead ? `${lead} ` : ""}${counts.join("; ")}.`,
    matching.slice(0, limit).map((entry) => periodEvidence(entry.calendar, entry.period)),
    matching.length > limit,
  );
}
