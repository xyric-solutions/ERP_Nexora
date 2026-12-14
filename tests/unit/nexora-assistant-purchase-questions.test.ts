import { describe, expect, it, vi } from "vitest";
import type { AssistantAnswer } from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import { isPurchaseQuestion } from "../../server/api/src/modules/assistant/purchase-questions.js";
import { isSupplierQuestion } from "../../server/api/src/modules/assistant/supplier-questions.js";
import { isCustomerQuestion } from "../../server/api/src/modules/assistant/customer-questions.js";
import {
  answerAssistantQuestion,
  recogniseRequest,
  type AssistantSources,
} from "../../server/api/src/modules/assistant/service.js";

/**
 * Phase P (P5): purchase questions. A document's flow (what a request became, what has been
 * received and billed against an order, what is left to pay on a bill and which payments pay it);
 * what is waiting for approval by kind and for me (D11); one supplier's balance, ageing and
 * statement from Finance's payables.
 */
const company = "company-a";
const reading = ["procurement.document.read", "procurement.vendor.read", "finance.subledger.read"];
const actor = (permissions = reading, userId = "user-a") =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId, displayName: "User A", permissions },
  }) as unknown as BankingActorContext;

type Doc = Record<string, unknown> & { id: string; code: string; kind: string; state: string };
const doc = (fields: Partial<Doc> & Pick<Doc, "id" | "code" | "kind">): Doc => ({
  state: "approved",
  supplier_id: "sup-1",
  supplier_name: "Summit Textiles",
  currency: "PKR",
  total_amount: "1000.00",
  document_date: "2026-11-01",
  source_id: null,
  source_code: null,
  lines: [],
  allocations: [],
  approver_id: null,
  approver_name: null,
  request_approver_id: null,
  request_approver_name: null,
  due_date: null,
  events: [],
  ...fields,
});

