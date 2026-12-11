import { describe, expect, it, vi } from "vitest";
import type { AssistantAnswer } from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import { actionDefinition, type ActionSources } from "../../server/api/src/modules/assistant/actions/definitions.js";
import {
  confirmAction,
  startAction,
  type ActionRuntime,
} from "../../server/api/src/modules/assistant/actions/engine.js";
import { matchPurchaseStepRequest } from "../../server/api/src/modules/assistant/actions/purchase-steps.js";
import { matchStepRequest } from "../../server/api/src/modules/assistant/actions/requests.js";
import { MemoryActions } from "./assistant-action-memory.js";

/**
 * Phase P (P1): submit, approve, reject and cancel on every purchase document, with Purchases'
 * own rules said before anything is asked: only the assigned approver decides, a maker needs
 * self-approval access, an approved document is final, and a request or payment names its
 * approver (saved on the draft first, as the screen does).
 */
const company = "11111111-1111-4111-8111-111111111111";
const conversationId = "6a1e2f3a-4b5c-4d6e-8f7a-9b0c1d2e3f77";
const me = "22222222-2222-4222-8222-222222222222";
const maker = "33333333-3333-4333-8333-333333333333";
const checker = "44444444-4444-4444-8444-444444444444";
const supplier = "55555555-5555-4555-8555-555555555555";
const all = [
  "procurement.document.read",
  "procurement.document.submit",
  "procurement.document.approve",
  "procurement.document.action",
];
const actor = (permissions = all) =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId: me, displayName: "User A", permissions },
  }) as unknown as BankingActorContext;

