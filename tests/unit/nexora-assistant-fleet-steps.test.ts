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
import { matchMoveRequest, matchStepRequest } from "../../server/api/src/modules/assistant/actions/requests.js";
import { aboutPeople } from "../../server/api/src/modules/assistant/privacy.js";
import { MemoryActions } from "./assistant-action-memory.js";

/**
 * Phase FL (FL2): a vehicle edited, sent to the workshop, returned to service and retired; its driver
 * assigned, changed and removed (private); tools added, replaced and marked damaged; a driver's
 * licence renewed, a driver deactivated and reactivated (private). Fleet's own rules decide.
 */
const company = "company-a";
const conversationId = "7c9d1e3f-6b8c-4d0e-9f2a-4b5c6d7e8f90";
const permissions = ["fleet.vehicle.read", "fleet.vehicle.update", "fleet.driver.read", "fleet.driver.update"];
const actor = () =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId: "user-a", displayName: "User A", permissions },
  }) as unknown as BankingActorContext;

type Vehicle = Record<string, unknown> & { id: string; version: number };
const baseVehicle = (overrides: Record<string, unknown> = {}): Vehicle => ({
  id: "veh-1",
  company_id: company,
  code: "VEH-001",
  registration_no: "LE14-1000",
  asset_number: "",
  make_model: "Toyota Corolla",
  category: "Car",
  ownership: "owned",
  fuel_type: "diesel",
  opening_odometer: "19970.0",
  current_odometer: "30977.0",
  status: "active",
  current_driver_id: "drv-1",
  current_driver_name: "Driver One",
  tool_count: 0,
  average_km_per_litre: null,
  notes: "",
  version: 3,
  created_at: "",
  updated_at: "",
  ...overrides,
});
const baseDriver = (n: number, overrides: Record<string, unknown> = {}) => ({
  id: `drv-${n}`,
  company_id: company,
  code: `DRV-00${n}`,
  employee_id: `emp-${n}`,
  employee_number: `EMP-00${n}`,
  employee_name: `Driver ${n === 1 ? "One" : "Two"}`,
  employee_status: "active",
  designation: null,
  payment_route: null,
  licence_number: `L-${n}`,
  licence_class: "LTV",
  licence_expires_on: "2029-06-30",
  status: "active",
  assigned_vehicle_id: n === 1 ? "veh-1" : null,
  assigned_vehicle_registration: n === 1 ? "LE14-1000" : null,
  notes: "",
  version: 2,
  created_at: "",
  updated_at: "",
  ...overrides,
});

