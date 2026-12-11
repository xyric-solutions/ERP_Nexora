import { describe, expect, it, vi } from "vitest";
import { stockMovementInputSchema, type AssistantAnswer } from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import { actionDefinition, type ActionSources } from "../../server/api/src/modules/assistant/actions/definitions.js";
import {
  confirmAction,
  continueAction,
  startAction,
  stepOffers,
  type ActionRuntime,
} from "../../server/api/src/modules/assistant/actions/engine.js";
import { matchResumeRequest, matchStepRequest } from "../../server/api/src/modules/assistant/actions/requests.js";
import { MemoryActions } from "./assistant-action-memory.js";

/**
 * Phase M (M3): production through Stock. From an approved manufacturing order the chat drafts a
 * material issue, a production completion or a production charge as a Stock movement, which then
 * goes through Stock's own submit, approve and post steps.
 */
const company = "company-a";
const conversationId = "7b2e3f4a-5c6d-4e7f-8a9b-0c1d2e3f4a88";
const all = [
  "manufacturing.order.read",
  "manufacturing.order.approve",
  "inventory.stock.read",
  "inventory.stock.manage",
  "finance.journal.read",
];
const actor = (userId = "user-a", permissions = all) =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId, displayName: userId, permissions },
  }) as unknown as BankingActorContext;

const recipeLine = (
  id: string,
  code: string,
  name: string,
  quantity: string,
  unit: string,
  warehouse: string | null,
) => ({
  product_id: id,
  product_code: code,
  product_name: name,
  category: "component",
  description: "",
  bom_quantity: quantity,
  quantity,
  standard_quantity: quantity,
  remark: "",
  unit,
  unit_snapshot: null,
  warehouse_id: warehouse,
  warehouse_name: warehouse ? `Warehouse ${warehouse}` : null,
});
const recipe = (charges = false, warehouses = true) => ({
  bom_id: "bom-1",
  bom_code: "BOM-001",
  bom_version: 1,
  template_name: "Standard",
  product_id: "p-23",
  product_code: "PRD-023",
  product_name: "Slim Motion Sensor",
  output_quantity: "1",
  quantity: "10",
  unit: "Each",
  warehouse_id: null,
  currency: "PKR",
  decimal_places: 2,
  lines: [
    recipeLine("p-545", "PRD-545", "Sensor Board", "10", "Each", warehouses ? "wh-3" : null),
    recipeLine("p-494", "PRD-494", "Copper Wire", "40", "Metre", warehouses ? "wh-7" : null),
  ],
  charges: charges
    ? [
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
      ]
    : [],
  estimated_charges: charges ? "50" : "0",
  notes: "",
});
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
  project_id: null,
  project_name: null,
  location_id: null,
  location_name: null,
  state,
  notes: "",
  created_by: "user-b",
  created_by_name: "Maker",
  approved_by_name: state === "approved" ? "user-b" : null,
  approved_at: null,
  issued_quantity: "0",
  completed_quantity: "0",
  events: [],
  recipe: recipe(),
  version: 2,
  created_at: "",
  updated_at: "",
  ...extra,
});

interface Movement {
  id: string;
  code: string;
  kind: string;
  state: string;
  date: string;
  maker_id: string;
  input: Record<string, unknown>;
}
const movement = (
  id: string,
  code: string,
  state: string,
  input: Record<string, unknown>,
  date = "2026-12-02",
): Movement => ({
  id,
  code,
  kind: String(input.kind),
  state,
  date,
  maker_id: "user-b",
  input,
});

