import { describe, expect, it, vi } from "vitest";
import { assistantAnswerSchema } from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import { formatAmount } from "../../server/api/src/modules/assistant/aggregates.js";
import { dataIntent, understandingSchema } from "../../server/api/src/modules/assistant/intents/catalogue.js";
import { parseAssistantQuestion } from "../../server/api/src/modules/assistant/question.js";
import { answerAssistantQuestion } from "../../server/api/src/modules/assistant/service.js";
import type { AssistantTotals } from "../../server/api/src/modules/shared/assistant-totals.js";

/** Grouped totals (plan F4), bank balances per currency (U1) and the banking summary (U3). */
const company = "company-a";
const actor = {
  tenantId: "tenant-a",
  actor: { tenantId: "tenant-a", userId: "user-a", permissions: ["banking.payment.read"] },
} as unknown as BankingActorContext;
const clock = { read: async () => ({ today: "2026-12-03", timeZone: "Asia/Karachi" }) };

const row = (
  key: string,
  label: string,
  count: number,
  base: string | null,
  amounts: [string, string][],
  extra = {},
) => ({
  key,
  label,
  code: null,
  record_id: key,
  count,
  base_amount: base,
  amounts: amounts.map(([currency, amount]) => ({ currency, amount })),
  quantity: null,
  ...extra,
});
const totals = (rows: ReturnType<typeof row>[], overrides: Partial<AssistantTotals> = {}): AssistantTotals => ({
  base_currency: "PKR",
  count: rows.reduce((sum, entry) => sum + entry.count, 0),
  base_total: "0",
  unrated: 0,
  amounts: [],
  quantity: null,
  groups: rows.length,
  rows,
  ...overrides,
});

const kind = (question: string) => {
  const intent = parseAssistantQuestion(question) as Record<string, unknown> | null;
  if (!intent) return null;
  const {
    kind: name,
    source,
    group_by,
    state,
    rank,
    measure,
    period,
  } = intent as {
    kind: string;
    source?: string;
    group_by?: string;
    state?: string;
    rank?: { count: number; lowest?: true };
    measure?: string;
    period?: { kind: string; unit?: string; offset?: number };
  };
  if (name !== "aggregate") return name;
  return [
    source,
    group_by,
    state,
    rank ? `${rank.lowest ? "bottom" : "top"} ${rank.count}` : "",
    measure,
    period ? `${period.unit ?? period.kind}${period.offset ? period.offset : ""}` : "",
  ]
    .filter(Boolean)
    .join(" ");
};

