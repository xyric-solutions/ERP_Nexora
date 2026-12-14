import { randomUUID } from "node:crypto";
import {
  createHrEmployeeManagerChangeRequestSchema,
  createHrEmployeeOrganizationPlacementChangeRequestSchema,
  createHrEmployeePromotionRequestSchema,
  createHrEmployeeTransferRequestSchema,
  createHrEmployeeWorkLocationChangeRequestSchema,
  decideHrEmployeeManagerChangeRequestSchema,
  decideHrEmployeeOrganizationPlacementChangeRequestSchema,
  decideHrEmployeePromotionRequestSchema,
  decideHrEmployeeTransferRequestSchema,
  decideHrEmployeeWorkLocationChangeRequestSchema,
  hrEmployeeManagerChangeRequestDirectoryQuerySchema,
  hrEmployeeOrganizationPlacementChangeRequestDirectoryQuerySchema,
  hrEmployeePromotionRequestDirectoryQuerySchema,
  hrEmployeeTransferRequestDirectoryQuerySchema,
  hrEmployeeWorkLocationChangeRequestDirectoryQuerySchema,
  type HrEmployeeAssignmentDirectory,
} from "@nexora/contracts";
import {
  companyToday,
  readableDate,
  recordField,
  valueOf,
  type ActionContext,
  type ActionDefinition,
  type ActionField,
  type ActionTarget,
  type FieldValues,
  type ReadBack,
  type RecordChoice,
} from "./fields.js";
import {
  decisionReason,
  employeeStep,
  findPeople,
  findPerson,
  hiredStages,
  hr,
  loadEmployee,
  masterChoices,
  tolerant,
  unitChoice,
  unitMatches,
  unitsOf,
  within,
  type Hiring,
  type MasterType,
  type Unit,
} from "./hr-hire.js";

/**
 * Employee movements from the chat (assistant plan, Phase H, H3): a transfer, a promotion, a
 * manager change, a work-location change and an organisation-placement change. Each is HR's
 * own request → decision: the request is made on the employee, then someone other than the
 * requester approves or rejects it. HR applies a movement on its effective date, which is
 * always today, and decides it only on that date; the assistant says so rather than asking.
 * Everything here is about people: the definitions are private and never reach Gemini.
 */

type Assignment = HrEmployeeAssignmentDirectory["items"][number];
/** An employee about to move: where hiring has got to, and the assignment that moves. */
interface Mover extends Hiring {
  assignment?: Assignment | undefined;
}
type Kind = "transfer" | "promotion" | "manager-change" | "location-change" | "placement-change";

/** One movement request as HR lists it, whichever its kind. */
interface Movement {
  kind: Kind;
  id: string;
  employee_id: string;
  employee_number: string;
  employee_name: string;
  code: string | null;
  status: "pending" | "approved" | "rejected";
  effective_on: string;
  requested_by: string;
  requested_at: string;
  reason: string;
  decision_reason: string | null;
  self_decision_requires_override?: boolean | undefined;
  super_admin_override_allowed?: boolean | undefined;
  /** What the request changes, in words. */
  change: string;
}

const arrow = (from: string | null | undefined, to: string | null | undefined) =>
  from && from === to ? `${to} (unchanged)` : `${from || "—"} → ${to || "—"}`;

/** How each kind is listed, read, decided and described, through HR's own repository methods. */
const kinds: Record<
  Kind,
  {
    noun: string;
    article: string;
    prefix?: string;
    /** Pending requests for a search; with `every`, decided ones too (where HR lists them). */
    list(action: ActionContext, search: string, every: boolean): Promise<Movement[]>;
    get(action: ActionContext, employeeId: string, id: string): Promise<Movement>;
    decide(
      action: ActionContext,
      employeeId: string,
      id: string,
      decision: "approved" | "rejected",
      reason: string,
      key: string,
    ): Promise<unknown>;
  }