function fakes(orders: Record<string, unknown>[], movements: Movement[] = [], onHand: Record<string, string> = {}) {
  const manufacturing = {
    orders: vi.fn(async (_context: unknown, query: { search: string }) => ({
      items: orders.filter((entry) => String(entry.code).toUpperCase() === query.search.toUpperCase()),
      next_cursor: null,
    })),
    getOrder: vi.fn(async (_context: unknown, _company: string, id: string) =>
      orders.find((entry) => entry.id === id)!,
    ),
    materialBalance: vi.fn(async function (
      this: unknown,
      _context: unknown,
      query: { product_id: string; warehouse_id?: string },
    ) {
      if (this !== manufacturing) throw new Error("Called without its repository.");
      return {
        product_id: query.product_id,
        category: "component",
        unit: "Each",
        warehouse_id: query.warehouse_id ?? null,
        on_hand: onHand[query.product_id] ?? "1000",
        as_of: "2026-12-09",
      };
    }),
  };
  const stock = {
    assistantOperations: vi.fn(async function (
      this: unknown,
      _context: unknown,
      _company: string,
      filter: { kinds: string[]; states: string[]; source_ids: string[] },
    ) {
      if (this !== stock) throw new Error("Called without its repository.");
      return {
        items: movements.filter(
          (entry) =>
            filter.kinds.includes(entry.kind) &&
            filter.states.includes(entry.state) &&
            filter.source_ids.includes(String(entry.input.source_id)),
        ),
      };
    }),
    lookups: vi.fn(async (_context: unknown, query: { kind: string; search: string }) => {
      const list =
        query.kind === "warehouse"
          ? [
              { id: "wh-2", code: "WH-002", name: "Lahore Warehouse 1" },
              { id: "wh-3", code: "WH-003", name: "Karachi Warehouse 1" },
            ]
          : [{ id: "je-1/jl-1", code: "JE-014 / jl-1", name: "Factory Labour · available base amount 5000" }];
      return {
        items: list.filter((entry) => `${entry.code} ${entry.name}`.toLowerCase().includes(query.search.toLowerCase())),
      };
    }),
    create: vi.fn(async (_context: unknown, input: Record<string, unknown>) => {
      const saved = movement(
        `op-${movements.length + 1}`,
        `STK-${500 + movements.length}`,
        "draft",
        input,
        String(input.date),
      );
      saved.maker_id = "user-a";
      movements.push(saved);
      return saved;
    }),
    get: vi.fn(async (_context: unknown, _company: string, id: string) => movements.find((entry) => entry.id === id)!),
  };
  return { manufacturing, stock, movements };
}
type Fake = ReturnType<typeof fakes>;

function runtimeFor(fake: Fake, context = actor()) {
  const store = new MemoryActions();
  const runtime: ActionRuntime = {
    action: {
      sources: { manufacturing: fake.manufacturing, stock: fake.stock } as unknown as ActionSources,
      context,
      company,
      today: async () => "2026-12-09",
    },
    owner: { tenantId: "tenant-a", companyId: company, userId: context.actor.userId },
    conversationId,
    store,
  };
  const reply = async (text: string) => {
    const pending = (await store.open(runtime.owner, conversationId))!;
    return continueAction(runtime, actionDefinition(pending.action)!, pending, text);
  };
  return { runtime, reply };
}
const action = (answer: AssistantAnswer) => {
  if (answer.status !== "action") throw new Error(`Expected an action, got ${JSON.stringify(answer)}`);
  return answer.action;
};
async function run(fake: Fake, id: string, identifier: string, replies: string[] = [], context = actor()) {
  const { runtime, reply } = runtimeFor(fake, context);
  const definition = actionDefinition(id)!;
  let answer = await startAction(runtime, definition, { identifier });
  const prompts: string[] = [];
  for (const text of replies) {
    if (answer.status === "action") prompts.push(answer.action.prompt ?? "");
    answer = await reply(text);
  }
  if (answer.status !== "action" || answer.action.state !== "awaiting_confirmation") return { answer, prompts };
  return { answer, prompts, done: await confirmAction(runtime, definition, answer.action.id, answer.action.version) };
}

