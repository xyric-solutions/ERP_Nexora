import { describe, expect, it, vi } from "vitest";
import type { AssistantAnswer } from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import { answerFleetQuestion, isFleetQuestion } from "../../server/api/src/modules/assistant/fleet-questions.js";
import type { AssistantSources } from "../../server/api/src/modules/assistant/records.js";

/**
 * Phase FL (FL1): fleet questions. One vehicle; vehicles by status, fuel, ownership, category, make or
 * driver; rankings; fuel efficiency (D18); maintenance spend and what its billing status means (D18);
 * running costs; tools; drivers' licences. Rule-based: drivers are people, nothing goes to Gemini.
 */
const company = "company-a";
const context = {
  tenantId: "tenant-a",
  actor: { tenantId: "tenant-a", userId: "user-a", displayName: "User A", permissions: [] },
} as unknown as BankingActorContext;

const vehicle = (n: number, overrides: Record<string, unknown> = {}) => ({
  id: `veh-${n}`,
  company_id: company,
  code: `VEH-00${n}`,
  registration_no: `LE1${n}-100${n}`,
  asset_number: "",
  make_model: n === 1 ? "Toyota Corolla" : n === 2 ? "Suzuki Bolan" : "Honda City",
  category: n === 2 ? "Van" : "Car",
  ownership: "owned",
  fuel_type: n === 3 ? "petrol" : "diesel",
  opening_odometer: "10000.0",
  current_odometer: n === 1 ? "30977.0" : n === 2 ? "45000.0" : "10000.0",
  status: "active",
  current_driver_id: n === 1 ? "drv-1" : null,
  current_driver_name: n === 1 ? "Driver One" : null,
  tool_count: n === 2 ? 2 : 0,
  average_km_per_litre: null,
  notes: "",
  version: 1,
  created_at: "2025-07-01T00:00:00Z",
  updated_at: "2025-07-01T00:00:00Z",
  ...overrides,
});
const driver = (n: number, expires: string, overrides: Record<string, unknown> = {}) => ({
  id: `drv-${n}`,
  company_id: company,
  code: `DRV-00${n}`,
  employee_id: `emp-${n}`,
  employee_number: `EMP-00${n}`,
  employee_name: `Driver ${["One", "Two", "Three"][n - 1]}`,
  employee_status: "active",
  designation: null,
  payment_route: null,
  licence_number: `L-${n}`,
  licence_class: "LTV",
  licence_expires_on: expires,
  status: "active",
  assigned_vehicle_id: n === 1 ? "veh-1" : null,
  assigned_vehicle_registration: n === 1 ? "LE11-1001" : null,
  notes: "",
  version: 1,
  created_at: "",
  updated_at: "",
  ...overrides,
});
const maintenance = (
  n: number,
  vehicleId: string,
  date: string,
  total: string,
  overrides: Record<string, unknown> = {},
) => ({
  id: `mnt-${n}`,
  company_id: company,
  code: `MNT-000${n}`,
  vehicle_id: vehicleId,
  vehicle_registration: vehicleId === "veh-1" ? "LE11-1001" : "LE12-1002",
  entry_date: date,
  odometer: null,
  work_description: "Oil change",
  labour_amount: "1000.00",
  parts_amount: String(Number(total) - 1000),
  total_amount: total,
  is_external: false,
  supplier_id: null,
  supplier_name: null,
  supplier_invoice_ref: "",
  billing_status: "not_applicable",
  version: 1,
  created_at: "",
  ...overrides,
});
const fuel = (
  n: number,
  vehicleId: string,
  date: string,
  amount: string,
  litres: string,
  from: string,
  to: string,
) => ({
  id: `fue-${n}`,
  company_id: company,
  code: `FUE-000${n}`,
  vehicle_id: vehicleId,
  vehicle_registration: vehicleId === "veh-1" ? "LE11-1001" : "LE12-1002",
  driver_id: null,
  driver_name: null,
  entry_date: date,
  previous_odometer: from,
  odometer: to,
  distance: String(Number(to) - Number(from)),
  litres,
  rate: "280.00",
  amount,
  km_per_litre: (((Number(to) - Number(from)) / Number(litres)) as number).toFixed(2),
  supplier_id: null,
  supplier_name: null,
  supplier_invoice_ref: "",
  billing_status: "not_applicable",
  notes: "",
  version: 1,
  created_at: "",
});
const efficiencyRow = (
  id: number,
  entries: number,
  distance: string,
  litres: string,
  amount: string,
  kmpl: string | null,
) => ({
  vehicle_id: `veh-${id}`,
  vehicle_registration: `LE1${id}-100${id}`,
  make_model: id === 1 ? "Toyota Corolla" : id === 2 ? "Suzuki Bolan" : "Honda City",
  entries,
  distance,
  litres,
  amount,
  km_per_litre: kmpl,
});

