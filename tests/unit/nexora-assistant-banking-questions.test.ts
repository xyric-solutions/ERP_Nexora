import { describe, expect, it, vi } from "vitest";
import type { AssistantAnswer } from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import { answerAssistantQuestion, type AssistantSources } from "../../server/api/src/modules/assistant/service.js";
import { isBankingQuestion } from "../../server/api/src/modules/assistant/banking-questions.js";

/**
 * Phase B: banking questions the grouped totals don't answer — transfers between two named
 * accounts, the exchange difference on transfers, unrealized revaluation results by currency,
 * the latest statement import per account, unmatched statement lines and unreconciled items.
 */
const company = "company-a";
const context = {
  tenantId: "tenant-a",
  actor: { tenantId: "tenant-a", userId: "reader", permissions: [] },
} as unknown as BankingActorContext;

type Totals = {
  base_currency: string;
  count: number;
  base_total: string | null;
  unrated: number;
  amounts: { currency: string; amount: string }[];
  rows: { label: string; count: number; base_amount: string | null; amounts: { currency: string; amount: string }[] }[];
};
const totals = (rows: Totals["rows"], extra: Partial<Totals> = {}): Totals => ({
  base_currency: "PKR",
  count: rows.reduce((sum, row) => sum + row.count, 0),
  base_total: rows.reduce((sum, row) => sum + Number(row.base_amount), 0).toFixed(8),
  unrated: 0,
  amounts: [{ currency: "PKR", amount: rows.reduce((sum, row) => sum + Number(row.base_amount), 0).toFixed(8) }],
  rows,
  ...extra,
});
const pkr = (label: string, count: number, value: number) => ({
  label,
  count,
  base_amount: value.toFixed(8),
  amounts: [{ currency: "PKR", amount: value.toFixed(8) }],
});

function sourcesWith(parts: Record<string, unknown>) {
  return {
    clock: { read: async () => ({ today: "2026-12-04" }) },
    ...parts,
  } as unknown as AssistantSources;
}
const ask = (sources: AssistantSources, question: string) =>
  answerAssistantQuestion(sources, context, { company_id: company, question });
const said = (answer: AssistantAnswer) =>
  answer.status === "answered" ? answer.summary : "message" in answer ? answer.message : JSON.stringify(answer);

describe("transfers between two named accounts", () => {
  const assistantTotals = vi.fn(async (_context: unknown, query: { group_by: string }) =>
    query.group_by === "account_pair"
      ? totals([
          pkr("Meezan Current → HBL Payroll", 2, 300000),
          pkr("HBL Payroll → Meezan Current", 1, 50000),
          pkr("Meezan Current → HBL Reserve", 4, 900000),
        ])
      : totals([]),
  );
  const listAccounts = vi.fn(async () => ({
    items: [{ account_name: "Meezan Current" }, { account_name: "HBL Payroll" }, { account_name: "HBL Reserve" }],
    next_cursor: null,
  }));
  const sources = sourcesWith({ bankTransfers: { assistantTotals }, banking: { listAccounts } });

  it("totals only the named direction, over the asked period, from posted transfers", async () => {
    const answer = await ask(sources, "Show transfers from Meezan Current to HBL Payroll this year");
    expect(answer.status).toBe("answered");
    expect(said(answer)).toMatch(/2026-01-01 to 2026-12-04/);
    expect(said(answer)).toMatch(/2 posted bank transfers Meezan Current → HBL Payroll totalling PKR 300,000.00./);
    expect(assistantTotals).toHaveBeenLastCalledWith(
      context,
      expect.objectContaining({
        company_id: company,
        group_by: "account_pair",
        states: ["posted"],
        from: "2026-01-01",
        to: "2026-12-04",
      }),
    );
  });

  it("reads short account names and the 'how much did we transfer' phrasing", async () => {
    const answer = await ask(sources, "How much did we transfer from Payroll to Meezan?");
    expect(said(answer)).toMatch(
      /All dates.*1 posted bank transfer HBL Payroll → Meezan Current totalling PKR 50,000.00./,
    );
  });

  it("says when an account name matches nothing, and when there were no transfers", async () => {
    expect(said(await ask(sources, "transfers from Nowhere Bank to HBL Payroll"))).toMatch(
      /couldn't find a bank account matching "Nowhere Bank"/,
    );
    expect(said(await ask(sources, "transfers from HBL Reserve to HBL Payroll"))).toMatch(
      /no posted bank transfers from HBL Reserve to HBL Payroll/,
    );
  });
});

