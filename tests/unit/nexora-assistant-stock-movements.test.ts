import { describe, expect, it, vi } from "vitest";
import { stockMovementInputSchema, type AssistantAnswer } from "@nexora/contracts";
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
 * Phase I (I4): Stock's own movements (STK-). Every step is Stock's action with the movement's
 * version, under its maker-checker rule; a posted movement is undone by a reversal (a new draft);
 * opening stock is a new movement; adjustments, which Stock has no movement for, are said plainly.
 */
const company = "company-a";
const conversationId = "6a1e2f3a-4b5c-4d6e-8f7a-9b0c1d2e3faa";
const all = [
  "inventory.item.read",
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

type Op = {
  id: string;
  code: string;
  kind: string;
  date: string;
  state: string;
  version: number;
  maker_id: string;
  input: Record<string, unknown>;
  preview: null | { entries: Record<string, string>[] };
  moved_quantity?: string | null;
};
const op = (code: string, kind: string, state: string, maker = "user-a", extra: Partial<Op> = {}): Op => ({
  id: `op-${code}`,
  code,
  kind,
  date: "2026-12-01",
  state,
  version: 3,
  maker_id: maker,
  input: { kind, reference: kind === "receipt" ? "GRN-005" : "", reason: "x" },
  preview: null,
  ...extra,
});

function fakeStock() {
  const ops: Op[] = [
    op("STK-001", "opening", "posted", "user-b", {
      preview: {
        entries: [
          {
            product_code: "PRD-001",
            product_name: "Pro LED Panel",
            warehouse_name: "Lahore Warehouse 1",
            quantity: "100.0000",
            unit: "Each",
          },
        ],
      },
      moved_quantity: "100.0000",
    }),
    op("STK-002", "receipt", "draft"),
    op("STK-003", "receipt", "submitted", "user-b"),
    op("STK-004", "reversal", "posted", "user-b"),
  ];
  const stock = {
    assistantOperations: vi.fn(async function (
      this: unknown,
      _context: unknown,
      _company: string,
      filter: { code?: string; states?: string[]; kinds?: string[]; reversal_of?: string; product_id?: string },
    ) {
      if (this !== stock) throw new Error("Called without its repository.");
      const items = ops.filter(
        (item) =>
          (!filter.code || item.code === filter.code.toUpperCase()) &&
          (!filter.states || filter.states.includes(item.state)) &&
          (!filter.kinds || filter.kinds.includes(item.kind)) &&
          (!filter.reversal_of || item.input.operation_id === filter.reversal_of) &&
          (!filter.product_id || item.moved_quantity),
      );
      return { items, total: items.length };
    }),
    get: vi.fn(async (_context: unknown, _company: string, id: string) => ops.find((item) => item.id === id)!),
    action: vi.fn(async (_context: unknown, id: string, input: { action: string }) => {
      const found = ops.find((item) => item.id === id)!;
      const next: Record<string, string> = {
        submit: "submitted",
        approve: "approved",
        reject: "rejected",
        post: "posted",
        cancel: "cancelled",
      };
      Object.assign(found, { state: next[input.action], version: found.version + 1 });
      return found;
    }),
    create: vi.fn(async (context: BankingActorContext, input: Record<string, unknown>) => {
      const made = op(`STK-00${ops.length + 1}`, String(input.kind), "draft", context.actor.userId, {
        input: { ...input },
      });
      ops.push(made);
      return made;
    }),
    lookups: vi.fn(async (_context: unknown, query: { kind: string; search: string }) => ({
      items: (query.kind === "product"
        ? [{ id: "prd-1", code: "PRD-001", name: "Pro LED Panel", unit: "Each" }]
        : [{ id: "wh-2", code: "WH-002", name: "Lahore Warehouse 1", unit: null }]
      )
        .filter((item) => `${item.code} ${item.name}`.toLowerCase().includes(query.search.toLowerCase()))
        .map((item) => ({ ...item, type: null, stock_account_id: null })),
      total: 1,
    })),
    workspace: vi.fn(),
  };
  return { stock, ops };
}
type Fake = ReturnType<typeof fakeStock>;

function runtimeFor(fake: Fake, context = actor()) {
  const store = new MemoryActions();
  const runtime: ActionRuntime = {
    action: {
      sources: { stock: fake.stock } as unknown as ActionSources,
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
async function step(fake: Fake, id: string, user: string, code: string, ...replies: string[]) {
  const { runtime, reply } = runtimeFor(fake, actor(user));
  const definition = actionDefinition(id)!;
  let answer = await startAction(runtime, definition, { identifier: code });
  for (const text of replies) answer = await reply(text);
  if (answer.status !== "action" || answer.action.state !== "awaiting_confirmation") return answer;
  return confirmAction(runtime, definition, answer.action.id, answer.action.version);
}

describe("reading stock movement requests (I4)", () => {
  it("routes STK- steps, reversal and opening stock, and says adjustments plainly", () => {
    const stepOf = (text: string) => {
      const matched = matchStepRequest(text);
      return matched && "definition" in matched
        ? [matched.definition.id, matched.request.identifier, matched.request.fields]
        : matched;
    };
    expect(stepOf("approve STK-003")).toEqual(["stock-movement.approve", "STK-003", undefined]);
    expect(stepOf("post stock movement STK-003")).toEqual(["stock-movement.post", "STK-003", undefined]);
    expect(stepOf("reverse STK-001 because the count was wrong")).toEqual([
      "stock-movement.reverse",
      "STK-001",
      { reason: "the count was wrong" },
    ]);
    expect(matchActionRequest("add opening stock")?.definition.id).toBe("stock-opening.create");
    expect(matchActionRequest("record opening stock for PRD-001")?.definition.id).toBe("stock-opening.create");
    for (const text of [
      "adjust stock for PRD-001",
      "create a stock adjustment",
      "write off damaged stock",
      "record a physical count",
      "how do I do a stock adjustment?",
    ])
      expect(matchMoveRequest(text)?.message, text).toMatch(/^Stock adjustments .* aren't available in Nexora yet/);
    expect(matchMoveRequest("show stock movements")).toBeUndefined();
  });

  it("asks everything an opening stock entry needs (F8)", () => {
    expect(formCoverage(actionDefinition("stock-opening.create")!)).toEqual({ missing: [], unknown: [], later: {} });
  });
});

describe("a stock movement's steps (I4)", () => {
  it("submits its maker's draft with the movement's version", async () => {
    const fake = fakeStock();
    const done = await step(fake, "stock-movement.submit", "user-a", "STK-002");
    expect(done).toMatchObject({ state: "completed" });
    expect(fake.stock.action).toHaveBeenCalledWith(
      expect.anything(),
      "op-STK-002",
      { company_id: company, expected_version: 3, action: "submit", reason: "Submitted from the Nexora assistant." },
      expect.stringMatching(/^assistant-action-/),
      expect.any(String),
    );
  });

  it("refuses its maker approving, and lets another user approve then post", async () => {
    const fake = fakeStock();
    const own = await step(fake, "stock-movement.approve", "user-b", "STK-003");
    expect(JSON.stringify(own)).toMatch(/STK-003 needs a different user with inventory\.stock\.approve/);
    expect(await step(fake, "stock-movement.approve", "user-a", "STK-003", "skip")).toMatchObject({
      state: "completed",
    });
    expect(await step(fake, "stock-movement.post", "user-a", "STK-003")).toMatchObject({ state: "completed" });
    expect(fake.ops[2]).toMatchObject({ state: "posted", version: 5 });
  });

  it("says a draft can't be posted, and that only its maker cancels it", async () => {
    const fake = fakeStock();
    expect(JSON.stringify(await step(fake, "stock-movement.post", "user-b", "STK-002"))).toMatch(
      /a draft \(not submitted yet\)/,
    );
    expect(JSON.stringify(await step(fake, "stock-movement.cancel", "user-b", "STK-002"))).toMatch(
      /Only whoever made STK-002 can cancel it/,
    );
    expect(JSON.stringify(await step(fake, "stock-movement.submit", "user-a", "STK-999"))).toMatch(
      /couldn't find a stock movement .{1,3}STK-999/,
    );
    expect(fake.stock.action).not.toHaveBeenCalled();
  });

  it("reverses a posted movement as a new draft, once, and never a reversal", async () => {
    const fake = fakeStock();
    const { runtime, reply } = runtimeFor(fake);
    const definition = actionDefinition("stock-movement.reverse")!;
    const started = action(await startAction(runtime, definition, { identifier: "STK-001" }));
    expect(started.prompt).toMatch(/what date/i);
    const review = action(await reply("today", "Counted twice"));
    expect(review.summary).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: "Moves", value: "PRD-001 Pro LED Panel into Lahore Warehouse 1: 100 Each" }),
      ]),
    );
    const done = await confirmAction(runtime, definition, review.id, review.version);
    expect(done, JSON.stringify(done)).toMatchObject({ state: "completed" });
    expect(stockMovementInputSchema.parse(fake.stock.create.mock.calls[0]![1])).toMatchObject({
      kind: "reversal",
      operation_id: "op-STK-001",
      date: "2026-12-09",
      reference: "STK-001",
      reason: "Counted twice",
    });
    expect(JSON.stringify(await step(fake, "stock-movement.reverse", "user-a", "STK-001"))).toMatch(
      /STK-005 already reverses STK-001/,
    );
    expect(JSON.stringify(await step(fake, "stock-movement.reverse", "user-a", "STK-004"))).toMatch(
      /is itself a reversal/,
    );
  });

  it("records opening stock from a cost per unit, as a draft in Stock", async () => {
    const fake = fakeStock();
    const { runtime, reply } = runtimeFor(fake);
    const definition = actionDefinition("stock-opening.create")!;
    action(await startAction(runtime, definition, {}));
    let answer = action(await reply("1 Dec 2026", "PRD-001", "WH-002", "10", "30 each"));
    for (let guard = 0; guard < 10 && answer.state === "collecting"; guard += 1)
      answer = action(await reply(/add another/i.test(answer.prompt ?? "") ? "that's all" : "skip"));
    expect(answer.state).toBe("awaiting_confirmation");
    expect(answer.summary).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          value: expect.stringMatching(/PRD-001 · Pro LED Panel .*× 10 Each = 300 \(30 each\)/),
        }),
      ]),
    );
    expect(await confirmAction(runtime, definition, answer.id, answer.version)).toMatchObject({ state: "completed" });
    expect(stockMovementInputSchema.parse(fake.stock.create.mock.calls[0]![1])).toMatchObject({
      kind: "opening",
      date: "2026-12-01",
      reason: "Opening stock added in the assistant chat.",
      lines: [{ product_id: "prd-1", warehouse_id: "wh-2", quantity: "10", value: "300" }],
    });
  });
});

