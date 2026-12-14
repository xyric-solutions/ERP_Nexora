import { describe, expect, it, vi } from "vitest";
import { stockTransferInputSchema, type AssistantAnswer } from "@nexora/contracts";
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
  matchActionRequest,
  matchMoveRequest,
  matchStepRequest,
} from "../../server/api/src/modules/assistant/actions/requests.js";
import {
  answerInventoryQuestion,
  isInventoryQuestion,
} from "../../server/api/src/modules/assistant/inventory-questions.js";
import type { AssistantSources } from "../../server/api/src/modules/assistant/records.js";
import { MemoryActions } from "./assistant-action-memory.js";

/**
 * Phase I (I3): stock transfers. A transfer (ST-) is saved through Inventory's saveTransfer and
 * moves nothing by itself; submitting it creates (once) and submits Stock's transfer movement,
 * which another user approves and posts (Stock's maker-checker rule). Cancelling withdraws a
 * draft or rejected movement. "Move 10 X from WH-1 to WH-2" starts one with what it names.
 */
const company = "company-a";
const conversationId = "6a1e2f3a-4b5c-4d6e-8f7a-9b0c1d2e3f99";
const all = [
  "inventory.item.read",
  "inventory.item.create",
  "inventory.bin.read",
  "inventory.stock.read",
  "inventory.stock.manage",
  "inventory.stock.approve",
  "inventory.stock.post",
];
const actor = (userId = "user-a", permissions = all) =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId, displayName: userId, permissions },
  }) as unknown as BankingActorContext;

type Movement = { id: string; code: string; state: string; version: number; maker_id: string };

function fakeInventory() {
  const warehouses = [
    { id: "wh-2", code: "WH-002", name: "Lahore Warehouse 1" },
    { id: "wh-3", code: "WH-003", name: "Karachi Warehouse 1" },
  ];
  const products = [
    { id: "prd-1", code: "PRD-001", name: "Pro LED Panel", unit: "Each" },
    { id: "prd-10", code: "PRD-010", name: "24W Ceiling Fan", unit: "Each" },
  ];
  const transfers: Record<string, unknown>[] = [];
  let movement: Movement | null = null;
  const stateOf = () => movement?.state ?? "draft";
  const record = (input: Record<string, unknown>, id: string, code: string) => ({
    id,
    code,
    company_id: company,
    version: 1,
    state: "draft",
    posted: false,
    from_warehouse_id: input.from_warehouse_id,
    to_warehouse_id: input.to_warehouse_id,
    from_warehouse_name: warehouses.find((w) => w.id === input.from_warehouse_id)!.name,
    to_warehouse_name: warehouses.find((w) => w.id === input.to_warehouse_id)!.name,
    transfer_date: input.transfer_date,
    reference: input.reference,
    notes: input.notes,
    created_at: "",
    updated_at: "",
    lines: (input.lines as { product_id: string; quantity: string }[]).map((line) => {
      const product = products.find((p) => p.id === line.product_id)!;
      return { ...line, product_code: product.code, product_name: product.name, unit: product.unit };
    }),
  });
  const inventory = {
    lookups: vi.fn(async (_context: unknown, query: { kind: string; search: string; surface: string }) => {
      const list = query.kind === "warehouse" ? warehouses : products;
      return {
        items: list.filter((item) => `${item.code} ${item.name}`.toLowerCase().includes(query.search.toLowerCase())),
        next_cursor: null,
      };
    }),
    // Like the repository, its methods need `this`.
    transfers: vi.fn(async function (this: unknown, _context: unknown, query: { search: string }) {
      if (this !== inventory) throw new Error("Called without its repository.");
      return {
        items: transfers
          .filter((item) => String(item.code).toLowerCase().includes(query.search.toLowerCase()))
          .map((item) => ({ ...item, state: stateOf() })),
        next_cursor: null,
      };
    }),
    getTransfer: vi.fn(async (_context: unknown, _company: string, id: string) => ({
      ...transfers.find((item) => item.id === id)!,
      state: stateOf(),
    })),
    saveTransfer: vi.fn(async (_context: unknown, _id: null, input: Record<string, unknown>) => {
      const saved = record(input, `transfer-${transfers.length + 1}`, `ST-00${transfers.length + 1}`);
      transfers.push(saved);
      return { record: saved, audit_event_id: "a" };
    }),
    saveWarehouse: vi.fn(),
    getWarehouse: vi.fn(),
    warehouses: vi.fn(),
  };
  const productSource = {
    units: {
      choices: vi.fn(async () => ({
        items: [{ unit: { id: "unit-each", name: "Each" } }, { unit: { id: "unit-box", name: "Box" } }],
      })),
    },
  };
  const stock = {
    workspace: vi.fn(async function (this: unknown, _context: unknown, query: { product_id?: string }) {
      if (this !== stock) throw new Error("Called without its repository.");
      return {
        base_currency: "PKR",
        balances: [{ quantity: query.product_id === "prd-10" ? "24" : "1719", value: "100" }],
        total_balances: 1,
      };
    }),
    assistantOperationForSource: vi.fn(async () => movement),
    create: vi.fn(async (context: BankingActorContext) => {
      movement = { id: "op-1", code: "STK-496", state: "draft", version: 1, maker_id: context.actor.userId };
      return movement;
    }),
    action: vi.fn(async (_context: unknown, _id: string, input: { action: string; expected_version: number }) => {
      const next: Record<string, string> = {
        submit: "submitted",
        approve: "approved",
        reject: "rejected",
        post: "posted",
        cancel: "cancelled",
      };
      movement = { ...movement!, state: next[input.action]!, version: movement!.version + 1 };
      const result = movement;
      // A cancelled movement is no longer the transfer's (assistantOperationForSource skips it).
      if (input.action === "cancel") movement = null;
      return result;
    }),
    get: vi.fn(),
  };
  return { inventory, productSource, stock, transfers, current: () => movement };
}
type Fake = ReturnType<typeof fakeInventory>;

