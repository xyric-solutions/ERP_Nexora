import { describe, expect, it } from "vitest";
import type { AssistantAnswer } from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import { actionDefinition, type ActionSources } from "../../server/api/src/modules/assistant/actions/definitions.js";
import {
  confirmAction,
  continueAction,
  resumeRecord,
  startAction,
  type ActionRuntime,
} from "../../server/api/src/modules/assistant/actions/engine.js";
import { matchMoveRequest, matchStepRequest } from "../../server/api/src/modules/assistant/actions/requests.js";
import { aboutPeople } from "../../server/api/src/modules/assistant/privacy.js";
import { MemoryActions } from "./assistant-action-memory.js";

/**
 * Phase H (H3): moving an employee from the chat — a transfer, a promotion, a manager,
 * work-location or placement change — each HR's own request → decision, decided by someone
 * other than the requester, on the day it takes effect (today).
 */
const company = "company-a";
const today = "2026-12-04";
const conversationId = "7d1e2f3a-4b5c-4d6e-8f7a-9b0c1d2e3f4a";
const permissions = ["hr.employee.read", "hr.employee_assignment.change"];
const actor = (userId: string, granted = permissions): BankingActorContext =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId, permissions: granted },
  }) as unknown as BankingActorContext;
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });

type Kind = "transfer" | "promotion" | "manager" | "location" | "placement";
interface Request {
  kind: Kind;
  id: string;
  code: string | null;
  employee: string;
  status: "pending" | "approved" | "rejected";
  requestedBy: string;
  effective: string;
  input: Record<string, unknown>;
  decisionReason: string | null;
}