describe("what people ask (M3)", () => {
  const step = (text: string) => {
    const matched = matchStepRequest(text);
    return matched && "definition" in matched ? [matched.definition.id, matched.request.identifier] : matched;
  };
  it("reads issue, complete and charge requests for an order", () => {
    expect(step("issue materials for MO-024")).toEqual(["manufacturing-order.issue", "MO-024"]);
    expect(step("Please issue the raw materials for manufacturing order mo-024.")).toEqual([
      "manufacturing-order.issue",
      "MO-024",
    ]);
    expect(step("issue MO-024")).toEqual(["manufacturing-order.issue", "MO-024"]);
    expect(step("complete production of MO-024")).toEqual(["manufacturing-order.complete", "MO-024"]);
    expect(step("complete MO-024")).toEqual(["manufacturing-order.complete", "MO-024"]);
    expect(step("record output for MO-024")).toEqual(["manufacturing-order.complete", "MO-024"]);
    expect(step("allocate a production charge to MO-024")).toEqual(["manufacturing-order.charge", "MO-024"]);
    expect(step("add production costs to work order MO-024")).toEqual(["manufacturing-order.charge", "MO-024"]);
    // "Complete MO-024" is the step, not "continue the pending request for MO-024".
    expect(matchResumeRequest("complete MO-024")).toBeUndefined();
    // Every offer reads back as its own step.
    for (const value of [
      "issue materials for manufacturing order MO-024",
      "complete production of manufacturing order MO-024",
      "allocate a production charge to manufacturing order MO-024",
    ])
      expect(step(value)?.[1]).toBe("MO-024");
  });

  it("offers the three steps on an approved order to whoever may use Stock", () => {
    const fake = fakes([]);
    const { runtime } = runtimeFor(fake);
    expect(
      stepOffers("manufacturing-order", "MO-024", { state: "approved" }, runtime.action).map((offer) => offer.value),
    ).toEqual(
      expect.arrayContaining([
        "issue materials for manufacturing order MO-024",
        "complete production of manufacturing order MO-024",
        "allocate a production charge to manufacturing order MO-024",
      ]),
    );
    const reader = runtimeFor(fake, actor("user-a", ["manufacturing.order.read"]));
    expect(
      stepOffers("manufacturing-order", "MO-024", { state: "approved" }, reader.runtime.action).filter((offer) =>
        /materials|production/.test(offer.value),
      ),
    ).toEqual([]);
  });
});

describe("issuing materials (M3)", () => {
  it("drafts Stock's material issue with the recipe scaled to the batches, from each material's warehouse", async () => {
    const fake = fakes([order("mo-24", "MO-024", "approved")]);
    const { answer, done } = await run(fake, "manufacturing-order.issue", "MO-024", ["4", "2026-12-08", "skip"]);
    expect(action(answer).summary).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          field: "Issues PRD-545",
          value: expect.stringMatching(/^4 Each Sensor Board; 1,?000 Each on hand/),
        }),
        expect.objectContaining({ field: "Issues PRD-494", value: expect.stringMatching(/^16 Metre Copper Wire/) }),
      ]),
    );
    expect(done, JSON.stringify(done)).toMatchObject({ state: "completed" });
    expect(stockMovementInputSchema.parse(fake.stock.create.mock.calls[0]![1])).toMatchObject({
      company_id: company,
      kind: "manufacturing_issue",
      source_id: "mo-24",
      quantity: "4",
      date: "2026-12-08",
      reference: "MO-024",
      reason: "Materials issued for MO-024 from the assistant chat.",
      lines: [
        { product_id: "p-545", warehouse_id: "wh-3", quantity: "4" },
        { product_id: "p-494", warehouse_id: "wh-7", quantity: "16" },
      ],
    });
    // Done, it is a draft movement: Stock's own steps come next.
    expect(JSON.stringify(done)).toMatch(/Drafted the material issue STK-500 for MO-024./);
    expect(JSON.stringify(done)).toMatch(/submit stock movement STK-500/);
  });

  it("offers what is left, refuses more, and asks a warehouse only when the recipe has none", async () => {
    const fake = fakes([order("mo-25", "MO-025", "approved", { issued_quantity: "6", recipe: recipe(false, false) })]);
    const { runtime, reply } = runtimeFor(fake);
    const start = action(
      await startAction(runtime, actionDefinition("manufacturing-order.issue")!, { identifier: "MO-025" }),
    );
    expect(start.choices).toEqual([{ label: "All 4 Each left", value: "4" }]);
    expect(JSON.stringify(await reply("5"))).toMatch(/Only 4 Each is left/);
    expect(action(await reply("all")).prompt).toMatch(/date/i);
    expect(action(await reply("today")).prompt).toMatch(/Which warehouse are they taken from/);
    action(await reply("WH-002"));
    const summary = action(await reply("skip"));
    expect(summary.state).toBe("awaiting_confirmation");
    await confirmAction(runtime, actionDefinition("manufacturing-order.issue")!, summary.id, summary.version);
    expect(fake.stock.create.mock.calls[0]![1]).toMatchObject({
      quantity: "4",
      lines: [
        { product_id: "p-545", warehouse_id: "wh-2", quantity: "4" },
        { product_id: "p-494", warehouse_id: "wh-2", quantity: "16" },
      ],
    });
  });

  it("warns of a shortage before confirming", async () => {
    const fake = fakes([order("mo-24", "MO-024", "approved")], [], { "p-494": "3" });
    const { answer } = await run(fake, "manufacturing-order.issue", "MO-024", ["2", "today", "skip"]);
    expect(JSON.stringify(answer)).toMatch(
      /PRD-494 has less on hand than this issue takes; Stock will refuse to post it/,
    );
  });

  it("refuses a draft order, one with an issue waiting, one fully issued, and one without a recipe", async () => {
    const waiting = movement("op-w", "STK-480", "submitted", {
      kind: "manufacturing_issue",
      source_id: "mo-24",
      quantity: "2",
    });
    const fake = fakes(
      [
        order("mo-3", "MO-003", "draft"),
        order("mo-24", "MO-024", "approved"),
        order("mo-2", "MO-002", "approved", { issued_quantity: "10" }),
        order("mo-9", "MO-009", "approved", { recipe: null }),
      ],
      [waiting],
    );
    const said = async (code: string) => JSON.stringify((await run(fake, "manufacturing-order.issue", code)).answer);
    expect(await said("MO-003")).toMatch(/MO-003 is a draft, not approved yet/);
    expect(await said("MO-024")).toMatch(
      /already has a material issue waiting in Stock: STK-480 \(waiting for approval\)/,
    );
    expect(await said("MO-002")).toMatch(/Materials for all of MO-002 \(10 Each\) are already issued/);
    expect(await said("MO-009")).toMatch(/no recipe saved with it/);
    expect(fake.stock.create).not.toHaveBeenCalled();
  });

  it("needs permission to use Stock", async () => {
    const fake = fakes([order("mo-24", "MO-024", "approved")]);
    const { answer } = await run(
      fake,
      "manufacturing-order.issue",
      "MO-024",
      [],
      actor("user-a", ["manufacturing.order.read"]),
    );
    expect(answer.status).not.toBe("action");
    expect(fake.stock.create).not.toHaveBeenCalled();
  });
});