function fakePurchases() {
  const docs: Doc[] = [
    doc({
      id: "prq-1",
      code: "PRQ-001",
      kind: "request",
      supplier_id: null,
      supplier_name: null,
      approver_id: "user-b",
    }),
    doc({ id: "rfq-1", code: "RFQ-001", kind: "rfq", source_id: "prq-1", source_code: "PRQ-001" }),
    doc({
      id: "po-1",
      code: "PO-001",
      kind: "order",
      source_id: "rfq-1",
      source_code: "RFQ-001",
      lines: [
        { id: "l-1", description: "Cable", quantity: "10", uom: "m" },
        { id: "l-2", description: "Lamp", quantity: "5", uom: "Each" },
      ],
      source_consumption: {
        receipt: {
          lines: [
            { source_line_id: "l-1", quantity: "10" },
            { source_line_id: "l-2", quantity: "2" },
          ],
          charges: [],
        },
        bill: { lines: [{ source_line_id: "l-1", quantity: "10" }], charges: [] },
      },
    }),
    doc({
      id: "grn-1",
      code: "GRN-001",
      kind: "receipt",
      source_id: "po-1",
      source_code: "PO-001",
      document_date: "2026-11-05",
      lines: [{ id: "g-1", source_line_id: "l-1", description: "Cable", quantity: "10", uom: "m" }],
    }),
    doc({
      id: "bill-1",
      code: "BILL-001",
      kind: "bill",
      source_id: "po-1",
      source_code: "PO-001",
      document_date: "2026-11-06",
      due_date: "2026-11-20",
      outstanding_amount: "400.00000000",
      finance_state: "posted",
    }),
    doc({
      id: "pay-1",
      code: "PAY-001",
      kind: "payment",
      total_amount: "600.00",
      allocations: [{ bill_id: "bill-1", amount: "600.00" }],
    }),
    doc({
      id: "pay-2",
      code: "PAY-002",
      kind: "payment",
      state: "draft",
      total_amount: "100.00",
      allocations: [{ bill_id: "bill-1", amount: "100.00" }],
    }),
    // Not made from a request, still a draft.
    doc({
      id: "po-2",
      code: "PO-002",
      kind: "order",
      state: "draft",
      lines: [{ id: "m-1", description: "Desk", quantity: "1", uom: "Each" }],
    }),
    // Waiting for approval.
    doc({
      id: "prq-2",
      code: "PRQ-002",
      kind: "request",
      state: "submitted",
      supplier_id: null,
      supplier_name: null,
      approver_id: "user-a",
      approver_name: "User A",
      document_date: "2026-11-10",
    }),
    doc({
      id: "prq-3",
      code: "PRQ-003",
      kind: "request",
      state: "submitted",
      supplier_id: null,
      supplier_name: null,
      approver_id: "user-b",
      approver_name: "User B",
      document_date: "2026-10-01",
    }),
    doc({
      id: "po-3",
      code: "PO-003",
      kind: "order",
      state: "submitted",
      request_approver_id: "user-a",
      document_date: "2026-11-02",
    }),
  ];
  const source = {
    list: vi.fn(
      async (
        _context: unknown,
        query: { kind?: string; state?: string; search?: string; supplier_id?: string; limit: number },
      ) => {
        const items = docs.filter(
          (item) =>
            (!query.kind || item.kind === query.kind) &&
            (!query.state || item.state === query.state) &&
            (!query.supplier_id || item.supplier_id === query.supplier_id) &&
            (!query.search || item.code.toLowerCase().includes(query.search.toLowerCase())),
        );
        return { items: items.slice(0, query.limit), next_cursor: null };
      },
    ),
    count: vi.fn(
      async (_context: unknown, query: { kind?: string; state?: string }) =>
        docs.filter((item) => item.kind === query.kind && item.state === query.state).length,
    ),
    get: vi.fn(async function (this: unknown, _context: unknown, _company: string, id: string) {
      if (this !== source) throw new Error("Called without its repository.");
      const found = docs.find((item) => item.id === id);
      if (!found) throw Object.assign(new Error("not found"), { status: 404 });
      return found;
    }),
    flow: vi.fn(async (_context: unknown, id: string) => {
      let root = docs.find((item) => item.id === id)!;
      while (root.source_id) root = docs.find((item) => item.id === root.source_id)!;
      if (root.kind !== "request")
        throw Object.assign(new Error("This record does not belong to a Request-to-Bill flow."), {
          status: 409,
          code: "PURCHASE_FLOW_UNAVAILABLE",
        });
      const tree: Doc[] = [root];
      for (let depth = 0; depth < 5; depth += 1)
        for (const item of docs)
          if (item.source_id && tree.some((node) => node.id === item.source_id) && !tree.includes(item))
            tree.push(item);
      return { root_id: root.id, root_code: root.code, items: tree, stages: [], next_cursor: null };
    }),
    suppliers: vi.fn(async (_context: unknown, query: { search: string }, exact?: string) => {
      const all = [
        { id: "sup-1", code: "SUP-001", name: "Summit Textiles" },
        { id: "sup-2", code: "SUP-002", name: "Summit Steel" },
        { id: "sup-3", code: "SUP-003", name: "Quetta Foods" },
        { id: "sup-4", code: "SUP-004", name: "New Vendor" },
      ];
      const items = exact
        ? all.filter((item) => item.code.toLowerCase() === exact || item.name.toLowerCase() === exact)
        : all.filter((item) => `${item.code} ${item.name}`.toLowerCase().includes(query.search.toLowerCase()));
      return { items };
    }),
  };
  return source;
}

