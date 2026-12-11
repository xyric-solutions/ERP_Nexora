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

/** Phase FA (FA5): asset categories added, changed, deactivated and reactivated. */
const company = "company-a";
const conversationId = "6b8c0d2e-5a7b-4c9d-8e1f-3a4b5c6d7e8f";
const all = ["assets.asset.read", "assets.asset.categories"];
const actor = (permissions = all) =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId: "user-a", displayName: "user-a", permissions },
  }) as unknown as BankingActorContext;

const category = (n: number, name: string, active = true) => ({
  id: `cat-${n}`,
  code: `FAC-00${n}`,
  version: 1,
  company_id: company,
  name,
  active,
  asset_account_id: `acc-a${n}`,
  accumulated_account_id: `acc-d${n}`,
  expense_account_id: "acc-exp",
  gain_account_id: "acc-gain",
  loss_account_id: "acc-loss",
  impairment_account_id: "acc-imp",
  useful_life_months: 48,
  method: "straight_line",
  annual_rate_percent: 0,
  residual_percent: 0,
  convention: "full_month",
  calculation_basis: "legacy_monthly",
  field_template: "general",
  field_definitions: [],
  inherit_company_policy: false,
  capitalization_threshold: "0",
  numbering_prefix: "FA",
});

function fakes(policy: unknown = null) {
  const categories = [
    category(1, "Office Equipment"),
    category(2, "Furniture and Fixtures", false),
    category(3, "Delivery Vehicles"),
  ];
  const accounts = [
    { id: "acc-a9", code: "210701", name: "Computers", type: "asset", fixed_asset: false },
    { id: "acc-d9", code: "210702", name: "Accumulated Depreciation Computers", type: "asset", fixed_asset: false },
    { id: "acc-exp", code: "610101", name: "Depreciation Expense", type: "expense", fixed_asset: false },
    { id: "acc-gain", code: "410901", name: "Gain on Disposal", type: "revenue", fixed_asset: false },
    { id: "acc-loss", code: "610901", name: "Loss on Disposal", type: "expense", fixed_asset: false },
    { id: "acc-imp", code: "610902", name: "Impairment Loss", type: "expense", fixed_asset: false },
  ];
  const repository = {
    options: vi.fn(async () => ({ base_currency: "PKR", company_policy: policy, categories, accounts })),
    saveCategory: vi.fn(async (_context: unknown, id: string | null, input: Record<string, unknown>) => {
      const existing = categories.find((entry) => entry.id === id);
      if (existing) {
        Object.assign(existing, input, { version: existing.version + 1 });
        return existing;
      }
      const created = { ...category(9, String(input.name)), ...input, id: "cat-9", code: "FAC-009", version: 1 };
      categories.push(created as ReturnType<typeof category>);
      return created;
    }),
  };
  return { categories, repository };
}
type Fake = ReturnType<typeof fakes>;

async function run(fake: Fake, id: string, request: ActionRequest, replies: string[] = [], context = actor()) {
  const store = new MemoryActions();
  const runtime: ActionRuntime = {
    action: {
      sources: { assets: { repository: fake.repository, detail: vi.fn(), lifecycle: {} } } as unknown as ActionSources,
      context,
      company,
      today: async () => "2026-12-09",
    },
    owner: { tenantId: "tenant-a", companyId: company, userId: "user-a" },
    conversationId,
    store,
  };
  const definition = actionDefinition(id)!;
  let answer: AssistantAnswer = await startAction(runtime, definition, request);
  const prompts: string[] = [];
  for (const text of replies) {
    if (answer.status === "action") prompts.push(answer.action.prompt ?? "");
    const pending = (await store.open(runtime.owner, conversationId))!;
    answer = await continueAction(runtime, actionDefinition(pending.action)!, pending, text);
  }
  if (answer.status !== "action" || answer.action.state !== "awaiting_confirmation") return { answer, prompts };
  return { answer, prompts, done: await confirmAction(runtime, definition, answer.action.id, answer.action.version) };
}

