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
import { matchActionRequest, matchStepRequest } from "../../server/api/src/modules/assistant/actions/requests.js";
import { MemoryActions } from "./assistant-action-memory.js";

/**
 * Phase A (A4): the chart of accounts (nominal accounts, categories and sections), tax changes,
 * currencies and exchange rates. Only a Super Admin changes the chart; a nominal is active at once;
 * a new category or section is submitted and approved by someone else; a tax change is a revision
 * from a date; a wrong rate is corrected (the old one superseded).
 */
const company = "company-a";
const conversationId = "6f8a0b2c-3d4e-4f60-9a1b-2c3d4e5f6a7b";
const permissions = [
  "platform.approval.override",
  "finance.nominal.read",
  "finance.nominal.create",
  "finance.nominal.update",
  "finance.nominal.status",
  "finance.nominal.submit",
  "finance.nominal.approve",
  "finance.tax.read",
  "finance.tax.manage",
  "finance.tax_mapping.admin",
  "finance.company_currency.manage",
  "finance.company_currency_rate.read",
  "finance.company_currency_rate.manage",
];
const actor = (userId = "user-a", roles = ["super_administrator"]) =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId, displayName: userId, permissions, roles },
  }) as unknown as BankingActorContext;

const section = (id: string, code: string, name: string, category: string, type: string, extra = {}) => ({
  id,
  code,
  name,
  category_id: category,
  type,
  section_role: "general",
  creation_enabled: true,
  ...extra,
});
type Nominal = Record<string, unknown> & { id: string; code: string; name: string; version: number | null };
const nominal = (id: string, code: string, name: string, extra: Partial<Nominal> = {}): Nominal => ({
  id,
  company_id: company,
  code,
  name,
  description: null,
  type: "expense",
  account_status: "active",
  is_header: false,
  category: { id: "cat-6", code: "06", name: "Operating Expenses" },
  section: { id: "sec-61", code: "6100", name: "Office Expenses" },
  currency: "PKR",
  bank_account_id: null,
  identity_mode: null,
  state: "active",
  version: 1,
  banking_available: false,
  posting_classification: "ordinary",
  created_at: "2026-01-01T00:00:00.000Z",
  self_decision_requires_override: false,
  super_admin_override_allowed: false,
  capabilities: { update: true, submit: false, decide: false, deactivate: true },
  events: [],
  ...extra,
});
type Header = {
  id: string;
  company_id: string;
  code: string;
  name: string;
  type: string;
  parent_id: string | null;
  status: "active" | "inactive";
  state?: string;
  self_decision_requires_override?: boolean;
  version: number;
  section_count: number;
  nominal_count: number;
};
const header = (
  id: string,
  code: string,
  name: string,
  parent: string | null,
  extra: Partial<Header> = {},
): Header => ({
  id,
  company_id: company,
  code,
  name,
  type: "expense",
  parent_id: parent,
  status: "active",
  state: "active",
  self_decision_requires_override: false,
  version: 1,
  section_count: parent ? 0 : 2,
  nominal_count: 3,
  ...extra,
});

