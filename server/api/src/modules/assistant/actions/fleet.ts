import { randomUUID } from "node:crypto";
import {
  fleetDriverInputSchema,
  fleetFuelEntryInputSchema,
  fleetFuelTypeSchema,
  fleetLookupQuerySchema,
  fleetMaintenanceInputSchema,
  fleetVehicleInputSchema,
  productLookupQuerySchema,
  warehouseInputSchema,
} from "@nexora/contracts";
import type { z } from "zod";
import {
  amountField,
  choiceField,
  dateField,
  money,
  recordField,
  sameAmount,
  sum,
  textField,
  times,
  valueOf,
  type ActionContext,
  type ActionDefinition,
  type ActionField,
  type FieldScope,
  type ReadBack,
  type RecordChoice,
} from "./fields.js";

/**
 * Fleet records and warehouses (assistant plan, Phase 7, wave D). None of these has
 * an approval step: they are in use as soon as they are saved, and fuel and
 * maintenance entries cannot be edited afterwards, so the summary says so first.
 */
type LookupKind = "vehicle" | "driver" | "employee" | "supplier";

async function lookup(action: ActionContext, kind: LookupKind, search: string) {
  return (
    await action.sources.fleet!.lookups(
      action.context,
      fleetLookupQuerySchema.parse({ company_id: action.company, kind, search, limit: 25 }),
    )
  ).items;
}

/** Vehicles in use, with the last odometer reading (the lookup's detail ends "· 12,345.0 km"). */
async function vehicles(action: ActionContext, search: string): Promise<RecordChoice[]> {
  return (await lookup(action, "vehicle", search)).map((vehicle) => {
    const odometer = /([\d.,]+) km$/.exec(vehicle.detail)?.[1]?.replace(/,/g, "") ?? "";
    return {
      value: vehicle.id,
      code: vehicle.code,
      name: vehicle.name,
      label: `${vehicle.code} · ${vehicle.name}${odometer ? ` (${money(odometer)} km)` : ""}`,
      meta: { odometer, registration: vehicle.code },
    };
  });
}

/** Active, unblocked suppliers; the lookup's contact detail is not shown. */
async function suppliers(action: ActionContext, search: string): Promise<RecordChoice[]> {
  return (await lookup(action, "supplier", search)).map((supplier) => ({
    value: supplier.id,
    code: supplier.code,
    name: supplier.name,
    label: `${supplier.code} · ${supplier.name}`,
  }));
}

