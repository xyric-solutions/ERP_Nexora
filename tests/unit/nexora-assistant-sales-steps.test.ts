import { describe, expect, it } from "vitest";
import {
  salesActionSchema,
  salesDocumentInputSchema,
  type AssistantAnswer,
  type SalesDocument,
  type SalesKind,
} from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import type { ActionSources } from "../../server/api/src/modules/assistant/actions/definitions.js";
import {
  confirmAction,
  continueAction,
  resumeRecord,
  startAction,
  type ActionRuntime,
} from "../../server/api/src/modules/assistant/actions/engine.js";
import {
  matchActionRequest,
  matchResumeRequest,
  matchStepRequest,
} from "../../server/api/src/modules/assistant/actions/requests.js";
import { MemoryActions } from "./assistant-action-memory.js";

/**
 * Phase S (S1): the commercial steps on sales documents. Quotations and recurring bills go to a
 * named reviewer (maker-checker); orders, deliveries, invoices, returns and credit notes are
 * confirmed by their creator; reset to draft, cancel, and pause or resume a recurring bill. The
 * fake mirrors sales/actions.ts and the cancellation guards of the sales migrations.
 */
const company = "company-a";
const conversationId = "7d1e2f3a-4b5c-4d6e-8f7a-9b0c1d2e3f95";
const everything = [
  "sales.document.read",
  "sales.document.create",
  "sales.document.approve",
  "finance.subledger.read",
  "finance.subledger.manage",
  "finance.subledger.approve",
  "finance.subledger.post",
  "inventory.stock.read",
  "inventory.stock.manage",
  "inventory.stock.approve",
  "inventory.stock.post",
];
const actor = (userId = "maker", granted = everything): BankingActorContext =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId, permissions: granted },
  }) as unknown as BankingActorContext;
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });
const names: Record<string, string> = { maker: "Maya Maker", checker: "Chris Checker", poster: "Pat Poster" };

type Doc = SalesDocument & { downstreamOf?: string };
function doc(kind: SalesKind, code: string, state: SalesDocument["state"], extra: Partial<Doc> = {}): Doc {
  return {
    id: `id-${code}`,
    code,
    kind,
    company_id: company,
    customer_id: kind === "recurring" ? null : "cus-1",
    customer_code: kind === "recurring" ? null : "CUS-001",
    customer_name: kind === "recurring" ? null : "Lahore Traders",
    recurring_customers: kind === "recurring" ? [{ id: "cus-1", code: "CUS-001", name: "Lahore Traders" }] : [],
    source_id: null,
    template_id: null,
    billing_period: null,
    document_date: "2026-12-01",
    due_date: null,
    valid_until: null,
    currency: "PKR",
    project_id: "prj-1",
    location_id: "loc-1",
    warehouse_id: null,
    approver_id: null,
    payment_term: null,
    reference: "",
    notes: "",
    no_tax_reason: "",
    discount_amount: "0",
    recurrence:
      kind === "recurring"
        ? { enabled: true, frequency: "monthly", start_date: "2026-12-01", end_date: null, customer_ids: ["cus-1"] }
        : null,
    version: 1,
    state,
    maker_id: "maker",
    lines: [
      {
        id: "line-1",
        source_line_id: null,
        template_line_id: null,
        product_id: "prd-1",
        description: "LED panel",
        quantity: "2",
        unit_price: "1500",
        discount_amount: "0",
        tax_definition_id: null,
        dimensions: {},
      },
    ] as unknown as SalesDocument["lines"],
    net_amount: "3000",
    tax_amount: "0",
    total_amount: "3000",
    decimal_places: 2,
    base_currency: "PKR",
    exchange_rate_id: null,
    exchange_rate: "1",
    exchange_rate_date: null,
    readiness: [],
    created_at: "2026-12-01T10:00:00Z",
    updated_at: "2026-12-01T10:00:00Z",
    project_name: "PRJ-001 · Head office",
    location_name: "LOC-001 · Lahore",
    warehouse_name: null,
    source_code: null,
    source_kind: null,
    maker_name: names.maker!,
    approver_name: null,
    posting_state: "unprepared",
    stock_operation_id: null,
    financial_operation_id: null,
    subledger_item_id: null,
    outstanding: null,
    ...extra,
  } as Doc;
}

