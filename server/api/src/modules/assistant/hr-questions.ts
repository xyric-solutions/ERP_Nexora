import {
  assistantTableLimit,
  assistantUnavailableMessage,
  hrEmployeeDraftDirectoryQuerySchema,
  hrEmployeeHireRequestDirectoryQuerySchema,
  hrDailyAttendanceQuerySchema,
  hrEmployeeDirectoryQuerySchema,
  hrLeaveBalanceQuerySchema,
  hrLeaveRequestQuerySchema,
  type HrDailyAttendanceRow,
  type AssistantAnswer,
  type AssistantEvidence,
} from "@nexora/contracts";
import type { BankingActorContext } from "../banking/source-repository.js";
import { parseDate, readableDate } from "./actions/fields.js";
import { periodWindow } from "./aggregates.js";
import { answerLifecycleQuestion, isLifecycleQuestion } from "./lifecycle-questions.js";
import { answerMoreHrQuestion, isMoreHrQuestion } from "./hr-more-questions.js";
import { answerPayrollQuestion, isPayrollQuestion } from "./payroll-questions.js";
import { parsePeriod, periodPhrase } from "./question.js";
import { companyToday, status, type AssistantSources } from "./records.js";

/**
 * HR questions the grammar doesn't read (assistant plan, Phase H): headcount grouped by
 * department, project (branch), location (division), work location, designation, cost
 * centre or status; the count in one named unit; joiners and leavers in a period; draft
 * profiles, approvals and hires still pending. Every figure comes from HR's own reads,
 * which check permission and company. All of it is about people, so none of it is ever
 * sent to Gemini: these answers are rule-based.
 */

type People = NonNullable<AssistantSources["people"]>;
type Dimension = "department" | "branch" | "division" | "work_location" | "designation" | "cost_center" | "status";

const unavailable: AssistantAnswer = { status: "unavailable", message: assistantUnavailableMessage };
const said = (
  summary: string,
  extra: Partial<Extract<AssistantAnswer, { status: "answered" }>> = {},
): AssistantAnswer => ({ status: "answered", summary, evidence: [], has_more: false, ...extra });
const inaccessible = (error: unknown) =>
  Boolean(error && typeof error === "object" && "status" in error && [401, 403, 404].includes(Number(error.status)));
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const people = (count: number) => plural(count, "employee");
/** A name as HR joins it (an empty middle name leaves two spaces). */
const named = (name: string) => name.replace(/\s+/g, " ").trim();

/** What people call each dimension, and what HR calls it (D13: a branch is HR's Project, a division its Location). */
const dimensions: readonly (readonly [RegExp, Dimension])[] = [
  [/^(?:departments?|depts?)$/, "department"],
  [/^(?:branch(?:es)?|projects?)$/, "branch"],
  [/^(?:work ?locations?|work ?sites?|sites?|offices?)$/, "work_location"],
  [/^(?:locations?|divisions?)$/, "division"],
  [/^(?:designations?|titles?|job titles?|positions?|roles?)$/, "designation"],
  [/^(?:cost ?cent(?:re|er)s?)$/, "cost_center"],
  [/^(?:status(?:es)?|employment status(?:es)?)$/, "status"],
];
const dimensionNames: Record<Dimension, { one: string; heading: string }> = {
  department: { one: "department", heading: "Department" },
  branch: { one: "project", heading: "Project (branch)" },
  division: { one: "location", heading: "Location (division)" },
  work_location: { one: "work location", heading: "Work location" },
  designation: { one: "designation", heading: "Designation" },
  cost_center: { one: "cost centre", heading: "Cost centre" },
  status: { one: "status", heading: "Status" },
};
const dimensionWords =
  "departments?|depts?|branch(?:es)?|projects?|work ?locations?|work ?sites?|sites?|offices?|locations?|divisions?|designations?|job titles?|titles?|positions?|roles?|cost ?cent(?:re|er)s?|employment status(?:es)?|status(?:es)?";
const dimensionOf = (word: string) => dimensions.find(([pattern]) => pattern.test(word.toLowerCase().trim()))?.[1];

const staff = "(?:employees?|staff(?: members?)?|people|workers?|personnel|headcount|head count)";
const period = `(?:,? (${periodPhrase}))?`;

