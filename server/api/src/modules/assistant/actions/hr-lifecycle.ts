import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  hrLifecycleCaseActionSchema,
  hrLifecycleCaseQuerySchema,
  hrLifecycleCaseTermsSchema,
  type HrLifecycleCaseRecord,
  type HrLifecycleCaseTerms,
  type AssistantEvidence,
  type HrLifecycleCaseWorkspace,
} from "@nexora/contracts";
import type { ActionRequest } from "./engine.js";
import {
  choiceField,
  companyToday,
  dateField,
  readableDate,
  recordField,
  textField,
  valueOf,
  type ActionContext,
  type ActionDefinition,
  type ActionField,
  type ActionTarget,
  type FieldValues,
  type ReadBack,
  type RecordChoice,
} from "./fields.js";
import { help, hr, tolerant } from "./hr-hire.js";

/**
 * Employee lifecycle cases from the chat (assistant plan, Phase H, H10): onboarding (the
 * screen's five-task checklist), probation reviews (confirm or extend), resignations and
 * terminations, and exit clearance (its five-task checklist) — each a draft, submitted, then
 * approved, rejected or returned by a separate HR officer — and completing an approved exit,
 * which ends the employment. HR's own methods check the permission, company, the case's version,
 * maker-checker (authors and the employee never decide) and every exit prerequisite; the assistant
 * reads HR's allowed actions to say up front why a step can't be taken. The final settlement
 * statement stays on its screen (H11: read-only). Lifecycle cases are private: never sent to Gemini.
 */

export type LifecycleKind = "onboarding" | "probation" | "resignation" | "termination" | "clearance";
type Kind = LifecycleKind;
type Terms = Exclude<HrLifecycleCaseTerms, { kind: "settlement" }>;
type Task = { id: string; title: string; complete: boolean; evidence: string };

export const lifecycleKinds: Record<
  Kind,
  { record: AssistantEvidence["source"]; noun: string; prefix: string; label: string }
> = {
  onboarding: { record: "hr-onboarding", noun: "onboarding case", prefix: "ONB", label: "Onboarding" },
  probation: { record: "hr-probation", noun: "probation review", prefix: "PRB", label: "Probation review" },
  resignation: { record: "hr-resignation", noun: "resignation", prefix: "RSG", label: "Resignation" },
  termination: { record: "hr-termination", noun: "termination", prefix: "TRM", label: "Termination" },
  clearance: { record: "hr-clearance", noun: "exit clearance", prefix: "CLR", label: "Exit clearance" },
};
const exitKinds: readonly Kind[] = ["resignation", "termination"];

/** The screen's checklists (HR requires every task, none removed). */
export const checklists: Record<"onboarding" | "clearance", readonly (readonly [string, string])[]> = {
  onboarding: [
    ["identity", "Identity and employee documents"],
    ["employment", "Employment contract and joining records"],
    ["access", "System and workspace access"],
    ["equipment", "Equipment and workplace ready"],
    ["payroll", "Payroll and bank details set up"],
  ],
  clearance: [
    ["assets", "Assets and equipment returned"],
    ["access", "Access revoked and accounts handed over"],
    ["finance", "Finance balances and recoveries reviewed"],
    ["knowledge", "Work and knowledge handed over"],
    ["hr", "HR documents and exit interview"],
  ],
};

const corr = () => randomUUID();
const named = (value: string) => value.replace(/\s+/g, " ").trim();
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const split = (label: string) => {
  const [code = label, ...rest] = named(label).split(" · ");
  return { code, name: rest.join(" · ") || code };
};
const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
const lifecycleText = (max: number) => z.string().trim().max(max);

/** A reason with a decision or a save (HR keeps up to 500 characters). */
const reasonField = (prompt: string, required: boolean): ActionField => ({
  ...textField("reason", "Reason", prompt, lifecycleText(500).min(required ? 3 : 0), {
    required,
    hint: "Give a reason of up to 500 characters.",
  }),
  ...(required ? {} : { skipped: "None given" }),
});

// ——— HR's lifecycle workspace ———

async function workspaceOf(
  action: ActionContext,
  section: Kind | "offboarding" | "settlement",
  search = "",
  options: { state?: string; offset?: number } = {},
): Promise<HrLifecycleCaseWorkspace> {
  return hr(action).getLifecycleCaseWorkspace(
    action.context,
    hrLifecycleCaseQuerySchema.parse({
      company_id: action.company,
      section,
      state: options.state ?? "all",
      search: search.slice(0, 120),
      limit: 50,
      offset: options.offset ?? 0,
    }),
  );
}

/** Every case of a kind (HR's list leaves deleted drafts out unless asked for them). */
export async function casesOf(
  action: ActionContext,
  section: Kind | "offboarding" | "settlement",
  search = "",
  state = "all",
): Promise<HrLifecycleCaseRecord[]> {
  const items: HrLifecycleCaseRecord[] = [];
  for (let offset = 0; offset < 500; offset += 50) {
    const page = await workspaceOf(action, section, search, { state, offset });
    items.push(...page.items);
    if (items.length >= page.total || !page.items.length) break;
  }
  return items;
}

const employeeOf = (record: HrLifecycleCaseRecord) =>
  named(`${record.employee_number} ${record.employee_name}`) || record.employee_id;
