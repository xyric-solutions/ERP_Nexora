import {
  budgetQuerySchema,
  decimal,
  decimalText,
  type AssistantAnswer,
  type AssistantEvidence,
  type BudgetQuery,
  type BudgetReport,
} from "@nexora/contracts";
import type { BankingActorContext } from "../banking/source-repository.js";
import { money, readableDate } from "./actions/fields.js";
import { companyToday, type AssistantSources } from "./records.js";

/**
 * Budget questions (assistant plan, Phase BU, BU1), read through Budget & Planning's own directory,
 * version detail, options and report, with the user's permissions (budget.plan.read for plans and
 * versions, budget.report.read for budget against actual). Rule-based: nothing here goes to Gemini.
 * - One plan or version by its code (BGT-…) or name: state, total, lines by account and the next step.
 * - Budgets by year, and versions by state (waiting for approval, drafts, rejected) or kind.
 * - Budget against actual for a plan, an account, a month or a fiscal year, with what purchase orders
 *   have committed and what is still available (D16: commitments and availability; any fiscal year,
 *   not only the one containing today); accounts over budget; spending on accounts with no budget.
 * - Open commitments by account; budget split by department, project, branch or cost centre.
 * - Transfer, exception and closure requests; the budget control policy; budget models; forecasts.
 */

type Budget = NonNullable<AssistantSources["budget"]>;
type Directory = Awaited<ReturnType<Budget["directory"]>>;
type Version = Directory["versions"][number];
type Plan = Directory["plans"][number];
type Options = Awaited<ReturnType<NonNullable<Budget["options"]>>>;
type Calendar = Options["calendars"][number];
type Row = BudgetReport["rows"][number];

const help = (message: string): AssistantAnswer => ({ status: "help", message, links: [] });
const answered = (
  summary: string,
  evidence: AssistantEvidence[] = [],
  extra: Partial<Extract<AssistantAnswer, { status: "answered" }>> = {},
): AssistantAnswer => ({ status: "answered", summary, evidence, has_more: false, ...extra });
const refused = (error: unknown) =>
  Boolean(error && typeof error === "object" && "status" in error && [401, 403].includes(Number(error.status)));
const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
const list = (names: readonly string[]) =>
  names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
const normal = (question: string) =>
  question
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[.!?]+$/, "")
    .replace(/[‘’]/g, "'");
const an = (word: string) => (/^[aeiou]/i.test(word) ? `an ${word}` : `a ${word}`);
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const big = (value: string) => decimal(value, 8, true);
const text = (value: bigint) => decimalText(value, 8);
/** "1,234.50", with a leading minus for a negative amount. */
const figure = (value: bigint) => `${value < 0n ? "-" : ""}${money(text(value < 0n ? -value : value))}`;
const amount = (currency: string, value: bigint) => `${currency} ${figure(value)}`;
const percent = (part: bigint, whole: bigint) =>
  whole > 0n ? `${(Number((part * 10000n) / whole) / 100).toFixed(1).replace(/\.0$/, "")}%` : "—";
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
const monthLabel = (date: string) => readableDate(date).replace(/^\d+ /, "");
const yearLabel = (calendar: Pick<Calendar, "start" | "end">) =>
  `FY${calendar.start.slice(0, 4)}-${calendar.end.slice(2, 4)}`;
const kindNames: Record<string, string> = {
  baseline: "baseline",
  revision: "revision",
  scenario: "scenario",
  forecast: "forecast",
};
const stateNames: Record<string, string> = {
  draft: "a draft",
  submitted: "waiting for approval",
  approved: "approved",
  rejected: "rejected",
};
const dimensionNames = {
  department: ["department", "departments"],
  project: ["project", "projects"],
  branch: ["branch", "branches"],
  cost_centre: ["cost centre", "cost centres"],
} as const;
type Dimension = keyof typeof dimensionNames;

type Asked =
  | { kind: "version"; code?: string; plan?: string; number?: number }
  | { kind: "list"; state?: Version["state"]; versionKind?: Version["kind"]; mine?: boolean; year?: string }
  | {
      kind: "compare";
      focus: "summary" | "over" | "available" | "budgeted" | "unbudgeted";
      code?: string;
      plan?: string;
      year?: string;
      month?: string;
      subject?: string;
      byAccount?: boolean;
      byMonth?: boolean;
    }
  | { kind: "commitments"; code?: string; year?: string; subject?: string }
  | { kind: "dimension"; dimension: Dimension; code?: string; year?: string }
  | { kind: "requests"; requestKind?: "transfer" | "exception" | "closure"; state?: string }
  | { kind: "policy" }
  | { kind: "models" }
  | { kind: "forecasts"; code?: string; year?: string };

/** Verbs that ask to change something: those are requests (BU2 onwards), not questions. */
const requestVerb =
  /^(?:please |can you |could you |i want to |i'd like to |let's )?(?:create|add|new|make|draft|prepare|submit|send|approve|reject|decline|transfer|move|shift|reallocate|generate|request|raise|close|copy|revise|update|change|edit|set|delete|remove|activate|deactivate|enable|disable|apply|run|import|reconcile)\b/;

