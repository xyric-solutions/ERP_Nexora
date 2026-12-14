import { describe, expect, it, vi } from "vitest";
import type { AssistantAnswer } from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import type { AssistantSources } from "../../server/api/src/modules/assistant/records.js";
import { isOperationQuestion } from "../../server/api/src/modules/assistant/operation-questions.js";
import { isAssetQuestion } from "../../server/api/src/modules/assistant/asset-questions.js";
import { aboutPeople } from "../../server/api/src/modules/assistant/privacy.js";
import {
  answerSecurityQuestion,
  isSecurityQuestion,
} from "../../server/api/src/modules/assistant/security-questions.js";
import { answerReportQuestion, isReportQuestion } from "../../server/api/src/modules/assistant/report-questions.js";
import {
  answerDashboardQuestion,
  isDashboardQuestion,
} from "../../server/api/src/modules/assistant/dashboard-questions.js";

/**
 * Phase MD: Security read-only answers (decision 5b-2), the live Reports pages (each answered by the
 * report the page runs) and the business overview (headline figures from live totals, never samples).
 */
const company = "company-a";
const context = {
  tenantId: "tenant-a",
  actor: { tenantId: "tenant-a", userId: "user-a", displayName: "User A", permissions: [] },
} as unknown as BankingActorContext;
const clock = { read: async () => ({ today: "2026-12-10" }) };
const refused = () => Object.assign(new Error("Forbidden"), { status: 403 });
const summary = (answer: AssistantAnswer | undefined) =>
  answer?.status === "answered" ? answer.summary : answer && "message" in answer ? String(answer.message) : "";

// ——— Security ———

const role = {
  policy_id: "pol-1",
  role_code: "super_admin",
  display_name: "Super Administrator",
  lifecycle_state: "active",
  permissions: ["a", "b"],
};
const user = (id: string, name: string, roles: string[]) => ({
  id,
  display_name: name,
  username: name.toLowerCase().replace(/ /g, "."),
  status: "active",
  archived_at: null,
  role_names: roles,
});
function securitySources(overrides: Record<string, unknown> = {}) {
  const security = {
    listRoles: vi.fn(async () => ({ items: [role] })),
    listUsers: vi.fn(async (_context: unknown, filter: { role_policy_id?: string }) => ({
      items: filter.role_policy_id
        ? [user("user-a", "Ayesha Admin", ["Super Administrator"])]
        : [user("user-a", "Ayesha Admin", ["Super Administrator"]), user("user-b", "Bilal Reader", [])],
    })),
    getUser: vi.fn(async () => user("user-a", "Ayesha Admin", ["Super Administrator"])),
    listApprovals: vi.fn(async (_context: unknown, type: string, _offset: number, _limit: number, state: string) => ({
      items:
        (type === "assignment" && state === "pending") || (type === "user" && state === "submitted")
          ? [{ requested_at: "2026-12-01T09:00:00Z" }]
          : [],
    })),
    listAudit: vi.fn(async () => ({
      items: [{ action: "security.role.approved", occurred_at: "2026-12-02T10:00:00Z", actor_id: "user-a" }],
    })),
    ...overrides,
  };
  const companies = {
    listAccessibleCompanies: vi.fn(async () => [
      { id: company, code: "CO-001", name: "Alpha Ltd" },
      { id: "company-b", code: "CO-002", name: "Beta Ltd" },
    ]),
  };
  return { sources: { security, companies, clock } as unknown as AssistantSources, security };
}