let sequence = 0;
const id = () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`;
function document(fields: Record<string, unknown>) {
  return {
    id: id(),
    company_id: company,
    supplier_id: supplier,
    supplier_name: "Northgate Packaging",
    approver_id: null,
    approver_name: null,
    request_approver_id: null,
    request_approver_name: null,
    invited_supplier_ids: [],
    source_id: null,
    source_code: null,
    document_date: "2026-12-01",
    due_date: null,
    currency: "PKR",
    reference: "",
    notes: "",
    lines: [],
    allocations: [],
    payment_details: null,
    total_amount: "15000.00",
    version: 2,
    created_by: maker,
    updated_by: maker,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    events: [] as { action: string; actor_id: string; reason: string; occurred_at: string }[],
    ...fields,
  };
}

function fakePurchases(options: { selfApprove?: boolean } = {}) {
  const records = [
    document({
      code: "PRQ-301",
      kind: "request",
      state: "draft",
      created_by: me,
      supplier_id: null,
      supplier_name: null,
    }),
    document({
      code: "PO-011",
      kind: "order",
      state: "submitted",
      source_code: "PRQ-005",
      request_approver_id: me,
      request_approver_name: "User A",
    }),
    document({
      code: "PO-012",
      kind: "order",
      state: "submitted",
      request_approver_id: checker,
      request_approver_name: "Sana Checker",
    }),
    document({
      code: "PO-013",
      kind: "order",
      state: "submitted",
      created_by: me,
      request_approver_id: me,
      request_approver_name: "User A",
    }),
    document({ code: "PO-200", kind: "order", state: "approved", request_approver_id: checker }),
    document({ code: "PO-251", kind: "order", state: "draft", created_by: me, request_approver_id: checker }),
    document({ code: "PAY-132", kind: "payment", state: "draft", created_by: me }),
    document({ code: "GRN-005", kind: "receipt", state: "submitted", request_approver_id: me, source_code: "PO-200" }),
  ];
  const purchases = {
    list: vi.fn(async (_context: unknown, query: { kind: string }, exact?: string) => ({
      items: records.filter((record) => record.kind === query.kind && record.code.toLowerCase() === exact),
      next_cursor: null,
    })),
    get: vi.fn(async (_context: unknown, _company: string, wanted: string) =>
      structuredClone(records.find((record) => record.id === wanted)!),
    ),
    options: vi.fn(async () => ({ can_self_approve: options.selfApprove ?? false })),
    approvers: vi.fn(async () => ({
      items: [
        { id: me, name: "User A" },
        { id: checker, name: "Sana Checker" },
      ],
    })),
    save: vi.fn(
      async (_context: unknown, wanted: string, input: { approver_id?: string; expected_version: number }) => {
        const record = records.find((entry) => entry.id === wanted)!;
        if (record.version !== input.expected_version) throw Object.assign(new Error("changed"), { status: 409 });
        Object.assign(record, { approver_id: input.approver_id, version: record.version + 1 });
        return { record };
      },
    ),
    action: vi.fn(
      async (
        _context: unknown,
        wanted: string,
        input: { action: string; expected_version: number; reason: string },
      ) => {
        const record = records.find((entry) => entry.id === wanted)!;
        if (record.version !== input.expected_version) throw Object.assign(new Error("changed"), { status: 409 });
        const state = { submit: "submitted", approve: "approved", reject: "rejected", cancel: "cancelled" }[
          input.action
        ]!;
        Object.assign(record, { state, version: record.version + 1 });
        record.events.push({ action: input.action, actor_id: me, reason: input.reason, occurred_at: "now" });
        return { record };
      },
    ),
    products: vi.fn(),
    suppliers: vi.fn(),
    flow: vi.fn(),
  };
  return { purchases, records };
}
type Fake = ReturnType<typeof fakePurchases>;

function runtimeFor(fake: Fake, context = actor()) {
  const runtime: ActionRuntime = {
    action: {
      sources: { purchases: fake.purchases } as unknown as ActionSources,
      context,
      company,
      today: async () => "2026-12-08",
    },
    owner: { tenantId: "tenant-a", companyId: company, userId: me },
    conversationId,
    store: new MemoryActions(),
  };
  return runtime;
}
const action = (answer: AssistantAnswer) => {
  if (answer.status !== "action") throw new Error(`Expected an action, got ${JSON.stringify(answer)}`);
  return answer.action;
};
const help = (answer: AssistantAnswer) => (answer.status === "help" ? answer.message : JSON.stringify(answer));

describe("purchase step requests (P1)", () => {
  const step = (text: string) => {
    const matched = matchStepRequest(text);
    return matched && "definition" in matched
      ? [matched.definition.id, matched.request.identifier, matched.request.fields?.reason]
      : matched;
  };

  it("reads every purchase kind's code and verb", () => {
    expect(step("approve PO-011")).toEqual(["purchase-order.approve", "PO-011", undefined]);
    expect(step("submit purchase request PRQ-301 for approval")).toEqual([
      "purchase-request.submit",
      "PRQ-301",
      undefined,
    ]);
    expect(step("reject GRN-005 because the cartons were damaged")).toEqual([
      "goods-receipt.reject",
      "GRN-005",
      "the cartons were damaged",
    ]);
    expect(step("cancel bill BILL-004 because it was entered twice")?.[0]).toBe("supplier-bill.cancel");
    expect(step("approve RFQ-010")?.[0]).toBe("purchase-quotation.approve");
    expect(step("activate MVP-001")?.[0]).toBe("multi-supplier-payment.submit");
  });

  it("treats PAY- as a supplier payment unless a pay component is named (P-D1)", () => {
    expect(step("approve PAY-132")?.[0]).toBe("supplier-payment.approve");
    expect(step("submit supplier payment PAY-132")?.[0]).toBe("supplier-payment.submit");
    expect(matchPurchaseStepRequest("deactivate pay component PAY-003")).toBeUndefined();
    expect(matchPurchaseStepRequest("approve pay component PAY-003")).toBeUndefined();
    // Deactivating stays with Payroll: it isn't a purchase step.
    expect(matchPurchaseStepRequest("deactivate PAY-003")).toBeUndefined();
  });
});

describe("approving, rejecting and submitting purchase documents (P1)", () => {
  it("approves an order as its request's approver, naming what comes next", async () => {
    const fake = fakePurchases();
    const runtime = runtimeFor(fake);
    const definition = actionDefinition("purchase-order.approve")!;
    const asked = action(await startAction(runtime, definition, { identifier: "PO-011" }));
    expect(asked.prompt).toMatch(/Any note with it\?/);
    const noted = action(await startAction(runtime, definition, { identifier: "PO-011", fields: { reason: "OK" } }));
    expect(noted.state).toBe("awaiting_confirmation");
    expect(noted.summary).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: "Purchase order", value: "PO-011" }),
        expect.objectContaining({ field: "From", value: "PRQ-005" }),
        expect.objectContaining({ field: "Approver", value: "User A" }),
      ]),
    );
    const done = await confirmAction(runtime, definition, noted.id, noted.version);
    expect(done).toMatchObject({ state: "completed" });
    expect(fake.purchases.action).toHaveBeenCalledWith(
      expect.anything(),
      fake.records[1]!.id,
      expect.objectContaining({ action: "approve", expected_version: 2, reason: "OK" }),
      expect.stringMatching(/^assistant-action-/),
      expect.any(String),
    );
    expect(JSON.stringify(done)).toMatch(/receive the goods for PO-011/);
  });

  it("names the assigned approver when someone else must decide", async () => {
    const fake = fakePurchases();
    const answer = await startAction(runtimeFor(fake), actionDefinition("purchase-order.approve")!, {
      identifier: "PO-012",
    });
    expect(help(answer)).toMatch(/PO-012 is waiting for Sana Checker: only the assigned approver can approve it/);
    expect(fake.purchases.action).not.toHaveBeenCalled();
  });

  it("refuses to let a maker approve their own document without self-approval access", async () => {
    const fake = fakePurchases();
    const refused = await startAction(runtimeFor(fake), actionDefinition("purchase-order.approve")!, {
      identifier: "PO-013",
    });
    expect(help(refused)).toMatch(/^You made PO-013, so an independent approver must approve it/);
    const allowed = fakePurchases({ selfApprove: true });
    const review = await startAction(
      runtimeFor(allowed, actor([...all, "procurement.document.self_approve"])),
      actionDefinition("purchase-order.approve")!,
      { identifier: "PO-013", fields: { reason: "" } },
    );
    expect(review.status).toBe("action");
  });

  it("asks the reason for a rejection and sends it", async () => {
    const fake = fakePurchases();
    const runtime = runtimeFor(fake);
    const definition = actionDefinition("goods-receipt.reject")!;
    const asked = action(await startAction(runtime, definition, { identifier: "GRN-005" }));
    expect(asked.prompt).toMatch(/Why is it rejected\?/);
    const review = action(
      await startAction(runtime, definition, { identifier: "GRN-005", fields: { reason: "Short delivery" } }),
    );
    await confirmAction(runtime, definition, review.id, review.version);
    expect(fake.records[7]!.state).toBe("rejected");
    expect(fake.purchases.action.mock.calls[0]![2]).toMatchObject({ action: "reject", reason: "Short delivery" });
  });

  it("asks a request's approver, saves it on the draft, then submits with the new version", async () => {
    const fake = fakePurchases();
    const runtime = runtimeFor(fake);
    const definition = actionDefinition("purchase-request.submit")!;
    const asked = action(await startAction(runtime, definition, { identifier: "PRQ-301" }));
    expect(asked.prompt).toMatch(/Who should approve it\?/);
    // Without self-approval access the user isn't offered as their own approver.
    expect(JSON.stringify(asked)).not.toMatch(/User A \(you\)/);
    const review = action(
      await startAction(runtime, definition, { identifier: "PRQ-301", fields: { approver_id: "Sana Checker" } }),
    );
    expect(await confirmAction(runtime, definition, review.id, review.version)).toMatchObject({ state: "completed" });
    expect(fake.purchases.save).toHaveBeenCalledWith(
      expect.anything(),
      fake.records[0]!.id,
      expect.objectContaining({ approver_id: checker, expected_version: 2, kind: "request", company_id: company }),
      expect.stringMatching(/-approver$/),
      expect.any(String),
    );
    expect(fake.purchases.action.mock.calls[0]![2]).toMatchObject({ action: "submit", expected_version: 3 });
    expect(fake.records[0]!.state).toBe("submitted");
  });

  it("submits an order to its request's approver without asking one", async () => {
    const fake = fakePurchases();
    const runtime = runtimeFor(fake);
    const definition = actionDefinition("purchase-order.submit")!;
    const review = action(await startAction(runtime, definition, { identifier: "PO-251" }));
    expect(review.state).toBe("awaiting_confirmation");
    expect(review.prompt).toMatch(/It goes to the approver of the purchase request it comes from/);
    await confirmAction(runtime, definition, review.id, review.version);
    expect(fake.purchases.save).not.toHaveBeenCalled();
    expect(fake.records[5]!.state).toBe("submitted");
  });

  it("refuses to cancel an approved document, and needs the action permission to cancel", async () => {
    const fake = fakePurchases();
    expect(
      help(await startAction(runtimeFor(fake), actionDefinition("purchase-order.cancel")!, { identifier: "PO-200" })),
    ).toMatch(/PO-200 is approved, and an approved purchase order is final in Purchases, so I can.t cancel it/);
    const denied = await startAction(
      runtimeFor(fake, actor(["procurement.document.read", "procurement.document.submit"])),
      actionDefinition("purchase-order.cancel")!,
      { identifier: "PO-251" },
    );
    expect(help(denied)).toMatch(/procurement\.document\.action/);
    expect(fake.purchases.action).not.toHaveBeenCalled();
  });

  it("says when a code isn't found", async () => {
    const answer = await startAction(runtimeFor(fakePurchases()), actionDefinition("purchase-order.approve")!, {
      identifier: "PO-999",
    });
    expect(help(answer)).toMatch(/I couldn't find a purchase order "PO-999"/);
  });
});
