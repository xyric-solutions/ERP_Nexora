import { describe, expect, it, vi } from "vitest";
import { productInputSchema, type AssistantAnswer } from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import { actionDefinition, type ActionSources } from "../../server/api/src/modules/assistant/actions/definitions.js";
import { formCoverage } from "../../server/api/src/modules/assistant/actions/coverage.js";
import {
  confirmAction,
  continueAction,
  startAction,
  type ActionRuntime,
} from "../../server/api/src/modules/assistant/actions/engine.js";
import {
  matchInventoryStatusRequest,
  unitSize,
} from "../../server/api/src/modules/assistant/actions/inventory-masters.js";
import { matchActionRequest } from "../../server/api/src/modules/assistant/actions/requests.js";
import { MemoryActions } from "./assistant-action-memory.js";

/**
 * Phase I (I1): Inventory's masters. The product form asks everything the Products screen does
 * (D6: a changed unit is resolved by the module, never sent with the old unit's id); product
 * categories and units of measure are added through Inventory's own repositories; removing a
 * product, category, unit or warehouse deactivates it with the record's version, saying what it
 * still holds.
 */
const company = "company-a";
const conversationId = "6a1e2f3a-4b5c-4d6e-8f7a-9b0c1d2e3f88";
const all = [
  "inventory.item.read",
  "inventory.item.create",
  "inventory.category.manage",
  "inventory.bin.read",
  "inventory.bin.create",
  "inventory.stock.read",
];
const actor = (permissions = all) =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId: "user-a", displayName: "User A", permissions },
  }) as unknown as BankingActorContext;

const unitRecord = (id: string, code: string, name: string, symbol: string, category: string) => ({
  id,
  code,
  company_id: company,
  name,
  symbol,
  category,
  numerator: "1",
  denominator: "1",
  precision: category === "packaging" ? 0 : 4,
  status: "active",
  standard: true,
  version: 1,
});

