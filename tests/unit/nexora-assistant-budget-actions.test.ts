import { describe, expect, it, vi } from "vitest";
import type { AssistantAnswer } from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import { actionDefinition, type ActionSources } from "../../server/api/src/modules/assistant/actions/definitions.js";
import {
  confirmAction,
  continueAction,
  startAction,
  type ActionRequest,
  type ActionRuntime,
} from "../../server/api/src/modules/assistant/actions/engine.js";
import { matchStepRequest } from "../../server/api/src/modules/assistant/actions/requests.js";
import { growthOf } from "../../server/api/src/modules/assistant/actions/budget-versions.js";
import { MemoryActions } from "./assistant-action-memory.js";

/**
 * Phase BU: a budget version submitted to a chosen approver and decided by that reviewer (BU2);
 * revisions, scenarios and forecasts generated from a version, and new plans (BU3); transfers and
 * commitment closures raised and decided by another user (BU4).
 */
const company = "company-a";
const conversationId = "6b8c0d2e-5a7b-4c9d-8e1f-3a4b5c6d7e8f";
const all = [
  "budget.plan.read",
  "budget.plan.create",
  "budget.plan.submit",
  "budget.plan.approve",
  "budget.forecast.create",
  "budget.report.read",
  "budget.transfer.create",
  "budget.transfer.approve",
  "budget.commitment.close",
];
const actor = (userId = "user-a", permissions = all) =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId, displayName: userId, permissions },
  }) as unknown as BankingActorContext;

const periods = [
  { id: "p-nov", fiscal_calendar_id: "cal-26", number: 5, start: "2026-11-01", end: "2026-11-30", status: "open" },
  { id: "p-dec", fiscal_calendar_id: "cal-26", number: 6, start: "2026-12-01", end: "2026-12-31", status: "open" },
  { id: "p-jan", fiscal_calendar_id: "cal-26", number: 7, start: "2027-01-01", end: "2027-01-31", status: "open" },
];
const version = (state: string, overrides: Record<string, unknown> = {}) => ({
  id: "ver-1",
  company_id: company,
  plan_id: "plan-1",
  number: 1,
  name: "FY2026-27 Operating Budget — Baseline",
  kind: "baseline",
  state,
  version: 2,
  parent_id: null,
  cutoff: null,
  assumptions: {},
  approver_id: state === "draft" ? null : "user-b",
  created_by: "user-a",
  updated_by: "user-a",
  created_at: "2026-07-01T00:00:00Z",
  updated_at: "2026-07-01T00:00:00Z",
  total: "300000.00000000",
  plan_name: "FY2026-27 Operating Budget",
  plan_code: "BGT-001",
  fiscal_calendar_id: "cal-26",
  currency: "PKR",
  ...overrides,
});
const line = (id: string, code: string, name: string) => ({
  id,
  account_id: `acc-${id}`,
  account_code: code,
  account_name: name,
  account_type: "expense",
  dimensions: {},
  notes: "",
  allocations: periods.map((period) => ({ period_id: period.id, amount: "50000.00000000" })),
});

