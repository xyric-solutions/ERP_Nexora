import { describe, expect, it, vi } from "vitest";
import { subledgerOperationRequestSchema, type AssistantAnswer } from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import type { CustomerReceipt } from "../../server/api/src/modules/finance/subledger/assistant-reads.js";
import { actionDefinition, type ActionSources } from "../../server/api/src/modules/assistant/actions/definitions.js";
import { formCoverage } from "../../server/api/src/modules/assistant/actions/coverage.js";
import {
  confirmAction,
  continueAction,
  startAction,
  type ActionRuntime,
} from "../../server/api/src/modules/assistant/actions/engine.js";
import {
  matchActionRequest,
  matchDeriveRequest,
  matchStepRequest,
} from "../../server/api/src/modules/assistant/actions/requests.js";
import { answerAssistantQuestion, type AssistantSources } from "../../server/api/src/modules/assistant/service.js";
import { isReceiptQuestion } from "../../server/api/src/modules/assistant/receipt-questions.js";
import { MemoryActions } from "./assistant-action-memory.js";

/**
 * Phase S (S5): customer receipts. A receipt is Finance's settlement of a customer's open
 * invoices (SET-…): the chat asks the customer, bank account, date, invoices and amount, saves
 * a draft exactly as Sales › Receipts does, then submit → approve (another user) → post, each
 * confirmed. Questions read one receipt, receipts by customer or period, and customer money not
 * yet applied. The fake follows subledger/source-repository.ts: allocations must be open items
 * of the customer on the date, the payment equals the allocations, and the maker can't approve.
 */
const company = "company-a";
const conversationId = "6a1e2f3a-4b5c-4d6e-8f7a-9b0c1d2e3f55";
const all = [
  "finance.subledger.read",
  "finance.subledger.manage",
  "finance.subledger.approve",
  "finance.subledger.post",
];
const actor = (
  userId = "maker",
  permissions = all,
  displayName = userId === "maker" ? "Maya Maker" : "Chris Checker",
) =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId, displayName, permissions },
  }) as unknown as BankingActorContext;
const fail = (status: number, message: string, code?: string) => Object.assign(new Error(message), { status, code });

const customers = [
  { id: "cus-1", code: "CUS-001", name: "Lahore Traders" },
  { id: "cus-2", code: "CUS-002", name: "Karachi Mart" },
  { id: "cus-3", code: "CUS-003", name: "Quetta Foods" },
];
const banks = [
  { id: "bank-pkr", name: "Operating Bank", currency: "PKR" },
  { id: "bank-usd", name: "USD Collections", currency: "USD" },
];
interface Item {
  id: string;
  code: string;
  document_code: string | null;
  party_id: string;
  kind: "invoice" | "credit_note" | "advance";
  currency: string;
  outstanding: string;
  date: string;
  due_date: string;
}
const names: Record<string, string> = { maker: "Maya Maker", checker: "Chris Checker", poster: "Pat Poster" };

