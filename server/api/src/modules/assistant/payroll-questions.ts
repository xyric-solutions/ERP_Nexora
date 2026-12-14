import {
  assistantTableLimit,
  assistantUnavailableMessage,
  hrEmployeeDirectoryQuerySchema,
  hrPayrollRunQuerySchema,
  hrPayrollWorkspaceQuerySchema,
  hrPayslipQuerySchema,
  type AssistantAnswer,
  type AssistantEvidence,
  type HrPayrollRunWorkspace,
} from "@nexora/contracts";
import type { BankingActorContext } from "../banking/source-repository.js";
import { money, readableDate, sum } from "./actions/fields.js";
import { monthText, parseMonth } from "./actions/hr-attendance.js";
import { companyToday, type AssistantSources } from "./records.js";

/**
 * Payroll questions (assistant plan, Phase H, H9): where a month's payroll run has got to,
 * its totals by cost centre, an employee's payslip and an employee's loans and salary advances.
 * Payroll is confidential: each answer needs the matching hr.payroll.* read permission (HR checks
 * it again), is never given while impersonating, and is rule-based (never sent to Gemini).
 */

type People = NonNullable<AssistantSources["people"]>;

const unavailable: AssistantAnswer = { status: "unavailable", message: assistantUnavailableMessage };
const said = (
  summary: string,
  extra: Partial<Extract<AssistantAnswer, { status: "answered" }>> = {},
): AssistantAnswer => ({ status: "answered", summary, evidence: [], has_more: false, ...extra });
const named = (name: string) => name.replace(/\s+/g, " ").trim();
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const words = (value: string) => value.replaceAll("_", " ");
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const amount = (value: string | null | undefined, currency?: string | null) =>
  value === null || value === undefined ? "—" : `${currency ? `${currency} ` : ""}${money(value)}`;
