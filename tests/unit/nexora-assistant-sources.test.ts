import { describe, expect, it, vi } from "vitest";
import type { AssistantAnswer } from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import { actionDefinition, type ActionSources } from "../../server/api/src/modules/assistant/actions/definitions.js";
import {
  continueAction,
  startAction,
  type ActionRuntime,
} from "../../server/api/src/modules/assistant/actions/engine.js";
import { matchActionRequest } from "../../server/api/src/modules/assistant/actions/requests.js";
import { answerAssistantQuestion } from "../../server/api/src/modules/assistant/service.js";
import { MemoryActions } from "./assistant-action-memory.js";

/** Wave C: records that need an existing source (purchase orders, fixed assets) and employee drafts. */
const company = "company-a";
const owner = { tenantId: "tenant-a", companyId: company, userId: "user-a" };
const conversationId = "4c8e1f0a-5b2d-4e7a-9c3f-1a2b3c4d5e6f";
const permissions = [
  "procurement.document.create",
  "procurement.document.read",
  "procurement.vendor.read",
  "assets.asset.create",
  "assets.asset.read",
  "assets.asset.maintain",
  "hr.employee.create",
  "hr.employee.read",
];
const actor = (extra: Partial<BankingActorContext> = {}) =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId: "user-a", permissions },
    ...extra,
  }) as unknown as BankingActorContext;

function runtimeWith(sources: ActionSources, context = actor()) {
  const store = new MemoryActions();
  const runtime: ActionRuntime = {
    action: { sources, context, company, today: async () => "2026-12-03" },
    owner,
    conversationId,
    store,
  };
  const reply = async (...answers: string[]) => {
    let last: AssistantAnswer | undefined;
    for (const answer of answers) {
      const pending = (await store.open(owner, conversationId))!;
      last = await continueAction(runtime, actionDefinition(pending.action)!, pending, answer);
    }
    return action(last!);
  };
  return { runtime, reply, store };
}

const action = (answer: AssistantAnswer) => {
  if (answer.status !== "action") throw new Error(JSON.stringify(answer));
  return answer.action;
};

describe("wave C requests", () => {
  it("routes purchase orders, assets and employees, and never mistakes other records for employees", () => {
    const id = (question: string) => matchActionRequest(question)?.definition.id;
    expect(matchActionRequest("Create a purchase order from PRQ-005")).toMatchObject({
      definition: { id: "purchase-order.create" },
      request: { fields: { source: "PRQ-005" } },
    });
    expect(id("Raise a PO")).toBe("purchase-order.create");
    expect(id("Add this payment to fixed assets")).toBe("asset.create");
    expect(id("Capitalise BP-2026-00000321 as a fixed asset")).toBe("asset.create");
    expect(id("Record a capital improvement")).toBe("asset-improvement.create");
    expect(id("Add a new employee Ali Raza, phone 0300 1234567")).toBe("employee.create");
    expect(matchActionRequest("Hire Sana Khan")?.request).toEqual({});
    expect(id("Create a journal entry for employee salaries")).toBe(undefined);
    expect(id("Add a customer called Employee Welfare Trust")).toBe("customer.create");
    expect(id("Create a sales invoice from QTN-001")).toBe(undefined);
  });

  it("keeps employee details away from Gemini, with or without stored conversations", async () => {
    const understand = vi.fn();
    const extract = vi.fn();
    const question = "Add a new employee Ali Raza, phone 0300 1234567";
    // While impersonating there are no stored conversations: the request is refused here.
    expect(
      await answerAssistantQuestion({ ai: { understand, extract } } as never, actor(), {
        company_id: company,
        question,
      }),
    ).toMatchObject({
      status: "help",
      message: expect.stringMatching(/^An employee draft can be added from a saved conversation/),
    });
    const start = vi.fn(async () => ({ status: "help", message: "started", links: [] }) as AssistantAnswer);
    await answerAssistantQuestion({ ai: { understand, extract }, actions: { start } } as never, actor(), {
      company_id: company,
      question,
    });
    expect(start).toHaveBeenCalledWith(question, "employee.create", {});
    expect(understand).not.toHaveBeenCalled();
    expect(actionDefinition("employee.create")?.private).toBe(true);
  });

  it("refuses to start any action while impersonating", async () => {
    const { runtime, store } = runtimeWith(
      { people: {} } as unknown as ActionSources,
      actor({ realActorId: "admin-1" }),
    );
    expect(await startAction(runtime, actionDefinition("employee.create")!, {})).toMatchObject({
      status: "help",
      message: "I can't create or change records while you are impersonating another user.",
    });
    expect(store.rows.size).toBe(0);
  });
});