const caseLabel = (record: HrLifecycleCaseRecord) => [record.code, employeeOf(record)].filter(Boolean).join(" · ");
const tasksOf = (terms: HrLifecycleCaseTerms): Task[] => ("tasks" in terms ? terms.tasks : []);
const progress = (terms: HrLifecycleCaseTerms) => {
  const tasks = tasksOf(terms);
  return `${tasks.filter((task) => task.complete).length} of ${tasks.length} done`;
};
const caseDate = (terms: HrLifecycleCaseTerms) =>
  "due_date" in terms
    ? { field: "Due date", value: terms.due_date }
    : "effective_date" in terms
      ? { field: "Review date", value: terms.effective_date }
      : "last_working_date" in terms
        ? { field: "Last working day", value: terms.last_working_date }
        : undefined;
const stateWords: Record<string, string> = {
  draft: "Draft",
  submitted: "Waiting for approval",
  approved: "Approved",
  rejected: "Rejected",
  cancelled: "Deleted draft",
  closed: "Exit completed",
};
export const lifecycleState = (state: string) => stateWords[state] ?? capital(state.replaceAll("_", " "));

/**
 * The case named: its code (ONB-001), or an employee's number or name (their only open case).
 * Steps on an exit also find a termination when a resignation is named, and the other way round.
 */
async function findCase(action: ActionContext, kind: Kind, identifier: string, state = "all") {
  const wanted = identifier
    .trim()
    .replace(/^(?:of|for)\s+/i, "")
    .replace(/^(?:employee)\s+/i, "")
    .trim();
  const lower = wanted.toLowerCase();
  const isCode = /^[a-z]{2,4}-\d{3,10}$/i.test(wanted);
  const kindsToSearch = exitKinds.includes(kind) ? [kind, ...exitKinds.filter((other) => other !== kind)] : [kind];
  for (const searched of kindsToSearch) {
    // HR's search reads the employee and the terms, not the code: a code is found in the full list.
    const found = await casesOf(action, searched, isCode ? "" : wanted, state);
    const exact = found.filter(
      (record) =>
        (record.code ?? "").toLowerCase() === lower ||
        record.employee_number.toLowerCase() === lower ||
        named(record.employee_name).toLowerCase() === lower,
    );
    const open = exact.filter((record) => !["approved", "closed", "cancelled"].includes(record.state));
    const stillOpen = exact.filter((record) => !["closed", "cancelled"].includes(record.state));
    const pick =
      exact.length === 1 ? exact[0] : open.length === 1 ? open[0] : stillOpen.length === 1 ? stillOpen[0] : undefined;
    if (pick) return pick;
    if (exact.length > 1) return undefined;
  }
  return undefined;
}

function caseTarget(record: HrLifecycleCaseRecord): ActionTarget {
  const kind = record.kind as Kind;
  const facts = [
    { field: lifecycleKinds[kind]?.label ?? capital(record.kind), value: record.code ?? "—" },
    { field: "Employee", value: employeeOf(record) },
  ];
  const date = caseDate(record.terms);
  if (date) facts.push({ field: date.field, value: readableDate(date.value) });
  if (record.terms.kind === "probation") {
    facts.push({
      field: "Recommendation",
      value:
        record.terms.recommendation === "confirm"
          ? "Confirm employment"
          : `Extend probation${record.terms.extension_until ? ` to ${readableDate(record.terms.extension_until)}` : ""}`,
    });
    facts.push({ field: "Rating", value: `${record.terms.rating} of 5` });
  }
  if (record.terms.kind === "resignation" || record.terms.kind === "termination")
    facts.push({ field: "Notice reference", value: record.terms.notice_reference });
  if ("tasks" in record.terms) facts.push({ field: "Checklist", value: progress(record.terms) });
  facts.push({ field: "Status", value: lifecycleState(record.state) });
  return {
    id: record.id,
    code: record.code ?? record.id,
    name: employeeOf(record),
    version: record.version,
    state: record.state,
    record,
    values: {},
    facts,
  };
}

/** A case's read-back id: its kind and id (the kind says which of HR's lists holds it). */
const caseId = (kind: string, id: string) => `${kind}|${id}`;

async function caseReadBack(action: ActionContext, key: string): Promise<ReadBack | undefined> {
  const [kind, id] = key.split("|") as [Kind, string];
  const find = async (state: string) =>
    (await tolerant(() => casesOf(action, kind, "", state)))?.find((record) => record.id === id);
  const record = (await find("all")) ?? (await find("cancelled"));
  if (!record) return undefined;
  const allowed = record.allowed_actions;
  const date = caseDate(record.terms);
  const waiting =
    record.state === "submitted" && !allowed.includes("approve")
      ? "It is waiting for a separate HR officer with hr.employment_lifecycle.approve: not its author, and not the employee."
      : undefined;
  return {
    name: `for ${employeeOf(record)}`,
    evidence: {
      source: lifecycleKinds[kind].record,
      record_id: record.id,
      label: record.code ?? record.id,
      detail: [
        employeeOf(record),
        date ? `${date.field} ${readableDate(date.value)}` : "",
        "tasks" in record.terms ? `Checklist ${progress(record.terms)}` : "",
        lifecycleState(record.state),
      ]
        .filter(Boolean)
        .join(" · ")
        .slice(0, 500),
    },
    facts: {
      state: record.state,
      allowed: allowed.join(","),
      tasks_left: String(tasksOf(record.terms).filter((task) => !task.complete).length),
    },
    ...(waiting ? { note: waiting } : {}),
  };
}