function fakes(
  options: {
    vehicle?: Record<string, unknown>;
    tools?: Record<string, unknown>[];
    driver1?: Record<string, unknown>;
  } = {},
) {
  let vehicle = baseVehicle(options.vehicle);
  const drivers = [baseDriver(1, options.driver1), baseDriver(2)];
  const tools = (options.tools ?? []).map((tool) => ({
    company_id: company,
    vehicle_id: "veh-1",
    quantity: 1,
    replaces_tool_id: null,
    replaces_tool_name: null,
    replaced_by_tool_id: null,
    recorded_on: "2026-01-01",
    notes: "",
    version: 1,
    created_at: "",
    updated_at: "",
    ...tool,
  })) as Record<string, unknown>[];
  const page = <T>(items: T[]) => ({ items, next_cursor: null });
  const fleet = {
    lookups: vi.fn(async (_c: unknown, query: { kind: string; search?: string }) => ({
      items:
        query.kind === "driver"
          ? drivers
              .filter((driver) =>
                [driver.code, driver.employee_name].some((entry) =>
                  entry.toLowerCase().includes((query.search ?? "").toLowerCase()),
                ),
              )
              .map((driver) => ({
                id: driver.id,
                code: driver.code,
                name: driver.employee_name,
                detail: `${driver.assigned_vehicle_registration ?? "Unassigned"} · ${driver.licence_class}`,
              }))
          : [],
    })),
    vehicles: vi.fn(async () => page([vehicle])),
    getVehicle: vi.fn(async () => vehicle),
    saveVehicle: vi.fn(async (_c: unknown, _id: string, input: Record<string, unknown>) => {
      const driver = drivers.find((entry) => entry.id === input.current_driver_id);
      vehicle = {
        ...vehicle,
        ...input,
        current_driver_name: driver?.employee_name ?? null,
        version: vehicle.version + 1,
      };
      return { record: vehicle, audit_event_id: "audit-1" };
    }),
    drivers: vi.fn(async () => page(drivers)),
    getDriver: vi.fn(async (_c: unknown, _company: string, id: string) => drivers.find((entry) => entry.id === id)!),
    saveDriver: vi.fn(async (_c: unknown, id: string, input: Record<string, unknown>) => {
      const index = drivers.findIndex((entry) => entry.id === id);
      drivers[index] = { ...drivers[index]!, ...(input as object), version: drivers[index]!.version + 1 } as never;
      return { record: drivers[index], audit_event_id: "audit-2" };
    }),
    tools: vi.fn(async () => ({ items: tools })),
    saveTool: vi.fn(async (_c: unknown, _vehicle: string, toolId: string | null, input: Record<string, unknown>) => {
      if (toolId) {
        const tool = tools.find((entry) => entry.id === toolId)!;
        Object.assign(tool, input, { version: (tool.version as number) + 1 });
        return { record: tool, audit_event_id: "audit-3" };
      }
      const tool = {
        ...input,
        id: `tool-${tools.length + 1}`,
        vehicle_id: "veh-1",
        replaced_by_tool_id: null,
        version: 1,
      };
      if (input.replaces_tool_id)
        Object.assign(
          tools.find((entry) => entry.id === input.replaces_tool_id)!,
          { replaced_by_tool_id: tool.id },
        );
      tools.push(tool);
      vehicle = { ...vehicle, tool_count: tools.length };
      return { record: tool, audit_event_id: "audit-3" };
    }),
  };
  return fleet;
}
type Fake = ReturnType<typeof fakes>;

async function run(fake: Fake, id: string, request: ActionRequest, replies: string[] = []) {
  const store = new MemoryActions();
  const runtime: ActionRuntime = {
    action: {
      sources: { fleet: fake } as unknown as ActionSources,
      context: actor(),
      company,
      today: async () => "2026-12-09",
    },
    owner: { tenantId: "tenant-a", companyId: company, userId: "user-a" },
    conversationId,
    store,
  };
  const definition = actionDefinition(id)!;
  let answer: AssistantAnswer = await startAction(runtime, definition, request);
  for (const text of replies) {
    const pending = (await store.open(runtime.owner, conversationId))!;
    answer = await continueAction(runtime, actionDefinition(pending.action)!, pending, text);
  }
  if (answer.status !== "action" || answer.action.state !== "awaiting_confirmation") return { answer };
  return { answer, done: await confirmAction(runtime, definition, answer.action.id, answer.action.version) };
}
const messageOf = (answer: AssistantAnswer | undefined) =>
  answer?.status === "action"
    ? (answer.action.message ?? "")
    : answer && "message" in answer
      ? String(answer.message)
      : "";

