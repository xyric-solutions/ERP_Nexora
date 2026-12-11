import { describe, expect, it, vi } from "vitest";
import type { AssistantAnswer } from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import { OperationalError } from "../../server/api/src/modules/shared/operational-transaction.js";
import { actionDefinition, type ActionSources } from "../../server/api/src/modules/assistant/actions/definitions.js";
import {
  confirmAction,
  continueAction,
  startAction,
  type ActionRuntime,
} from "../../server/api/src/modules/assistant/actions/engine.js";
import {
  matchActionRequest,
  matchDeriveRequest,
  matchMoveRequest,
} from "../../server/api/src/modules/assistant/actions/requests.js";
import { answerAssistantQuestion, type AssistantSources } from "../../server/api/src/modules/assistant/service.js";
import { MemoryActions } from "./assistant-action-memory.js";

/** Phase F3: documents made from existing ones, and moves the chat can't make yet. */
const company = "company-a";
const conversationId = "4c8e1f0a-5b2d-4e7a-9c3f-1a2b3c4d5e6f";
const actor = (permissions = ["sales.document.create", "sales.document.read"]): BankingActorContext =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId: "user-a", permissions },
  }) as unknown as BankingActorContext;

type Doc = { id: string; code: string; kind: string; state: string; version: number; customer: string };
const documents: Doc[] = [
  { id: "qtn-1", code: "QTN-001", kind: "quotation", state: "approved", version: 3, customer: "Lahore Traders" },
  { id: "qtn-15", code: "QTN-015", kind: "quotation", state: "draft", version: 1, customer: "Lahore Traders" },
  { id: "so-1", code: "SO-001", kind: "order", state: "approved", version: 5, customer: "Lahore Traders" },
  { id: "inv-1", code: "INV-001", kind: "invoice", state: "approved", version: 2, customer: "Lahore Traders" },
];

function salesSource(options: { exhausted?: string[]; changed?: boolean } = {}) {
  const sales = {
    lookups: vi.fn(async (_context: unknown, query: { kind: string; source_kind?: string; search: string }) => ({
      items:
        query.kind === "source"
          ? documents
              .filter(
                (doc) =>
                  doc.state === "approved" &&
                  doc.kind === query.source_kind &&
                  doc.code.toLowerCase().includes(query.search.toLowerCase()),
              )
              .map((doc) => ({ id: doc.id, code: doc.code, name: doc.customer, type: doc.kind, currency: "PKR" }))
          : query.kind === "warehouse"
            ? [{ id: "wh-2", code: "WH-2", name: "Karachi Store" }]
            : [],
      total: 0,
    })),
    get: vi.fn(async (_context: unknown, _company: string, id: string) => {
      if (id === "new-1")
        return {
          record: {
            id: "new-1",
            code: "SO-601",
            state: "draft",
            currency: "PKR",
            total_amount: "1462.50",
            customer_name: "Lahore Traders",
            source_id: "qtn-1",
            readiness: [],
          },
        };
      const doc = documents.find((entry) => entry.id === id)!;
      return { record: { ...doc, version: doc.version } };
    }),
    derive: vi.fn(async (_context: unknown, id: string, input: { kind: string; expected_version: number }) => {
      if (options.exhausted?.includes(id))
        throw new OperationalError(
          409,
          "SALES_SOURCE_EXHAUSTED",
          "No eligible unreserved source quantity remains for this action.",
        );
      if (options.changed && sales.derive.mock.calls.length > 1)
        throw new OperationalError(
          409,
          "STALE_VERSION",
          "The source changed. Reload before preparing a related draft.",
        );
      return {
        company_id: company,
        kind: input.kind,
        customer_id: "cus-1",
        currency: "PKR",
        source_id: id,
        lines: [
          { description: "Widget", quantity: "5.0000", unit_price: "200.00", source_line_id: "l1" },
          { description: "Gadget", quantity: "2", unit_price: "125.00", source_line_id: "l2" },
        ],
      };
    }),
    save: vi.fn(async () => ({ record: { id: "new-1" } })),
  };
  return { sales, sources: { sales } as unknown as ActionSources };
}

function runtimeFor(sources: ActionSources, context = actor()) {
  const store = new MemoryActions();
  const runtime: ActionRuntime = {
    action: { sources, context, company, today: async () => "2026-12-03" },
    owner: { tenantId: "tenant-a", companyId: company, userId: "user-a" },
    conversationId,
    store,
  };
  const reply = async (definitionId: string, ...answers: string[]) => {
    let last: AssistantAnswer | undefined;
    for (const answer of answers)
      last = await continueAction(
        runtime,
        actionDefinition(definitionId)!,
        (await store.open(runtime.owner, conversationId))!,
        answer,
      );
    return action(last!);
  };
  return { runtime, store, reply };
}

const action = (answer: AssistantAnswer) => {
  if (answer.status !== "action") throw new Error(`Expected an action, got ${JSON.stringify(answer)}`);
  return answer.action;
};
const derived = (question: string) => {
  const matched = matchDeriveRequest(question);
  return matched && "definition" in matched ? { id: matched.definition.id, fields: matched.request.fields } : matched;
};