// ——— New cases ———

/** Employees with approved employment in the company (and, for onboarding, those just hired from an offer). */
const employeeField = (kind: Kind) =>
  recordField(
    "employee",
    "Employee",
    "Which employee? Type their number or name.",
    async (action, search) => {
      const workspace = await workspaceOf(action, kind, search);
      const choices = workspace.relationships.map((entry): RecordChoice => ({
        value: entry.id,
        ...split(entry.label),
        label: named(entry.label),
      }));
      if (kind === "onboarding")
        for (const offer of workspace.offers)
          if (!choices.some((choice) => choice.value === offer.relationship_id))
            choices.unshift({
              value: offer.relationship_id,
              ...split(offer.employee_name),
              label: named(offer.employee_name),
            });
      return choices;
    },
    { noun: "employee with approved employment", sends: "relationship_id" },
  );

const notesField = (key: string, label: string, prompt: string): ActionField => ({
  ...textField(key, label, prompt, lifecycleText(4000), { skipped: "None" }),
});

/** Said before any question when HR has nobody to open a case for. */
async function nobody(action: ActionContext, kind: Kind) {
  const workspace = await tolerant(() => workspaceOf(action, kind));
  if (!workspace) return undefined;
  if (!workspace.can_create)
    return help(`Opening ${lifecycleKinds[kind].noun}s needs the hr.employment_lifecycle.action permission.`);
  if (kind === "clearance")
    return workspace.exits.length
      ? undefined
      : help(
          'Exit clearance is opened for an approved resignation or termination, and there is none yet. Record one first: ask "record a resignation for EMP-001".',
        );
  return workspace.relationships.length || workspace.offers.length
    ? undefined
    : help("No employee in this company has approved employment yet, so there is nobody to open a case for.");
}

/** An employee may have one open onboarding case, and one exit (resignation or termination) at a time. */
async function alreadyOpen(action: ActionContext, kind: Kind, relationship: string | undefined) {
  if (!relationship || (kind !== "onboarding" && !exitKinds.includes(kind))) return undefined;
  const sections: Kind[] = kind === "onboarding" ? ["onboarding"] : [...exitKinds];
  for (const section of sections) {
    const open = (await tolerant(() => casesOf(action, section)))?.find(
      (record) => record.relationship_id === relationship && ["draft", "submitted", "approved"].includes(record.state),
    );
    if (open)
      return `${employeeOf(open)} already has ${open.kind === "onboarding" ? "an onboarding case" : `a ${open.kind}`} ${open.code ?? ""} (${lifecycleState(open.state).toLowerCase()}). Continue that one instead: ask "continue ${open.code ?? ""}".`.replace(
        /\s+\)/g,
        ")",
      );
  }
  return undefined;
}

function createDefinition(
  kind: Kind,
  definition: Pick<ActionDefinition, "label" | "fields" | "notice"> & {
    terms: (values: FieldValues, today: string) => Terms;
    problem?: ActionDefinition["problem"];
    check?: (action: ActionContext, values: FieldValues) => Promise<string | undefined>;
    set: Record<string, string>;
  },
): ActionDefinition {
  const info = lifecycleKinds[kind];
  return {
    id: `${info.record}.create`,
    mode: "create",
    record: info.record,
    noun: info.noun,
    label: definition.label,
    permissions: ["hr.employment_history.read", "hr.employment_lifecycle.action"],
    private: true,
    available: (sources) => Boolean(sources.people?.getLifecycleCaseWorkspace),
    prepare: (action) => nobody(action, kind),
    fields: definition.fields,
    form: { schema: hrLifecycleCaseTermsSchema, variant: kind, set: { kind, ...definition.set } },
    ...(definition.problem ? { problem: definition.problem } : {}),
    async preview(action, values) {
      const problem =
        (await alreadyOpen(action, kind, valueOf(values, "employee"))) ?? (await definition.check?.(action, values));
      return problem ? { problem } : {};
    },
    notice: definition.notice,
    async execute(action, values, key) {
      const saved = await hr(action).actOnLifecycleCase(
        action.context,
        hrLifecycleCaseActionSchema.parse({
          action: "save",
          company_id: action.company,
          id: null,
          expected_version: 0,
          terms: definition.terms(values, await companyToday(action)),
          reason: "",
        }),
        key,
        corr(),
      );
      return { id: caseId(kind, saved.id) };
    },
    readBack: caseReadBack,
    expect: () => ({ state: "draft" }),
  } as ActionDefinition;
}

const freshTasks = (kind: "onboarding" | "clearance"): Task[] =>
  checklists[kind].map(([id, title]) => ({ id, title, complete: false, evidence: "" }));
const checklistNote = (kind: "onboarding" | "clearance") =>
  `HR's ${plural(checklists[kind].length, "checklist task")} (${checklists[kind].map(([, title]) => title.toLowerCase()).join("; ")}), none done yet.`;

