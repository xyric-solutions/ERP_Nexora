import { randomUUID } from "node:crypto";
import {
  changeHrApplicationStageRequestSchema,
  changeHrCandidateStatusRequestSchema,
  changeHrJobOpeningStateRequestSchema,
  changeHrManpowerRequisitionStateRequestSchema,
  createHrApplicationRequestSchema,
  createHrCandidateRequestSchema,
  createHrJobOpeningRequestSchema,
  createHrManpowerRequisitionRequestSchema,
  createHrOfferEmployeeRequestSchema,
  createHrOfferRequestSchema,
  decideHrManpowerRequisitionRequestSchema,
  hrApplicationQuerySchema,
  hrCandidateQuerySchema,
  hrHiringBasisSchema,
  hrInterviewActionRequestSchema,
  hrInterviewPanelQuerySchema,
  hrInterviewTemplates,
  hrJobOpeningQuerySchema,
  hrManpowerRequisitionQuerySchema,
  hrOfferActionRequestSchema,
  hrOfferQuerySchema,
  hrWorkArrangementSchema,
  submitHrManpowerRequisitionRequestSchema,
  updateHrCandidateRequestSchema,
  updateHrJobOpeningRequestSchema,
  updateHrOfferRequestSchema,
  type HrApplicationDirectory,
  type HrCandidateDirectory,
  type HrInterviewWorkspace,
  type HrJobOpeningDirectory,
  type HrManpowerRequisitionDirectory,
  type HrOfferContext,
  type HrOfferDetail,
} from "@nexora/contracts";
import { z } from "zod";
import type { ActionRequest } from "./engine.js";
import {
  amountField,
  choiceField,
  companyToday,
  dateField,
  money,
  parseDate,
  readableDate,
  recordField,
  textField,
  valueOf,
  type ActionContext,
  type ActionDefinition,
  type ActionField,
  type ActionTarget,
  type FieldScope,
  type FieldValue,
  type FieldValues,
  type ReadBack,
  type RecordChoice,
} from "./fields.js";
import {
  can,
  decisionReason,
  employeeReadBack,
  findPeople,
  help,
  hiredStages,
  hr,
  masterChoices,
  tolerant,
  unitsOf,
} from "./hr-hire.js";
import { zoneOf, zonedInstant } from "./hr-time.js";

export { zonedInstant };

/**
 * Recruitment from the chat (assistant plan, Phase H, H6): a manpower requisition (draft →
 * submitted → approved or rejected), the job opening raised from it, candidates, their
 * applications through the pipeline, interviews and assessments, the offer (draft →
 * submitted → approved) and the employee draft made from an approved offer, which carries
 * on as the hire chain (U7). Every write goes through HR's own repository methods, which
 * check permission, company scope, the record's state and the maker-checker rule; the
 * assistant names who may decide. Candidates are people: everything here is private and
 * never reaches Gemini.
 */

type Requisition = HrManpowerRequisitionDirectory["items"][number];
type Opening = HrJobOpeningDirectory["items"][number];
type Candidate = HrCandidateDirectory["items"][number];
type Application = HrApplicationDirectory["items"][number];
type Interview = HrInterviewWorkspace["interviews"][number];
type Offer = HrOfferDetail;

// ——— Shared pieces ———

/** Recruitment records are read back by their id and reference ("id::MRQ-001"). */
const refOf = (id: string, reference: string) => `${id}::${reference}`;
const partsOf = (id: string) => {
  const [record = "", reference = "", ...rest] = id.split("::");
  return { record, reference, rest };
};
const words = (value: string) => value.replaceAll("_", " ");
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const me = (action: ActionContext) => action.context.actor.userId;
const corr = () => randomUUID();
const people = ["hr.employee.read"] as const;

/** The one record an identifier names: its reference, else an exact name, else the only partial match. */
function pick<T>(
  items: readonly T[],
  identifier: string,
  reference: (item: T) => string,
  names: (item: T) => string[],
) {
  const wanted = identifier.trim().replace(/^(?:for|of|with)\s+/i, "");
  const byReference = items.filter((item) => same(reference(item), wanted));
  if (byReference.length === 1) return byReference[0];
  const exact = items.filter((item) => names(item).some((name) => same(name, wanted)));
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return undefined;
  const partial = items.filter((item) => names(item).some((name) => name.toLowerCase().includes(wanted.toLowerCase())));
  return partial.length === 1 ? partial[0] : undefined;
}

const wholeField = (key: string, label: string, prompt: string, min: number, max: number, required = true) =>
  textField(key, label, prompt, z.coerce.number().int().min(min).max(max), {
    required,
    hint: `Enter a whole number from ${min} to ${max}.`,
  });
/** A comma-separated list ("Excel, SQL"); each entry checked against the module's limit. */
const listField = (key: string, label: string, prompt: string, each: number, most: number, required: boolean) =>
  textField(
    key,
    label,
    prompt,
    z
      .string()
      .trim()
      .refine((text) => {
        const entries = splitList(text);
        return (
          entries.length <= most && entries.every((entry) => entry.length <= each) && (!required || entries.length > 0)
        );
      }),
    { required, hint: `List up to ${most} entries separated by commas, each up to ${each} characters.` },
  );
const splitList = (text: string | undefined) =>
  (text ?? "")
    .split(/,|;|\n/)
    .map((entry) => entry.trim())
    .filter(Boolean);
const options = (values: readonly string[]) => async () =>
  values.map((value) => ({ label: capital(words(value)), value }));
const reasonField = (prompt: string) => decisionReason(prompt, false);
const independent =
  "HR needs an independent approver: someone other than the person who prepared or submitted it, with HR approval permission (hr.employee.approve).";
/** HR lets a super administrator with the approval-override permission decide their own record (audited). */
const overrides = (action: ActionContext) =>
  (action.context.actor.roles ?? []).includes("super_administrator") && can(action, "platform.approval.override");
/** Said before anything is asked when the signed-in user prepared or submitted the record. */
const ownDecision = (code: string, may: boolean) =>
  may ? undefined : `You prepared or submitted ${code}, so you can't decide it yourself. ${independent}`;

/** A step on a recruitment record, with what every recruitment step shares. */
function step(
  base: Pick<ActionDefinition, "record" | "noun" | "load" | "missing" | "readBack" | "stateLabel" | "example">,
  definition: Omit<ActionDefinition, "mode" | "available" | "private" | "readBack" | "noun"> &
    Partial<Pick<ActionDefinition, "readBack">>,
): ActionDefinition {
  return {
    ...base,
    mode: "step",
    private: true,
    available: (sources) => Boolean(sources.people),
    expect: () => ({}),
    ...definition,
    readBack: definition.readBack ?? base.readBack,
  } as ActionDefinition;
}

// ——— Manpower requisitions ———

const requisitionStates: Record<string, string> = {
  draft: "is a draft; submit it for approval next",
  submitted: "is waiting for approval",
  approved: "is approved; a job opening can be raised from it",
  rejected: "was rejected; it can be reopened as a draft",
  cancelled: "was cancelled; it can be reopened as a draft",
};

async function requisitionsOf(action: ActionContext, search = "", state?: Requisition["state"]) {
  return (
    await hr(action).listManpowerRequisitions(
      action.context,
      hrManpowerRequisitionQuerySchema.parse({
        company_id: action.company,
        ...(search ? { search: search.slice(0, 160) } : {}),
        ...(state ? { state } : {}),
        limit: 100,
      }),
    )
  ).items;
}
async function findRequisition(action: ActionContext, identifier: string) {
  const wanted = identifier.trim().replace(/^(?:for|of)\s+/i, "");
  const found = await requisitionsOf(action, /^MRQ-/i.test(wanted) ? wanted : "");
  return pick(
    found,
    wanted,
    (item) => item.reference,
    (item) => [item.job_title],
  );
}
const salaryRange = (item: { salary_minimum: string; salary_maximum: string; currency_code: string }) =>
  `${item.currency_code} ${money(item.salary_minimum)}–${money(item.salary_maximum)}`;
const mayDecideRequisition = (action: ActionContext, item: Requisition) =>
  overrides(action) || (item.created_by !== me(action) && item.submitted_by !== me(action));

function requisitionTarget(item: Requisition): ActionTarget {
  const shown = (value: string | null | undefined, display?: string | null): FieldValue | null =>
    value ? { value, display: display ?? value } : null;
  return {
    id: refOf(item.id, item.reference),
    code: item.reference,
    name: item.job_title,
    version: 1,
    state: item.state,
    record: item,
    values: {
      job_title: shown(item.job_title),
      designation: shown(item.designation_id, item.designation),
      grade: item.job_grade_id
        ? { value: item.job_grade_id, display: item.job_grade, meta: { currency: item.currency_code } }
        : null,
      cost_centre: shown(item.cost_center_id, item.cost_center),
      project: shown(item.project_id, item.project),
      department: shown(item.department_id, item.department),
      work_location: shown(item.work_location_id, item.work_location),
      work_arrangement: item.work_arrangement
        ? { value: item.work_arrangement, display: capital(words(item.work_arrangement)) }
        : null,
      hiring_basis: item.hiring_basis ? { value: item.hiring_basis, display: capital(words(item.hiring_basis)) } : null,
      positions_requested: shown(String(item.positions_requested)),
      salary_minimum: { value: item.salary_minimum, display: money(item.salary_minimum) },
      salary_maximum: { value: item.salary_maximum, display: money(item.salary_maximum) },
      target_start_date: { value: item.target_start_date, display: readableDate(item.target_start_date) },
      reason: shown(item.reason),
      required_skills: shown(item.required_skills.join(", ")),
    },
    facts: [
      { field: "Role", value: `${item.job_title} · ${item.designation} · ${item.job_grade}` },
      { field: "Department", value: item.department },
      { field: "Positions", value: String(item.positions_requested) },
      { field: "Salary range", value: salaryRange(item) },
      { field: "Target start", value: readableDate(item.target_start_date) },
      ...(item.decision_reason ? [{ field: "Decision note", value: item.decision_reason }] : []),
    ],
  };
}

async function requisitionReadBack(action: ActionContext, id: string): Promise<ReadBack | undefined> {
  const { record, reference } = partsOf(id);
  const item = (await requisitionsOf(action, reference)).find((entry) => entry.id === record);
  if (!item) return undefined;
  const mayDecide = mayDecideRequisition(action, item);
  return {
    name: item.job_title,
    evidence: {
      source: "hr-requisition",
      record_id: item.id,
      label: item.reference,
      detail:
        `${item.job_title} · ${item.department} · ${item.positions_requested} position(s) · ${salaryRange(item)} · ${words(item.state)}`.slice(
          0,
          300,
        ),
    },
    facts: { state: item.state, may_decide: String(mayDecide) },
    ...(item.state === "submitted" && !mayDecide
      ? { note: "It is waiting for an independent HR approver: someone other than you, who prepared or submitted it." }
      : {}),
  };
}

async function gradeChoices(action: ActionContext, search: string): Promise<RecordChoice[]> {
  const grades = (await tolerant(() => hr(action).listJobGrades(action.context, action.company)))?.items ?? [];
  const lower = search.toLowerCase();
  return grades
    .filter(
      (grade) => grade.status === "active" && (!lower || `${grade.code} ${grade.name}`.toLowerCase().includes(lower)),
    )
    .map((grade) => ({
      value: grade.id,
      code: grade.code,
      name: grade.name,
      label: `${grade.code} · ${grade.name}${
        grade.band_minimum && grade.band_maximum
          ? ` (${grade.currency_code} ${money(grade.band_minimum)}–${money(grade.band_maximum)})`
          : ` (${grade.currency_code})`
      }`,
      meta: {
        currency: grade.currency_code,
        ...(grade.band_minimum ? { minimum: grade.band_minimum } : {}),
        ...(grade.band_maximum ? { maximum: grade.band_maximum } : {}),
      },
    }));
}
const master = (
  key: string,
  label: string,
  prompt: string,
  type: Parameters<typeof masterChoices>[1],
  noun: string,
  sends: string,
  required = true,
) =>
  recordField(key, label, prompt, (action, search) => masterChoices(action, type, search), {
    noun,
    sends,
    required,
    ...(required ? {} : { skipped: "None" }),
  });
const departmentField = recordField(
  "department",
  "Department",
  "Which department is the role in?",
  async (action, search) =>
    (await unitsOf(action))
      .filter((unit) => unit.type === "department" && unit.status === "active")
      .filter((unit) => !search || `${unit.code} ${unit.name}`.toLowerCase().includes(search.toLowerCase()))
      .map((unit) => ({ value: unit.id, code: unit.code, name: unit.name, label: `${unit.code} · ${unit.name}` })),
  { noun: "department", sends: "department_id" },
);
const band = (key: "minimum" | "maximum") => async (_action: ActionContext, scope: FieldScope) => {
  const amount = scope.values.grade?.meta?.[key];
  return amount ? [{ label: `${money(amount)} (grade ${key})`, value: amount }] : [];
};
const requisitionShape = createHrManpowerRequisitionRequestSchema.shape;
const requisitionFields: readonly ActionField[] = [
  textField("job_title", "Job title", "What is the job title?", requisitionShape.job_title, { required: true }),
  master("designation", "Designation", "Which designation?", "designation", "designation", "designation_id"),
  recordField("grade", "Job grade", "Which job grade? (Its pay band sets the currency.)", gradeChoices, {
    noun: "job grade",
    sends: "job_grade_id",
  }),
  master(
    "cost_centre",
    "Cost centre",
    "Which cost centre? (It sets how the hire is paid and the pay cycle.)",
    "cost_center",
    "cost centre",
    "cost_center_id",
  ),
  recordField(
    "project",
    "Project",
    "Which project is the hire for? (A Finance reporting project.)",
    async (action, search) =>
      (await hr(action).listRequisitionProjects(action.context, action.company)).items
        .filter((item) => !search || `${item.code} ${item.name}`.toLowerCase().includes(search.toLowerCase()))
        .map((item) => ({ value: item.id, code: item.code, name: item.name, label: `${item.code} · ${item.name}` })),
    { noun: "project", sends: "project_id" },
  ),
  departmentField,
  recordField(
    "work_location",
    "Work location",
    "Where will they work? Skip if not decided.",
    async (action, search) =>
      (await hr(action).listRequisitionWorkLocations(action.context, action.company)).items
        .filter(
          (item) =>
            !search || `${item.code} ${item.name} ${item.city ?? ""}`.toLowerCase().includes(search.toLowerCase()),
        )
        .map((item) => ({
          value: item.id,
          code: item.code,
          name: item.name,
          label: `${item.code} · ${item.name}${item.city ? ` (${item.city})` : ""}`,
        })),
    { noun: "work location", sends: "work_location_id", required: false, skipped: "Not decided" },
  ),
  choiceField(
    "work_arrangement",
    "Work arrangement",
    "On site, hybrid, remote or at a client site?",
    options(hrWorkArrangementSchema.options),
  ),
  choiceField(
    "hiring_basis",
    "Hiring basis",
    "Permanent, temporary, project-based, contract, internship or part-time?",
    async () =>
      hrHiringBasisSchema.options.map((value) => ({
        label:
          value === "project_based" ? "Project-based" : value === "part_time" ? "Part-time" : capital(words(value)),
        value,
      })),
  ),
  wholeField("positions_requested", "Positions", "How many positions?", 1, 999),
  amountField(
    "salary_minimum",
    "Salary minimum",
    "What is the minimum monthly salary?",
    requisitionShape.salary_minimum,
    {
      suggest: band("minimum"),
    },
  ),
  amountField("salary_maximum", "Salary maximum", "And the maximum?", requisitionShape.salary_maximum, {
    suggest: band("maximum"),
  }),
  dateField("target_start_date", "Target start", "When should they start?"),
  { ...reasonField("Why is the role needed? Skip if you'd rather not say."), key: "reason", label: "Reason" },
  listField(
    "required_skills",
    "Required skills",
    "Any required skills? List them separated by commas, or skip.",
    100,
    30,
    false,
  ),
];

