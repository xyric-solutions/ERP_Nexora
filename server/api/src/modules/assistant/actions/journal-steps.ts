import { randomUUID } from "node:crypto";
import {
  decideJournalRequestSchema,
  deleteJournalRequestSchema,
  journalDirectoryQuerySchema,
  journalLineInputSchema,
  reverseJournalRequestSchema,
  submitJournalRequestSchema,
  updateJournalRequestSchema,
  type JournalDetail,
} from "@nexora/contracts";
import { z } from "zod";
import {
  amountField,
  dateField,
  money,
  readableDate,
  sum,
  textField,
  valueOf,
  type ActionContext,
  type ActionDefinition,
  type ActionField,
  type ActionTarget,
  type FieldValues,
  type ReadBack,
} from "./fields.js";

/**
 * Manual journals after they are drafted (assistant plan, Phase A, A2): submitted, then posted
 * or rejected by a user with Finance journal approval, reversed once posted, a draft deleted or
 * its date, reference or (two-line journals) amount changed. Finance decides who may do what
 * (the detail's capabilities); a preparer posts their own journal only with self-approval, and
 * the Super Administrator override is never used from the chat: the approvers are named instead.
 */

type Journals = NonNullable<ActionContext["sources"]["journals"]>;
const journals = (action: ActionContext) => action.sources.journals as Required<Journals>;

const stateNames: Record<string, string> = {
  draft: "Draft",
  submitted: "Waiting for approval",
  posted: "Posted",
  reversed: "Reversed",
};
const list = (names: readonly string[]) =>
  names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
const amountOf = (journal: JournalDetail) => `${journal.currency} ${money(journal.total)}`;
const preparerOf = (journal: JournalDetail) =>
  journal.events.find((event) => event.event_type === "created")?.actor_name ?? "—";
const linesOf = (journal: JournalDetail) =>
  journal.lines
    .slice(0, 4)
    .map((line) =>
      Number(line.debit) > 0
        ? `Dr ${line.account_code} ${money(line.debit)}`
        : `Cr ${line.account_code} ${money(line.credit)}`,
    )
    .join(", ") + (journal.lines.length > 4 ? ` and ${journal.lines.length - 4} more` : "");
const blockerOf = (journal: JournalDetail) =>
  journal.posting_eligibility && !journal.posting_eligibility.eligible
    ? (journal.posting_eligibility.blocker?.message ?? "Its date isn't in an open period.")
    : undefined;

type Step = "submit" | "post" | "reject" | "delete" | "reverse";
/** The steps the current user may take on it now, by Finance's own capabilities (never the override). */
export function journalSteps(journal: JournalDetail): Step[] {
  const can = journal.capabilities;
  const steps: Step[] = [];
  if (can.submit) steps.push("submit");
  if (can.approve && !(can.self_approval_required && can.super_admin_override_available)) steps.push("post");
  if (can.reject) steps.push("reject");
  if (can.delete_draft) steps.push("delete");
  if (can.reverse) steps.push("reverse");
  return steps;
}

/** One manual journal by its number (MJ-2026-000253) or its own reference, when only one has it. */
async function findJournal(action: ActionContext, identifier: string): Promise<JournalDetail | undefined> {
  const wanted = identifier.trim();
  const found = await journals(action).list(
    action.context,
    journalDirectoryQuerySchema.parse({ company_id: action.company, source: "manual", limit: 5 }),
    wanted,
  );
  const manual = found.items.filter((item) => item.source === "manual");
  const exact = manual.filter((item) => item.display_number.toLowerCase() === wanted.toLowerCase());
  const pick = exact.length === 1 ? exact[0] : manual.length === 1 ? manual[0] : undefined;
  return pick ? journals(action).get(action.context, pick.id) : undefined;
}

/** Who else may post what this user prepared, in words ("A or B"). */
async function approverNames(action: ActionContext, except: string) {
  const people = (await journals(action).assistantApprovers(action.context, action.company, except)).filter(
    (person) => person.id !== action.context.actor.userId,
  );
  return people.length
    ? list(people.slice(0, 4).map((person) => person.name)) + (people.length > 4 ? " or others" : "")
    : "";
}