function fakePayables() {
  const parties: Record<string, string[]> = { "sup-1": ["fp-1"], "sup-3": ["fp-3"] };
  const source = {
    assistantSupplierAccount: vi.fn(async function (
      this: unknown,
      _context: unknown,
      _company: string,
      supplier: string,
    ) {
      if (this !== source) throw new Error("Called without its repository.");
      return {
        parties: parties[supplier] ?? [],
        items:
          supplier === "sup-1"
            ? [
                {
                  id: "i-1",
                  code: "API-001",
                  kind: "invoice",
                  outstanding: "400.00",
                  due_date: "2026-11-20",
                  document_code: "BILL-001",
                },
                {
                  id: "i-2",
                  code: "API-002",
                  kind: "invoice",
                  outstanding: "250.00",
                  due_date: "2026-12-20",
                  document_code: "BILL-002",
                },
              ]
            : [],
      };
    }),
    workspace: vi.fn(async (_context: unknown, query: { party_id?: string }) => ({
      balances:
        query.party_id === "fp-1"
          ? [
              {
                party_id: "fp-1",
                currency: "PKR",
                outstanding: "650.00",
                current: "250.00",
                days_1_30: "400.00",
                days_31_60: "0.00",
                days_61_90: "0.00",
                days_over_90: "0.00",
              },
            ]
          : [
              {
                party_id: query.party_id,
                currency: "PKR",
                outstanding: "0.00",
                current: "0",
                days_1_30: "0",
                days_31_60: "0",
                days_61_90: "0",
                days_over_90: "0",
              },
            ],
    })),
    assistantSupplierStatement: vi.fn(async (_context: unknown, _company: string, supplier: string) => ({
      opening: supplier === "sup-1" ? [{ currency: "PKR", amount: "250.00" }] : [],
      lines:
        supplier === "sup-1"
          ? [
              {
                date: "2026-11-06",
                operation: "API-001",
                type: "recognition",
                item_kind: "invoice",
                document: "BILL-001",
                currency: "PKR",
                amount: "1000",
              },
              {
                date: "2026-11-15",
                operation: "PSET-001",
                type: "purchase_payment",
                item_kind: null,
                document: "PAY-001",
                currency: "PKR",
                amount: "-600",
              },
            ]
          : [],
      total: supplier === "sup-1" ? 2 : 0,
    })),
  };
  return source;
}

const ask = (question: string, context = actor()) => {
  const purchases = fakePurchases();
  const subledger = fakePayables();
  return answerAssistantQuestion(
    { clock: { read: async () => ({ today: "2026-12-04" }) }, purchases, subledger } as unknown as AssistantSources,
    context,
    { company_id: company, question },
  );
};
const said = (answer: AssistantAnswer) =>
  answer.status === "answered" ? answer.summary : "message" in answer ? String(answer.message) : JSON.stringify(answer);

describe("purchase questions are recognised, and requests are left alone (P5)", () => {
  it("tells flow, pending and supplier questions from steps, records and other parties", () => {
    for (const question of [
      "what has been received against PO-001?",
      "has PO-001 been billed",
      "document flow of PRQ-001",
      "how much is left to pay on BILL-001",
      "which bills does PAY-001 pay",
      "pending purchase requests",
      "bills waiting for approval",
      "purchases waiting for my approval",
    ])
      expect(isPurchaseQuestion(question), question).toBe(true);
    for (const question of [
      "approve PO-001",
      "pay BILL-001",
      "receive PO-001",
      "show PO-001",
      "status of PRQ-001",
      "PAY-001 pay component history",
      "recurring bills waiting for approval",
      "payments waiting for approval",
    ])
      expect(isPurchaseQuestion(question), question).toBe(false);
    for (const question of [
      "balance of SUP-001",
      "how much do we owe Summit Textiles?",
      "statement of supplier Summit Textiles last month",
      "ageing for vendor SUP-001",
    ])
      expect(isSupplierQuestion(question), question).toBe(true);
    for (const question of [
      "deactivate supplier SUP-001",
      "supplier bills this month",
      "customer balance of CUS-001",
      "pay supplier SUP-001",
    ])
      expect(isSupplierQuestion(question), question).toBe(false);
    // What the company owes is a supplier's balance, never a customer named "we" (found by this test).
    expect(isCustomerQuestion("how much do we owe Summit Textiles?")).toBe(false);
    expect(isCustomerQuestion("how much does Lahore Traders owe us?")).toBe(true);
  });
});

