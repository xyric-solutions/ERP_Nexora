import {
  assistantEvidenceLimit,
  assistantTableLimit,
  assistantUnavailableMessage,
  hrLifecycleCaseQuerySchema,
  type AssistantAnswer,
  type HrLifecycleCaseRecord,
} from "@nexora/contracts";
import type { BankingActorContext } from "../banking/source-repository.js";
import { readableDate } from "./actions/fields.js";
import { lifecycleKinds, lifecycleState, type LifecycleKind } from "./actions/hr-lifecycle.js";
import type { AssistantSources } from "./records.js";

/**
 * Lifecycle questions (assistant plan, Phase H, H10): onboarding cases still open, probation
 * reviews waiting, and exits (resignations and terminations) not completed yet, with their
 * clearance. Employee data: needs hr.employment_history.read (HR checks it and the company
 * again) and is rule-based, never sent to Gemini.
 */

type People = NonNullable<AssistantSources["people"]>;

const unavailable: AssistantAnswer = { status: "unavailable", message: assistantUnavailableMessage };
const said = (
  summary: string,
  extra: Partial<Extract<AssistantAnswer, { status: "answered" }>> = {},
): AssistantAnswer => ({ status: "answered", summary, evidence: [], has_more: false, ...extra });
const named = (name: string) => name.replace(/\s+/g, " ").trim();
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

const ask = String.raw`^(?:(?:show|list|give|get|check|tell|what(?:'s| is| are)|which are|are there(?: any)?|any)(?: me)? )?(?:the |our |all |any )?`;
const pending = String.raw`(?:pending|open|outstanding|ongoing|current|active|in[- ]progress|unfinished|incomplete|waiting|due|upcoming)`;
/** "Pending onboarding", "open onboarding cases", "who is being onboarded?". */
const onboardingQuestion = new RegExp(
  [
    String.raw`${ask}${pending} onboarding(?: cases?| checklists?| tasks)?\??$`,
    String.raw`${ask}onboarding(?: cases?| checklists?)? (?:pending|in progress|still open|open|not (?:done|finished|complete))\??$`,
    String.raw`^(?:who is|who's|who are) (?:still )?(?:being )?onboarded\??$`,
  ].join("|"),
  "i",
);
/** "Pending probation reviews", "probation reviews due", "show probation reviews". */
const probationQuestion = new RegExp(
  [
    String.raw`${ask}${pending} probation(?: reviews?| cases?| confirmations?| evaluations?)\??$`,
    String.raw`${ask}probation (?:reviews?|confirmations?|evaluations?)(?: (?:pending|due|open|waiting|in progress))?\??$`,
  ].join("|"),
  "i",
);
/** "Pending exits", "upcoming resignations", "who is leaving?", "open exit clearances". */
const exitQuestion = new RegExp(
  [
    String.raw`${ask}${pending} (?:exits?|exit cases|resignations?|terminations?|offboarding(?: cases)?|(?:exit )?clearances?)\??$`,
    String.raw`${ask}(?:exits?|exit cases|offboarding|(?:exit )?clearances?) (?:pending|in progress|still open|open|not (?:done|finished|complete))\??$`,
    String.raw`^(?:who is|who's|who are) (?:leaving|about to leave|going to leave|serving (?:their |a )?notice)(?: (?:us|the company))?\??$`,
    String.raw`${ask}(?:upcoming )?last working days\??$`,
  ].join("|"),
  "i",
);

const normal = (question: string) =>
  question
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[.!]+$/, "");

/** Whether the text is one of the lifecycle questions answered here. */
export function isLifecycleQuestion(question: string) {
  const text = normal(question);
  return onboardingQuestion.test(text) || probationQuestion.test(text) || exitQuestion.test(text);
}

