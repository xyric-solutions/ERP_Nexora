import {
  assistantEvidenceLimit,
  assistantTableLimit,
  assistantUnavailableMessage,
  hrLearningQuerySchema,
  hrLifecycleCaseQuerySchema,
  hrPerformanceQuerySchema,
  hrSelfServiceQuerySchema,
  type AssistantAnswer,
  type HrLearningWorkspace,
  type HrSelfServiceWorkspace,
} from "@nexora/contracts";
import type { BankingActorContext } from "../banking/source-repository.js";
import { money, readableDate } from "./actions/fields.js";
import { monthText, parseMonth } from "./actions/hr-attendance.js";
import { lifecycleState } from "./actions/hr-lifecycle.js";
import { companyToday, type AssistantSources } from "./records.js";

/**
 * Read-only HR answers (assistant plan, Phase H, H11) for the areas that have no screens yet:
 * the signed-in employee's own self-service (payslips, leave balances and requests, loans),
 * performance cycles and an employee's goals, learning (programmes, requests waiting, sessions,
 * mandatory-training gaps) and final settlement statements. Nothing here writes. Each read goes
 * through HR's own method, which checks the permission (or, for self-service, the user's own
 * employee link); everything is private and rule-based, never sent to Gemini.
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
const amount = (value: string, currency: string) => `${currency} ${money(value)}`;
const firstOfMonth = (day: string) => `${day.slice(0, 7)}-01`;
const shiftMonth = (month: string, by: number) => {
  const date = new Date(`${month}T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + by);
  return date.toISOString().slice(0, 10);
};
const granted = (context: BankingActorContext, permission: string) => context.actor.permissions.includes(permission);
const impersonating = (context: BankingActorContext) => Boolean(context.realActorId || context.impersonationRequestId);
const needs = (permission: string, what: string) =>
  said(`${capital(what)} ${/s$/.test(what) ? "are" : "is"} confidential: it needs the ${permission} permission.`);

const monthPhrase = String.raw`(?:this|last|previous|the current|current) month|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*(?: \d{4})?|\d{4}-\d{2}`;
const ask = String.raw`^(?:(?:show|list|give|get|check|tell|what(?:'s| is| are| were)|which are|are there(?: any)?|any)(?: me)? )?(?:the |our |all |any )?`;

// ——— Questions ———

/** "My payslip", "show my payslips for November 2026". */
const myPayslip = new RegExp(
  String.raw`${ask}my (?:latest |last )?pay ?slips?(?: (?:for|of) (${monthPhrase}))?\??$`,
  "i",
);
/** "My leave balance", "how much leave do I have". */
const myLeave = new RegExp(
  String.raw`${ask}my leave(?: balances?| left| days)?\??$|^how (?:much|many) (?:leave|leave days|days of leave)(?: do| have)? i (?:have|got)(?: left)?\??$`,
  "i",
);
/** "My leave requests", "show my leave applications this month". */
const myLeaveRequests = new RegExp(
  String.raw`${ask}my leave (?:requests?|applications?)(?: (?:for|in|of) (${monthPhrase}))?\??$`,
  "i",
);
/** "My loans", "my loan balance", "my salary advances". */
const myLoans = new RegExp(
  String.raw`${ask}my (?:loans?|salary advances?|advances?|loans? and (?:salary )?advances?)(?: balances?| outstanding| status)?\??$|^how much (?:do i owe|is left) on my (?:loans?|advances?)\??$`,
  "i",
);
/** "Performance cycles", "current performance cycle", "performance review status". */
const performanceCycles = new RegExp(
  String.raw`${ask}(?:current |active |open )?(?:performance|appraisal) (?:cycles?|reviews?(?: status| progress)?|status)\??$|${ask}status of (?:the )?(?:performance|appraisal) (?:cycle|reviews?)\??$`,
  "i",
);
/** "Goals of EMP-111", "Ali Raza's goals", "performance goals for EMP-111". */
const goalsOf = new RegExp(
  String.raw`${ask}(?:(?!my )(.+?)(?:'s|’s) (?:performance )?goals|(?:performance )?goals (?:of|for) (?:employee )?(.+?))\??$`,
  "i",
);
/** "Training programmes", "what learning programmes do we offer". */
const programmes = new RegExp(
  String.raw`${ask}(?:active |available )?(?:training|learning)(?: and development)? (?:programmes?|programs?|courses?|catalogue|catalog)(?: (?:do we|we) (?:offer|have|run))?\??$|^what (?:training|courses) do we (?:offer|have|run)\??$`,
  "i",
);
/** "Pending training requests", "training requests waiting for approval". */
const learningRequests = new RegExp(
  String.raw`${ask}(?:pending |open |waiting )?(?:training|learning) requests?(?: (?:pending|waiting(?: for (?:a )?(?:decision|approval))?|to approve))?\??$`,
  "i",
);
/** "Upcoming training sessions", "scheduled training". */
const sessions = new RegExp(
  String.raw`${ask}(?:upcoming |scheduled |next |open )(?:training|learning)(?: sessions?| classes)?\??$|${ask}(?:training|learning) (?:sessions?|classes|schedule)\??$`,
  "i",
);
/** "Mandatory training gaps", "who is missing mandatory training". */
const gaps = new RegExp(
  String.raw`${ask}(?:mandatory |compliance )?training gaps?\??$|^who (?:is|are) (?:missing|overdue (?:on|for)|without) (?:their )?(?:mandatory |compliance )?training\??$`,
  "i",
);
/** "Final settlements", "pending final settlements", "settlement status". */
const settlements = new RegExp(
  String.raw`${ask}(?:pending |open |final |approved )*(?:final )?settlements?(?: statements?)?(?: status)?\??$|${ask}(?:final )?settlement (?:of|for) (?:employee )?(.+?)\??$`,
  "i",
);
const notAPerson = /^(?:the |our |a )?(?:bank|company|customers?|suppliers?|this month|last month|all)\b/i;