describe("derive phrasing (F3)", () => {
  it.each([
    ["Create a sales order from QTN-001", "sales-order.derive", "QTN-001"],
    ["convert quotation qtn-001 into an order", "sales-order.derive", "QTN-001"],
    ["Turn QTN-001 to a sales order", "sales-order.derive", "QTN-001"],
    ["Invoice SO-001", "sales-invoice.derive", "SO-001"],
    ["make an invoice against SO-001", "sales-invoice.derive", "SO-001"],
    ["Deliver SO-001", "sales-delivery.derive", "SO-001"],
    ["Create a delivery note from INV-001", "sales-delivery.derive", "INV-001"],
    ["Raise a credit note against INV-001", "sales-credit.derive", "INV-001"],
    ["Return DLV-001", "sales-return.derive", "DLV-001"],
    ["Create a purchase order from PRQ-001", "purchase-order.create", "PRQ-001"],
    ["Convert RFQ-001 to a PO", "purchase-order.create", "RFQ-001"],
    // Phase P (P2): every purchase chain.
    ["Create a goods receipt from PO-001", "goods-receipt.create", "PO-001"],
    ["Receive the goods for PO-001", "goods-receipt.create", "PO-001"],
    ["Bill PO-001", "supplier-bill.create", "PO-001"],
    ["Create a bill from GRN-001", "supplier-bill.create", "GRN-001"],
    ["Create an RFQ from PRQ-001", "purchase-quotation.create", "PRQ-001"],
    ["Pay BILL-001", "supplier-payment.create", "BILL-001"],
  ])("%s starts %s from %s", (question, id, source) => {
    expect(derived(question)).toEqual({ id, fields: { source } });
  });

  it("leaves paying anything but a supplier bill to other requests", () => {
    expect(derived("Pay INV-001")).toBeUndefined();
    expect(derived("Pay SO-001")).toBeUndefined();
  });

  it("says when a document can't be made from that kind, and what can", () => {
    expect(derived("Create a credit note from SO-001")).toEqual({
      message:
        "A credit note can't be made from a sales order. From SO-001 Nexora can make a sales invoice or a delivery.",
    });
    expect(derived("Create a sales order from SR-001")).toEqual({
      message: "A sales order can't be made from a sales return. Nothing is made from a sales return in Nexora.",
    });
  });

  it("leaves other requests alone", () => {
    expect(derived("Create a sales order")).toBeUndefined();
    expect(derived("Show QTN-001")).toBeUndefined();
    expect(derived("Create an order from XYZ-1234")).toBeUndefined();
    expect(matchActionRequest("Create a sales order")?.definition.id).toBe("sales-order.create");
  });

  it("says plainly which moves the chat can't make yet, and leaves bank transfers to banking", () => {
    // Phase FA (FA3): an asset transfer is drafted in the chat now (an asset event), so it isn't refused here.
    expect(matchMoveRequest("Transfer asset FA-0001 to the Lahore office")).toBeUndefined();
    // Phase H (H3): transfers and promotions are HR movement requests the chat now makes.
    expect(matchMoveRequest("Promote employee EMP-0012")).toBeUndefined();
    // Phase FL (FL2): a vehicle's driver is changed in the chat now (a Fleet step), so it isn't refused here.
    expect(matchMoveRequest("Reassign vehicle LEA-1234 to another driver")).toBeUndefined();
    // Phase I (I3): stock moved between warehouses starts a stock transfer instead.
    expect(matchMoveRequest("Move stock from WH-1 to WH-2")).toBeUndefined();
    expect(matchMoveRequest("Transfer 1,000 from one bank account to another")).toBeUndefined();
    expect(matchMoveRequest("Show asset transfers")).toBeUndefined();
  });
});