/** "Headcount by department", "employees per project", "how many employees in each location", "department-wise headcount". */
const groupedQuestion = new RegExp(
  String.raw`^(?:(?:show|list|give|get|what(?:'s| is| are)?|how many)(?: me)? )?(?:the |our |current |total )*(?:${staff}|(?:number|count) of (?:employees|staff|people))(?: count| numbers?)?(?: (?:are there|do we have|is there|work))?,? (?:by|per|in each|for each|across(?: all)?(?: the)?|split by|broken down by|grouped by|according to) (?:the )?(${dimensionWords})\??$`,
  "i",
);
const groupedLeading = new RegExp(
  String.raw`^(?:(?:show|give|get|what(?:'s| is| are)?)(?: me)? )?(?:the |our )?(${dimensionWords})(?:[- ]wise| breakdown of)? (?:${staff})(?: count| numbers?| breakdown| split| distribution)?\??$`,
  "i",
);
const eachQuestion = new RegExp(
  String.raw`^how many (?:employees|staff|people|workers) (?:does|do|are (?:there )?in|work in|are in) (?:each|every) (${dimensionWords})(?: have)?\??$`,
  "i",
);
/** "How many employees are in the Finance department?", "headcount of Islamabad Branch", "staff at Head Office". */
const unitQuestion = new RegExp(
  String.raw`^(?:how many (?:employees|staff(?: members)?|people|workers)(?: are there| do we have| are| work| working)?|(?:what(?:'s| is) )?(?:the )?(?:headcount|head count|number of (?:employees|staff|people))) (?:in|at|under|of|for|within) (?:the |our )?(.+?)(?: (${dimensionWords}))?\??$`,
  "i",
);
/** "How many employees are suspended?", "employees on probation", "how many confirmed employees". */
const statusWords: readonly (readonly [RegExp, string])[] = [
  [/^(?:on )?probation(?:ary)?$/, "probation"],
  [/^suspended$/, "suspended"],
  [/^confirmed$/, "confirmed"],
  [/^resigned$/, "resigned"],
  [/^terminated$/, "terminated"],
];
const statusQuestion =
  /^(?:how many|count(?: of)?|number of)(?: the| our)? (?:employees|staff|people)? ?(?:are |is )?(?:currently )?(on probation|probationary|suspended|confirmed|resigned|terminated)(?: employees| staff)?(?: are there| do we have)?\??$|^how many (?:employees|staff|people) (?:are|is) (?:currently )?(on probation|suspended|confirmed|resigned|terminated)\??$/i;