const normal = (question: string) =>
  question
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[.!]+$/, "");

type Asked =
  | { kind: "payslips"; month?: string }
  | { kind: "leave" }
  | { kind: "leave-requests"; month?: string }
  | { kind: "loans" }
  | { kind: "cycles" }
  | { kind: "goals"; who: string }
  | { kind: "programmes" }
  | { kind: "learning-requests" }
  | { kind: "sessions" }
  | { kind: "gaps" }
  | { kind: "settlements"; who?: string };

function asked(text: string): Asked | undefined {
  let match = myPayslip.exec(text);
  if (match) return { kind: "payslips", ...(match[1] ? { month: match[1] } : {}) };
  match = myLeaveRequests.exec(text);
  if (match) return { kind: "leave-requests", ...(match[1] ? { month: match[1] } : {}) };
  if (myLeave.test(text)) return { kind: "leave" };
  if (myLoans.test(text)) return { kind: "loans" };
  if (performanceCycles.test(text)) return { kind: "cycles" };
  match = goalsOf.exec(text);
  const who = match ? (match[1] ?? match[2])?.trim() : undefined;
  if (who && !notAPerson.test(who)) return { kind: "goals", who };
  if (programmes.test(text)) return { kind: "programmes" };
  if (learningRequests.test(text)) return { kind: "learning-requests" };
  if (gaps.test(text)) return { kind: "gaps" };
  if (sessions.test(text)) return { kind: "sessions" };
  match = settlements.exec(text);
  if (match) {
    const person = match[1]?.trim();
    return { kind: "settlements", ...(person && !notAPerson.test(person) ? { who: person } : {}) };
  }
  return undefined;
}

/** Whether the text is one of the read-only HR questions answered here. */
export function isMoreHrQuestion(question: string) {
  return Boolean(asked(normal(question)));
}

