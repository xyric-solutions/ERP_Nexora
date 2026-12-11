import { changeFiscalPeriodsSchema, type FiscalCalendar } from "@nexora/contracts";
import { z } from "zod";
import type { PeriodCloseBlockers } from "../../finance/periods/source-repository.js";
import { fyLabel, periodDate } from "../accounting-questions.js";
import {
  companyToday,
  readableDate,
  textField,
  valueOf,
  type ActionContext,
  type ActionDefinition,
  type ActionField,
  type ActionTarget,
  type ReadBack,
} from "./fields.js";

/**
 * Fiscal periods (assistant plan, Phase A, A6; decision 5b-3): a month soft-closed (Open → Soft
 * closed), locked (Soft closed → Locked) or reopened (Soft closed → Open), exactly as Finance ›
 * Fiscal periods changes it, each a confirmed step with what it stops and anything that would
 * block it said first. A locked period is reopened only on the screen: that needs a Super Admin's
 * confirmation, which the chat never gives.
 */

type Calendars = NonNullable<ActionContext["sources"]["calendars"]>;
type Detail = Awaited<ReturnType<Calendars["detail"]>>;
type Period = Detail["periods"][number];
interface Found {
  calendar: FiscalCalendar;
  period: Period;
}

const months = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
/** "November 2026": the month in full, as a request names it back ("lock fiscal period November 2026"). */
const monthOf = (period: Period) =>
  `${months[Number(period.period_start.slice(5, 7)) - 1]} ${period.period_start.slice(0, 4)}`;
const stateNames: Record<string, string> = { open: "Open", soft_close: "Soft-closed", closed: "Locked" };
const has = (action: ActionContext, permission: string) => action.context.actor.permissions.includes(permission);

/** The company's fiscal years with their periods, the earliest first. */
async function years(action: ActionContext): Promise<Detail[]> {
  const calendars = action.sources.calendars!;
  const list = await calendars.list(action.context, { company_id: action.company, limit: 100 });
  const details = await Promise.all(
    list.items.map((calendar) => calendars.detail(action.context, action.company, calendar.id)),
  );
  return details.sort((a, b) => a.calendar.year - b.calendar.year);
}

/** "November 2026", "last month", "this month", "period 5" (in the fiscal year covering today), or a period's id. */
async function findPeriod(action: ActionContext, identifier: string): Promise<Found | undefined> {
  const all = await years(action);
  const today = await companyToday(action);
  for (const year of all) {
    const period = year.periods.find((entry) => entry.id === identifier);
    if (period) return { calendar: year.calendar, period };
  }
  const numbered = /^(?:the )?(?:period |p)(\d{1,2})$/i.exec(identifier.trim());
  const date = numbered ? today : periodDate(identifier, today);
  if (!date) return undefined;
  // Active years first, as Finance posts to them; among equals, the latest.
  const covering = all
    .filter(({ calendar }) => calendar.period_start <= date && date <= calendar.period_end)
    .sort(
      (a, b) =>
        Number(b.calendar.status === "active") - Number(a.calendar.status === "active") ||
        b.calendar.year - a.calendar.year,
    )[0];
  const period = numbered
    ? covering?.periods.find((entry) => entry.period_number === Number(numbered[1]))
    : covering?.periods.find((entry) => entry.period_start <= date && date <= entry.period_end);
  return covering && period ? { calendar: covering.calendar, period } : undefined;
}

type Step = "soft-close" | "lock" | "reopen";
const permissionOf: Record<Step, string> = {
  "soft-close": "finance.period.close",
  lock: "finance.period.close",
  reopen: "finance.period.reopen",
};
/** The steps the current user may take on it now, by Finance's rules (a locked period is reopened on the screen). */
export function periodSteps(status: string, action: ActionContext): Step[] {
  const steps: Step[] = [];
  if (status === "open" && has(action, "finance.period.close")) steps.push("soft-close");
  if (status === "soft_close" && has(action, "finance.period.close")) steps.push("lock");
  if (status === "soft_close" && has(action, "finance.period.reopen")) steps.push("reopen");
  return steps;
}

function target({ calendar, period }: Found): ActionTarget {
  return {
    id: period.id,
    code: monthOf(period),
    name: "",
    version: period.version,
    state: period.status,
    record: { calendar, period },
    values: {},
    facts: [
      { field: "Period", value: `${fyLabel(calendar)} period ${period.period_number} · ${monthOf(period)}` },
      { field: "Dates", value: `${readableDate(period.period_start)} to ${readableDate(period.period_end)}` },
      { field: "Status", value: stateNames[period.status] ?? period.status },
    ],
  };
}

