import { randomUUID } from "node:crypto";
import {
  fleetDirectoryQuerySchema,
  fleetDriverInputSchema,
  fleetLookupQuerySchema,
  fleetToolConditionSchema,
  fleetToolInputSchema,
  fleetVehicleInputSchema,
  type FleetDriver,
  type FleetTool,
  type FleetVehicle,
} from "@nexora/contracts";
import { z } from "zod";
import type { ActionRequest } from "./engine.js";
import { driverCreate, vehicleCreate } from "./fleet.js";
import {
  choiceField,
  companyToday,
  dateField,
  readableDate,
  recordField,
  textField,
  valueOf,
  type ActionContext,
  type ActionDefinition,
  type ActionField,
  type ActionTarget,
  type FieldValues,
  type ReadBack,
} from "./fields.js";

/**
 * Fleet changes (assistant plan, Phase FL, FL2), saved through Fleet's own repository, which checks
 * permission (fleet.vehicle.update, fleet.driver.update), company access, the version read and every
 * rule: a retired vehicle keeps no driver, a driver drives one vehicle and must be active, the
 * odometer a vehicle was added with can't change once fuel is recorded, an inactive driver has no
 * vehicle, and a damaged or destroyed tool is replaced by a new one in good condition. There is no
 * approval step in Fleet: a change applies as soon as it is saved. Drivers are people: every step
 * naming one is private (never sent to Gemini).
 */

type Fleet = NonNullable<ActionContext["sources"]["fleet"]>;
const fleet = (action: ActionContext) => action.sources.fleet as Fleet;
const query = (action: ActionContext, search: string, limit = 25) =>
  fleetDirectoryQuerySchema.parse({ company_id: action.company, search, limit });
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const statusNames: Record<FleetVehicle["status"], string> = {
  active: "active",
  workshop: "in the workshop",
  retired: "retired",
};

// ——— Vehicles ———