/** "Headcount", "what's our headcount", "total headcount". */
const headcountQuestion =
  /^(?:(?:what(?:'s| is) )?(?:the |our )?(?:current |total |overall )*(?:headcount|head count)|(?:show|give)(?: me)? (?:the |our )?(?:headcount|head count)(?: summary)?|hr (?:summary|overview|dashboard))\??$/i;
/** D14: draft profiles, approvals waiting and hires pending. */
const draftsQuestion =
  /^(?:(?:how many|show|list|which|what|any)(?: me)?(?: are)?(?: the| our)? )?(?:draft (?:employees?|employee profiles?|profiles?|hires?)|employees? (?:still )?in draft|employee drafts?|unsubmitted (?:employees?|employee profiles?))(?: are there| do we have)?\??$/i;
const approvalsQuestion =
  /^(?:(?:how many|show|list|which|what|any)(?: me)?(?: the| our)? )?(?:(?:employees?|employee profiles?|new employees?|profiles?) (?:pending|awaiting|waiting for|waiting on|that need|needing) (?:hr )?approval|pending (?:employee|profile|hr) approvals?|employee approvals?(?: pending| waiting)?)(?: are there| do we have)?\??$/i;
const hiresQuestion =
  /^(?:(?:how many|show|list|which|what|any)(?: me)?(?: are)?(?: the| our)? )?(?:pending (?:hires?|hire requests?|hiring requests?)|hire requests?(?: pending| awaiting approval| waiting)?|hires? (?:pending|awaiting|waiting for) approval|(?:the )?hiring pipeline|(?:employees?|people|who(?: is| are)?) being hired|hiring status|where (?:are we|is hiring) (?:on|with) hiring)(?: are there| do we have| right now)?\??$/i;
/** "Who joined this month?", "new joiners this year", "how many people left last quarter", "leavers in 2026". */
const moversQuestion = new RegExp(
  String.raw`^(?:(?:show|list|give|get)(?: me)? )?(?:(?:who|which (?:employees|staff|people)|how many (?:employees|staff|people|new hires)?) ?(?:has |have )?(joined|started|left|resigned|(?:were |was |got )?terminated|exited)(?: (?:us|the company))?|(?:the |our )?(?:new |recent )?(joiners|new hires|starters|leavers|exits|resignations|terminations|attrition))(?: (?:recently|lately))?${period}\??$`,
  "i",
);

/** H7: "who is absent today", "who was late yesterday", "absentees on 2 Dec 2026", "who is on leave today". */
const dayPhrase = String.raw`today|yesterday|(?:on |for )?(?:\d{1,2}(?:st|nd|rd|th)? [a-z]+ \d{4}|[a-z]+ \d{1,2}(?:st|nd|rd|th)?,? \d{4}|\d{4}-\d{2}-\d{2}|\d{1,2}/\d{1,2}/\d{4})`;
const attendanceQuestion = new RegExp(
  String.raw`^(?:(?:show|list|give|get)(?: me)? )?(?:the )?(?:(?:who|which (?:employees|staff|people)|how many(?: employees| staff| people)?) (?:is |are |was |were |came (?:in )?|has been |have been |'s )?(absent|late|on leave|missing)|(absentees|absences|late ?comers|late arrivals|(?:employees|staff|people) on leave))(?: (${dayPhrase}))?\??$`,
  "i",
);
const attendanceSummary = new RegExp(
  String.raw`^(?:(?:show|give|get|what(?:'s| is| was))(?: me)? )?(?:the )?(?:(today|yesterday)'s )?(?:daily )?attendance(?: summary| report| overview| status| position)?(?: (${dayPhrase}))?\??$`,
  "i",
);

/** H8: "leave balance of EMP-111", "what is Ali Raza's leave balance", "how much annual leave does EMP-111 have left". */
const leaveBalanceQuestion = new RegExp(
  String.raw`^(?:(?:show|give|get|check|what(?:'s| is| are))(?: me)? )?(?:the )?(?:(.+?)(?:'s|’s) )?(?:remaining |current |available )?(?:([a-z]+(?: [a-z]+)?) )?leave balances?(?: (?:of|for) (.+?))?\??$`,
  "i",
);
const leaveLeftQuestion = new RegExp(
  String.raw`^how (?:much|many days of|many leave days(?: of)?) (?:([a-z]+(?: [a-z]+)?) )?leave (?:does|has|is) (.+?)(?: (?:have|got))?(?: left| remaining| available| pending)?\??$`,
  "i",
);
/** H8: "pending leave requests", "leave requests waiting for approval". */
const pendingLeaveQuestion = new RegExp(
  String.raw`^(?:(?:show|list|give|get)(?: me)? |which |what |any )?(?:the |all )?(?:(?:pending|open|outstanding|unapproved) leave(?: requests?| applications?)?|leave (?:requests?|applications?) (?:waiting|awaiting|pending)(?: (?:for )?(?:approval|a decision))?)(?: (?:waiting|awaiting)(?: for)? (?:approval|a decision|me))?\??$`,
  "i",
);

const normal = (question: string) =>
  question
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[.!]+$/, "");

/** Whether the text is one of the HR questions answered here (they stay inside Nexora). */
export function isHrQuestion(question: string) {
  const text = normal(question);
  return (
    [
      groupedQuestion,
      groupedLeading,
      eachQuestion,
      statusQuestion,
      headcountQuestion,
      draftsQuestion,
      approvalsQuestion,
      hiresQuestion,
      moversQuestion,
      attendanceQuestion,
      attendanceSummary,
      leaveBalanceQuestion,
      leaveLeftQuestion,
      pendingLeaveQuestion,
    ].some((pattern) => pattern.test(text)) ||
    isPayrollQuestion(text) ||
    isLifecycleQuestion(text) ||
    isMoreHrQuestion(text)
  );
}

export async function answerHrQuestion(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  question: string,
): Promise<AssistantAnswer | undefined> {
  const hr = sources.people;
  if (!hr) return undefined;
  const text = normal(question);
  try {
    // H9: payroll run status, totals by cost centre, payslips and loans (payroll-questions.ts).
    const payroll = await answerPayrollQuestion(sources, context, company, text);
    if (payroll) return payroll;
    // H10: open onboarding, probation reviews and exits (lifecycle-questions.ts).
    const lifecycle = await answerLifecycleQuestion(sources, context, company, text);
    if (lifecycle) return lifecycle;
    // H11: self-service, performance, learning and settlements, read-only (hr-more-questions.ts).
    const more = await answerMoreHrQuestion(sources, context, company, text);
    if (more) return more;
    const grouped = groupedQuestion.exec(text) ?? groupedLeading.exec(text) ?? eachQuestion.exec(text);
    const dimension = grouped && dimensionOf(grouped[1]!);
    if (dimension) return await headcountBy(hr, context, company, dimension);
    const state = statusQuestion.exec(text);
    if (state) return await inStatus(hr, context, company, (state[1] ?? state[2])!);
    if (headcountQuestion.test(text)) return await headcount(hr, context, company);
    if (draftsQuestion.test(text)) return await drafts(hr, context, company, "draft");
    if (approvalsQuestion.test(text)) return await drafts(hr, context, company, "submitted");
    if (hiresQuestion.test(text)) return await pendingHires(hr, context, company);
    const moved = moversQuestion.exec(text);
    if (moved) return await movers(sources, hr, context, company, moved);
    const asked = attendanceQuestion.exec(text);
    if (asked)
      return await onTheDay(sources, hr, context, company, (asked[1] ?? asked[2])!, asked[3], /^how many/i.test(text));
    const summary = attendanceSummary.exec(text);
    if (summary) return await onTheDay(sources, hr, context, company, "summary", summary[1] ?? summary[2]);
    const balance = leaveLeftQuestion.exec(text);
    if (balance) return await leaveBalance(sources, hr, context, company, balance[2], balance[1]);
    const balances = leaveBalanceQuestion.exec(text);
    if (balances) return await leaveBalance(sources, hr, context, company, balances[1] ?? balances[3], balances[2]);
    if (pendingLeaveQuestion.test(text)) return await pendingLeave(sources, hr, context, company);
    const unit = unitQuestion.exec(text);
    if (unit) return await inUnit(hr, context, company, unit[1]!, unit[2]);
  } catch (error) {
    if (inaccessible(error)) return unavailable;
    throw error;
  }
  return undefined;
}

// ——— Headcount ———

async function headcountBy(hr: People, context: BankingActorContext, company: string, dimension: Dimension) {
  if (!hr.assistantHeadcount) return unavailable;
  const { total, groups } = await hr.assistantHeadcount(context, { company_id: company, group_by: dimension });
  const name = dimensionNames[dimension];
  if (!total) return said("No employee has a current assignment in this company yet.");
  const label = (group: string) => (dimension === "status" ? status(group) : group || `No ${name.one}`);
  const top = groups
    .slice(0, 5)
    .map((group) => `${label(group.name)} ${group.count}`)
    .join(", ");
  const note =
    dimension === "branch"
      ? " (In HR a branch is called a Project.)"
      : dimension === "division"
        ? " (In HR a division is called a Location.)"
        : "";
  return said(
    `${people(total)} with a current assignment, by ${name.one}: ${top}${groups.length > 5 ? `, and ${plural(groups.length - 5, `other ${name.one}`)}` : ""}.${note}`,
    {
      table: {
        caption: `Employees by ${name.one}`,
        columns: [name.heading, "Employees"],
        rows: groups.slice(0, assistantTableLimit).map((group) => [label(group.name), String(group.count)]),
      },
    },
  );
}

const fold = (text: string) =>
  text
    .toLowerCase()
    .replace(/^(?:the|our)\s+/, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** One named unit: "Finance", "Islamabad Branch", "Head Office". Undefined when nothing has that name. */
async function inUnit(
  hr: People,
  context: BankingActorContext,
  company: string,
  named: string,
  kind: string | undefined,
): Promise<AssistantAnswer | undefined> {
  const read = hr.assistantHeadcount;
  if (!read) return undefined;
  const wanted = kind ? dimensionOf(kind) : undefined;
  if (/^(?:each|every|all)\b/.test(fold(named))) return undefined;
  const everywhere: Dimension[] = ["department", "branch", "division", "work_location", "designation", "cost_center"];
  const groupsOf = new Map<Dimension, { name: string; count: number }[]>();
  const groups = async (dimension: Dimension) => {
    if (!groupsOf.has(dimension))
      groupsOf.set(dimension, (await read.call(hr, context, { company_id: company, group_by: dimension })).groups);
    return groupsOf.get(dimension)!;
  };
  const matches = async (phrase: string, dimension: Dimension) => {
    const asked = fold(phrase);
    if (!asked) return [];
    const all = await groups(dimension);
    const exact = all.filter((group) => fold(group.name) === asked);
    return exact.length
      ? exact
      : all.filter((group) => {
          const name = fold(group.name);
          return name && ` ${name} `.includes(` ${asked} `);
        });
  };
  // "Head Office", "Islamabad Branch": the whole name first, in every dimension; then the
  // name before a dimension word ("the Finance department") in that dimension only.
  const attempts: [string, Dimension[]][] = [
    ...(kind ? ([[`${named} ${kind}`, everywhere]] as [string, Dimension[]][]) : []),
    [named, wanted ? [wanted] : everywhere],
  ];
  for (const [phrase, order] of attempts)
    for (const dimension of order) {
      const close = await matches(phrase, dimension);
      if (close.length === 1) return inOne(dimension, close[0]!);
      if (close.length > 1)
        return said(
          `More than one ${dimensionNames[dimension].one} matches "${phrase}": ${close
            .map((group) => `${group.name} (${group.count})`)
            .join(", ")}.`,
        );
    }
  if (!wanted) return undefined;
  return said(
    `No ${dimensionNames[wanted].one} called "${named}" has employees with a current assignment. Those that do: ${(
      await groups(wanted)
    )
      .slice(0, 8)
      .map((group) => group.name || `No ${dimensionNames[wanted].one}`)
      .join(", ")}.`,
  );
}

function inOne(dimension: Dimension, group: { name: string; count: number }) {
  const one = group.count === 1;
  const where: Record<Dimension, string> = {
    department: `${one ? "is" : "are"} in the ${group.name}${/department$/i.test(group.name) ? "" : " department"}`,
    branch: `${one ? "is" : "are"} in ${group.name} (in HR, a project)`,
    division: `${one ? "is" : "are"} in ${group.name} (in HR, a location)`,
    work_location: `${one ? "works" : "work"} at the ${group.name} work location`,
    designation: `${one ? "has" : "have"} the designation ${group.name}`,
    cost_center: `${one ? "is" : "are"} charged to the ${group.name} cost centre`,
    status: `${one ? "is" : "are"} ${status(group.name).toLowerCase()}`,
  };
  return said(`${people(group.count)} with a current assignment ${where[dimension]}.`);
}

async function inStatus(hr: People, context: BankingActorContext, company: string, word: string) {
  if (!hr.assistantHeadcount) return unavailable;
  const wanted = statusWords.find(([pattern]) => pattern.test(word.toLowerCase()))?.[1] ?? word.toLowerCase();
  const { groups } = await hr.assistantHeadcount(context, { company_id: company, group_by: "status" });
  const count = groups.find((group) => group.name === wanted)?.count ?? 0;
  const phrase = wanted === "probation" ? "on probation" : wanted;
  return said(
    count
      ? `${people(count)} with a current assignment ${count === 1 ? "is" : "are"} ${phrase}.`
      : `No employee with a current assignment is ${phrase}.`,
    {
      table: {
        caption: "Employees by status",
        columns: ["Status", "Employees"],
        rows: groups.map((group) => [status(group.name), String(group.count)]),
      },
    },
  );
}

async function headcount(hr: People, context: BankingActorContext, company: string) {
  if (!hr.getDashboard) return unavailable;
  const dashboard = await hr.getDashboard(context, company);
  const { metrics } = dashboard;
  const distribution = dashboard.status_distribution.filter((row) => row.count > 0);
  const waiting = [
    metrics.draft_profiles ? plural(metrics.draft_profiles, "draft profile") : "",
    metrics.pending_employee_approvals
      ? `${plural(metrics.pending_employee_approvals, "employee approval")} pending`
      : "",
    metrics.pending_movements ? `${plural(metrics.pending_movements, "movement request")} pending` : "",
  ].filter(Boolean);
  return said(
    `The current headcount is ${metrics.active_headcount} (employees who are active, on probation, confirmed or suspended), across ${plural(metrics.active_departments, "active department")}. ${metrics.recent_joiners ? `${plural(metrics.recent_joiners, "employee")} joined in the last 90 days.` : "Nobody joined in the last 90 days."}${waiting.length ? ` Also waiting: ${waiting.join(", ")}.` : " Nothing is waiting in drafts or approvals."}`,
    {
      table: {
        caption: "Employees with a current assignment, by status",
        columns: ["Status", "Employees"],
        rows: distribution.map((row) => [status(row.status), String(row.count)]),
      },
    },
  );
}

// ——— Drafts, approvals and hires (D14) ———

async function drafts(hr: People, context: BankingActorContext, company: string, which: "draft" | "submitted") {
  if (!hr.listEmployeeDrafts) return unavailable;
  const list = await hr.listEmployeeDrafts(
    context,
    hrEmployeeDraftDirectoryQuerySchema.parse({ company_id: company, status: which, limit: 100 }),
  );
  const items = list.items;
  const noun = which === "draft" ? "draft employee profile" : "employee profile waiting for or past HR approval";
  if (!items.length)
    return said(
      which === "draft"
        ? "There are no draft employee profiles: every profile has been submitted."
        : "No employee profile is waiting for HR approval.",
    );
  const evidence: AssistantEvidence[] = items.slice(0, 20).map((item) => ({
    source: "employee-draft",
    record_id: item.id,
    label: item.employee_number,
    detail: `${named(item.display_name)} · joining ${item.joined_on} · ${status(item.status ?? which)}`,
  }));
  return said(
    which === "draft"
      ? `${plural(items.length, noun)}${items.length >= 100 ? " or more" : ""} ${items.length === 1 ? "has" : "have"} not been submitted yet. Ask "what's next for ${items[0]!.employee_number}" to carry one on.`
      : `${plural(items.length, "employee profile")}${items.length >= 100 ? " or more" : ""} ${items.length === 1 ? "has" : "have"} been submitted and ${items.length === 1 ? "is" : "are"} not hired yet; an independent HR approver decides each one. Ask "what's next for ${items[0]!.employee_number}" to see where one stands.`,
    { evidence, has_more: items.length > evidence.length },
  );
}

async function pendingHires(hr: People, context: BankingActorContext, company: string) {
  if (!hr.listEmployeeHireRequests || !hr.listEmployeeDrafts) return unavailable;
  const [requests, submitted, unsent] = await Promise.all([
    hr.listEmployeeHireRequests(
      context,
      hrEmployeeHireRequestDirectoryQuerySchema.parse({ company_id: company, limit: 100 }),
    ),
    hr.listEmployeeDrafts(
      context,
      hrEmployeeDraftDirectoryQuerySchema.parse({ company_id: company, status: "submitted", limit: 100 }),
    ),
    hr.listEmployeeDrafts(
      context,
      hrEmployeeDraftDirectoryQuerySchema.parse({ company_id: company, status: "draft", limit: 100 }),
    ),
  ]);
  const pending = requests.items.filter((item) => item.status === "pending");
  const waiting = new Set(pending.map((item) => item.employee_id));
  const profiles = submitted.items.filter((item) => !waiting.has(item.id));
  const stages = [
    unsent.items.length ? `${plural(unsent.items.length, "draft")} not submitted` : "",
    profiles.length ? `${plural(profiles.length, "profile")} submitted for approval or placement` : "",
    pending.length ? `${plural(pending.length, "hire request")} waiting for a decision` : "",
  ].filter(Boolean);
  if (!stages.length)
    return said("Nobody is being hired right now: there are no drafts, profiles or hire requests pending.");
  const evidence: AssistantEvidence[] = [
    ...pending.map((item) => ({
      source: "employee-draft" as const,
      record_id: item.employee_id,
      label: item.employee_number,
      detail: `${item.employee_name} · hire request for ${item.job_name} from ${item.effective_on} · waiting for a decision`,
    })),
    ...profiles.map((item) => ({
      source: "employee-draft" as const,
      record_id: item.id,
      label: item.employee_number,
      detail: `${named(item.display_name)} · joining ${item.joined_on} · submitted`,
    })),
    ...unsent.items.map((item) => ({
      source: "employee-draft" as const,
      record_id: item.id,
      label: item.employee_number,
      detail: `${named(item.display_name)} · joining ${item.joined_on} · draft`,
    })),
  ];
  return said(`Hiring in progress: ${stages.join(", ")}. Ask "what's next for" an employee number to carry one on.`, {
    evidence: evidence.slice(0, 20),
    has_more: evidence.length > 20,
  });
}

// ——— Joiners and leavers ———

async function movers(
  sources: AssistantSources,
  hr: People,
  context: BankingActorContext,
  company: string,
  found: RegExpExecArray,
) {
  if (!hr.assistantMovers) return unavailable;
  const word = (found[1] ?? found[2])!.toLowerCase();
  const kind = /join|start|new hire|starter/.test(word) ? "joiners" : "leavers";
  const asked = found[3] ? parsePeriod(found[3].toLowerCase()) : null;
  const counting = /^how many/i.test(found[0]);
  let window: { label: string; from: string; to: string };
  if (asked) {
    const resolved = await periodWindow(sources, context, company, asked);
    if (!resolved?.from || !resolved.to)
      return said(`That period hasn't started yet, so nobody ${kind === "joiners" ? "joined" : "left"} in it.`);
    window = { label: resolved.label, from: resolved.from, to: resolved.to };
  } else {
    // With no period, the last 90 days (as HR's dashboard counts recent joiners).
    const today = await companyToday(sources, context, company);
    const start = new Date(`${today}T00:00:00Z`);
    start.setUTCDate(start.getUTCDate() - 90);
    window = {
      label: `The last 90 days (${start.toISOString().slice(0, 10)} to ${today})`,
      from: start.toISOString().slice(0, 10),
      to: today,
    };
  }
  const result = await hr.assistantMovers(context, {
    company_id: company,
    kind,
    from: window.from,
    to: window.to,
    limit: 20,
  });
  const verb = kind === "joiners" ? "joined" : "left";
  if (!result.total) return said(`Nobody ${verb} in ${window.label.replace(/^./, (letter) => letter.toLowerCase())}.`);
  const evidence: AssistantEvidence[] = result.items.map((item) => ({
    source: "employee",
    record_id: item.employee_id,
    label: item.employee_number,
    detail: `${named(item.display_name)}${item.department ? ` · ${item.department}` : ""} · ${verb} ${item.on}${kind === "leavers" ? ` · ${status(item.status)}` : ""}`,
  }));
  return said(
    `${plural(result.total, "employee")} ${verb} in ${window.label.replace(/^./, (letter) => letter.toLowerCase())}.${
      kind === "leavers"
        ? " Leavers are counted by their last working day or the date their status became resigned or terminated."
        : ""
    }`,
    counting ? {} : { evidence, has_more: result.total > evidence.length },
  );
}

// ——— Who is absent, late or on leave (H7) ———

const dayStatuses: Record<string, string> = {
  present: "present",
  half_day: "half day",
  absent: "absent",
  partial_leave: "on part-day leave",
  on_leave: "on leave",
  off_day: "on a weekly off day",
  holiday: "on a holiday",
  scheduled: "not started yet",
  in_progress: "at work now",
  needs_review: "needing review (missing punches)",
  official_duty: "on official duty",
};

/** Everyone's day as HR's daily attendance reads it (up to 1,000 people, 100 at a time). */
async function everyone(hr: People, context: BankingActorContext, company: string, day: string) {
  const rows: HrDailyAttendanceRow[] = [];
  let total = 0;
  for (let offset = 0; offset < 1000; offset += 100) {
    const page = await hr.listDailyAttendance!(
      context,
      hrDailyAttendanceQuerySchema.parse({ company_id: company, on_date: day, limit: 100, offset }),
    );
    total = page.total;
    rows.push(...page.items);
    if (rows.length >= total || !page.items.length) break;
  }
  return { rows, total };
}

async function onTheDay(
  sources: AssistantSources,
  hr: People,
  context: BankingActorContext,
  company: string,
  word: string,
  dayText: string | undefined,
  counting = false,
) {
  if (!hr.listDailyAttendance) return unavailable;
  const today = await companyToday(sources, context, company);
  const day = dayText ? parseDate(dayText.replace(/^(?:on|for) /i, ""), today) : today;
  if (!day) return said(`I couldn't read "${dayText}" as a date. Ask, for example, "who was absent on 2 Dec 2026".`);
  if (day > today) return said(`${readableDate(day)} hasn't come yet, so there is no attendance for it.`);
  const when =
    day === today ? "today" : day === parseDate("yesterday", today) ? "yesterday" : `on ${readableDate(day)}`;
  const { rows, total } = await everyone(hr, context, company, day);
  if (!total) return said(`HR has no employees with attendance ${when}.`);
  const more = total > rows.length ? ` (the first ${rows.length} of ${total} read)` : "";
  const counted = (status: string) => rows.filter((row) => row.status === status).length;
  if (word === "summary") {
    const groups = Object.keys(dayStatuses)
      .map((status) => [status, counted(status)] as const)
      .filter(([, count]) => count > 0);
    const late = rows.filter((row) => row.late_minutes > 0).length;
    return said(
      `Attendance ${when}${more}: ${groups.map(([status, count]) => `${count} ${dayStatuses[status]}`).join(", ")}${late ? `; ${late} arrived late` : ""}.`,
      {
        table: {
          caption: `Attendance ${when}`,
          columns: ["Status", "Employees"],
          rows: groups.map(([status, count]) => [
            dayStatuses[status]!.replace(/^./, (letter) => letter.toUpperCase()),
            String(count),
          ]),
          total: ["Total", String(rows.length)],
        },
      },
    );
  }
  const kind = /late/i.test(word) ? "late" : /leave/i.test(word) ? "leave" : "absent";
  const chosen = rows.filter((row) =>
    kind === "late"
      ? row.late_minutes > 0
      : kind === "leave"
        ? row.status === "on_leave" || row.status === "partial_leave"
        : row.status === "absent",
  );
  const phrase = kind === "late" ? "arrived late" : kind === "leave" ? "on leave" : "absent";
  const verb = day === today ? (chosen.length === 1 ? "is" : "are") : chosen.length === 1 ? "was" : "were";
  if (!chosen.length)
    return said(
      kind === "late"
        ? `Nobody arrived late ${when}${more}.`
        : `Nobody ${day === today ? "is" : "was"} ${phrase} ${when}${more}.${kind === "absent" && counted("needs_review") ? ` ${people(counted("needs_review"))} ${day === today ? "have" : "had"} missing punches HR still has to review.` : ""}`,
    );
  const evidence: AssistantEvidence[] = chosen.slice(0, 20).map((row) => ({
    source: "employee",
    record_id: row.employee_id,
    label: row.employee_number,
    detail: [
      named(row.display_name),
      row.department ?? "",
      kind === "late"
        ? `${row.late_minutes} min late`
        : kind === "leave"
          ? `${row.leave_days} day(s) of leave`
          : row.shift_name
            ? `${row.shift_name} shift`
            : "",
    ]
      .filter(Boolean)
      .join(" · "),
  }));
  return said(
    kind === "late"
      ? `${people(chosen.length)} arrived late ${when}${more}.`
      : `${people(chosen.length)} ${verb} ${phrase} ${when}${more}.${kind === "absent" && counted("needs_review") ? ` Another ${people(counted("needs_review"))} ${day === today ? "have" : "had"} missing punches HR still has to review.` : ""}`,
    counting ? {} : { evidence, has_more: chosen.length > evidence.length },
  );
}

// ——— Leave balances and pending leave (H8) ———

/** The one employee named by an exact number or name, or the only match. */
async function oneEmployee(hr: People, context: BankingActorContext, company: string, wanted: string) {
  const search = wanted.trim().replace(/^(?:employee|the employee) /i, "");
  const found = (
    await hr.listEmployees(context, hrEmployeeDirectoryQuerySchema.parse({ company_id: company, search, limit: 20 }))
  ).items;
  const lower = search.toLowerCase();
  const exact = found.filter(
    (item) => item.employee_number.toLowerCase() === lower || named(item.display_name).toLowerCase() === lower,
  );
  return {
    match: exact.length === 1 ? exact[0] : exact.length === 0 && found.length === 1 ? found[0] : undefined,
    found,
  };
}

async function leaveBalance(
  sources: AssistantSources,
  hr: People,
  context: BankingActorContext,
  company: string,
  who: string | undefined,
  typeWord: string | undefined,
) {
  if (!hr.listLeaveBalances) return unavailable;
  const person = who?.replace(/^(?:my|our|the|their|his|her)$/i, "").trim();
  if (!person) return said('Whose leave balance? Ask, for example, "leave balance of EMP-111".');
  const { match, found } = await oneEmployee(hr, context, company, person);
  if (!match)
    return said(
      found.length
        ? `${people(found.length)} match "${person}": ${found
            .slice(0, 5)
            .map((item) => `${item.employee_number} ${named(item.display_name)}`)
            .join(", ")}. Ask with the employee number, for example "leave balance of ${found[0]!.employee_number}".`
        : `I couldn't find an employee matching "${person}".`,
    );
  const today = await companyToday(sources, context, company);
  const items = (
    await hr.listLeaveBalances(
      context,
      hrLeaveBalanceQuerySchema.parse({ company_id: company, as_of: today, employee_id: match.id, limit: 50 }),
    )
  ).items.filter((item) => item.paid);
  const type =
    typeWord && !/^(?:my|the|total|all)$/i.test(typeWord) ? typeWord.toLowerCase().replace(/ leave$/, "") : "";
  const chosen = type ? items.filter((item) => item.leave_type.toLowerCase().includes(type)) : items;
  const who_ = `${match.employee_number} ${named(match.display_name)}`;
  const evidence: AssistantEvidence[] = [
    { source: "employee", record_id: match.id, label: match.employee_number, detail: named(match.display_name) },
  ];
  if (!chosen.length)
    return said(
      type
        ? `${who_} has no paid "${typeWord}" leave balance on record.`
        : `${who_} has no paid leave balances on record yet: balances are credited by an opening balance or accrual.`,
      { evidence },
    );
  const days = (value: string) => {
    const number = Number(Number(value).toFixed(4));
    return `${number} ${Math.abs(number) === 1 ? "day" : "days"}`;
  };
  return said(
    `${who_} has ${chosen.map((item) => `${days(item.available)} of ${item.leave_type} available`).join(", ")} as of ${readableDate(today)}.`,
    {
      evidence,
      table: {
        caption: `Leave balances of ${who_}`,
        columns: ["Leave type", "Available", "Balance", "Used", "Reserved"],
        rows: chosen.map((item) => [
          item.leave_type,
          days(item.available),
          days(item.balance),
          days(String(Math.abs(Number(item.used)))),
          days(item.reserved),
        ]),
      },
    },
  );
}

async function pendingLeave(sources: AssistantSources, hr: People, context: BankingActorContext, company: string) {
  if (!hr.listLeaveRequests) return unavailable;
  const today = await companyToday(sources, context, company);
  const page = await hr.listLeaveRequests(
    context,
    hrLeaveRequestQuerySchema.parse({ company_id: company, as_of: today, status: "pending", limit: 50 }),
  );
  if (!page.total) return said("No leave request is waiting for a decision.");
  const shown = page.items.slice(0, assistantTableLimit);
  const waiting = (status: string) => (status === "pending_manager" ? "Reporting manager" : "HR");
  const span = (from: string, to: string) =>
    from === to ? readableDate(from) : `${readableDate(from)} to ${readableDate(to)}`;
  return said(
    `${plural(page.total, "leave request")} ${page.total === 1 ? "is" : "are"} waiting for a decision: ${page.items.filter((item) => item.status === "pending_manager").length} with reporting managers, ${page.items.filter((item) => item.status === "pending_hr").length} with HR${page.total > page.items.length ? " (of the first 50)" : ""}.`,
    {
      evidence: shown.slice(0, 20).map((item) => ({
        source: "hr-leave-request" as const,
        record_id: item.id,
        label: item.reference,
        detail: `${named(item.display_name)} · ${item.leave_type} · ${span(item.from_date, item.to_date)}`,
      })),
      has_more: page.total > 20,
      table: {
        caption: "Leave requests waiting for a decision",
        columns: ["Request", "Employee", "Leave", "Dates", "Days", "Waiting for"],
        rows: shown.map((item) => [
          item.reference,
          `${item.employee_number} ${named(item.display_name)}`,
          item.leave_type,
          span(item.from_date, item.to_date),
          String(Number(Number(item.requested_days).toFixed(4))),
          waiting(item.status),
        ]),
      },
    },
  );
}
