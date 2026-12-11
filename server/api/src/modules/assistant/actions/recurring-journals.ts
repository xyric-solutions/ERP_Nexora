import { randomUUID } from "node:crypto";
import {
  changeRecurringJournalStatusRequestSchema,
  createRecurringJournalRequestSchema,
  journalLineInputSchema,
  recurringJournalDirectoryQuerySchema,
  updateRecurringJournalRequestSchema,
  type RecurringJournalTemplate,
} from "@nexora/contracts";
import { z } from "zod";
import {
  amountField,
  choiceField,
  dateField,
  linesOf,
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
import { journalBalance, journalDebits, journalLineInputs, journalLinesField, journalTotals } from "./journals.js";

/**
 * Recurring journals (assistant plan, Phase A, A3): a template Finance turns into a draft manual
 * journal (MJ-…) on each scheduled date, monthly or quarterly. A new template is inactive until it
 * is activated; inactivating it stops new drafts (templates are never deleted: removing one
 * inactivates it). Each draft it makes still goes through submit and post (A2). Templates have no
 * code: they are named by their name, which the chat keeps unique when it adds one.
 */

type Journals = NonNullable<ActionContext["sources"]["journals"]>;
const journals = (action: ActionContext) => action.sources.journals as Required<Journals>;

/** Every template of the company (a handful: Finance pages them by name). */
export async function recurringTemplates(action: ActionContext): Promise<RecurringJournalTemplate[]> {
  const all: RecurringJournalTemplate[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 20; page += 1) {
    const found = await journals(action).listRecurring(
      action.context,
      recurringJournalDirectoryQuerySchema.parse({
        company_id: action.company,
        limit: 100,
        ...(cursor ? { cursor } : {}),
      }),
    );
    all.push(...found.items);
    if (!found.next_cursor) break;
    cursor = found.next_cursor;
  }
  return all;
}

/** A template by its exact name, else the only one whose name contains the words. */
async function findTemplate(action: ActionContext, identifier: string) {
  const wanted = identifier
    .trim()
    .replace(/^["“']|["”']$/g, "")
    .toLowerCase();
  const all = await recurringTemplates(action);
  const exact = all.filter((template) => template.name.toLowerCase() === wanted || template.id === identifier.trim());
  if (exact.length === 1) return exact[0];
  const partial = all.filter((template) => template.name.toLowerCase().includes(wanted));
  return partial.length === 1 ? partial[0] : undefined;
}

const scheduleNames: Record<string, string> = { monthly: "Monthly", quarterly: "Quarterly" };
const statusNames: Record<string, string> = { active: "Active", inactive: "Inactive" };
const totalOf = (template: RecurringJournalTemplate) =>
  sum(template.lines.map((line) => (Number(line.debit) > 0 ? line.debit : "0")));
const amountOf = (template: RecurringJournalTemplate) => `${template.base_currency} ${money(totalOf(template))}`;
const nextOf = (template: RecurringJournalTemplate) =>
  template.next_scheduled_date ? readableDate(template.next_scheduled_date) : "none (its end date has passed)";

function templateTarget(template: RecurringJournalTemplate): ActionTarget {
  return {
    id: template.id,
    code: template.name,
    name: "",
    version: template.version,
    state: template.status,
    record: template,
    values: {},
    facts: [
      { field: "Recurring journal", value: template.name },
      { field: "Schedule", value: scheduleNames[template.schedule] ?? template.schedule },
      {
        field: "Runs",
        value: `from ${readableDate(template.start_date)}${template.end_date ? ` to ${readableDate(template.end_date)}` : " with no end date"}`,
      },
      { field: "Next draft", value: nextOf(template) },
      { field: "Amount", value: `${amountOf(template)} over ${template.lines.length} lines` },
      { field: "Status", value: statusNames[template.status] ?? template.status },
    ],
  };
}

async function templateReadBack(action: ActionContext, id: string): Promise<ReadBack | undefined> {
  const template = (await recurringTemplates(action)).find((entry) => entry.id === id);
  if (!template) return undefined;
  const schedule = (scheduleNames[template.schedule] ?? template.schedule).toLowerCase();
  return {
    name: `(${template.status}, ${schedule}, ${amountOf(template)})`,
    evidence: {
      source: "recurring-journal",
      record_id: template.id,
      label: template.name,
      detail: `${statusNames[template.status] ?? template.status} · ${scheduleNames[template.schedule] ?? template.schedule} · ${amountOf(template)} · next draft ${nextOf(template)}`,
    },
    facts: {
      state: template.status,
      total: totalOf(template),
      lines: String(template.lines.length),
      name: template.name,
      schedule: template.schedule,
      start_date: template.start_date,
      end_date: template.end_date ?? "",
      reference_pattern: template.reference_pattern ?? "",
      narration: template.narration,
    },
    note:
      template.status === "active"
        ? `Finance makes a draft journal on each scheduled date (next: ${nextOf(template)}); each draft is then submitted and posted like any journal.`
        : "It is inactive: no draft journal is made until it is activated.",
  };
}

// ——— a new template ———

const nameSchema = createRecurringJournalRequestSchema.shape.name;
const nameField: ActionField = (() => {
  const base = textField("name", "Name", "What should the recurring journal be called?", nameSchema, {
    required: true,
  });
  return {
    ...base,
    async parse(text, action, scope) {
      const parsed = await base.parse(text, action, scope);
      if ("error" in parsed) return parsed;
      // Templates have no code: the name is how they are found, so it is kept unique.
      const taken = (await recurringTemplates(action)).find(
        (template) => template.name.toLowerCase() === parsed.value.toLowerCase(),
      );
      return taken
        ? { error: `There is already a recurring journal called "${taken.name}". Choose another name.` }
        : parsed;
    },
  };
})();
const scheduleField = choiceField("schedule", "Schedule", "How often: monthly or quarterly?", async () => [
  { label: "Monthly", value: "monthly" },
  { label: "Quarterly", value: "quarterly" },
]);
const startField = dateField(
  "start_date",
  "Starts",
  "When does it start? The first draft is made on that date, then on the same day each period.",
);
const endField: ActionField = (() => {
  const base = dateField("end_date", "Ends", "When does it end? Skip if it has no end date.", {
    required: false,
    skipped: "No end date",
  });
  return {
    ...base,
    async parse(text, action, scope) {
      const parsed = await base.parse(text, action, scope);
      const start = scope.values.start_date?.value;
      return "error" in parsed || !start || parsed.value >= start
        ? parsed
        : { error: `The end date can't be before the start date (${readableDate(start)}).` };
    },
  };
})();
const referenceField = textField(
  "reference_pattern",
  "Reference",
  "What reference should each draft get? {date} and {template} are filled in, such as RENT-{date}. Skip if none.",
  createRecurringJournalRequestSchema.shape.reference_pattern.unwrap(),
  { skipped: "None" },
);
const narrationField = textField(
  "narration",
  "Narration",
  "Describe what it records (shown with each draft).",
  createRecurringJournalRequestSchema.shape.narration,
  { required: true },
);
const datesProblem = (values: FieldValues, target?: ActionTarget) => {
  const template = target?.record as RecurringJournalTemplate | undefined;
  const start = valueOf(values, "start_date") ?? template?.start_date;
  const end = "end_date" in values ? valueOf(values, "end_date") : (template?.end_date ?? undefined);
  return start && end && end < start ? "The end date can't be before the start date." : undefined;
};

const recurringCreate: ActionDefinition = {
  id: "recurring-journal.create",
  mode: "create",
  record: "recurring-journal",
  noun: "recurring journal",
  label: "New recurring journal",
  permissions: ["finance.recurring_journal.manage", "finance.recurring_journal.read"],
  available: (sources) => Boolean(sources.journals?.listRecurring && sources.journals.createRecurring),
  fields: [nameField, scheduleField, startField, endField, referenceField, narrationField, journalLinesField],
  form: { schema: createRecurringJournalRequestSchema, set: { company_id: "The company in use." } },
  problem: (values) => datesProblem(values) ?? journalBalance(values),
  totals: journalTotals,
  notice:
    "It is saved inactive: no draft journal is made until it is activated. Each draft it makes is then submitted and posted like any journal.",
  async execute(action, values, key) {
    const input = createRecurringJournalRequestSchema.parse({
      company_id: action.company,
      name: valueOf(values, "name")!,
      schedule: valueOf(values, "schedule")!,
      start_date: valueOf(values, "start_date")!,
      ...(valueOf(values, "end_date") ? { end_date: valueOf(values, "end_date") } : {}),
      ...(valueOf(values, "reference_pattern") ? { reference_pattern: valueOf(values, "reference_pattern") } : {}),
      narration: valueOf(values, "narration")!,
      lines: journalLineInputs(values),
    });
    const saved = await journals(action).createRecurring(action.context, input, key, randomUUID());
    return { id: saved.id };
  },
  readBack: templateReadBack,
  expect: (values) => ({
    state: "inactive",
    total: journalDebits(values),
    lines: String(linesOf(values, "lines").length),
  }),
  nextStep: "Next step: activate it, so Finance starts making its drafts.",
};

// ——— activate and inactivate ———

const reasonText = z.string().trim().max(500);
const reasonField: ActionField = {
  ...textField("reason", "Reason", "Any reason to note? Skip if none.", reasonText.min(3), {
    hint: "Give a reason of 3 to 500 characters, or skip.",
  }),
  skipped: "None given",
};
type Move = "activate" | "inactivate";
const defaultReasons: Record<Move, string> = {
  activate: "Activated from the Nexora assistant.",
  inactivate: "Inactivated from the Nexora assistant.",
};

function statusStep(move: Move): ActionDefinition {
  const activate = move === "activate";
  return {
    id: `recurring-journal.${move}`,
    mode: "step",
    record: "recurring-journal",
    noun: "recurring journal",
    label: activate ? "Activate" : "Inactivate",
    done: activate ? "Activated" : "Inactivated",
    verbs: activate
      ? ["activate", "start", "resume", "enable", "reactivate"]
      : ["inactivate", "deactivate", "stop", "pause", "disable"],
    from: activate ? ["inactive"] : ["active"],
    example: "Monthly rent",
    permissions: ["finance.recurring_journal.read", "finance.recurring_journal.manage"],
    available: (sources) => Boolean(sources.journals?.listRecurring && sources.journals.changeRecurringStatus),
    fields: [reasonField],
    fresh: true,
    notice: activate
      ? "Once active, Finance makes a draft journal on each scheduled date. Each draft still has to be submitted and posted; nothing reaches the ledger by itself."
      : "No more drafts are made until it is activated again. Drafts it already made stay as they are.",
    async load(action, identifier) {
      const template = await findTemplate(action, identifier);
      return template ? templateTarget(template) : undefined;
    },
    missing: (identifier) =>
      `I couldn't find a recurring journal "${identifier.trim()}". Ask "recurring journals" to see their names.`,
    unnamed: (verb) =>
      `Tell me which recurring journal to ${verb}, by its name, for example "${verb} recurring journal Monthly rent".`,
    stateLabel: (state) => `is ${state}`,
    async ready(_action, target) {
      const template = target.record as RecurringJournalTemplate;
      if (activate && !template.next_scheduled_date)
        return `${template.name} has no more dates to run on: its end date (${template.end_date ? readableDate(template.end_date) : "—"}) has passed. Change its end date first, then activate it.`;
      return undefined;
    },
    async execute(action, values, key, target) {
      const template = (await findTemplate(action, target!.id)) ?? (target!.record as RecurringJournalTemplate);
      await journals(action).changeRecurringStatus(
        action.context,
        template.id,
        changeRecurringJournalStatusRequestSchema.parse({
          expected_version: template.version,
          action: move,
          reason: valueOf(values, "reason")?.trim() || defaultReasons[move],
        }),
        key,
        randomUUID(),
      );
      return { id: template.id };
    },
    readBack: templateReadBack,
    expect: () => ({ state: activate ? "active" : "inactive" }),
  };
}

export const recurringJournalSteps: readonly ActionDefinition[] = [statusStep("activate"), statusStep("inactivate")];

// ——— changing a template ———

const twoLines = (template: RecurringJournalTemplate) =>
  template.lines.length === 2 &&
  template.lines.filter((line) => Number(line.debit) > 0).length === 1 &&
  template.lines.filter((line) => Number(line.credit) > 0).length === 1;
const text = (value: string | null | undefined) => (value ? { value, display: value } : null);
const dated = (value: string | null | undefined) => (value ? { value, display: readableDate(value) } : null);
function currentValues(template: RecurringJournalTemplate): FieldValues {
  return {
    name: text(template.name),
    schedule: { value: template.schedule, display: scheduleNames[template.schedule] ?? template.schedule },
    start_date: dated(template.start_date),
    end_date: dated(template.end_date),
    reference_pattern: text(template.reference_pattern),
    narration: text(template.narration),
    amount: { value: totalOf(template), display: money(totalOf(template)) },
  };
}

export const recurringJournalUpdate: ActionDefinition = {
  id: "recurring-journal.update",
  mode: "update",
  record: "recurring-journal",
  noun: "recurring journal",
  label: "Change recurring journal",
  permissions: ["finance.recurring_journal.read", "finance.recurring_journal.manage"],
  available: (sources) => Boolean(sources.journals?.listRecurring && sources.journals.updateRecurring),
  fields: [
    nameField,
    scheduleField,
    startField,
    endField,
    referenceField,
    narrationField,
    amountField(
      "amount",
      "Amount",
      "What is the new amount (for both lines)?",
      journalLineInputSchema.shape.debit.unwrap(),
    ),
  ],
  async load(action, identifier) {
    const template = await findTemplate(action, identifier);
    return template ? { ...templateTarget(template), values: currentValues(template) } : undefined;
  },
  missing: (identifier) =>
    `I couldn't find a recurring journal "${identifier.trim()}". Ask "recurring journals" to see their names.`,
  problem(values, target) {
    const template = target?.record as RecurringJournalTemplate | undefined;
    const dates = datesProblem(values, target);
    if (dates) return dates;
    if (!template || !values.amount || twoLines(template)) return undefined;
    return `${template.name} has ${template.lines.length} lines, so its amount can't be changed from the chat: change its lines in Finance › Recurring Journals.`;
  },
  async execute(action, values, key, target) {
    const template = (await findTemplate(action, target!.id)) ?? (target!.record as RecurringJournalTemplate);
    const has = (field: string) => field in values;
    const amount = valueOf(values, "amount");
    const reference = has("reference_pattern") ? valueOf(values, "reference_pattern") : template.reference_pattern;
    const input = updateRecurringJournalRequestSchema.parse({
      expected_version: template.version,
      name: valueOf(values, "name") ?? template.name,
      schedule: valueOf(values, "schedule") ?? template.schedule,
      start_date: valueOf(values, "start_date") ?? template.start_date,
      end_date: has("end_date") ? (valueOf(values, "end_date") ?? null) : template.end_date,
      ...(reference ? { reference_pattern: reference } : {}),
      narration: valueOf(values, "narration") ?? template.narration,
      lines: template.lines.map((line) => ({
        ...line,
        ...(amount && twoLines(template)
          ? Number(line.debit) > 0
            ? { debit: amount, credit: "0" }
            : { debit: "0", credit: amount }
          : {}),
      })),
    });
    await journals(action).updateRecurring(action.context, template.id, input, key, randomUUID());
    return { id: template.id };
  },
  async readBack(action, id) {
    const back = await templateReadBack(action, id);
    return back ? { ...back, facts: { ...back.facts, amount: back.facts!.total! } } : undefined;
  },
  expect: (values) =>
    Object.fromEntries(
      Object.entries(values)
        .filter(([key]) => !key.startsWith("_"))
        .map(([key, value]) => [key, key === "amount" ? sum([value?.value ?? "0"]) : (value?.value ?? "")]),
    ),
  notice:
    "Only the details shown change; its account lines stay as they are. Drafts it already made keep their old details.",
};

// ——— what people ask for ———

const lead = String.raw`^(?:please |can you |could you |i want to |i need to |i'd like to |let'?s )?`;
const named = String.raw`(?:the )?recurring journal(?: template)?(?: called| named)? ["“']?(.+?)["”']?`;
const because = String.raw`(?:[,.]? (?:because|as|reason:?|since) (.+?))?`;
const statusWords = new RegExp(
  String.raw`${lead}(activate|start|resume|enable|reactivate|re-activate|turn on|inactivate|deactivate|stop|pause|disable|turn off|remove|delete|cancel|end) ${named}${because}[.!?]?$`,
  "i",
);
const editWhole = new RegExp(String.raw`${lead}(?:edit|change|update|modify|amend|correct|fix) ${named}[.!?]?$`, "i");
const editDetail = new RegExp(
  String.raw`${lead}(?:change|update|set|correct|fix|amend|move) (?:the )?([a-z ]+?) (?:of|on|for) ${named} to (.+?)[.!?]?$`,
  "i",
);
const editKeys: readonly (readonly [RegExp, string])[] = [
  [/^name$/, "name"],
  [/^(?:schedule|frequency)$/, "schedule"],
  [/^(?:start(?: date)?|first date)$/, "start_date"],
  [/^(?:end(?: date)?|last date)$/, "end_date"],
  [/^reference(?: pattern)?$/, "reference_pattern"],
  [/^(?:narration|description)$/, "narration"],
  [/^(?:amount|total|value)$/, "amount"],
];

/**
 * "Activate recurring journal Monthly rent", "stop the recurring journal called Office rent" (removing
 * one inactivates it), "edit recurring journal Monthly rent", "change the end date of recurring journal
 * Monthly rent to 30 Jun 2027".
 */
export function matchRecurringJournalRequest(
  question: string,
): { definition: ActionDefinition; request: { identifier: string; fields?: Record<string, string> } } | undefined {
  const message = question.trim().replace(/\s+/g, " ");
  const status = statusWords.exec(message);
  if (status) {
    const activate = /^(?:activate|start|resume|enable|reactivate|re-activate|turn on)$/i.test(status[1]!);
    return {
      definition: recurringJournalSteps[activate ? 0 : 1]!,
      request: { identifier: status[2]!, ...(status[3] ? { fields: { reason: status[3] } } : {}) },
    };
  }
  const detail = editDetail.exec(message);
  if (detail) {
    const key = editKeys.find(([pattern]) => pattern.test(detail[1]!.trim().toLowerCase()))?.[1];
    if (key)
      return { definition: recurringJournalUpdate, request: { identifier: detail[2]!, fields: { [key]: detail[3]! } } };
  }
  const whole = editWhole.exec(message);
  if (whole) return { definition: recurringJournalUpdate, request: { identifier: whole[1]! } };
  return undefined;
}

export const recurringJournalActions: readonly ActionDefinition[] = [
  recurringCreate,
  ...recurringJournalSteps,
  recurringJournalUpdate,
];