/** HR in memory: two hired employees, the masters and organisation, and every movement kind with HR's rules. */
function fakeHr(options: { started?: string; relationship?: boolean } = {}) {
  const units = [
    { id: "co", parent_id: null, type: "company", code: "CO", name: "Company", status: "active" },
    { id: "bu", parent_id: "co", type: "business_unit", code: "BU-001", name: "Operations", status: "active" },
    { id: "div", parent_id: "bu", type: "division", code: "DIV-001", name: "Head Office", status: "active" },
    { id: "lhr", parent_id: "div", type: "branch", code: "PRJ-001", name: "Lahore Branch", status: "active" },
    { id: "khi", parent_id: "div", type: "branch", code: "PRJ-002", name: "Karachi Branch", status: "active" },
    { id: "fin", parent_id: "lhr", type: "department", code: "DEPT-001", name: "Finance", status: "active" },
    { id: "sal", parent_id: "khi", type: "department", code: "DEPT-002", name: "Sales", status: "active" },
  ];
  const unitName = (id: string | null) => units.find((unit) => unit.id === id)?.name ?? "";
  const master = (type: string, id: string, code: string, name: string) => ({
    id,
    company_id: company,
    type,
    code,
    name,
    description: "",
    status: "active",
    configuration_key: null,
    configuration_value: null,
    payment_route: type === "cost_center" ? "payroll" : null,
    pay_cycle: type === "cost_center" ? "monthly" : null,
  });
  const masters = [
    master("job", "job-1", "JOB-001", "Accountant"),
    master("job", "job-2", "JOB-002", "Finance Manager"),
    master("designation", "dsg-1", "DSG-001", "Officer"),
    master("designation", "dsg-2", "DSG-002", "Senior Officer"),
    master("job_grade", "grd-1", "GRD-001", "Grade 1"),
    master("job_grade", "grd-2", "GRD-002", "Grade 2"),
    master("cost_center", "cc-1", "CC-001", "Finance"),
    master("work_location", "wl-1", "LOC-001", "Lahore Branch Office"),
    master("work_location", "wl-2", "LOC-002", "Karachi Branch Office"),
  ];
  const masterName = (id: unknown) => masters.find((entry) => entry.id === id)?.name ?? "";
  const people = [
    { id: "e-12", number: "EMP-012", name: "Ali Raza", status: "active" },
    { id: "e-20", number: "EMP-020", name: "Sara Khan", status: "active" },
  ];
  const assignment = {
    id: "asg-12",
    employee_id: "e-12",
    company_id: company,
    employment_relationship_id: options.relationship === false ? null : "rel-12",
    branch_id: "lhr",
    department_id: "fin",
    job_id: "job-1",
    designation_id: "dsg-1",
    job_grade_id: "grd-1",
    cost_center_id: "cc-1",
    work_location_id: "wl-1",
    employment_setup_id: null,
    reporting_manager_id: null as string | null,
    organization_placements: {
      business_unit_id: "bu",
      division_id: "div",
      branch_id: "lhr",
      department_id: "fin",
      warehouse_id: null,
    },
    designation: "Officer",
    job: "Accountant",
    job_grade: "Grade 1",
    employment_setup: null,
    work_location: "Lahore Branch Office",
    change_reason: "initial_appointment",
    assignment_status: options.relationship === false ? "legacy_compatibility" : "active",
    effective_from: options.started ?? "2026-01-01",
    effective_to: null,
    created_at: "2026-01-01T00:00:00.000Z",
  };
  const requests: Request[] = [];
  const calls: string[] = [];
  const person = (id: string) => people.find((entry) => entry.id === id)!;
  const summary = (entry: (typeof people)[number]) => ({
    id: entry.id,
    employee_number: entry.number,
    display_name: entry.name,
    work_email: "",
    status: entry.status,
    joined_on: "2025-12-01",
    company_id: company,
    branch_id: "lhr",
    branch: "Lahore Branch",
    department_id: "fin",
    department: "Finance",
    designation: "Officer",
  });
  const matching = (search?: string) =>
    people.filter((entry) => !search || `${entry.number} ${entry.name}`.toLowerCase().includes(search.toLowerCase()));
  const common = (request: Request) => ({
    id: request.id,
    employee_id: request.employee,
    employee_number: person(request.employee).number,
    employee_name: person(request.employee).name,
    company_id: company,
    relationship_id: "rel-12",
    source_assignment_id: "asg-12",
    effective_on: request.effective,
    requested_by: request.requestedBy,
    requested_at: `${request.effective}T09:00:00.000Z`,
    reason: (request.input.reason as string) || "Requested from HR.",
    status: request.status,
    decided_by: null,
    decided_at: null,
    decision_reason: request.decisionReason,
  });
  const review: Record<Kind, (request: Request) => Record<string, unknown>> = {
    transfer: (request) => ({
      ...common(request),
      code: request.code,
      source_branch: "Lahore Branch",
      source_department: "Finance",
      proposed_branch: unitName((request.input.branch_id as string) ?? null),
      proposed_department: unitName((request.input.department_id as string) ?? null),
      proposed_job: masterName(request.input.job_id),
      proposed_designation: masterName(request.input.designation_id),
      proposed_job_grade: masterName(request.input.job_grade_id),
      proposed_work_location: masterName(request.input.work_location_id),
    }),
    promotion: (request) => ({
      ...common(request),
      code: request.code,
      source_job: "Accountant",
      source_designation: "Officer",
      source_job_grade: "Grade 1",
      proposed_job: masterName(request.input.job_id),
      proposed_designation: masterName(request.input.designation_id),
      proposed_job_grade: masterName(request.input.job_grade_id),
    }),
    manager: (request) => ({
      ...common(request),
      current_reporting_manager_id: null,
      current_reporting_manager_name: null,
      proposed_reporting_manager_id: request.input.reporting_manager_id,
      proposed_reporting_manager_name: request.input.reporting_manager_id
        ? person(request.input.reporting_manager_id as string).name
        : null,
      clear_reporting_manager: request.input.clear_reporting_manager,
    }),
    location: (request) => ({
      ...common(request),
      current_work_location_id: "wl-1",
      current_work_location_name: "Lahore Branch Office",
      proposed_work_location_id: request.input.work_location_id,
      proposed_work_location_name: masterName(request.input.work_location_id),
      jurisdiction_ready: true,
    }),
    placement: (request) => ({
      ...common(request),
      current: assignment.organization_placements,
      proposed: request.input.proposed,
      current_names: { branch: "Lahore Branch", department: "Finance" },
      proposed_names: {
        branch: unitName((request.input.proposed as { branch_id: string }).branch_id),
        department: unitName((request.input.proposed as { department_id: string }).department_id),
      },
      hierarchy_ready: true,
    }),
  };
  const prefixes: Partial<Record<Kind, string>> = { transfer: "TRF", promotion: "PRM" };
  const create =
    (kind: Kind) => async (context: BankingActorContext, employeeId: string, input: Record<string, unknown>) => {
      calls.push(`${kind} ${JSON.stringify(input)}`);
      if (input.effective_on !== today) throw fail(409, "This movement currently requires today's effective date.");
      if (
        requests.some(
          (request) => request.kind === kind && request.employee === employeeId && request.status === "pending",
        )
      )
        throw fail(409, "A request is already pending for this assignment.");
      const count = requests.filter((request) => request.kind === kind).length + 1;
      const request: Request = {
        kind,
        id: `${kind}-${count}`,
        code: prefixes[kind] ? `${prefixes[kind]}-${String(count).padStart(3, "0")}` : null,
        employee: employeeId,
        status: "pending",
        requestedBy: context.actor.userId,
        effective: today,
        input,
        decisionReason: null,
      };
      requests.push(request);
      return {
        id: request.id,
        employee_id: employeeId,
        company_id: company,
        source_assignment_id: "asg-12",
        status: "pending",
      };
    };
  const list = (kind: Kind) => async (_context: unknown, query: { search?: string; status?: string }) => ({
    items: requests
      .filter((request) => request.kind === kind)
      .filter((request) => (query.status ?? "pending") === "all" || request.status === (query.status ?? "pending"))
      .filter(
        (request) =>
          !query.search || person(request.employee).number.toLowerCase().includes(query.search.toLowerCase()),
      )
      .map(review[kind]),
  });
  const get = (kind: Kind) => async (_context: unknown, _employeeId: string, id: string) => {
    const request = requests.find((entry) => entry.kind === kind && entry.id === id);
    if (!request) throw fail(404, "Not found.");
    return review[kind](request);
  };
  const decide =
    (kind: Kind) =>
    async (
      context: BankingActorContext,
      _employeeId: string,
      id: string,
      input: { decision: string; reason: string },
    ) => {
      const request = requests.find((entry) => entry.kind === kind && entry.id === id)!;
      calls.push(`${kind} ${input.decision} by ${context.actor.userId}`);
      if (request.requestedBy === context.actor.userId)
        throw fail(403, "The requester cannot decide their own request without an approved override.");
      if (request.effective !== today) throw fail(409, "This movement can only be decided on its effective date.");
      request.status = input.decision as Request["status"];
      request.decisionReason = input.reason || null;
      if (input.decision === "approved" && kind === "manager")
        assignment.reporting_manager_id = (request.input.reporting_manager_id as string | null) ?? null;
      return { id, status: request.status };
    };
  const hr = {
    listEmployeeDrafts: async () => ({ items: [] }),
    listEmployees: async (_c: unknown, query: { search?: string }) => ({ items: matching(query.search).map(summary) }),
    getEmployeeDraft: async () => {
      throw fail(404, "No draft.");
    },
    getEmployee: async (_c: unknown, id: string) => ({
      ...summary(person(id)),
      job_grade: "Grade 1",
      work_location: "Lahore Branch Office",
      reporting_manager: null,
    }),
    listEmployeeAssignments: async (_c: unknown, id: string) => ({ items: id === "e-12" ? [assignment] : [] }),
    listMasters: async (_c: unknown, query: { type: string }) => ({
      items: masters.filter((entry) => entry.type === query.type),
    }),
    listOrganizationUnits: async () => ({ items: units }),
    listEmployeeTransferRequests: list("transfer"),
    getEmployeeTransferRequest: get("transfer"),
    createEmployeeTransferRequest: create("transfer"),
    decideEmployeeTransferRequest: decide("transfer"),
    listEmployeePromotionRequests: list("promotion"),
    getEmployeePromotionRequest: get("promotion"),
    createEmployeePromotionRequest: create("promotion"),
    decideEmployeePromotionRequest: decide("promotion"),
    listEmployeeManagerChangeRequests: list("manager"),
    getEmployeeManagerChangeRequest: get("manager"),
    createEmployeeManagerChangeRequest: create("manager"),
    decideEmployeeManagerChangeRequest: decide("manager"),
    listEmployeeWorkLocationChangeRequests: list("location"),
    getEmployeeWorkLocationChangeRequest: get("location"),
    createEmployeeWorkLocationChangeRequest: create("location"),
    decideEmployeeWorkLocationChangeRequest: decide("location"),
    listEmployeeOrganizationPlacementChangeRequests: list("placement"),
    getEmployeeOrganizationPlacementChangeRequest: get("placement"),
    createEmployeeOrganizationPlacementChangeRequest: create("placement"),
    decideEmployeeOrganizationPlacementChangeRequest: decide("placement"),
  };
  return { hr, requests, calls, assignment };
}

