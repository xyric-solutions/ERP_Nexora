import { describe, expect, it, vi } from "vitest";
import type { AssistantAnswer } from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import { actionDefinition, type ActionSources } from "../../server/api/src/modules/assistant/actions/definitions.js";
import {
  confirmAction,
  continueAction,
  resumeRecord,
  startAction,
  stepOffers,
  type ActionRuntime,
} from "../../server/api/src/modules/assistant/actions/engine.js";
import { matchResumeRequest, matchStepRequest } from "../../server/api/src/modules/assistant/actions/requests.js";
import { answerAssistantQuestion, type AssistantSources } from "../../server/api/src/modules/assistant/service.js";
import { MemoryActions } from "./assistant-action-memory.js";

/** Phase F9: carrying on with a record from its real state, without asking again what is known. */
const company = "company-a";
const first = "4c8e1f0a-5b2d-4e7a-9c3f-1a2b3c4d5e6f";
const second = "9d1e2f3a-4b5c-4d6e-8f7a-0b1c2d3e4f5a";
const permissions = [
  "banking.payment.read",
  "banking.payment.create",
  "banking.payment.submit",
  "banking.payment.approve",
  "banking.payment.post",
  "banking.payment.reverse",
];
const actor = (userId = "maker", granted = permissions): BankingActorContext =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId, permissions: granted },
  }) as unknown as BankingActorContext;

type Payment = Record<string, unknown> & { state: string; version: number; created_by: string };

/** One bank payment in memory, moved through its states the way the banking module does. */
function paymentSource(start: Partial<Payment> = {}) {
  let payment: Payment = {
    id: "payment-1",
    reference: "BP-2026-00000012",
    state: "draft",
    version: 4,
    currency: "PKR",
    total_amount: "5000.00000000",
    bank_account_name: "Operating Bank",
    posting_date: "2026-12-03",
    line_count: 1,
    created_by: "maker",
    submitted_by: null,
    approver_user_id: null,
    approver_name: null,
    assigned_decision_allowed: true,
    delegated_self_approval_allowed: false,
    journal_entry_number: null,
    reversal_journal_entry_number: null,
    ...start,
  };
  const names: Record<string, string> = { checker: "Chris Checker", maker: "Maya Maker" };
  const move = (state: string, extra: Partial<Payment> = {}) => {
    payment = { ...payment, ...extra, state, version: payment.version + 1 };
    return { id: "payment-1", version: payment.version };
  };
  const payments = {
    list: vi.fn(async (_context: unknown, query: { search?: string }) => ({
      items: query.search?.toUpperCase() === payment.reference ? [payment] : [],
      next_cursor: null,
    })),
    get: vi.fn(async () => payment),
    workflowOptions: vi.fn(async (_context: unknown, query: { search?: string }) => ({
      items: [
        { id: "checker", code: "", name: "Chris Checker", eligible: true, self_approval: false },
        { id: "maker", code: "", name: "Maya Maker", eligible: false, self_approval: false },
      ].filter((item) => !query.search || item.name.toLowerCase().includes(query.search.toLowerCase())),
      selected: null,
      next_cursor: null,
    })),
    update: vi.fn(async (_context: unknown, _id: string, input: { approver_user_id: string }) =>
      move(payment.state, { approver_user_id: input.approver_user_id, approver_name: names[input.approver_user_id]! }),
    ),
    submit: vi.fn(async () => move("submitted", { submitted_by: "maker" })),
    decide: vi.fn(async (context: BankingActorContext, _id: string, input: { action: string }) => {
      if (context.actor.userId === payment.created_by)
        throw Object.assign(new Error("An independent authorized checker must decide this Bank Payment."), {
          status: 403,
        });
      return move(input.action === "approve" ? "approved" : "rejected");
    }),
    post: vi.fn(async () => move("posted", { journal_entry_number: "JE-2026-000044" })),
    reverse: vi.fn(async () => move("reversed", { reversal_journal_entry_number: "JE-2026-000045" })),
  };
  return {
    payments,
    sources: { payments } as unknown as ActionSources,
    set: (change: Partial<Payment>) => (payment = { ...payment, ...change, version: payment.version + 1 }),
  };
}

/** Runtimes for two conversations of the same user, sharing one action table. */
function runtimesFor(sources: ActionSources, context = actor(), store = new MemoryActions()) {
  const make = (conversationId: string): ActionRuntime => ({
    action: { sources, context, company },
    owner: { tenantId: "tenant-a", companyId: company, userId: context.actor.userId },
    conversationId,
    store,
  });
  return { here: make(first), there: make(second), store };
}

