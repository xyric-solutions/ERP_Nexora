import { describe, expect, it } from "vitest";
import type { AssistantAnswer } from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import type { SubledgerOperationSummary } from "../../server/api/src/modules/finance/subledger/assistant-reads.js";
import { actionDefinition, type ActionSources } from "../../server/api/src/modules/assistant/actions/definitions.js";
import {
  confirmAction,
  continueAction,
  startAction,
  type ActionRuntime,
} from "../../server/api/src/modules/assistant/actions/engine.js";
import { matchActionRequest, matchStepRequest } from "../../server/api/src/modules/assistant/actions/requests.js";
import {
  answerOperationQuestion,
  isOperationQuestion,
} from "../../server/api/src/modules/assistant/operation-questions.js";
import type { AssistantSources } from "../../server/api/src/modules/assistant/records.js";
import { MemoryActions } from "./assistant-action-memory.js";

/**
 * Phase A (A5): Finance's receivable and payable operations from the chat: a customer's credit
 * applied to their invoice (offset), an FX revaluation of open receivables or payables, a
 * reversal of a posted receipt, offset or revaluation, each a draft taken through submit →
 * approve (by someone else) → post; and the company-wide ageing and those operations asked about.
 */
const company = "company-a";
const conversationId = "6f8a0b2c-3d4e-4f60-9a1b-2c3d4e5f6a7b";
const permissions = [
  "finance.subledger.read",
  "finance.subledger.manage",
  "finance.subledger.approve",
  "finance.subledger.post",
];
const actor = (userId = "user-a", granted = permissions) =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId, displayName: userId, permissions: granted, roles: [] },
  }) as unknown as BankingActorContext;
const names: Record<string, string> = { "user-a": "Ayesha", "user-b": "Bilal" };

type Operation = SubledgerOperationSummary;
const operation = (code: string, extra: Partial<Operation>): Operation => ({
  id: `op-${code}`,
  code,
  type: "offset",
  state: "posted",
  version: 3,
  date: "2026-11-29",
  side: "receivable",
  party_id: "party-1",
  party_code: "CUS-001",
  party_name: "Lahore Traders",
  currency: null,
  amount: null,
  reference: "",
  reason: "Apply the credit",
  allocations: [],
  base_currency: "PKR",
  unrealized_gain: null,
  original_id: null,
  original_code: null,
  original_type: null,
  reversal_code: null,
  reversal_state: null,
  from_document: false,
  maker_id: "user-b",
  maker_name: "Bilal",
  approver_id: "user-a",
  approver_name: "Ayesha",
  ...extra,
});

