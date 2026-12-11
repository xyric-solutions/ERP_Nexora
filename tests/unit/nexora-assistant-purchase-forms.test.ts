import { describe, expect, it, vi } from "vitest";
import { savePurchaseInputSchema, type AssistantAnswer } from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import { actionDefinition, type ActionSources } from "../../server/api/src/modules/assistant/actions/definitions.js";
import { formCoverage } from "../../server/api/src/modules/assistant/actions/coverage.js";
import {
  confirmAction,
  continueAction,
  startAction,
  type ActionRuntime,
} from "../../server/api/src/modules/assistant/actions/engine.js";
import { matchPurchaseEditRequest } from "../../server/api/src/modules/assistant/actions/purchase-forms.js";
import { matchStepRequest } from "../../server/api/src/modules/assistant/actions/requests.js";
import { MemoryActions } from "./assistant-action-memory.js";

/**
 * Phase P (P4): a purchase request with every detail the Purchases form takes (line unit,
 * discount, tax and expense account; budget dimensions and spend period; document discount; an
 * additional charge), and the details of a draft or rejected purchase document edited.
 */
const company = "11111111-1111-4111-8111-111111111111";
const conversationId = "6a1e2f3a-4b5c-4d6e-8f7a-9b0c1d2e3f99";
const me = "22222222-2222-4222-8222-222222222222";
const owner = { tenantId: "tenant-a", companyId: company, userId: me };
const all = ["procurement.document.read", "procurement.document.create", "procurement.vendor.read", "finance.tax.read"];
const actor = () =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId: me, displayName: "User A", permissions: all },
  }) as unknown as BankingActorContext;

function document(fields: Record<string, unknown>) {
  return {
    company_id: company,
    supplier_id: null,
    supplier_name: null,
    approver_id: null,
    approver_name: null,
    request_approver_id: null,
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
    total_amount: "0.00",
    reserved_amount: "0.00",
    state: "draft",
    version: 2,
    created_by: me,
    updated_by: me,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    events: [],
    ...fields,
  };
}

const requestLine = {
  id: "l1",
  source_line_id: null,
  item_code: "",
  description: "Printer paper",
  quantity: "10",
  uom: "Box",
  unit_price: "500",
  tax_percent: "0",
};

function fakeSources() {
  const records: Record<string, unknown>[] = [
    document({ id: "prq-3", code: "PRQ-003", kind: "request", reference: "OLD-1", lines: [requestLine] }),
    document({ id: "prq-4", code: "PRQ-004", kind: "request", state: "submitted", lines: [requestLine] }),
    document({
      id: "bill-5",
      code: "BILL-005",
      kind: "bill",
      bill_date: "2026-12-01",
      payment_term: "days_30",
      due_date: "2026-12-31",
      reference: "INV-77",
      lines: [requestLine],
    }),
  ];
  const purchases = {
    list: vi.fn(async (_context: unknown, query: { kind?: string }, exact?: string) => ({
      items: records.filter(
        (record) => (!query.kind || record.kind === query.kind) && String(record.code).toLowerCase() === exact,
      ),
      next_cursor: null,
    })),
    get: vi.fn(async (_context: unknown, _company: string, id: string) =>
      structuredClone(records.find((record) => record.id === id)!),
    ),
    options: vi.fn(async () => ({
      currencies: [{ code: "PKR", name: "Pakistani rupee" }],
      can_self_approve: false,
      execution_mode: "finance_linked",
      nominals: [
        { id: "nom-office", code: "6100", name: "Office supplies", type: "expense", fixed_asset: false },
        { id: "nom-freight", code: "6200", name: "Freight in", type: "expense", fixed_asset: false },
        { id: "nom-plant", code: "1500", name: "Plant", type: "asset", fixed_asset: true },
      ],
      budget_dimensions: {
        departments: [{ id: "dep-ops", code: "DEPT-001", name: "Operations" }],
        projects: [{ id: "prj-2", code: "PRJ-002", name: "Solar rollout" }],
        cost_centres: [{ id: "cc-1", code: "CC-001", name: "Head office" }],
        branches: [],
        periods: [
          {
            id: "per-12",
            fiscal_calendar_id: "cal",
            number: 12,
            start: "2026-12-01",
            end: "2026-12-31",
            status: "open",
          },
        ],
      },
    })),
    products: vi.fn(async () => ({
      items: [{ id: "prd-1", code: "PRD-001", name: "Printer paper", uom: "Ream" }],
      next_cursor: null,
    })),
    // Kept as a draft, so the read-back after saving shows what was sent.
    save: vi.fn(async (_context: unknown, id: string | null, input: Record<string, unknown>) => {
      if (id) {
        const index = records.findIndex((record) => record.id === id);
        records[index] = { ...records[index], ...input, version: Number(records[index]!.version) + 1 };
        return { record: { id } };
      }
      records.push(document({ ...input, id: "new-1", code: "PRQ-009", version: 1 }));
      return { record: { id: "new-1" } };
    }),
    suppliers: vi.fn(async () => ({ items: [], next_cursor: null })),
    approvers: vi.fn(),
    action: vi.fn(),
    flow: vi.fn(),
  };
  const products = {
    units: {
      choices: vi.fn(async () => ({
        base: { id: "u-ream", name: "Ream" },
        items: [{ unit: { id: "u-ream", name: "Ream" } }, { unit: { id: "u-box", name: "Box" } }],
      })),
    },
  };
  const tax = {
    list: vi.fn(async () => ({
      items: [
        {
          id: "tax-gst",
          code: "GST-17",
          name: "Input GST",
          rate: "17.0000",
          treatment: "recoverable",
          trigger: "recognition",
        },
        {
          id: "tax-wht",
          code: "WHT-4",
          name: "Withholding",
          rate: "4",
          treatment: "withholding",
          trigger: "settlement",
        },
      ],
    })),
  };
  return { purchases, products, tax, records };
}
type Fake = ReturnType<typeof fakeSources>;

