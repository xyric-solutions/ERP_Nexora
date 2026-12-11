import { describe, expect, it } from "vitest";
import {
  assistantAnswerSchema,
  hrLearningQuerySchema,
  hrLifecycleCaseQuerySchema,
  hrPerformanceQuerySchema,
  hrSelfServiceQuerySchema,
  type AssistantAnswer,
} from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import {
  expenseClaimMessage,
  matchActionRequest,
  matchStepRequest,
} from "../../server/api/src/modules/assistant/actions/requests.js";
import { aboutPeople } from "../../server/api/src/modules/assistant/privacy.js";
import { answerAssistantQuestion, type AssistantSources } from "../../server/api/src/modules/assistant/service.js";

/**
 * Phase H (H11): read-only answers for HR areas without screens — the signed-in employee's own
 * self-service records, performance cycles and goals, learning and final settlement statements.
 * Nothing is written; every read goes through HR's own method; all of it is private.
 */
const company = "company-a";
const today = "2026-12-04";
const all = ["hr.employee.read", "hr.performance.read", "hr.learning.read", "hr.employment_history.read"];
const actor = (userId = "reader", granted = all, extra: Record<string, string> = {}): BankingActorContext =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId, permissions: granted },
    ...extra,
  }) as unknown as BankingActorContext;
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });
const record = (fields: Record<string, unknown>) => ({
  parent_id: null,
  evidence: {},
  created_by: "hr",
  updated_by: "hr",
  submitted_by: null,
  decided_by: null,
  created_at: "2026-10-01T00:00:00Z",
  updated_at: "2026-10-01T00:00:00Z",
  allowed_actions: [],
  ...fields,
});
const learningRecord = (fields: Record<string, unknown>) => ({
  company_id: company,
  programme_id: null,
  parent_id: null,
  employee_id: null,
  employee_name: "",
  employee_number: "",
  version: 1,
  created_by: "hr",
  updated_by: "hr",
  manager_user_id: null,
  manager_decided_by: null,
  created_at: "2026-10-01T00:00:00Z",
  updated_at: "2026-10-01T00:00:00Z",
  allowed_actions: [],
  expired: false,
  ...fields,
});