describe("completing production (M3)", () => {
  const issue = (id: string, code: string, quantity: string, state = "posted") =>
    movement(id, code, state, { kind: "manufacturing_issue", source_id: "mo-2", quantity });
  const completion = (source: string, quantity: string, state = "posted") =>
    movement(`c-${source}-${quantity}-${state}`, "STK-490", state, {
      kind: "manufacturing_completion",
      source_id: source,
      quantity,
    });

  it("completes the only posted batch into a warehouse, at most what is left", async () => {
    const fake = fakes(
      [order("mo-2", "MO-002", "approved", { issued_quantity: "6" })],
      [issue("i-1", "STK-401", "6"), completion("i-1", "2")],
    );
    const { answer, done, prompts } = await run(fake, "manufacturing-order.complete", "MO-002", [
      "5",
      "4",
      "WH-002",
      "2026-12-09",
      "skip",
    ]);
    expect(prompts[1]).toMatch(/How much finished output/);
    expect(JSON.stringify(answer)).toMatch(/STK-401 · 2 Dec 2026 · 4 Each left of 6 Each/);
    expect(done, JSON.stringify(done)).toMatchObject({ state: "completed" });
    expect(stockMovementInputSchema.parse(fake.stock.create.mock.calls[0]![1])).toMatchObject({
      kind: "manufacturing_completion",
      source_id: "i-1",
      quantity: "4",
      warehouse_id: "wh-2",
      reference: "MO-002",
    });
  });

  it("asks which batch when there are several, and the charges review when the recipe estimates charges", async () => {
    const fake = fakes(
      [order("mo-2", "MO-002", "approved", { issued_quantity: "10", recipe: recipe(true) })],
      [issue("i-1", "STK-401", "4"), issue("i-2", "STK-402", "6"), completion("i-1", "1")],
    );
    const { runtime, reply } = runtimeFor(fake);
    const start = action(
      await startAction(runtime, actionDefinition("manufacturing-order.complete")!, { identifier: "MO-002" }),
    );
    expect(start.prompt).toMatch(/Which material issue/);
    expect(start.choices?.map((choice) => choice.label)).toEqual(["STK-401 · 3 Each left", "STK-402 · 6 Each left"]);
    expect(action(await reply("STK-402")).choices).toEqual([{ label: "All 6 Each left", value: "6" }]);
    action(await reply("all"));
    action(await reply("WH-003"));
    expect(action(await reply("today")).prompt).toMatch(/estimates production charges/);
    action(await reply("Labour charged on JE-014"));
    const summary = action(await reply("skip"));
    await confirmAction(runtime, actionDefinition("manufacturing-order.complete")!, summary.id, summary.version);
    expect(fake.stock.create.mock.calls[0]![1]).toMatchObject({
      source_id: "i-2",
      quantity: "6",
      charges_review_reason: "Labour charged on JE-014",
    });
  });

  it("refuses when nothing is posted, a completion is waiting, or everything is completed", async () => {
    const said = async (movements: Movement[], issued = "0") =>
      JSON.stringify(
        (
          await run(
            fakes([order("mo-2", "MO-002", "approved", { issued_quantity: issued })], movements),
            "manufacturing-order.complete",
            "MO-002",
          )
        ).answer,
      );
    expect(await said([])).toMatch(/No material issue for MO-002 is posted yet.*issue materials for MO-002/);
    expect(await said([issue("i-1", "STK-401", "4", "approved")])).toMatch(
      /Its issue STK-401 \(approved, waiting to be posted\) must be posted first/,
    );
    expect(await said([issue("i-1", "STK-401", "4"), completion("i-1", "4", "draft")], "4")).toMatch(
      /already on a completion waiting in Stock: STK-490 \(a draft\)/,
    );
    expect(await said([issue("i-1", "STK-401", "10"), completion("i-1", "10")], "10")).toMatch(
      /Every posted material issue of MO-002 is completed/,
    );
  });
});