function fakeFinance() {
  const items: Item[] = [
    {
      id: "ari-1",
      code: "ARI-001",
      document_code: "INV-001",
      party_id: "cus-1",
      kind: "invoice",
      currency: "PKR",
      outstanding: "1000",
      date: "2026-11-01",
      due_date: "2026-11-20",
    },
    {
      id: "ari-5",
      code: "ARI-005",
      document_code: "INV-005",
      party_id: "cus-1",
      kind: "invoice",
      currency: "PKR",
      outstanding: "3540",
      date: "2026-12-01",
      due_date: "2026-12-31",
    },
    {
      id: "ari-6",
      code: "ARI-006",
      document_code: "INV-006",
      party_id: "cus-1",
      kind: "invoice",
      currency: "PKR",
      outstanding: "0",
      date: "2026-10-01",
      due_date: "2026-10-31",
    },
    {
      id: "ari-7",
      code: "ARI-007",
      document_code: "INV-007",
      party_id: "cus-2",
      kind: "invoice",
      currency: "PKR",
      outstanding: "2000",
      date: "2026-11-15",
      due_date: "2026-12-15",
    },
    {
      id: "arc-1",
      code: "ARC-001",
      document_code: "SCN-001",
      party_id: "cus-2",
      kind: "credit_note",
      currency: "PKR",
      outstanding: "-250",
      date: "2026-11-20",
      due_date: "2026-11-20",
    },
  ];
  const receipts: CustomerReceipt[] = [];
  const seed = (code: string, state: CustomerReceipt["state"], extra: Partial<CustomerReceipt> = {}) =>
    receipts.push({
      id: `id-${code}`,
      code,
      state,
      version: 1,
      date: "2026-12-02",
      party_id: "cus-2",
      customer_code: "CUS-002",
      customer_name: "Karachi Mart",
      currency: "PKR",
      amount: "2000",
      bank_fee: "0",
      bank_account_id: "bank-pkr",
      bank_name: "Operating Bank",
      reference: "CHQ-88",
      reason: "Customer payment for INV-007",
      allocations: [{ item_id: "ari-7", code: "ARI-007", invoice: "INV-007", amount: "2000" }],
      maker_id: "maker",
      maker_name: "Maya Maker",
      approver_id: null,
      approver_name: null,
      ...extra,
    });
  seed("SET-001", "posted", {
    date: "2026-11-10",
    approver_id: "checker",
    approver_name: "Chris Checker",
    amount: "5000",
    party_id: "cus-1",
    customer_code: "CUS-001",
    customer_name: "Lahore Traders",
    allocations: [{ item_id: "ari-6", code: "ARI-006", invoice: "INV-006", amount: "5000" }],
  });
  seed("SET-002", "draft");
  seed("SET-003", "submitted");
  seed("SET-004", "approved", { approver_id: "checker", approver_name: "Chris Checker" });
  seed("SET-005", "posted", {
    date: "2026-12-03",
    approver_id: "checker",
    approver_name: "Chris Checker",
    amount: "1200",
  });
  const created: unknown[] = [];
  const steps: { id: string; action: string; reason: string; by: string }[] = [];
  const open = (party: string | null, asOf: string) =>
    items.filter((item) => item.party_id === party && item.date <= asOf && Number(item.outstanding) !== 0);
  const subledger = {
    workspace: vi.fn(),
    customerMasters: vi.fn(async (_context: unknown, query: { search: string }, exact?: string) => {
      const wanted = (exact ?? query.search).toLowerCase();
      const items = customers.filter((customer) =>
        exact
          ? customer.code.toLowerCase() === wanted || customer.name.toLowerCase() === wanted
          : `${customer.code} ${customer.name}`.toLowerCase().includes(wanted),
      );
      return { items, total: items.length, base_currency: "PKR", currencies: [] };
    }),
    assistantReceiptOptions: vi.fn(async (_context: unknown, _company: string, party: string | null, asOf: string) => ({
      banks,
      items: open(party, asOf),
    })),
    assistantInvoiceCustomer: vi.fn(async (_context: unknown, _company: string, code: string) => {
      const item = items.find((entry) => [entry.code, entry.document_code].includes(code.toUpperCase()));
      const customer = customers.find((entry) => entry.id === item?.party_id);
      return customer
        ? { party_id: customer.id, customer_code: customer.code, customer_name: customer.name }
        : undefined;
    }),
    assistantApprovers: vi.fn(async (_context: unknown, _company: string, maker: string) =>
      ["checker", "poster", "maker"].filter((id) => id !== maker).map((id) => ({ id, name: names[id]! })),
    ),
    assistantCustomerReceipts: vi.fn(
      async (
        _context: unknown,
        _company: string,
        filter: { identifier?: string; party?: string; from?: string; to?: string; states?: string[]; limit: number },
      ) => {
        const found = receipts
          .filter(
            (receipt) =>
              (!filter.identifier ||
                [receipt.id, receipt.code].includes(filter.identifier.toUpperCase()) ||
                receipt.id === filter.identifier) &&
              (!filter.party || receipt.party_id === filter.party) &&
              (!filter.from || receipt.date >= filter.from) &&
              (!filter.to || receipt.date <= filter.to) &&
              (!filter.states || filter.states.includes(receipt.state)),
          )
          .sort((a, b) => b.date.localeCompare(a.date) || b.code.localeCompare(a.code));
        const posted = found.filter((receipt) => receipt.state === "posted");
        return {
          items: found.slice(0, filter.limit),
          total: found.length,
          posted: posted.length
            ? [
                {
                  currency: "PKR",
                  amount: String(posted.reduce((sum, receipt) => sum + Number(receipt.amount), 0)),
                  count: posted.length,
                },
              ]
            : [],
        };
      },
    ),
    assistantCustomerCredits: vi.fn(async (_context: unknown, _company: string, party: string | null) => {
      const found = items
        .filter(
          (item) => item.kind !== "invoice" && Number(item.outstanding) !== 0 && (!party || item.party_id === party),
        )
        .map((item) => {
          const customer = customers.find((entry) => entry.id === item.party_id)!;
          return {
            id: item.id,
            code: item.code,
            kind: item.kind,
            document: item.document_code,
            document_id: item.document_code ? `id-${item.document_code}` : null,
            party_id: item.party_id,
            customer_code: customer.code,
            customer_name: customer.name,
            currency: item.currency,
            available: String(Math.abs(Number(item.outstanding))),
            date: item.date,
          };
        });
      return {
        items: found,
        total: found.length,
        totals: found.length
          ? [{ currency: "PKR", amount: String(found.reduce((sum, item) => sum + Number(item.available), 0)) }]
          : [],
      };
    }),
    create: vi.fn(async (context: BankingActorContext, raw: unknown) => {
      const input = subledgerOperationRequestSchema.parse(raw);
      if (input.type !== "settlement") throw fail(400, "Only settlements here.");
      const bank = banks.find((entry) => entry.id === input.bank_account_id);
      if (!bank) throw fail(400, "Select an active bank account in this company.");
      let paid = 0;
      for (const allocation of input.allocations) {
        const item = open(input.party_id, input.date).find((entry) => entry.id === allocation.item_id);
        if (!item) throw fail(400, "An allocation is outside the party, company or posting date.");
        if (Number(allocation.amount) > Number(item.outstanding))
          throw fail(400, "Allocation exceeds the open amount.");
        paid += Number(allocation.amount);
      }
      if (Number(input.payment_amount) !== paid)
        throw fail(400, "The payment amount must match the explicit allocations at the governed cross-currency rates.");
      created.push(input);
      const customer = customers.find((entry) => entry.id === input.party_id)!;
      const code = `SET-${String(receipts.length + 1).padStart(3, "0")}`;
      receipts.push({
        id: `id-${code}`,
        code,
        state: "draft",
        version: 1,
        date: input.date,
        party_id: input.party_id,
        customer_code: customer.code,
        customer_name: customer.name,
        currency: bank.currency,
        amount: input.payment_amount,
        bank_fee: input.bank_fee,
        bank_account_id: bank.id,
        bank_name: bank.name,
        reference: input.reference,
        reason: input.reason,
        allocations: input.allocations.map((allocation) => {
          const item = items.find((entry) => entry.id === allocation.item_id)!;
          return { item_id: item.id, code: item.code, invoice: item.document_code, amount: allocation.amount };
        }),
        maker_id: context.actor.userId,
        maker_name: names[context.actor.userId] ?? context.actor.userId,
        approver_id: null,
        approver_name: null,
      });
      return { id: `id-${code}` };
    }),
    action: vi.fn(
      async (
        context: BankingActorContext,
        id: string,
        input: { action: string; reason: string; expected_version: number },
      ) => {
        const receipt = receipts.find((entry) => entry.id === id)!;
        if (receipt.version !== input.expected_version)
          throw fail(409, "The operation changed. Refresh before acting.");
        const me = context.actor.userId;
        if (input.action === "submit") {
          if (!["draft", "rejected"].includes(receipt.state) || receipt.maker_id !== me)
            throw fail(400, "Only the maker can submit an eligible draft.");
          receipt.state = "submitted";
        } else if (input.action === "approve" || input.action === "reject") {
          if (receipt.maker_id === me)
            throw fail(403, "An independent approver must decide a submitted operation.", "MAKER_CHECKER_REQUIRED");
          receipt.state = input.action === "approve" ? "approved" : "rejected";
          receipt.approver_id = input.action === "approve" ? me : null;
          receipt.approver_name = input.action === "approve" ? (names[me] ?? me) : null;
        } else {
          if (receipt.state !== "approved") throw fail(400, "Independent approval is required before posting.");
          receipt.state = "posted";
        }
        receipt.version += 1;
        steps.push({ id, action: input.action, reason: input.reason, by: me });
        return { id };
      },
    ),
  };
  return { subledger, created, steps, receipts };
}
type Fake = ReturnType<typeof fakeFinance>;