function fakeInventory() {
  const product = {
    id: "prd-1",
    code: "PRD-001",
    company_id: company,
    name: "Copper Wire",
    type: "goods",
    status: "active",
    category: "Spare Parts",
    category_id: "cat-1",
    reference: "",
    barcode: "",
    unit: "Each",
    unit_id: "unit-each",
    packaging_rules: [],
    sales_enabled: true,
    purchase_enabled: true,
    manufacture_enabled: false,
    track_inventory: true,
    sales_description: "",
    purchase_description: "",
    notes: "",
    currency: "PKR",
    sale_price: "100",
    cost: "80",
    sale_discount: "0",
    purchase_discount: "0",
    sales_tax: "0",
    purchase_tax: "0",
    non_filer_tax: "0",
    invoice_policy: "ordered",
    low_stock_level: "5",
    bin_location: "",
    weight: "0",
    large_pack_size: "1",
    small_pack_size: "1",
    opening_date: null,
    opening_quantity: "0",
    opening_rate: "0",
    preferred_supplier_id: null,
    stock_account_id: null,
    income_account_id: null,
    expense_account_id: null,
    location_id: null,
    default_warehouse_id: null,
    preferred_supplier_name: null,
    stock_account_name: null,
    income_account_name: null,
    expense_account_name: null,
    location_name: null,
    default_warehouse_name: null,
    on_hand_quantity: "40",
    version: 4,
    created_at: "",
    updated_at: "",
  };
  const categories = [
    { id: "cat-1", company_id: company, code: "CAT-001", name: "Spare Parts", status: "active", version: 2 },
    { id: "cat-2", company_id: company, code: "CAT-002", name: "Office Supplies", status: "inactive", version: 1 },
  ];
  const units = [
    unitRecord("unit-each", "UOM-008", "Each", "ea", "count"),
    unitRecord("unit-kg", "UOM-013", "Kg", "kg", "mass"),
    unitRecord("unit-box", "UOM-002", "Box", "box", "packaging"),
  ];
  const warehouse = {
    id: "wh-1",
    company_id: company,
    code: "WH-002",
    name: "Lahore Warehouse 1",
    location_id: null,
    location_name: null,
    address: "Ferozepur Road",
    contact_name: "",
    phone: "",
    email: "",
    notes: "",
    status: "active",
    version: 6,
    created_at: "",
    updated_at: "",
  };
  let created = product;
  const products = {
    list: vi.fn(async (_context: unknown, _query: unknown, exact?: string) => ({
      items: !exact || exact === "prd-001" || exact === "copper wire" ? [product] : [],
      next_cursor: null,
    })),
    get: vi.fn(async (_context: unknown, _company: string, id: string) => (id === "prd-new" ? created : product)),
    save: vi.fn(async (_context: unknown, id: string | null, input: Record<string, unknown>) => {
      if (!id) {
        created = { ...product, ...input, id: "prd-new", code: "PRD-002", version: 1 } as typeof product;
        return { record: created };
      }
      Object.assign(product, input, { version: product.version + 1 });
      return { record: product };
    }),
    lookups: vi.fn(async () => ({
      items: [
        { id: "cat-1", code: "CAT-001", name: "Spare Parts" },
        { id: "sup-1", code: "SUP-001", name: "Summit Textiles" },
      ],
      next_cursor: null,
    })),
    options: vi.fn(async () => ({
      currencies: [{ code: "PKR", name: "Rupee" }],
      units: ["Each", "Kg", "Box"],
      measurement_units: units,
      stock_mode: "posted_ledger",
    })),
    count: vi.fn(async () => 12),
    categories: {
      list: vi.fn(async (_context: unknown, query: { search: string }) => ({
        items: categories.filter((item) =>
          `${item.code} ${item.name}`.toLowerCase().includes(query.search.toLowerCase()),
        ),
        next_cursor: null,
      })),
      save: vi.fn(async (_context: unknown, id: string | null, input: Record<string, unknown>) => {
        if (id) {
          const record = categories.find((item) => item.id === id)!;
          Object.assign(record, { name: input.name, status: input.status, version: record.version + 1 });
          return { record, audit_event_id: "a" };
        }
        const record = {
          id: "cat-new",
          company_id: company,
          code: "CAT-009",
          name: String(input.name),
          status: "active",
          version: 1,
        };
        categories.push(record);
        return { record, audit_event_id: "a" };
      }),
    },
    units: {
      list: vi.fn(async (_context: unknown, query: { search: string }) => ({
        items: units.filter((item) =>
          `${item.code} ${item.name} ${item.symbol}`.toLowerCase().includes(query.search.toLowerCase()),
        ),
        next_cursor: null,
      })),
      get: vi.fn(async (_context: unknown, _company: string, id: string) => units.find((item) => item.id === id)!),
      save: vi.fn(async (_context: unknown, id: string | null, input: Record<string, unknown>) => {
        if (id) {
          const record = units.find((item) => item.id === id)!;
          Object.assign(record, { status: input.status, version: record.version + 1 });
          return { record, audit_event_id: "a" };
        }
        const record = {
          ...unitRecord("unit-new", "UOM-028", String(input.name), String(input.symbol), String(input.category)),
          ...input,
        };
        units.push(record as never);
        return { record, audit_event_id: "a" };
      }),
    },
  };
  const warehouses = {
    // Like the repository, it needs `this` (a detached call failed live in I1).
    warehouses: vi.fn(async function (this: unknown, _context: unknown, query: { search: string }) {
      if (this !== warehouses) throw new Error("Called without its repository.");
      return {
        items: `${warehouse.code} ${warehouse.name}`.toLowerCase().includes(query.search.toLowerCase())
          ? [warehouse]
          : [],
        next_cursor: null,
      };
    }),
    getWarehouse: vi.fn(async () => warehouse),
    saveWarehouse: vi.fn(async (_context: unknown, _id: string, input: Record<string, unknown>) => ({
      record: { ...warehouse, ...input, version: warehouse.version + 1 },
    })),
    lookups: vi.fn(async () => ({ items: [], next_cursor: null })),
  };
  const stock = {
    // Like the repository, it needs `this`: a detached call fails.
    workspace: vi.fn(async function (this: unknown) {
      if (this !== stock) throw new Error("Called without its repository.");
      return {
        base_currency: "PKR",
        balances: [
          { quantity: "40", value: "3200.00" },
          { quantity: "0", value: "0" },
          { quantity: "5", value: "500.50" },
        ],
        total_balances: 3,
      };
    }),
    get: vi.fn(),
    action: vi.fn(),
  };
  return { products, warehouses, stock, product, categories, units, warehouse };
}
type Fake = ReturnType<typeof fakeInventory>;