function journalTarget(journal: JournalDetail): ActionTarget {
  return {
    id: journal.id,
    code: journal.display_number,
    name: "",
    version: journal.version ?? 1,
    state: journal.state,
    record: journal,
    values: {},
    facts: [
      { field: "Journal", value: journal.display_number },
      { field: "Date", value: readableDate(journal.journal_date) },
      ...(journal.reference_number ? [{ field: "Reference", value: journal.reference_number }] : []),
      { field: "Amount", value: amountOf(journal) },
      { field: "Lines", value: linesOf(journal) },
      { field: "Status", value: stateNames[journal.state] ?? journal.state },
      { field: "Prepared by", value: preparerOf(journal) },
    ],
  };
}

export async function journalReadBack(action: ActionContext, id: string): Promise<ReadBack | undefined> {
  const journal = await journals(action).get(action.context, id);
  const state = stateNames[journal.state] ?? journal.state;
  let note: string | undefined;
  const blocker = blockerOf(journal);
  if (journal.state === "submitted") {
    const names = journal.maker_user_id ? await approverNames(action, journal.maker_user_id) : "";
    note = names
      ? `It is waiting for a user with Finance journal approval to post it: ${names}.`
      : "It is waiting for a user with Finance journal approval to post it.";
  } else if (journal.state === "posted") note = "It is in the general ledger; a posted journal can only be reversed.";
  else if (journal.state === "draft" && journal.rejection_reason)
    note = `It was returned to draft: ${journal.rejection_reason}`;
  if (blocker && ["draft", "submitted"].includes(journal.state))
    note = `${note ? `${note} ` : ""}It can't be posted yet: ${blocker}`;
  return {
    name: `(${state.toLowerCase()}, ${amountOf(journal)})`,
    evidence: {
      source: "journal",
      record_id: journal.id,
      label: journal.display_number,
      detail: `${state} · ${amountOf(journal)} · ${journal.lines.length} lines`,
    },
    facts: {
      state: journal.state,
      total: sum([journal.total]),
      lines: String(journal.lines.length),
      allowed: journalSteps(journal).join(","),
    },
    ...(note ? { note } : {}),
  };
}

// ——— steps: submit → post (or reject back to draft); delete a draft; reverse a posted one ———

const reasonText = z.string().trim().max(500);
const reasonField = (label: string, prompt: string, required: boolean): ActionField => ({
  ...textField("reason", label, prompt, required ? reasonText.min(3) : reasonText.min(1), {
    required,
    hint: required ? "Give a reason of 3 to 500 characters." : "Keep the note to 500 characters.",
  }),
  ...(required ? {} : { skipped: "None given" }),
});
const permissionOf: Record<Step, string> = {
  submit: "finance.journal.submit",
  post: "finance.journal.approve",
  reject: "finance.journal.reject",
  delete: "finance.journal.delete_draft",
  reverse: "finance.journal.reverse",
};
const outcomes: Record<Step, string> = {
  submit: "submitted",
  post: "posted",
  reject: "draft",
  delete: "deleted",
  reverse: "reversed",
};
const hint = (verb: string, code: string) => `To ${verb} it, ask "${verb} journal ${code} because …".`;

