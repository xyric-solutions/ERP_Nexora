import { describe, expect, it, vi } from "vitest";
import type { AssistantAnswer } from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import { answerAssistantQuestion, type AssistantSources } from "../../server/api/src/modules/assistant/service.js";
import { isSalesQuestion } from "../../server/api/src/modules/assistant/sales-questions.js";
import { OperationalError } from "../../server/api/src/modules/shared/operational-transaction.js";

/**
 * Phase S (S4): sales questions — what is owed on one invoice and unpaid invoices from Sales'
 * own balances for a user without Finance's receivables access (D10), sales by product, orders
 * left to deliver or invoice, sales approvals waiting for me, and recurring bills with their
 * next billing period.
 */
const company = "company-a";
const actor = (permissions: string[]) =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId: "maker", permissions },
  }) as unknown as BankingActorContext;
const salesOnly = actor(["sales.document.read"]);
const withFinance = actor(["sales.document.read", "finance.subledger.read"]);

const invoice = (code: string, extra: Record<string, unknown>) => ({
  id: `id-${code}`,
  code,
  kind: "invoice",
  state: "approved",
  customer_code: "CUS-001",
  customer_name: "Lahore Traders",
  currency: "PKR",
  total_amount: "3540",
  due_date: "2026-11-20",
  posting_state: "posted",
  outstanding: "3540",
  ...extra,
});
const invoices = [
  invoice("INV-001", { outstanding: "1000" }),
  invoice("INV-002", { outstanding: "0" }),
  invoice("INV-003", { outstanding: null, posting_state: "unprepared" }),
  invoice("INV-004", { state: "draft", outstanding: null, posting_state: "unprepared" }),
  invoice("INV-005", { due_date: "2026-12-31" }),
  invoice("INV-006", { posting_state: "reversed", outstanding: "0" }),
  invoice("INV-007", { outstanding: "-200" }),
];
const receivablesDenied = () =>
  new OperationalError(403, "PERMISSION_DENIED", "Receivables read access is required for this company.");
const receivablesRead = (context: BankingActorContext) => {
  if (!context.actor.permissions.includes("finance.subledger.read")) throw receivablesDenied();
};