const codeOf = (q: string) => /\bbgt-\d{1,6}\b/.exec(q)?.[0]?.toUpperCase();
const numberOf = (q: string) => {
  const found = /\bversion (\d{1,4})\b|\bv(\d{1,4})\b/.exec(q);
  return found ? Number(found[1] ?? found[2]) : undefined;
};
/** "FY2025-26", "fy 2025", "2025-26", "this year", "last year", "next year". */
function yearOf(q: string): string | undefined {
  const fy = /\bfy ?(\d{4})(?:[-/](?:\d{2}|\d{4}))?\b|\b(\d{4})[-/](\d{2})\b(?!-)/.exec(q);
  if (fy) return fy[1] ?? fy[2];
  if (/\b(?:last|previous|prior) (?:fiscal |financial )?year\b/.test(q)) return "last";
  if (/\bnext (?:fiscal |financial )?year\b/.test(q)) return "next";
  if (/\b(?:this|current) (?:fiscal |financial )?year\b|\bthis fy\b|\bytd\b|\byear to date\b/.test(q)) return "this";
  return undefined;
}
/** "October 2026", "oct", "this month", "last month" → a month key the period lookup reads. */
function monthOf(q: string): string | undefined {
  if (/\bthis month\b/.test(q)) return "this";
  if (/\blast month\b|\bprevious month\b/.test(q)) return "last";
  const pattern = new RegExp(
    `\\b(${monthNames.map((name) => `${name.slice(0, 3)}(?:${name.slice(3)})?`).join("|")})\\b(?: (\\d{4}))?`,
  );
  const found = pattern.exec(q);
  if (!found) return undefined;
  // "may" alone is too common a word; it needs a year.
  if (found[1] === "may" && !found[2]) return undefined;
  const index = monthNames.findIndex((name) => name.startsWith(found[1]!.slice(0, 3)));
  return `${found[2] ?? "?"}-${String(index + 1).padStart(2, "0")}`;
}
/** What a question asks about beyond its keywords: "for rent", "on vehicle fuel", "left in gas". */
function subjectOf(q: string): string | undefined {
  const found =
    /\b(?:for|on|of|in|against|under) (?:the |our |an? )?([a-z][a-z0-9 &/'-]{1,60}?)(?: (?:account|budget|line|this year|last year|so far|to date|in [a-z]+ \d{4}|for [a-z]+ \d{4}|for fy ?\d{4}(?:-\d{2})?|in fy ?\d{4}(?:-\d{2})?))*$/.exec(
      q,
    );
  let subject = found?.[1]?.trim();
  if (!subject) return undefined;
  subject = subject
    .replace(/\b(?:budget|budgets|budgeted|spending|spend|actuals?|this year|last year|so far|to date)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (
    !subject ||
    /^(?:finance|accounts?|each account|every account|all accounts?|the company|company|us|we|it|them|bgt-\d+|fy ?\d{4}.*|\d{4}.*|this month|last month|month|year|approval|me|my approval)$/.test(
      subject,
    ) ||
    monthOf(subject) ||
    /^(?:fy|\d)/.test(subject)
  )
    return undefined;
  return subject;
}
/** A plan named by its words: "the operating budget", "fleet budget". */
function planOf(q: string) {
  const plain = q.replace(/\bfy ?\d{4}(?:[-/]\d{2,4})?\b/g, " ").replace(/\s+/g, " ");
  const words = "[a-z][a-z-]*(?: [a-z][a-z-]*){0,2}";
  return (
    new RegExp(`\\b(?:the|our|my) (${words}) budget\\b`).exec(plain)?.[1] ??
    new RegExp(`^(?:show |is |was )?(${words}) budget\\b`).exec(plain)?.[1]
  )?.trim();
}

function kindOf(raw: string): Asked | undefined {
  const q = normal(raw);
  const code = codeOf(q);
  if (!code && !/\bbudget|\bcommitments?\b|\bencumbrances?\b/.test(q)) return undefined;
  if (requestVerb.test(q)) return undefined;
  const year = yearOf(q);
  const month = monthOf(q);
  const scope = { ...(code ? { code } : {}), ...(year ? { year } : {}) };
  if (
    /\bbudget (?:transfer|exception|closure) requests?\b|\bbudget requests?\b|\bbudget (?:transfers|exceptions?)\b|\bcommitment closures?\b|\bbudget closures?\b/.test(
      q,
    )
  )
    return {
      kind: "requests",
      ...(/transfer/.test(q)
        ? { requestKind: "transfer" as const }
        : /exception/.test(q)
          ? { requestKind: "exception" as const }
          : /closure/.test(q)
            ? { requestKind: "closure" as const }
            : {}),
      ...(/\b(?:pending|waiting|open|submitted)\b/.test(q)
        ? { state: "submitted" }
        : /\bapproved\b/.test(q)
          ? { state: "approved" }
          : /\brejected\b/.test(q)
            ? { state: "rejected" }
            : {}),
    };
  if (/\bbudget (?:control|controls|polic(?:y|ies))\b|\bbudget (?:check|checking)\b|\bis budget control\b/.test(q))
    return { kind: "policy" };
  if (/\bbudget models?\b|\bspread (?:models?|templates?)\b|\bbudget templates?\b/.test(q)) return { kind: "models" };
  if (/\bforecasts?\b|\bscenarios?\b/.test(q) && !/\bdepreciation\b/.test(q)) return { kind: "forecasts", ...scope };
  if (/\b(?:open |outstanding |remaining |budget |purchase )?commitments?\b|\bencumbrances?\b|\bcommitted\b/.test(q)) {
    if (/\b(?:vs\.?|versus|against|compared)\b/.test(q) && /\bactuals?\b/.test(q))
      return { kind: "compare", focus: "summary", ...scope, ...(month ? { month } : {}) };
    const subject = subjectOf(q);
    return { kind: "commitments", ...scope, ...(subject ? { subject } : {}) };
  }
  const dimension =
    /\bby (department|project|branch|cost cent(?:re|er))s?\b|\bper (department|project|branch|cost cent(?:re|er))\b|\bfor each (department|project|branch|cost cent(?:re|er))\b/.exec(
      q,
    );
  if (dimension) {
    const word = dimension[1] ?? dimension[2] ?? dimension[3] ?? "";
    return {
      kind: "dimension",
      dimension: (/cost/.test(word) ? "cost_centre" : word) as Dimension,
      ...scope,
    };
  }
  const pendingState: Version["state"] | undefined =
    /\b(?:waiting|pending|awaiting)\b|\bto (?:be )?approve|\bsubmitted\b|\bfor (?:my )?approval\b/.test(q)
      ? "submitted"
      : /\bdrafts?\b|\bunsubmitted\b/.test(q)
        ? "draft"
        : /\brejected\b/.test(q)
          ? "rejected"
          : undefined;
  const subject = subjectOf(q);
  const plan = !code ? planOf(q) : undefined;
  const namedPlan =
    plan &&
    !/\b(?:the|our|a|an|this|that|which|what|my|is|was|how|much|show|list|total|left|remaining|available|over|under)\b/.test(
      plan,
    )
      ? plan
      : undefined;
  const compare = (focus: Extract<Asked, { kind: "compare" }>["focus"]): Asked => ({
    kind: "compare",
    focus,
    ...scope,
    ...(month ? { month } : {}),
    ...(subject && focus !== "over" ? { subject } : {}),
    ...(namedPlan && !subject ? { plan: namedPlan } : {}),
    ...(/\bby account\b|\bper account\b|\beach account\b|\bby line\b/.test(q) ? { byAccount: true } : {}),
    ...(/\bby (?:month|period)\b|\bper (?:month|period)\b|\bmonth by month\b|\bmonthly\b/.test(q)
      ? { byMonth: true }
      : {}),
  });
  if (
    /\bover (?:the )?budget\b|\boverspen[dt]\b|\boverruns?\b|\bexceeded\b|\bexceeding\b|\bover-budget\b|\bbeyond (?:the |their )?budget\b/.test(
      q,
    ) &&
    !pendingState
  )
    return compare("over");
  if (/\bunbudgeted\b|\bwithout (?:a )?budget\b|\bnot budgeted\b|\bno budget\b/.test(q)) return compare("unbudgeted");
  if (
    /\b(?:vs\.?|versus|against|compared (?:to|with))\b/.test(q) ||
    /\butili[sz](?:ation|ed)\b|\bconsumption\b|\bconsumed\b|\bvariance\b|\bperformance\b|\bspent\b|\bspend\b|\bactuals?\b/.test(
      q,
    )
  )
    return compare("summary");
  if (/\b(?:left|remaining|available|availability|unspent|headroom|balance)\b/.test(q)) return compare("available");
  if (
    /\bhow much (?:did|do|have|has) (?:we|you|i) budget(?:ed)?\b|\bbudgeted\b|\bbudget (?:for|on)\b/.test(q) &&
    subject
  )
    return compare("budgeted");
  if (pendingState || /\b(?:baselines?|revisions?)\b/.test(q))
    return {
      kind: "list",
      ...(pendingState ? { state: pendingState } : {}),
      ...(/\bbaselines?\b/.test(q) ? { versionKind: "baseline" as const } : {}),
      ...(/\brevisions?\b/.test(q) ? { versionKind: "revision" as const } : {}),
      ...(/\b(?:my|me)\b/.test(q) ? { mine: true } : {}),
      ...(year ? { year } : {}),
    };
  if (code || (namedPlan && /\b(?:approved|status|state|total|show|what is|what was|how much)\b/.test(q)))
    return {
      kind: "version",
      ...(code ? { code } : {}),
      ...(namedPlan && !code ? { plan: namedPlan } : {}),
      ...(numberOf(q) ? { number: numberOf(q)! } : {}),
    };
  if (
    /^(?:show |list |what are |which are |see |view )?(?:all |our |the )?(?:budgets?|budget (?:plans?|versions?))(?: (?:do we have|we have|in (?:this|the) company|for (?:this|last|next) year|for fy ?\d{4}(?:-\d{2})?))?$/.test(
      q,
    ) ||
    /^how many budgets?\b/.test(q)
  )
    return { kind: "list", ...(year ? { year } : {}) };
  if (subject && /\bbudget\b/.test(q) && /^(?:what(?:'s| is| was)|how much|show)\b/.test(q)) return compare("budgeted");
  // "budget for October 2026": the month's budget and spending.
  if (month && /\bbudget\b/.test(q)) return compare("budgeted");
  // "what was the FY2025-26 budget": that year's budgets.
  if (year && /\bbudgets?\b/.test(q)) return { kind: "list", year };
  return undefined;
}

export function isBudgetQuestion(question: string) {
  return Boolean(kindOf(question));
}

export async function answerBudgetQuestion(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  question: string,
): Promise<AssistantAnswer | undefined> {
  const asked = kindOf(question);
  const budget = sources.budget;
  if (!asked || !budget?.detail || !budget.options) return undefined;
  const reads = context.actor.permissions;
  if (!reads.includes("budget.plan.read"))
    return help(
      "Budgets are read with budget.plan.read, which you don't have in this company. Ask an administrator for Budget & Planning access.",
    );
  try {
    const today = await companyToday(sources, context, company);
    const query = (extra: Partial<BudgetQuery> = {}) =>
      budgetQuerySchema.parse({ company_id: company, limit: 100, ...extra });
    const [directory, options] = await Promise.all([
      budget.directory(context, query()),
      budget.options(context, query({ limit: 1 })),
    ]);
    const book = new Book(directory, options, today);
    switch (asked.kind) {
      case "version":
        return await versionAnswer(budget, context, company, book, asked);
      case "list":
        return listAnswer(book, context, asked);
      case "requests":
        return requestsAnswer(book, asked);
      case "policy":
        return policyAnswer(book);
      case "models":
        return modelsAnswer(book);
      case "forecasts":
        return forecastAnswer(budget, context, company, book, asked);
      case "dimension":
        return await dimensionAnswer(budget, context, company, book, asked);
      default:
        break;
    }
    const reports = sources.budgetReports;
    if (!reports?.report) return undefined;
    if (!reads.includes("budget.report.read"))
      return help(
        "Budget against actual is read with budget.report.read, which you don't have in this company. Ask an administrator for Budget reports access.",
      );
    const load = (version: Version, extra: Partial<BudgetQuery> = {}) =>
      fullReport((actor, q) => reports.report!(actor, q), context, query({ version_id: version.id, ...extra }));
    if (asked.kind === "commitments") return await commitmentsAnswer(book, load, asked);
    return await compareAnswer(book, load, asked);
  } catch (error) {
    if (refused(error))
      return help(
        "Budget & Planning refused this read for your account in this company. Ask an administrator for access.",
      );
    throw error;
  }
}

/** The company's plans, versions and calendars, and which version stands for each plan. */
class Book {
  readonly currency: string;
  constructor(
    readonly directory: Directory,
    readonly options: Options,
    readonly today: string,
  ) {
    this.currency = options.currency;
  }
  calendar(id: string) {
    return this.options.calendars.find((calendar) => calendar.id === id);
  }
  planOf(version: Pick<Version, "plan_id">) {
    return this.directory.plans.find((plan) => plan.id === version.plan_id);
  }
  versionsOf(plan: Plan) {
    return this.directory.versions.filter((version) => version.plan_id === plan.id).sort((a, b) => b.number - a.number);
  }
  /** The version a plan is measured by: the control version, else its latest approved baseline or revision. */
  standing(plan: Plan) {
    const policy = this.directory.policies.find(
      (row) => row.fiscal_calendar_id === plan.fiscal_calendar_id && row.enabled,
    );
    const versions = this.versionsOf(plan);
    return (
      (policy && versions.find((version) => version.id === policy.control_version_id)) ??
      versions.find((version) => version.state === "approved" && ["baseline", "revision"].includes(version.kind))
    );
  }
  /** The fiscal calendar a question means: a named year, last/next year, else the one containing today. */
  calendarFor(year: string | undefined): Calendar | undefined {
    const calendars = [...this.options.calendars].sort((a, b) => a.start.localeCompare(b.start));
    const current =
      calendars.find((calendar) => calendar.start <= this.today && calendar.end >= this.today) ?? calendars.at(-1);
    if (!year || year === "this") return current;
    const index = current ? calendars.indexOf(current) : -1;
    if (year === "last") return index > 0 ? calendars[index - 1] : undefined;
    if (year === "next") return index >= 0 ? calendars[index + 1] : undefined;
    return calendars.find((calendar) => calendar.start.startsWith(year)) ?? undefined;
  }
  yearName(year: string | undefined) {
    return year === "last" ? "last year" : year === "next" ? "next year" : year ? `FY${year}` : "this year";
  }
  plansIn(calendar: Calendar | undefined) {
    return calendar ? this.directory.plans.filter((plan) => plan.fiscal_calendar_id === calendar.id) : [];
  }
  byCode(code: string) {
    return this.directory.plans.find((plan) => plan.code.toUpperCase() === code);
  }
  /** Plans whose name carries the words ("operating", "fleet"), preferring the year asked or this one. */
  byName(words: string, year?: string) {
    const wanted = words
      .replace(/^(?:the|our) /, "")
      .replace(/\b(?:budget|plan)\b/g, "")
      .trim();
    if (!wanted) return [];
    const matches = this.directory.plans.filter((plan) => plan.name.toLowerCase().includes(wanted));
    const calendar = this.calendarFor(year);
    const inYear = matches.filter((plan) => plan.fiscal_calendar_id === calendar?.id);
    return inYear.length ? inYear : matches;
  }
  approverName(id: string | null) {
    if (!id) return undefined;
    return this.options.approvers.find((approver) => approver.id === id)?.name ?? "another user";
  }
  evidence(version: Version, detail: string): AssistantEvidence {
    return { source: "budget-version", record_id: version.id, label: version.plan_code, detail };
  }
}

/** Every row of one version's report: Budget pages it 100 rows at a time. */
async function fullReport(
  report: NonNullable<NonNullable<AssistantSources["budgetReports"]>["report"]>,
  context: BankingActorContext,
  query: BudgetQuery,
): Promise<BudgetReport> {
  const first = await report(context, { ...query, limit: 100, offset: 0 });
  const rows = [...first.rows];
  const commitments = [...first.commitments];
  for (let offset = 100; offset < Math.max(first.total, first.commitment_total) && offset < 5000; offset += 100) {
    const page = await report(context, { ...query, limit: 100, offset });
    if (offset < first.total) rows.push(...page.rows);
    if (offset < first.commitment_total) commitments.push(...page.commitments);
  }
  return { ...first, rows, commitments };
}

type Totals = { budget: bigint; toDate: bigint; actual: bigint; commitment: bigint; available: bigint };
const zero = (): Totals => ({ budget: 0n, toDate: 0n, actual: 0n, commitment: 0n, available: 0n });
const spending = (row: Row) => ["expense", "asset"].includes(row.account_type);
function addRow(totals: Totals, row: Row, asOf: string) {
  const budget = big(row.budget) + big(row.transfers);
  totals.budget += budget;
  if (row.period_start <= asOf) totals.toDate += budget;
  totals.actual += big(row.actual);
  totals.commitment += big(row.commitment);
  totals.available += big(row.available);
}
function byAccount(rows: readonly Row[], asOf: string) {
  const accounts = new Map<string, { code: string; name: string; totals: Totals }>();
  for (const row of rows) {
    const entry = accounts.get(row.account_id) ?? { code: row.account_code, name: row.account_name, totals: zero() };
    addRow(entry.totals, row, asOf);
    accounts.set(row.account_id, entry);
  }
  return [...accounts.values()].sort((a, b) => a.code.localeCompare(b.code));
}

async function versionAnswer(
  budget: Budget,
  context: BankingActorContext,
  company: string,
  book: Book,
  asked: Extract<Asked, { kind: "version" }>,
) {
  const plans = asked.code
    ? [book.byCode(asked.code)].filter((plan) => plan !== undefined)
    : book.byName(asked.plan ?? "");
  if (!plans.length)
    return asked.code ? help(`I couldn't find a budget ${asked.code}. Ask "show our budgets" to see them.`) : undefined;
  if (plans.length > 1)
    return help(
      `Several budgets match "${asked.plan}": ${list(plans.map((plan) => `${plan.code} ${plan.name}`))}. Name one by its code.`,
    );
  const plan = plans[0]!;
  const versions = book.versionsOf(plan);
  const version = asked.number ? versions.find((row) => row.number === asked.number) : versions[0];
  if (!version)
    return help(
      asked.number
        ? `${plan.code} has no version ${asked.number}: it has ${list(versions.map((row) => `version ${row.number}`))}.`
        : `${plan.code} ${plan.name} has no version yet. One is added in Budget & Planning › Budget Entry.`,
    );
  const detail = await budget.detail!(context, company, version.id);
  const calendar = book.calendar(version.fiscal_calendar_id);
  const lines = detail.lines
    .map((line) => ({
      line,
      total: line.allocations.reduce((sum, allocation) => sum + big(allocation.amount), 0n),
    }))
    .sort((a, b) => a.line.account_code.localeCompare(b.line.account_code));
  const total = big(version.total);
  const maker = version.created_by === context.actor.userId ? "you" : "another user";
  const approver = book.approverName(version.approver_id);
  const next =
    version.state === "draft"
      ? ` It was prepared by ${maker} and hasn't been submitted for approval yet.`
      : version.state === "rejected"
        ? ` It was rejected${approver ? ` by ${approver}` : ""}; it can be corrected and submitted again.`
        : version.state === "submitted"
          ? ` It is waiting for ${version.approver_id === context.actor.userId ? "your" : `${approver ?? "the assigned reviewer"}'s`} approval.`
          : ` It was approved${approver ? ` by ${approver}` : ""}.`;
  const control = book.directory.policies.find((policy) => policy.control_version_id === version.id && policy.enabled);
  const controlLine = control
    ? ` Purchases are checked against it (${control.mode === "block" ? "blocked" : control.mode === "approval" ? "sent for approval" : "warned"} over budget, from ${readableDate(control.effective_date)}).`
    : "";
  const others = versions.length > 1 ? ` ${plan.code} has ${plural(versions.length, "version")}.` : "";
  const ask =
    version.state === "approved" && ["baseline", "revision"].includes(version.kind)
      ? ` Ask "budget vs actual for ${plan.code}" to compare it with spending.`
      : "";
  const year = calendar && !plan.name.includes(yearLabel(calendar)) ? ` (${yearLabel(calendar)})` : "";
  const standing =
    version.state === "submitted"
      ? `${an(kindNames[version.kind] ?? version.kind)} waiting for approval`
      : version.state === "draft"
        ? `a draft ${kindNames[version.kind] ?? version.kind}`
        : `${an(version.state)} ${kindNames[version.kind] ?? version.kind}`;
  const summary = `${plan.code} ${plan.name}${year}, version ${version.number} "${version.name}", is ${standing}: ${amount(version.currency, total)} over ${plural(lines.length, "account")}.${next}${controlLine}${others}${ask}`;
  return answered(
    summary,
    [
      book.evidence(
        version,
        `${version.name} · ${capital(stateNames[version.state] ?? version.state)} · ${amount(version.currency, total)}`,
      ),
    ],
    lines.length
      ? {
          table: {
            caption: `${plan.code} version ${version.number} by account (${version.currency})`,
            columns: ["Account", "Budget", "Share"],
            rows: lines
              .slice(0, 50)
              .map(({ line, total: value }) => [
                `${line.account_code} ${line.account_name}`,
                figure(value),
                percent(value, total),
              ]),
            total: ["Total", figure(total), total > 0n ? "100%" : "—"],
          },
          has_more: lines.length > 50,
        }
      : {},
  );
}

function listAnswer(book: Book, context: BankingActorContext, asked: Extract<Asked, { kind: "list" }>) {
  const calendar = asked.year ? book.calendarFor(asked.year) : undefined;
  if (asked.year && !calendar) return help(`There is no fiscal year for ${book.yearName(asked.year)} in this company.`);
  let versions = book.directory.versions.filter(
    (version) =>
      (!calendar || version.fiscal_calendar_id === calendar.id) &&
      (!asked.versionKind || version.kind === asked.versionKind),
  );
  const states = asked.state;
  if (states) versions = versions.filter((version) => version.state === states);
  if (asked.mine && states === "submitted")
    versions = versions.filter((version) => version.approver_id === context.actor.userId);
  const scope = calendar ? ` for ${yearLabel(calendar)}` : "";
  const noun = asked.versionKind ? `${asked.versionKind} versions` : "budget versions";
  if (!versions.length) {
    if (!states) return answered(`There are no ${noun}${scope} yet.`);
    const what =
      states === "submitted"
        ? asked.mine
          ? "No budget version is waiting for your approval"
          : "No budget version is waiting for approval"
        : states === "draft"
          ? "There are no draft budget versions"
          : "No budget version has been rejected";
    return answered(
      `${what}${scope}. ${plural(book.directory.versions.length, "budget version")} in total: ${list(
        Object.entries(
          book.directory.versions.reduce<Record<string, number>>((counts, version) => {
            counts[version.state] = (counts[version.state] ?? 0) + 1;
            return counts;
          }, {}),
        ).map(([state, count]) => `${count} ${state === "submitted" ? "waiting for approval" : state}`),
      )}.`,
    );
  }
  // Plans nobody has budgeted yet are listed too, so the table shows every plan the summary counts.
  const bare =
    !states && !asked.year && !asked.versionKind
      ? book.directory.plans.filter((plan) => !book.versionsOf(plan).length)
      : [];
  const what = states
    ? states === "submitted"
      ? `${plural(versions.length, "budget version")} ${versions.length === 1 ? "is" : "are"} waiting for ${asked.mine ? "your " : ""}approval${scope}`
      : `${plural(versions.length, `${states} budget version`)}${scope}`
    : !asked.year && !asked.versionKind
      ? `${plural(book.directory.plans.length, "budget plan")} and ${plural(versions.length, "version")}${bare.length ? ` (${list(bare.map((plan) => plan.code))} ${bare.length === 1 ? "has" : "have"} no version yet, so no amount)` : ""}`
      : `${plural(versions.length, asked.versionKind ? `${asked.versionKind} version` : "budget version")}${scope}`;
  const rows = [...versions].sort((a, b) => a.plan_code.localeCompare(b.plan_code) || b.number - a.number);
  const lines = rows.slice(0, 50).map((version) => {
    const calendarOf = book.calendar(version.fiscal_calendar_id);
    const who =
      version.state === "submitted"
        ? version.approver_id === context.actor.userId
          ? "you"
          : (book.approverName(version.approver_id) ?? "—")
        : "—";
    return [
      `${version.plan_code} ${version.plan_name}`,
      calendarOf ? yearLabel(calendarOf) : "—",
      `${version.number} ${capital(kindNames[version.kind] ?? version.kind)}`,
      capital(stateNames[version.state] ?? version.state),
      figure(big(version.total)),
      ...(states === "submitted" ? [who] : []),
    ];
  });
  const hint =
    states === "submitted"
      ? ""
      : ` Ask "budget vs actual${calendar ? ` for ${yearLabel(calendar)}` : ""}" to compare the approved ones with spending, or name one (e.g. "${rows[0]!.plan_code}") for its accounts.`;
  // Test report 2026-12-10: the versions listed are also totalled, per currency (never one page of them).
  const totals = new Map<string, bigint>();
  for (const version of versions)
    totals.set(version.currency, (totals.get(version.currency) ?? 0n) + big(version.total));
  const together =
    versions.length > 1
      ? ` Together they total ${[...totals].map(([currency, value]) => amount(currency, value)).join(" and ")}${new Set(versions.map((version) => version.plan_code)).size < versions.length ? " (this adds every version listed, so a plan with several versions is counted more than once)" : ""}.`
      : "";
  return answered(
    `${capital(what)}.${together}${hint}`,
    rows
      .slice(0, 20)
      .map((version) =>
        book.evidence(
          version,
          `${version.name} · ${capital(stateNames[version.state] ?? version.state)} · ${amount(version.currency, big(version.total))}`,
        ),
      ),
    {
      table: {
        caption: `Budget versions (${book.currency})`,
        columns: ["Plan", "Year", "Version", "State", "Total", ...(states === "submitted" ? ["Reviewer"] : [])],
        rows: [
          ...lines,
          ...bare.slice(0, Math.max(0, 50 - lines.length)).map((plan) => {
            const calendarOf = book.calendar(plan.fiscal_calendar_id);
            return [`${plan.code} ${plan.name}`, calendarOf ? yearLabel(calendarOf) : "—", "No version yet", "—", "—"];
          }),
        ],
      },
      has_more: rows.length > 50 || book.directory.total > book.directory.versions.length,
    },
  );
}

function requestsAnswer(book: Book, asked: Extract<Asked, { kind: "requests" }>) {
  const noun = asked.requestKind
    ? { transfer: "budget transfer", exception: "budget exception", closure: "commitment closure" }[asked.requestKind]
    : "budget";
  const requests = book.directory.requests.filter(
    (request) =>
      (!asked.requestKind || request.kind === asked.requestKind) && (!asked.state || request.state === asked.state),
  );
  const state = asked.state === "submitted" ? " waiting for approval" : asked.state ? ` ${asked.state}` : "";
  if (!requests.length)
    return answered(
      `There are no ${noun} requests${state}${asked.requestKind ? "" : " (transfers, exceptions or commitment closures)"}${book.directory.request_total ? `; ${plural(book.directory.request_total, "budget request")} in total` : ""}.`,
    );
  return answered(`${plural(requests.length, `${noun} request`)}${state}.`, [], {
    table: {
      caption: "Budget requests",
      columns: ["Request", "Kind", "State", "Raised", "Reason"],
      rows: requests
        .slice(0, 50)
        .map((request) => [
          request.code,
          capital(request.kind),
          request.state === "submitted" ? "Waiting for approval" : capital(request.state),
          readableDate(request.created_at.slice(0, 10)),
          request.reason.slice(0, 120) || "—",
        ]),
    },
    has_more: requests.length > 50 || book.directory.request_total > book.directory.requests.length,
  });
}

function policyAnswer(book: Book) {
  const policies = book.directory.policies;
  if (!policies.length)
    return answered(
      "Budget control isn't switched on for any fiscal year: purchase orders and bills are not checked against a budget. It is set in Budget & Planning › Controls, against an approved baseline or revision, by a user who can activate budgets.",
    );
  const lines = policies.map((policy) => {
    const calendar = book.calendar(policy.fiscal_calendar_id);
    const version = book.directory.versions.find((row) => row.id === policy.control_version_id);
    const mode =
      policy.mode === "block"
        ? "purchases over budget are blocked"
        : policy.mode === "approval"
          ? "purchases over budget need an exception approved"
          : "purchases over budget are warned";
    return `${calendar ? yearLabel(calendar) : "A fiscal year"}: ${policy.enabled ? `on from ${readableDate(policy.effective_date)}, against ${version ? `${version.plan_code} version ${version.number}` : "an approved version"}; ${mode}, with a warning at ${Number(policy.warn_percent)}% used` : "switched off"}.`;
  });
  return answered(`Budget control: ${lines.join(" ")}`);
}

function modelsAnswer(book: Book) {
  const models = book.directory.models;
  if (!models.length)
    return answered(
      "There are no budget models yet. A model spreads an annual amount per account over the twelve months by weights, and is applied to a draft version in Budget & Planning › Models.",
    );
  return answered(`${plural(book.directory.model_total, "budget model")}.`, [], {
    table: {
      caption: `Budget models (${book.currency})`,
      columns: ["Model", "Name", "Accounts", "Annual amount", "Active"],
      rows: models
        .slice(0, 50)
        .map((model) => [
          model.code,
          model.name,
          String(model.lines.length),
          figure(model.lines.reduce((sum, line) => sum + big(line.amount), 0n)),
          model.active ? "Yes" : "No",
        ]),
    },
    has_more: book.directory.model_total > models.length,
  });
}

async function forecastAnswer(
  budget: Budget,
  context: BankingActorContext,
  company: string,
  book: Book,
  asked: Extract<Asked, { kind: "forecasts" }>,
) {
  const calendar = asked.year ? book.calendarFor(asked.year) : undefined;
  const plan = asked.code ? book.byCode(asked.code) : undefined;
  if (asked.code && !plan) return help(`I couldn't find a budget ${asked.code}. Ask "show our budgets" to see them.`);
  const forecasts = book.directory.versions.filter(
    (version) =>
      ["forecast", "scenario"].includes(version.kind) &&
      (!plan || version.plan_id === plan.id) &&
      (!calendar || version.fiscal_calendar_id === calendar.id),
  );
  const source = plan ? book.standing(plan) : undefined;
  if (!forecasts.length)
    return answered(
      `There ${plan ? `is no forecast or scenario for ${plan.code}` : "are no budget forecasts or scenarios"} yet. In Budget & Planning a forecast is generated from an approved version (copying it, or from actual spending with a growth rate), then submitted for approval like a budget.${source ? ` ${plan!.code}'s approved version is version ${source.number}.` : ""}`,
    );
  const rows: string[][] = [];
  for (const version of forecasts.slice(0, 10)) {
    const detail = await budget.detail!(context, company, version.id);
    const parent = version.parent_id ? book.directory.versions.find((row) => row.id === version.parent_id) : undefined;
    const outcome = detail.forecast_summary;
    rows.push([
      `${version.plan_code} v${version.number} ${capital(version.kind)}`,
      capital(stateNames[version.state] ?? version.state),
      parent ? figure(big(parent.total)) : "—",
      figure(big(version.total)),
      outcome ? figure(big(outcome.actual)) : "—",
      outcome ? figure(big(outcome.eac)) : "—",
    ]);
  }
  return answered(
    `${plural(forecasts.length, "forecast or scenario", "forecasts and scenarios")}. "At completion" is actual spending to the cut-off plus the forecast for the months after it.`,
    forecasts
      .slice(0, 10)
      .map((version) =>
        book.evidence(
          version,
          `${version.name} · ${capital(version.kind)} · ${amount(version.currency, big(version.total))}`,
        ),
      ),
    {
      table: {
        caption: `Forecasts against their budget (${book.currency})`,
        columns: ["Version", "State", "Budget", "Forecast", "Actual to cut-off", "At completion"],
        rows,
      },
      has_more: forecasts.length > 10,
    },
  );
}

async function dimensionAnswer(
  budget: Budget,
  context: BankingActorContext,
  company: string,
  book: Book,
  asked: Extract<Asked, { kind: "dimension" }>,
) {
  const [one, many] = dimensionNames[asked.dimension];
  const plans = targetPlans(book, asked.code, undefined, asked.year);
  if ("message" in plans) return plans.message;
  const versions = plans.versions;
  const groups = new Map<string, bigint>();
  let total = 0n;
  for (const version of versions) {
    const detail = await budget.detail!(context, company, version.id);
    for (const line of detail.lines) {
      const key = line.dimensions[asked.dimension] ?? "";
      const value = line.allocations.reduce((sum, allocation) => sum + big(allocation.amount), 0n);
      groups.set(key, (groups.get(key) ?? 0n) + value);
      total += value;
    }
  }
  const names = versions.map((version) => version.plan_code);
  if (![...groups.keys()].some(Boolean))
    return answered(
      `No budget line in ${list(names)} is split by ${one}: every allocation covers the whole company. Spending can still be compared by account (ask "budget vs actual by account").`,
    );
  const refs: readonly { id: string; code: string; name: string }[] =
    asked.dimension === "department"
      ? book.options.departments
      : asked.dimension === "project"
        ? book.options.projects
        : asked.dimension === "branch"
          ? book.options.branches
          : book.options.cost_centres;
  const rows = [...groups.entries()]
    .sort((a, b) => (b[1] > a[1] ? 1 : b[1] < a[1] ? -1 : 0))
    .map(([key, value]) => {
      const ref = refs.find((row) => row.id === key);
      return [
        key ? (ref ? `${ref.code} ${ref.name}` : key) : `No ${one} (company-wide)`,
        figure(value),
        percent(value, total),
      ];
    });
  return answered(`Budget in ${list(names)} by ${one}.`, [], {
    table: {
      caption: `Budget by ${one} (${book.currency})`,
      columns: [capital(one), "Budget", "Share"],
      rows: rows.slice(0, 50),
      total: ["Total", figure(total), "100%"],
    },
    has_more: rows.length > 50 && many.length > 0,
  });
}

/** The plans a question is about, each with the version it is measured by. */
function targetPlans(
  book: Book,
  code: string | undefined,
  planWords: string | undefined,
  year: string | undefined,
): { versions: Version[]; calendar?: Calendar; pending: Plan[] } | { message: AssistantAnswer } {
  let plans: Plan[];
  let calendar: Calendar | undefined;
  if (code) {
    const plan = book.byCode(code);
    if (!plan) return { message: help(`I couldn't find a budget ${code}. Ask "show our budgets" to see them.`) };
    plans = [plan];
    calendar = book.calendar(plan.fiscal_calendar_id);
  } else if (planWords) {
    plans = book.byName(planWords, year);
    if (!plans.length) {
      calendar = book.calendarFor(year);
      plans = book.plansIn(calendar);
    } else calendar = book.calendar(plans[0]!.fiscal_calendar_id);
  } else {
    calendar = book.calendarFor(year);
    if (!calendar) return { message: help(`There is no fiscal year for ${book.yearName(year)} in this company.`) };
    plans = book.plansIn(calendar);
  }
  if (!plans.length)
    return {
      message: answered(
        `There is no budget plan for ${calendar ? yearLabel(calendar) : book.yearName(year)}.${
          book.directory.plans.length
            ? ` Budgets exist for ${list([
                ...new Set(
                  book.directory.plans
                    .map((plan) => book.calendar(plan.fiscal_calendar_id))
                    .filter((row) => row !== undefined)
                    .map(yearLabel),
                ),
              ])}.`
            : ""
        }`,
      ),
    };
  const versions: Version[] = [];
  const pending: Plan[] = [];
  for (const plan of plans) {
    const version = book.standing(plan);
    if (version) versions.push(version);
    else pending.push(plan);
  }
  if (!versions.length)
    return {
      message: answered(
        `${list(plans.map((plan) => `${plan.code} ${plan.name}`))} ${plans.length === 1 ? "has" : "have"} no approved budget yet, so there is nothing to compare spending with.`,
      ),
    };
  return { versions, ...(calendar ? { calendar } : {}), pending };
}

type Loader = (version: Version, extra?: Partial<BudgetQuery>) => Promise<BudgetReport>;

/** The period a month names within a fiscal calendar ("October", "this month"). */
function periodFor(book: Book, calendar: Calendar | undefined, month: string) {
  const periods = book.options.periods.filter((period) => !calendar || period.fiscal_calendar_id === calendar.id);
  let date: string | undefined;
  if (month === "this") date = book.today;
  else if (month === "last") {
    const now = new Date(`${book.today.slice(0, 7)}-01T00:00:00Z`);
    now.setUTCMonth(now.getUTCMonth() - 1);
    date = now.toISOString().slice(0, 10);
  }
  if (date) return periods.find((period) => period.start <= date! && period.end >= date!);
  const [year, number] = month.split("-");
  return periods.find(
    (period) => period.start.slice(5, 7) === number && (year === "?" || period.start.startsWith(year!)),
  );
}

async function compareAnswer(book: Book, load: Loader, asked: Extract<Asked, { kind: "compare" }>) {
  const target = targetPlans(book, asked.code, asked.plan, asked.year);
  if ("message" in target) return target.message;
  const { versions, calendar, pending } = target;
  const period = asked.month ? periodFor(book, calendar, asked.month) : undefined;
  if (asked.month && !period)
    return help(
      `${asked.month === "this" ? "This month" : asked.month === "last" ? "Last month" : capital(monthNames[Number(asked.month.split("-")[1]) - 1]!)} isn't a period of ${calendar ? yearLabel(calendar) : "the budget's fiscal year"}.`,
    );
  if (period && period.start > book.today && asked.focus !== "budgeted" && asked.focus !== "available")
    return help(`${monthLabel(period.start)} hasn't started yet, so there is no spending to compare.`);
  // A past year is measured to its end; the current one to today.
  const yearEnd = calendar?.end ?? book.today;
  const asOf = period
    ? period.end < book.today
      ? period.end
      : book.today
    : yearEnd < book.today
      ? yearEnd
      : book.today;
  const extra: Partial<BudgetQuery> = { as_of: asOf, ...(period ? { period_id: period.id } : {}) };
  const reports = await Promise.all(versions.map(async (version) => ({ version, report: await load(version, extra) })));
  const when = period ? monthLabel(period.start) : calendar ? yearLabel(calendar) : "this year";
  const ended = !period && asOf >= yearEnd;
  const toDate = period ? "" : asOf < yearEnd ? ` to ${readableDate(asOf)}` : "";
  const currency = reports[0]!.report.currency;
  const money = (value: bigint) => amount(currency, value);
  const pendingLine = pending.length
    ? ` ${list(pending.map((plan) => plan.code))} ${pending.length === 1 ? "has" : "have"} no approved version and ${pending.length === 1 ? "is" : "are"} left out.`
    : "";
  const issues = [...new Set(reports.flatMap(({ report }) => report.issues))].filter(
    (issue) => !/^Select a budget version/.test(issue),
  );
  const issueLine = issues.length ? ` Budget notes: ${issues.join(" ")}` : "";

  // One account: "budget vs actual for rent", "how much is left for vehicle fuel".
  if (asked.subject) {
    const wanted = asked.subject.toLowerCase();
    const matches = new Map<string, { code: string; name: string }>();
    for (const { report } of reports)
      for (const row of report.rows)
        if (
          !row.unbudgeted &&
          (row.account_code === wanted ||
            row.account_name.toLowerCase() === wanted ||
            row.account_name.toLowerCase().includes(wanted))
        )
          matches.set(row.account_id, { code: row.account_code, name: row.account_name });
    const exact = [...matches.entries()].filter(
      ([, account]) => account.name.toLowerCase() === wanted || account.code === wanted,
    );
    const chosen = exact.length === 1 ? exact : [...matches.entries()];
    if (!chosen.length) {
      const spent = reports.flatMap(({ report }) =>
        report.rows.filter((row) => row.unbudgeted && row.account_name.toLowerCase().includes(wanted)),
      );
      if (spent.length) {
        const actual = spent.reduce((sum, row) => sum + big(row.actual), 0n);
        return answered(
          `${spent[0]!.account_code} ${spent[0]!.account_name} has no budget in ${list(versions.map((version) => version.plan_code))} for ${when}; ${money(actual)} was spent on it${toDate}.`,
        );
      }
      return help(
        `No account matching "${asked.subject}" is budgeted in ${list(versions.map((version) => version.plan_code))} for ${when}. Ask "${versions[0]!.plan_code}" to see its accounts.`,
      );
    }
    if (chosen.length > 1)
      return help(
        `Several budgeted accounts match "${asked.subject}": ${list(chosen.map(([, account]) => `${account.code} ${account.name}`))}. Name one.`,
      );
    const [accountId, account] = chosen[0]!;
    const lines: string[] = [];
    const months = new Map<string, Totals>();
    const total = zero();
    const holding = reports.filter(({ report }) =>
      report.rows.some((row) => row.account_id === accountId && !row.unbudgeted),
    );
    for (const { version, report } of holding) {
      const rows = report.rows.filter((row) => row.account_id === accountId && !row.unbudgeted);
      const totals = zero();
      for (const row of rows) {
        addRow(totals, row, asOf);
        addRow(total, row, asOf);
        const month = months.get(row.period_start) ?? zero();
        addRow(month, row, asOf);
        months.set(row.period_start, month);
      }
      lines.push(
        describeTotals(totals, money, {
          period: Boolean(period),
          ended,
          toDate,
          focus: asked.focus,
          label: holding.length > 1 ? version.plan_code : undefined,
        }),
      );
    }
    const head = `${account.code} ${account.name}, ${when}${toDate}: `;
    const table =
      !period && months.size > 1
        ? {
            table: {
              caption: `${account.code} ${account.name} by month (${currency})`,
              columns: ["Month", "Budget", "Actual", "Committed", "Available"],
              rows: [...months.entries()]
                .sort((a, b) => a[0].localeCompare(b[0]))
                .map(([start, totals]) => [
                  monthLabel(start),
                  figure(totals.budget),
                  figure(totals.actual),
                  figure(totals.commitment),
                  figure(totals.available),
                ]),
              total: [
                "Total",
                figure(total.budget),
                figure(total.actual),
                figure(total.commitment),
                figure(total.available),
              ],
            },
          }
        : {};
    return answered(
      `${head}${lines.join(" ")}${holding.length > 1 ? ` It is budgeted in more than one plan, so its spending counts in each.` : ""}`,
      holding.map(({ version }) => book.evidence(version, `${version.name} · ${account.code} ${account.name}`)),
      table,
    );
  }

  // Spending on accounts with no budget.
  if (asked.focus === "unbudgeted") {
    const rows = new Map<string, { code: string; name: string; actual: bigint }>();
    const budgeted = new Set(
      reports.flatMap(({ report }) => report.rows.filter((row) => !row.unbudgeted).map((row) => row.account_id)),
    );
    for (const { report } of reports.slice(0, 1))
      for (const row of report.rows.filter((row) => row.unbudgeted && spending(row) && !budgeted.has(row.account_id))) {
        const entry = rows.get(row.account_id) ?? { code: row.account_code, name: row.account_name, actual: 0n };
        entry.actual += big(row.actual);
        rows.set(row.account_id, entry);
      }
    const spent = [...rows.values()].filter((row) => row.actual !== 0n).sort((a, b) => (b.actual > a.actual ? 1 : -1));
    if (!spent.length)
      return answered(
        `Every account spent on in ${when}${toDate} has a budget in ${list(versions.map((version) => version.plan_code))}.`,
      );
    const total = spent.reduce((sum, row) => sum + row.actual, 0n);
    return answered(
      `${plural(spent.length, "account")} with spending in ${when}${toDate} ${spent.length === 1 ? "has" : "have"} no budget in ${list(versions.map((version) => version.plan_code))}: ${money(total)} in total.`,
      versions.map((version) => book.evidence(version, `${version.name} · ${capital(version.kind)}`)),
      {
        table: {
          caption: `Spending without a budget, ${when} (${currency})`,
          columns: ["Account", "Actual"],
          rows: spent.slice(0, 50).map((row) => [`${row.code} ${row.name}`, figure(row.actual)]),
          total: ["Total", figure(total)],
        },
        has_more: spent.length > 50,
      },
    );
  }

  // Accounts over budget: spending beyond the budget to date, or committed beyond the year's budget.
  if (asked.focus === "over") {
    const over: { plan: string; code: string; name: string; totals: Totals; reason: "spent" | "committed" }[] = [];
    for (const { version, report } of reports)
      for (const account of byAccount(
        report.rows.filter((row) => !row.unbudgeted && spending(row)),
        asOf,
      )) {
        const { totals } = account;
        if (totals.actual > (period ? totals.budget : totals.toDate))
          over.push({ plan: version.plan_code, code: account.code, name: account.name, totals, reason: "spent" });
        else if (totals.available < 0n)
          over.push({ plan: version.plan_code, code: account.code, name: account.name, totals, reason: "committed" });
      }
    if (!over.length)
      return answered(
        `No budgeted account is over budget in ${list(versions.map((version) => version.plan_code))} for ${when}${toDate}: spending is within the budget to date, and spending plus open purchase commitments within the ${period ? "month's" : "year's"} budget.${pendingLine}${issueLine}`,
        versions.map((version) => book.evidence(version, `${version.name} · ${capital(version.kind)}`)),
      );
    const spent = over.filter((row) => row.reason === "spent").length;
    const committed = over.length - spent;
    return answered(
      `${plural(over.length, "budgeted account")} ${over.length === 1 ? "is" : "are"} over budget for ${when}${toDate}${spent ? `: ${spent} spent more than ${period ? "the month's" : "the"} budget${period ? "" : " to date"}` : ""}${committed ? `${spent ? ", and" : ":"} ${committed} ${committed === 1 ? "has" : "have"} more committed on purchase orders than is left` : ""}.${pendingLine}${issueLine}`,
      versions.map((version) => book.evidence(version, `${version.name} · ${capital(version.kind)}`)),
      {
        table: {
          caption: `Accounts over budget, ${when} (${currency})`,
          columns: ["Account", period ? "Budget" : "Budget to date", "Actual", "Committed", "Available (year)", "Used"],
          rows: over
            .slice(0, 50)
            .map((row) => [
              `${reports.length > 1 ? `${row.plan} · ` : ""}${row.code} ${row.name}`,
              figure(period ? row.totals.budget : row.totals.toDate),
              figure(row.totals.actual),
              figure(row.totals.commitment),
              figure(row.totals.available),
              percent(row.totals.actual + row.totals.commitment, row.totals.budget),
            ]),
        },
        has_more: over.length > 50,
      },
    );
  }

  // The summary: per plan, or by account / month for one plan.
  const perPlan = reports.map(({ version, report }) => {
    const totals = zero();
    for (const row of report.rows) if (!row.unbudgeted && spending(row)) addRow(totals, row, asOf);
    const unbudgeted = report.rows
      .filter((row) => row.unbudgeted && spending(row))
      .reduce((sum, row) => sum + big(row.actual), 0n);
    return { version, report, totals, unbudgeted };
  });
  const sentences = perPlan.map(({ version, totals }) =>
    describeTotals(totals, money, {
      period: Boolean(period),
      ended,
      toDate,
      focus: asked.focus,
      label: `${version.plan_code} ${version.plan_name}`,
    }),
  );
  const unbudgeted = perPlan[0]!.unbudgeted;
  const unbudgetedLine =
    unbudgeted > 0n && asked.focus === "summary"
      ? ` Accounts with no budget had ${money(unbudgeted)} of spending (ask "spending without a budget").`
      : "";
  const shared = new Set<string>();
  if (perPlan.length > 1) {
    const seen = new Map<string, number>();
    for (const { report } of perPlan)
      for (const id of new Set(report.rows.filter((row) => !row.unbudgeted).map((row) => row.account_id)))
        seen.set(id, (seen.get(id) ?? 0) + 1);
    for (const [id, count] of seen) if (count > 1) shared.add(id);
  }
  const sharedNames = [
    ...new Set(
      perPlan.flatMap(({ report }) =>
        report.rows.filter((row) => shared.has(row.account_id)).map((row) => `${row.account_code} ${row.account_name}`),
      ),
    ),
  ];
  const sharedLine = sharedNames.length
    ? ` ${list(sharedNames)} ${sharedNames.length === 1 ? "is" : "are"} budgeted in more than one plan, so ${sharedNames.length === 1 ? "its" : "their"} spending counts in each.`
    : "";
  const head = `Budget against actual for ${when}${toDate}${period || ended ? "" : ` (budget to date is the budget of the months started by ${readableDate(asOf)})`}. `;
  const evidence = versions.map((version) =>
    book.evidence(
      version,
      `${version.name} · ${capital(version.kind)} · ${amount(version.currency, big(version.total))}`,
    ),
  );
  if (perPlan.length === 1 || asked.byAccount || asked.byMonth) {
    const rows = perPlan.flatMap(({ version, report }) =>
      report.rows.filter((row) => !row.unbudgeted && spending(row)).map((row) => ({ row, plan: version.plan_code })),
    );
    if (asked.byMonth) {
      const months = new Map<string, Totals>();
      for (const { row } of rows) {
        const month = months.get(row.period_start) ?? zero();
        addRow(month, row, asOf);
        months.set(row.period_start, month);
      }
      const total = zero();
      for (const value of months.values())
        for (const key of Object.keys(total) as (keyof Totals)[]) total[key] += value[key];
      return answered(`${head}${sentences.join(" ")}${pendingLine}${sharedLine}${issueLine}`, evidence, {
        table: {
          caption: `Budget against actual by month, ${when} (${currency})`,
          columns: ["Month", "Budget", "Actual", "Committed", "Available", "Used"],
          rows: [...months.entries()]
            .sort((a, b) => a[0].localeCompare(b[0]))
            .map(([start, totals]) => [
              monthLabel(start),
              figure(totals.budget),
              figure(totals.actual),
              figure(totals.commitment),
              figure(totals.available),
              percent(totals.actual + totals.commitment, totals.budget),
            ]),
          total: [
            "Total",
            figure(total.budget),
            figure(total.actual),
            figure(total.commitment),
            figure(total.available),
            percent(total.actual + total.commitment, total.budget),
          ],
        },
      });
    }
    const accounts = new Map<string, { label: string; totals: Totals }>();
    for (const { row, plan } of rows) {
      const key = `${perPlan.length > 1 ? plan : ""}:${row.account_id}`;
      const entry = accounts.get(key) ?? {
        label: `${perPlan.length > 1 ? `${plan} · ` : ""}${row.account_code} ${row.account_name}`,
        totals: zero(),
      };
      addRow(entry.totals, row, asOf);
      accounts.set(key, entry);
    }
    const total = zero();
    for (const { totals } of accounts.values())
      for (const key of Object.keys(total) as (keyof Totals)[]) total[key] += totals[key];
    const sorted = [...accounts.values()].sort((a, b) => a.label.localeCompare(b.label));
    return answered(`${head}${sentences.join(" ")}${unbudgetedLine}${pendingLine}${sharedLine}${issueLine}`, evidence, {
      table: {
        caption: `Budget against actual by account, ${when} (${currency})`,
        columns: ["Account", period ? "Budget" : "Budget (year)", "Actual", "Committed", "Available", "Used"],
        rows: sorted
          .slice(0, 50)
          .map(({ label, totals }) => [
            label,
            figure(totals.budget),
            figure(totals.actual),
            figure(totals.commitment),
            figure(totals.available),
            percent(totals.actual + totals.commitment, totals.budget),
          ]),
        ...(sharedNames.length
          ? {}
          : {
              total: [
                "Total",
                figure(total.budget),
                figure(total.actual),
                figure(total.commitment),
                figure(total.available),
                percent(total.actual + total.commitment, total.budget),
              ],
            }),
      },
      has_more: sorted.length > 50,
    });
  }
  return answered(`${head}${sentences.join(" ")}${unbudgetedLine}${pendingLine}${sharedLine}${issueLine}`, evidence, {
    table: {
      caption: `Budget against actual, ${when} (${currency})`,
      columns: ["Budget", period ? "Budget" : "Budget (year)", "Actual", "Committed", "Available", "Used"],
      rows: perPlan.map(({ version, totals }) => [
        `${version.plan_code} ${version.plan_name}`,
        figure(totals.budget),
        figure(totals.actual),
        figure(totals.commitment),
        figure(totals.available),
        percent(totals.actual + totals.commitment, totals.budget),
      ]),
    },
  });
}

function describeTotals(
  totals: Totals,
  money: (value: bigint) => string,
  how: { period: boolean; ended?: boolean; toDate: string; focus: string; label?: string | undefined },
) {
  const lead = how.label ? `${how.label}: ` : "";
  const committed =
    totals.commitment === 0n
      ? "nothing committed on purchase orders"
      : `${money(totals.commitment)} committed on purchase orders`;
  const used = percent(totals.actual + totals.commitment, totals.budget);
  const available =
    totals.available < 0n
      ? `${money(-totals.available)} over the ${how.period ? "month's" : "year's"} budget`
      : `${money(totals.available)} available`;
  if (how.focus === "budgeted")
    return `${lead}budget ${money(totals.budget)}${how.period || how.ended ? "" : ` for the year (${money(totals.toDate)} to date)`}; spent ${money(totals.actual)}.`;
  if (how.focus === "available")
    return `${lead}${available} of ${money(totals.budget)}: ${money(totals.actual)} spent and ${committed}.`;
  const pace =
    how.period || how.ended
      ? ""
      : totals.actual > totals.toDate
        ? `, ${money(totals.actual - totals.toDate)} more than the budget to date (${money(totals.toDate)})`
        : `, within the budget to date (${money(totals.toDate)})`;
  return `${lead}budget ${money(totals.budget)}, spent ${money(totals.actual)}${pace}; ${committed}; ${available} (${used} used).`;
}

async function commitmentsAnswer(book: Book, load: Loader, asked: Extract<Asked, { kind: "commitments" }>) {
  const target = targetPlans(book, asked.code, undefined, asked.year);
  if ("message" in target) return target.message;
  const { versions, calendar } = target;
  const asOf = calendar && calendar.end < book.today ? calendar.end : book.today;
  // Commitments belong to the fiscal year, not to a version: one report of the year has them all.
  const report = await load(versions[0]!, { as_of: asOf });
  const wanted = asked.subject?.toLowerCase();
  const open = report.commitments.filter(
    (row) =>
      big(row.remaining) > 0n &&
      (!wanted ||
        row.account_name.toLowerCase().includes(wanted) ||
        row.account_code === wanted ||
        row.source_code.toLowerCase() === wanted),
  );
  const when = calendar ? yearLabel(calendar) : "this year";
  const currency = report.currency;
  if (!open.length)
    return answered(
      `There are no open purchase commitments${wanted ? ` for "${asked.subject}"` : ""} in ${when}${report.commitment_total ? `: all ${plural(report.commitment_total, "commitment")} have been billed or closed` : ""}.`,
    );
  const accounts = new Map<
    string,
    { label: string; reserved: bigint; consumed: bigint; remaining: bigint; documents: Set<string> }
  >();
  for (const row of open) {
    const entry = accounts.get(row.account_id) ?? {
      label: `${row.account_code} ${row.account_name}`,
      reserved: 0n,
      consumed: 0n,
      remaining: 0n,
      documents: new Set<string>(),
    };
    entry.reserved += big(row.reserved);
    entry.consumed += big(row.consumed);
    entry.remaining += big(row.remaining);
    entry.documents.add(row.source_code);
    accounts.set(row.account_id, entry);
  }
  const remaining = open.reduce((sum, row) => sum + big(row.remaining), 0n);
  const documents = new Set(open.map((row) => row.source_code));
  const sorted = [...accounts.values()].sort((a, b) =>
    b.remaining > a.remaining ? 1 : b.remaining < a.remaining ? -1 : 0,
  );
  return answered(
    `${amount(currency, remaining)} is committed on ${plural(documents.size, "approved purchase order")} not yet billed in ${when}${wanted ? ` for "${asked.subject}"` : ""} (${plural(open.length, "open commitment")}). It counts against the budget alongside actual spending, so it reduces what is available.`,
    [],
    {
      table: {
        caption: `Open purchase commitments by account, ${when} (${currency})`,
        columns: ["Account", "Orders", "Reserved", "Billed", "Open"],
        rows: sorted
          .slice(0, 50)
          .map((row) => [
            row.label,
            String(row.documents.size),
            figure(row.reserved),
            figure(row.consumed),
            figure(row.remaining),
          ]),
        total: [
          "Total",
          String(documents.size),
          figure(sorted.reduce((sum, row) => sum + row.reserved, 0n)),
          figure(sorted.reduce((sum, row) => sum + row.consumed, 0n)),
          figure(remaining),
        ],
      },
      has_more: sorted.length > 50,
    },
  );
}
