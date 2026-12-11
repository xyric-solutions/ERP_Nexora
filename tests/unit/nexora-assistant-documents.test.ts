import { describe, expect, it, vi } from "vitest";
import type { AssistantAnswer } from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import { actionDefinition, type ActionSources } from "../../server/api/src/modules/assistant/actions/definitions.js";
import {
  confirmAction,
  continueAction,
  startAction,
  type ActionRuntime,
} from "../../server/api/src/modules/assistant/actions/engine.js";
import { money, parseDate, sum, times } from "../../server/api/src/modules/assistant/actions/fields.js";
import {
  definitionForActionType,
  matchActionRequest,
} from "../../server/api/src/modules/assistant/actions/requests.js";
import { MemoryActions } from "./assistant-action-memory.js";

const company = "company-a";
const owner = { tenantId: "tenant-a", companyId: company, userId: "user-a" };
const conversationId = "4c8e1f0a-5b2d-4e7a-9c3f-1a2b3c4d5e6f";
const everything = [
  "banking.payment.create",
  "banking.payment.read",
  "sales.document.create",
  "sales.document.read",
  "finance.journal.create",
  "finance.journal.read",
];
const actor = (permissions = everything) =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId: "user-a", permissions },
  }) as unknown as BankingActorContext;

function runtimeWith(sources: ActionSources) {
  const store = new MemoryActions();
  const runtime: ActionRuntime = {
    action: { sources, context: actor(), company, today: async () => "2026-12-02" },
    owner,
    conversationId,
    store,
  };
  const reply = async (...answers: string[]) => {
    let last: AssistantAnswer | undefined;
    for (const answer of answers) {
      const pending = (await store.open(owner, conversationId))!;
      last = await continueAction(runtime, actionDefinition(pending.action)!, pending, answer);
    }
    return action(last!);
  };
  return { runtime, reply, store };
}

const action = (answer: AssistantAnswer) => {
  if (answer.status !== "action") throw new Error(JSON.stringify(answer));
  return answer.action;
};

describe("assistant document requests", () => {
  it("recognises requests for each document and keeps the rest for Gemini", () => {
    const id = (question: string) => matchActionRequest(question)?.definition.id;
    expect(id("Add an expense")).toBe("expense.create");
    expect(id("Record a bank payment")).toBe("bank-payment.create");
    expect(id("please record a bank receipt")).toBe("bank-receipt.create");
    expect(id("Raise a purchase requisition")).toBe("purchase-request.create");
    expect(id("Create a quotation")).toBe("sales-quotation.create");
    expect(id("Create a new sales order")).toBe("sales-order.create");
    expect(id("Make a journal entry")).toBe("journal.create");
    expect(matchActionRequest("Raise a sales invoice for Lahore Traders")).toMatchObject({
      definition: { id: "sales-invoice.create" },
      request: { fields: { customer_id: "Lahore Traders" } },
    });
    // Details beyond the customer are read by Gemini, or asked for.
    expect(matchActionRequest("Add an expense of 5000 for rent")).toBeUndefined();
    expect(matchActionRequest("Create an invoice called March")).toBeUndefined();
    expect(matchActionRequest("Show sales invoice INV-001")).toBeUndefined();
    expect(definitionForActionType("record expense")?.id).toBe("expense.create");
    expect(definitionForActionType("update sales invoice")).toBeUndefined();
  });

  it("reads dates and amounts the way people type them", () => {
    expect(parseDate("today", "2026-12-02")).toBe("2026-12-02");
    expect(parseDate("Yesterday", "2026-12-01")).toBe("2026-11-30");
    expect(parseDate("2/12/2026", "2026-12-02")).toBe("2026-12-02");
    expect(parseDate("31 Dec 2026", "2026-12-02")).toBe("2026-12-31");
    expect(parseDate("December 5th, 2026", "2026-12-02")).toBe("2026-12-05");
    expect(parseDate("31/02/2026", "2026-12-02")).toBeUndefined();
    expect(money("1250000.5")).toBe("1,250,000.50");
    expect(money("5000.00000000")).toBe("5,000");
    expect(sum(["0.1", "0.2", "1000"])).toBe("1000.3");
    expect(times("3", "61408.5")).toBe("184225.5");
  });
});