function runtimeFor(fake: Fake, context = actor()) {
  const store = new MemoryActions();
  const runtime: ActionRuntime = {
    action: {
      sources: {
        warehouses: fake.inventory,
        products: fake.productSource,
        stock: fake.stock,
      } as unknown as ActionSources,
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

/** Answers every remaining question: skips the optional ones and closes the product list. */
async function finish(reply: (text: string) => Promise<AssistantAnswer>, answer: ReturnType<typeof action>) {
  for (let guard = 0; guard < 20 && answer.state === "collecting"; guard += 1) {
    const prompt = answer.prompt ?? "";
    answer = action(
      await reply(/add another|that's all/i.test(prompt) ? "that's all" : /Which unit/i.test(prompt) ? "Each" : "skip"),
    );
  }
  return answer;
}

describe("starting a stock transfer (I3)", () => {
  it("accounts for every field in the Stock Transfer contract (F8)", () => {
    expect(formCoverage(actionDefinition("stock-transfer.create")!)).toEqual({ missing: [], unknown: [], later: {} });
  });

  it("reads moves between warehouses, never as bank transfers", () => {
    const started = (text: string) => {
      const matched = matchActionRequest(text);
      return matched && [matched.definition.id, matched.request?.fields];
    };
    expect(started("Move 10 PRD-001 from WH-002 to WH-003")).toEqual([
      "stock-transfer.create",
      {
        from_warehouse_id: "WH-002",
        to_warehouse_id: "WH-003",
        "lines.0.product_id": "PRD-001",
        "lines.0.quantity": "10",
      },
    ]);
    expect(started("transfer 5 units of Pro LED Panel from Lahore Warehouse 1 to the Karachi warehouse")).toEqual([
      "stock-transfer.create",
      {
        from_warehouse_id: "Lahore Warehouse 1",
        to_warehouse_id: "Karachi warehouse",
        "lines.0.product_id": "Pro LED Panel",
        "lines.0.quantity": "5",
      },
    ]);
    expect(started("move stock from WH-002 to WH-003")).toEqual([
      "stock-transfer.create",
      { from_warehouse_id: "WH-002", to_warehouse_id: "WH-003" },
    ]);
    expect(started("create a stock transfer")?.[0]).toBe("stock-transfer.create");
    expect(started("move some stock")?.[0]).toBe("stock-transfer.create");
    // Money between accounts stays a bank transfer; a stock move is no longer refused (F3).
    expect(started("Transfer 1,000 from Meezan to HBL")?.[0]).toBe("bank-transfer.create");
    expect(matchMoveRequest("move the stock to Karachi")).toBeUndefined();
    // Phase FA (FA3): an asset transfer is drafted as an asset event, not refused.
    expect(matchMoveRequest("transfer the asset FA-001")).toBeUndefined();
  });

  it("saves a transfer through Inventory, showing what the source warehouse holds", async () => {
    const fake = fakeInventory();
    const { runtime, reply } = runtimeFor(fake);
    const definition = actionDefinition("stock-transfer.create")!;
    let answer = action(
      await startAction(runtime, definition, {
        fields: {
          from_warehouse_id: "WH-002",
          to_warehouse_id: "WH-003",
          "lines.0.product_id": "PRD-001",
          "lines.0.quantity": "10",
        },
      }),
    );
    expect(answer.prompt).toMatch(/what date/i);
    answer = await finish(reply, action(await reply("9 Dec 2026")));
    expect(answer.state).toBe("awaiting_confirmation");
    expect(answer.summary).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: "From", value: "WH-002 · Lahore Warehouse 1" }),
        expect.objectContaining({ field: "Held in Lahore Warehouse 1", value: "PRD-001: 1,719 Each" }),
      ]),
    );
    const done = await confirmAction(runtime, definition, answer.id, answer.version);
    expect(done, JSON.stringify(done)).toMatchObject({ state: "completed" });
    const input = fake.inventory.saveTransfer.mock.calls[0]![2];
    expect(stockTransferInputSchema.parse(input)).toMatchObject({
      company_id: company,
      from_warehouse_id: "wh-2",
      to_warehouse_id: "wh-3",
      transfer_date: "2026-12-09",
      lines: [{ product_id: "prd-1", quantity: "10", unit_id: "unit-each" }],
    });
    expect(fake.stock.create).not.toHaveBeenCalled();
  });

  it("refuses the same warehouse twice, and warns when the source holds too little", async () => {
    const fake = fakeInventory();
    const { runtime, reply } = runtimeFor(fake);
    const definition = actionDefinition("stock-transfer.create")!;
    const same = await finish(
      reply,
      action(
        await startAction(runtime, definition, {
          fields: {
            from_warehouse_id: "WH-002",
            to_warehouse_id: "WH-002",
            transfer_date: "today",
            "lines.0.product_id": "PRD-001",
            "lines.0.quantity": "1",
          },
        }),
      ),
    );
    expect(JSON.stringify(same)).toMatch(/Choose a different destination warehouse/);
    expect((await confirmAction(runtime, definition, same.id, same.version)).state).not.toBe("completed");
    expect(fake.inventory.saveTransfer).not.toHaveBeenCalled();

    const other = runtimeFor(fake);
    let answer = action(
      await startAction(other.runtime, definition, {
        fields: {
          from_warehouse_id: "WH-003",
          to_warehouse_id: "WH-002",
          transfer_date: "9 Dec 2026",
          "lines.0.product_id": "PRD-010",
          "lines.0.quantity": "50",
        },
      }),
    );
    answer = await finish(other.reply, answer);
    expect(JSON.stringify(answer)).toMatch(/PRD-010 has less stock in the source warehouse/);
  });
});