const onboardingCreate = createDefinition("onboarding", {
  label: "New onboarding case",
  fields: [
    employeeField("onboarding"),
    {
      ...dateField("due_date", "Due date", "By when should onboarding be complete? Skip for today.", {
        required: false,
      }),
      skipped: "Today",
    },
    notesField("notes", "Notes", "Any notes for the onboarding? Skip if none."),
  ],
  set: { tasks: checklistNote("onboarding") },
  terms: (values, today) => ({
    kind: "onboarding",
    relationship_id: valueOf(values, "employee")!,
    due_date: valueOf(values, "due_date") ?? today,
    notes: valueOf(values, "notes") ?? "",
    tasks: freshTasks("onboarding"),
  }),
  notice:
    "It is saved as a draft with the next ONB code and HR's five-task checklist. Mark each task done, then submit it: a separate HR officer approves it.",
});

const recommendations = async () => [
  { label: "Confirm employment", value: "confirm" },
  { label: "Extend probation", value: "extend" },
];
const ratings = async () =>
  [
    ["1", "1 · Poor"],
    ["2", "2 · Below expectations"],
    ["3", "3 · Meets expectations"],
    ["4", "4 · Exceeds expectations"],
    ["5", "5 · Outstanding"],
  ].map(([value, label]) => ({ value: value!, label: label! }));

const probationCreate = createDefinition("probation", {
  label: "New probation review",
  fields: [
    employeeField("probation"),
    {
      ...dateField("effective_date", "Review date", "What is the review date? Skip for today.", { required: false }),
      skipped: "Today",
    },
    choiceField("recommendation", "Recommendation", "Confirm their employment, or extend probation?", recommendations),
    {
      ...dateField("extension_until", "Extended to", "Until when is probation extended?", {
        applies: (scope) => scope.values.recommendation?.value === "extend",
      }),
    },
    {
      ...choiceField(
        "rating",
        "Rating",
        "How is their performance rated, from 1 (poor) to 5 (outstanding)? Skip for 3.",
        ratings,
        false,
      ),
      skipped: "3 · Meets expectations",
    },
    notesField("summary", "Summary", "A short summary of the review? Skip if none."),
  ],
  set: {},
  terms: (values, today) => {
    const extend = valueOf(values, "recommendation") === "extend";
    return {
      kind: "probation",
      relationship_id: valueOf(values, "employee")!,
      effective_date: valueOf(values, "effective_date") ?? today,
      recommendation: extend ? "extend" : "confirm",
      extension_until: extend ? (valueOf(values, "extension_until") ?? null) : null,
      rating: Number(valueOf(values, "rating") ?? "3"),
      summary: valueOf(values, "summary") ?? "",
    };
  },
  async check(action, values) {
    const extension = valueOf(values, "extension_until");
    const review = valueOf(values, "effective_date") ?? (await companyToday(action));
    return valueOf(values, "recommendation") === "extend" && extension && extension <= review
      ? `The extension must end after the review date (${readableDate(review)}).`
      : undefined;
  },
  notice:
    "It is saved as a draft (next PRB code), submitted, then approved by a separate HR officer on or after the review date: a confirmation makes the employee confirmed; an extension keeps them on probation.",
});

function exitCreate(kind: "resignation" | "termination") {
  const resignation = kind === "resignation";
  return createDefinition(kind, {
    label: resignation ? "New resignation" : "New termination",
    fields: [
      employeeField(kind),
      dateField("last_working_date", "Last working day", "What is their last working day?"),
      textField(
        "notice_reference",
        "Notice reference",
        resignation
          ? "What is the reference of the resignation letter (its number or date)?"
          : "What is the reference of the termination notice?",
        lifecycleText(500).min(1),
        { required: true, hint: "Give a reference of up to 500 characters." },
      ),
      notesField("summary", "Summary", `A short summary of the ${kind}? Skip if none.`),
    ],
    set: {},
    terms: (values) => ({
      kind,
      relationship_id: valueOf(values, "employee")!,
      last_working_date: valueOf(values, "last_working_date")!,
      notice_reference: valueOf(values, "notice_reference")!,
      summary: valueOf(values, "summary") ?? "",
    }),
    notice: `It is saved as a draft (next ${lifecycleKinds[kind].prefix} code), submitted, then approved by a separate HR officer. Employment ends only when the exit is completed, after its clearance and final settlement are approved.`,
  });
}