function runtimeFor(fake: Fake) {
  const store = new MemoryActions();
  const runtime: ActionRuntime = {
    action: {
      sources: { purchases: fake.purchases, products: fake.products, tax: fake.tax } as unknown as ActionSources,
      context: actor(),
      company,
      today: async () => "2026-12-08",
    },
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
  return { runtime, reply };
}
const action = (answer: AssistantAnswer) => {
  if (answer.status !== "action") throw new Error(`Expected an action, got ${JSON.stringify(answer)}`);
  return answer.action;
};

describe("a purchase request with every detail (P4)", () => {
  it("asks every key of the form, leaving only the fixed-asset details to Phase FA", () => {
    const coverage = formCoverage(actionDefinition("purchase-request.create")!)!;
    expect(coverage.missing).toEqual([]);
    expect(coverage.unknown).toEqual([]);
    expect(Object.keys(coverage.later).sort()).toEqual([
      "lines.asset_category_id",
      "lines.asset_registration",
      "lines.create_fixed_asset",
    ]);
    expect(Object.values(coverage.later).every((why) => why.startsWith("Phase FA"))).toBe(true);
  });

  it("sends the unit, discounts, tax, accounts, dimensions, period and a charge as the form does", async () => {
    const fake = fakeSources();
    const { runtime, reply } = runtimeFor(fake);
    const definition = actionDefinition("purchase-request.create")!;
    action(await startAction(runtime, definition, {}));
    const review = await reply(
      "today",
      "PKR",
      "skip",
      "skip",
      // R11: the preferred supplier, optional.
      "skip",
      "PRD-001",
      "Box",
      "10",
      "500",
      "200",
      "GST-17",
      "6100",
      "that's all",
      "100",
      "Freight",
      "Delivery to head office",
      "300",
      "skip",
      "6200",
      "DEPT-001, Solar rollout",
      "2026-12",
      "Stationery for Q1",
    );
    expect(review.state, JSON.stringify(review)).toBe("awaiting_confirmation");
    // (5000 - 200 - 100) = 4700, +17% tax = 799 → 5499; freight 300 → 5799.
    expect(review.summary).toContainEqual({ field: "Estimated total", value: "PKR 5,799" });
    expect(review.summary).toContainEqual({ field: "Of which tax", value: "PKR 799" });
    expect(await confirmAction(runtime, definition, review.id, review.version)).toMatchObject({ state: "completed" });
    const [, , sent] = fake.purchases.save.mock.calls[0] as unknown as [unknown, unknown, unknown];
    const input = savePurchaseInputSchema.parse(sent);
    expect(input).toMatchObject({
      kind: "request",
      currency: "PKR",
      discount_amount: "100",
      notes: "Stationery for Q1",
    });
    expect(input.lines).toEqual([
      expect.objectContaining({
        product_id: "prd-1",
        description: "Printer paper",
        unit_id: "u-box",
        uom: "Box",
        quantity: "10",
        unit_price: "500",
        discount_amount: "200",
        tax_definition_id: "tax-gst",
        tax_percent: "17.00",
        nominal_account_id: "nom-office",
        dimensions: { department: "dep-ops", project: "prj-2" },
        budget_period_id: "per-12",
      }),
    ]);
    expect(input.additional_charges).toEqual([
      expect.objectContaining({
        type: "freight",
        description: "Delivery to head office",
        amount: "300",
        tax_percent: "0",
        nominal_account_id: "nom-freight",
        dimensions: { department: "dep-ops", project: "prj-2" },
      }),
    ]);
    expect(input.approver_id).toBeUndefined();
  });

  it("refuses unknown or doubled dimensions, and a discount larger than the item", async () => {
    const fake = fakeSources();
    const { runtime, reply } = runtimeFor(fake);
    const definition = actionDefinition("purchase-request.create")!;
    action(await startAction(runtime, definition, {}));
    const discounted = await reply("today", "PKR", "skip", "skip", "skip", "skip", "Toner", "Each", "2", "100", "500");
    expect(discounted.state).toBe("collecting");
    // The discount itself is valid; the summary refuses it once everything is asked.
    const asked = await reply("skip", "skip", "that's all", "skip", "skip", "DEPT-001, Ops team");
    expect(asked.note).toContain(`couldn't find a department, project, cost centre or branch "Ops team"`);
    const doubled = await reply("DEPT-001, CC-001, Operations");
    expect(doubled.note).toContain("Give one department at most.");
    const review = await reply("skip", "skip", "skip");
    expect(review.note).toMatch(/Item 1's discount \(500\) is more than the item's amount/);
  });
});

describe("editing a draft purchase document (P4)", () => {
  it("recognises edit requests by code, and the detail named", () => {
    expect(matchPurchaseEditRequest("edit PRQ-003")?.definition.id).toBe("purchase-request.update");
    expect(matchPurchaseEditRequest("change the reference of purchase order PO-015 to Q-77")).toMatchObject({
      definition: { id: "purchase-order.update" },
      request: { identifier: "PO-015", fields: { reference: "Q-77" } },
    });
    expect(matchPurchaseEditRequest("change the payment terms of BILL-005 to 45 Days")).toMatchObject({
      definition: { id: "supplier-bill.update" },
      request: { fields: { payment_term: "45 Days" } },
    });
    // A detail the kind doesn't have, and a pay component, are not purchase edits.
    expect(matchPurchaseEditRequest("change the payment terms of PO-015 to 45 Days")).toBeUndefined();
    expect(matchPurchaseEditRequest("edit pay component PAY-003")).toBeUndefined();
    expect(matchStepRequest("update supplier payment PAY-003")?.definition.id).toBe("supplier-payment.update");
  });

  it("changes a draft request's reference and discount, keeping its items", async () => {
    const fake = fakeSources();
    const { runtime } = runtimeFor(fake);
    const definition = actionDefinition("purchase-request.update")!;
    const review = action(
      await startAction(runtime, definition, {
        identifier: "PRQ-003",
        fields: { reference: "REF-9", discount_amount: "250" },
      }),
    );
    expect(review.state, JSON.stringify(review)).toBe("awaiting_confirmation");
    expect(await confirmAction(runtime, definition, review.id, review.version)).toMatchObject({ state: "completed" });
    const [, id, input] = fake.purchases.save.mock.calls[0] as unknown as [unknown, string, Record<string, unknown>];
    expect(id).toBe("prq-3");
    expect(input).toMatchObject({ reference: "REF-9", discount_amount: "250", expected_version: 2 });
    expect((input.lines as { description: string }[]).map((line) => line.description)).toEqual(["Printer paper"]);
  });

  it("refuses a discount larger than the items, and a document that is waiting for approval", async () => {
    const fake = fakeSources();
    const { runtime } = runtimeFor(fake);
    const definition = actionDefinition("purchase-request.update")!;
    const tooMuch = await startAction(runtime, definition, {
      identifier: "PRQ-003",
      fields: { discount_amount: "6000" },
    });
    expect(JSON.stringify(tooMuch)).toContain("more than the items' total");
    const waiting = await startAction(runtimeFor(fake).runtime, definition, { identifier: "PRQ-004" });
    expect(JSON.stringify(waiting)).toContain("PRQ-004 is waiting for approval, so it can't be edited");
    expect(fake.purchases.save).not.toHaveBeenCalled();
  });

  it("replaces a bill's payment term with a due date typed by hand", async () => {
    const fake = fakeSources();
    const { runtime } = runtimeFor(fake);
    const definition = actionDefinition("supplier-bill.update")!;
    const review = action(
      await startAction(runtime, definition, { identifier: "BILL-005", fields: { due_date: "15 Jan 2027" } }),
    );
    expect(review.state, JSON.stringify(review)).toBe("awaiting_confirmation");
    await confirmAction(runtime, definition, review.id, review.version);
    const [, , input] = fake.purchases.save.mock.calls[0] as unknown as [unknown, string, Record<string, unknown>];
    expect(input).toMatchObject({ due_date: "2027-01-15", payment_term: null, bill_date: "2026-12-01" });
  });
});
