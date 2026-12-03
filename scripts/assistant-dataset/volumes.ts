/**
 * Target volumes for the "Juniper Lantern Works — Scale Test" company, from the
 * assistant phased development plan (Phase 1). `--scale=0.05` shrinks every
 * count proportionally for quick trial runs; structural counts (warehouses,
 * departments, bank accounts, budget plans) keep a minimum so every scenario
 * still exists at small scale.
 */
export const fullVolumes = {
  customers: 300,
  suppliers: 120,
  products: 600,
  productsBelowReorder: 60,
  productsZeroStock: 80,
  warehouses: 6,
  locations: 8,
  projects: 10,
  quotations: 450,
  salesOrders: 600,
  salesInvoices: 700,
  salesDeliveries: 200,
  salesReturns: 40,
  salesCredits: 60,
  purchaseRequests: 300,
  purchaseOrders: 250,
  bankAccounts: 5,
  bankDocuments: 1500,
  bankTransfers: 60,
  manualJournals: 400,
  taxDefinitions: 12,
  employees: 250,
  departments: 8,
  branches: 3,
  vehicles: 40,
  drivers: 30,
  fuelEntries: 600,
  maintenanceEntries: 150,
  fixedAssets: 120,
  assetDisposals: 10,
  budgetPlans: 3,
  boms: 30,
  productionPlans: 60,
  manufacturingOrders: 80,
} as const;

export type Volumes = { -readonly [Key in keyof typeof fullVolumes]: number };

/** Counts that define structure rather than volume; never scaled below these. */
const minimums: Partial<Volumes> = {
  warehouses: 2,
  locations: 2,
  projects: 2,
  bankAccounts: 3,
  taxDefinitions: 3,
  departments: 3,
  branches: 2,
  budgetPlans: 2,
};

export function volumesFor(scale: number): Volumes {
  if (!(scale > 0 && scale <= 1)) throw new Error("--scale must be greater than 0 and at most 1");
  const scaled = {} as Volumes;
  for (const [key, full] of Object.entries(fullVolumes) as [keyof Volumes, number][]) {
    const fixed = key in minimums;
    scaled[key] = fixed && scale < 1 ? Math.max(minimums[key]!, Math.round(full * scale)) : Math.max(1, Math.round(full * scale));
  }
  return scaled;
}

/** Fiscal years start in July. The data spans FY2025-26 and the current FY2026-27 up to the as-of date. */
export const calendar = {
  firstDate: "2025-07-01",
  lastDate: "2026-11-30",
  /** Fixed reference date for ageing, balances and expected results (independent of the run date). */
  asOf: "2026-11-30",
  fiscalYears: [
    { year: 2025, start: "2025-07-01", end: "2026-06-30" },
    { year: 2026, start: "2026-07-01", end: "2027-06-30" },
  ],
} as const;

/** Fixed seed: the same seed always yields the same plan and the same expected.json. */
export const defaultSeed = 20251201;
