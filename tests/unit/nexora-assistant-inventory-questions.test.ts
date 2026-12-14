import { describe, expect, it, vi } from "vitest";
import type { AssistantAnswer } from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import { actionDefinition, type ActionSources } from "../../server/api/src/modules/assistant/actions/definitions.js";
import {
  confirmAction,
  startAction,
  type ActionRuntime,
} from "../../server/api/src/modules/assistant/actions/engine.js";
import { matchActionRequest } from "../../server/api/src/modules/assistant/actions/requests.js";
import {
  answerInventoryQuestion,
  isInventoryQuestion,
} from "../../server/api/src/modules/assistant/inventory-questions.js";
import type { AssistantSources } from "../../server/api/src/modules/assistant/service.js";
import { MemoryActions } from "./assistant-action-memory.js";

/**
 * Phase I (I2): warehouses. What each warehouse holds and what it is worth, from Stock's posted
 * ledger read page by page and summed exactly; changing a warehouse's details through the
 * Warehouses screen's own save with the record's version.
 */
const company = "company-a";
const actor = (permissions = ["inventory.stock.read", "inventory.bin.read", "inventory.bin.create"]) =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId: "user-a", displayName: "User A", permissions },
  }) as unknown as BankingActorContext;

const warehouse = (id: string, code: string, name: string, status = "active") => ({
  id,
  company_id: company,
  code,
  name,
  location_id: null,
  location_name: null,
  address: "Main Road",
  contact_name: "Asif",
  phone: "",
  email: "",
  notes: "",
  status,
  version: 3,
  created_at: "",
  updated_at: "",
});
const warehouses = [
  warehouse("wh-1", "WH-001", "Lahore Warehouse 1"),
  warehouse("wh-10", "WH-010", "Lahore Warehouse 10"),
  warehouse("wh-2", "WH-002", "Karachi Store"),
  warehouse("wh-3", "WH-003", "Empty Depot"),
];
/** 150 balances in Lahore 1 (two pages), one in Lahore 10, two in Karachi (one sold out, one below zero). */
const balances = [
  ...Array.from({ length: 150 }, (_, index) => ({
    product_id: `p-${index}`,
    product_code: `PRD-${String(index + 1).padStart(3, "0")}`,
    product_name: `Lamp ${index + 1}`,
    warehouse_id: "wh-1",
    warehouse_name: "Lahore Warehouse 1",
    unit: "Each",
    quantity: "2.5000",
    value: "10.10000000",
  })),
  {
    product_id: "p-x",
    product_code: "PRD-900",
    product_name: "Fan",
    warehouse_id: "wh-10",
    warehouse_name: "Lahore Warehouse 10",
    unit: "Each",
    quantity: "4.0000",
    value: "400.00000000",
  },
  {
    product_id: "p-y",
    product_code: "PRD-901",
    product_name: "Cable",
    warehouse_id: "wh-2",
    warehouse_name: "Karachi Store",
    unit: "Metre",
    quantity: "0.0000",
    value: "0.00000000",
  },
  {
    product_id: "p-z",
    product_code: "PRD-902",
    product_name: "Switch",
    warehouse_id: "wh-2",
    warehouse_name: "Karachi Store",
    unit: "Each",
    quantity: "-3.0000",
    value: "-30.00000000",
  },
];

function fakeSources() {
  const stock = {
    workspace: vi.fn(async function (
      this: unknown,
      _context: unknown,
      query: { warehouse_id?: string; limit: number; offset: number },
    ) {
      if (this !== stock) throw new Error("Called without its repository.");
      const rows = balances.filter((row) => !query.warehouse_id || row.warehouse_id === query.warehouse_id);
      return {
        base_currency: "PKR",
        balances: rows.slice(query.offset, query.offset + query.limit),
        total_balances: rows.length,
      };
    }),
    valuationSummary: vi.fn(),
  };
  const inventory = {
    warehouses: vi.fn(async (_context: unknown, query: { search: string }) => ({
      items: warehouses.filter((item) =>
        `${item.code} ${item.name}`.toLowerCase().includes(query.search.toLowerCase()),
      ),
      next_cursor: null,
    })),
  };
  return { stock, inventory } as unknown as AssistantSources & { stock: typeof stock };
}
const ask = (question: string, context = actor()) => answerInventoryQuestion(fakeSources(), context, company, question);
const said = (answer: AssistantAnswer | undefined) =>
  answer?.status === "answered" ? answer.summary : answer && "message" in answer ? answer.message : undefined;

