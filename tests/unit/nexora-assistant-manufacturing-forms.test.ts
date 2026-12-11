import { describe, expect, it, vi } from "vitest";
import {
  bomInputSchema,
  manufacturingOrderInputSchema,
  productionPlanInputSchema,
  type AssistantAnswer,
} from "@nexora/contracts";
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
  definitionForActionType,
  matchActionRequest,
  matchResumeRequest,
  matchStepRequest,
} from "../../server/api/src/modules/assistant/actions/requests.js";
import { ManufacturingError } from "../../server/api/src/modules/manufacturing/source-repository.js";
import { MemoryActions } from "./assistant-action-memory.js";

/**
 * Phase M (M2): bills of materials (create; change one detail or one component at a time),
 * production plans (create, change while a draft, convert into a draft manufacturing order) and
 * manufacturing orders (create, change while a draft, approve in Manufacturing's one step). Every
 * save goes through Manufacturing's own repository with the record's version.
 */
const company = "company-a";
const conversationId = "6a1e2f3a-4b5c-4d6e-8f7a-9b0c1d2e3f77";
const all = [
  "manufacturing.bom.read",
  "manufacturing.bom.create",
  "manufacturing.bom.update",
  "manufacturing.plan.read",
  "manufacturing.plan.create",
  "manufacturing.plan.convert",
  "manufacturing.order.read",
  "manufacturing.order.create",
  "manufacturing.order.approve",
];
const actor = (userId = "user-a", permissions = all) =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId, displayName: userId, permissions },
  }) as unknown as BankingActorContext;

const item = (id: string, code: string, name: string, unit: string | null = "Each") => ({ id, code, name, unit });