> = {
  transfer: {
    noun: "transfer",
    article: "a transfer",
    prefix: "TRF",
    list: async (action, search, every) =>
      (
        await hr(action).listEmployeeTransferRequests(
          action.context,
          hrEmployeeTransferRequestDirectoryQuerySchema.parse({
            company_id: action.company,
            ...(search ? { search } : {}),
            status: every ? "all" : "pending",
            limit: 100,
          }),
        )
      ).items.map(transferOf),
    get: async (action, employeeId, id) =>
      transferOf(await hr(action).getEmployeeTransferRequest(action.context, employeeId, id)),
    decide: (action, employeeId, id, decision, reason, key) =>
      hr(action).decideEmployeeTransferRequest(
        action.context,
        employeeId,
        id,
        decideHrEmployeeTransferRequestSchema.parse({ decision, reason }),
        key,
        randomUUID(),
      ),
  },
  promotion: {
    noun: "promotion",
    article: "a promotion",
    prefix: "PRM",
    list: async (action, search, every) =>
      (
        await hr(action).listEmployeePromotionRequests(
          action.context,
          hrEmployeePromotionRequestDirectoryQuerySchema.parse({
            company_id: action.company,
            ...(search ? { search } : {}),
            status: every ? "all" : "pending",
            limit: 100,
          }),
        )
      ).items.map(promotionOf),
    get: async (action, employeeId, id) =>
      promotionOf(await hr(action).getEmployeePromotionRequest(action.context, employeeId, id)),
    decide: (action, employeeId, id, decision, reason, key) =>
      hr(action).decideEmployeePromotionRequest(
        action.context,
        employeeId,
        id,
        decideHrEmployeePromotionRequestSchema.parse({ decision, reason }),
        key,
        randomUUID(),
      ),
  },
  "manager-change": {
    noun: "manager change",
    article: "a manager change",
    list: async (action, search) =>
      (
        await hr(action).listEmployeeManagerChangeRequests(
          action.context,
          hrEmployeeManagerChangeRequestDirectoryQuerySchema.parse({
            company_id: action.company,
            ...(search ? { search } : {}),
            limit: 100,
          }),
        )
      ).items.map(managerChangeOf),
    get: async (action, employeeId, id) =>
      managerChangeOf(await hr(action).getEmployeeManagerChangeRequest(action.context, employeeId, id)),
    decide: (action, employeeId, id, decision, reason, key) =>
      hr(action).decideEmployeeManagerChangeRequest(
        action.context,
        employeeId,
        id,
        decideHrEmployeeManagerChangeRequestSchema.parse({ decision, reason }),
        key,
        randomUUID(),
      ),
  },
  "location-change": {
    noun: "location change",
    article: "a work-location change",
    list: async (action, search) =>
      (
        await hr(action).listEmployeeWorkLocationChangeRequests(
          action.context,
          hrEmployeeWorkLocationChangeRequestDirectoryQuerySchema.parse({
            company_id: action.company,
            ...(search ? { search } : {}),
            limit: 100,
          }),
        )
      ).items.map(locationChangeOf),
    get: async (action, employeeId, id) =>
      locationChangeOf(await hr(action).getEmployeeWorkLocationChangeRequest(action.context, employeeId, id)),
    decide: (action, employeeId, id, decision, reason, key) =>
      hr(action).decideEmployeeWorkLocationChangeRequest(
        action.context,
        employeeId,
        id,
        decideHrEmployeeWorkLocationChangeRequestSchema.parse({ decision, reason }),
        key,
        randomUUID(),
      ),
  },
  "placement-change": {
    noun: "placement change",
    article: "a placement change",
    list: async (action, search) =>
      (
        await hr(action).listEmployeeOrganizationPlacementChangeRequests(
          action.context,
          hrEmployeeOrganizationPlacementChangeRequestDirectoryQuerySchema.parse({
            company_id: action.company,
            ...(search ? { search } : {}),
            limit: 100,
          }),
        )
      ).items.map(placementChangeOf),
    get: async (action, employeeId, id) =>
      placementChangeOf(await hr(action).getEmployeeOrganizationPlacementChangeRequest(action.context, employeeId, id)),
    decide: (action, employeeId, id, decision, reason, key) =>
      hr(action).decideEmployeeOrganizationPlacementChangeRequest(
        action.context,
        employeeId,
        id,
        decideHrEmployeeOrganizationPlacementChangeRequestSchema.parse({ decision, reason }),
        key,
        randomUUID(),
      ),
  },
};