function fakeSales() {
  return {
    list: vi.fn(async (_context: unknown, _query: unknown, exact?: string) => ({
      items: invoices.filter((item) => item.code.toLowerCase() === exact),
      total: 0,
    })),
    overdueInvoices: vi.fn(async (context: BankingActorContext) => {
      receivablesRead(context);
      return [{ id: "id-INV-001", code: "INV-001", currency: "PKR", overdue: "1000", as_of: "2026-12-04" }];
    }),
    unpaidInvoices: vi.fn(async (context: BankingActorContext) => {
      receivablesRead(context);
      return [{ id: "id-INV-001", code: "INV-001", currency: "PKR", amount: "1000", as_of: "2026-12-04" }];
    }),
    ordersInPeriod: vi.fn(),
    topCustomerSales: vi.fn(async (context: BankingActorContext) => {
      receivablesRead(context);
      return [];
    }),
    salesTotal: vi.fn(async (context: BankingActorContext) => {
      receivablesRead(context);
      return [];
    }),
    assistantTotals: vi.fn(async (context: BankingActorContext, query: { group_by: string }) => {
      receivablesRead(context);
      return {
        base_currency: "PKR",
        count: 3,
        base_total: "9000.00000000",
        unrated: 0,
        amounts: [{ currency: "PKR", amount: "9000.00000000" }],
        quantity: "12",
        groups: 2,
        total_count: 3,
        rows:
          query.group_by === "product"
            ? [
                {
                  key: "prd-1",
                  label: "LED panel",
                  code: "PRD-001",
                  record_id: "prd-1",
                  count: 2,
                  base_amount: "6000.00000000",
                  amounts: [{ currency: "PKR", amount: "6000.00000000" }],
                  quantity: "4",
                },
                {
                  key: "prd-2",
                  label: "Installation",
                  code: "PRD-002",
                  record_id: "prd-2",
                  count: 1,
                  base_amount: "3000.00000000",
                  amounts: [{ currency: "PKR", amount: "3000.00000000" }],
                  quantity: "8",
                },
              ]
            : [
                {
                  key: "all",
                  label: "All",
                  code: null,
                  record_id: null,
                  count: 3,
                  base_amount: "9000.00000000",
                  amounts: [{ currency: "PKR", amount: "9000.00000000" }],
                  quantity: null,
                },
              ],
      };
    }),
    assistantOpenInvoices: vi.fn(async (_context: unknown, _company: string, _limit: number, dueBefore?: string) => {
      const items = [
        {
          id: "id-INV-001",
          code: "INV-001",
          customer_code: "CUS-001",
          customer_name: "Lahore Traders",
          currency: "PKR",
          total: "3540",
          outstanding: "1000",
          document_date: "2026-11-01",
          due_date: "2026-11-20",
        },
        {
          id: "id-INV-005",
          code: "INV-005",
          customer_code: "CUS-002",
          customer_name: "Karachi Mart",
          currency: "PKR",
          total: "3540",
          outstanding: "3540",
          document_date: "2026-12-01",
          due_date: "2026-12-31",
        },
      ].filter((row) => !dueBefore || row.due_date < dueBefore);
      const owed = items.reduce((sum, row) => sum + Number(row.outstanding), 0);
      return { items, total: items.length, owed: items.length ? [{ currency: "PKR", amount: String(owed) }] : [] };
    }),
    assistantOpenOrders: vi.fn(async (_context: unknown, _company: string, want: string) => ({
      items:
        want === "invoice"
          ? []
          : [
              {
                id: "id-SO-001",
                code: "SO-001",
                customer_code: "CUS-001",
                customer_name: "Lahore Traders",
                currency: "PKR",
                document_date: "2026-11-02",
                lines_to_deliver: 2,
                lines_to_invoice: 1,
                value_to_invoice: "1500",
              },
            ],
      total: want === "invoice" ? 0 : 1,
    })),
    overview: vi.fn(async () => ({
      counts: [],
      navigation_counts: { quotations: 1, "pick-pack-delivery": 0, receipts: 0, "recurring-bills": 1 },
      notices: [
        {
          id: "e1",
          document_id: "id-QTN-015",
          code: "QTN-015",
          kind: "quotation",
          action: "submit",
          at: "2026-12-03T09:00:00Z",
          actor_name: "Chris Checker",
        },
        {
          id: "e2",
          document_id: "id-QTN-011",
          code: "QTN-011",
          kind: "quotation",
          action: "approve",
          at: "2026-12-02T09:00:00Z",
          actor_name: "Chris Checker",
        },
        // The user's own approvals (a reviewer-less quotation, an order they confirmed) are no news.
        {
          id: "e3",
          document_id: "id-QTN-012",
          code: "QTN-012",
          kind: "quotation",
          action: "approve",
          at: "2026-12-01T09:00:00Z",
          actor_name: "maker",
        },
        {
          id: "e4",
          document_id: "id-SO-012",
          code: "SO-012",
          kind: "order",
          action: "approve",
          at: "2026-12-01T09:00:00Z",
          actor_name: "Someone Else",
        },
      ],
    })),
    assistantRecurringBills: vi.fn(async () => [
      {
        id: "id-RB-001",
        code: "RB-001",
        state: "approved",
        enabled: true,
        frequency: "monthly",
        start_date: "2026-10-15",
        end_date: null,
        currency: "PKR",
        net_amount: "3200",
        customers: [
          { id: "cus-1", code: "CUS-001", name: "Lahore Traders" },
          { id: "cus-2", code: "CUS-002", name: "Karachi Mart" },
        ],
        billed: ["cus-1@2026-11-01", "cus-2@2026-11-01", "cus-1@2026-12-01"],
      },
      {
        id: "id-RB-002",
        code: "RB-002",
        state: "approved",
        enabled: false,
        frequency: "quarterly",
        start_date: "2026-01-01",
        end_date: null,
        currency: "PKR",
        net_amount: "9000",
        customers: [{ id: "cus-1", code: "CUS-001", name: "Lahore Traders" }],
        billed: [],
      },
      {
        id: "id-RB-003",
        code: "RB-003",
        state: "approved",
        enabled: true,
        frequency: "weekly",
        start_date: "2026-11-02",
        end_date: null,
        currency: "PKR",
        net_amount: "500",
        customers: [{ id: "cus-3", code: "CUS-003", name: "Quetta Foods" }],
        billed: ["cus-3@2026-11-30"],
      },
    ]),
  };
}
const sourcesWith = (sales = fakeSales()) =>
  ({ clock: { read: async () => ({ today: "2026-12-04" }) }, sales }) as unknown as AssistantSources;