describe("grouped totals: reading the question", () => {
  it("reads what is totalled, how it is grouped, the period, the status and top N", () => {
    expect(kind("Account-wise payments")).toBe("bank-payment bank_account default amount");
    expect(kind("bank payments by account this month")).toBe("bank-payment bank_account default amount month");
    expect(kind("Top 10 bank payments")).toBe("bank-payment document default top 10 amount");
    expect(kind("5 smallest bank receipts")).toBe("bank-receipt document default bottom 5 amount");
    expect(kind("major payments this month")).toBe("bank-payment document default top 10 amount month");
    expect(kind("Sales by customer")).toBe("sales customer default amount");
    expect(kind("top 5 customers by sales this quarter")).toBe("sales customer default top 5 amount quarter");
    expect(kind("Fuel by vehicle")).toBe("fleet-fuel vehicle default amount");
    expect(kind("fuel consumption by vehicle last month")).toBe("fleet-fuel vehicle default quantity month-1");
    expect(kind("Purchases by supplier this quarter")).toBe("purchase-bill supplier default amount quarter");
    expect(kind("purchase orders by supplier")).toBe("purchase-order supplier default amount");
    expect(kind("Total bank receipts this month")).toBe("bank-receipt none default amount month");
    expect(kind("How much did we pay last month?")).toBe("bank-payment none default amount month-1");
    expect(kind("how much did we spend on fuel last month")).toBe("fleet-fuel none default amount month-1");
    expect(kind("receipts by customer")).toBe("bank-receipt payer default amount");
    expect(kind("payments by expense head this year")).toBe("bank-payment nominal_account default amount year");
    expect(kind("monthly bank payments this year")).toBe("bank-payment month default amount year");
    expect(kind("transfers by account pair")).toBe("bank-transfer account_pair default amount");
    expect(kind("bank transfers by receiving account")).toBe("bank-transfer to_account default amount");
    expect(kind("pending bank payments by account")).toBe("bank-payment bank_account pending amount");
    expect(kind("bank payments including drafts by account")).toBe("bank-payment bank_account all amount");
    expect(kind("how many bank payments this month")).toBe("bank-payment none default count month");
  });

  it("leaves lists, counts, records, named parties and other documents to their own answers", () => {
    expect(kind("How many bank payments are there?")).toBe("directory");
    expect(kind("list draft bank payments")).toBe("directory");
    expect(kind("how many bank payments are pending approval")).toBe("directory");
    expect(kind("how much was bank payment BP-2026-00000319")).toBe("record");
    expect(kind("top 5 products by price")).toBe("directory");
    expect(kind("total sales this quarter")).toBe("report");
    expect(kind("who is our top customer by total sales")).toBe("top-customer-sales");
    // Anything the grammar can't place (a name, another kind of document) is not a total.
    expect(kind("payments to Summit Foods this month")).toBeNull();
    expect(kind("supplier payments by supplier")).toBeNull();
    expect(kind("sales orders by customer")).toBeNull();
    expect(kind("goods receipts by supplier")).toBeNull();
    expect(kind("stock transfers this month")).toBeNull();
    expect(kind("fuel by driver")).toBeNull();
  });

  it("reads the banking summary and bank balances with an as-of date", () => {
    expect(parseAssistantQuestion("Banking summary")).toEqual({
      kind: "report",
      report: "banking-summary",
      period: { kind: "relative", unit: "month", offset: 0 },
    });
    expect(parseAssistantQuestion("consolidated banking report for last month")).toMatchObject({
      report: "banking-summary",
      period: { unit: "month", offset: -1 },
    });
    expect(parseAssistantQuestion("payments and receipts by account")).toMatchObject({ report: "banking-summary" });
    expect(parseAssistantQuestion("total bank balance")).toEqual({ kind: "bank-balances" });
    expect(parseAssistantQuestion("bank balances as of 2026-11-30")).toEqual({
      kind: "bank-balances",
      asOf: "2026-11-30",
    });
  });
});