function fakes(state = "draft", options: { requests?: unknown[] } = {}) {
  let record = version(state);
  const lines = [line("rent", "710302", "Rent"), line("gas", "710403", "Gas")];
  const requests = (options.requests ?? []) as Record<string, unknown>[];
  const plans: Record<string, unknown>[] = [
    {
      id: "plan-1",
      company_id: company,
      code: "BGT-001",
      name: "FY2026-27 Operating Budget",
      fiscal_calendar_id: "cal-26",
      currency: "PKR",
      owner_id: "user-a",
      version: 1,
    },
  ];
  const detail = () => ({
    record,
    lines,
    comments: [],
    forecast_summary: null,
    history: [
      {
        id: "h1",
        entity: "budget_version",
        entity_id: "ver-1",
        record_version: 1,
        action: "created",
        actor_id: "user-a",
        reason: "x",
        occurred_at: "",
      },
    ],
    approvals: [],
  });
  const records = {
    directory: vi.fn(async () => ({
      plans,
      versions: [record],
      models: [],
      requests,
      policies: [],
      total: 1,
      request_total: requests.length,
      model_total: 0,
      plan_total: 1,
    })),
    detail: vi.fn(async () => detail()),
    options: vi.fn(async () => ({
      currency: "PKR",
      decimal_places: 2,
      permissions: [],
      calendars: [{ id: "cal-26", code: "2026", name: "FY 2026", year: 2026, start: "2026-07-01", end: "2027-06-30" }],
      periods,
      accounts: [],
      account_total: 0,
      departments: [],
      projects: [],
      cost_centres: [],
      branches: [],
      approvers: [
        { id: "user-a", name: "Maker A" },
        { id: "user-b", name: "Reviewer B" },
      ],
    })),
    createPlan: vi.fn(async () => {
      const plan = {
        id: "plan-9",
        company_id: company,
        code: "BGT-009",
        name: "Capex Budget",
        fiscal_calendar_id: "cal-26",
        currency: "PKR",
        owner_id: "user-a",
        version: 1,
      };
      plans.push(plan);
      return plan;
    }),
  };
  const governance = {
    action: vi.fn(async (_context: unknown, _id: string, input: { action: string }) => {
      record = {
        ...record,
        state: input.action === "submit" ? "submitted" : input.action === "approve" ? "approved" : "rejected",
        version: record.version + 1,
      };
      return detail();
    }),
    request: vi.fn(async (_context: unknown, input: { request: Record<string, unknown>; reason: string }) => {
      const saved = {
        id: "req-1",
        company_id: company,
        code: "BTR-001",
        kind: input.request.kind,
        payload: input.request,
        state: "submitted",
        version: 1,
        created_by: "user-a",
        updated_by: "user-a",
        created_at: "2026-12-09T10:00:00Z",
        reason: input.reason,
      };
      requests.push(saved);
      return saved;
    }),
    requestAction: vi.fn(async (_context: unknown, _id: string, input: { action: string }) => {
      Object.assign(requests[0]!, { state: input.action === "approve" ? "approved" : "rejected", version: 2 });
      return requests[0];
    }),
  };
  const forecasting = {
    generate: vi.fn(async () => {
      record = version("draft", { id: "ver-2", number: 2, kind: "revision", name: "Revision" });
      return detail();
    }),
  };
  const reporting = {
    report: vi.fn(async () => ({
      rows: [{ id: "rent:p-dec", available: "30000.00000000" }],
      commitments: [],
      commitment_total: 0,
      currency: "PKR",
    })),
  };
  return { records, governance, forecasting, reporting };
}
type Fake = ReturnType<typeof fakes>;

async function run(fake: Fake, id: string, request: ActionRequest, replies: string[] = [], context = actor()) {
  const store = new MemoryActions();
  const runtime: ActionRuntime = {
    action: {
      sources: { budget: fake } as unknown as ActionSources,
      context,
      company,
      today: async () => "2026-12-09",
    },
    owner: { tenantId: "tenant-a", companyId: company, userId: "user-a" },
    conversationId,
    store,
  };
  const definition = actionDefinition(id)!;
  let answer: AssistantAnswer = await startAction(runtime, definition, request);
  const prompts: string[] = [];
  for (const text of replies) {
    if (answer.status === "action") prompts.push(answer.action.prompt ?? "");
    const pending = (await store.open(runtime.owner, conversationId))!;
    answer = await continueAction(runtime, actionDefinition(pending.action)!, pending, text);
  }
  if (answer.status !== "action" || answer.action.state !== "awaiting_confirmation") return { answer, prompts };
  return { answer, prompts, done: await confirmAction(runtime, definition, answer.action.id, answer.action.version) };
}