async function readBack(action: ActionContext, id: string): Promise<ReadBack | undefined> {
  const found = await findPeriod(action, id);
  if (!found) return undefined;
  const { calendar, period } = found;
  const state = stateNames[period.status] ?? period.status;
  return {
    name: `(${fyLabel(calendar)} period ${period.period_number}, ${state.toLowerCase()})`,
    evidence: {
      source: "fiscal-period",
      record_id: period.id,
      label: monthOf(period),
      detail: `${fyLabel(calendar)} period ${period.period_number} · ${readableDate(period.period_start)} to ${readableDate(period.period_end)} · ${state}`,
    },
    facts: { state: period.status, allowed: periodSteps(period.status, action).join(",") },
    note:
      period.status === "open"
        ? "Entries dated in it can be posted again."
        : period.status === "soft_close"
          ? "Nothing dated in it can be posted until it is reopened."
          : "Nothing dated in it can be posted; reopening it needs a Super Admin on Finance › Fiscal periods.",
  };
}

/** What would stop it closing, in words; empty when nothing does. */
function blockersText(blockers: PeriodCloseBlockers) {
  const few = (codes: string[]) =>
    `${codes.slice(0, 5).join(", ")}${codes.length > 5 ? ` and ${codes.length - 5} more` : ""}`;
  return [
    blockers.unbalanced_journals
      ? `${blockers.unbalanced_journals} posted journal${blockers.unbalanced_journals === 1 ? " is" : "s are"} unbalanced`
      : "",
    blockers.draft_journals.length ? `draft journals ${few(blockers.draft_journals)} are dated in it` : "",
    blockers.bank_payments.length
      ? `bank payments ${few(blockers.bank_payments)} are submitted or approved but not posted`
      : "",
    blockers.bank_receipts.length
      ? `bank receipts ${few(blockers.bank_receipts)} are submitted or approved but not posted`
      : "",
    blockers.pending_events
      ? `${blockers.pending_events} accounting entr${blockers.pending_events === 1 ? "y" : "ies"} from other modules ${blockers.pending_events === 1 ? "is" : "are"} not posted yet`
      : "",
  ].filter(Boolean);
}

const reasonText = z.string().trim().min(3).max(500);
const reasonField = (prompt: string, required: boolean): ActionField => ({
  ...textField("reason", "Reason", prompt, required ? reasonText : z.string().trim().max(500), {
    required,
    hint: required ? "Give a reason of 3 to 500 characters." : "Keep the note to 500 characters.",
  }),
  ...(required ? {} : { skipped: "None given" }),
});
const defaultReason = "Soft-closed from the Nexora assistant.";
const outcome: Record<Step, "soft_close" | "closed" | "open"> = {
  "soft-close": "soft_close",
  lock: "closed",
  reopen: "open",
};

function periodStep(
  step: Step,
  options: {
    label: string;
    done: string;
    verbs: readonly string[];
    from: readonly string[];
    field: ActionField;
    notice: string;
  },
): ActionDefinition {
  return {
    id: `fiscal-period.${step}`,
    mode: "step",
    record: "fiscal-period",
    noun: "fiscal period",
    label: options.label,
    done: options.done,
    verbs: options.verbs,
    from: options.from,
    example: "November 2026",
    permissions: ["platform.fiscal_calendar.read", "platform.accounting_period.read", permissionOf[step]],
    available: (sources) => Boolean(sources.calendars && sources.periods),
    fields: [options.field],
    fresh: true,
    offer: (facts) => (facts.allowed ?? "").split(",").includes(step),
    notice: options.notice,
    async load(action, identifier) {
      const found = await findPeriod(action, identifier);
      return found ? target(found) : undefined;
    },
    missing: (identifier) =>
      `I couldn't find a fiscal period for "${identifier.trim()}". Name the month, such as November 2026 or last month; ask "which periods are open" to see them.`,
    unnamed: (verb) => `Tell me which month to ${verb}, for example "${verb} November 2026".`,
    stateLabel: (state) => `is ${(stateNames[state] ?? state).toLowerCase()}`,
    async ready(action, found) {
      const { calendar, period } = found.record as Found;
      if (calendar.status !== "active")
        return `${fyLabel(calendar)} is ${calendar.status === "closed" ? "closed" : "not active yet"}, so its periods can't be changed. Finance changes periods only in an active fiscal year.`;
      if (step === "reopen" && period.status === "closed")
        return `${monthOf(period)} is locked. Reopening a locked period needs a Super Admin's confirmation and a reason on Finance › Fiscal periods; I don't do that from the chat.`;
      return undefined;
    },
    // Finance's own close check, read before confirming: what would make it refuse.
    async preview(action, values) {
      const id = valueOf(values, "_period");
      if (step === "reopen" || !id) return {};
      const pending = await action.sources.periods?.assistantCloseBlockers?.(action.context, action.company, id);
      return pending ? closePreview(pending) : {};
    },
    given: (found) => ({ _period: { value: found.id, display: found.code } }),
    async execute(action, values, key, found) {
      const { calendar, period } = found!.record as Found;
      const reason = valueOf(values, "reason")?.trim();
      await action.sources.periods!.change(
        action.context,
        calendar.id,
        changeFiscalPeriodsSchema.parse({
          company_id: action.company,
          periods: [{ id: period.id, expected_version: period.version }],
          status: outcome[step],
          reason: reason || (step === "soft-close" ? defaultReason : undefined),
          confirm_locked_reopen: false,
        }),
        key,
        key,
      );
      return { id: period.id };
    },
    readBack,
    expect: () => ({ state: outcome[step] }),
  };
}
function closePreview(blockers: PeriodCloseBlockers) {
  const found = blockersText(blockers);
  return found.length
    ? {
        problem: `It can't be closed yet: ${found.join("; ")}. Post, reject or delete them first (Finance's close check).`,
      }
    : {
        rows: [
          {
            field: "Close check",
            value: "Nothing blocks it: no draft journals, unposted bank entries or pending postings.",
          },
        ],
      };
}

