import { describe, expect, it, vi } from "vitest";
import type { AssistantAnswer } from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import { actionDefinition, type ActionSources } from "../../server/api/src/modules/assistant/actions/definitions.js";
import {
  confirmAction,
  continueAction,
  startAction,
  stepOffers,
  type ActionRuntime,
} from "../../server/api/src/modules/assistant/actions/engine.js";
import {
  definitionForActionType,
  matchActionRequest,
  matchStepRequest,
} from "../../server/api/src/modules/assistant/actions/requests.js";
import { answerAssistantQuestion, type AssistantSources } from "../../server/api/src/modules/assistant/service.js";
import { MemoryActions } from "./assistant-action-memory.js";

/** Phase F1/F2: lifecycle steps on existing records, the phrasing that starts them, and next-step offers. */
const company = "company-a";
const owner = { tenantId: "tenant-a", companyId: company, userId: "maker" };
const conversationId = "4c8e1f0a-5b2d-4e7a-9c3f-1a2b3c4d5e6f";
const paymentPermissions = [
  "banking.payment.read",
  "banking.payment.create",
  "banking.payment.submit",
  "banking.payment.approve",
  "banking.payment.post",
  "banking.payment.reverse",
];
const actor = (userId = "maker", permissions = paymentPermissions): BankingActorContext =>
  ({ tenantId: "tenant-a", actor: { tenantId: "tenant-a", userId, permissions } }) as unknown as BankingActorContext;

type Payment = {
  id: string;
  reference: string;
  state: string;
  version: number;
  currency: string;
  total_amount: string;
  bank_account_name: string;
  posting_date: string;
  line_count: number;
  created_by: string;
  submitted_by: string | null;
  approver_user_id: string | null;
  approver_name: string | null;
  assigned_decision_allowed: boolean;
  delegated_self_approval_allowed: boolean;
  journal_entry_number: string | null;
  reversal_journal_entry_number: string | null;
};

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
    return { id: payment.id, version: payment.version };
  };
  const payments = {
    list: vi.fn(async (_context: unknown, query: { search?: string }) => ({
      items: query.search?.toUpperCase() === payment.reference ? [payment] : [],
      next_cursor: null,
    })),
    get: vi.fn(async () => payment),
    workflowOptions: vi.fn(async () => ({
      items: [
        { id: "checker", code: "", name: "Chris Checker", eligible: true, self_approval: false },
        { id: "maker", code: "", name: "Maya Maker", eligible: false, self_approval: false },
      ],
      selected: null,
      next_cursor: null,
    })),
    update: vi.fn(
      async (_context: unknown, _id: string, input: { approver_user_id: string; expected_version: number }) => {
        if (input.expected_version !== payment.version)
          throw Object.assign(new Error("Version conflict."), { status: 409 });
        return move(payment.state, {
          approver_user_id: input.approver_user_id,
          approver_name: names[input.approver_user_id]!,
        });
      },
    ),
    submit: vi.fn(async (_context: unknown, _id: string, input: { expected_version: number }) => {
      if (input.expected_version !== payment.version)
        throw Object.assign(new Error("Version conflict."), { status: 409 });
      return move("submitted", { submitted_by: "maker" });
    }),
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
  return { payments, sources: { payments } as unknown as ActionSources, current: () => payment };
}

function runtimeFor(sources: ActionSources, context = actor()) {
  const store = new MemoryActions();
  const runtime: ActionRuntime = {
    action: { sources, context, company },
    owner: { ...owner, userId: context.actor.userId },
    conversationId,
    store,
  };
  return { runtime, store };
}

const action = (answer: AssistantAnswer) => {
  if (answer.status !== "action") throw new Error(`Expected an action, got ${answer.status}`);
  return answer.action;
};