describe("what people ask to do with budgets (BU2-BU4)", () => {
  const step = (text: string) => {
    const matched = matchStepRequest(text);
    return matched && "definition" in matched ? [matched.definition.id, matched.request] : matched;
  };
  it("reads steps, new versions, plans, transfers and closures", () => {
    expect(step("submit BGT-001")).toEqual(["budget-version.submit", { identifier: "BGT-001" }]);
    expect(step("approve the fleet budget")).toEqual(["budget-version.approve", { identifier: "fleet budget" }]);
    expect(step("reject BGT-001 version 2 because the rent is wrong")).toEqual([
      "budget-version.reject",
      { identifier: "BGT-001 version 2", fields: { reason: "the rent is wrong" } },
    ]);
    expect(step("revise BGT-001 by 5%")).toEqual([
      "budget-version.generate",
      { fields: { kind: "revision", source_version_id: "BGT-001", method: "copy", growth_percent: "5" } },
    ]);
    expect(step("make a scenario of the fleet budget with a 10% cut")).toEqual([
      "budget-version.generate",
      { fields: { kind: "scenario", source_version_id: "fleet budget", method: "copy", growth_percent: "-10" } },
    ]);
    expect(step("create a budget for FY2027-28 called Marketing Budget")).toEqual([
      "budget-plan.create",
      { fields: { name: "Marketing Budget", fiscal_calendar_id: "FY2027-28" } },
    ]);
    expect(step("transfer 50,000 budget from rent to gas in BGT-001")).toEqual([
      "budget-request.transfer",
      { fields: { version_id: "BGT-001", from_line_id: "rent", to_line_id: "gas", amount: "50000" } },
    ]);
    expect(step("close the commitment on PO-120")).toEqual([
      "budget-request.closure",
      { fields: { commitment_id: "PO-120" } },
    ]);
    expect(step("approve BTR-001")).toEqual(["budget-request.approve", { identifier: "BTR-001" }]);
    expect(step("forecast vs budget")).toBeUndefined();
    expect(step("request a budget exception")).toEqual({
      message: expect.stringMatching(/^A budget exception is raised from a purchase order/),
    });
  });
  it("reads a percentage change the way people say it", () => {
    expect(growthOf("5%")).toBe("5");
    expect(growthOf("a 10 percent cut")).toBe("-10");
    expect(growthOf("none")).toBe("0");
    expect(growthOf("-150%")).toBeUndefined();
  });
});