describe("purchase order from an approved source", () => {
  const line = (id: string) => ({
    id,
    source_line_id: null,
    item_code: "PRD-001",
    product_id: "prd-1",
    product_name: "LED panel",
    description: "LED panel",
    quantity: "10",
    uom: "Each",
    unit_price: "1500",
    tax_percent: "0",
  });
  function purchaseSources(documents: Record<string, unknown>[]) {
    const purchases = {
      list: vi.fn(async (_context: unknown, query: { kind: string }) => ({
        items: documents.filter((document) => document.kind === query.kind),
      })),
      suppliers: vi.fn(async () => ({
        items: [
          { id: "sup-1", code: "SUP-001", name: "Northgate Packaging", status: "active", risk_status: "clear" },
          { id: "sup-2", code: "SUP-002", name: "Blocked Traders", status: "active", risk_status: "blocked" },
          { id: "sup-3", code: "SUP-003", name: "Lahore Solar", status: "active", risk_status: "clear" },
        ],
      })),
      get: vi.fn(async (_context: unknown, _company: string, id: string) =>
        id === "purchase-po"
          ? {
              id,
              code: "PO-001",
              kind: "order",
              state: "draft",
              created_by: "user-1",
              events: [],
              request_approver_id: "approver-1",
              approver_id: "approver-1",
              source_id: "purchase-prq",
              source_code: "PRQ-005",
              supplier_name: "Northgate Packaging",
              currency: "PKR",
              total_amount: "15000.00",
            }
          : documents.find((document) => document.id === id),
      ),
      save: vi.fn(async () => ({ record: { id: "purchase-po" } })),
    };
    return { purchases, sources: { purchases } as unknown as ActionSources };
  }
  const request = {
    id: "purchase-prq",
    code: "PRQ-005",
    kind: "request",
    supplier_id: null,
    supplier_name: null,
    invited_supplier_ids: [],
    currency: "PKR",
    total_amount: "15000.00",
    request_approver_id: "approver-1",
    approver_id: "approver-1",
    lines: [line("line-a")],
  };

  it("explains the missing source and offers a purchase request instead", async () => {
    const { sources } = purchaseSources([]);
    const { runtime, store } = runtimeWith(sources);
    expect(await startAction(runtime, actionDefinition("purchase-order.create")!, {})).toMatchObject({
      status: "help",
      message: expect.stringMatching(
        /^A purchase order starts from an approved purchase request or RFQ.*"Raise a purchase request"/,
      ),
    });
    expect(store.rows.size).toBe(0);
  });

  it("copies the approved request's lines and approver, and asks for an active supplier", async () => {
    const { purchases, sources } = purchaseSources([request]);
    const { runtime, reply } = runtimeWith(sources);
    const started = action(
      await startAction(runtime, actionDefinition("purchase-order.create")!, { fields: { source: "PRQ-005" } }),
    );
    expect(started.prompt).toBe("Which supplier is the order for?");
    expect(started.choices?.map((choice) => choice.label)).toEqual([
      "SUP-001 · Northgate Packaging",
      "SUP-003 · Lahore Solar",
    ]);
    // F8: expected date, reference and notes follow the date; "Skip the rest" leaves all three empty.
    const optional = await reply("SUP-001", "today");
    expect(optional).toMatchObject({ prompt: expect.stringMatching(/^When do you expect delivery/), skip_rest: true });
    expect((await reply("Skip the rest")).state).toBe("awaiting_confirmation");
    const done = await reply("confirm");
    expect(done.message).toMatch(
      /^Created purchase order PO-001 to Northgate Packaging from PRQ-005 \(draft, PKR 15,000\)\./,
    );
    const [, , input] = purchases.save.mock.calls[0] as unknown as [unknown, null, Record<string, unknown>];
    expect(input).toMatchObject({
      kind: "order",
      source_id: "purchase-prq",
      supplier_id: "sup-1",
      approver_id: "approver-1",
      currency: "PKR",
      document_date: "2026-12-03",
      lines: [
        expect.objectContaining({ source_line_id: "line-a", product_id: "prd-1", quantity: "10", unit_price: "1500" }),
      ],
    });
    expect((input.lines as { id: string }[])[0]!.id).toMatch(/^line-/);
  });

  it("orders from an RFQ's only invited supplier without asking", async () => {
    const rfq = { ...request, id: "purchase-rfq", code: "RFQ-002", kind: "rfq", invited_supplier_ids: ["sup-3"] };
    const { purchases, sources } = purchaseSources([rfq]);
    const { runtime, reply } = runtimeWith(sources);
    expect(action(await startAction(runtime, actionDefinition("purchase-order.create")!, {})).prompt).toMatch(
      /approved purchase request or RFQ/,
    );
    await reply("RFQ-002", "today", "Skip the rest", "yes");
    expect(purchases.save.mock.calls[0]![2]).toMatchObject({ source_id: "purchase-rfq", supplier_id: "sup-3" });
  });
});