/** The sales module in memory, with the rules of changeSalesState and the cancellation guards. */
function fakeSales() {
  const docs: Doc[] = [
    doc("quotation", "QTN-001", "draft"),
    doc("quotation", "QTN-002", "approved"),
    doc("quotation", "QTN-003", "cancelled"),
    doc("order", "SO-001", "draft"),
    doc("order", "SO-002", "approved"),
    doc("order", "SO-003", "draft", { maker_id: "checker", maker_name: names.checker! }),
    doc("delivery", "DLV-001", "approved", {
      source_id: "id-SO-002",
      warehouse_id: "wh-1",
      stock_operation_id: "stk-1",
      posting_state: "posted",
    }),
    doc("invoice", "INV-001", "draft"),
    doc("invoice", "INV-002", "approved", {
      financial_operation_id: "op-1",
      posting_state: "posted",
      subledger_item_id: "item-1",
      outstanding: "3000",
    }),
    doc("recurring", "RB-001", "approved"),
    doc("invoice", "INV-003", "approved"),
    doc("delivery", "DLV-002", "approved", { warehouse_id: "wh-1" }),
  ];
  /** Finance's receivable operations and Stock's movements, with their maker-checker rules. */
  const operations: {
    id: string;
    code: string;
    side: "finance" | "stock";
    doc: string;
    state: string;
    version: number;
    maker_id: string;
    approver_id: string | null;
    date?: string;
  }[] = [];
  const sync = (op: (typeof operations)[number]) => {
    const item = byId(op.doc);
    if (op.side === "finance") item.financial_operation_id = op.id;
    else item.stock_operation_id = op.state === "cancelled" ? null : op.id;
    item.posting_state = (op.state === "cancelled" ? "unprepared" : op.state) as Doc["posting_state"];
  };
  const operate =
    (side: "finance" | "stock") =>
    async (
      context: BankingActorContext,
      id: string,
      raw: { action: string; expected_version: number; reason: string },
      key: string,
    ) => {
      if (keys.has(key)) return keys.get(key);
      const op = operations.find((item) => item.id === id && item.side === side)!;
      if (op.version !== raw.expected_version) throw fail(409, "The operation changed. Refresh before acting.");
      const me = context.actor.userId;
      const area = side === "finance" ? "finance.subledger" : "inventory.stock";
      const permission =
        raw.action === "post"
          ? `${area}.post`
          : ["approve", "reject"].includes(raw.action)
            ? `${area}.approve`
            : `${area}.manage`;
      if (!context.actor.permissions.includes(permission)) throw fail(403, "Permission denied.");
      if (["submit", "cancel"].includes(raw.action) && me !== op.maker_id)
        throw fail(403, "Only the maker can submit an eligible draft.");
      if (["approve", "reject"].includes(raw.action) && me === op.maker_id)
        throw fail(403, "An independent approver must decide a submitted operation.");
      if (side === "stock" && raw.action === "post" && me === op.maker_id)
        throw fail(403, "An independent authorized user must review or post this stock movement.");
      const from: Record<string, string[]> = {
        submit: ["draft", "rejected"],
        approve: ["submitted"],
        reject: ["submitted", "approved"],
        post: ["approved"],
        cancel: ["draft", "rejected"],
      };
      if (!from[raw.action]!.includes(op.state)) throw fail(409, "Not at the required stage.");
      op.state = { submit: "submitted", approve: "approved", reject: "rejected", post: "posted", cancel: "cancelled" }[
        raw.action
      ]!;
      op.approver_id = raw.action === "approve" ? me : op.approver_id;
      op.version += 1;
      calls.push({ [side]: raw.action, code: op.code, by: me, reason: raw.reason });
      sync(op);
      keys.set(key, { ...op });
      return { ...op };
    };
  const prepare =
    (side: "finance" | "stock") =>
    async (
      context: BankingActorContext,
      id: string,
      raw: { expected_version: number; reason: string; date?: string },
      key: string,
    ) => {
      if (keys.has(key)) return keys.get(key);
      const item = byId(id);
      if (item.version !== raw.expected_version) throw fail(409, "The Sales document changed.");
      if (item.state !== "approved") throw fail(409, "Prepare from an approved document.");
      if (side === "finance" ? item.financial_operation_id : item.stock_operation_id)
        throw fail(409, "Already prepared.");
      const op = {
        id: `op-${operations.length + 1}`,
        code: side === "finance" ? `ARI-00${operations.length + 1}` : `STK-90${operations.length + 1}`,
        side,
        doc: id,
        state: "draft",
        version: 1,
        maker_id: context.actor.userId,
        approver_id: null,
        ...(raw.date ? { date: raw.date } : {}),
      };
      operations.push(op);
      calls.push({
        prepare: side,
        code: item.code,
        by: context.actor.userId,
        reason: raw.reason,
        ...(raw.date ? { date: raw.date } : {}),
      });
      sync(op);
      keys.set(key, { ...op });
      return { ...op };
    };
  const calls: Record<string, unknown>[] = [];
  const keys = new Map<string, unknown>();
  const byId = (id: string) => docs.find((item) => item.id === id)!;
  const detail = (item: Doc) => ({
    record: { ...item },
    events: [],
    linked: docs
      .filter((other) => other.source_id === item.id || other.template_id === item.id || other.id === item.source_id)
      .map((other) => ({ id: other.id, code: other.code, kind: other.kind, state: other.state })),
  });
  const sales = {
    list: async (_context: BankingActorContext, query: { kind: string; search: string }, exact?: string) => {
      const items = docs.filter(
        (item) =>
          item.kind === query.kind && (exact ? item.code.toLowerCase() === exact : item.code.includes(query.search)),
      );
      return { items: items.map((item) => ({ ...item })), total: items.length };
    },
    get: async (_context: BankingActorContext, _company: string, id: string) => detail(byId(id)),
    lookups: async (context: BankingActorContext, query: { kind: string; search: string }) => ({
      items:
        query.kind === "approver"
          ? ["checker", "poster"]
              .filter((user) => user !== context.actor.userId)
              .filter((user) => names[user]!.toLowerCase().includes(query.search.toLowerCase()))
              .map((user) => ({ id: user, code: user, name: names[user]! }))
          : [],
      total: 0,
    }),
    derive: async () => {
      throw new Error("not used");
    },
    save: async (context: BankingActorContext, id: string | null, raw: unknown, key: string) => {
      if (keys.has(key)) return keys.get(key);
      const input = salesDocumentInputSchema.parse(raw);
      const item = byId(id!);
      if (input.expected_version !== item.version) throw fail(409, "The commercial record changed. Reload.");
      if (input.approver_id && (input.approver_id === item.maker_id || !["quotation", "recurring"].includes(item.kind)))
        throw fail(
          422,
          "Choose an eligible independent commercial reviewer, or use the explicit creator-approval path.",
        );
      calls.push({ save: item.code, approver: input.approver_id, by: context.actor.userId });
      item.approver_id = input.approver_id;
      item.approver_name = input.approver_id ? names[input.approver_id]! : null;
      item.version += 1;
      const result = detail(item);
      keys.set(key, result);
      return result;
    },
    action: async (context: BankingActorContext, id: string, raw: unknown, key: string) => {
      if (keys.has(key)) return keys.get(key);
      const input = salesActionSchema.parse(raw);
      const item = byId(id);
      if (item.version !== input.expected_version)
        throw fail(409, "The commercial record changed. Reload before acting.");
      const me = context.actor.userId;
      const maker = item.maker_id === me,
        named = item.approver_id === me;
      const review = input.action === "reject" || (input.action === "approve" && item.state === "submitted");
      if (!context.actor.permissions.includes(review ? "sales.document.approve" : "sales.document.create"))
        throw fail(403, "The required current commercial authority is missing.");
      if (review ? !named : !maker)
        throw fail(403, "This action belongs to the document's creator or assigned reviewer.");
      let state = item.state;
      if (input.action === "submit") {
        if (!["draft", "rejected"].includes(state) || !item.approver_id)
          throw fail(409, "Submit a draft with its named reviewer.");
        state = "submitted";
      } else if (input.action === "approve") {
        if (!((state === "submitted" && named) || (state === "draft" && !item.approver_id)))
          throw fail(409, "This commercial document is not ready for its approval path.");
        state = "approved";
      } else if (input.action === "reject") {
        if (state !== "submitted") throw fail(409, "Only a submitted commercial document can be rejected.");
        state = "rejected";
      } else if (input.action === "pause" || input.action === "resume") {
        if (
          state !== "approved" ||
          item.kind !== "recurring" ||
          item.recurrence!.enabled === (input.action === "resume")
        )
          throw fail(409, "Choose the applicable recurring-template enablement action.");
        item.recurrence = { ...item.recurrence!, enabled: input.action === "resume" };
      } else if (input.action === "revise") {
        if (
          !["submitted", "rejected"].includes(state) &&
          !(state === "approved" && ["quotation", "recurring"].includes(item.kind))
        )
          throw fail(409, "This commercial document cannot be revised in its current state.");
        state = "draft";
      } else {
        if (state === "cancelled") throw fail(409, "This commercial record is already cancelled.");
        if (state === "approved" && docs.some((other) => other.source_id === item.id && other.state !== "cancelled"))
          throw fail(409, "Resolve retained downstream documents before correcting this source");
        if (state === "approved" && item.stock_operation_id)
          throw fail(409, "Cancel or reverse the linked stock operation first");
        if (state === "approved" && item.posting_state === "posted")
          throw fail(409, "Cancel or reverse linked accounting before commercial cancellation");
        state = "cancelled";
      }
      calls.push({ action: input.action, code: item.code, by: me, reason: input.reason });
      item.state = state;
      item.version += 1;
      const result = detail(item);
      keys.set(key, result);
      return result;
    },
  };
  Object.assign(sales, { prepareAccounting: prepare("finance"), prepareStock: prepare("stock") });
  const subledger = {
    workspace: async (_context: BankingActorContext, query: { sales_document_id?: string }) => ({
      operations: operations
        .filter((op) => op.side === "finance" && op.doc === query.sales_document_id)
        .map((op) => ({ ...op })),
    }),
    action: operate("finance"),
  };
  const stock = {
    get: async (_context: BankingActorContext, _company: string, id: string) => ({
      ...operations.find((op) => op.id === id)!,
    }),
    action: operate("stock"),
  };
  return {
    sales,
    subledger,
    stock,
    docs,
    calls,
    operations,
    byCode: (code: string) => docs.find((item) => item.code === code)!,
  };
}
type Fake = ReturnType<typeof fakeSales>;