function fakeManufacturing() {
  const finished = [item("p-23", "PRD-023", "Slim Motion Sensor"), item("p-52", "PRD-052", "Smart Cable Reel")];
  const components = [
    ...finished,
    item("p-545", "PRD-545", "Sensor Board"),
    item("p-494", "PRD-494", "Copper Wire", "Metre"),
    item("p-3", "PRD-003", "Cable Drum"),
  ];
  const warehouses = [
    item("wh-2", "WH-002", "Lahore Warehouse 1", null),
    item("wh-3", "WH-003", "Karachi Warehouse 1", null),
  ];
  const projects = [item("prj-1", "PRJ-001", "Factory Expansion", null)];
  const named = (id: string) => components.find((entry) => entry.id === id)!;
  const boms: Record<string, unknown>[] = [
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
      warehouse_id: null,
      charges: [
        {
          kind: "expense",
          product_id: null,
          expense_account_id: "acc-9",
          description: "Labour",
          quantity: "1",
          rate: "50",
          product_name: null,
          account_name: "Labour",
          amount: "50",
        },
      ],
      currency: "PKR",
      output_snapshot: null,
      lines: [
        {
          product_id: "p-545",
          product_code: "PRD-545",
          product_name: "Sensor Board",
          quantity: "1",
          unit: "Each",
          unit_snapshot: null,
          warehouse_id: "wh-2",
          description: "",
        },
        {
          product_id: "p-494",
          product_code: "PRD-494",
          product_name: "Copper Wire",
          quantity: "4",
          unit: "Metre",
          unit_snapshot: {
            unit_id: "unit-cm",
            unit_name: "Centimetre",
            base_unit_id: "unit-m",
            base_unit_name: "Metre",
            entered_quantity: "400",
            base_quantity: "4",
            numerator: "1",
            denominator: "100",
            unit_precision: 0,
            base_precision: 2,
          },
          warehouse_id: "wh-3",
          description: "Cut to length",
        },
      ],
      version: 3,
      created_at: "",
      updated_at: "",
    },
  ];
  const plans: Record<string, unknown>[] = [
    {
      id: "pp-1",
      company_id: company,
      code: "PP-001",
      product_id: "p-23",
      product_code: "PRD-023",
      product_name: "Slim Motion Sensor",
      planned_quantity: "12",
      unit: "Each",
      notes: "",
      state: "draft",
      manufacturing_order_id: null,
      manufacturing_order_code: null,
      recipe: { warehouse_id: "wh-2", bom_code: "BOM-001" },
      version: 2,
      created_at: "",
      updated_at: "",
    },
    {
      id: "pp-2",
      company_id: company,
      code: "PP-002",
      product_id: "p-23",
      product_code: "PRD-023",
      product_name: "Slim Motion Sensor",
      planned_quantity: "4",
      unit: "Each",
      notes: "",
      state: "converted",
      manufacturing_order_id: "mo-9",
      manufacturing_order_code: "MO-009",
      recipe: null,
      version: 4,
      created_at: "",
      updated_at: "",
    },
  ];
  const order = (id: string, code: string, state: string, extra: Record<string, unknown> = {}) => ({
    id,
    company_id: company,
    code,
    product_id: "p-23",
    product_code: "PRD-023",
    product_name: "Slim Motion Sensor",
    plan_id: null,
    plan_code: null,
    quantity: "10",
    unit: "Each",
    order_date: "2026-12-01",
    project_id: "prj-1",
    project_name: "PRJ-001 · Factory Expansion",
    location_id: null,
    location_name: null,
    state,
    notes: "Rush",
    created_by: "user-b",
    created_by_name: "Maker",
    approved_by_name: state === "approved" ? "user-a" : null,
    approved_at: null,
    issued_quantity: "0",
    completed_quantity: "0",
    events: [],
    recipe: null,
    version: 5,
    created_at: "",
    updated_at: "",
    ...extra,
  });
  const orders: Record<string, unknown>[] = [order("mo-3", "MO-003", "draft"), order("mo-4", "MO-004", "approved")];
  const find = (list: Record<string, unknown>[], search: string) =>
    list.filter((entry) => !search || String(entry.code).toUpperCase() === search.toUpperCase());

  const manufacturing = {
    lookups: vi.fn(async function (this: unknown, _context: unknown, query: { kind: string; search: string }) {
      if (this !== manufacturing) throw new Error("Called without its repository.");
      const list =
        query.kind === "warehouse"
          ? warehouses
          : query.kind === "project"
            ? projects
            : query.kind === "location"
              ? []
              : query.kind === "finished_product"
                ? finished
                : components;
      return {
        items: list.filter((entry) => `${entry.code} ${entry.name}`.toLowerCase().includes(query.search.toLowerCase())),
        next_cursor: null,
      };
    }),
    productUnits: vi.fn(async (_context: unknown, _company: string, product: string) => ({
      items:
        product === "p-494"
          ? [{ unit: { id: "unit-m", name: "Metre" } }, { unit: { id: "unit-cm", name: "Centimetre" } }]
          : [{ unit: { id: "unit-each", name: "Each" } }],
    })),
    boms: vi.fn(async (_context: unknown, query: { search: string }) => ({
      items: find(boms, query.search),
      next_cursor: null,
    })),
    getBom: vi.fn(async (_context: unknown, _company: string, id: string) => boms.find((entry) => entry.id === id)!),
    bomByProduct: vi.fn(async (_context: unknown, _company: string, product: string) => {
      const bom = boms.find((entry) => entry.product_id === product);
      if (!bom) throw new ManufacturingError(409, "BOM_REQUIRED", "Create a Bill of Materials for this product first.");
      return bom;
    }),
    saveBom: vi.fn(
      async (
        _context: unknown,
        id: string | null,
        input: { product_id: string; output_quantity: string; lines: { product_id: string; quantity: string }[] },
      ) => {
        // Like the repository: one BOM per product.
        const existing = !id && boms.find((entry) => entry.product_id === input.product_id);
        if (existing)
          throw new ManufacturingError(
            409,
            "BOM_ALREADY_EXISTS",
            `This product already has a Bill of Materials (${String(existing.code)}). Open it to make changes.`,
          );
        const product = named(input.product_id);
        const saved = {
          ...(id ? boms.find((entry) => entry.id === id) : {}),
          id: id ?? `bom-${boms.length + 1}`,
          code: id ? (boms.find((entry) => entry.id === id)!.code as string) : `BOM-00${boms.length + 1}`,
          product_id: product.id,
          product_code: product.code,
          product_name: product.name,
          output_quantity: input.output_quantity,
          unit: "Each",
          lines: input.lines.map((line) => ({
            ...line,
            product_code: named(line.product_id).code,
            product_name: named(line.product_id).name,
            unit: named(line.product_id).unit,
          })),
        };
        if (id)
          boms.splice(
            boms.findIndex((entry) => entry.id === id),
            1,
            saved,
          );
        else boms.push(saved);
        return { record: saved, audit_event_id: "a" };
      },
    ),
    plans: vi.fn(async (_context: unknown, query: { search: string }) => ({
      items: find(plans, query.search),
      next_cursor: null,
    })),
    getPlan: vi.fn(async (_context: unknown, _company: string, id: string) => plans.find((entry) => entry.id === id)!),
    savePlan: vi.fn(
      async (_context: unknown, id: string | null, input: { product_id: string; planned_quantity: string }) => {
        if (!boms.some((entry) => entry.product_id === input.product_id))
          throw new ManufacturingError(409, "BOM_REQUIRED", "Create a Bill of Materials for this product first.");
        const product = named(input.product_id);
        const saved = {
          ...(id
            ? plans.find((entry) => entry.id === id)
            : { state: "draft", manufacturing_order_code: null, notes: "" }),
          id: id ?? "pp-new",
          code: id ? (plans.find((entry) => entry.id === id)!.code as string) : "PP-061",
          product_id: product.id,
          product_code: product.code,
          product_name: product.name,
          planned_quantity: input.planned_quantity,
          unit: "Each",
        };
        if (id)
          plans.splice(
            plans.findIndex((entry) => entry.id === id),
            1,
            saved,
          );
        else plans.push(saved);
        return { record: saved, audit_event_id: "a" };
      },
    ),
    convertPlan: vi.fn(async (_context: unknown, id: string) => {
      const plan = plans.find((entry) => entry.id === id)!;
      Object.assign(plan, { state: "converted", manufacturing_order_id: "mo-81", manufacturing_order_code: "MO-081" });
      return { plan, order: order("mo-81", "MO-081", "draft"), audit_event_id: "a" };
    }),
    orders: vi.fn(async (_context: unknown, query: { search: string }) => ({
      items: find(orders, query.search),
      next_cursor: null,
    })),
    getOrder: vi.fn(async (_context: unknown, _company: string, id: string) =>
      orders.find((entry) => entry.id === id)!,
    ),
    saveOrder: vi.fn(async (_context: unknown, id: string | null, input: { quantity: string; order_date: string }) => {
      const saved = id
        ? { ...orders.find((entry) => entry.id === id)!, quantity: input.quantity, order_date: input.order_date }
        : order("mo-81", "MO-081", "draft", { quantity: input.quantity, order_date: input.order_date });
      if (id)
        orders.splice(
          orders.findIndex((entry) => entry.id === id),
          1,
          saved,
        );
      else orders.push(saved);
      return { record: saved, audit_event_id: "a" };
    }),
    action: vi.fn(async (_context: unknown, id: string) => {
      const found = orders.find((entry) => entry.id === id)!;
      Object.assign(found, { state: "approved", approved_by_name: "user-a" });
      return { record: found, audit_event_id: "a" };
    }),
  };
  return { manufacturing, boms, plans, orders };
}
type Fake = ReturnType<typeof fakeManufacturing>;