function fakes() {
  const nominals: Nominal[] = [
    nominal("n-1", "610101", "Courier Charges"),
    nominal("n-2", "610102", "Stationery"),
    nominal("n-3", "410101", "Sales of goods", {
      type: "revenue",
      section: { id: "sec-41", code: "4100", name: "Sales" },
    }),
    nominal("n-4", "120101", "Meezan current", { bank_account_id: "bank-1" }),
    nominal("n-5", "610103", "Old postage", { state: "inactive", account_status: "inactive" }),
  ];
  const headers: Header[] = [
    header("cat-6", "06", "Operating Expenses", null),
    header("cat-4", "04", "Revenue", null, { type: "revenue" }),
    header("sec-61", "6100", "Office Expenses", "cat-6"),
    header("sec-62", "6200", "Travel", "cat-6"),
    header("sec-41", "4100", "Sales", "cat-4", { type: "revenue" }),
    header("sec-63", "6300", "Marketing", "cat-6", {
      status: "inactive",
      state: "pending_approval",
      self_decision_requires_override: true,
    }),
  ];
  const taxes = [
    {
      id: "tax-1",
      company_id: company,
      code: "TAX-001",
      version: 1,
      revision: 1,
      name: "GST 18% on goods",
      tax_type: "GST",
      rate: "18.00",
      additional_rate: "0.00",
      region_code: null,
      print_label: "GST",
      description: "",
      module: "sales",
      treatment: "output",
      trigger: "recognition",
      account_id: "acc-2101",
      payroll_component_id: null,
      payroll_basis_component_id: null,
      account_code: "210101",
      account_name: "Output tax payable",
      effective_date: "2026-01-01",
      status: "active",
    },
    {
      id: "tax-9",
      company_id: company,
      code: "TAX-009",
      version: 1,
      revision: 1,
      name: "Income tax on salaries",
      tax_type: "Payroll Tax",
      rate: "5.00",
      additional_rate: "0.00",
      region_code: null,
      print_label: "",
      description: "",
      module: "payroll",
      treatment: "payroll_deduction",
      trigger: "calculation",
      account_id: "acc-2102",
      payroll_component_id: "pc-1",
      payroll_basis_component_id: "pc-2",
      account_code: "210102",
      account_name: "Income tax payable",
      effective_date: "2026-01-01",
      status: "active",
    },
  ];
  const currencies = [
    {
      id: "cc-pkr",
      company_id: company,
      currency_code: "PKR",
      currency_name: "Pakistani Rupee",
      is_base: true,
      status: "active",
      latest_rate: null,
      latest_rate_effective_date: null,
      version: 1,
    },
    {
      id: "cc-usd",
      company_id: company,
      currency_code: "USD",
      currency_name: "US Dollar",
      is_base: false,
      status: "active",
      latest_rate: "280.500000",
      latest_rate_effective_date: "2026-11-01",
      version: 1,
    },
  ];
  const rates = [
    {
      id: "r-1",
      source_currency: "USD",
      rate: "278.000000",
      effective_date: "2026-10-01",
      status: "active",
      version: 1,
    },
    {
      id: "r-2",
      source_currency: "USD",
      rate: "280.500000",
      effective_date: "2026-11-01",
      status: "active",
      version: 2,
    },
  ];
  const sources = {
    nominals: {
      options: vi.fn(async () => ({
        companies: [],
        selected_company_id: company,
        categories: [
          { id: "cat-6", code: "06", name: "Operating Expenses" },
          { id: "cat-4", code: "04", name: "Revenue" },
        ],
        sections: [
          section("sec-61", "6100", "Office Expenses", "cat-6", "expense"),
          section("sec-62", "6200", "Travel", "cat-6", "expense"),
          section("sec-41", "4100", "Sales", "cat-4", "revenue"),
          section("sec-12", "1200", "Cash and bank", "cat-1", "asset", { section_role: "cash_and_bank" }),
        ],
        currencies: [
          { code: "PKR", name: "Pakistani Rupee", decimal_places: 2, is_base: true },
          { code: "USD", name: "US Dollar", decimal_places: 2, is_base: false },
        ],
        setup: { cash_and_bank_configured: true, code_policy_configured: true },
      })),
      list: vi.fn(async (_context: unknown, query: { search?: string; section_id?: string }) => {
        const wanted = query.search?.toLowerCase() ?? "";
        return {
          items: nominals.filter(
            (entry) =>
              (!wanted || entry.code.includes(wanted) || entry.name.toLowerCase().includes(wanted)) &&
              (!query.section_id || (entry.section as { id: string }).id === query.section_id),
          ),
          next_cursor: null,
        };
      }),
      get: vi.fn(async (_context: unknown, id: string) => nominals.find((entry) => entry.id === id)!),
      create: vi.fn(async (_context: unknown, input: Record<string, string>) => {
        const saved = nominal(`n-${nominals.length + 1}`, "620101", input.name!, {
          section: { id: input.section_id!, code: "6200", name: "Travel" },
          currency: input.currency!,
          description: input.description ?? null,
        });
        nominals.push(saved);
        return {
          id: saved.id,
          bank_account_id: null,
          code: saved.code,
          state: "active",
          version: 2,
          audit_event_id: "a",
          replayed: false,
        };
      }),
      update: vi.fn(async (_context: unknown, id: string, input: Record<string, string>) => {
        const entry = nominals.find((item) => item.id === id)!;
        if (input.section_id)
          entry.section = { id: input.section_id, code: input.section_id === "sec-62" ? "6200" : "?", name: "Travel" };
        if (input.name) entry.name = input.name;
        entry.version = (entry.version ?? 1) + 1;
        return {
          id,
          bank_account_id: null,
          code: entry.code,
          state: "active",
          version: entry.version,
          audit_event_id: "a",
          replayed: false,
        };
      }),
      changeStatus: vi.fn(async (_context: unknown, id: string, input: { action: string }) => {
        const entry = nominals.find((item) => item.id === id)!;
        entry.state = input.action === "activate" ? "active" : "inactive";
        entry.account_status = entry.state;
        return {
          id,
          bank_account_id: null,
          code: entry.code,
          state: entry.state,
          version: 2,
          audit_event_id: "a",
          replayed: false,
        };
      }),
    },
    hierarchy: {
      list: vi.fn(async () => ({ items: headers.map((entry) => ({ ...entry })), next_cursor: null })),
      change: vi.fn(
        async (_context: unknown, _company: string, id: string | undefined, input: Record<string, string>) => {
          if (!id) {
            const saved = header(`sec-${headers.length + 60}`, "6400", input.name!, input.parent_id ?? null, {
              type: input.type!,
              status: "inactive",
              state: "draft",
              self_decision_requires_override: true,
            });
            headers.push(saved);
            return saved;
          }
          const entry = headers.find((item) => item.id === id)!;
          if (input.name) entry.name = input.name;
          if (input.action === "submit") entry.state = "pending_approval";
          if (input.action === "approve") Object.assign(entry, { state: "active", status: "active" });
          if (input.action === "deactivate") Object.assign(entry, { state: "inactive", status: "inactive" });
          entry.version += 1;
          return entry;
        },
      ),
      assistantApprovers: vi.fn(async () => [
        { id: "user-a", name: "User A" },
        { id: "checker", name: "Chris Checker" },
      ]),
    },
    tax: {
      options: vi.fn(async () => ({ can_manage: true })),
      list: vi.fn(async (_context: unknown, query: { search?: string }) => ({
        items: taxes.filter((entry) => !query.search || entry.name.toLowerCase().includes(query.search.toLowerCase())),
        total: taxes.length,
      })),
      get: vi.fn(async (_context: unknown, _company: string, id: string) => {
        const entry = taxes.find((item) => item.id === id)!;
        return { ...entry, history: [entry] };
      }),
      save: vi.fn(async (_context: unknown, input: Record<string, string>, _key: string, id: string) => {
        const entry = taxes.find((item) => item.id === id)!;
        Object.assign(entry, { name: input.name, rate: Number(input.rate).toFixed(2), version: entry.version + 1 });
        return { ...entry, history: [entry] };
      }),
      status: vi.fn(async (_context: unknown, id: string, input: { status: string }) => {
        const entry = taxes.find((item) => item.id === id)!;
        entry.status = input.status;
        return { ...entry, history: [entry] };
      }),
    },
    currencies: {
      listCompanyCurrencies: vi.fn(async () => ({ items: currencies, next_cursor: null })),
      listCompanyCurrencyRates: vi.fn(async (_context: unknown, query: { source_currency?: string }) => ({
        items: rates
          .filter((rate) => !query.source_currency || rate.source_currency === query.source_currency)
          .map((rate) => ({ ...rate, company_id: company, target_currency: "PKR" })),
        next_cursor: null,
      })),
      createCompanyCurrencyRate: vi.fn(async (_context: unknown, input: Record<string, string>) => {
        const saved = {
          id: `r-${rates.length + 1}`,
          source_currency: input.source_currency!,
          rate: `${input.rate}`,
          effective_date: input.effective_date!,
          status: "active",
          version: 1,
        };
        rates.push(saved);
        return saved;
      }),
      correctCompanyCurrencyRate: vi.fn(async (_context: unknown, id: string, input: { rate: string }) => {
        const old = rates.find((rate) => rate.id === id)!;
        old.status = "superseded";
        const saved = { ...old, id: `r-${rates.length + 1}`, rate: input.rate, status: "active", version: 1 };
        rates.push(saved);
        return saved;
      }),
      changeCompanyCurrencyRateStatus: vi.fn(),
      changeCompanyCurrencyStatus: vi.fn(),
    },
  };
  return { nominals, headers, taxes, rates, sources };
}
type Fake = ReturnType<typeof fakes>;