const stores = new WeakMap<object, MemoryActions>();
function runtimeFor(fake: Fake, context = actor()): ActionRuntime {
  if (!stores.has(fake.subledger)) stores.set(fake.subledger, new MemoryActions());
  return {
    action: {
      sources: { subledger: fake.subledger, customers: fake.subledger } as unknown as ActionSources,
      context,
      company,
      today: async () => "2026-12-04",
    },
    owner: { tenantId: "tenant-a", companyId: company, userId: context.actor.userId },
    conversationId,
    store: stores.get(fake.subledger)!,
  };
}
const action = (answer: AssistantAnswer) => {
  if (answer.status !== "action") throw new Error(`Expected an action, got ${JSON.stringify(answer)}`);
  return answer.action;
};
const help = (answer: AssistantAnswer) => {
  if (answer.status !== "help") throw new Error(`Expected help, got ${JSON.stringify(answer)}`);
  return answer.message;
};
function recognise(text: string) {
  const step = matchStepRequest(text);
  if (step && "definition" in step) return step;
  const made = matchActionRequest(text);
  if (made) return { definition: made.definition, request: made.request ?? {} };
  throw new Error(`Not recognised: ${text}`);
}
async function say(runtime: ActionRuntime, text: string, replies: string[] = []) {
  const found = recognise(text);
  for (
    let open = await runtime.store.open(runtime.owner, conversationId);
    open;
    open = await runtime.store.open(runtime.owner, conversationId)
  )
    await runtime.store.update(runtime.owner, open, { state: "cancelled", asking: null });
  let last = await startAction(runtime, found.definition, found.request);
  for (const reply of replies) {
    const open = await runtime.store.open(runtime.owner, conversationId);
    if (!open) break;
    last = await continueAction(runtime, found.definition, open, reply);
  }
  return { definition: found.definition, answer: last };
}
async function confirm(runtime: ActionRuntime, started: Awaited<ReturnType<typeof say>>) {
  const pending = action(started.answer);
  expect(pending.state, JSON.stringify(pending)).toBe("awaiting_confirmation");
  const done = await confirmAction(runtime, started.definition, pending.id, pending.version);
  expect(done.state, JSON.stringify(done.result ?? done)).toBe("completed");
  return done;
}
const value = (answer: AssistantAnswer, field: string) =>
  action(answer).summary?.find((entry) => entry.field === field)?.value;
