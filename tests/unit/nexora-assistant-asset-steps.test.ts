import { describe, expect, it, vi } from "vitest";
import type { AssistantAnswer } from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import { actionDefinition, type ActionSources } from "../../server/api/src/modules/assistant/actions/definitions.js";
import {
  confirmAction,
  continueAction,
  startAction,
  type ActionRuntime,
} from "../../server/api/src/modules/assistant/actions/engine.js";
import { matchResumeRequest, matchStepRequest } from "../../server/api/src/modules/assistant/actions/requests.js";
import { MemoryActions } from "./assistant-action-memory.js";

/**
 * Phase FA (FA2): a fixed asset after it is drafted. Submitted, approved or rejected (back to
 * draft) by a checker other than its maker, activated on or after its in-service date, and its
 * details (its depreciation policy too while a draft) changed.
 */
const company = "company-a";
const conversationId = "3e5f7a9b-2d4e-4f6a-8b9c-0d1e2f3a4b5c";
const all = ["assets.asset.read", "assets.asset.create", "assets.asset.edit", "assets.asset.approve"];
const actor = (userId = "user-a", permissions = all) =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId, displayName: userId, permissions },
  }) as unknown as BankingActorContext;

type Asset = {
  id: string;
  code: string;
  status: string;
  version: number;
  created_by: string;
  in_service_date: string;
  details: Record<string, unknown>;
  residual_value: string;
  useful_life_months: number;
  depreciation_start: string;
};
const asset = (n: number, status: string, maker = "user-b", inService = "2026-12-01"): Asset => ({
  id: `fa-${n}`,
  code: `FA-${String(n).padStart(3, "0")}`,
  status,
  version: 1,
  created_by: maker,
  in_service_date: inService,
  details: {
    name: `Delivery van ${n}`,
    description: "",
    brand: "",
    model: "",
    serial_number: "",
    barcode: "",
    condition: "new",
    warranty_provider: "",
    warranty_start: null,
    warranty_end: null,
    verification_due: null,
    maintenance_provider: "",
    evidence: [],
  },
  residual_value: "10000",
  useful_life_months: 60,
  depreciation_start: inService,
});

function fakes() {
  const assets: Asset[] = [
    asset(121, "draft", "user-a"),
    asset(122, "draft"),
    asset(123, "submitted"),
    asset(124, "submitted", "user-a"),
    asset(125, "approved"),
    asset(126, "approved", "user-b", "2027-01-15"),
    asset(127, "active"),
    asset(128, "disposed"),
  ];
  const find = (id: string) => assets.find((entry) => entry.id === id)!;
  const full = (entry: Asset) => ({
    ...entry,
    company_id: company,
    category_id: "cat-1",
    category_name: "Vehicles",
    category: {
      id: "cat-1",
      name: "Vehicles",
      inherit_company_policy: false,
      allow_policy_override: true,
      depreciation_start_rule: "in_service_date",
    },
    supplier_id: null,
    source_line_id: "line-1",
    acquisition_date: "2026-11-20",
    base_currency: "PKR",
    decimal_places: 2,
    cost: "350000",
    accumulated_depreciation: "0",
    impairment: "0",
    net_book_value: "350000",
    method: "straight_line",
    annual_rate_percent: 0,
    last_depreciation_end: null,
    last_financial_date: entry.in_service_date,
    assignment: {},
    assignment_date: entry.in_service_date,
    approved_by: null,
    created_at: "2026-12-01T09:00:00.000Z",
  });
  const repository = {
    list: vi.fn(async (_context: unknown, query: { search: string }) => ({
      items: assets
        .filter((entry) => !query.search || entry.code.toLowerCase().includes(query.search.toLowerCase()))
        .map(full),
    })),
    action: vi.fn(
      async (_context: unknown, id: string, input: { expected_version: number; action: string; reason: string }) => {
        const entry = find(id);
        if (entry.version !== input.expected_version) throw new Error("version changed");
        entry.status = { submit: "submitted", approve: "approved", reject: "draft", activate: "active" }[input.action]!;
        entry.version += 1;
        return full(entry);
      },
    ),
    update: vi.fn(
      async (
        _context: unknown,
        id: string,
        input: {
          expected_version: number;
          details: Record<string, unknown>;
          depreciation?: { residual_value: string; useful_life_months: number; in_service_date: string };
        },
      ) => {
        const entry = find(id);
        entry.details = input.details;
        if (input.depreciation) {
          entry.residual_value = input.depreciation.residual_value;
          entry.useful_life_months = input.depreciation.useful_life_months;
          entry.in_service_date = input.depreciation.in_service_date;
        }
        entry.version += 1;
        return full(entry);
      },
    ),
  };
  const detail = vi.fn(async (_context: unknown, _company: string, id: string) => ({ asset: full(find(id)) }));
  const reports = {
    assistantApprovers: vi.fn(async (_context: unknown, _company: string, except: string) =>
      [
        { id: "user-b", name: "Bilal Ahmed" },
        { id: "user-c", name: "Sana Malik" },
      ].filter((person) => person.id !== except),
    ),
  };
  return { assets, repository, detail, reports };
}
type Fake = ReturnType<typeof fakes>;