describe("Phase MD: security questions (read-only)", () => {
  it("understands the security questions and leaves others alone", () => {
    for (const question of [
      "pending security approvals",
      "who has the super administrator role",
      "list roles",
      "recent audit events",
      "which roles do I have",
      "list users",
      "which companies can I access",
    ])
      expect(isSecurityQuestion(question), question).toBe(true);
    expect(isSecurityQuestion("list customers")).toBe(false);
  });

  it("counts requests waiting as pending or submitted, as the Security screens do", async () => {
    const { sources, security } = securitySources();
    const answer = await answerSecurityQuestion(sources, context, company, "pending security approvals");
    expect(summary(answer)).toBe(
      "2 security requests are waiting for approval: 1 role assignment request and 1 user change request. The oldest was made on 1 Dec 2026.",
    );
    expect(security.listApprovals).toHaveBeenCalledWith(expect.anything(), "user", 0, 50, "submitted");
  });

  it("names who holds a role, my roles, users, companies and the latest audit events", async () => {
    const { sources } = securitySources();
    const ask = (question: string) => answerSecurityQuestion(sources, context, company, question).then(summary);
    expect(await ask("who has the super administrator role")).toBe(
      "1 user holds the Super Administrator role: Ayesha Admin.",
    );
    expect(await ask("which roles do I have")).toBe("You hold 1 role: Super Administrator.");
    expect(await ask("list users")).toMatch(
      /^2 users, all active: Ayesha Admin \(Super Administrator\) and Bilal Reader \(no role\)/,
    );
    expect(await ask("which companies can I access")).toMatch(
      /^You can work in 2 companies: Alpha Ltd \(CO-001\) and Beta Ltd \(CO-002\)\. The one in use is Alpha Ltd\./,
    );
    expect(await ask("recent audit events")).toBe(
      "The latest security changes, newest first: role approved on 2 Dec 2026 by Ayesha Admin.",
    );
  });

  it("refuses while impersonating and explains a missing permission", async () => {
    const { sources } = securitySources({ listRoles: vi.fn(async () => Promise.reject(refused())) });
    const impersonating = { ...context, realActorId: "user-z" } as unknown as BankingActorContext;
    expect(summary(await answerSecurityQuestion(sources, impersonating, company, "list roles"))).toMatch(
      /not read while you are impersonating/,
    );
    const answer = await answerSecurityQuestion(sources, context, company, "list roles");
    expect(answer?.status).toBe("help");
    expect(summary(answer)).toMatch(/security\.authorization\.role\.read, which you don't have/);
  });
});

// ——— Live Reports pages ———

function reportSources(run = vi.fn()) {
  const banking = {
    listAccounts: vi.fn(async (_context: unknown, query: { search?: string }) => ({
      items: [
        { id: "bank-1", account_name: "Operating Bank", currency: "PKR", ledger_balance: "100.00" },
        { id: "bank-2", account_name: "Payroll Bank", currency: "PKR", ledger_balance: "50.00" },
      ].filter((item) => !query.search || item.account_name.toLowerCase().includes(query.search.toLowerCase())),
    })),
  };
  return { connectedReports: { run }, banking, clock } as unknown as AssistantSources;
}
const billReport = {
  report: "purchase-bill-detail-report",
  as_of: "2026-11-30",
  from: "2026-11-01",
  columns: [
    { key: "state", label: "State", kind: "text" },
    { key: "source", label: "Source", kind: "text" },
    { key: "line_count", label: "Lines", kind: "number" },
    { key: "subtotal", label: "Subtotal", kind: "amount" },
    { key: "tax", label: "Tax", kind: "amount" },
  ],
  rows: [
    {
      id: "b1",
      code: "BILL-001",
      name: "Lahore Supplies",
      currency: "PKR",
      values: { state: "approved", source: "PO-001", line_count: "2", subtotal: "1200.5", tax: "0" },
    },
  ],
  totals: [{ currency: "PKR", decimal_places: 2, values: { subtotal: "1200.5", tax: "0" } }],
  total_rows: 1,
  notes: ["Commercial approval is separate from accounting posting."],
};

describe("Phase MD: live report questions", () => {
  it("knows the live report names, and not the prototype ones", () => {
    for (const question of [
      "purchase bill details last month",
      "purchase register last month",
      "three-way match exceptions",
      "supplier payments outstanding",
      "bank book for Operating Bank",
      "RFQ comparison",
    ])
      expect(isReportQuestion(question), question).toBe(true);
    expect(isReportQuestion("cash flow statement")).toBe(false);
    expect(isReportQuestion("journal register last month")).toBe(false);
  });

  it("runs the page's own report for the period and keeps the money columns", async () => {
    const run = vi.fn(async () => billReport);
    const answer = await answerReportQuestion(reportSources(run), context, company, "purchase bill details last month");
    expect(run).toHaveBeenCalledWith(
      context,
      expect.objectContaining({
        company_id: company,
        report: "purchase-bill-detail-report",
        from: "2026-11-01",
        as_of: "2026-11-30",
      }),
    );
    expect(summary(answer)).toBe(
      "Purchase Bill Details, Last month (1 Nov 2026 to 30 Nov 2026): 1 purchase bill. Totals: Subtotal PKR 1,200.50, Tax PKR 0.00. Commercial approval is separate from accounting posting. The full report is on Reports › Purchase Bill Details.",
    );
    expect(answer?.status === "answered" && answer.table).toMatchObject({
      columns: ["Code", "Name", "State", "Source", "Subtotal", "Tax"],
      rows: [["BILL-001", "Lahore Supplies", "approved", "PO-001", "1,200.50", "0.00"]],
      total: ["Total", "PKR", "", "", "1,200.50", "0.00"],
    });
  });

  it("filters the bank book by one bank account, and asks when the name is unclear", async () => {
    const run = vi.fn(async () => ({
      ...billReport,
      report: "bank-account-activity-report",
      total_rows: 0,
      rows: [],
      totals: [],
      notes: [],
    }));
    const sources = reportSources(run);
    const answer = await answerReportQuestion(sources, context, company, "bank book for Operating Bank last month");
    expect(run).toHaveBeenCalledWith(context, expect.objectContaining({ bank_id: "bank-1", from: "2026-11-01" }));
    expect(summary(answer)).toMatch(
      /^Bank Account Activity for Operating Bank, Last month .*nothing to show: no bank movements\./,
    );
    expect(summary(await answerReportQuestion(sources, context, company, "bank book for Bank"))).toMatch(
      /More than one bank account matches "Bank": Operating Bank, Payroll Bank/,
    );
    expect(summary(await answerReportQuestion(sources, context, company, "bank book for last month"))).toMatch(
      /^Bank Account Activity, Last month/,
    );
  });

  it("says which permission a refused report needs", async () => {
    const run = vi.fn(async () => Promise.reject(refused()));
    const answer = await answerReportQuestion(reportSources(run), context, company, "supplier payments outstanding");
    expect(answer?.status).toBe("help");
    expect(summary(answer)).toMatch(/needs finance\.subledger\.report, which you don't have/);
  });
});

// ——— Business overview ———

function dashboardSources(overrides: Record<string, unknown> = {}) {
  return {
    clock,
    banking: {
      listAccounts: vi.fn(async () => ({
        items: [
          { currency: "PKR", ledger_balance: "1000.00" },
          { currency: "PKR", ledger_balance: "500.00" },
          { currency: "USD", ledger_balance: "20.00" },
        ],
      })),
    },
    subledger: {
      ageingTotals: vi.fn(async (_context: unknown, _company: string, side: string) => ({
        currencies: [
          side === "receivable"
            ? { currency: "PKR", outstanding: "800.00", days_over_90: "100.00" }
            : { currency: "PKR", outstanding: "300.00", days_over_90: "0" },
        ],
      })),
    },
    stock: { valuationSummary: vi.fn(async () => ({ currency: "PKR", rows: [{ total: "2500.00" }], others: [] })) },
    inventory: { belowLowStockLevel: vi.fn(async () => [{}, {}]) },
    financeReports: {
      run: vi.fn(async () => ({
        base_currency: "PKR",
        total_rows: 2,
        rows: [
          { id: "r", code: "4", name: "Sales", type: "revenue", balance: "-900.00" },
          { id: "e", code: "7", name: "Rent", type: "expense", balance: "400.00" },
        ],
      })),
    },
    sales: { salesTotal: vi.fn(async () => [{ currencies: 1, total: "900.00", base_currency: "PKR" }]) },
    ...overrides,
  } as unknown as AssistantSources;
}

describe("Phase MD: business overview from live totals", () => {
  it("understands dashboard and KPI questions only", () => {
    for (const question of [
      "dashboard",
      "what are our KPIs",
      "how is the business doing",
      "business overview",
      "key performance indicators",
    ])
      expect(isDashboardQuestion(question), question).toBe(true);
    for (const question of ["dashboard of sales orders", "how is customer CUS-001 doing", "list projects"])
      expect(isDashboardQuestion(question), question).toBe(false);
  });

  it("gives the headline figures, each from its module's posted totals", async () => {
    const answer = await answerDashboardQuestion(dashboardSources(), context, company, "how is the business doing");
    expect(summary(answer)).toBe(
      'As of 10 Dec 2026, from posted entries: cash and bank PKR 1,500.00 and USD 20.00; customers owe PKR 800.00; suppliers are owed PKR 300.00; stock on hand PKR 2,500.00; last month\'s net profit was PKR 500.00 on revenue of PKR 900.00. Ask about any line for the detail, for example "receivables ageing" or "profit and loss last month".',
    );
    const rows = answer?.status === "answered" ? answer.table?.rows : [];
    expect(rows).toContainEqual(["Customers owe, over 90 days overdue", "PKR 100.00"]);
    expect(rows).toContainEqual(["Products below their low-stock level", "2"]);
    expect(rows).toContainEqual(["Sales invoiced last month (Nov 2026)", "PKR 900.00"]);
    expect(rows).toContainEqual(["This month (Dec 2026) to date: net profit", "PKR 500.00"]);
  });

  it("leaves out what the user may not read, and says so", async () => {
    const sources = dashboardSources({ subledger: { ageingTotals: vi.fn(async () => Promise.reject(refused())) } });
    const answer = await answerDashboardQuestion(sources, context, company, "dashboard");
    expect(summary(answer)).toMatch(/Not included, because you don't have access: receivables, payables\./);
    expect(summary(answer)).not.toMatch(/customers owe/);
  });
});

describe("Phase MD: report names the other answers now read, and privacy", () => {
  it("reads ageing by customer or supplier, outstanding customer payments and the depreciation schedule", () => {
    expect(isOperationQuestion("payables ageing by supplier")).toBe(true);
    expect(isOperationQuestion("receivables ageing by customer")).toBe(true);
    expect(isOperationQuestion("customer payments outstanding")).toBe(true);
    expect(isAssetQuestion("depreciation schedule")).toBe(true);
  });

  it("keeps users, role holders and the security audit away from Gemini", () => {
    for (const question of [
      "list users",
      "who has the finance manager role",
      "which roles does Ayesha hold",
      "my roles",
      "recent audit events",
    ])
      expect(aboutPeople(question), question).toBe(true);
    expect(aboutPeople("what is the trial balance")).toBe(false);
  });
});