const choices = (answer: AssistantAnswer) => (action(answer).choices ?? []).map((choice) => choice.label);

describe("recording a customer receipt (S5)", () => {
  it("asks the customer, bank account, date, invoices and amount, and saves the settlement Sales › Receipts saves", async () => {
    const fake = fakeFinance();
    const runtime = runtimeFor(fake);
    const started = await say(runtime, "Record a customer receipt", ["CUS-001", "Operating Bank", "today"]);
    expect(action(started.answer).prompt).toMatch(/^Which invoices does it pay\?/);
    // Open invoices on the date, oldest due first: INV-006 is paid; the USD bank isn't offered for PKR invoices.
    expect(choices(started.answer)).toEqual([
      "INV-001 · PKR 1,000 owed · due 20 Nov 2026",
      "INV-005 · PKR 3,540 owed · due 31 Dec 2026",
      "All open invoices",
    ]);
    const review = await say(runtime, "Record a customer receipt", [
      "CUS-001",
      "Operating Bank",
      "today",
      "INV-001 and INV-005",
      "1,500",
      "skip",
      "CHQ-1234",
      "skip",
    ]);
    expect(value(review.answer, "Customer")).toBe("CUS-001 · Lahore Traders");
    expect(value(review.answer, "Invoices")).toBe("INV-001 and INV-005");
    expect(value(review.answer, "Pays INV-001")).toBe("PKR 1,000 (in full)");
    expect(value(review.answer, "Pays INV-005")).toBe("PKR 500 of 3,540 owed");
    expect(value(review.answer, "Received")).toBe("PKR 1,500");
    const done = await confirm(runtime, review);
    expect(fake.created[0]).toEqual({
      type: "settlement",
      side: "receivable",
      company_id: company,
      party_id: "cus-1",
      bank_account_id: "bank-pkr",
      date: "2026-12-04",
      payment_amount: "1500",
      bank_fee: "0",
      reference: "CHQ-1234",
      reason: "Customer payment for INV-001, INV-005",
      allocations: [
        { item_id: "ari-1", amount: "1000" },
        { item_id: "ari-5", amount: "500" },
      ],
    });
    expect(done.result).toMatchObject({ source: "customer-receipt", label: "SET-006" });
    // The maker may submit it next.
    expect(done.offers?.map((offer) => offer.value)).toContain("submit customer receipt SET-006");
  });

  it("pays every open invoice in full when the amount is skipped, less bank charges into the bank", async () => {
    const fake = fakeFinance();
    const runtime = runtimeFor(fake);
    const review = await say(runtime, "add a customer payment from Lahore Traders", [
      "Operating Bank",
      "today",
      "all",
      "skip",
      "40",
      "skip",
      "Paid by transfer",
    ]);
    expect(value(review.answer, "Received")).toBe("PKR 4,540");
    expect(value(review.answer, "Into the bank")).toBe("PKR 4,500");
    await confirm(runtime, review);
    expect(fake.created[0]).toMatchObject({
      payment_amount: "4540",
      bank_fee: "40",
      reason: "Paid by transfer",
      allocations: [
        { item_id: "ari-1", amount: "1000" },
        { item_id: "ari-5", amount: "3540" },
      ],
    });
  });

  it("starts from the invoices named in the request, offered first", async () => {
    const fake = fakeFinance();
    const runtime = runtimeFor(fake);
    const started = await say(runtime, "receive payment for INV-005", ["Operating Bank", "today"]);
    // The invoice names the customer (Lahore Traders), so the customer isn't asked.
    expect(fake.subledger.assistantInvoiceCustomer).toHaveBeenCalledWith(expect.anything(), company, "INV-005");
    expect(action(started.answer).prompt).toMatch(/^Which invoices does it pay?/);
    expect(choices(started.answer)[0]).toBe("INV-005 · PKR 3,540 owed · due 31 Dec 2026");
    const several = await say(runtime, "record a customer payment for INV-001 and INV-005", [
      "Operating Bank",
      "today",
    ]);
    expect(choices(several.answer)[0]).toBe("INV-001, INV-005");
  });

  it("refuses what Finance would refuse, saying why", async () => {
    const fake = fakeFinance();
    const runtime = runtimeFor(fake);
    // Karachi Mart's invoice isn't Lahore Traders'.
    const other = await say(runtime, "Record a customer receipt", ["CUS-001", "Operating Bank", "today", "INV-007"]);
    expect(action(other.answer).note).toMatch(
      /^INV-007 isn't an open invoice of CUS-001 · Lahore Traders on 4 Dec 2026\. Its open invoices are INV-001 and INV-005\./,
    );
    // More than is owed is an advance, not a receipt.
    const tooMuch = await say(runtime, "Record a customer receipt", [
      "CUS-001",
      "Operating Bank",
      "today",
      "INV-001",
      "1,200",
      "skip",
      "skip",
      "skip",
    ]);
    expect(action(tooMuch.answer).note).toMatch(/more than the PKR 1,000 owed on INV-001/);
    const pending = action(tooMuch.answer);
    await expect(confirmAction(runtime, tooMuch.definition, pending.id, pending.version)).resolves.not.toMatchObject({
      state: "completed",
    });
    expect(fake.created).toEqual([]);
    // A customer with nothing open has nothing to receive against.
    const nothing = await say(runtime, "Record a customer receipt", ["CUS-003"]);
    expect(action(nothing.answer).note).toMatch(/Quetta Foods has no open invoices to receive a payment against/);
    // A receipt date before the invoice: INV-005 (1 Dec) can't be paid on 30 Nov.
    const early = await say(runtime, "Record a customer receipt", [
      "CUS-001",
      "Operating Bank",
      "30/11/2026",
      "INV-005",
    ]);
    expect(action(early.answer).note).toMatch(
      /^INV-005 isn't an open invoice of CUS-001 · Lahore Traders on 30 Nov 2026/,
    );
  });

  it("covers every key of Finance's settlement request (F8)", () => {
    const coverage = formCoverage(actionDefinition("customer-receipt.create")!)!;
    expect(coverage).toMatchObject({ missing: [], unknown: [], later: {} });
  });

  it("is recognised as a customer receipt, never a bank payment", () => {
    for (const text of [
      "record a customer receipt",
      "Record a customer payment from Lahore Traders",
      "receive payment for INV-011",
      "record a payment against INV-011 and INV-012",
      "record a payment from customer Lahore Traders",
    ]) {
      expect(matchActionRequest(text)?.definition.id, text).toBe("customer-receipt.create");
      // Never a goods receipt (or any other document) made from the invoice named.
      expect(matchDeriveRequest(text), text).toBeUndefined();
    }
    expect(matchActionRequest("record a bank payment")?.definition.id).toBe("bank-payment.create");
  });
});