const firstOfMonth = (day: string) => `${day.slice(0, 7)}-01`;
const previousMonth = (month: string) => {
  const date = new Date(`${month}T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() - 1);
  return date.toISOString().slice(0, 10);
};
const granted = (context: BankingActorContext, ...permissions: string[]) =>
  permissions.every((permission) => context.actor.permissions.includes(permission));
const impersonating = (context: BankingActorContext) => Boolean(context.realActorId || context.impersonationRequestId);
const refusedWhileImpersonating = said(
  "I don't answer payroll questions while you are impersonating another user: payroll is confidential to the signed-in user's own permissions.",
);
const needs = (permission: string, what: string) =>
  said(`${capital(what)} ${/s$/.test(what) ? "are" : "is"} confidential: it needs the ${permission} permission.`);

const monthPhrase = String.raw`(?:this|last|previous|the current|current) month|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*(?: \d{4})?|\d{4}-\d{2}`;
const ask = String.raw`^(?:(?:show|give|get|check|tell|what(?:'s| is| are| was| were))(?: me)? )?(?:the |our )?`;

/** "Payroll status for November 2026", "where is payroll for last month", "has payroll for November been approved?". */
const runQuestion = new RegExp(
  [
    String.raw`${ask}(?:(?:status|state|progress|stage) of (?:the )?payroll(?: run)?|payroll(?: run)? (?:status|state|progress|stage))(?: (?:for|of) (${monthPhrase}))?\??$`,
    String.raw`^where (?:is|are) (?:the )?payroll(?: run)?(?: (?:for|of) (${monthPhrase}))?(?: up to| at)?\??$`,
    String.raw`^(?:has|is|was) (?:the )?payroll(?: run)?(?: (?:for|of) (${monthPhrase}))? (?:been )?(?:opened|approved|done|finished|posted|calculated|paid|submitted)(?: yet)?\??$`,
    // Test report 2026-12-10: "what is the payroll total?" with no month means the current run.
    String.raw`${ask}(?:total |monthly )?(?:payroll(?: totals?| costs?| amount| bill)?|salar(?:y|ies)(?: costs?| totals?| bill)|net pay|gross pay)(?:,? (?:(?:for|of|in) )?(${monthPhrase}))?\??$`,
  ].join("|"),
  "i",
);
/** "Total payroll amount for the latest processed payroll run", "last payroll total" (R9). */
const latestRunQuestion =
  /\b(?:latest|last|most recent|newest|previous)(?: processed| completed| posted| paid| approved| closed| calculated| finished)? (?:payroll|pay run|salary run)\b|\b(?:payroll|pay run)\b.*\b(?:latest|last|most recent)(?: processed| completed)? (?:run|one)\b/i;
/** "Payroll totals by cost centre for November 2026", "salary cost per cost center last month". */
const centreQuestion = new RegExp(
  [
    String.raw`${ask}(?:total )?(?:payroll|salary|salaries|pay|staff)(?: costs?| totals?| expenses?)? (?:by|per|for each|split by|across(?: the)?) cost ?cent(?:re|er)s?(?:,? (?:for|of|in) (${monthPhrase}))?\??$`,
    String.raw`${ask}(?:total )?(?:payroll|salary|salaries|pay|staff)(?: costs?| totals?| expenses?)? (?:for|of|in) (${monthPhrase}),? (?:by|per) cost ?cent(?:re|er)s?\??$`,
    String.raw`${ask}cost ?cent(?:re|er)[- ]wise (?:payroll|salary|salaries|pay)(?: costs?| totals?)?(?: (?:for|of|in) (${monthPhrase}))?\??$`,
  ].join("|"),
  "i",
);
/** "Payslip of EMP-111 for November 2026", "Ali Raza's payslip for last month". */
const payslipQuestion = new RegExp(
  String.raw`${ask}(?:(?!my )(.+?)(?:'s|’s) pay ?slip|pay ?slip (?:of|for) (?:employee )?(.+?))(?: (?:for|of) (${monthPhrase}))?\??$`,
  "i",
);
/** "Loan balance of EMP-111", "what is Ali Raza's loan balance", "outstanding advances of EMP-111". */
const loanQuestion = new RegExp(
  String.raw`${ask}(?:(?!my )(.+?)(?:'s|’s) )?(?:outstanding |remaining |current )?(?:loans?|salary advances?|advances?|loans? and (?:salary )?advances?)(?: balances?| outstanding| status| recovery)?(?: (?:of|for) (?:employee )?(.+?))?\??$`,
  "i",
);
const notAPerson = /^(?:the |our |a )?(?:bank|banks|company|customers?|suppliers?|vendors?|this month|last month)\b/i;

const normal = (question: string) =>
  question
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[.!]+$/, "");

function loanPerson(text: string) {
  const match = loanQuestion.exec(text);
  const who = match ? (match[1] ?? match[2])?.trim() : undefined;
  return who && !notAPerson.test(who) ? who : undefined;
}

/** Whether the text is one of the payroll questions answered here. */
export function isPayrollQuestion(question: string) {
  const text = normal(question);
  return (
    latestRunQuestion.test(text) ||
    runQuestion.test(text) ||
    centreQuestion.test(text) ||
    payslipQuestion.test(text) ||
    Boolean(loanPerson(text))
  );
}

export async function answerPayrollQuestion(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  question: string,
): Promise<AssistantAnswer | undefined> {
  const hr = sources.people;
  if (!hr) return undefined;
  const text = normal(question);
  const centre = centreQuestion.exec(text);
  const run = centre ? null : runQuestion.exec(text);
  if (!centre && !run && latestRunQuestion.test(text)) {
    if (impersonating(context)) return refusedWhileImpersonating;
    return latestRun(hr, context, company, await companyToday(sources, context, company));
  }
  const slip = centre || run ? null : payslipQuestion.exec(text);
  const loan = centre || run || slip ? undefined : loanPerson(text);
  if (!centre && !run && !slip && !loan) return undefined;
  if (impersonating(context)) return refusedWhileImpersonating;
  const today = await companyToday(sources, context, company);
  const monthOf = (word: string | undefined) => (word ? parseMonth(word, today) : undefined);
  if (centre) return totalsByCentre(hr, context, company, today, monthOf(centre[1] ?? centre[2] ?? centre[3]));
  if (run) return runStatus(hr, context, company, today, monthOf(run[1] ?? run[2] ?? run[3] ?? run[4]));
  if (slip) return payslip(hr, context, company, today, (slip[1] ?? slip[2])!, monthOf(slip[3]));
  return loanBalance(hr, context, company, today, loan!);
}

// ——— The month's run ———

const nextSteps: Record<string, string> = {
  open: "open it",
  calculate: "calculate it",
  submit: "submit it for review",
  return: "return it for recalculation",
  approve: "approve it",
};
const runStates: Record<string, string> = {
  open: "is open and not calculated yet",
  calculated: "is calculated and waiting for its maker to submit it",
  under_review: "is waiting for an independent payroll approver",
  approved: "is approved; its payroll journal is prepared next",
  posted: "is posted to the ledger; salaries are paid and payslips released next",
  paid: "is paid",
  closed: "is closed",
};

async function runOf(hr: People, context: BankingActorContext, company: string, month: string) {
  return hr.getPayrollRunWorkspace!(context, hrPayrollRunQuerySchema.parse({ company_id: company, month, limit: 1 }));
}
/** The month asked about, or the current month (the one before when it isn't open yet). */
async function monthAsked(
  hr: People,
  context: BankingActorContext,
  company: string,
  today: string,
  month: string | undefined,
): Promise<{ month: string; workspace: HrPayrollRunWorkspace }> {
  if (month) return { month, workspace: await runOf(hr, context, company, month) };
  const current = firstOfMonth(today);
  const workspace = await runOf(hr, context, company, current);
  if (workspace.period) return { month: current, workspace };
  const previous = previousMonth(current);
  const before = await runOf(hr, context, company, previous);
  return before.period ? { month: previous, workspace: before } : { month: current, workspace };
}
const runEvidence = (month: string, workspace: HrPayrollRunWorkspace): AssistantEvidence => ({
  source: "hr-payroll-run",
  record_id: workspace.period?.id ?? month,
  label: monthText(month),
  detail: workspace.period ? capital(words(workspace.period.state)) : "Not open",
});

/** The newest month whose payroll has been processed (calculated or further), or exactly what is missing. */
async function latestRun(
  hr: People,
  context: BankingActorContext,
  company: string,
  today: string,
): Promise<AssistantAnswer> {
  if (!hr.getPayrollRunWorkspace) return unavailable;
  if (!granted(context, "hr.payroll.period.read")) return needs("hr.payroll.period.read", "payroll run status");
  const current = firstOfMonth(today);
  let month = current;
  let opened: string | undefined;
  let latest: HrPayrollRunWorkspace | undefined;
  for (let back = 0; back < 12; back++) {
    const workspace = await runOf(hr, context, company, month);
    latest ??= workspace;
    if (workspace.period && workspace.period.state !== "open") return runStatus(hr, context, company, today, month);
    if (workspace.period) opened ??= month;
    month = previousMonth(month);
  }
  const missing: string[] = [];
  if (!latest!.policies.length) missing.push("a payroll policy (HR › Payroll Runs)");
  for (const [section, what] of [
    ["structures", "an active salary structure (HR › Salary Structures)"],
    ["salaries", "a salary assigned to at least one employee (HR › Salary Revisions)"],
  ] as const) {
    const rows = await hr
      .getPayrollWorkspace?.(
        context,
        hrPayrollWorkspaceQuerySchema.parse({ company_id: company, section, month: current, limit: 1 }),
      )
      // Read with its own permission: what can't be read is not called missing.
      .catch(() => undefined);
    if (rows && !rows.total) missing.push(what);
  }
  const why = opened
    ? `Payroll for ${monthText(opened)} is open but not calculated yet: say "calculate payroll for ${monthText(opened)}" to process it.`
    : missing.length
      ? `Before one can be run, this company still needs ${missing.length > 1 ? `${missing.slice(0, -1).join(", ")} and ${missing.at(-1)}` : missing[0]}. Then lock the month's attendance, open its payroll and calculate it.`
      : `To process one, lock the month's attendance, then say "open payroll for ${monthText(current)}" and calculate it.`;
  return {
    status: "help",
    message: `No payroll run has been processed in the last 12 months, so there is no payroll total to show (it is not zero). ${why}`,
    links: [
      { label: "HR › Payroll Runs", module_id: "hr", page_id: "payroll-runs" },
      { label: "HR › Salary Structures", module_id: "hr", page_id: "salary-structures" },
      { label: "HR › Salary Revisions", module_id: "hr", page_id: "salary-revisions" },
    ],
  };
}

async function runStatus(
  hr: People,
  context: BankingActorContext,
  company: string,
  today: string,
  month: string | undefined,
) {
  if (!hr.getPayrollRunWorkspace) return unavailable;
  if (!granted(context, "hr.payroll.period.read")) return needs("hr.payroll.period.read", "payroll run status");
  const asked = await monthAsked(hr, context, company, today, month);
  const { workspace } = asked;
  const period = workspace.period;
  const name = monthText(asked.month);
  if (!period) {
    const next = workspace.allowed_actions.includes("open")
      ? ` It can be opened now: ask "open payroll for ${name}".`
      : workspace.policies.length
        ? workspace.attendance?.state === "locked"
          ? ""
          : ` Its attendance must be locked first.`
        : " No payroll policy is set up yet: add one in HR › Payroll › Payroll runs, then assign salaries and run payroll.";
    return said(`Payroll for ${name} isn't open yet, so there is no payroll total to show.${next}`, {
      evidence: [runEvidence(asked.month, workspace)],
    });
  }
  const totals = workspace.totals;
  const steps = workspace.allowed_actions
    .filter((act) => nextSteps[act])
    .map((act) => (act === "calculate" && period.run_number ? "recalculate it" : nextSteps[act]!));
  const parts = [
    `Payroll for ${name} ${runStates[period.state] ?? `is ${words(period.state)}`}${period.run_number ? ` (run ${period.run_number})` : ""}.`,
    totals
      ? `${plural(workspace.total, "employee")}: gross ${amount(totals.gross, totals.currency_code)}, deductions ${amount(totals.deductions, totals.currency_code)}, net pay ${amount(totals.net, totals.currency_code)}.`
      : "",
    steps.length ? `You can ${steps.join(" or ")}.` : "",
    workspace.blocked.length && !["approved", "posted", "paid", "closed"].includes(period.state)
      ? `Payroll reports: ${workspace.blocked.slice(0, 2).join(" ")}`
      : "",
  ];
  return said(parts.filter(Boolean).join(" "), {
    evidence: [runEvidence(asked.month, workspace)],
    ...(totals
      ? {
          table: {
            caption: `Payroll for ${name}`,
            columns: ["Employees", "Gross", "Deductions", "Net pay", "Employer contributions"],
            rows: [
              [
                String(workspace.total),
                amount(totals.gross, totals.currency_code),
                amount(totals.deductions, totals.currency_code),
                amount(totals.net, totals.currency_code),
                amount(totals.employer_contributions, totals.currency_code),
              ],
            ],
          },
        }
      : {}),
  });
}

// ——— Totals by cost centre ———

async function totalsByCentre(
  hr: People,
  context: BankingActorContext,
  company: string,
  today: string,
  month: string | undefined,
) {
  if (!hr.assistantPayrollTotals || !hr.getPayrollRunWorkspace) return unavailable;
  if (!granted(context, "hr.payroll.period.read", "hr.payroll.result.read"))
    return needs("hr.payroll.period.read and hr.payroll.result.read", "payroll totals");
  const asked = month ?? (await monthAsked(hr, context, company, today, undefined)).month;
  const name = monthText(asked);
  const totals = await hr.assistantPayrollTotals(context, { company_id: company, month: asked });
  if (!totals.period) return said(`Payroll for ${name} isn't open yet, so there are no totals.`);
  if (!totals.groups.length)
    return said(`Payroll for ${name} is open but not calculated yet: there are no results to total.`);
  const currency = totals.period.currency_code;
  const count = totals.groups.reduce((total, group) => total + group.count, 0);
  const gross = sum(totals.groups.map((group) => group.gross));
  const net = sum(totals.groups.map((group) => group.net));
  const centre = (group: { code: string; name: string }) =>
    group.code ? `${group.code} · ${group.name}` : "No cost centre";
  const top = totals.groups[0]!;
  return said(
    `Payroll for ${name} (run ${totals.period.run_number}, ${words(totals.period.state)}): gross ${amount(gross, currency)} and net pay ${amount(net, currency)} for ${plural(count, "employee")} across ${plural(totals.groups.length, "cost centre")}. The largest is ${centre(top)}: gross ${amount(top.gross, currency)} for ${plural(top.count, "employee")}.`,
    {
      evidence: [
        {
          source: "hr-payroll-run",
          record_id: asked,
          label: name,
          detail: `${capital(words(totals.period.state))} · run ${totals.period.run_number}`,
        },
      ],
      table: {
        caption: `Payroll for ${name} by cost centre (${currency})`,
        columns: ["Cost centre", "Employees", "Gross", "Deductions", "Net pay", "Employer contributions"],
        rows: totals.groups
          .slice(0, assistantTableLimit)
          .map((group) => [
            centre(group),
            String(group.count),
            money(group.gross),
            money(group.deductions),
            money(group.net),
            money(group.employer_contributions),
          ]),
      },
      has_more: totals.groups.length > assistantTableLimit,
    },
  );
}

// ——— An employee's payslip ———

async function payslip(
  hr: People,
  context: BankingActorContext,
  company: string,
  today: string,
  who: string,
  month: string | undefined,
) {
  if (!hr.getPayslipWorkspace || !hr.getPayslipDetail || !hr.getPayrollRunWorkspace) return unavailable;
  if (!granted(context, "hr.payroll.payslip.read", "hr.payroll.result.read"))
    return needs("hr.payroll.payslip.read and hr.payroll.result.read", "payslips");
  const person = who.trim().replace(/^(?:employee|the employee) /i, "");
  // Without a month: the latest posted month of the last three.
  const months = month
    ? [month]
    : [firstOfMonth(today), previousMonth(firstOfMonth(today)), previousMonth(previousMonth(firstOfMonth(today)))];
  for (const at of months) {
    const workspace = await hr.getPayslipWorkspace(
      context,
      hrPayslipQuerySchema.parse({
        company_id: company,
        month: at,
        search: person.slice(0, 120),
        state: "all",
        limit: 50,
      }),
    );
    const lower = person.toLowerCase();
    const exact = workspace.items.filter(
      (item) => item.employee_number.toLowerCase() === lower || named(item.employee_name).toLowerCase() === lower,
    );
    const item =
      exact.length === 1
        ? exact[0]
        : exact.length === 0 && workspace.items.length === 1
          ? workspace.items[0]
          : undefined;
    if (!item) {
      if (workspace.items.length > 1)
        return said(
          `${plural(workspace.items.length, "employee")} match "${person}": ${workspace.items
            .slice(0, 5)
            .map((entry) => `${entry.employee_number} ${named(entry.employee_name)}`)
            .join(", ")}. Ask with the employee number.`,
        );
      if (month || at === months.at(-1)) {
        const period = workspace.period;
        return said(
          period && !["posted", "paid", "closed"].includes(period.state)
            ? `Payroll for ${monthText(at)} is ${words(period.state)}: payslips are available once its journal is posted.`
            : `I couldn't find a payslip for "${person}" in ${month ? monthText(at) : "the last three months"}.`,
        );
      }
      continue;
    }
    if (!workspace.period || !["posted", "paid", "closed"].includes(workspace.period.state)) {
      if (month)
        return said(
          `Payroll for ${monthText(at)} is ${words(workspace.period?.state ?? "not open")}: payslips are available once its journal is posted.`,
        );
      continue;
    }
    const detail = await hr.getPayslipDetail(context, company, item.result_id);
    const document = detail.document;
    const currency = document.result.currency;
    const who_ = `${item.employee_number} ${named(item.employee_name)}`;
    const released = detail.release
      ? `released ${readableDate(detail.release.released_at.slice(0, 10))}`
      : "not released to the employee yet";
    return said(
      `${who_}'s payslip for ${monthText(at)} (run ${document.period.run_number}, ${released}): gross ${amount(document.result.gross, currency)}, deductions ${amount(document.result.deductions, currency)}, net pay ${amount(document.result.net, currency)}.`,
      {
        evidence: [
          {
            source: "hr-payslip",
            record_id: item.result_id,
            label: `${item.employee_number} · ${monthText(at)}`,
            detail: `${named(item.employee_name)} · net ${amount(document.result.net, currency)}`,
          },
        ],
        table: {
          caption: `Payslip of ${who_} for ${monthText(at)} (${currency})`,
          columns: ["Component", "Kind", "Amount"],
          rows: [...document.lines]
            .sort((a, b) => a.position - b.position)
            .slice(0, assistantTableLimit)
            .map((line) => [`${line.code} · ${line.name}`, capital(words(line.kind)), money(line.amount)]),
        },
        has_more: document.lines.length > assistantTableLimit,
      },
    );
  }
  return said(`I couldn't find a posted payslip for "${person}" in the last three months.`);
}

// ——— An employee's loans and advances ———

async function loanBalance(hr: People, context: BankingActorContext, company: string, today: string, who: string) {
  if (!hr.getPayrollWorkspace) return unavailable;
  if (!granted(context, "hr.payroll.loan.read")) return needs("hr.payroll.loan.read", "loans and salary advances");
  const person = who.trim().replace(/^(?:employee|the employee) /i, "");
  const found = (
    await hr.listEmployees(
      context,
      hrEmployeeDirectoryQuerySchema.parse({ company_id: company, search: person.slice(0, 100), limit: 20 }),
    )
  ).items;
  const lower = person.toLowerCase();
  const exact = found.filter(
    (item) => item.employee_number.toLowerCase() === lower || named(item.display_name).toLowerCase() === lower,
  );
  const match = exact.length === 1 ? exact[0] : exact.length === 0 && found.length === 1 ? found[0] : undefined;
  if (!match)
    return said(
      found.length
        ? `${plural(found.length, "employee")} match "${person}": ${found
            .slice(0, 5)
            .map((item) => `${item.employee_number} ${named(item.display_name)}`)
            .join(", ")}. Ask with the employee number.`
        : `I couldn't find an employee matching "${person}".`,
    );
  const who_ = `${match.employee_number} ${named(match.display_name)}`;
  const loans = (
    await hr.getPayrollWorkspace(
      context,
      hrPayrollWorkspaceQuerySchema.parse({
        company_id: company,
        section: "loans",
        month: firstOfMonth(today),
        search: match.employee_number,
        limit: 50,
      }),
    )
  ).items.filter((item) => item.employee_id === match.id && item.status !== "cancelled");
  if (!loans.length) return said(`${who_} has no loans or salary advances on record.`);
  const live = loans.filter((item) => ["approved", "active"].includes(item.status));
  const currency = loans[0]!.currency_code;
  const sameCurrency = loans.every((item) => item.currency_code === currency);
  const outstanding = sum(live.map((item) => item.details.outstanding ?? "0"));
  const kindOf = (item: (typeof loans)[number]) => (item.details.loan_kind === "advance" ? "Salary advance" : "Loan");
  return said(
    `${who_} has ${plural(loans.length, "loan or salary advance", "loans or salary advances")} on record${
      live.length && sameCurrency
        ? `: ${amount(outstanding, currency)} still to recover on ${plural(live.length, "approved one")}`
        : ""
    }.${loans.some((item) => ["draft", "submitted"].includes(item.status)) ? " Some are still waiting for approval." : ""}`,
    {
      evidence: loans.slice(0, 20).map((item) => ({
        source: "hr-loan" as const,
        record_id: item.id,
        label: item.reference,
        detail: `${kindOf(item)} · ${amount(item.amount, item.currency_code)} · ${capital(words(item.status))}`,
      })),
      table: {
        caption: `Loans and salary advances of ${who_}`,
        columns: ["Reference", "Kind", "Principal", "Recovered", "Outstanding", "Status"],
        rows: loans
          .slice(0, assistantTableLimit)
          .map((item) => [
            item.reference,
            kindOf(item),
            amount(item.amount, item.currency_code),
            amount(item.details.recovered ?? "0", item.currency_code),
            amount(item.details.outstanding ?? "0", item.currency_code),
            capital(words(item.status)),
          ]),
      },
      has_more: loans.length > assistantTableLimit,
    },
  );
}