export async function answerMoreHrQuestion(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  question: string,
): Promise<AssistantAnswer | undefined> {
  const hr = sources.people;
  if (!hr) return undefined;
  const wanted = asked(normal(question));
  if (!wanted) return undefined;
  const today = await companyToday(sources, context, company);
  switch (wanted.kind) {
    case "payslips":
    case "leave":
    case "leave-requests":
    case "loans":
      return selfService(hr, context, company, today, wanted);
    case "cycles":
      return cycles(hr, context, company);
    case "goals":
      return goals(hr, context, company, wanted.who);
    case "programmes":
    case "learning-requests":
    case "sessions":
    case "gaps":
      return learning(hr, context, company, wanted.kind);
    case "settlements":
      return settlementStatements(hr, context, company, wanted.who);
  }
}

// ——— Self-service: the signed-in employee's own records ———

async function selfService(
  hr: People,
  context: BankingActorContext,
  company: string,
  today: string,
  wanted: Extract<Asked, { kind: "payslips" | "leave" | "leave-requests" | "loans" }>,
): Promise<AssistantAnswer> {
  if (!hr.getSelfService) return unavailable;
  if (impersonating(context))
    return said(
      "I don't show self-service records while you are impersonating another user: they are that employee's own.",
    );
  const read = (month: string) =>
    hr.getSelfService!(context, hrSelfServiceQuerySchema.parse({ company_id: company, month, limit: 50 }));
  const named_ = "month" in wanted && wanted.month ? parseMonth(wanted.month, today) : undefined;
  const current = firstOfMonth(today);
  let month = named_ ?? current;
  const notLinked = said(
    "Your user account isn't linked to an employee record in this company, so there are no self-service records to show. Security links user accounts to employees.",
  );
  let workspace: HrSelfServiceWorkspace;
  try {
    workspace = await read(month);
  } catch (error) {
    // HR refuses a company the account has no employee link in (403): the same as no link at all.
    if (error && typeof error === "object" && "status" in error && error.status === 403) return notLinked;
    throw error;
  }
  if (workspace.status === "link_required") return notLinked;
  if (wanted.kind === "payslips") {
    // Without a month: the latest of the last three months with a released payslip.
    for (let back = 1; !named_ && !workspace.payslips.length && back <= 3; back += 1) {
      month = shiftMonth(current, -back);
      workspace = await read(month);
    }
    if (!workspace.payslips.length)
      return said(
        named_
          ? `No payslip has been released to you for ${monthText(month)}.`
          : "No payslip has been released to you in the last three months.",
      );
    const slip = workspace.payslips[0]!;
    return said(
      `Your payslip for ${monthText(slip.month)}: gross ${amount(slip.gross, slip.currency)}, deductions ${amount(slip.deductions, slip.currency)}, net pay ${amount(slip.net, slip.currency)}.`,
      {
        evidence: workspace.payslips.slice(0, assistantEvidenceLimit).map((entry) => ({
          source: "hr-payslip",
          record_id: entry.id,
          label: monthText(entry.month),
          detail: `Net pay ${amount(entry.net, entry.currency)} · released ${readableDate(entry.released_at.slice(0, 10))}`,
        })),
      },
    );
  }
  if (wanted.kind === "leave") {
    if (!workspace.balances.length) return said("You have no leave balances on record.");
    // Available: the balance less days already reserved by pending requests and future approved leave.
    const days = (value: string) => String(Number(value));
    const rows = workspace.balances.map((balance) => [
      balance.leave_type,
      days(balance.available),
      days(balance.balance),
    ]);
    return said(`Your leave available: ${rows.map(([type, left]) => `${type} ${left} days`).join(", ")}.`, {
      table: {
        caption: "Your leave balances",
        columns: ["Leave type", "Days available", "Balance"],
        rows: rows.slice(0, assistantTableLimit),
      },
    });
  }
  if (wanted.kind === "leave-requests") {
    if (!workspace.requests.length) return said(`You have no leave requests in ${monthText(month)}.`);
    return said(`You have ${plural(workspace.request_total, "leave request")} in ${monthText(month)}.`, {
      evidence: workspace.requests.slice(0, assistantEvidenceLimit).map((request) => ({
        source: "hr-leave-request",
        record_id: request.id,
        label: request.reference,
        detail: `${request.leave_type} · ${readableDate(request.from_date)} to ${readableDate(request.to_date)} · ${request.days} days · ${capital(words(request.status))}`,
      })),
      has_more: workspace.request_total > workspace.requests.length,
    });
  }
  if (!workspace.loans.length) return said("You have no loans or salary advances on record.");
  const open = workspace.loans.filter((loan) => Number(loan.outstanding) > 0);
  return said(
    open.length
      ? `You have ${plural(open.length, "loan or advance", "loans or advances")} still being recovered: ${open.map((loan) => `${loan.reference} ${amount(loan.outstanding, loan.currency)} outstanding`).join(", ")}.`
      : `Nothing is outstanding on your ${plural(workspace.loans.length, "loan or advance", "loans and advances")}.`,
    {
      table: {
        caption: "Your loans and salary advances",
        columns: ["Reference", "Principal", "Recovered", "Outstanding", "Status"],
        rows: workspace.loans
          .slice(0, assistantTableLimit)
          .map((loan) => [
            loan.reference,
            amount(loan.principal, loan.currency),
            amount(loan.recovered, loan.currency),
            amount(loan.outstanding, loan.currency),
            capital(words(loan.state)),
          ]),
      },
    },
  );
}