describe("grouped totals: answers", () => {
  it("groups posted bank payments by account for the period, with a total row and linked accounts", async () => {
    const assistantTotals = vi.fn(async () =>
      totals(
        [
          row("acc-1", "Operating Bank", 11, "3219100.00000000", [["PKR", "3219100.00000000"]]),
          row("acc-2", "Head Office Cash", 20, "235800.00000000", [["PKR", "235800.00000000"]]),
        ],
        { base_total: "3454900.00000000", amounts: [{ currency: "PKR", amount: "3454900.00000000" }] },
      ),
    );
    const answer = await answerAssistantQuestion({ payments: { assistantTotals }, clock } as never, actor, {
      company_id: company,
      question: "Bank payments by account last month",
    });
    expect(assistantAnswerSchema.parse(answer)).toEqual({
      status: "answered",
      summary:
        "Last month (2026-11-01 to 2026-11-30), by posting date: 31 bank payments (posted) totalling PKR 3,454,900.00. By bank account, largest first.",
      table: {
        caption: "Bank payments by bank account",
        columns: ["Bank account", "Documents", "Amount"],
        rows: [
          ["Operating Bank", "11", "PKR 3,219,100.00"],
          ["Head Office Cash", "20", "PKR 235,800.00"],
        ],
        total: ["Total", "31", "PKR 3,454,900.00"],
      },
      evidence: [
        {
          source: "bank-account",
          record_id: "acc-1",
          label: "Operating Bank",
          detail: "11 bank payments · PKR 3,219,100.00",
        },
        {
          source: "bank-account",
          record_id: "acc-2",
          label: "Head Office Cash",
          detail: "20 bank payments · PKR 235,800.00",
        },
      ],
      has_more: false,
    });
    expect(assistantTotals).toHaveBeenCalledWith(actor, {
      company_id: company,
      group_by: "bank_account",
      from: "2026-11-01",
      to: "2026-11-30",
      states: ["posted"],
      order: "highest",
      limit: 50,
    });
  });

  it("ranks documents by base amount across currencies and shows the converted column", async () => {
    const assistantTotals = vi.fn(async () =>
      totals(
        [
          row("bp-1", "BP-1", 1, "2842500.00000000", [["USD", "10000.00"]], { code: "BP-2026-00000001" }),
          row("bp-2", "BP-2", 1, "900000.00000000", [["PKR", "900000.00"]], { code: "BP-2026-00000002" }),
        ],
        {
          count: 40,
          groups: 40,
          base_total: "9000000.00000000",
          amounts: [
            { currency: "PKR", amount: "6157500.00" },
            { currency: "USD", amount: "10000.00" },
          ],
        },
      ),
    );
    const answer = await answerAssistantQuestion({ payments: { assistantTotals }, clock } as never, actor, {
      company_id: company,
      question: "top 2 bank payments",
    });
    expect(answer).toMatchObject({
      status: "answered",
      summary:
        "All dates, by posting date: 40 bank payments (posted) totalling PKR 9,000,000.00. In document currencies: PKR 6,157,500.00, USD 10,000.00, converted at the rate stored on each document. The 2 largest bank payments by base amount, of 40.",
      table: {
        columns: ["Document", "Amount", "In PKR"],
        rows: [
          ["BP-2026-00000001", "USD 10,000.00", "PKR 2,842,500.00"],
          ["BP-2026-00000002", "PKR 900,000.00", "PKR 900,000.00"],
        ],
      },
      evidence: [
        { source: "bank-payment", record_id: "bp-1", label: "BP-2026-00000001", detail: "USD 10,000.00" },
        { source: "bank-payment", record_id: "bp-2", label: "BP-2026-00000002", detail: "PKR 900,000.00" },
      ],
      has_more: true,
    });
    expect((answer as { table?: { total?: unknown } }).table?.total).toBeUndefined();
    expect(assistantTotals).toHaveBeenCalledWith(actor, expect.objectContaining({ group_by: "document", limit: 2 }));
  });

  it("answers zero as a total, and says how to count other statuses", async () => {
    const assistantTotals = vi.fn(async () => totals([], { base_total: "0", groups: 0 }));
    const answer = await answerAssistantQuestion({ receipts: { assistantTotals }, clock } as never, actor, {
      company_id: company,
      question: "Total bank receipts this month",
    });
    expect(answer).toEqual({
      status: "answered",
      summary:
        'This month to date (2026-12-01 to 2026-12-03), by posting date: there are no posted bank receipts, so the total is PKR 0.00. Ask for "bank receipts including drafts" to count every status.',
      evidence: [],
      has_more: false,
    });
  });

  it("says which groupings and statuses a source has instead of guessing", async () => {
    const assistantTotals = vi.fn();
    const setup = { payments: { assistantTotals }, fleet: { assistantFuelTotals: assistantTotals }, clock } as never;
    expect(
      await answerAssistantQuestion(setup, actor, { company_id: company, question: "bank payments by supplier" }),
    ).toMatchObject({
      summary:
        "Bank payments can't be totalled by supplier. They can be totalled by: bank account, nominal account, method, month, document.",
    });
    expect(
      await answerAssistantQuestion(setup, actor, { company_id: company, question: "draft fuel by vehicle" }),
    ).toMatchObject({ summary: "Fuel entries totals count every entry only." });
    expect(assistantTotals).not.toHaveBeenCalled();
  });

  it("shows litres for fuel and never reads a total it can't access", async () => {
    const assistantFuelTotals = vi.fn(async () =>
      totals(
        [row("veh-1", "LE13-1231 · Toyota Corolla", 3, "44548.90", [["PKR", "44548.90"]], { quantity: "160.30" })],
        {
          base_total: "44548.90",
          amounts: [{ currency: "PKR", amount: "44548.90" }],
          quantity: "160.30",
        },
      ),
    );
    const answer = await answerAssistantQuestion({ fleet: { assistantFuelTotals }, clock } as never, actor, {
      company_id: company,
      question: "fuel by vehicle last month",
    });
    expect(answer).toMatchObject({
      summary:
        "Last month (2026-11-01 to 2026-11-30), by entry date: 3 fuel entries totalling PKR 44,548.90. Fuel: 160.30 litres. By vehicle, largest first.",
      table: {
        columns: ["Vehicle", "Entries", "Litres", "Amount"],
        rows: [["LE13-1231 · Toyota Corolla", "3", "160.30", "PKR 44,548.90"]],
      },
      evidence: [{ source: "fleet-vehicle", record_id: "veh-1" }],
    });
    const missing = await answerAssistantQuestion({ clock } as never, actor, {
      company_id: company,
      question: "fuel by vehicle last month",
    });
    expect(missing.status).toBe("unavailable");
  });
});

