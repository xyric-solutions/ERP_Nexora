import { randomUUID } from "node:crypto";
import { budgetActionSchema, budgetQuerySchema, type BudgetDetail, type BudgetVersion } from "@nexora/contracts";
import { z } from "zod";
import type { ActionRequest } from "./engine.js";
import {
  choiceField,
  money,
  textField,
  valueOf,
  type ActionContext,
  type ActionDefinition,
  type ActionField,
  type ActionTarget,
  type ReadBack,
} from "./fields.js";

/**
 * A budget version's approval (assistant plan, Phase BU, BU2): a draft or rejected version is
 * submitted to an approver the user chooses, then approved or rejected by that reviewer. Budget
 * decides: the approver can't be anyone who prepared or changed the version (or the submitter),
 * must hold budget.plan.approve in the company, only the assigned reviewer decides, and the
 * allocations must still match what was submitted. Every write carries the version it was read at.
 */

type Budget = NonNullable<ActionContext["sources"]["budget"]>;
const budget = (action: ActionContext) => action.sources.budget as Budget;

export const budgetStateNames: Record<string, string> = {
  draft: "Draft",
  submitted: "Waiting for approval",
  approved: "Approved",
  rejected: "Rejected",
};
const totalOf = (version: BudgetVersion) => `${version.currency} ${money(version.total)}`;
const query = (action: ActionContext, extra: Record<string, unknown> = {}) =>
  budgetQuerySchema.parse({ company_id: action.company, limit: 100, ...extra });

type Step = "submit" | "approve" | "reject";
/** The versions each step is taken on, in order of preference when only the plan is named. */
const statesFor: Record<Step, readonly BudgetVersion["state"][]> = {
  submit: ["draft", "rejected"],
  approve: ["submitted"],
  reject: ["submitted"],
};

/**
 * One version by its plan's code ("BGT-001", "BGT-001 version 2") or the plan's name ("the fleet
 * budget"): the version named, else the latest one the step applies to, else the latest.
 */