const clearanceCreate = createDefinition("clearance", {
  label: "New exit clearance",
  fields: [
    recordField(
      "exit",
      "Exit",
      "Which approved resignation or termination is it for? Type the employee or its code.",
      async (action, search) => {
        const wanted = search.trim().toLowerCase();
        return (await workspaceOf(action, "clearance")).exits
          .filter((exit) => !wanted || caseLabel(exit).toLowerCase().includes(wanted))
          .map((exit): RecordChoice => ({
            value: exit.id,
            code: exit.code ?? exit.id,
            name: `${employeeOf(exit)} · ${lifecycleKinds[exit.kind as Kind]?.label ?? exit.kind}`,
            label: `${caseLabel(exit)} · ${lifecycleKinds[exit.kind as Kind]?.label ?? exit.kind}${"last_working_date" in exit.terms ? ` · last day ${readableDate(exit.terms.last_working_date)}` : ""}`,
          }));
      },
      { noun: "approved resignation or termination", sends: "exit_case_id" },
    ),
    notesField("notes", "Notes", "Any notes for the clearance? Skip if none."),
  ],
  set: { tasks: checklistNote("clearance") },
  terms: (values) => ({
    kind: "clearance",
    exit_case_id: valueOf(values, "exit")!,
    notes: valueOf(values, "notes") ?? "",
    tasks: freshTasks("clearance"),
  }),
  async check(action, values) {
    const exit = valueOf(values, "exit");
    const open = (await tolerant(() => casesOf(action, "clearance")))?.find(
      (record) =>
        record.terms.kind === "clearance" &&
        record.terms.exit_case_id === exit &&
        ["draft", "submitted", "approved"].includes(record.state),
    );
    return open
      ? `That exit already has clearance ${open.code ?? ""} (${lifecycleState(open.state).toLowerCase()}). Continue that one instead.`
      : undefined;
  },
  notice:
    "It is saved as a draft (next CLR code) with HR's five-task checklist. Mark each task done and deactivate the employee's user account (Security) before it is approved.",
});

// ——— Steps ———

const stateLabels: Record<string, string> = {
  draft: "is a draft; it is submitted next",
  submitted: "is waiting for a separate HR officer's decision",
  approved: "is approved",
  rejected: "was rejected; a separate HR officer may approve it again",
  cancelled: "is a deleted draft",
  closed: "is closed: the employee's exit is complete",
};
const outcomes = {
  submit: "submitted",
  approve: "approved",
  reject: "rejected",
  return: "draft",
  cancel: "cancelled",
  apply_exit: "closed",
} as const;
type CaseAct = keyof typeof outcomes;
const independent =
  "a separate HR officer holding hr.employment_lifecycle.approve: not the case's author or submitter, and not the employee";
const offered = (act: string) => (facts: Record<string, string>) => (facts.allowed ?? "").split(",").includes(act);

function caseStep(
  kind: Kind,
  id: string,
  options: {
    act: CaseAct | "tasks";
    label: string;
    done: string;
    verbs: readonly string[];
    from: readonly string[];
    fields?: readonly ActionField[];
    manual?: boolean;
    notice?: string | undefined;
    ready?: (action: ActionContext, record: HrLifecycleCaseRecord) => Promise<string | undefined>;
    terms?: (record: HrLifecycleCaseRecord, values: FieldValues) => Terms;
    given?: ActionDefinition["given"];
  },
): ActionDefinition {
  const info = lifecycleKinds[kind];
  const deciding = options.act === "approve" || options.act === "reject" || options.act === "return";
  const permission = deciding ? "hr.employment_lifecycle.approve" : "hr.employment_lifecycle.action";
  return {
    id: `${info.record}.${id}`,
    mode: "step",
    record: info.record,
    noun: info.noun,
    label: options.label,
    done: options.done,
    verbs: options.verbs,
    from: options.from,
    example: `${info.prefix}-001`,
    permissions: ["hr.employment_history.read", permission],
    private: true,
    available: (sources) => Boolean(sources.people?.getLifecycleCaseWorkspace),
    fields: options.fields ?? [],
    ...(options.manual ? { manual: true } : { offer: offered(options.act === "tasks" ? "edit" : options.act) }),
    ...(options.notice ? { notice: options.notice } : {}),
    ...(options.given ? { given: options.given } : {}),
    load: async (action, identifier) => {
      const record = await findCase(action, kind, identifier);
      return record ? caseTarget(record) : undefined;
    },
    missing: (identifier) =>
      `I couldn't find exactly one ${info.noun} "${identifier.trim()}". Name it by its code, such as ${info.prefix}-001, or by the employee's number.`,
    stateLabel: (state) => stateLabels[state],
    async ready(action, target) {
      const record = target.record as HrLifecycleCaseRecord;
      const own = await options.ready?.(action, record);
      if (own) return own;
      const wanted = options.act === "tasks" ? "edit" : options.act;
      if (record.allowed_actions.includes(wanted)) return undefined;
      return deciding
        ? `HR needs ${independent}. You can't decide ${record.code ?? "it"}.`
        : options.act === "apply_exit"
          ? `HR doesn't let you complete this exit: it needs hr.employment_lifecycle.action, and nobody completes their own exit.`
          : `It needs the ${permission} permission.`;
    },
    refused: () => (deciding ? `HR needs ${independent}.` : undefined),
    async execute(action, values, key, target) {
      const record = target!.record as HrLifecycleCaseRecord;
      const input =
        options.act === "tasks"
          ? {
              action: "save",
              company_id: action.company,
              id: record.id,
              expected_version: record.version,
              terms: options.terms!(record, values),
              reason: "",
            }
          : {
              action: options.act,
              company_id: action.company,
              id: record.id,
              expected_version: record.version,
              reason: valueOf(values, "reason") ?? "",
            };
      await hr(action).actOnLifecycleCase(action.context, hrLifecycleCaseActionSchema.parse(input), key, corr());
      return { id: caseId(record.kind, record.id) };
    },
    readBack: caseReadBack,
    expect: () => ({ state: options.act === "tasks" ? "draft" : outcomes[options.act as CaseAct] }),
  } as ActionDefinition;
}