function runtimeFor(fake: Fake, context = actor()) {
  const store = new MemoryActions();
  const runtime: ActionRuntime = {
    action: {
      sources: { products: fake.products, warehouses: fake.warehouses, stock: fake.stock } as unknown as ActionSources,
      context,
      company,
      today: async () => "2026-12-08",
    },
    owner: { tenantId: "tenant-a", companyId: company, userId: "user-a" },
    conversationId,
    store,
  };
  const reply = async (...texts: string[]) => {
    let answer: AssistantAnswer | undefined;
    for (const text of texts) {
      const pending = (await store.open(runtime.owner, conversationId))!;
      answer = await continueAction(runtime, actionDefinition(pending.action)!, pending, text);
    }
    return answer!;
  };
  return { runtime, reply };
}
const action = (answer: AssistantAnswer) => {
  if (answer.status !== "action") throw new Error(`Expected an action, got ${JSON.stringify(answer)}`);
  return answer.action;
};

describe("products (I1)", () => {
  it("asks everything the Products screen does, leaving nothing for later (F8)", () => {
    expect(formCoverage(actionDefinition("product.create")!)).toEqual({ missing: [], unknown: [], later: {} });
  });

  it("D6: a changed unit is sent by its name alone, for the module to resolve", async () => {
    const fake = fakeInventory();
    const { runtime } = runtimeFor(fake);
    const definition = actionDefinition("product.update")!;
    const started = action(await startAction(runtime, definition, { identifier: "PRD-001", fields: { unit: "Kg" } }));
    expect(started.summary).toEqual([{ field: "Unit", before: "Each", value: "Kg" }]);
    expect(await confirmAction(runtime, definition, started.id, started.version)).toMatchObject({ state: "completed" });
    const [, id, input] = fake.products.save.mock.calls[0] as unknown as [unknown, string, Record<string, unknown>];
    expect(id).toBe("prd-1");
    expect(input).toMatchObject({ unit: "Kg", expected_version: 4, category_id: "cat-1", sale_price: "100" });
    expect(input).not.toHaveProperty("unit_id");
  });

  it("saves packaging, opening stock, flags, taxes and the preferred supplier from the chat", async () => {
    const fake = fakeInventory();
    const { runtime, reply } = runtimeFor(fake);
    const definition = actionDefinition("product.create")!;
    let answer = action(
      await startAction(runtime, definition, {
        fields: {
          name: "Steel Bolt",
          type: "Goods",
          category_id: "Spare Parts",
          unit: "Each",
          sale_price: "50",
          cost: "30",
          low_stock_level: "10",
          reference: "skip",
        },
      }),
    );
    const answers: Record<string, string> = {
      "Can it be sold?": "Yes",
      "Can it be bought?": "Yes",
      "Is it manufactured in-house?": "No",
      "What sales tax rate applies to it (a percentage)? Skip for none.": "18%",
      "Is it invoiced on the quantity ordered or the quantity delivered?": "Delivered quantity",
      "Is it also bought or sold in packaging, such as a box or carton?": "Yes",
      "Packaging 1: Which packaging unit?": "Box",
      "Packaging 1: How many of the product's own units does it hold?": "12",
      "How much of it do you hold now, for its opening stock? Skip for none.": "100",
      "On what date was that quantity held?": "1 Dec 2026",
      "At what cost per unit?": "30",
      "Which supplier do you usually buy it from? Skip if none.": "SUP-001",
      "Should the product be active or inactive?": "Active",
    };
    for (let guard = 0; guard < 60 && answer.state === "collecting"; guard += 1) {
      const prompt = answer.prompt ?? "";
      const said = /Say "add another" or "that's all"|Add another packaging/i.test(prompt)
        ? "that's all"
        : (answers[prompt] ?? "skip");
      answer = action(await reply(said));
    }
    expect([answer.state, answer.prompt]).toEqual(["awaiting_confirmation", expect.anything()]);
    const done = await confirmAction(runtime, definition, answer.id, answer.version);
    expect(done, JSON.stringify(done)).toMatchObject({ state: "completed" });
    const [, id, input] = fake.products.save.mock.calls[0] as unknown as [unknown, null, unknown];
    expect(id).toBeNull();
    expect(productInputSchema.parse(input)).toMatchObject({
      name: "Steel Bolt",
      sales_enabled: true,
      purchase_enabled: true,
      manufacture_enabled: false,
      sales_tax: "18",
      invoice_policy: "delivered",
      packaging_rules: [{ unit_id: "unit-box", quantity: "12" }],
      opening_quantity: "100",
      opening_date: "2026-12-01",
      opening_rate: "30",
      preferred_supplier_id: "sup-1",
      track_inventory: true,
    });
  });
});