describe("step phrasing (F2)", () => {
  it.each([
    ["Approve BP-2026-00000012", "bank-payment.approve", "BP-2026-00000012"],
    ["please approve bank payment bp-2026-00000012", "bank-payment.approve", "BP-2026-00000012"],
    ["Submit bank payment BP-2026-00000012 for approval", "bank-payment.submit", "BP-2026-00000012"],
    ["Activate BR-2026-00000150", "bank-receipt.submit", "BR-2026-00000150"],
    ["post BR-2026-00000150 to the ledger", "bank-receipt.post", "BR-2026-00000150"],
    ["Reject receipt BR-2026-00000150", "bank-receipt.reject", "BR-2026-00000150"],
    ["Reverse BP-2025-00000001", "bank-payment.reverse", "BP-2025-00000001"],
  ])("%s starts %s", (question, id, reference) => {
    const matched = matchStepRequest(question);
    expect(matched && "definition" in matched ? matched.definition.id : matched).toBe(id);
    expect(matched && "request" in matched ? matched.request.identifier : undefined).toBe(reference);
  });

  it("takes a stated reason for steps that ask for one", () => {
    const matched = matchStepRequest("Reverse BP-2025-00000001 because it was entered twice");
    expect(matched && "request" in matched ? matched.request.fields : undefined).toEqual({
      reason: "it was entered twice",
    });
  });

  it("says plainly when a step on a record can't be done from the chat", () => {
    // Sales documents have their own steps since Phase S, purchase documents since Phase P, stock movements
    // since Phase I (I4), manufacturing orders since Phase M (M2); quality reports are not live.
    expect(matchStepRequest("Approve STK-012")).toMatchObject({ definition: { id: "stock-movement.approve" } });
    expect(matchStepRequest("Approve MO-012")).toMatchObject({ definition: { id: "manufacturing-order.approve" } });
    const matched = matchStepRequest("Approve NCR-012");
    expect(matched && "message" in matched ? matched.message : "").toMatch(/^I can't approve NCR-012/);
  });

  it("asks for one reference at a time instead of acting on many", () => {
    const matched = matchStepRequest("Approve all my pending receipts");
    expect(matched && "message" in matched ? matched.message : "").toMatch(/one at a time/);
  });

  it("leaves create requests and questions alone", () => {
    expect(matchStepRequest("Create a bank payment")).toBeUndefined();
    expect(matchStepRequest("Show BP-2026-00000012")).toBeUndefined();
    expect(matchActionRequest("Create a bank payment")?.definition.id).toBe("bank-payment.create");
  });

  it("never turns a lifecycle request read by Gemini into a new record (D24)", () => {
    expect(definitionForActionType("submit bank payment")).toBeUndefined();
    expect(definitionForActionType("approve bank receipts")).toBeUndefined();
    expect(definitionForActionType("submit expense claim")).toBeUndefined();
    expect(definitionForActionType("transfer between bank accounts")).toBeUndefined();
    expect(definitionForActionType("create bank payment")?.id).toBe("bank-payment.create");
    expect(definitionForActionType("record a bank receipt")?.id).toBe("bank-receipt.create");
  });
});

describe("lifecycle steps (F1)", () => {
  it("activates a draft: asks the approver (a number picks it), shows the record, then sets it and submits", async () => {
    const { payments, sources, current } = paymentSource();
    const { runtime, store } = runtimeFor(sources);
    const started = action(
      await startAction(runtime, actionDefinition("bank-payment.submit")!, { identifier: "BP-2026-00000012" }),
    );
    expect(started.prompt).toBe("Who should approve it?");
    expect(started.choices?.map((choice) => choice.label)).toEqual(["Chris Checker"]);
    const pending = (await store.open(owner, conversationId))!;
    const summary = action(await continueAction(runtime, actionDefinition("bank-payment.submit")!, pending, "1"));
    expect(summary.state).toBe("awaiting_confirmation");
    expect(summary.summary).toEqual(
      expect.arrayContaining([
        { field: "Reference", value: "BP-2026-00000012", section: "Record" },
        { field: "Amount", value: "PKR 5,000", section: "Record" },
        { field: "Status", value: "Draft", section: "Record" },
        { field: "Approver", value: "Chris Checker", section: "Submit for approval" },
      ]),
    );
    expect(summary.prompt).toMatch(/Confirm to submit for approval/);
    const done = await confirmAction(runtime, actionDefinition("bank-payment.submit")!, summary.id, summary.version);
    expect(done.state).toBe("completed");
    expect(payments.update).toHaveBeenCalledWith(
      expect.anything(),
      "payment-1",
      { expected_version: 4, approver_user_id: "checker" },
      expect.stringMatching(/:approver$/),
      expect.any(String),
    );
    expect(payments.submit).toHaveBeenCalledWith(
      expect.anything(),
      "payment-1",
      { expected_version: 5 },
      expect.stringMatching(/:submit$/),
      expect.any(String),
    );
    expect(current().state).toBe("submitted");
    expect(done.message).toMatch(/^Submitted bank payment BP-2026-00000012 .*waiting for approval by Chris Checker\./);
    // The maker may not approve their own payment, so approval is not offered to them.
    expect(done.offers ?? []).toEqual([]);
  });

  it("offers approve and reject to the assigned checker, then post once approved", async () => {
    const { sources } = paymentSource({ state: "submitted", submitted_by: "maker", approver_user_id: "checker" });
    const checker = actor("checker");
    const { runtime } = runtimeFor(sources, checker);
    const offers = stepOffers(
      "bank-payment",
      "BP-2026-00000012",
      { state: "submitted", may_decide: "true" },
      runtime.action,
    );
    expect(offers).toEqual([
      { label: "Approve", value: "approve bank payment BP-2026-00000012" },
      { label: "Reject", value: "reject bank payment BP-2026-00000012" },
    ]);
    const started = action(
      await startAction(runtime, actionDefinition("bank-payment.approve")!, { identifier: "BP-2026-00000012" }),
    );
    expect(started.state).toBe("awaiting_confirmation");
    const approved = await confirmAction(
      runtime,
      actionDefinition("bank-payment.approve")!,
      started.id,
      started.version,
    );
    expect(approved.state).toBe("completed");
    expect(approved.message).toMatch(/^Approved bank payment BP-2026-00000012/);
    expect(approved.offers).toEqual([{ label: "Post to the ledger", value: "post bank payment BP-2026-00000012" }]);
  });

  it("reports the module's maker-checker refusal and names the assigned approver", async () => {
    const { sources, current } = paymentSource({
      state: "submitted",
      submitted_by: "maker",
      approver_user_id: "checker",
      approver_name: "Chris Checker",
    });
    const { runtime } = runtimeFor(sources);
    const started = action(
      await startAction(runtime, actionDefinition("bank-payment.approve")!, { identifier: "BP-2026-00000012" }),
    );
    const refused = await confirmAction(
      runtime,
      actionDefinition("bank-payment.approve")!,
      started.id,
      started.version,
    );
    expect(refused.state).toBe("failed");
    expect(refused.message).toBe(
      "Nexora did not approve BP-2026-00000012: An independent authorized checker must decide this Bank Payment. The assigned approver is Chris Checker.",
    );
    expect(current().state).toBe("submitted");
  });

  it("refuses a step from the wrong state and says what can be done instead", async () => {
    const { sources } = paymentSource();
    const { runtime } = runtimeFor(sources);
    const answer = await startAction(runtime, actionDefinition("bank-payment.post")!, {
      identifier: "BP-2026-00000012",
    });
    expect(answer).toEqual({
      status: "help",
      message:
        "BP-2026-00000012 is a draft bank payment, so I can't post it. From here it can be: submit for approval.",
      links: [],
    });
  });

  it("asks for a rejection reason and passes it on", async () => {
    const { payments, sources } = paymentSource({ state: "submitted", submitted_by: "maker" });
    const { runtime, store } = runtimeFor(sources, actor("checker"));
    const definition = actionDefinition("bank-payment.reject")!;
    const asked = action(await startAction(runtime, definition, { identifier: "BP-2026-00000012" }));
    expect(asked.prompt).toBe("Why is it rejected?");
    const summary = action(
      await continueAction(runtime, definition, (await store.open(owner, conversationId))!, "Wrong supplier"),
    );
    await confirmAction(runtime, definition, summary.id, summary.version);
    expect(payments.decide).toHaveBeenCalledWith(
      expect.anything(),
      "payment-1",
      { action: "reject", expected_version: 4, reason: "Wrong supplier" },
      expect.any(String),
      expect.any(String),
    );
  });

  it("refuses without permission and while impersonating, before reading the record", async () => {
    const { payments, sources } = paymentSource();
    const reader = runtimeFor(sources, actor("maker", ["banking.payment.read"]));
    expect(
      await startAction(reader.runtime, actionDefinition("bank-payment.submit")!, { identifier: "BP-2026-00000012" }),
    ).toMatchObject({ status: "help", message: expect.stringMatching(/permission to submit bank payments/) });
    const impersonating = runtimeFor(sources, { ...actor(), realActorId: "admin" } as BankingActorContext);
    expect(
      await startAction(impersonating.runtime, actionDefinition("bank-payment.submit")!, {
        identifier: "BP-2026-00000012",
      }),
    ).toMatchObject({ status: "help", message: expect.stringMatching(/impersonating/) });
    expect(payments.list).not.toHaveBeenCalled();
  });

  it("asks which record when none is named, and says so when the reference matches nothing", async () => {
    const { sources } = paymentSource();
    const { runtime } = runtimeFor(sources);
    expect(await startAction(runtime, actionDefinition("bank-payment.approve")!, {})).toMatchObject({
      message: expect.stringMatching(/^Tell me which bank payment to approve, by its reference/),
    });
    expect(
      await startAction(runtime, actionDefinition("bank-payment.approve")!, { identifier: "BP-2026-99999999" }),
    ).toMatchObject({ message: expect.stringMatching(/couldn't find exactly one bank payment with the reference/) });
  });

  it("offers activation after a payment is created, and nothing while impersonating", () => {
    const { sources } = paymentSource();
    const { runtime } = runtimeFor(sources);
    expect(stepOffers("bank-payment", "BP-2026-00000012", { state: "draft" }, runtime.action)).toEqual([
      { label: "Submit for approval", value: "submit bank payment BP-2026-00000012" },
    ]);
    const impersonating = runtimeFor(sources, { ...actor(), impersonationRequestId: "imp-1" } as BankingActorContext);
    expect(stepOffers("bank-payment", "BP-2026-00000012", { state: "draft" }, impersonating.runtime.action)).toEqual(
      [],
    );
  });
});

describe("unsupported operations say so first (F10 / D2)", () => {
  it("prefixes the how-to with an honest refusal", async () => {
    const sources = {
      ai: {
        understand: vi.fn(async () => ({
          language: "en",
          scope: "action",
          intent: "action",
          action_type: "transfer between bank accounts",
        })),
        help: vi.fn(async () => ({
          status: "help" as const,
          message: "To move money between your own accounts, go to Banking › Transfers.",
          links: [],
        })),
      },
    } as unknown as AssistantSources;
    const answer = await answerAssistantQuestion(sources, actor(), {
      company_id: company,
      question: "Move 1,000 from the operating account to the reserve account",
    });
    expect(answer).toEqual({
      status: "help",
      message: "I can't do that from the chat yet. To move money between your own accounts, go to Banking › Transfers.",
      links: [],
    });
  });
});