describe("exchange difference on transfers", () => {
  it("compares what left the sending accounts with what arrived, in the base currency", async () => {
    const assistantTotals = vi.fn(async (_context: unknown, query: { group_by: string }) =>
      query.group_by === "from_account"
        ? totals([pkr("Meezan Current", 2, 1000000)], {
            amounts: [
              { currency: "PKR", amount: "500000.00000000" },
              { currency: "USD", amount: "1776.00000000" },
            ],
          })
        : totals([pkr("USD Collections", 2, 1005000)]),
    );
    const answer = await ask(
      sourcesWith({ bankTransfers: { assistantTotals } }),
      "What is the exchange difference on transfers this month?",
    );
    expect(said(answer)).toMatch(
      /PKR 1,000,000.00 left the sending accounts and PKR 1,005,000.00 arrived, an exchange gain of PKR 5,000.00 on 2 posted bank transfers/,
    );
    expect(assistantTotals).toHaveBeenCalledWith(
      context,
      expect.objectContaining({ from: "2026-12-01", to: "2026-12-04" }),
    );
  });

  it("says there is none when every transfer is in one currency", async () => {
    const assistantTotals = vi.fn(async () => totals([pkr("Meezan Current", 3, 750000)]));
    expect(said(await ask(sourcesWith({ bankTransfers: { assistantTotals } }), "fx gain/loss on transfers"))).toMatch(
      /no exchange difference on 3 posted bank transfers, all between accounts in PKR/,
    );
  });
});

describe("unrealized gain or loss by currency", () => {
  const revaluation = (voucher: string, currency: string, date: string, extra: Record<string, unknown> = {}) => ({
    id: voucher.toLowerCase(),
    voucher_number: voucher,
    state: "posted",
    revaluation_date: date,
    base_currency: "PKR",
    currency,
    closing_rate: "281.5",
    gain_loss_amount: "105000.00000000",
    direction: "gain",
    ...extra,
  });

  it("shows the latest posted revaluation of each currency", async () => {
    const list = vi.fn(async () => ({
      items: [
        revaluation("BRV-2026-000003", "USD", "2026-11-30"),
        revaluation("BRV-2026-000001", "USD", "2026-10-31", { gain_loss_amount: "-2000.00000000", direction: "loss" }),
        revaluation("BRV-2026-000002", "EUR", "2026-11-30", { gain_loss_amount: "-4000.00000000", direction: "loss" }),
        revaluation("BRV-2026-000004", "USD", "2026-12-03", { state: "submitted" }),
      ],
      next_cursor: null,
    }));
    const answer = await ask(sourcesWith({ bankRevaluations: { list } }), "unrealized gain or loss by currency");
    expect(answer.status).toBe("answered");
    if (answer.status !== "answered") return;
    expect(answer.summary).toMatch(/1 revaluation is not posted yet \(BRV-2026-000004 submitted\)/);
    expect(answer.table?.rows).toEqual([
      ["EUR", "BRV-2026-000002", "2026-11-30", "281.5 PKR", "Loss PKR 4,000.00"],
      ["USD", "BRV-2026-000003", "2026-11-30", "281.5 PKR", "Gain PKR 105,000.00"],
    ]);
  });

  it("says plainly when nothing has been revalued", async () => {
    const list = vi.fn(async () => ({ items: [], next_cursor: null }));
    expect(said(await ask(sourcesWith({ bankRevaluations: { list } }), "What is our unrealized FX loss?"))).toMatch(
      /No bank revaluation has been posted/,
    );
  });
});