// ——— Performance ———

async function cycles(hr: People, context: BankingActorContext, company: string): Promise<AssistantAnswer> {
  if (!hr.getPerformanceWorkspace) return unavailable;
  if (!granted(context, "hr.performance.read")) return needs("hr.performance.read", "performance reviews");
  const workspace = await hr.getPerformanceWorkspace(
    context,
    hrPerformanceQuerySchema.parse({ company_id: company, section: "cycles", limit: 50 }),
  );
  if (!workspace.items.length) return said("There is no performance cycle yet.");
  const live = workspace.items.find((item) => item.state === "active") ?? workspace.items[0]!;
  const terms = live.terms.kind === "cycle" ? live.terms : undefined;
  const reviews = await hr.getPerformanceWorkspace(
    context,
    hrPerformanceQuerySchema.parse({ company_id: company, section: "reviews", cycle_id: live.id, limit: 50 }),
  );
  const states = new Map<string, number>();
  for (const review of reviews.items) states.set(review.state, (states.get(review.state) ?? 0) + 1);
  const progress = [...states].map(([state, count]) => `${count} ${words(state)}`).join(", ");
  return said(
    `${terms ? `${terms.title}` : "The latest cycle"} is ${words(live.state)}${terms ? ` (${readableDate(terms.start_date)} to ${readableDate(terms.end_date)}, reviews due ${readableDate(terms.review_due_date)})` : ""}: ${reviews.total ? `${plural(reviews.total, "review")}${progress ? ` — ${progress}` : ""}` : "no reviews started yet"}.`,
    {
      table: {
        caption: "Performance cycles",
        columns: ["Cycle", "From", "To", "Reviews due", "Status"],
        rows: workspace.items
          .slice(0, assistantTableLimit)
          .map((item) =>
            item.terms.kind === "cycle"
              ? [
                  item.terms.title,
                  readableDate(item.terms.start_date),
                  readableDate(item.terms.end_date),
                  readableDate(item.terms.review_due_date),
                  capital(words(item.state)),
                ]
              : [item.id, "—", "—", "—", capital(words(item.state))],
          ),
      },
      has_more: workspace.total > workspace.items.length,
    },
  );
}

