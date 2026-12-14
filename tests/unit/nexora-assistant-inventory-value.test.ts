import { describe, expect, it, vi } from "vitest";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import {
  answerInventoryQuestion,
  isInventoryQuestion,
} from "../../server/api/src/modules/assistant/inventory-questions.js";
import type { AssistantSources } from "../../server/api/src/modules/assistant/records.js";
import { readAssistantReport } from "../../server/api/src/modules/assistant/report-answers.js";

/**
 * Phase I (I5): one product's stock and value warehouse by warehouse, how products are valued, and the
 * D9 fix: a stock entry kept in another currency no longer empties the inventory-value report; it is
 * said apart from the base total, never converted or added to it.
 */
const company = "company-a";
const actor = (permissions = ["inventory.item.read", "inventory.stock.read", "inventory.bin.read"]) =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId: "user-a", displayName: "User A", permissions },
  }) as unknown as BankingActorContext;

const products = [
  {
    id: "prd-2",
    code: "PRD-002",
    name: "Slim LED Panel",
    unit: "Each",
    low_stock_level: "2000",
    track_inventory: true,
  },
  {
    id: "prd-9",
    code: "PRD-009",
    name: "Installation Service",
    unit: "Hour",
    low_stock_level: "0",
    track_inventory: false,
  },
  { id: "prd-5", code: "PRD-005", name: "Copper Wire", unit: "Metre", low_stock_level: "0", track_inventory: true },
];
const balances = [
  {
    product_id: "prd-2",
    warehouse_id: "wh-4",
    warehouse_name: "Islamabad Warehouse 1",
    quantity: "15",
    value: "166500",
  },
  {
    product_id: "prd-2",
    warehouse_id: "wh-5",
    warehouse_name: "Peshawar Warehouse 1",
    quantity: "1678",
    value: "18625800",
  },
  { product_id: "prd-2", warehouse_id: "wh-6", warehouse_name: "Multan Warehouse 1", quantity: "36", value: "399600" },
];

function sourcesFor(valuations: { product_id: string; method: string; version: number }[] = []) {
  const stock = {
    workspace: vi.fn(async function (
      this: unknown,
      _context: unknown,
      query: { product_id?: string; warehouse_id?: string; offset: number },
    ) {
      if (this !== stock) throw new Error("Called without its repository.");
      const rows = balances.filter(
        (row) =>
          (!query.product_id || row.product_id === query.product_id) &&
          (!query.warehouse_id || row.warehouse_id === query.warehouse_id),
      );
      return {
        base_currency: "PKR",
        balances: query.offset ? [] : rows,
        total_balances: rows.length,
        valuations: (query.offset ? [] : valuations)
          .filter((valuation) => !query.product_id || valuation.product_id === query.product_id)
          .map((valuation) => {
            const product = products.find((item) => item.id === valuation.product_id)!;
            return { ...valuation, product_code: product.code, product_name: product.name, reason: "Set up" };
          }),
      };
    }),
    valuationSummary: vi.fn(),
  };
  const inventory = {
    list: vi.fn(async function (this: unknown, _context: unknown, query: { search: string }) {
      if (this !== inventory) throw new Error("Called without its repository.");
      const search = query.search.toLowerCase();
      return {
        items: products.filter((item) => `${item.code} ${item.name}`.toLowerCase().includes(search)),
        next_cursor: null,
      };
    }),
    warehouses: vi.fn(async (_context: unknown, query: { search: string }) => ({
      items: [
        { id: "wh-5", code: "WH-005", name: "Peshawar Warehouse 1", status: "active" },
        { id: "wh-6", code: "WH-006", name: "Multan Warehouse 1", status: "active" },
      ].filter((item) => `${item.code} ${item.name}`.toLowerCase().includes(query.search.toLowerCase())),
      next_cursor: null,
    })),
  };
  return {
    stock,
    inventory,
    sources: {
      stock,
      inventory,
      clock: { read: async () => ({ today: "2026-12-09", timeZone: "Asia/Karachi" }) },
    } as unknown as AssistantSources,
  };
}
const ask = (sources: AssistantSources, question: string) =>
  answerInventoryQuestion(sources, actor(), company, question);

