import { describe, expect, it, vi } from "vitest";
import { savePurchaseInputSchema, type AssistantAnswer } from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import { actionDefinition, type ActionSources } from "../../server/api/src/modules/assistant/actions/definitions.js";
import { formCoverage } from "../../server/api/src/modules/assistant/actions/coverage.js";
import {
  confirmAction,
  startAction,
  type ActionRuntime,
} from "../../server/api/src/modules/assistant/actions/engine.js";
import { parseQuantities } from "../../server/api/src/modules/assistant/actions/purchase-moves.js";
import { MemoryActions } from "./assistant-action-memory.js";

/**
 * Phase P (P2): RFQs, goods receipts, bills and payments made from approved purchase documents,
 * copied as the Purchases screen copies them: only what is still open, with the source's lines,
 * prices and tax, and partial documents taking their share of the order's discount.
 */
const company = "11111111-1111-4111-8111-111111111111";
const conversationId = "6a1e2f3a-4b5c-4d6e-8f7a-9b0c1d2e3f88";
const me = "22222222-2222-4222-8222-222222222222";
const approver = "44444444-4444-4444-8444-444444444444";
const supplierA = "55555555-5555-4555-8555-555555555551";
const supplierB = "55555555-5555-4555-8555-555555555552";
const bank = "66666666-6666-4666-8666-666666666666";
const all = ["procurement.document.read", "procurement.document.create", "procurement.vendor.read"];
const actor = () =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId: me, displayName: "User A", permissions: all },
  }) as unknown as BankingActorContext;

const line = (id: string, description: string, quantity: string, unit_price: string, source: string | null = null) => ({
  id,
  source_line_id: source,
  item_code: description.slice(0, 3).toUpperCase(),
  product_id: null,
  product_name: description,
  description,
  quantity,
  uom: "Each",
  unit_price,
  tax_percent: "0",
});
function document(fields: Record<string, unknown>) {
  return {
    company_id: company,
    supplier_id: supplierA,
    supplier_name: "Northgate Packaging",
    approver_id: null,
    approver_name: null,
    request_approver_id: approver,
    request_approver_name: "Sana Checker",
    invited_supplier_ids: [],
    source_id: null,
    source_code: null,
    document_date: "2026-11-01",
    due_date: null,
    currency: "PKR",
    reference: "",
    notes: "",
    lines: [],
    allocations: [],
    payment_details: null,
    total_amount: "0.00",
    reserved_amount: "0.00",
    state: "approved",
    version: 3,
    created_by: me,
    updated_by: me,
    created_at: "2026-11-01T00:00:00Z",
    updated_at: "2026-11-01T00:00:00Z",
    events: [],
    ...fields,
  };
}