describe("a stock transfer's steps (I3)", () => {
  async function saved(fake: Fake) {
    const { runtime, reply } = runtimeFor(fake);
    const definition = actionDefinition("stock-transfer.create")!;
    let answer = action(
      await startAction(runtime, definition, {
        fields: {
          from_warehouse_id: "WH-002",
          to_warehouse_id: "WH-003",
          transfer_date: "9 Dec 2026",
          "lines.0.product_id": "PRD-001",
          "lines.0.quantity": "10",
        },
      }),
    );
    answer = await finish(reply, answer);
    await confirmAction(runtime, definition, answer.id, answer.version);
  }
  const step = async (fake: Fake, id: string, user: string, ...replies: string[]) => {
    const { runtime, reply } = runtimeFor(fake, actor(user));
    const definition = actionDefinition(id)!;
    let answer = await startAction(runtime, definition, { identifier: "ST-001" });
    for (const text of replies) answer = await reply(text);
    if (answer.status !== "action" || answer.action.state !== "awaiting_confirmation") return answer;
    return confirmAction(runtime, definition, answer.action.id, answer.action.version);
  };

  it("reads the steps by the transfer's code", () => {
    const id = (text: string) => {
      const matched = matchStepRequest(text);
      return matched && "definition" in matched ? [matched.definition.id, matched.request.identifier] : matched;
    };
    expect(id("submit ST-001")).toEqual(["stock-transfer.submit", "ST-001"]);
    expect(id("approve ST-001")).toEqual(["stock-transfer.approve", "ST-001"]);
    expect(id("post ST-001")).toEqual(["stock-transfer.post", "ST-001"]);
    expect(id("cancel ST-001")).toEqual(["stock-transfer.cancel", "ST-001"]);
  });

  it("submits (creating Stock's movement once), then another user approves and posts", async () => {
    const fake = fakeInventory();
    await saved(fake);
    expect(await step(fake, "stock-transfer.submit", "user-a")).toMatchObject({ state: "completed" });
    expect(fake.stock.create).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        company_id: company,
        kind: "transfer",
        source_id: "transfer-1",
        date: "2026-12-09",
        reference: "ST-001",
        reason: "Submitted from the Nexora assistant.",
      }),
      expect.stringMatching(/\.prepare$/),
      expect.any(String),
    );
    expect(fake.stock.action.mock.calls[0]![2]).toMatchObject({ action: "submit", expected_version: 1 });

    // The maker can't approve or post their own movement: Stock's rule, said before asking.
    const own = await step(fake, "stock-transfer.approve", "user-a");
    expect(JSON.stringify(own)).toMatch(/needs a different user with inventory\.stock\.approve/);

    expect(await step(fake, "stock-transfer.approve", "user-b", "skip")).toMatchObject({ state: "completed" });
    expect(fake.stock.action.mock.calls[1]![2]).toMatchObject({ action: "approve", expected_version: 2 });
    expect(await step(fake, "stock-transfer.post", "user-b")).toMatchObject({ state: "completed" });
    expect(fake.stock.action.mock.calls[2]![2]).toMatchObject({ action: "post", expected_version: 3 });
    expect(fake.current()).toMatchObject({ state: "posted" });
    expect(fake.stock.create).toHaveBeenCalledTimes(1);
  });

  it("rejects with a reason, and the maker cancels the rejected movement", async () => {
    const fake = fakeInventory();
    await saved(fake);
    await step(fake, "stock-transfer.submit", "user-a");
    expect(await step(fake, "stock-transfer.reject", "user-b", "Wrong warehouse")).toMatchObject({
      state: "completed",
    });
    expect(fake.stock.action.mock.calls[1]![2]).toMatchObject({ action: "reject", reason: "Wrong warehouse" });
    const notMine = await step(fake, "stock-transfer.cancel", "user-b");
    expect(JSON.stringify(notMine)).toMatch(/Only whoever sent ST-001 to Stock can cancel STK-496/);
    expect(await step(fake, "stock-transfer.cancel", "user-a")).toMatchObject({ state: "completed" });
    expect(fake.stock.action.mock.calls[2]![2]).toMatchObject({ action: "cancel" });
  });

  it("says an unsent transfer has nothing to cancel, and that a draft can't be approved", async () => {
    const fake = fakeInventory();
    await saved(fake);
    expect(JSON.stringify(await step(fake, "stock-transfer.cancel", "user-a"))).toMatch(
      /hasn't been sent to Stock, so there is nothing to cancel/,
    );
    expect(JSON.stringify(await step(fake, "stock-transfer.approve", "user-b"))).toMatch(
      /a draft \(not sent to Stock yet\)/,
    );
    expect(fake.stock.action).not.toHaveBeenCalled();
    expect(fake.stock.create).not.toHaveBeenCalled();
  });
});

