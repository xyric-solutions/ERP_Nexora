import { describe, expect, it, vi } from "vitest";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import {
  answerManufacturingQuestion,
  isManufacturingQuestion,
} from "../../server/api/src/modules/assistant/manufacturing-questions.js";
import type { AssistantSources } from "../../server/api/src/modules/assistant/records.js";
import { ManufacturingError } from "../../server/api/src/modules/manufacturing/source-repository.js";

/**
 * Phase M (M1): manufacturing questions. A product's components (its BOM) and where a material is
 * used; open production plans; one order's progress (D12: issued and completed from posted Stock
 * movements); open orders by product; what an order or a quantity needs and what is short; a
 * material's balance in a warehouse; and topics Manufacturing has no screen for.
 */
const company = "company-a";
const actor = () =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId: "user-a", displayName: "User A", permissions: [] },
  }) as unknown as BankingActorContext;

const product = (id: string, code: string, name: string, unit = "Each") => ({ id, code, name, unit });
const finished = [product("p-23", "PRD-023", "Slim Motion Sensor"), product("p-52", "PRD-052", "Smart Cable Reel")];
const materials = [
  ...finished,
  product("p-545", "PRD-545", "Sensor Board"),
  product("p-494", "PRD-494", "Copper Wire", "Metre"),
  product("p-3", "PRD-003", "Cable Drum"),
];
const warehouses = [product("wh-2", "WH-002", "Lahore Warehouse 1"), product("wh-3", "WH-003", "Karachi Warehouse 1")];

const bomLine = (id: string, quantity: string, warehouse: string | null) => {
  const item = materials.find((entry) => entry.id === id)!;
  return {
    product_id: id,
    product_code: item.code,
    product_name: item.name,
    quantity,
    unit: item.unit,
    warehouse_id: warehouse,
  };
};
const boms = [
  {
    id: "bom-1",
    company_id: company,
    code: "BOM-001",
    product_id: "p-23",
    product_code: "PRD-023",
    product_name: "Slim Motion Sensor",
    output_quantity: "1",
    unit: "Each",
    notes: "",
    component_count: 2,
    template_name: "Standard",
    lines: [bomLine("p-545", "1", "wh-2"), bomLine("p-494", "4", "wh-3")],
    version: 1,
    created_at: "",
    updated_at: "",
  },
  {
    id: "bom-2",
    company_id: company,
    code: "BOM-002",
    product_id: "p-52",
    product_code: "PRD-052",
    product_name: "Smart Cable Reel",
    output_quantity: "1",
    unit: "Each",
    notes: "",
    component_count: 2,
    lines: [bomLine("p-3", "4", "wh-2"), bomLine("p-494", "3", "wh-2")],
    version: 1,
    created_at: "",
    updated_at: "",
  },
];
const recipeLine = (id: string, quantity: string, warehouse: string) => {
  const item = materials.find((entry) => entry.id === id)!;
  return {
    product_id: id,
    product_code: item.code,
    product_name: item.name,
    category: "",
    description: "",
    bom_quantity: quantity,
    quantity,
    standard_quantity: quantity,
    remark: "",
    unit: item.unit,
    unit_snapshot: null,
    warehouse_id: warehouse,
    warehouse_name: warehouses.find((entry) => entry.id === warehouse)!.name,
  };
};
const order = (
  code: string,
  state: string,
  quantity: string,
  issued: string,
  completed: string,
  productId = "p-23",
) => ({
  id: `mo-${code}`,
  company_id: company,
  code,
  product_id: productId,
  product_code: productId === "p-23" ? "PRD-023" : "PRD-052",
  product_name: productId === "p-23" ? "Slim Motion Sensor" : "Smart Cable Reel",
  plan_id: null,
  plan_code: null,
  quantity,
  unit: "Each",
  order_date: "2026-11-02",
  project_id: null,
  project_name: null,
  location_id: null,
  location_name: null,
  state,
  notes: "",
  created_by: "user-b",
  created_by_name: "Maker",
  approved_by_name: state === "approved" ? "Approver One" : null,
  approved_at: null,
  issued_quantity: issued,
  completed_quantity: completed,
  events: [],
  version: 2,
  created_at: "",
  updated_at: "",
  recipe: {
    bom_id: "bom-1",
    bom_code: "BOM-001",
    bom_version: 1,
    template_name: "Standard",
    product_id: productId,
    product_code: "PRD-023",
    product_name: "Slim Motion Sensor",
    output_quantity: "1",
    quantity,
    unit: "Each",
    warehouse_id: null,
    currency: "PKR",
    decimal_places: 2,
    lines: [recipeLine("p-545", quantity, "wh-2"), recipeLine("p-494", String(Number(quantity) * 4), "wh-3")],
    charges: [],
    estimated_charges: "0",
    notes: "",
  },
});
const orders = [
  order("MO-001", "approved", "10", "6", "4"),
  order("MO-002", "approved", "5", "5", "5"),
  order("MO-003", "draft", "8", "0", "0"),
  order("MO-004", "approved", "3", "0", "0", "p-52"),
];
const plans = [
  {
    id: "pp-1",
    code: "PP-001",
    product_id: "p-23",
    product_code: "PRD-023",
    product_name: "Slim Motion Sensor",
    planned_quantity: "12",
    unit: "Each",
    state: "draft",
  },
  {
    id: "pp-2",
    code: "PP-002",
    product_id: "p-52",
    product_code: "PRD-052",
    product_name: "Smart Cable Reel",
    planned_quantity: "7",
    unit: "Each",
    state: "draft",
  },
  {
    id: "pp-3",
    code: "PP-003",
    product_id: "p-23",
    product_code: "PRD-023",
    product_name: "Slim Motion Sensor",
    planned_quantity: "4",
    unit: "Each",
    state: "converted",
  },
];
/** On hand by product × warehouse. */
const onHand: Record<string, string> = { "p-545|wh-2": "3", "p-494|wh-3": "100", "p-3|wh-2": "50", "p-494|wh-2": "2" };