describe("what each warehouse holds (I2)", () => {
  it("takes stock questions about warehouses and leaves other records and requests alone", () => {
    for (const question of [
      "stock in WH-002",
      "what is in Lahore Warehouse 1?",
      "what's in the Karachi store",
      "inventory value by warehouse",
      "which warehouse holds the most stock?",
      "stock value per warehouse",
      "how many products are in WH-003",
    ])
      expect(isInventoryQuestion(question), question).toBe(true);
    for (const question of [
      "stock transfers this month",
      "create a warehouse",
      "deactivate warehouse WH-002",
      "list warehouses",
      // I4 answers "stock movements in WH-002" (nexora-assistant-stock-movements.test.ts); plain lists stay the reader's.
      "list stock movements",
      "purchase orders by warehouse",
    ])
      expect(isInventoryQuestion(question), question).toBe(false);
  });

  it("reads every page of a warehouse's stock and sums it exactly", async () => {
    const answer = await ask("stock in WH-001");
    expect(said(answer)).toMatch(/^Lahore Warehouse 1 \(WH-001\) holds 150 products valued at PKR 1,515\.00 as of /);
    expect(answer).toMatchObject({ has_more: true });
    expect(answer?.status === "answered" && answer.evidence[0]).toMatchObject({
      source: "product",
      detail: "Lamp 1 · 2.5 Each · PKR 10.10",
    });
  });

  it("finds a warehouse by its whole name, the longer name first, and says stock below zero", async () => {
    expect(said(await ask("what is in Lahore Warehouse 10?"))).toMatch(
      /^Lahore Warehouse 10 \(WH-010\) holds 1 product/,
    );
    expect(said(await ask("what is in Lahore Warehouse 1?"))).toMatch(
      /^Lahore Warehouse 1 \(WH-001\) holds 150 products/,
    );
    expect(said(await ask("what's in the Karachi store"))).toMatch(
      /^Karachi Store \(WH-002\) holds 1 product valued at PKR -30\.00 .*1 product is below zero there\./,
    );
    expect(said(await ask("stock in WH-003"))).toMatch(/^Empty Depot \(WH-003\) holds no stock as of/);
    expect(said(await ask("stock in WH-099"))).toBe("I couldn't find warehouse WH-099. Check the code and ask again.");
    expect(said(await ask("what is in the Lahore warehouse?"))).toBe(
      "Several warehouses match that name. Name the warehouse by its code, such as WH-002.",
    );
  });

  it("ranks warehouses by value, with each one's share and the empty ones named", async () => {
    const answer = await ask("inventory value by warehouse");
    expect(said(answer)).toMatch(
      /^Stock on hand as of .* is valued at PKR 1,885\.00 across 3 warehouses, from posted stock entries\. By warehouse, largest first: Lahore Warehouse 1 holds the most \(PKR 1,515\.00\)\. Empty Depot \(WH-003\) holds nothing\.$/,
    );
    expect(answer?.status === "answered" && answer.evidence.map((row) => row.detail)).toEqual([
      "Lahore Warehouse 1 · 150 products · PKR 1,515.00 (80.3%)",
      "Lahore Warehouse 10 · 1 product · PKR 400.00 (21.2%)",
      "Karachi Store · 1 product · PKR -30.00 (-1.5%)",
    ]);
  });

  it("needs inventory.stock.read", async () => {
    expect(said(await ask("stock in WH-001", actor(["inventory.bin.read"])))).toMatch(
      /needs inventory\.stock\.read, which you don't have in this company/,
    );
  });
});

describe("changing a warehouse (I2)", () => {
  it("reads change requests and saves one detail with the rest of the record and its version", async () => {
    expect(matchActionRequest("change warehouse WH-002")).toMatchObject({
      definition: { id: "warehouse.update" },
      request: { identifier: "WH-002" },
    });
    const saved = vi.fn(async (_context: unknown, _id: string, input: Record<string, unknown>) => ({
      record: { ...warehouses[2], ...input, version: 4 },
    }));
    const store = new MemoryActions();
    const runtime: ActionRuntime = {
      action: {
        sources: {
          warehouses: {
            warehouses: async (_context: unknown, query: { search: string }) => ({
              items: warehouses.filter((item) => item.code === query.search),
              next_cursor: null,
            }),
            saveWarehouse: saved,
            getWarehouse: async () => ({ ...warehouses[2], notes: "Night shift only" }),
            lookups: async () => ({ items: [], next_cursor: null }),
          },
        } as unknown as ActionSources,
        context: actor(),
        company,
        today: async () => "2026-12-08",
      },
      owner: { tenantId: "tenant-a", companyId: company, userId: "user-a" },
      conversationId: "6a1e2f3a-4b5c-4d6e-8f7a-9b0c1d2e3f99",
      store,
    };
    const definition = actionDefinition("warehouse.update")!;
    expect(definition.private).toBe(true);
    const review = await startAction(runtime, definition, {
      identifier: "WH-002",
      fields: { notes: "Night shift only" },
    });
    if (review.status !== "action") throw new Error(JSON.stringify(review));
    expect(review.action.summary).toEqual([{ field: "Notes", before: "—", value: "Night shift only" }]);
    expect(await confirmAction(runtime, definition, review.action.id, review.action.version)).toMatchObject({
      state: "completed",
    });
    expect(saved.mock.calls[0]![2]).toEqual({
      company_id: company,
      name: "Karachi Store",
      location_id: null,
      address: "Main Road",
      contact_name: "Asif",
      phone: "",
      email: "",
      notes: "Night shift only",
      status: "active",
      expected_version: 3,
    });
  });
});
