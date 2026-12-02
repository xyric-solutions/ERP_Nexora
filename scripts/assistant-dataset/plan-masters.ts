import { companyName, personName, Random, slug, cities, foreignCities } from "./random.js";
import { calendar, type Volumes } from "./volumes.js";

/**
 * Pure master-data plan. Nothing here touches the database: the same seed and
 * volumes always yield the same plan, which is what expected.json is built from.
 * Money is integer cents; quantities are whole units.
 */

export interface PlannedCustomer {
  index: number;
  name: string;
  email: string;
  phone: string;
  address: string;
  status: "active" | "inactive";
  currency: "PKR" | "USD";
  creditLimit: number;
}

export interface PlannedSupplier {
  index: number;
  name: string;
  email: string;
  phone: string;
  address: string;
}

export type ProductGroup = "stocked" | "below-reorder" | "zero-stock" | "manufactured" | "component" | "service";

export interface PlannedProduct {
  index: number;
  name: string;
  group: ProductGroup;
  type: "goods" | "service";
  tracked: boolean;
  category: number;
  unit: string;
  /** Cost per unit in PKR cents (exact, so stock values are exact). */
  unitCost: number;
  salePrice: number;
  lowStockLevel: number;
  warehouse: number;
  /** Opening quantity posted on the first data date; 0 = no opening (no stock entries at all). */
  openingQty: number;
  incomeAccount: string;
  manufactureEnabled: boolean;
}

export interface PlannedBank {
  index: number;
  name: string;
  currency: "PKR" | "USD";
  kind: "current" | "cash";
  /** Capital injected on the first data date (PKR banks only; journals accept base-currency banks). */
  openingCapital: number;
}

export interface MasterPlan {
  projects: string[];
  locations: string[];
  warehouses: { name: string; location: number }[];
  categories: string[];
  customers: PlannedCustomer[];
  suppliers: PlannedSupplier[];
  products: PlannedProduct[];
  banks: PlannedBank[];
}

const categoryNames = [
  "Lighting Fixtures", "Electrical Components", "Workshop Tools", "Packaging Materials",
  "Office Supplies", "Installation Services", "Maintenance Services", "Spare Parts",
] as const;
const productNouns = [
  "LED Panel", "Bench Lantern", "Wall Sconce", "Ceiling Fan", "Cable Reel", "Switch Plate", "Circuit Breaker",
  "Junction Box", "Floodlight", "Track Light", "Lamp Coil", "Driver Module", "Diffuser Lens", "Mounting Bracket",
  "Copper Wire", "Solar Inverter", "Battery Pack", "Motion Sensor", "Dimmer Switch", "Socket Outlet",
] as const;
const productQualifiers = ["12W", "18W", "24W", "36W", "Pro", "Compact", "Heavy Duty", "Outdoor", "Slim", "Smart"] as const;
const serviceNames = [
  "Site Survey", "Installation Labour", "Annual Maintenance Visit", "Electrical Inspection", "Design Consultation",
  "Emergency Call-out", "Commissioning Service", "Lighting Audit", "Fixture Cleaning", "Wiring Repair",
] as const;
const incomeAccounts = ["410102", "410103", "410104", "410105"] as const;

function uniqueName(make: () => string, used: Set<string>, index: number) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const name = make();
    if (!used.has(name.toLowerCase())) {
      used.add(name.toLowerCase());
      return name;
    }
  }
  const fallback = `${make()} ${index + 1}`;
  used.add(fallback.toLowerCase());
  return fallback;
}