function sourcesFor(options: { refuse?: boolean } = {}) {
  const search = (items: { code: string; name: string }[], text: string) =>
    items.filter((item) => !text || `${item.code} ${item.name}`.toLowerCase().includes(text.toLowerCase()));
  const manufacturing = {
    lookups: vi.fn(async function (this: unknown, _context: unknown, query: { kind: string; search: string }) {
      if (this !== manufacturing) throw new Error("Called without its repository.");
      if (options.refuse) throw new ManufacturingError(403, "FORBIDDEN", "No.");
      const list = query.kind === "warehouse" ? warehouses : query.kind === "finished_product" ? finished : materials;
      return { items: search(list, query.search), next_cursor: null };
    }),
    boms: vi.fn(async function (this: unknown, _context: unknown, query: { search: string }) {
      if (this !== manufacturing) throw new Error("Called without its repository.");
      return { items: boms.filter((bom) => !query.search || bom.code === query.search), next_cursor: null };
    }),
    bomByProduct: vi.fn(async (_context: unknown, _company: string, id: string) => {
      const bom = boms.find((entry) => entry.product_id === id);
      if (!bom) throw new ManufacturingError(409, "BOM_REQUIRED", "Create a Bill of Materials for this product first.");
      return bom;
    }),
    orders: vi.fn(async function (this: unknown, _context: unknown, query: { search: string }) {
      if (this !== manufacturing) throw new Error("Called without its repository.");
      return {
        items: orders.filter(
          (entry) => !query.search || entry.code === query.search || entry.product_code === query.search,
        ),
        next_cursor: null,
      };
    }),
    getOrder: vi.fn(async (_context: unknown, _company: string, id: string) =>
      orders.find((entry) => entry.id === id)!,
    ),
    plans: vi.fn(async (_context: unknown, query: { search: string; state?: string }) => ({
      items: plans.filter(
        (plan) => (!query.state || plan.state === query.state) && (!query.search || plan.product_code === query.search),
      ),
      next_cursor: null,
    })),
    requirements: vi.fn(async (_context: unknown, query: { product_id: string; quantity: string }) => {
      const bom = boms.find((entry) => entry.product_id === query.product_id)!;
      const lines = bom.lines.map((line) => ({
        ...recipeLine(line.product_id, String(Number(line.quantity) * Number(query.quantity)), line.warehouse_id!),
      }));
      return {
        recipe: { ...order("X", "draft", query.quantity, "0", "0").recipe, bom_code: bom.code, lines },
        availability: lines.map((line) => {
          const held = onHand[`${line.product_id}|${line.warehouse_id}`] ?? "0";
          const short = Math.max(0, Number(line.quantity) - Number(held));
          return {
            product_id: line.product_id,
            warehouse_id: line.warehouse_id,
            warehouse_name: line.warehouse_name,
            on_hand: held,
            required_quantity: line.quantity,
            shortage: String(short),
            as_of: "2026-12-09",
          };
        }),
      };
    }),
    materialBalance: vi.fn(async (_context: unknown, query: { product_id: string; warehouse_id?: string }) => ({
      product_id: query.product_id,
      category: "Components",
      unit: materials.find((entry) => entry.id === query.product_id)!.unit,
      warehouse_id: query.warehouse_id ?? null,
      on_hand: query.warehouse_id ? (onHand[`${query.product_id}|${query.warehouse_id}`] ?? "0") : null,
      as_of: "2026-12-09",
    })),
  };
  return { manufacturing } as unknown as AssistantSources;
}