describe("product categories and units of measure (I1)", () => {
  it("reads add, rename and change requests for categories and units", () => {
    const started = (text: string) => {
      const matched = matchActionRequest(text);
      return matched && [matched.definition.id, matched.request?.fields ?? matched.request?.identifier];
    };
    expect(started("Add a category called Fasteners")).toEqual(["product-category.create", { name: "Fasteners" }]);
    expect(started("create a new product category")).toEqual(["product-category.create", undefined]);
    expect(started("change category CAT-001")).toEqual(["product-category.update", "CAT-001"]);
    expect(started("add a unit of measure")).toEqual(["unit.create", undefined]);
    expect(started("Add a unit called Bundle")).toEqual(["unit.create", { name: "Bundle" }]);
  });

  it("adds a category with the reason kept in its history", async () => {
    const fake = fakeInventory();
    const { runtime, reply } = runtimeFor(fake);
    const definition = actionDefinition("product-category.create")!;
    action(await startAction(runtime, definition, { fields: { name: "Fasteners" } }));
    const review = action(await reply("skip"));
    expect(review.state).toBe("awaiting_confirmation");
    expect(await confirmAction(runtime, definition, review.id, review.version)).toMatchObject({ state: "completed" });
    expect(fake.products.categories.save).toHaveBeenCalledWith(
      expect.anything(),
      null,
      { company_id: company, name: "Fasteners", status: "active", reason: "Added in the assistant chat" },
      expect.stringMatching(/^assistant-action-/),
      expect.any(String),
    );
  });

  it("refuses without the category permission, naming it as the engine does", async () => {
    const fake = fakeInventory();
    const { runtime } = runtimeFor(fake, actor(["inventory.item.read", "inventory.item.create"]));
    const answer = await startAction(runtime, actionDefinition("product-category.create")!, {});
    expect(answer.status === "help" && answer.message).toMatch(
      /^You don't have permission to create product categories in this company/,
    );
  });

  it("reads a unit's size as a fraction of its kind's base unit", () => {
    expect(unitSize("12")).toEqual({ numerator: "12", denominator: "1" });
    expect(unitSize("0.001")).toEqual({ numerator: "1", denominator: "1000" });
    expect(unitSize("1/1000")).toEqual({ numerator: "1", denominator: "1000" });
    expect(unitSize("2.5")).toEqual({ numerator: "5", denominator: "2" });
    expect(unitSize("1,000")).toEqual({ numerator: "1000", denominator: "1" });
    expect(unitSize("0")).toBeUndefined();
    expect(unitSize("a dozen")).toBeUndefined();
  });

  it("adds a unit of measure, a packaging unit needing no size", async () => {
    const fake = fakeInventory();
    const { runtime, reply } = runtimeFor(fake);
    const definition = actionDefinition("unit.create")!;
    action(await startAction(runtime, definition, { fields: { name: "Pound", symbol: "lb" } }));
    expect(action(await reply("Weight")).prompt).toMatch(/^How big is one of it/);
    const review = action(await reply("0.45359237", "skip"));
    expect(review.state).toBe("awaiting_confirmation");
    expect(await confirmAction(runtime, definition, review.id, review.version)).toMatchObject({ state: "completed" });
    expect(fake.products.units.save.mock.calls[0]![2]).toMatchObject({
      name: "Pound",
      symbol: "lb",
      category: "mass",
      numerator: "45359237",
      denominator: "100000000",
      precision: 4,
    });

    const crate = runtimeFor(fake);
    action(await startAction(crate.runtime, definition, { fields: { name: "Crate", symbol: "crt" } }));
    const packaged = action(await crate.reply("Packaging (a box, carton or bag)", "0 (whole units only)"));
    expect(packaged.state).toBe("awaiting_confirmation");
    await confirmAction(crate.runtime, definition, packaged.id, packaged.version);
    expect(fake.products.units.save.mock.calls[1]![2]).toMatchObject({
      category: "packaging",
      numerator: "1",
      denominator: "1",
      precision: 0,
    });
  });
});

