import { assistantFollowUpContext, type AssistantAnswer } from "@nexora/contracts";
import { describe, expect, it, vi } from "vitest";
import { dataIntent, understandingSchema } from "../../server/api/src/modules/assistant/intents/catalogue.js";
import { parseAssistantQuestion } from "../../server/api/src/modules/assistant/question.js";
import { answerAssistantQuestion, type AssistantSources } from "../../server/api/src/modules/assistant/service.js";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";

const company = "company-a";
const context = {
  tenantId: "tenant-a",
  actor: { userId: "user-a", permissions: [] },
} as unknown as BankingActorContext;

const product = (n: number, status = "active") => ({
  id: `p${n}`,
  company_id: company,
  code: `PRD-00${n}`,
  name: `Panel ${n}`,
  status,
  track_inventory: true,
  on_hand_quantity: `${n * 10}`,
  low_stock_level: "5",
  currency: "PKR",
  sale_price: "0",
  cost: "0",
  unit: "pcs",
});
const products = [product(1), product(2, "inactive"), product(3)];

function inventory() {
  const list = vi.fn(async (_actor: unknown, query: { status?: string }) => {
    const items = products.filter((row) => !query.status || row.status === query.status);
    return { items, total: items.length, next_cursor: null };
  });
  return { list, inventory: { list } as unknown as NonNullable<AssistantSources["inventory"]> };
}

/** Asks a series of questions as the chat does, carrying the follow-up context between them. */
async function conversation(sources: AssistantSources, questions: string[]) {
  const turns: { question: string; answer: AssistantAnswer }[] = [];
  for (const question of questions) {
    const answer = await answerAssistantQuestion(sources, context, {
      company_id: company,
      question,
      ...assistantFollowUpContext(turns),
    });
    turns.push({ question, answer });
  }
  return turns.map((turn) => turn.answer);
}

