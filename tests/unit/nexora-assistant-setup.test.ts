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
import { MemoryActions } from "./assistant-action-memory.js";

/** Wave D: set-up records (projects, locations, taxes), fleet records and warehouses. */
const company = "company-a";
const owner = { tenantId: "tenant-a", companyId: company, userId: "user-a" };
const conversationId = "4c8e1f0a-5b2d-4e7a-9c3f-1a2b3c4d5e6f";
const permissions = [
  "master_data.project.manage",
  "master_data.project.read",
  "finance.tax.manage",
  "finance.tax_mapping.admin",
  "finance.tax.read",
  "fleet.vehicle.read",
  "fleet.fuel.create",
  "fleet.fuel.read",
  "fleet.maintenance.create",
  "fleet.maintenance.read",
  "fleet.driver.create",
  "fleet.driver.read",
];
const actor = {
  tenantId: "tenant-a",
  actor: { tenantId: "tenant-a", userId: "user-a", permissions },
} as unknown as BankingActorContext;

function runtimeWith(sources: ActionSources) {
  const store = new MemoryActions();
  const runtime: ActionRuntime = {
    action: { sources, context: actor, company, today: async () => "2026-12-03" },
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

describe("wave D requests", () => {
  it("routes set-up and fleet requests, and keeps driver requests away from Gemini", () => {
    expect(matchActionRequest("Create a new project called Multan Solar Park")).toMatchObject({
      definition: { id: "project.create" },
      request: { fields: { name: "Multan Solar Park" } },
    });
    expect(matchActionRequest("Add a new tax rate")?.definition.id).toBe("tax-definition.create");
    expect(matchActionRequest("Record fuel for LEA-1234")).toMatchObject({
      definition: { id: "fleet-fuel.create" },
      request: { fields: { vehicle: "LEA-1234" } },
    });
    expect(matchActionRequest("Add Ali Raza as a driver")).toMatchObject({
      definition: { id: "fleet-driver.create" },
      request: {},
    });
    expect(actionDefinition("fleet-driver.create")?.private).toBe(true);
    expect(actionDefinition("warehouse.create")?.private).toBe(true);
    expect(matchActionRequest("Make a journal entry for driver salaries")).toBeUndefined();
  });
});

describe("project", () => {
  it("says there is no approval step before saving and numbers the code automatically when skipped", async () => {
    const masters = {
      create: vi.fn(async () => ({ record: { id: "reference-1" } })),
      get: vi.fn(async () => ({ id: "reference-1", code: "PRJ-012", name: "Multan Solar Park", status: "active" })),
    };
    const { runtime, reply } = runtimeWith({ masters } as unknown as ActionSources);
    await startAction(runtime, actionDefinition("project.create")!, { fields: { name: "Multan Solar Park" } });
    const review = await reply("skip");
    expect(review.prompt).toMatch(
      /^There is no approval step: the project is active as soon as it is saved\. Check the details/,
    );
    expect(review.summary).toEqual([
      { field: "Name", value: "Multan Solar Park" },
      { field: "Code", value: "Automatic" },
    ]);
    expect(await reply("confirm")).toMatchObject({
      state: "completed",
      result: { source: "project", record_id: "reference-1", label: "PRJ-012" },
    });
    expect(masters.create).toHaveBeenCalledWith(
      expect.anything(),
      "projects",
      { company_id: company, name: "Multan Solar Park" },
      expect.stringMatching(/^assistant-action-/),
      expect.any(String),
    );
  });
});

describe("tax definition", () => {
  function taxSources(canManage = true) {
    const tax = {
      options: vi.fn(async () => ({
        can_manage: canManage,
        accounts: [
          { id: "acc-input", code: "2301", name: "Input tax receivable", type: "asset" },
          { id: "acc-output", code: "1201", name: "Sales tax payable", type: "liability" },
        ],
      })),
      save: vi.fn(async () => ({ id: "tax-1" })),
      get: vi.fn(async () => ({
        id: "tax-1",
        code: "TAX-014",
        name: "GST 17% on services",
        rate: "17.00",
        status: "active",
        account_id: "acc-output",
        account_code: "1201",
        account_name: "Sales tax payable",
        effective_date: "2026-12-03",
      })),
    };
    return { tax, sources: { tax } as unknown as ActionSources };
  }

  it("is refused before any question unless the user may change tax mappings", async () => {
    const { sources } = taxSources(false);
    const { runtime, store } = runtimeWith(sources);
    expect(await startAction(runtime, actionDefinition("tax-definition.create")!, {})).toMatchObject({
      status: "help",
      message: expect.stringMatching(
        /^Only a company administrator with tax mapping rights can create tax definitions/,
      ),
    });
    expect(store.rows.size).toBe(0);
  });

  it("offers accounts of the right type for the tax's use and saves the module's context", async () => {
    const { tax, sources } = taxSources();
    const { runtime, reply } = runtimeWith(sources);
    await startAction(runtime, actionDefinition("tax-definition.create")!, { fields: { name: "GST 17% on services" } });
    expect((await reply("GST", "117")).note).toMatch(/^Enter a rate from 0 to 100/);
    // F8: the additional rate (skipped) follows the rate.
    expect((await reply("17 %")).prompt).toMatch(/^Is there an additional rate/);
    const uses = await reply("skip");
    expect(uses.choices?.map((choice) => choice.label)).not.toContain(expect.stringMatching(/payroll/i));
    const accounts = await reply("Tax charged on sales (output tax)");
    // Output tax is owed, so only liability accounts are offered.
    expect(accounts.choices?.map((choice) => choice.label)).toEqual(["1201 · Sales tax payable"]);
    // Description and print label skipped.
    const review = await reply("1201", "today", "skip", "skip");
    expect(review.prompt).toMatch(/^There is no approval step: the tax is active as soon as it is saved/);
    expect(await reply("yes")).toMatchObject({
      state: "completed",
      result: { source: "tax-definition", label: "TAX-014" },
    });
    expect(tax.save).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        name: "GST 17% on services",
        tax_type: "GST",
        rate: "17",
        module: "sales",
        treatment: "output",
        trigger: "recognition",
        account_id: "acc-output",
        effective_date: "2026-12-03",
      }),
      expect.stringMatching(/^assistant-action-/),
    );
  });
});

