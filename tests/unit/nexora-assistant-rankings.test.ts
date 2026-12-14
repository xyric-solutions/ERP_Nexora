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

type Product = {
  id: string;
  company_id: string;
  code: string;
  name: string;
  status: string;
  track_inventory: boolean;
  on_hand_quantity: string | null;
  low_stock_level: string;
  unit: string;
  currency: string;
  sale_price: string;
  cost: string;
};
const product = (n: number, sale_price: string, extra: Partial<Product> = {}): Product => ({
  id: `p${n}`,
  company_id: company,
  code: `PRD-00${n}`,
  name: `Panel ${n}`,
  status: "active",
  track_inventory: true,
  on_hand_quantity: `${n * 10}`,
  low_stock_level: "5",
  unit: "pcs",
  currency: "PKR",
  sale_price,
  cost: "100.00",
  ...extra,
});

/** An inventory source listing the products in code order, a page of two at a time. */
function inventory(products: Product[]) {
  const list = vi.fn(async (_actor: unknown, query: { status?: string; cursor?: string }) => {
    const rows = products.filter((row) => !query.status || row.status === query.status);
    const start = Number(query.cursor ?? 0);
    const items = rows.slice(start, start + 2);
    return { items, next_cursor: start + 2 < rows.length ? String(start + 2) : null };
  });
  return { inventory: { list } as unknown as NonNullable<AssistantSources["inventory"]> };
}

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

const answered = (answer: AssistantAnswer | undefined) => {
  if (answer?.status !== "answered") throw new Error(`Expected an answer, got ${JSON.stringify(answer)}`);
  return answer;
};
const labels = (answer: AssistantAnswer | undefined) => answered(answer).evidence.map((row) => row.label);

