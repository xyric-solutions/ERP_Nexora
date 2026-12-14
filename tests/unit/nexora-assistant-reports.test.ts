import { describe, expect, it, vi } from "vitest";
import { assistantAnswerSchema, assistantUnavailableMessage } from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import { parseAssistantQuestion } from "../../server/api/src/modules/assistant/question.js";
import { answerAssistantQuestion } from "../../server/api/src/modules/assistant/service.js";

/** Sales and revenue totals for a period, including periods where nothing has been posted yet. */
const company = "company-a";
const actor = {
  tenantId: "tenant-a",
  actor: { tenantId: "tenant-a", userId: "user-a", permissions: ["sales.document.read", "finance.report.read"] },
} as unknown as BankingActorContext;

function sources(options: { sales?: object[]; ledger?: object[] } = {}) {
  const salesTotal = vi.fn(async () => options.sales ?? []);
  const run = vi.fn(async () => ({
    base_currency: "PKR",
    rows: options.ledger ?? [],
    total_rows: options.ledger?.length ?? 0,
  }));
  return {
    salesTotal,
    run,
    sources: {
      sales: { salesTotal },
      financeReports: { run, fiscalYearContaining: vi.fn(), financialPosition: vi.fn() },
      clock: { read: async () => ({ today: "2026-12-03", timeZone: "Asia/Karachi" }) },
    } as never,
  };
}
const ask = (setup: ReturnType<typeof sources>, question: string) =>
  answerAssistantQuestion(setup.sources, actor, { company_id: company, question });

describe("sales and revenue questions", () => {
  it("reads sales revenue as invoiced sales and revenue as the ledger figure", () => {
    const report = (question: string) => {
      const intent = parseAssistantQuestion(question, []) as { report?: string; measure?: string } | null;
      return intent && `${intent.report}${intent.measure ? `/${intent.measure}` : ""}`;
    };
    expect(report("What is the total sales revenue this month?")).toBe("sales-total");
    expect(report("What is our sales revenue for November 2026?")).toBe("sales-total");
    expect(report("What is the revenue from sales last month?")).toBe("sales-total");
    expect(report("What are total sales this month?")).toBe("sales-total");
    // Revenue alone also counts other income (interest, rent), so it stays the ledger figure.
    expect(report("What is the total revenue this month?")).toBe("profit-loss/revenue");
  });

  it("answers zero, with the reason, when nothing has been posted in the period", async () => {
    const setup = sources();
    const sales = await ask(setup, "What is the total sales revenue this month?");
    expect(sales).toEqual({
      status: "answered",
      summary:
        "This month to date (2026-12-01 to 2026-12-03): total sales PKR 0.00. No customer invoices or credit notes have been posted in this period yet; draft invoices and invoices waiting for approval are not counted until they are posted.",
      evidence: [],
      has_more: false,
    });
    expect(setup.salesTotal).toHaveBeenCalledWith(actor, company, "2026-12-01", "2026-12-03");
    const revenue = await ask(setup, "What is the total revenue this month?");
    expect(revenue).toMatchObject({
      status: "answered",
      summary: expect.stringContaining(
        "Revenue: PKR 0.00. Nothing has been posted to revenue accounts in this period yet.",
      ),
      evidence: [],
    });
  });

  it("totals posted invoices less credit notes, citing them", async () => {
    const row = (id: string, kind: "invoice" | "credit", amount: string) => ({
      id,
      code: id.toUpperCase(),
      kind,
      base_currency: "PKR",
      amount,
      total: "34816565.00000000",
      invoices: 1,
      credits: 1,
      currencies: 1,
    });
    const setup = sources({ sales: [row("inv-1", "invoice", "35018065.00"), row("scn-1", "credit", "-201500.00")] });
    const answer = await ask(setup, "What is the total sales revenue last month?");
    expect(answer).toMatchObject({
      status: "answered",
      summary:
        "Last month (2026-11-01 to 2026-11-30): total sales PKR 34,816,565.00 from 1 posted customer invoice less 1 credit note, including tax, in the base currency.",
      evidence: [
        { source: "sales-invoice", label: "INV-1", detail: "Posted invoice: PKR 35,018,065.00" },
        { source: "sales-credit", label: "SCN-1", detail: "Posted credit note: PKR -201,500.00" },
      ],
    });
  });

  it("still says a record was not found when a lookup matches nothing", async () => {
    const list = vi.fn(async () => ({ items: [], total: 0 }));
    const answer = await answerAssistantQuestion({ sales: { list } } as never, actor, {
      company_id: company,
      question: "Show sales order SO-999",
    });
    expect(answer).toEqual({ status: "unavailable", message: assistantUnavailableMessage });
  });

  it("allows an answer without records only when it says what was found", () => {
    expect(assistantAnswerSchema.safeParse({ status: "answered", evidence: [], has_more: false }).success).toBe(false);
    expect(
      assistantAnswerSchema.safeParse({
        status: "answered",
        summary: "Total sales PKR 0.00.",
        evidence: [],
        has_more: false,
      }).success,
    ).toBe(true);
  });
});