function fakes(options: { credits?: boolean } = {}) {
  const created: Record<string, unknown>[] = [];
  const actions: Record<string, unknown>[] = [];
  const operations: Operation[] = [
    operation("OFF-060", {
      allocations: [
        { item_id: "i-0", code: "ARI-001", document: "INV-001", kind: "invoice", currency: "PKR", amount: "2000" },
        { item_id: "c-0", code: "ARC-001", document: "SCN-001", kind: "credit_note", currency: "PKR", amount: "2000" },
      ],
    }),
    operation("SET-363", { type: "settlement", currency: "PKR", amount: "50000", date: "2026-11-28" }),
    operation("ARI-100", { type: "recognition", from_document: true }),
    operation("OFF-059", { reversal_code: "REV-007", reversal_state: "posted" }),
    operation("REV-007", {
      type: "reversal",
      original_id: "op-OFF-059",
      original_code: "OFF-059",
      original_type: "offset",
    }),
  ];
  const credits =
    options.credits === false
      ? []
      : [
          {
            id: "c-4",
            code: "ARC-004",
            kind: "credit_note" as const,
            document: "SCN-004",
            document_id: "scn-4",
            party_id: "party-1",
            customer_code: "CUS-001",
            customer_name: "Lahore Traders",
            currency: "PKR",
            available: "5000",
            date: "2026-12-01",
          },
        ];
  const subledger = {
    workspace: async () => ({}),
    async assistantCustomerCredits(_c: unknown, _company: string, party: string | null) {
      const items = credits.filter((credit) => !party || credit.party_id === party);
      return { items, total: items.length, totals: [] };
    },
    async assistantReceiptOptions(_c: unknown, _company: string, party: string | null, asOf: string) {
      const items = [
        {
          id: "i-11",
          code: "ARI-011",
          document_code: "INV-011",
          kind: "invoice",
          currency: "PKR",
          outstanding: "12000",
          due_date: "2026-12-20",
          date: "2026-11-20",
        },
        {
          id: "i-12",
          code: "ARI-012",
          document_code: "INV-012",
          kind: "invoice",
          currency: "USD",
          outstanding: "300",
          due_date: "2026-12-25",
          date: "2026-11-25",
        },
      ].filter((item) => party === "party-1" && item.date <= asOf);
      return { banks: [], items };
    },
    async ageingTotals(_c: unknown, _company: string, side: "receivable" | "payable", asOf: string) {
      return {
        asOf,
        baseCurrency: "PKR",
        currencies:
          side === "receivable"
            ? [
                {
                  currency: "PKR",
                  items: 3,
                  outstanding: "60000",
                  carrying: "60000",
                  current: "10000",
                  days_1_30: "20000",
                  days_31_60: "0",
                  days_61_90: "5000",
                  days_over_90: "25000",
                },
                {
                  currency: "USD",
                  items: 1,
                  outstanding: "300",
                  carrying: "85000",
                  current: "300",
                  days_1_30: "0",
                  days_31_60: "0",
                  days_61_90: "0",
                  days_over_90: "0",
                },
              ]
            : [
                {
                  currency: "PKR",
                  items: 2,
                  outstanding: "40000",
                  carrying: "40000",
                  current: "40000",
                  days_1_30: "0",
                  days_31_60: "0",
                  days_61_90: "0",
                  days_over_90: "0",
                },
              ],
      };
    },
    async assistantOperations(
      _c: unknown,
      _company: string,
      filter: { identifier?: string; types?: string[]; states?: string[]; limit: number },
    ) {
      const items = operations.filter(
        (item) =>
          (!filter.identifier || item.id === filter.identifier || item.code === filter.identifier.toUpperCase()) &&
          (!filter.types?.length || filter.types.includes(item.type)) &&
          (!filter.states?.length || filter.states.includes(item.state)),
      );
      return { items: items.slice(0, filter.limit), total: items.length };
    },
    async assistantApprovers(_c: unknown, _company: string, maker: string) {
      return Object.entries(names)
        .filter(([id]) => id !== maker)
        .map(([id, name]) => ({ id, name }));
    },
    async create(context: BankingActorContext, input: Record<string, unknown>) {
      created.push(input);
      const type = input.type as Operation["type"];
      const prefix = { offset: "OFF", revaluation: "FXR", reversal: "REV" }[type as string] ?? "SET";
      const code = `${prefix}-${String(100 + created.length)}`;
      const original = type === "reversal" ? operations.find((item) => item.id === input.operation_id) : undefined;
      const allocations = ((input.allocations as { item_id: string; amount: string }[]) ?? []).map((allocation) => ({
        item_id: allocation.item_id,
        code: allocation.item_id === "c-4" ? "ARC-004" : "ARI-011",
        document: allocation.item_id === "c-4" ? "SCN-004" : "INV-011",
        kind: (allocation.item_id === "c-4" ? "credit_note" : "invoice") as "credit_note" | "invoice",
        currency: "PKR",
        amount: allocation.amount,
      }));
      operations.unshift(
        operation(code, {
          id: `op-${code}`,
          type,
          state: "draft",
          version: 1,
          date: input.date as string,
          side: (input.side as Operation["side"]) ?? original?.side ?? null,
          currency: (input.currency as string) ?? null,
          allocations,
          unrealized_gain: type === "revaluation" ? "-1250.5" : null,
          original_id: original?.id ?? null,
          original_code: original?.code ?? null,
          original_type: original?.type ?? null,
          reason: input.reason as string,
          maker_id: context.actor.userId,
          maker_name: names[context.actor.userId]!,
          approver_id: null,
          approver_name: null,
        }),
      );
      return { id: `op-${code}` };
    },
    async action(context: BankingActorContext, id: string, input: { action: string; expected_version: number }) {
      actions.push({ id, ...input });
      const found = operations.find((item) => item.id === id)!;
      if (found.version !== input.expected_version) throw Object.assign(new Error("conflict"), { status: 409 });
      found.state = ({ submit: "submitted", approve: "approved", reject: "rejected", post: "posted" } as const)[
        input.action as "submit"
      ];
      if (input.action === "approve") {
        found.approver_id = context.actor.userId;
        found.approver_name = names[context.actor.userId]!;
      }
      found.version += 1;
    },
  };
  return { sources: { subledger }, created, actions, operations };
}
type Fake = ReturnType<typeof fakes>;