/** Whether the checklist must be finished first (HR refuses to submit or approve it otherwise). */
const checklistDone = async (_action: ActionContext, record: HrLifecycleCaseRecord) => {
  const left = tasksOf(record.terms).filter((task) => !task.complete);
  return left.length
    ? `${record.code ?? "Its"} checklist is ${progress(record.terms)}: every task must be done first. Ask "update the checklist of ${lifecycleKinds[record.kind as Kind]?.noun ?? "case"} ${record.code ?? ""}" (still to do: ${left.map((task) => task.title.toLowerCase()).join("; ")}).`
    : undefined;
};

function workflowSteps(kind: Kind): ActionDefinition[] {
  const withChecklist = kind === "onboarding" || kind === "clearance";
  return [
    caseStep(kind, "submit", {
      act: "submit",
      label: "Submit for approval",
      done: "Submitted",
      verbs: ["submit", "send"],
      from: ["draft"],
      ...(withChecklist ? { ready: checklistDone } : {}),
      notice: "Once submitted, a separate HR officer approves, rejects or returns it.",
    }),
    caseStep(kind, "approve", {
      act: "approve",
      label: "Approve",
      done: "Approved",
      verbs: ["approve"],
      from: ["submitted", "rejected"],
      fields: [reasonField("Any note with the approval? Skip if none.", false)],
      async ready(action, record) {
        if (withChecklist) {
          const left = await checklistDone(action, record);
          if (left) return left;
        }
        if (record.terms.kind === "probation" && record.terms.effective_date > (await companyToday(action)))
          return `${record.code ?? "The review"} can be approved on or after its review date, ${readableDate(record.terms.effective_date)}.`;
        return undefined;
      },
      notice:
        kind === "probation"
          ? "Approving a confirmation makes the employee confirmed from the review date (an employment event under the lifecycle policy); an extension keeps them on probation."
          : kind === "clearance"
            ? "HR refuses it while the employee still has an active user account: Security deactivates it first."
            : exitKinds.includes(kind)
              ? "Approval doesn't end the employment: the exit is completed after its clearance and final settlement are approved."
              : undefined,
    }),
    caseStep(kind, "reject", {
      act: "reject",
      label: "Reject",
      done: "Rejected",
      verbs: ["reject", "decline"],
      from: ["submitted"],
      fields: [reasonField("Why is it rejected?", true)],
    }),
    caseStep(kind, "return", {
      act: "return",
      label: "Return to draft",
      done: "Returned to draft",
      verbs: ["return", "send back"],
      from: ["submitted"],
      fields: [reasonField("Why is it returned? Skip if you'd rather not say.", false)],
    }),
    caseStep(kind, "cancel", {
      act: "cancel",
      label: "Delete the draft",
      done: "Deleted",
      verbs: ["delete", "cancel", "withdraw", "remove"],
      from: ["draft"],
      manual: true,
      fields: [reasonField("Why is it deleted? Skip if you'd rather not say.", false)],
      notice: "HR keeps the deleted draft in its audit trail; it leaves the list.",
    }),
  ];
}

/** Ticks checklist tasks of a draft onboarding or clearance case, with evidence. */
function checklistStep(kind: "onboarding" | "clearance"): ActionDefinition {
  return caseStep(kind, "tasks", {
    act: "tasks",
    label: "Mark checklist tasks done",
    done: "Updated",
    verbs: ["update the checklist of", "mark the tasks done for", "complete the checklist of"],
    from: ["draft"],
    fields: [
      choiceField("task", "Task", "Which task is done?", async (_action, scope) => {
        const done = (scope.values._done?.value ?? "").split(",");
        const left = checklists[kind].filter(([id]) => !done.includes(id));
        return [
          ...left.map(([id, title]) => ({ label: title, value: id })),
          ...(left.length > 1 ? [{ label: "All of them", value: "all" }] : []),
        ];
      }),
      textField(
        "evidence",
        "Evidence",
        "What shows it is done (a document, ticket or note)? Skip if none.",
        lifecycleText(1000),
        { skipped: "None" },
      ),
    ],
    // The tasks already done, so only the rest are offered.
    given: (target) => {
      const done = tasksOf((target.record as HrLifecycleCaseRecord).terms).filter((task) => task.complete);
      return { _done: { value: done.map((task) => task.id).join(","), display: String(done.length) } };
    },
    async ready(_action, record) {
      return tasksOf(record.terms).every((task) => task.complete)
        ? `Every checklist task of ${record.code ?? "it"} is done. Submit it next: ask "submit ${lifecycleKinds[kind].noun} ${record.code ?? ""}".`
        : undefined;
    },
    terms: (record, values) => {
      const chosen = valueOf(values, "task");
      const evidence = valueOf(values, "evidence") ?? "";
      const terms = record.terms as Extract<Terms, { kind: "onboarding" | "clearance" }>;
      return {
        ...terms,
        tasks: terms.tasks.map((task) =>
          !task.complete && (chosen === "all" || chosen === task.id)
            ? { ...task, complete: true, evidence: evidence || task.evidence }
            : task,
        ),
      };
    },
    notice: "The case stays a draft; once every task is done it can be submitted.",
  });
}