/** One vehicle by its code (VEH-001) or registration, retired ones too. */
export async function findVehicle(action: ActionContext, identifier: string): Promise<FleetVehicle | undefined> {
  const wanted = identifier
    .trim()
    .replace(/^["“']|["”']$/g, "")
    .replace(/^(?:the )?(?:vehicle|car|van|pickup|truck|bike) /i, "")
    .toUpperCase();
  const page = await fleet(action).vehicles!(action.context, query(action, wanted));
  const flat = (text: string) => text.replace(/[\s-]+/g, "");
  const found = page.items.filter(
    (vehicle) => vehicle.code === wanted || flat(vehicle.registration_no) === flat(wanted),
  );
  return found.length === 1 ? found[0] : undefined;
}

const vehicleName = (vehicle: FleetVehicle) => `${vehicle.registration_no} ${vehicle.make_model}`;
function vehicleValues(vehicle: FleetVehicle): FieldValues {
  const of = (value: string, display = value) => ({ value, display: display || "None" });
  return {
    registration_no: of(vehicle.registration_no),
    make_model: of(vehicle.make_model),
    category: of(vehicle.category),
    ownership: of(vehicle.ownership, capital(vehicle.ownership)),
    fuel_type: of(vehicle.fuel_type, vehicle.fuel_type === "cng" ? "CNG" : capital(vehicle.fuel_type)),
    opening_odometer: of(vehicle.opening_odometer, `${Number(vehicle.opening_odometer).toLocaleString("en-US")} km`),
    asset_number: of(vehicle.asset_number),
    notes: of(vehicle.notes),
  };
}
function vehicleTarget(vehicle: FleetVehicle): ActionTarget {
  return {
    id: vehicle.id,
    code: vehicle.registration_no,
    name: vehicle.make_model,
    version: vehicle.version,
    state: vehicle.status,
    record: vehicle,
    values: vehicleValues(vehicle),
    facts: [
      { field: "Vehicle", value: `${vehicle.code} · ${vehicleName(vehicle)}` },
      { field: "Status", value: capital(statusNames[vehicle.status]) },
      { field: "Current driver", value: vehicle.current_driver_name ?? "None" },
      { field: "Odometer", value: `${Number(vehicle.current_odometer).toLocaleString("en-US")} km` },
    ],
  };
}
/** The vehicle as Fleet saves it, with the changes given. */
function vehicleInput(action: ActionContext, vehicle: FleetVehicle, changes: Record<string, unknown>) {
  return fleetVehicleInputSchema.parse({
    company_id: action.company,
    registration_no: vehicle.registration_no,
    asset_number: vehicle.asset_number,
    make_model: vehicle.make_model,
    category: vehicle.category,
    ownership: vehicle.ownership,
    fuel_type: vehicle.fuel_type,
    opening_odometer: vehicle.opening_odometer,
    status: vehicle.status,
    current_driver_id: vehicle.current_driver_id,
    notes: vehicle.notes,
    expected_version: vehicle.version,
    ...changes,
  });
}
async function saveVehicle(action: ActionContext, target: ActionTarget, changes: Record<string, unknown>, key: string) {
  // The vehicle as it is now: a change made since it was read is refused by Fleet (its version).
  const vehicle = (await fleet(action).getVehicle(action.context, action.company, target.id)) ?? target.record;
  await fleet(action).saveVehicle(
    action.context,
    target.id,
    vehicleInput(action, vehicle as FleetVehicle, { ...changes, expected_version: target.version }),
    key,
    randomUUID(),
  );
  return { id: target.id };
}

export async function fleetVehicleReadBack(action: ActionContext, id: string): Promise<ReadBack> {
  const vehicle = await fleet(action).getVehicle(action.context, action.company, id.split("/")[0]!);
  return {
    name: vehicleName(vehicle),
    evidence: {
      source: "fleet-vehicle",
      record_id: vehicle.id,
      label: vehicle.code,
      detail: [
        vehicle.registration_no,
        vehicle.make_model,
        capital(statusNames[vehicle.status]),
        vehicle.current_driver_name ? `Driver ${vehicle.current_driver_name}` : "No driver",
        `${vehicle.tool_count} tool${vehicle.tool_count === 1 ? "" : "s"}`,
      ].join(" · "),
    },
    facts: {
      state: vehicle.status,
      driver: vehicle.current_driver_id ?? "",
      tools: String(vehicle.tool_count),
      ...Object.fromEntries(Object.entries(vehicleValues(vehicle)).map(([key, value]) => [key, value?.value ?? ""])),
    },
  };
}

const vehiclePermissions = ["fleet.vehicle.read", "fleet.vehicle.update"] as const;
const vehiclesReadable = (sources: ActionContext["sources"]) => Boolean(sources.fleet?.vehicles);
const missingVehicle = (identifier: string) =>
  `I couldn't find exactly one vehicle "${identifier.trim()}". Name it by its registration or its code, such as VEH-001; ask "list fleet vehicles" to see them.`;

export const vehicleUpdate: ActionDefinition = {
  id: "fleet-vehicle.update",
  mode: "update",
  record: "fleet-vehicle",
  noun: "vehicle",
  label: "Change vehicle",
  permissions: vehiclePermissions,
  available: vehiclesReadable,
  fields: vehicleCreate.fields.map((field) =>
    field.key === "opening_odometer"
      ? { ...field, label: "Odometer when added", prompt: "What did the odometer read when the vehicle was added?" }
      : field,
  ),
  async load(action, identifier) {
    const vehicle = await findVehicle(action, identifier);
    return vehicle ? vehicleTarget(vehicle) : undefined;
  },
  missing: missingVehicle,
  problem(values, target) {
    const vehicle = target?.record as FleetVehicle | undefined;
    // A fuel entry moves the reading on: the reading the vehicle was added with is then fixed.
    if (values.opening_odometer && vehicle && Number(vehicle.current_odometer) > Number(vehicle.opening_odometer))
      return `Fuel is already recorded for ${vehicle.registration_no}, so the odometer it was added with can't change. The current reading (${Number(vehicle.current_odometer).toLocaleString("en-US")} km) comes from its latest fuel entry: record a fuel entry with the new reading instead.`;
    return undefined;
  },
  async execute(action, values, key, target) {
    const changes = Object.fromEntries(
      Object.entries(values)
        .filter(([, value]) => value)
        .map(([name, value]) => [name, value!.value]),
    );
    return saveVehicle(action, target!, changes, key);
  },
  readBack: fleetVehicleReadBack,
  expect: (values) =>
    Object.fromEntries(
      Object.entries(values).map(([name, value]) => [
        name,
        name === "registration_no" ? (value?.value ?? "").toUpperCase() : (value?.value ?? ""),
      ]),
    ),
  notice: "There is no approval step: the change applies as soon as it is saved.",
};

/** A step that only changes the vehicle's status. */
function statusStep(options: {
  id: string;
  label: string;
  done: string;
  verbs: readonly string[];
  doing?: string;
  from: readonly FleetVehicle["status"][];
  status: FleetVehicle["status"];
  notice: string;
  ready?: (vehicle: FleetVehicle) => string | undefined;
}): ActionDefinition {
  return {
    id: options.id,
    mode: "step",
    record: "fleet-vehicle",
    noun: "vehicle",
    label: options.label,
    done: options.done,
    verbs: options.verbs,
    ...(options.doing ? { doing: options.doing } : {}),
    from: options.from,
    example: "LE14-1000",
    permissions: vehiclePermissions,
    available: vehiclesReadable,
    fields: [],
    fresh: true,
    async load(action, identifier) {
      const vehicle = await findVehicle(action, identifier);
      return vehicle ? vehicleTarget(vehicle) : undefined;
    },
    missing: missingVehicle,
    stateLabel: (state) => `is ${statusNames[state as FleetVehicle["status"]] ?? state}`,
    async ready(_action, target) {
      return options.ready?.(target.record as FleetVehicle);
    },
    async execute(action, _values, key, target) {
      return saveVehicle(action, target!, { status: options.status }, key);
    },
    readBack: fleetVehicleReadBack,
    expect: () => ({ state: options.status }),
    notice: options.notice,
  };
}

export const vehicleWorkshop = statusStep({
  id: "fleet-vehicle.workshop",
  label: "Send to the workshop",
  done: "Sent to the workshop",
  verbs: ["send to the workshop"],
  doing: "send it to the workshop",
  from: ["active"],
  status: "workshop",
  notice: "Its driver stays assigned. Return it to service when the work is done.",
});
export const vehicleReturn = statusStep({
  id: "fleet-vehicle.return",
  label: "Return to service",
  done: "Returned to service",
  verbs: ["return to service", "reactivate"],
  doing: "return it to service",
  from: ["workshop", "retired"],
  status: "active",
  notice: "It is offered again for fuel and maintenance entries.",
});
export const vehicleRetire = statusStep({
  id: "fleet-vehicle.retire",
  label: "Retire",
  done: "Retired",
  verbs: ["retire"],
  from: ["active", "workshop"],
  status: "retired",
  notice:
    "A retired vehicle is no longer offered for fuel or maintenance entries. Its history stays, and it can be returned to service later.",
  ready: (vehicle) =>
    vehicle.current_driver_id
      ? `${vehicle.registration_no} still has a driver (${vehicle.current_driver_name}), and a retired vehicle keeps none. Remove the driver first: ask "remove the driver from ${vehicle.registration_no}".`
      : undefined,
});

// ——— A vehicle's driver (private: drivers are people) ———

/** Active drivers with no vehicle, by code, employee number or name. */
async function freeDrivers(action: ActionContext, search: string) {
  const { items } = await fleet(action).lookups(
    action.context,
    fleetLookupQuerySchema.parse({ company_id: action.company, kind: "driver", search, limit: 50 }),
  );
  return items
    .filter((driver) => driver.detail.startsWith("Unassigned"))
    .map((driver) => ({
      value: driver.id,
      code: driver.code,
      name: driver.name,
      label: `${driver.code} · ${driver.name} (${driver.detail.replace(/^Unassigned · /, "")})`,
    }));
}

export const vehicleAssign: ActionDefinition = {
  id: "fleet-vehicle.assign",
  mode: "step",
  record: "fleet-vehicle",
  noun: "vehicle",
  label: "Assign a driver",
  done: "Driver assigned",
  verbs: ["assign a driver to", "change the driver of"],
  doing: "assign it a driver",
  from: ["active", "workshop"],
  example: "LE14-1000",
  permissions: [...vehiclePermissions, "fleet.driver.read"],
  private: true,
  available: (sources) => Boolean(sources.fleet?.vehicles),
  fields: [
    recordField(
      "driver",
      "New driver",
      "Which driver? Type their driver code, employee number or name.",
      (action, search) => freeDrivers(action, search),
      { noun: "active driver without a vehicle" },
    ),
  ],
  fresh: true,
  async load(action, identifier) {
    const vehicle = await findVehicle(action, identifier);
    return vehicle ? vehicleTarget(vehicle) : undefined;
  },
  missing: missingVehicle,
  stateLabel: (state) => `is ${statusNames[state as FleetVehicle["status"]] ?? state}`,
  async ready(action) {
    return (await freeDrivers(action, "")).length
      ? undefined
      : 'Every active driver already drives a vehicle: a driver drives one vehicle at a time. Add a driver ("add a driver") or remove one from their vehicle first.';
  },
  async execute(action, values, key, target) {
    return saveVehicle(action, target!, { current_driver_id: values.driver!.value }, key);
  },
  readBack: fleetVehicleReadBack,
  expect: (values) => ({ driver: values.driver!.value }),
  notice: "There is no approval step: the driver is assigned as soon as it is saved, and a previous driver is freed.",
};

export const vehicleUnassign: ActionDefinition = {
  id: "fleet-vehicle.unassign",
  mode: "step",
  record: "fleet-vehicle",
  noun: "vehicle",
  label: "Remove the driver",
  done: "Driver removed",
  verbs: ["remove the driver from"],
  doing: "remove its driver",
  from: ["active", "workshop"],
  example: "LE14-1000",
  permissions: vehiclePermissions,
  private: true,
  available: vehiclesReadable,
  fields: [],
  fresh: true,
  async load(action, identifier) {
    const vehicle = await findVehicle(action, identifier);
    return vehicle ? vehicleTarget(vehicle) : undefined;
  },
  missing: missingVehicle,
  stateLabel: (state) => `is ${statusNames[state as FleetVehicle["status"]] ?? state}`,
  offer: (facts) => Boolean(facts.driver),
  async ready(_action, target) {
    const vehicle = target.record as FleetVehicle;
    return vehicle.current_driver_id ? undefined : `${vehicle.registration_no} has no driver assigned.`;
  },
  async execute(action, _values, key, target) {
    return saveVehicle(action, target!, { current_driver_id: null }, key);
  },
  readBack: fleetVehicleReadBack,
  expect: () => ({ driver: "" }),
  notice: "The driver stays in Fleet, free to be assigned to another vehicle.",
};

// ——— Tools kept in a vehicle ———

const toolShape = fleetToolInputSchema.shape;
const vehicleOf = (values: FieldValues) => valueOf(values, "_vehicle")!;
async function toolsOf(action: ActionContext, vehicle: string): Promise<FleetTool[]> {
  return (await fleet(action).tools!(action.context, action.company, vehicle)).items;
}
const toolLabel = (tool: FleetTool) =>
  `${tool.quantity} × ${tool.name}${tool.condition === "good" ? "" : ` (${tool.condition})`} · recorded ${readableDate(tool.recorded_on)}`;
/** The tool a step reads back: "<vehicle>/<tool>" so the vehicle is shown. */
async function toolReadBack(action: ActionContext, id: string): Promise<ReadBack> {
  const [vehicleId, toolId] = id.split("/") as [string, string];
  const back = await fleetVehicleReadBack(action, vehicleId);
  const tool = (await toolsOf(action, vehicleId)).find((entry) => entry.id === toolId);
  return {
    ...back,
    name: tool ? `${tool.name} in ${back.name}` : back.name,
    facts: {
      ...back.facts,
      tool_name: tool?.name ?? "",
      tool_quantity: String(tool?.quantity ?? ""),
      tool_condition: tool?.condition ?? "",
      tool_replaces: tool?.replaces_tool_id ?? "",
    },
  };
}
/** A tool of the vehicle, chosen by its button or typed by name ("jack", "the jacks"). */
function toolField(
  key: string,
  label: string,
  prompt: string,
  keep: (tool: FleetTool) => boolean,
  required = true,
): ActionField {
  const options = async (action: ActionContext, values: FieldValues) =>
    (await toolsOf(action, vehicleOf(values))).filter((tool) => !tool.replaced_by_tool_id && keep(tool));
  const field = choiceField(
    key,
    label,
    prompt,
    async (action, scope) =>
      (await options(action, scope.values)).map((tool) => ({ value: tool.id, label: toolLabel(tool) })),
    required,
  );
  return {
    ...field,
    async parse(text, action, scope) {
      const chosen = await field.parse(text, action, scope);
      if (!("error" in chosen)) return chosen;
      const wanted = text.trim().toLowerCase().replace(/^the /, "").replace(/e?s$/, "");
      const found = (await options(action, scope.values)).filter(
        (tool) => tool.name.toLowerCase().replace(/e?s$/, "") === wanted,
      );
      return found.length === 1 ? { value: found[0]!.id, display: toolLabel(found[0]!) } : chosen;
    },
  };
}
const toolDate = dateField("recorded_on", "Recorded on", "On what date? Skip for today.", {
  notFuture: true,
  required: false,
  skipped: "Today",
});

export const toolAdd: ActionDefinition = {
  id: "fleet-vehicle.tool",
  mode: "step",
  record: "fleet-vehicle",
  noun: "vehicle",
  label: "Add a tool",
  done: "Tool added",
  verbs: ["add a tool to"],
  doing: "add a tool to it",
  from: ["active", "workshop"],
  example: "LE14-1000",
  permissions: vehiclePermissions,
  available: (sources) => Boolean(sources.fleet?.vehicles && sources.fleet.tools && sources.fleet.saveTool),
  fields: [
    textField("name", "Tool", "Which tool is kept in it, for example Jack?", toolShape.name, { required: true }),
    textField(
      "quantity",
      "Quantity",
      "How many? Skip for 1.",
      z
        .string()
        .trim()
        .regex(/^\d{1,3}$/, "Enter a whole number from 1 to 999.")
        .refine((value) => Number(value) >= 1, "Enter a whole number from 1 to 999."),
      { skipped: "1" },
    ),
    {
      ...toolField(
        "replaces",
        "Replaces",
        "Does it replace a damaged or destroyed tool? Choose it, or skip if it's an extra tool.",
        (tool) => tool.condition !== "good",
        false,
      ),
      skipped: "Nothing: an extra tool",
      // Asked only when a damaged or destroyed tool is waiting to be replaced.
      applies: (scope) => valueOf(scope.values, "_replaceable") !== "0",
    },
    toolDate,
    textField("notes", "Notes", "Any notes? Skip if none.", toolShape.notes, { hint: "Enter up to 1,000 characters." }),
  ],
  fresh: true,
  async load(action, identifier) {
    const vehicle = await findVehicle(action, identifier);
    if (!vehicle) return undefined;
    const replaceable = (await toolsOf(action, vehicle.id)).filter(
      (tool) => tool.condition !== "good" && !tool.replaced_by_tool_id,
    ).length;
    return { ...vehicleTarget(vehicle), record: { ...vehicle, replaceable } };
  },
  missing: missingVehicle,
  stateLabel: (state) => `is ${statusNames[state as FleetVehicle["status"]] ?? state}`,
  given: (target) => {
    const replaceable = String((target.record as { replaceable?: number }).replaceable ?? 0);
    return {
      _vehicle: { value: target.id, display: target.code },
      _replaceable: { value: replaceable, display: replaceable },
    };
  },
  async execute(action, values, key, target) {
    const input = fleetToolInputSchema.parse({
      company_id: action.company,
      name: values.name!.value,
      quantity: Number(valueOf(values, "quantity") ?? 1),
      condition: "good",
      replaces_tool_id: valueOf(values, "replaces") ?? null,
      recorded_on: valueOf(values, "recorded_on") ?? (await companyToday(action)),
      notes: valueOf(values, "notes") ?? "",
    });
    const saved = await fleet(action).saveTool!(action.context, target!.id, null, input, key, randomUUID());
    return { id: `${target!.id}/${saved.record.id}` };
  },
  readBack: toolReadBack,
  expect: (values) => ({
    tool_name: values.name!.value,
    tool_quantity: valueOf(values, "quantity") ?? "1",
    tool_condition: "good",
    tool_replaces: valueOf(values, "replaces") ?? "",
  }),
  notice: "A tool is part of the vehicle's kit: there is no approval step, and it is recorded in good condition.",
};

const conditionNames: Record<FleetTool["condition"], string> = {
  good: "Good",
  damaged: "Damaged",
  destroyed: "Destroyed",
};
export const toolCondition: ActionDefinition = {
  id: "fleet-vehicle.tool-condition",
  mode: "step",
  record: "fleet-vehicle",
  noun: "vehicle",
  label: "Record a tool's condition",
  done: "Tool updated",
  verbs: ["record a tool's condition in"],
  doing: "record a tool's condition in it",
  from: ["active", "workshop", "retired"],
  example: "LE14-1000",
  permissions: vehiclePermissions,
  available: (sources) => Boolean(sources.fleet?.vehicles && sources.fleet.tools && sources.fleet.saveTool),
  offer: (facts) => Number(facts.tools ?? 0) > 0,
  fields: [
    toolField("tool", "Tool", "Which tool?", () => true),
    choiceField("condition", "Condition", "What condition is it in now?", async (action, scope) => {
      const tool = (await toolsOf(action, vehicleOf(scope.values))).find(
        (entry) => entry.id === valueOf(scope.values, "tool"),
      );
      return fleetToolConditionSchema.options
        .filter((condition) => condition !== tool?.condition)
        .map((condition) => ({ value: condition, label: conditionNames[condition] }));
    }),
    textField("notes", "Notes", "What happened? Skip if you'd rather not say.", toolShape.notes, {
      hint: "Enter up to 1,000 characters.",
    }),
  ],
  fresh: true,
  async load(action, identifier) {
    const vehicle = await findVehicle(action, identifier);
    return vehicle ? vehicleTarget(vehicle) : undefined;
  },
  missing: missingVehicle,
  given: (target) => ({ _vehicle: { value: target.id, display: target.code } }),
  async ready(action, target) {
    return (await toolsOf(action, target.id)).some((tool) => !tool.replaced_by_tool_id)
      ? undefined
      : `No tools are recorded in ${target.code}. Ask "add a tool to ${target.code}" to record one.`;
  },
  async execute(action, values, key, target) {
    const tool = (await toolsOf(action, target!.id)).find((entry) => entry.id === values.tool!.value)!;
    const notes = valueOf(values, "notes");
    const input = fleetToolInputSchema.parse({
      company_id: action.company,
      name: tool.name,
      quantity: tool.quantity,
      condition: values.condition!.value,
      replaces_tool_id: tool.replaces_tool_id,
      recorded_on: tool.recorded_on,
      notes: notes ? (tool.notes ? `${tool.notes}\n${notes}` : notes).slice(0, 1000) : tool.notes,
      expected_version: tool.version,
    });
    await fleet(action).saveTool!(action.context, target!.id, tool.id, input, key, randomUUID());
    return { id: `${target!.id}/${tool.id}` };
  },
  readBack: toolReadBack,
  expect: (values) => ({ tool_condition: values.condition!.value }),
  notice:
    'A damaged or destroyed tool stays on record until it is replaced: ask "add a tool to …" and choose it as the one replaced. A replaced tool can\'t return to good condition.',
};

// ——— Drivers (private) ———

export async function findDriver(action: ActionContext, identifier: string): Promise<FleetDriver | undefined> {
  const wanted = identifier
    .trim()
    .replace(/^["“']|["”']$/g, "")
    .replace(/^(?:the )?driver /i, "");
  const { items } = await fleet(action).drivers!(action.context, query(action, wanted));
  const lower = wanted.toLowerCase();
  const exact = items.filter(
    (driver) =>
      driver.code.toLowerCase() === lower ||
      driver.employee_number.toLowerCase() === lower ||
      driver.employee_name.toLowerCase() === lower,
  );
  return exact.length === 1 ? exact[0] : items.length === 1 ? items[0] : undefined;
}
function driverTarget(driver: FleetDriver): ActionTarget {
  return {
    id: driver.id,
    code: driver.code,
    name: driver.employee_name,
    version: driver.version,
    state: driver.status,
    record: driver,
    values: {
      licence_number: { value: driver.licence_number, display: driver.licence_number },
      licence_class: { value: driver.licence_class, display: driver.licence_class },
      licence_expires_on: { value: driver.licence_expires_on, display: readableDate(driver.licence_expires_on) },
      notes: { value: driver.notes, display: driver.notes || "None" },
    },
    facts: [
      { field: "Driver", value: `${driver.code} · ${driver.employee_name}` },
      { field: "Licence", value: `${driver.licence_class}, expires ${readableDate(driver.licence_expires_on)}` },
      { field: "Vehicle", value: driver.assigned_vehicle_registration ?? "None" },
      { field: "Status", value: capital(driver.status) },
    ],
  };
}
async function saveDriver(action: ActionContext, target: ActionTarget, changes: Record<string, unknown>, key: string) {
  const driver = target.record as FleetDriver;
  await fleet(action).saveDriver(
    action.context,
    target.id,
    fleetDriverInputSchema.parse({
      company_id: action.company,
      employee_id: driver.employee_id,
      licence_number: driver.licence_number,
      licence_class: driver.licence_class,
      licence_expires_on: driver.licence_expires_on,
      status: driver.status,
      notes: driver.notes,
      expected_version: target.version,
      ...changes,
    }),
    key,
    randomUUID(),
  );
  return { id: target.id };
}
async function driverReadBack(action: ActionContext, id: string): Promise<ReadBack> {
  const driver = await fleet(action).getDriver(action.context, action.company, id);
  return {
    name: driver.employee_name,
    evidence: {
      source: "fleet-driver",
      record_id: driver.id,
      label: driver.code,
      detail: `${capital(driver.status)} · ${driver.employee_name} · ${driver.licence_class} licence, expires ${readableDate(driver.licence_expires_on)}`,
    },
    facts: {
      state: driver.status,
      licence_number: driver.licence_number,
      licence_class: driver.licence_class,
      licence_expires_on: driver.licence_expires_on,
      notes: driver.notes,
    },
  };
}
const driverPermissions = ["fleet.driver.read", "fleet.driver.update"] as const;
const driversReadable = (sources: ActionContext["sources"]) => Boolean(sources.fleet?.drivers);
const missingDriver = (identifier: string) =>
  `I couldn't find exactly one driver "${identifier.trim()}". Name them by their driver code, such as DRV-001, or employee number.`;

export const driverUpdate: ActionDefinition = {
  id: "fleet-driver.update",
  mode: "update",
  record: "fleet-driver",
  noun: "driver",
  label: "Change driver",
  permissions: driverPermissions,
  private: true,
  available: driversReadable,
  fields: driverCreate.fields.filter((field) => field.key !== "employee_id") as ActionField[],
  async load(action, identifier) {
    const driver = await findDriver(action, identifier);
    return driver ? driverTarget(driver) : undefined;
  },
  missing: missingDriver,
  async execute(action, values, key, target) {
    const changes = Object.fromEntries(
      Object.entries(values)
        .filter(([, value]) => value)
        .map(([name, value]) => [name, value!.value]),
    );
    return saveDriver(action, target!, changes, key);
  },
  readBack: driverReadBack,
  expect: (values) => Object.fromEntries(Object.entries(values).map(([name, value]) => [name, value?.value ?? ""])),
  notice: "There is no approval step: the change applies as soon as it is saved. A driver keeps their HR employee.",
};

function driverStatusStep(active: boolean): ActionDefinition {
  return {
    id: active ? "fleet-driver.reactivate" : "fleet-driver.deactivate",
    mode: "step",
    record: "fleet-driver",
    noun: "driver",
    label: active ? "Reactivate" : "Deactivate",
    done: active ? "Reactivated" : "Deactivated",
    verbs: [active ? "reactivate" : "deactivate"],
    from: [active ? "inactive" : "active"],
    example: "DRV-001",
    permissions: driverPermissions,
    private: true,
    available: driversReadable,
    fields: [],
    fresh: true,
    async load(action, identifier) {
      const driver = await findDriver(action, identifier);
      return driver ? driverTarget(driver) : undefined;
    },
    missing: missingDriver,
    stateLabel: (state) => `is ${state}`,
    async ready(_action, target) {
      const driver = target.record as FleetDriver;
      if (!active && driver.assigned_vehicle_registration)
        return `${driver.code} drives ${driver.assigned_vehicle_registration}, and an inactive driver has no vehicle. Remove them from it first: ask "remove the driver from ${driver.assigned_vehicle_registration}".`;
      if (active && !["active", "probation", "confirmed"].includes(driver.employee_status))
        return `${driver.code}'s HR employee record is ${driver.employee_status.replace(/_/g, " ")}, so they can't drive for the company again.`;
      return undefined;
    },
    async execute(action, _values, key, target) {
      return saveDriver(action, target!, { status: active ? "active" : "inactive" }, key);
    },
    readBack: driverReadBack,
    expect: () => ({ state: active ? "active" : "inactive" }),
    notice: active
      ? "They can be assigned to a vehicle again."
      : "They are no longer offered as a driver for vehicles or fuel entries. Their history stays.",
  };
}
export const driverDeactivate = driverStatusStep(false);
export const driverReactivate = driverStatusStep(true);

export const fleetStepActions: readonly ActionDefinition[] = [
  vehicleUpdate,
  vehicleWorkshop,
  vehicleReturn,
  vehicleRetire,
  vehicleAssign,
  vehicleUnassign,
  toolAdd,
  toolCondition,
  driverUpdate,
  driverDeactivate,
  driverReactivate,
];

// ——— What people ask ———

const lead = String.raw`^(?:please |can you |could you |i want to |i need to |i'd like to |let'?s )?`;
/** A vehicle: "vehicle LEA-123", "VEH-001", or a registration with a digit before its hyphen (LE14-1000). */
const vehicle = String.raw`(?:the )?(?:(?:vehicle|car|van|pickup|truck|bike) ([a-z0-9][a-z0-9 -]{1,19}?)|(veh-\d{1,6}|[a-z]{1,4}\d{1,4}-\d{1,5}))`;
const end = String.raw`[.!?]?$`;
const at = (pattern: string) => new RegExp(String.raw`${lead}${pattern}${end}`, "i");

const retire = at(String.raw`(?:retire|decommission|scrap) ${vehicle}`);
const workshop = [
  at(String.raw`(?:send|move|put|take|book) ${vehicle} (?:in)?to (?:the )?(?:workshop|garage|repair shop)`),
  at(String.raw`(?:send|move|put) (?:in)?to (?:the )?workshop ${vehicle}`),
  at(String.raw`(?:mark )?${vehicle} (?:is |as )?(?:in|at) (?:the )?workshop`),
];
const back = [
  at(String.raw`(?:return|bring|put) ${vehicle} (?:back )?(?:to|into|in) (?:service|use)`),
  at(String.raw`return to service ${vehicle}`),
  at(String.raw`${vehicle} is back(?: (?:from the workshop|in service))?`),
  at(String.raw`(?:reactivate|activate|un-?retire) ${vehicle}`),
];
/** "another driver", "someone else": no driver named, so the chat asks which. */
const anyDriver =
  /^(?:(?:a|an|another|a new|a different|some|any|the next) (?:other )?(?:driver|one|person)|someone(?: else)?|somebody(?: else)?)$/i;
const assign = [
  at(String.raw`(?:re)?assign (?:a |the |another |a new )?driver (?:to|for) ${vehicle}(?: (?:to|as) (.+?))?`),
  at(String.raw`(?:change|replace|switch) the driver (?:of|on|for) ${vehicle}(?: to (.+?))?`),
  at(String.raw`(?:re)?assign (?!(?:a|the|another|a new) driver\b)(.+?) to ${vehicle}`),
  at(String.raw`reassign ${vehicle}(?: to (.+?))?`),
  at(String.raw`give ${vehicle} (?:a |the )?driver(?: (.+?))?`),
];
const unassign = [
  at(String.raw`(?:remove|unassign|take|free) (?:the )?driver (?:from|off|of) ${vehicle}`),
  at(String.raw`unassign ${vehicle}`),
];
const addTool = at(
  String.raw`(?:add|record|put|keep) (?:(?:a|an|another|one|the) |(\d{1,3}) )?(?:new )?(?:tool|(.+?)) (?:to|in|into|for) ${vehicle}`,
);
const replaceTool = at(String.raw`replace (?:the )?(.+?) (?:in|of|on) ${vehicle}`);
const toolState = [
  at(
    String.raw`(?:mark|record|set) (?:the )?(.+?) (?:in|of|on) ${vehicle} as (good|damaged|destroyed|broken|lost|repaired|fixed)`,
  ),
  at(String.raw`(?:the )?(.+?) (?:in|of|on) ${vehicle} (?:is|was|got) (damaged|destroyed|broken|lost|repaired|fixed)`),
  at(String.raw`(?:record a tool's condition in|update (?:a |the )?tools? (?:in|of|on)) ${vehicle}`),
];
const detailKeys: readonly (readonly [RegExp, string])[] = [
  [/^(?:registration|registration (?:no|number)|number plate|plate)$/, "registration_no"],
  [/^(?:make|model|make and model)$/, "make_model"],
  [/^(?:category|type|kind)$/, "category"],
  [/^ownership$/, "ownership"],
  [/^fuel(?: type)?$/, "fuel_type"],
  [/^(?:opening )?odometer(?: reading)?$|^(?:mileage|km|kms|kilomet(?:er|re)s)$/, "opening_odometer"],
  [/^asset (?:no|number)$/, "asset_number"],
  [/^notes?$/, "notes"],
];
const editVehicle = at(String.raw`(?:edit|update|change|modify|correct) (?:the )?(?:details of )?${vehicle}`);
const editDetail = at(
  String.raw`(?:change|update|set|correct) (?:the )?([a-z ]+?) (?:of|on|for) ${vehicle}(?: to (.+?))?`,
);
const driverRef = String.raw`(?:(?:the )?(?:driver )?(drv-\d{1,6})|(?:the )?driver ([a-z][a-z .'-]{1,60}?))`;
const driverStatus = at(
  String.raw`(deactivate|inactivate|disable|reactivate|re-activate|activate|enable) ${driverRef}`,
);
const editDriver = at(String.raw`(?:edit|update|change|modify|correct) ${driverRef}`);
const licence = at(
  String.raw`(?:renew|update|change|correct|extend|set) (?:the )?licen[cs]e( (?:number|no|class|expiry(?: date)?|expiry))? (?:of|for) ${driverRef}(?: to (.+?))?`,
);

const vehicleId = (match: RegExpExecArray, from: number) => (match[from] ?? match[from + 1])!.trim();
const named = (definition: ActionDefinition, identifier: string, fields?: Record<string, string>) => ({
  definition,
  request: { identifier, ...(fields && Object.keys(fields).length ? { fields } : {}) } as ActionRequest,
});
const conditionOf = (word: string) =>
  /^(?:repaired|fixed|good)$/i.test(word) ? "good" : /^(?:destroyed|lost)$/i.test(word) ? "destroyed" : "damaged";

/**
 * Fleet changes asked for in a sentence: "retire LE14-1000", "send VEH-001 to the workshop",
 * "assign DRV-005 to LE14-1000", "remove the driver from LE14-1000", "add a jack to LE14-1000",
 * "mark the jack in LE14-1000 as damaged", "change the make and model of LE14-1000 to Toyota Yaris",
 * "renew the licence of DRV-001", "deactivate driver DRV-002".
 */
export function matchFleetStepRequest(
  question: string,
): { definition: ActionDefinition; request: ActionRequest } | undefined {
  const text = question.trim().replace(/\s+/g, " ");
  let match: RegExpExecArray | null;
  if ((match = retire.exec(text))) return named(vehicleRetire, vehicleId(match, 1));
  for (const pattern of workshop) if ((match = pattern.exec(text))) return named(vehicleWorkshop, vehicleId(match, 1));
  for (const pattern of back) if ((match = pattern.exec(text))) return named(vehicleReturn, vehicleId(match, 1));
  for (const pattern of unassign) if ((match = pattern.exec(text))) return named(vehicleUnassign, vehicleId(match, 1));
  for (const [index, pattern] of assign.entries())
    if ((match = pattern.exec(text))) {
      // "assign DRV-005 to LE14-1000": the driver comes first.
      if (index === 2) return named(vehicleAssign, vehicleId(match, 2), { driver: match[1]!.trim() });
      const driver = match[3]?.trim();
      return named(vehicleAssign, vehicleId(match, 1), driver && !anyDriver.test(driver) ? { driver } : undefined);
    }
  for (const [index, pattern] of toolState.entries())
    if ((match = pattern.exec(text))) {
      if (index === 2) return named(toolCondition, vehicleId(match, 1));
      return named(toolCondition, vehicleId(match, 2), { tool: match[1]!.trim(), condition: conditionOf(match[4]!) });
    }
  if ((match = replaceTool.exec(text)))
    return named(toolAdd, vehicleId(match, 2), { name: match[1]!.trim(), replaces: match[1]!.trim() });
  if ((match = addTool.exec(text))) {
    const name = match[2]?.trim();
    // "Add a vehicle to the fleet" is a new vehicle, not a tool.
    if (name && /^(?:vehicles?|cars?|vans?|drivers?|fuel|maintenance)\b/i.test(name)) return undefined;
    return named(toolAdd, vehicleId(match, 3), {
      ...(name ? { name } : {}),
      ...(match[1] ? { quantity: match[1] } : {}),
    });
  }
  if ((match = driverStatus.exec(text))) {
    const reactivate = /^(?:reactivate|re-activate|activate|enable)$/i.test(match[1]!);
    return named(reactivate ? driverReactivate : driverDeactivate, (match[2] ?? match[3])!.trim());
  }
  if ((match = licence.exec(text))) {
    const part = match[1]?.trim().toLowerCase() ?? "";
    const key = /class/.test(part) ? "licence_class" : /number|no/.test(part) ? "licence_number" : "licence_expires_on";
    return named(driverUpdate, (match[2] ?? match[3])!.trim(), match[4] ? { [key]: match[4] } : undefined);
  }
  if ((match = editDriver.exec(text))) return named(driverUpdate, (match[1] ?? match[2])!.trim());
  if ((match = editDetail.exec(text))) {
    const key = detailKeys.find(([pattern]) => pattern.test(match![1]!.trim().toLowerCase()))?.[1];
    if (key) return named(vehicleUpdate, vehicleId(match, 2), match[4] ? { [key]: match[4] } : undefined);
  }
  if ((match = editVehicle.exec(text))) return named(vehicleUpdate, vehicleId(match, 1));
  return undefined;
}