async function goals(hr: People, context: BankingActorContext, company: string, who: string): Promise<AssistantAnswer> {
  if (!hr.getPerformanceWorkspace) return unavailable;
  if (!granted(context, "hr.performance.read")) return needs("hr.performance.read", "performance goals");
  const workspace = await hr.getPerformanceWorkspace(
    context,
    hrPerformanceQuerySchema.parse({
      company_id: company,
      section: "goals",
      employee_search: who.slice(0, 120),
      limit: 50,
    }),
  );
  const mine = workspace.items.filter((item) => item.terms.kind === "goal");
  if (!mine.length)
    return said(`I couldn't find performance goals for "${who}"${workspace.cycle ? " in the current cycle" : ""}.`);
  const people = [...new Set(mine.map((item) => named(item.employee_name ?? "")))];
  if (people.length > 1)
    return said(
      `"${who}" matches more than one employee (${people.slice(0, 5).join(", ")}). Name one by their employee number.`,
    );
  const weight = mine.reduce((total, item) => total + (item.terms.kind === "goal" ? item.terms.weight_bps : 0), 0);
  return said(
    `${people[0]} has ${plural(mine.length, "goal")} (${weight / 100}% of the weighting set)${workspace.cycle?.terms.kind === "cycle" ? ` in ${workspace.cycle.terms.title}` : ""}.`,
    {
      table: {
        caption: `Goals of ${people[0]}`,
        columns: ["Goal", "Target", "Weight", "Due", "Status"],
        rows: mine
          .slice(0, assistantTableLimit)
          .map((item) =>
            item.terms.kind === "goal"
              ? [
                  item.terms.title,
                  item.terms.target,
                  `${item.terms.weight_bps / 100}%`,
                  readableDate(item.terms.due_date),
                  capital(words(item.state)),
                ]
              : [item.id, "—", "—", "—", "—"],
          ),
      },
    },
  );
}

// ——— Learning ———

const learningStates: Record<string, string> = {
  pending_manager: "waiting for the manager",
  pending_hr: "waiting for HR",
};

async function learning(
  hr: People,
  context: BankingActorContext,
  company: string,
  kind: "programmes" | "learning-requests" | "sessions" | "gaps",
): Promise<AssistantAnswer> {
  if (!hr.getLearning) return unavailable;
  if (!granted(context, "hr.learning.read")) return needs("hr.learning.read", "learning records");
  const read = (section: HrLearningWorkspace["section"], state = "all") =>
    hr.getLearning!(context, hrLearningQuerySchema.parse({ company_id: company, section, state, limit: 50 }));
  if (kind === "programmes") {
    const workspace = await read("programmes");
    const active = workspace.items.filter((item) => item.state === "active");
    if (!active.length) return said("No learning programme is active yet.");
    return said(`${plural(active.length, "learning programme is", "learning programmes are")} active.`, {
      table: {
        caption: "Active learning programmes",
        columns: ["Code", "Programme", "Category", "Delivery", "Mandatory"],
        rows: active
          .slice(0, assistantTableLimit)
          .map((item) =>
            item.terms.kind === "programme"
              ? [
                  item.terms.code,
                  item.terms.name,
                  item.terms.category,
                  item.terms.delivery_mode,
                  item.terms.mandatory ? "Yes" : "No",
                ]
              : [item.id, "—", "—", "—", "—"],
          ),
      },
    });
  }
  if (kind === "learning-requests") {
    const workspace = await read("requests");
    const waiting = workspace.items.filter((item) => ["pending_manager", "pending_hr"].includes(item.state));
    if (!waiting.length) return said("No training request is waiting for a decision.");
    const programme = (id: string) => workspace.programmes.find((entry) => entry.id === id)?.terms ?? undefined;
    return said(`${plural(waiting.length, "training request is", "training requests are")} waiting for a decision.`, {
      table: {
        caption: "Training requests waiting",
        columns: ["Employee", "Programme", "Waiting for"],
        rows: waiting.slice(0, assistantTableLimit).map((item) => {
          const terms = item.terms.kind === "request" ? programme(item.terms.programme_id) : undefined;
          return [
            named(`${item.employee_number} ${item.employee_name}`),
            terms?.kind === "programme" ? terms.name : "—",
            learningStates[item.state] ?? words(item.state),
          ];
        }),
      },
      has_more: workspace.total > workspace.items.length,
    });
  }
  if (kind === "sessions") {
    const workspace = await read("sessions");
    const upcoming = workspace.items.filter(
      (item) =>
        item.state === "scheduled" &&
        item.terms.kind === "session" &&
        (item.terms.slots.at(-1)?.ends_at ?? "").slice(0, 10) >= workspace.today,
    );
    if (!upcoming.length) return said("No training session is scheduled from today on.");
    return said(`${plural(upcoming.length, "training session is", "training sessions are")} scheduled.`, {
      table: {
        caption: "Scheduled training sessions",
        columns: ["Session", "Starts", "Trainer", "Location", "Capacity"],
        rows: upcoming
          .slice(0, assistantTableLimit)
          .map((item) =>
            item.terms.kind === "session"
              ? [
                  item.terms.title,
                  readableDate(item.terms.slots[0]!.starts_at.slice(0, 10)),
                  item.terms.trainer,
                  item.terms.location,
                  String(item.terms.capacity),
                ]
              : [item.id, "—", "—", "—", "—"],
          ),
      },
    });
  }
  const workspace = await read("programmes");
  if (!workspace.gap_total) return said("Nobody is missing a mandatory learning programme.");
  return said(
    `${plural(workspace.gap_total, "mandatory training gap")}: employees without a valid completion of a mandatory programme.`,
    {
      table: {
        caption: "Mandatory training gaps",
        columns: ["Employee", "Programme"],
        rows: workspace.gaps.slice(0, assistantTableLimit).map((gap) => [named(gap.employee_name), gap.programme_name]),
      },
      has_more: workspace.gap_total > workspace.gaps.length,
    },
  );
}