describe("budget version approval (BU2)", () => {
  it("submits a draft to an approver who didn't prepare it", async () => {
    const fake = fakes("draft");
    const { answer, done } = await run(fake, "budget-version.submit", { identifier: "BGT-001" }, [
      "Reviewer B",
      "skip",
    ]);
    expect(JSON.stringify(answer)).not.toContain("Maker A");
    expect(fake.governance.action.mock.calls[0]![2]).toMatchObject({
      company_id: company,
      expected_version: 2,
      action: "submit",
      approver_id: "user-b",
      reason: "Submitted for approval through the Nexora assistant.",
    });
    expect(done?.message).toMatch(/BGT-001 FY2026-27 Operating Budget, version 1 \(waiting for approval/);
  });

  it("lets only the assigned reviewer decide, never whoever prepared it", async () => {
    const mine = await run(fakes("submitted"), "budget-version.approve", { identifier: "BGT-001" });
    expect(JSON.stringify(mine.answer)).toContain(
      "You prepared or changed BGT-001 version 1, so another user must approve it: it was sent to Reviewer B",
    );
    const other = await run(
      fakes("submitted", {}),
      "budget-version.approve",
      { identifier: "BGT-001" },
      [],
      actor("user-c"),
    );
    expect(JSON.stringify(other.answer)).toContain("only the assigned reviewer can approve or reject it");
    const fake = fakes("submitted");
    const { done } = await run(
      fake,
      "budget-version.reject",
      { identifier: "BGT-001", fields: { reason: "Rent is too high" } },
      [],
      actor("user-b"),
    );
    expect(fake.governance.action.mock.calls[0]![2]).toMatchObject({
      action: "reject",
      reason: "Rent is too high",
      expected_version: 2,
    });
    expect(done?.message).toMatch(/rejected/);
  });

  it("refuses an approved version: a change is a new revision", async () => {
    const { answer } = await run(fakes("approved"), "budget-version.submit", { identifier: "BGT-001" });
    expect(JSON.stringify(answer)).toContain(
      "BGT-001 is approved: a change is made as a new revision, so I can't submit it",
    );
  });
});

describe("new budget versions and plans (BU3)", () => {
  it("copies a version as a revision with a percentage change", async () => {
    const fake = fakes("approved");
    const { done } = await run(
      fake,
      "budget-version.generate",
      {
        fields: { kind: "revision", source_version_id: "BGT-001", method: "copy", growth_percent: "5" },
      },
      ["skip", "skip"],
    );
    expect(fake.forecasting.generate.mock.calls[0]![1]).toMatchObject({
      company_id: company,
      source_version_id: "ver-1",
      kind: "revision",
      method: "copy",
      growth_percent: "5",
      cutoff: "2026-12-09",
      horizon: 12,
    });
    expect(done?.message).toMatch(/draft/);
  });

  it("works a forecast out from actual spending to the last month that has ended", async () => {
    const fake = fakes("approved");
    await run(fake, "budget-version.generate", { fields: { kind: "forecast", source_version_id: "BGT-001" } }, [
      "From actual spending",
      "skip",
      "skip",
      "skip",
    ]);
    expect(fake.forecasting.generate.mock.calls[0]![1]).toMatchObject({
      kind: "forecast",
      method: "historical",
      cutoff: "2026-11-30",
      history_from: "2026-07-01",
      history_to: "2026-11-30",
      growth_percent: "0",
      case: "expected",
    });
  });

  it("creates an empty plan for a fiscal year", async () => {
    const fake = fakes();
    const { done } = await run(fake, "budget-plan.create", { fields: { name: "Capex Budget" } }, [
      "FY2026-27",
      "skip",
      "skip",
    ]);
    expect(fake.records.createPlan.mock.calls[0]![1]).toMatchObject({
      name: "Capex Budget",
      fiscal_calendar_id: "cal-26",
    });
    expect(JSON.stringify(done)).toContain("BGT-009 has no version yet");
  });
});

describe("budget requests (BU4)", () => {
  it("raises a transfer between open months, checked against what is available", async () => {
    const fake = fakes("approved");
    const { answer } = await run(
      fake,
      "budget-request.transfer",
      {
        fields: { version_id: "BGT-001", from_line_id: "rent", to_line_id: "gas", amount: "50000" },
      },
      ["December", "January", "Gas cost more this winter"],
    );
    expect(JSON.stringify(answer)).toContain("Only PKR 30,000 is available in 710302 Rent for Dec 2026");
    expect(fake.governance.request).not.toHaveBeenCalled();
    const ok = fakes("approved");
    await run(
      ok,
      "budget-request.transfer",
      {
        fields: { version_id: "BGT-001", from_line_id: "rent", to_line_id: "gas", amount: "20000" },
      },
      ["Dec", "Jan 2027", "Gas cost more this winter"],
    );
    expect(ok.governance.request.mock.calls[0]![1]).toMatchObject({
      company_id: company,
      request: {
        kind: "transfer",
        version_id: "ver-1",
        from_line_id: "rent",
        from_period_id: "p-dec",
        to_line_id: "gas",
        to_period_id: "p-jan",
        amount: "20000",
      },
      reason: "Gas cost more this winter",
    });
  });

  it("never offers a month that has ended", async () => {
    const fake = fakes("approved");
    const { answer } = await run(
      fake,
      "budget-request.transfer",
      {
        fields: { version_id: "BGT-001", from_line_id: "rent" },
      },
      ["November"],
    );
    expect(JSON.stringify(answer)).toContain("Choose one of: Dec 2026, Jan 2027.");
  });

  it("lets another user approve a request, never whoever raised it", async () => {
    const request = {
      id: "req-1",
      company_id: company,
      code: "BTR-001",
      kind: "transfer",
      payload: {
        kind: "transfer",
        version_id: "ver-1",
        from_line_id: "rent",
        from_period_id: "p-dec",
        to_line_id: "gas",
        to_period_id: "p-jan",
        amount: "20000",
      },
      state: "submitted",
      version: 1,
      created_by: "user-a",
      updated_by: "user-a",
      created_at: "2026-12-09T10:00:00Z",
      reason: "Winter",
    };
    const mine = await run(fakes("approved", { requests: [{ ...request }] }), "budget-request.approve", {
      identifier: "BTR-001",
    });
    expect(JSON.stringify(mine.answer)).toContain(
      "You raised BTR-001, so another user with budget.transfer.approve must approve it",
    );
    const fake = fakes("approved", { requests: [{ ...request }] });
    const { answer, done } = await run(
      fake,
      "budget-request.approve",
      { identifier: "BTR-001" },
      ["skip"],
      actor("user-b"),
    );
    expect(JSON.stringify(answer)).toContain(
      "PKR 20,000 from 710302 Rent (Dec 2026) to 710403 Gas (Jan 2027) in BGT-001",
    );
    expect(fake.governance.requestAction.mock.calls[0]!.slice(1, 3)).toEqual([
      "req-1",
      expect.objectContaining({ action: "approve", expected_version: 1 }),
    ]);
    expect(done?.message).toMatch(/approved/);
  });
});