describe("deactivating inventory masters (I1, I2)", () => {
  it("reads remove, delete and disable as deactivate for each kind", () => {
    const step = (text: string) => {
      const matched = matchInventoryStatusRequest(text);
      return matched && [matched.definition.id, matched.request.identifier];
    };
    expect(step("Deactivate product PRD-012")).toEqual(["product.deactivate", "PRD-012"]);
    expect(step("delete PRD-012")).toEqual(["product.deactivate", "PRD-012"]);
    expect(step("remove the Spare Parts category")).toEqual(["product-category.deactivate", "Spare Parts"]);
    expect(step("delete UOM-027")).toEqual(["unit.deactivate", "UOM-027"]);
    expect(step("disable the Box unit")).toEqual(["unit.deactivate", "Box"]);
    expect(step("reactivate warehouse WH-008")).toEqual(["warehouse.activate", "WH-008"]);
    expect(step("activate category CAT-002")).toEqual(["product-category.activate", "CAT-002"]);
    expect(step("remove item 2")).toBeUndefined();
    expect(step("delete the product price")).toBeUndefined();
  });

  it("deactivates a product by saving its whole record with the record's version", async () => {
    const fake = fakeInventory();
    const { runtime } = runtimeFor(fake);
    const definition = actionDefinition("product.deactivate")!;
    const review = action(await startAction(runtime, definition, { identifier: "PRD-001" }));
    expect(review.summary).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: "Product", value: "PRD-001 · Copper Wire" }),
        expect.objectContaining({ field: "On hand", value: "40 Each" }),
      ]),
    );
    expect(review.prompt).toMatch(/^Removing a product deactivates it/);
    expect(await confirmAction(runtime, definition, review.id, review.version)).toMatchObject({ state: "completed" });
    const input = fake.products.save.mock.calls[0]![2] as Record<string, unknown>;
    expect(productInputSchema.parse(input)).toMatchObject({
      status: "inactive",
      expected_version: 4,
      name: "Copper Wire",
      unit_id: "unit-each",
      sale_price: "100",
    });
  });

  it("says what a warehouse still holds before deactivating it", async () => {
    const fake = fakeInventory();
    const { runtime } = runtimeFor(fake);
    const definition = actionDefinition("warehouse.deactivate")!;
    const review = action(await startAction(runtime, definition, { identifier: "WH-002" }));
    expect(review.summary).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: "Stock held there", value: "2 products, valued at PKR 3,700.50" }),
      ]),
    );
    expect(review.prompt).toMatch(/can't be moved out until it is reactivated/);
    await confirmAction(runtime, definition, review.id, review.version);
    expect(fake.warehouses.saveWarehouse.mock.calls[0]![2]).toMatchObject({
      status: "inactive",
      expected_version: 6,
      address: "Ferozepur Road",
    });
  });

  it("says when a category is already inactive, counts its products, and reactivates it", async () => {
    const fake = fakeInventory();
    const { runtime } = runtimeFor(fake);
    const already = await startAction(runtime, actionDefinition("product-category.deactivate")!, {
      identifier: "CAT-002",
    });
    expect(already.status === "help" && already.message).toMatch(/^CAT-002 is inactive, so I can't deactivate it/);
    const definition = actionDefinition("product-category.activate")!;
    const review = action(await startAction(runtime, definition, { identifier: "Office Supplies" }));
    expect(review.summary).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: "Products in it", value: "12 products" })]),
    );
    expect(await confirmAction(runtime, definition, review.id, review.version)).toMatchObject({ state: "completed" });
    expect(fake.categories[1]).toMatchObject({ status: "active", version: 2 });
  });
});