function fakeHr(options: { linked?: boolean } = {}) {
  const reads: string[] = [];
  const hr = {
    listEmployees: async () => ({ items: [], total: 0 }),
    getSelfService: async (context: BankingActorContext, input: Record<string, unknown>) => {
      const q = hrSelfServiceQuerySchema.parse(input);
      reads.push(`self ${q.month}`);
      if (context.actor.userId === "elsewhere")
        throw fail(403, "This company is unavailable for your employee account.");
      const linked = options.linked !== false && context.actor.userId === "ali";
      const base = {
        memberships: linked
          ? [
              {
                company_id: company,
                company_name: "Company",
                employee_id: "e-111",
                employee_name: "Ali Raza",
                employee_number: "EMP-111",
              },
            ]
          : [],
        memberships_truncated: false,
        company_id: linked ? company : null,
        month: q.month,
        status: linked ? "ready" : "link_required",
        can_apply_leave: linked,
        payslip_total: 0,
        request_total: 0,
        balances_truncated: false,
        loan_total: 0,
        limit: q.limit,
        offset: q.offset,
      };
      if (!linked) return { ...base, payslips: [], requests: [], balances: [], loans: [] };
      return {
        ...base,
        payslips:
          q.month === "2026-11-01"
            ? [
                {
                  id: "rel-1",
                  month: "2026-11-01",
                  currency: "PKR",
                  gross: "100000.0000",
                  deductions: "10000.0000",
                  net: "90000.0000",
                  released_at: "2026-12-02T09:00:00Z",
                },
              ]
            : [],
        payslip_total: q.month === "2026-11-01" ? 1 : 0,
        requests:
          q.month === "2026-12-01"
            ? [
                {
                  id: "lr-1",
                  reference: "LVR-004",
                  leave_type: "Annual Leave",
                  from_date: "2026-12-14",
                  to_date: "2026-12-15",
                  days: "2",
                  status: "pending_manager",
                },
              ]
            : [],
        request_total: q.month === "2026-12-01" ? 1 : 0,
        balances: [
          {
            encashed: "0.0000",
            employee_id: "e-111",
            employee_number: "EMP-111",
            display_name: "Ali Raza",
            leave_type_id: "lt-1",
            leave_type: "Annual Leave",
            paid: true,
            as_of: today,
            opening: "14.0000",
            accrued: "0.0000",
            carried: "0.0000",
            adjusted: "0.0000",
            expired: "0.0000",
            used: "2.0000",
            balance: "12.0000",
            reserved: "2.0000",
            future_used: "0.0000",
            available: "10.0000",
            hash: "h",
          },
        ],
        loans: [
          {
            id: "ln-1",
            reference: "LN-001",
            currency: "PKR",
            principal: "50000.0000",
            recovered: "15000.0000",
            outstanding: "35000.0000",
            state: "active",
          },
          {
            id: "ln-2",
            reference: "ADV-001",
            currency: "PKR",
            principal: "10000.0000",
            recovered: "10000.0000",
            outstanding: "0.0000",
            state: "settled",
          },
        ],
        loan_total: 2,
      };
    },
    getPerformanceWorkspace: async (context: BankingActorContext, input: Record<string, unknown>) => {
      const q = hrPerformanceQuerySchema.parse(input);
      if (!context.actor.permissions.includes("hr.performance.read")) throw fail(403, "Permission denied.");
      reads.push(`performance ${q.section}`);
      const cycle = record({
        id: "cycle-1",
        kind: "cycle",
        employee_id: null,
        employee_name: null,
        state: "active",
        version: 2,
        terms: {
          kind: "cycle",
          title: "FY 2026 appraisal",
          description: "",
          start_date: "2026-01-01",
          end_date: "2026-12-31",
          review_due_date: "2027-01-31",
        },
      });
      const goals = [
        record({
          id: "goal-1",
          kind: "goal",
          employee_id: "e-111",
          employee_name: "EMP-111 Ali Raza",
          state: "approved",
          version: 1,
          terms: {
            kind: "goal",
            cycle_id: "cycle-1",
            employee_id: "e-111",
            title: "Close books in 5 days",
            measure: "Days to close",
            target: "5 working days",
            weight_bps: 6000,
            due_date: "2026-12-31",
          },
        }),
        record({
          id: "goal-2",
          kind: "goal",
          employee_id: "e-111",
          employee_name: "EMP-111 Ali Raza",
          state: "draft",
          version: 1,
          terms: {
            kind: "goal",
            cycle_id: "cycle-1",
            employee_id: "e-111",
            title: "Automate bank reconciliation",
            measure: "Accounts automated",
            target: "3 accounts",
            weight_bps: 4000,
            due_date: "2026-11-30",
          },
        }),
      ];
      const reviews = [
        record({
          id: "review-1",
          kind: "review",
          employee_id: "e-111",
          employee_name: "EMP-111 Ali Raza",
          state: "submitted",
          version: 1,
          terms: {
            kind: "review",
            cycle_id: "cycle-1",
            employee_id: "e-111",
            goals_hash: "a".repeat(64),
            summary: "s",
            strengths: "s",
            development: "d",
            ratings: [{ goal_id: "goal-1", rating: 4, evidence: "e" }],
          },
        }),
        record({
          id: "review-2",
          kind: "review",
          employee_id: "e-112",
          employee_name: "EMP-112 Sara Khan",
          state: "published",
          version: 3,
          terms: {
            kind: "review",
            cycle_id: "cycle-1",
            employee_id: "e-112",
            goals_hash: "b".repeat(64),
            summary: "s",
            strengths: "s",
            development: "d",
            ratings: [{ goal_id: "goal-9", rating: 5, evidence: "e" }],
          },
        }),
      ];
      const items =
        q.section === "cycles"
          ? [cycle]
          : q.section === "goals"
            ? goals.filter(
                (goal) =>
                  !q.employee_search ||
                  String(goal.employee_name).toLowerCase().includes(q.employee_search.toLowerCase()),
              )
            : q.section === "reviews"
              ? reviews
              : [];
      return {
        company_id: company,
        section: q.section,
        cycle_id: "cycle-1",
        cycles: [{ id: "cycle-1", label: "FY 2026 appraisal", state: "active" }],
        cycle,
        items,
        total: items.length,
        limit: q.limit,
        offset: q.offset,
        can_create: false,
        employees: [],
        employees_truncated: false,
        goal_sets: [],
        published_reviews: [],
        blocked: [],
        history: [],
      };
    },
    getLearning: async (context: BankingActorContext, input: Record<string, unknown>) => {
      const q = hrLearningQuerySchema.parse(input);
      if (!context.actor.permissions.includes("hr.learning.read")) throw fail(403, "Permission denied.");
      reads.push(`learning ${q.section}`);
      const programme = learningRecord({
        id: "prog-1",
        kind: "programme",
        state: "active",
        terms: {
          kind: "programme",
          code: "LRN-001",
          name: "Fire safety",
          objectives: "Evacuate safely",
          category: "Safety",
          delivery_mode: "Classroom",
          provider: "Civil Defence",
          duration_minutes: 120,
          cost_per_participant: "0",
          currency: "PKR",
          mandatory: true,
          minimum_attendance_percent: 100,
          pass_mark: null,
          validity_months: 12,
          prerequisite_ids: [],
        },
      });
      const archived = learningRecord({ ...programme, id: "prog-2", state: "archived" });
      const request = learningRecord({
        id: "req-1",
        kind: "request",
        programme_id: "prog-1",
        employee_id: "e-112",
        employee_name: "Sara Khan",
        employee_number: "EMP-112",
        state: "pending_hr",
        terms: { kind: "request", programme_id: "prog-1", justification: "", goal_id: null, outcome_id: null },
      });
      const done = learningRecord({ ...request, id: "req-2", state: "enrolled" });
      const session = (id: string, day: string, state: string) =>
        learningRecord({
          id,
          kind: "session",
          programme_id: "prog-1",
          state,
          terms: {
            kind: "session",
            programme_id: "prog-1",
            title: `Fire drill ${day}`,
            trainer: "Capt. Noor",
            location: "Plant hall",
            capacity: 20,
            slots: [{ starts_at: `${day}T09:00:00+05:00`, ends_at: `${day}T11:00:00+05:00` }],
          },
        });
      const items =
        q.section === "programmes"
          ? [programme, archived]
          : q.section === "requests"
            ? [request, done]
            : q.section === "sessions"
              ? [
                  session("ses-1", "2026-12-10", "scheduled"),
                  session("ses-2", "2026-11-10", "scheduled"),
                  session("ses-3", "2026-12-20", "draft"),
                ]
              : [];
      return {
        company_id: company,
        section: q.section,
        mode: q.mode,
        today,
        items,
        total: items.length,
        limit: q.limit,
        offset: q.offset,
        selected: null,
        participants: [],
        history: [],
        programmes: [programme],
        requests: [],
        sessions: [],
        employees: [],
        performance_links: [],
        options_capped: false,
        can_manage: false,
        can_review: false,
        can_create_request: false,
        gaps: [
          { programme_id: "prog-1", programme_name: "Fire safety", employee_id: "e-113", employee_name: "Omar  Shah" },
        ],
        gap_total: 1,
      };
    },
    getLifecycleCaseWorkspace: async (context: BankingActorContext, input: Record<string, unknown>) => {
      const q = hrLifecycleCaseQuerySchema.parse(input);
      reads.push(`lifecycle ${q.section}`);
      const statement = {
        financial_corrections: null,
        country_sources: [],
        void_requests: [],
        void_blockers: [],
        payroll_links: [],
        can_prepare_payroll: false,
        id: "stl-1",
        code: "STL-001",
        kind: "settlement",
        relationship_id: "rel-111",
        employee_id: "e-111",
        employee_number: "EMP-111",
        employee_name: "Ali Raza",
        state: "submitted",
        version: 2,
        terms: {
          kind: "settlement",
          exit_case_id: "rsg-1",
          currency: "PKR",
          notes: "",
          lines: [
            { direction: "earning", description: "Leave encashment", amount_minor: "4500000", source_reference: "LV" },
            {
              direction: "deduction",
              description: "Loan recovery",
              amount_minor: "3500050",
              source_reference: "LN-001",
            },
          ],
        },
        evidence: {},
        created_by: "hr",
        updated_by: "hr",
        submitted_by: "hr",
        decided_by: null,
        updated_at: "2026-12-03T10:00:00Z",
        allowed_actions: [],
      };
      const items =
        q.section === "settlement" && (!q.search || "emp-111 ali raza".includes(q.search.toLowerCase()))
          ? [statement]
          : [];
      return {
        payroll_components: [],
        company_id: company,
        section: q.section,
        items,
        total: items.length,
        limit: q.limit,
        offset: q.offset,
        can_create: false,
        relationships: [],
        offers: [],
        exits: [],
        currencies: [{ code: "PKR", decimal_places: 2 }],
        history: [],
        truncated: false,
      };
    },
  };
  return { hr, reads };
}

