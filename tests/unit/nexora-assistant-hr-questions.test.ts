import { describe, expect, it, vi } from "vitest";
import { assistantAnswerSchema, type AssistantAnswer } from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import {
  answerAssistantQuestion,
  recogniseRequest,
  type AssistantSources,
} from "../../server/api/src/modules/assistant/service.js";
import { isHrQuestion } from "../../server/api/src/modules/assistant/hr-questions.js";
import { aboutPeople } from "../../server/api/src/modules/assistant/privacy.js";

/**
 * Phase H (H2): HR questions the grammar doesn't read — headcount by department, project
 * (branch), location (division), work location, designation, cost centre or status; one named
 * unit; joiners and leavers; drafts, approvals and hires pending (D13, D14). All private.
 */
const company = "company-a";
const context = {
  tenantId: "tenant-a",
  actor: { tenantId: "tenant-a", userId: "reader", permissions: [] },
} as unknown as BankingActorContext;

const groups: Record<string, { name: string; count: number }[]> = {
  department: [
    { name: "Customer Service", count: 34 },
    { name: "Human Resources", count: 34 },
    { name: "Warehouse", count: 34 },
    { name: "Logistics", count: 31 },
    { name: "Sales", count: 31 },
    { name: "Procurement", count: 29 },
    { name: "Production", count: 29 },
    { name: "Finance", count: 28 },
  ],
  branch: [
    { name: "Karachi Branch", count: 97 },
    { name: "Lahore Branch", count: 90 },
    { name: "Islamabad Branch", count: 63 },
  ],
  division: [{ name: "Head Office", count: 250 }],
  work_location: [
    { name: "Karachi Branch Office", count: 87 },
    { name: "Islamabad Branch Office", count: 86 },
    { name: "Lahore Branch Office", count: 77 },
  ],
  designation: [
    { name: "Assistant", count: 38 },
    { name: "Accountant", count: 1 },
  ],
  cost_center: [{ name: "Sales Cost Centre", count: 250 }],
  status: [
    { name: "active", count: 247 },
    { name: "probation", count: 3 },
  ],
};

function people(overrides: Record<string, unknown> = {}) {
  return {
    listEmployees: vi.fn(async () => ({ items: [], total: 250 })),
    assistantHeadcount: vi.fn(async (_context: unknown, query: { group_by: string }) => ({
      total: groups[query.group_by]!.reduce((sum, group) => sum + group.count, 0),
      groups: groups[query.group_by]!,
    })),
    assistantMovers: vi.fn(async (_context: unknown, query: { kind: string }) =>
      query.kind === "joiners"
        ? {
            total: 2,
            items: [
              {
                employee_id: "e-111",
                employee_number: "EMP-111",
                display_name: "Kiran Walker",
                status: "active",
                on: "2026-11-11",
                department: "Production",
              },
              {
                employee_id: "e-217",
                employee_number: "EMP-217",
                display_name: "Noman Hussain",
                status: "active",
                on: "2026-11-09",
                department: null,
              },
            ],
          }
        : { total: 0, items: [] },
    ),
    getDashboard: vi.fn(async () => ({
      company_id: company,
      generated_at: "2026-12-04T00:00:00Z",
      metrics: {
        active_headcount: 250,
        draft_profiles: 4,
        pending_employee_approvals: 1,
        pending_movements: 0,
        active_departments: 8,
        recent_joiners: 31,
        master_configuration_gaps: 0,
      },
      status_distribution: [
        { status: "active", count: 247 },
        { status: "probation", count: 3 },
      ],
      recent_joiner_list: [],
      action_items: [],
    })),
    listEmployeeDrafts: vi.fn(async (_context: unknown, query: { status: string }) => ({
      items:
        query.status === "draft"
          ? [
              {
                id: "d-255",
                employee_number: "EMP-255",
                display_name: "Ali  Ahmad",
                work_email: "",
                joined_on: "2026-12-01",
                company_id: company,
                created_at: "2026-12-01T00:00:00Z",
                status: "draft",
              },
            ]
          : [
              {
                id: "d-256",
                employee_number: "EMP-256",
                display_name: "Sara Khan",
                work_email: "",
                joined_on: "2026-12-03",
                company_id: company,
                created_at: "2026-12-01T00:00:00Z",
                status: "pending_approval",
              },
              {
                id: "d-257",
                employee_number: "EMP-257",
                display_name: "Omar Ali",
                work_email: "",
                joined_on: "2026-12-05",
                company_id: company,
                created_at: "2026-12-01T00:00:00Z",
                status: "pending_approval",
              },
            ],
    })),
    listEmployeeHireRequests: vi.fn(async () => ({
      items: [
        {
          id: "h-1",
          employee_id: "d-257",
          employee_number: "EMP-257",
          employee_name: "Omar Ali",
          job_name: "Accountant",
          effective_on: "2026-12-05",
          status: "pending",
        },
        { id: "h-0", employee_id: "e-9", employee_number: "EMP-009", employee_name: "Old Hire", status: "approved" },
      ],
    })),
    ...overrides,
  };
}