const ask = (question: string, context = withFinance, sources = sourcesWith()) =>
  answerAssistantQuestion(sources, context, { company_id: company, question });
const said = (answer: AssistantAnswer) =>
  answer.status === "answered" ? answer.summary : "message" in answer ? String(answer.message) : JSON.stringify(answer);

describe("what is owed on one invoice (D10)", () => {
  it.each([
    [
      "how much is outstanding on INV-001?",
      "INV-001 for Lahore Traders (CUS-001): PKR 1,000.00 of PKR 3,540.00 is still owed, due 20 Nov 2026 (14 days overdue).",
    ],
    ["is INV-002 paid?", "INV-002 for Lahore Traders (CUS-001) is fully paid (PKR 3,540.00)."],
    [
      "balance of INV-003",
      "INV-003 for Lahore Traders (CUS-001) (PKR 3,540.00) is approved, but its accounting isn't posted yet (not prepared), so nothing is owed on it in receivables yet.",
    ],
    [
      "what's owed on INV-004",
      "INV-004 for Lahore Traders (CUS-001) (PKR 3,540.00) is a draft, so nothing is owed on it: an invoice is owed once it is approved and its accounting is posted.",
    ],
    [
      "how much is still due on invoice INV-005",
      "INV-005 for Lahore Traders (CUS-001): PKR 3,540.00 (the whole invoice) is still owed, due 31 Dec 2026.",
    ],
    [
      "INV-006 outstanding",
      "INV-006 for Lahore Traders (CUS-001) (PKR 3,540.00) had its accounting reversed, so nothing is owed on it.",
    ],
    [
      "what is the balance on INV-007",
      "INV-007 for Lahore Traders (CUS-001) is overpaid: PKR 200.00 more than its PKR 3,540.00 was received or credited.",
    ],
  ])("%s", async (question, answer) => {
    // Sales' own figures: no Finance permission needed, as on the Sales screen.
    const result = await ask(question, salesOnly);
    expect(said(result)).toBe(answer);
    expect(result.status === "answered" && result.evidence[0]).toMatchObject({
      source: "sales-invoice",
      label: question.match(/INV-\d+/)![0],
    });
  });

  it("says plainly when the invoice isn't there", async () => {
    expect(said(await ask("how much is due on INV-999"))).toBe(
      "I couldn't find sales invoice INV-999. Check the code and ask again.",
    );
  });
});