describe("Nexora assistant rankings", () => {
  it("parses top and bottom N by a number field", () => {
    for (const [question, rank, count] of [
      ["top 5 products by per unit price", { field: "sale_price" }, 5],
      ["Top 5 products by price", { field: "sale_price" }, 5],
      ["Show me the top 3 items by unit price", { field: "sale_price" }, 3],
      ["bottom 3 products by cost", { field: "cost", lowest: true }, 3],
      ["top products by lowest price", { field: "sale_price", lowest: true }, 10],
      ["Which product has the highest price?", { field: "sale_price" }, 1],
      ["Which 3 items have the lowest stock?", { field: "on_hand", lowest: true }, 3],
      ["products with the most stock", { field: "on_hand" }, 10],
      ["What are the 5 most expensive products?", { field: "sale_price" }, 5],
      ["cheapest product", { field: "sale_price", lowest: true }, 1],
      ["the cheapest 2 items", { field: "sale_price", lowest: true }, 2],
      ["Top five products by selling price", { field: "sale_price" }, 5],
      ["What's our most expensive product currently?", { field: "sale_price" }, 1],
      ["top 3 products by price right now", { field: "sale_price" }, 3],
    ] as const) {
      expect(parseAssistantQuestion(question), question).toEqual({
        kind: "directory",
        action: "list",
        source: "product",
        noun: "products",
        rank,
        position: { start: 1, count },
      });
    }
    expect(parseAssistantQuestion("top 5 sales orders by total")).toMatchObject({
      source: "sales-order",
      rank: { field: "total" },
      position: { start: 1, count: 5 },
    });
    expect(parseAssistantQuestion("top 5 active products by price")).toMatchObject({
      filter: { field: "status", value: "active" },
    });
    expect(parseAssistantQuestion("top 5 products by price in usd")).toMatchObject({
      filter: { field: "currency", value: "usd" },
    });
  });

  it("does not rank by a field the records cannot be ranked by", () => {
    expect(parseAssistantQuestion("top 5 suppliers by email")).toBeNull();
    expect(parseAssistantQuestion("top 5 products by status")).toBeNull();
    expect(parseAssistantQuestion("list products by price")).toBeNull();
    expect(parseAssistantQuestion("top 500 products by price")).toBeNull();
  });

  it("reads a product's sale price and cost", () => {
    expect(parseAssistantQuestion("What is the price of PRD-001?")).toMatchObject({
      kind: "record",
      source: "product",
      field: "sale_price",
    });
    expect(parseAssistantQuestion("unit cost of PRD-001")).toMatchObject({ source: "product", field: "cost" });
  });

  it("maps Gemini's ranking to the same list question, and checks the field can be ranked", () => {
    const read = (value: object) =>
      dataIntent(understandingSchema.parse({ language: "en", scope: "data", intent: "directory-list", ...value }));
    expect(read({ source: "product", rank_field: "sale_price", position_count: 5 })).toEqual({
      kind: "directory",
      action: "list",
      source: "product",
      noun: "products",
      rank: { field: "sale_price" },
      position: { start: 1, count: 5 },
    });
    expect(read({ source: "product", rank_field: "cost", rank_order: "lowest" })).toMatchObject({
      rank: { field: "cost", lowest: true },
      position: { start: 1, count: 10 },
    });
    expect(read({ source: "product", rank_field: "sale_price", rank_count: 1 })).toMatchObject({
      position: { start: 1, count: 1 },
    });
    expect(read({ source: "product", rank_field: "sale_price", position: 2 })).toMatchObject({
      position: { start: 2, count: 1 },
    });
    // A field the model fills with "" is read as left out, not as an unusable reply.
    expect(
      read({ source: "product", rank_field: "sale_price", rank_count: 3, period: "", help_query: "", as_of: "" }),
    ).toMatchObject({ rank: { field: "sale_price" }, position: { start: 1, count: 3 } });
    expect(read({ source: "customer", rank_field: "email" })).toBeNull();
    expect(
      dataIntent(
        understandingSchema.parse({
          language: "en",
          scope: "data",
          intent: "directory-count",
          source: "product",
          rank_field: "sale_price",
        }),
      ),
    ).toBeNull();
  });

  it("answers the top products by unit price across every page, highest first", async () => {
    const sources = inventory([
      product(1, "500.00"),
      product(2, "1500.00"),
      product(3, "250.00"),
      product(4, "1500.00"),
      product(5, "900.00"),
    ]);
    const [top] = await conversation(sources, ["top 3 products by per unit price"]);
    expect(labels(top)).toEqual(["PRD-002", "PRD-004", "PRD-005"]);
    expect(answered(top).summary).toBe(
      "The 3 products with the highest sale price in this company, of 5, highest first.",
    );
    expect(answered(top).evidence[0]!.detail).toBe("Panel 2 · Sale price: PKR 1,500.00");
  });

  it("answers the single cheapest product and follows up on it", async () => {
    const sources = inventory([product(1, "500.00"), product(2, "250.00"), product(3, "900.00")]);
    const [cheapest, stock, next] = await conversation(sources, [
      "Which product has the lowest price?",
      "And its stock?",
      "And the next one?",
    ]);
    expect(labels(cheapest)).toEqual(["PRD-002"]);
    expect(answered(cheapest).summary).toBe("The product with the lowest sale price in this company, of 3 products.");
    expect(answered(stock).evidence).toEqual([
      expect.objectContaining({ label: "PRD-002", detail: "On hand: 20 pcs" }),
    ]);
    expect(labels(next)).toEqual(["PRD-001"]);
  });

  it("leaves out products with no stock to rank and says so", async () => {
    const service = product(3, "90.00", { track_inventory: false, on_hand_quantity: null });
    const sources = inventory([product(1, "1.00"), product(2, "1.00"), service]);
    const [answer] = await conversation(sources, ["top 5 products by stock"]);
    expect(labels(answer)).toEqual(["PRD-002", "PRD-001"]);
    expect(answered(answer).summary).toBe(
      "All 2 products in this company, by stock on hand, highest first. 1 product has no stock on hand and is not ranked.",
    );
  });

  it("does not rank prices in different currencies against each other", async () => {
    const sources = inventory([product(1, "500.00"), product(2, "9.00", { currency: "USD" }), product(3, "700.00")]);
    const [mixed, pkr] = await conversation(sources, ["top 5 products by price", "top 5 products by price in PKR"]);
    expect(answered(mixed).evidence).toEqual([]);
    expect(answered(mixed).summary).toBe(
      "The products in this company are in more than one currency (PKR, USD), so I can't rank them by sale price without converting between currencies. Ask for one currency, for example “top 5 products by sale price in PKR”.",
    );
    expect(labels(pkr)).toEqual(["PRD-003", "PRD-001"]);
    expect(answered(pkr).summary).toBe(
      "All 2 matching products in this company (currency: PKR), by sale price, highest first.",
    );
  });
});