function sourcesWith(hr: ReturnType<typeof people>) {
  return { clock: { read: async () => ({ today: "2026-12-04" }) }, people: hr } as unknown as AssistantSources;
}
async function ask(question: string, hr = people()) {
  const answer = await answerAssistantQuestion(sourcesWith(hr), context, { company_id: company, question });
  assistantAnswerSchema.parse(answer);
  return answer;
}
const said = (answer: AssistantAnswer) =>
  answer.status === "answered" ? answer.summary : "message" in answer ? answer.message : JSON.stringify(answer);

describe("headcount grouped by a dimension (D13)", () => {
  it.each([
    ["Headcount by department", "department"],
    ["How many employees in each department?", "department"],
    ["How many employees does each department have?", "department"],
    ["Department-wise headcount", "department"],
    ["employees by branch", "branch"],
    ["Employees per project", "branch"],
    ["headcount by location", "division"],
    ["employees by division", "division"],
    ["staff by work location", "work_location"],
    ["employee count by designation", "designation"],
    ["employees by cost centre", "cost_center"],
    ["Employees by status", "status"],
  ])("%s groups by %s", async (question, dimension) => {
    const hr = people();
    const answer = await ask(question, hr);
    expect(hr.assistantHeadcount).toHaveBeenCalledWith(context, { company_id: company, group_by: dimension });
    expect(answer.status).toBe("answered");
  });

  it("lists every group with HR's names, and says a branch is HR's Project", async () => {
    const answer = await ask("employees by branch");
    expect(answer).toMatchObject({
      status: "answered",
      summary:
        "250 employees with a current assignment, by project: Karachi Branch 97, Lahore Branch 90, Islamabad Branch 63. (In HR a branch is called a Project.)",
      table: {
        caption: "Employees by project",
        columns: ["Project (branch)", "Employees"],
        rows: [
          ["Karachi Branch", "97"],
          ["Lahore Branch", "90"],
          ["Islamabad Branch", "63"],
        ],
      },
    });
    expect(said(await ask("headcount by location"))).toContain("(In HR a division is called a Location.)");
  });

  it("names the top five and counts the rest", async () => {
    expect(said(await ask("Headcount by department"))).toBe(
      "250 employees with a current assignment, by department: Customer Service 34, Human Resources 34, Warehouse 34, Logistics 31, Sales 31, and 3 other departments.",
    );
  });

  it("says plainly when nobody has a current assignment", async () => {
    const hr = people({ assistantHeadcount: vi.fn(async () => ({ total: 0, groups: [] })) });
    expect(said(await ask("Headcount by department", hr))).toBe(
      "No employee has a current assignment in this company yet.",
    );
  });
});

describe("headcount in one named unit", () => {
  it.each([
    [
      "How many employees are in the Finance department?",
      "28 employees with a current assignment are in the Finance department.",
    ],
    [
      "How many employees in Islamabad Branch?",
      "63 employees with a current assignment are in Islamabad Branch (in HR, a project).",
    ],
    [
      "How many employees at Head Office?",
      "250 employees with a current assignment are in Head Office (in HR, a location).",
    ],
    [
      "headcount of Islamabad Branch Office",
      "86 employees with a current assignment work at the Islamabad Branch Office work location.",
    ],
    [
      "How many employees in Karachi?",
      "97 employees with a current assignment are in Karachi Branch (in HR, a project).",
    ],
  ])("%s", async (question, expected) => {
    expect(said(await ask(question))).toBe(expected);
  });

  it("says which units do have people when the named one doesn't", async () => {
    expect(said(await ask("How many employees are in the Marketing department?"))).toBe(
      'No department called "Marketing" has employees with a current assignment. Those that do: Customer Service, Human Resources, Warehouse, Logistics, Sales, Procurement, Production, Finance.',
    );
  });

  it("asks which one when a name matches more than one", async () => {
    expect(said(await ask("How many employees in Branch Office?"))).toMatch(
      /^More than one work location matches "Branch Office": Karachi Branch Office \(87\), Islamabad Branch Office \(86\), Lahore Branch Office \(77\)\.$/,
    );
  });

  it.each([
    ["How many employees are on probation?", "3 employees with a current assignment are on probation."],
    ["How many employees are suspended?", "No employee with a current assignment is suspended."],
    ["how many confirmed employees", "No employee with a current assignment is confirmed."],
  ])("%s", async (question, expected) => {
    expect(said(await ask(question))).toBe(expected);
  });
});

