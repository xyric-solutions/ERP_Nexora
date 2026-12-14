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
import {
  matchActionRequest,
  matchResumeRequest,
  matchStepRequest,
} from "../../server/api/src/modules/assistant/actions/requests.js";
import { aboutPeople } from "../../server/api/src/modules/assistant/privacy.js";
import { MemoryActions } from "./assistant-action-memory.js";

/** Phase H (U7): hiring an employee from the chat, one governed HR step at a time. */
const company = "company-a";
const conversationId = "6d1e2f3a-4b5c-4d6e-8f7a-9b0c1d2e3f4a";
const hrPermissions = [
  "hr.employee.read",
  "hr.employee.create",
  "hr.employee.submit",
  "hr.employee.approve",
  "hr.employee.update",
  "hr.employee_assignment.create",
  "hr.employee_assignment.read",
  "hr.employment_lifecycle.action",
  "hr.employment_lifecycle.approve",
  "hr.employment_relationship.create",
  "hr.employee_emergency_contact.manage",
];
const payroll = ["hr.payroll.salary.read", "hr.payroll.salary.manage", "hr.payroll.salary.approve"];
const actor = (userId: string, granted = [...hrPermissions, ...payroll]): BankingActorContext =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId, permissions: granted },
  }) as unknown as BankingActorContext;

const fail = (status: number, message: string) => Object.assign(new Error(message), { status });

