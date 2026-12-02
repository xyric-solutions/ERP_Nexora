import { accountCodes } from "./accounts.js";
import type { BankingPlan } from "./plan-banking.js";
import type { MasterPlan } from "./plan-masters.js";
import type { PlannedPurchase } from "./plan-purchases.js";
import { addDays, type Random } from "./random.js";
import { calendar, type Volumes } from "./volumes.js";

/** Pure plan for budgets, manufacturing and tax definitions. */

/** Posted expense actuals by month ("YYYY-MM") and account code, from the plan. */
export function monthlyExpenseActuals(purchases: PlannedPurchase[], banking: BankingPlan) {
  const actuals = new Map<string, Map<string, number>>();
  const add = (date: string, code: string, cents: number) => {
    const month = actuals.get(date.slice(0, 7)) ?? new Map<string, number>();
    month.set(code, (month.get(code) ?? 0) + cents);
    actuals.set(date.slice(0, 7), month);
  };
  for (const document of banking.documents) if (document.kind === "payment") for (const line of document.lines) add(document.date, line.account, line.amount);
  for (const journal of banking.journals) add(journal.date, journal.expense, journal.amount);
  for (const purchase of purchases) if (purchase.bill) for (const line of purchase.lines) if (line.expense) add(purchase.bill.date, line.expense, line.quantity * line.price);
  return actuals;
}

export interface PlannedBudget {
  index: number;
  name: string;
  fiscalYear: number;
  /** Allocation per account per month (only months up to the as-of month). */
  lines: { account: string; allocations: { month: string; amount: number }[]; factor: number }[];
}

export interface PlannedBom {
  product: number;
  components: { product: number; quantity: number }[];
}

export interface PlannedProductionPlan {
  index: number;
  product: number;
  quantity: number;
  date: string;
  convert: boolean;
}

export interface PlannedManufacturingOrder {
  index: number;
  /** Production plan converted into this order, or null for a standalone order. */
  plan: number | null;
  product: number;
  quantity: number;
  date: string;
  approved: boolean;
  /** Issue materials then complete production; null = order stays unproduced. */
  production: { issueDate: string; completionDate: string } | null;
}

export interface PlannedTax {
  name: string;
  type: string;
  rate: string;
  module: "sales" | "purchases" | "fixed_assets";
  treatment: "output" | "recoverable" | "withholding";
  trigger: "recognition" | "settlement";
  account: string;
}

export interface OperationsPlan {
  budgets: PlannedBudget[];
  boms: PlannedBom[];
  productionPlans: PlannedProductionPlan[];
  orders: PlannedManufacturingOrder[];
  taxes: PlannedTax[];
}

const taxCatalogue: PlannedTax[] = [
  { name: "GST 18% on goods", type: "GST", rate: "18.00", module: "sales", treatment: "output", trigger: "recognition", account: "120301" },
  { name: "WHT on supplies 4.5%", type: "WHT", rate: "4.50", module: "purchases", treatment: "withholding", trigger: "settlement", account: "120401" },
  { name: "Input GST 18%", type: "GST", rate: "18.00", module: "purchases", treatment: "recoverable", trigger: "recognition", account: "230801" },
  { name: "Sales tax on services 16%", type: "GST", rate: "16.00", module: "sales", treatment: "output", trigger: "recognition", account: "120301" },
  { name: "WHT on services 8%", type: "WHT", rate: "8.00", module: "purchases", treatment: "withholding", trigger: "settlement", account: "120401" },
  { name: "Further tax 3%", type: "FED", rate: "3.00", module: "sales", treatment: "output", trigger: "recognition", account: "120301" },
  { name: "WHT on fixed assets 2%", type: "WHT", rate: "2.00", module: "fixed_assets", treatment: "withholding", trigger: "recognition", account: "120401" },
  { name: "Input GST on fixed assets 18%", type: "GST", rate: "18.00", module: "fixed_assets", treatment: "recoverable", trigger: "recognition", account: "230801" },
  { name: "Reduced GST 10%", type: "GST", rate: "10.00", module: "sales", treatment: "output", trigger: "recognition", account: "120301" },
  { name: "WHT on rent 15%", type: "WHT", rate: "15.00", module: "purchases", treatment: "withholding", trigger: "recognition", account: "120401" },
  { name: "Excise duty 5%", type: "Excise", rate: "5.00", module: "sales", treatment: "output", trigger: "recognition", account: "120301" },
  { name: "Input GST 17% (legacy)", type: "GST", rate: "17.00", module: "purchases", treatment: "recoverable", trigger: "recognition", account: "230801" },
];