const ask = async (fake: ReturnType<typeof fakeHr>, question: string, context = actor()) => {
  const sources = {
    clock: { read: async () => ({ today, timeZone: "Asia/Karachi" }) },
    people: fake.hr,
  } as unknown as AssistantSources;
  const answer = await answerAssistantQuestion(sources, context, { company_id: company, question });
  assistantAnswerSchema.parse(answer);
  if (answer.status !== "answered") throw new Error(JSON.stringify(answer));
  return answer as Extract<AssistantAnswer, { status: "answered" }>;
};

describe("self-service: the signed-in employee's own records (H11)", () => {
  const ali = actor("ali", ["hr.employee.read"]);

  it("reads the latest released payslip, leave, leave requests and loans", async () => {
    const fake = fakeHr();
    expect((await ask(fake, "my payslip", ali)).summary).toBe(
      "Your payslip for November 2026: gross PKR 100,000, deductions PKR 10,000, net pay PKR 90,000.",
    );
    expect(fake.reads).toEqual(["self 2026-12-01", "self 2026-11-01"]);
    expect((await ask(fake, "show my payslips for October 2026", ali)).summary).toBe(
      "No payslip has been released to you for October 2026.",
    );
    const leave = await ask(fake, "how much leave do I have", ali);
    expect(leave.summary).toBe("Your leave available: Annual Leave 10 days.");
    expect(leave.table?.rows).toEqual([["Annual Leave", "10", "12"]]);
    const requests = await ask(fake, "my leave requests", ali);
    expect(requests.summary).toBe("You have 1 leave request in December 2026.");
    expect(requests.evidence[0]).toMatchObject({
      label: "LVR-004",
      detail: expect.stringContaining("Pending manager"),
    });
    const loans = await ask(fake, "my loans", ali);
    expect(loans.summary).toBe("You have 1 loan or advance still being recovered: LN-001 PKR 35,000 outstanding.");
    expect(loans.table?.rows[1]).toEqual(["ADV-001", "PKR 10,000", "PKR 10,000", "PKR 0", "Settled"]);
  });

  it("says when the account has no employee link, and never answers while impersonating", async () => {
    expect((await ask(fakeHr(), "my payslip", actor("admin", ["hr.employee.read"]))).summary).toContain(
      "isn't linked to an employee record",
    );
    expect((await ask(fakeHr(), "my leave balance", actor("elsewhere", ["hr.employee.read"]))).summary).toContain(
      "isn't linked to an employee record in this company",
    );
    const impersonating = actor("ali", ["hr.employee.read"], { impersonationRequestId: "imp-1" });
    expect((await ask(fakeHr(), "my loans", impersonating)).summary).toContain("while you are impersonating");
  });
});