export const fiscalPeriodActions: readonly ActionDefinition[] = [
  periodStep("soft-close", {
    label: "Soft-close",
    done: "Soft-closed",
    verbs: ["soft-close", "close"],
    from: ["open"],
    field: reasonField("Any note with it? Skip if none.", false),
    notice:
      "Soft-closing stops anything dated in this month from being posted anywhere in Nexora (journals, bank, sales, purchases, stock) until it is reopened. It can be reopened, or locked later.",
  }),
  periodStep("lock", {
    label: "Lock",
    done: "Locked",
    verbs: ["lock"],
    from: ["soft_close"],
    field: reasonField("Why is it being locked?", true),
    notice:
      "Locking is the final close: from the chat it can't be undone. Reopening a locked period needs a Super Admin's confirmation on Finance › Fiscal periods.",
  }),
  periodStep("reopen", {
    label: "Reopen",
    done: "Reopened",
    verbs: ["reopen"],
    from: ["soft_close", "closed"],
    field: reasonField("Why is it being reopened?", true),
    notice: "Reopening lets entries dated in this month be posted again until it is closed.",
  }),
];

// ——— requests ———

const lead = String.raw`^(?:please |can you |could you |i want to |i need to |i'd like to |let'?s |go ahead and )?`;
const verbs = String.raw`(soft[- ]?close|close and lock|hard[- ]?close|close|lock|finali[sz]e|reopen|re-open|unlock|open)`;
const request = new RegExp(
  String.raw`${lead}${verbs} (?:the )?(?:(?:accounting|fiscal|financial|books for|books of) )?(?:(?:period|month)(?: of| for)? )?(.+?)(?: (?:period|books))?(?:[,.]? (?:because|as|reason:?|since) (.+?))?[.!?]?$`,
  "i",
);
/** "Close the books for November 2026", "close November", "lock last month", "reopen period 5". */
export function matchFiscalPeriodRequest(
  question: string,
): { definition: ActionDefinition; request: { identifier: string; fields?: Record<string, string> } } | undefined {
  const typed = question.trim().replace(/\s+/g, " ");
  const match = request.exec(typed);
  if (!match) return undefined;
  const [, verb, rawTarget, reason] = match;
  const said = verb!.toLowerCase().replace(/\s|-/g, "");
  const named_ = rawTarget!.replace(/^(?:the )?(?:books (?:for|of) )/i, "").trim();
  // "Close period 5": the word "period" was read before the number.
  const target = /^\d{1,2}$/.test(named_) ? `period ${named_}` : named_;
  // Only a month or period: "open the sales page", "close SO-001" or "lock the screen" are something else.
  const numbered = /^(?:the )?(?:period |p)\d{1,2}$/i.test(target);
  const named = numbered || periodDate(target, new Date().toISOString().slice(0, 10)) !== undefined;
  const periodWord = /\b(?:period|month|books)\b/i.test(typed);
  if (!named || (said === "open" && !periodWord)) return undefined;
  const step =
    said === "reopen" || said === "unlock" || said === "open"
      ? "reopen"
      : said === "lock" || said === "closeandlock" || said === "hardclose" || said === "finalise" || said === "finalize"
        ? "lock"
        : "soft-close";
  const definition = fiscalPeriodActions.find((entry) => entry.id === `fiscal-period.${step}`)!;
  return { definition, request: { identifier: target, ...(reason ? { fields: { reason } } : {}) } };
}
