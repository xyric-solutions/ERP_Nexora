import { describe, expect, it, vi } from "vitest";
import type { AssistantAnswer } from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import { actionDefinition, type ActionSources } from "../../server/api/src/modules/assistant/actions/definitions.js";
import {
  confirmAction,
  startAction,
  type ActionRuntime,
} from "../../server/api/src/modules/assistant/actions/engine.js";
import { matchStepRequest } from "../../server/api/src/modules/assistant/actions/requests.js";
import { MemoryActions } from "./assistant-action-memory.js";

/**
 * Phase P (P3): posting approved purchase documents through the modules that own posting. A goods
 * receipt becomes Stock's stock receipt for a warehouse; a bill or payment is prepared in Finance.
 * Stock's and Finance's maker-checker rules are said before anything is asked.
 */
const company = "11111111-1111-4111-8111-111111111111";
const conversationId = "6a1e2f3a-4b5c-4d6e-8f7a-9b0c1d2e3f99";
const me = "22222222-2222-4222-8222-222222222222";
const other = "33333333-3333-4333-8333-333333333333";
const warehouse = "77777777-7777-4777-8777-777777777777";
const withholding = "88888888-8888-4888-8888-888888888888";
const all = [
  "procurement.document.read",
  "inventory.stock.manage",
  "inventory.stock.approve",
  "inventory.stock.post",
  "finance.subledger.manage",
  "finance.subledger.approve",
  "finance.subledger.post",
];
const actor = (permissions = all) =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId: me, displayName: "User A", permissions },
  }) as unknown as BankingActorContext;

function document(fields: Record<string, unknown>) {
  return {
    company_id: company,
    supplier_id: "sup-1",
    supplier_name: "Northgate Packaging",
    approver_id: other,
    approver_name: "Sana Checker",
    request_approver_id: other,
    request_approver_name: "Sana Checker",
    invited_supplier_ids: [],
    source_id: "po-1",
    source_code: "PO-001",
    document_date: "2026-12-05",
    due_date: null,
    currency: "PKR",
    reference: "",
    notes: "",
    lines: [],
    allocations: [],
    payment_details: null,
    total_amount: "1000.00",
    reserved_amount: "0.00",
    state: "approved",
    version: 4,
    created_by: other,
    updated_by: other,
    created_at: "2026-12-05T00:00:00Z",
    updated_at: "2026-12-05T00:00:00Z",
    events: [],
    finance_operation_id: null,
    finance_state: null,
    ...fields,
  };
}
const operation = (fields: Record<string, unknown>) => ({
  code: "STK-010",
  state: "draft",
  version: 2,
  maker_id: me,
  approver_id: null,
  ...fields,
});

function fakes() {
  const records = [
    document({ id: "grn-1", code: "GRN-001", kind: "receipt" }),
    document({ id: "grn-2", code: "GRN-002", kind: "receipt" }),
    document({ id: "grn-3", code: "GRN-003", kind: "receipt" }),
    document({ id: "bill-1", code: "BILL-001", kind: "bill" }),
    document({
      id: "bill-2",
      code: "BILL-002",
      kind: "bill",
      finance_operation_id: "op-2",
      finance_state: "posted",
    }),
    document({
      id: "pay-1",
      code: "PAY-001",
      kind: "payment",
      source_id: null,
      source_code: null,
      payment_details: {
        bank_account_id: "bank-1",
        entries: [
          {
            supplier_id: "sup-1",
            amount: "1000.00",
            mode: "bank_transfer",
            reference: "",
            wht_rate: "4.5",
            additional_wht: "0.00",
          },
        ],
      },
    }),
    document({ id: "po-1", code: "PO-001", kind: "order" }),
  ];
  const stockOperations: Record<string, ReturnType<typeof operation> & { id: string }> = {
    // GRN-002's stock receipt was prepared by me and submitted; GRN-003's was approved, also mine.
    "grn-2": { id: "stk-2", ...operation({ code: "STK-002", state: "submitted" }) },
    "grn-3": { id: "stk-3", ...operation({ code: "STK-003", state: "approved" }) },
  };
  const purchases = {
    list: vi.fn(async (_context: unknown, query: { kind?: string }, exact?: string) => ({
      items: records.filter((record) => record.kind === query.kind && record.code.toLowerCase() === exact),
      next_cursor: null,
    })),
    get: vi.fn(async (_context: unknown, _company: string, id: string) =>
      structuredClone(records.find((record) => record.id === id)!),
    ),
    options: vi.fn(async () => ({ currencies: [], can_self_approve: false, execution_mode: "finance_linked" })),
    approvers: vi.fn(),
    action: vi.fn(),
    save: vi.fn(),
    products: vi.fn(),
    suppliers: vi.fn(),
    flow: vi.fn(),
  };
  const stock = {
    assistantOperationForSource: vi.fn(
      async (_context: unknown, _company: string, _kind: string, source: string) => stockOperations[source] ?? null,
    ),
    lookups: vi.fn(async () => ({
      items: [{ id: warehouse, code: "WH-001", name: "Main Store", unit: null, type: null }],
      total: 1,
    })),
    create: vi.fn(async () => ({ id: "stk-new" })),
    action: vi.fn(async () => ({})),
    get: vi.fn(),
  };
  const subledger = {
    workspace: vi.fn(async () => ({
      operations: [{ id: "op-2", code: "APB-002", state: "posted", version: 3, maker_id: other, approver_id: me }],
    })),
    action: vi.fn(),
    preparePurchase: vi.fn(async () => ({})),
  };
  const tax = {
    list: vi.fn(async () => ({
      items: [
        {
          id: withholding,
          code: "WHT-45",
          name: "Supplier WHT",
          rate: "4.5",
          treatment: "withholding",
          trigger: "settlement",
        },
        {
          id: "tax-in",
          code: "GST-18",
          name: "Input GST",
          rate: "18",
          treatment: "recoverable",
          trigger: "recognition",
        },
      ],
      total: 2,
    })),
    save: vi.fn(),
    get: vi.fn(),
    options: vi.fn(),
  };
  return { purchases, stock, subledger, tax };
}
type Fakes = ReturnType<typeof fakes>;