function runtimeFor(fake: Fake, context = actor()) {
  const store = new MemoryActions();
  const runtime: ActionRuntime = {
    action: {
      sources: {
        assets: { repository: fake.repository, detail: fake.detail, reports: fake.reports, lifecycle: {} },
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
async function run(
  fake: Fake,
  id: string,
  identifier: string,
  replies: string[] = [],
  context = actor(),
  fields?: Record<string, string>,
) {
  const { runtime, reply } = runtimeFor(fake, context);
  const definition = actionDefinition(id)!;
  let answer = await startAction(runtime, definition, { identifier, ...(fields ? { fields } : {}) });
  const prompts: string[] = [];
  for (const text of replies) {
    if (answer.status === "action") prompts.push(answer.action.prompt ?? "");
    answer = await reply(text);
  }
  if (answer.status !== "action" || answer.action.state !== "awaiting_confirmation") return { answer, prompts };
  return { answer, prompts, done: await confirmAction(runtime, definition, answer.action.id, answer.action.version) };
}

describe("what people ask about an asset (FA2)", () => {
  const step = (text: string) => {
    const matched = matchStepRequest(text);
    return matched && "definition" in matched ? [matched.definition.id, matched.request] : matched;
  };
  it("reads each step and edit by the asset's code", () => {
    expect(step("submit FA-121")).toEqual(["asset.submit", { identifier: "FA-121" }]);
    expect(step("submit fixed asset FA-121 for approval")?.[0]).toBe("asset.submit");
    expect(step("approve asset FA-123")?.[0]).toBe("asset.approve");
    expect(step("reject FA-123 because the cost is wrong")).toEqual([
      "asset.reject",
      { identifier: "FA-123", fields: { reason: "the cost is wrong" } },
    ]);
    // Activating is its own step for an asset, never read as submitting.
    expect(step("activate FA-125")?.[0]).toBe("asset.activate");
    expect(step("put asset FA-125 in service")?.[0]).toBe("asset.activate");
    expect(step("edit FA-121")).toEqual(["asset.update", { identifier: "FA-121" }]);
    expect(step("change the barcode of FA-121 to TAG-77")).toEqual([
      "asset.update",
      { identifier: "FA-121", fields: { barcode: "TAG-77" } },
    ]);
    expect(step("set the useful life of asset FA-121 to 48 months")).toEqual([
      "asset.update",
      { identifier: "FA-121", fields: { useful_life_months: "48 months" } },
    ]);
    // A move is a transfer event, never an edit.
    expect(step("change the location of FA-127 to Karachi")).toEqual([
      "asset-transfer.create",
      { fields: { asset: "FA-127", location_id: "Karachi" } },
    ]);
    expect(step("change the custodian of FA-127 to Ali")).toEqual({
      message: expect.stringContaining("is an asset transfer"),
    });
    expect(matchResumeRequest("continue FA-121")).toEqual({ record: "asset", identifier: "FA-121" });
  });
});

describe("asset steps (FA2)", () => {
  it("submits a draft, naming who can approve it", async () => {
    const fake = fakes();
    const { answer, done } = await run(fake, "asset.submit", "FA-121");
    expect(action(answer).summary).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: "Asset", value: "FA-121 · Delivery van 121" }),
        expect.objectContaining({ field: "Cost", value: "PKR 350,000" }),
        { field: "Can approve it", value: "Bilal Ahmed and Sana Malik" },
      ]),
    );
    expect(fake.repository.action.mock.calls[0]![2]).toEqual({
      company_id: company,
      expected_version: 1,
      action: "submit",
      reason: "Submitted for approval through the Nexora assistant.",
    });
    expect(done?.message).toMatch(/^Submitted fixed asset FA-121 /);
    expect(done?.message).toContain(
      "It is waiting for a user with Fixed Assets approval other than its maker to approve it: Bilal Ahmed and Sana Malik.",
    );
    // The maker is never offered their own approval.
    expect(done?.offers).toBeUndefined();
  });

  it("names approvers other than the asset's maker when someone else submits it", async () => {
    const fake = fakes();
    const { answer } = await run(fake, "asset.submit", "FA-122", [], actor("user-c"));
    // FA-122 was made by Bilal Ahmed (user-b): he can't approve it, whoever submits it.
    expect(action(answer).summary).toContainEqual({ field: "Can approve it", value: "Sana Malik" });
  });

  it("approves another user's asset with a note, then offers activation", async () => {
    const fake = fakes();
    const { done, prompts } = await run(fake, "asset.approve", "FA-123", ["Checked the invoice"]);
    expect(prompts).toEqual(["Any approval note? Skip if none."]);
    expect(fake.repository.action.mock.calls[0]![2]).toMatchObject({
      action: "approve",
      reason: "Checked the invoice",
    });
    expect(done?.offers?.map((offer) => offer.value)).toEqual(["activate fixed asset FA-123"]);
  });

  it("refuses the maker's own approval and activation, naming the checkers", async () => {
    const fake = fakes();
    const own = await run(fake, "asset.approve", "FA-124");
    expect(JSON.stringify(own.answer)).toContain(
      "You made FA-124, so another user with Fixed Assets approval must approve it: Bilal Ahmed and Sana Malik",
    );
    expect(fake.repository.action).not.toHaveBeenCalled();
  });

  it("rejects with a reason, returning it to draft", async () => {
    const fake = fakes();
    const { done, prompts } = await run(fake, "asset.reject", "FA-123", ["no", "Wrong category"]);
    expect(prompts).toEqual(["Why is it rejected?", "Why is it rejected?"]);
    expect(fake.repository.action.mock.calls[0]![2]).toMatchObject({ action: "reject", reason: "Wrong category" });
    expect(done?.message).toBe("Rejected fixed asset FA-123 Delivery van 123 (draft, PKR 350,000).");
  });

  it("activates an approved asset, but not before its in-service date", async () => {
    const fake = fakes();
    const { done } = await run(fake, "asset.activate", "FA-125");
    expect(fake.repository.action.mock.calls[0]![2]).toMatchObject({ action: "activate" });
    expect(done?.message).toContain("It is in service; depreciation runs from 1 Dec 2026.");
    const early = await run(fake, "asset.activate", "FA-126");
    expect(JSON.stringify(early.answer)).toContain(
      "FA-126 can't be activated before its in-service date, 15 Jan 2027.",
    );
    expect(fake.repository.action).toHaveBeenCalledTimes(1);
  });

  it("explains that a draft is submitted first when asked to activate it", async () => {
    const fake = fakes();
    const { answer } = await run(fake, "asset.activate", "FA-122");
    const text = JSON.stringify(answer);
    expect(text).toContain("FA-122 is a draft: it is submitted for approval first, then approved and activated");
    expect(text).toContain("From here it can be: submit for approval.");
    expect(fake.repository.action).not.toHaveBeenCalled();
  });

  it("says what a user without approval can't do", async () => {
    const fake = fakes();
    const maker = actor("user-a", ["assets.asset.read", "assets.asset.create"]);
    const { answer } = await run(fake, "asset.approve", "FA-123", [], maker);
    expect(answer.status).not.toBe("action");
    expect(fake.repository.action).not.toHaveBeenCalled();
  });
});