function fakePurchases() {
  const order = document({
    id: "po-1",
    code: "PO-001",
    kind: "order",
    source_code: "PRQ-001",
    total_amount: "1900.00",
    discount_amount: "100.00",
    lines: [line("po-l1", "LED panel", "10", "100"), line("po-l2", "Cable drum", "5", "200")],
    // 4 panels received (2 of them billed), no cable yet.
    source_consumption: {
      receipt: {
        lines: [{ source_line_id: "po-l1", quantity: "4", line_discount: "0.00", document_discount: "20.00" }],
        charges: [],
      },
      bill: {
        lines: [{ source_line_id: "po-l1", quantity: "2", line_discount: "0.00", document_discount: "10.00" }],
        charges: [],
      },
    },
  });
  const records: Record<string, unknown>[] = [
    order,
    document({
      id: "grn-1",
      code: "GRN-001",
      kind: "receipt",
      source_id: "po-1",
      source_code: "PO-001",
      lines: [line("grn-l1", "LED panel", "4", "100", "po-l1")],
    }),
    document({
      id: "prq-1",
      code: "PRQ-001",
      kind: "request",
      supplier_id: null,
      supplier_name: null,
      approver_id: approver,
      lines: [line("prq-l1", "LED panel", "10", "100")],
    }),
    document({ id: "bill-1", code: "BILL-001", kind: "bill", total_amount: "500.00", outstanding_amount: "500.00" }),
    document({
      id: "bill-2",
      code: "BILL-002",
      kind: "bill",
      total_amount: "300.00",
      outstanding_amount: "300.00",
      reserved_amount: "100.00",
    }),
    document({
      id: "bill-3",
      code: "BILL-003",
      kind: "bill",
      supplier_id: supplierB,
      supplier_name: "Lahore Solar",
      total_amount: "800.00",
      outstanding_amount: "800.00",
    }),
    document({ id: "bill-9", code: "BILL-009", kind: "bill", total_amount: "50.00", outstanding_amount: "0.00" }),
  ];
  const purchases = {
    list: vi.fn(
      async (_context: unknown, query: { kind?: string; state?: string; search?: string }, exact?: string) => ({
        items: records.filter(
          (record) =>
            (!query.kind || record.kind === query.kind) &&
            (!query.state || record.state === query.state) &&
            (exact
              ? String(record.code).toLowerCase() === exact
              : String(record.code)
                  .toLowerCase()
                  .includes((query.search ?? "").toLowerCase())),
        ),
        next_cursor: null,
      }),
    ),
    get: vi.fn(async (_context: unknown, _company: string, id: string) =>
      structuredClone(
        records.find((record) => record.id === id) ?? { ...records[0], id, code: "NEW-001", state: "draft" },
      ),
    ),
    options: vi.fn(async () => ({
      currencies: [],
      can_self_approve: false,
      execution_mode: "finance_linked",
      bank_accounts: [
        { id: bank, account_name: "Meezan Current", account_number_masked: "****1234", currency: "PKR" },
        { id: "bank-usd", account_name: "HBL Dollar", account_number_masked: null, currency: "USD" },
      ],
    })),
    suppliers: vi.fn(async () => ({
      items: [
        { id: supplierA, code: "SUP-001", name: "Northgate Packaging", status: "active", risk_status: "clear" },
        { id: supplierB, code: "SUP-002", name: "Lahore Solar", status: "active", risk_status: "clear" },
        { id: "sup-x", code: "SUP-003", name: "Blocked Traders", status: "active", risk_status: "blocked" },
      ],
    })),
    // Kept as a draft, so the read-back after saving shows what was sent.
    save: vi.fn(async (_context: unknown, _id: null, input: Record<string, unknown>) => {
      records.push(document({ ...input, id: "new-1", code: "NEW-001", state: "draft", version: 1 }));
      return { record: { id: "new-1" } };
    }),
    approvers: vi.fn(),
    action: vi.fn(),
    products: vi.fn(),
    flow: vi.fn(),
  };
  return { purchases };
}
type Fake = ReturnType<typeof fakePurchases>;