describe("a sales document made from an approved one (F3)", () => {
  it("prefills the order from the quotation, asks only the date, and saves the module's own draft", async () => {
    const { sales, sources } = salesSource();
    const { runtime, reply } = runtimeFor(sources);
    const started = action(
      await startAction(runtime, actionDefinition("sales-order.derive")!, { fields: { source: "QTN-001" } }),
    );
    expect(started.prompt).toBe("What is the sales order date?");
    const review = await reply("sales-order.derive", "today");
    expect(review.prompt).toMatch(/^Only what is still open on the source is copied, as the Sales screen does/);
    expect(review.summary).toEqual([
      { field: "Made from", value: "QTN-001 · Lahore Traders" },
      { field: "Date", value: "3 Dec 2026" },
      { field: "Items", value: "Widget × 5 · Gadget × 2" },
      { field: "Value before tax", value: "PKR 1,250" },
    ]);
    const done = await confirmAction(runtime, actionDefinition("sales-order.derive")!, review.id, review.version);
    expect(done).toMatchObject({
      state: "completed",
      result: { source: "sales-order", record_id: "new-1", label: "SO-601" },
    });
    expect(sales.derive).toHaveBeenLastCalledWith(expect.anything(), "qtn-1", {
      company_id: company,
      expected_version: 3,
      kind: "order",
      document_date: "2026-12-03",
    });
    expect(sales.save).toHaveBeenCalledWith(
      expect.anything(),
      null,
      expect.objectContaining({ kind: "order", source_id: "qtn-1" }),
      expect.stringMatching(/^assistant-action-/),
      expect.any(String),
    );
  });

  it("asks for the source when none is named, offering only approved ones of the right kind", async () => {
    const { sources } = salesSource();
    const { runtime, reply } = runtimeFor(sources);
    const started = action(await startAction(runtime, actionDefinition("sales-order.derive")!, {}));
    expect(started.prompt).toBe("Which approved quotation is it from? Type its code.");
    expect(started.choices).toEqual([{ label: "QTN-001 · Lahore Traders", value: "qtn-1" }]);
    // A draft quotation is not offered and not found.
    expect((await reply("sales-order.derive", "QTN-015")).note).toBe(
      'I couldn\'t find an approved quotation matching "QTN-015". If it is still a draft, have it approved first.',
    );
  });

  it("says when everything on the source is already invoiced, before anything else is asked", async () => {
    const { sources } = salesSource({ exhausted: ["so-1"] });
    const { runtime } = runtimeFor(sources);
    const started = action(
      await startAction(runtime, actionDefinition("sales-invoice.derive")!, { fields: { source: "SO-001" } }),
    );
    expect(started.note).toBe(
      "Made from: Everything on SO-001 has already been invoiced, so there is nothing left to put on a new sales invoice.",
    );
    expect(started.prompt).toBe("Which approved sales order is it from? Type its code.");
  });

  it("asks a delivery's warehouse, skippable to keep the source's", async () => {
    const { sales, sources } = salesSource();
    const kept = runtimeFor(sources);
    await startAction(kept.runtime, actionDefinition("sales-delivery.derive")!, { fields: { source: "SO-001" } });
    const warehouse = await kept.reply("sales-delivery.derive", "today");
    expect(warehouse).toMatchObject({
      prompt: "Which warehouse does it ship from? Skip to use the source's warehouse.",
      skippable: true,
    });
    const review = await kept.reply("sales-delivery.derive", "skip");
    expect(review.summary).toContainEqual({ field: "Warehouse", value: "The source's warehouse" });
    await confirmAction(kept.runtime, actionDefinition("sales-delivery.derive")!, review.id, review.version);
    expect(sales.derive).toHaveBeenLastCalledWith(
      expect.anything(),
      "so-1",
      expect.not.objectContaining({ warehouse_id: expect.anything() }),
    );
    const chosen = runtimeFor(sources);
    await startAction(chosen.runtime, actionDefinition("sales-delivery.derive")!, { fields: { source: "SO-001" } });
    const other = await chosen.reply("sales-delivery.derive", "today", "WH-2");
    await confirmAction(chosen.runtime, actionDefinition("sales-delivery.derive")!, other.id, other.version);
    expect(sales.derive).toHaveBeenLastCalledWith(
      expect.anything(),
      "so-1",
      expect.objectContaining({ warehouse_id: "wh-2", kind: "delivery" }),
    );
  });

  it("reports a source changed since the summary, saving nothing", async () => {
    const { sales, sources } = salesSource({ changed: true });
    const { runtime, reply } = runtimeFor(sources);
    await startAction(runtime, actionDefinition("sales-credit.derive")!, { fields: { source: "INV-001" } });
    const review = await reply("sales-credit.derive", "today");
    const failed = await confirmAction(runtime, actionDefinition("sales-credit.derive")!, review.id, review.version);
    expect(failed.state).toBe("failed");
    expect(failed.message).toMatch(/The source changed\. Reload before preparing a related draft\./);
    expect(sales.save).not.toHaveBeenCalled();
  });

  it("is refused without permission to create sales documents", async () => {
    const { sources } = salesSource();
    const { runtime } = runtimeFor(sources, actor(["sales.document.read"]));
    expect(await startAction(runtime, actionDefinition("sales-return.derive")!, {})).toMatchObject({
      status: "help",
      message: /^You don't have permission to create sales returns/,
    });
  });
});

describe("routing (F3)", () => {
  const ask = (question: string, actions?: AssistantSources["actions"]) =>
    answerAssistantQuestion({ ...(actions ? { actions } : {}) } as unknown as AssistantSources, actor(), {
      company_id: company,
      question,
    });

  it("starts the derived document with its source, and says so without stored conversations", async () => {
    const start = vi.fn(async () => ({ status: "help" as const, message: "ok", links: [] }));
    await ask("Convert QTN-001 into a sales order", { start });
    expect(start).toHaveBeenCalledWith("Convert QTN-001 into a sales order", "sales-order.derive", {
      fields: { source: "QTN-001" },
    });
    expect(await ask("Invoice SO-001")).toEqual({
      status: "help",
      message: "I can make a sales invoice from SO-001 from a saved conversation, for a user who is not impersonating.",
      links: [],
    });
    // Phase FA (FA3): an asset transfer is a new asset event, started like any other request.
    expect(await ask("Transfer asset FA-0001 to Lahore")).toMatchObject({
      status: "help",
      message: "I can start an asset transfer from a saved conversation, for a user who is not impersonating.",
    });
  });
});