describe("what people ask to change in Fleet (FL2)", () => {
  const step = (text: string) => {
    const matched = matchStepRequest(text);
    return matched && "definition" in matched ? [matched.definition.id, matched.request] : matched;
  };
  it("reads vehicle, driver and tool requests", () => {
    expect(step("retire LE14-1000")).toEqual(["fleet-vehicle.retire", { identifier: "LE14-1000" }]);
    expect(step("send VEH-001 to the workshop")).toEqual(["fleet-vehicle.workshop", { identifier: "VEH-001" }]);
    expect(step("send to the workshop vehicle LE14-1000")).toEqual([
      "fleet-vehicle.workshop",
      { identifier: "LE14-1000" },
    ]);
    expect(step("LE14-1000 is back from the workshop")).toEqual(["fleet-vehicle.return", { identifier: "LE14-1000" }]);
    expect(step("assign a driver to LE14-1000")).toEqual(["fleet-vehicle.assign", { identifier: "LE14-1000" }]);
    expect(step("assign DRV-002 to LE14-1000")).toEqual([
      "fleet-vehicle.assign",
      { identifier: "LE14-1000", fields: { driver: "DRV-002" } },
    ]);
    expect(step("change the driver of LE14-1000 to Driver Two")).toEqual([
      "fleet-vehicle.assign",
      { identifier: "LE14-1000", fields: { driver: "Driver Two" } },
    ]);
    expect(step("Reassign vehicle LE14-1000 to another driver")).toEqual([
      "fleet-vehicle.assign",
      { identifier: "LE14-1000" },
    ]);
    expect(step("remove the driver from LE14-1000")).toEqual(["fleet-vehicle.unassign", { identifier: "LE14-1000" }]);
    expect(step("add 2 wheel spanners to LE14-1000")).toEqual([
      "fleet-vehicle.tool",
      { identifier: "LE14-1000", fields: { name: "wheel spanners", quantity: "2" } },
    ]);
    expect(step("the jack in LE14-1000 is broken")).toEqual([
      "fleet-vehicle.tool-condition",
      { identifier: "LE14-1000", fields: { tool: "jack", condition: "damaged" } },
    ]);
    expect(step("change the make and model of LE14-1000 to Toyota Yaris")).toEqual([
      "fleet-vehicle.update",
      { identifier: "LE14-1000", fields: { make_model: "Toyota Yaris" } },
    ]);
    expect(step("renew the licence of DRV-001 to 31 Dec 2031")).toEqual([
      "fleet-driver.update",
      { identifier: "DRV-001", fields: { licence_expires_on: "31 Dec 2031" } },
    ]);
    expect(step("deactivate driver DRV-002")).toEqual(["fleet-driver.deactivate", { identifier: "DRV-002" }]);
    // Others' requests stay theirs.
    expect(step("edit FA-121")).toEqual(["asset.update", { identifier: "FA-121" }]);
    expect(step("deactivate FAC-001")).toEqual(["asset-category.deactivate", { identifier: "FAC-001" }]);
    expect(matchStepRequest("add a vehicle to the fleet")).toBeUndefined();
  });

  it("explains a driver request that names no vehicle, and never sends driver requests to Gemini", () => {
    expect(matchMoveRequest("assign a driver to LE14-1000")).toBeUndefined();
    expect(matchMoveRequest("reassign driver DRV-001")?.message).toMatch(
      /name both, such as "assign DRV-005 to LE14-1000"/,
    );
    for (const id of [
      "fleet-vehicle.assign",
      "fleet-vehicle.unassign",
      "fleet-driver.update",
      "fleet-driver.deactivate",
      "fleet-driver.reactivate",
    ])
      expect(actionDefinition(id)?.private, id).toBe(true);
    expect(aboutPeople("assign DRV-002 to LE14-1000 as its driver")).toBe(true);
  });
});