describe("manual journal from a conversation", () => {
  function journalSources() {
    const nominals = [
      { id: "acc-cash", code: "1001", name: "Cash in hand", kind: "general", required_dimensions: [] },
      { id: "acc-rent", code: "6001", name: "Rent expense", kind: "general", required_dimensions: [] },
      { id: "acc-project", code: "7001", name: "Project costs", kind: "general", required_dimensions: ["project"] },
    ];
    let saved: { lines: { debit?: string; credit?: string }[] } | undefined;
    const journals = {
      options: vi.fn(async () => ({ nominals })),
      create: vi.fn(async (_context: unknown, input: typeof saved) => {
        saved = input;
        return { id: "manual-journal-1" };
      }),
      get: vi.fn(async () => ({
        id: "manual-journal-1",
        display_number: "MJ-2026-000001",
        state: "draft",
        currency: "PKR",
        total: sum(saved!.lines.map((line) => line.debit ?? "0")),
        lines: saved!.lines,
        events: [],
        capabilities: { submit: true, update: true, delete_draft: true },
      })),
    };
    return { journals, sources: { journals } as unknown as ActionSources };
  }

  it("asks for two lines, refuses to save until it balances, and edits lines by number", async () => {
    const { journals, sources } = journalSources();
    const { runtime, reply } = runtimeWith(sources);
    const definition = actionDefinition("journal.create")!;
    action(await startAction(runtime, definition, {}));
    const firstAccount = await reply("today", "skip");
    expect(firstAccount.prompt).toBe("Line 1: Which account? Type its code or name.");
    // Accounts that need dimensions are not offered.
    expect(firstAccount.choices?.map((choice) => choice.label)).toEqual(["1001 · Cash in hand", "6001 · Rent expense"]);
    expect((await reply("project costs")).note).toMatch(/^I couldn't find an account matching "project costs"\./);
    // A journal needs two lines, so the second is asked without "add another?".
    expect((await reply("rent", "Debit", "5,000", "March rent")).prompt).toBe(
      "Line 2: Which account? Type its code or name.",
    );
    expect((await reply("1001", "credit", "4000", "March rent")).prompt).toBe("Add another line, or is that all?");
    const unbalanced = await reply("That's all");
    expect(unbalanced.note).toMatch(/^The journal doesn't balance: debits are 5,000 and credits are 4,000\./);
    expect(unbalanced.summary).toContainEqual({ field: "Total credits", value: "4,000" });
    expect((await confirmAction(runtime, definition, unbalanced.id, unbalanced.version)).state).toBe(
      "awaiting_confirmation",
    );
    expect(journals.create).not.toHaveBeenCalled();

    expect((await reply("remove line 2")).note).toMatch(/^The journal needs at least 2 lines\./);
    expect((await reply("add a line")).prompt).toBe("Line 3: Which account? Type its code or name.");
    const three = await reply("Cash in hand", "Credit", "1000", "Rounding");
    expect(three.summary?.filter((row) => row.field.startsWith("Line"))).toHaveLength(3);
    expect(three.prompt).toMatch(/^Check the details/);
    expect((await reply("remove line 3")).summary?.filter((row) => row.field.startsWith("Line"))).toHaveLength(2);
    expect((await reply("change line 2")).prompt).toBe("Line 2: Which account? Type its code or name.");
    const balanced = await reply("1001", "Credit", "5000", "March rent");
    expect(balanced.summary).toEqual([
      { field: "Date", value: "2 Dec 2026" },
      { field: "Reference", value: "—" },
      { field: "Line 1", value: "Debit 6001 · Rent expense · 5,000 · March rent" },
      { field: "Line 2", value: "Credit 1001 · Cash in hand · 5,000 · March rent" },
      { field: "Total debits", value: "5,000" },
      { field: "Total credits", value: "5,000" },
    ]);
    const done = await reply("confirm");
    expect(done).toMatchObject({
      state: "completed",
      result: { source: "journal", label: "MJ-2026-000001" },
      message:
        "Created journal MJ-2026-000001 (draft, PKR 5,000). Next step: open it in Finance › Journals and submit it for approval. It is posted only after it is approved.",
    });
    expect(journals.create).toHaveBeenCalledWith(
      expect.anything(),
      {
        company_id: company,
        journal_date: "2026-12-02",
        lines: [
          { account_id: "acc-rent", description: "March rent", debit: "5000", credit: "0", dimensions: {} },
          { account_id: "acc-cash", description: "March rent", debit: "0", credit: "5000", dimensions: {} },
        ],
      },
      expect.stringMatching(/^assistant-action-/),
      expect.any(String),
    );
  });
});

describe("expense from a conversation", () => {
  function paymentSources() {
    const accounts = [
      { id: "exp-rent", code: "6001", name: "Office rent", account_type: "expense", required_dimensions: [] },
      { id: "exp-site", code: "6002", name: "Site costs", account_type: "expense", required_dimensions: ["project"] },
      {
        id: "exp-travel",
        code: "6003",
        name: "Department travel",
        account_type: "expense",
        required_dimensions: ["department"],
      },
      { id: "inc-sales", code: "4001", name: "Sales", account_type: "revenue", required_dimensions: [] },
    ];
    let saved: { lines: { amount: string }[] } | undefined;
    const payments = {
      options: vi.fn(async () => ({
        bank_accounts: [
          { id: "bank-1", reference: "bank-1", account_name: "Operating Bank", bank_name: "HBL", currency: "PKR" },
        ],
      })),
      listNominalAccounts: vi.fn(async (_context: unknown, query: { search?: string; account_type?: string }) => ({
        items: accounts.filter(
          (account) =>
            (!query.account_type || account.account_type === query.account_type) &&
            (!query.search || `${account.code} ${account.name}`.toLowerCase().includes(query.search.toLowerCase())),
        ),
      })),
      workflowOptions: vi.fn(async () => ({
        items: [
          { id: "prj-1", code: "PRJ-001", name: "Lahore build", eligible: true },
          { id: "prj-2", code: "PRJ-002", name: "Closed build", eligible: false },
        ],
      })),
      create: vi.fn(async (_context: unknown, input: typeof saved) => {
        saved = input;
        return { id: "bank-payment-1" };
      }),
      get: vi.fn(async () => ({
        id: "bank-payment-1",
        reference: "BP-2026-00000001",
        currency: "PKR",
        total_amount: sum(saved!.lines.map((line) => line.amount)),
        line_count: saved!.lines.length,
        state: "draft",
        bank_account_name: "Operating Bank",
      })),
    };
    return { payments, sources: { payments } as unknown as ActionSources };
  }

  it("uses expense accounts only and asks for a project only when the account needs one", async () => {
    const { payments, sources } = paymentSources();
    const { runtime, reply } = runtimeWith(sources);
    const started = action(await startAction(runtime, actionDefinition("expense.create")!, {}));
    expect(started.choices).toEqual([{ label: "Operating Bank (PKR)", value: "bank-1" }]);
    // F8: the value date is asked (optional) after the posting date.
    expect(await reply("Operating Bank (PKR)", "today")).toMatchObject({
      prompt: expect.stringMatching(/^What is the value date/),
      skippable: true,
    });
    const account = await reply("skip");
    expect(account.choices?.map((choice) => choice.label)).toEqual(["6001 · Office rent", "6002 · Site costs"]);
    expect(payments.listNominalAccounts).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ account_type: "expense" }),
    );
    expect((await reply("sales")).note).toMatch(/^I couldn't find an account matching "sales"\./);
    expect((await reply("skip")).note).toMatch(/^An account is needed here\./);
    // Each line's document reference and date are asked; "Skip the rest" leaves both empty.
    expect(await reply("site", "PKR 12,500.50", "Cement delivery", "Cheque", "CHQ-1001")).toMatchObject({
      prompt: expect.stringMatching(/^Expense line 1: Is there a document reference/),
      skippable: true,
      skip_rest: true,
    });
    expect((await reply("Skip the rest")).prompt).toBe("Add another expense line, or is that all?");
    const project = await reply("That's all");
    expect(project.prompt).toBe("That account needs a project. Which project is it for?");
    expect(project.choices).toEqual([{ label: "PRJ-001 · Lahore build", value: "prj-1" }]);
    // The location stays optional: the account doesn't need one.
    expect(await reply("PRJ-001")).toMatchObject({
      prompt: "Which location is it for? Skip if none.",
      skippable: true,
    });
    const review = await reply("skip");
    expect(review.summary).toEqual([
      { field: "Bank account", value: "Operating Bank (PKR)" },
      { field: "Date", value: "2 Dec 2026" },
      { field: "Value date", value: "Not set" },
      { field: "Expense line 1", value: "6002 · Site costs · 12,500.50 · Cement delivery" },
      { field: "Project", value: "PRJ-001 · Lahore build" },
      { field: "Location", value: "None" },
      { field: "Total", value: "PKR 12,500.50" },
    ]);
    const done = await reply("yes");
    expect(done).toMatchObject({ state: "completed", result: { source: "bank-payment", label: "BP-2026-00000001" } });
    expect(done.message).toMatch(/^Created expense BP-2026-00000001 \(draft, PKR 12,500.50\)\. Next step: /);
    expect(payments.create).toHaveBeenCalledWith(
      expect.anything(),
      {
        company_id: company,
        bank_account_id: "bank-1",
        posting_date: "2026-12-02",
        project_id: "prj-1",
        lines: [
          {
            line_order: 1,
            document_date: "2026-12-02",
            external_reference: "CHQ-1001",
            payment_method: "cheque",
            nominal_account_id: "exp-site",
            narration: "Cement delivery",
            amount: "12500.50",
            dimensions: {},
          },
        ],
      },
      expect.stringMatching(/^assistant-action-/),
      expect.any(String),
    );
  });

  it("asks every field of the bank payment form (U2): value date, header project and location, each line's document reference and date", async () => {
    const { payments, sources } = paymentSources();
    payments.workflowOptions.mockImplementation(async (_context: unknown, query: { kind: string }) => ({
      items:
        query.kind === "location"
          ? [{ id: "loc-1", code: "LOC-001", name: "Head office", eligible: true }]
          : [{ id: "prj-1", code: "PRJ-001", name: "Lahore build", eligible: true }],
    }));
    const { runtime, reply } = runtimeWith(sources);
    await startAction(runtime, actionDefinition("bank-payment.create")!, {});
    await reply("Operating Bank (PKR)", "today", "3 Dec 2026", "6001", "5,000", "December rent", "Bank transfer");
    expect((await reply("TRF-778")).prompt).toMatch(/^Line 1: Is there a document reference/);
    expect(await reply("INV-2026-114")).toMatchObject({
      prompt: "Line 1: What is the date on this line's document? Skip to use the posting date.",
      skippable: true,
    });
    await reply("1 Dec 2026", "That's all");
    // The account needs no project, so the header project and location are optional questions.
    const location = await reply("PRJ-001");
    expect(location).toMatchObject({ prompt: "Which location is it for? Skip if none.", skippable: true });
    expect(location.choices).toEqual([{ label: "LOC-001 · Head office", value: "loc-1" }]);
    const review = await reply("LOC-001");
    expect(review.summary).toEqual([
      { field: "Bank account", value: "Operating Bank (PKR)" },
      { field: "Date", value: "2 Dec 2026" },
      { field: "Value date", value: "3 Dec 2026" },
      {
        field: "Line 1",
        value: "6001 · Office rent · 5,000 · December rent · Document INV-2026-114 · Dated 1 Dec 2026",
      },
      { field: "Project", value: "PRJ-001 · Lahore build" },
      { field: "Location", value: "LOC-001 · Head office" },
      { field: "Total", value: "PKR 5,000" },
    ]);
    expect((await reply("yes")).state).toBe("completed");
    expect(payments.create).toHaveBeenCalledWith(
      expect.anything(),
      {
        company_id: company,
        bank_account_id: "bank-1",
        posting_date: "2026-12-02",
        value_date: "2026-12-03",
        project_id: "prj-1",
        location_id: "loc-1",
        lines: [
          {
            line_order: 1,
            document_date: "2026-12-01",
            document_reference: "INV-2026-114",
            external_reference: "TRF-778",
            payment_method: "bank_transfer",
            nominal_account_id: "exp-rent",
            narration: "December rent",
            amount: "5000",
            dimensions: {},
          },
        ],
      },
      expect.stringMatching(/^assistant-action-/),
      expect.any(String),
    );
  });

  it("refuses before asking when there is no bank account or no permission", async () => {
    const { payments, sources } = paymentSources();
    payments.options.mockResolvedValueOnce({ bank_accounts: [] });
    const { runtime, store } = runtimeWith(sources);
    expect(await startAction(runtime, actionDefinition("expense.create")!, {})).toMatchObject({
      status: "help",
      message: expect.stringMatching(/^There is no active bank account to pay from/),
    });
    runtime.action.context = actor(["banking.payment.read"]);
    expect(await startAction(runtime, actionDefinition("bank-payment.create")!, {})).toMatchObject({
      status: "help",
      message: expect.stringMatching(/^You don't have permission to create bank payments/),
    });
    expect(store.rows.size).toBe(0);
  });
});

describe("sales invoice from a conversation", () => {
  function salesSources() {
    const items: Record<string, object[]> = {
      customer: [
        { id: "cus-1", code: "CUS-001", name: "Lahore Traders", currency: "PKR" },
        { id: "cus-2", code: "CUS-002", name: "Lahore Traders Export", currency: "USD" },
      ],
      currency: [
        { id: "USD", code: "USD", name: "US dollar" },
        { id: "PKR", code: "PKR", name: "Pakistani rupee" },
      ],
      project: [{ id: "prj-1", code: "PRJ-001", name: "Lahore build" }],
      location: [{ id: "loc-1", code: "LOC-001", name: "Lahore site" }],
      product: [{ id: "prd-1", code: "PRD-001", name: "LED panel", price: "1500.00000000", currency: "PKR" }],
      tax: [{ id: "tax-1", code: "TAX-001", name: "GST", tax_rate: "18.0000" }],
    };
    const sales = {
      lookups: vi.fn(async (_context: unknown, query: { kind: string; search: string }) => ({
        items: (items[query.kind] ?? []).filter((item) =>
          JSON.stringify(item).toLowerCase().includes(query.search.toLowerCase()),
        ),
      })),
      save: vi.fn(async () => ({ record: { id: "sales-1" } })),
      get: vi.fn(async () => ({
        record: {
          id: "sales-1",
          code: "INV-001",
          state: "draft",
          customer_id: "cus-1",
          customer_name: "Lahore Traders",
          currency: "PKR",
          total_amount: "3540.00000000",
          lines: [{}],
          readiness: ["Choose a manual due date or review the customer's financial payment terms."],
        },
      })),
    };
    return { sales, sources: { sales } as unknown as ActionSources };
  }

  it("says why a named customer was not taken, offers the list price, and reports what is still needed", async () => {
    const { sales, sources } = salesSources();
    const { runtime, reply } = runtimeWith(sources);
    const started = action(
      await startAction(runtime, actionDefinition("sales-invoice.create")!, { fields: { customer_id: "Lahore" } }),
    );
    expect(started.note).toMatch(
      /^Customer: Several customer records match "Lahore": CUS-001 · Lahore Traders, CUS-002 · Lahore Traders Export\./,
    );
    const currency = await reply("CUS-001", "today");
    // The customer's usual currency comes first.
    expect(currency.choices?.map((choice) => choice.label)).toEqual(["PKR", "USD"]);
    // F8/S3: warehouse and reference (skipped here), then payment terms; skipped, the due date is asked.
    expect((await reply("PKR", "PRJ-001", "LOC-001", "skip", "skip")).prompt).toMatch(/^Which payment terms?/);
    expect((await reply("skip")).prompt).toBe("When is it due? Skip to use the customer's payment terms.");
    const price = await reply("skip", "PRD-001", "2");
    expect(price.choices).toEqual([{ label: "1,500", value: "1500.00000000" }]);
    // A line discount (skipped), the tax, then the document discount; taxed items need no untaxed reason.
    expect((await reply("1,500", "skip", "TAX-001", "That's all")).prompt).toMatch(
      /^Any discount on the whole document/,
    );
    expect((await reply("skip")).prompt).toBe("Any notes for the document? Skip if none.");
    const review = await reply("skip");
    expect(review.summary).toContainEqual({ field: "Item 1", value: "LED panel · 2 × 1,500 · TAX-001 · GST (18%)" });
    expect(review.summary).toContainEqual({ field: "Total before tax", value: "PKR 3,000" });
    const done = await reply("go ahead");
    expect(done.message).toBe(
      "Created sales invoice INV-001 for Lahore Traders (draft, PKR 3,540). Before it can go ahead: Choose a manual due date or review the customer's financial payment terms. Next step: whoever created it confirms it in Sales when it is ready.",
    );
    expect(sales.save).toHaveBeenCalledWith(
      expect.anything(),
      null,
      expect.objectContaining({
        kind: "invoice",
        customer_id: "cus-1",
        currency: "PKR",
        project_id: "prj-1",
        location_id: "loc-1",
        due_date: null,
        lines: [
          expect.objectContaining({
            product_id: "prd-1",
            description: "LED panel",
            quantity: "2",
            unit_price: "1500",
            tax_definition_id: "tax-1",
          }),
        ],
      }),
      expect.stringMatching(/^assistant-action-/),
      expect.any(String),
    );
  });
});