function runtimeFor(fake: Fake, context = actor()) {
  const store = new MemoryActions();
  const runtime: ActionRuntime = {
    action: { sources: fake.sources as unknown as ActionSources, context, company, today: async () => "2026-12-09" },
    owner: { tenantId: "tenant-a", companyId: company, userId: context.actor.userId },
    conversationId,
    store,
  };
  const reply = async (text: string) => {
    const pending = (await store.open(runtime.owner, conversationId))!;
    return continueAction(runtime, actionDefinition(pending.action)!, pending, text);
  };
  return { runtime, reply };
}
const action = (answer: AssistantAnswer) => {
  if (answer.status !== "action") throw new Error(`Expected an action, got ${JSON.stringify(answer)}`);
  return answer.action;
};
const summaryOf = (answer: AssistantAnswer) => JSON.stringify(action(answer).summary ?? []);
async function run(
  fake: Fake,
  id: string,
  request: { identifier?: string; fields?: Record<string, string> },
  replies: string[] = [],
  context = actor(),
) {
  const { runtime, reply } = runtimeFor(fake, context);
  const definition = actionDefinition(id)!;
  let answer = await startAction(runtime, definition, request);
  for (const text of replies) answer = await reply(text);
  if (answer.status !== "action" || answer.action.state !== "awaiting_confirmation") return { answer };
  return { answer, done: await confirmAction(runtime, definition, answer.action.id, answer.action.version) };
}

describe("what people ask for (A5)", () => {
  const step = (text: string) => {
    const matched = matchStepRequest(text);
    return matched && "definition" in matched ? [matched.definition.id, matched.request] : matched;
  };
  it("reads offsets, revaluations, their steps and reversals", () => {
    expect(matchActionRequest("apply SCN-004 to INV-011")).toMatchObject({
      definition: { id: "customer-offset.create" },
      request: { fields: { customer_id: "SCN-004", credit: "SCN-004", invoice: "INV-011" } },
    });
    expect(matchActionRequest("create a customer offset")?.definition.id).toBe("customer-offset.create");
    expect(matchActionRequest("offset a credit note against an invoice")?.definition.id).toBe("customer-offset.create");
    expect(matchActionRequest("revalue USD receivables as of 30 Nov 2026")).toMatchObject({
      definition: { id: "fx-revaluation.create" },
      request: { fields: { side: "Receivables", currency: "USD", date: "30 Nov 2026" } },
    });
    expect(matchActionRequest("run an fx revaluation of payables")).toMatchObject({
      definition: { id: "fx-revaluation.create" },
      request: { fields: { side: "Payables" } },
    });
    // Bank balances are still Banking's own revaluation (Phase B).
    expect(matchActionRequest("revalue USD bank balances")?.definition.id).toBe("bank-revaluation.create");
    expect(matchActionRequest("revalue USD")?.definition.id).toBe("bank-revaluation.create");
    expect(step("reverse SET-363 because it was entered twice")).toEqual([
      "subledger-operation.reverse",
      { identifier: "SET-363", fields: { reason: "it was entered twice" } },
    ]);
    expect(step("reverse OFF-060")?.[0]).toBe("subledger-operation.reverse");
    expect(step("approve OFF-061")).toEqual(["subledger-operation.approve", { identifier: "OFF-061" }]);
    expect(step("submit FXR-001")?.[0]).toBe("subledger-operation.submit");
    expect(step("post REV-002")?.[0]).toBe("subledger-operation.post");
    expect(step("reject OFF-061 because the amount is wrong")).toEqual([
      "subledger-operation.reject",
      { identifier: "OFF-061", fields: { reason: "the amount is wrong" } },
    ]);
    // A customer receipt's own steps stay the receipt's (Phase S).
    expect(step("approve SET-363")?.[0]).toBe("customer-receipt.approve");
    expect(matchStepRequest("offset a supplier advance against a bill")).toEqual({
      message: expect.stringMatching(
        /A supplier's advance or debit note is applied to a bill in Finance › Multi-currency/,
      ),
    });
  });
});