type Review<K extends keyof People> = Awaited<ReturnType<People[K]>>;
type People = NonNullable<ActionContext["sources"]["people"]>;

function base(kind: Kind, review: Review<"getEmployeeTransferRequest"> | Review<"getEmployeeManagerChangeRequest">) {
  return {
    kind,
    id: review.id,
    employee_id: review.employee_id,
    employee_number: review.employee_number,
    employee_name: review.employee_name.replace(/\s+/g, " ").trim(),
    status: review.status,
    effective_on: review.effective_on,
    requested_by: review.requested_by,
    requested_at: review.requested_at,
    reason: review.reason,
    decision_reason: review.decision_reason,
    self_decision_requires_override: review.self_decision_requires_override,
    super_admin_override_allowed: review.super_admin_override_allowed,
  };
}
function transferOf(review: Review<"getEmployeeTransferRequest">): Movement {
  return {
    ...base("transfer", review),
    code: review.code,
    change: [
      `Project: ${arrow(review.source_branch, review.proposed_branch)}`,
      `Department: ${arrow(review.source_department, review.proposed_department)}`,
      `Job: ${review.proposed_job}`,
      `Designation: ${review.proposed_designation}`,
      `Grade: ${review.proposed_job_grade}`,
      `Work location: ${review.proposed_work_location}`,
    ].join(" · "),
  };
}
function promotionOf(review: Review<"getEmployeePromotionRequest">): Movement {
  return {
    ...base("promotion", review as never),
    code: review.code,
    change: [
      `Job: ${arrow(review.source_job, review.proposed_job)}`,
      `Designation: ${arrow(review.source_designation, review.proposed_designation)}`,
      `Grade: ${arrow(review.source_job_grade, review.proposed_job_grade)}`,
    ].join(" · "),
  };
}
function managerChangeOf(review: Review<"getEmployeeManagerChangeRequest">): Movement {
  return {
    ...base("manager-change", review),
    code: null,
    change: `Manager: ${arrow(
      review.current_reporting_manager_name?.replace(/\s+/g, " ").trim() ?? "None",
      review.clear_reporting_manager
        ? "None"
        : (review.proposed_reporting_manager_name?.replace(/\s+/g, " ").trim() ?? "—"),
    )}`,
  };
}
function locationChangeOf(review: Review<"getEmployeeWorkLocationChangeRequest">): Movement {
  return {
    ...base("location-change", review as never),
    code: null,
    change: `Work location: ${arrow(review.current_work_location_name, review.proposed_work_location_name)}${
      review.jurisdiction_ready ? "" : " (its payroll jurisdiction isn't ready yet)"
    }`,
  };
}
function placementChangeOf(review: Review<"getEmployeeOrganizationPlacementChangeRequest">): Movement {
  const names = (side: Record<string, string>) => [side.branch, side.department].filter(Boolean).join(" · ");
  return {
    ...base("placement-change", review as never),
    code: null,
    change: `Placement: ${arrow(names(review.current_names), names(review.proposed_names))}${
      review.hierarchy_ready ? "" : " (the organisation hierarchy isn't complete yet)"
    }`,
  };
}

// ——— The employee who moves ———

const mover = (target: ActionTarget) => target.record as Mover;
const isCurrent = (assignment: Assignment, today: string) =>
  (assignment.assignment_status === "active" || assignment.assignment_status === "legacy_compatibility") &&
  assignment.effective_from <= today &&
  (!assignment.effective_to || assignment.effective_to >= today);

/** The employee with their current assignment (the one a movement starts from). */
async function loadMover(action: ActionContext, identifier: string): Promise<ActionTarget | undefined> {
  const target = await loadEmployee(action, identifier);
  if (!target || !hiredStages.includes(target.state ?? "")) return target;
  const [assignments, today] = await Promise.all([
    tolerant(() => hr(action).listEmployeeAssignments(action.context, target.id)),
    companyToday(action),
  ]);
  const assignment = assignments?.items.find((item) => isCurrent(item, today));
  return { ...target, record: { ...(target.record as Hiring), assignment } satisfies Mover };
}