const action = (answer: AssistantAnswer) => {
  if (answer.status !== "action") throw new Error(`Expected an action, got ${JSON.stringify(answer)}`);
  return answer.action;
};
const helpOf = (answer: AssistantAnswer) => {
  if (answer.status !== "help") throw new Error(`Expected help, got ${JSON.stringify(answer)}`);
  return answer;
};

describe("resume phrasing (F9)", () => {
  it.each([
    ["Continue BP-2026-00000012", "bank-payment", "BP-2026-00000012"],
    ["please resume bank payment bp-2026-00000012", "bank-payment", "BP-2026-00000012"],
    ["Carry on with receipt BR-2026-00000150", "bank-receipt", "BR-2026-00000150"],
    ["What's next for BR-2026-00000150?", "bank-receipt", "BR-2026-00000150"],
    ["next steps for BP-2026-00000012", "bank-payment", "BP-2026-00000012"],
    ["Where is BP-2026-00000012 up to?", "bank-payment", "BP-2026-00000012"],
    ["What stage is BP-2026-00000012 at", "bank-payment", "BP-2026-00000012"],
    ["Finish the payment BP-2026-00000012", "bank-payment", "BP-2026-00000012"],
  ])("%s continues %s %s", (question, record, identifier) => {
    expect(matchResumeRequest(question)).toEqual({ record, identifier });
  });

  it("says plainly when a record can't be continued from the chat", () => {
    // Phase I (I4): stock movements (STK-) are continued from the chat now; manufacturing orders since Phase M
    // (M2). Quality non-conformance reports are not live.
    expect(matchResumeRequest("Continue STK-0012")).toEqual({ record: "stock-movement", identifier: "STK-0012" });
    expect(matchResumeRequest("Continue MO-0012")).toEqual({ record: "manufacturing-order", identifier: "MO-0012" });
    expect(matchResumeRequest("Continue NCR-0012")).toEqual({
      message:
        'I can\'t continue NCR-0012 from the chat yet. Open it in Nexora to carry on there; I can show you its details if you ask "show NCR-0012".',
    });
  });

  it("continues purchase documents, and reads PAY- as a supplier payment unless a pay component is named (Phase P)", () => {
    expect(matchResumeRequest("Continue PO-0012")).toEqual({ record: "purchase-order", identifier: "PO-0012" });
    expect(matchResumeRequest("what's next for GRN-001")).toEqual({ record: "goods-receipt", identifier: "GRN-001" });
    expect(matchResumeRequest("continue PAY-132")).toEqual({ record: "supplier-payment", identifier: "PAY-132" });
    expect(matchResumeRequest("continue pay component PAY-003")).toEqual({
      record: "hr-pay-component",
      identifier: "PAY-003",
    });
  });

  it("leaves other messages alone, and a step said with 'now' stays that step", () => {
    expect(matchResumeRequest("Continue")).toBeUndefined();
    expect(matchResumeRequest("Show BP-2026-00000012")).toBeUndefined();
    expect(matchResumeRequest("Post BR-2026-00000150 now")).toBeUndefined();
    expect(matchResumeRequest("Continue with BP-2026-00000012 and BP-2026-00000013")).toBeUndefined();
    const stepped = matchStepRequest("post BR-2026-00000150 now");
    expect(stepped && "definition" in stepped ? stepped.definition.id : stepped).toBe("bank-receipt.post");
  });
});