function runtimeFor(fake: Fake): ActionRuntime {
  return {
    action: {
      sources: { purchases: fake.purchases } as unknown as ActionSources,
      context: actor(),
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
async function saved(fake: Fake, id: string, fields: Record<string, string>) {
  const runtime = runtimeFor(fake);
  const definition = actionDefinition(id)!;
  const review = action(await startAction(runtime, definition, { fields }));
  expect(review.state, JSON.stringify(review)).toBe("awaiting_confirmation");
  expect(await confirmAction(runtime, definition, review.id, review.version)).toMatchObject({ state: "completed" });
  const [, , input] = fake.purchases.save.mock.calls[0] as unknown as [unknown, unknown, unknown];
  return { review, input: savePurchaseInputSchema.parse(input) };
}

describe("quantities by line (P2)", () => {
  const open = [
    { name: "LED panel", left: "6" },
    { name: "Cable drum", left: "5" },
  ];
  it("reads line numbers or item names, and refuses more than is open", () => {
    expect(parseQuantities("1: 5, 2: 2", open)).toEqual({ 0: "5", 1: "2" });
    expect(parseQuantities("cable 3", open)).toEqual({ 1: "3" });
    expect(parseQuantities("1: 7", open)).toMatchObject({ error: expect.stringMatching(/^Line 1 has only 6 open/) });
    expect(parseQuantities("bolts 2", open)).toMatchObject({
      error: expect.stringContaining("1. LED panel (6 open), 2. Cable drum (5 open)"),
    });
  });
});

describe("goods receipts and bills from approved documents (P2)", () => {
  it("receives what is still open on the order, with its share of the order's discount", async () => {
    const fake = fakePurchases();
    const { review, input } = await saved(fake, "goods-receipt.create", {
      source: "PO-001",
      quantities: "all",
      document_date: "2026-12-07",
      reference: "DN-55",
      notes: "Dock 2",
    });
    expect(review.summary).toContainEqual(
      expect.objectContaining({ field: "Open on the source", value: "1. LED panel × 6 · 2. Cable drum × 5" }),
    );
    expect(input).toMatchObject({
      kind: "receipt",
      source_id: "po-1",
      supplier_id: supplierA,
      approver_id: approver,
      currency: "PKR",
      document_date: "2026-12-07",
      reference: "DN-55",
    });
    expect(input.lines.map((entry) => [entry.source_line_id, entry.quantity, entry.unit_price])).toEqual([
      ["po-l1", "6", "100"],
      ["po-l2", "5", "200"],
    ]);
    expect(input.lines.every((entry) => entry.id && !["po-l1", "po-l2"].includes(entry.id))).toBe(true);
    // The order's 100.00 discount, less the 20.00 already taken by the first receipt.
    expect(input.discount_amount).toBe("80.00");
  });

  it("receives only the lines and quantities typed", async () => {
    const fake = fakePurchases();
    const { input } = await saved(fake, "goods-receipt.create", {
      source: "PO-001",
      quantities: "cable 2",
      document_date: "2026-12-07",
      reference: "DN-56",
      notes: "Part",
    });
    expect(input.lines.map((entry) => [entry.source_line_id, entry.quantity])).toEqual([["po-l2", "2"]]);
  });

  it("bills a goods receipt against its order, as far as it isn't billed yet", async () => {
    const fake = fakePurchases();
    const { input } = await saved(fake, "supplier-bill.create", {
      source: "GRN-001",
      quantities: "all",
      reference: "INV-7781",
      bill_date: "2026-12-05",
      payment_term: "30 Days",
      notes: "November delivery",
    });
    expect(input).toMatchObject({
      kind: "bill",
      source_id: "po-1",
      supplier_id: supplierA,
      reference: "INV-7781",
      bill_date: "2026-12-05",
      document_date: "2026-12-05",
      payment_term: "days_30",
    });
    // 4 received on GRN-001, 2 of them already billed.
    expect(input.lines.map((entry) => [entry.source_line_id, entry.quantity])).toEqual([["po-l1", "2"]]);
  });

  it("says when nothing is left to receive or bill", async () => {
    const fake = fakePurchases();
    const order = (await fake.purchases.get(null, company, "po-1")) as Record<string, unknown>;
    const runtime = runtimeFor(fake);
    // Everything received on PO-001 is billed once its cable arrives and is billed too: simulate no receipts.
    fake.purchases.get.mockImplementation(async (_context: unknown, _company: string, id: string) =>
      id === "po-1"
        ? {
            ...order,
            source_consumption: {
              receipt: {
                lines: [
                  { source_line_id: "po-l1", quantity: "10", line_discount: "0", document_discount: "0" },
                  { source_line_id: "po-l2", quantity: "5", line_discount: "0", document_discount: "0" },
                ],
                charges: [],
              },
              bill: {
                lines: [
                  { source_line_id: "po-l1", quantity: "10", line_discount: "0", document_discount: "0" },
                  { source_line_id: "po-l2", quantity: "5", line_discount: "0", document_discount: "0" },
                ],
                charges: [],
              },
            },
          }
        : order,
    );
    const receipt = action(
      await startAction(runtime, actionDefinition("goods-receipt.create")!, { fields: { source: "PO-001" } }),
    );
    expect(receipt.note).toMatch(/Everything ordered on PO-001 has already been received/);
    const bill = action(
      await startAction(runtime, actionDefinition("supplier-bill.create")!, { fields: { source: "PO-001" } }),
    );
    expect(bill.note).toMatch(/Nothing received on PO-001 is waiting to be billed/);
  });
});

describe("supplier and multi-vendor payments of approved bills (P2)", () => {
  const common = {
    bank_account_id: "Meezan Current",
    mode: "Cheque",
    document_date: "2026-12-08",
    payment_reference: "CHQ-1001",
    wht_rate: "4.5",
    notes: "December run",
  };

  it("pays one supplier's bills in full from a bank in their currency, net of what is already reserved", async () => {
    const fake = fakePurchases();
    const { review, input } = await saved(fake, "supplier-payment.create", {
      source: "BILL-001, BILL-002",
      amount: "in full",
      ...common,
    });
    expect(review.summary).toContainEqual(expect.objectContaining({ field: "Total paid", value: "PKR 700" }));
    expect(input).toMatchObject({
      kind: "payment",
      supplier_id: supplierA,
      currency: "PKR",
      reference: "CHQ-1001",
      allocations: [
        { bill_id: "bill-1", amount: "500.00" },
        { bill_id: "bill-2", amount: "200.00" },
      ],
      payment_details: {
        bank_account_id: bank,
        entries: [
          {
            supplier_id: supplierA,
            amount: "700.00",
            mode: "cheque",
            reference: "CHQ-1001",
            wht_rate: "4.5",
            additional_wht: "0.00",
          },
        ],
      },
    });
  });

  it("spreads a part payment over the bills in the order given", async () => {
    const fake = fakePurchases();
    const { input } = await saved(fake, "supplier-payment.create", {
      source: "BILL-002 BILL-001",
      amount: "450",
      ...common,
    });
    expect(input.allocations).toEqual([
      { bill_id: "bill-2", amount: "200.00" },
      { bill_id: "bill-1", amount: "250.00" },
    ]);
  });

  it("refuses bills of two suppliers on a supplier payment, and of one on a multi-vendor payment", async () => {
    const runtime = runtimeFor(fakePurchases());
    const one = action(
      await startAction(runtime, actionDefinition("supplier-payment.create")!, {
        fields: { source: "BILL-001, BILL-003" },
      }),
    );
    expect(one.note).toMatch(/A supplier payment pays one supplier's bills/);
    const many = action(
      await startAction(runtime, actionDefinition("multi-supplier-payment.create")!, {
        fields: { source: "BILL-001" },
      }),
    );
    expect(many.note).toMatch(/at least two suppliers/);
    const paid = action(
      await startAction(runtime, actionDefinition("supplier-payment.create")!, { fields: { source: "BILL-009" } }),
    );
    expect(paid.note).toMatch(/BILL-009 has nothing left to pay/);
  });

  it("pays two suppliers in one multi-vendor payment, one entry each", async () => {
    const fake = fakePurchases();
    const { input } = await saved(fake, "multi-supplier-payment.create", {
      source: "BILL-001, BILL-003",
      amount: "in full",
      ...common,
    });
    expect(input.supplier_id).toBeNull();
    expect(input.payment_details?.entries.map((entry) => [entry.supplier_id, entry.amount])).toEqual([
      [supplierA, "500.00"],
      [supplierB, "800.00"],
    ]);
  });
});

describe("RFQs from approved purchase requests (P2)", () => {
  it("invites the suppliers named, skipping blocked ones, and copies the request's lines", async () => {
    const fake = fakePurchases();
    const runtime = runtimeFor(fake);
    const blocked = action(
      await startAction(runtime, actionDefinition("purchase-quotation.create")!, {
        fields: { source: "PRQ-001", invited_supplier_ids: "SUP-003" },
      }),
    );
    expect(blocked.note).toMatch(/couldn't find an active supplier "SUP-003" that isn't blocked/);
    const { input } = await saved(fake, "purchase-quotation.create", {
      source: "PRQ-001",
      invited_supplier_ids: "SUP-001 and Lahore Solar",
      document_date: "2026-12-08",
      due_date: "2026-12-15",
      reference: "Q4 cabling",
      notes: "Quote by email",
    });
    expect(input).toMatchObject({
      kind: "rfq",
      source_id: "prq-1",
      supplier_id: null,
      invited_supplier_ids: [supplierA, supplierB],
      approver_id: approver,
      due_date: "2026-12-15",
    });
    expect(input.lines.map((entry) => entry.source_line_id)).toEqual(["prq-l1"]);
  });
});

describe("form coverage of the purchase moves (P2)", () => {
  it.each([
    "purchase-quotation.create",
    "goods-receipt.create",
    "supplier-bill.create",
    "supplier-payment.create",
    "multi-supplier-payment.create",
  ])("%s covers every key of the purchase form", (id) => {
    expect(formCoverage(actionDefinition(id)!)).toEqual({ missing: [], unknown: [], later: {} });
  });
});