describe("submit → approve → post a customer receipt (S5)", () => {
  it.each([
    ["submit SET-002", "customer-receipt.submit"],
    ["activate SET-002", "customer-receipt.submit"],
    ["approve SET-003", "customer-receipt.approve"],
    ["reject customer receipt SET-003", "customer-receipt.reject"],
    ["post SET-004", "customer-receipt.post"],
  ])("%s → %s", (text, id) => {
    const found = matchStepRequest(text);
    expect(found && "definition" in found ? found.definition.id : found).toBe(id);
  });

  it("submits the maker's draft, naming who can approve it", async () => {
    const fake = fakeFinance();
    const runtime = runtimeFor(fake);
    const started = await say(runtime, "submit SET-002", ["skip"]);
    expect(value(started.answer, "Can approve it")).toBe("Chris Checker and Pat Poster");
    expect(value(started.answer, "Pays")).toBe("INV-007 PKR 2,000");
    const done = await confirm(runtime, started);
    expect(fake.steps).toEqual([
      { id: "id-SET-002", action: "submit", reason: "Submitted for approval from the Nexora assistant.", by: "maker" },
    ]);
    expect(done.message ?? "").toMatch(
      /waiting for approval by another user with Finance approval: Chris Checker and Pat Poster/,
    );
  });

  it("keeps the maker from approving their own receipt, and lets another user approve, then post it", async () => {
    const fake = fakeFinance();
    expect(help((await say(runtimeFor(fake), "approve SET-003")).answer)).toBe(
      "You recorded SET-003, so another user with Finance approval must approve it: Chris Checker and Pat Poster (Finance's maker-checker rule).",
    );
    const checker = runtimeFor(fake, actor("checker"));
    await confirm(checker, await say(checker, "approve SET-003", ["skip"]));
    const posted = await confirm(checker, await say(checker, "post SET-003", ["skip"]));
    expect(fake.steps.map((step) => [step.action, step.by])).toEqual([
      ["approve", "checker"],
      ["post", "checker"],
    ]);
    expect(posted.message ?? "").toMatch(
      /It is in the ledger: Operating Bank received PKR 2,000, and INV-007 owes that much less\./,
    );
  });

  it("asks a reason to reject, and says where a receipt is when the step doesn't fit", async () => {
    const fake = fakeFinance();
    const checker = runtimeFor(fake, actor("checker"));
    const rejecting = await say(checker, "reject SET-004");
    expect(action(rejecting.answer).prompt).toBe("Why is it rejected?");
    await confirm(checker, await say(checker, "reject SET-004 because the cheque bounced"));
    expect(fake.steps.at(-1)).toMatchObject({ action: "reject", reason: "the cheque bounced" });
    expect(help((await say(checker, "approve SET-005")).answer)).toMatch(/^SET-005 is posted, so I can't approve it\./);
    expect(help((await say(runtimeFor(fake, actor("checker")), "submit SET-002")).answer)).toBe(
      "Only Maya Maker, who recorded SET-002, can submit it (Finance's rule).",
    );
  });
});

describe("customer receipt questions (S5)", () => {
  const sourcesWith = (fake = fakeFinance()) =>
    ({
      clock: { read: async () => ({ today: "2026-12-04" }) },
      subledger: fake.subledger,
    }) as unknown as AssistantSources;
  const ask = (question: string, context = actor(), sources = sourcesWith()) =>
    answerAssistantQuestion(sources, context, { company_id: company, question });
  const said = (answer: AssistantAnswer) =>
    answer.status === "answered"
      ? answer.summary
      : "message" in answer
        ? String(answer.message)
        : JSON.stringify(answer);

  it("reads one receipt by its code", async () => {
    const answer = await ask("show SET-003");
    expect(said(answer)).toBe(
      'SET-003 is waiting for approval: PKR 2,000.00 from Karachi Mart (CUS-002) on 2 Dec 2026, into Operating Bank, paying INV-007 (PKR 2,000.00). Reference CHQ-88. Recorded by Maya Maker. It isn\'t in the ledger yet: another user with Finance approval approves it ("approve SET-003").',
    );
    expect(answer.status === "answered" && answer.evidence[0]).toMatchObject({
      source: "customer-receipt",
      label: "SET-003",
    });
  });

  it("lists receipts by period, customer and state", async () => {
    expect(said(await ask("customer receipts this month"))).toBe(
      "4 customer receipts this month to date (2026-12-01 to 2026-12-04): 1 posted receipt brings in PKR 1,200.00; 3 are not posted yet. Newest first.",
    );
    expect(said(await ask("customer receipts from Lahore Traders"))).toBe(
      "1 customer receipt from Lahore Traders (CUS-001): 1 posted receipt brings in PKR 5,000.00. Newest first.",
    );
    expect(said(await ask("customer receipts waiting for approval"))).toBe(
      "1 customer receipt waiting for approval. Newest first.",
    );
    expect(said(await ask("receipts from customers by customer this year"))).toBe(
      "5 customer receipts this calendar year to date (2026-01-01 to 2026-12-04): 2 posted receipts bring in PKR 6,200.00; 3 are not posted yet. By customer, the largest first:\n1. Lahore Traders (CUS-001): PKR 5,000.00 (1 receipt)\n2. Karachi Mart (CUS-002): PKR 1,200.00 (1 receipt)",
    );
    expect(said(await ask("customer receipts last month from Quetta Foods"))).toBe(
      "There are no customer receipts from Quetta Foods (CUS-003), last month (2026-11-01 to 2026-11-30).",
    );
  });

  it("ranks customers within each currency, never adding PKR and USD together", async () => {
    const fake = fakeFinance();
    fake.receipts.push({
      ...fake.receipts[0]!,
      id: "id-SET-009",
      code: "SET-009",
      party_id: "cus-3",
      customer_code: "CUS-003",
      customer_name: "Quetta Foods",
      currency: "USD",
      amount: "9000",
      date: "2026-12-01",
    });
    const fakeSources = sourcesWith(fake);
    // The fake totals every posted receipt as PKR; the per-currency lines come from the receipts themselves.
    expect(said(await ask("customer receipts by customer this year", actor(), fakeSources))).toMatch(
      /By customer, the largest first:\nIn PKR:\n1\. Lahore Traders \(CUS-001\): PKR 5,000\.00 \(1 receipt\)\n2\. Karachi Mart \(CUS-002\): PKR 1,200\.00 \(1 receipt\)\nIn USD:\n1\. Quetta Foods \(CUS-003\): USD 9,000\.00 \(1 receipt\)$/,
    );
  });

  it("says what customer money is not yet applied", async () => {
    expect(said(await ask("unallocated customer receipts"))).toBe(
      "Customers have 1 credit not yet applied to an invoice, PKR 250.00 in all, the oldest first. They are applied to invoices in Sales › Receipts (an offset).",
    );
    expect(said(await ask("customer credits not yet applied for Lahore Traders"))).toBe(
      "No customer money is waiting to be applied: Lahore Traders (CUS-001) has no open advances or credit notes. Every receipt in Nexora pays its invoices exactly (a receipt can't be saved with an amount left over).",
    );
  });

  it("names the permission a user without Finance's receivables access needs", async () => {
    expect(said(await ask("customer receipts this month", actor("maker", ["sales.document.read"])))).toMatch(
      /^Customer receipts are Finance's settlements of customer invoices: reading them needs Finance's receivables access \(finance\.subledger\.read\)/,
    );
  });

  it("leaves bank receipts, supplier payments and requests alone", () => {
    expect(isReceiptQuestion("bank receipts this month")).toBe(false);
    expect(isReceiptQuestion("unallocated supplier payments")).toBe(false);
    expect(isReceiptQuestion("record a customer receipt")).toBe(false);
    expect(isReceiptQuestion("approve SET-001")).toBe(false);
    expect(isReceiptQuestion("what is SET-001")).toBe(true);
  });
});
