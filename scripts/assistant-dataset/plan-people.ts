import { cities, personName, slug, type Random } from "./random.js";
import { addDays } from "./random.js";
import { calendar, type Volumes } from "./volumes.js";

/** Pure HR and fleet plan. */
export interface PlannedEmployee {
  index: number;
  first: string;
  last: string;
  joinedOn: string;
  department: number;
  designation: number;
  grade: number;
  costCentre: number;
  workLocation: number;
}

export interface PlannedVehicle {
  index: number;
  registration: string;
  makeModel: string;
  category: string;
  fuelType: "petrol" | "diesel";
  openingOdometer: number;
  /** Driver plan index, or null. */
  driver: number | null;
}

export interface PlannedFuel {
  index: number;
  vehicle: number;
  date: string;
  odometer: number;
  /** Tenths of a litre. */
  litres: number;
  /** PKR cents per litre. */
  rate: number;
}

export interface PlannedMaintenance {
  index: number;
  vehicle: number;
  date: string;
  description: string;
  labour: number;
  parts: number;
}

export interface PeoplePlan {
  branches: string[];
  /** Department name and the branch (index) it belongs to. */
  departments: { name: string; branch: number }[];
  designations: string[];
  grades: string[];
  costCentres: string[];
  workLocations: string[];
  employees: PlannedEmployee[];
  /** Employee plan index for each driver. */
  drivers: number[];
  vehicles: PlannedVehicle[];
  fuel: PlannedFuel[];
  maintenance: PlannedMaintenance[];
}

const departmentNames = ["Sales", "Procurement", "Warehouse", "Finance", "Human Resources", "Production", "Logistics", "Customer Service"];
const designations = ["Officer", "Senior Officer", "Executive", "Supervisor", "Manager", "Technician", "Driver", "Assistant"];
const makes = ["Suzuki Bolan", "Toyota Hilux", "Honda City", "Hyundai Porter", "Toyota Corolla", "Isuzu D-Max", "Suzuki Cultus"];
const repairs = ["Oil and filter change", "Brake pad replacement", "Tyre replacement", "Battery replacement", "Engine tune-up", "Suspension repair"];

export function peoplePlan(seed: Random, volumes: Volumes): PeoplePlan {
  const random = seed.fork("people");
  const branches = Array.from({ length: volumes.branches }, (_, index) => `${cities[index % cities.length]} Branch`);
  const departments = Array.from({ length: volumes.departments }, (_, index) => ({
    name: departmentNames[index % departmentNames.length]! + (index >= departmentNames.length ? ` ${Math.floor(index / departmentNames.length) + 1}` : ""),
    branch: index % branches.length,
  }));
  const employees: PlannedEmployee[] = Array.from({ length: volumes.employees }, (_, index) => {
    const { first, last } = personName(random);
    return {
      index,
      first,
      last,
      // Hires fall inside the dataset window so every hire date is after the lifecycle policy starts.
      joinedOn: random.date(calendar.firstDate, addDays(calendar.asOf, -15)),
      department: random.int(0, departments.length - 1),
      designation: random.int(0, designations.length - 1),
      grade: random.int(0, 3),
      costCentre: random.int(0, Math.min(departments.length, 3) - 1),
      workLocation: random.int(0, branches.length - 1),
    };
  });
  const drivers = random.sample(employees.map((employee) => employee.index), Math.min(volumes.drivers, employees.length));
  const vehicles: PlannedVehicle[] = Array.from({ length: volumes.vehicles }, (_, index) => ({
    index,
    registration: `LE${String(random.int(10, 26))}-${String(1000 + index * 7).slice(-4)}`,
    makeModel: random.pick(makes),
    category: random.pick(["Van", "Pickup", "Car"]),
    fuelType: random.chance(0.6) ? "diesel" : "petrol",
    openingOdometer: random.int(5_000, 90_000),
    driver: index < drivers.length ? index : null,
  }));
  // Fuel entries per vehicle in date order with strictly increasing odometer readings.
  const fuel: PlannedFuel[] = [];
  const odometer = vehicles.map((vehicle) => vehicle.openingOdometer);
  const fuelDates = Array.from({ length: volumes.fuelEntries }, () => ({
    vehicle: random.int(0, vehicles.length - 1),
    date: random.date(calendar.firstDate, calendar.asOf),
  })).sort((a, b) => a.date.localeCompare(b.date));
  for (const entry of fuelDates) {
    odometer[entry.vehicle]! += random.int(150, 900);
    fuel.push({ index: fuel.length, vehicle: entry.vehicle, date: entry.date, odometer: odometer[entry.vehicle]!, litres: random.int(200, 700), rate: random.int(255, 290) * 100 });
  }
  const maintenance: PlannedMaintenance[] = Array.from({ length: volumes.maintenanceEntries }, (_, index) => ({
    index,
    vehicle: random.int(0, vehicles.length - 1),
    date: random.date(calendar.firstDate, calendar.asOf),
    description: random.pick(repairs),
    labour: random.int(5, 80) * 100_00,
    parts: random.int(0, 250) * 100_00,
  }));
  return {
    branches,
    departments,
    designations,
    grades: ["Grade 1", "Grade 2", "Grade 3", "Grade 4"],
    costCentres: departments.slice(0, 3).map((department) => `${department.name} Cost Centre`),
    workLocations: branches.map((branch) => `${branch} Office`),
    employees,
    drivers,
    vehicles,
    fuel,
    maintenance,
  };
}

export const workEmail = (employee: PlannedEmployee) =>
  `${slug(employee.first)}.${slug(employee.last)}.${employee.index + 1}@juniper-scale.example.invalid`;