/** The current placement, as hidden answers a field marks "(current)" and "same" keeps. */
function currentPlacement(target: ActionTarget): FieldValues {
  const assignment = mover(target).assignment;
  if (!assignment) return {};
  const known: [string, string | null][] = [
    ["_branch_id", assignment.branch_id],
    ["_department_id", assignment.department_id],
    ["_job", assignment.job_id],
    ["_designation", assignment.designation_id],
    ["_grade", assignment.job_grade_id],
    ["_cost_centre", assignment.cost_center_id],
    ["_work_location", assignment.work_location_id],
    ["_manager", assignment.reporting_manager_id],
  ];
  return Object.fromEntries(
    known.filter(([, value]) => value).map(([key, value]) => [key, { value: value!, display: value! }]),
  );
}

/** A choice of a record where the employee's current one is marked, and "same" keeps it. */
function keeping(
  key: string,
  label: string,
  prompt: string,
  find: (action: ActionContext, search: string, scope: { values: FieldValues }) => Promise<RecordChoice[]>,
  noun: string,
): ActionField {
  const field = recordField(
    key,
    label,
    prompt,
    async (action, search, scope) => {
      const current = scope.values[`_${key}`]?.value;
      const found = await find(action, search, scope);
      return [
        ...found
          .filter((choice) => choice.value === current)
          .map((choice) => ({ ...choice, label: `${choice.label} (current)` })),
        ...found.filter((choice) => choice.value !== current),
      ];
    },
    { noun },
  );
  return {
    ...field,
    async parse(text, action, scope) {
      if (/^(?:same|keep(?: (?:it|the current one|current))?|current|no change|unchanged|as is)$/i.test(text.trim())) {
        const current = scope.values[`_${key}`]?.value;
        if (current) {
          const choice = (await find(action, "", scope)).find((entry) => entry.value === current);
          if (choice) return { value: choice.value, display: `${choice.label} (current)` };
        }
      }
      return field.parse(text, action, scope);
    },
  };
}

const master = (type: MasterType) => (action: ActionContext, search: string) => masterChoices(action, type, search);
const projects = async (action: ActionContext, search: string) =>
  (await unitsOf(action))
    .filter((unit) => unit.type === "branch" && unit.status === "active")
    .filter(unitMatches(search))
    .map(unitChoice);
const departments = async (action: ActionContext, search: string, scope: { values: FieldValues }) => {
  const all = await unitsOf(action);
  const branch = scope.values.branch_id?.value;
  return all
    .filter((unit) => unit.type === "department" && unit.status === "active" && (!branch || within(all, unit, branch)))
    .filter(unitMatches(search))
    .map(unitChoice);
};

const projectField = keeping("branch_id", "Project", "Which project (HR branch) do they move to?", projects, "project");
const departmentField = keeping("department_id", "Department", "Which department?", departments, "department");
const jobField = keeping("job", "Job", "Which approved job?", master("job"), "job");
const designationField = keeping(
  "designation",
  "Designation",
  "What is the new designation?",
  master("designation"),
  "designation",
);
const gradeField = keeping("grade", "Job grade", "Which job grade?", master("job_grade"), "job grade");
const costCentreField = keeping(
  "cost_centre",
  "Cost centre",
  "Which cost centre? (It sets how they are paid and the pay cycle.)",
  master("cost_center"),
  "cost centre",
);
const workLocationField = keeping(
  "work_location",
  "Work location",
  "Where will they work?",
  master("work_location"),
  "work location",
);
const managerField = (required: boolean): ActionField => ({
  ...keeping(
    "manager",
    "Reporting manager",
    required
      ? 'Who will they report to? Choose "No manager" to clear it.'
      : "Who will they report to? Skip for no manager.",
    async (action, search, scope) => {
      const self = scope.values._self?.value;
      const people = (await findPeople(action, search))
        .filter((person) => hiredStages.includes(person.status) && person.id !== self)
        .map((person) => ({
          value: person.id,
          code: person.number,
          name: person.name,
          label: `${person.number} · ${person.name}`,
        }));
      return required && (!search || /^no(?:ne| manager)?$/i.test(search))
        ? [{ value: "none", code: "none", name: "No manager", label: "No manager" }, ...people]
        : people;
    },
    "employee",
  ),
  required,
  ...(required ? {} : { skipped: "None" }),
});
const reasonField = decisionReason("Why is it requested? Skip to use HR's standard text.", false);