describe("fixed asset from a posted amount", () => {
  function assetSources() {
    const posted = {
      line_id: "line-1",
      entry_number: "JE-100",
      reference: "BP-2026-00000321",
      account_id: "acc-vehicles",
      account_name: "Vehicles",
      base_currency: "PKR",
      available: "350000.00000000",
      date: "2026-12-03",
      supplier_id: null,
      supplier_name: null,
    };
    const category = (id: string, account: string, extra: object = {}) => ({
      id,
      name: id === "cat-vehicles" ? "Delivery Vehicles" : "Custom",
      active: true,
      asset_account_id: account,
      useful_life_months: 48,
      method: "straight_line",
      annual_rate_percent: 25,
      residual_percent: 10,
      start_rule: "next_month",
      ...extra,
    });
    const repository = {
      sources: vi.fn(async () => ({ items: [posted] })),
      options: vi.fn(async () => ({
        decimal_places: 2,
        categories: [
          category("cat-vehicles", "acc-vehicles"),
          category("cat-other", "acc-furniture"),
          category("cat-custom", "acc-vehicles", { field_definitions: [{ key: "plate", required: true }] }),
        ],
        suppliers: [{ id: "sup-1", code: "SUP-001", name: "Lahore Motors" }],
        locations: [],
      })),
      create: vi.fn(async () => ({ items: [{ id: "asset-1" }] })),
    };
    const detail = vi.fn(async () => ({
      asset: {
        id: "asset-1",
        code: "FA-121",
        base_currency: "PKR",
        cost: "350000.00000000",
        status: "draft",
        details: { name: "Delivery van" },
      },
    }));
    return { repository, sources: { assets: { repository, detail } } as unknown as ActionSources };
  }

  it("offers only categories on the posted account, keeps the cost within it, and applies the category policy", async () => {
    const { repository, sources } = assetSources();
    const { runtime, reply } = runtimeWith(sources);
    await startAction(runtime, actionDefinition("asset.create")!, {});
    const categories = await reply("BP-2026-00000321");
    expect(categories.choices).toEqual([
      { label: "Delivery Vehicles (straight line, 48 months)", value: "cat-vehicles" },
    ]);
    const cost = await reply("cat-vehicles", "SUP-001", "Delivery van");
    expect(cost.choices).toEqual([{ label: "350,000", value: "350000.00000000" }]);
    // Location and the optional details (description, brand, model…) skipped together.
    const tooMuch = await reply("400000", "Used", "2 Dec 2026", "Skip the rest");
    expect(tooMuch.note).toMatch(/^The cost is more than the 350,000 still available on BP-2026-00000321\./);
    const early = await reply("change cost", "350,000");
    expect(early.note).toMatch(/^The date can't be before 3 Dec 2026, when BP-2026-00000321 was posted\./);
    const done = await reply("change in service from", "today", "confirm");
    expect(done).toMatchObject({ state: "completed", result: { source: "asset", label: "FA-121" } });
    expect(repository.create).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        category_id: "cat-vehicles",
        source_line_id: "line-1",
        supplier_id: "sup-1",
        units: [
          expect.objectContaining({
            cost: "350000",
            residual_value: "35000.00",
            useful_life_months: 48,
            method: "straight_line",
            in_service_date: "2026-12-03",
            // The category starts depreciation the next month.
            depreciation_start: "2027-01-01",
            details: expect.objectContaining({ name: "Delivery van", condition: "used" }),
          }),
        ],
      }),
      expect.stringMatching(/^assistant-action-/),
    );
  });

  it("explains what to do first when nothing is posted", async () => {
    const { repository, sources } = assetSources();
    repository.sources.mockResolvedValue({ items: [] });
    const { runtime } = runtimeWith(sources);
    expect(await startAction(runtime, actionDefinition("asset-improvement.create")!, {})).toMatchObject({
      status: "help",
      message: expect.stringMatching(/^There is no posted amount left to use for a capital improvement yet\./),
    });
  });
});