/** A reading such as "12,345 km" or "40 litres", checked by the module's schema for it. */
function measureField(
  key: string,
  label: string,
  prompt: string,
  schema: z.ZodType,
  unit: string,
  options: { required?: boolean; above?: (scope: FieldScope) => string | undefined } = {},
): ActionField {
  return {
    key,
    label,
    prompt,
    required: options.required ?? true,
    async parse(text, _action, scope) {
      const value = text
        .trim()
        .replace(/(?<=\d),(?=\d{3}\b)/g, "")
        .replace(/\s*(?:km|kms|kilomet(?:er|re)s?|l|ltrs?|lit(?:er|re)s?)\.?$/i, "");
      if (!schema.safeParse(value).success || !/^\d+(?:\.\d+)?$/.test(value))
        return { error: `Enter the ${label.toLowerCase()} as a number, such as ${unit === "km" ? "45,210" : "40.5"}.` };
      const floor = options.above?.(scope);
      if (floor && Number(value) <= Number(floor))
        return { error: `The odometer must be higher than the last reading, ${money(floor)} km.` };
      return { value, display: `${money(value)} ${unit}` };
    },
  };
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const vehicleField = recordField("vehicle", "Vehicle", "Which vehicle? Type its registration number.", vehicles, {
  noun: "vehicle in use",
});
const money2 = fleetFuelEntryInputSchema.shape.rate;

// ——— Vehicles ———

export const vehicleCreate: ActionDefinition = {
  id: "fleet-vehicle.create",
  mode: "create",
  noun: "vehicle",
  label: "New vehicle",
  permissions: ["fleet.vehicle.create", "fleet.vehicle.read"],
  available: (sources) => Boolean(sources.fleet),
  fields: [
    textField(
      "registration_no",
      "Registration",
      "What is its registration number?",
      fleetVehicleInputSchema.shape.registration_no,
      {
        required: true,
        hint: "Use letters, numbers, spaces or hyphens (up to 20), such as LEA-1234.",
      },
    ),
    textField(
      "make_model",
      "Make and model",
      "What make and model is it, for example Suzuki Ravi?",
      fleetVehicleInputSchema.shape.make_model,
      {
        required: true,
      },
    ),
    {
      ...textField("category", "Category", "What kind of vehicle is it?", fleetVehicleInputSchema.shape.category, {
        required: true,
      }),
      async choices() {
        return ["Car", "Van", "Pickup", "Truck", "Motorcycle"].map((label) => ({ label, value: label }));
      },
    },
    choiceField("ownership", "Ownership", "Is it owned or leased?", async () => [
      { label: "Owned", value: "owned" },
      { label: "Leased", value: "leased" },
    ]),
    choiceField("fuel_type", "Fuel", "What fuel does it use?", async () =>
      fleetFuelTypeSchema.options.map((value) => ({ label: value === "cng" ? "CNG" : capital(value), value })),
    ),
    measureField(
      "opening_odometer",
      "Odometer",
      "What does the odometer read now?",
      fleetVehicleInputSchema.shape.opening_odometer,
      "km",
    ),
  ],
  async execute(action, values, key) {
    const input = fleetVehicleInputSchema.parse({
      company_id: action.company,
      registration_no: valueOf(values, "registration_no"),
      make_model: valueOf(values, "make_model"),
      category: valueOf(values, "category"),
      ownership: valueOf(values, "ownership"),
      fuel_type: valueOf(values, "fuel_type"),
      opening_odometer: valueOf(values, "opening_odometer"),
    });
    return (await action.sources.fleet!.saveVehicle(action.context, null, input, key, randomUUID())).record;
  },
  async readBack(action, id): Promise<ReadBack> {
    const vehicle = await action.sources.fleet!.getVehicle(action.context, action.company, id);
    return {
      name: `${vehicle.registration_no} ${vehicle.make_model}`,
      evidence: {
        source: "fleet-vehicle",
        record_id: vehicle.id,
        label: vehicle.code,
        detail: `${capital(vehicle.status)} · ${vehicle.registration_no} · ${vehicle.make_model}`,
      },
      facts: { registration: vehicle.registration_no, odometer: vehicle.opening_odometer },
    };
  },
  expect: (values) => ({
    registration: valueOf(values, "registration_no")!,
    odometer: valueOf(values, "opening_odometer")!,
  }),
  notice: "There is no approval step: the vehicle is in use as soon as it is saved.",
  nextStep: "You can assign a driver to it in Fleet › Vehicles.",
};

// ——— Drivers (personal data: never sent to Gemini) ———

export const driverCreate: ActionDefinition = {
  id: "fleet-driver.create",
  mode: "create",
  noun: "driver",
  label: "New driver",
  permissions: ["fleet.driver.create", "fleet.driver.read"],
  private: true,
  available: (sources) => Boolean(sources.fleet),
  fields: [
    recordField(
      "employee_id",
      "Employee",
      "Which employee is the driver? Type their employee number or name.",
      async (action, search) =>
        (await lookup(action, "employee", search)).map((employee) => ({
          value: employee.id,
          code: employee.code,
          name: employee.name,
          label: `${employee.code} · ${employee.name}`,
        })),
      { noun: "current employee who is not yet a driver" },
    ),
    textField(
      "licence_number",
      "Licence number",
      "What is their driving licence number?",
      fleetDriverInputSchema.shape.licence_number,
      {
        required: true,
      },
    ),
    {
      ...textField(
        "licence_class",
        "Licence class",
        "What class is the licence?",
        fleetDriverInputSchema.shape.licence_class,
        {
          required: true,
        },
      ),
      async choices() {
        return ["LTV", "HTV", "Motorcycle"].map((label) => ({ label, value: label }));
      },
    },
    dateField("licence_expires_on", "Licence expires", "When does the licence expire?"),
  ],
  async execute(action, values, key) {
    const input = fleetDriverInputSchema.parse({
      company_id: action.company,
      employee_id: valueOf(values, "employee_id"),
      licence_number: valueOf(values, "licence_number"),
      licence_class: valueOf(values, "licence_class"),
      licence_expires_on: valueOf(values, "licence_expires_on"),
    });
    return (await action.sources.fleet!.saveDriver(action.context, null, input, key, randomUUID())).record;
  },
  async readBack(action, id): Promise<ReadBack> {
    const driver = await action.sources.fleet!.getDriver(action.context, action.company, id);
    return {
      name: driver.employee_name,
      evidence: {
        source: "fleet-driver",
        record_id: driver.id,
        label: driver.code,
        detail: `${capital(driver.status)} · ${driver.employee_name} · ${driver.licence_class}`,
      },
      facts: { employee: driver.employee_id, licence: driver.licence_number },
    };
  },
  expect: (values) => ({ employee: valueOf(values, "employee_id")!, licence: valueOf(values, "licence_number")! }),
  notice: "There is no approval step: the driver can be assigned to a vehicle as soon as it is saved.",
  nextStep: "You can assign them to a vehicle in Fleet › Vehicles.",
};

// ——— Fuel entries ———

const fuelAmount = (values: Parameters<NonNullable<ActionDefinition["totals"]>>[0]) =>
  times(valueOf(values, "litres") ?? "0", valueOf(values, "rate") ?? "0");

export const fuelCreate: ActionDefinition = {
  id: "fleet-fuel.create",
  mode: "create",
  noun: "fuel entry",
  label: "New fuel entry",
  permissions: ["fleet.fuel.create", "fleet.fuel.read", "fleet.vehicle.read"],
  available: (sources) => Boolean(sources.fleet),
  fields: [
    vehicleField,
    dateField("entry_date", "Date", "When was it filled?", { notFuture: true }),
    measureField(
      "odometer",
      "Odometer",
      "What did the odometer read?",
      fleetFuelEntryInputSchema.shape.odometer,
      "km",
      {
        above: (scope) => scope.values.vehicle?.meta?.odometer || undefined,
      },
    ),
    measureField("litres", "Litres", "How many litres?", fleetFuelEntryInputSchema.shape.litres, "litres"),
    amountField("rate", "Rate per litre", "What was the price per litre?", money2),
    recordField(
      "supplier_id",
      "Supplier",
      "Which fuel supplier? Skip if it was paid in cash.",
      (action, search) => suppliers(action, search),
      {
        noun: "supplier",
        required: false,
      },
    ),
    textField(
      "supplier_invoice_ref",
      "Invoice",
      "What is the supplier's invoice or slip number? Skip if none.",
      fleetFuelEntryInputSchema.shape.supplier_invoice_ref,
      {
        applies: (scope) => Boolean(scope.values.supplier_id),
      },
    ),
  ],
  totals: (values) => [{ field: "Amount", value: money(fuelAmount(values)) }],
  async execute(action, values, key) {
    const input = fleetFuelEntryInputSchema.parse({
      company_id: action.company,
      vehicle_id: valueOf(values, "vehicle"),
      entry_date: valueOf(values, "entry_date"),
      odometer: valueOf(values, "odometer"),
      litres: valueOf(values, "litres"),
      rate: valueOf(values, "rate"),
      ...(values.supplier_id ? { supplier_id: values.supplier_id.value } : {}),
      ...(values.supplier_invoice_ref ? { supplier_invoice_ref: values.supplier_invoice_ref.value } : {}),
    });
    return (await action.sources.fleet!.createFuel(action.context, input, key, randomUUID())).record;
  },
  async readBack(action, id): Promise<ReadBack> {
    const entry = await action.sources.fleet!.getFuel(action.context, action.company, id);
    return {
      name: `for ${entry.vehicle_registration} (${money(entry.litres)} litres, ${money(entry.amount)}, ${money(entry.km_per_litre)} km per litre)`,
      evidence: {
        source: "fleet-fuel",
        record_id: entry.id,
        label: entry.code,
        detail: `${entry.vehicle_registration} · ${money(entry.litres)} litres · ${money(entry.amount)}`,
      },
      facts: { odometer: entry.odometer, litres: entry.litres, amount: entry.amount },
    };
  },
  expect: (values) => ({
    odometer: valueOf(values, "odometer")!,
    litres: valueOf(values, "litres")!,
    amount: fuelAmount(values),
  }),
  notice: "Fuel entries can't be edited after they are saved.",
};

// ——— Maintenance entries ———

const maintenanceTotal = (values: Parameters<NonNullable<ActionDefinition["totals"]>>[0]) =>
  sum([valueOf(values, "labour_amount") ?? "0", valueOf(values, "parts_amount") ?? "0"]);
const outside = (scope: FieldScope) => scope.values.is_external?.value === "true";

export const maintenanceCreate: ActionDefinition = {
  id: "fleet-maintenance.create",
  mode: "create",
  noun: "maintenance entry",
  label: "New maintenance entry",
  permissions: ["fleet.maintenance.create", "fleet.maintenance.read", "fleet.vehicle.read"],
  available: (sources) => Boolean(sources.fleet),
  fields: [
    vehicleField,
    dateField("entry_date", "Date", "When was the work done?", { notFuture: true }),
    textField(
      "work_description",
      "Work done",
      "What work was done?",
      fleetMaintenanceInputSchema.shape.work_description,
      {
        required: true,
        hint: "Describe the work in 3 to 2,000 characters.",
      },
    ),
    choiceField("is_external", "Done by", "Was it done in-house or at an outside workshop?", async () => [
      { label: "In-house", value: "false" },
      { label: "Outside workshop", value: "true" },
    ]),
    recordField(
      "supplier_id",
      "Workshop",
      "Which workshop did the work?",
      (action, search) => suppliers(action, search),
      {
        noun: "workshop supplier",
        applies: outside,
      },
    ),
    amountField("labour_amount", "Labour", "What was the labour cost? Skip if none.", money2, { required: false }),
    amountField("parts_amount", "Parts", "What did the parts cost? Skip if none.", money2, { required: false }),
    textField(
      "supplier_invoice_ref",
      "Invoice",
      "What is the workshop's invoice number? Skip if none.",
      fleetFuelEntryInputSchema.shape.supplier_invoice_ref,
      {
        applies: outside,
      },
    ),
  ],
  problem(values) {
    return values.labour_amount !== undefined &&
      values.parts_amount !== undefined &&
      sameAmount(maintenanceTotal(values), "0")
      ? "Enter the labour or parts cost; they can't both be zero."
      : undefined;
  },
  totals: (values) => [{ field: "Total", value: money(maintenanceTotal(values)) }],
  async execute(action, values, key) {
    const external = valueOf(values, "is_external") === "true";
    const input = fleetMaintenanceInputSchema.parse({
      company_id: action.company,
      vehicle_id: valueOf(values, "vehicle")!,
      entry_date: valueOf(values, "entry_date")!,
      work_description: valueOf(values, "work_description")!,
      labour_amount: valueOf(values, "labour_amount") ?? "0",
      parts_amount: valueOf(values, "parts_amount") ?? "0",
      is_external: external,
      supplier_id: external ? (valueOf(values, "supplier_id") ?? null) : null,
      ...(external && values.supplier_invoice_ref ? { supplier_invoice_ref: values.supplier_invoice_ref.value } : {}),
    });
    return (await action.sources.fleet!.createMaintenance(action.context, input, key, randomUUID())).record;
  },
  async readBack(action, id): Promise<ReadBack> {
    const entry = await action.sources.fleet!.getMaintenance(action.context, action.company, id);
    return {
      name: `for ${entry.vehicle_registration} (${money(entry.total_amount)})`,
      evidence: {
        source: "fleet-maintenance",
        record_id: entry.id,
        label: entry.code,
        detail: `${entry.vehicle_registration} · ${entry.work_description} · ${money(entry.total_amount)}`,
      },
      facts: { total: entry.total_amount },
    };
  },
  expect: (values) => ({ total: maintenanceTotal(values) }),
  notice: "Maintenance entries can't be edited after they are saved.",
};

// ——— Warehouses (contact details are personal data: never sent to Gemini) ———

const warehouseShape = warehouseInputSchema.shape;

export const warehouseCreate: ActionDefinition = {
  id: "warehouse.create",
  mode: "create",
  noun: "warehouse",
  label: "New warehouse",
  permissions: ["inventory.bin.create", "inventory.bin.read"],
  private: true,
  available: (sources) => Boolean(sources.warehouses),
  fields: [
    textField("name", "Name", "What is the warehouse called?", warehouseShape.name, { required: true }),
    recordField(
      "location_id",
      "Location",
      "Which location is it at? Skip to set it later.",
      async (action, search) =>
        (
          await action.sources.warehouses!.lookups(
            action.context,
            productLookupQuerySchema.parse({
              company_id: action.company,
              kind: "location",
              surface: "warehouses",
              search,
              limit: 25,
            }),
          )
        ).items.map((location) => ({
          value: location.id,
          code: location.code,
          name: location.name,
          label: `${location.code} · ${location.name}`,
        })),
      { noun: "location", required: false },
    ),
    textField("address", "Address", "What is its address? Skip if you'd rather not.", warehouseShape.address),
    textField("contact_name", "Contact", "Who is the contact person there? Skip if none.", warehouseShape.contact_name),
    textField("phone", "Phone", "What is its phone number? Skip if none.", warehouseShape.phone),
  ],
  async execute(action, values, key) {
    const optional = (field: string) => (values[field] ? { [field]: values[field]!.value } : {});
    const input = warehouseInputSchema.parse({
      company_id: action.company,
      name: valueOf(values, "name"),
      ...optional("location_id"),
      ...optional("address"),
      ...optional("contact_name"),
      ...optional("phone"),
    });
    return (await action.sources.warehouses!.saveWarehouse(action.context, null, input, key, randomUUID())).record;
  },
  async readBack(action, id): Promise<ReadBack> {
    const warehouse = await action.sources.warehouses!.getWarehouse(action.context, action.company, id);
    return {
      name: warehouse.name,
      evidence: {
        source: "warehouse",
        record_id: warehouse.id,
        label: warehouse.code,
        detail: `${capital(warehouse.status)} · ${warehouse.name}${warehouse.location_name ? ` · ${warehouse.location_name}` : ""}`,
      },
      facts: { name: warehouse.name, status: warehouse.status },
    };
  },
  expect: (values) => ({ name: valueOf(values, "name")!, status: "active" }),
  notice: "There is no approval step: the warehouse can receive stock as soon as it is saved.",
};

export const fleetActions: readonly ActionDefinition[] = [
  vehicleCreate,
  driverCreate,
  fuelCreate,
  maintenanceCreate,
  warehouseCreate,
];