function budgetLines(actuals: Map<string, Map<string, number>>, accounts: readonly string[], year: { start: string; end: string }, factorFor: (account: string) => number) {
  // Months of this fiscal year that have happened by the as-of date.
  const last = (year.end < calendar.asOf ? year.end : calendar.asOf).slice(0, 7);
  const months = [...actuals.keys()].filter((month) => month >= year.start.slice(0, 7) && month <= last).sort();
  return accounts.map((account) => {
    const factor = factorFor(account);
    return {
      account,
      factor,
      // Whole-rupee allocations; months without actuals get no allocation.
      allocations: months.flatMap((month) => {
        const actual = actuals.get(month)?.get(account) ?? 0;
        return actual ? [{ month, amount: Math.round((actual * factor) / 100) * 100 }] : [];
      }),
    };
  });
}

export function operationsPlan(seed: Random, volumes: Volumes, masters: MasterPlan, purchases: PlannedPurchase[], banking: BankingPlan): OperationsPlan {
  const random = seed.fork("operations");
  const actuals = monthlyExpenseActuals(purchases, banking);
  const [fy2025, fy2026] = calendar.fiscalYears;
  const overrun = new Set<string>(accountCodes.expenses.slice(0, 3));
  const budgets: PlannedBudget[] = [
    { index: 0, name: "FY2026-27 Operating Budget", fiscalYear: fy2026.year, lines: budgetLines(actuals, accountCodes.expenses, fy2026, (account) => (overrun.has(account) ? 0.8 : 1.2)) },
    { index: 1, name: "FY2025-26 Operating Budget", fiscalYear: fy2025.year, lines: budgetLines(actuals, accountCodes.expenses, fy2025, () => 1.1) },
    { index: 2, name: "FY2026-27 Fleet Budget", fiscalYear: fy2026.year, lines: budgetLines(actuals, ["710502", "710503"], fy2026, () => 0.8) },
  ].slice(0, volumes.budgetPlans);

  const finished = masters.products.filter((product) => product.group === "manufactured");
  const components = masters.products.filter((product) => product.group === "component");
  const boms: PlannedBom[] = finished.map((product) => ({
    product: product.index,
    components: random.sample(components, 2).map((component) => ({ product: component.index, quantity: random.int(1, 4) })),
  }));

  const productionPlans: PlannedProductionPlan[] = Array.from({ length: boms.length ? volumes.productionPlans : 0 }, (_, index) => ({
    index,
    product: random.pick(boms).product,
    quantity: random.int(5, 40),
    date: random.date(addDays(calendar.firstDate, 5), addDays(calendar.asOf, -20)),
    convert: random.chance(0.6),
  }));
  const orders: PlannedManufacturingOrder[] = [];
  const addOrder = (plan: number | null, product: number, quantity: number, date: string) => {
    const approved = random.chance(0.85);
    const issueDate = addDays(date, random.int(1, 5));
    const completionDate = addDays(issueDate, random.int(1, 10));
    orders.push({
      index: orders.length,
      plan,
      product,
      quantity,
      date,
      approved,
      production: approved && random.chance(0.6) && completionDate <= calendar.asOf ? { issueDate, completionDate } : null,
    });
  };
  for (const plan of productionPlans) if (plan.convert && orders.length < volumes.manufacturingOrders) addOrder(plan.index, plan.product, plan.quantity, addDays(plan.date, random.int(0, 5)));
  while (boms.length && orders.length < volumes.manufacturingOrders)
    addOrder(null, random.pick(boms).product, random.int(5, 30), random.date(addDays(calendar.firstDate, 5), addDays(calendar.asOf, -20)));

  return { budgets, boms, productionPlans, orders, taxes: taxCatalogue.slice(0, volumes.taxDefinitions) };
}
