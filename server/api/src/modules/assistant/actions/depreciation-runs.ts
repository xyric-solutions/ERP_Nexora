import {
  assetDepreciationActionSchema,
  assetDepreciationInputSchema,
  type AssetDepreciationRun,
} from "@nexora/contracts";
import { z } from "zod";
import {
  companyToday,
  dateField,
  money,
  readableDate,
  textField,
  valueOf,
  type ActionContext,
  type ActionDefinition,
  type ActionField,
  type ActionTarget,
  type FieldChoice,
  type ReadBack,
} from "./fields.js";

/**
 * Month-end depreciation (assistant plan, Phase FA, FA4): a run prepared for one calendar month
 * (Fixed Assets works out every asset's depreciation and why any is skipped), submitted,
 * approved or rejected by a checker other than its maker, posted once the month has ended, and
 * a posted run reversed by another user. Fixed Assets decides: assets.asset.depreciate to prepare,
 * submit and post, assets.asset.approve to decide, assets.asset.reverse to reverse; each step
 * re-checks the run against the assets as they are now; a reversal is dated from the month's end
 * to today. Posting puts the month's depreciation in the general ledger (approved defaults, 5b).
 */

type Assets = NonNullable<ActionContext["sources"]["assets"]>;
const assets = (action: ActionContext) => action.sources.assets as Assets;