function runtimeFor(fake: Fake, context = actor()) {
  const store = new MemoryActions();
  const runtime: ActionRuntime = {
    action: {
      sources: fake.sources as unknown as ActionSources,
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
  fields?: Record<string, string>,
  context = actor(),
) {
  const { runtime, reply } = runtimeFor(fake, context);
  const definition = actionDefinition(id)!;
  let answer = await startAction(runtime, definition, { identifier, ...(fields ? { fields } : {}) });
  for (const text of replies) answer = await reply(text);
  if (answer.status !== "action" || answer.action.state !== "awaiting_confirmation") return { answer };
  return { answer, done: await confirmAction(runtime, definition, answer.action.id, answer.action.version) };
}

describe("what people ask for (A4)", () => {
  const step = (text: string) => {
    const matched = matchStepRequest(text);
    return matched && "definition" in matched ? [matched.definition.id, matched.request] : matched;
  };
  it("reads chart of accounts requests", () => {
    expect(matchActionRequest("Add a nominal account")?.definition.id).toBe("nominal.create");
    expect(matchActionRequest("create a new GL account called Courier and Postage")).toMatchObject({
      definition: { id: "nominal.create" },
      request: { fields: { name: "Courier and Postage" } },
    });
    expect(matchActionRequest("Add an account section")?.definition.id).toBe("account-section.create");
    expect(matchActionRequest("create an account category")?.definition.id).toBe("account-category.create");
    // A product category is still a product category.
    expect(matchActionRequest("Add a category")?.definition.id).toBe("product-category.create");
    expect(step("deactivate nominal 610101 because it is no longer used")).toEqual([
      "nominal.deactivate",
      { identifier: "610101", fields: { reason: "it is no longer used" } },
    ]);
    // Removing an account deactivates it; a bare "account" needs a code, so bank accounts are never caught.
    expect(step("remove account 610101")?.[0]).toBe("nominal.deactivate");
    expect(step("deactivate bank account Meezan current")?.[0]).not.toBe("nominal.deactivate");
    expect(step("move nominal 610101 to section Travel")).toEqual([
      "nominal.update",
      { identifier: "610101", fields: { section: "Travel" } },
    ]);
    expect(step("reclassify account 610101 into Travel")?.[0]).toBe("nominal.update");
    expect(step("rename nominal Courier Charges to Courier and Postage")).toEqual([
      "nominal.update",
      { identifier: "Courier Charges", fields: { name: "Courier and Postage" } },
    ]);
    expect(step("submit account section Marketing")).toEqual(["account-section.submit", { identifier: "Marketing" }]);
    expect(step("approve account category Projects")?.[0]).toBe("account-category.approve");
    expect(step("reject account section Marketing because it duplicates Advertising")).toEqual([
      "account-section.reject",
      { identifier: "Marketing", fields: { reason: "it duplicates Advertising" } },
    ]);
    expect(step("rename account section Travel to Travel and Lodging")).toEqual([
      "account-section.update",
      { identifier: "Travel", fields: { name: "Travel and Lodging" } },
    ]);
  });

  it("reads tax, rate and currency requests", () => {
    expect(step("deactivate tax TAX-012")).toEqual(["tax-definition.deactivate", { identifier: "TAX-012" }]);
    expect(step("change the rate of tax TAX-001 to 17%")).toEqual([
      "tax-definition.update",
      { identifier: "TAX-001", fields: { rate: "17%" } },
    ]);
    expect(step("set the rate of GST 18% on goods to 17")).toEqual([
      "tax-definition.update",
      { identifier: "GST 18% on goods", fields: { rate: "17" } },
    ]);
    expect(step("edit tax TAX-001")).toEqual(["tax-definition.update", { identifier: "TAX-001" }]);
    expect(matchActionRequest("Add a USD rate of 285.50 from 1 Dec 2026")).toMatchObject({
      definition: { id: "currency-rate.create" },
      request: { fields: { currency: "USD", rate: "285.50", effective_date: "1 Dec 2026" } },
    });
    expect(matchActionRequest("set today's USD exchange rate to 284")).toMatchObject({
      definition: { id: "currency-rate.create" },
      request: { fields: { currency: "USD", rate: "284", effective_date: "today" } },
    });
    expect(matchActionRequest("add an exchange rate")?.definition.id).toBe("currency-rate.create");
    expect(step("correct the USD rate to 282.75 because it was a typo")).toEqual([
      "currency-rate.correct",
      { identifier: "USD", fields: { rate: "282.75", reason: "it was a typo" } },
    ]);
    expect(step("correct the USD rate of 1 Nov 2026 to 279")).toEqual([
      "currency-rate.correct",
      { identifier: "USD 1 Nov 2026", fields: { rate: "279" } },
    ]);
    expect(step("deactivate the USD rate of 1 Nov 2026")?.[0]).toBe("currency-rate.deactivate");
    expect(step("deactivate currency USD")?.[0]).toBe("company-currency.deactivate");
    // A tax rate is still a tax.
    expect(step("remove tax rate TAX-003")?.[0]).toBe("tax-definition.deactivate");
  });
});

describe("nominal accounts (A4)", () => {
  it("adds one under a section, refusing a name already used there", async () => {
    const fake = fakes();
    fake.nominals.push(
      nominal("n-9", "620102", "Taxi fares", { section: { id: "sec-62", code: "6200", name: "Travel" } }),
    );
    const { runtime, reply } = runtimeFor(fake);
    const definition = actionDefinition("nominal.create")!;
    expect(action(await startAction(runtime, definition, {})).prompt).toBe("Which category of the chart is it under?");
    const sections = action(await reply("Operating Expenses"));
    expect(sections.prompt).toBe("Which section does it go in?");
    // Only the category's ordinary sections are offered (never Cash and bank, nor another category's).
    expect(JSON.stringify(sections)).toContain("6200 · Travel");
    expect(JSON.stringify(sections)).not.toMatch(/Cash and bank|4100 · Sales/);
    expect(action(await reply("6200")).prompt).toBe("What is the account called?");
    expect(JSON.stringify(await reply("taxi fares"))).toContain("620102 · Taxi fares already has that name");
    await reply("Hotel stays");
    await reply("PKR");
    const summary = action(await reply("skip"));
    const done = await confirmAction(runtime, definition, summary.id, summary.version);
    expect(fake.sources.nominals.create.mock.calls[0]![1]).toEqual({
      nominal_kind: "general",
      company_id: company,
      category_id: "cat-6",
      section_id: "sec-62",
      name: "Hotel stays",
      currency: "PKR",
    });
    expect(done.message).toMatch(/^Created nominal account 620101 · Hotel stays/);
  });

  it("is a Super Admin's job only", async () => {
    const fake = fakes();
    const { runtime } = runtimeFor(fake, actor("user-b", []));
    const answer = await startAction(runtime, actionDefinition("nominal.create")!, {});
    expect(JSON.stringify(answer)).toContain("Only a global Super Admin can change the chart of accounts");
    const step = await run(fake, "nominal.deactivate", "610101", [], { reason: "not used" }, actor("user-b", []));
    expect(JSON.stringify(step.answer)).toContain("Only a global Super Admin");
    expect(fake.sources.nominals.changeStatus).not.toHaveBeenCalled();
  });

  it("reclassifies to a section of the same type only", async () => {
    const fake = fakes();
    const wrong = await run(fake, "nominal.update", "610101", [], { section: "Sales" });
    expect(JSON.stringify(wrong.answer)).toContain(
      "610101 · Courier Charges is an expense account, and that section is for revenue accounts",
    );
    expect(fake.sources.nominals.update).not.toHaveBeenCalled();
    const { done } = await run(fake, "nominal.update", "610101", [], { section: "Travel" });
    expect(fake.sources.nominals.update.mock.calls[0]!.slice(1, 3)).toEqual([
      "n-1",
      { expected_version: 1, section_id: "sec-62" },
    ]);
    expect(done?.message).toContain("610101 · Courier Charges");
  });

  it("deactivates with a reason, and leaves bank accounts to Banking", async () => {
    const fake = fakes();
    const { done } = await run(fake, "nominal.deactivate", "Courier Charges", ["no longer used"]);
    expect(fake.sources.nominals.changeStatus.mock.calls[0]!.slice(1, 3)).toEqual([
      "n-1",
      { expected_version: 1, action: "deactivate", reason: "no longer used" },
    ]);
    expect(done?.message).toMatch(/^Deactivated nominal account 610101 · Courier Charges/);
    const bank = await run(fake, "nominal.deactivate", "120101", [], { reason: "closed" });
    expect(JSON.stringify(bank.answer)).toContain("is a bank or cash account's nominal: change it as a bank account");
    const inactive = await run(fake, "nominal.deactivate", "610103", [], { reason: "closed" });
    expect(JSON.stringify(inactive.answer)).toMatch(/inactive/i);
  });
});

describe("categories and sections (A4)", () => {
  it("adds a section as a draft under an active category and offers to submit it", async () => {
    const fake = fakes();
    const { runtime, reply } = runtimeFor(fake);
    const definition = actionDefinition("account-section.create")!;
    expect(action(await startAction(runtime, definition, {})).prompt).toBe("Which category is the section under?");
    await reply("Operating Expenses");
    expect(JSON.stringify(await reply("travel"))).toContain("6200 · Travel already has that name");
    const summary = action(await reply("Training"));
    const done = await confirmAction(runtime, definition, summary.id, summary.version);
    expect(fake.sources.hierarchy.change.mock.calls[0]!.slice(2, 4)).toEqual([
      undefined,
      { company_id: company, name: "Training", type: "expense", parent_id: "cat-6" },
    ]);
    expect(done.message).toMatch(/^Created account section 6400 · Training/);
    expect(done.offers?.map((offer) => offer.value)).toEqual(["submit account section 6400 · Training"]);
  });

  it("never lets the maker approve their own section, naming who can", async () => {
    const fake = fakes();
    const own = await run(fake, "account-section.approve", "Marketing");
    expect(JSON.stringify(own.answer)).toContain(
      "You created or submitted 6300 · Marketing, so you can't approve it yourself: Finance needs an independent approver (Chris Checker)",
    );
    expect(fake.sources.hierarchy.change).not.toHaveBeenCalled();
    fake.headers.find((entry) => entry.id === "sec-63")!.self_decision_requires_override = false;
    const { done } = await run(fake, "account-section.approve", "Marketing", [], undefined, actor("checker"));
    expect(fake.sources.hierarchy.change.mock.calls[0]![3]).toEqual({ expected_version: 1, action: "approve" });
    expect(done?.message).toMatch(/^Approved account section 6300 · Marketing/);
  });
});

describe("taxes (A4)", () => {
  it("changes a rate as a new revision from today, keeping everything else", async () => {
    const fake = fakes();
    const { answer, done } = await run(fake, "tax-definition.update", "TAX-001", [], { rate: "17%" });
    expect(action(answer).summary).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: "Rate", value: "17%" })]),
    );
    expect(fake.sources.tax.save.mock.calls[0]![1]).toMatchObject({
      expected_version: 1,
      name: "GST 18% on goods",
      rate: "17",
      module: "sales",
      treatment: "output",
      trigger: "recognition",
      account_id: "acc-2101",
      effective_date: "2026-12-09",
      status: "active",
      reason: "Changed through the Nexora assistant.",
    });
    expect(done?.message).toContain("GST 18% on goods (17%");
  });

  it("refuses a date before the current revision and leaves payroll taxes to HR", async () => {
    const fake = fakes();
    const early = await run(fake, "tax-definition.update", "TAX-001", [], { effective_date: "1 Dec 2025" });
    expect(JSON.stringify(early.answer)).toContain("The change can't apply before 1 Jan 2026");
    const payroll = await run(fake, "tax-definition.deactivate", "TAX-009", [], { reason: "replaced" });
    expect(JSON.stringify(payroll.answer)).toContain("is a payroll tax");
    const { done } = await run(fake, "tax-definition.deactivate", "GST 18% on goods", ["replaced by TAX-013"]);
    expect(fake.sources.tax.status.mock.calls[0]!.slice(1, 3)).toEqual([
      "tax-1",
      { company_id: company, expected_version: 1, status: "inactive", reason: "replaced by TAX-013" },
    ]);
    expect(done?.message).toMatch(/^Deactivated tax TAX-001/);
  });
});