describe("a customer offset", () => {
  it("applies a credit note to an invoice as a draft, as much as both allow", async () => {
    const fake = fakes();
    const { answer, done } = await run(
      fake,
      "customer-offset.create",
      { fields: { customer_id: "SCN-004", credit: "SCN-004", invoice: "INV-011" } },
      ["today", "skip", "skip", "skip"],
    );
    expect(summaryOf(answer)).toContain("PKR 5,000");
    expect(summaryOf(answer)).toContain("INV-011 still owes");
    expect(summaryOf(answer)).toContain("PKR 7,000");
    expect(action(answer).prompt).toMatch(/saved as a draft/);
    expect(fake.created[0]).toMatchObject({
      type: "offset",
      side: "receivable",
      party_id: "party-1",
      date: "2026-12-09",
      reason: "Apply SCN-004 to INV-011",
      allocations: [
        { item_id: "c-4", amount: "5000" },
        { item_id: "i-11", amount: "5000" },
      ],
    });
    const completed = done!;
    expect(completed.state).toBe("completed");
    expect(completed.message).toMatch(/^Created customer offset OFF-101 \(draft, SCN-004 against INV-011, PKR 5,000\)/);
    expect(completed.offers?.map((offer) => offer.value)).toContain("submit operation OFF-101");
  });

  it("refuses more than the credit has, and an offset dated before the credit", async () => {
    const fake = fakes();
    const { answer } = await run(fake, "customer-offset.create", { fields: { customer_id: "Lahore Traders" } }, [
      "today",
      "SCN-004",
      "INV-011",
      "6000",
      "skip",
      "skip",
    ]);
    expect(JSON.stringify(answer)).toMatch(/more than the PKR 5,000 left on SCN-004/);
    const early = await run(
      fakes(),
      "customer-offset.create",
      { fields: { customer_id: "SCN-004", credit: "SCN-004", invoice: "INV-011" } },
      ["30 Nov 2026", "skip", "skip", "skip"],
    );
    // The credit and invoice named in the request were found as of today; the date then comes before the credit.
    expect(early.done?.state).toBe("awaiting_confirmation");
    expect(JSON.stringify(early.answer)).toMatch(/SCN-004 is dated 1 Dec 2026, after the offset date/);
    expect(fake.created).toHaveLength(0);
    // Before the credit itself (1 Dec 2026), it isn't open yet.
    const before = await run(fakes(), "customer-offset.create", { fields: { customer_id: "Lahore Traders" } }, [
      "30 Nov 2026",
      "SCN-004",
    ]);
    expect(JSON.stringify(before.answer)).toMatch(/no open credit note or advance dated on or before 30 Nov 2026/);
  });

  it("says when no customer has a credit to apply", async () => {
    const { answer } = await run(fakes({ credits: false }), "customer-offset.create", {});
    expect(answer).toMatchObject({ status: "help", message: expect.stringMatching(/nothing to offset/) });
  });
});

describe("an FX revaluation", () => {
  it("revalues a currency's open receivables as a draft, with the gain or loss Finance works out", async () => {
    const fake = fakes();
    const { answer, done } = await run(
      fake,
      "fx-revaluation.create",
      { fields: { side: "Receivables", currency: "USD" } },
      ["30 Nov 2026", "skip", "skip"],
    );
    expect(summaryOf(answer)).toContain("Open USD receivables today");
    expect(summaryOf(answer)).toContain("PKR 85,000");
    expect(fake.created[0]).toMatchObject({
      type: "revaluation",
      side: "receivable",
      currency: "USD",
      date: "2026-11-30",
      reason: "FX revaluation of USD receivables as of 30 Nov 2026",
    });
    expect(done!.message).toMatch(
      /^Created FX revaluation FXR-101 \(draft, USD receivables, a loss of PKR 1,250\.50\)/,
    );
  });

  it("only offers currencies with open foreign balances", async () => {
    const { answer } = await run(fakes(), "fx-revaluation.create", { fields: { side: "Payables" } });
    expect(JSON.stringify(answer)).toMatch(/no open payables in a foreign currency/);
    const pkr = await run(fakes(), "fx-revaluation.create", { fields: { side: "Receivables", currency: "PKR" } });
    expect(JSON.stringify(pkr.answer)).toMatch(/no open PKR receivables to revalue\. Choose USD/);
  });
});