function runtimeFor(fake: Fake, context = actor()) {
  const store = new MemoryActions();
  const runtime: ActionRuntime = {
    action: {
      sources: { manufacturing: fake.manufacturing } as unknown as ActionSources,
      context,
      company,
      today: async () => "2026-12-09",
    },
    owner: { tenantId: "tenant-a", companyId: company, userId: context.actor.userId },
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
async function finish(reply: (text: string) => Promise<AssistantAnswer>, answer: ReturnType<typeof action>) {
  for (let guard = 0; guard < 25 && answer.state === "collecting"; guard += 1) {
    const prompt = answer.prompt ?? "";
    answer = action(await reply(/add another|is that all/i.test(prompt) ? "that's all" : "skip"));
  }
  return answer;
}
/** Starts a definition, answers in turn, and confirms once the summary is reached. */
async function run(
  fake: Fake,
  id: string,
  request: Parameters<typeof startAction>[2],
  replies: string[] = [],
  context = actor(),
) {
  const { runtime, reply } = runtimeFor(fake, context);
  const definition = actionDefinition(id)!;
  let answer = await startAction(runtime, definition, request);
  for (const text of replies) answer = await reply(text);
  if (answer.status === "action" && answer.action.state === "collecting")
    answer = { status: "action", action: await finish(reply, answer.action) } as AssistantAnswer;
  if (answer.status !== "action" || answer.action.state !== "awaiting_confirmation") return { answer };
  return { answer, done: await confirmAction(runtime, definition, answer.action.id, answer.action.version) };
}

describe("manufacturing requests (M2)", () => {
  it("asks every field the Manufacturing screens save, deferring only BOM charges (F8)", () => {
    expect(formCoverage(actionDefinition("bill-of-materials.create")!)).toMatchObject({ missing: [], unknown: [] });
    expect(Object.keys(formCoverage(actionDefinition("bill-of-materials.create")!)!.later)).toEqual([
      "currency",
      "charges",
    ]);
    expect(formCoverage(actionDefinition("production-plan.create")!)).toEqual({ missing: [], unknown: [], later: {} });
    expect(formCoverage(actionDefinition("manufacturing-order.create")!)).toEqual({
      missing: [],
      unknown: [],
      later: {},
    });
  });

  it("reads what people ask", () => {
    const create = (text: string) => {
      const matched = matchActionRequest(text);
      return matched && [matched.definition.id, matched.request?.fields];
    };
    const step = (text: string) => {
      const matched = matchStepRequest(text);
      return matched && "definition" in matched ? [matched.definition.id, matched.request.identifier] : matched;
    };
    expect(create("Create a BOM for PRD-023")).toEqual(["bill-of-materials.create", { product_id: "PRD-023" }]);
    expect(create("new bill of materials")).toEqual(["bill-of-materials.create", undefined]);
    expect(create("create a production plan for 20 PRD-023")).toEqual([
      "production-plan.create",
      { product_id: "PRD-023", planned_quantity: "20" },
    ]);
    expect(create("make a manufacturing order for 1,000 units of Slim Motion Sensor")).toEqual([
      "manufacturing-order.create",
      { product_id: "Slim Motion Sensor", quantity: "1000" },
    ]);
    expect(create("create a production order")).toEqual(["manufacturing-order.create", undefined]);
    expect(step("change BOM-001")).toEqual(["bill-of-materials.update", "BOM-001"]);
    expect(step("edit the BOM for PRD-023")).toEqual(["bill-of-materials.update", "PRD-023"]);
    expect(step("edit PP-001")).toEqual(["production-plan.update", "PP-001"]);
    expect(step("convert PP-001 to a manufacturing order")).toEqual(["production-plan.convert", "PP-001"]);
    expect(step("create a manufacturing order from PP-001")).toEqual(["production-plan.convert", "PP-001"]);
    expect(step("edit MO-003")).toEqual(["manufacturing-order.update", "MO-003"]);
    expect(step("approve MO-003")).toEqual(["manufacturing-order.approve", "MO-003"]);
    expect(step("confirm and approve manufacturing order MO-003")).toEqual(["manufacturing-order.approve", "MO-003"]);
    // Manufacturing has no posting or cancelling of orders, and nothing else is caught.
    expect(step("post MO-003")).toEqual({ message: expect.stringMatching(/^I can't post MO-003 from the chat yet/) });
    expect(step("change PRD-023")).toBeUndefined();
    expect(matchResumeRequest("continue PP-001")).toEqual({ record: "production-plan", identifier: "PP-001" });
    expect(definitionForActionType("create bill of materials")?.id).toBe("bill-of-materials.create");
    expect(definitionForActionType("update bom")?.id).toBe("bill-of-materials.update");
  });
});

describe("bills of materials (M2)", () => {
  it("creates one with its components, each unit and warehouse", async () => {
    const fake = fakeManufacturing();
    const { answer, done } = await run(fake, "bill-of-materials.create", { fields: { product_id: "PRD-052" } }, [
      "2",
      "skip",
      "PRD-494",
      "8",
      "Centimetre",
      "WH-002",
      "add another",
      "PRD-003",
      "1",
      "WH-003",
      "that's all",
      "Reel kit",
      "skip",
    ]);
    expect(action(answer).summary).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: "Product", value: "PRD-052 · Smart Cable Reel" })]),
    );
    expect(done, JSON.stringify(done)).toMatchObject({ state: "completed" });
    expect(bomInputSchema.parse(fake.manufacturing.saveBom.mock.calls[0]![2])).toEqual({
      company_id: company,
      product_id: "p-52",
      output_quantity: "2",
      warehouse_id: null,
      template_name: "Reel kit",
      notes: "",
      lines: [
        { product_id: "p-494", quantity: "8", unit_id: "unit-cm", warehouse_id: "wh-2", description: "" },
        { product_id: "p-3", quantity: "1", warehouse_id: "wh-3", description: "" },
      ],
    });
    expect(fake.manufacturing.saveBom.mock.calls[0]![1]).toBeNull();
  });

  it("refuses a second BOM for a product, and a component that is the product itself", async () => {
    const fake = fakeManufacturing();
    const again = await run(fake, "bill-of-materials.create", {
      fields: {
        product_id: "PRD-023",
        output_quantity: "1",
        warehouse_id: "WH-002",
        "lines.0.product_id": "PRD-545",
        "lines.0.quantity": "1",
      },
    });
    expect(JSON.stringify(again.answer)).toMatch(
      /PRD-023 Slim Motion Sensor already has a bill of materials, BOM-001\. Ask \\"change BOM-001\\"/,
    );
    // Confirming anyway sends nothing while the check refuses it (A6: the engine re-reads the preview).
    expect(again.done).toMatchObject({ state: "awaiting_confirmation" });
    expect(JSON.stringify(again.done)).toMatch(/already has a bill of materials, BOM-001/);
    const itself = await run(fake, "bill-of-materials.create", {
      fields: {
        product_id: "PRD-052",
        output_quantity: "1",
        warehouse_id: "WH-002",
        "lines.0.product_id": "PRD-052",
        "lines.0.quantity": "1",
      },
    });
    expect(JSON.stringify(itself.answer)).toMatch(/A component can't be the finished product itself/);
    // Neither reached Manufacturing: the duplicate is stopped by the check, the self-component by the rule.
    expect(fake.manufacturing.saveBom).not.toHaveBeenCalled();
  });

  it("changes one component, keeping every other line's unit, warehouse, description and the charges", async () => {
    const fake = fakeManufacturing();
    const { answer, done } = await run(fake, "bill-of-materials.update", { identifier: "BOM-001" }, [
      "Component",
      "PRD-545 3",
    ]);
    expect(action(answer).summary).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: "Component", value: "PRD-545 · Sensor Board: 3" })]),
    );
    expect(done, JSON.stringify(done)).toMatchObject({ state: "completed" });
    expect(bomInputSchema.parse(fake.manufacturing.saveBom.mock.calls[0]![2])).toMatchObject({
      product_id: "p-23",
      output_quantity: "1",
      template_name: "Standard",
      currency: "PKR",
      charges: [{ kind: "expense", expense_account_id: "acc-9", description: "Labour", quantity: "1", rate: "50" }],
      lines: [
        { product_id: "p-545", quantity: "3", warehouse_id: "wh-2" },
        {
          product_id: "p-494",
          quantity: "400",
          unit_id: "unit-cm",
          warehouse_id: "wh-3",
          description: "Cut to length",
        },
      ],
      expected_version: 3,
    });
  });

  it("adds and removes components, and refuses removing the last one or one it doesn't have", async () => {
    const fake = fakeManufacturing();
    expect(
      (await run(fake, "bill-of-materials.update", { identifier: "PRD-023" }, ["Component", "2 PRD-003"])).done,
    ).toMatchObject({ state: "completed" });
    expect(fake.manufacturing.saveBom.mock.calls[0]![2].lines.at(-1)).toEqual({
      product_id: "p-3",
      quantity: "2",
      warehouse_id: null,
      description: "",
    });
    expect(
      (await run(fake, "bill-of-materials.update", { identifier: "BOM-001" }, ["Component", "remove PRD-545"])).done,
    ).toMatchObject({ state: "completed" });
    expect(
      fake.manufacturing.saveBom.mock.calls[1]![2].lines.map((line: { product_id: string }) => line.product_id),
    ).toEqual(["p-494", "p-3"]);
    const absent = await run(fake, "bill-of-materials.update", { identifier: "BOM-001" }, [
      "Component",
      "remove PRD-545",
    ]);
    expect(JSON.stringify(absent.answer)).toMatch(/PRD-545 isn't a component of BOM-001/);
    expect(fake.manufacturing.saveBom).toHaveBeenCalledTimes(2);
  });

  it("says when no BOM matches", async () => {
    const { answer } = await run(fakeManufacturing(), "bill-of-materials.update", { identifier: "BOM-404" });
    expect(JSON.stringify(answer)).toMatch(/couldn't find a bill of materials for \\"BOM-404\\"/);
  });
});