describe("sales orders in a period", () => {
  const order = (n: number, created_on: string, document_date: string) => ({
    id: `so-${n}`,
    code: `SO-${String(n).padStart(3, "0")}`,
    created_on,
    document_date,
    state: "approved",
  });
  function orderSources(counts: { created: number; dated: number }, orders: ReturnType<typeof order>[]) {
    const ordersInPeriod = vi.fn(async () => ({ ...counts, orders }));
    return {
      ordersInPeriod,
      sources: {
        sales: { ordersInPeriod },
        clock: { read: async () => ({ today: "2026-12-03", timeZone: "Asia/Karachi" }) },
      } as never,
    };
  }

  it("reads created, entered and added as the creation date, and dated, placed and received as the order date", () => {
    const basis = (question: string) =>
      (parseAssistantQuestion(question, []) as { report?: string; basis?: string } | null)?.basis;
    expect(basis("How many sales orders were created this month?")).toBe("created");
    expect(basis("How many sales orders were entered last month?")).toBe("created");
    expect(basis("How many sales orders are dated this month?")).toBe("dated");
    expect(basis("How many sales orders were placed in November 2026?")).toBe("dated");
    expect(basis("How many sales orders did we receive last month?")).toBe("dated");
    expect(parseAssistantQuestion("How many sales orders dated between 2026-01-01 and 2026-03-31?", [])).toEqual({
      kind: "report",
      report: "sales-orders",
      basis: "dated",
      period: { kind: "range", from: "2026-01-01", to: "2026-03-31" },
    });
    expect(parseAssistantQuestion("Which sales orders were created this month?", [])).toEqual({
      kind: "orders-created-this-month",
    });
  });

  it("gives the count by creation date and by order date, and says why they differ", async () => {
    const rows = Array.from({ length: 21 }, (_, index) => order(600 - index, "2026-12-02", "2026-11-27"));
    const setup = orderSources({ created: 600, dated: 0 }, rows);
    const answer = await answerAssistantQuestion(setup.sources, actor, {
      company_id: company,
      question: "How many sales orders were created this month?",
    });
    expect(setup.ordersInPeriod).toHaveBeenCalledWith(actor, company, "2026-12-01", "2026-12-03", "created");
    expect(answer).toMatchObject({
      status: "answered",
      summary:
        "This month to date (2026-12-01 to 2026-12-03): 600 sales orders (any status) were created in Nexora in this period (creation date). By order date, 0 are dated in this period. The counts differ because the creation date is when an order was entered in Nexora and the order date is the date on the order, so orders entered later (such as imported older orders) fall in different periods.",
      has_more: true,
    });
    if (answer.status !== "answered") throw new Error(answer.status);
    expect(answer.evidence).toHaveLength(20);
    expect(answer.evidence[0]).toMatchObject({
      source: "sales-order",
      label: "SO-600",
      detail: "Created 2026-12-02 · Order date 2026-11-27 · Status: Approved",
    });
    // The list phrasing gets the same answer.
    const listed = await answerAssistantQuestion(setup.sources, actor, {
      company_id: company,
      question: "Which sales orders were created this month?",
    });
    expect(listed).toEqual(answer);
  });

  it("answers zero by order date without records, and leaves out the explanation when the counts agree", async () => {
    const none = orderSources({ created: 600, dated: 0 }, []);
    expect(
      await answerAssistantQuestion(none.sources, actor, {
        company_id: company,
        question: "How many sales orders are dated this month?",
      }),
    ).toMatchObject({
      status: "answered",
      summary: expect.stringContaining(
        "This month to date (2026-12-01 to 2026-12-03): 0 sales orders (any status) are dated in this period (order date). By creation date, 600 were created in Nexora in this period. The counts differ",
      ),
      evidence: [],
      has_more: false,
    });
    expect(none.ordersInPeriod).toHaveBeenCalledWith(actor, company, "2026-12-01", "2026-12-03", "dated");
    const same = orderSources({ created: 1, dated: 1 }, [order(7, "2026-11-05", "2026-11-05")]);
    expect(
      await answerAssistantQuestion(same.sources, actor, {
        company_id: company,
        question: "How many sales orders were placed last month?",
      }),
    ).toMatchObject({
      summary:
        "Last month (2026-11-01 to 2026-11-30): 1 sales order (any status) is dated in this period (order date). By creation date, 1 was created in Nexora in this period.",
      has_more: false,
    });
  });
});
