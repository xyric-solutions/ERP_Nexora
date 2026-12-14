import { describe, expect, it, vi } from "vitest";
import type { AssistantAnswer } from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import { actionDefinition, type ActionSources } from "../../server/api/src/modules/assistant/actions/definitions.js";
import {
  confirmAction,
  continueAction,
  startAction,
  type ActionRequest,
  type ActionRuntime,
} from "../../server/api/src/modules/assistant/actions/engine.js";
import { matchStepRequest } from "../../server/api/src/modules/assistant/actions/requests.js";
import { MemoryActions } from "./assistant-action-memory.js";

/**
 * Phase FA (FA3): asset lifecycle events. A transfer, maintenance, verification, impairment or
 * disposal drafted for an asset in service, then submitted, approved or rejected by a checker
 * other than its maker, and posted by a user with the type's permission.
 */
const company = "company-a";
const conversationId = "4f6a8b0c-3e5f-4a7b-9c0d-1e2f3a4b5c6d";
const all = [
  "assets.asset.read",
  "assets.asset.approve",
  "assets.asset.transfer",
  "assets.asset.maintain",
  "assets.asset.impair",
  "assets.asset.dispose",
];
const actor = (userId = "user-a", permissions = all) =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId, displayName: userId, permissions },
  }) as unknown as BankingActorContext;

const asset = {
  id: "fa-1",
  code: "FA-001",
  status: "active",
  version: 14,
  base_currency: "PKR",
  decimal_places: 2,
  cost: "264000",
  accumulated_depreciation: "55000",
  impairment: "0",
  in_service_date: "2026-01-01",
  assignment_date: "2026-01-01",
  last_financial_date: "2026-11-30",
  assignment: {
    custodian_id: "emp-9",
    department_id: null,
    branch_id: null,
    location_id: "loc-1",
    project_id: null,
  },
  details: { name: "Loader Rickshaw", condition: "new" },
  category: { asset_account_id: "acc-veh", accumulated_account_id: "acc-acc" },
};

type Event = {
  id: string;
  code: string;
  asset_id: string;
  asset_code: string;
  type: string;
  date: string;
  state: string;
  version: number;
  maker_id: string;
  input: Record<string, unknown>;
  preview: { amount: string; gain: string; carrying: string };
  journal_reference: string | null;
};
const event = (
  n: number,
  type: string,
  state: string,
  maker = "user-b",
  input: Record<string, unknown> = {},
): Event => ({
  id: `fae-${n}`,
  code: `FAE-${String(n).padStart(3, "0")}`,
  asset_id: "fa-1",
  asset_code: "FA-001",
  type,
  date: "2026-12-03",
  state,
  version: 1,
  maker_id: maker,
  input: { type, ...input },
  preview: { amount: "0", gain: "0", carrying: "209000" },
  journal_reference: null,
});