describe("unpaid invoices and sales totals without Finance's receivables access (D10)", () => {
  it("answers unpaid and overdue invoices from Sales' own balances", async () => {
    const sales = fakeSales();
    const unpaid = await ask("show unpaid invoices", salesOnly, sourcesWith(sales));
    expect(said(unpaid)).toBe(
      "From Sales' own invoice balances (you don't have Finance's receivables access): 2 approved invoices still have an amount owed, PKR 4,540.00 in all, the oldest due first.",
    );
    expect(unpaid.status === "answered" && unpaid.evidence.map((entry) => entry.label)).toEqual(["INV-001", "INV-005"]);
    expect(sales.unpaidInvoices).not.toHaveBeenCalled();
    const overdue = await ask("which invoices are overdue", salesOnly, sourcesWith(sales));
    expect(said(overdue)).toBe(
      "From Sales' own invoice balances (you don't have Finance's receivables access): 1 invoice past its due date still has an amount owed, PKR 1,000.00 in all, the oldest first.",
    );
    expect(sales.assistantOpenInvoices).toHaveBeenLastCalledWith(
      expect.anything(),
      company,
      expect.any(Number),
      "2026-12-04",
    );
    expect(overdue.status === "answered" && overdue.evidence.map((entry) => entry.label)).toEqual(["INV-001"]);
  });

  it("keeps the receivables answer for a user with Finance access", async () => {
    const sales = fakeSales();
    const unpaid = await ask("show unpaid invoices", withFinance, sourcesWith(sales));
    expect(sales.unpaidInvoices).toHaveBeenCalled();
    expect(said(unpaid)).toBe(
      "Posted customer invoices with an outstanding balance, including partially paid invoices.",
    );
  });

  it.each(["sales by month this year", "sales by customer", "who is our top customer by total sales"])(
    "explains the permission sales totals need: %s",
    async (question) => {
      const answer = await ask(question, salesOnly);
      expect(answer.status).toBe("help");
      expect(said(answer)).toMatch(
        /^Sales totals are read from posted receivables, which needs Finance's receivables access \(finance\.subledger\.read\)/,
      );
    },
  );
});

describe("sales by product (S4)", () => {
  it("totals posted sales by product, and ranks products", async () => {
    const sales = fakeSales();
    const answer = await ask("sales by product this year", withFinance, sourcesWith(sales));
    expect(sales.assistantTotals).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ group_by: "product" }),
    );
    expect(said(answer)).toMatch(/By product, largest first/);
    expect(answer.status === "answered" && answer.evidence.map((entry) => [entry.source, entry.label])).toEqual([
      ["product", "LED panel"],
      ["product", "Installation"],
    ]);
    await ask("top 5 products by sales", withFinance, sourcesWith(sales));
    expect(sales.assistantTotals).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ group_by: "product", limit: 5 }),
    );
    await ask("product-wise sales last month", withFinance, sourcesWith(sales));
    expect(sales.assistantTotals).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ group_by: "product" }),
    );
  });
});

describe("orders left to deliver or invoice (S4)", () => {
  it.each([
    ["open sales orders", "any", "1 approved sales order has something still to deliver or invoice"],
    ["which sales orders are not yet delivered?", "deliver", "1 approved sales order has goods still to deliver"],
    ["undelivered orders", "deliver", "goods still to deliver"],
    ["uninvoiced sales orders", "invoice", "No approved sales order has something still to invoice."],
    ["orders still to be invoiced", "invoice", "No approved sales order has something still to invoice."],
  ])("%s", async (question, want, phrase) => {
    const sales = fakeSales();
    const answer = await ask(question, salesOnly, sourcesWith(sales));
    expect(sales.assistantOpenOrders).toHaveBeenCalledWith(expect.anything(), company, want, expect.any(Number));
    expect(said(answer)).toContain(phrase);
  });

  it("shows each order with what is left", async () => {
    const answer = await ask("open sales orders", salesOnly);
    expect(answer.status === "answered" && answer.evidence[0]).toMatchObject({
      source: "sales-order",
      label: "SO-001",
      detail: "Lahore Traders (CUS-001) · 2 Nov 2026 · 2 lines to deliver · PKR 1,500.00 to invoice (1 line)",
    });
  });

  it("leaves purchase orders and requests alone", () => {
    expect(isSalesQuestion("open purchase orders")).toBe(false);
    expect(isSalesQuestion("deliver SO-001")).toBe(false);
    expect(isSalesQuestion("create a sales order")).toBe(false);
  });
});