describe("stock movement questions (I4)", () => {
  const sourcesOf = (fake: Fake) =>
    ({
      stock: fake.stock,
      inventory: {
        list: vi.fn(async () => ({
          items: [{ id: "prd-1", code: "PRD-001", name: "Pro LED Panel", unit: "Each" }],
          next_cursor: null,
        })),
        warehouses: vi.fn(async () => ({ items: [], next_cursor: null })),
      },
    }) as unknown as AssistantSources;

  it("answers product and approval questions, leaving plain lists to the record reader", () => {
    expect(isInventoryQuestion("stock movements for PRD-001")).toBe(true);
    expect(isInventoryQuestion("unposted stock movements")).toBe(true);
    expect(isInventoryQuestion("stock movements waiting for my approval")).toBe(true);
    expect(isInventoryQuestion("list stock movements")).toBe(false);
    expect(isInventoryQuestion("show STK-001")).toBe(false);
  });

  it("lists a product's movements with what each moved", async () => {
    const fake = fakeStock();
    const answer = await answerInventoryQuestion(sourcesOf(fake), actor(), company, "stock movements for PRD-001");
    expect(answer).toMatchObject({
      status: "answered",
      summary: expect.stringMatching(/^1 stock movement for PRD-001 Pro LED Panel\./),
      evidence: [expect.objectContaining({ label: "STK-001", detail: expect.stringMatching(/Posted · in 100 Each/) })],
    });
  });

  it("lists movements waiting for my approval without my own", async () => {
    const fake = fakeStock();
    const mine = await answerInventoryQuestion(
      sourcesOf(fake),
      actor("user-b"),
      company,
      "stock movements waiting for my approval",
    );
    expect(mine).toMatchObject({ summary: expect.stringMatching(/^No stock movements waiting for your approval/) });
    const theirs = await answerInventoryQuestion(
      sourcesOf(fake),
      actor(),
      company,
      "stock movements waiting for my approval",
    );
    expect(theirs).toMatchObject({
      summary: expect.stringMatching(/^1 stock movement waiting for your approval/),
      evidence: [expect.objectContaining({ label: "STK-003" })],
    });
  });
});