function requisitionInput(action: ActionContext, values: FieldValues, current?: Requisition) {
  const answer = (key: string, fallback?: string | null) =>
    key in values ? (valueOf(values, key) ?? undefined) : (fallback ?? undefined);
  const gradeChanged = "grade" in values;
  return createHrManpowerRequisitionRequestSchema.parse({
    company_id: action.company,
    job_title: answer("job_title", current?.job_title),
    designation_id: answer("designation", current?.designation_id),
    job_grade_id: answer("grade", current?.job_grade_id),
    cost_center_id: answer("cost_centre", current?.cost_center_id),
    project_id: answer("project", current?.project_id),
    hiring_basis: answer("hiring_basis", current?.hiring_basis),
    work_arrangement: answer("work_arrangement", current?.work_arrangement),
    department_id: answer("department", current?.department_id),
    ...(answer("work_location", current?.work_location_id)
      ? { work_location_id: answer("work_location", current?.work_location_id) }
      : {}),
    positions_requested: Number(
      answer("positions_requested", current ? String(current.positions_requested) : undefined),
    ),
    position_type: "new_position",
    salary_minimum: answer("salary_minimum", current?.salary_minimum),
    salary_maximum: answer("salary_maximum", current?.salary_maximum),
    currency_code:
      (gradeChanged || !current ? values.grade?.meta?.currency : current.currency_code) ?? current?.currency_code,
    target_start_date: answer("target_start_date", current?.target_start_date),
    reason: answer("reason", current?.reason) ?? "",
    required_skills: splitList(answer("required_skills", current?.required_skills.join(", "))),
  });
}
const rangeProblem = (values: FieldValues, current?: Requisition) => {
  const low = valueOf(values, "salary_minimum") ?? current?.salary_minimum;
  const high = valueOf(values, "salary_maximum") ?? current?.salary_maximum;
  return low && high && Number(low) > Number(high) ? "The maximum salary must be at least the minimum." : undefined;
};

const requisition = {
  record: "hr-requisition",
  noun: "manpower requisition",
  example: "MRQ-001",
  load: async (action: ActionContext, identifier: string) => {
    const item = await findRequisition(action, identifier);
    return item ? requisitionTarget(item) : undefined;
  },
  missing: (identifier: string) =>
    `I couldn't find exactly one manpower requisition "${identifier.trim()}". Name it by its code, such as MRQ-001, or its exact job title.`,
  readBack: requisitionReadBack,
  stateLabel: (state: string) => requisitionStates[state],
};
const requisitionOf = (target: ActionTarget) => target.record as Requisition;
const requisitionMove =
  (state: "draft" | "submitted" | "cancelled") =>
  async (action: ActionContext, values: FieldValues, key: string, target?: ActionTarget) => {
    const item = requisitionOf(target!);
    await hr(action).changeManpowerRequisitionState(
      action.context,
      item.id,
      changeHrManpowerRequisitionStateRequestSchema.parse({
        company_id: action.company,
        state,
        reason: valueOf(values, "reason") ?? "",
      }),
      key,
      corr(),
    );
    return { id: target!.id };
  };
const requisitionHint = (code: string) =>
  `To change it, ask "change manpower requisition ${code}"; to remove it, "delete manpower requisition ${code}".`;

const requisitionActions: ActionDefinition[] = [
  {
    id: "hr-requisition.create",
    mode: "create",
    record: "hr-requisition",
    noun: "manpower requisition",
    label: "New manpower requisition",
    permissions: [...people, "hr.employee.create"],
    private: true,
    fields: requisitionFields,
    form: {
      schema: createHrManpowerRequisitionRequestSchema,
      set: {
        company_id: "The company in use.",
        currency_code: "The chosen job grade's pay-band currency, as HR's screen requires.",
        position_type: "new_position, as HR's screen raises requisitions.",
        replacement_employee_id: "Not used: HR's screen raises new positions only.",
        employment_setup_id: "Retired (HR149): payment terms come from the cost centre.",
        branch_id: "Legacy: new requisitions name a project instead.",
      },
    },
    available: (sources) => Boolean(sources.people),
    async prepare(action) {
      const grades = await gradeChoices(action, "");
      if (!grades.length)
        return help(
          'HR has no active job grade with a pay band yet, and a requisition takes its currency and salary band from one. Add one first: ask "add a job grade".',
        );
      return undefined;
    },
    problem: (values) => rangeProblem(values),
    async execute(action, values, key) {
      const saved = await hr(action).createManpowerRequisition(
        action.context,
        requisitionInput(action, values),
        key,
        corr(),
      );
      return { id: refOf(saved.id, saved.reference) };
    },
    readBack: requisitionReadBack,
    expect: (values) => ({ name: valueOf(values, "job_title") ?? "", state: "draft" }),
    notice:
      "It is saved as a draft with the next MRQ code: submit it, then someone other than you approves or rejects it.",
    nextStep: 'Submit it when ready: ask "submit manpower requisition <code>".',
  },
  {
    ...requisition,
    id: "hr-requisition.update",
    mode: "update",
    label: "Change manpower requisition",
    permissions: [...people, "hr.employee.create"],
    private: true,
    fields: requisitionFields,
    available: (sources) => Boolean(sources.people),
    ready: async (_action, target) =>
      target.state === "draft"
        ? undefined
        : `Only a draft requisition can be changed, and ${target.code} ${requisitionStates[target.state ?? ""] ?? `is ${target.state}`}.${
            target.state === "submitted"
              ? ` Withdraw it to a draft first: ask "withdraw manpower requisition ${target.code}".`
              : target.state === "rejected" || target.state === "cancelled"
                ? ` Reopen it as a draft first: ask "reopen manpower requisition ${target.code}".`
                : ""
          }`,
    problem: (values, target) => rangeProblem(values, target ? requisitionOf(target) : undefined),
    async execute(action, values, key, target) {
      const item = requisitionOf(target!);
      await hr(action).updateManpowerRequisition(
        action.context,
        item.id,
        requisitionInput(action, values, item),
        key,
        corr(),
      );
      return { id: target!.id };
    },
    expect: () => ({ state: "draft" }),
    notice: "It stays a draft and keeps its code.",
  },
  step(requisition, {
    id: "hr-requisition.submit",
    label: "Submit for approval",
    done: "Submitted",
    verbs: ["submit"],
    from: ["draft"],
    permissions: [...people, "hr.employee.submit"],
    fields: [],
    notice: `Once submitted, someone other than you approves or rejects it. ${independent}`,
    async execute(action, _values, key, target) {
      await hr(action).submitManpowerRequisition(
        action.context,
        requisitionOf(target!).id,
        submitHrManpowerRequisitionRequestSchema.parse({ reason: "" }),
        key,
        corr(),
      );
      return { id: target!.id };
    },
    expect: () => ({ state: "submitted" }),
  }),
  ...(["approve", "reject"] as const).map((decision) =>
    step(requisition, {
      id: `hr-requisition.${decision}`,
      label: decision === "approve" ? "Approve" : "Reject",
      done: decision === "approve" ? "Approved" : "Rejected",
      verbs: decision === "approve" ? ["approve"] : ["reject", "decline"],
      from: ["submitted"],
      permissions: [...people, "hr.employee.approve"],
      fields: [
        decisionReason(
          decision === "approve" ? "Any note with the approval? Skip if none." : "Why is it rejected?",
          decision === "reject",
        ),
      ],
      offer: (facts) => facts.may_decide === "true",
      refused: () => independent,
      ready: async (action, target) => ownDecision(target.code, mayDecideRequisition(action, requisitionOf(target))),
      notice:
        decision === "approve"
          ? "Once approved, a job opening can be raised from it for up to its positions."
          : "A rejected requisition can be reopened as a draft and submitted again.",
      async execute(action, values, key, target) {
        await hr(action).decideManpowerRequisition(
          action.context,
          requisitionOf(target!).id,
          decideHrManpowerRequisitionRequestSchema.parse({
            decision: decision === "approve" ? "approved" : "rejected",
            reason: valueOf(values, "reason") ?? "",
          }),
          key,
          corr(),
        );
        return { id: target!.id };
      },
      expect: () => ({ state: decision === "approve" ? "approved" : "rejected" }),
    }),
  ),
  step(requisition, {
    id: "hr-requisition.withdraw",
    label: "Withdraw to draft",
    done: "Withdrew",
    verbs: ["withdraw", "recall"],
    from: ["submitted"],
    permissions: [...people, "hr.employee.submit"],
    fields: [reasonField("Why is it withdrawn? Skip if you'd rather not say.")],
    manual: true,
    manualHint: (code) => `To change it first, ask "withdraw manpower requisition ${code}".`,
    notice: "It goes back to a draft, which can be changed and submitted again.",
    execute: requisitionMove("draft"),
    expect: () => ({ state: "draft" }),
  }),
  step(requisition, {
    id: "hr-requisition.cancel",
    label: "Cancel",
    done: "Cancelled",
    verbs: ["cancel"],
    from: ["approved"],
    permissions: [...people, "hr.employee.approve"],
    fields: [reasonField("Why is it cancelled? Skip if you'd rather not say.")],
    manual: true,
    notice:
      "HR refuses while it has job openings that aren't cancelled; a cancelled requisition can be reopened as a draft.",
    execute: requisitionMove("cancelled"),
    expect: () => ({ state: "cancelled" }),
  }),
  step(requisition, {
    id: "hr-requisition.reopen",
    label: "Reopen as a draft",
    done: "Reopened",
    verbs: ["reopen", "restore"],
    from: ["rejected", "cancelled"],
    permissions: [...people, "hr.employee.submit"],
    fields: [],
    manual: true,
    notice: "It goes back to a draft, which can be changed and submitted again.",
    execute: requisitionMove("draft"),
    expect: () => ({ state: "draft" }),
  }),
  step(requisition, {
    id: "hr-requisition.delete",
    label: "Delete",
    done: "Deleted",
    verbs: ["delete", "remove"],
    from: ["draft", "rejected", "cancelled"],
    permissions: [...people, "hr.employee.create"],
    fields: [],
    manual: true,
    manualHint: requisitionHint,
    notice:
      "This deletes the requisition itself (HR keeps the audit record of it). HR refuses once a job opening was raised from it: cancel it instead.",
    async execute(action, _values, key, target) {
      await hr(action).deleteManpowerRequisition(
        action.context,
        requisitionOf(target!).id,
        action.company,
        key,
        corr(),
      );
      return { id: target!.id };
    },
    readBack: async (action, id) => {
      const { record, reference } = partsOf(id);
      const still = (await requisitionsOf(action, reference)).some((entry) => entry.id === record);
      return {
        name: "",
        evidence: { source: "hr-requisition", record_id: record, label: reference, detail: "Deleted" },
        facts: { state: still ? "present" : "deleted" },
      };
    },
    expect: () => ({ state: "deleted" }),
  }),
];

// ——— Job openings ———

async function openingsOf(action: ActionContext, search = "", state?: Opening["state"]) {
  return (
    await hr(action).listJobOpenings(
      action.context,
      hrJobOpeningQuerySchema.parse({
        company_id: action.company,
        ...(search ? { search: search.slice(0, 160) } : {}),
        ...(state ? { state } : {}),
        limit: 100,
      }),
    )
  ).items;
}
const openingStates: Record<string, string> = {
  open: "is open for applications",
  on_hold: "is on hold",
  closed: "is closed",
  cancelled: "was cancelled",
};
function openingTarget(item: Opening): ActionTarget {
  return {
    id: refOf(item.id, item.reference),
    code: item.reference,
    name: item.title,
    version: 1,
    state: item.state,
    record: item,
    values: {
      title: { value: item.title, display: item.title },
      positions_requested: { value: String(item.positions_requested), display: String(item.positions_requested) },
      channels: { value: item.channels.join(", "), display: item.channels.join(", ") },
      closing_on: item.closing_on ? { value: item.closing_on, display: readableDate(item.closing_on) } : null,
    },
    facts: [
      { field: "Requisition", value: item.requisition_reference },
      {
        field: "Positions",
        value: `${item.positions_requested} (${item.filled_positions} filled, ${item.remaining_positions} remaining)`,
      },
      { field: "Channels", value: item.channels.join(", ") },
      ...(item.closing_on ? [{ field: "Closes", value: readableDate(item.closing_on) }] : []),
    ],
  };
}
async function openingReadBack(action: ActionContext, id: string): Promise<ReadBack | undefined> {
  const { record, reference } = partsOf(id);
  const item = (await openingsOf(action, reference)).find((entry) => entry.id === record);
  if (!item) return undefined;
  return {
    name: item.title,
    evidence: {
      source: "hr-job-opening",
      record_id: item.id,
      label: item.reference,
      detail:
        `${item.title} · from ${item.requisition_reference} · ${item.positions_requested} position(s) · ${words(item.state)}${
          item.closing_on ? ` · closes ${readableDate(item.closing_on)}` : ""
        }`.slice(0, 300),
    },
    facts: {
      state: item.state,
      title: item.title,
      positions: String(item.positions_requested),
      closing_on: item.closing_on ?? "",
    },
  };
}
const opening = {
  record: "hr-opening",
  noun: "job opening",
  example: "JOP-001",
  load: async (action: ActionContext, identifier: string) => {
    const wanted = identifier.trim().replace(/^(?:for|of)\s+/i, "");
    const item = pick(
      await openingsOf(action, /^JOP-/i.test(wanted) ? wanted : ""),
      wanted,
      (entry) => entry.reference,
      (entry) => [entry.title],
    );
    return item ? openingTarget(item) : undefined;
  },
  missing: (identifier: string) =>
    `I couldn't find exactly one job opening "${identifier.trim()}". Name it by its code, such as JOP-001, or its exact title.`,
  readBack: openingReadBack,
  stateLabel: (state: string) => openingStates[state],
};
const openingOf = (target: ActionTarget) => target.record as Opening;