const stores = new WeakMap<object, MemoryActions>();
function runtimeFor(people: object, context: BankingActorContext): ActionRuntime {
  if (!stores.has(people)) stores.set(people, new MemoryActions());
  return {
    action: { sources: { people } as unknown as ActionSources, context, company, today: async () => today },
    owner: { tenantId: "tenant-a", companyId: company, userId: context.actor.userId },
    conversationId,
    store: stores.get(people)!,
  };
}
const action = (answer: AssistantAnswer) => {
  if (answer.status !== "action") throw new Error(`Expected an action, got ${JSON.stringify(answer)}`);
  return answer.action;
};
const help = (answer: AssistantAnswer) => {
  if (answer.status !== "help") throw new Error(`Expected help, got ${JSON.stringify(answer)}`);
  return answer;
};
async function step(runtime: ActionRuntime, text: string, replies: string[] = []) {
  const matched = matchStepRequest(text);
  if (!matched || !("definition" in matched)) throw new Error(`Not a step: ${text}`);
  for (
    let open = await runtime.store.open(runtime.owner, conversationId);
    open;
    open = await runtime.store.open(runtime.owner, conversationId)
  )
    await runtime.store.update(runtime.owner, open, { state: "cancelled", asking: null });
  let last = await startAction(runtime, matched.definition, matched.request);
  for (const reply of replies) {
    const open = await runtime.store.open(runtime.owner, conversationId);
    if (!open) break;
    last = await continueAction(runtime, matched.definition, open, reply);
  }
  return { definition: matched.definition, answer: last };
}
async function run(runtime: ActionRuntime, text: string, replies: string[] = []) {
  const started = await step(runtime, text, replies);
  const pending = action(started.answer);
  expect(pending.state).toBe("awaiting_confirmation");
  return { ...started, pending, done: await confirmAction(runtime, started.definition, pending.id, pending.version) };
}