// ——— Final settlements ———

async function settlementStatements(
  hr: People,
  context: BankingActorContext,
  company: string,
  who: string | undefined,
): Promise<AssistantAnswer> {
  if (!hr.getLifecycleCaseWorkspace) return unavailable;
  if (!granted(context, "hr.employment_history.read"))
    return needs("hr.employment_history.read", "final settlement statements");
  const workspace = await hr.getLifecycleCaseWorkspace(
    context,
    hrLifecycleCaseQuerySchema.parse({
      company_id: company,
      section: "settlement",
      search: (who ?? "").slice(0, 120),
      limit: 50,
    }),
  );
  const items = workspace.items.filter((item) => item.state !== "cancelled");
  if (!items.length)
    return said(
      who
        ? `I couldn't find a final settlement statement for "${who}".`
        : "There is no final settlement statement yet.",
    );
  const scale = (currency: string) =>
    workspace.currencies.find((entry) => entry.code === currency)?.decimal_places ?? 2;
  const net = (item: (typeof items)[number]) => {
    if (item.terms.kind !== "settlement") return "—";
    const minor = item.terms.lines.reduce(
      (total, line) => total + (line.direction === "earning" ? 1n : -1n) * BigInt(line.amount_minor),
      0n,
    );
    const places = scale(item.terms.currency);
    const negative = minor < 0n;
    const digits = (negative ? -minor : minor).toString().padStart(places + 1, "0");
    const value = places ? `${digits.slice(0, -places)}.${digits.slice(-places)}` : digits;
    return amount(`${negative ? "-" : ""}${value}`, item.terms.currency);
  };
  return said(
    `${plural(items.length, "final settlement statement")}${who ? ` for "${who}"` : ""}: ${items
      .slice(0, 3)
      .map(
        (item) =>
          `${item.code ?? "—"} for ${named(`${item.employee_number} ${item.employee_name}`)}, net ${net(item)}, ${lifecycleState(item.state).toLowerCase()}`,
      )
      .join(
        "; ",
      )}${items.length > 3 ? "; …" : ""}. Settlement statements are prepared and approved on HR's settlement screen.`,
    {
      table: {
        caption: "Final settlement statements",
        columns: ["Statement", "Employee", "Net", "Status"],
        rows: items
          .slice(0, assistantTableLimit)
          .map((item) => [
            item.code ?? "—",
            named(`${item.employee_number} ${item.employee_name}`),
            net(item),
            lifecycleState(item.state),
          ]),
      },
      has_more: workspace.total > workspace.items.length,
    },
  );
}