async function casesOf(
  hr: People,
  context: BankingActorContext,
  company: string,
  section: LifecycleKind | "offboarding",
): Promise<HrLifecycleCaseRecord[]> {
  const items: HrLifecycleCaseRecord[] = [];
  for (let offset = 0; offset < 500; offset += 50) {
    const page = await hr.getLifecycleCaseWorkspace!(
      context,
      hrLifecycleCaseQuerySchema.parse({ company_id: company, section, state: "all", limit: 50, offset }),
    );
    items.push(...page.items);
    if (items.length >= page.total || !page.items.length) break;
  }
  return items;
}

const employeeOf = (record: HrLifecycleCaseRecord) => named(`${record.employee_number} ${record.employee_name}`);
const codeOf = (record: HrLifecycleCaseRecord) => record.code ?? "—";
const evidenceOf = (record: HrLifecycleCaseRecord, detail: string) => ({
  source: lifecycleKinds[record.kind as LifecycleKind].record,
  record_id: record.id,
  label: codeOf(record),
  detail: `${employeeOf(record)} · ${detail}`.slice(0, 500),
});
const counts = (records: readonly HrLifecycleCaseRecord[]) => {
  const by = (state: string) => records.filter((record) => record.state === state).length;
  return [
    by("draft") ? plural(by("draft"), "draft") : "",
    by("submitted") ? `${by("submitted")} waiting for approval` : "",
    by("rejected") ? `${by("rejected")} rejected` : "",
    by("approved") ? `${by("approved")} approved` : "",
  ]
    .filter(Boolean)
    .join(", ");
};
const progress = (record: HrLifecycleCaseRecord) => {
  const tasks = "tasks" in record.terms ? record.terms.tasks : [];
  return `${tasks.filter((task) => task.complete).length} of ${tasks.length} done`;
};

export async function answerLifecycleQuestion(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  question: string,
): Promise<AssistantAnswer | undefined> {
  const hr = sources.people;
  if (!hr) return undefined;
  const text = normal(question);
  const asked = onboardingQuestion.test(text)
    ? "onboarding"
    : probationQuestion.test(text)
      ? "probation"
      : exitQuestion.test(text)
        ? "exits"
        : undefined;
  if (!asked) return undefined;
  if (!hr.getLifecycleCaseWorkspace) return unavailable;
  if (!context.actor.permissions.includes("hr.employment_history.read"))
    return said("Employee lifecycle cases are confidential: they need the hr.employment_history.read permission.");
  if (asked === "onboarding") return onboarding(hr, context, company);
  if (asked === "probation") return probation(hr, context, company);
  return exits(hr, context, company);
}

async function onboarding(hr: People, context: BankingActorContext, company: string) {
  const open = (await casesOf(hr, context, company, "onboarding")).filter((record) =>
    ["draft", "submitted", "rejected"].includes(record.state),
  );
  // New hires from an accepted offer who have no onboarding case yet.
  const workspace = await hr.getLifecycleCaseWorkspace!(
    context,
    hrLifecycleCaseQuerySchema.parse({ company_id: company, section: "onboarding", limit: 1 }),
  );
  const waiting = workspace.offers.map((offer) => named(offer.employee_name));
  const notStarted = waiting.length
    ? ` ${plural(waiting.length, "new hire has", "new hires have")} no onboarding case yet: ${waiting.slice(0, 5).join(", ")}${waiting.length > 5 ? "…" : ""}.`
    : "";
  if (!open.length) return said(`No onboarding case is open.${notStarted}`);
  const rows = open
    .sort((a, b) =>
      String("due_date" in a.terms ? a.terms.due_date : "").localeCompare(
        String("due_date" in b.terms ? b.terms.due_date : ""),
      ),
    )
    .map((record) => [
      codeOf(record),
      employeeOf(record),
      "due_date" in record.terms ? readableDate(record.terms.due_date) : "—",
      progress(record),
      lifecycleState(record.state),
    ]);
  return said(
    `${plural(open.length, "onboarding case is", "onboarding cases are")} open: ${counts(open)}.${notStarted}`,
    {
      evidence: open
        .slice(0, assistantEvidenceLimit)
        .map((record) => evidenceOf(record, `Checklist ${progress(record)} · ${lifecycleState(record.state)}`)),
      table: {
        caption: "Open onboarding cases",
        columns: ["Case", "Employee", "Due date", "Checklist", "Status"],
        rows: rows.slice(0, assistantTableLimit),
      },
      has_more: open.length > assistantTableLimit,
    },
  );
}