describe("movement phrasing (H3)", () => {
  it.each([
    ["Transfer EMP-012", "employee.transfer", "EMP-012"],
    ["transfer employee EMP-012 to Lahore Branch", "employee.transfer", "EMP-012"],
    ["Request a transfer for Ali Raza", "employee.transfer", "Ali Raza"],
    ["Transfer Ali Raza to the Karachi Branch", "employee.transfer", "Ali Raza"],
    ["Promote EMP-012", "employee.promote", "EMP-012"],
    ["promote Ali Raza to Senior Officer", "employee.promote", "Ali Raza"],
    ["Change the manager of EMP-012", "employee.change-manager", "EMP-012"],
    ["make EMP-020 the manager of EMP-012", "employee.change-manager", "EMP-012"],
    ["Change the work location of EMP-012 to Karachi Branch Office", "employee.change-work-location", "EMP-012"],
    ["relocate EMP-012 to Karachi Branch Office", "employee.change-work-location", "EMP-012"],
    ["Change the placement of EMP-012", "employee.change-placement", "EMP-012"],
    ["Approve TRF-001", "transfer.approve", "TRF-001"],
    ["reject PRM-002 because it is early", "promotion.reject", "PRM-002"],
    ["Approve the transfer for EMP-012", "transfer.approve", "EMP-012"],
    ["decline the promotion for Ali Raza", "promotion.reject", "Ali Raza"],
    ["approve manager change EMP-012", "manager-change.approve", "EMP-012"],
    ["Approve the work location change for EMP-012", "location-change.approve", "EMP-012"],
    ["approve placement change EMP-012", "placement-change.approve", "EMP-012"],
  ])("%s → %s", (text, id, identifier) => {
    const matched = matchStepRequest(text);
    expect(matched && "definition" in matched ? matched.definition.id : matched).toBe(id);
    expect(matched && "request" in matched ? matched.request.identifier : undefined).toBe(identifier);
  });

  it("keeps the details a request states", () => {
    const fields = (text: string) => {
      const matched = matchStepRequest(text);
      return matched && "request" in matched ? matched.request.fields : undefined;
    };
    expect(fields("promote Ali Raza to Senior Officer because of strong results")).toEqual({
      designation: "Senior Officer",
      reason: "of strong results",
    });
    expect(fields("make EMP-020 the manager of EMP-012")).toEqual({ manager: "EMP-020" });
    expect(fields("Transfer Ali Raza to the Karachi Branch")).toEqual({ branch_id: "Karachi Branch" });
  });

  it("asks who when nobody is named, and leaves banking and assets alone", () => {
    for (const [text, id] of [
      ["Transfer an employee", "employee.transfer"],
      ["promote an employee", "employee.promote"],
    ] as const) {
      const matched = matchStepRequest(text);
      expect(matched && "definition" in matched ? [matched.definition.id, matched.request] : matched).toEqual([id, {}]);
    }
    expect(matchStepRequest("Transfer Meezan Current to HBL Payroll")).toBeUndefined();
    expect(matchStepRequest("Transfer 1,000 from one bank account to another")).toBeUndefined();
    const bank = matchStepRequest("approve transfer BT-2026-00000012");
    expect(bank && "definition" in bank ? bank.definition.id : bank).toBe("bank-transfer.approve");
    // Phase FA (FA3): an asset transfer is an asset event, never an employee movement.
    const asset = matchStepRequest("Transfer asset FA-0001 to the Lahore office");
    expect(asset && "definition" in asset ? asset.definition.id : asset).toBe("asset-transfer.create");
    expect(matchMoveRequest("Promote employee EMP-0012")).toBeUndefined();
  });

  it("keeps every movement private", () => {
    for (const id of [
      "employee.transfer",
      "employee.promote",
      "employee.change-manager",
      "transfer.approve",
      "placement-change.reject",
    ])
      expect(actionDefinition(id)?.private).toBe(true);
    for (const text of [
      "Approve the transfer for Ali Raza",
      "change the manager of Ali Raza",
      "Change the work location of EMP-012",
      "Transfer employee Ali Raza",
      "Promote Ali Raza",
      "make Sara Khan the manager of Ali Raza",
    ])
      expect(aboutPeople(text)).toBe(true);
  });
});