export function planMasters(seed: Random, volumes: Volumes): MasterPlan {
  const random = seed.fork("masters");
  const projects = Array.from({ length: volumes.projects }, (_, i) => `${random.pick(cities)} Lighting Programme ${i + 1}`);
  const locations = Array.from({ length: volumes.locations }, (_, i) => `${cities[i % cities.length]} Site ${Math.floor(i / cities.length) + 1}`);
  const warehouses = Array.from({ length: volumes.warehouses }, (_, i) => ({
    name: `${cities[i % cities.length]} Warehouse ${Math.floor(i / cities.length) + 1}`,
    location: i % volumes.locations,
  }));
  const categories = categoryNames.slice(0, Math.max(4, Math.min(categoryNames.length, Math.ceil(volumes.products / 40))));

  const usedCustomers = new Set<string>();
  const customers = Array.from({ length: volumes.customers }, (_, index): PlannedCustomer => {
    const foreign = random.chance(0.1);
    const name = uniqueName(() => companyName(random, index), usedCustomers, index);
    const contact = personName(random);
    return {
      index,
      name,
      email: `${slug(contact.first)}.${slug(contact.last)}@${slug(name)}.example.invalid`,
      phone: foreign ? `+1 555 01${String(index).padStart(2, "0")}` : `+92 3${random.int(0, 4)}${random.int(0, 9)} ${random.int(1000000, 9999999)}`,
      address: `${random.int(1, 250)} ${random.pick(["Main Boulevard", "Mall Road", "Canal Road", "Business Bay", "Industrial Area"])}, ${foreign ? random.pick(foreignCities) : random.pick(cities)}`,
      status: random.chance(0.88) ? "active" : "inactive",
      currency: foreign ? "USD" : "PKR",
      creditLimit: 5_000_000_000_00,
    };
  });

  const usedSuppliers = new Set<string>();
  const suppliers = Array.from({ length: volumes.suppliers }, (_, index): PlannedSupplier => {
    const name = uniqueName(() => companyName(random, index + 1000), usedSuppliers, index);
    return {
      index,
      name,
      email: `orders@${slug(name)}.example.invalid`,
      phone: `+92 42 ${random.int(3000000, 3999999)}`,
      address: `Plot ${random.int(1, 99)}, ${random.pick(["Sundar Industrial Estate", "SITE Area", "I-9 Industrial Area", "Quaid-e-Azam Industrial Estate"])}, ${random.pick(cities)}`,
    };
  });

  const products: PlannedProduct[] = [];
  const usedProducts = new Set<string>();
  const services = Math.round(volumes.products * 0.12);
  const manufactured = volumes.boms;
  const components = Math.max(4, manufactured * 2);
  const groups: ProductGroup[] = [
    ...Array<ProductGroup>(volumes.productsBelowReorder).fill("below-reorder"),
    ...Array<ProductGroup>(volumes.productsZeroStock).fill("zero-stock"),
    ...Array<ProductGroup>(manufactured).fill("manufactured"),
    ...Array<ProductGroup>(components).fill("component"),
    ...Array<ProductGroup>(services).fill("service"),
  ];
  while (groups.length < volumes.products) groups.push("stocked");
  const order = random.sample(groups, groups.length);
  order.forEach((group, index) => {
    const service = group === "service";
    const name = uniqueName(
      () => (service ? `${random.pick(serviceNames)} — ${random.pick(["Standard", "Premium", "Express", "Commercial"])}` : `${random.pick(productQualifiers)} ${random.pick(productNouns)}`),
      usedProducts,
      index,
    );
    // Whole-rupee costs keep every stock value exact.
    const unitCost = random.int(2, 900) * 50_00;
    const lowStockLevel = service ? 0 : random.int(10, 60);
    const openingQty = (() => {
      switch (group) {
        case "service":
        case "zero-stock":
          return 0;
        case "below-reorder":
          return random.int(1, lowStockLevel - 1);
        case "manufactured":
          return random.int(20, 80);
        default:
          return random.int(400, 2500);
      }
    })();
    products.push({
      index,
      name,
      group,
      type: service ? "service" : "goods",
      tracked: !service,
      category: service ? categories.length - 1 : random.int(0, categories.length - 2),
      unit: service ? "Hour" : "Each",
      unitCost: service ? 0 : unitCost,
      salePrice: service ? random.int(20, 400) * 100_00 : Math.round((unitCost * random.int(125, 190)) / 100 / 100) * 100,
      lowStockLevel,
      warehouse: random.int(0, warehouses.length - 1),
      openingQty,
      incomeAccount: service ? "410105" : random.pick(incomeAccounts.slice(0, 3)),
      manufactureEnabled: group === "manufactured",
    });
  });

  const banks: PlannedBank[] = Array.from({ length: volumes.bankAccounts }, (_, index) => {
    const usd = index === volumes.bankAccounts - 1;
    const cash = !usd && index === volumes.bankAccounts - 2 && volumes.bankAccounts > 3;
    return {
      index,
      name: usd ? "Scale Test USD Collections" : cash ? "Scale Test Head Office Cash" : `Scale Test ${["Operating", "Payroll", "Reserve", "Projects"][index] ?? `Account ${index + 1}`} Bank`,
      currency: usd ? "USD" : "PKR",
      kind: cash ? "cash" : "current",
      openingCapital: usd ? 0 : cash ? 5_000_000_00 : [250_000_000_00, 60_000_000_00, 40_000_000_00, 30_000_000_00][index] ?? 20_000_000_00,
    };
  });

  return { projects, locations, warehouses, categories, customers, suppliers, products, banks };
}

export const firstDataDate = calendar.firstDate;