describe("one product's stock (I5)", () => {
  it("recognises product stock and valuation questions, leaving other product details alone", () => {
    for (const question of [
      "stock of PRD-002",
      "how much PRD-002 is in Karachi Warehouse 1",
      "how much Slim LED Panel do we have?",
      "where is PRD-002 stored",
      "PRD-002 stock value",
      "inventory value of Slim LED Panel",
      "valuation method of PRD-002",
      "which products use FIFO?",
    ])
      expect(isInventoryQuestion(question), question).toBe(true);
    for (const question of [
      "show PRD-002",
      "PRD-002 sale price",
      "Product PRD-001 details please",
      "total inventory value",
      "how many products do we have",
      "run a bank revaluation for USD",
      // Found while testing I5: counts of other records and money are never a product's stock.
      "How many sales orders do we have?",
      "How many employees do we have?",
      "how much money do we have in the bank",
    ])
      expect(isInventoryQuestion(question), question).toBe(false);
  });

  it("leaves a warehouse's stock value to the warehouse answer", async () => {
    const { sources, inventory } = sourcesFor();
    await ask(sources, "stock value of Peshawar Warehouse 1");
    expect(inventory.list).not.toHaveBeenCalled();
  });

  it("gives the quantity and value in each warehouse, with the average cost and method", async () => {
    const { sources } = sourcesFor([{ product_id: "prd-2", method: "weighted_average", version: 1 }]);
    const answer = await ask(sources, "stock of PRD-002");
    expect(answer).toMatchObject({
      status: "answered",
      summary:
        "PRD-002 Slim LED Panel has 1,729 Each on hand valued at PKR 19,191,900.00 (PKR 11,100.00 per Each on average) as of 9 Dec 2026 across 3 warehouses; Peshawar Warehouse 1 holds the most, from posted stock entries. That is below its low-stock level of 2,000 Each. It is valued by weighted average cost.",
    });
    expect(answer && "evidence" in answer && answer.evidence[0]).toMatchObject({
      source: "warehouse",
      label: "Peshawar Warehouse 1",
      detail: "1,678 Each · PKR 18,625,800.00 (97%)",
    });
  });

  it("finds a product by name and narrows to a warehouse", async () => {
    const { sources } = sourcesFor([{ product_id: "prd-2", method: "fifo", version: 2 }]);
    const answer = await ask(sources, "how much Slim LED Panel do we have in WH-006");
    expect(answer).toMatchObject({
      summary: expect.stringMatching(
        /^PRD-002 Slim LED Panel has 36 Each on hand in Multan Warehouse 1 \(WH-006\) valued at PKR 399,600\.00 .*FIFO/,
      ),
    });
  });

  it("says when a product holds nothing, has no method, isn't tracked, or doesn't exist", async () => {
    const { sources } = sourcesFor();
    expect(await ask(sources, "stock of PRD-005")).toMatchObject({
      summary: expect.stringMatching(/^PRD-005 Copper Wire has no stock on hand .*No valuation method is set for it/),
    });
    expect(await ask(sources, "stock of PRD-009")).toMatchObject({
      status: "help",
      message: expect.stringMatching(/doesn't track stock/),
    });
    expect(await ask(sources, "stock of PRD-404")).toMatchObject({
      message: "I couldn't find product PRD-404. Check the code and ask again.",
    });
    // A name that isn't one product is left to the other answers.
    expect(await ask(sources, "how much cable do we have")).toBeUndefined();
  });
});

describe("valuation methods (I5)", () => {
  it("names a product's method, or that none is set", async () => {
    const { sources } = sourcesFor([{ product_id: "prd-2", method: "weighted_average", version: 3 }]);
    expect(await ask(sources, "valuation method of PRD-002")).toMatchObject({
      summary:
        "PRD-002 Slim LED Panel is valued by weighted average cost (valuation version 3). Reason recorded: Set up",
    });
    expect(await ask(sources, "what is the valuation method for PRD-005")).toMatchObject({
      summary: expect.stringMatching(/^PRD-005 Copper Wire: no valuation method is set for it/),
    });
  });

  it("counts products by method, listing the less common one", async () => {
    const { sources } = sourcesFor([
      { product_id: "prd-2", method: "weighted_average", version: 1 },
      { product_id: "prd-5", method: "weighted_average", version: 1 },
      { product_id: "prd-9", method: "fifo", version: 1 },
    ]);
    const answer = await ask(sources, "which products use FIFO?");
    expect(answer).toMatchObject({
      summary: expect.stringMatching(
        /^1 product is valued by FIFO \(first in, first out\)\. 3 products have a valuation method: 2 products by weighted average cost and 1 product by FIFO \(first in, first out\)\. Those valued by FIFO/,
      ),
      evidence: [expect.objectContaining({ label: "PRD-009" })],
    });
  });
});

describe("inventory value in another currency (D9)", () => {
  const report = (summary: unknown) => {
    const { sources, stock } = sourcesFor();
    stock.valuationSummary.mockResolvedValue(summary);
    return readAssistantReport(sources, actor(), company, { kind: "report", report: "inventory-value" } as never, 20);
  };
  const row = {
    id: "op-1",
    code: "STK-001",
    kind: "opening",
    date: "2025-07-01",
    value: "1000.00",
    total: "1000.00",
    count: 1,
  };

  it("keeps the base total and says entries in another currency apart", async () => {
    const answer = await report({
      asOf: "2026-12-09",
      currency: "PKR",
      rows: [row],
      others: [{ currency: "USD", total: "250.00000000", count: 2 }],
    });
    expect(answer?.summary).toBe(
      "Total inventory value as of 2026-12-09: PKR 1,000.00, from posted stock entries across all warehouses. Stock entries kept in another currency (posted while the company's base currency was different) are not converted or included: USD 250.00 in 2 movements. This is the live figure from posted records. The tiles on the role dashboards (such as the CEO Executive Command Centre) still show prototype sample figures, so they won't match it.",
    );
  });

  it("answers even when no entry is in the base currency, and is unchanged without others", async () => {
    expect(
      (
        await report({
          asOf: "2026-12-09",
          currency: "PKR",
          rows: [],
          others: [{ currency: "USD", total: "5", count: 1 }],
        })
      )?.summary,
    ).toBe(
      "No stock is valued in PKR as of 2026-12-09. Stock entries kept in another currency (posted while the company's base currency was different) are not converted or included: USD 5 in 1 movement.",
    );
    expect((await report({ asOf: "2026-12-09", currency: "PKR", rows: [row], others: [] }))?.summary).toBe(
      "Total inventory value as of 2026-12-09: PKR 1,000.00, from posted stock entries across all warehouses. This is the live figure from posted records. The tiles on the role dashboards (such as the CEO Executive Command Centre) still show prototype sample figures, so they won't match it.",
    );
    expect(await report({ asOf: "2026-12-09", currency: "PKR", rows: [], others: [] })).toBeUndefined();
  });
});