/** Completing an approved resignation or termination: HR ends the employment on the last working day. */
function exitStep(kind: "resignation" | "termination"): ActionDefinition {
  return caseStep(kind, "apply_exit", {
    act: "apply_exit",
    label: "Complete the exit",
    done: "Exit completed",
    verbs: ["complete the exit of", "offboard", "close"],
    from: ["approved"],
    fields: [reasonField("Any note for the employment record? Skip if none.", false)],
    async ready(action, record) {
      const terms = record.terms as Extract<Terms, { kind: "resignation" | "termination" }>;
      if (terms.last_working_date > (await companyToday(action)))
        return `${record.code ?? "The exit"} can be completed on or after the last working day, ${readableDate(terms.last_working_date)}.`;
      const approved = async (section: "clearance" | "settlement") =>
        (await tolerant(() => casesOf(action, section, "", "approved")))?.some(
          (child) => "exit_case_id" in child.terms && child.terms.exit_case_id === record.id,
        );
      const [clearance, settlement] = await Promise.all([approved("clearance"), approved("settlement")]);
      const missing = [
        clearance === false ? "its exit clearance" : "",
        settlement === false ? "its final settlement statement (HR › Employee Lifecycle)" : "",
      ].filter(Boolean);
      return missing.length
        ? `Before completing ${record.code ?? "the exit"}, HR needs ${missing.join(" and ")} approved.`
        : undefined;
    },
    notice:
      "This ends the employment on the last working day: HR closes the employee's assignments, records the exit under the lifecycle policy and marks them resigned or terminated. It can't be undone from the chat.",
  });
}

export const lifecycleActions: readonly ActionDefinition[] = [
  onboardingCreate,
  checklistStep("onboarding"),
  ...workflowSteps("onboarding"),
  probationCreate,
  ...workflowSteps("probation"),
  exitCreate("resignation"),
  ...workflowSteps("resignation"),
  exitStep("resignation"),
  exitCreate("termination"),
  ...workflowSteps("termination"),
  exitStep("termination"),
  clearanceCreate,
  checklistStep("clearance"),
  ...workflowSteps("clearance"),
];

// ——— Requests ———

const lead = String.raw`^(?:please |can you |could you |i want to |i need to |i'd like to |let'?s )?`;
const end = String.raw`[.!?]?$`;
const definitionOf = (id: string) => lifecycleActions.find((entry) => entry.id === id);
const started = (id: string, request: ActionRequest) => {
  const definition = definitionOf(id);
  return definition ? { definition, request } : undefined;
};
const someone = String.raw`(?:employee )?(.+?)`;
/** "Start onboarding for EMP-111", "create an onboarding case for Ali Raza", "open exit clearance for RSG-001". */
const createText = new RegExp(
  String.raw`${lead}(?:create|add|start|open|record|enter|raise|register|begin|set up|log|file|new)(?: (?:a|an|the))?(?: new)? (onboarding(?: case| checklist)?|probation(?: review| confirmation| evaluation)?|resignation(?: case)?|termination(?: case)?|(?:exit )?clearance(?: case)?)(?: (?:for|of) ${someone})?(?:,? (?:last (?:working )?day|leaving|effective|on) (\d{4}-\d{2}-\d{2}|\d{1,2} [a-z]+ \d{4}|[a-z]+ \d{1,2},? \d{4}))?${end}`,
  "i",
);
/** "EMP-111 has resigned", "Ali Raza resigned, last day 31 Dec 2026". */
const resignedText = new RegExp(
  String.raw`^${someone} (?:has )?resigned(?:,? (?:last (?:working )?day|leaving|effective|on) (\d{4}-\d{2}-\d{2}|\d{1,2} [a-z]+ \d{4}|[a-z]+ \d{1,2},? \d{4}))?${end}`,
  "i",
);
const kindOf = (noun: string): Kind =>
  /onboarding/i.test(noun)
    ? "onboarding"
    : /probation/i.test(noun)
      ? "probation"
      : /resignation/i.test(noun)
        ? "resignation"
        : /termination/i.test(noun)
          ? "termination"
          : "clearance";