describe("fleet entries", () => {
  function fleetSources() {
    const fleet = {
      lookups: vi.fn(async (_context: unknown, query: { kind: string }) => ({
        items:
          query.kind === "vehicle"
            ? [{ id: "veh-1", code: "LEA-1234", name: "Suzuki Ravi", detail: "No driver · 45,210.0 km" }]
            : query.kind === "supplier"
              ? [{ id: "sup-1", code: "SUP-001", name: "City Motors", detail: "0300 1112223" }]
              : [],
      })),
      createFuel: vi.fn(async () => ({ record: { id: "fuel-1" } })),
      getFuel: vi.fn(async () => ({
        id: "fuel-1",
        code: "FUE-0601",
        vehicle_registration: "LEA-1234",
        odometer: "45600.0",
        litres: "40.00",
        amount: "11420.00",
        km_per_litre: "9.75",
      })),
      createMaintenance: vi.fn(async () => ({ record: { id: "mnt-1" } })),
      getMaintenance: vi.fn(async () => ({
        id: "mnt-1",
        code: "MNT-0151",
        vehicle_registration: "LEA-1234",
        work_description: "Oil change",
        total_amount: "1500.00",
      })),
    };
    return { fleet, sources: { fleet } as unknown as ActionSources };
  }

  it("refuses future dates and readings below the last one, and warns that fuel entries are final", async () => {
    const { fleet, sources } = fleetSources();
    const { runtime, reply } = runtimeWith(sources);
    const started = action(
      await startAction(runtime, actionDefinition("fleet-fuel.create")!, { fields: { vehicle: "LEA-1234" } }),
    );
    expect(started.prompt).toBe("When was it filled?");
    expect((await reply("4 Dec 2026")).note).toMatch(/^The date can't be in the future\./);
    expect((await reply("today", "45,100")).note).toMatch(
      /^The odometer must be higher than the last reading, 45,210 km\./,
    );
    // A supplier's phone number is never shown.
    const supplier = await reply("45,600 km", "40 litres", "285.50");
    expect(supplier.choices).toEqual([{ label: "SUP-001 · City Motors", value: "sup-1" }]);
    // Supplier and notes skipped.
    const review = await reply("skip", "skip");
    expect(review.prompt).toMatch(/^Fuel entries can't be edited after they are saved\./);
    expect(review.summary).toContainEqual({ field: "Amount", value: "11,420" });
    expect(await reply("confirm")).toMatchObject({
      state: "completed",
      result: { source: "fleet-fuel", label: "FUE-0601" },
    });
    expect(fleet.createFuel).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        vehicle_id: "veh-1",
        entry_date: "2026-12-03",
        odometer: "45600",
        litres: "40",
        rate: "285.50",
        supplier_id: null,
      }),
      expect.stringMatching(/^assistant-action-/),
      expect.any(String),
    );
  });

  it("asks for a workshop only for outside work and refuses a zero cost", async () => {
    const { fleet, sources } = fleetSources();
    const { runtime, reply } = runtimeWith(sources);
    await startAction(runtime, actionDefinition("fleet-maintenance.create")!, { fields: { vehicle: "LEA-1234" } });
    // F8: the odometer at the time of the work is asked (skipped here).
    const cost = await reply("today", "skip", "Oil change", "In-house");
    expect(cost.prompt).toBe("What was the labour cost? Skip if none.");
    const zero = await reply("skip", "skip");
    expect(zero.note).toMatch(/^Enter the labour or parts cost; they can't both be zero\./);
    const workshop = await reply("change done by", "Outside workshop");
    expect(workshop.prompt).toBe("Which workshop did the work?");
    // The invoice number now applies too; then the summary still needs a cost.
    expect((await reply("SUP-001", "INV-77")).note).toMatch(/^Enter the labour or parts cost/);
    await reply("change labour", "1,500");
    expect(await reply("confirm")).toMatchObject({ state: "completed", result: { label: "MNT-0151" } });
    expect(fleet.createMaintenance).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        is_external: true,
        supplier_id: "sup-1",
        labour_amount: "1500",
        parts_amount: "0",
        supplier_invoice_ref: "INV-77",
      }),
      expect.stringMatching(/^assistant-action-/),
      expect.any(String),
    );
  });
});