function fakes() {
  const events: Event[] = [
    event(11, "maintenance", "draft", "user-a", {
      treatment: "capital_improvement",
      cost: "80000",
      maintenance_type: "Capital improvement",
      maintenance_status: "completed",
    }),
    event(12, "disposal", "submitted", "user-b", { kind: "scrap", proceeds: "0" }),
    event(13, "transfer", "submitted", "user-a"),
    event(14, "impairment", "approved", "user-b", { recoverable_amount: "150000" }),
    event(15, "return", "draft", "user-b", { amount: "1000" }),
  ];
  const find = (id: string) => events.find((entry) => entry.id === id)!;
  const lifecycle = {
    create: vi.fn(async (_context: unknown, input: { type: string; date: string } & Record<string, unknown>) => {
      const created = event(20 + events.length, input.type, "draft", "user-a", input);
      events.push(created);
      return created;
    }),
    action: vi.fn(async (_context: unknown, id: string, input: { expected_version: number; action: string }) => {
      const entry = find(id);
      if (entry.version !== input.expected_version) throw new Error("version changed");
      entry.state = { submit: "submitted", approve: "approved", reject: "rejected", post: "posted" }[input.action]!;
      entry.version += 1;
      if (entry.state === "posted") entry.journal_reference = "JE-2026-000900";
      return entry;
    }),
  };
  const repository = {
    list: vi.fn(async (_context: unknown, query: { search: string }) => ({
      items: [asset].filter((entry) => !query.search || entry.code.toLowerCase().includes(query.search.toLowerCase())),
    })),
    options: vi.fn(async () => ({
      locations: [
        { id: "loc-1", code: "LOC-001", name: "Lahore Site 1" },
        { id: "loc-2", code: "LOC-002", name: "Karachi Site 1" },
      ],
      departments: [{ id: "dep-1", code: "DEP-01", name: "Logistics" }],
      branches: [],
      projects: [],
      suppliers: [{ id: "sup-1", code: "SUP-001", name: "Rapid Motors" }],
      categories: [
        {
          asset_account_id: "acc-veh",
          accumulated_account_id: "acc-acc",
          expense_account_id: "acc-exp",
          impairment_account_id: "acc-imp",
          gain_account_id: "acc-gain",
          loss_account_id: "acc-loss",
        },
      ],
      accounts: [
        { id: "acc-veh", code: "210501", name: "Vehicles", type: "asset", fixed_asset: true },
        { id: "acc-rec", code: "130901", name: "Asset disposal receivable", type: "asset", fixed_asset: false },
        { id: "acc-exp", code: "610101", name: "Depreciation", type: "expense", fixed_asset: false },
      ],
    })),
  };
  const detail = vi.fn(async () => ({ asset, events }));
  const reports = {
    assistantEvent: vi.fn(async (_context: unknown, _company: string, code: string) =>
      events.find((entry) => entry.code.toLowerCase() === code.toLowerCase()),
    ),
    assistantApprovers: vi.fn(async (_context: unknown, _company: string, except: string) =>
      [
        { id: "user-b", name: "Bilal Ahmed" },
        { id: "user-c", name: "Sana Malik" },
      ].filter((person) => person.id !== except),
    ),
  };
  return { events, lifecycle, repository, detail, reports };
}
type Fake = ReturnType<typeof fakes>;