function moverValues(target: ActionTarget): FieldValues {
  return { ...currentPlacement(target), _self: { value: target.id, display: target.code } };
}

/** Why a movement can't start from this employee now: no assignment that can move, or one already pending. */
function moverReady(kind: Kind) {
  return async (action: ActionContext, target: ActionTarget) => {
    const assignment = mover(target).assignment;
    const today = await companyToday(action);
    if (!assignment || assignment.assignment_status !== "active" || !assignment.employment_relationship_id)
      return `${target.code} · ${target.name} has no current HR assignment from an approved hire, so HR can't request ${kinds[kind].article} for them. Their placement is managed in HR's employee record.`;
    if (assignment.effective_from >= today)
      return `${target.code} · ${target.name}'s current assignment only started on ${readableDate(assignment.effective_from)}; HR moves an assignment from the day after it starts, so ${kinds[kind].article} can be requested from tomorrow.`;
    const waiting = (await tolerant(() => kinds[kind].list(action, target.code, false)))?.find(
      (item) => item.employee_id === target.id && item.status === "pending",
    );
    if (waiting)
      return `${kinds[kind].article.replace(/^a /, "A ").replace(/^an /, "An ")} for ${target.code} · ${target.name} is already waiting for a decision${waiting.code ? ` (${waiting.code})` : ""}: ${waiting.change}. Ask "approve the ${kinds[kind].noun} for ${target.code}" or "reject the ${kinds[kind].noun} for ${target.code}".`;
    return undefined;
  };
}

const unchanged = (values: FieldValues, keys: readonly string[]) =>
  keys.every((key) => (values[key]?.value ?? null) === (values[`_${key}`]?.value ?? null));

const todayNotice = (kind: Kind) =>
  `HR applies ${kinds[kind].article} from today, and someone other than you approves or rejects it today: a request left until tomorrow can't be decided.`;

async function movementReadBack(action: ActionContext, id: string, kind: Kind): Promise<ReadBack | undefined> {
  const [employeeId, requestId] = id.split("::") as [string, string];
  const item = await tolerant(() => kinds[kind].get(action, employeeId, requestId));
  if (!item) return undefined;
  const me = action.context.actor.userId;
  const mayDecide =
    (item.requested_by !== me && !item.self_decision_requires_override) || Boolean(item.super_admin_override_allowed);
  return {
    // "Requested a transfer TRF-001 for EMP-012 · Ali Raza"; without a code, "… for EMP-012 · Ali Raza".
    name: item.code ? `for ${item.employee_number} · ${item.employee_name}` : `· ${item.employee_name}`,
    evidence: {
      source: "employee",
      record_id: item.employee_id,
      label: item.code ?? item.employee_number,
      detail:
        `${kinds[kind].noun[0]!.toUpperCase()}${kinds[kind].noun.slice(1)} ${item.status} · ${item.change} · effective ${readableDate(item.effective_on)}`.slice(
          0,
          500,
        ),
    },
    facts: { state: item.status, may_decide: String(mayDecide) },
    ...(item.status === "pending" && !mayDecide
      ? { note: "It is waiting for an independent HR approver: someone other than the person who requested it." }
      : {}),
  };
}