describe("production charges (M3)", () => {
  it("allocates part of a posted expense to a batch not completed yet", async () => {
    const fake = fakes(
      [order("mo-2", "MO-002", "approved", { issued_quantity: "4" })],
      [movement("i-1", "STK-401", "posted", { kind: "manufacturing_issue", source_id: "mo-2", quantity: "4" })],
    );
    const { runtime, reply } = runtimeFor(fake);
    const start = action(
      await startAction(runtime, actionDefinition("manufacturing-order.charge")!, { identifier: "MO-002" }),
    );
    expect(start.prompt).toMatch(/Which posted expense/);
    const amount = action(await reply("JE-014"));
    expect(amount.choices).toEqual([{ label: "All 5,000 left", value: "5000" }]);
    expect(JSON.stringify(await reply("6000"))).toMatch(/Only 5,000 of it is left to allocate/);
    action(await reply("1,250.50"));
    action(await reply("today"));
    const summary = action(await reply("skip"));
    const done = await confirmAction(
      runtime,
      actionDefinition("manufacturing-order.charge")!,
      summary.id,
      summary.version,
    );
    expect(done).toMatchObject({ state: "completed" });
    expect(stockMovementInputSchema.parse(fake.stock.create.mock.calls[0]![1])).toMatchObject({
      kind: "manufacturing_charge",
      source_id: "i-1",
      allocations: [{ journal_line_id: "je-1/jl-1", amount: "1250.50" }],
      reference: "MO-002",
    });
  });

  it("refuses an order with no posted issue, or whose batches are completed", async () => {
    const none = await run(fakes([order("mo-24", "MO-024", "approved")]), "manufacturing-order.charge", "MO-024");
    expect(JSON.stringify(none.answer)).toMatch(
      /No material issue for MO-024 is posted yet: production charges are allocated to a posted issue/,
    );
    const completed = await run(
      fakes(
        [order("mo-2", "MO-002", "approved", { issued_quantity: "4" })],
        [
          movement("i-1", "STK-401", "posted", { kind: "manufacturing_issue", source_id: "mo-2", quantity: "4" }),
          movement("c-1", "STK-402", "posted", { kind: "manufacturing_completion", source_id: "i-1", quantity: "1" }),
        ],
      ),
      "manufacturing-order.charge",
      "MO-002",
    );
    expect(JSON.stringify(completed.answer)).toMatch(/already has output completed/);
  });

  it("needs permission to read journals", async () => {
    const fake = fakes([order("mo-24", "MO-024", "approved")]);
    const { answer } = await run(
      fake,
      "manufacturing-order.charge",
      "MO-024",
      [],
      actor(
        "user-a",
        all.filter((permission) => permission !== "finance.journal.read"),
      ),
    );
    expect(answer.status).not.toBe("action");
  });
});
