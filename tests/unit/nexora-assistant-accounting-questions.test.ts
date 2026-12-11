import { describe, expect, it, vi } from "vitest";
import type { AssistantAnswer } from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import {
  answerAccountingQuestion,
  isAccountingQuestion,
} from "../../server/api/src/modules/assistant/accounting-questions.js";
import { fiscalYearOf } from "../../server/api/src/modules/assistant/fiscal-years.js";
import type { AssistantSources } from "../../server/api/src/modules/assistant/records.js";

/**
 * Phase A (A1): accounting questions read through Finance's own repositories — the trial balance,
 * the balance sheet, one account's balance and activity (D15), the general ledger for a period,
 * journals waiting to be posted, exchange rates and currencies, and fiscal years and periods from
 * the company's active calendars (D17).
 */
const company = "company-a";
const context = {
  tenantId: "tenant-a",
  actor: { tenantId: "tenant-a", userId: "user-a", displayName: "User A", permissions: [] },
} as unknown as BankingActorContext;

/** Posted ledger lines: [account id, date, debit, credit]. */
const accounts = [
  { id: "acc-cash", code: "230908", name: "Operating Bank", type: "asset", bank_account_id: "bank-1" },
  { id: "acc-debtors", code: "230201", name: "Debtors", type: "asset", bank_account_id: null },
  { id: "acc-capital", code: "310101", name: "Capital", type: "equity", bank_account_id: null },
  { id: "acc-sales", code: "410101", name: "Sales", type: "revenue", bank_account_id: null },
  { id: "acc-rent", code: "510301", name: "Rent", type: "expense", bank_account_id: null },
  { id: "acc-heading", code: "5103", name: "Premises", type: "expense", bank_account_id: null, is_header: true },
  { id: "acc-debtors-2", code: "230202", name: "Debtors Export", type: "asset", bank_account_id: null },
];
const lines: [string, string, number, number][] = [
  ["acc-cash", "2026-07-01", 1000, 0],
  ["acc-capital", "2026-07-01", 0, 1000],
  ["acc-debtors", "2026-10-15", 500, 0],
  ["acc-sales", "2026-10-15", 0, 500],
  ["acc-rent", "2026-11-05", 200, 0],
  ["acc-cash", "2026-11-05", 0, 200],
  ["acc-cash", "2026-11-20", 300, 0],
  ["acc-debtors", "2026-11-20", 0, 300],
];
const amount = (value: number) => `${value}.00000000`;