function journalStep(
  step: Step,
  options: {
    label: string;
    done: string;
    verbs: readonly string[];
    from: readonly string[];
    fields: readonly ActionField[];
    notice: string;
    manual?: boolean;
  },
): ActionDefinition {
  return {
    id: `journal.${step}`,
    mode: "step",
    record: "journal",
    noun: "journal",
    label: options.label,
    done: options.done,
    verbs: options.verbs,
    from: options.from,
    example: "MJ-2026-000001",
    permissions: ["finance.journal.read", permissionOf[step]],
    available: (sources) =>
      Boolean(
        sources.journals?.list &&
        sources.journals[step === "post" || step === "reject" ? "decide" : step === "delete" ? "deleteDraft" : step] &&
        sources.journals.assistantApprovers,
      ),
    fields: options.fields,
    notice: options.notice,
    // Answers belong to this journal and this step only (a reason never carries over).
    fresh: true,
    offer: (facts) => (facts.allowed ?? "").split(",").includes(step),
    ...(options.manual
      ? {
          manual: true,
          manualHint: (code: string, target?: ActionTarget) =>
            target && !journalSteps(target.record as JournalDetail).includes(step) ? "" : hint(options.verbs[0]!, code),
        }
      : {}),
    async load(action, identifier) {
      const journal = await findJournal(action, identifier);
      return journal ? journalTarget(journal) : undefined;
    },
    missing: (identifier) =>
      `I couldn't find a manual journal "${identifier.trim()}". Name it by its number, such as MJ-2026-000001; ask "pending journals" to find one.`,
    stateLabel: (state) => `is ${(stateNames[state] ?? state).toLowerCase()}`,
    async ready(action, target) {
      const journal = target.record as JournalDetail;
      const can = journal.capabilities;
      if (step === "post") {
        const blocker = blockerOf(journal);
        if (blocker) return `${journal.display_number} can't be posted: ${blocker}`;
        if (can.self_approval_required && (!can.approve || can.super_admin_override_available)) {
          const names = journal.maker_user_id ? await approverNames(action, journal.maker_user_id) : "";
          return `You prepared ${journal.display_number}, so another user with Finance journal approval must post it${names ? `: ${names}` : ""} (Finance's maker-checker rule; posting your own journal needs self-approval).`;
        }
      }
      if (!journalSteps(journal).includes(step))
        return `You can't ${options.verbs[0]} ${journal.display_number} in this company: Finance doesn't allow it for your role.`;
      return undefined;
    },
    async preview(action) {
      if (step !== "submit") return {};
      const names = await approverNames(action, action.context.actor.userId);
      return {
        rows: [
          {
            field: "Can post it",
            value: names || "Nobody else has Finance journal approval in this company yet",
          },
        ],
      };
    },
    async execute(action, values, key, target) {
      // The journal is read again so the version sent is the one it has now.
      const journal = await journals(action).get(action.context, target!.id);
      const version = journal.version ?? target!.version;
      const reason = valueOf(values, "reason")?.trim();
      const id = journal.id;
      if (step === "submit")
        await journals(action).submit(
          action.context,
          id,
          submitJournalRequestSchema.parse({ expected_version: version }),
          key,
          randomUUID(),
        );
      else if (step === "post")
        // Never a reason: with one, Finance would treat a preparer's post as a Super Administrator override.
        await journals(action).decide(
          action.context,
          id,
          decideJournalRequestSchema.parse({
            expected_version: version,
            action: "post",
            confirmed: true,
            ...(reason ? { approval_note: reason } : {}),
          }),
          key,
          randomUUID(),
        );
      else if (step === "reject")
        await journals(action).decide(
          action.context,
          id,
          decideJournalRequestSchema.parse({ expected_version: version, action: "reject", reason }),
          key,
          randomUUID(),
        );
      else if (step === "delete") {
        await journals(action).deleteDraft(
          action.context,
          id,
          deleteJournalRequestSchema.parse({ expected_version: version, reason }),
          key,
          randomUUID(),
        );
        return { id: `${id}|${journal.display_number}` };
      } else
        await journals(action).reverse(
          action.context,
          id,
          reverseJournalRequestSchema.parse({
            expected_version: version,
            reversal_date: valueOf(values, "reversal_date")!,
            reason,
          }),
          key,
          randomUUID(),
        );
      return { id };
    },
    readBack:
      step === "delete"
        ? async (action, id) => {
            const [record, code] = id.split("|") as [string, string];
            const found = await journals(action).list(
              action.context,
              journalDirectoryQuerySchema.parse({ company_id: action.company, source: "manual", limit: 5 }),
              code,
            );
            const still = found.items.some((item) => item.id === record);
            return {
              name: "",
              evidence: { source: "journal", record_id: record, label: code, detail: "Deleted" },
              facts: { state: still ? "present" : "deleted" },
            };
          }
        : journalReadBack,
    expect: () => ({ state: outcomes[step] }),
  };
}