async function proposedPlacement(action: ActionContext, values: FieldValues, assignment: Assignment) {
  const all = await unitsOf(action);
  const byId = new Map(all.map((unit) => [unit.id, unit]));
  const branch = valueOf(values, "branch_id") ?? null;
  const department = valueOf(values, "department_id") ?? null;
  const above = (start: string | null, type: string) => {
    for (let unit: Unit | undefined = start ? byId.get(start) : undefined, depth = 0; unit && depth < 50; depth++) {
      if (unit.type === type) return unit.id;
      unit = unit.parent_id ? byId.get(unit.parent_id) : undefined;
    }
    return undefined;
  };
  const current = assignment.organization_placements;
  return {
    business_unit_id: above(branch ?? department, "business_unit") ?? current.business_unit_id,
    division_id: above(branch ?? department, "division") ?? current.division_id,
    branch_id: branch,
    department_id: department,
    warehouse_id: current.warehouse_id,
  };
}

function moveStep(
  id: string,
  kind: Kind,
  options: {
    label: string;
    done: string;
    verbs: readonly string[];
    fields: readonly ActionField[];
    compared: readonly string[];
    manualHint?: ActionDefinition["manualHint"];
    hintCovers?: readonly string[];
    send(
      action: ActionContext,
      target: ActionTarget,
      values: FieldValues,
      today: string,
      key: string,
    ): Promise<{ id: string }>;
  },
): ActionDefinition {
  const step = employeeStep(id, {
    label: options.label,
    done: options.done,
    verbs: options.verbs,
    from: hiredStages,
    permissions: ["hr.employee_assignment.change"],
    fields: options.fields,
    follows: kind,
    manual: true,
    ...(options.manualHint ? { manualHint: options.manualHint } : { manualHint: () => "" }),
    ...(options.hintCovers ? { hintCovers: options.hintCovers } : {}),
    notice: todayNotice(kind),
    load: loadMover,
    given: moverValues,
    ready: moverReady(kind),
    problem: (values) =>
      unchanged(values, options.compared) ? "Nothing would change: every answer is what they have now." : undefined,
    readBack: (action, saved) => movementReadBack(action, saved, kind),
    run: async (action, target, values, key) => options.send(action, target, values, await companyToday(action), key),
  });
  return step;
}

const assignmentOf = (target: ActionTarget) => mover(target).assignment!;
const reasonOf = (values: FieldValues) => valueOf(values, "reason") ?? "";