/** HR in memory: one employee's draft, approval, placement, hire and salary, with HR's own rules. */
function fakeHr(options: { policy?: boolean; masters?: boolean; structures?: boolean } = {}) {
  const { policy = true, masters = true, structures = true } = options;
  const state = {
    employee: {
      id: "employee-1",
      number: "EMP-012",
      first: "Ali",
      last: "Raza",
      joined: "2027-01-04",
      status: "draft",
      createdBy: "maker",
      submittedBy: null as string | null,
    },
    approval: undefined as undefined | { state: string; submittedBy: string },
    profile: undefined as undefined | Record<string, unknown>,
    hires: [] as { id: string; status: string; requestedBy: string; job: string; effective: string }[],
    salaries: [] as {
      id: string;
      reference: string;
      status: string;
      version: number;
      createdBy: string;
      submittedBy: string | null;
      from: string;
    }[],
    contacts: [] as Record<string, unknown>[],
    calls: [] as string[],
  };
  const e = state.employee;
  const name = () => `${e.first} ${e.last}`;
  const summary = () => ({
    id: e.id,
    employee_number: e.number,
    display_name: name(),
    work_email: "",
    joined_on: e.joined,
    company_id: company,
    created_at: "2026-12-01T00:00:00.000Z",
    status: e.status,
  });
  const master = (type: string, code: string, label: string) => ({
    id: `${type}-1`,
    company_id: company,
    type,
    code,
    name: label,
    description: "",
    status: "active",
    configuration_key: null,
    configuration_value: null,
    payment_route: type === "cost_center" ? "payroll" : null,
    pay_cycle: type === "cost_center" ? "monthly" : null,
  });
  const allMasters = [
    master("designation", "DSG-001", "Accountant"),
    master("job_grade", "GRD-001", "Grade 1"),
    master("cost_center", "CC-001", "Finance"),
    master("work_location", "LOC-001", "Head Office"),
    master("job", "JOB-001", "Accountant"),
  ];
  const salaryItem = (salary: (typeof state.salaries)[number]) => ({
    id: salary.id,
    title: "STR-001 · Staff",
    reference: salary.reference,
    status: salary.status,
    version: salary.version,
    workflow_managed: true,
    source_hash: "a".repeat(64),
    created_by: salary.createdBy,
    submitted_by: salary.submittedBy,
    employee_id: e.id,
    employee_name: name(),
    currency_code: "PKR",
    amount: "150000",
    effective_from: salary.from,
    effective_to: null,
    details: {},
    history: [],
    lines: [],
  });
  const people = {
    listEmployeeDrafts: async (_c: unknown, query: { search?: string }) => ({
      items:
        ["draft", "pending_approval"].includes(e.status) &&
        (!query.search || `${e.number} ${name()}`.toLowerCase().includes(query.search.toLowerCase()))
          ? [summary()]
          : [],
    }),
    listEmployees: async (_c: unknown, query: { search?: string }) => ({
      items:
        ["active", "probation", "confirmed", "suspended"].includes(e.status) &&
        (!query.search || `${e.number} ${name()}`.toLowerCase().includes(query.search.toLowerCase()))
          ? [summary()]
          : [],
    }),
    getEmployeeDraft: async () => {
      if (!["draft", "pending_approval"].includes(e.status)) throw fail(404, "The employee draft is unavailable.");
      return { ...summary(), first_name: e.first, last_name: e.last, middle_name: "", preferred_name: "", phone: "" };
    },
    getEmployee: async () => ({
      ...summary(),
      designation: "Accountant",
      department: "Finance",
      branch: "Lahore Project",
      reporting_manager: null,
    }),
    getEmployeeDraftApproval: async (context: BankingActorContext) => {
      if (!state.approval) throw fail(404, "No approval.");
      return {
        ...summary(),
        approval_id: "approval-1",
        created_by: e.createdBy,
        submitted_by: state.approval.submittedBy,
        submitted_at: "2026-12-01T00:00:00.000Z",
        approval_state: state.approval.state,
        self_decision_requires_override: [e.createdBy, state.approval.submittedBy].includes(context.actor.userId),
        super_admin_override_allowed: false,
      };
    },
    listEmployeeAssignments: async () => ({
      items: state.profile
        ? [
            {
              id: "assignment-1",
              assignment_status: "profile_draft",
              designation: "Accountant",
              job_grade: "Grade 1",
              work_location: "Head Office",
              effective_from: state.profile.effective_from,
              created_at: "2026-12-02T00:00:00.000Z",
            },
          ]
        : [],
    }),
    listEmployeeHireRequests: async () => ({
      items: state.hires.map((hire) => ({
        id: hire.id,
        employee_id: e.id,
        employee_number: e.number,
        employee_name: name(),
        job_id: hire.job,
        job_code: "JOB-001",
        job_name: "Accountant",
        effective_on: hire.effective,
        requested_by: hire.requestedBy,
        requested_at: `2026-12-0${state.hires.indexOf(hire) + 2}T00:00:00.000Z`,
        status: hire.status,
        decision_reason: null,
        self_decision_requires_override: false,
        super_admin_override_allowed: false,
      })),
    }),
    submitEmployeeDraft: async (context: BankingActorContext) => {
      if (e.status !== "draft") throw fail(409, "Only a draft employee can be submitted.");
      state.calls.push("submit");
      e.status = "pending_approval";
      state.approval = { state: "pending", submittedBy: context.actor.userId };
      return { id: e.id };
    },
    decideEmployeeDraftApproval: async (context: BankingActorContext, _id: string, input: { decision: string }) => {
      if ([e.createdBy, state.approval?.submittedBy].includes(context.actor.userId))
        throw fail(403, "An independent approver is required.");
      state.calls.push(`profile ${input.decision}`);
      state.approval!.state = input.decision;
      if (input.decision === "rejected") e.status = "draft";
      return { id: e.id };
    },
    createProfileDraftAssignment: async (_c: unknown, _id: string, input: Record<string, unknown>) => {
      if (state.approval?.state !== "approved")
        throw fail(409, "An approved employee draft in the selected company is required.");
      state.calls.push("place");
      state.profile = input;
      return { id: "assignment-1" };
    },
    createEmployeeHireRequest: async (
      context: BankingActorContext,
      _id: string,
      input: { job_id: string; effective_on: string; profile_draft_assignment_id: string },
    ) => {
      if (input.profile_draft_assignment_id !== "assignment-1") throw fail(409, "No matching placement.");
      state.calls.push("hire");
      state.hires.push({
        id: `hire-${state.hires.length + 1}`,
        status: "pending",
        requestedBy: context.actor.userId,
        job: input.job_id,
        effective: input.effective_on,
      });
      return { id: "relationship-1" };
    },
    decideEmployeeHireRequest: async (
      context: BankingActorContext,
      _id: string,
      requestId: string,
      input: { decision: string },
    ) => {
      const hire = state.hires.find((entry) => entry.id === requestId)!;
      if (hire.requestedBy === context.actor.userId) throw fail(403, "An independent approver is required.");
      state.calls.push(`hire ${input.decision}`);
      hire.status = input.decision;
      if (input.decision === "approved") e.status = "active";
      return { id: hire.id };
    },
    listMasters: async (_c: unknown, query: { type: string }) => ({
      items: masters ? allMasters.filter((item) => item.type === query.type) : [],
    }),
    listOrganizationUnits: async () => ({
      items: [
        { id: "prj-1", parent_id: "lcn-1", type: "branch", code: "PRJ-001", name: "Lahore Project", status: "active" },
        { id: "dept-1", parent_id: "prj-1", type: "department", code: "DEPT-001", name: "Finance", status: "active" },
      ],
    }),
    listEmploymentLifecyclePolicies: async () => ({
      items: policy ? [{ id: "policy-1", status: "active", effective_from: "2025-07-01", effective_to: null }] : [],
    }),
    getPayrollOptions: async () => ({
      employees: [],
      accounts: [],
      components: [],
      structures: structures ? [{ id: "structure-1", label: "STR-001 · Staff", currency_code: "PKR" }] : [],
      truncated: false,
    }),
    getPayrollWorkspace: async () => ({ items: state.salaries.map(salaryItem), total: state.salaries.length }),
    createPayrollRecord: async (context: BankingActorContext, input: Record<string, unknown>) => {
      state.calls.push("salary");
      const salary = {
        id: `salary-${state.salaries.length + 1}`,
        reference: `SLA-00${state.salaries.length + 1}`,
        status: "draft",
        version: 1,
        createdBy: context.actor.userId,
        submittedBy: null,
        from: String(input.effective_from),
      };
      state.salaries.push(salary);
      state.calls.push(JSON.stringify(input));
      return { id: salary.id, status: "draft" };
    },
    actOnPayrollRecord: async (context: BankingActorContext, id: string, input: { action: string }) => {
      const salary = state.salaries.find((entry) => entry.id === id)!;
      const me = context.actor.userId;
      if (input.action === "submit") {
        if (salary.createdBy !== me) throw fail(403, "Only the preparer can submit it.");
        salary.status = "submitted";
        salary.submittedBy = me;
      } else if (input.action === "approve" || input.action === "reject") {
        if ([salary.createdBy, salary.submittedBy].includes(me))
          throw fail(403, "An independent approver or an explicit governed super-administrator override is required.");
        salary.status = input.action === "approve" ? "approved" : "cancelled";
      } else salary.status = "cancelled";
      salary.version++;
      state.calls.push(`salary ${input.action}`);
      return { id };
    },
    listEmployeeEmergencyContacts: async () => ({ items: state.contacts }),
    createEmployeeEmergencyContact: async (_c: unknown, _id: string, input: Record<string, unknown>) => {
      if (e.status === "pending_approval") throw fail(409, "This employee is awaiting approval.");
      state.contacts.push(input);
      return { id: "contact-1" };
    },
    withdrawEmployeeDraft: async () => {
      state.calls.push("withdraw");
      e.status = "inactive";
      return { id: e.id };
    },
    removeEmployee: async () => {
      state.calls.push("remove");
      e.status = "inactive";
      return { id: e.id };
    },
    changeEmployeeStatus: async (_c: unknown, _id: string, input: { status: string }) => {
      state.calls.push(`status ${input.status}`);
      e.status = input.status;
      return { id: e.id };
    },
    createEmployeeDraft: async () => ({ id: e.id, employee_number: e.number }),
  };
  return { people, state, store: new MemoryActions() };
}