async function probation(hr: People, context: BankingActorContext, company: string) {
  const open = (await casesOf(hr, context, company, "probation")).filter((record) =>
    ["draft", "submitted", "rejected"].includes(record.state),
  );
  if (!open.length)
    return said(
      'No probation review is waiting. For who is still on probation, ask "how many employees are on probation".',
    );
  const recommendation = (record: HrLifecycleCaseRecord) =>
    record.terms.kind !== "probation"
      ? "—"
      : record.terms.recommendation === "confirm"
        ? "Confirm"
        : `Extend${record.terms.extension_until ? ` to ${readableDate(record.terms.extension_until)}` : ""}`;
  return said(`${plural(open.length, "probation review is", "probation reviews are")} waiting: ${counts(open)}.`, {
    evidence: open
      .slice(0, assistantEvidenceLimit)
      .map((record) => evidenceOf(record, `${recommendation(record)} · ${lifecycleState(record.state)}`)),
    table: {
      caption: "Probation reviews waiting",
      columns: ["Case", "Employee", "Review date", "Recommendation", "Status"],
      rows: open
        .slice(0, assistantTableLimit)
        .map((record) => [
          codeOf(record),
          employeeOf(record),
          "effective_date" in record.terms ? readableDate(record.terms.effective_date) : "—",
          recommendation(record),
          lifecycleState(record.state),
        ]),
    },
    has_more: open.length > assistantTableLimit,
  });
}

async function exits(hr: People, context: BankingActorContext, company: string) {
  const [cases, clearances] = await Promise.all([
    casesOf(hr, context, company, "offboarding"),
    casesOf(hr, context, company, "clearance"),
  ]);
  const open = cases
    .filter((record) => ["draft", "submitted", "approved", "rejected"].includes(record.state))
    .sort((a, b) =>
      String("last_working_date" in a.terms ? a.terms.last_working_date : "").localeCompare(
        String("last_working_date" in b.terms ? b.terms.last_working_date : ""),
      ),
    );
  if (!open.length)
    return said("No resignation or termination is open: every exit on record is completed or withdrawn.");
  const clearanceOf = (record: HrLifecycleCaseRecord) => {
    const found = clearances.find(
      (entry) =>
        entry.terms.kind === "clearance" && entry.terms.exit_case_id === record.id && entry.state !== "cancelled",
    );
    return found
      ? `${codeOf(found)} · ${lifecycleState(found.state)}`
      : record.state === "approved"
        ? "Not opened"
        : "—";
  };
  const lastDay = (record: HrLifecycleCaseRecord) =>
    "last_working_date" in record.terms ? readableDate(record.terms.last_working_date) : "—";
  const approved = open.filter((record) => record.state === "approved");
  return said(
    `${plural(open.length, "exit is", "exits are")} open: ${counts(open)}.${approved.length ? ` Approved exits are completed (employment ended) once their clearance and final settlement are approved: ask "complete the exit of ${codeOf(approved[0]!)}".` : ""}`,
    {
      evidence: open
        .slice(0, assistantEvidenceLimit)
        .map((record) => evidenceOf(record, `Last working day ${lastDay(record)} · ${lifecycleState(record.state)}`)),
      table: {
        caption: "Open resignations and terminations",
        columns: ["Case", "Employee", "Kind", "Last working day", "Status", "Clearance"],
        rows: open
          .slice(0, assistantTableLimit)
          .map((record) => [
            codeOf(record),
            employeeOf(record),
            record.kind === "termination" ? "Termination" : "Resignation",
            lastDay(record),
            lifecycleState(record.state),
            clearanceOf(record),
          ]),
      },
      has_more: open.length > assistantTableLimit,
    },
  );
}
