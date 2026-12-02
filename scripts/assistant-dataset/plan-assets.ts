import type { MasterPlan } from "./plan-masters.js";
import { addDays, type Random } from "./random.js";
import { calendar, type Volumes } from "./volumes.js";

/**
 * Pure fixed-asset plan. Each purchase is a posted bank payment to the
 * category's asset account; its journal line is then capitalised as one or
 * more assets. Cost is a whole multiple of the useful life in months and
 * depreciation starts on the 1st of a month, so straight-line, full-month
 * depreciation is exactly cost ÷ life per month.
 */
export const assetCategories = [
  { name: "Office Equipment", asset: "210301", accumulated: "210303", expense: "720203", life: 36 },
  { name: "Furniture and Fixtures", asset: "210401", accumulated: "210403", expense: "720204", life: 60 },
  { name: "Delivery Vehicles", asset: "210501", accumulated: "210503", expense: "720205", life: 48 },
] as const;
export const assetGainAccount = "420104";
export const assetLossAccount = "720102";
export const assetImpairmentAccount = "720207";
/** Depreciation is posted for every month up to and including this one. */
export const lastDepreciationMonth = "2026-11-01";
export const disposalDate = "2026-11-30";

const unitNames: Record<string, readonly string[]> = {
  "Office Equipment": ["Laptop", "Laser Printer", "Network Switch", "Desktop Workstation", "Projector"],
  "Furniture and Fixtures": ["Office Desk", "Conference Table", "Filing Cabinet", "Ergonomic Chair Set", "Display Rack"],
  "Delivery Vehicles": ["Loader Rickshaw", "Delivery Motorcycle", "Cargo Van"],
};

export interface PlannedAssetUnit {
  index: number;
  name: string;
  serial: string;
  /** PKR cents; a whole multiple of the life in months. */
  cost: number;
  monthly: number;
  disposed: boolean;
}

export interface PlannedAssetPurchase {
  index: number;
  category: number;
  date: string;
  bank: number;
  supplier: number;
  depreciationStart: string;
  units: PlannedAssetUnit[];
}

export function firstOfNextMonth(date: string) {
  const [year, month] = date.split("-").map(Number) as [number, number];
  return month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, "0")}-01`;
}

/** Months from `start` (a 1st) through `lastDepreciationMonth`, capped at the useful life. */
export function monthsDepreciated(start: string, life: number) {
  const [y1, m1] = start.split("-").map(Number) as [number, number];
  const [y2, m2] = lastDepreciationMonth.split("-").map(Number) as [number, number];
  return Math.max(0, Math.min(life, (y2 - y1) * 12 + (m2 - m1) + 1));
}

export function assetPlan(seed: Random, volumes: Volumes, masters: MasterPlan): PlannedAssetPurchase[] {
  const random = seed.fork("assets");
  // Capital purchases are paid from the operating bank (the first base-currency bank).
  const operating = masters.banks.find((bank) => bank.currency === "PKR")!.index;
  const purchases: PlannedAssetPurchase[] = [];
  let unitIndex = 0;
  while (unitIndex < volumes.fixedAssets) {
    const category = random.int(0, assetCategories.length - 1);
    const spec = assetCategories[category]!;
    const date = random.date(addDays(calendar.firstDate, 1), "2026-10-15");
    const count = Math.min(random.int(1, 4), volumes.fixedAssets - unitIndex);
    const units = Array.from({ length: count }, () => {
      const monthly = random.int(5, 60) * 100_00;
      const unit: PlannedAssetUnit = {
        index: unitIndex,
        name: random.pick(unitNames[spec.name]!),
        serial: `SCALE-FA-${String(unitIndex + 1).padStart(4, "0")}`,
        cost: monthly * spec.life,
        monthly,
        disposed: false,
      };
      unitIndex++;
      return unit;
    });
    purchases.push({ index: purchases.length, category, date, bank: operating, supplier: random.int(0, masters.suppliers.length - 1), depreciationStart: firstOfNextMonth(date), units });
  }
  // Dispose of a few of the oldest assets (scrapped, no proceeds).
  const byAge = purchases.flatMap((purchase) => purchase.units.map((unit) => ({ unit, date: purchase.date }))).sort((a, b) => a.date.localeCompare(b.date));
  for (const { unit } of byAge.slice(0, volumes.assetDisposals)) unit.disposed = true;
  return purchases;
}