export const journalStepActions: readonly ActionDefinition[] = [
  journalStep("submit", {
    label: "Submit for approval",
    done: "Submitted",
    verbs: ["submit", "send"],
    from: ["draft"],
    fields: [],
    notice:
      "Submitting sends it for approval; it can't be changed while it waits. A user with Finance journal approval then posts it or returns it to draft.",
  }),
  journalStep("post", {
    label: "Approve and post",
    done: "Posted",
    verbs: ["post", "approve"],
    from: ["submitted"],
    fields: [reasonField("Approval note", "Any approval note? Skip if none.", false)],
    notice:
      "Posting puts it in the general ledger in its period. A posted journal can't be changed or deleted, only reversed.",
  }),
  journalStep("reject", {
    label: "Reject",
    done: "Rejected",
    verbs: ["reject", "decline"],
    from: ["submitted"],
    fields: [reasonField("Reason", "Why is it rejected?", true)],
    notice: "Rejecting returns it to draft with your reason, so it can be corrected and submitted again.",
  }),
  journalStep("delete", {
    label: "Delete draft",
    done: "Deleted",
    verbs: ["delete", "remove"],
    from: ["draft"],
    fields: [reasonField("Reason", "Why is it deleted?", true)],
    notice: "This deletes the draft for good (Finance keeps the audit record of it). Only a draft can be deleted.",
    manual: true,
  }),
  journalStep("reverse", {
    label: "Reverse",
    done: "Reversed",
    verbs: ["reverse"],
    from: ["posted"],
    fields: [
      dateField("reversal_date", "Reversal date", "On what date should it be reversed?"),
      reasonField("Reason", "Why is it reversed?", true),
    ],
    notice:
      "Reversing posts an equal and opposite entry on the reversal date, which must be in an open period. It can't be undone.",
    manual: true,
  }),
];

// ——— changing a draft: its date, reference or (two lines) amount ———

const twoLines = (journal: JournalDetail) =>
  journal.lines.length === 2 &&
  journal.lines.filter((line) => Number(line.debit) > 0).length === 1 &&
  journal.lines.filter((line) => Number(line.credit) > 0).length === 1;

function currentValues(journal: JournalDetail): FieldValues {
  return {
    journal_date: { value: journal.journal_date, display: readableDate(journal.journal_date) },
    reference_number: journal.reference_number
      ? { value: journal.reference_number, display: journal.reference_number }
      : null,
    amount: { value: sum([journal.total]), display: money(sum([journal.total])) },
  };
}