describe("steps on an operation", () => {
  it("is submitted by its maker, approved by someone else and posted", async () => {
    const fake = fakes();
    await run(
      fake,
      "customer-offset.create",
      { fields: { customer_id: "SCN-004", credit: "SCN-004", invoice: "INV-011" } },
      ["today", "skip", "skip", "skip"],
    );
    const submitted = await run(fake, "subledger-operation.submit", { identifier: "OFF-101" }, ["skip"]);
    expect(summaryOf(submitted.answer)).toContain("Can approve it");
    expect(summaryOf(submitted.answer)).toContain("Bilal");
    expect(submitted.done!.message).toMatch(/^Submitted operation OFF-101/);
    expect(submitted.done!.message).toMatch(/waiting for approval by another user with Finance approval: Bilal/);
    // The maker can't approve their own (Finance's maker-checker rule).
    const own = await run(fake, "subledger-operation.approve", { identifier: "OFF-101" });
    expect(own.answer).toMatchObject({
      status: "help",
      message: expect.stringMatching(/You made OFF-101, so another user with Finance approval must approve it: Bilal/),
    });
    const approved = await run(
      fake,
      "subledger-operation.approve",
      { identifier: "OFF-101" },
      ["skip"],
      actor("user-b"),
    );
    expect(approved.done!.message).toMatch(/^Approved operation OFF-101/);
    const posted = await run(fake, "subledger-operation.post", { identifier: "OFF-101" }, ["skip"], actor("user-b"));
    expect(posted.done!.message).toMatch(/^Posted operation OFF-101/);
    expect(fake.actions.map((entry) => entry.action)).toEqual(["submit", "approve", "post"]);
  });

  it("leaves a customer receipt to its own steps", async () => {
    const { answer } = await run(fakes(), "subledger-operation.submit", { identifier: "SET-363" });
    expect(answer).toMatchObject({ status: "help" });
  });
});