function fakeSources(options: { calendars?: unknown[]; noCalendarAccess?: boolean } = {}) {
  const run = vi.fn(async (_context: unknown, query: { report: string; as_of: string; offset: number }) => {
    const sums = new Map<string, { debit: number; credit: number }>();
    for (const [id, date, debit, credit] of lines) {
      if (date > query.as_of) continue;
      const account = accounts.find((entry) => entry.id === id)!;
      const key =
        query.report === "balance_sheet" && ["revenue", "expense"].includes(account.type) ? "retained-earnings" : id;
      const sum = sums.get(key) ?? { debit: 0, credit: 0 };
      sum.debit += debit;
      sum.credit += credit;
      sums.set(key, sum);
    }
    const rows = [...sums.entries()].map(([id, sum]) => {
      const account = accounts.find((entry) => entry.id === id);
      return {
        id,
        date: null,
        code: account?.code ?? "RETAINED",
        name: account?.name ?? "Accumulated earnings from posted income and expenses",
        type: account?.type ?? "equity",
        currency: "PKR",
        original: amount(sum.debit - sum.credit),
        debit: amount(sum.debit),
        credit: amount(sum.credit),
        balance: amount(sum.debit - sum.credit),
        presentation_balance: amount(sum.debit - sum.credit),
        rate: null,
        journal_id: null,
      };
    });
    return { base_currency: "PKR", rows: rows.slice(query.offset, query.offset + 100), total_rows: rows.length };
  });
  const journals = [
    {
      id: "j-1",
      display_number: "MJ-2026-000001",
      journal_date: "2026-11-05",
      state: "posted",
      total: "200.00",
      currency: "PKR",
      reference_number: "RENT",
      account: "acc-cash",
    },
    {
      id: "j-2",
      display_number: "MJ-2026-000002",
      journal_date: "2026-12-02",
      state: "draft",
      total: "50.00",
      currency: "PKR",
      reference_number: null,
      account: "acc-rent",
    },
    {
      id: "j-3",
      display_number: "MJ-2026-000003",
      journal_date: "2026-12-03",
      state: "submitted",
      total: "75.00",
      currency: "PKR",
      reference_number: null,
      account: "acc-rent",
    },
  ];
  const journalMatch = (query: { state?: string; nominal_id?: string; date_from?: string; date_to?: string }) =>
    journals.filter(
      (entry) =>
        (!query.state || entry.state === query.state) &&
        (!query.nominal_id || entry.account === query.nominal_id) &&
        (!query.date_from || entry.journal_date >= query.date_from) &&
        (!query.date_to || entry.journal_date <= query.date_to),
    );
  const calendar = (id: string, year: number, status: string) => ({
    id,
    company_id: company,
    year,
    period_start: `${year}-07-01`,
    period_end: `${year + 1}-06-30`,
    status,
    version: 1,
  });
  const calendars = options.calendars ?? [calendar("fy-2025", 2025, "active"), calendar("fy-2026", 2026, "active")];
  const periodsOf = (id: string) => {
    const found = calendars.find((entry) => (entry as { id: string }).id === id) as { year: number; id: string };
    return Array.from({ length: 12 }, (_, index) => {
      const start = new Date(Date.UTC(found.year, 6 + index, 1));
      const end = new Date(Date.UTC(found.year, 7 + index, 0));
      return {
        id: `${id}-p${index + 1}`,
        company_id: company,
        fiscal_calendar_id: id,
        period_number: index + 1,
        period_start: start.toISOString().slice(0, 10),
        period_end: end.toISOString().slice(0, 10),
        // November 2026 is soft-closed; October 2026 closed.
        status: start.toISOString().startsWith("2026-11")
          ? "soft_close"
          : start.toISOString().startsWith("2026-10")
            ? "closed"
            : "open",
        version: 1,
      };
    });
  };
  const denied = Object.assign(new Error("Fiscal calendar read permission is required."), { status: 403 });
  const sources = {
    clock: { read: async () => ({ today: "2026-12-09" }) },
    financeReports: {
      run,
      financialPosition: vi.fn(),
      fiscalYearContaining: vi.fn(async () => ({ start: "2026-01-01", end: "2026-12-31" })),
    },
    nominals: {
      list: vi.fn(async (_context: unknown, query: { search?: string }) => ({
        items: accounts
          .filter((entry) => `${entry.code} ${entry.name}`.toLowerCase().includes((query.search ?? "").toLowerCase()))
          .map((entry) => ({
            ...entry,
            company_id: company,
            account_status: "active",
            is_header: Boolean(entry.is_header),
            currency: null,
          })),
        next_cursor: null,
      })),
    },
    journals: {
      list: vi.fn(
        async (
          _context: unknown,
          query: { state?: string; nominal_id?: string; date_from?: string; date_to?: string },
        ) => ({
          items: journalMatch(query).map((entry) => ({ ...entry, account: undefined, company_id: company })),
          next_cursor: null,
        }),
      ),
      count: vi.fn(async (_context: unknown, query: { state?: string }) => journalMatch(query).length),
    },
    currencies: {
      listCompanyCurrencies: vi.fn(async () => ({
        items: [
          {
            currency_code: "PKR",
            currency_name: "Pakistani Rupee",
            is_base: true,
            status: "active",
            latest_rate: null,
            latest_rate_effective_date: null,
          },
          {
            currency_code: "USD",
            currency_name: "US Dollar",
            is_base: false,
            status: "active",
            latest_rate: "284.25000000",
            latest_rate_effective_date: "2026-11-01",
          },
        ],
        next_cursor: null,
      })),
      listCompanyCurrencyRates: vi.fn(
        async (
          _context: unknown,
          query: { source_currency: string; effective_on_or_before: string; limit: number },
        ) => ({
          items: [
            {
              id: "r-11",
              source_currency: "USD",
              target_currency: "PKR",
              rate: "284.250000000000000000",
              effective_date: "2026-11-01",
              status: "active",
            },
            {
              id: "r-09",
              source_currency: "USD",
              target_currency: "PKR",
              rate: "283.700000000000000000",
              effective_date: "2026-09-01",
              status: "active",
            },
            {
              id: "r-07",
              source_currency: "USD",
              target_currency: "PKR",
              rate: "282.700000000000000000",
              effective_date: "2026-07-01",
              status: "active",
            },
          ]
            .filter(
              (rate) =>
                rate.source_currency === query.source_currency && rate.effective_date <= query.effective_on_or_before,
            )
            .slice(0, query.limit),
          next_cursor: null,
        }),
      ),
    },
    calendars: {
      list: vi.fn(async function (this: unknown) {
        if (this !== sources.calendars) throw new Error("Called without its repository.");
        if (options.noCalendarAccess) throw denied;
        return { items: calendars, next_cursor: null };
      }),
      detail: vi.fn(async (_context: unknown, _company: string, id: string) => {
        if (options.noCalendarAccess) throw denied;
        return {
          calendar: calendars.find((entry) => (entry as { id: string }).id === id),
          periods: periodsOf(id),
          history: [],
          history_has_more: false,
        };
      }),
    },
  };
  return sources;
}
type Sources = ReturnType<typeof fakeSources>;
const ask = async (question: string, sources: Sources = fakeSources()) =>
  (await answerAccountingQuestion(
    sources as unknown as AssistantSources,
    context,
    company,
    question,
  )) as AssistantAnswer;