export const journalUpdate: ActionDefinition = {
  id: "journal.update",
  mode: "update",
  record: "journal",
  noun: "journal",
  label: "Change journal",
  permissions: ["finance.journal.read", "finance.journal.update"],
  available: (sources) => Boolean(sources.journals?.list && sources.journals.update),
  fields: [
    dateField("journal_date", "Date", "What is the new journal date?"),
    textField(
      "reference_number",
      "Reference",
      "What is the new reference?",
      updateJournalRequestSchema.shape.reference_number.unwrap().unwrap(),
    ),
    amountField(
      "amount",
      "Amount",
      "What is the new amount (for both lines)?",
      journalLineInputSchema.shape.debit.unwrap(),
    ),
  ],
  async load(action, identifier) {
    const journal = await findJournal(action, identifier);
    return journal ? { ...journalTarget(journal), values: currentValues(journal) } : undefined;
  },
  missing: (identifier) =>
    `I couldn't find a manual journal "${identifier.trim()}". Name it by its number, such as MJ-2026-000001.`,
  async ready(_action, target) {
    const journal = target.record as JournalDetail;
    if (journal.state !== "draft")
      return `${journal.display_number} is ${(stateNames[journal.state] ?? journal.state).toLowerCase()}, so it can't be edited: only a draft journal can (Finance's rule).${
        journal.state === "submitted"
          ? " If it needs changing, ask its approver to reject it, then edit it."
          : journal.state === "posted"
            ? " A posted journal can only be reversed."
            : ""
      }`;
    if (!journal.capabilities.update) return `Finance doesn't let your role edit ${journal.display_number}.`;
    return undefined;
  },
  problem(values, target) {
    const journal = target?.record as JournalDetail | undefined;
    if (!journal || !values.amount || twoLines(journal)) return undefined;
    return `${journal.display_number} has ${journal.lines.length} lines, so its amount can't be changed from the chat: change its lines in Finance › Journals.`;
  },
  async execute(action, values, key, target) {
    const journal = await journals(action).get(action.context, target!.id);
    const amount = valueOf(values, "amount");
    const input = updateJournalRequestSchema.parse({
      expected_version: journal.version ?? target!.version,
      journal_date: valueOf(values, "journal_date") ?? journal.journal_date,
      ...("reference_number" in values
        ? { reference_number: valueOf(values, "reference_number") ?? null }
        : journal.reference_number
          ? { reference_number: journal.reference_number }
          : {}),
      lines: journal.lines.map((line) => ({
        account_id: line.account_id,
        description: line.description,
        dimensions: line.dimensions,
        ...(amount && twoLines(journal)
          ? Number(line.debit) > 0
            ? { debit: amount, credit: "0" }
            : { debit: "0", credit: amount }
          : { debit: line.debit, credit: line.credit }),
      })),
    });
    await journals(action).update(action.context, journal.id, input, key, randomUUID());
    return { id: journal.id };
  },
  async readBack(action, id) {
    const back = await journalReadBack(action, id);
    if (!back) return undefined;
    const journal = await journals(action).get(action.context, id);
    const now = currentValues(journal);
    return {
      ...back,
      facts: {
        ...back.facts,
        journal_date: now.journal_date?.value ?? "",
        reference_number: now.reference_number?.value ?? "",
        amount: now.amount?.value ?? "",
      },
    };
  },
  expect: (values) =>
    Object.fromEntries(
      Object.entries(values).map(([key, value]) => [
        key,
        key === "amount" ? sum([value?.value ?? "0"]) : (value?.value ?? ""),
      ]),
    ),
  notice:
    "Only the details shown change; account lines stay as they are (change them in Finance › Journals). It stays a draft.",
  nextStep: "Next step: submit it for approval.",
};

/** "Edit MJ-2026-000253", "change the date of journal MJ-2026-000253 to 3 Dec 2026". */
const lead = String.raw`^(?:please |can you |could you |i want to |i need to |i'd like to |let'?s )?`;
const journalCode = String.raw`(MJ-\d{4}-\d{1,10})`;
const editWhole = new RegExp(
  String.raw`${lead}(?:edit|change|update|modify|amend|correct|fix) (?:the )?(?:(?:manual )?journal )?(?:no\.? |number |#)?${journalCode}[.!?]?$`,
  "i",
);
const editDetail = new RegExp(
  String.raw`${lead}(?:change|update|set|correct|fix|amend) (?:the )?([a-z' ]+?) (?:of|on|for) (?:the )?(?:(?:manual )?journal )?(?:no\.? |number |#)?${journalCode}(?: to (.+?))?[.!?]?$`,
  "i",
);
const editKeys: readonly (readonly [RegExp, string])[] = [
  [/^(?:journal )?date$|^posting date$/, "journal_date"],
  [/^reference(?: number)?$/, "reference_number"],
  [/^(?:amount|total|value)$/, "amount"],
];
export function matchJournalEditRequest(
  question: string,
): { definition: ActionDefinition; request: { identifier: string; fields?: Record<string, string> } } | undefined {
  const text = question.trim().replace(/\s+/g, " ");
  const whole = editWhole.exec(text);
  if (whole) return { definition: journalUpdate, request: { identifier: whole[1]!.toUpperCase() } };
  const detail = editDetail.exec(text);
  if (!detail) return undefined;
  const key = editKeys.find(([pattern]) => pattern.test(detail[1]!.trim().toLowerCase()))?.[1];
  if (!key) return undefined;
  return {
    definition: journalUpdate,
    request: { identifier: detail[2]!.toUpperCase(), ...(detail[3] ? { fields: { [key]: detail[3] } } : {}) },
  };
}
