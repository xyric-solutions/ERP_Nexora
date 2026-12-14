import { describe, expect, it, vi } from "vitest";
import type { BudgetReport } from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import { answerBudgetQuestion, isBudgetQuestion } from "../../server/api/src/modules/assistant/budget-questions.js";
import type { AssistantSources } from "../../server/api/src/modules/assistant/records.js";

/**
 * Phase BU (BU1): budget questions. A plan or version; budgets by year and state; budget against
 * actual with purchase commitments and what is available (D16), for any fiscal year, one account or
 * one month; accounts over budget; commitments; requests, controls, models and forecasts. Rule-based.
 */
const company = "company-a";
const actor = (permissions = ["budget.plan.read", "budget.report.read"]) =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId: "user-a", displayName: "User A", permissions },
  }) as unknown as BankingActorContext;

const calendars = [
  { id: "cal-26", code: "2026", name: "FY 2026", year: 2026, start: "2026-07-01", end: "2027-06-30" },
  { id: "cal-25", code: "2025", name: "FY 2025", year: 2025, start: "2025-07-01", end: "2026-06-30" },
];
const periods = [
  { id: "p-oct", fiscal_calendar_id: "cal-26", number: 4, start: "2026-10-01", end: "2026-10-31", status: "open" },
  { id: "p-nov", fiscal_calendar_id: "cal-26", number: 5, start: "2026-11-01", end: "2026-11-30", status: "open" },
  { id: "p-dec", fiscal_calendar_id: "cal-26", number: 6, start: "2026-12-01", end: "2026-12-31", status: "open" },
];
const plan = (code: string, name: string, calendar: string) => ({
  id: `plan-${code}`,
  company_id: company,
  code,
  name,
  fiscal_calendar_id: calendar,
  currency: "PKR",
  owner_id: "user-maker",
  version: 1,
});
const version = (code: string, name: string, calendar: string, overrides: Record<string, unknown> = {}) => ({
  id: `ver-${code}`,
  company_id: company,
  plan_id: `plan-${code}`,
  number: 1,
  name: `${name} — Baseline`,
  kind: "baseline",
  state: "approved",
  version: 3,
  parent_id: null,
  cutoff: null,
  assumptions: {},
  approver_id: "user-checker",
  created_by: "user-maker",
  updated_by: "user-checker",
  created_at: "2026-07-01T00:00:00Z",
  updated_at: "2026-07-02T00:00:00Z",
  total: "1000000.00000000",
  plan_name: name,
  plan_code: code,
  fiscal_calendar_id: calendar,
  currency: "PKR",
  ...overrides,
});
const row = (account: [string, string, string], period: (typeof periods)[number], values: Record<string, string>) => ({
  id: `line-${account[0]}:${period.id}`,
  account_id: account[0],
  account_code: account[1],
  account_name: account[2],
  account_type: "expense",
  period_id: period.id,
  period_start: period.start,
  period_end: period.end,
  dimensions: {},
  budget: "0",
  transfers: "0",
  actual: "0",
  commitment: "0",
  available: "0",
  variance: "0",
  variance_percent: null,
  utilization_percent: null,
  favorable: true,
  unbudgeted: false,
  ...values,
});
const rent: [string, string, string] = ["acc-rent", "710302", "Rent"];
const fuel: [string, string, string] = ["acc-fuel", "710502", "Vehicle Fuel"];
const misc: [string, string, string] = ["acc-misc", "719999", "Sundry Expenses"];
const report = (rows: ReturnType<typeof row>[], commitments: BudgetReport["commitments"] = []): BudgetReport => ({
  rows,
  total: rows.length,
  currency: "PKR",
  decimal_places: 2,
  as_of: "2026-12-09",
  policy: null,
  complete: true,
  issues: [],
  totals: { budget: "0", transfers: "0", actual: "0", commitment: "0", available: "0" },
  commitments,
  commitment_total: commitments.length,
});
const commitment = (code: string, remaining: string) => ({
  id: `c-${code}`,
  source_document_id: `doc-${code}`,
  source_code: code,
  source_line_id: "l1",
  account_id: fuel[0],
  account_code: fuel[1],
  account_name: fuel[2],
  dimensions: {},
  period_id: "p-nov",
  commitment_date: "2026-11-10",
  currency: "PKR",
  rate: "1",
  reserved: "100000.00000000",
  consumed: "0",
  remaining,
});