describe("employee draft", () => {
  it("asks for a project only under the chosen location and saves with an automatic number", async () => {
    const units = [
      { id: "div-1", parent_id: "company", type: "division", code: "LCN-001", name: "Head Office", status: "active" },
      { id: "div-2", parent_id: "company", type: "division", code: "LCN-002", name: "Plant", status: "active" },
      { id: "br-1", parent_id: "div-1", type: "branch", code: "PRJ-001", name: "Lahore Branch", status: "active" },
      { id: "br-2", parent_id: "div-2", type: "branch", code: "PRJ-002", name: "Plant Branch", status: "active" },
    ];
    const people = {
      listOrganizationUnits: vi.fn(async () => ({ items: units })),
      createEmployeeDraft: vi.fn(async () => ({ id: "employee-1", employee_number: "EMP-252" })),
      getEmployeeDraft: vi.fn(async () => ({
        id: "employee-1",
        employee_number: "EMP-252",
        display_name: "Ali Raza",
        first_name: "Ali",
        last_name: "Raza",
        joined_on: "2027-01-01",
        status: "draft",
      })),
    };
    const { runtime, reply } = runtimeWith({ people } as unknown as ActionSources);
    await startAction(runtime, actionDefinition("employee.create")!, {});
    // F8: middle and preferred names are asked too (skipped here).
    const location = await reply("Ali", "skip", "Raza", "skip", "1 Jan 2027", "skip", "skip");
    expect(location.choices?.map((choice) => choice.label)).toEqual(["LCN-001 · Head Office", "LCN-002 · Plant"]);
    const project = await reply("LCN-001");
    expect(project.choices?.map((choice) => choice.label)).toEqual(["PRJ-001 · Lahore Branch"]);
    const done = await reply("PRJ-001", "skip", "confirm");
    expect(done).toMatchObject({ state: "completed", result: { source: "employee-draft", label: "EMP-252" } });
    expect(people.createEmployeeDraft).toHaveBeenCalledWith(
      expect.anything(),
      {
        company_id: company,
        employee_number: "AUTO",
        first_name: "Ali",
        last_name: "Raza",
        joined_on: "2027-01-01",
        location_id: "div-1",
        project_id: "br-1",
      },
      expect.stringMatching(/^assistant-action-/),
      expect.any(String),
    );
  });
});