describe("a transfer, requested by one person and decided by another (H3)", () => {
  it("asks for the new placement, marks what they have now, and keeps 'same' answers", async () => {
    const { hr, requests, calls } = fakeHr();
    const maker = runtimeFor(hr, actor("maker"));
    const checker = runtimeFor(hr, actor("checker"));

    const first = action((await step(maker, "transfer EMP-012")).answer);
    expect(first.prompt).toBe("Which project (HR branch) do they move to?");
    expect(first.choices?.map((choice) => choice.label)).toEqual([
      "PRJ-001 · Lahore Branch (current)",
      "PRJ-002 · Karachi Branch",
    ]);

    const made = await run(maker, "transfer EMP-012", [
      "PRJ-002",
      "DEPT-002",
      "same",
      "DSG-002",
      "same",
      "same",
      "LOC-002",
      "skip",
      "Branch expansion",
    ]);
    expect(made.pending.summary).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: "Project", value: "PRJ-002 · Karachi Branch" }),
        expect.objectContaining({ field: "Job", value: "JOB-001 · Accountant (current)" }),
        expect.objectContaining({ field: "Reporting manager", value: "None" }),
      ]),
    );
    expect(made.pending.prompt).toMatch(/from today, and someone other than you approves or rejects it today/);
    expect(made.done.state).toBe("completed");
    expect(made.done.message).toBe(
      "Requested a transfer TRF-001 for EMP-012 · Ali Raza. It is waiting for an independent HR approver: someone other than the person who requested it.",
    );
    expect(made.done.offers).toBeUndefined();
    expect(JSON.parse(calls[0]!.replace(/^transfer /, ""))).toEqual({
      company_id: company,
      source_assignment_id: "asg-12",
      branch_id: "khi",
      department_id: "sal",
      job_id: "job-1",
      designation_id: "dsg-2",
      job_grade_id: "grd-1",
      cost_center_id: "cc-1",
      work_location_id: "wl-2",
      effective_on: today,
      reason: "Branch expansion",
    });

    // Another transfer can't start while this one waits.
    expect(help((await step(maker, "transfer EMP-012")).answer).message).toBe(
      'A transfer for EMP-012 · Ali Raza is already waiting for a decision (TRF-001): Project: Lahore Branch → Karachi Branch · Department: Finance → Sales · Job: Accountant · Designation: Senior Officer · Grade: Grade 1 · Work location: Karachi Branch Office. Ask "approve the transfer for EMP-012" or "reject the transfer for EMP-012".',
    );

    // The requester can't approve it.
    const own = await run(maker, "approve TRF-001", ["skip"]);
    expect(own.done.state).toBe("failed");
    expect(own.done.message).toMatch(
      /HR needs an independent approver: someone other than the person who requested it/,
    );

    // The checker sees it waiting, with the buttons, and approves.
    const waiting = help(await resumeRecord(checker, "transfer", "TRF-001"));
    expect(waiting.message).toMatch(
      /^TRF-001 · transfer for EMP-012 · Ali Raza is waiting for a decision \(Employee: EMP-012 · Ali Raza · Change: Project: Lahore Branch → Karachi Branch/,
    );
    expect(waiting.choices).toEqual([
      { label: "Approve", value: "approve transfer TRF-001" },
      { label: "Reject", value: "reject transfer TRF-001" },
    ]);
    const approved = await run(checker, "approve transfer TRF-001", ["skip"]);
    expect(approved.done.state).toBe("completed");
    expect(approved.done.message).toBe("Approved transfer TRF-001 for EMP-012 · Ali Raza.");
    expect(requests[0]!.status).toBe("approved");
  });

  it("refuses a change that changes nothing", async () => {
    const { hr } = fakeHr();
    const maker = runtimeFor(hr, actor("maker"));
    const started = await step(maker, "change the work location of EMP-012", ["same", "skip"]);
    expect(action(started.answer).note).toBe("Nothing would change: every answer is what they have now.");
  });

  it("says plainly why a stale request can't be decided", async () => {
    const { hr, requests } = fakeHr();
    const maker = runtimeFor(hr, actor("maker"));
    const checker = runtimeFor(hr, actor("checker"));
    await run(maker, "promote EMP-012", ["JOB-002", "DSG-002", "GRD-002", "skip"]);
    requests[0]!.effective = "2026-12-03";
    expect(help((await step(checker, "approve PRM-001")).answer).message).toBe(
      "This promotion for EMP-012 · Ali Raza was for 3 Dec 2026, and HR decides a movement only on its effective date, so it can't be approved now. Request a new one for today instead.",
    );
  });

  it("says when the employee's assignment can't move yet", async () => {
    const started = fakeHr({ started: today });
    expect(help((await step(runtimeFor(started.hr, actor("maker")), "transfer EMP-012")).answer).message).toBe(
      "EMP-012 · Ali Raza's current assignment only started on 4 Dec 2026; HR moves an assignment from the day after it starts, so a transfer can be requested from tomorrow.",
    );
    const legacy = fakeHr({ relationship: false });
    expect(help((await step(runtimeFor(legacy.hr, actor("maker")), "promote EMP-012")).answer).message).toBe(
      "EMP-012 · Ali Raza has no current HR assignment from an approved hire, so HR can't request a promotion for them. Their placement is managed in HR's employee record.",
    );
  });

  it("needs permission to change assignments", async () => {
    const { hr } = fakeHr();
    const reader = runtimeFor(hr, actor("reader", ["hr.employee.read"]));
    const answer = await step(reader, "transfer EMP-012");
    expect(answer.answer.status).not.toBe("action");
  });
});

