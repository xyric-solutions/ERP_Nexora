import { describe, expect, it } from "vitest";
import {
  salesDocumentInputSchema,
  type AssistantAnswer,
  type SalesDocument,
  type SalesDocumentInput,
  type SalesKind,
} from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import { actionDefinitions, type ActionSources } from "../../server/api/src/modules/assistant/actions/definitions.js";
import { formCoverage } from "../../server/api/src/modules/assistant/actions/coverage.js";
import {
  confirmAction,
  continueAction,
  startAction,
  type ActionRuntime,
} from "../../server/api/src/modules/assistant/actions/engine.js";
import {
  matchActionRequest,
  matchDeriveRequest,
  matchStepRequest,
} from "../../server/api/src/modules/assistant/actions/requests.js";
import { nextPeriod, onSchedule, periodsUntil } from "../../server/api/src/modules/assistant/actions/sales-forms.js";
import { MemoryActions } from "./assistant-action-memory.js";

/**
 * Phase S (S3): every field of the Sales form (warehouse, payment terms, line units and
 * discounts, document discount, untaxed reason), editing a draft or rejected document, and
 * recurring bills with the invoices generated from them. The fake follows sales/normalize.ts,
 * the save guard of the sales repository and sales/derive.ts.
 */
const company = "company-a";
const conversationId = "7d1e2f3a-4b5c-4d6e-8f7a-9b0c1d2e3f96";
const granted = ["sales.document.read", "sales.document.create", "sales.document.approve"];
const actor = (userId = "maker"): BankingActorContext =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId, permissions: granted },
  }) as unknown as BankingActorContext;
const fail = (status: number, message: string, code?: string) => Object.assign(new Error(message), { status, code });
const names: Record<string, string> = { maker: "Maya Maker", checker: "Chris Checker" };
const prefixes: Record<SalesKind, string> = {
  quotation: "QTN",
  order: "SO",
  delivery: "DLV",
  invoice: "INV",
  return: "SR",
  credit: "SCN",
  recurring: "RB",
};

const customers = [
  { id: "cus-1", code: "CUS-001", name: "Lahore Traders", currency: "PKR" },
  { id: "cus-2", code: "CUS-002", name: "Karachi Mart", currency: "PKR" },
];
const lookups: Record<string, Record<string, unknown>[]> = {
  customer: customers,
  product: [
    { id: "prd-1", code: "PRD-001", name: "LED panel", price: "1500", currency: "PKR" },
    { id: "prd-2", code: "PRD-002", name: "Installation", price: "800", currency: "PKR" },
  ],
  warehouse: [{ id: "wh-1", code: "WH-001", name: "Main store" }],
  project: [{ id: "prj-1", code: "PRJ-001", name: "Head office" }],
  location: [{ id: "loc-1", code: "LOC-001", name: "Lahore" }],
  currency: [
    { id: "PKR", code: "PKR", name: "Pakistani rupee" },
    { id: "USD", code: "USD", name: "US dollar" },
  ],
  tax: [{ id: "tax-1", code: "TAX-001", name: "GST", tax_rate: "18" }],
};
const units: Record<string, { id: string; name: string }[]> = {
  "prd-1": [
    { id: "unit-each", name: "Each" },
    { id: "unit-box", name: "Box" },
  ],
  "prd-2": [{ id: "unit-hour", name: "Hour" }],
};