describe("production plans (M2)", () => {
  it("creates a draft plan, showing the product's BOM first", async () => {
    const fake = fakeManufacturing();
    const { answer, done } = await run(fake, "production-plan.create", {
      fields: { product_id: "PRD-023", planned_quantity: "20" },
    });
    expect(action(answer).summary).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          field: "Bill of materials",
          value: "BOM-001: PRD-545 × 1 Each, PRD-494 × 4 Metre per 1 Each",
        }),
      ]),
    );
    expect(done).toMatchObject({ state: "completed" });
    expect(productionPlanInputSchema.parse(fake.manufacturing.savePlan.mock.calls[0]![2])).toEqual({
      company_id: company,
      product_id: "p-23",
      planned_quantity: "20",
      notes: "",
    });
  });

  it("says a product without a BOM needs one first", async () => {
    const fake = fakeManufacturing();
    const { answer, done } = await run(fake, "production-plan.create", {
      fields: { product_id: "PRD-052", planned_quantity: "5" },
    });
    expect(JSON.stringify(answer)).toMatch(
      /Smart Cable Reel has no bill of materials yet, so Manufacturing can't work out its materials\. Create one first: ask .{1,4}create a BOM for PRD-052/,
    );
    // Confirming anyway sends nothing while the check refuses it (A6: the engine re-reads the preview).
    expect(done).toMatchObject({ state: "awaiting_confirmation" });
    expect(JSON.stringify(done)).toMatch(/has no bill of materials yet/);
  });

  it("changes a draft plan's quantity, keeping its warehouse", async () => {
    const fake = fakeManufacturing();
    const { done } = await run(fake, "production-plan.update", { identifier: "PP-001" }, ["Planned quantity", "15"]);
    expect(done).toMatchObject({ state: "completed" });
    expect(fake.manufacturing.savePlan.mock.calls[0]![1]).toBe("pp-1");
    expect(productionPlanInputSchema.parse(fake.manufacturing.savePlan.mock.calls[0]![2])).toMatchObject({
      planned_quantity: "15",
      warehouse_id: "wh-2",
      expected_version: 2,
    });
    const converted = await run(fake, "production-plan.update", { identifier: "PP-002" });
    expect(JSON.stringify(converted.answer)).toMatch(/PP-002 is already converted to MO-009/);
  });

  it("converts a draft plan into a draft order and names it", async () => {
    const fake = fakeManufacturing();
    const { done } = await run(fake, "production-plan.convert", { identifier: "PP-001" }, ["skip"]);
    expect(done, JSON.stringify(done)).toMatchObject({ state: "completed" });
    expect(fake.manufacturing.convertPlan.mock.calls[0]![2]).toEqual({ company_id: company, expected_version: 2 });
    expect(JSON.stringify(done)).toMatch(
      /It made MO-081, a draft manufacturing order for 12 Each\. Ask \\"approve MO-081\\"/,
    );
    const again = await run(fake, "production-plan.convert", { identifier: "PP-002" });
    expect(JSON.stringify(again.answer)).toMatch(/PP-002 is already converted to a manufacturing order/);
    expect(fake.manufacturing.convertPlan).toHaveBeenCalledTimes(1);
  });
});