function sources(options: { vehicles?: unknown[]; drivers?: unknown[]; refuse?: string } = {}) {
  const page = <T>(items: T[]) => ({ items, next_cursor: null });
  const refuse = (name: string) => {
    if (options.refuse === name) throw Object.assign(new Error("Forbidden"), { status: 403 });
  };
  const fleet = {
    vehicles: vi.fn(async (_c: unknown, query: { search: string }) => {
      refuse("vehicles");
      const all = (options.vehicles ?? [vehicle(1), vehicle(2), vehicle(3)]) as ReturnType<typeof vehicle>[];
      const wanted = query.search.toLowerCase();
      return page(
        all.filter(
          (v) => !wanted || v.code.toLowerCase().includes(wanted) || v.registration_no.toLowerCase().includes(wanted),
        ),
      );
    }),
    drivers: vi.fn(async () => {
      refuse("drivers");
      return page(options.drivers ?? [driver(1, "2026-12-01"), driver(2, "2027-01-15"), driver(3, "2029-06-30")]);
    }),
    fuel: vi.fn(async (_c: unknown, query: { vehicle_id?: string }) => {
      refuse("fuel");
      const all = [
        fuel(1, "veh-1", "2026-11-05", "28000.00", "100.00", "29000.0", "30200.0"),
        fuel(2, "veh-2", "2026-11-20", "14000.00", "50.00", "44000.0", "45000.0"),
        fuel(3, "veh-1", "2026-10-10", "5600.00", "20.00", "28800.0", "29000.0"),
      ];
      return page(all.filter((entry) => !query.vehicle_id || entry.vehicle_id === query.vehicle_id));
    }),
    maintenance: vi.fn(async (_c: unknown, query: { vehicle_id?: string }) => {
      refuse("maintenance");
      const all = [
        maintenance(1, "veh-1", "2026-11-10", "5000.00"),
        maintenance(2, "veh-2", "2026-11-12", "3000.00"),
        maintenance(3, "veh-2", "2026-12-03", "1500.00", {
          is_external: true,
          supplier_id: "sup-1",
          supplier_name: "City Motors",
          billing_status: "pending",
          labour_amount: "1500.00",
          parts_amount: "0.00",
        }),
      ];
      return page(all.filter((entry) => !query.vehicle_id || entry.vehicle_id === query.vehicle_id));
    }),
    fuelEfficiency: vi.fn(async (_c: unknown, query: { from?: string; to?: string }) => {
      refuse("fuel");
      const rows = query.from
        ? [
            efficiencyRow(1, 1, "1200", "100.00", "28000.00", "12.00"),
            efficiencyRow(2, 1, "1000", "50.00", "14000.00", "20.00"),
            efficiencyRow(3, 0, "0", "0.00", "0.00", null),
          ]
        : [
            efficiencyRow(1, 2, "1400", "120.00", "33600.00", "11.67"),
            efficiencyRow(2, 1, "1000", "50.00", "14000.00", "20.00"),
            efficiencyRow(3, 0, "0", "0.00", "0.00", null),
          ];
      return { from: query.from ?? null, to: query.to ?? null, rows };
    }),
    tools: vi.fn(async (_c: unknown, _company: string, vehicleId: string) => ({
      items:
        vehicleId === "veh-2"
          ? [
              {
                id: "t1",
                company_id: company,
                vehicle_id: "veh-2",
                name: "Jack",
                quantity: 1,
                condition: "damaged",
                replaces_tool_id: null,
                replaces_tool_name: null,
                replaced_by_tool_id: null,
                recorded_on: "2026-01-01",
                notes: "",
                version: 1,
                created_at: "",
                updated_at: "",
              },
              {
                id: "t2",
                company_id: company,
                vehicle_id: "veh-2",
                name: "Wheel spanner",
                quantity: 2,
                condition: "good",
                replaces_tool_id: null,
                replaces_tool_name: null,
                replaced_by_tool_id: null,
                recorded_on: "2026-01-01",
                notes: "",
                version: 1,
                created_at: "",
                updated_at: "",
              },
            ]
          : [],
    })),
    assistantFuelTotals: vi.fn(async () => ({ base_currency: "PKR" })),
  };
  return {
    fleet,
    clock: { read: vi.fn(async () => ({ today: "2026-12-09" })) },
  } as unknown as AssistantSources & { fleet: typeof fleet };
}
const ask = async (question: string, source = sources()) => answerFleetQuestion(source, context, company, question);
const summary = (answer: AssistantAnswer | undefined) => (answer?.status === "answered" ? (answer.summary ?? "") : "");
const message = (answer: AssistantAnswer | undefined) => (answer && "message" in answer ? String(answer.message) : "");