describe("Nexora assistant list positions", () => {
  it("reads “my” products, customers and employees as the company's", () => {
    expect(parseAssistantQuestion("Show me all my products")).toEqual({
      kind: "directory",
      action: "list",
      source: "product",
      noun: "products",
    });
    expect(parseAssistantQuestion("List my customers")).toMatchObject({ source: "customer" });
    expect(parseAssistantQuestion("Show me my employees")).toMatchObject({ source: "employee" });
    // Documents keep "my" as "the ones I created", which only bank receipts can answer;
    // other documents are listed for the company with a note.
    expect(parseAssistantQuestion("Show me all my sales orders")).toMatchObject({
      source: "sales-order",
      ownNotListed: true,
    });
    expect(parseAssistantQuestion("Show me all my bank receipts")).toMatchObject({ createdByActor: true });
    expect(parseAssistantQuestion("Show the products I created")).toMatchObject({ ownNotListed: true });
  });

  it("parses a position in a list, with or without the list before it", () => {
    const list = ["Show me all my products"];
    for (const [question, prior, position] of [
      ["Show me the first product", [], { start: 1, count: 1 }],
      ["Show me the first product", list, { start: 1, count: 1 }],
      ["first product", [], { start: 1, count: 1 }],
      ["What is the 3rd product?", [], { start: 3, count: 1 }],
      ["And the second one?", list, { start: 2, count: 1 }],
      ["Show me the last one", list, { start: 1, count: 1, fromEnd: true }],
      ["Show me the first 5 products", [], { start: 1, count: 5 }],
      ["the last two", list, { start: 1, count: 2, fromEnd: true }],
      ["Show me the first item in the list", list, { start: 1, count: 1 }],
    ] as const) {
      expect(parseAssistantQuestion(question, prior), question).toMatchObject({
        kind: "directory",
        action: "list",
        source: "product",
        position,
      });
    }
    // A position with no record type needs a list to refer to.
    expect(parseAssistantQuestion("Show me the first one")).toBeNull();
    expect(parseAssistantQuestion("Show me the next one", list)).toBeNull();
  });

  it("keeps the previous list's filter, steps through it, and switches list when another type is named", () => {
    const active = ["Show active products"];
    expect(parseAssistantQuestion("Show me the first one", active)).toMatchObject({
      source: "product",
      filter: { field: "status", value: "active" },
      position: { start: 1, count: 1 },
    });
    expect(parseAssistantQuestion("And the next one?", [...active, "Show me the first one"])).toMatchObject({
      filter: { field: "status", value: "active" },
      position: { start: 2, count: 1 },
    });
    expect(parseAssistantQuestion("Show me the first customer", active)).toEqual({
      kind: "directory",
      action: "list",
      source: "customer",
      noun: "customers",
      position: { start: 1, count: 1 },
    });
    expect(parseAssistantQuestion("Show me the first inactive one", ["Show me all products"])).toMatchObject({
      filter: { field: "status", value: "inactive" },
    });
  });

  it("follows up a field of the one record a position picked", () => {
    const prior = ["Show me all my products", "Show me the first product"];
    expect(parseAssistantQuestion("And its stock?", prior)).toMatchObject({
      source: "product",
      position: { start: 1, count: 1 },
      fields: ["on_hand"],
      followUp: true,
    });
    expect(parseAssistantQuestion("And the status?", [...prior, "And its stock?"])).toMatchObject({
      fields: ["status"],
    });
    // A field the source does not have, or a field of several records, is not understood.
    expect(parseAssistantQuestion("And its email?", prior)).toBeNull();
    expect(parseAssistantQuestion("And its status?", ["Show me the first 2 products"])).toBeNull();
  });

  it("answers “the first product” after the product list with that one product", async () => {
    const { inventory: source } = inventory();
    const [all, first, stock, last, third, missing] = await conversation({ inventory: source }, [
      "Show me all my products",
      "Show me the first product",
      "And its stock?",
      "Show me the last one",
      "What is the 3rd product?",
      "Show me the fifth product",
    ]);
    expect(all).toMatchObject({ status: "answered", summary: "3 products in this company, by code." });
    expect(all).toHaveProperty("evidence.length", 3);
    expect(first).toEqual({
      status: "answered",
      summary: "The first of 3 products in this company, by code.",
      evidence: [
        {
          source: "product",
          record_id: "p1",
          label: "PRD-001",
          detail:
            "Panel 1 · Status: Active · On hand: 10 pcs · Low stock level: 5 pcs · Sale price: PKR 0 · Cost: PKR 0 · Currency: PKR",
        },
      ],
      has_more: false,
    });
    expect(stock).toEqual({
      status: "answered",
      evidence: [{ source: "product", record_id: "p1", label: "PRD-001", detail: "On hand: 10 pcs" }],
      has_more: false,
    });
    expect(last).toMatchObject({
      summary: "The last of 3 products in this company, by code.",
      evidence: [{ record_id: "p3" }],
    });
    expect(third).toMatchObject({ evidence: [{ record_id: "p3" }] });
    expect(missing).toEqual({
      status: "answered",
      summary: "There are only 3 products in this company, so there is no fifth one.",
      evidence: [],
      has_more: false,
    });
  });

  it("answers a range and keeps a filtered list's filter", async () => {
    const { inventory: source, list } = inventory();
    const [, secondActive, activeRange] = await conversation({ inventory: source }, [
      "Show active products",
      "Show me the second one",
      "Show me the first 2 products",
    ]);
    expect(list).toHaveBeenCalledWith(context, expect.objectContaining({ status: "active" }), undefined);
    expect(secondActive).toMatchObject({
      summary: "The second of 2 matching products in this company (status: active), by code.",
      evidence: [{ record_id: "p3" }],
    });
    // Still the active products the conversation is about.
    expect(activeRange).toMatchObject({
      summary: "Matching products 1–2 of 2 in this company (status: active), by code.",
      evidence: [{ record_id: "p1" }, { record_id: "p3" }],
    });
    const [range] = await conversation({ inventory: source }, ["Show me the first 2 products"]);
    expect(range).toMatchObject({
      summary: "Products 1–2 of 3 in this company, by code.",
      evidence: [{ record_id: "p1" }, { record_id: "p2" }],
      has_more: false,
    });
  });

  it("refuses a field follow-up when the list no longer starts with the record shown", async () => {
    const { inventory: source } = inventory();
    const answer = await answerAssistantQuestion({ inventory: source }, context, {
      company_id: company,
      question: "And its status?",
      prior_questions: ["Show me the first product"],
      prior_record: { source: "product", record_id: "replaced" },
    });
    expect(answer).toMatchObject({ status: "unavailable" });
  });

  it("sends a list question as the context for the next question, without a record", () => {
    const evidence = (id: string) => ({ source: "product" as const, record_id: id, label: id, detail: id });
    const list: AssistantAnswer = { status: "answered", evidence: [evidence("p1"), evidence("p2")], has_more: false };
    const one: AssistantAnswer = { status: "answered", evidence: [evidence("p1")], has_more: false };
    expect(
      assistantFollowUpContext([
        { question: "Show SO-001", answer: one },
        { question: "Show me all my products", answer: list },
      ]),
    ).toEqual({ prior_questions: ["Show me all my products"] });
    // An answer that found none is followed up by position too.
    const none: AssistantAnswer = { status: "answered", summary: "There are none.", evidence: [], has_more: false };
    expect(assistantFollowUpContext([{ question: "Show inactive products", answer: none }])).toEqual({
      prior_questions: ["Show inactive products"],
    });
    expect(
      assistantFollowUpContext([
        { question: "Show me all my products", answer: list },
        { question: "Show me the first product", answer: one },
      ]),
    ).toEqual({
      prior_questions: ["Show me all my products", "Show me the first product"],
      prior_record: { source: "product", record_id: "p1" },
    });
  });

  it("asks which record a field follow-up means after a list, without asking Gemini", async () => {
    const { inventory: source } = inventory();
    const understand = vi.fn();
    const ai = { understand } as unknown as NonNullable<AssistantSources["ai"]>;
    const [, followUp] = await conversation({ inventory: source, ai }, ["Show me all my products", "And its status?"]);
    expect(followUp).toEqual({
      status: "not_understood",
      message: expect.any(String),
      suggestions: ["Show me the first one", "Show me the second one", "Show me the last one"],
    });
    expect(understand).not.toHaveBeenCalled();
  });

  it("says a filtered list is empty instead of “not found”, and positions in it say so too", async () => {
    const { inventory: source } = inventory();
    const [none, first] = await conversation({ inventory: source }, [
      "Show archived products",
      "Show me the first one",
    ]);
    // Products are never archived: the answer says which statuses they can have instead of a false zero (F5).
    const archived = `Products don't have the status "archived". They can be: active, inactive.`;
    expect(none).toEqual({
      status: "answered",
      summary: archived,
      evidence: [],
      has_more: false,
    });
    expect(first).toMatchObject({ status: "answered", summary: archived });
  });

  it("shows nothing posted as zero on hand for a new tracked product", async () => {
    const fresh = { ...product(4), code: "PRD-004", on_hand_quantity: null };
    const list = vi.fn(async () => ({ items: [fresh], total: 1, next_cursor: null }));
    const answer = await answerAssistantQuestion(
      { inventory: { list } as unknown as NonNullable<AssistantSources["inventory"]> },
      context,
      { company_id: company, question: "What is the stock of product PRD-004?" },
    );
    expect(answer).toMatchObject({ evidence: [{ detail: "On hand: 0 pcs (no stock posted yet)" }] });
  });

  it("follows up “he”, “she”, “his” and “her” like “its”", () => {
    const prior = ["Show employee EMP-005"];
    for (const [question, field] of [
      ["Which department is he in?", "department"],
      ["What department does she work in?", "department"],
      ["What is his designation?", "designation"],
      ["And her status?", "status"],
    ] as const)
      expect(parseAssistantQuestion(question, prior), question).toMatchObject({
        kind: "record",
        source: "employee",
        identifier: "emp-005",
        field,
        followUp: true,
      });
    expect(
      parseAssistantQuestion("Which department is he in?", ["List all employees", "Show me the first one"]),
    ).toMatchObject({ source: "employee", fields: ["department"], followUp: true });
  });

  it("turns Gemini's reading of a position into the same list request", () => {
    const read = (value: object) =>
      dataIntent(understandingSchema.parse({ language: "en", scope: "data", intent: "directory-list", ...value }));
    expect(read({ source: "product", position: 1 })).toEqual({
      kind: "directory",
      action: "list",
      source: "product",
      noun: "products",
      position: { start: 1, count: 1 },
    });
    expect(read({ source: "customer", from_end: true, position_count: 3 })).toMatchObject({
      position: { start: 1, count: 3, fromEnd: true },
    });
    expect(
      dataIntent(
        understandingSchema.parse({
          language: "en",
          scope: "data",
          intent: "directory-count",
          source: "product",
          position: 2,
        }),
      ),
    ).toBeNull();
    expect(() =>
      understandingSchema.parse({ language: "en", scope: "data", intent: "unclear", position: 0 }),
    ).toThrow();
  });

  it("pages past the first 100 employees, so the end of a long directory can be read", async () => {
    const staff = Array.from({ length: 250 }, (_, index) => ({
      id: `e${index + 1}`,
      company_id: company,
      employee_number: `EMP-${String(index + 1).padStart(3, "0")}`,
      display_name: `Person ${index + 1}`,
      status: "active",
      department: "Sales",
      designation: "Officer",
      joined_on: "2026-01-01",
      branch: "Head office",
    }));
    const listEmployees = vi.fn(async (_actor: unknown, query: { limit: number }, _scope?: string, offset = 0) => ({
      items: staff.slice(offset, offset + query.limit),
      total: staff.length,
    }));
    const people = { listEmployees } as unknown as NonNullable<AssistantSources["people"]>;
    const [last] = await conversation({ people }, ["Show me the last 3 employees"]);
    expect(last).toMatchObject({
      status: "answered",
      summary: "Employees 248–250 of 250 in this company, by surname.",
      evidence: [{ label: "EMP-248" }, { label: "EMP-249" }, { label: "EMP-250" }],
    });
    expect(listEmployees.mock.calls.map((call) => call[3])).toEqual([undefined, 100, 200]);
  });

  it("lists suppliers by code with a total, and purchase documents newest first", async () => {
    const vendors = Array.from({ length: 30 }, (_, index) => ({
      id: `s${30 - index}`,
      company_id: company,
      code: `SUP-${String(index + 1).padStart(3, "0")}`,
      name: `Vendor ${index + 1}`,
      status: "active",
      email: "",
      phone: "",
      risk_status: "normal",
    }));
    const suppliers = vi.fn(
      async (_actor: unknown, query: { limit: number }, _exact?: string, ordered?: { offset: number }) => ({
        items: vendors.slice(ordered?.offset ?? 0, (ordered?.offset ?? 0) + query.limit),
        next_cursor: undefined,
      }),
    );
    const countSuppliers = vi.fn(async () => vendors.length);
    const order = {
      id: "po1",
      company_id: company,
      code: "PO-009",
      state: "approved",
      total_amount: "100.00",
      currency: "PKR",
      supplier_name: "Vendor 1",
      document_date: "2026-12-01",
    };
    const list = vi.fn(async () => ({ items: [order], next_cursor: undefined }));
    const count = vi.fn(async () => 9);
    const purchases = { suppliers, countSuppliers, list, count } as unknown as NonNullable<
      AssistantSources["purchases"]
    >;
    const [all, last, firstOrder] = await conversation({ purchases }, [
      "Show me all suppliers",
      "Show me the last supplier",
      "Show me the first purchase order",
    ]);
    expect(all).toMatchObject({
      summary:
        "30 suppliers in this company, by code. Showing the first 20; open suppliers in Nexora to see all 30, or narrow the list.",
      has_more: true,
    });
    expect(suppliers).toHaveBeenCalledWith(context, expect.anything(), undefined, { offset: 0 });
    expect(last).toMatchObject({
      summary: "The last of 30 suppliers in this company, by code.",
      evidence: [{ label: "SUP-030" }],
    });
    expect(firstOrder).toMatchObject({
      summary: "The first of 9 purchase orders in this company, newest document date first.",
      evidence: [{ label: "PO-009" }],
    });
    expect(list).toHaveBeenCalledWith(context, expect.objectContaining({ kind: "order" }), undefined, { offset: 0 });
  });

  it("answers “my sales orders” for the company and says so", async () => {
    const order = {
      id: "so1",
      company_id: company,
      code: "SO-001",
      state: "approved",
      total_amount: "100.00",
      currency: "PKR",
      customer_name: "Summit Foods",
      document_date: "2026-12-01",
    };
    const list = vi.fn(async () => ({ items: [order], total: 1 }));
    const sales = { list } as unknown as NonNullable<AssistantSources["sales"]>;
    const [mine] = await conversation({ sales }, ["Show me all my sales orders"]);
    expect(mine).toMatchObject({
      status: "answered",
      summary:
        "I can't tell which sales orders you created, so this covers the whole company. 1 sales order in this company, newest document date first.",
    });
  });
});