describe("the other movements (H3)", () => {
  it("promotes with the designation the request names", async () => {
    const { hr, calls } = fakeHr();
    const made = await run(runtimeFor(hr, actor("maker")), "promote Ali Raza to Senior Officer", [
      "JOB-002",
      "GRD-002",
      "Excellent year",
    ]);
    expect(made.done.message).toMatch(/^Requested a promotion PRM-001 for EMP-012 · Ali Raza\./);
    expect(JSON.parse(calls[0]!.replace(/^promotion /, ""))).toMatchObject({
      job_id: "job-2",
      designation_id: "dsg-2",
      job_grade_id: "grd-2",
      effective_on: today,
    });
  });

  it("changes the reporting manager, decided by the employee it is for", async () => {
    const { hr, assignment } = fakeHr();
    const maker = runtimeFor(hr, actor("maker"));
    const checker = runtimeFor(hr, actor("checker"));
    const made = await run(maker, "make EMP-020 the manager of EMP-012", ["skip"]);
    expect(made.pending.summary).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: "Reporting manager", value: "EMP-020 · Sara Khan" })]),
    );
    expect(made.done.message).toMatch(/^Requested a manager change for EMP-012 · Ali Raza\./);
    const decided = await run(checker, "approve manager change EMP-012", ["skip"]);
    expect(decided.done.message).toBe("Approved manager change EMP-012 · Ali Raza.");
    expect(assignment.reporting_manager_id).toBe("e-20");
  });

  it("offers 'No manager' to clear the reporting line, and never the employee themself", async () => {
    const { hr } = fakeHr();
    const started = action((await step(runtimeFor(hr, actor("maker")), "change the manager of EMP-012")).answer);
    expect(started.choices?.map((choice) => choice.label)).toEqual(["No manager", "EMP-020 · Sara Khan"]);
  });

  it("changes the work location, and the placement with its division and business unit", async () => {
    const { hr, calls } = fakeHr();
    const maker = runtimeFor(hr, actor("maker"));
    const moved = await run(maker, "relocate EMP-012 to Karachi Branch Office", ["skip"]);
    expect(moved.done.message).toMatch(/^Requested a work-location change for EMP-012 · Ali Raza\./);
    const placed = await run(maker, "change the placement of EMP-012", ["PRJ-002", "DEPT-002", "skip"]);
    expect(placed.done.message).toMatch(/^Requested a placement change for EMP-012 · Ali Raza\./);
    expect(JSON.parse(calls[1]!.replace(/^placement /, "")).proposed).toEqual({
      business_unit_id: "bu",
      division_id: "div",
      branch_id: "khi",
      department_id: "sal",
      warehouse_id: null,
    });
  });

  it("says how to move a hired employee once, when they are continued", async () => {
    const { hr } = fakeHr();
    const resumed = help(await resumeRecord(runtimeFor(hr, actor("maker")), "employee", "EMP-012"));
    expect(resumed.message).toContain(
      'To move them, ask "transfer EMP-012", "promote EMP-012", "change the manager of EMP-012", "change the work location of EMP-012" or "change the placement of EMP-012".',
    );
    expect(resumed.message.match(/To move them/g)).toHaveLength(1);
  });
});