function sources(overrides: { versions?: ReturnType<typeof version>[]; reports?: Record<string, BudgetReport> } = {}) {
  const plans = [
    plan("BGT-001", "FY2026-27 Operating Budget", "cal-26"),
    plan("BGT-002", "FY2025-26 Operating Budget", "cal-25"),
  ];
  const versions = overrides.versions ?? [
    version("BGT-001", "FY2026-27 Operating Budget", "cal-26"),
    version("BGT-002", "FY2025-26 Operating Budget", "cal-25", { total: "2000000.00000000" }),
  ];
  const reports = overrides.reports ?? {
    "ver-BGT-001": report(
      [
        row(rent, periods[0]!, { budget: "100000", actual: "150000", available: "-50000" }),
        row(rent, periods[1]!, { budget: "100000", actual: "90000", available: "10000" }),
        row(fuel, periods[1]!, { budget: "200000", actual: "50000", commitment: "100000", available: "50000" }),
        row(misc, periods[1]!, { actual: "7000", available: "-7000", unbudgeted: true, id: "hash" }),
      ],
      [commitment("PO-001", "100000.00000000"), commitment("PO-002", "0")],
    ),
  };
  const directory = vi.fn(async () => ({
    plans,
    versions,
    models: [],
    requests: [],
    policies: [],
    total: versions.length,
    request_total: 0,
    model_total: 0,
    plan_total: plans.length,
  }));
  const reportFn = vi.fn(async (_context: unknown, query: { version_id?: string; period_id?: string }) => {
    const found = reports[query.version_id ?? ""] ?? report([]);
    return query.period_id ? { ...found, rows: found.rows.filter((r) => r.period_id === query.period_id) } : found;
  });
  const source = {
    clock: { read: async () => ({ today: "2026-12-09" }) },
    budget: {
      directory,
      detail: vi.fn(async (_context: unknown, _company: string, id: string) => ({
        record: versions.find((v) => v.id === id)!,
        lines: [
          {
            id: "line-rent",
            account_id: rent[0],
            account_code: rent[1],
            account_name: rent[2],
            account_type: "expense",
            dimensions: {},
            notes: "",
            allocations: [
              { period_id: "p-oct", amount: "100000.00000000" },
              { period_id: "p-nov", amount: "100000.00000000" },
            ],
          },
        ],
        comments: [],
        forecast_summary: null,
        history: [],
        approvals: [],
      })),
      options: vi.fn(async () => ({
        currency: "PKR",
        decimal_places: 2,
        permissions: [],
        calendars,
        periods,
        accounts: [],
        account_total: 0,
        departments: [],
        projects: [],
        cost_centres: [],
        branches: [],
        approvers: [{ id: "user-checker", name: "Checker One" }],
      })),
    },
    budgetReports: { spendAgainstAllocations: vi.fn(), report: reportFn },
  } as unknown as AssistantSources;
  return { source, reportFn, directory };
}
const ask = async (question: string, permissions?: string[], built = sources()) => {
  const answer = await answerBudgetQuestion(built.source, actor(permissions), company, question);
  return answer && "summary" in answer ? answer.summary : answer && "message" in answer ? answer.message : answer;
};