function runtimeFor(fake: Fake, context = actor()) {
  const store = new MemoryActions();
  const runtime: ActionRuntime = {
    action: {
      sources: {
        assets: { repository: fake.repository, detail: fake.detail, reports: fake.reports, lifecycle: fake.lifecycle },
      } as unknown as ActionSources,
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
async function run(fake: Fake, id: string, request: ActionRequest, replies: string[] = [], context = actor()) {
  const { runtime, reply } = runtimeFor(fake, context);
  const definition = actionDefinition(id)!;
  let answer = await startAction(runtime, definition, request);
  const prompts: string[] = [];
  for (const text of replies) {
    if (answer.status === "action") prompts.push(answer.action.prompt ?? "");
    answer = await reply(text);
  }
  if (answer.status !== "action" || answer.action.state !== "awaiting_confirmation") return { answer, prompts };
  return { answer, prompts, done: await confirmAction(runtime, definition, answer.action.id, answer.action.version) };
}
const summaryOf = (answer: AssistantAnswer) =>
  Object.fromEntries((action(answer).summary ?? []).map((row) => [row.field, row.value]));

describe("what people ask about asset events (FA3)", () => {
  const step = (text: string) => {
    const matched = matchStepRequest(text);
    return matched && "definition" in matched ? [matched.definition.id, matched.request] : matched;
  };
  it("reads each event by the asset's code, and each event step by the event's", () => {
    expect(step("Transfer FA-001 to Karachi Site 1")).toEqual([
      "asset-transfer.create",
      { fields: { asset: "FA-001", location_id: "Karachi Site 1" } },
    ]);
    expect(step("record an asset transfer")).toEqual(["asset-transfer.create", {}]);
    expect(step("service FA-001")).toEqual(["asset-maintenance.create", { fields: { asset: "FA-001" } }]);
    expect(step("record maintenance for asset FA-001")?.[0]).toBe("asset-maintenance.create");
    expect(step("verify FA-001")).toEqual(["asset-verification.create", { fields: { asset: "FA-001" } }]);
    expect(step("write down FA-001 to 150,000")).toEqual([
      "asset-impairment.create",
      { fields: { asset: "FA-001", recoverable_amount: "150,000" } },
    ]);
    expect(step("scrap FA-001")).toEqual(["asset-disposal.create", { fields: { asset: "FA-001", kind: "Scrapped" } }]);
    expect(step("sell FA-001 for 50,000")).toEqual([
      "asset-disposal.create",
      { fields: { asset: "FA-001", kind: "Sold", proceeds: "50,000" } },
    ]);
    expect(step("dispose of FA-001")).toEqual(["asset-disposal.create", { fields: { asset: "FA-001" } }]);
    expect(step("return FA-001 to the supplier")).toEqual({
      message: expect.stringContaining("need Accounting's evidence first"),
    });
    expect(step("submit FAE-011")).toEqual(["asset-event.submit", { identifier: "FAE-011" }]);
    expect(step("approve FAE-012")?.[0]).toBe("asset-event.approve");
    expect(step("post FAE-014")?.[0]).toBe("asset-event.post");
    expect(step("reject FAE-012 because it isn't scrap")).toEqual([
      "asset-event.reject",
      { identifier: "FAE-012", fields: { reason: "it isn't scrap" } },
    ]);
    // An employee's transfer stays HR's.
    expect(step("Transfer an employee")?.[0]).toBe("employee.transfer");
  });
});

describe("drafting asset events (FA3)", () => {
  it("drafts a transfer to a new location, keeping the custodian, then offers submitting it", async () => {
    const fake = fakes();
    const { answer, prompts, done } = await run(
      fake,
      "asset-transfer.create",
      { fields: { asset: "FA-001", location_id: "Karachi Site 1" } },
      ["today", "skip", "skip", "skip", "Moved to the Karachi depot"],
    );
    expect(prompts).toEqual([
      "On what date does it move?",
      "Which department will use it? Skip to keep its department.",
      "Which branch? Skip to keep its branch.",
      "Which project? Skip to keep its project.",
      "Why is it moving? Skip if you'd rather not say.",
    ]);
    expect(summaryOf(answer)).toMatchObject({
      Asset: "FA-001 · Loader Rickshaw",
      "New location": "LOC-002 · Karachi Site 1",
    });
    expect(fake.lifecycle.create.mock.calls[0]![1]).toEqual({
      company_id: company,
      asset_id: "fa-1",
      expected_version: 14,
      date: "2026-12-09",
      reason: "Transfer recorded through the Nexora assistant: Moved to the Karachi depot",
      evidence: [],
      type: "transfer",
      assignment: {
        custodian_id: "emp-9",
        location_id: "loc-2",
        department_id: null,
        branch_id: null,
        project_id: null,
      },
    });
    expect(done?.message).toMatch(/^Created asset transfer FAE-0\d+ for FA-001 Loader Rickshaw \(draft\)/);
    expect(done?.offers?.map((offer) => offer.value)).toEqual([expect.stringMatching(/^submit asset event FAE-0\d+$/)]);
  });

  it("refuses a transfer that changes nothing, and a date before the asset's last financial effect", async () => {
    const fake = fakes();
    const same = await run(fake, "asset-transfer.create", { fields: { asset: "FA-001", location_id: "LOC-001" } }, [
      "today",
      "skip",
      "skip",
      "skip",
      "skip",
    ]);
    expect(JSON.stringify(same.answer)).toContain("Name at least one new location, department, branch or project");
    const early = await run(fake, "asset-transfer.create", { fields: { asset: "FA-001", location_id: "LOC-002" } }, [
      "20 Nov 2026",
      "skip",
      "skip",
      "skip",
      "skip",
    ]);
    expect(JSON.stringify(early.answer)).toContain("The date can't be before 30 Nov 2026");
    expect(fake.lifecycle.create).not.toHaveBeenCalled();
  });

  it("keeps an impairment below the carrying amount and asks why", async () => {
    const fake = fakes();
    const high = await run(
      fake,
      "asset-impairment.create",
      { fields: { asset: "FA-001", recoverable_amount: "209,000" } },
      ["today", "Damaged in an accident"],
    );
    expect(JSON.stringify(high.answer)).toContain("must be below its carrying amount, PKR 209,000");
    const { done, prompts } = await run(
      fake,
      "asset-impairment.create",
      { fields: { asset: "FA-001", recoverable_amount: "150,000" } },
      ["today", "Damaged in an accident"],
    );
    expect(prompts).toEqual(["On what date?", "Why is it impaired?"]);
    expect(fake.lifecycle.create.mock.calls[0]![1]).toMatchObject({
      type: "impairment",
      recoverable_amount: "150000",
      reason: "Impairment recorded through the Nexora assistant: Damaged in an accident",
    });
    expect(done).toMatchObject({ state: "completed" });
  });

  it("scraps an asset with no proceeds, and sells one into a receivable account", async () => {
    const fake = fakes();
    await run(fake, "asset-disposal.create", { fields: { asset: "FA-001", kind: "Scrapped" } }, ["today", "skip"]);
    expect(fake.lifecycle.create.mock.calls[0]![1]).toMatchObject({
      type: "disposal",
      kind: "scrap",
      proceeds: "0",
      counterparty: "",
    });
    const sale = await run(
      fake,
      "asset-disposal.create",
      { fields: { asset: "FA-001", kind: "Sold", proceeds: "50,000" } },
      ["today", "130901", "Rapid Motors", "skip"],
    );
    // Only an asset account that isn't a fixed-asset or category account is offered for the proceeds.
    expect(sale.prompts[1]).toBe("Which account holds the money due from the buyer? Type its code or name.");
    expect(fake.lifecycle.create.mock.calls[1]![1]).toMatchObject({
      kind: "sale",
      proceeds: "50000",
      proceeds_account_id: "acc-rec",
      counterparty: "Rapid Motors",
    });
  });

  it("records expensed maintenance and a verification found elsewhere", async () => {
    const fake = fakes();
    await run(fake, "asset-maintenance.create", { fields: { asset: "FA-001" } }, [
      "today",
      "Oil change",
      "Completed",
      "4,500",
      "skip",
      "SUP-001",
      "skip",
      "skip",
    ]);
    expect(fake.lifecycle.create.mock.calls[0]![1]).toMatchObject({
      type: "maintenance",
      treatment: "expense",
      maintenance_type: "Oil change",
      maintenance_status: "completed",
      cost: "4500",
      supplier_id: "sup-1",
    });
    await run(fake, "asset-verification.create", { fields: { asset: "FA-001" } }, [
      "today",
      "Found elsewhere (incorrect assignment)",
      "Good",
      "LOC-002",
      "skip",
    ]);
    expect(fake.lifecycle.create.mock.calls[1]![1]).toMatchObject({
      type: "verification",
      result: "incorrect_assignment",
      condition: "good",
      actual_assignment: { custodian_id: "emp-9", location_id: "loc-2" },
    });
  });
});

describe("asset event steps (FA3)", () => {
  it("submits the maker's draft, naming the checkers", async () => {
    const fake = fakes();
    const { answer, done } = await run(fake, "asset-event.submit", { identifier: "FAE-011" });
    expect(summaryOf(answer)).toMatchObject({
      Event: "FAE-011 · maintenance of FA-001",
      "Can approve it": "Bilal Ahmed and Sana Malik",
    });
    expect(fake.lifecycle.action.mock.calls[0]![2]).toEqual({
      company_id: company,
      expected_version: 1,
      action: "submit",
      reason: "Submitted for approval through the Nexora assistant.",
    });
    expect(done?.message).toContain("waiting for a user with Fixed Assets approval other than its maker");
  });

  it("lets a checker approve, never the maker, and requires a reason to reject", async () => {
    const fake = fakes();
    const own = await run(fake, "asset-event.approve", { identifier: "FAE-013" });
    expect(JSON.stringify(own.answer)).toContain(
      "You made FAE-013, so another user with Fixed Assets approval must approve it",
    );
    const approved = await run(fake, "asset-event.approve", { identifier: "FAE-012" }, ["skip"]);
    expect(approved.done?.offers?.map((offer) => offer.value)).toEqual(["post asset event FAE-012"]);
    const { prompts } = await run(fake, "asset-event.reject", { identifier: "FAE-013" }, [], actor("user-c"));
    expect(prompts).toEqual([]);
    expect(fake.lifecycle.action).toHaveBeenCalledTimes(1);
  });

  it("posts with the type's permission only, and leaves returns to the screen", async () => {
    const fake = fakes();
    const noImpair = actor(
      "user-c",
      all.filter((permission) => permission !== "assets.asset.impair"),
    );
    const refused = await run(fake, "asset-event.post", { identifier: "FAE-014" }, [], noImpair);
    expect(JSON.stringify(refused.answer)).toContain("which needs the Fixed Assets impairment permission");
    const { done } = await run(fake, "asset-event.post", { identifier: "FAE-014" });
    expect(fake.lifecycle.action.mock.calls[0]![2]).toMatchObject({ action: "post" });
    expect(done?.message).toContain("It is posted (journal JE-2026-000900).");
    const returned = await run(fake, "asset-event.submit", { identifier: "FAE-015" });
    expect(JSON.stringify(returned.answer)).toContain("needs Accounting's credit-note or receipt evidence");
    expect(fake.lifecycle.action).toHaveBeenCalledTimes(1);
  });
});