describe("what is asked about the fleet (FL1)", () => {
  it("takes fleet questions and leaves others' to them", () => {
    for (const question of [
      "vehicles in the workshop",
      "how many vehicles do we have",
      "diesel vehicles without a driver",
      "VEH-001",
      "show vehicle LE14-1000",
      "fuel efficiency last month",
      "which vehicle has the worst fuel average",
      "Which vehicles cost us the most in fuel last month?",
      "maintenance cost by vehicle",
      "fleet maintenance pending billing",
      "what did we spend on LE15-1161",
      "fleet costs this year",
      "tools in LE14-1000",
      "damaged tools",
      "drivers with licence expiring",
      "drivers without a vehicle",
    ])
      expect(isFleetQuestion(question), question).toBe(true);
    for (const question of [
      "list fleet vehicles",
      "Fuel by vehicle last month",
      "assets due for maintenance",
      "maintenance of FA-001",
      "how much budget is left for vehicle fuel",
      "list drivers",
    ])
      expect(isFleetQuestion(question), question).toBe(false);
  });
});

describe("fleet answers (FL1)", () => {
  it("describes one vehicle by its registration or code", async () => {
    const answer = await ask("VEH-001");
    expect(summary(answer)).toMatch(
      /^VEH-001 LE11-1001 Toyota Corolla is active: a car, owned, running on diesel\. Its driver is Driver One\. Odometer 30,977 km \(10,000 km when added\)\. Fuel: 2 entries, 120 litres, PKR 33,600, 11\.67 km per litre on average\. Maintenance: 1 entry, PKR 5,000; the latest on 10 Nov 2026\. No tools are recorded in it\./,
    );
    expect(summary(await ask("LE11-1001"))).toMatch(/^VEH-001 LE11-1001/);
    expect(message(await ask("show vehicle XX9-999"))).toMatch(/couldn't find a vehicle "XX9-999"/);
  });

  it("filters, counts and groups vehicles", async () => {
    const workshop = sources({ vehicles: [vehicle(1), vehicle(2, { status: "workshop" }), vehicle(3)] });
    expect(summary(await ask("vehicles in the workshop", workshop))).toBe(
      "1 vehicle in the workshop. None has a driver.",
    );
    expect(summary(await ask("vehicles in workshop"))).toBe(
      "No vehicle is in the workshop: all 3 vehicles are active.",
    );
    expect(summary(await ask("diesel vehicles without a driver"))).toBe("1 diesel vehicle without a driver, active.");
    expect(summary(await ask("how many vehicles do we have"))).toBe(
      "3 vehicles, all active. 1 has a driver and 2 have none.",
    );
    const grouped = await ask("vehicles by category");
    expect(grouped?.status === "answered" && grouped.table).toMatchObject({
      columns: ["Category", "Vehicles", "With a driver"],
      rows: [
        ["Car", "2", "1"],
        ["Van", "1", "0"],
      ],
      total: ["Total", "3", "1"],
    });
    expect(summary(await ask("toyota vehicles"))).toMatch(/^1 Toyota vehicle, active\./);
    expect(summary(await ask("leased vehicles"))).toBe("No leased vehicle is recorded. All 3 vehicles are active.");
  });

  it("works out fuel efficiency for the fleet and each vehicle, for a period (D18)", async () => {
    const source = sources();
    const answer = await ask("fuel efficiency last month", source);
    expect(source.fleet.fuelEfficiency).toHaveBeenCalledWith(context, {
      company_id: company,
      from: "2026-11-01",
      to: "2026-11-30",
    });
    expect(summary(answer)).toMatch(
      /^Last month \(1 Nov 2026 to 30 Nov 2026\): the fleet drove 2,200 km on 150 litres, 14\.67 km per litre on average, over 2 fill-ups costing PKR 42,000\. Best LE12-1002 Suzuki Bolan \(20\.00 km per litre\); worst LE11-1001 Toyota Corolla \(12\.00 km per litre\)\. 1 vehicle had no fuel recorded and is left out\./,
    );
    expect(answer?.status === "answered" && answer.table?.total).toEqual([
      "Fleet",
      "2",
      "2,200",
      "150",
      "42,000",
      "14.67",
    ]);
    expect(summary(await ask("which vehicle has the worst fuel average"))).toMatch(
      /^The least fuel-efficient vehicle is LE11-1001 Toyota Corolla \(11\.67 km per litre\)\./,
    );
    expect(summary(await ask("fuel efficiency of LE12-1002"))).toMatch(
      /LE12-1002 Suzuki Bolan averaged 20\.00 km per litre: 1,000 km on 50 litres/,
    );
  });

  it("ranks vehicles by fuel spend, odometer and running cost", async () => {
    expect(summary(await ask("Which vehicles cost us the most in fuel last month?"))).toBe(
      "Highest fuel spend last month (1 Nov 2026 to 30 Nov 2026): LE11-1001 Toyota Corolla PKR 28,000 and LE12-1002 Suzuki Bolan PKR 14,000.",
    );
    expect(summary(await ask("which vehicles have the highest mileage"))).toMatch(
      /^Highest odometer readings among vehicles in use: LE12-1002 Suzuki Bolan 45,000 km, LE11-1001 Toyota Corolla 30,977 km and LE13-1003 Honda City 10,000 km\./,
    );
    expect(summary(await ask("which vehicles are the most expensive to run"))).toMatch(
      /^Highest running cost \(fuel and maintenance\): LE11-1001 Toyota Corolla PKR 38,600 and LE12-1002 Suzuki Bolan PKR 18,500\./,
    );
  });

  it("totals maintenance, says what pending billing means and breaks it down (D18)", async () => {
    expect(summary(await ask("maintenance spend"))).toBe(
      "3 maintenance entries: PKR 9,500 (labour PKR 3,500, parts PKR 6,000). In-house: 2 entries, PKR 8,000. Outside workshops: 1 entry, PKR 1,500, of which 1 entry is waiting for a bill (PKR 1,500: the supplier's invoice is recorded and no bill has been made yet).",
    );
    expect(summary(await ask("fleet maintenance pending billing"))).toMatch(
      /^1 maintenance entry waiting for a bill: PKR 1,500 .*no bill has been made from it yet \(Fleet doesn't make bills: 1 supplier to bill in Purchases\)\./,
    );
    const byVehicle = await ask("maintenance by vehicle last month");
    expect(summary(byVehicle)).toMatch(/^2 maintenance entries last month \(1 Nov 2026 to 30 Nov 2026\): PKR 8,000/);
    expect(byVehicle?.status === "answered" && byVehicle.table?.rows).toEqual([
      ["LE11-1001", "1", "1,000", "4,000", "5,000"],
      ["LE12-1002", "1", "1,000", "2,000", "3,000"],
    ]);
  });

  it("gives running costs, one vehicle's fuel and its tools", async () => {
    expect(summary(await ask("what did we spend on LE11-1001"))).toBe(
      "Running costs of LE11-1001 Toyota Corolla: PKR 38,600. Fuel PKR 33,600 (2 entries); maintenance PKR 5,000 (1 entry). Fleet records no other running costs (insurance, tolls and the like are not kept in Fleet).",
    );
    expect(summary(await ask("fuel entries for LE11-1001"))).toMatch(
      /^2 fuel entries for LE11-1001 Toyota Corolla: 120 litres, PKR 33,600, 1,400 km driven at 11\.67 km per litre\. The latest, FUE-0001 on 5 Nov 2026/,
    );
    expect(summary(await ask("tools in LE12-1002"))).toBe(
      "LE12-1002 Suzuki Bolan keeps 2 tools: 1 × Jack (damaged) and 2 × Wheel spanner.",
    );
    expect(summary(await ask("damaged tools"))).toBe(
      "1 damaged or destroyed tool not yet replaced in 1 vehicle: 1 × Jack (damaged) in LE12-1002.",
    );
  });

  it("lists licences expired or expiring and drivers without a vehicle", async () => {
    expect(summary(await ask("drivers with licence expiring"))).toBe(
      "1 active driver's licence has expired: DRV-001 Driver One (LTV, 1 Dec 2026). 1 licence expires in the next 60 days: DRV-002 Driver Two (LTV, 15 Jan 2027).",
    );
    expect(summary(await ask("drivers without a vehicle"))).toMatch(
      /^2 active drivers have no vehicle: DRV-002 Driver Two and DRV-003 Driver Three\./,
    );
    expect(summary(await ask("inactive drivers"))).toBe("No driver is inactive (3 drivers in all).");
  });

  it("lists every fleet driver", async () => {
    expect(summary(await ask("Who are our fleet drivers?"))).toBe(
      "3 drivers in Fleet (3 active): DRV-001 Driver One, DRV-002 Driver Two and DRV-003 Driver Three.",
    );
    expect(summary(await ask("how many fleet drivers"))).toMatch(/^3 drivers in Fleet/);
  });

  it("names the permission that is missing", async () => {
    expect(message(await ask("fuel efficiency", sources({ refuse: "fuel" })))).toMatch(
      /fleet\.fuel\.read, which you don't have/,
    );
    expect(message(await ask("drivers with licence expiring", sources({ refuse: "drivers" })))).toMatch(
      /fleet\.driver\.read/,
    );
  });
});