/** Runtimes share the store of the HR they act on, as users of one company share the actions table. */
const stores = new WeakMap<object, MemoryActions>();
function runtimeFor(sources: { people: object }, context: BankingActorContext): ActionRuntime {
  if (!stores.has(sources.people)) stores.set(sources.people, new MemoryActions());
  const store = stores.get(sources.people)!;
  return {
    action: { sources: sources as unknown as ActionSources, context, company, today: async () => "2026-12-04" },
    owner: { tenantId: "tenant-a", companyId: company, userId: context.actor.userId },
    conversationId,
    store,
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
  // Starting a request cancels anything the conversation left unfinished, as the real store does.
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
async function confirm(
  runtime: ActionRuntime,
  definition: NonNullable<ReturnType<typeof actionDefinition>>,
  id: string,
  version: number,
) {
  return confirmAction(runtime, definition, id, version);
}

describe("hire phrasing (U7)", () => {
  it.each([
    ["Submit EMP-012", "employee.submit", "EMP-012"],
    ["activate employee EMP-012", "employee.submit", "EMP-012"],
    ["Approve EMP-012", "employee.approve", "EMP-012"],
    ["approve the hire of EMP-012", "employee.approve", "EMP-012"],
    ["Reject EMP-012 because the CNIC is missing", "employee.reject", "EMP-012"],
    ["Set the placement for EMP-012", "employee.place", "EMP-012"],
    ["place emp-012", "employee.place", "emp-012"],
    ["Hire EMP-012", "employee.hire", "EMP-012"],
    ["Request a hire for Ali Raza", "employee.hire", "Ali Raza"],
    ["Assign a salary to EMP-012", "employee.salary", "EMP-012"],
    ["set up salary for employee Ali Raza", "employee.salary", "Ali Raza"],
    ["Add an emergency contact for EMP-012", "employee.emergency-contact", "EMP-012"],
    ["Suspend EMP-012 because of an inquiry", "employee.status", "EMP-012"],
    ["change the status of EMP-012 to confirmed", "employee.status", "EMP-012"],
    ["Remove EMP-012", "employee.remove", "EMP-012"],
    ["withdraw employee Ali Raza", "employee.remove", "Ali Raza"],
    ["delete EMP-012", "employee.remove", "EMP-012"],
    ["Submit the salary for EMP-012", "salary.submit", "for EMP-012"],
    ["Approve SLA-001", "salary.approve", "SLA-001"],
    ["cancel salary SLA-001", "salary.cancel", "SLA-001"],
  ])("%s → %s", (text, id, identifier) => {
    const matched = matchStepRequest(text);
    expect(matched && "definition" in matched ? matched.definition.id : matched).toBe(id);
    expect(matched && "request" in matched ? matched.request.identifier : undefined).toBe(identifier);
  });

  it("keeps the details a request states, and new people still start a new draft", () => {
    const suspended = matchStepRequest("Suspend EMP-012 because of an inquiry");
    expect(suspended && "request" in suspended ? suspended.request.fields : undefined).toEqual({
      status: "suspended",
      reason: "of an inquiry",
    });
    for (const text of ["Hire Ali Raza", "hire a new accountant", "Add a new employee"])
      expect(matchActionRequest(text)?.definition.id).toBe("employee.create");
    expect(matchStepRequest("place an order")).toBeUndefined();
    expect(matchStepRequest("Hire a new accountant")).toBeUndefined();
  });

  it("continues an employee or a salary by its reference, and keeps it private", () => {
    expect(matchResumeRequest("Continue hiring EMP-012")).toEqual({ record: "employee", identifier: "EMP-012" });
    expect(matchResumeRequest("what's next for SLA-001")).toEqual({ record: "salary", identifier: "SLA-001" });
    for (const id of ["employee.submit", "employee.place", "employee.hire", "employee.salary", "salary.approve"])
      expect(actionDefinition(id)?.private).toBe(true);
    expect(aboutPeople("Hire EMP-012")).toBe(true);
    expect(aboutPeople("Assign a salary to EMP-012")).toBe(true);
  });
});

describe("hiring an employee, one governed step at a time (U7)", () => {
  it("goes draft → submit → approve → placement → hire → approve → salary → submit → approve, with maker-checker", async () => {
    const { people, state } = fakeHr();
    const maker = runtimeFor({ people }, actor("maker"));
    const checker = runtimeFor({ people }, actor("checker"));

    // The draft offers its next steps.
    const resumed = help(await resumeRecord(maker, "employee", "EMP-012"));
    expect(resumed.message).toMatch(/^EMP-012 · Ali Raza is a draft employee, not submitted for approval yet/);
    expect(resumed.choices?.map((choice) => choice.label)).toEqual(["Submit for approval", "Add emergency contact"]);

    // Submit (activate), with the optional note skipped.
    let run = await step(maker, "submit EMP-012", ["skip"]);
    let pending = action(run.answer);
    expect(pending.state).toBe("awaiting_confirmation");
    expect(pending.summary).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: "Stage", value: "Draft, not submitted yet" })]),
    );
    let done = await confirm(maker, run.definition, pending.id, pending.version);
    expect(done.state).toBe("completed");
    expect(done.message).toMatch(/^Submitted employee EMP-012 Ali Raza\. It is waiting for an independent HR approver/);
    expect(done.offers).toBeUndefined();

    // The maker can't approve it: no button, and a refusal that says why.
    run = await step(maker, "approve EMP-012", ["skip"]);
    pending = action(run.answer);
    done = await confirm(maker, run.definition, pending.id, pending.version);
    expect(done.state).toBe("failed");
    expect(done.message).toMatch(/An independent approver is required\. HR needs an independent approver/);

    // The checker approves; the placement is offered next.
    run = await step(checker, "approve EMP-012", ["skip"]);
    pending = action(run.answer);
    done = await confirm(checker, run.definition, pending.id, pending.version);
    expect(done.state).toBe("completed");
    expect(done.offers).toEqual([{ label: "Set placement", value: "place employee EMP-012" }]);

    // Placement: project, department, designation, grade, cost centre, work location, manager, date.
    run = await step(maker, "set the placement for EMP-012");
    expect(action(run.answer).prompt).toBe("Which project (HR branch) do they work in?");
    run = await step(maker, "place EMP-012", [
      "PRJ-001",
      "DEPT-001",
      "DSG-001",
      "GRD-001",
      "CC-001",
      "LOC-001",
      "skip",
      "joining date",
    ]);
    pending = action(run.answer);
    expect(pending.summary).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: "Cost centre", value: "CC-001 · Finance (payroll, monthly)" }),
        expect.objectContaining({ field: "Effective from", value: "4 Jan 2027" }),
        expect.objectContaining({ field: "Reporting manager", value: "None yet" }),
      ]),
    );
    done = await confirm(maker, run.definition, pending.id, pending.version);
    expect(done.state).toBe("completed");
    expect(state.profile).toMatchObject({
      company_id: company,
      branch_id: "prj-1",
      department_id: "dept-1",
      designation_id: "designation-1",
      job_grade_id: "job_grade-1",
      cost_center_id: "cost_center-1",
      work_location_id: "work_location-1",
      effective_from: "2027-01-04",
    });
    expect(done.offers).toEqual([{ label: "Request hire", value: "hire employee EMP-012" }]);

    // Hire request: the approved job, the date (from the placement) and the reason.
    run = await step(maker, "hire EMP-012", ["JOB-001", "placement date", "New accountant for the finance team"]);
    pending = action(run.answer);
    done = await confirm(maker, run.definition, pending.id, pending.version);
    expect(done.state).toBe("completed");
    expect(state.hires[0]).toMatchObject({ status: "pending", job: "job-1", effective: "2027-01-04" });
    expect(done.message).toMatch(/waiting for an independent HR approver/);

    // The checker approves the hire: the employee is active, and a salary is offered.
    const waiting = help(await resumeRecord(checker, "employee", "EMP-012"));
    expect(waiting.message).toMatch(/^EMP-012 · Ali Raza has a hire request waiting for approval/);
    expect(waiting.choices?.map((choice) => choice.label)).toEqual(["Approve", "Reject"]);
    run = await step(checker, "approve the hire of EMP-012", ["skip"]);
    pending = action(run.answer);
    done = await confirm(checker, run.definition, pending.id, pending.version);
    expect(done.state).toBe("completed");
    expect(done.result?.source).toBe("employee");
    expect(done.offers).toEqual([{ label: "Assign salary", value: "assign salary to employee EMP-012" }]);

    // Salary: structure, currency (the structure's), dates, type, basis.
    run = await step(maker, "assign a salary to EMP-012", [
      "STR-001",
      "PKR",
      "joining date",
      "skip",
      "Fixed",
      "Monthly",
      "skip",
    ]);
    pending = action(run.answer);
    expect(pending.summary).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: "Salary structure", value: "STR-001 · Staff" }),
        expect.objectContaining({ field: "Effective to", value: "No end date" }),
      ]),
    );
    done = await confirm(maker, run.definition, pending.id, pending.version);
    expect(done.state).toBe("completed");
    expect(JSON.parse(state.calls.find((call) => call.startsWith("{"))!)).toMatchObject({
      kind: "salary",
      employee_id: "employee-1",
      structure_id: "structure-1",
      currency_code: "PKR",
      effective_from: "2027-01-04",
      effective_to: null,
      compensation_type: "fixed",
      payment_basis: "monthly",
      supersedes_id: null,
    });
    expect(done.message).toMatch(/^Drafted salary SLA-001 for Ali Raza\./);
    expect(done.offers).toEqual([{ label: "Submit for approval", value: "submit salary SLA-001" }]);

    run = await step(maker, "submit salary SLA-001");
    pending = action(run.answer);
    done = await confirm(maker, run.definition, pending.id, pending.version);
    expect(done.state).toBe("completed");
    expect(done.message).toMatch(/waiting for an independent Payroll approver/);

    run = await step(checker, "approve the salary for EMP-012", ["skip"]);
    pending = action(run.answer);
    done = await confirm(checker, run.definition, pending.id, pending.version);
    expect(done.state).toBe("completed");
    expect(state.salaries[0]?.status).toBe("approved");
    expect(state.calls.filter((call) => !call.startsWith("{"))).toEqual([
      "submit",
      "profile approved",
      "place",
      "hire",
      "hire approved",
      "salary",
      "salary submit",
      "salary approve",
    ]);
    const hired = help(await resumeRecord(maker, "employee", "EMP-012"));
    expect(hired.message).toBe(
      "EMP-012 · Ali Raza is hired and active (Joining date: 4 Jan 2027 · Position: Accountant · Finance · Lahore Project · Salary: SLA-001 · approved · PKR from 4 Jan 2027). " +
        'To change their status (active, on probation, confirmed or suspended), ask "change the status of EMP-012 to confirmed". ' +
        'To remove them from the directory, ask "remove EMP-012 because …".',
    );
  });

  it("says what is missing before asking anything", async () => {
    const maker = runtimeFor({ people: fakeHr({ masters: false }).people }, actor("maker"));
    const { state: approved, people } = fakeHr({ policy: false, structures: false });
    approved.employee.status = "pending_approval";
    approved.approval = { state: "approved", submittedBy: "maker" };
    const withoutPolicy = runtimeFor({ people }, actor("maker"));

    const placement = fakeHr({ masters: false });
    placement.state.employee.status = "pending_approval";
    placement.state.approval = { state: "approved", submittedBy: "maker" };
    expect(
      help((await step(runtimeFor({ people: placement.people }, actor("maker")), "place EMP-012")).answer).message,
    ).toBe(
      'A placement needs HR\'s designations, job grades, cost centres, work locations, and this company has none active yet. Add them in HR › Organisation & Masters (or ask me "add a designation"), then set the placement.',
    );
    approved.profile = { effective_from: "2027-01-04" };
    expect(help((await step(withoutPolicy, "hire EMP-012")).answer).message).toMatch(
      /^HR needs an active employment lifecycle policy for this company before anyone can be hired/,
    );
    approved.employee.status = "active";
    expect(help((await step(withoutPolicy, "assign a salary to EMP-012")).answer).message).toMatch(
      /^There is no active salary structure in this company yet/,
    );

    // A new draft can still be saved, with what a later step will need said first.
    const started = action(await startAction(maker, actionDefinition("employee.create")!, {}));
    expect(started.note).toBe(
      "The draft can be saved now, but before this employee can be hired HR still needs active designations, job grades, cost centres, work locations, jobs.",
    );
  });

  it("removes a draft by withdrawing it and an employee by taking them out of the directory; suspends with a reason", async () => {
    const draft = fakeHr();
    const maker = runtimeFor({ people: draft.people }, actor("maker"));
    let run = await step(maker, "remove EMP-012", ["duplicate entry"]);
    let pending = action(run.answer);
    expect(pending.prompt).toMatch(/^Removing keeps the record and its history/);
    let done = await confirm(maker, run.definition, pending.id, pending.version);
    expect(done.state).toBe("completed");
    expect(draft.state.calls).toEqual(["withdraw"]);

    const hired = fakeHr();
    hired.state.employee.status = "active";
    const runtime = runtimeFor({ people: hired.people }, actor("maker"));
    run = await step(runtime, "Suspend EMP-012 because of an inquiry");
    pending = action(run.answer);
    expect(pending.summary).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: "New status", value: "Suspended" })]),
    );
    done = await confirm(runtime, run.definition, pending.id, pending.version);
    expect(hired.state.calls).toEqual(["status suspended"]);
    run = await step(runtime, "remove EMP-012", ["left before joining"]);
    pending = action(run.answer);
    done = await confirm(runtime, run.definition, pending.id, pending.version);
    expect(done.state).toBe("completed");
    expect(hired.state.calls).toEqual(["status suspended", "remove"]);
  });

  it("adds an emergency contact to a draft, the first one as primary", async () => {
    const { people, state } = fakeHr();
    const maker = runtimeFor({ people }, actor("maker"));
    const run = await step(maker, "add an emergency contact for EMP-012", [
      "Sana Raza",
      "Spouse",
      "0300 1112223",
      "skip",
    ]);
    const pending = action(run.answer);
    const done = await confirm(maker, run.definition, pending.id, pending.version);
    expect(done.state).toBe("completed");
    expect(state.contacts).toEqual([
      { name: "Sana Raza", relationship: "Spouse", phone: "0300 1112223", priority: 1, is_primary: true },
    ]);
  });

  it("needs the payroll salary permission for salaries, and never offers one without it", async () => {
    const { people, state } = fakeHr();
    state.employee.status = "active";
    const hrOnly = runtimeFor({ people }, actor("maker", hrPermissions));
    expect(help((await step(hrOnly, "assign a salary to EMP-012")).answer).message).toMatch(/permission/i);
    const resumed = help(await resumeRecord(hrOnly, "employee", "EMP-012"));
    expect(resumed.choices ?? []).toEqual([]);
  });

  it("says plainly when the employee can't be found", async () => {
    const { people } = fakeHr();
    const maker = runtimeFor({ people }, actor("maker"));
    expect(help((await step(maker, "submit EMP-999")).answer).message).toBe(
      'I couldn\'t find exactly one employee "EMP-999". Use the employee number, such as EMP-012, or the exact full name; ask "list employee drafts" to see drafts.',
    );
  });
});