describe("changing an asset (FA2)", () => {
  it("changes details of an asset in service, keeping the rest", async () => {
    const fake = fakes();
    const { answer, done } = await run(fake, "asset.update", "FA-127", [], actor(), {
      barcode: "TAG-77",
      warranty_end: "30 Nov 2028",
    });
    expect(action(answer).state).toBe("awaiting_confirmation");
    const input = fake.repository.update.mock.calls[0]![2];
    expect(input).toMatchObject({
      company_id: company,
      expected_version: 1,
      details: { name: "Delivery van 127", barcode: "TAG-77", warranty_end: "2028-11-30", condition: "new" },
      reason: "Changed through the Nexora assistant: barcode, warranty end.",
    });
    expect(input.depreciation).toBeUndefined();
    expect(done).toMatchObject({ state: "completed" });
  });

  it("changes a draft's useful life and residual value; not once it is in service", async () => {
    const fake = fakes();
    const { done } = await run(fake, "asset.update", "FA-121", [], actor(), {
      useful_life_months: "4 years",
      residual_value: "15,000",
    });
    expect(fake.repository.update.mock.calls[0]![2].depreciation).toEqual({
      residual_value: "15000",
      useful_life_months: 48,
      method: "straight_line",
      annual_rate_percent: 0,
      in_service_date: "2026-12-01",
      depreciation_start: "2026-12-01",
    });
    expect(done).toMatchObject({ state: "completed" });
    const active = await run(fake, "asset.update", "FA-127", [], actor(), { useful_life_months: "48" });
    expect(JSON.stringify(active.answer)).toContain(
      "so its useful life, residual value and in-service date can't be changed",
    );
    const waiting = await run(fake, "asset.update", "FA-123");
    expect(JSON.stringify(waiting.answer)).toContain("FA-123 is waiting for approval, so its details can't be changed");
    expect(fake.repository.update).toHaveBeenCalledTimes(1);
  });
});