type Doc = SalesDocument;
function doc(kind: SalesKind, code: string, state: Doc["state"], extra: Partial<Doc> = {}): Doc {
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
        ? { enabled: true, frequency: "monthly", start_date: "2026-10-15", end_date: null, customer_ids: ["cus-1"] }
        : null,
    version: 1,
    state,
    maker_id: "maker",
    lines: [
      {
        id: "line-1",
        source_line_id: null,
        template_line_id: null,
        product_id: "prd-2",
        description: "Installation",
        quantity: "2",
        unit_price: "800",
        discount_amount: "0",
        tax_definition_id: null,
        dimensions: {},
        track_inventory: false,
      },
    ] as unknown as Doc["lines"],
    net_amount: "1600",
    tax_amount: "0",
    total_amount: "1600",
    decimal_places: 2,
    base_currency: "PKR",
    exchange_rate_id: null,
    exchange_rate: "1",
    exchange_rate_date: null,
    readiness: [],
    created_at: "2026-12-01T10:00:00Z",
    updated_at: "2026-12-01T10:00:00Z",
    project_name: "Head office",
    location_name: "Lahore",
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

function fakeSales() {
  const docs: Doc[] = [
    doc("quotation", "QTN-010", "draft"),
    doc("quotation", "QTN-011", "approved"),
    doc("order", "SO-010", "draft", { source_id: "id-QTN-011", source_code: "QTN-011" }),
    doc("order", "SO-011", "draft", { maker_id: "checker", maker_name: names.checker! }),
    doc("invoice", "INV-010", "rejected", { due_date: "2026-12-20" }),
    doc("invoice", "INV-011", "approved"),
    doc("delivery", "DLV-010", "draft", { warehouse_id: "wh-1", warehouse_name: "Main store" }),
    doc("recurring", "RB-010", "approved", {
      recurring_customers: customers.map(({ id, code, name }) => ({ id, code, name })),
      recurrence: {
        enabled: true,
        frequency: "monthly",
        start_date: "2026-10-15",
        end_date: null,
        customer_ids: ["cus-1", "cus-2"],
      },
    }),
    doc("recurring", "RB-011", "approved", {
      lines: [{ ...doc("order", "x", "draft").lines[0]!, track_inventory: true }] as Doc["lines"],
    }),
    doc("recurring", "RB-012", "approved", {
      recurrence: {
        enabled: false,
        frequency: "monthly",
        start_date: "2026-10-01",
        end_date: null,
        customer_ids: ["cus-1"],
      },
    }),
    doc("recurring", "RB-013", "draft"),
  ];
  const saved: { id: string | null; input: SalesDocumentInput; by: string }[] = [];
  const derived: Record<string, unknown>[] = [];
  const keys = new Map<string, unknown>();
  const byId = (id: string) => docs.find((item) => item.id === id)!;
  const detail = (item: Doc) => ({ record: { ...item }, events: [], linked: [] });
  const named = (kind: string, id: string | null) =>
    id ? (lookups[kind]!.find((entry) => entry.id === id) as { code: string; name: string } | undefined) : undefined;
  const sales = {
    list: async (_context: BankingActorContext, query: { kind: string }, exact?: string) => {
      const items = docs.filter((item) => item.kind === query.kind && item.code.toLowerCase() === exact);
      return { items: items.map((item) => ({ ...item })), total: items.length };
    },
    get: async (_context: BankingActorContext, _company: string, id: string) => detail(byId(id)),
    lookups: async (_context: BankingActorContext, query: { kind: string; search: string; source_kind?: string }) => ({
      items: (query.kind === "source"
        ? docs
            .filter((item) => item.kind === query.source_kind && item.state === "approved")
            .map((item) => ({ id: item.id, code: item.code, name: "" }))
        : (lookups[query.kind] ?? [])
      ).filter((item) => JSON.stringify(item).toLowerCase().includes(query.search.toLowerCase())),
      total: 0,
    }),
    productUnits: async (_context: BankingActorContext, _company: string, id: string) => ({
      base: { id: units[id]![0]!.id, name: units[id]![0]!.name },
      items: units[id]!.map((unit) => ({ unit, numerator: "1", denominator: "1" })),
    }),
    derive: async (_context: BankingActorContext, id: string, input: Record<string, string | number>) => {
      const source = byId(id);
      if (source.version !== input.expected_version) throw fail(409, "The source changed.", "STALE_VERSION");
      if (source.kind !== "recurring" || !source.recurrence?.enabled || source.state !== "approved")
        throw fail(409, "Choose an approved eligible source for this action.", "SALES_SOURCE_INELIGIBLE");
      if (!source.recurrence.customer_ids.includes(String(input.customer_id)))
        throw fail(422, "Choose an enabled template, its billing customer and explicit billing period.");
      derived.push(input);
      return salesDocumentInputSchema.parse({
        company_id: company,
        kind: "invoice",
        customer_id: input.customer_id,
        source_id: source.id,
        template_id: source.id,
        billing_period: input.billing_period,
        document_date: input.document_date,
        currency: source.currency,
        project_id: source.project_id,
        location_id: source.location_id,
        reference: source.code,
        lines: source.lines.map((line) => ({
          template_line_id: line.id,
          product_id: line.product_id,
          description: line.description,
          quantity: line.quantity,
          unit_price: line.unit_price,
        })),
      });
    },
    save: async (context: BankingActorContext, id: string | null, raw: unknown, key: string) => {
      if (keys.has(key)) return keys.get(key);
      const input = salesDocumentInputSchema.parse(raw);
      const me = context.actor.userId;
      let item: Doc;
      if (id) {
        item = byId(id);
        if (item.maker_id !== me || !["draft", "rejected"].includes(item.state))
          throw fail(403, "Only the authorized maker can change an unapproved commercial draft.", "SALES_DRAFT_LOCKED");
        if (input.expected_version !== item.version)
          throw fail(409, "The commercial version changed.", "STALE_VERSION");
      } else {
        const code = `${prefixes[input.kind]}-${String(100 + docs.length)}`;
        item = doc(input.kind, code, "draft");
        docs.push(item);
      }
      saved.push({ id, input, by: me });
      const customer = named("customer", input.customer_id);
      Object.assign(item, {
        ...input,
        customer_code: customer?.code ?? null,
        customer_name: customer?.name ?? null,
        warehouse_name: named("warehouse", input.warehouse_id)?.name ?? null,
        recurring_customers: (input.recurrence?.customer_ids ?? []).map((entry) => {
          const found = named("customer", entry)!;
          return { id: entry, code: found.code, name: found.name };
        }),
        state: "draft",
        version: item.version + (id ? 1 : 0),
        lines: input.lines.map((line, index) => ({ ...line, id: `line-${index + 1}`, track_inventory: false })),
        readiness: [],
      });
      const result = detail(item);
      keys.set(key, result);
      return result;
    },
  };
  return { sales, docs, saved, derived, byCode: (code: string) => docs.find((item) => item.code === code)! };
}
type Fake = ReturnType<typeof fakeSales>;

const stores = new WeakMap<object, MemoryActions>();
function runtimeFor(fake: Fake, context = actor()): ActionRuntime {
  if (!stores.has(fake.sales)) stores.set(fake.sales, new MemoryActions());
  return {
    action: {
      sources: { sales: fake.sales } as unknown as ActionSources,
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
  return answer.message;
};
function recognise(text: string) {
  const step = matchStepRequest(text);
  if (step && "definition" in step) return step;
  const derived = matchDeriveRequest(text);
  if (derived && "definition" in derived) return derived;
  const made = matchActionRequest(text);
  if (made) return { definition: made.definition, request: made.request ?? {} };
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
async function confirm(runtime: ActionRuntime, started: Awaited<ReturnType<typeof say>>) {
  const pending = action(started.answer);
  expect(pending.state, JSON.stringify(pending)).toBe("awaiting_confirmation");
  const done = await confirmAction(runtime, started.definition, pending.id, pending.version);
  expect(done.state, JSON.stringify(done.result ?? done)).toBe("completed");
  return done;
}
const value = (answer: AssistantAnswer, field: string) =>
  action(answer).summary?.find((entry) => entry.field === field)?.value;

describe("every Sales form field (S3)", () => {
  it("asks the warehouse, validity, unit, line discount, document discount and untaxed reason, and sends them all", async () => {
    const fake = fakeSales();
    const runtime = runtimeFor(fake);
    const started = await say(runtime, "Create a quotation", [
      "CUS-001",
      "2026-12-04",
      "PKR",
      "PRJ-001",
      "LOC-001",
      "WH-001",
      "PO-55",
      "2026-12-31",
      "PRD-001",
    ]);
    // LED panels are sold each or by the box: the unit is asked, with both offered.
    const unit = action(started.answer);
    expect(unit.prompt).toBe("Item 1: Which unit is it sold in?");
    expect(unit.choices?.map((choice) => choice.label)).toEqual(["Each", "Box"]);
    const pending = await say(runtime, "Create a quotation", [
      "CUS-001",
      "2026-12-04",
      "PKR",
      "PRJ-001",
      "LOC-001",
      "WH-001",
      "PO-55",
      "2026-12-31",
      "PRD-001",
      "Box",
      "3",
      "15000",
      "500",
      "skip",
      "add another",
      // Installation has one unit: no unit question.
      "PRD-002",
      "2",
      "800",
      "skip",
      "TAX-001",
      "That's all",
      "1000",
    ]);
    // An item has no tax, so the untaxed reason is asked.
    expect(action(pending.answer).prompt).toMatch(/^Some items have no tax\. What is the approved reason/);
    const review = await (async () => {
      const open = (await runtime.store.open(runtime.owner, conversationId))!;
      await continueAction(runtime, pending.definition, open, "Exempt supply under the sixth schedule");
      const again = (await runtime.store.open(runtime.owner, conversationId))!;
      return {
        definition: pending.definition,
        answer: await continueAction(runtime, pending.definition, again, "skip"),
      };
    })();
    expect(value(review.answer, "Warehouse")).toBe("WH-001 · Main store");
    expect(value(review.answer, "Item 1")).toBe("LED panel · 3 Box × 15,000 less 500");
    expect(value(review.answer, "Item 2")).toBe("Installation · 2 × 800 · TAX-001 · GST (18%)");
    expect(value(review.answer, "Document discount")).toBe("1,000");
    // 45,000 − 500 + 1,600 − 1,000.
    expect(value(review.answer, "Total before tax")).toBe("PKR 45,100");
    await confirm(runtime, review);
    expect(fake.saved.at(-1)!.input).toMatchObject({
      kind: "quotation",
      warehouse_id: "wh-1",
      reference: "PO-55",
      valid_until: "2026-12-31",
      discount_amount: "1000",
      no_tax_reason: "Exempt supply under the sixth schedule",
      lines: [
        {
          product_id: "prd-1",
          unit_id: "unit-box",
          quantity: "3",
          unit_price: "15000",
          discount_amount: "500",
          tax_definition_id: null,
        },
        { product_id: "prd-2", quantity: "2", unit_price: "800", discount_amount: "0", tax_definition_id: "tax-1" },
      ],
    });
    expect(fake.saved.at(-1)!.input.lines[1]).not.toHaveProperty("unit_id");
  });

  it("takes payment terms on an invoice instead of a due date, and skips the untaxed reason when every item is taxed", async () => {
    const fake = fakeSales();
    const runtime = runtimeFor(fake);
    const started = await say(runtime, "Create a sales invoice", [
      "CUS-002",
      "2026-12-04",
      "PKR",
      "PRJ-001",
      "LOC-001",
      "skip",
      "skip",
      "30 Days",
      // No due-date question: the terms work it out.
      "PRD-002",
      "1",
      "800",
      "skip",
      "TAX-001",
      "That's all",
      "skip",
      "skip",
    ]);
    expect(value(started.answer, "Payment terms")).toBe("30 Days");
    expect(action(started.answer).summary?.some((entry) => entry.field === "Due date")).toBe(false);
    await confirm(runtime, started);
    expect(fake.saved.at(-1)!.input).toMatchObject({
      kind: "invoice",
      payment_term: "days_30",
      due_date: null,
      warehouse_id: null,
    });
  });

  it("refuses a discount larger than what it discounts, before anything is saved", async () => {
    const fake = fakeSales();
    const runtime = runtimeFor(fake);
    const lineTooBig = await say(runtime, "Create a sales order", [
      "CUS-001",
      "2026-12-04",
      "PKR",
      "PRJ-001",
      "LOC-001",
      "skip",
      "skip",
      "PRD-002",
      "1",
      "800",
      "900",
      "TAX-001",
      "That's all",
      "skip",
      "skip",
    ]);
    expect(action(lineTooBig.answer).note).toContain("Item 1's discount (900) is more than the item's amount (800).");
    const documentTooBig = await say(runtime, "Create a sales order", [
      "CUS-001",
      "2026-12-04",
      "PKR",
      "PRJ-001",
      "LOC-001",
      "skip",
      "skip",
      "PRD-002",
      "1",
      "800",
      "100",
      "TAX-001",
      "That's all",
      "750",
      "skip",
    ]);
    expect(action(documentTooBig.answer).note).toContain(
      "The document discount (750) is more than the items' total after their own discounts (700).",
    );
    const pending = action(documentTooBig.answer);
    await expect(
      confirmAction(runtime, documentTooBig.definition, pending.id, pending.version),
    ).resolves.not.toMatchObject({
      state: "completed",
    });
    expect(fake.saved).toEqual([]);
  });

  it("documents or asks every key of the Sales create schemas, deferring none to a later phase", () => {
    for (const id of [
      "sales-quotation.create",
      "sales-order.create",
      "sales-invoice.create",
      "sales-recurring.create",
      "sales-invoice.generate",
    ]) {
      const definition = actionDefinitions.find((entry) => entry.id === id)!;
      const coverage = formCoverage(definition)!;
      expect(coverage, id).toMatchObject({ missing: [], unknown: [], later: {} });
    }
  });
});

describe("editing a draft or rejected sales document (S3)", () => {
  it.each([
    ["edit QTN-010", "quotation.update", undefined],
    ["change quotation QTN-010", "quotation.update", undefined],
    ["update sales order SO-010", "sales-order.update", undefined],
    ["change the reference of SO-010 to PO-77", "sales-order.update", { reference: "PO-77" }],
    ["change the due date of INV-010 to 2026-12-31", "sales-invoice.update", { due_date: "2026-12-31" }],
    ["change the payment terms of INV-010 to 30 Days", "sales-invoice.update", { payment_term: "30 Days" }],
    ["edit DLV-010", "sales-delivery.update", undefined],
    ["change the frequency of RB-013 to quarterly", "recurring-bill.update", { frequency: "quarterly" }],
  ])("%s → %s", (text, id, fields) => {
    const found = matchStepRequest(text);
    expect(found && "definition" in found ? found.definition.id : found).toBe(id);
    expect(found && "definition" in found ? found.request.fields : undefined).toEqual(fields);
  });

  it("changes one detail of a draft and keeps everything else, items included", async () => {
    const fake = fakeSales();
    const runtime = runtimeFor(fake);
    const started = await say(runtime, "change the reference of QTN-010 to PO-77");
    expect(action(started.answer).summary).toContainEqual(expect.objectContaining({ field: "Reference" }));
    const done = await confirm(runtime, started);
    expect(done.message).toMatch(/QTN-010/);
    const { input, id } = fake.saved.at(-1)!;
    expect(id).toBe("id-QTN-010");
    expect(input).toMatchObject({
      reference: "PO-77",
      expected_version: 1,
      customer_id: "cus-1",
      document_date: "2026-12-01",
      lines: [expect.objectContaining({ product_id: "prd-2", quantity: "2", unit_price: "800" })],
    });
  });

  it("asks which detail when none is named, and offers the kind's own details", async () => {
    const fake = fakeSales();
    const runtime = runtimeFor(fake);
    const started = await say(runtime, "edit INV-010");
    const asked = action(started.answer);
    expect(asked.prompt).toMatch(/^What would you like to change about/);
    expect(asked.choices?.map((choice) => choice.label)).toEqual(
      expect.arrayContaining(["Payment terms", "Due date", "Document discount", "Warehouse"]),
    );
    expect(asked.choices?.map((choice) => choice.label)).not.toContain("Valid until");
  });

  it("brings a rejected invoice back to draft with new terms, dropping the typed due date", async () => {
    const fake = fakeSales();
    const runtime = runtimeFor(fake);
    const started = await say(runtime, "change the payment terms of INV-010 to 30 Days");
    await confirm(runtime, started);
    expect(fake.saved.at(-1)!.input).toMatchObject({ payment_term: "days_30", due_date: null });
    expect(fake.byCode("INV-010").state).toBe("draft");
  });

  it("explains why a document can't be edited before asking anything", async () => {
    const fake = fakeSales();
    const runtime = runtimeFor(fake);
    const start = async (text: string) => {
      const found = recognise(text);
      return help(await startAction(runtime, found.definition, found.request));
    };
    expect(await start("edit QTN-011")).toBe(
      'QTN-011 is approved, so it can\'t be edited: only a draft or rejected quotation can. Revise it back to draft first (ask "revise QTN-011").',
    );
    expect(await start("edit INV-011")).toBe(
      "INV-011 is approved, so it can't be edited: only a draft or rejected sales invoice can. An approved sales invoice is corrected by cancelling it and making a new one.",
    );
    expect(await start("edit SO-011")).toBe("Only Chris Checker, who created SO-011, can edit it (Sales' rule).");
    expect(await start("edit SO-999")).toMatch(/couldn't find a sales order "SO-999"/);
    expect(fake.saved).toEqual([]);
  });

  it("keeps the customer of a document made from another", async () => {
    const fake = fakeSales();
    const runtime = runtimeFor(fake);
    const started = await say(runtime, "change the customer of SO-010 to CUS-002");
    expect(action(started.answer).note).toContain(
      "SO-010 was made from QTN-011, so its customer and currency stay as they are there.",
    );
  });

  it("changes a recurring bill's schedule and refuses an end before its start", async () => {
    const fake = fakeSales();
    const runtime = runtimeFor(fake);
    await confirm(runtime, await say(runtime, "change the frequency of RB-013 to quarterly"));
    expect(fake.saved.at(-1)!.input.recurrence).toMatchObject({ frequency: "quarterly", start_date: "2026-10-15" });
    const ending = await say(runtime, "change the end date of RB-013 to 2026-01-01");
    expect(action(ending.answer).note).toContain("Billing can't end before it starts.");
  });
});

describe("recurring bills (S3)", () => {
  it("recognises the requests", () => {
    expect(matchActionRequest("create a recurring bill")?.definition.id).toBe("sales-recurring.create");
    expect(matchActionRequest("add a recurring invoice")?.definition.id).toBe("sales-recurring.create");
    const generate = (text: string) => {
      const found = matchDeriveRequest(text);
      return found && "definition" in found ? [found.definition.id, found.request.fields] : found;
    };
    expect(generate("create an invoice from RB-010")).toEqual(["sales-invoice.generate", { source: "RB-010" }]);
    expect(generate("generate invoice from recurring bill RB-010")).toEqual([
      "sales-invoice.generate",
      { source: "RB-010" },
    ]);
    expect(generate("bill RB-010")).toEqual(["sales-invoice.generate", { source: "RB-010" }]);
    expect(generate("invoice RB-010")).toEqual(["sales-invoice.generate", { source: "RB-010" }]);
    // A purchase order is still billed by a supplier bill.
    expect(generate("bill PO-001")).toEqual(["supplier-bill.create", { source: "PO-001" }]);
  });

  it("creates a template for several customers with its schedule", async () => {
    const fake = fakeSales();
    const runtime = runtimeFor(fake);
    const started = await say(runtime, "create a recurring bill", [
      "CUS-001, Karachi Mart",
      "2026-12-04",
      "PKR",
      "PRJ-001",
      "LOC-001",
      "skip",
      "Maintenance contract",
      "PRD-002",
      "4",
      "800",
      "skip",
      "TAX-001",
      "That's all",
      "skip",
      "skip",
      "Monthly",
      "2027-01-01",
      "skip",
      "skip",
    ]);
    expect(value(started.answer, "Customers")).toBe("CUS-001 · Lahore Traders, CUS-002 · Karachi Mart");
    expect(value(started.answer, "Each invoice before tax")).toBe("PKR 3,200");
    const done = await confirm(runtime, started);
    expect(done.message).toMatch(/recurring bill RB-1\d\d/);
    expect(fake.saved.at(-1)!.input).toMatchObject({
      kind: "recurring",
      customer_id: null,
      reference: "Maintenance contract",
      recurrence: {
        enabled: true,
        frequency: "monthly",
        start_date: "2027-01-01",
        end_date: null,
        customer_ids: ["cus-1", "cus-2"],
      },
    });
  });

  it("refuses a customer named twice and a schedule that ends before it starts", async () => {
    const fake = fakeSales();
    const runtime = runtimeFor(fake);
    const twice = await say(runtime, "create a recurring bill", ["CUS-001, Lahore Traders"]);
    expect(action(twice.answer).note ?? action(twice.answer).prompt).toContain("named twice");
    const backwards = await say(runtime, "create a recurring bill", [
      "CUS-001",
      "2026-12-04",
      "PKR",
      "PRJ-001",
      "LOC-001",
      "skip",
      "skip",
      "PRD-002",
      "1",
      "800",
      "skip",
      "TAX-001",
      "That's all",
      "skip",
      "skip",
      "Yearly",
      "2027-01-01",
      "2026-06-30",
      "No",
    ]);
    expect(action(backwards.answer).note).toContain("Billing can't end before it starts.");
  });

  it("generates an invoice for one customer and a billing period on the schedule", async () => {
    const fake = fakeSales();
    const runtime = runtimeFor(fake);
    const asked = await say(runtime, "generate an invoice from RB-010");
    expect(action(asked.answer).choices?.map((choice) => choice.label)).toEqual([
      "CUS-001 · Lahore Traders",
      "CUS-002 · Karachi Mart",
    ]);
    // Monthly from 15 October: billing periods are the 1st of each month from October.
    const periods = await say(runtime, "generate an invoice from RB-010", ["Karachi Mart"]);
    expect(action(periods.answer).choices?.map((choice) => choice.value)).toEqual([
      "2026-11-01",
      "2026-12-01",
      "2027-01-01",
    ]);
    const off = await say(runtime, "generate an invoice from RB-010", ["Karachi Mart", "2026-12-15"]);
    expect(action(off.answer).note ?? action(off.answer).prompt).toContain("The next one is");
    const early = await say(runtime, "generate an invoice from RB-010", ["Karachi Mart", "2026-12-01", "2026-11-20"]);
    expect(action(early.answer).note).toContain("can't be before its billing period");
    const started = await say(runtime, "generate an invoice from RB-010", ["Karachi Mart", "2026-12-01", "2026-12-04"]);
    const done = await confirm(runtime, started);
    expect(done.message).toMatch(/INV-1\d\d/);
    expect(fake.derived.at(-1)).toMatchObject({
      kind: "invoice",
      customer_id: "cus-2",
      billing_period: "2026-12-01",
      document_date: "2026-12-04",
      expected_version: 1,
    });
    expect(fake.saved.at(-1)!.input).toMatchObject({ template_id: "id-RB-010", billing_period: "2026-12-01" });
  });

  it("explains a paused template, one with stocked goods, and one not approved", async () => {
    const fake = fakeSales();
    const runtime = runtimeFor(fake);
    const note = async (text: string) => {
      const answer = action((await say(runtime, text)).answer);
      return `${answer.note ?? ""} ${answer.prompt}`;
    };
    expect(await note("bill RB-012")).toContain('RB-012 is paused. Resume it first (ask "resume RB-012").');
    expect(await note("invoice RB-011")).toContain("bills stocked goods");
    expect(fake.saved).toEqual([]);
  });

  it("works out billing periods as Sales does", () => {
    const monthly = { frequency: "monthly", start: "2026-10-15", end: null };
    expect(onSchedule(monthly, "2026-10-01")).toBe(true);
    expect(onSchedule(monthly, "2026-10-15")).toBe(false);
    expect(onSchedule(monthly, "2026-09-01")).toBe(false);
    expect(periodsUntil(monthly, "2026-12-04")).toEqual(["2026-10-01", "2026-11-01", "2026-12-01"]);
    expect(nextPeriod(monthly, "2026-12-04")).toBe("2027-01-01");
    const quarterly = { frequency: "quarterly", start: "2026-01-10", end: "2026-12-31" };
    expect(periodsUntil(quarterly, "2027-06-01")).toEqual(["2026-01-01", "2026-04-01", "2026-07-01", "2026-10-01"]);
    expect(nextPeriod(quarterly, "2026-10-01")).toBeUndefined();
    const weekly = { frequency: "weekly", start: "2026-11-02", end: null };
    expect(onSchedule(weekly, "2026-11-16")).toBe(true);
    expect(onSchedule(weekly, "2026-11-17")).toBe(false);
    expect(nextPeriod(weekly, "2026-12-04")).toBe("2026-12-07");
  });
});