function runtimeFor(fake: Fakes, context = actor()): ActionRuntime {
  return {
    action: {
      sources: fake as unknown as ActionSources,
      context,
      company,
      today: async () => "2026-12-08",
    },
    owner: { tenantId: "tenant-a", companyId: company, userId: me },
    conversationId,
    store: new MemoryActions(),
  };
}
const action = (answer: AssistantAnswer) => {
  if (answer.status !== "action") throw new Error(`Expected an action, got ${JSON.stringify(answer)}`);
  return answer.action;
};
const help = (answer: AssistantAnswer) => (answer.status === "help" ? answer.message : JSON.stringify(answer));

describe("purchase posting requests (P3)", () => {
  const step = (text: string) => {
    const matched = matchStepRequest(text);
    return matched && "definition" in matched ? [matched.definition.id, matched.request.identifier] : matched;
  };
  it("reads stock receipts, accounting and posting, and says what isn't posted itself", () => {
    expect(step("prepare the stock receipt for GRN-005")).toEqual(["goods-receipt.prepare", "GRN-005"]);
    expect(step("approve the stock receipt for GRN-005")).toEqual(["goods-receipt.approve-posting", "GRN-005"]);
    expect(step("prepare accounting for BILL-004")).toEqual(["supplier-bill.prepare", "BILL-004"]);
    expect(step("approve accounting for PAY-132")).toEqual(["supplier-payment.approve-posting", "PAY-132"]);
    expect(step("post BILL-004")).toEqual(["supplier-bill.post", "BILL-004"]);
    expect(step("post MVP-001")).toEqual(["multi-supplier-payment.post", "MVP-001"]);
    expect(step("post PO-001")).toMatchObject({
      message: expect.stringMatching(/^A purchase order isn't posted itself/),
    });
    expect(step("prepare accounting for GRN-001")).toMatchObject({
      message: expect.stringContaining("prepare the stock receipt for GRN-001"),
    });
    expect(step("cancel accounting for BILL-004")).toMatchObject({
      message: expect.stringMatching(/^Finance has no cancel/),
    });
    // Approving the document itself stays a Purchases step.
    expect(step("approve BILL-004")).toEqual(["supplier-bill.approve", "BILL-004"]);
  });
});

describe("receiving a goods receipt into stock (P3)", () => {
  it("prepares Stock's stock receipt for a warehouse, from the receipt's date onward", async () => {
    const fake = fakes();
    const runtime = runtimeFor(fake);
    const definition = actionDefinition("goods-receipt.prepare")!;
    const asked = action(await startAction(runtime, definition, { identifier: "GRN-001" }));
    expect(asked.prompt).toMatch(/Which warehouse are the goods received into\?/);
    const early = action(
      await startAction(runtime, definition, {
        identifier: "GRN-001",
        fields: { warehouse_id: "WH-001", date: "2026-12-01", reason: "Dock 2" },
      }),
    );
    expect(JSON.stringify(early)).toMatch(/can't be received before the goods receipt's date, 5 Dec 2026/);
    const review = action(
      await startAction(runtime, definition, {
        identifier: "GRN-001",
        fields: { warehouse_id: "WH-001", date: "2026-12-07", reason: "Dock 2" },
      }),
    );
    expect(review.state).toBe("awaiting_confirmation");
    expect(review.summary).toContainEqual(expect.objectContaining({ field: "Stock receipt", value: "Not prepared" }));
    await confirmAction(runtime, definition, review.id, review.version);
    expect(fake.stock.create).toHaveBeenCalledWith(
      expect.anything(),
      {
        company_id: company,
        kind: "receipt",
        source_id: "grn-1",
        warehouse_id: warehouse,
        date: "2026-12-07",
        reference: "GRN-001",
        reason: "Dock 2",
        dimensions: {},
      },
      expect.stringMatching(/^assistant-action-/),
      expect.any(String),
    );
  });

  it("keeps Stock's maker-checker: nobody approves or posts the stock receipt they prepared", async () => {
    const fake = fakes();
    const runtime = runtimeFor(fake);
    expect(
      help(await startAction(runtime, actionDefinition("goods-receipt.approve-posting")!, { identifier: "GRN-002" })),
    ).toMatch(/^STK-002 needs a different user with inventory\.stock\.approve/);
    expect(
      help(await startAction(runtime, actionDefinition("goods-receipt.post")!, { identifier: "GRN-003" })),
    ).toMatch(/^STK-003 needs a different user with inventory\.stock\.post/);
    expect(
      help(await startAction(runtime, actionDefinition("goods-receipt.prepare")!, { identifier: "GRN-002" })),
    ).toMatch(/^GRN-002's stock receipt STK-002 is waiting for approval/);
    expect(fake.stock.action).not.toHaveBeenCalled();
  });
});

describe("bills and payments through Finance (P3)", () => {
  it("prepares a bill's payable at the bill's version, and says when it is already posted", async () => {
    const fake = fakes();
    const runtime = runtimeFor(fake);
    const definition = actionDefinition("supplier-bill.prepare")!;
    const review = action(await startAction(runtime, definition, { identifier: "BILL-001" }));
    expect(review.state).toBe("awaiting_confirmation");
    expect(review.prompt).toMatch(/prepares its payable as a draft in Finance/);
    await confirmAction(runtime, definition, review.id, review.version);
    expect(fake.subledger.preparePurchase).toHaveBeenCalledWith(
      expect.anything(),
      "bill-1",
      { company_id: company, expected_version: 4, bank_fee: "0" },
      expect.stringMatching(/^assistant-action-/),
    );
    expect(help(await startAction(runtime, definition, { identifier: "BILL-002" }))).toBe(
      "BILL-002's accounting APB-002 is posted in Finance.",
    );
  });

  it("asks a payment that withholds tax for its governed withholding definition, and its bank fee", async () => {
    const fake = fakes();
    const runtime = runtimeFor(fake);
    const definition = actionDefinition("supplier-payment.prepare")!;
    const asked = action(await startAction(runtime, definition, { identifier: "PAY-001" }));
    expect(asked.prompt).toMatch(/Which withholding tax definition/);
    expect(JSON.stringify(asked)).not.toMatch(/GST-18/);
    const review = action(
      await startAction(runtime, definition, {
        identifier: "PAY-001",
        fields: { tax_definition_id: "WHT-45", bank_fee: "150" },
      }),
    );
    await confirmAction(runtime, definition, review.id, review.version);
    expect(fake.subledger.preparePurchase).toHaveBeenCalledWith(
      expect.anything(),
      "pay-1",
      { company_id: company, expected_version: 4, tax_definition_id: withholding, bank_fee: "150" },
      expect.any(String),
    );
  });

  it("needs Finance's manage permission to prepare", async () => {
    const fake = fakes();
    const answer = await startAction(
      runtimeFor(fake, actor(["procurement.document.read"])),
      actionDefinition("supplier-bill.prepare")!,
      { identifier: "BILL-001" },
    );
    expect(answer.status).toBe("help");
    expect(fake.subledger.preparePurchase).not.toHaveBeenCalled();
  });
});