const moveSteps: ActionDefinition[] = [
  moveStep("transfer", "transfer", {
    label: "Request a transfer",
    done: "Requested a transfer",
    verbs: ["transfer"],
    fields: [
      projectField,
      departmentField,
      jobField,
      designationField,
      gradeField,
      costCentreField,
      workLocationField,
      managerField(false),
      reasonField,
    ],
    compared: ["branch_id", "department_id", "job", "designation", "grade", "cost_centre", "work_location", "manager"],
    manualHint: (code) =>
      `To move them, ask "transfer ${code}", "promote ${code}", "change the manager of ${code}", "change the work location of ${code}" or "change the placement of ${code}".`,
    hintCovers: [
      "employee.promote",
      "employee.change-manager",
      "employee.change-work-location",
      "employee.change-placement",
    ],
    send: async (action, target, values, today, key) => {
      const saved = await hr(action).createEmployeeTransferRequest(
        action.context,
        target.id,
        createHrEmployeeTransferRequestSchema.parse({
          company_id: action.company,
          source_assignment_id: assignmentOf(target).id,
          ...(valueOf(values, "branch_id") ? { branch_id: valueOf(values, "branch_id") } : {}),
          ...(valueOf(values, "department_id") ? { department_id: valueOf(values, "department_id") } : {}),
          job_id: valueOf(values, "job"),
          designation_id: valueOf(values, "designation"),
          job_grade_id: valueOf(values, "grade"),
          cost_center_id: valueOf(values, "cost_centre"),
          work_location_id: valueOf(values, "work_location"),
          ...(valueOf(values, "manager") ? { reporting_manager_id: valueOf(values, "manager") } : {}),
          effective_on: today,
          reason: reasonOf(values),
        }),
        key,
        randomUUID(),
      );
      return { id: `${target.id}::${saved.id}` };
    },
  }),
  moveStep("promote", "promotion", {
    label: "Request a promotion",
    done: "Requested a promotion",
    verbs: ["promote"],
    fields: [jobField, designationField, gradeField, reasonField],
    compared: ["job", "designation", "grade"],
    send: async (action, target, values, today, key) => {
      const saved = await hr(action).createEmployeePromotionRequest(
        action.context,
        target.id,
        createHrEmployeePromotionRequestSchema.parse({
          company_id: action.company,
          source_assignment_id: assignmentOf(target).id,
          job_id: valueOf(values, "job"),
          designation_id: valueOf(values, "designation"),
          job_grade_id: valueOf(values, "grade"),
          effective_on: today,
          reason: reasonOf(values),
        }),
        key,
        randomUUID(),
      );
      return { id: `${target.id}::${saved.id}` };
    },
  }),
  moveStep("change-manager", "manager-change", {
    label: "Request a manager change",
    done: "Requested a manager change for",
    verbs: ["change the manager of"],
    fields: [managerField(true), reasonField],
    compared: ["manager"],
    send: async (action, target, values, today, key) => {
      const manager = valueOf(values, "manager");
      const clear = !manager || manager === "none";
      const saved = await hr(action).createEmployeeManagerChangeRequest(
        action.context,
        target.id,
        createHrEmployeeManagerChangeRequestSchema.parse({
          company_id: action.company,
          source_assignment_id: assignmentOf(target).id,
          reporting_manager_id: clear ? null : manager,
          clear_reporting_manager: clear,
          effective_on: today,
          reason: reasonOf(values),
        }),
        key,
        randomUUID(),
      );
      return { id: `${target.id}::${saved.id}` };
    },
  }),
  moveStep("change-work-location", "location-change", {
    label: "Request a work-location change",
    done: "Requested a work-location change for",
    verbs: ["change the work location of"],
    fields: [workLocationField, reasonField],
    compared: ["work_location"],
    send: async (action, target, values, today, key) => {
      const saved = await hr(action).createEmployeeWorkLocationChangeRequest(
        action.context,
        target.id,
        createHrEmployeeWorkLocationChangeRequestSchema.parse({
          company_id: action.company,
          source_assignment_id: assignmentOf(target).id,
          work_location_id: valueOf(values, "work_location"),
          effective_on: today,
          reason: reasonOf(values),
        }),
        key,
        randomUUID(),
      );
      return { id: `${target.id}::${saved.id}` };
    },
  }),
  moveStep("change-placement", "placement-change", {
    label: "Request a placement change",
    done: "Requested a placement change for",
    verbs: ["change the placement of"],
    fields: [projectField, departmentField, reasonField],
    compared: ["branch_id", "department_id"],
    send: async (action, target, values, today, key) => {
      const saved = await hr(action).createEmployeeOrganizationPlacementChangeRequest(
        action.context,
        target.id,
        createHrEmployeeOrganizationPlacementChangeRequestSchema.parse({
          company_id: action.company,
          source_assignment_id: assignmentOf(target).id,
          proposed: await proposedPlacement(action, values, assignmentOf(target)),
          effective_on: today,
          reason: reasonOf(values),
        }),
        key,
        randomUUID(),
      );
      return { id: `${target.id}::${saved.id}` };
    },
  }),
];

// ——— Deciding a movement ———

const codeOf = (kind: Kind) => (kinds[kind].prefix ? new RegExp(`^${kinds[kind].prefix}-\\d{3,10}$`, "i") : undefined);