/** Positions an approved requisition still has for openings (those not cancelled count against it). */
async function approvedRequisitions(action: ActionContext, search: string): Promise<RecordChoice[]> {
  const [approved, openings] = await Promise.all([requisitionsOf(action, "", "approved"), openingsOf(action)]);
  const lower = search.toLowerCase();
  return approved
    .filter((item) => !lower || `${item.reference} ${item.job_title}`.toLowerCase().includes(lower))
    .map((item) => {
      const raised = openings
        .filter((entry) => entry.requisition_id === item.id && entry.state !== "cancelled")
        .reduce((total, entry) => total + entry.positions_requested, 0);
      const left = Math.max(0, item.positions_requested - raised);
      return {
        value: item.id,
        code: item.reference,
        name: item.job_title,
        label: `${item.reference} · ${item.job_title} (${left} of ${item.positions_requested} position(s) left)`,
        meta: { title: item.job_title, left: String(left) },
      };
    });
}
const closingField: ActionField = {
  ...dateField("closing_on", "Closing date", "When does it close for applications? Skip for no closing date.", {
    required: false,
    skipped: "No closing date",
  }),
  async parse(text, action) {
    const today = await companyToday(action);
    const day = parseDate(text, today);
    if (!day) return { error: "Enter a date such as 31 Dec 2026 or 31/12/2026 (day first)." };
    if (day < today) return { error: "The closing date can't be in the past." };
    return { value: day, display: readableDate(day) };
  },
  async choices() {
    return [];
  },
};
const openingFields = (create: boolean): ActionField[] => [
  ...(create
    ? [
        recordField(
          "requisition",
          "Requisition",
          "Which approved manpower requisition is it for?",
          approvedRequisitions,
          {
            noun: "approved requisition",
            sends: "requisition_id",
          },
        ),
      ]
    : []),
  {
    ...textField("title", "Title", "What is the opening's title?", createHrJobOpeningRequestSchema.shape.title, {
      required: true,
    }),
    async choices(_action, scope) {
      const title = scope.values.requisition?.meta?.title;
      return title ? [{ label: title, value: title }] : [];
    },
  },
  {
    ...wholeField("positions_requested", "Positions", "How many positions does it fill?", 1, 999),
    async choices(_action, scope) {
      const left = scope.values.requisition?.meta?.left;
      return left && left !== "0" ? [{ label: `${left} (all left)`, value: left }] : [];
    },
  },
  {
    ...listField(
      "channels",
      "Channels",
      "Where is it advertised? Name the channels, separated by commas.",
      80,
      10,
      true,
    ),
    async choices() {
      return [{ label: "Company website", value: "Company website" }];
    },
  },
  closingField,
];
const openingProblem = (values: FieldValues) => {
  const left = values.requisition?.meta?.left;
  const asked = Number(valueOf(values, "positions_requested") ?? 0);
  return left !== undefined && asked > Number(left)
    ? `That requisition has ${left} position(s) left for openings: HR can't open more than it approved.`
    : undefined;
};
const openingMove =
  (state: Opening["state"]) =>
  async (action: ActionContext, values: FieldValues, key: string, target?: ActionTarget) => {
    await hr(action).changeJobOpeningState(
      action.context,
      openingOf(target!).id,
      changeHrJobOpeningStateRequestSchema.parse({
        company_id: action.company,
        state,
        reason: valueOf(values, "reason") ?? "",
      }),
      key,
      corr(),
    );
    return { id: target!.id };
  };
const openingSteps: [string, string, string, readonly string[], readonly string[], Opening["state"], string][] = [
  [
    "hold",
    "Put on hold",
    "Put on hold",
    ["put on hold", "hold", "pause"],
    ["open"],
    "on_hold",
    "No new applications are taken while it is on hold; it can be reopened.",
  ],
  [
    "reopen",
    "Reopen",
    "Reopened",
    ["reopen", "resume", "restore"],
    ["on_hold", "closed", "cancelled"],
    "open",
    "It takes applications again; HR re-checks the positions against its approved requisition.",
  ],
  [
    "close",
    "Close",
    "Closed",
    ["close"],
    ["open", "on_hold"],
    "closed",
    "A closed opening takes no new applications; it can be reopened.",
  ],
  [
    "cancel",
    "Cancel",
    "Cancelled",
    ["cancel", "remove", "delete", "withdraw"],
    ["open", "on_hold"],
    "cancelled",
    "A cancelled opening no longer counts against its requisition's positions; it can be reopened.",
  ],
];

const openingHints: Record<string, (code: string) => string> = {
  hold: (code) =>
    `To put it on hold, close or cancel it, ask "hold job opening ${code}", "close job opening ${code}" or "cancel job opening ${code}".`,
  reopen: (code) => `To take applications again, ask "reopen job opening ${code}".`,
  close: (code) => `To close or cancel it, ask "close job opening ${code}" or "cancel job opening ${code}".`,
};

const openingActions: ActionDefinition[] = [
  {
    id: "hr-opening.create",
    mode: "create",
    record: "hr-opening",
    noun: "job opening",
    label: "New job opening",
    permissions: [...people, "hr.employee.create"],
    private: true,
    fields: openingFields(true),
    form: {
      schema: createHrJobOpeningRequestSchema,
      set: { company_id: "The company in use." },
    },
    available: (sources) => Boolean(sources.people),
    async prepare(action) {
      if ((await approvedRequisitions(action, "")).length) return undefined;
      return help(
        'There is no approved manpower requisition to open a role from yet. Raise one first: ask "create a manpower requisition"; once someone else approves it, the opening can be made from it.',
      );
    },
    problem: openingProblem,
    async execute(action, values, key) {
      const saved = await hr(action).createJobOpening(
        action.context,
        createHrJobOpeningRequestSchema.parse({
          company_id: action.company,
          requisition_id: valueOf(values, "requisition"),
          title: valueOf(values, "title"),
          positions_requested: Number(valueOf(values, "positions_requested")),
          channels: splitList(valueOf(values, "channels")),
          ...(valueOf(values, "closing_on") ? { closing_on: valueOf(values, "closing_on") } : {}),
        }),
        key,
        corr(),
      );
      return { id: refOf(saved.id, saved.reference) };
    },
    readBack: openingReadBack,
    expect: (values) => ({
      state: "open",
      title: valueOf(values, "title") ?? "",
      positions: valueOf(values, "positions_requested") ?? "",
    }),
    notice: "It is open for applications as soon as it is saved (there is no approval step), with the next JOP code.",
    nextStep: 'Candidates can apply now: ask "add an application for <candidate> to <opening code>".',
  },
  {
    ...opening,
    id: "hr-opening.update",
    mode: "update",
    label: "Change job opening",
    permissions: [...people, "hr.employee.update"],
    private: true,
    fields: openingFields(false),
    available: (sources) => Boolean(sources.people),
    async execute(action, values, key, target) {
      const item = openingOf(target!);
      const answer = (field: string, fallback: string | null) =>
        field in values ? (valueOf(values, field) ?? null) : fallback;
      await hr(action).updateJobOpening(
        action.context,
        item.id,
        updateHrJobOpeningRequestSchema.parse({
          company_id: action.company,
          title: answer("title", item.title),
          positions_requested: Number(answer("positions_requested", String(item.positions_requested))),
          channels: splitList(answer("channels", item.channels.join(", ")) ?? ""),
          closing_on: answer("closing_on", item.closing_on),
          state: item.state,
          reason: "",
        }),
        key,
        corr(),
      );
      return { id: target!.id };
    },
    expect: (values, target) => ({
      title: valueOf(values, "title") ?? target!.name,
      positions: valueOf(values, "positions_requested") ?? String(openingOf(target!).positions_requested),
    }),
    notice: "It keeps its code and state; HR re-checks its positions against the approved requisition.",
  },
  ...openingSteps.map(([id, label, done, verbs, from, state, notice]) =>
    step(opening, {
      id: `hr-opening.${id}`,
      label,
      done,
      verbs,
      from,
      permissions: [...people, "hr.employee.update"],
      fields: id === "reopen" ? [] : [reasonField("Why? Skip if you'd rather not say.")],
      manual: true,
      manualHint: openingHints[id] ?? (() => ""),
      ...(id === "hold" ? { hintCovers: ["hr-opening.close", "hr-opening.cancel"] } : {}),
      ...(id === "close" ? { hintCovers: ["hr-opening.cancel"] } : {}),
      notice,
      execute: openingMove(state),
      expect: () => ({ state }),
    }),
  ),
];

// ——— Candidates ———

async function candidatesOf(action: ActionContext, search = "", status?: Candidate["status"]) {
  return (
    await hr(action).listCandidates(
      action.context,
      hrCandidateQuerySchema.parse({
        company_id: action.company,
        ...(search ? { search: search.slice(0, 160) } : {}),
        ...(status ? { status } : {}),
        limit: 100,
      }),
    )
  ).items;
}
/** A candidate by reference, email or full name (HR searches one name at a time). */
async function findCandidates(action: ActionContext, search: string, status?: Candidate["status"]) {
  const first = search.trim().split(/\s+/)[0] ?? "";
  const found = await candidatesOf(action, first, status);
  const lower = search.trim().toLowerCase();
  return found.filter(
    (item) => !lower || `${item.reference} ${item.display_name} ${item.email}`.toLowerCase().includes(lower),
  );
}
const candidateChoice = (item: Candidate): RecordChoice => ({
  value: item.id,
  code: item.reference,
  name: item.display_name,
  label: `${item.reference} · ${item.display_name}`,
  meta: { email: item.email },
});
function candidateTarget(item: Candidate): ActionTarget {
  const [first = "", ...rest] = item.display_name.split(" ");
  return {
    id: refOf(item.id, item.reference),
    code: item.reference,
    name: item.display_name,
    version: 1,
    state: item.status,
    record: item,
    values: {
      first_name: { value: first, display: first },
      last_name: { value: rest.join(" "), display: rest.join(" ") },
      email: { value: item.email, display: item.email },
      phone: item.phone ? { value: item.phone, display: item.phone } : null,
      source: { value: item.source, display: capital(words(item.source)) },
    },
    facts: [
      { field: "Candidate", value: `${item.reference} · ${item.display_name}` },
      { field: "Email", value: item.email },
      { field: "Source", value: capital(words(item.source)) },
    ],
  };
}
async function candidateReadBack(action: ActionContext, id: string): Promise<ReadBack | undefined> {
  const { record, reference } = partsOf(id);
  const item = (await candidatesOf(action, reference)).find((entry) => entry.id === record);
  if (!item) return undefined;
  return {
    name: item.display_name,
    evidence: {
      source: "hr-candidate",
      record_id: item.id,
      label: item.reference,
      detail: `${item.display_name} · ${capital(words(item.source))} · ${item.status}`,
    },
    facts: { state: item.status, email: item.email.toLowerCase() },
  };
}
const candidate = {
  record: "hr-candidate",
  noun: "candidate",
  example: "CAN-001",
  load: async (action: ActionContext, identifier: string) => {
    const wanted = identifier.trim().replace(/^(?:for|of)\s+/i, "");
    const item = pick(
      await findCandidates(action, /^CAN-/i.test(wanted) ? wanted : (wanted.split(/\s+/)[0] ?? "")),
      wanted,
      (entry) => entry.reference,
      (entry) => [entry.display_name, entry.email],
    );
    return item ? candidateTarget(item) : undefined;
  },
  missing: (identifier: string) =>
    `I couldn't find exactly one candidate "${identifier.trim()}". Name them by their code, such as CAN-001, their email or their exact full name.`,
  readBack: candidateReadBack,
  stateLabel: (state: string) => (state === "active" ? "is an active candidate" : "is archived"),
};
const candidateOf = (target: ActionTarget) => target.record as Candidate;
const candidateShape = createHrCandidateRequestSchema.shape;
const sourceField: ActionField = {
  ...choiceField(
    "source",
    "Source",
    "How did they come to us: direct, referral, agency, job board or other? Skip for direct.",
    async () =>
      candidateShape.source.unwrap().options.map((value) => ({
        label: value === "job_board" ? "Job board" : capital(value),
        value,
      })),
    false,
  ),
  skipped: "Direct",
};
const candidateFields: readonly ActionField[] = [
  textField("first_name", "First name", "What is the candidate's first name?", candidateShape.first_name, {
    required: true,
  }),
  textField("last_name", "Last name", "And their last name?", candidateShape.last_name, { required: true }),
  textField("email", "Email", "What is their email address?", candidateShape.email, {
    required: true,
    hint: "Enter a valid email address, such as sara.khan@example.com.",
  }),
  textField("phone", "Phone", "Their phone number? Skip if not known.", candidateShape.phone.unwrap()),
  sourceField,
];