describe("bank balances (U1) and the banking summary (U3)", () => {
  const balanceTotals = (asOf: string, pkr: string, usd: string) => ({
    as_of: asOf,
    base_currency: "PKR",
    items: [
      { currency: "PKR", ledger_balance: pkr, account_count: 4, rate: "1", rate_date: asOf, base_amount: pkr },
      {
        currency: "USD",
        ledger_balance: usd,
        account_count: 1,
        rate: "284.25000000",
        rate_date: "2026-11-01",
        base_amount: (Number(usd) * 284.25).toFixed(2),
      },
    ],
    base_total: (Number(pkr) + Number(usd) * 284.25).toFixed(2),
    missing_rates: [],
  });

  it("totals balances per currency with the rate used and a base grand total, active accounts only", async () => {
    const assistantBalanceTotals = vi.fn(async (_context: unknown, _company: string, asOf: string) =>
      balanceTotals(asOf, "262419198.00000000", "98218.00000000"),
    );
    const listAccounts = vi.fn(async () => ({
      items: [
        {
          id: "acc-1",
          account_name: "Operating Bank",
          bank_name: "Meezan",
          currency: "PKR",
          ledger_balance: "210862698.00000000",
        },
      ],
      next_cursor: null,
    }));
    const answer = await answerAssistantQuestion(
      { banking: { assistantBalanceTotals, listAccounts }, clock } as never,
      actor,
      {
        company_id: company,
        question: "What is our total bank balance?",
      },
    );
    expect(assistantAnswerSchema.parse(answer)).toMatchObject({
      summary:
        "Bank balances as of today (2026-12-03) across 5 active bank accounts, from posted ledger entries: PKR 262,419,198.00 (4 accounts), USD 98,218.00 (1 account). Converted to PKR at the latest company rates on or before 2026-12-03: USD 98,218.00 at 284.25 (rate of 2026-11-01) = PKR 27,918,466.50. Grand total: PKR 290,337,664.50.",
      table: {
        columns: ["Currency", "Accounts", "Balance", "Rate", "In PKR"],
        total: ["Total", "5", "", "", "PKR 290,337,664.50"],
      },
      evidence: [{ source: "bank-account", record_id: "acc-1", detail: "Meezan · Ledger balance: PKR 210,862,698.00" }],
    });
    expect(listAccounts).toHaveBeenCalledWith(actor, expect.objectContaining({ state: "active" }));
  });

  it("explains the balance change beside the banking documents for the period", async () => {
    const byAccount = (receipts: string) =>
      vi.fn(async () =>
        totals([row("acc-1", "Operating Bank", 2, receipts, [["PKR", receipts]])], {
          base_total: receipts,
          amounts: [{ currency: "PKR", amount: receipts }],
        }),
      );
    const assistantBalanceTotals = vi.fn(async (_context: unknown, _company: string, asOf: string) =>
      asOf === "2026-10-31" ? balanceTotals(asOf, "1000.00", "10.00") : balanceTotals(asOf, "1500.00", "10.00"),
    );
    const transfers = vi.fn(async () => totals([], { base_total: "0" }));
    const answer = await answerAssistantQuestion(
      {
        receipts: { assistantTotals: byAccount("700.00") },
        payments: { assistantTotals: byAccount("200.00") },
        bankTransfers: { assistantTotals: transfers },
        banking: { assistantBalanceTotals },
        clock,
      } as never,
      actor,
      { company_id: company, question: "banking summary for last month" },
    );
    expect(assistantAnswerSchema.parse(answer)).toMatchObject({
      summary:
        "Banking summary for last month (2026-11-01 to 2026-11-30), from posted bank receipts, payments and transfers. Receipts PKR 700.00 (2 receipts), payments PKR 200.00 (2 payments), transfers between accounts PKR 0.00 (0 transfers). Net movement PKR 500.00. Ledger balances of active bank accounts from 2026-10-31 to 2026-11-30: PKR 1,000.00 → PKR 1,500.00 (+500.00); USD 10.00 → USD 10.00 (+0.00); PKR 4,342.50 in all at the latest company rates. Balances also change with postings made outside Banking, such as customer receipts, supplier payments and payroll.",
      table: {
        columns: ["Bank account", "Receipts", "Payments", "Transfers in", "Transfers out", "Net movement"],
        rows: [["Operating Bank", "PKR 700.00", "PKR 200.00", "—", "—", "PKR 500.00"]],
        total: ["Total in PKR", "PKR 700.00", "PKR 200.00", "PKR 0.00", "PKR 0.00", "PKR 500.00"],
      },
    });
    expect(assistantBalanceTotals).toHaveBeenCalledWith(actor, company, "2026-10-31");
    expect(assistantBalanceTotals).toHaveBeenCalledWith(actor, company, "2026-11-30");
  });
});