describe("sales approvals waiting for me (S4)", () => {
  it("names what waits for me and recent decisions on my documents", async () => {
    const answer = await ask("which quotations are waiting for my approval?", salesOnly);
    expect(said(answer)).toBe(
      '1 sales document is waiting for your approval: quotation QTN-015 from Chris Checker. Ask "approve QTN-015" to decide one. Recent decisions on your documents: QTN-011 approved by Chris Checker.',
    );
    expect(answer.status === "answered" && answer.evidence.map((entry) => entry.detail)).toEqual([
      "Waiting for you · submitted by Chris Checker · 3 Dec 2026",
      "Approved by Chris Checker · 2 Dec 2026",
    ]);
    expect(isSalesQuestion("sales approvals")).toBe(true);
    expect(isSalesQuestion("what sales documents do I need to approve")).toBe(true);
  });

  it("says when nothing waits, and who sales reviewers are", async () => {
    const sales = fakeSales();
    sales.overview.mockResolvedValueOnce({
      counts: [],
      navigation_counts: { quotations: 0, "pick-pack-delivery": 0, receipts: 0, "recurring-bills": 0 },
      notices: [],
    });
    expect(said(await ask("sales documents pending my approval", salesOnly, sourcesWith(sales)))).toBe(
      "No sales document is waiting for your approval: only quotations and recurring bills go to a named reviewer.",
    );
  });
});

describe("recurring bills (S4)", () => {
  it("counts active templates and those with a period not yet invoiced", async () => {
    const answer = await ask("active recurring bills", salesOnly);
    expect(said(answer)).toBe(
      "2 recurring bills are active (1 more paused, draft or waiting for approval). 1 of them has a period not yet invoiced.",
    );
    expect(answer.status === "answered" && answer.evidence.map((entry) => entry.detail)).toEqual([
      "Active · Monthly · PKR 3,200.00 before tax · 1 Dec 2026 not yet invoiced for CUS-002 · next period 1 Jan 2027",
      "Paused · Quarterly · PKR 9,000.00 before tax",
      "Active · Weekly · PKR 500.00 before tax · next period 7 Dec 2026",
    ]);
  });

  it("lists those due for billing, and one template's next run", async () => {
    expect(said(await ask("which recurring bills are due for billing?", salesOnly))).toBe(
      '1 active recurring bill has a billing period not yet invoiced: RB-001 for 1 Dec 2026. Ask "generate an invoice from RB-001" to bill one.',
    );
    expect(said(await ask("when is RB-003 next billed?", salesOnly))).toBe(
      "RB-003 (CUS-003): Active · Weekly · PKR 500.00 before tax · next period 7 Dec 2026.",
    );
    expect(said(await ask("RB-002 next run", salesOnly))).toBe(
      'RB-002 (CUS-001): Paused · Quarterly · PKR 9,000.00 before tax. Ask "resume RB-002" to bill it again.',
    );
    expect(said(await ask("next billing of RB-009", salesOnly))).toBe(
      "I couldn't find recurring bill RB-009. Check the code and ask again.",
    );
  });

  it("says when there are none", async () => {
    const sales = fakeSales();
    sales.assistantRecurringBills.mockResolvedValueOnce([]);
    expect(said(await ask("show recurring bills", salesOnly, sourcesWith(sales)))).toBe(
      'There are no recurring bills in this company. Ask "create a recurring bill" to set one up.',
    );
  });

  it("never takes a request for a question", () => {
    expect(isSalesQuestion("create a recurring bill")).toBe(false);
    expect(isSalesQuestion("pause RB-001")).toBe(false);
    expect(isSalesQuestion("generate an invoice from RB-001")).toBe(false);
  });
});