describe("assistant budget questions (BU1)", () => {
  it("recognises budget questions and leaves requests to change budgets alone", () => {
    for (const question of [
      "budget vs actual",
      "how much budget is left for vehicle fuel",
      "BGT-001",
      "which accounts are over budget",
      "budget commitments",
      "budget transfer requests",
      "what was the FY2025-26 budget",
      "budget for October 2026",
    ])
      expect(isBudgetQuestion(question), question).toBe(true);
    for (const question of [
      "create a budget",
      "submit BGT-001",
      "approve the fleet budget",
      "transfer 50000 budget from rent to gas",
      "show stock",
    ])
      expect(isBudgetQuestion(question), question).toBe(false);
  });

  it("describes a plan's version, its state and who approved it", async () => {
    expect(await ask("BGT-001")).toMatch(
      /^BGT-001 FY2026-27 Operating Budget, version 1 .* is an approved baseline: PKR 1,000,000 over 1 account\. It was approved by Checker One\./,
    );
    expect(await ask("BGT-404")).toMatch(/^I couldn't find a budget BGT-404/);
  });

  it("compares budget with actual and purchase commitments, giving what is available (D16)", async () => {
    const summary = await ask("budget vs actual");
    expect(summary).toMatch(/budget PKR 400,000, spent PKR 290,000/);
    expect(summary).toMatch(/PKR 100,000 committed on purchase orders; PKR 10,000 available \(97\.5% used\)/);
    expect(summary).toMatch(/Accounts with no budget had PKR 7,000 of spending/);
  });

  it("measures a past fiscal year to its end, not only the year containing today (D16)", async () => {
    const built = sources({
      reports: {
        "ver-BGT-002": report([
          row(
            rent,
            { ...periods[0]!, id: "p-25", start: "2025-10-01", end: "2025-10-31" },
            { budget: "500", actual: "400", available: "100" },
          ),
        ]),
      },
    });
    const summary = await ask("budget vs actual for FY2025-26", undefined, built);
    expect(summary).toMatch(
      /^Budget against actual for FY2025-26\. BGT-002 FY2025-26 Operating Budget: budget PKR 500, spent PKR 400; nothing committed/,
    );
    expect(built.reportFn).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ version_id: "ver-BGT-002", as_of: "2026-06-30" }),
    );
  });

  it("answers one account and one month", async () => {
    expect(await ask("budget vs actual for rent")).toMatch(
      /^710302 Rent, FY2026-27 to 9 Dec 2026: budget PKR 200,000, spent PKR 240,000, PKR 40,000 more than the budget to date/,
    );
    expect(await ask("how much budget is left for vehicle fuel")).toMatch(
      /PKR 50,000 available of PKR 200,000: PKR 50,000 spent and PKR 100,000 committed/,
    );
    expect(await ask("budget vs actual for October 2026")).toMatch(
      /^Budget against actual for Oct 2026\. BGT-001 FY2026-27 Operating Budget: budget PKR 100,000, spent PKR 150,000/,
    );
    expect(await ask("budget vs actual for petrol")).toMatch(/^No account matching "petrol" is budgeted/);
  });

  it("lists accounts over budget and spending without a budget", async () => {
    expect(await ask("which accounts are over budget")).toMatch(
      /^1 budgeted account is over budget for FY2026-27 to 9 Dec 2026: 1 spent more than the budget to date/,
    );
    expect(await ask("spending without a budget")).toMatch(
      /^1 account with spending in FY2026-27 .* has no budget .*: PKR 7,000 in total/,
    );
  });

  it("totals open purchase commitments and skips billed ones", async () => {
    expect(await ask("budget commitments")).toMatch(
      /^PKR 100,000 is committed on 1 approved purchase order not yet billed in FY2026-27 \(1 open commitment\)/,
    );
  });

  it("says plainly when nothing waits, and when there are no requests, controls, models or forecasts", async () => {
    expect(await ask("which budgets are waiting for approval")).toMatch(
      /^No budget version is waiting for approval\. 2 budget versions in total: 2 approved/,
    );
    expect(await ask("budget transfer requests")).toMatch(/^There are no budget transfer requests/);
    expect(await ask("budget control policy")).toMatch(/^Budget control isn't switched on/);
    expect(await ask("budget models")).toMatch(/^There are no budget models yet/);
    expect(await ask("forecast vs budget")).toMatch(/^There are no budget forecasts or scenarios yet/);
  });

  it("names the reviewer of a version waiting for approval", async () => {
    const built = sources({
      versions: [
        version("BGT-001", "FY2026-27 Operating Budget", "cal-26", { state: "submitted", approver_id: "user-a" }),
      ],
    });
    expect(await ask("budgets waiting for my approval", undefined, built)).toMatch(
      /^1 budget version is waiting for your approval/,
    );
    expect(await ask("budget vs actual", undefined, built)).toMatch(/has no approved budget yet/);
  });

  it("refuses without the budget permissions", async () => {
    expect(await ask("budget vs actual", ["budget.plan.read"])).toMatch(/budget\.report\.read, which you don't have/);
    expect(await ask("BGT-001", [])).toMatch(/budget\.plan\.read, which you don't have/);
  });
});