const candidateActions: ActionDefinition[] = [
  {
    id: "hr-candidate.create",
    mode: "create",
    record: "hr-candidate",
    noun: "candidate",
    label: "New candidate",
    permissions: [...people, "hr.employee.create"],
    private: true,
    fields: candidateFields,
    form: { schema: createHrCandidateRequestSchema, set: { company_id: "The company in use." } },
    available: (sources) => Boolean(sources.people),
    async execute(action, values, key) {
      const saved = await hr(action).createCandidate(
        action.context,
        createHrCandidateRequestSchema.parse({
          company_id: action.company,
          first_name: valueOf(values, "first_name"),
          last_name: valueOf(values, "last_name"),
          email: valueOf(values, "email"),
          phone: valueOf(values, "phone") ?? "",
          source: valueOf(values, "source") ?? "direct",
        }),
        key,
        corr(),
      );
      return { id: refOf(saved.id, saved.reference) };
    },
    readBack: candidateReadBack,
    expect: (values) => ({
      name: `${valueOf(values, "first_name")} ${valueOf(values, "last_name")}`,
      state: "active",
      email: (valueOf(values, "email") ?? "").toLowerCase(),
    }),
    notice:
      "There is no approval step: the candidate is active once saved, with the next CAN code. HR refuses a second active candidate with the same email.",
    nextStep: 'To put them forward for a role, ask "add an application for <candidate code> to <opening code>".',
  },
  {
    ...candidate,
    id: "hr-candidate.update",
    mode: "update",
    label: "Change candidate",
    permissions: [...people, "hr.employee.update"],
    private: true,
    fields: candidateFields,
    available: (sources) => Boolean(sources.people),
    async execute(action, values, key, target) {
      const current = target!.values;
      const answer = (field: string) => (field in values ? valueOf(values, field) : current[field]?.value);
      await hr(action).updateCandidate(
        action.context,
        candidateOf(target!).id,
        updateHrCandidateRequestSchema.parse({
          company_id: action.company,
          first_name: answer("first_name"),
          last_name: answer("last_name"),
          email: answer("email"),
          phone: answer("phone") ?? "",
          source: answer("source") ?? "direct",
          status: candidateOf(target!).status,
        }),
        key,
        corr(),
      );
      return { id: target!.id };
    },
    expect: (values, target) => ({
      email: (valueOf(values, "email") ?? candidateOf(target!).email).toLowerCase(),
    }),
    notice: "They keep their code and applications.",
  },
  step(candidate, {
    id: "hr-candidate.archive",
    label: "Archive",
    done: "Archived",
    verbs: ["archive", "remove", "deactivate", "delete"],
    from: ["active"],
    permissions: [...people, "hr.employee.update"],
    fields: [],
    manual: true,
    manualHint: (code) => `To archive them, ask "archive candidate ${code}".`,
    notice:
      "Removing a candidate archives them: they keep their code and applications, but can't move forward in the pipeline until restored.",
    async execute(action, _values, key, target) {
      await hr(action).changeCandidateStatus(
        action.context,
        candidateOf(target!).id,
        changeHrCandidateStatusRequestSchema.parse({ company_id: action.company, status: "archived" }),
        key,
        corr(),
      );
      return { id: target!.id };
    },
    expect: () => ({ state: "archived" }),
  }),
  step(candidate, {
    id: "hr-candidate.restore",
    label: "Restore",
    done: "Restored",
    verbs: ["restore", "reactivate", "activate", "unarchive"],
    from: ["archived"],
    permissions: [...people, "hr.employee.update"],
    fields: [],
    manual: true,
    manualHint: (code) => `To restore them, ask "restore candidate ${code}".`,
    notice: "HR refuses if another active candidate now uses the same email.",
    async execute(action, _values, key, target) {
      await hr(action).changeCandidateStatus(
        action.context,
        candidateOf(target!).id,
        changeHrCandidateStatusRequestSchema.parse({ company_id: action.company, status: "active" }),
        key,
        corr(),
      );
      return { id: target!.id };
    },
    expect: () => ({ state: "active" }),
  }),
];

// ——— Applications, interviews and assessments ———

const stageNames: Record<string, string> = {
  application: "is a new application; screen it next",
  screening: "is in screening",
  shortlisted: "is shortlisted; an interview can be scheduled",
  interview: "is at the interview stage",
  evaluation: "is in evaluation; the candidate can be selected once the evidence is complete",
  selected: "is selected; an offer can be prepared",
  hired: "is hired",
  rejected: "was rejected",
  withdrawn: "was withdrawn",
};
const openStages = ["application", "screening", "shortlisted", "interview", "evaluation", "selected"];

async function applicationsOf(
  action: ActionContext,
  search = "",
  stage?: Application["stage"],
  forOffer = false,
): Promise<Application[]> {
  return (
    await hr(action).listApplications(
      action.context,
      hrApplicationQuerySchema.parse({
        company_id: action.company,
        ...(search ? { search: search.slice(0, 160) } : {}),
        ...(stage ? { stage } : {}),
        available_for_offer: forOffer ? "true" : "false",
        limit: 100,
      }),
    )
  ).items;
}
const workspaceOf = (action: ActionContext, application: string) =>
  hr(action).getInterviewWorkspace(action.context, { company_id: action.company, application_id: application });

interface Applied {
  application: Application;
  workspace?: HrInterviewWorkspace | undefined;
  /** The interview named when the step was asked for by its code ("complete interview INT-003"). */
  interview?: string | undefined;
  /** The company's time zone, in which interview times are said. */
  zone: string;
}
const appliedOf = (target: ActionTarget) => target.record as Applied;
const applicationLabel = (item: Application) => `${item.candidate_name} for ${item.opening_title}`;

function applicationTarget(
  item: Application,
  zone: string,
  workspace?: HrInterviewWorkspace,
  interview?: string,
): ActionTarget {
  return {
    id: refOf(item.id, item.reference),
    code: item.reference,
    name: applicationLabel(item),
    version: 1,
    state: item.stage,
    record: { application: item, workspace, interview, zone } satisfies Applied,
    values: {},
    facts: [
      { field: "Candidate", value: item.candidate_name },
      { field: "Opening", value: `${item.opening_reference} · ${item.opening_title}` },
      ...(workspace?.interviews.length
        ? [
            {
              field: "Interviews",
              value: workspace.interviews.map((entry) => `${interviewName(entry)} (${words(entry.status)})`).join(", "),
            },
          ]
        : []),
    ],
  };
}
async function loadApplication(action: ActionContext, identifier: string): Promise<ActionTarget | undefined> {
  const wanted = identifier.trim().replace(/^(?:for|of|with)\s+/i, "");
  // An interview by its code: the application it belongs to, with that interview chosen.
  if (/^INT-\d{3,10}$/i.test(wanted)) {
    for (const stage of ["shortlisted", "interview", "evaluation", "selected"] as const) {
      for (const item of (await tolerant(() => applicationsOf(action, "", stage))) ?? []) {
        const workspace = await tolerant(() => workspaceOf(action, item.id));
        const found = workspace?.interviews.find((entry) => entry.code && same(entry.code, wanted));
        if (found) return applicationTarget(item, await zoneOf(action), workspace, found.id);
      }
    }
    return undefined;
  }
  const byCode = /^APL-/i.test(wanted);
  const found = await applicationsOf(action, byCode ? wanted : (wanted.split(/\s+/)[0] ?? ""));
  let item = pick(
    found,
    wanted,
    (entry) => entry.reference,
    (entry) => [entry.candidate_name, entry.candidate_email],
  );
  if (!item && !byCode) {
    // A candidate with several applications: the one still open, when there is just one.
    const theirs = found.filter((entry) => same(entry.candidate_name, wanted) || same(entry.candidate_email, wanted));
    const open = theirs.filter((entry) => openStages.includes(entry.stage));
    item = open.length === 1 ? open[0] : undefined;
  }
  if (!item) return undefined;
  return applicationTarget(item, await zoneOf(action), await tolerant(() => workspaceOf(action, item.id)));
}

/** The application, and (for interview steps) the one interview or assessment the step changed. */
async function applicationReadBack(action: ActionContext, id: string): Promise<ReadBack | undefined> {
  const { record, reference, rest } = partsOf(id);
  const item = (await applicationsOf(action, reference)).find((entry) => entry.id === record);
  if (!item) return undefined;
  const facts: Record<string, string> = { state: item.stage };
  const [entity] = rest;
  let detail = `${item.candidate_name} · ${item.opening_reference} ${item.opening_title} · ${words(item.stage)}`;
  if (entity) {
    const workspace = await tolerant(() => workspaceOf(action, item.id));
    const evaluated = entity.startsWith("evaluated:") ? entity.slice("evaluated:".length) : undefined;
    const interview = workspace?.interviews.find((entry) => entry.id === (evaluated ?? entity));
    const assessment = workspace?.assessments.find((entry) => entry.id === entity);
    if (evaluated)
      facts.entity = interview?.evaluations.some((entry) => entry.user_id === me(action)) ? "evaluated" : "missing";
    else facts.entity = interview?.status ?? assessment?.status ?? "missing";
    if (interview)
      detail = `${detail} · ${interviewName(interview)} ${words(interview.status)} ${when(interview.starts_at, await zoneOf(action))}`;
    if (assessment) detail = `${detail} · ${assessment.title} ${assessment.status}`;
    if (interview && !evaluated) facts.starts_at = interview.starts_at;
  }
  return {
    name: applicationLabel(item),
    evidence: { source: "hr-application", record_id: item.id, label: item.reference, detail: detail.slice(0, 300) },
    facts,
  };
}
const application = {
  record: "hr-application",
  noun: "application",
  example: "APL-001",
  load: loadApplication,
  missing: (identifier: string) =>
    `I couldn't find exactly one application "${identifier.trim()}". Name it by its code, such as APL-001, or the candidate's exact full name when they have one open application.`,
  readBack: applicationReadBack,
  stateLabel: (state: string) => stageNames[state],
};

const applicationFields: readonly ActionField[] = [
  recordField(
    "candidate",
    "Candidate",
    "Which candidate is applying?",
    async (action, search) => (await findCandidates(action, search, "active")).map(candidateChoice),
    { noun: "active candidate", sends: "candidate_id" },
  ),
  recordField(
    "opening",
    "Job opening",
    "For which open job opening?",
    async (action, search) => {
      const today = await companyToday(action);
      return (await openingsOf(action, search, "open"))
        .filter((item) => !item.closing_on || item.closing_on >= today)
        .map((item) => ({
          value: item.id,
          code: item.reference,
          name: item.title,
          label: `${item.reference} · ${item.title}${item.closing_on ? ` (closes ${readableDate(item.closing_on)})` : ""}`,
        }));
    },
    { noun: "open job opening", sends: "opening_id" },
  ),
];

/** A pipeline move, checked against HR's own transitions and the interview evidence it needs. */
function stageStep(
  id: string,
  to: Application["stage"],
  options: {
    label: string;
    done: string;
    verbs: readonly string[];
    from: readonly string[];
    notice: string;
    manual?: boolean;
    required?: boolean;
    ready?: ActionDefinition["ready"];
    manualHint?: ActionDefinition["manualHint"];
  },
): ActionDefinition {
  return step(application, {
    id: `hr-application.${id}`,
    label: options.label,
    done: options.done,
    verbs: options.verbs,
    from: options.from,
    permissions: [...people, "hr.employee.update"],
    fields: [
      decisionReason(
        options.required
          ? "Why? (HR keeps it with the application.)"
          : "Any note for the application history? Skip if none.",
        Boolean(options.required),
      ),
    ],
    ...(options.manual ? { manual: true, manualHint: options.manualHint ?? (() => "") } : {}),
    ...(options.ready ? { ready: options.ready } : {}),
    notice: options.notice,
    async execute(action, values, key, target) {
      const item = appliedOf(target!).application;
      await hr(action).changeApplicationStage(
        action.context,
        item.id,
        changeHrApplicationStageRequestSchema.parse({
          company_id: action.company,
          expected_stage: item.stage,
          stage: to,
          reason: valueOf(values, "reason") ?? "",
        }),
        key,
        corr(),
      );
      return { id: target!.id };
    },
    expect: () => ({ state: to }),
  });
}
const live = (workspace?: HrInterviewWorkspace) =>
  (workspace?.interviews ?? []).filter((entry) => entry.status !== "cancelled");

// Interviews: when they start is said in the company's time zone (zoneOf, zonedInstant: hr-time.ts).
/** "on 15 Dec 2026 at 10:30" in the company's time zone. */
const when = (instant: string, zone: string) => {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).formatToParts(new Date(instant));
  } catch {
    return `on ${instant.slice(0, 10)} at ${instant.slice(11, 16)} UTC`;
  }
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? "";
  return `on ${part("day")} ${part("month")} ${part("year")} at ${part("hour")}:${part("minute")}`;
};
const interviewName = (entry: Interview) =>
  `${entry.code ?? `Round ${entry.round}`} ${capital(entry.kind === "hr" ? "HR" : entry.kind)} interview`;