describe("stock in transit (I3)", () => {
  const sourcesOf = (fake: Fake) => ({ inventory: fake.inventory, stock: fake.stock }) as unknown as AssistantSources;

  it("recognises the questions", () => {
    expect(isInventoryQuestion("which stock transfers are in transit?")).toBe(true);
    expect(isInventoryQuestion("what stock is in transit")).toBe(true);
    expect(isInventoryQuestion("pending warehouse transfers")).toBe(true);
    expect(isInventoryQuestion("move 10 PRD-001 from WH-002 to WH-003")).toBe(false);
    expect(isInventoryQuestion("pending bank transfers")).toBe(false);
  });

  it("lists transfers sent to Stock but not posted, and says when there are none", async () => {
    const fake = fakeInventory();
    const none = await answerInventoryQuestion(sourcesOf(fake), actor(), company, "stock in transit");
    expect(none).toMatchObject({ status: "answered", summary: expect.stringMatching(/no stock transfers/) });
    fake.transfers.push({
      id: "transfer-1",
      code: "ST-001",
      company_id: company,
      from_warehouse_name: "Lahore Warehouse 1",
      to_warehouse_name: "Karachi Warehouse 1",
      transfer_date: "2026-12-09",
      lines: [{}],
    });
    await fake.stock.create(actor());
    await fake.stock.action(actor(), "op-1", { action: "submit", expected_version: 1 });
    const moving = await answerInventoryQuestion(
      sourcesOf(fake),
      actor(),
      company,
      "which stock transfers are in transit?",
    );
    expect(moving).toMatchObject({
      status: "answered",
      summary: expect.stringMatching(/^1 stock transfer is in transit .*1 waiting for approval and 0 approved/),
      evidence: [expect.objectContaining({ source: "stock-transfer", label: "ST-001" })],
    });
  });
});