export async function findBudgetVersion(
  action: ActionContext,
  identifier: string,
  step?: Step,
): Promise<BudgetVersion | undefined> {
  const wanted = identifier
    .trim()
    .toLowerCase()
    .replace(/^["“']|["”']$/g, "");
  const number = /\b(?:version|v) ?(\d{1,4})\b/.exec(wanted)?.[1];
  const code = /\bbgt-\d{1,6}\b/.exec(wanted)?.[0];
  const words = wanted
    .replace(/\b(?:version|v) ?\d{1,4}\b/, "")
    .replace(/^(?:the|our) /, "")
    .replace(/\b(?:budget|plan)\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const { plans, versions } = await budget(action).records.directory(action.context, query(action));
  const matches = code
    ? plans.filter((plan) => plan.code.toLowerCase() === code)
    : words
      ? plans.filter((plan) => plan.name.toLowerCase().includes(words))
      : [];
  const candidates = versions.filter((version) => matches.some((plan) => plan.id === version.plan_id));
  if (number) {
    const found = candidates.filter((version) => version.number === Number(number));
    return found.length === 1 ? found[0] : undefined;
  }
  // A plan named by words may match several years ("the operating budget"): a version waiting for this step
  // decides, else the latest fiscal year.
  const { calendars } = await budget(action).records.options(action.context, query(action, { limit: 1 }));
  const start = (version: BudgetVersion) =>
    calendars.find((calendar) => calendar.id === version.fiscal_calendar_id)?.start ?? "";
  const latest = [...candidates].sort((a, b) => start(b).localeCompare(start(a)) || b.number - a.number);
  const ready = step ? latest.filter((version) => statesFor[step].includes(version.state)) : [];
  return ready[0] ?? latest[0];
}

/** Who prepared or changed it: none of them may approve it (Budget's own rule). */
const makersOf = (detail: BudgetDetail) => [
  detail.record.created_by,
  ...detail.history.filter((entry) => !["approve", "reject"].includes(entry.action)).map((entry) => entry.actor_id),
];

/** The company's budget approvers who may take this version: anyone with approval but its makers. */
async function approversFor(action: ActionContext, detail: BudgetDetail, submitter: string) {
  const options = await budget(action).records.options(action.context, query(action, { limit: 1 }));
  const makers = new Set([...makersOf(detail), submitter]);
  return options.approvers.filter((approver) => !makers.has(approver.id));
}

async function approverName(action: ActionContext, id: string | null) {
  if (!id) return undefined;
  const options = await budget(action).records.options(action.context, query(action, { limit: 1 }));
  return options.approvers.find((approver) => approver.id === id)?.name;
}

function budgetTarget(version: BudgetVersion, detail: BudgetDetail): ActionTarget {
  return {
    id: version.id,
    code: version.plan_code,
    name: `${version.plan_name}, version ${version.number}`,
    version: version.version,
    state: version.state,
    record: { version, detail },
    values: {},
    facts: [
      { field: "Budget", value: `${version.plan_code} · ${version.plan_name}` },
      { field: "Version", value: `${version.number} · ${version.name}` },
      {
        field: "Total",
        value: `${totalOf(version)} over ${detail.lines.length} account${detail.lines.length === 1 ? "" : "s"}`,
      },
      { field: "State", value: budgetStateNames[version.state] ?? version.state },
    ],
  };
}

export async function budgetReadBack(action: ActionContext, id: string): Promise<ReadBack | undefined> {
  const detail = await budget(action).records.detail(action.context, action.company, id);
  const version = detail.record;
  const state = budgetStateNames[version.state] ?? version.state;
  let note: string | undefined;
  if (version.state === "submitted") {
    const name = await approverName(action, version.approver_id);
    note =
      version.approver_id === action.context.actor.userId
        ? "It is waiting for your decision."
        : `It is waiting for ${name ?? "the assigned reviewer"} to approve or reject it.`;
  } else if (version.state === "rejected") note = "It can be corrected in Budget & Planning and submitted again.";
  else if (version.state === "approved")
    note = `Ask "budget vs actual for ${version.plan_code}" to compare it with spending.`;
  return {
    name: `${version.plan_code} ${version.plan_name}, version ${version.number} (${state.toLowerCase()}, ${totalOf(version)})`,
    evidence: {
      source: "budget-version",
      record_id: version.id,
      label: version.plan_code,
      detail: `${version.name} · ${state} · ${totalOf(version)}`,
    },
    facts: {
      name: version.name,
      state: version.state,
      maker: version.created_by,
      approver: version.approver_id ?? "",
      total: version.total,
    },
    ...(note ? { note } : {}),
  };
}

// ——— steps: submit (to a chosen approver) → approve or reject ———

const reasonText = z.string().trim().max(2000);
const reasonField = (label: string, prompt: string, required: boolean): ActionField => ({
  ...textField("reason", label, prompt, required ? reasonText.min(3) : reasonText, {
    required,
    hint: required ? "Give a reason of 3 to 2,000 characters." : "Keep the note to 2,000 characters.",
  }),
  ...(required ? {} : { skipped: "None given" }),
});
const defaultReason: Record<Step, string> = {
  submit: "Submitted for approval through the Nexora assistant.",
  approve: "Approved through the Nexora assistant.",
  reject: "Rejected through the Nexora assistant.",
};
const outcomes: Record<Step, string> = { submit: "submitted", approve: "approved", reject: "rejected" };
const permissionOf: Record<Step, string> = {
  submit: "budget.plan.submit",
  approve: "budget.plan.approve",
  reject: "budget.plan.approve",
};

const approverField: ActionField = choiceField(
  "approver_id",
  "Approver",
  "Who should approve it?",
  async (action, scope) => {
    const id = valueOf(scope.values, "_version");
    if (!id) return [];
    const detail = await budget(action).records.detail(action.context, action.company, id);
    return (await approversFor(action, detail, action.context.actor.userId)).map((approver) => ({
      value: approver.id,
      label: approver.name,
    }));
  },
);

function budgetStep(
  step: Step,
  options: { label: string; done: string; verbs: readonly string[]; fields: readonly ActionField[]; notice: string },
): ActionDefinition {
  const checker = step !== "submit";
  return {
    id: `budget-version.${step}`,
    mode: "step",
    record: "budget-version",
    noun: "budget",
    label: options.label,
    done: options.done,
    verbs: options.verbs,
    from: statesFor[step],
    example: "BGT-001",
    permissions: ["budget.plan.read", permissionOf[step]],
    available: (sources) => Boolean(sources.budget?.records && sources.budget.governance),
    fields: options.fields,
    notice: options.notice,
    // A reason and an approver belong to this version and this step only.
    fresh: true,
    // Offered only to the assigned reviewer, never to whoever prepared it.
    offer: (facts, action) =>
      !checker || (facts.approver === action.context.actor.userId && facts.maker !== action.context.actor.userId),
    async load(action, identifier) {
      const version = await findBudgetVersion(action, identifier, step);
      if (!version) return undefined;
      const detail = await budget(action).records.detail(action.context, action.company, version.id);
      return budgetTarget(detail.record, detail);
    },
    missing: (identifier) =>
      `I couldn't find one budget "${identifier.trim()}". Name it by its code, such as BGT-001 (add "version 2" for an earlier version); ask "show our budgets" to see them.`,
    stateLabel: (state) =>
      state === "approved"
        ? "is approved: a change is made as a new revision"
        : state === "submitted"
          ? "is waiting for approval"
          : `is ${(budgetStateNames[state] ?? state).toLowerCase()}`,
    async ready(action, target) {
      const { detail } = target.record as { version: BudgetVersion; detail: BudgetDetail };
      const version = detail.record;
      const me = action.context.actor.userId;
      if (step === "submit") {
        if (!detail.lines.length)
          return `${version.plan_code} version ${version.number} has no budget lines yet, so there is nothing to submit. Add its allocations in Budget & Planning › Budget Entry first.`;
        if (!(await approversFor(action, detail, me)).length)
          return `Nobody in this company can approve ${version.plan_code} version ${version.number}: Budget needs a user with budget approval who didn't prepare or change it. Ask an administrator to give another user budget.plan.approve.`;
        return undefined;
      }
      const reviewer = (await approverName(action, version.approver_id)) ?? "the assigned reviewer";
      if (makersOf(detail).includes(me))
        return `You prepared or changed ${version.plan_code} version ${version.number}, so another user must ${options.verbs[0]} it: it was sent to ${reviewer} (Budget's maker-checker rule).`;
      if (version.approver_id !== me)
        return `${version.plan_code} version ${version.number} was sent to ${reviewer}, and only the assigned reviewer can approve or reject it.`;
      return undefined;
    },
    // The version, hidden: the approver choices exclude whoever prepared or changed it.
    given: (target) => ({ _version: { value: target.id, display: "" } }),
    async execute(action, values, key, target) {
      // Read again so the version sent is the one it has now.
      const detail = await budget(action).records.detail(action.context, action.company, target!.id);
      const reason = valueOf(values, "reason")?.trim();
      const approver = valueOf(values, "approver_id");
      await budget(action).governance.action(
        action.context,
        detail.record.id,
        budgetActionSchema.parse({
          company_id: action.company,
          expected_version: detail.record.version,
          action: step,
          reason: reason && reason.length >= 3 ? reason : defaultReason[step],
          ...(step === "submit" && approver ? { approver_id: approver } : {}),
        }),
        key,
        randomUUID(),
      );
      return { id: detail.record.id };
    },
    readBack: budgetReadBack,
    expect: () => ({ state: outcomes[step] }),
  };
}

export const budgetStepActions: readonly ActionDefinition[] = [
  budgetStep("submit", {
    label: "Submit for approval",
    done: "Submitted",
    verbs: ["submit", "send"],
    fields: [approverField, reasonField("Note", "Any note for the approver? Skip if none.", false)],
    notice:
      "Submitting sends it to the approver you choose; its allocations can't be changed while it waits. The approver can't be anyone who prepared or changed it.",
  }),
  budgetStep("approve", {
    label: "Approve",
    done: "Approved",
    verbs: ["approve"],
    fields: [reasonField("Approval note", "Any approval note? Skip if none.", false)],
    notice:
      "Approving makes it an approved budget: it can then be compared with spending, used for transfers and, once activated in Budget & Planning › Controls, checked against purchases.",
  }),
  budgetStep("reject", {
    label: "Reject",
    done: "Rejected",
    verbs: ["reject", "decline", "return"],
    fields: [reasonField("Reason", "Why is it rejected?", true)],
    notice: "Rejecting returns it with your reason, so it can be corrected and submitted again.",
  }),
];

const lead = String.raw`^(?:please |can you |could you |i want to |i need to |i'd like to |let'?s )?`;
/** "Submit the fleet budget", "approve BGT-001 version 2", "reject the operating budget because …". */
const budgetStepRequest = new RegExp(
  String.raw`${lead}(submit|send|approve|reject|decline) (?:the |our )?((?:BGT-\d{1,6}(?: (?:version|v) ?\d{1,4})?)|(?:(?:(?!because\b|since\b|as\b|for\b|no\b)[a-z][a-z-]* ){1,5}budget(?: (?:version|v) ?\d{1,4})?))(?: for approval)?(?:,? (?:because|as|since|reason:?) (.+))?$`,
  "i",
);

export function matchBudgetStepRequest(
  question: string,
): { definition: ActionDefinition; request: ActionRequest } | undefined {
  const match = budgetStepRequest.exec(question.trim().replace(/\s+/g, " "));
  if (!match) return undefined;
  const [, verb, identifier, reason] = match;
  // "Submit an expense budget claim" and the like aren't a plan.
  if (/^(?:a|an|my|this|that) /i.test(identifier!)) return undefined;
  const step = /^(?:submit|send)$/i.test(verb!) ? "submit" : /^approve$/i.test(verb!) ? "approve" : "reject";
  const definition = budgetStepActions.find((action) => action.id === `budget-version.${step}`)!;
  return {
    definition,
    request: { identifier: identifier!.trim(), ...(reason ? { fields: { reason: reason.trim() } } : {}) },
  };
}