describe("continuing a record from its real state (F9)", () => {
  it("offers the next step on a draft as a button", async () => {
    const { sources } = paymentSource();
    const { here } = runtimesFor(sources);
    const answer = helpOf(await resumeRecord(here, "bank-payment", "BP-2026-00000012"));
    expect(answer.message).toBe(
      "BP-2026-00000012 is a draft bank payment (Bank account: Operating Bank · Date: 3 Dec 2026 · Amount: PKR 5,000 · Lines: 1 · Status: Draft). Next you can: submit for approval.",
    );
    expect(answer.choices).toEqual([{ label: "Submit for approval", value: "submit bank payment BP-2026-00000012" }]);
  });

  it("says who a submitted payment waits for, and offers the decision only to its approver", async () => {
    const waiting = {
      state: "submitted",
      submitted_by: "maker",
      approver_user_id: "checker",
      approver_name: "Chris Checker",
    };
    const maker = helpOf(
      await resumeRecord(runtimesFor(paymentSource(waiting).sources).here, "bank-payment", "BP-2026-00000012"),
    );
    expect(maker.message).toMatch(
      /It is waiting for approval by Chris Checker\. Its next step isn't one you can take\. The assigned approver is Chris Checker\.$/,
    );
    expect(maker.choices).toBeUndefined();
    const checker = helpOf(
      await resumeRecord(
        runtimesFor(paymentSource(waiting).sources, actor("checker")).here,
        "bank-payment",
        "BP-2026-00000012",
      ),
    );
    expect(checker.message).toMatch(/waiting for approval by you\. Next you can: approve, reject\.$/);
    expect(checker.choices?.map((choice) => choice.value)).toEqual([
      "approve bank payment BP-2026-00000012",
      "reject bank payment BP-2026-00000012",
    ]);
  });

  it("offers posting once approved, and says how to reverse a posted payment without offering it", async () => {
    const approved = helpOf(
      await resumeRecord(
        runtimesFor(paymentSource({ state: "approved" }).sources).here,
        "bank-payment",
        "BP-2026-00000012",
      ),
    );
    expect(approved.choices).toEqual([{ label: "Post to the ledger", value: "post bank payment BP-2026-00000012" }]);
    const { here } = runtimesFor(paymentSource({ state: "posted", journal_entry_number: "JE-2026-000044" }).sources);
    const posted = helpOf(await resumeRecord(here, "bank-payment", "BP-2026-00000012"));
    expect(posted.message).toMatch(
      /is a posted bank payment .*\. Journal JE-2026-000044\. To reverse it, ask "reverse bank payment BP-2026-00000012 because …"\.$/,
    );
    expect(posted.choices).toBeUndefined();
    expect(stepOffers("bank-payment", "BP-2026-00000012", { state: "posted" }, here.action)).toEqual([]);
    const reversed = helpOf(
      await resumeRecord(
        runtimesFor(paymentSource({ state: "reversed" }).sources).here,
        "bank-payment",
        "BP-2026-00000012",
      ),
    );
    expect(reversed.message).toMatch(/Nothing more can be done to it from the chat\.$/);
  });

  it("picks up a step left unfinished in another conversation, where it stopped", async () => {
    const { sources, payments } = paymentSource();
    const { here, there, store } = runtimesFor(sources);
    const submit = actionDefinition("bank-payment.submit")!;
    expect(action(await startAction(there, submit, { identifier: "BP-2026-00000012" })).prompt).toBe(
      "Who should approve it?",
    );
    const resumed = action(await resumeRecord(here, "bank-payment", "BP-2026-00000012"));
    expect(resumed.prompt).toBe("Carrying on with the request you started earlier. Who should approve it?");
    expect(await store.open(here.owner, second)).toBeUndefined();
    const moved = (await store.open(here.owner, first))!;
    expect(moved).toMatchObject({ id: resumed.id, messageSequence: null });
    const summary = action(await continueAction(here, submit, moved, "Chris Checker"));
    expect(summary.state).toBe("awaiting_confirmation");
    expect((await confirmAction(here, submit, summary.id, summary.version)).state).toBe("completed");
    expect(payments.submit).toHaveBeenCalledTimes(1);
  });

  it("in the same conversation, shows the open request again rather than taking 'continue' as its answer", async () => {
    const { sources } = paymentSource();
    const { here, store } = runtimesFor(sources);
    const submit = actionDefinition("bank-payment.submit")!;
    await startAction(here, submit, { identifier: "BP-2026-00000012" });
    const pending = (await store.open(here.owner, first))!;
    const again = action(await continueAction(here, submit, pending, "continue bp-2026-00000012"));
    expect(again).toMatchObject({ prompt: "Who should approve it?", version: pending.version });
    expect(again.note).toBeUndefined();
  });

  it("drops an unfinished step the record has moved past, and says where it is now", async () => {
    const { sources, set } = paymentSource();
    const { here, there, store } = runtimesFor(sources);
    const started = action(
      await startAction(there, actionDefinition("bank-payment.submit")!, { identifier: "BP-2026-00000012" }),
    );
    // Submitted from the Banking screen meanwhile.
    set({ state: "submitted", submitted_by: "maker", approver_user_id: "checker", approver_name: "Chris Checker" });
    const answer = helpOf(await resumeRecord(here, "bank-payment", "BP-2026-00000012"));
    expect(answer.message).toMatch(/^BP-2026-00000012 is a submitted bank payment/);
    expect((await store.get(here.owner, started.id))!.state).toBe("cancelled");
  });

  it("refuses while impersonating and without read access, and says when the reference matches nothing", async () => {
    const { sources, payments } = paymentSource();
    const impersonating = {
      ...actor(),
      realActorId: "admin",
    } as unknown as BankingActorContext;
    expect(
      helpOf(await resumeRecord(runtimesFor(sources, impersonating).here, "bank-payment", "BP-2026-00000012")).message,
    ).toBe("I can't create or change records while you are impersonating another user.");
    expect(
      helpOf(
        await resumeRecord(
          runtimesFor(sources, actor("maker", ["banking.payment.post"])).here,
          "bank-payment",
          "BP-2026-00000012",
        ),
      ).message,
    ).toMatch(/^You don't have permission to see bank payments/);
    expect(payments.list).not.toHaveBeenCalled();
    expect(helpOf(await resumeRecord(runtimesFor(sources).here, "bank-payment", "BP-2026-99999999")).message).toMatch(
      /^I couldn't find exactly one bank payment/,
    );
  });
});

describe("answers not asked again (F9)", () => {
  it("takes the approver already on the draft, shows it, and submits without changing it", async () => {
    const { sources, payments } = paymentSource({ approver_user_id: "checker", approver_name: "Chris Checker" });
    const { here } = runtimesFor(sources);
    const submit = actionDefinition("bank-payment.submit")!;
    const summary = action(await startAction(here, submit, { identifier: "BP-2026-00000012" }));
    expect(summary.state).toBe("awaiting_confirmation");
    expect(summary.summary).toContainEqual({
      field: "Approver",
      value: "Chris Checker",
      section: "Submit for approval",
    });
    expect((await confirmAction(here, submit, summary.id, summary.version)).state).toBe("completed");
    expect(payments.update).not.toHaveBeenCalled();
  });

  it("asks again when the record's approver may no longer approve it", async () => {
    const { sources } = paymentSource({ approver_user_id: "maker", approver_name: "Maya Maker" });
    const started = action(
      await startAction(runtimesFor(sources).here, actionDefinition("bank-payment.submit")!, {
        identifier: "BP-2026-00000012",
      }),
    );
    expect(started.prompt).toBe("Who should approve it?");
  });

  it("reuses the reason from a refused try at the same step, and a stated one wins", async () => {
    const { sources } = paymentSource({ state: "submitted", submitted_by: "maker" });
    const { here } = runtimesFor(sources);
    const reject = actionDefinition("bank-payment.reject")!;
    const started = action(await startAction(here, reject, { identifier: "BP-2026-00000012" }));
    const summary = action(
      await continueAction(here, reject, (await here.store.get(here.owner, started.id))!, "Wrong account"),
    );
    // The maker may not decide their own payment: the module refuses.
    expect((await confirmAction(here, reject, summary.id, summary.version)).state).toBe("failed");
    const again = action(await startAction(here, reject, { identifier: "BP-2026-00000012" }));
    expect(again.state).toBe("awaiting_confirmation");
    expect(again.summary).toContainEqual({ field: "Reason", value: "Wrong account", section: "Reject" });
    const stated = action(
      await startAction(here, reject, { identifier: "BP-2026-00000012", fields: { reason: "Duplicate entry" } }),
    );
    expect(stated.summary).toContainEqual({ field: "Reason", value: "Duplicate entry", section: "Reject" });
  });

  it("never reuses a cancelled request's answers", async () => {
    const { sources } = paymentSource({ state: "submitted", submitted_by: "maker" });
    const { here, store } = runtimesFor(sources, actor("checker"));
    const reject = actionDefinition("bank-payment.reject")!;
    const started = action(await startAction(here, reject, { identifier: "BP-2026-00000012" }));
    await continueAction(here, reject, (await store.get(here.owner, started.id))!, "Wrong account");
    await continueAction(here, reject, (await store.open(here.owner, first))!, "cancel");
    expect(action(await startAction(here, reject, { identifier: "BP-2026-00000012" })).prompt).toBe(
      "Why is it rejected?",
    );
  });
});

describe("routing (F9)", () => {
  const context = actor();
  const ask = (question: string, actions?: AssistantSources["actions"]) =>
    answerAssistantQuestion({ ...(actions ? { actions } : {}) } as unknown as AssistantSources, context, {
      company_id: company,
      question,
    });

  it("sends a continue request to the record, before any other reading", async () => {
    const resume = vi.fn(async () => ({ status: "help" as const, message: "ok", links: [] }));
    const start = vi.fn();
    await ask("Continue BP-2026-00000012", { start, resume });
    expect(resume).toHaveBeenCalledWith("bank-payment", "BP-2026-00000012");
    expect(start).not.toHaveBeenCalled();
    await ask("post BR-2026-00000150 now", { start, resume });
    expect(start).toHaveBeenCalledWith("post BR-2026-00000150 now", "bank-receipt.post", {
      identifier: "BR-2026-00000150",
    });
  });

  it("says so without stored conversations, and for records it can't continue", async () => {
    expect(await ask("Continue BP-2026-00000012")).toEqual({
      status: "help",
      message: "I can carry on with BP-2026-00000012 from a saved conversation, for a user who is not impersonating.",
      links: [],
    });
    expect(await ask("Continue STK-0012")).toMatchObject({
      status: "help",
      message: /^I can't continue STK-0012/,
    });
  });
});