describe("manufacturing orders (M2)", () => {
  it("creates a draft order with its date, project and the BOM shown", async () => {
    const fake = fakeManufacturing();
    const { done } = await run(
      fake,
      "manufacturing-order.create",
      { fields: { product_id: "Slim Motion Sensor", quantity: "10" } },
      ["today", "skip", "PRJ-001", "skip", "skip"],
    );
    expect(done, JSON.stringify(done)).toMatchObject({ state: "completed" });
    expect(manufacturingOrderInputSchema.parse(fake.manufacturing.saveOrder.mock.calls[0]![2])).toEqual({
      company_id: company,
      product_id: "p-23",
      quantity: "10",
      order_date: "2026-12-09",
      project_id: "prj-1",
      location_id: null,
      notes: "",
    });
  });

  it("changes a draft order, keeping what isn't changed, and refuses an approved one", async () => {
    const fake = fakeManufacturing();
    const { done } = await run(fake, "manufacturing-order.update", { identifier: "MO-003" }, ["Quantity", "12"]);
    expect(done).toMatchObject({ state: "completed" });
    expect(manufacturingOrderInputSchema.parse(fake.manufacturing.saveOrder.mock.calls[0]![2])).toEqual({
      company_id: company,
      product_id: "p-23",
      quantity: "12",
      order_date: "2026-12-01",
      project_id: "prj-1",
      location_id: null,
      notes: "Rush",
      expected_version: 5,
    });
    const approved = await run(fake, "manufacturing-order.update", { identifier: "MO-004" });
    expect(JSON.stringify(approved.answer)).toMatch(/MO-004 is approved, so it can't be changed/);
  });

  it("approves a draft in one step, as Manufacturing records the confirmer", async () => {
    const fake = fakeManufacturing();
    const { answer, done } = await run(fake, "manufacturing-order.approve", { identifier: "MO-003" });
    expect(JSON.stringify(answer)).toMatch(/you are recorded as its approver/);
    expect(done, JSON.stringify(done)).toMatchObject({ state: "completed" });
    expect(fake.manufacturing.action.mock.calls[0]!.slice(1, 3)).toEqual([
      "mo-3",
      { company_id: company, expected_version: 5, action: "approve" },
    ]);
    const twice = await run(fake, "manufacturing-order.approve", { identifier: "MO-004" });
    expect(JSON.stringify(twice.answer)).toMatch(/MO-004 is approved/);
    expect(fake.manufacturing.action).toHaveBeenCalledTimes(1);
  });

  it("needs manufacturing.order.approve to approve", async () => {
    const fake = fakeManufacturing();
    const { answer } = await run(
      fake,
      "manufacturing-order.approve",
      { identifier: "MO-003" },
      [],
      actor(
        "user-b",
        all.filter((permission) => permission !== "manufacturing.order.approve"),
      ),
    );
    expect(JSON.stringify(answer)).toMatch(/You don't have permission to approve manufacturing orders/);
    expect(fake.manufacturing.action).not.toHaveBeenCalled();
  });
});