describe("grouped totals: Gemini's reading and amounts", () => {
  const read = (reply: object) => dataIntent(understandingSchema.parse({ language: "en", scope: "data", ...reply }));
  it("accepts only groupings and statuses the source has", () => {
    expect(
      read({ intent: "aggregate", aggregate_source: "bank-receipt", group_by: "payer", period: "last month" }),
    ).toEqual({
      kind: "aggregate",
      source: "bank-receipt",
      group_by: "payer",
      period: { kind: "relative", unit: "month", offset: -1 },
      state: "default",
      measure: "amount",
    });
    expect(read({ intent: "aggregate", aggregate_source: "bank-payment", rank_count: 10 })).toMatchObject({
      group_by: "document",
      rank: { count: 10 },
    });
    expect(read({ intent: "aggregate", aggregate_source: "bank-payment", group_by: "payer" })).toBeNull();
    expect(read({ intent: "aggregate", aggregate_source: "sales", aggregate_state: "draft" })).toBeNull();
    expect(read({ intent: "aggregate" })).toBeNull();
    expect(read({ intent: "report", report: "banking-summary" })).toEqual({
      kind: "report",
      report: "banking-summary",
      period: { kind: "relative", unit: "month", offset: 0 },
    });
    expect(read({ intent: "topic", topic: "bank-balances", as_of: "2026-11-30" })).toEqual({
      kind: "bank-balances",
      asOf: "2026-11-30",
    });
  });

  it("formats amounts with grouped thousands, rounded half up to cents", () => {
    expect(formatAmount("27918466.5000000000", "PKR")).toBe("PKR 27,918,466.50");
    expect(formatAmount("0.005", "USD")).toBe("USD 0.01");
    expect(formatAmount("-4315000", "PKR")).toBe("PKR -4,315,000.00");
    expect(formatAmount("999.994999", null)).toBe("999.99");
    expect(formatAmount(-1n, "PKR")).toBe("PKR 0.00");
  });
});

describe("grouped totals: one ranked group", () => {
  it("reads a singular ranked noun as one, and leaves the all-time top customer to its own answer", () => {
    expect(kind("Top customer by sales")).toBe("top-customer-sales");
    expect(kind("top customer by sales this year")).toBe("sales customer default top 1 amount year");
    expect(kind("biggest supplier by purchases this quarter")).toBe(
      "purchase-bill supplier default top 1 amount quarter",
    );
  });
});