describe("Fleet changes (FL2)", () => {
  it("sends a vehicle to the workshop and returns it, at the version read", async () => {
    const fake = fakes();
    const { done } = await run(fake, "fleet-vehicle.workshop", { identifier: "LE14-1000" });
    expect(fake.saveVehicle).toHaveBeenCalledWith(
      expect.anything(),
      "veh-1",
      expect.objectContaining({
        status: "workshop",
        expected_version: 3,
        current_driver_id: "drv-1",
        registration_no: "LE14-1000",
      }),
      expect.any(String),
      expect.any(String),
    );
    expect(messageOf(done)).toMatch(/Sent to the workshop/);
    const back = await run(fake, "fleet-vehicle.return", { identifier: "LE14-1000" });
    expect(fake.saveVehicle).toHaveBeenLastCalledWith(
      expect.anything(),
      "veh-1",
      expect.objectContaining({ status: "active", expected_version: 4 }),
      expect.any(String),
      expect.any(String),
    );
    expect(messageOf(back.done)).toMatch(/Returned to service/);
    expect(messageOf((await run(fake, "fleet-vehicle.return", { identifier: "LE14-1000" })).answer)).toBe(
      "LE14-1000 is active, so I can't return it to service. From here it can be: send to the workshop, retire, assign a driver, remove the driver, add a tool, record a tool's condition.",
    );
  });

  it("retires a vehicle only without a driver", async () => {
    const withDriver = await run(fakes(), "fleet-vehicle.retire", { identifier: "LE14-1000" });
    expect(messageOf(withDriver.answer)).toMatch(
      /still has a driver \(Driver One\).*"remove the driver from LE14-1000"/,
    );
    const fake = fakes({ vehicle: { current_driver_id: null, current_driver_name: null } });
    const { done } = await run(fake, "fleet-vehicle.retire", { identifier: "LE14-1000" });
    expect(fake.saveVehicle).toHaveBeenCalledWith(
      expect.anything(),
      "veh-1",
      expect.objectContaining({ status: "retired", current_driver_id: null }),
      expect.any(String),
      expect.any(String),
    );
    expect(messageOf(done)).toMatch(/Retired/);
  });

  it("assigns a driver without a vehicle, changes and removes it", async () => {
    const fake = fakes();
    const { answer, done } = await run(fake, "fleet-vehicle.assign", { identifier: "LE14-1000" }, ["DRV-002"]);
    expect(answer.status === "action" && answer.action.summary.map((row) => `${row.field}: ${row.value}`)).toEqual(
      expect.arrayContaining(["Current driver: Driver One", "New driver: DRV-002 · Driver Two (LTV)"]),
    );
    expect(fake.saveVehicle).toHaveBeenCalledWith(
      expect.anything(),
      "veh-1",
      expect.objectContaining({ current_driver_id: "drv-2" }),
      expect.any(String),
      expect.any(String),
    );
    expect(messageOf(done)).toMatch(/Driver assigned/);
    // DRV-001 drives LE14-1000: not offered for another vehicle.
    const taken = await run(fakes(), "fleet-vehicle.assign", {
      identifier: "LE14-1000",
      fields: { driver: "DRV-001" },
    });
    expect(taken.answer.status === "action" && taken.answer.action.state).toBe("collecting");
    const removed = await run(fakes(), "fleet-vehicle.unassign", { identifier: "LE14-1000" });
    expect(messageOf(removed.done)).toMatch(/Driver removed/);
    const none = await run(fakes({ vehicle: { current_driver_id: null } }), "fleet-vehicle.unassign", {
      identifier: "LE14-1000",
    });
    expect(messageOf(none.answer)).toBe("LE14-1000 has no driver assigned.");
  });

  it("changes a vehicle's details; the odometer it was added with is fixed once fuel is recorded", async () => {
    const fake = fakes();
    const { done } = await run(fake, "fleet-vehicle.update", {
      identifier: "LE14-1000",
      fields: { make_model: "Toyota Yaris" },
    });
    expect(fake.saveVehicle).toHaveBeenCalledWith(
      expect.anything(),
      "veh-1",
      expect.objectContaining({ make_model: "Toyota Yaris", expected_version: 3 }),
      expect.any(String),
      expect.any(String),
    );
    expect(done?.state).toBe("completed");
    const odometer = await run(fakes(), "fleet-vehicle.update", {
      identifier: "LE14-1000",
      fields: { opening_odometer: "40000" },
    });
    expect(JSON.stringify(odometer.answer)).toMatch(
      /Fuel is already recorded for LE14-1000, so the odometer it was added with can't change/,
    );
  });

  it("adds a tool, replaces a damaged one and records a tool's condition", async () => {
    const fake = fakes();
    const added = await run(fake, "fleet-vehicle.tool", { identifier: "LE14-1000", fields: { name: "Jack" } }, [
      "skip",
      "skip",
      "skip",
    ]);
    expect(fake.saveTool).toHaveBeenCalledWith(
      expect.anything(),
      "veh-1",
      null,
      expect.objectContaining({
        name: "Jack",
        quantity: 1,
        condition: "good",
        replaces_tool_id: null,
        recorded_on: "2026-12-09",
      }),
      expect.any(String),
      expect.any(String),
    );
    expect(messageOf(added.done)).toMatch(/Tool added/);
    // Not asked which tool it replaces: none is damaged.
    expect(JSON.stringify(added.answer)).not.toMatch(/Replaces/);

    const damaged = fakes({ tools: [{ id: "t1", name: "Jack", condition: "damaged" }] });
    const replaced = await run(
      damaged,
      "fleet-vehicle.tool",
      {
        identifier: "LE14-1000",
        fields: { name: "Jack", replaces: "jack" },
      },
      ["skip", "skip", "skip"],
    );
    expect(damaged.saveTool).toHaveBeenCalledWith(
      expect.anything(),
      "veh-1",
      null,
      expect.objectContaining({ replaces_tool_id: "t1", condition: "good" }),
      expect.any(String),
      expect.any(String),
    );
    expect(messageOf(replaced.done)).toMatch(/Tool added/);

    const kit = fakes({ tools: [{ id: "t1", name: "Jack", condition: "good" }] });
    const marked = await run(
      kit,
      "fleet-vehicle.tool-condition",
      {
        identifier: "LE14-1000",
        fields: { tool: "the jack", condition: "damaged" },
      },
      ["The handle broke"],
    );
    expect(kit.saveTool).toHaveBeenCalledWith(
      expect.anything(),
      "veh-1",
      "t1",
      expect.objectContaining({ condition: "damaged", expected_version: 1, notes: "The handle broke" }),
      expect.any(String),
      expect.any(String),
    );
    expect(messageOf(marked.done)).toMatch(/Tool updated/);
    const empty = await run(fakes(), "fleet-vehicle.tool-condition", { identifier: "LE14-1000" });
    expect(messageOf(empty.answer)).toBe(
      'No tools are recorded in LE14-1000. Ask "add a tool to LE14-1000" to record one.',
    );
  });

  it("renews a licence and deactivates a driver only without a vehicle", async () => {
    const fake = fakes();
    const renewed = await run(fake, "fleet-driver.update", {
      identifier: "DRV-001",
      fields: { licence_expires_on: "31 Dec 2031" },
    });
    expect(fake.saveDriver).toHaveBeenCalledWith(
      expect.anything(),
      "drv-1",
      expect.objectContaining({
        licence_expires_on: "2031-12-31",
        employee_id: "emp-1",
        expected_version: 2,
        status: "active",
      }),
      expect.any(String),
      expect.any(String),
    );
    expect(renewed.done?.state).toBe("completed");
    const assigned = await run(fakes(), "fleet-driver.deactivate", { identifier: "DRV-001" });
    expect(messageOf(assigned.answer)).toMatch(/DRV-001 drives LE14-1000, and an inactive driver has no vehicle/);
    const free = fakes();
    const off = await run(free, "fleet-driver.deactivate", { identifier: "DRV-002" });
    expect(free.saveDriver).toHaveBeenCalledWith(
      expect.anything(),
      "drv-2",
      expect.objectContaining({ status: "inactive" }),
      expect.any(String),
      expect.any(String),
    );
    expect(messageOf(off.done)).toMatch(/Deactivated/);
    const left = await run(
      fakes({ driver1: { status: "inactive", employee_status: "terminated", assigned_vehicle_registration: null } }),
      "fleet-driver.reactivate",
      { identifier: "DRV-001" },
    );
    expect(messageOf(left.answer)).toMatch(/HR employee record is terminated/);
  });
});