describe("headcount, drafts, approvals and hires (D14)", () => {
  it("gives the headcount with what is waiting", async () => {
    const answer = await ask("What's our headcount?");
    expect(answer).toMatchObject({
      status: "answered",
      summary:
        "The current headcount is 250 (employees who are active, on probation, confirmed or suspended), across 8 active departments. 31 employees joined in the last 90 days. Also waiting: 4 draft profiles, 1 employee approval pending.",
      table: {
        rows: [
          ["Active", "247"],
          ["Probation", "3"],
        ],
      },
    });
  });

  it("lists draft profiles from HR's drafts, not the directory", async () => {
    const hr = people();
    const answer = await ask("How many draft employees?", hr);
    expect(hr.listEmployeeDrafts).toHaveBeenCalledWith(context, { company_id: company, status: "draft", limit: 100 });
    expect(hr.listEmployees).not.toHaveBeenCalled();
    expect(answer).toMatchObject({
      summary: '1 draft employee profile has not been submitted yet. Ask "what\'s next for EMP-255" to carry one on.',
      evidence: [
        {
          source: "employee-draft",
          record_id: "d-255",
          label: "EMP-255",
          detail: "Ali Ahmad · joining 2026-12-01 · Draft",
        },
      ],
    });
  });

  it("lists profiles waiting for approval", async () => {
    expect(said(await ask("Employees pending approval"))).toBe(
      '2 employee profiles have been submitted and are not hired yet; an independent HR approver decides each one. Ask "what\'s next for EMP-256" to see where one stands.',
    );
  });

  it("shows the hiring pipeline, each person once", async () => {
    const answer = await ask("pending hires");
    expect(answer).toMatchObject({
      status: "answered",
      summary:
        'Hiring in progress: 1 draft not submitted, 1 profile submitted for approval or placement, 1 hire request waiting for a decision. Ask "what\'s next for" an employee number to carry one on.',
    });
    expect(answer.status === "answered" && answer.evidence.map((item) => item.label)).toEqual([
      "EMP-257",
      "EMP-256",
      "EMP-255",
    ]);
  });

  it("says nobody is being hired when nothing is pending", async () => {
    const hr = people({
      listEmployeeDrafts: vi.fn(async () => ({ items: [] })),
      listEmployeeHireRequests: vi.fn(async () => ({ items: [] })),
    });
    expect(said(await ask("Who is being hired?", hr))).toBe(
      "Nobody is being hired right now: there are no drafts, profiles or hire requests pending.",
    );
  });
});

describe("joiners and leavers", () => {
  it("lists joiners in a period", async () => {
    const hr = people();
    const answer = await ask("Who joined this month?", hr);
    expect(hr.assistantMovers).toHaveBeenCalledWith(context, {
      company_id: company,
      kind: "joiners",
      from: "2026-12-01",
      to: "2026-12-04",
      limit: 20,
    });
    expect(answer).toMatchObject({
      status: "answered",
      summary: "2 employees joined in this month to date (2026-12-01 to 2026-12-04).",
      evidence: [
        { source: "employee", label: "EMP-111", detail: "Kiran Walker · Production · joined 2026-11-11" },
        { source: "employee", label: "EMP-217", detail: "Noman Hussain · joined 2026-11-09" },
      ],
    });
  });

  it("counts without listing when asked how many, and uses the last 90 days with no period", async () => {
    const hr = people();
    const answer = await ask("How many people joined?", hr);
    expect(hr.assistantMovers).toHaveBeenCalledWith(
      context,
      expect.objectContaining({ from: "2026-09-05", to: "2026-12-04" }),
    );
    expect(answer).toMatchObject({
      summary: "2 employees joined in the last 90 days (2026-09-05 to 2026-12-04).",
      evidence: [],
    });
  });

  it.each(["Leavers this year", "Who left last month?", "who resigned this year", "attrition last quarter"])(
    "%s reads leavers",
    async (question) => {
      const hr = people();
      expect(said(await ask(question, hr))).toMatch(/^Nobody left in /);
      expect(hr.assistantMovers).toHaveBeenCalledWith(context, expect.objectContaining({ kind: "leavers" }));
    },
  );
});

describe("routing and privacy", () => {
  it.each([
    "Headcount by department",
    "How many employees in each department?",
    "Who joined this month?",
    "pending hires",
    "How many draft employees?",
    "How many employees are suspended?",
  ])("%s is answered here, is about people and is recognised", (question) => {
    expect(isHrQuestion(question)).toBe(true);
    expect(aboutPeople(question)).toBe(true);
    expect(recogniseRequest(question)).toBe("answer that");
  });

  it.each([
    "Sales by customer",
    "how many invoices are in draft",
    "bank transfers this month",
    "Show me the payroll bank account",
  ])("%s is not one of these", (question) => expect(isHrQuestion(question)).toBe(false));

  it("leaves the registered-employee count and directory lists to the directory", async () => {
    const hr = people();
    await ask("How many employees do we have?", hr);
    expect(hr.assistantHeadcount).not.toHaveBeenCalled();
    expect(hr.listEmployees).toHaveBeenCalled();
  });

  it("says the information isn't available without HR permission", async () => {
    const refused = Object.assign(new Error("forbidden"), { status: 403 });
    const hr = people({ assistantHeadcount: vi.fn(async () => Promise.reject(refused)) });
    expect(await ask("Headcount by department", hr)).toMatchObject({ status: "unavailable" });
  });
});