const said = (answer: AssistantAnswer | undefined) =>
  !answer
    ? ""
    : answer.status === "answered"
      ? [answer.summary, ...answer.evidence.map((entry) => `${entry.label}: ${entry.detail}`)].join(" | ")
      : "message" in answer
        ? String(answer.message)
        : "";

describe("what is asked (A1)", () => {
  it("reads accounting questions and leaves requests and other modules alone", () => {
    for (const question of [
      "trial balance",
      "show the trial balance as of 30 Nov 2026",
      "balance sheet",
      "general ledger last month",
      "balance of 230201",
      "230201 balance",
      "ledger for account Debtors last month",
      "journals for Debtors",
      "pending journals",
      "draft journals",
      "what is the USD rate today",
      "dollar rate on 15 September 2026",
      "USD rate history",
      "which currencies do we use",
      "what is our base currency",
      "what is the current fiscal year",
      "is December 2026 open",
      "can we post to last month",
      "which periods are closed",
    ])
      expect(isAccountingQuestion(question), question).toBe(true);
    for (const question of [
      "post MJ-2026-000002",
      "create a journal",
      "draft a journal entry",
      "close November 2026",
      "revenue this month",
    ])
      expect(isAccountingQuestion(question), question).toBe(false);
  });
});

describe("reports (A1)", () => {
  it("answers the trial balance as of a date, debit and credit balances equal", async () => {
    const answer = said(await ask("trial balance as of 31 Oct 2026"));
    expect(answer).toMatch(
      /^Trial balance as of 31 Oct 2026, from posted ledger entries: 4 accounts with a balance\. Debit balances PKR 1,500\.00, credit balances PKR 1,500\.00: it balances\./,
    );
    expect(answer).toMatch(/230908 Operating Bank: Asset: Dr PKR 1,000\.00/);
    expect(answer).toMatch(/410101 Sales: Revenue: Cr PKR 500\.00/);
    expect(said(await ask("trial balance as of yesterday-ish"))).toMatch(/couldn't read "yesterday-ish" as a date/);
  });

  it("answers the balance sheet with earnings in equity", async () => {
    expect(said(await ask("balance sheet"))).toMatch(
      /^Balance sheet as of 9 Dec 2026, from posted ledger entries\. Assets PKR 1,300\.00\. Liabilities PKR 0\.00\. Equity PKR 1,300\.00, including PKR 300\.00 of accumulated earnings from posted income and expenses\. Assets equal liabilities plus equity\./,
    );
  });

  it("summarises the general ledger for a period per account (from two trial balances)", async () => {
    const answer = said(await ask("general ledger last month"));
    expect(answer).toMatch(
      /Last month \(1 Nov 2026 to 30 Nov 2026\).*3 accounts moved, with debits PKR 500\.00 and credits PKR 500\.00/,
    );
    expect(answer).toMatch(
      /230908 Operating Bank: Opening Dr PKR 1,000\.00 · debits PKR 300\.00 · credits PKR 200\.00 · closing Dr PKR 1,100\.00/,
    );
  });
});

describe("one account (A1, D15)", () => {
  it("gives its balance as of a date, by code or by name", async () => {
    expect(said(await ask("balance of 230201"))).toMatch(
      /^230201 Debtors \(Asset\) has a balance of Dr PKR 200\.00 as of 9 Dec 2026, from posted ledger entries \(debits PKR 500\.00, credits PKR 300\.00 in all\)\./,
    );
    expect(said(await ask("what is the balance of Debtors as of 31 Oct 2026"))).toMatch(
      /Dr PKR 500\.00 as of 31 Oct 2026/,
    );
    expect(said(await ask("balance of 410101"))).toMatch(/Cr PKR 500\.00/);
  });

  it("gives its activity in a period with the journals touching it", async () => {
    const answer = said(await ask("ledger for account 230908 last month"));
    expect(answer).toMatch(
      /230908 Operating Bank, Last month \(1 Nov 2026 to 30 Nov 2026\), from posted ledger entries: opening balance Dr PKR 1,000\.00, debits PKR 300\.00, credits PKR 200\.00, closing balance Dr PKR 1,100\.00\. 1 journal touching it are listed|1 journal touching it/,
    );
    expect(answer).toMatch(/MJ-2026-000001: 5 Nov 2026 · Posted · PKR 200\.00 · Ref RENT/);
    expect(said(await ask("journals for 510301 this month"))).toMatch(
      /2 journals touching 510301 Rent, This month to date/,
    );
  });

  it("asks which account when a name matches several; a heading is said; a bank's balance is Banking's", async () => {
    expect(said(await ask("balance of debtors e"))).toMatch(/^230202 Debtors Export|Debtors Export/);
    expect(said(await ask("journals for Debtors"))).toMatch(/230201 Debtors/);
    expect(said(await ask("balance of debt"))).toMatch(
      /"debt" matches 2 accounts: 230201 Debtors, 230202 Debtors Export\. Name one by its code/,
    );
    expect(said(await ask("balance of 5103"))).toMatch(/5103 Premises is a heading in the chart of accounts/);
    expect(await ask("balance of Operating Bank")).toBeUndefined();
    expect(said(await ask("balance of 230908"))).toMatch(/Dr PKR 1,100\.00/);
    expect(await ask("balance of customer Acme")).toBeUndefined();
    expect(said(await ask("balance of 999999"))).toMatch(/couldn't find an account with the code 999999/);
  });
});

describe("journals waiting (A1)", () => {
  it("says what is waiting to be posted and what is still a draft", async () => {
    expect(said(await ask("pending journals"))).toMatch(
      /^1 manual journal is submitted and waiting to be posted\. 1 draft is not submitted yet: MJ-2026-000002\./,
    );
    expect(said(await ask("draft journals"))).toMatch(
      /^1 manual journal is still a draft \(not submitted\): MJ-2026-000002\./,
    );
  });
});

describe("currencies and rates (A1)", () => {
  it("gives the rate today, on a date and its history", async () => {
    expect(said(await ask("what is the USD rate today"))).toMatch(
      /^1 USD = 284\.25 PKR, effective 1 Nov 2026 \(the latest rate on or before today\)\./,
    );
    expect(said(await ask("dollar exchange rate on 15 September 2026"))).toMatch(
      /^1 USD = 283\.70 PKR, effective 1 Sep 2026 \(the rate in force on 15 Sep 2026\)\./,
    );
    expect(said(await ask("USD rate history"))).toMatch(
      /the last 3 rates up to 9 Dec 2026: from 282\.70 on 1 Jul 2026 to 284\.25 on 1 Nov 2026 \(up 1\.55\)/,
    );
    expect(said(await ask("USD rate on 1 June 2026"))).toMatch(/There is no active USD rate on or before 1 Jun 2026/);
  });

  it("refuses a currency the company doesn't use, says the base needs no rate, and leaves tax rates alone", async () => {
    expect(said(await ask("EUR rate"))).toMatch(
      /EUR isn't one of this company's currencies\. Its currencies are PKR \(base\), USD\./,
    );
    expect(said(await ask("PKR rate"))).toMatch(/PKR is the company's base currency/);
    expect(await ask("tax rate")).toBeUndefined();
    expect(await ask("VAT rate")).toBeUndefined();
  });

  it("lists the company's currencies and its base currency", async () => {
    expect(said(await ask("which currencies do we use"))).toMatch(
      /PKR \(Pakistani Rupee, base\), USD \(US Dollar; latest rate 284\.25 PKR from 1 Nov 2026\)/,
    );
    expect(said(await ask("what is our base currency"))).toMatch(/base currency is PKR \(Pakistani Rupee\)/);
  });
});

describe("fiscal years and periods (A1, D17)", () => {
  it("gives the current fiscal year and today's period", async () => {
    expect(said(await ask("what is the current fiscal year"))).toMatch(
      /^The current fiscal year is FY2026-27: 1 Jul 2026 to 30 Jun 2027 \(active\)\. Today \(9 Dec 2026\) is in period 6, Dec 2026, which is open: entries can be posted to it\. 10 of its 12 periods are open\./,
    );
  });

  it("says whether a period is open, soft-closed or closed", async () => {
    expect(said(await ask("is December 2026 open"))).toMatch(/^Yes\. FY2026-27 period 6, Dec 2026/);
    expect(said(await ask("is last month closed"))).toMatch(
      /^Yes\. FY2026-27 period 5, Nov 2026 .* is soft-closed: nothing can be posted to it until it is reopened/,
    );
    expect(said(await ask("can we post to 15 October 2026"))).toMatch(
      /^No\. FY2026-27 period 4, Oct 2026 .* closed and locked/,
    );
    expect(said(await ask("is period 1 open"))).toMatch(/^Yes\. FY2026-27 period 1, Jul 2026/);
    expect(said(await ask("is July 2028 open"))).toMatch(/^No fiscal period covers 1 Jul 2028/);
  });

  it("lists the periods by status", async () => {
    expect(said(await ask("which periods are closed"))).toMatch(
      /^2 periods are closed or soft-closed\. FY2025-26 .*: all 12 open; FY2026-27 .*: 10 open, 1 soft-closed, 1 closed\./,
    );
    expect(said(await ask("which periods are open"))).toMatch(/^22 periods are open\./);
  });

  it("Phase MD: lists the fiscal calendars, and one year's periods", async () => {
    expect(said(await ask("fiscal calendars"))).toMatch(
      /^The company has 2 fiscal years, each with its own calendar \(Finance › Fiscal periods\)\. The current one is FY2026-27\. FY2025-26 .*: all 12 open; FY2026-27 .*: 10 open, 1 soft-closed, 1 closed\./,
    );
    expect(said(await ask("list fiscal years"))).toMatch(/^The company has 2 fiscal years/);
    expect(said(await ask("periods of FY2025-26"))).toMatch(
      /^FY2025-26 \(1 Jul 2025 to 30 Jun 2026, active\): all 12 open\. \| FY2025-26 period 1 · Jul 2025/,
    );
    expect(said(await ask("periods of FY2030-31"))).toMatch(/FY2030-31.*FY2025-26.*FY2026-27/);
  });

  it("Phase MD: reads the general ledger detail of one account as its activity", () => {
    expect(isAccountingQuestion("general ledger detail for 1100 last month")).toBe(true);
    expect(isAccountingQuestion("gl detail of Cash")).toBe(true);
  });

  it("names the permission when calendars can't be read", async () => {
    expect(said(await ask("what is the current fiscal year", fakeSources({ noCalendarAccess: true })))).toMatch(
      /need platform\.fiscal_calendar\.read and platform\.accounting_period\.read/,
    );
  });

  it("D17: the fiscal year is the active calendar covering the date, not any calendar", async () => {
    const draft = {
      id: "fy-draft",
      company_id: company,
      year: 2026,
      period_start: "2026-01-01",
      period_end: "2026-12-31",
      status: "draft",
      version: 1,
    };
    const active = {
      id: "fy-26",
      company_id: company,
      year: 2026,
      period_start: "2026-07-01",
      period_end: "2027-06-30",
      status: "active",
      version: 1,
    };
    const sources = fakeSources({ calendars: [draft, active] });
    expect(await fiscalYearOf(sources as unknown as AssistantSources, context, company, "2026-12-09")).toEqual({
      start: "2026-07-01",
      end: "2027-06-30",
      year: 2026,
      status: "active",
    });
    expect(sources.financeReports.fiscalYearContaining).not.toHaveBeenCalled();
    // Only a draft covers the date: Finance's own lookup decides, as before.
    expect(await fiscalYearOf(sources as unknown as AssistantSources, context, company, "2026-03-01")).toEqual({
      start: "2026-01-01",
      end: "2026-12-31",
    });
    // Without calendar access, as before.
    const closed = fakeSources({ noCalendarAccess: true });
    expect(await fiscalYearOf(closed as unknown as AssistantSources, context, company, "2026-12-09")).toEqual({
      start: "2026-01-01",
      end: "2026-12-31",
    });
  });
});

describe("accounting reports that are only prototypes (A7)", () => {
  it("says plainly that they aren't available and names what is", async () => {
    expect(said(await ask("cash flow statement"))).toMatch(
      /^A cash flow statement isn't available in Nexora yet: the Cash Flow Statement report is still a prototype\. Ask for the trial balance/,
    );
    expect(said(await ask("show the journal register"))).toMatch(
      /^A journal register report isn't available in Nexora yet/,
    );
    expect(said(await ask("financial ratios"))).toMatch(/^Financial ratios aren't available in Nexora yet/);
    expect(said(await ask("what is our current ratio"))).toMatch(/^Financial ratios aren't available/);
    expect(said(await ask("chart of accounts templates"))).toMatch(/^Chart of accounts templates aren't available/);
  });

  it("leaves the bank cash flow summary and requests alone", () => {
    for (const question of ["cash flow summary", "create a cash flow statement", "unit conversion ratio"])
      expect(isAccountingQuestion(question), question).toBe(false);
  });
});