const stores = new WeakMap<object, MemoryActions>();
function runtimeFor(fake: Fake, context = actor()): ActionRuntime {
  if (!stores.has(fake.sales)) stores.set(fake.sales, new MemoryActions());
  return {
    action: {
      sources: { sales: fake.sales, subledger: fake.subledger, stock: fake.stock } as unknown as ActionSources,
      context,
      company,
      today: async () => "2026-12-04",
    },
    owner: { tenantId: "tenant-a", companyId: company, userId: context.actor.userId },
    conversationId,
    store: stores.get(fake.sales)!,
  };
}
const action = (answer: AssistantAnswer) => {
  if (answer.status !== "action") throw new Error(`Expected an action, got ${JSON.stringify(answer)}`);
  return answer.action;
};
const help = (answer: AssistantAnswer) => {
  if (answer.status !== "help") throw new Error(`Expected help, got ${JSON.stringify(answer)}`);
  return answer;
};
function recognise(text: string) {
  const step = matchStepRequest(text);
  if (step && "definition" in step) return step;
  const made = matchActionRequest(text);
  if (made?.request) return { definition: made.definition, request: made.request };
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
async function run(runtime: ActionRuntime, text: string, replies: string[] = []) {
  const started = await say(runtime, text, replies);
  const pending = action(started.answer);
  expect(pending.state, JSON.stringify(pending)).toBe("awaiting_confirmation");
  const done = await confirmAction(runtime, started.definition, pending.id, pending.version);
  expect(done.state, JSON.stringify(done.result ?? done)).toBe("completed");
  return { ...started, pending, done };
}
const refusal = async (runtime: ActionRuntime, text: string) => {
  const found = recognise(text);
  return help(await startAction(runtime, found.definition, found.request)).message;
};
const maker = (fake: Fake) => runtimeFor(fake, actor("maker"));
const checker = (fake: Fake) => runtimeFor(fake, actor("checker"));

describe("sales step phrasing (S1)", () => {
  it.each([
    ["approve QTN-001", "quotation.approve"],
    ["approve quotation QTN-001", "quotation.approve"],
    ["submit quotation QTN-001 for approval", "quotation.submit"],
    ["activate QTN-001", "quotation.submit"],
    ["reject QTN-001 because the prices are wrong", "quotation.reject"],
    ["confirm sales order SO-001", "sales-order.approve"],
    ["approve SO-001", "sales-order.approve"],
    ["confirm delivery DLV-001", "sales-delivery.approve"],
    ["approve invoice INV-001", "sales-invoice.approve"],
    ["approve credit note SCN-001", "sales-credit.approve"],
    ["confirm SR-001", "sales-return.approve"],
    ["reset quotation QTN-002 to draft", "quotation.revise"],
    ["revise QTN-002", "quotation.revise"],
    ["cancel DLV-001 because the address was wrong", "sales-delivery.cancel"],
    ["void invoice INV-001", "sales-invoice.cancel"],
    ["delete SO-001", "sales-order.cancel"],
    ["pause recurring bill RB-001", "recurring-bill.pause"],
    ["resume RB-001", "recurring-bill.resume"],
    ["submit RB-001", "recurring-bill.submit"],
  ])("%s → %s", (text, id) => {
    const found = matchStepRequest(text);
    expect(found && "definition" in found ? found.definition.id : found).toBe(id);
  });

  it("keeps a reason given with the request", () => {
    const found = matchStepRequest("cancel DLV-001 because the address was wrong");
    expect(found && "definition" in found ? found.request.fields : undefined).toEqual({
      reason: "the address was wrong",
    });
  });

  it("says plainly what the module has no step for", () => {
    const message = (text: string) => {
      const found = matchStepRequest(text);
      return found && "message" in found ? found.message : "";
    };
    expect(message("submit SO-001 for approval")).toBe(
      'A sales order has no reviewer in Sales: whoever created it confirms it. Ask "confirm order SO-001".',
    );
    expect(message("submit invoice INV-004")).toContain(
      "its accounting is then approved and posted separately in Finance",
    );
    expect(message("reject DLV-002")).toContain("can't be rejected");
    expect(message("pause SO-001")).toContain("Only a recurring bill can be paused");
  });

  it("continues a sales document by its code, and resumes only a recurring bill", () => {
    expect(matchResumeRequest("continue QTN-001")).toEqual({ record: "quotation", identifier: "QTN-001" });
    expect(matchResumeRequest("what's next for INV-002")).toEqual({ record: "sales-invoice", identifier: "INV-002" });
    expect(matchResumeRequest("resume SO-001")).toEqual({ record: "sales-order", identifier: "SO-001" });
    expect(matchResumeRequest("resume RB-001")).toBeUndefined();
  });
});

describe("quotation maker-checker (S1)", () => {
  it("submits to a named reviewer, refuses the maker's own approval naming the reviewer, and the reviewer approves", async () => {
    const fake = fakeSales();
    const started = await say(maker(fake), "submit quotation QTN-001");
    expect(action(started.answer).prompt).toContain("Who should review and approve it?");
    const { done, pending } = await run(maker(fake), "submit quotation QTN-001", ["Chris"]);
    expect(JSON.stringify(pending.summary)).toContain("Chris Checker");
    expect(pending.prompt).toContain("you can't approve your own submission");
    expect(done.message).toContain("Submitted quotation QTN-001");
    expect(done.message).toContain("It is waiting for Chris Checker to approve or reject it.");
    expect(fake.byCode("QTN-001")).toMatchObject({ state: "submitted", approver_id: "checker" });
    expect(fake.calls).toContainEqual({ save: "QTN-001", approver: "checker", by: "maker" });
    expect(fake.calls).toContainEqual({
      action: "submit",
      code: "QTN-001",
      by: "maker",
      reason: "Submitted for approval from the Nexora assistant.",
    });
    expect(await refusal(maker(fake), "approve QTN-001")).toContain(
      "QTN-001 is waiting for Chris Checker: only the named reviewer can approve it (Sales' maker-checker rule).",
    );
    const approved = await run(checker(fake), "approve QTN-001", ["skip"]);
    expect(approved.done.message).toContain("Approved quotation QTN-001");
    expect(approved.done.message).toContain('Next: ask "create a sales order from QTN-001".');
    expect(fake.byCode("QTN-001").state).toBe("approved");
  });

  it("rejects with a reason, and the maker resubmits to the same reviewer", async () => {
    const fake = fakeSales();
    await run(maker(fake), "submit QTN-001", ["Chris Checker"]);
    expect(await refusal(checker(fake), "reject QTN-001").catch(() => "asked")).toBeDefined();
    await run(checker(fake), "reject QTN-001 because the discount is too high");
    expect(fake.calls.at(-1)).toMatchObject({ action: "reject", reason: "the discount is too high" });
    expect(fake.byCode("QTN-001").state).toBe("rejected");
    const again = await run(maker(fake), "submit QTN-001", ["Chris Checker"]);
    expect(again.done.message).toContain("Submitted quotation QTN-001");
    expect(fake.calls.filter((call) => call.save)).toHaveLength(1);
  });

  it("asks why it is rejected and refuses a reason that is too short", async () => {
    const fake = fakeSales();
    await run(maker(fake), "submit QTN-001", ["Chris Checker"]);
    const asked = await say(checker(fake), "reject QTN-001", ["ok"]);
    expect(action(asked.answer).note).toContain("3 to 500 characters");
  });

  it("offers the next steps on the record as buttons when it is continued", async () => {
    const fake = fakeSales();
    const answer = help(await resumeRecord(maker(fake), "quotation", "QTN-001"));
    expect(answer.message).toContain("QTN-001 · Lahore Traders is a draft");
    expect(answer.choices?.map((choice) => choice.value)).toEqual([
      "submit quotation QTN-001",
      "approve quotation QTN-001",
    ]);
  });

  it("resets an approved quotation to draft, but not one an order was made from", async () => {
    const fake = fakeSales();
    await run(maker(fake), "reset quotation QTN-002 to draft", ["skip"]);
    expect(fake.byCode("QTN-002").state).toBe("draft");
    fake.docs.push(doc("order", "SO-009", "approved", { source_id: "id-QTN-002" }));
    fake.byCode("QTN-002").state = "approved";
    expect(await refusal(maker(fake), "revise QTN-002")).toBe(
      "SO-009 (approved) was made from QTN-002: cancel it first.",
    );
  });
});

describe("creator-confirmed documents (S1)", () => {
  it("lets the creator confirm an order, and names the creator to anyone else", async () => {
    const fake = fakeSales();
    const { pending, done } = await run(maker(fake), "confirm sales order SO-001", ["skip"]);
    expect(pending.prompt).toContain("Confirming makes the order final in Sales");
    expect(done.message).toContain("Confirmed sales order SO-001");
    expect(done.message).toContain('Next: ask "create a delivery from SO-001" or "create an invoice from SO-001".');
    expect(fake.byCode("SO-001").state).toBe("approved");
    expect(await refusal(maker(fake), "confirm SO-003")).toBe(
      "Only Chris Checker, who created SO-003, can confirm it.",
    );
  });

  it("approves an invoice and says its accounting comes next", async () => {
    const fake = fakeSales();
    const { pending, done } = await run(maker(fake), "approve invoice INV-001", ["skip"]);
    expect(pending.prompt).toContain("its receivable is prepared, approved and posted through Finance next");
    expect(done.message).toContain(
      "INV-001's accounting isn't prepared yet: ask \"prepare accounting for sales invoice INV-001\".",
    );
    expect(done.offers?.map((offer) => offer.label)).toEqual(["Prepare accounting"]);
  });

  it("refuses to reset an approved order to draft", async () => {
    const fake = fakeSales();
    expect(await refusal(maker(fake), "reset SO-002 to draft")).toBe(
      "SO-002 is approved, so I can't revise it. From here it can be: cancel.",
    );
  });
});

describe("cancelling (S1)", () => {
  it("cancels a draft with a reason, and refuses what something depends on", async () => {
    const fake = fakeSales();
    await run(maker(fake), "cancel SO-001 because the customer withdrew");
    expect(fake.byCode("SO-001").state).toBe("cancelled");
    expect(await refusal(maker(fake), "cancel SO-002")).toBe(
      "DLV-001 (approved) was made from SO-002: cancel it first.",
    );
    expect(await refusal(maker(fake), "cancel DLV-001")).toBe(
      "DLV-001's stock movement is posted: it must be cancelled or reversed in Stock first.",
    );
    expect(await refusal(maker(fake), "cancel INV-002")).toBe(
      "INV-002's accounting is posted: it must be reversed in Finance first.",
    );
  });

  it("never suggests a cancel the record already blocks when it is continued", async () => {
    const fake = fakeSales();
    const posted = help(await resumeRecord(maker(fake), "sales-invoice", "INV-002"));
    expect(posted.message).toContain("Its receivable is posted");
    expect(posted.message).not.toContain("To cancel it");
    const draft = help(
      await resumeRecord(
        runtimeFor(fake, actor("maker", ["sales.document.read", "sales.document.create"])),
        "sales-order",
        "SO-001",
      ),
    );
    expect(draft.choices?.map((choice) => choice.label)).toEqual(["Confirm order"]);
  });

  it("says a cancelled document has nothing more to do", async () => {
    const fake = fakeSales();
    const message = await refusal(maker(fake), "approve QTN-003");
    expect(message).toContain("QTN-003");
    expect(message).toContain("cancelled");
  });
});

describe("recurring bills (S1)", () => {
  it("pauses and resumes a template", async () => {
    const fake = fakeSales();
    const paused = await run(maker(fake), "pause recurring bill RB-001", ["skip"]);
    expect(paused.pending.prompt).toContain("No invoices are made from it while it is paused.");
    expect(fake.byCode("RB-001").recurrence?.enabled).toBe(false);
    expect(paused.done.message).toContain('It is paused: ask "resume recurring bill RB-001"');
    expect(await refusal(maker(fake), "pause RB-001")).toBe("RB-001 is already paused.");
    await run(maker(fake), "resume RB-001", ["skip"]);
    expect(fake.byCode("RB-001").recurrence?.enabled).toBe(true);
  });
});

describe("permissions (S1)", () => {
  it("refuses a user without sales access before anything is asked", async () => {
    const fake = fakeSales();
    const message = await refusal(runtimeFor(fake, actor("reader", [])), "approve QTN-001");
    expect(message).toContain("permission");
  });

  it("refuses a reviewer without the approve permission", async () => {
    const fake = fakeSales();
    await run(maker(fake), "submit QTN-001", ["Chris Checker"]);
    expect(await refusal(runtimeFor(fake, actor("checker", ["sales.document.read"])), "approve QTN-001")).toBe(
      "It needs the sales.document.approve permission.",
    );
  });
});

const poster = (fake: Fake) => runtimeFor(fake, actor("poster"));

describe("posting phrasing (S2)", () => {
  it.each([
    ["prepare accounting for INV-003", "sales-invoice.prepare"],
    ["prepare accounting for sales invoice INV-003", "sales-invoice.prepare"],
    ["submit accounting for INV-003", "sales-invoice.submit-posting"],
    ["approve the accounting of INV-003", "sales-invoice.approve-posting"],
    ["reject accounting for INV-003 because the rate is wrong", "sales-invoice.reject-posting"],
    ["post INV-003", "sales-invoice.post"],
    ["post sales invoice INV-003 to the ledger", "sales-invoice.post"],
    ["post credit note SCN-004", "sales-credit.post"],
    ["prepare the stock movement for delivery DLV-002", "sales-delivery.prepare"],
    ["submit the stock movement for DLV-002", "sales-delivery.submit-posting"],
    ["approve the stock movement for DLV-002", "sales-delivery.approve-posting"],
    ["post DLV-002", "sales-delivery.post"],
    ["cancel the stock movement for DLV-002 because the date is wrong", "sales-delivery.cancel-posting"],
    ["post the sales return SR-001", "sales-return.post"],
  ])("%s → %s", (text, id) => {
    const found = matchStepRequest(text);
    expect(found && "definition" in found ? found.definition.id : found).toBe(id);
  });

  it("says plainly what isn't posted, and what Finance can't cancel", () => {
    const message = (text: string) => {
      const found = matchStepRequest(text);
      return found && "message" in found ? found.message : "";
    };
    expect(message("post QTN-002")).toContain("A quotation isn't posted itself");
    expect(message("post SO-002")).toContain('ask "create an invoice from SO-002"');
    expect(message("cancel the accounting for INV-003")).toContain(
      "Finance has no cancel for a prepared accounting draft",
    );
  });
});

describe("invoice accounting (S2)", () => {
  it("prepares, submits, is approved by another user and posted, each step offered in turn", async () => {
    const fake = fakeSales();
    const prepared = await run(maker(fake), "prepare accounting for INV-003", ["skip"]);
    expect(prepared.pending.prompt).toContain("nothing is posted yet");
    expect(prepared.done.message).toContain("Prepared the accounting of sales invoice INV-003");
    expect(prepared.done.offers?.map((offer) => offer.value)).toEqual(["submit accounting for sales invoice INV-003"]);
    const submitted = await run(maker(fake), "submit accounting for sales invoice INV-003", ["skip"]);
    expect(submitted.done.message).toContain("waiting for approval by a user other than whoever prepared it");
    expect(await refusal(maker(fake), "approve accounting for INV-003")).toBe(
      "ARI-001 needs a different user with finance.subledger.approve: nobody approves the accounting they prepared (Finance's maker-checker rule).",
    );
    const approved = await run(checker(fake), "approve accounting for INV-003", ["skip"]);
    expect(approved.done.offers?.map((offer) => offer.label)).toEqual(["Reject accounting", "Post"]);
    const posted = await run(maker(fake), "post INV-003", ["skip"]);
    expect(posted.pending.prompt).toContain("only a reversal undoes it");
    expect(posted.done.message).toContain("Posted sales invoice INV-003");
    expect(fake.byCode("INV-003").posting_state).toBe("posted");
    expect(fake.calls.filter((call) => call.finance || call.prepare)).toEqual([
      { prepare: "finance", code: "INV-003", by: "maker", reason: "Prepared from the Nexora assistant." },
      { finance: "submit", code: "ARI-001", by: "maker", reason: "Submitted for approval from the Nexora assistant." },
      { finance: "approve", code: "ARI-001", by: "checker", reason: "Approved from the Nexora assistant." },
      { finance: "post", code: "ARI-001", by: "maker", reason: "Posted from the Nexora assistant." },
    ]);
  });

  it("says where the posting has got to when a later step is asked too early", async () => {
    const fake = fakeSales();
    expect(await refusal(maker(fake), "post INV-003")).toBe(
      "INV-003's accounting isn't prepared yet: ask \"prepare accounting for sales invoice INV-003\".",
    );
    await run(maker(fake), "prepare accounting for INV-003", ["skip"]);
    expect(await refusal(maker(fake), "prepare accounting for INV-003")).toContain(
      "is a draft: whoever prepared it submits it",
    );
    expect(await refusal(checker(fake), "submit accounting for INV-003")).toBe(
      "Only whoever prepared ARI-001 can submit it.",
    );
    expect(await refusal(maker(fake), "post INV-002")).toBe("INV-002 is already posted (accounting).");
  });

  it("is rejected with a reason and submitted again", async () => {
    const fake = fakeSales();
    await run(maker(fake), "prepare accounting for INV-003", ["skip"]);
    await run(maker(fake), "submit accounting for INV-003", ["skip"]);
    await run(checker(fake), "reject accounting for INV-003 because the due date is wrong");
    expect(fake.calls.at(-1)).toMatchObject({ finance: "reject", reason: "the due date is wrong" });
    const again = await run(maker(fake), "submit accounting for INV-003", ["skip"]);
    expect(again.done.message).toContain("Submitted the accounting of sales invoice INV-003");
  });

  it("refuses a user without the post permission", async () => {
    const fake = fakeSales();
    await run(maker(fake), "prepare accounting for INV-003", ["skip"]);
    await run(maker(fake), "submit accounting for INV-003", ["skip"]);
    await run(checker(fake), "approve accounting for INV-003", ["skip"]);
    const limited = runtimeFor(
      fake,
      actor(
        "poster",
        everything.filter((permission) => permission !== "finance.subledger.post"),
      ),
    );
    expect(await refusal(limited, "post INV-003")).toContain("permission");
  });
});

describe("delivery stock movement (S2)", () => {
  it("prepares on a date, submits, and needs other users to approve and post", async () => {
    const fake = fakeSales();
    const started = await say(maker(fake), "prepare the stock movement for DLV-002");
    expect(action(started.answer).prompt).toBe("On what date does the stock move? Skip for today.");
    const early = await say(maker(fake), "prepare the stock movement for DLV-002", ["2026-11-01", "skip"]);
    expect(action(early.answer).note).toContain("The stock can't move before the delivery's date, 1 Dec 2026.");
    const prepared = await run(maker(fake), "prepare the stock movement for DLV-002", ["2026-12-03", "skip"]);
    expect(prepared.pending.prompt).toContain("no stock moves yet");
    expect(fake.calls).toContainEqual({
      prepare: "stock",
      code: "DLV-002",
      by: "maker",
      reason: "Prepared from the Nexora assistant.",
      date: "2026-12-03",
    });
    await run(maker(fake), "submit the stock movement for DLV-002", ["skip"]);
    await run(checker(fake), "approve the stock movement for DLV-002", ["skip"]);
    expect(await refusal(maker(fake), "post DLV-002")).toBe(
      "STK-901 needs a different user with inventory.stock.post: nobody posts the stock movement they prepared (Stock's maker-checker rule).",
    );
    const posted = await run(poster(fake), "post DLV-002", ["skip"]);
    expect(posted.done.message).toContain("Its stock movement is posted.");
    expect(fake.byCode("DLV-002").posting_state).toBe("posted");
  });

  it("cancels an unsubmitted stock movement, and prepares it again", async () => {
    const fake = fakeSales();
    await run(maker(fake), "prepare the stock movement for DLV-002", ["today", "skip"]);
    await run(maker(fake), "cancel the stock movement for DLV-002 because the warehouse is wrong");
    expect(fake.byCode("DLV-002").posting_state).toBe("unprepared");
    const again = await run(maker(fake), "prepare the stock movement for DLV-002", ["today", "skip"]);
    expect(again.done.message).toContain("Prepared the stock movement of delivery DLV-002");
  });
});