const startField: ActionField = {
  key: "starts_at",
  label: "Starts",
  prompt: 'When does it start? Give the date and time, such as "15 Dec 2026 10:30" or "tomorrow 3 pm".',
  required: true,
  async parse(text, action) {
    const match = /^(.*?)(?:\s+at)?\s+(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?$/i.exec(text.trim());
    const today = await companyToday(action);
    const day = match ? parseDate(match[1]!, today) : undefined;
    let hour = match ? Number(match[2]) : NaN;
    const minute = match?.[3] ? Number(match[3]) : 0;
    const half = match?.[4]?.toLowerCase();
    if (half === "pm" && hour < 12) hour += 12;
    if (half === "am" && hour === 12) hour = 0;
    if (!day || !(hour >= 0 && hour <= 23) || !(minute >= 0 && minute <= 59))
      return { error: 'Give a date and a time, such as "15 Dec 2026 10:30" or "tomorrow 3 pm".' };
    const zone = await zoneOf(action);
    const instant = zonedInstant(day, hour, minute, zone);
    if (Date.parse(instant) <= Date.now())
      return { error: "HR schedules interviews in the future: give a later time." };
    const clock = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
    return { value: instant, display: `${readableDate(day)}, ${clock} (${zone})` };
  },
};
const interviewTiming: readonly ActionField[] = [
  startField,
  {
    ...wholeField("duration_minutes", "Duration (minutes)", "How long, in minutes?", 15, 240),
    async choices() {
      return ["30", "45", "60", "90"].map((value) => ({ label: `${value} minutes`, value }));
    },
  },
  choiceField("mode", "Mode", "On site, video or telephone?", async () => [
    { label: "On site", value: "on_site" },
    { label: "Video", value: "video" },
    { label: "Telephone", value: "telephone" },
  ]),
  textField(
    "location",
    "Where",
    "Where is it: a room, an address or the meeting link?",
    z.string().trim().min(1).max(300),
    { required: true, hint: "Give the room, address or meeting link (up to 300 characters)." },
  ),
];
const panelField: ActionField = {
  key: "panel",
  label: "Panel",
  prompt: "Who is on the panel? Name at least two users, separated by commas.",
  required: true,
  async choices(action) {
    const users = await hr(action).listInterviewPanel(
      action.context,
      hrInterviewPanelQuerySchema.parse({ company_id: action.company, limit: 8 }),
    );
    return users.items.map((user) => ({ label: user.name, value: user.name }));
  },
  async parse(text, action) {
    const names = splitList(text.replace(/\s+and\s+/gi, ", "));
    const chosen = new Map<string, string>();
    for (const name of names) {
      const found = (
        await hr(action).listInterviewPanel(
          action.context,
          hrInterviewPanelQuerySchema.parse({ company_id: action.company, search: name.slice(0, 160), limit: 10 }),
        )
      ).items;
      const exact = found.filter((user) => same(user.name, name));
      const user = exact.length === 1 ? exact[0] : found.length === 1 ? found[0] : undefined;
      if (!user)
        return {
          error: found.length
            ? `Several users match "${name}": ${found
                .slice(0, 5)
                .map((entry) => entry.name)
                .join(", ")}. Type the exact name.`
            : `I couldn't find an active user with access to this company matching "${name}".`,
        };
      chosen.set(user.id, user.name);
    }
    if (chosen.size < 2 || chosen.size > 8)
      return { error: "HR needs two to eight different panel members: name them separated by commas." };
    return { value: [...chosen.keys()].join(","), display: [...chosen.values()].join(", ") };
  },
};

/** The application's interviews a step may act on, read fresh. */
function interviewField(prompt: string, eligible: (entry: Interview, action: ActionContext) => boolean): ActionField {
  return recordField(
    "interview",
    "Interview",
    prompt,
    async (action, search, scope) => {
      const id = scope.values._application?.value;
      if (!id) return [];
      const [workspace, zone] = await Promise.all([workspaceOf(action, id), zoneOf(action)]);
      return workspace.interviews
        .filter((entry) => eligible(entry, action))
        .map((entry) => ({
          value: entry.id,
          code: entry.code ?? `Round ${entry.round}`,
          name: `${capital(entry.kind)} interview`,
          label: `${interviewName(entry)} ${when(entry.starts_at, zone)} (${words(entry.status)})`,
          meta: {
            version: String(entry.version),
            criteria: entry.template.map((criterion) => criterion.id).join(","),
          },
        }))
        .filter((choice) => !search || `${choice.code} ${choice.label}`.toLowerCase().includes(search.toLowerCase()));
    },
    { noun: "interview" },
  );
}

/** An interview the signed-in panel member can still evaluate: completed, on their panel, not yet evaluated by them. */
const evaluable = (entry: Interview, action: ActionContext) =>
  entry.status === "completed" &&
  entry.panel.some((member) => member.user_id === me(action)) &&
  !entry.evaluations.some((evaluation) => evaluation.user_id === me(action));

/** What an interview step knows before asking: the application, and the interview when there is only one to choose. */
function interviewGiven(eligible: (entry: Interview, action: ActionContext) => boolean) {
  return (target: ActionTarget, action: ActionContext): FieldValues => {
    const applied = appliedOf(target);
    const values: FieldValues = { _application: { value: applied.application.id, display: target.code } };
    const choices = (applied.workspace?.interviews ?? []).filter((entry) => eligible(entry, action));
    const chosen = applied.interview
      ? choices.find((entry) => entry.id === applied.interview)
      : choices.length === 1
        ? choices[0]
        : undefined;
    if (chosen)
      values.interview = {
        value: chosen.id,
        display: `${interviewName(chosen)} ${when(chosen.starts_at, applied.zone)} (${words(chosen.status)})`,
        meta: { version: String(chosen.version), criteria: chosen.template.map((criterion) => criterion.id).join(",") },
      };
    return values;
  };
}
const interviewReady =
  (eligible: (entry: Interview, action: ActionContext) => boolean, none: string) =>
  async (action: ActionContext, target: ActionTarget) => {
    const applied = appliedOf(target);
    const choices = (applied.workspace?.interviews ?? []).filter((entry) => eligible(entry, action));
    if (applied.interview && !choices.some((entry) => entry.id === applied.interview)) {
      const named = applied.workspace?.interviews.find((entry) => entry.id === applied.interview);
      return `${named ? interviewName(named) : "That interview"} is ${words(named?.status ?? "unavailable")}, so ${none}`;
    }
    return choices.length ? undefined : `${target.code} · ${target.name} has no interview that ${none}`;
  };
async function interviewAction(action: ActionContext, input: unknown, key: string) {
  return hr(action).performInterviewAction(action.context, hrInterviewActionRequestSchema.parse(input), key, corr());
}
const appScope = (action: ActionContext, target: ActionTarget) => ({
  company_id: action.company,
  application_id: appliedOf(target).application.id,
});
const started = (entry: Interview) => Date.parse(entry.starts_at) <= Date.now();
const changeable = (entry: Interview) => entry.status === "scheduled" || entry.status === "no_show";

/** The criteria of every interview kind, each asked only for an interview of a kind that scores it. */
const criteria = [
  ...new Map(
    Object.values(hrInterviewTemplates)
      .flat()
      .map((criterion) => [criterion.id, criterion.label] as const),
  ),
];
const scoreFields: ActionField[] = criteria.map(([id, label]) => ({
  ...choiceField(`score_${id}`, label, `Score for ${label.toLowerCase()}, from 1 (poor) to 5 (excellent)?`, async () =>
    ["1", "2", "3", "4", "5"].map((value) => ({ label: value, value })),
  ),
  applies: (scope: FieldScope) => (scope.values.interview?.meta?.criteria ?? "").split(",").includes(id),
}));

const interviewSteps: ActionDefinition[] = [
  step(application, {
    id: "hr-application.schedule-interview",
    label: "Schedule an interview",
    done: "Scheduled an interview for",
    verbs: ["schedule an interview for"],
    from: ["shortlisted", "interview"],
    permissions: [...people, "hr.employee.update"],
    fields: [
      choiceField("kind", "Kind", "What kind of interview: screening, technical, panel, HR or final?", async () =>
        (["screening", "technical", "panel", "hr", "final"] as const).map((value) => ({
          label: value === "hr" ? "HR" : capital(value),
          value,
        })),
      ),
      ...interviewTiming,
      panelField,
    ],
    notice:
      "HR adds it as the next interview round with the scoring template for its kind; each panel member then submits their own evaluation after it is completed.",
    async execute(action, values, key, target) {
      const saved = await interviewAction(
        action,
        {
          ...appScope(action, target!),
          action: "schedule",
          kind: valueOf(values, "kind"),
          starts_at: valueOf(values, "starts_at"),
          duration_minutes: Number(valueOf(values, "duration_minutes")),
          mode: valueOf(values, "mode"),
          location: valueOf(values, "location"),
          panel_user_ids: (valueOf(values, "panel") ?? "").split(","),
        },
        key,
      );
      return { id: `${target!.id}::${saved.id}` };
    },
    expect: () => ({ entity: "scheduled" }),
  }),
  step(application, {
    id: "hr-application.reschedule-interview",
    label: "Reschedule an interview",
    done: "Rescheduled an interview for",
    verbs: ["reschedule the interview for"],
    from: ["shortlisted", "interview"],
    permissions: [...people, "hr.employee.update"],
    fields: [
      interviewField("Which interview is moved?", changeable),
      ...interviewTiming,
      reasonField("Why is it moved? Skip if you'd rather not say."),
    ],
    manual: true,
    manualHint: (code) =>
      `To change an interview, ask "reschedule the interview for ${code}", "complete the interview for ${code}", "cancel the interview for ${code}" or "mark the interview for ${code} as a no-show".`,
    hintCovers: ["hr-application.cancel-interview", "hr-application.no-show"],
    given: interviewGiven(changeable),
    ready: interviewReady(changeable, "can be rescheduled (only a scheduled or no-show one can)."),
    notice: "The panel stays as it is.",
    async execute(action, values, key, target) {
      await interviewAction(
        action,
        {
          ...appScope(action, target!),
          action: "reschedule",
          interview_id: valueOf(values, "interview"),
          expected_version: Number(values.interview?.meta?.version ?? 1),
          starts_at: valueOf(values, "starts_at"),
          duration_minutes: Number(valueOf(values, "duration_minutes")),
          mode: valueOf(values, "mode"),
          location: valueOf(values, "location"),
          reason: valueOf(values, "reason") ?? "",
        },
        key,
      );
      return { id: `${target!.id}::${valueOf(values, "interview")}` };
    },
    expect: () => ({ entity: "scheduled" }),
  }),
  ...(
    [
      [
        "complete-interview",
        "complete",
        "Record an interview as completed",
        "Completed an interview for",
        ["complete the interview for", "complete interview"],
        "completed",
        (entry: Interview) => entry.status === "scheduled" && started(entry),
        "can be recorded as completed (a scheduled one, once it has started).",
        "Each panel member then submits their own evaluation.",
      ],
      [
        "cancel-interview",
        "cancel",
        "Cancel an interview",
        "Cancelled an interview for",
        ["cancel the interview for", "cancel interview"],
        "cancelled",
        changeable,
        "can be cancelled (only a scheduled or no-show one can).",
        "A cancelled interview no longer counts towards the evidence.",
      ],
      [
        "no-show",
        "no_show",
        "Record a no-show",
        "Recorded a no-show for",
        ["mark the interview for", "record a no-show for"],
        "no_show",
        (entry: Interview) => entry.status === "scheduled" && started(entry),
        "can be marked as a no-show (a scheduled one, once it has started).",
        "A no-show interview can be rescheduled or cancelled.",
      ],
    ] as const
  ).map(([id, verb, label, done, verbs, status, eligible, none, notice]) =>
    step(application, {
      id: `hr-application.${id}`,
      label,
      done,
      verbs,
      from: id === "complete-interview" ? ["interview"] : ["shortlisted", "interview"],
      permissions: [...people, "hr.employee.update"],
      fields: [
        interviewField(`Which interview?`, eligible),
        reasonField("Any note for the interview history? Skip if none."),
      ],
      ...(id === "complete-interview" ? {} : { manual: true, manualHint: () => "" }),
      given: interviewGiven(eligible),
      ready: interviewReady(eligible, none),
      notice,
      async execute(action, values, key, target) {
        await interviewAction(
          action,
          {
            ...appScope(action, target!),
            action: verb,
            interview_id: valueOf(values, "interview"),
            expected_version: Number(values.interview?.meta?.version ?? 1),
            reason: valueOf(values, "reason") ?? "",
          },
          key,
        );
        return { id: `${target!.id}::${valueOf(values, "interview")}` };
      },
      expect: () => ({ entity: status }),
    }),
  ),
  step(application, {
    id: "hr-application.evaluate",
    label: "Submit my evaluation",
    done: "Submitted your evaluation for",
    verbs: ["evaluate", "submit my evaluation for", "score"],
    from: ["interview", "evaluation"],
    permissions: [...people, "hr.employee.update"],
    fields: [
      interviewField("Which interview are you evaluating?", evaluable),
      ...scoreFields,
      choiceField(
        "recommendation",
        "Recommendation",
        "Your recommendation: strong hire, hire, hold or no hire?",
        async () => [
          { label: "Strong hire", value: "strong_hire" },
          { label: "Hire", value: "hire" },
          { label: "Hold", value: "hold" },
          { label: "No hire", value: "no_hire" },
        ],
      ),
      textField("strengths", "Strengths", "What were their strengths?", z.string().trim().min(1).max(2000), {
        required: true,
        hint: "Describe the strengths in up to 2000 characters.",
      }),
      textField(
        "concerns",
        "Concerns",
        'Any concerns? (Say "none" if there were none.)',
        z.string().trim().min(1).max(2000),
        {
          required: true,
          hint: "Describe the concerns in up to 2000 characters.",
        },
      ),
    ],
    manual: true,
    manualHint: (code) =>
      `Panel members submit their own evaluation of a completed interview: ask "evaluate application ${code}".`,
    given: interviewGiven(evaluable),
    ready: async (action, target) => {
      const applied = appliedOf(target);
      const mine = (applied.workspace?.interviews ?? []).filter(
        (entry) => entry.status === "completed" && entry.panel.some((member) => member.user_id === me(action)),
      );
      if (!mine.length)
        return `Only an assigned panel member evaluates a completed interview, in their own name, and you aren't on the panel of a completed interview for ${target.code} · ${target.name}.`;
      return mine.every((entry) => entry.evaluations.some((evaluation) => evaluation.user_id === me(action)))
        ? `You have already submitted your evaluation for every completed interview of ${target.code}; HR keeps evaluations as submitted.`
        : undefined;
    },
    notice: "HR keeps an evaluation as submitted: it can't be changed afterwards.",
    async execute(action, values, key, target) {
      const chosen = (values.interview?.meta?.criteria ?? "").split(",").filter(Boolean);
      const interview = valueOf(values, "interview")!;
      await interviewAction(
        action,
        {
          ...appScope(action, target!),
          action: "evaluate",
          interview_id: interview,
          scores: Object.fromEntries(chosen.map((id) => [id, Number(valueOf(values, `score_${id}`))])),
          recommendation: valueOf(values, "recommendation"),
          strengths: valueOf(values, "strengths"),
          concerns: valueOf(values, "concerns"),
        },
        key,
      );
      return { id: `${target!.id}::evaluated:${interview}` };
    },
    expect: () => ({ entity: "evaluated" }),
  }),
  step(application, {
    id: "hr-application.add-assessment",
    label: "Add an assessment",
    done: "Added an assessment for",
    verbs: ["add an assessment for"],
    from: ["shortlisted", "interview", "evaluation"],
    permissions: [...people, "hr.employee.update"],
    fields: [
      textField(
        "title",
        "Assessment",
        'What is the assessment, such as "Excel test"?',
        z.string().trim().min(1).max(160),
        {
          required: true,
          hint: "Name the assessment in up to 160 characters.",
        },
      ),
      choiceField("mandatory", "Mandatory", "Must they pass it before they can be selected?", async () => [
        { label: "Yes", value: "yes" },
        { label: "No", value: "no" },
      ]),
      reasonField("Any note? Skip if none."),
    ],
    manual: true,
    manualHint: (code) =>
      `For assessments, ask "add an assessment for ${code}" or "record the assessment result for ${code}".`,
    hintCovers: ["hr-application.decide-assessment"],
    notice: "A mandatory assessment must be passed before the candidate can be selected.",
    async execute(action, values, key, target) {
      const saved = await interviewAction(
        action,
        {
          ...appScope(action, target!),
          action: "assessment_add",
          title: valueOf(values, "title"),
          mandatory: valueOf(values, "mandatory") === "yes",
          reason: valueOf(values, "reason") ?? "",
        },
        key,
      );
      return { id: `${target!.id}::${saved.id}` };
    },
    expect: () => ({ entity: "pending" }),
  }),
  step(application, {
    id: "hr-application.decide-assessment",
    label: "Record an assessment result",
    done: "Recorded an assessment result for",
    verbs: ["record the assessment result for"],
    from: ["shortlisted", "interview", "evaluation"],
    permissions: [...people, "hr.employee.update"],
    fields: [
      recordField(
        "assessment",
        "Assessment",
        "Which assessment?",
        async (action, search, scope) => {
          const id = scope.values._application?.value;
          if (!id) return [];
          return (await workspaceOf(action, id)).assessments
            .filter((entry) => entry.status === "pending")
            .filter((entry) => !search || entry.title.toLowerCase().includes(search.toLowerCase()))
            .map((entry) => ({
              value: entry.id,
              code: entry.title,
              name: entry.title,
              label: `${entry.title}${entry.mandatory ? " (mandatory)" : ""}`,
            }));
        },
        { noun: "pending assessment" },
      ),
      choiceField("outcome", "Result", "Passed or failed?", async () => [
        { label: "Passed", value: "passed" },
        { label: "Failed", value: "failed" },
      ]),
      reasonField("Any note with the result? Skip if none."),
    ],
    manual: true,
    manualHint: () => "",
    given: (target) => {
      const values: FieldValues = { _application: { value: appliedOf(target).application.id, display: target.code } };
      // The only pending assessment is chosen without asking.
      const pending = (appliedOf(target).workspace?.assessments ?? []).filter((entry) => entry.status === "pending");
      if (pending.length === 1)
        values.assessment = {
          value: pending[0]!.id,
          display: `${pending[0]!.title}${pending[0]!.mandatory ? " (mandatory)" : ""}`,
        };
      return values;
    },
    ready: async (_action, target) =>
      (appliedOf(target).workspace?.assessments ?? []).some((entry) => entry.status === "pending")
        ? undefined
        : `${target.code} · ${target.name} has no assessment waiting for a result. To add one, ask "add an assessment for ${target.code}".`,
    notice: "HR keeps an assessment result as recorded: it can't be changed afterwards.",
    async execute(action, values, key, target) {
      const assessment = valueOf(values, "assessment")!;
      const outcome = valueOf(values, "outcome")!;
      await interviewAction(
        action,
        {
          ...appScope(action, target!),
          action: "assessment_decide",
          assessment_id: assessment,
          outcome,
          reason: valueOf(values, "reason") ?? "",
        },
        key,
      );
      return { id: `${target!.id}::${assessment}` };
    },
    expect: (values) => ({ entity: valueOf(values, "outcome") ?? "" }),
  }),
  step(application, {
    id: "hr-application.select",
    label: "Select the candidate",
    done: "Selected",
    verbs: ["select"],
    from: ["evaluation"],
    permissions: [...people, "hr.employee.approve"],
    fields: [reasonField("Any note with the selection? Skip if none.")],
    ready: async (_action, target) => {
      const readiness = appliedOf(target).workspace?.readiness;
      return readiness && !readiness.ready
        ? `${target.code} · ${target.name} can't be selected yet: ${readiness.blockers.join(" ")}`
        : undefined;
    },
    notice: `Selection rests on the interview evidence (at least two evaluators and a weighted average of at least 65%). Once selected, an offer can be prepared.`,
    async execute(action, values, key, target) {
      await interviewAction(
        action,
        { ...appScope(action, target!), action: "select", reason: valueOf(values, "reason") ?? "" },
        key,
      );
      return { id: target!.id };
    },
    expect: () => ({ state: "selected" }),
  }),
];

const applicationActions: ActionDefinition[] = [
  {
    id: "hr-application.create",
    mode: "create",
    record: "hr-application",
    noun: "application",
    label: "New application",
    permissions: [...people, "hr.employee.create"],
    private: true,
    fields: applicationFields,
    form: { schema: createHrApplicationRequestSchema, set: { company_id: "The company in use." } },
    available: (sources) => Boolean(sources.people),
    async prepare(action) {
      const [candidates, open] = await Promise.all([
        tolerant(() => candidatesOf(action, "", "active")),
        tolerant(() => openingsOf(action, "", "open")),
      ]);
      if (open && !open.length)
        return help(
          'There is no open job opening to apply to. Open one first: ask "create a job opening" (it needs an approved manpower requisition).',
        );
      if (candidates && !candidates.length)
        return help('There is no active candidate yet. Add one first: ask "add a candidate".');
      return undefined;
    },
    async execute(action, values, key) {
      const saved = await hr(action).createApplication(
        action.context,
        createHrApplicationRequestSchema.parse({
          company_id: action.company,
          candidate_id: valueOf(values, "candidate"),
          opening_id: valueOf(values, "opening"),
        }),
        key,
        corr(),
      );
      return { id: refOf(saved.id, saved.reference) };
    },
    readBack: applicationReadBack,
    expect: () => ({ state: "application" }),
    notice:
      "It starts at the Application stage with the next APL code. HR refuses a second application from the same candidate to the same opening.",
  },
  stageStep("screen", "screening", {
    label: "Move to screening",
    done: "Moved to screening",
    verbs: ["screen"],
    from: ["application"],
    notice: "It moves to Screening.",
  }),
  stageStep("shortlist", "shortlisted", {
    label: "Shortlist",
    done: "Shortlisted",
    verbs: ["shortlist"],
    from: ["screening"],
    notice: "It moves to Shortlisted; interviews can then be scheduled.",
  }),
  stageStep("to-interview", "interview", {
    label: "Move to interview",
    done: "Moved to interview",
    verbs: ["move to interview"],
    from: ["shortlisted"],
    notice: "It moves to Interview, where interviews are recorded as completed.",
    ready: async (_action, target) =>
      live(appliedOf(target).workspace).length
        ? undefined
        : `${target.code} · ${target.name} has no interview scheduled, and HR moves an application to Interview only once one is. Ask "schedule an interview for ${target.code}".`,
  }),
  stageStep("to-evaluation", "evaluation", {
    label: "Move to evaluation",
    done: "Moved to evaluation",
    verbs: ["move to evaluation"],
    from: ["interview"],
    notice: "It moves to Evaluation; the candidate can be selected once the evidence is complete.",
    ready: async (_action, target) => {
      const interviews = live(appliedOf(target).workspace);
      const open = interviews.filter((entry) => entry.status !== "completed");
      return !interviews.length || open.length
        ? `HR moves ${target.code} to Evaluation only once every interview that isn't cancelled is completed${
            open.length
              ? `; still open: ${open.map((entry) => `${interviewName(entry)} (${words(entry.status)})`).join(", ")}`
              : ""
          }.`
        : undefined;
    },
  }),
  stageStep("reject", "rejected", {
    label: "Reject",
    done: "Rejected",
    verbs: ["reject", "decline"],
    from: openStages,
    notice:
      "A rejected application is closed: it can't move forward again. HR refuses while a selected application has an open offer.",
    manual: true,
    required: true,
    manualHint: (code) => `To close it, ask "reject application ${code} because …" or "withdraw application ${code}".`,
  }),
  stageStep("withdraw", "withdrawn", {
    label: "Withdraw",
    done: "Withdrew",
    verbs: ["withdraw"],
    from: openStages,
    notice:
      "A withdrawn application is closed: it can't move forward again. HR refuses while a selected application has an open offer.",
    manual: true,
    manualHint: () => "",
  }),
  ...interviewSteps,
];

// ——— Offers ———

const offerStates: Record<string, string> = {
  draft: "is a draft offer; submit it for approval next",
  submitted: "is waiting for approval",
  approved: "is approved; the employee can be created from it",
  rejected: "was rejected at approval",
  withdrawn: "was withdrawn",
  accepted: "was accepted",
  declined: "was declined",
  expired: "has expired",
  generated: "has its letter generated",
  sent: "was sent to the candidate",
};
const offerRead = ["hr.employee.read", "hr.payroll.salary.read"] as const;
const getOffer = (action: ActionContext, id: string) => hr(action).getOffer(action.context, action.company, id);
const mayDecideOffer = (action: ActionContext, offer: Offer) =>
  overrides(action) || (offer.created_by !== me(action) && offer.submitted_by !== me(action));
function offerTarget(offer: Offer): ActionTarget {
  const shown = (value: string | null | undefined, display?: string | null): FieldValue | null =>
    value ? { value, display: display ?? value } : null;
  return {
    id: offer.id,
    code: offer.reference,
    name: `${offer.candidate_name} for ${offer.opening_title}`,
    version: offer.version,
    state: offer.state,
    record: offer,
    values: {
      proposed_gross: { value: offer.proposed_gross, display: `${offer.currency_code} ${money(offer.proposed_gross)}` },
      joining_on: { value: offer.joining_on, display: readableDate(offer.joining_on) },
      valid_until: { value: offer.valid_until, display: readableDate(offer.valid_until) },
      probation_months: shown(String(offer.probation_months)),
      notice_days: shown(String(offer.notice_days)),
      cost_centre: shown(offer.cost_center_id, offer.cost_center),
      work_location: shown(offer.work_location_id, offer.work_location),
      manager: shown(offer.reporting_manager_id, offer.reporting_manager),
      note: shown(offer.note),
      range_exception_reason: shown(offer.range_exception_reason),
    },
    facts: [
      { field: "Candidate", value: offer.candidate_name },
      {
        field: "Role",
        value: `${offer.context.designation} · ${offer.context.job_grade} · ${offer.context.department}`,
      },
      { field: "Monthly gross", value: `${offer.currency_code} ${money(offer.proposed_gross)}` },
      { field: "Salary range", value: salaryRange(offer.context) + (offer.outside_range ? " (outside it)" : "") },
      { field: "Joining", value: readableDate(offer.joining_on) },
      { field: "Valid until", value: readableDate(offer.valid_until) },
    ],
  };
}
async function offerReadBack(action: ActionContext, id: string): Promise<ReadBack | undefined> {
  const offer = await tolerant(() => getOffer(action, id));
  if (!offer) return undefined;
  const mayDecide = mayDecideOffer(action, offer);
  return {
    name: `${offer.candidate_name} for ${offer.opening_title}`,
    evidence: {
      source: "hr-offer",
      record_id: offer.id,
      label: offer.reference,
      detail:
        `${offer.candidate_name} · ${offer.opening_title} · ${offer.currency_code} ${money(offer.proposed_gross)} a month · joining ${readableDate(offer.joining_on)} · ${words(offer.state)}`.slice(
          0,
          300,
        ),
    },
    facts: {
      state: offer.state,
      may_decide: String(mayDecide),
      gross: offer.proposed_gross,
      joining_on: offer.joining_on,
      valid_until: offer.valid_until,
    },
    ...(offer.state === "submitted" && !mayDecide
      ? { note: "It is waiting for an independent HR approver: someone other than you, who prepared or submitted it." }
      : {}),
  };
}
const offer = {
  record: "hr-offer",
  noun: "offer",
  example: "OFR-001",
  load: async (action: ActionContext, identifier: string) => {
    const wanted = identifier.trim().replace(/^(?:for|of|to)\s+/i, "");
    const found = (
      await hr(action).listOffers(
        action.context,
        hrOfferQuerySchema.parse({
          company_id: action.company,
          search: (/^OFR-/i.test(wanted) ? wanted : (wanted.split(/\s+/)[0] ?? "")).slice(0, 160),
          limit: 100,
        }),
      )
    ).items;
    let item = pick(
      found,
      wanted,
      (entry) => entry.reference,
      (entry) => [entry.candidate_name],
    );
    if (!item) {
      const theirs = found.filter((entry) => same(entry.candidate_name, wanted));
      const active = theirs.filter((entry) => ["draft", "submitted", "approved"].includes(entry.state));
      item = active.length === 1 ? active[0] : undefined;
    }
    return item ? offerTarget(await getOffer(action, item.id)) : undefined;
  },
  missing: (identifier: string) =>
    `I couldn't find exactly one offer "${identifier.trim()}". Name it by its code, such as OFR-001, or the candidate's exact full name.`,
  readBack: offerReadBack,
  stateLabel: (state: string) => offerStates[state],
};
const offerOf = (target: ActionTarget) => target.record as Offer;

/** Selected applications with no open offer, each with the requisition's terms the offer starts from. */
async function offerApplications(action: ActionContext, search: string): Promise<RecordChoice[]> {
  const items = await applicationsOf(action, search.split(/\s+/)[0] ?? "", "selected", true);
  const lower = search.toLowerCase();
  const choices: RecordChoice[] = [];
  for (const item of items.filter(
    (entry) =>
      !lower || `${entry.reference} ${entry.candidate_name} ${entry.opening_title}`.toLowerCase().includes(lower),
  )) {
    const context = await tolerant(() =>
      hr(action).getOfferContext(action.context, { company_id: action.company, application_id: item.id }),
    );
    choices.push({
      value: item.id,
      code: item.reference,
      name: item.candidate_name,
      label: `${item.reference} · ${applicationLabel(item)}`,
      meta: context
        ? {
            minimum: context.salary_minimum,
            maximum: context.salary_maximum,
            currency: context.currency_code,
            cost_centre: context.cost_center_id ?? "",
          }
        : {},
    });
  }
  return choices;
}
const outside = (gross: string | undefined, meta: Record<string, string> | undefined) =>
  Boolean(
    gross &&
    meta?.minimum &&
    meta.maximum &&
    (Number(gross) < Number(meta.minimum) || Number(gross) > Number(meta.maximum)),
  );
const futureDate = (key: string, label: string, prompt: string): ActionField => ({
  ...dateField(key, label, prompt),
  async choices() {
    return [];
  },
  async parse(text, action) {
    const today = await companyToday(action);
    const day = parseDate(text, today);
    if (!day) return { error: "Enter a date such as 1 Jan 2027 or 01/01/2027 (day first)." };
    if (day < today) return { error: "HR needs today or a later date." };
    return { value: day, display: readableDate(day) };
  },
});
const offerShape = createHrOfferRequestSchema.shape;
const offerTerms: readonly ActionField[] = [
  amountField("proposed_gross", "Monthly gross", "What monthly gross salary is offered?", offerShape.proposed_gross, {
    suggest: async (_action, scope) => {
      const meta = scope.values.application?.meta;
      return meta?.minimum && meta.maximum
        ? [
            { label: `${money(meta.minimum)} (range minimum)`, value: meta.minimum },
            { label: `${money(meta.maximum)} (range maximum)`, value: meta.maximum },
          ]
        : [];
    },
  }),
  futureDate("joining_on", "Joining", "When do they join?"),
  futureDate("valid_until", "Valid until", "Until when is the offer valid? (On or before the joining date.)"),
  {
    ...wholeField("probation_months", "Probation (months)", "How many months of probation? (0 for none.)", 0, 24),
    async choices() {
      return ["0", "3", "6"].map((value) => ({ label: value, value }));
    },
  },
  {
    ...wholeField("notice_days", "Notice (days)", "How many days of notice?", 0, 365),
    async choices() {
      return ["30", "60", "90"].map((value) => ({ label: value, value }));
    },
  },
  recordField(
    "cost_centre",
    "Cost centre",
    "Which cost centre pays them?",
    async (action, search, scope) => {
      const usual = scope.values.application?.meta?.cost_centre;
      const found = await masterChoices(action, "cost_center", search);
      return [
        ...found
          .filter((choice) => choice.value === usual)
          .map((choice) => ({ ...choice, label: `${choice.label} (requisition's)` })),
        ...found.filter((choice) => choice.value !== usual),
      ];
    },
    { noun: "cost centre", sends: "cost_center_id" },
  ),
  recordField(
    "work_location",
    "Work location",
    "Where will they work?",
    (action, search) => masterChoices(action, "work_location", search),
    {
      noun: "work location",
      sends: "work_location_id",
    },
  ),
  recordField(
    "manager",
    "Reporting manager",
    "Who will they report to? Skip if not decided.",
    async (action, search) =>
      (await findPeople(action, search))
        .filter((person) => hiredStages.includes(person.status))
        .map((person) => ({
          value: person.id,
          code: person.number,
          name: person.name,
          label: `${person.number} · ${person.name}`,
        })),
    { noun: "employee", required: false, sends: "reporting_manager_id", skipped: "To be assigned" },
  ),
  textField("note", "Additional terms", "Any additional terms? Skip if none.", offerShape.note.unwrap(), {
    hint: "Keep the terms within 2000 characters.",
  }),
  {
    ...textField(
      "range_exception_reason",
      "Range exception",
      "That is outside the requisition's salary range. Why? (Skip to use HR's standard text.)",
      offerShape.range_exception_reason.unwrap(),
      { hint: "Give the reason in up to 1000 characters." },
    ),
    applies: (scope: FieldScope) =>
      !scope.values.application || outside(valueOf(scope.values, "proposed_gross"), scope.values.application?.meta),
    skipped: "HR's standard text",
  },
];
const datesProblem = (values: FieldValues, current?: Offer) => {
  const joining = valueOf(values, "joining_on") ?? current?.joining_on;
  const until = valueOf(values, "valid_until") ?? current?.valid_until;
  return joining && until && until > joining
    ? "The offer must be valid until on or before the joining date."
    : undefined;
};
function offerInput(action: ActionContext, values: FieldValues, current?: Offer) {
  const answer = (key: string, fallback?: string | null) =>
    key in values ? (valueOf(values, key) ?? null) : (fallback ?? null);
  return {
    company_id: action.company,
    proposed_gross: answer("proposed_gross", current?.proposed_gross),
    joining_on: answer("joining_on", current?.joining_on),
    valid_until: answer("valid_until", current?.valid_until),
    probation_months: Number(answer("probation_months", current ? String(current.probation_months) : null)),
    notice_days: Number(answer("notice_days", current ? String(current.notice_days) : null)),
    cost_center_id: answer("cost_centre", current?.cost_center_id),
    work_location_id: answer("work_location", current?.work_location_id),
    reporting_manager_id: answer("manager", current?.reporting_manager_id),
    note: answer("note", current?.note) ?? "",
    range_exception_reason: answer("range_exception_reason", current?.range_exception_reason) ?? "",
  };
}
async function offerAction(
  action: ActionContext,
  target: ActionTarget,
  key: string,
  input: Partial<z.input<typeof hrOfferActionRequestSchema>> & {
    action: z.input<typeof hrOfferActionRequestSchema>["action"];
  },
) {
  return hr(action).performOfferAction(
    action.context,
    offerOf(target).id,
    hrOfferActionRequestSchema.parse({ company_id: action.company, expected_version: target.version, ...input }),
    key,
    corr(),
  );
}
const offerBlockers = (context: HrOfferContext) =>
  context.blockers.length ? `HR can't prepare this offer yet: ${context.blockers.join(" ")}` : undefined;

const offerActions: ActionDefinition[] = [
  {
    id: "hr-offer.create",
    mode: "create",
    record: "hr-offer",
    noun: "offer",
    label: "New offer",
    permissions: [...offerRead, "hr.employee.create"],
    private: true,
    fields: [
      recordField("application", "Application", "Which selected application is the offer for?", offerApplications, {
        noun: "selected application",
        sends: "application_id",
      }),
      ...offerTerms,
    ],
    form: {
      schema: createHrOfferRequestSchema,
      set: {
        company_id: "The company in use.",
        employment_setup_id: "Retired: payment terms come from the cost centre.",
      },
    },
    available: (sources) => Boolean(sources.people),
    async prepare(action) {
      return (await offerApplications(action, "")).length
        ? undefined
        : help(
            'There is no selected application without an offer. A candidate is selected from Evaluation once the interview evidence is complete: ask "select <application code>".',
          );
    },
    problem: (values) => datesProblem(values),
    async preview(action, values) {
      const id = valueOf(values, "application");
      if (!id) return {};
      const context = await tolerant(() =>
        hr(action).getOfferContext(action.context, { company_id: action.company, application_id: id }),
      );
      if (!context) return {};
      const gross = valueOf(values, "proposed_gross");
      return {
        rows: [
          { field: "Role", value: `${context.designation} · ${context.job_grade} · ${context.department}` },
          {
            field: "Salary range",
            value: `${salaryRange(context)}${outside(gross, { minimum: context.salary_minimum, maximum: context.salary_maximum }) ? " (the offer is outside it)" : ""}`,
          },
        ],
        ...(offerBlockers(context) ? { problem: offerBlockers(context)! } : {}),
      };
    },
    async execute(action, values, key) {
      const saved = await hr(action).createOffer(
        action.context,
        createHrOfferRequestSchema.parse({
          ...offerInput(action, values),
          application_id: valueOf(values, "application"),
        }),
        key,
        corr(),
      );
      return { id: saved.id };
    },
    readBack: offerReadBack,
    expect: (values) => ({
      state: "draft",
      gross: valueOf(values, "proposed_gross") ?? "",
      joining_on: valueOf(values, "joining_on") ?? "",
    }),
    notice:
      "It is saved as a draft offer with the next OFR code: submit it, then someone other than you approves or rejects it.",
    nextStep: 'Submit it when ready: ask "submit offer <code>".',
  },
  {
    ...offer,
    id: "hr-offer.update",
    mode: "update",
    label: "Change offer",
    permissions: [...offerRead, "hr.employee.update"],
    private: true,
    fields: offerTerms,
    available: (sources) => Boolean(sources.people),
    ready: async (_action, target) =>
      target.state === "draft"
        ? undefined
        : `Only a draft offer's terms can be changed, and ${target.code} ${offerStates[target.state ?? ""] ?? `is ${target.state}`}. HR keeps submitted terms as they are: withdraw it and prepare a new offer instead.`,
    problem: (values, target) => datesProblem(values, target ? offerOf(target) : undefined),
    async execute(action, values, key, target) {
      await hr(action).updateOffer(
        action.context,
        offerOf(target!).id,
        updateHrOfferRequestSchema.parse({
          ...offerInput(action, values, offerOf(target!)),
          expected_version: target!.version,
        }),
        key,
        corr(),
      );
      return { id: target!.id };
    },
    expect: (values, target) => ({
      state: "draft",
      gross: valueOf(values, "proposed_gross") ?? offerOf(target!).proposed_gross,
    }),
    notice: "It stays a draft and keeps its code.",
  },
  step(offer, {
    id: "hr-offer.submit",
    label: "Submit for approval",
    done: "Submitted",
    verbs: ["submit"],
    from: ["draft"],
    permissions: [...offerRead, "hr.employee.submit"],
    fields: [],
    notice: `Once submitted its terms can't be changed, and someone other than you approves or rejects it. ${independent}`,
    async execute(action, _values, key, target) {
      await offerAction(action, target!, key, { action: "submit", reason: "" });
      return { id: target!.id };
    },
    expect: () => ({ state: "submitted" }),
  }),
  step(offer, {
    id: "hr-offer.approve",
    label: "Approve",
    done: "Approved",
    verbs: ["approve"],
    from: ["submitted"],
    permissions: [...offerRead, "hr.employee.approve"],
    fields: [
      {
        ...choiceField(
          "exception",
          "Range exception",
          "The offer is outside the requisition's salary range. Approve the range exception as well?",
          async () => [
            { label: "Yes", value: "yes" },
            { label: "No", value: "no" },
          ],
        ),
        applies: (scope: FieldScope) => scope.values._outside?.value === "true",
      },
      decisionReason("Any note with the approval? Skip if none.", false),
    ],
    given: (target) => ({ _outside: { value: String(offerOf(target).outside_range), display: "" } }),
    offer: (facts) => facts.may_decide === "true",
    refused: () => independent,
    ready: async (action, target) =>
      ownDecision(target.code, mayDecideOffer(action, offerOf(target))) ??
      (offerOf(target).outside_range && !can(action, "hr.payroll.salary.approve")
        ? `${target.code} is outside its requisition's salary range (${salaryRange(offerOf(target).context)}), and approving it needs salary-approval permission (hr.payroll.salary.approve), which you don't have. Someone who has it can approve it, or it can be rejected.`
        : undefined),
    problem: (values) =>
      values._outside?.value === "true" && valueOf(values, "exception") !== "yes"
        ? "HR approves an offer outside its salary range only with the range exception approved too: answer yes, or reject the offer instead."
        : undefined,
    notice: "Once approved, the employee can be created from it, which starts their hire.",
    async execute(action, values, key, target) {
      await offerAction(action, target!, key, {
        action: "approve",
        reason: valueOf(values, "reason") ?? "",
        approve_range_exception: valueOf(values, "exception") === "yes",
      });
      return { id: target!.id };
    },
    expect: () => ({ state: "approved" }),
  }),
  step(offer, {
    id: "hr-offer.reject",
    label: "Reject",
    done: "Rejected",
    verbs: ["reject", "decline"],
    from: ["submitted"],
    permissions: [...offerRead, "hr.employee.approve"],
    fields: [decisionReason("Why is it rejected?", true)],
    offer: (facts) => facts.may_decide === "true",
    refused: () => independent,
    ready: async (action, target) => ownDecision(target.code, mayDecideOffer(action, offerOf(target))),
    notice: "A rejected offer is closed; a new offer can be prepared for the application.",
    async execute(action, values, key, target) {
      await offerAction(action, target!, key, { action: "reject_approval", reason: valueOf(values, "reason") ?? "" });
      return { id: target!.id };
    },
    expect: () => ({ state: "rejected" }),
  }),
  step(offer, {
    id: "hr-offer.withdraw",
    label: "Withdraw",
    done: "Withdrew",
    verbs: ["withdraw", "cancel", "remove", "delete"],
    from: ["draft", "submitted", "approved"],
    permissions: [...offerRead, "hr.employee.update"],
    fields: [reasonField("Why is it withdrawn? Skip if you'd rather not say.")],
    manual: true,
    manualHint: (code) => `To withdraw it, ask "withdraw offer ${code}".`,
    notice:
      "A withdrawn offer is closed (HR refuses once an employee was created from it); a new offer can be prepared.",
    async execute(action, values, key, target) {
      await offerAction(action, target!, key, { action: "withdraw", reason: valueOf(values, "reason") ?? "" });
      return { id: target!.id };
    },
    expect: () => ({ state: "withdrawn" }),
  }),
  step(offer, {
    id: "hr-offer.create-employee",
    label: "Create the employee",
    done: "Created the employee draft",
    verbs: ["create the employee from"],
    from: ["approved", "accepted"],
    permissions: [...offerRead, "hr.employee.create"],
    follows: "employee",
    fields: [
      textField(
        "work_email",
        "Work email",
        "What will their work email be? Skip to add it later.",
        createHrOfferEmployeeRequestSchema.shape.work_email.unwrap(),
        { hint: "Enter a valid email address, such as sara.khan@company.example." },
      ),
      reasonField("Any note for the hand-off? Skip if none."),
    ],
    ready: async (action, target) => {
      const workspace = await tolerant(() =>
        hr(action).getOfferEmployeeWorkspace(action.context, action.company, offerOf(target).id),
      );
      if (workspace?.handoff)
        return `An employee was already created from ${target.code}: ${workspace.handoff.employee_number}. Ask "continue ${workspace.handoff.employee_number}" to carry on with their hire.`;
      return workspace?.blockers.length
        ? `HR can't create the employee from ${target.code} yet: ${workspace.blockers.join(" ")}`
        : undefined;
    },
    notice:
      "HR makes an employee draft from the candidate (name, email, phone and joining date), with the next EMP number; their hire then goes on as usual: submit the profile, place them and request the hire.",
    async execute(action, values, key, target) {
      const saved = await hr(action).createOfferEmployee(
        action.context,
        offerOf(target!).id,
        createHrOfferEmployeeRequestSchema.parse({
          company_id: action.company,
          expected_version: target!.version,
          employee_number: "AUTO",
          ...(valueOf(values, "work_email") ? { work_email: valueOf(values, "work_email") } : {}),
          reason: valueOf(values, "reason") ?? "",
        }),
        key,
        corr(),
      );
      return { id: saved.id };
    },
    readBack: (action, id) => employeeReadBack(action, id),
  }),
];

export const recruitmentActions: readonly ActionDefinition[] = [
  ...requisitionActions,
  ...openingActions,
  ...candidateActions,
  ...applicationActions,
  ...offerActions,
];

// ——— What people ask ———

const lead = String.raw`^(?:please |can you |could you |i want to |i need to |i'd like to |let'?s )?`;
const end = String.raw`[.!?]?$`;
/** Each kind: the words for it, its code prefix and the definitions' record kind. */
const kinds = [
  {
    record: "hr-requisition",
    prefix: "MRQ",
    words: String.raw`(?:manpower|staff(?:ing)?|hiring|headcount|job|recruitment) requisitions?|requisitions? for (?:staff|hiring|a new hire)|manpower requests?`,
  },
  { record: "hr-opening", prefix: "JOP", words: String.raw`job openings?|vacanc(?:y|ies)|job posts?` },
  { record: "hr-candidate", prefix: "CAN", words: String.raw`candidates?|applicants?` },
  { record: "hr-application", prefix: "APL", words: String.raw`(?:job |recruitment )?applications?` },
  { record: "hr-offer", prefix: "OFR", words: String.raw`(?:job |employment )?offers?(?: letters?)?` },
] as const;
const definitionOf = (id: string) => recruitmentActions.find((entry) => entry.id === id);
const started_ = (id: string, request: ActionRequest) => {
  const definition = definitionOf(id);
  return definition ? { definition, request } : undefined;
};
const code = String.raw`(?:MRQ|JOP|CAN|APL|OFR|INT)-\d{3,10}`;

const creates: readonly [RegExp, string, (match: RegExpExecArray) => Record<string, string>][] = [
  [
    new RegExp(
      String.raw`${lead}(?:create|add|raise|make|start|prepare|draft|new|open) (?:a |an |the )?(?:new )?(?:${kinds[0].words})(?: for (?:a |an |the )?(.+?))?${end}`,
      "i",
    ),
    "hr-requisition.create",
    (match) =>
      match[1] && !/^(?:new )?(?:hire|staff|role|position)s?$/i.test(match[1]) ? { job_title: match[1] } : {},
  ],
  [
    new RegExp(
      String.raw`${lead}(?:create|add|raise|make|post|publish|open) (?:a |an |the )?(?:new )?(?:job openings?|vacanc(?:y|ies)|job posts?)(?: (?:from|for) (?:requisition )?(${code}|.+?))?${end}`,
      "i",
    ),
    "hr-opening.create",
    (match) => (match[1] ? { requisition: match[1] } : {}),
  ],
  [
    new RegExp(
      String.raw`${lead}(?:create|add|register|enter|record|new) (?:a |an |the )?(?:new )?(?:candidate|applicant)(?:(?: (?:called|named))? (?!(?:to|for|in|on) )(.+?))?${end}`,
      "i",
    ),
    "hr-candidate.create",
    (match) => {
      const [first, ...rest] = (match[1] ?? "").trim().split(/\s+/);
      return first && rest.length
        ? { first_name: first, last_name: rest.join(" ") }
        : first
          ? { first_name: first }
          : {};
    },
  ],
  [
    new RegExp(
      String.raw`${lead}(?:create|add|register|record|new|log|enter) (?:a |an |the )?(?:new )?(?:job |recruitment )?application(?: (?:for|from) (?:candidate )?(.+?))?(?: (?:to|for|against) (?:job opening |opening |the )?(${code}|.+?))?${end}`,
      "i",
    ),
    "hr-application.create",
    (match) => ({ ...(match[1] ? { candidate: match[1] } : {}), ...(match[2] ? { opening: match[2] } : {}) }),
  ],
  [
    new RegExp(
      String.raw`${lead}(?:apply|put forward) (?:candidate )?(.+?) (?:to|for) (?:job opening |opening |the )?(${code}|.+?)(?: opening)?${end}`,
      "i",
    ),
    "hr-application.create",
    (match) => ({ candidate: match[1]!, opening: match[2]! }),
  ],
  [
    new RegExp(
      String.raw`${lead}(?:create|make|prepare|draft|raise|new|extend) (?:a |an |the )?(?:new )?(?:job |employment )?offer(?: letter)?(?: (?:for|to) (?:application )?(.+?))?${end}`,
      "i",
    ),
    "hr-offer.create",
    (match) => (match[1] ? { application: match[1] } : {}),
  ],
];

/** Steps by their words: the verb, then the record by its code or (after the kind's words) its name. */
const stepPhrases: readonly [string, string][] = [
  [
    "hr-application.schedule-interview",
    String.raw`(?:schedule|book|arrange|set up) (?:an |a |the )?(?:new )?interview (?:for|with)`,
  ],
  [
    "hr-application.reschedule-interview",
    String.raw`(?:reschedule|move|postpone) (?:the |an )?interview (?:for|with|of)`,
  ],
  [
    "hr-application.complete-interview",
    String.raw`(?:complete|mark (?:as )?complete(?:d)?|record (?:the )?completion of) (?:the |an )?interview (?:for|with|of)`,
  ],
  ["hr-application.cancel-interview", String.raw`cancel (?:the |an )?interview (?:for|with|of)`],
  ["hr-application.no-show", String.raw`(?:mark|record) (?:the |an )?interview (?:for|with|of)`],
  ["hr-application.no-show", String.raw`record (?:a )?no[- ]show (?:for|of)`],
  ["hr-application.evaluate", String.raw`(?:evaluate|score|submit (?:my |an )?evaluation (?:for|of)|rate)`],
  ["hr-application.add-assessment", String.raw`add (?:an |a )?(?:assessment|test) (?:for|to)`],
  [
    "hr-application.decide-assessment",
    String.raw`(?:record|enter|decide) (?:the )?(?:assessment|test) (?:result|outcome)s? (?:for|of)`,
  ],
  ["hr-application.screen", String.raw`(?:screen|move to screening)`],
  ["hr-application.shortlist", String.raw`shortlist`],
  ["hr-application.to-interview", String.raw`move to interview`],
  ["hr-application.to-evaluation", String.raw`move to evaluation`],
  ["hr-application.select", String.raw`select`],
  ["hr-offer.create-employee", String.raw`(?:create|make|add) (?:the |an )?employee (?:from|for)`],
];
const interviewCodes = new RegExp(
  String.raw`${lead}(complete|cancel|reschedule) (?:the )?(?:interview )?(INT-\d{3,10})${end}`,
  "i",
);
const noShowCode = new RegExp(
  String.raw`${lead}mark (?:the )?interview (INT-\d{3,10}) (?:as )?(?:a )?no[- ]show${end}`,
  "i",
);
const movePattern = new RegExp(
  String.raw`${lead}move (?:the )?(?:application )?(${code}|.+?) (?:to|into) (?:the )?(screening|shortlist(?:ed)?|interview|evaluation)(?: stage)?${end}`,
  "i",
);
const kindVerbs: Record<string, readonly [RegExp, string][]> = {
  "hr-requisition": [
    [/^(?:submit|send)$/i, "submit"],
    [/^approve$/i, "approve"],
    [/^(?:reject|decline)$/i, "reject"],
    [/^(?:withdraw|recall)$/i, "withdraw"],
    [/^cancel$/i, "cancel"],
    [/^(?:reopen|restore)$/i, "reopen"],
    [/^(?:delete|remove)$/i, "delete"],
    [/^(?:change|edit|update|modify)$/i, "update"],
  ],
  "hr-opening": [
    [/^(?:hold|put on hold|pause)$/i, "hold"],
    [/^(?:reopen|resume|restore)$/i, "reopen"],
    [/^close$/i, "close"],
    [/^(?:cancel|withdraw|remove|delete)$/i, "cancel"],
    [/^(?:change|edit|update|modify)$/i, "update"],
  ],
  "hr-candidate": [
    [/^(?:archive|remove|deactivate|delete)$/i, "archive"],
    [/^(?:restore|reactivate|activate|unarchive)$/i, "restore"],
    [/^(?:change|edit|update|modify)$/i, "update"],
  ],
  "hr-application": [
    [/^(?:reject|decline)$/i, "reject"],
    [/^withdraw$/i, "withdraw"],
    [/^shortlist$/i, "shortlist"],
    [/^screen$/i, "screen"],
    [/^select$/i, "select"],
  ],
  "hr-offer": [
    [/^(?:submit|send)$/i, "submit"],
    [/^approve$/i, "approve"],
    [/^(?:reject|decline)$/i, "reject"],
    [/^(?:withdraw|cancel|remove|delete)$/i, "withdraw"],
    [/^(?:change|edit|update|modify)$/i, "update"],
  ],
};
const anyVerb = String.raw`submit|send|approve|reject|decline|withdraw|recall|cancel|reopen|restore|delete|remove|change|edit|update|modify|hold|put on hold|pause|resume|close|archive|deactivate|reactivate|activate|unarchive|shortlist|screen|select`;
const kindStep = new RegExp(
  String.raw`${lead}(${anyVerb}) (?:the )?(${kinds.map((kind) => kind.words).join("|")}) (?:for |of |from )?["“']?(.+?)["”']?(?:[,.]? (?:because|as|reason:?|since) (.+?))?${end}`,
  "i",
);
const codeStep = new RegExp(
  String.raw`${lead}(${anyVerb}) (?:the )?(${code})(?:[,.]? (?:because|as|reason:?|since) (.+?))?${end}`,
  "i",
);
const kindOfWords = (noun: string) => kinds.find((kind) => new RegExp(`^(?:${kind.words})$`, "i").test(noun.trim()));
const kindOfCode = (reference: string) => kinds.find((kind) => reference.toUpperCase().startsWith(`${kind.prefix}-`));

function stepFor(record: string, verb: string, identifier: string, reason?: string) {
  const id = kindVerbs[record]?.find(([pattern]) => pattern.test(verb.trim()))?.[1];
  const definition = id ? definitionOf(`${record}.${id}`) : undefined;
  if (!definition) return undefined;
  const fields = reason && definition.fields.some((field) => field.key === "reason") ? { reason } : undefined;
  return { definition, request: { identifier: identifier.trim(), ...(fields ? { fields } : {}) } };
}

/**
 * "Create a manpower requisition for an Accountant", "open a job opening from MRQ-001", "add a
 * candidate called Sara Khan", "add an application for CAN-001 to JOP-001", "shortlist APL-001",
 * "schedule an interview for APL-001", "select APL-001", "make an offer for APL-001", "approve
 * offer OFR-001", "create the employee from OFR-001". Undefined when the text isn't about
 * recruitment.
 */
export function matchRecruitmentRequest(
  question: string,
): { definition: ActionDefinition; request: ActionRequest } | undefined {
  const text = question.trim().replace(/\s+/g, " ");
  for (const [pattern, id, read] of creates) {
    const match = pattern.exec(text);
    if (match) return started_(id, { fields: read(match) });
  }
  const byInterview = interviewCodes.exec(text);
  if (byInterview) {
    const verb = byInterview[1]!.toLowerCase();
    return started_(
      `hr-application.${verb === "complete" ? "complete-interview" : verb === "cancel" ? "cancel-interview" : "reschedule-interview"}`,
      {
        identifier: byInterview[2]!.toUpperCase(),
      },
    );
  }
  const noShow = noShowCode.exec(text);
  if (noShow) return started_("hr-application.no-show", { identifier: noShow[1]!.toUpperCase() });
  const moved = movePattern.exec(text);
  if (moved) {
    const to = moved[2]!.toLowerCase();
    const id = to.startsWith("screen")
      ? "screen"
      : to.startsWith("shortlist")
        ? "shortlist"
        : to === "interview"
          ? "to-interview"
          : "to-evaluation";
    return started_(`hr-application.${id}`, { identifier: moved[1]! });
  }
  for (const [id, phrase] of stepPhrases) {
    const match = new RegExp(
      String.raw`${lead}${phrase} (?:the )?(?:(?:job |recruitment )?application |candidate |offer )?["“']?(.+?)["”']?(?: (?:as (?:a )?)?no[- ]show)?${end}`,
      "i",
    ).exec(text);
    if (!match) continue;
    // "select" and the like take an application's code, or a name after "application"/"candidate".
    const identifier = match[1]!.replace(/^(?:application|candidate|offer) /i, "");
    if (/^(?:a|an|the|all|every|this|that)$/i.test(identifier)) continue;
    if (
      (id === "hr-application.select" || id === "hr-application.evaluate") &&
      !new RegExp(`^${code}$`, "i").test(identifier) &&
      !/\b(?:application|candidate)\b/i.test(text)
    )
      continue;
    return started_(id, { identifier });
  }
  const byCode = codeStep.exec(text);
  const codeKind = byCode && kindOfCode(byCode[2]!);
  if (byCode && codeKind) return stepFor(codeKind.record, byCode[1]!, byCode[2]!.toUpperCase(), byCode[3]);
  const byKind = kindStep.exec(text);
  const namedKind = byKind && kindOfWords(byKind[2]!);
  if (byKind && namedKind && !/^(?:a|an|new)$/i.test(byKind[3]!))
    return stepFor(namedKind.record, byKind[1]!, byKind[3]!, byKind[4]);
  return undefined;
}