describe("the document flow (P5)", () => {
  it("says per line what has been ordered, received and billed against an order, and what came from it", async () => {
    expect(said(await ask("what has been received against PO-001?"))).toBe(
      [
        "PO-001 (purchase order, Summit Textiles, PKR 1,000.00, approved).",
        "It comes from PRQ-001 → RFQ-001.",
        "PO-001: 1 line still to receive; 1 line received but not billed yet.",
        "1. Cable: ordered 10 m, received 10, billed 10",
        "2. Lamp: ordered 5 Each, received 2, billed 0",
        "Goods receipts: GRN-001 (approved, 5 Nov 2026, PKR 1,000.00)",
        "Supplier bills: BILL-001 (approved, 6 Nov 2026, PKR 1,000.00)",
        "Only approved receipts and bills count against the order.",
      ].join("\n"),
    );
    expect(said(await ask("where is GRN-001 in the flow?"))).toMatch(
      /^GRN-001 \(goods receipt, .*\) received Cable × 10 against PO-001\.\nIt comes from PRQ-001 → RFQ-001 → PO-001\.\nPO-001: 1 line still to receive/,
    );
  });

  it("lists what a request became, and says an unapproved order outside a request flow can't move yet", async () => {
    expect(said(await ask("document flow of PRQ-001"))).toBe(
      [
        "PRQ-001 (purchase request, PKR 1,000.00, approved).",
        "Made from it so far:",
        "RFQs: RFQ-001 (approved, 1 Nov 2026, PKR 1,000.00)",
        "Purchase orders: PO-001 (approved, 1 Nov 2026, PKR 1,000.00)",
        "Goods receipts: GRN-001 (approved, 5 Nov 2026, PKR 1,000.00)",
        "Supplier bills: BILL-001 (approved, 6 Nov 2026, PKR 1,000.00)",
      ].join("\n"),
    );
    expect(said(await ask("what has been received against PO-002?"))).toBe(
      [
        "PO-002 (purchase order, Summit Textiles, PKR 1,000.00, draft).",
        "PO-002 is draft: nothing can be received or billed against it until it is approved.",
        "1. Desk: ordered 1 Each, received 0, billed 0",
      ].join("\n"),
    );
    expect(said(await ask("document flow of PRQ-009"))).toBe("I couldn't find PRQ-009. Check the code and ask again.");
  });

  it("says what is paid and left on a bill, by which payments, and which bills a payment pays", async () => {
    expect(said(await ask("how much is left to pay on BILL-001?"))).toBe(
      "BILL-001 (supplier bill, Summit Textiles, PKR 1,000.00, approved). It bills PO-001. PKR 600.00 is paid and PKR 400.00 is left to pay, due 20 Nov 2026 (14 days overdue). Paid by PAY-001 (PKR 600.00). Not yet approved: PAY-002 (draft, PKR 100.00).",
    );
    expect(said(await ask("which bills does PAY-001 pay?"))).toBe(
      "PAY-001 (supplier payment, Summit Textiles, PKR 600.00, approved) pays 1 bill: BILL-001: PKR 600.00.",
    );
    expect(said(await ask("which bills does PAY-002 pay?"))).toMatch(
      /pays 1 bill: BILL-001: PKR 100\.00\. It counts only once it is approved\.$/,
    );
  });

  it("needs Purchases' read access", async () => {
    expect(said(await ask("document flow of PRQ-001", actor(["finance.subledger.read"])))).toBe(
      "Purchase documents need procurement.document.read, which you don't have in this company.",
    );
  });
});