describe("statement imports and reconciliation status", () => {
  const imported = (id: string, account: string, state: string, to: string) => ({
    id,
    bank_account_id: `acc-${account}`,
    bank_account_name: account,
    statement_reference: `STMT-${id}`,
    state,
    statement_date_from: "2026-11-01",
    statement_date_to: to,
    created_at: `${to}T10:00:00Z`,
    counts: { total: 3, error: 0 },
  });

  it("says no statement has been imported, and where uploading happens", async () => {
    const list = vi.fn(async () => ({ items: [], next_cursor: null }));
    const sources = sourcesWith({ bankStatements: { list, get: vi.fn() }, bankReconciliations: { list: vi.fn() } });
    expect(said(await ask(sources, "latest bank statement import"))).toMatch(
      /No bank statement has been imported yet.*Banking › Bank Statement/,
    );
    expect(said(await ask(sources, "show unmatched statement lines"))).toMatch(
      /No bank statement has been imported yet/,
    );
  });

  it("lists the latest import per account and the lines not yet matched", async () => {
    const list = vi.fn(async () => ({
      items: [
        imported("a", "Meezan Current", "finalized", "2026-10-31"),
        imported("b", "Meezan Current", "finalized", "2026-11-30"),
        imported("c", "HBL Reserve", "validated", "2026-11-30"),
      ],
      next_cursor: null,
    }));
    const get = vi.fn(async (_context: unknown, id: string) => ({
      id,
      lines: [
        {
          id: `${id}-1`,
          source_row_number: 2,
          inclusion_state: "included",
          transaction_date: "2026-11-05",
          amount: "1500.00000000",
          currency: "PKR",
          direction: "money_out",
          details: "Bank charge",
          reference: null,
        },
      ],
    }));
    const reconciliations = {
      list: vi.fn(async () => ({ items: [], next_cursor: null })),
      get: vi.fn(),
    };
    const sources = sourcesWith({ bankStatements: { list, get }, bankReconciliations: reconciliations });
    const latest = await ask(sources, "latest statement imports");
    if (latest.status !== "answered") throw new Error(JSON.stringify(latest));
    expect(latest.table?.rows.map((row) => [row[0], row[1], row[3]])).toEqual([
      ["HBL Reserve", "STMT-c", "validated"],
      ["Meezan Current", "STMT-b", "finalized"],
    ]);
    const unmatched = await ask(sources, "unmatched statement lines for Meezan Current");
    if (unmatched.status !== "answered") throw new Error(JSON.stringify(unmatched));
    expect(unmatched.summary).toMatch(/2 bank statement lines are not matched to the ledger yet for Meezan Current/);
    expect(unmatched.table?.rows[0]).toEqual([
      "Meezan Current",
      "STMT-a row 2",
      "2026-11-05",
      "Out PKR 1,500.00",
      "Bank charge",
    ]);
  });

  it("counts unreconciled ledger lines per account with Banking's reconciliation setup", async () => {
    const listAccounts = vi.fn(async () => ({
      items: [
        {
          id: "a",
          account_name: "Meezan Current",
          currency: "PKR",
          state: "active",
          ledger_balance: "210000.00000000",
          unreconciled_count: null,
        },
        {
          id: "b",
          account_name: "HBL Reserve",
          currency: "PKR",
          state: "active",
          ledger_balance: "5000.00000000",
          unreconciled_count: null,
        },
        {
          id: "c",
          account_name: "HBL Payroll",
          currency: "PKR",
          state: "active",
          ledger_balance: "1.00000000",
          unreconciled_count: null,
        },
      ],
      next_cursor: null,
    }));
    const setup = vi.fn(async (_context: unknown, query: { bank_account_id: string; period_start: string }) => {
      if (query.bank_account_id === "c")
        throw Object.assign(new Error("Too many"), { status: 409, code: "RECONCILIATION_LEDGER_POPULATION_TOO_LARGE" });
      return {
        currency: "PKR",
        available_transaction_count: query.bank_account_id === "a" ? 3 : 0,
        available_receipts: query.bank_account_id === "a" ? "160000.00000000" : "0.00000000",
        available_payments: query.bank_account_id === "a" ? "50000.00000000" : "0.00000000",
      };
    });
    const list = vi.fn(async () => ({
      items: [{ bank_account_id: "b", state: "approved", statement_date: "2026-11-30" }],
      next_cursor: null,
    }));
    const sources = sourcesWith({ banking: { listAccounts }, bankReconciliations: { list, get: vi.fn(), setup } });
    const all = await ask(sources, "How many unreconciled transactions are there?");
    if (all.status !== "answered") throw new Error(JSON.stringify(all));
    expect(all.summary).toMatch(
      /^At least 3 posted bank ledger lines are not reconciled yet across 3 active bank accounts, up to 2026-12-04 \(HBL Payroll: more than 2,000/,
    );
    expect(all.table?.rows).toEqual([
      ["Meezan Current", "Never reconciled", "3", "PKR 160,000.00", "PKR 50,000.00"],
      ["HBL Reserve", "2026-12-01", "0", "PKR 0.00", "PKR 0.00"],
      ["HBL Payroll", "Never reconciled", "More than 2,000", "—", "—"],
    ]);
    // From the day after the last approved reconciliation, up to today.
    expect(setup).toHaveBeenCalledWith(context, {
      company_id: company,
      bank_account_id: "b",
      period_start: "2026-12-01",
      period_end: "2026-12-04",
      statement_date: "2026-12-04",
    });
    expect(said(await ask(sources, "unreconciled items for HBL Reserve"))).toMatch(
      /^0 posted bank ledger lines are not reconciled yet on HBL Reserve/,
    );
  });

  it("says which currency an account is held in", async () => {
    const listAccounts = vi.fn(async () => ({
      items: [
        {
          id: "u",
          account_name: "Scale Test USD Collections",
          currency: "USD",
          state: "active",
          ledger_balance: "18524.00000000",
        },
        {
          id: "o",
          account_name: "Scale Test Operating Bank",
          currency: "PKR",
          state: "active",
          ledger_balance: "1.00000000",
        },
      ],
      next_cursor: null,
    }));
    const sources = sourcesWith({ banking: { listAccounts } });
    expect(said(await ask(sources, "What currency is Scale Test USD Collections in?"))).toBe(
      "Scale Test USD Collections is held in USD.",
    );
    expect(said(await ask(sources, "currency of the Operating bank account"))).toBe(
      "Scale Test Operating Bank is held in PKR.",
    );
  });

  it("answers unavailable without the banking permission", async () => {
    const listAccounts = vi.fn(async () => {
      throw Object.assign(new Error("Forbidden"), { status: 403 });
    });
    expect(
      (
        await ask(
          sourcesWith({ banking: { listAccounts }, bankReconciliations: { list: vi.fn(), setup: vi.fn() } }),
          "unreconciled transactions",
        )
      ).status,
    ).toBe("unavailable");
  });
});

describe("questions left to the grammar", () => {
  it.each([
    "list bank statement imports",
    "list bank reconciliations",
    "show bank transfers this month",
    "bank balances",
  ])("%s is not one of these", (question) => expect(isBankingQuestion(question)).toBe(false));
});