/** A movement named by its code (TRF-003, PRM-001) or by the employee it is for (pending first). */
async function loadMovement(action: ActionContext, kind: Kind, identifier: string): Promise<ActionTarget | undefined> {
  const wanted = identifier.trim().replace(/^(?:for|of)\s+/i, "");
  const code = codeOf(kind);
  let item: Movement | undefined;
  if (code?.test(wanted)) {
    item = (await kinds[kind].list(action, "", true)).find(
      (entry) => entry.code?.toLowerCase() === wanted.toLowerCase(),
    );
  } else {
    const person = await findPerson(action, wanted);
    if (!person) return undefined;
    const items = (await kinds[kind].list(action, person.number, Boolean(code))).filter(
      (entry) => entry.employee_id === person.id,
    );
    item =
      items.find((entry) => entry.status === "pending") ??
      [...items].sort((a, b) => b.requested_at.localeCompare(a.requested_at))[0];
  }
  if (!item) return undefined;
  return {
    // HR reads a movement by its employee and its own id; the read-back takes both.
    id: `${item.employee_id}::${item.id}`,
    code: item.code ?? item.employee_number,
    name: item.code
      ? `${kinds[kind].noun} for ${item.employee_number} · ${item.employee_name}`
      : `${kinds[kind].noun} for ${item.employee_name}`,
    version: 1,
    state: item.status,
    record: item,
    values: {},
    facts: [
      { field: "Employee", value: `${item.employee_number} · ${item.employee_name}` },
      { field: "Change", value: item.change },
      { field: "Effective", value: readableDate(item.effective_on) },
      { field: "Reason", value: item.reason },
      ...(item.decision_reason ? [{ field: "Decision note", value: item.decision_reason }] : []),
    ],
  };
}

const statePhrases: Record<string, string> = {
  pending: "is waiting for a decision",
  approved: "has been approved",
  rejected: "has been rejected",
};

function decisionStep(kind: Kind, decision: "approve" | "reject"): ActionDefinition {
  const approving = decision === "approve";
  const noun = kinds[kind].noun;
  return {
    id: `${kind}.${decision}`,
    mode: "step",
    record: kind,
    noun,
    label: approving ? "Approve" : "Reject",
    done: approving ? "Approved" : "Rejected",
    verbs: approving ? ["approve"] : ["reject", "decline"],
    // HR approves a rejected transfer or promotion again (re-approval); only a pending one is rejected.
    from: approving && kinds[kind].prefix ? ["pending", "rejected"] : ["pending"],
    example: kinds[kind].prefix ? `${kinds[kind].prefix}-001` : "EMP-012",
    permissions: ["hr.employee.read", "hr.employee_assignment.change"],
    private: true,
    fields: [
      decisionReason(
        approving ? "Any note with the approval? Skip if none." : `Why is the ${noun} rejected?`,
        !approving,
      ),
    ],
    offer: (facts) => facts.may_decide === "true" && facts.state === "pending",
    notice: approving
      ? `Once approved, HR ends the current assignment yesterday and the new one applies from today.`
      : `A rejected ${noun} leaves the current assignment as it is.`,
    available: (sources) => Boolean(sources.people),
    load: (action, identifier) => loadMovement(action, kind, identifier),
    missing: (identifier) =>
      `I couldn't find ${kinds[kind].article} "${identifier.trim().replace(/^(?:for|of)\s+/i, "")}"${
        kinds[kind].prefix ? "" : " waiting for a decision"
      }. Name it by ${kinds[kind].prefix ? `its code, such as ${kinds[kind].prefix}-001, or ` : ""}the employee's number, such as EMP-012.`,
    ready: async (action, target) => {
      const item = target.record as Movement;
      const today = await companyToday(action);
      return item.effective_on !== today
        ? `This ${noun} for ${item.employee_number} · ${item.employee_name} was for ${readableDate(item.effective_on)}, and HR decides a movement only on its effective date, so it can't be ${approving ? "approved" : "rejected"} now. Request a new one for today instead.`
        : undefined;
    },
    refused: () =>
      "HR needs an independent approver: someone other than the person who requested it, with permission to change employee assignments.",
    stateLabel: (state) => statePhrases[state],
    async execute(action, values, key, target) {
      const item = target!.record as Movement;
      await kinds[kind].decide(
        action,
        item.employee_id,
        item.id,
        approving ? "approved" : "rejected",
        valueOf(values, "reason") ?? "",
        key,
      );
      return { id: `${item.employee_id}::${item.id}` };
    },
    readBack: (action, id) => movementReadBack(action, id, kind),
    expect: () => ({}),
  };
}

const decisionSteps: ActionDefinition[] = (
  ["transfer", "promotion", "manager-change", "location-change", "placement-change"] as const
).flatMap((kind) => [decisionStep(kind, "approve"), decisionStep(kind, "reject")]);

export const movementActions: readonly ActionDefinition[] = [...moveSteps, ...decisionSteps];