describe("performance, learning and settlements, read-only (H11)", () => {
  it("reads the performance cycle and an employee's goals", async () => {
    const fake = fakeHr();
    const cycle = await ask(fake, "performance review status");
    expect(cycle.summary).toBe(
      "FY 2026 appraisal is active (1 Jan 2026 to 31 Dec 2026, reviews due 31 Jan 2027): 2 reviews — 1 submitted, 1 published.",
    );
    expect(cycle.table?.rows).toEqual([["FY 2026 appraisal", "1 Jan 2026", "31 Dec 2026", "31 Jan 2027", "Active"]]);
    const goals = await ask(fake, "Ali Raza's goals");
    expect(goals.summary).toBe("EMP-111 Ali Raza has 2 goals (100% of the weighting set) in FY 2026 appraisal.");
    expect(goals.table?.rows[0]).toEqual(["Close books in 5 days", "5 working days", "60%", "31 Dec 2026", "Approved"]);
    expect((await ask(fake, "goals of Zara Malik")).summary).toBe(
      'I couldn\'t find performance goals for "Zara Malik" in the current cycle.',
    );
  });

  it("reads learning programmes, requests waiting, upcoming sessions and mandatory gaps", async () => {
    const fake = fakeHr();
    const programmes = await ask(fake, "what training do we offer");
    expect(programmes.summary).toBe("1 learning programme is active.");
    expect(programmes.table?.rows).toEqual([["LRN-001", "Fire safety", "Safety", "Classroom", "Yes"]]);
    const requests = await ask(fake, "pending training requests");
    expect(requests.summary).toBe("1 training request is waiting for a decision.");
    expect(requests.table?.rows).toEqual([["EMP-112 Sara Khan", "Fire safety", "waiting for HR"]]);
    const sessions = await ask(fake, "upcoming training sessions");
    expect(sessions.summary).toBe("1 training session is scheduled.");
    expect(sessions.table?.rows).toEqual([["Fire drill 2026-12-10", "10 Dec 2026", "Capt. Noor", "Plant hall", "20"]]);
    const gaps = await ask(fake, "who is missing mandatory training?");
    expect(gaps.summary).toBe(
      "1 mandatory training gap: employees without a valid completion of a mandatory programme.",
    );
    expect(gaps.table?.rows).toEqual([["Omar Shah", "Fire safety"]]);
  });

  it("reads final settlement statements with their net amount", async () => {
    const fake = fakeHr();
    const statements = await ask(fake, "pending final settlements");
    expect(statements.summary).toBe(
      "1 final settlement statement: STL-001 for EMP-111 Ali Raza, net PKR 9,999.50, waiting for approval. Settlement statements are prepared and approved on HR's settlement screen.",
    );
    expect((await ask(fake, "final settlement of Sara Khan")).summary).toBe(
      'I couldn\'t find a final settlement statement for "Sara Khan".',
    );
  });

  it("names the permission each needs", async () => {
    const fake = fakeHr();
    const none = actor("reader", ["hr.employee.read"]);
    expect((await ask(fake, "performance cycles", none)).summary).toContain("hr.performance.read");
    expect((await ask(fake, "training programmes", none)).summary).toContain("hr.learning.read");
    expect((await ask(fake, "final settlements", none)).summary).toContain("hr.employment_history.read");
    expect(fake.reads).toEqual([]);
  });

  it("is private, and never taken for an action", () => {
    for (const text of [
      "my payslip",
      "my leave balance",
      "my loans",
      "Ali Raza's goals",
      "pending training requests",
      "who is missing mandatory training?",
      "final settlement of Ali Raza",
    ]) {
      expect(aboutPeople(text), text).toBe(true);
      expect(matchActionRequest(text), text).toBeUndefined();
      expect(matchStepRequest(text), text).toBeUndefined();
    }
  });
});

describe("D20: expense claims are not available yet (H12)", () => {
  it.each([
    "Submit an expense claim",
    "create an expense claim for my taxi fare",
    "claim my travel expenses",
    "I want to get reimbursed for fuel",
    "show expense claims",
  ])("%s → said plainly, never a bank payment", async (text) => {
    expect(matchStepRequest(text)).toEqual({ message: expenseClaimMessage });
    expect(aboutPeople(text)).toBe(true);
    const sources = {
      clock: { read: async () => ({ today, timeZone: "Asia/Karachi" }) },
      people: fakeHr().hr,
    } as unknown as AssistantSources;
    const answer = await answerAssistantQuestion(sources, actor(), { company_id: company, question: text });
    expect(answer).toMatchObject({ status: "help", message: expenseClaimMessage });
  });

  it("leaves expenses paid from the bank, and expense reports, alone", () => {
    expect(matchActionRequest("add an expense")?.definition.id).toBe("expense.create");
    expect(matchStepRequest("show the expense report for November 2026")).toBeUndefined();
    expect(expenseClaimMessage).toContain('ask "add an expense"');
  });
});