describe("waiting for approval, by kind and for me (P5, D11)", () => {
  it("counts every kind, and lists one kind's oldest first", async () => {
    expect(said(await ask("which purchases are waiting for approval?"))).toBe(
      [
        "3 purchase documents are waiting for approval: 2 purchase requests, 1 purchase order.",
        "PRQ-003 · PKR 1,000.00 · 1 Oct 2026 · approver User B",
        "PO-003 · Summit Textiles · PKR 1,000.00 · 2 Nov 2026",
        "PRQ-002 · PKR 1,000.00 · 10 Nov 2026 · approver User A",
      ].join("\n"),
    );
    expect(said(await ask("pending purchase requests"))).toMatch(
      /^2 purchase requests are waiting for approval:\nPRQ-003/,
    );
    expect(said(await ask("bills waiting for approval"))).toBe("No supplier bills are waiting for approval.");
  });

  it("lists only what the user is the assigned approver of: a request's approver decides its order", async () => {
    const approver = actor([...reading, "procurement.document.approve"]);
    expect(said(await ask("purchases waiting for my approval", approver))).toBe(
      [
        '2 purchase documents are waiting for your approval. Ask "approve PO-003" to decide one.',
        "PO-003 · Summit Textiles · PKR 1,000.00 · 2 Nov 2026",
        "PRQ-002 · PKR 1,000.00 · 10 Nov 2026",
      ].join("\n"),
    );
    expect(said(await ask("purchase orders waiting for my approval", approver))).toMatch(
      /^1 purchase order is waiting for your approval/,
    );
    expect(said(await ask("purchases waiting for my approval"))).toBe(
      "No purchase documents are waiting for you: approving purchases needs procurement.document.approve, which you don't have in this company.",
    );
  });
});

describe("one supplier's balance, ageing and statement (P5)", () => {
  it("says what is owed, how old it is and the oldest overdue bill", async () => {
    expect(said(await ask("balance of SUP-001"))).toBe(
      "The company owes Summit Textiles (SUP-001) PKR 650.00 as of 4 Dec 2026, on 2 unpaid bills (BILL-001 and BILL-002): not yet due PKR 250.00, 1–30 days overdue PKR 400.00. The oldest overdue is BILL-001, due 20 Nov 2026 (14 days overdue).",
    );
    expect(said(await ask("how much do we owe Summit Textiles?"))).toMatch(
      /^The company owes Summit Textiles \(SUP-001\) PKR 650\.00/,
    );
    expect(said(await ask("ageing for vendor SUP-001"))).toMatch(
      /^Ageing of what is owed to Summit Textiles \(SUP-001\) as of 4 Dec 2026: PKR 650\.00/,
    );
    expect(said(await ask("balance of supplier Quetta Foods"))).toBe(
      "Nothing is owed to Quetta Foods (SUP-003) as of 4 Dec 2026: they have no unpaid bills.",
    );
    expect(said(await ask("balance of supplier New Vendor"))).toMatch(
      /^New Vendor \(SUP-004\) has no account in Finance's payables yet/,
    );
  });

  it("writes a statement with the opening, each bill and payment, the running and closing balance", async () => {
    expect(said(await ask("statement of SUP-001"))).toBe(
      [
        "Statement of Summit Textiles (SUP-001), this calendar year to date (2026-01-01 to 2026-12-04): 2 movements.",
        "Opening balance owed: PKR 250.00",
        "6 Nov 2026 · Bill BILL-001 · +PKR 1,000.00 · owed PKR 1,250.00",
        "15 Nov 2026 · Payment PAY-001 · −PKR 600.00 · owed PKR 650.00",
        "Closing balance owed: PKR 650.00",
      ].join("\n"),
    );
  });

  it("says when the supplier can't be found, is ambiguous, or the user can't read payables", async () => {
    expect(said(await ask("balance of SUP-099"))).toBe(
      "I couldn't find supplier SUP-099. Check the code and ask again.",
    );
    expect(said(await ask("balance of supplier Summit"))).toBe(
      "Several suppliers match that name. Name the supplier by its code, such as SUP-001.",
    );
    expect(
      said(await ask("balance of SUP-001", actor(["procurement.document.read", "procurement.vendor.read"]))),
    ).toMatch(/needs finance\.subledger\.read, which you don't have in this company/);
  });
});

describe("requests the chat can only refuse, typed while another request is open", () => {
  it.each(["Create a credit note from SO-001", "Approve XYZ-001", "Return asset FA-0001 to the supplier"])(
    "%s is offered as a switch, not read as an answer",
    (typed) => {
      expect(recogniseRequest(typed)).toBe("answer that");
    },
  );
});