const ask = async (question: string, sources = sourcesFor()) => {
  const answer = await answerManufacturingQuestion(sources, actor(), company, question);
  return answer as (typeof answer & { summary?: string; message?: string; evidence?: { label: string }[] }) | undefined;
};
const text = (answer: Awaited<ReturnType<typeof ask>>) => answer?.summary ?? answer?.message ?? "";

describe("Phase M (M1): manufacturing questions", () => {
  it("lists a product's components from its BOM, by code or name", async () => {
    for (const question of [
      "What are the components of PRD-023?",
      "what goes into Slim Motion Sensor",
      "show the BOM for PRD-023",
      "what is PRD-023 made of",
    ]) {
      const answer = await ask(question);
      expect(answer?.status, question).toBe("answered");
      expect(text(answer)).toContain(
        "PRD-023 Slim Motion Sensor is made from 2 components for every 1 Each (BOM-001, Standard)",
      );
      expect(text(answer)).toContain("1 Each of PRD-545 Sensor Board; 4 Metre of PRD-494 Copper Wire");
      expect(answer?.evidence?.map((row) => row.label)).toEqual(["PRD-545", "PRD-494"]);
    }
  });

  it("says when a product has no BOM or isn't manufactured, and leaves other components alone", async () => {
    expect(text(await ask("what are the components of PRD-545"))).toContain(
      "PRD-545 Sensor Board isn't set up as a manufactured product",
    );
    expect(text(await ask("components of PRD-999"))).toBe("");
    expect(text(await ask("what are the components of PRD-999"))).toContain("couldn't find exactly one");
    // Not a product: left to the other answers (a salary structure's pay components).
    expect(await ask("what are the components of salary structure SAL-001")).toBeUndefined();
  });

  it("finds where a material is used", async () => {
    const answer = await ask("which products use PRD-494");
    expect(text(answer)).toBe(
      "PRD-494 Copper Wire is a component of 2 bills of materials: PRD-023 Slim Motion Sensor (4 Metre per 1 Each); PRD-052 Smart Cable Reel (3 Metre per 1 Each).",
    );
    expect(answer?.evidence?.map((row) => row.label)).toEqual(["BOM-001", "BOM-002"]);
    expect(text(await ask("where is PRD-003 used"))).toContain("component of 1 bill of materials");
  });

  it("reads an order's progress from posted issues and completions (D12)", async () => {
    expect(text(await ask("what is the progress of MO-001"))).toBe(
      "MO-001 (PRD-023 Slim Motion Sensor) is in progress: 10 Each ordered; materials issued for 6 Each (60%); 4 Each completed (40%); 6 Each still to produce. 2 Each have materials issued but not completed yet. Approved by Approver One. Counted from posted Stock movements only; a movement not posted yet isn't included.",
    );
    expect(text(await ask("how far is MO-002"))).toContain(
      "MO-002 (PRD-023 Slim Motion Sensor) is complete: all 5 Each produced",
    );
    expect(text(await ask("status of MO-003"))).toContain("is a draft, not approved yet: 8 Each ordered");
    expect(text(await ask("how much of MO-004 is completed"))).toContain("approved but not started");
    expect(text(await ask("progress of MO-404"))).toContain("couldn't find manufacturing order MO-404");
  });

  it("works out what an order still needs and what is short", async () => {
    const answer = await ask("material shortages for MO-001");
    // 4 batches left of 10: 4 Each of PRD-545 (3 on hand in WH-002) and 16 Metre of PRD-494 (100 in WH-003).
    expect(text(answer)).toContain(
      "MO-001 (PRD-023 Slim Motion Sensor) still needs materials for 4 Each of its 10 Each",
    );
    expect(text(answer)).toContain("1 material is short: PRD-545 short 1 Each in Lahore Warehouse 1.");
    expect(text(answer)).toContain(
      "Short: 4 Each of PRD-545 Sensor Board, 3 Each on hand in Lahore Warehouse 1, short 1 Each",
    );
    expect(answer?.evidence?.[0]?.label).toBe("MO-001");
    expect(text(await ask("material requirements for MO-002"))).toContain("already issued, so it needs nothing more");
  });

  it("works out what making a quantity needs, and whether it can be made", async () => {
    const answer = await ask("can we make 2 PRD-052");
    expect(text(answer)).toContain("Making 2 Each of PRD-052 Smart Cable Reel needs 2 materials (from BOM-002).");
    expect(text(answer)).toContain("1 material is short: PRD-494 short 4 Metre in Lahore Warehouse 1.");
    const fine = await ask("what do we need to make 1 Slim Motion Sensor");
    expect(text(fine)).toContain("Every material is available in its warehouse.");
    expect(text(fine)).toContain("Needed: 1 Each of PRD-545 Sensor Board, 3 Each on hand in Lahore Warehouse 1");
  });

  it("lists open manufacturing orders, by product and waiting for approval", async () => {
    const open = await ask("show open manufacturing orders");
    expect(text(open)).toBe(
      "3 open manufacturing orders (not fully completed): 1 draft not approved yet, 1 approved but not started, 1 in progress.",
    );
    expect(open?.evidence?.map((row) => row.label)).toEqual(["MO-001", "MO-003", "MO-004"]);
    const mine = await ask("open manufacturing orders for PRD-023");
    expect(text(mine)).toContain("2 open manufacturing orders for PRD-023 Slim Motion Sensor");
    expect(text(mine)).toContain("Together 14 Each still to produce.");
    expect(text(await ask("manufacturing orders waiting for approval"))).toContain(
      "1 manufacturing order is waiting for approval.",
    );
    expect(text(await ask("open manufacturing orders for Unknown Widget"))).toContain("couldn't find exactly one");
  });

  it("lists production plans not converted yet", async () => {
    const all = await ask("open production plans");
    expect(text(all)).toBe("2 production plans are open (draft, not converted to a manufacturing order yet).");
    expect(text(await ask("production plans not converted yet"))).toContain("2 production plans are open");
    expect(text(await ask("production plans for PRD-023"))).toContain("Together they plan 12 Each.");
  });

  it("reads a material's balance in one warehouse", async () => {
    expect(text(await ask("material balance of PRD-494 in WH-003"))).toBe(
      "PRD-494 Copper Wire has 100 Metre on hand in Karachi Warehouse 1 (WH-003) as of 9 Dec 2026 (category Components), from posted stock entries.",
    );
    expect(text(await ask("material balance of PRD-494"))).toContain("is read for one warehouse");
  });

  it("says what Manufacturing doesn't have yet", async () => {
    for (const [question, topic] of [
      ["show the routing for PRD-023", "Routings aren't"],
      ["which work centres are overloaded", "Work centres aren't"],
      ["run MRP for next month", "MRP (material requirements planning) isn't"],
      ["what is our WIP in production", "Work in progress (WIP) reporting isn't"],
      ["how much scrap did production have last month", "Production scrap isn't"],
      ["production variance for MO-001", "Production variance reporting isn't"],
      ["which orders are subcontracted", "Subcontracting isn't"],
    ]) {
      expect(text(await ask(question!)), question).toContain(`${topic} available in Nexora yet`);
    }
    // Not Manufacturing's: a bank's routing number, an asset's scrap, payslips released.
    for (const question of [
      "what is the routing number of BA-001",
      "scrap asset FA-001",
      "release payslips for November",
    ])
      expect(isManufacturingQuestion(question), question).toBe(false);
  });

  it("leaves requests and record lists to the actions and the record reader", async () => {
    for (const question of [
      "create a BOM for PRD-023",
      "approve MO-003",
      "list manufacturing orders",
      "show MO-001",
      "list BOMs",
    ])
      expect(isManufacturingQuestion(question), question).toBe(false);
  });

  it("says plainly when Manufacturing can't be read", async () => {
    expect(text(await ask("what are the components of PRD-023", sourcesFor({ refuse: true })))).toContain(
      "Manufacturing can't be read with your access",
    );
  });
});