describe("what people ask about asset categories (FA5)", () => {
  const step = (text: string) => {
    const matched = matchStepRequest(text);
    return matched && "definition" in matched ? [matched.definition.id, matched.request] : matched;
  };
  it("reads adding, changing and deactivating one, never as a product category", () => {
    expect(step("add an asset category called Computers")).toEqual([
      "asset-category.create",
      { fields: { name: "Computers" } },
    ]);
    expect(step("create a new fixed asset class")).toEqual(["asset-category.create", {}]);
    expect(step("edit FAC-003")).toEqual(["asset-category.update", { identifier: "FAC-003" }]);
    expect(step("change the useful life of FAC-003 to 60 months")).toEqual([
      "asset-category.update",
      { identifier: "FAC-003", fields: { useful_life_months: "60 months" } },
    ]);
    expect(step("change the residual value of asset category Delivery Vehicles to 10%")).toEqual([
      "asset-category.update",
      { identifier: "Delivery Vehicles", fields: { residual_percent: "10%" } },
    ]);
    expect(step("deactivate FAC-001")).toEqual(["asset-category.deactivate", { identifier: "FAC-001" }]);
    expect(step("reactivate the Furniture and Fixtures asset category")).toEqual([
      "asset-category.reactivate",
      { identifier: "Furniture and Fixtures" },
    ]);
  });
});

describe("asset categories (FA5)", () => {
  it("adds a category with its policy and six accounts", async () => {
    const fake = fakes();
    const { prompts, done } = await run(fake, "asset-category.create", { fields: { name: "Computers" } }, [
      "3 years",
      "Straight line",
      "skip",
      "210701",
      "210702",
      "610101",
      "410901",
      "610901",
      "610902",
    ]);
    expect(prompts[0]).toBe("What is the useful life, in months or years?");
    expect(fake.repository.saveCategory.mock.calls[0]![2]).toMatchObject({
      company_id: company,
      expected_version: 0,
      name: "Computers",
      active: true,
      useful_life_months: 36,
      method: "straight_line",
      annual_rate_percent: 0,
      residual_percent: 0,
      asset_account_id: "acc-a9",
      accumulated_account_id: "acc-d9",
      impairment_account_id: "acc-imp",
      numbering_prefix: "FA",
    });
    expect(done?.message).toMatch(/^Created asset category FAC-009 Computers \(active, Straight line over 36 months/);
  });

  it("asks a rate for reducing balance and refuses one account for two roles", async () => {
    const fake = fakes();
    const { answer, prompts } = await run(fake, "asset-category.create", { fields: { name: "Computers" } }, [
      "36",
      "Reducing balance",
      "25%",
      "10",
      "210701",
      "210701",
      "610101",
      "410901",
      "610901",
      "610902",
    ]);
    expect(prompts[2]).toBe("What is the annual depreciation rate, in percent?");
    expect(JSON.stringify(answer)).toContain("Each of the six accounting roles needs its own account");
    expect(fake.repository.saveCategory).not.toHaveBeenCalled();
  });

  it("leaves categories to the screen when the company policy makes them inherit it", async () => {
    const fake = fakes({ allow_category_overrides: false });
    const { answer } = await run(fake, "asset-category.create", {});
    expect(JSON.stringify(answer)).toContain("The company's asset policy makes every category inherit");
  });

  it("changes a category's life, keeping the rest, and deactivates one", async () => {
    const fake = fakes();
    const { done } = await run(fake, "asset-category.update", {
      identifier: "FAC-003",
      fields: { useful_life_months: "5 years" },
    });
    expect(fake.repository.saveCategory.mock.calls[0]!.slice(1, 3)).toEqual([
      "cat-3",
      expect.objectContaining({ expected_version: 1, name: "Delivery Vehicles", useful_life_months: 60, active: true }),
    ]);
    expect(done).toMatchObject({ state: "completed" });
    const off = await run(fake, "asset-category.deactivate", { identifier: "FAC-001" });
    expect(fake.repository.saveCategory.mock.calls[1]![2]).toMatchObject({ active: false, name: "Office Equipment" });
    expect(off.done?.message).toMatch(/^Deactivated asset category FAC-001/);
    const again = await run(fake, "asset-category.deactivate", { identifier: "Furniture and Fixtures" });
    expect(JSON.stringify(again.answer)).toContain("FAC-002 is inactive");
  });
});