const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const fullMonths = [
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
/** "Dec 2026" for a month starting on 2026-12-01. */
export const monthLabel = (start: string) => `${monthNames[Number(start.slice(5, 7)) - 1]} ${start.slice(0, 4)}`;
const shiftMonth = (start: string, by: number) => {
  const date = new Date(`${start}T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + by);
  return date.toISOString().slice(0, 8) + "01";
};

/** The first day of the month named ("December 2026", "dec", "2026-12", "12/2026", "this month", "last month"). */
export function monthOf(text: string, today: string): string | undefined {
  const value = text.trim().toLowerCase().replace(/[,.]/g, " ").replace(/\s+/g, " ");
  const current = `${today.slice(0, 8)}01`;
  if (/^(?:this|the current|current) month$/.test(value)) return current;
  if (/^(?:last|previous|the previous|the last) month$/.test(value)) return shiftMonth(current, -1);
  const iso = /^(\d{4})-(\d{1,2})$/.exec(value);
  const slashed = /^(\d{1,2})\/(\d{4})$/.exec(value);
  const [given, number] = iso ? [iso[1]!, Number(iso[2])] : slashed ? [slashed[2]!, Number(slashed[1])] : ["", 0];
  if (given) return number >= 1 && number <= 12 ? `${given}-${String(number).padStart(2, "0")}-01` : undefined;
  const match = /^([a-z]+)(?: (\d{4}))?$/.exec(value);
  if (!match) return undefined;
  const index = match[1]!.length >= 3 ? fullMonths.findIndex((name) => name.startsWith(match[1]!.slice(0, 3))) : -1;
  if (index < 0 || !fullMonths[index]!.startsWith(match[1]!)) return undefined;
  const month = String(index + 1).padStart(2, "0");
  // A month without a year is the latest one that has started.
  const year =
    match[2] ??
    (`${today.slice(0, 4)}-${month}-01` > current ? String(Number(today.slice(0, 4)) - 1) : today.slice(0, 4));
  return `${year}-${month}-01`;
}

/** The company's period covering exactly one calendar month, for the month named. */
const monthField: ActionField = {
  key: "period_id",
  label: "Month",
  prompt: "Which month is the depreciation for, such as November 2026?",
  required: true,
  input: "choice",
  async choices(action) {
    const today = await companyToday(action);
    const { periods } = await assets(action).repository.options(action.context, action.company);
    const current = `${today.slice(0, 8)}01`;
    return periods
      .filter((period) => period.start.endsWith("-01") && period.start <= current)
      .slice(0, 3)
      .map((period): FieldChoice => ({ label: monthLabel(period.start), value: monthLabel(period.start) }));
  },
  async parse(text, action) {
    const today = await companyToday(action);
    const start = monthOf(text, today);
    if (!start) return { error: "Name the month, such as November 2026 or last month." };
    if (start > `${today.slice(0, 8)}01`)
      return { error: `${monthLabel(start)} hasn't started yet, so there is nothing to depreciate for it.` };
    const { periods } = await assets(action).repository.options(action.context, action.company);
    const period = periods.find((entry) => entry.start === start);
    if (!period)
      return {
        error: `There is no accounting period for ${monthLabel(start)} in this company. Periods are set up in Finance › Fiscal periods.`,
      };
    return { value: period.id, display: monthLabel(start), meta: { start: period.start, end: period.end } };
  },
};

// ——— reading a run back ———

export const runStateNames: Record<string, string> = {
  draft: "Draft",
  submitted: "Waiting for approval",
  approved: "Approved, not yet posted",
  rejected: "Rejected",
  posted: "Posted",
  reversed: "Reversed",
};

async function currencyOf(action: ActionContext) {
  return (await assets(action).repository.options(action.context, action.company)).base_currency;
}

/** Who may approve (or reverse) a run made by this maker, in words. */
async function checkerNames(action: ActionContext, maker: string, permission = "assets.asset.approve") {
  const reports = assets(action).reports;
  if (!reports?.assistantApprovers) return "";
  const people = await reports.assistantApprovers(action.context, action.company, maker, 20, permission);
  const names = people.slice(0, 4).map((person) => person.name);
  const listed = names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return listed + (people.length > 4 ? " or others" : "");
}

function counts(run: AssetDepreciationRun) {
  const due = run.details.filter((detail) => !detail.skip_reason);
  return { due: due.length, skipped: run.details.length - due.length };
}

export async function runReadBack(action: ActionContext, id: string): Promise<ReadBack | undefined> {
  const run = await assets(action).reports?.assistantRun?.(action.context, action.company, id);
  if (!run) return undefined;
  const currency = await currencyOf(action);
  const state = runStateNames[run.state] ?? run.state;
  const { due, skipped } = counts(run);
  const amount = `${currency} ${money(run.total)}`;
  const month = monthLabel(run.start);
  let note: string | undefined;
  if (run.state === "draft")
    note = `It depreciates ${due} asset${due === 1 ? "" : "s"}${skipped ? `; ${skipped} ${skipped === 1 ? "is" : "are"} skipped (not in service, already depreciated or not started)` : ""}.${Number(run.total) > 0 ? "" : " There is nothing to post, so it can't go further."}`;
  else if (run.state === "submitted") {
    const names = await checkerNames(action, run.maker_id);
    note = `It is waiting for a user with Fixed Assets approval other than its maker to approve it${names ? `: ${names}` : ""}.`;
  } else if (run.state === "approved")
    note =
      run.end > (await companyToday(action))
        ? `It can be posted once ${month} has ended, on or after ${readableDate(run.end)}.`
        : "It is approved and can be posted.";
  else if (run.state === "posted")
    note = `It is posted${run.journal_reference ? ` (journal ${run.journal_reference})` : ""}; it can only be reversed, by a user other than its maker.`;
  return {
    name: `for ${month} (${state.toLowerCase()}, ${amount})`,
    evidence: {
      source: "asset-depreciation-run",
      record_id: run.id,
      label: run.code,
      detail: `${month} · ${amount} for ${due} asset${due === 1 ? "" : "s"} · ${state}`,
    },
    facts: { state: run.state, maker: run.maker_id, total: run.total, month: run.start },
    ...(note ? { note } : {}),
  };
}

// ——— preparing a month ———

export const depreciationRunCreate: ActionDefinition = {
  id: "depreciation-run.create",
  mode: "create",
  record: "depreciation-run",
  noun: "depreciation run",
  label: "New depreciation run",
  permissions: ["assets.asset.read", "assets.asset.depreciate"],
  available: (sources) => Boolean(sources.assets?.depreciation && sources.assets.reports?.assistantRun),
  fields: [monthField],
  form: {
    schema: assetDepreciationInputSchema,
    set: {
      company_id: "The company in use.",
      asset_ids:
        "Not sent: every asset in the company is worked out, and Fixed Assets skips each one not due (not in service, already depreciated for the month or not started), saying why.",
      reason: 'Recorded as "Depreciation for <month> prepared through the Nexora assistant."',
    },
  },
  async execute(action, values, key) {
    const run = await assets(action).depreciation!.create(
      action.context,
      assetDepreciationInputSchema.parse({
        company_id: action.company,
        period_id: values.period_id!.value,
        reason: `Depreciation for ${values.period_id!.display} prepared through the Nexora assistant.`,
      }),
      key,
    );
    return { id: run.id };
  },
  readBack: runReadBack,
  expect: (values) => ({ state: "draft", month: values.period_id!.meta?.start ?? "" }),
  notice:
    "This prepares the month's run as a draft: Fixed Assets works out each asset's depreciation; nothing is posted yet. It is then submitted, approved by another user and posted once the month has ended.",
  nextStep: "Next step: check the amount, then submit it for approval.",
};

// ——— steps: submit → approve (or reject, final) → post; reverse a posted run ———

type Step = "submit" | "approve" | "reject" | "post" | "reverse";
const permissionOf: Record<Step, string> = {
  submit: "assets.asset.depreciate",
  approve: "assets.asset.approve",
  reject: "assets.asset.approve",
  post: "assets.asset.depreciate",
  reverse: "assets.asset.reverse",
};
const checkerSteps: readonly Step[] = ["approve", "reject", "reverse"];
const outcomes: Record<Step, string> = {
  submit: "submitted",
  approve: "approved",
  reject: "rejected",
  post: "posted",
  reverse: "reversed",
};
const defaultReason: Record<Step, string> = {
  submit: "Submitted for approval through the Nexora assistant.",
  approve: "Approved through the Nexora assistant.",
  reject: "Rejected through the Nexora assistant.",
  post: "Posted through the Nexora assistant.",
  reverse: "Reversed through the Nexora assistant.",
};
const reasonText = z.string().trim().max(500);
const reasonField = (label: string, prompt: string, required: boolean): ActionField => ({
  ...textField("reason", label, prompt, required ? reasonText.min(3) : reasonText, {
    required,
    hint: required ? "Give a reason of 3 to 500 characters." : "Keep the note to 500 characters.",
  }),
  ...(required ? {} : { skipped: "None given" }),
});

async function runTarget(action: ActionContext, run: AssetDepreciationRun): Promise<ActionTarget> {
  const currency = await currencyOf(action);
  const { due, skipped } = counts(run);
  return {
    id: run.id,
    code: run.code,
    name: "",
    version: run.version,
    state: run.state,
    record: run,
    values: {},
    facts: [
      { field: "Run", value: `${run.code} · ${monthLabel(run.start)}` },
      { field: "Depreciation", value: `${currency} ${money(run.total)}` },
      { field: "Assets", value: `${due} depreciated${skipped ? `, ${skipped} skipped` : ""}` },
      { field: "Status", value: runStateNames[run.state] ?? run.state },
    ],
  };
}

function runStep(
  step: Step,
  options: {
    label: string;
    done: string;
    verbs: readonly string[];
    from: readonly string[];
    fields: ActionField[];
    notice: string;
    manual?: boolean;
  },
): ActionDefinition {
  const checker = checkerSteps.includes(step);
  return {
    id: `depreciation-run.${step}`,
    mode: "step",
    record: "depreciation-run",
    noun: "depreciation run",
    label: options.label,
    done: options.done,
    verbs: options.verbs,
    from: options.from,
    example: "DEP-001",
    permissions: ["assets.asset.read", permissionOf[step]],
    available: (sources) => Boolean(sources.assets?.depreciation && sources.assets.reports?.assistantRun),
    fields: options.fields,
    notice: options.notice,
    fresh: true,
    offer: (facts, action) => !checker || facts.maker !== action.context.actor.userId,
    ...(options.manual ? { manual: true } : {}),
    async load(action, identifier) {
      const run = await assets(action).reports?.assistantRun?.(action.context, action.company, identifier);
      return run ? runTarget(action, run) : undefined;
    },
    missing: (identifier) =>
      `I couldn't find a depreciation run "${identifier.trim()}". Name it by its code, such as DEP-001; ask "depreciation runs" to see them.`,
    stateLabel: (state) => `is ${(runStateNames[state] ?? state).toLowerCase()}`,
    async ready(action, target) {
      const run = target.record as AssetDepreciationRun;
      if (checker && run.maker_id === action.context.actor.userId) {
        const names = await checkerNames(action, run.maker_id, permissionOf[step]);
        return `You prepared ${run.code}, so another user with the Fixed Assets ${step === "reverse" ? "reversal" : "approval"} permission must ${options.verbs[0]} it${names ? `: ${names}` : ""} (Fixed Assets' maker-checker rule).`;
      }
      if (step !== "reject" && step !== "reverse" && Number(run.total) <= 0)
        return `${run.code} has no depreciation to post (every asset is skipped), so it can't go further. Reject it, or prepare the month again once assets are due.`;
      if (step === "post" && run.end > (await companyToday(action)))
        return `${run.code} is for ${monthLabel(run.start)}, which hasn't ended: depreciation can be posted on or after ${readableDate(run.end)}.`;
      return undefined;
    },
    async preview(action, values) {
      if (step !== "submit") return {};
      const names = await checkerNames(action, valueOf(values, "_maker") ?? action.context.actor.userId);
      return {
        rows: [
          {
            field: "Can approve it",
            value: names || "Nobody but its maker has Fixed Assets approval in this company yet",
          },
        ],
      };
    },
    given: (target) => ({ _maker: { value: (target.record as AssetDepreciationRun).maker_id, display: "" } }),
    problem(values, target) {
      const run = target?.record as AssetDepreciationRun | undefined;
      const date = valueOf(values, "reversal_date");
      if (step === "reverse" && run && date && date < run.end)
        return `The reversal date can't be before ${readableDate(run.end)}, the end of the month it depreciated.`;
      return undefined;
    },
    async execute(action, values, key, target) {
      // Read again so the version sent is the one it has now.
      const run =
        (await assets(action).reports?.assistantRun?.(action.context, action.company, target!.id)) ??
        (target!.record as AssetDepreciationRun);
      const reason = valueOf(values, "reason")?.trim();
      await assets(action).depreciation!.action(
        action.context,
        run.id,
        assetDepreciationActionSchema.parse({
          company_id: action.company,
          expected_version: run.version,
          action: step,
          reason: reason && reason.length >= 3 ? reason : defaultReason[step],
          ...(step === "reverse" ? { reversal_date: valueOf(values, "reversal_date") } : {}),
        }),
        key,
      );
      return { id: run.id };
    },
    readBack: runReadBack,
    expect: () => ({ state: outcomes[step] }),
    refused: () =>
      step === "reject" || step === "reverse"
        ? undefined
        : "If an asset changed since the run was prepared, Fixed Assets refuses it: reject it and prepare the month again.",
  };
}

export const depreciationRunStepActions: readonly ActionDefinition[] = [
  runStep("submit", {
    label: "Submit for approval",
    done: "Submitted",
    verbs: ["submit", "send"],
    from: ["draft"],
    fields: [],
    notice:
      "Submitting sends the run for approval. A user with Fixed Assets approval other than its maker approves or rejects it.",
  }),
  runStep("approve", {
    label: "Approve",
    done: "Approved",
    verbs: ["approve"],
    from: ["submitted"],
    fields: [reasonField("Approval note", "Any approval note? Skip if none.", false)],
    notice: "Approving lets it be posted once the month has ended. Nothing reaches the ledger until it is posted.",
  }),
  runStep("reject", {
    label: "Reject",
    done: "Rejected",
    verbs: ["reject", "decline"],
    from: ["submitted"],
    fields: [reasonField("Reason", "Why is it rejected?", true)],
    notice: "Rejecting is final for this run; the month can be prepared again as a new run.",
  }),
  runStep("post", {
    label: "Post",
    done: "Posted",
    verbs: ["post"],
    from: ["approved"],
    fields: [],
    notice:
      "Posting puts the month's depreciation in the general ledger, dated the last day of the month, and updates each asset's accumulated depreciation. It can only be undone by a reversal.",
  }),
  runStep("reverse", {
    label: "Reverse",
    done: "Reversed",
    verbs: ["reverse"],
    from: ["posted"],
    fields: [
      dateField("reversal_date", "Reversal date", "On what date should it be reversed?", { notFuture: true }),
      reasonField("Reason", "Why is it reversed?", true),
    ],
    notice:
      "Reversing posts an equal and opposite journal on the reversal date and restores each asset's depreciation to before the run. Any later financial event on those assets has to be reversed first.",
    manual: true,
  }),
];

// ——— what people ask ———

const lead = String.raw`^(?:please |can you |could you |i want to |i need to |i'd like to |let'?s )?`;
const prepare = new RegExp(
  String.raw`${lead}(?:(?:run|prepare|calculate|compute|generate|create|start|do)(?: the| a| an)?(?: new)?(?: month-?end| monthly)? depreciation(?: run)?|depreciate (?:the |all |our )?(?:fixed )?assets)(?: (?:for|of) (?:the )?(.+?))?[.!?]?$`,
  "i",
);
const postMonth = new RegExp(
  String.raw`${lead}post (?:the )?(?:month-?end )?depreciation(?: (?:for|of) (?:the )?(.+?))?[.!?]?$`,
  "i",
);

export function matchDepreciationRunRequest(
  question: string,
): { definition: ActionDefinition; request: { fields?: Record<string, string> } } | { message: string } | undefined {
  const text = question.trim().replace(/\s+/g, " ");
  const prepared = prepare.exec(text);
  if (prepared)
    return { definition: depreciationRunCreate, request: prepared[1] ? { fields: { period_id: prepared[1] } } : {} };
  const posted = postMonth.exec(text);
  if (posted)
    return {
      message: `Depreciation is posted run by run: ask "run depreciation for ${posted[1] ?? "November 2026"}" to prepare the month, then submit it; once another user approves it, ask "post DEP-…" with its code. Ask "depreciation runs" to see the runs and their codes.`,
    };
  return undefined;
}