describe("a reversal", () => {
  it("drafts a reversal of a posted offset, never dated before it", async () => {
    const fake = fakes();
    const early = await run(fake, "subledger-operation.reverse", { identifier: "OFF-060" }, [
      "1 Nov 2026",
      "entered against the wrong invoice",
    ]);
    expect(JSON.stringify(early.answer)).toMatch(/can't be dated before OFF-060 itself \(29 Nov 2026\)/);
    expect(fake.created).toHaveLength(0);
    const { answer, done } = await run(fake, "subledger-operation.reverse", { identifier: "OFF-060" }, [
      "today",
      "entered against the wrong invoice",
    ]);
    expect(action(answer).prompt).toMatch(/original stays as it is/);
    expect(fake.created[0]).toMatchObject({
      type: "reversal",
      operation_id: "op-OFF-060",
      date: "2026-12-09",
      reference: "OFF-060",
      reason: "entered against the wrong invoice",
    });
    expect(done!.message).toMatch(/^Drafted reversal REV-101 \(draft, reverses OFF-060\)/);
    expect(done!.offers?.map((offer) => offer.value)).toContain("submit operation REV-101");
  });

  it("reverses a posted customer receipt too", async () => {
    const fake = fakes();
    const { done } = await run(
      fake,
      "subledger-operation.reverse",
      { identifier: "SET-363", fields: { reason: "it was entered twice" } },
      ["today"],
    );
    expect(fake.created[0]).toMatchObject({ type: "reversal", operation_id: "op-SET-363" });
    expect(done!.state).toBe("completed");
  });

  it("refuses what can't be reversed here", async () => {
    const fake = fakes();
    const again = await run(fake, "subledger-operation.reverse", { identifier: "OFF-059" });
    expect(again.answer).toMatchObject({ message: "OFF-059 is already reversed by REV-007." });
    const reversal = await run(fake, "subledger-operation.reverse", { identifier: "REV-007" });
    expect(reversal.answer).toMatchObject({ message: expect.stringMatching(/is itself a reversal \(of OFF-059\)/) });
    const fromSales = await run(fake, "subledger-operation.reverse", { identifier: "ARI-100" });
    expect(fromSales.answer).toMatchObject({
      message: expect.stringMatching(/made from a Sales or Purchases document/),
    });
    const none = await run(fake, "subledger-operation.reverse", { identifier: "OFF-999" });
    expect(none.answer).toMatchObject({
      message: expect.stringMatching(/couldn't find a Finance operation "OFF-999"/),
    });
    expect(fake.created).toHaveLength(0);
  });
});

describe("company-wide receivables, payables and operations (A5)", () => {
  const ask = (fake: Fake, question: string, context = actor()) =>
    answerOperationQuestion(
      {
        ...fake.sources,
        today: async () => "2026-12-09",
        clock: { read: async () => ({ today: "2026-12-09" }) },
      } as unknown as AssistantSources,
      context,
      company,
      question,
    );
  it("answers the ageing by currency", async () => {
    const answer = await ask(fakes(), "receivables ageing");
    expect(answer).toMatchObject({
      status: "answered",
      summary: expect.stringMatching(
        /^Customers owe the company PKR 60,000 on 3 open items and USD 300 on 1 open item \(carried at PKR 85,000\) as of 9 Dec 2026\. More than 90 days overdue: PKR 25,000\./,
      ),
      table: {
        columns: ["Age", "PKR", "USD"],
        total: ["Total", "60,000", "300"],
      },
    });
    const payables = await ask(fakes(), "AP ageing summary");
    expect(payables).toMatchObject({
      summary: expect.stringMatching(/^The company owes suppliers PKR 40,000 on 2 open items/),
    });
    const total = await ask(fakes(), "how much do customers owe us in total");
    expect(total).toMatchObject({ status: "answered" });
    expect(total && "table" in total ? total.table : undefined).toBeUndefined();
  });

  it("answers one operation and lists them", async () => {
    const one = await ask(fakes(), "show OFF-060");
    expect(one).toMatchObject({
      status: "answered",
      summary: expect.stringMatching(
        /^OFF-060 is an offset dated 29 Nov 2026: SCN-001 against INV-001, PKR 2,000 for Lahore Traders \(CUS-001\)\. It is posted/,
      ),
      evidence: [{ source: "subledger-operation", label: "OFF-060" }],
    });
    const listed = await ask(fakes(), "list offsets");
    expect(listed).toMatchObject({ summary: "2 offsets, the newest first." });
    const drafts = await ask(fakes(), "draft offsets");
    expect(drafts).toMatchObject({ summary: "There are no draft offsets in this company yet." });
    const denied = await ask(fakes(), "receivables ageing", actor("user-c", []));
    expect(denied).toMatchObject({ status: "help" });
  });

  it("leaves one customer's or supplier's account and the bank's revaluations to their own questions", () => {
    expect(isOperationQuestion("ageing of customer CUS-001")).toBe(false);
    expect(isOperationQuestion("how much does Lahore Traders owe")).toBe(false);
    expect(isOperationQuestion("how much do we owe Summit Textiles")).toBe(false);
    expect(isOperationQuestion("unrealized revaluation results")).toBe(false);
    expect(isOperationQuestion("customer receipts this month")).toBe(false);
  });
});

describe("unrealized FX on receivables and payables (A7)", () => {
  const ask = (sources: unknown, question: string) =>
    answerOperationQuestion(
      {
        ...(sources as object),
        today: async () => "2026-12-09",
        clock: { read: async () => ({ today: "2026-12-09" }) },
      } as unknown as AssistantSources,
      actor(),
      company,
      question,
    );
  it("says no revaluation is posted and shows the open foreign balances", async () => {
    const answer = await ask(fakes().sources, "unrealized FX gain on receivables");
    expect(answer).toMatchObject({
      status: "answered",
      summary:
        'No FX revaluation of receivables has been posted, so Finance has recorded no unrealized gain or loss on them. Open foreign-currency receivables: USD 300 carried at PKR 85,000. To revalue them, ask "revalue USD receivables".',
      evidence: [],
    });
    const payables = await ask(fakes().sources, "unrealised exchange loss on payables");
    expect(payables).toMatchObject({
      summary: expect.stringMatching(/There are no open foreign-currency payables as of 9 Dec 2026\.$/),
    });
  });

  it("lists the posted revaluations of that side only", async () => {
    const fake = fakes();
    const subledger = (fake.sources as { subledger: Record<string, unknown> }).subledger;
    const revaluation = operation("FXR-010", {
      type: "revaluation",
      currency: "USD",
      date: "2026-11-30",
      unrealized_gain: "-1250.5",
      party_id: null,
      party_code: null,
      party_name: null,
    });
    const other = operation("FXR-011", {
      type: "revaluation",
      side: "payable",
      currency: "USD",
      unrealized_gain: "10",
    });
    const answer = await ask(
      {
        ...fake.sources,
        subledger: {
          ...subledger,
          assistantOperations: async () => ({ items: [revaluation, other], total: 2 }),
        },
      },
      "unrealized fx gain or loss on AR",
    );
    expect(answer).toMatchObject({
      summary: expect.stringMatching(
        /^Posted FX revaluations of receivables, the newest first: FXR-010 on 30 Nov 2026 \(USD\): loss of PKR 1,250\.50\. Open foreign-currency receivables/,
      ),
      evidence: [{ source: "subledger-operation", label: "FXR-010" }],
    });
  });

  it("keeps the bank's own revaluation questions out", () => {
    expect(isOperationQuestion("unrealized fx gain")).toBe(false);
    expect(isOperationQuestion("unrealized FX gain on bank accounts")).toBe(false);
    expect(isOperationQuestion("FX exposure of payables")).toBe(true);
  });
});
