import { randomUUID } from "node:crypto";
import {
  changeHrEmployeeStatusRequestSchema,
  createHrEmployeeEmergencyContactRequestSchema,
  createHrEmployeeHireRequestSchema,
  createHrPayrollRecordSchema,
  createHrProfileDraftAssignmentRequestSchema,
  decideHrEmployeeDraftApprovalRequestSchema,
  decideHrEmployeeHireRequestSchema,
  hrEmployeeDirectoryQuerySchema,
  hrEmployeeDraftDirectoryQuerySchema,
  hrEmployeeHireRequestDirectoryQuerySchema,
  hrEmploymentLifecyclePolicyDirectoryQuerySchema,
  hrMasterDirectoryQuerySchema,
  hrOrganizationUnitDirectoryQuerySchema,
  hrPayrollRecordActionSchema,
  hrPayrollWorkspaceQuerySchema,
  removeHrEmployeeRecordRequestSchema,
  submitHrEmployeeDraftRequestSchema,
  withdrawHrEmployeeDraftRequestSchema,
  type HrEmployeeAssignmentDirectory,
  type HrEmployeeDetail,
  type HrEmployeeDraftApprovalDetail,
  type HrEmployeeHireRequestReview,
  type HrPayrollItem,
} from "@nexora/contracts";
import { z } from "zod";
import {
  choiceField,
  companyToday,
  dateField,
  money,
  readableDate,
  recordField,
  shown,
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

/**
 * Hiring an employee from the chat (assistant plan, Phase H, U7). HR's own chain, one
 * governed step at a time, each confirmed by the user:
 *
 *   draft → submit (activate) → profile approved (by someone else) → placement (designation,
 *   grade, cost centre, work location, project, department, manager) → hire request (approved
 *   job, date, reason) → hire approved (by someone else) → salary (structure, currency, dates,
 *   compensation type, payment basis) → salary submitted → salary approved.
 *
 * The employee's stage is read from HR each time ("continue hiring EMP-012" carries on from
 * where it really is). Every rule (maker-checker, the hire policy, the approved draft) is HR's.
 * Everything here is personal data: the definitions are private and never reach Gemini.
 */

export const hr = (action: ActionContext) => action.sources.people!;

/** A read that may be refused, or not offered at all: undefined rather than an error. */
export async function tolerant<T>(read: () => Promise<T>): Promise<T | undefined> {
  try {
    return await read();
  } catch {
    return undefined;
  }
}
export const can = (action: ActionContext, permission: string) => action.context.actor.permissions.includes(permission);
export const reasonText = z.string().trim().max(1000);

// ——— Finding the employee and reading where hiring has got to ———

export interface Person {
  id: string;
  number: string;
  name: string;
  status: string;
  joined: string;
}

/** Drafts and registered employees matching a number or name (a draft not yet hired is only in the drafts list). */
export async function findPeople(action: ActionContext, search: string): Promise<Person[]> {
  const query = { company_id: action.company, ...(search ? { search } : {}), limit: 20 };
  const [drafts, registered] = await Promise.all([
    tolerant(() =>
      hr(action).listEmployeeDrafts(
        action.context,
        hrEmployeeDraftDirectoryQuerySchema.parse({ ...query, status: "all" }),
      ),
    ).then((list) => list ?? { items: [] }),
    tolerant(() => hr(action).listEmployees(action.context, hrEmployeeDirectoryQuerySchema.parse(query))).then(
      (list) => list ?? { items: [] },
    ),
  ]);
  const found = new Map<string, Person>();
  for (const item of [...drafts.items, ...registered.items])
    if (!found.has(item.id))
      found.set(item.id, {
        id: item.id,
        number: item.employee_number,
        name: item.display_name,
        status: item.status ?? "draft",
        joined: item.joined_on,
      });
  return [...found.values()];
}

/** The one employee named by an exact number or name; undefined when none or several match. */
export async function findPerson(action: ActionContext, identifier: string): Promise<Person | undefined> {
  const wanted = identifier
    .trim()
    .replace(/^(?:the )?(?:new )?(?:employee|hire|joiner|staff member)\s+/i, "")
    .replace(/^["“']|["”']$/g, "");
  if (!wanted) return undefined;
  const people = await findPeople(action, wanted);
  const lower = wanted.toLowerCase();
  const exact = people.filter((person) => person.number.toLowerCase() === lower || person.name.toLowerCase() === lower);
  return exact.length === 1 ? exact[0] : exact.length === 0 && people.length === 1 ? people[0] : undefined;
}

export interface Hiring {
  person: Person;
  /**
   * draft, pending_approval, approved (profile approved; placement next), placed (hire
   * request next), hire_pending; once hired, the employee's own status (active, probation…).
   */
  stage: string;
  approval?: HrEmployeeDraftApprovalDetail | undefined;
  profile?: HrEmployeeAssignmentDirectory["items"][number] | undefined;
  hire?: HrEmployeeHireRequestReview | undefined;
  /** Once hired: HR's employee record, with the current position. */
  employee?: HrEmployeeDetail | undefined;
  /** The latest salary that is not cancelled; undefined when none, null when it can't be read. */
  salary?: HrPayrollItem | null | undefined;
}

const firstOfMonth = (day: string) => `${day.slice(0, 7)}-01`;

/** The employee's latest salary (not cancelled), or null without permission to read salaries. */
export async function latestSalary(action: ActionContext, person: Person): Promise<HrPayrollItem | null | undefined> {
  if (!can(action, "hr.payroll.salary.read")) return null;
  try {
    const workspace = await hr(action).getPayrollWorkspace(
      action.context,
      hrPayrollWorkspaceQuerySchema.parse({
        company_id: action.company,
        section: "salaries",
        month: firstOfMonth(await companyToday(action)),
        search: person.number,
        limit: 50,
      }),
    );
    return workspace.items
      .filter((item) => item.employee_id === person.id && item.status !== "cancelled")
      .sort((a, b) => (b.effective_from ?? "").localeCompare(a.effective_from ?? ""))[0];
  } catch {
    return null;
  }
}

/** Where hiring has got to, read from HR. */
export async function hiringOf(action: ActionContext, person: Person): Promise<Hiring> {
  if (person.status === "draft") return { person, stage: "draft" };
  if (person.status !== "pending_approval") {
    const [employee, salary] = await Promise.all([
      tolerant(() => hr(action).getEmployee(action.context, person.id)),
      latestSalary(action, person),
    ]);
    return { person, stage: person.status, employee, salary };
  }
  const approval = await tolerant(() => hr(action).getEmployeeDraftApproval(action.context, person.id));
  if (!approval || (approval.approval_state ?? "pending") === "pending")
    return { person, stage: "pending_approval", approval };
  const [assignments, hires] = await Promise.all([
    tolerant(() => hr(action).listEmployeeAssignments(action.context, person.id)).then((list) => list ?? { items: [] }),
    tolerant(() =>
      hr(action).listEmployeeHireRequests(
        action.context,
        hrEmployeeHireRequestDirectoryQuerySchema.parse({ company_id: action.company, search: person.number }),
      ),
    ).then((list) => list ?? { items: [] }),
  ]);
  const profile = assignments.items
    .filter((item) => item.assignment_status === "profile_draft")
    .sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
  const hire = hires.items
    .filter((item) => item.employee_id === person.id)
    .sort((a, b) => b.requested_at.localeCompare(a.requested_at))[0];
  if (!profile) return { person, stage: "approved", approval };
  return { person, stage: hire?.status === "pending" ? "hire_pending" : "placed", approval, profile, hire };
}

const stageNames: Record<string, string> = {
  draft: "Draft, not submitted yet",
  pending_approval: "Waiting for the profile to be approved",
  approved: "Profile approved; the placement is next",
  placed: "Placed; the hire request is next",
  hire_pending: "Hire request waiting for approval",
  active: "Hired (active)",
  probation: "Hired (on probation)",
  confirmed: "Hired (confirmed)",
  suspended: "Suspended",
  resigned: "Resigned",
  terminated: "Terminated",
  inactive: "Removed",
};
const salaryNames: Record<string, string> = {
  draft: "draft, not submitted",
  submitted: "waiting for approval",
  approved: "approved",
  rejected: "rejected",
};
export const stagePhrases: Record<string, string> = {
  draft: "is a draft employee, not submitted for approval yet",
  pending_approval: "is waiting for the profile to be approved",
  approved: "has an approved profile; the placement is next",
  placed: "is placed; the hire request is next",
  hire_pending: "has a hire request waiting for approval",
  active: "is hired and active",
  probation: "is hired, on probation",
  confirmed: "is hired and confirmed",
  suspended: "is suspended",
  resigned: "has resigned",
  terminated: "has been terminated",
  inactive: "has been removed from the directory",
};
export const hiredStages = ["active", "probation", "confirmed", "suspended"];

function salaryLine(salary: HrPayrollItem) {
  return `${salary.reference} · ${salaryNames[salary.status] ?? salary.status}${salary.currency_code ? ` · ${salary.currency_code}` : ""}${
    salary.effective_from ? ` from ${readableDate(salary.effective_from)}` : ""
  }`;
}

function hiringFacts(hiring: Hiring): { field: string; value: string }[] {
  const { person, profile, hire, salary, employee } = hiring;
  return [
    { field: "Employee", value: `${person.number} · ${person.name}` },
    { field: "Joining date", value: readableDate(person.joined) },
    { field: "Stage", value: stageNames[hiring.stage] ?? hiring.stage },
    ...(profile
      ? [
          {
            field: "Placement",
            value: `${profile.designation} · ${profile.job_grade} · ${profile.work_location} from ${readableDate(profile.effective_from)}`,
          },
        ]
      : []),
    ...(employee
      ? [
          {
            field: "Position",
            value: [employee.designation, employee.department, employee.branch].filter(Boolean).join(" · "),
          },
          ...(employee.reporting_manager
            ? [
                {
                  field: "Manager",
                  value: `${employee.reporting_manager.employee_number} · ${employee.reporting_manager.display_name}`,
                },
              ]
            : []),
        ]
      : []),
    ...(hire && !employee
      ? [
          {
            field: "Hire request",
            value: `${hire.job_code} · ${hire.job_name}, effective ${readableDate(hire.effective_on)} (${hire.status})`,
          },
        ]
      : []),
    ...(salary ? [{ field: "Salary", value: salaryLine(salary) }] : []),
  ];
}

/** May the user decide what is waiting (the profile or the hire)? HR refuses its own maker. */
function mayDecide(hiring: Hiring, action: ActionContext) {
  const waiting = hiring.stage === "hire_pending" ? hiring.hire : hiring.approval;
  if (!waiting) return false;
  const me = action.context.actor.userId;
  const makers =
    hiring.stage === "hire_pending"
      ? [hiring.hire?.requested_by]
      : [hiring.approval?.created_by, hiring.approval?.submitted_by];
  return (
    (!makers.includes(me) && !waiting.self_decision_requires_override) || Boolean(waiting.super_admin_override_allowed)
  );
}

export async function employeeReadBack(action: ActionContext, id: string): Promise<ReadBack> {
  // A step returns the employee's id; the number and name come from the directory.
  const draft = await tolerant(() => hr(action).getEmployeeDraft(action.context, id));
  const person: Person = draft
    ? {
        id,
        number: draft.employee_number,
        name: draft.display_name,
        status: draft.status ?? "draft",
        joined: draft.joined_on,
      }
    : await (async () => {
        const employee = await hr(action).getEmployee(action.context, id);
        return {
          id,
          number: employee.employee_number,
          name: employee.display_name,
          status: employee.status,
          joined: employee.joined_on,
        };
      })();
  const hiring = await hiringOf(action, person);
  const hired = hiredStages.includes(hiring.stage);
  const waitingNote =
    hiring.stage === "pending_approval" || hiring.stage === "hire_pending"
      ? mayDecide(hiring, action)
        ? undefined
        : "It is waiting for an independent HR approver: someone other than the person who prepared it."
      : undefined;
  const rejectedHire =
    hiring.stage === "placed" && hiring.hire?.status === "rejected"
      ? `The last hire request was rejected${hiring.hire.decision_reason ? ` (${hiring.hire.decision_reason})` : ""}; a new one can be made.`
      : undefined;
  return {
    name: person.name,
    evidence: {
      source: hired ? "employee" : "employee-draft",
      record_id: person.id,
      label: person.number,
      detail: hiringFacts(hiring)
        .slice(2)
        .map((fact) => `${fact.field}: ${fact.value}`)
        .join(" · ")
        .slice(0, 500),
    },
    facts: {
      state: hiring.stage,
      may_decide: String(mayDecide(hiring, action)),
      salary: hiring.salary === null ? "unknown" : hiring.salary ? hiring.salary.status : hired ? "none" : "not_hired",
    },
    ...(waitingNote || rejectedHire ? { note: (waitingNote ?? rejectedHire)! } : {}),
  };
}

export async function loadEmployee(action: ActionContext, identifier: string): Promise<ActionTarget | undefined> {
  const person = await findPerson(action, identifier);
  if (!person) return undefined;
  const hiring = await hiringOf(action, person);
  return {
    id: person.id,
    code: person.number,
    name: person.name,
    version: 1,
    state: hiring.stage,
    record: hiring,
    values: {},
    facts: hiringFacts(hiring),
  };
}

export const missingEmployee = (identifier: string) =>
  `I couldn't find exactly one employee "${identifier.trim()}". Use the employee number, such as EMP-012, or the exact full name; ask "list employee drafts" to see drafts.`;

// ——— Placement and hire choices, from HR's masters and organisation ———

export type MasterType = "designation" | "job_grade" | "cost_center" | "work_location" | "job";

export async function masterChoices(action: ActionContext, type: MasterType, search: string): Promise<RecordChoice[]> {
  const items = (
    await hr(action).listMasters(
      action.context,
      hrMasterDirectoryQuerySchema.parse({ company_id: action.company, type, active_only: true, limit: 100 }),
    )
  ).items;
  const lower = search.toLowerCase();
  return items
    .filter((item) => item.status === "active" && (!lower || `${item.code} ${item.name}`.toLowerCase().includes(lower)))
    .map((item) => ({
      value: item.id,
      code: item.code,
      name: item.name,
      label: `${item.code} · ${item.name}${
        type === "cost_center" && item.payment_route && item.pay_cycle
          ? ` (${item.payment_route.replaceAll("_", " ")}, ${item.pay_cycle})`
          : ""
      }`,
    }));
}

export type Unit = { id: string; parent_id: string | null; type: string; code: string; name: string; status: string };
export async function unitsOf(action: ActionContext): Promise<Unit[]> {
  return (
    await hr(action).listOrganizationUnits(
      action.context,
      hrOrganizationUnitDirectoryQuerySchema.parse({ company_id: action.company }),
    )
  ).items as Unit[];
}
export function within(all: readonly Unit[], unit: Unit, ancestor: string) {
  const parents = new Map(all.map((entry) => [entry.id, entry.parent_id]));
  for (let parent = unit.parent_id, depth = 0; parent && depth < 50; parent = parents.get(parent) ?? null, depth++)
    if (parent === ancestor) return true;
  return false;
}
export const unitChoice = (unit: Unit): RecordChoice => ({
  value: unit.id,
  code: unit.code,
  name: unit.name,
  label: `${unit.code} · ${unit.name}`,
});
export const unitMatches = (search: string) => (unit: Unit) =>
  !search || `${unit.code} ${unit.name}`.toLowerCase().includes(search.toLowerCase());

export const masterField = (key: string, label: string, prompt: string, type: MasterType, noun: string) =>
  recordField(key, label, prompt, (action, search) => masterChoices(action, type, search), {
    noun,
    sends: `${type}_id`,
  });

const placementFields: readonly ActionField[] = [
  recordField(
    "branch_id",
    "Project",
    "Which project (HR branch) do they work in?",
    async (action, search) =>
      (await unitsOf(action))
        .filter((unit) => unit.type === "branch" && unit.status === "active")
        .filter(unitMatches(search))
        .map(unitChoice),
    { noun: "project" },
  ),
  recordField(
    "department_id",
    "Department",
    "Which department?",
    async (action, search, scope) => {
      const all = await unitsOf(action);
      const branch = scope.values.branch_id?.value;
      return all
        .filter(
          (unit) => unit.type === "department" && unit.status === "active" && (!branch || within(all, unit, branch)),
        )
        .filter(unitMatches(search))
        .map(unitChoice);
    },
    { noun: "department" },
  ),
  masterField("designation", "Designation", "What is their designation?", "designation", "designation"),
  masterField("grade", "Job grade", "Which job grade?", "job_grade", "job grade"),
  masterField(
    "cost_centre",
    "Cost centre",
    "Which cost centre? (It sets how they are paid: payroll, stipend or accounts payable, and the pay cycle.)",
    "cost_center",
    "cost centre",
  ),
  masterField("work_location", "Work location", "Where do they work?", "work_location", "work location"),
  {
    ...recordField(
      "manager",
      "Reporting manager",
      "Who is their reporting manager? Skip if none yet.",
      async (action, search) =>
        (await findPeople(action, search))
          .filter((person) => hiredStages.includes(person.status))
          .map((person) => ({
            value: person.id,
            code: person.number,
            name: person.name,
            label: `${person.number} · ${person.name}`,
          })),
      { noun: "employee", required: false, sends: "reporting_manager_id", skipped: "None yet" },
    ),
  },
  withJoining(dateField("effective_from", "Effective from", "From what date does the placement apply?")),
];

/**
 * A date that can be answered "joining date" (or "placement date" for a hire): the employee's
 * own date, kept with the answers when the step starts (see `given`).
 */
function withJoining(field: ActionField, known: "_joined" | "_placed" = "_joined"): ActionField {
  const name = known === "_joined" ? "Joining date" : "Placement date";
  return {
    ...field,
    async choices() {
      return [
        { label: name, value: name.toLowerCase() },
        { label: "Today", value: "today" },
      ];
    },
    async parse(text, action, scope) {
      if (/^(?:the )?(?:joining|start|placement) date$/i.test(text.trim())) {
        const day = scope.values[known]?.value ?? scope.values._joined?.value;
        if (day) return { value: day, display: readableDate(day) };
      }
      return field.parse(text, action, scope);
    },
  };
}

/** What a step knows from the employee before it asks anything: the joining and placement dates. */
export function knownDates(target: ActionTarget): FieldValues {
  const hiring = target.record as Hiring | undefined;
  if (!hiring?.person) return {};
  const placed = hiring.profile?.effective_from;
  return {
    _joined: { value: hiring.person.joined, display: readableDate(hiring.person.joined) },
    ...(placed ? { _placed: { value: placed, display: readableDate(placed) } } : {}),
  };
}

// ——— Steps on the employee ———

export const decisionReason = (prompt: string, required: boolean): ActionField => ({
  ...textField("reason", "Reason", prompt, reasonText.min(required ? 3 : 0), {
    required,
    hint: "Give a reason of up to 1000 characters.",
  }),
  ...(required ? {} : { skipped: "None given" }),
});

const hiringOf_ = (target: ActionTarget) => target.record as Hiring;

export function employeeStep(
  id: string,
  options: {
    label: string;
    done: string;
    verbs: readonly string[];
    from: readonly string[];
    permissions: readonly string[];
    fields?: readonly ActionField[];
    notice?: string;
    offer?: ActionDefinition["offer"];
    manual?: boolean;
    manualHint?: ActionDefinition["manualHint"];
    prepare?: ActionDefinition["prepare"];
    problem?: ActionDefinition["problem"];
    follows?: string;
    readBack?: ActionDefinition["readBack"];
    refused?: ActionDefinition["refused"];
    load?: ActionDefinition["load"];
    ready?: ActionDefinition["ready"];
    given?: ActionDefinition["given"];
    hintCovers?: readonly string[];
    run(action: ActionContext, target: ActionTarget, values: FieldValues, key: string): Promise<{ id: string }>;
  },
): ActionDefinition {
  return {
    id: `employee.${id}`,
    mode: "step",
    record: "employee",
    noun: "employee",
    label: options.label,
    done: options.done,
    verbs: options.verbs,
    from: options.from,
    example: "EMP-012",
    permissions: ["hr.employee.read", ...options.permissions],
    private: true,
    fields: options.fields ?? [],
    ...(options.notice ? { notice: options.notice } : {}),
    ...(options.offer ? { offer: options.offer } : {}),
    ...(options.manual ? { manual: true } : {}),
    ...(options.manualHint ? { manualHint: options.manualHint } : {}),
    ...(options.prepare ? { prepare: options.prepare } : {}),
    ...(options.problem ? { problem: options.problem } : {}),
    ...(options.follows ? { follows: options.follows } : {}),
    ...(options.refused ? { refused: options.refused } : {}),
    ...(options.ready ? { ready: options.ready } : {}),
    ...(options.hintCovers ? { hintCovers: options.hintCovers } : {}),
    available: (sources) => Boolean(sources.people),
    load: options.load ?? loadEmployee,
    missing: missingEmployee,
    execute: (action, values, key, target) => options.run(action, target!, values, key),
    given: options.given ?? knownDates,
    stateLabel: (state) => stagePhrases[state],
    readBack: options.readBack ?? employeeReadBack,
    expect: () => ({}),
  };
}

const waitingFor = (target: ActionTarget) =>
  hiringOf_(target).stage === "pending_approval" || hiringOf_(target).stage === "hire_pending"
    ? "HR needs an independent approver: someone other than the person who prepared or submitted it."
    : undefined;

async function activePolicy(action: ActionContext) {
  const policies = await tolerant(() =>
    hr(action).listEmploymentLifecyclePolicies(
      action.context,
      hrEmploymentLifecyclePolicyDirectoryQuerySchema.parse({ company_id: action.company, limit: 100 }),
    ),
  );
  if (!policies) return undefined;
  const today = await companyToday(action);
  return policies.items.some(
    (policy) =>
      policy.status === "active" &&
      policy.effective_from <= today &&
      (!policy.effective_to || policy.effective_to >= today),
  );
}

async function missingMasters(action: ActionContext, types: readonly MasterType[]) {
  const names: Record<MasterType, string> = {
    designation: "designations",
    job_grade: "job grades",
    cost_center: "cost centres",
    work_location: "work locations",
    job: "jobs",
  };
  const missing: string[] = [];
  for (const type of types)
    if (!((await tolerant(() => masterChoices(action, type, ""))) ?? []).length) missing.push(names[type]);
  return missing;
}

async function activeStructures(action: ActionContext) {
  const today = await companyToday(action);
  const options = await tolerant(() =>
    hr(action).getPayrollOptions(action.context, { company_id: action.company, search: "", on_date: today }),
  );
  return options?.structures;
}

export const help = (message: string) => ({ status: "help" as const, message, links: [] as never[] });

/**
 * What the company still lacks for a hire to go all the way (U7: said before any question):
 * the hire policy, the placement masters, an approved job and, for someone who may see
 * salaries, an active salary structure. Anything that can't be read is left out.
 */
export async function hiringNeeds(action: ActionContext): Promise<string[]> {
  const [policy, masters, structures] = await Promise.all([
    activePolicy(action),
    missingMasters(action, ["designation", "job_grade", "cost_center", "work_location", "job"]),
    can(action, "hr.payroll.salary.read") ? activeStructures(action) : Promise.resolve(undefined),
  ]);
  return [
    ...(policy === false ? ["an active employment lifecycle (hire) policy"] : []),
    ...(masters.length ? [`active ${masters.join(", ")}`] : []),
    ...(structures && !structures.length ? ["an active salary structure"] : []),
  ];
}

const employeeSteps: ActionDefinition[] = [
  employeeStep("submit", {
    label: "Submit for approval",
    done: "Submitted",
    verbs: ["submit", "activate", "send"],
    from: ["draft"],
    permissions: ["hr.employee.submit"],
    fields: [decisionReason("Any note for the approver? Skip if none.", false)],
    notice: "Once submitted, the profile is fixed until it is approved or returned; someone else approves it.",
    run: (action, target, values, key) =>
      hr(action).submitEmployeeDraft(
        action.context,
        target.id,
        submitHrEmployeeDraftRequestSchema.parse({ reason: valueOf(values, "reason") ?? "" }),
        key,
        randomUUID(),
      ),
  }),
  employeeStep("approve", {
    label: "Approve",
    done: "Approved",
    verbs: ["approve"],
    from: ["pending_approval", "hire_pending"],
    permissions: ["hr.employee.approve", "hr.employment_lifecycle.approve"],
    fields: [decisionReason("Any note with the approval? Skip if none.", false)],
    offer: (facts) => facts.may_decide === "true",
    refused: waitingFor,
    notice:
      "Approving the profile lets HR place the employee; approving a hire request makes the employment and its assignment active.",
    run: async (action, target, values, key) => {
      const hiring = hiringOf_(target);
      const reason = valueOf(values, "reason") ?? "";
      if (hiring.stage === "hire_pending")
        await hr(action).decideEmployeeHireRequest(
          action.context,
          target.id,
          hiring.hire!.id,
          decideHrEmployeeHireRequestSchema.parse({ decision: "approved", reason }),
          key,
          randomUUID(),
        );
      else
        await hr(action).decideEmployeeDraftApproval(
          action.context,
          target.id,
          decideHrEmployeeDraftApprovalRequestSchema.parse({ decision: "approved", reason }),
          key,
          randomUUID(),
        );
      return { id: target.id };
    },
  }),
  employeeStep("reject", {
    label: "Reject",
    done: "Rejected",
    verbs: ["reject", "decline", "return"],
    from: ["pending_approval", "hire_pending"],
    permissions: ["hr.employee.approve", "hr.employment_lifecycle.approve"],
    fields: [decisionReason("Why is it rejected?", true)],
    offer: (facts) => facts.may_decide === "true",
    refused: waitingFor,
    notice: "A rejected profile goes back to draft for changes; after a rejected hire request a new one can be made.",
    run: async (action, target, values, key) => {
      const hiring = hiringOf_(target);
      const reason = valueOf(values, "reason")!;
      if (hiring.stage === "hire_pending")
        await hr(action).decideEmployeeHireRequest(
          action.context,
          target.id,
          hiring.hire!.id,
          decideHrEmployeeHireRequestSchema.parse({ decision: "rejected", reason }),
          key,
          randomUUID(),
        );
      else
        await hr(action).decideEmployeeDraftApproval(
          action.context,
          target.id,
          decideHrEmployeeDraftApprovalRequestSchema.parse({ decision: "rejected", reason }),
          key,
          randomUUID(),
        );
      return { id: target.id };
    },
  }),
  employeeStep("place", {
    label: "Set placement",
    done: "Placed",
    verbs: ["place", "set placement for"],
    from: ["approved"],
    permissions: ["hr.employee_assignment.create"],
    fields: placementFields,
    notice:
      "The placement stays a profile draft: it becomes the employee's assignment only when a hire request is approved by someone else.",
    prepare: async (action) => {
      const missing = await missingMasters(action, ["designation", "job_grade", "cost_center", "work_location"]);
      return missing.length
        ? help(
            `A placement needs HR's ${missing.join(", ")}, and this company has none active yet. Add them in HR › Organisation & Masters (or ask me "add a designation"), then set the placement.`,
          )
        : undefined;
    },
    run: async (action, target, values, key) => {
      const optional = (key: string, field: string) => (values[key] ? { [field]: values[key]!.value } : {});
      await hr(action).createProfileDraftAssignment(
        action.context,
        target.id,
        createHrProfileDraftAssignmentRequestSchema.parse({
          company_id: action.company,
          branch_id: valueOf(values, "branch_id"),
          department_id: valueOf(values, "department_id"),
          designation_id: valueOf(values, "designation"),
          job_grade_id: valueOf(values, "grade"),
          cost_center_id: valueOf(values, "cost_centre"),
          work_location_id: valueOf(values, "work_location"),
          effective_from: valueOf(values, "effective_from"),
          ...optional("manager", "reporting_manager_id"),
        }),
        key,
        randomUUID(),
      );
      return { id: target.id };
    },
  }),
  employeeStep("hire", {
    label: "Request hire",
    done: "Hire requested for",
    verbs: ["hire", "request hire for"],
    from: ["placed"],
    permissions: ["hr.employment_lifecycle.action", "hr.employment_relationship.create"],
    fields: [
      masterField("job", "Approved job", "Which approved job are they hired for?", "job", "job"),
      withJoining(dateField("effective_on", "Hire date", "From what date are they employed?"), "_placed"),
      decisionReason("What is the business reason for the hire? Skip to use HR's standard text.", false),
    ],
    notice:
      "This sends the hire for approval: employment and the assignment become active only when someone else approves it.",
    prepare: async (action) => {
      const policy = await activePolicy(action);
      if (policy === false)
        return help(
          "HR needs an active employment lifecycle policy for this company before anyone can be hired. Set one up in HR › Employment lifecycle policies, then request the hire.",
        );
      const missing = await missingMasters(action, ["job"]);
      return missing.length
        ? help(
            "A hire request needs an approved job, and this company has no active jobs yet. Add one in HR › Organisation & Masters › Jobs.",
          )
        : undefined;
    },
    run: async (action, target, values, key) => {
      const hiring = hiringOf_(target);
      await hr(action).createEmployeeHireRequest(
        action.context,
        target.id,
        createHrEmployeeHireRequestSchema.parse({
          company_id: action.company,
          job_id: valueOf(values, "job"),
          profile_draft_assignment_id: hiring.profile!.id,
          effective_on: valueOf(values, "effective_on"),
          reason: valueOf(values, "reason") ?? "",
        }),
        key,
        randomUUID(),
      );
      return { id: target.id };
    },
  }),
  employeeStep("emergency-contact", {
    label: "Add emergency contact",
    done: "Emergency contact added for",
    verbs: ["add emergency contact for"],
    from: ["draft", ...hiredStages],
    permissions: ["hr.employee_emergency_contact.manage"],
    fields: [
      textField("contact_name", "Contact name", "Who is their emergency contact?", z.string().trim().min(1).max(160), {
        required: true,
      }),
      textField(
        "relationship",
        "Relationship",
        "How are they related (spouse, parent, sibling…)?",
        z.string().trim().min(1).max(80),
        {
          required: true,
        },
      ),
      textField("contact_phone", "Phone", "What is the contact's phone number?", z.string().trim().min(1).max(40), {
        required: true,
      }),
      textField(
        "contact_email",
        "Email",
        "And their email? Skip if none.",
        createHrEmployeeEmergencyContactRequestSchema.shape.email.unwrap(),
        { hint: "Enter a valid email address, or skip." },
      ),
    ],
    offer: (facts) => facts.state === "draft",
    run: async (action, target, values, key) => {
      const existing = (await tolerant(() => hr(action).listEmployeeEmergencyContacts(action.context, target.id))) ?? {
        items: [],
      };
      await hr(action).createEmployeeEmergencyContact(
        action.context,
        target.id,
        createHrEmployeeEmergencyContactRequestSchema.parse({
          name: valueOf(values, "contact_name"),
          relationship: valueOf(values, "relationship"),
          phone: valueOf(values, "contact_phone"),
          ...(values.contact_email ? { email: values.contact_email.value } : {}),
          priority: Math.min(99, existing.items.length + 1),
          is_primary: existing.items.length === 0,
        }),
        key,
        randomUUID(),
      );
      return { id: target.id };
    },
  }),
  employeeStep("status", {
    label: "Change status",
    done: "Status changed for",
    verbs: ["change the status of"],
    from: ["active", "probation", "confirmed", "suspended"],
    permissions: ["hr.employee.update"],
    manual: true,
    manualHint: (code) =>
      `To change their status (active, on probation, confirmed or suspended), ask "change the status of ${code} to confirmed".`,
    fields: [
      choiceField("status", "New status", "Which status should they have?", async () => [
        { label: "Active", value: "active" },
        { label: "On probation", value: "probation" },
        { label: "Confirmed", value: "confirmed" },
        { label: "Suspended", value: "suspended" },
      ]),
      decisionReason("Why? Skip to use HR's standard text.", false),
    ],
    notice:
      'Resignations, terminations and other exits are not status changes: HR handles them as exit cases (ask "record a resignation for EMP-001").',
    problem: (values, target) =>
      target && values.status && values.status.value === target.state
        ? `They are already ${values.status.display.toLowerCase()}: choose another status.`
        : undefined,
    run: async (action, target, values, key) => {
      await hr(action).changeEmployeeStatus(
        action.context,
        target.id,
        changeHrEmployeeStatusRequestSchema.parse({
          status: valueOf(values, "status"),
          reason: valueOf(values, "reason") ?? "",
        }),
        key,
        randomUUID(),
      );
      return { id: target.id };
    },
  }),
  employeeStep("remove", {
    label: "Remove",
    done: "Removed",
    verbs: ["remove", "delete", "withdraw"],
    from: ["draft", "active", "probation", "confirmed", "suspended"],
    permissions: ["hr.employee.update"],
    manual: true,
    manualHint: (code) => `To remove them from the directory, ask "remove ${code} because …".`,
    fields: [decisionReason("Why is the employee being removed? Skip if you'd rather not say.", false)],
    notice:
      "Removing keeps the record and its history but takes it out of the directory (a draft is withdrawn). HR refuses it once payroll has used the employee: use an exit case instead.",
    run: async (action, target, values, key) => {
      const reason = valueOf(values, "reason") ?? "";
      if (target.state === "draft")
        await hr(action).withdrawEmployeeDraft(
          action.context,
          target.id,
          withdrawHrEmployeeDraftRequestSchema.parse({ reason }),
          key,
          randomUUID(),
        );
      else
        await hr(action).removeEmployee(
          action.context,
          target.id,
          removeHrEmployeeRecordRequestSchema.parse({ reason }),
          key,
          randomUUID(),
        );
      return { id: target.id };
    },
  }),
];

// ——— Salary (Payroll; needs the payroll salary permissions) ———

const salaryOption = (value: string, label: string) => ({ label, value });
const compensationTypes = [
  salaryOption("fixed", "Fixed"),
  salaryOption("contractual", "Contractual"),
  salaryOption("hourly", "Hourly"),
];
const paymentBases = [
  salaryOption("monthly", "Monthly"),
  salaryOption("annual", "Annual"),
  salaryOption("weekly", "Weekly"),
  salaryOption("daily", "Daily"),
  salaryOption("hourly", "Hourly"),
  salaryOption("custom", "Custom"),
];

const salaryFields: readonly ActionField[] = [
  recordField(
    "structure",
    "Salary structure",
    "Which salary structure applies?",
    async (action, search) =>
      ((await activeStructures(action)) ?? [])
        .filter((structure) => !search || structure.label.toLowerCase().includes(search.toLowerCase()))
        .map((structure) => {
          const [code = structure.label, ...rest] = structure.label.split(" · ");
          return {
            value: structure.id,
            code,
            name: rest.join(" · ") || code,
            label: structure.label,
            ...(structure.currency_code ? { meta: { currency: structure.currency_code } } : {}),
          };
        }),
    { noun: "salary structure", sends: "structure_id" },
  ),
  {
    ...choiceField(
      "currency",
      "Currency",
      "In which currency are they paid?",
      async (_action, scope) => {
        const currency = scope.values.structure?.meta?.currency;
        return currency ? [{ label: currency, value: currency }] : [];
      },
      true,
      async (_action, text) =>
        /^[a-z]{3}$/i.test(text) ? [{ label: text.toUpperCase(), value: text.toUpperCase() }] : [],
    ),
    sends: "currency_code",
  },
  withJoining(dateField("effective_from", "Effective from", "From what date does the salary apply?")),
  {
    ...dateField("effective_to", "Effective to", "Until what date? Skip if it has no end date.", { required: false }),
    skipped: "No end date",
  },
  choiceField(
    "compensation_type",
    "Compensation type",
    "What type of compensation is it?",
    async () => compensationTypes,
  ),
  choiceField("payment_basis", "Payment basis", "On what basis is it paid?", async () => paymentBases),
  decisionReason("Any note on this salary? Skip to use Payroll's standard text.", false),
];

const salaryCode = /^SLA-\d{3,10}$/i;

/** The salary named by its code (SLA-001), or the employee's latest salary when an employee is named. */
async function loadSalary(action: ActionContext, identifier: string): Promise<ActionTarget | undefined> {
  const wanted = identifier.trim();
  let item: HrPayrollItem | null | undefined;
  if (salaryCode.test(wanted)) {
    const workspace = await hr(action).getPayrollWorkspace(
      action.context,
      hrPayrollWorkspaceQuerySchema.parse({
        company_id: action.company,
        section: "salaries",
        month: firstOfMonth(await companyToday(action)),
        search: wanted,
        limit: 50,
      }),
    );
    item = workspace.items.find((entry) => entry.reference.toLowerCase() === wanted.toLowerCase());
  } else {
    const person = await findPerson(action, wanted.replace(/^for\s+/i, ""));
    item = person ? await latestSalary(action, person) : undefined;
  }
  if (!item) return undefined;
  return {
    id: item.id,
    code: item.reference,
    name: item.employee_name ?? "",
    version: item.version,
    state: item.status,
    record: item,
    values: {},
    facts: [
      { field: "Salary", value: item.reference },
      { field: "Employee", value: shown(item.employee_name) },
      { field: "Structure", value: shown(item.title) },
      ...(item.amount ? [{ field: "Amount", value: `${item.currency_code ?? ""} ${money(item.amount)}`.trim() }] : []),
      {
        field: "Dates",
        value: `${item.effective_from ? readableDate(item.effective_from) : "—"}${item.effective_to ? ` to ${readableDate(item.effective_to)}` : " onwards"}`,
      },
      { field: "Status", value: salaryNames[item.status] ?? item.status },
    ],
  };
}

async function salaryReadBack(action: ActionContext, id: string): Promise<ReadBack | undefined> {
  // A salary's id comes with something to search by (its code, or the employee number for a new one):
  // "EMP-012::payroll-salary-…".
  const [search, salaryId] = id.includes("::") ? id.split("::") : [undefined, id];
  const workspace = await hr(action).getPayrollWorkspace(
    action.context,
    hrPayrollWorkspaceQuerySchema.parse({
      company_id: action.company,
      section: "salaries",
      month: firstOfMonth(await companyToday(action)),
      search: search ?? "",
      limit: 50,
    }),
  );
  const item = workspace.items.find((entry) => entry.id === salaryId);
  if (!item) return undefined;
  const me = action.context.actor.userId;
  return {
    name: item.employee_name ? `for ${item.employee_name}` : item.title,
    evidence: {
      source: "employee",
      record_id: item.employee_id ?? item.id,
      label: item.reference,
      detail:
        `Salary ${salaryNames[item.status] ?? item.status} · ${item.title}${item.amount ? ` · ${item.currency_code ?? ""} ${money(item.amount)}` : ""}`.slice(
          0,
          500,
        ),
    },
    facts: {
      state: item.status,
      mine: String(item.created_by === me),
      may_decide: String(item.created_by !== me && item.submitted_by !== me),
    },
    ...(item.status === "submitted" && (item.created_by === me || item.submitted_by === me)
      ? { note: "It is waiting for an independent Payroll approver." }
      : {}),
  };
}

const salaryAssign = employeeStep("salary", {
  label: "Assign salary",
  done: "Drafted salary",
  verbs: ["assign salary to", "set up salary for"],
  from: ["active", "probation", "confirmed"],
  permissions: ["hr.payroll.salary.read", "hr.payroll.salary.manage"],
  fields: salaryFields,
  follows: "salary",
  offer: (facts) => facts.salary === "none",
  notice: "The salary is saved as a draft: it is submitted next and approved by someone else before payroll uses it.",
  prepare: async (action) => {
    const structures = await activeStructures(action);
    return structures && !structures.length
      ? help(
          "There is no active salary structure in this company yet, so a salary can't be assigned. Set one up in HR › Payroll › Salary structures (with its pay components), then assign the salary.",
        )
      : undefined;
  },
  readBack: salaryReadBack,
  run: async (action, target, values, key) => {
    const hiring = hiringOf_(target);
    const current = hiring.salary && hiring.salary.status === "approved" ? hiring.salary : undefined;
    const saved = await hr(action).createPayrollRecord(
      action.context,
      createHrPayrollRecordSchema.parse({
        kind: "salary",
        company_id: action.company,
        employee_id: target.id,
        structure_id: valueOf(values, "structure"),
        currency_code: valueOf(values, "currency"),
        effective_from: valueOf(values, "effective_from"),
        effective_to: valueOf(values, "effective_to") ?? null,
        compensation_type: valueOf(values, "compensation_type"),
        payment_basis: valueOf(values, "payment_basis"),
        supersedes_id: current?.id ?? null,
        reason: valueOf(values, "reason") ?? "",
      }),
      key,
      randomUUID(),
    );
    return { id: `${target.code}::${saved.id}` };
  },
});

function salaryStep(
  id: "submit" | "approve" | "reject" | "cancel",
  options: {
    label: string;
    done: string;
    verbs: readonly string[];
    from: readonly string[];
    permission: string;
    reason?: { prompt: string; required: boolean };
    offer?: ActionDefinition["offer"];
    manual?: boolean;
    notice?: string;
  },
): ActionDefinition {
  return {
    id: `salary.${id}`,
    mode: "step",
    record: "salary",
    noun: "salary",
    label: options.label,
    done: options.done,
    verbs: options.verbs,
    from: options.from,
    example: "SLA-001",
    permissions: ["hr.payroll.salary.read", options.permission],
    private: true,
    fields: options.reason ? [decisionReason(options.reason.prompt, options.reason.required)] : [],
    ...(options.offer ? { offer: options.offer } : {}),
    ...(options.manual ? { manual: true } : {}),
    ...(options.notice ? { notice: options.notice } : {}),
    available: (sources) => Boolean(sources.people),
    load: loadSalary,
    missing: (identifier) =>
      `I couldn't find the salary "${identifier.trim()}". Use its code, such as SLA-001, or the employee's number.`,
    refused: () => "Payroll needs an independent approver: someone other than the person who drafted or submitted it.",
    async execute(action, values, key, target) {
      const item = target!.record as HrPayrollItem;
      await hr(action).actOnPayrollRecord(
        action.context,
        item.id,
        hrPayrollRecordActionSchema.parse({
          company_id: action.company,
          section: "salaries",
          expected_version: item.version,
          source_hash: item.source_hash,
          action: id,
          reason: valueOf(values, "reason") ?? "",
        }),
        key,
        randomUUID(),
      );
      return { id: `${item.reference}::${item.id}` };
    },
    readBack: salaryReadBack,
    expect: () => ({}),
  };
}

const salarySteps: ActionDefinition[] = [
  salaryStep("submit", {
    label: "Submit for approval",
    done: "Submitted",
    verbs: ["submit", "activate", "send"],
    from: ["draft"],
    permission: "hr.payroll.salary.manage",
    offer: (facts) => facts.mine === "true",
    notice: "Once submitted, someone other than you approves it before payroll uses it.",
  }),
  salaryStep("approve", {
    label: "Approve",
    done: "Approved",
    verbs: ["approve"],
    from: ["submitted"],
    permission: "hr.payroll.salary.approve",
    offer: (facts) => facts.may_decide === "true",
    reason: { prompt: "Any note with the approval? Skip if none.", required: false },
    notice:
      "Once approved, payroll uses this salary from its start date (an earlier approved salary ends the day before).",
  }),
  salaryStep("reject", {
    label: "Reject",
    done: "Rejected",
    verbs: ["reject", "decline"],
    from: ["submitted"],
    permission: "hr.payroll.salary.approve",
    offer: (facts) => facts.may_decide === "true",
    reason: { prompt: "Why is it rejected?", required: true },
    notice: "Payroll cancels a rejected salary; a fresh one can then be drafted.",
  }),
  salaryStep("cancel", {
    label: "Cancel",
    done: "Cancelled",
    verbs: ["cancel", "withdraw", "delete"],
    from: ["draft", "submitted"],
    permission: "hr.payroll.salary.manage",
    manual: true,
    reason: { prompt: "Why is it cancelled? Skip if you'd rather not say.", required: false },
  }),
];

export const hireActions: readonly ActionDefinition[] = [...employeeSteps, salaryAssign, ...salarySteps];