describe("exchange rates and currencies (A4)", () => {
  it("adds a rate from the request's own values", async () => {
    const fake = fakes();
    const { runtime } = runtimeFor(fake);
    const definition = actionDefinition("currency-rate.create")!;
    const summary = action(
      await startAction(runtime, definition, {
        fields: { currency: "USD", rate: "285.50", effective_date: "1 Dec 2026" },
      }),
    );
    expect(summary.state).toBe("awaiting_confirmation");
    const done = await confirmAction(runtime, definition, summary.id, summary.version);
    expect(fake.sources.currencies.createCompanyCurrencyRate.mock.calls[0]![1]).toEqual({
      company_id: company,
      source_currency: "USD",
      rate: "285.50",
      effective_date: "2026-12-01",
    });
    expect(done.message).toMatch(/^Created exchange rate 1 USD = 285\.50 PKR from 1 Dec 2026/);
  });

  it("corrects the latest active rate, superseding it", async () => {
    const fake = fakes();
    const { answer, done } = await run(fake, "currency-rate.correct", "USD", [], { rate: "282.75", reason: "a typo" });
    expect(action(answer).summary).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: "Rate", value: "1 USD = 280.50 PKR" })]),
    );
    expect(fake.sources.currencies.correctCompanyCurrencyRate.mock.calls[0]!.slice(1, 3)).toEqual([
      "r-2",
      { expected_version: 2, rate: "282.75", reason: "a typo" },
    ]);
    expect(done?.message).toContain("1 USD = 282.75 PKR from 1 Nov 2026");
    const same = await run(fake, "currency-rate.correct", "USD 1 Oct 2026", [], { rate: "278", reason: "check" });
    expect(JSON.stringify(same.answer)).toContain("That is the rate already");
  });

  it("keeps the base currency active", async () => {
    const fake = fakes();
    const base = await run(fake, "company-currency.deactivate", "PKR", [], { reason: "not used" });
    expect(JSON.stringify(base.answer)).toContain("PKR is the company's base currency");
    expect(fake.sources.currencies.changeCompanyCurrencyStatus).not.toHaveBeenCalled();
  });
});