const codeText = String.raw`(?:ONB|PRB|RSG|TRM|CLR)-\d{3,10}`;
const kindByCode: Record<string, Kind> = {
  ONB: "onboarding",
  PRB: "probation",
  RSG: "resignation",
  TRM: "termination",
  CLR: "clearance",
};
const nounText = String.raw`onboarding(?: case| checklist)?|probation(?: review)?|resignation|termination|(?:exit )?clearance|exit`;
/** "Mark the tasks of ONB-001 done", "update the checklist of onboarding case ONB-001", "complete the clearance checklist for EMP-111". */
const tasksText = new RegExp(
  String.raw`${lead}(?:mark|tick(?: off)?|update|complete|finish) (?:the |all )?(?:(onboarding|clearance|exit clearance) )?(?:checklist(?: tasks?)?|tasks?)(?: done)? (?:of|for|on|in) (?:the )?(?:(${nounText}) )?(${codeText}|.+?)(?: (?:as )?(?:done|complete|completed))?${end}|${lead}(?:mark|tick(?: off)?) (?:the )?(?:(${nounText}) )?(${codeText}|.+?)(?:'s)? (?:checklist )?tasks? (?:as )?(?:done|complete|completed)${end}`,
  "i",
);
/** "Complete the exit of RSG-001", "offboard EMP-111", "close termination TRM-002". */
const exitText = new RegExp(
  String.raw`${lead}(?:complete|finali[sz]e|apply|process|close)(?: the)? (?:exit|offboarding)(?: (?:of|for))? (?:the )?(?:(resignation|termination) )?(${codeText}|.+?)${end}|${lead}(?:offboard)(?: the)? (?:(resignation|termination) )?(${codeText}|.+?)${end}|${lead}close (?:the )?(resignation|termination) (${codeText}|.+?)${end}`,
  "i",
);
/** "Approve ONB-001", "reject probation review PRB-002 because …", "return the resignation of EMP-111". */
const stepText = new RegExp(
  String.raw`${lead}(submit|send|approve|reject|decline|return|send back|cancel|withdraw|delete|remove) (?:the )?(?:(${nounText}) )?(?:(?:case|review) )?(?:of |for )?(${codeText}|.+?)(?:[,.]? (?:because|as|reason:?|since) (.+?))?${end}`,
  "i",
);
const stepIds: readonly [RegExp, string][] = [
  [/^(?:submit|send)$/i, "submit"],
  [/^approve$/i, "approve"],
  [/^(?:reject|decline)$/i, "reject"],
  [/^(?:return|send back)$/i, "return"],
  [/^(?:cancel|withdraw|delete|remove)$/i, "cancel"],
];
const caseKind = (identifier: string, noun: string | undefined): Kind | undefined => {
  const code = new RegExp(`^${codeText}$`, "i").test(identifier) ? identifier.split("-")[0]!.toUpperCase() : "";
  if (code) return kindByCode[code];
  if (!noun) return undefined;
  return /^exit$/i.test(noun) ? "resignation" : kindOf(noun);
};
const identifierOf = (text: string) => {
  const trimmed = text.trim();
  return new RegExp(`^${codeText}$`, "i").test(trimmed) ? trimmed.toUpperCase() : trimmed;
};

/**
 * "Start onboarding for EMP-111", "record a resignation for Ali Raza", "open exit clearance for
 * RSG-001", "mark the tasks of ONB-001 done", "approve PRB-002", "complete the exit of RSG-001".
 * Lifecycle steps are claimed only by their codes (ONB, PRB, RSG, TRM, CLR) or their own nouns.
 */
export function matchLifecycleRequest(
  question: string,
): { definition: ActionDefinition; request: ActionRequest } | undefined {
  const text = question.trim().replace(/\s+/g, " ");
  let match = tasksText.exec(text);
  if (match) {
    const noun = match[1] ?? match[2] ?? match[4];
    const identifier = identifierOf((match[3] ?? match[5])!);
    const kind = caseKind(identifier, noun) ?? (noun ? kindOf(noun) : undefined);
    if (kind === "onboarding" || kind === "clearance")
      return started(`${lifecycleKinds[kind].record}.tasks`, { identifier });
    return undefined;
  }
  match = exitText.exec(text);
  if (match) {
    const noun = match[1] ?? match[3] ?? match[5];
    const identifier = identifierOf((match[2] ?? match[4] ?? match[6])!);
    const kind = caseKind(identifier, noun) ?? "resignation";
    if (kind !== "resignation" && kind !== "termination") return undefined;
    return started(`${lifecycleKinds[kind].record}.apply_exit`, { identifier });
  }
  match = createText.exec(text);
  if (match) {
    const kind = kindOf(match[1]!);
    const who = match[2]?.trim();
    // Clearance is opened for an exit: "for RSG-001" or "for EMP-111" names it.
    const fields: Record<string, string> = {};
    if (who) fields[kind === "clearance" ? "exit" : "employee"] = who;
    if (match[3] && exitKinds.includes(kind)) fields.last_working_date = match[3];
    return started(`${lifecycleKinds[kind].record}.create`, { fields });
  }
  match = resignedText.exec(text);
  if (match && !/^(?:who|how many|which|has|have|did)\b/i.test(match[1]!))
    return started("hr-resignation.create", {
      fields: { employee: match[1]!.trim(), ...(match[2] ? { last_working_date: match[2] } : {}) },
    });
  match = stepText.exec(text);
  if (match) {
    const [, verb, noun, named_, reason] = match;
    const identifier = identifierOf(named_!.replace(/^(?:of|for)\s+/i, ""));
    const kind = caseKind(identifier, noun);
    const id = stepIds.find(([pattern]) => pattern.test(verb!))?.[1];
    if (!kind || !id || /^(?:a|an|new)$/i.test(identifier)) return undefined;
    const definition = definitionOf(`${lifecycleKinds[kind].record}.${id}`);
    if (!definition) return undefined;
    return {
      definition,
      request: {
        identifier,
        ...(reason && definition.fields.some((field) => field.key === "reason") ? { fields: { reason } } : {}),
      },
    };
  }
  return undefined;
}
