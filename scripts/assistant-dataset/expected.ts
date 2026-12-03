import { usdRate } from "./company.js";
import type { MasterPlan } from "./plan-masters.js";
import { invoiceTotal, type SalesPlan } from "./plan-sales.js";
import { purchaseTotal, type PlannedPurchase } from "./plan-purchases.js";
import type { BankingPlan } from "./plan-banking.js";
import { assetCategories, assetLossAccount, disposalDate, monthsDepreciated, type PlannedAssetPurchase } from "./plan-assets.js";
import type { OperationsPlan } from "./plan-operations.js";
import type { PeoplePlan } from "./plan-people.js";
import { daysBetween, toCents, toMoney } from "./random.js";
import { calendar } from "./volumes.js";

/**
 * Expected results computed only from the plan, never read back from Nexora.
 * verify-dataset.ts compares these with Nexora's own reports; a mismatch is
 * either a seeder bug or a real ERP bug, and is reported either way.
 */
export interface AgeingTotals {
  outstanding: string;
  current: string;
  days_1_30: string;
  days_31_60: string;
  days_61_90: string;
  days_over_90: string;
}

export interface Expected {
  asOf: string;
  counts: { customers: number; activeCustomers: number; suppliers: number; products: number; goods: number; services: number; warehouses: number };
  documents: Record<"quotation" | "order" | "delivery" | "return" | "invoice" | "credit", number>;
  inventoryValue: string;
  bankBalances: { name: string; currency: string; balance: string }[];
  /** Each account’s lowest end-of-day balance over the plan, counting a day’s payments before its receipts. */
  lowestBankBalances: { name: string; currency: string; balance: string; date: string }[];
  lowStock: { current: number[]; afterFix: number[] };
  receivables: Record<string, AgeingTotals>;
  unpaidInvoices: number;
  overdueInvoices: number;
  /** Customer plan index with the highest posted sales (base currency, gross, less credits). */
  topCustomer: { customer: number; total: string; tied: number };
  /** Per fiscal year (start date) in PKR. */
  /** Per fiscal year in PKR; `accounts` = expense and other-income totals by account code. */
  profitAndLoss: { from: string; asOf: string; salesRevenue: string; costOfSales: string; fxGain: string; fxLoss: string; accounts: Record<string, string> }[];
  payables: Record<string, AgeingTotals>;
  fixedAssets: { active: number; disposed: number; cost: string; netBookValue: string };
  budgets: { name: string; reviewedByAssistant: boolean; exceededRows: number }[];
  workforce: { registeredEmployees: number; drivers: number; vehicles: number; fuelEntries: number; fuelAmount: string; maintenanceEntries: number; maintenanceAmount: string };
  manufacturing: { boms: number; plans: number; orders: number; approvedOrders: number };
  purchaseDocuments: Record<"request" | "rfq" | "order" | "receipt" | "bill" | "payment", number>;
  pendingPurchaseOrders: number;
  bankDocuments: Record<"payment" | "receipt" | "transfer" | "journal", number>;
}

/** PKR cents for a document-currency amount on a date (rates are first-of-month, two decimals). */
export function baseCents(cents: number, currency: string, date: string) {
  if (currency === "PKR") return cents;
  return Math.round((cents * Math.round(Number(usdRate(date)) * 100)) / 100);
}

function bucketOf(dueDate: string, asOf: string): keyof Omit<AgeingTotals, "outstanding"> {
  const days = daysBetween(dueDate, asOf);
  if (days <= 0) return "current";
  if (days <= 30) return "days_1_30";
  if (days <= 60) return "days_31_60";
  if (days <= 90) return "days_61_90";
  return "days_over_90";
}

export interface PlanSet {
  masters: MasterPlan;
  sales: SalesPlan;
  purchases: PlannedPurchase[];
  banking: BankingPlan;
  assets: PlannedAssetPurchase[];
  operations: OperationsPlan;
  people: PeoplePlan;
}

export function expectedFromPlan({ masters, sales, purchases, banking, assets, operations, people }: PlanSet): Expected {
  const asOf = calendar.asOf;
  const cost = (product: number) => masters.products[product]!.unitCost;

  // Stock: opening, less deliveries, plus one unit back per return (at the delivery cost).
  const onHand = new Map<number, number>();
  for (const product of masters.products) if (product.openingQty > 0) onHand.set(product.index, product.openingQty);
  let stockValue = masters.products.reduce((sum, product) => sum + product.openingQty * product.unitCost, 0);
  const cogsByYear = new Map<string, number>();
  const fiscalStart = (date: string) => calendar.fiscalYears.find((year) => year.start <= date && date <= year.end)!.start;
  const addCogs = (date: string, cents: number) => cogsByYear.set(fiscalStart(date), (cogsByYear.get(fiscalStart(date)) ?? 0) + cents);
  for (const delivery of sales.deliveries) {
    const order = sales.orders[delivery.order]!;
    for (const line of order.lines) {
      onHand.set(line.product, (onHand.get(line.product) ?? 0) - line.quantity);
      stockValue -= line.quantity * cost(line.product);
      addCogs(delivery.date, line.quantity * cost(line.product));
    }
    if (delivery.return) {
      const first = order.lines[0]!;
      onHand.set(first.product, (onHand.get(first.product) ?? 0) + 1);
      stockValue += cost(first.product);
      addCogs(delivery.return.date, -cost(first.product));
    }
  }

  // Banks: capital, plus customer settlements into the first bank of the invoice currency.
  const bankCents = masters.banks.map((bank) => bank.openingCapital);
  const bankFor = (currency: string) => masters.banks.findIndex((bank) => bank.currency === currency);

  const receivables: Record<string, Record<keyof AgeingTotals, number>> = {};
  const revenueByYear = new Map<string, number>();
  const fxGain = new Map<string, number>();
  const fxLoss = new Map<string, number>();
  const addTo = (map: Map<string, number>, date: string, cents: number) => map.set(fiscalStart(date), (map.get(fiscalStart(date)) ?? 0) + cents);
  const customerSales = new Map<number, number>();
  let unpaid = 0;
  let overdue = 0;

  for (const invoice of sales.invoices) {
    if (!invoice.posted) continue;
    const total = invoiceTotal(invoice);
    const baseTotal = baseCents(total, invoice.currency, invoice.date);
    addTo(revenueByYear, invoice.date, baseTotal);
    customerSales.set(invoice.customer, (customerSales.get(invoice.customer) ?? 0) + baseTotal);
    let outstanding = total;
    for (const settlement of invoice.settlements) {
      outstanding -= settlement.amount;
      bankCents[bankFor(invoice.currency)]! += settlement.amount;
      if (invoice.currency !== "PKR") {
        const difference = baseCents(settlement.amount, invoice.currency, settlement.date) - baseCents(settlement.amount, invoice.currency, invoice.date);
        if (difference > 0) addTo(fxGain, settlement.date, difference);
        if (difference < 0) addTo(fxLoss, settlement.date, -difference);
      }
    }
    if (invoice.credit) {
      outstanding -= invoice.credit.amount;
      const creditBase = baseCents(invoice.credit.amount, invoice.currency, invoice.credit.date);
      addTo(revenueByYear, invoice.credit.date, -creditBase);
      customerSales.set(invoice.customer, customerSales.get(invoice.customer)! - creditBase);
      // Offsetting a credit booked at a higher rate than its invoice clears the
      // receivable at the higher value: a realised gain (and a loss when lower).
      if (invoice.currency !== "PKR") {
        const difference = creditBase - baseCents(invoice.credit.amount, invoice.currency, invoice.date);
        if (difference > 0) addTo(fxGain, invoice.credit.date, difference);
        if (difference < 0) addTo(fxLoss, invoice.credit.date, -difference);
      }
    }
    if (outstanding > 0) {
      unpaid++;
      const bucket = bucketOf(invoice.dueDate, asOf);
      if (bucket !== "current") overdue++;
      const totals = (receivables[invoice.currency] ??= { outstanding: 0, current: 0, days_1_30: 0, days_31_60: 0, days_61_90: 0, days_over_90: 0 });
      totals.outstanding += outstanding;
      totals[bucket] += outstanding;
    }
  }

  // Procurement: stock receipts at planned cost, bills to payables (expense lines to P&L), supplier payments.
  const expenseByYear = new Map<string, Map<string, number>>();
  const addAccount = (date: string, code: string, cents: number) => {
    const year = expenseByYear.get(fiscalStart(date)) ?? new Map<string, number>();
    year.set(code, (year.get(code) ?? 0) + cents);
    expenseByYear.set(fiscalStart(date), year);
  };
  const payables: Record<keyof AgeingTotals, number> = { outstanding: 0, current: 0, days_1_30: 0, days_31_60: 0, days_61_90: 0, days_over_90: 0 };
  const purchaseBank = bankFor("PKR");
  for (const purchase of purchases) {
    if (purchase.receiptDate)
      for (const line of purchase.lines)
        if (line.product !== null) {
          onHand.set(line.product, (onHand.get(line.product) ?? 0) + line.quantity);
          stockValue += line.quantity * line.price;
        }
    if (!purchase.bill) continue;
    for (const line of purchase.lines) if (line.expense) addAccount(purchase.bill.date, line.expense, line.quantity * line.price);
    let outstanding = purchaseTotal(purchase);
    for (const payment of purchase.payments) {
      outstanding -= payment.amount;
      bankCents[purchaseBank]! -= payment.amount;
    }
    if (outstanding > 0) {
      payables.outstanding += outstanding;
      payables[bucketOf(purchase.bill.dueDate, asOf)] += outstanding;
    }
  }

  // Bank receipts/payments to nominals, transfers between banks, and accrual journals.
  for (const document of banking.documents)
    for (const line of document.lines) {
      bankCents[document.bank]! += document.kind === "receipt" ? line.amount : -line.amount;
      addAccount(document.date, line.account, line.amount);
    }
  for (const transfer of banking.transfers) {
    bankCents[transfer.from]! -= transfer.amount;
    bankCents[transfer.to]! += transfer.amount;
  }
  for (const journal of banking.journals) addAccount(journal.date, journal.expense, journal.amount);

  // Fixed assets: purchase payments, monthly straight-line depreciation, scrapped disposals.
  let netBookValue = 0;
  let assetCost = 0;
  let activeAssets = 0;
  for (const purchase of assets) {
    const category = assetCategories[purchase.category]!;
    bankCents[purchase.bank]! -= purchase.units.reduce((sum, unit) => sum + unit.cost, 0);
    const months = monthsDepreciated(purchase.depreciationStart, category.life);
    for (const unit of purchase.units) {
      for (let month = 0; month < months; month++) {
        const [year, first] = purchase.depreciationStart.split("-").map(Number) as [number, number];
        const date = new Date(Date.UTC(year, first - 1 + month, 1)).toISOString().slice(0, 10);
        addAccount(date, category.expense, unit.monthly);
      }
      const carrying = unit.cost - months * unit.monthly;
      if (unit.disposed) addAccount(disposalDate, assetLossAccount, carrying);
      else {
        netBookValue += carrying;
        assetCost += unit.cost;
        activeAssets++;
      }
    }
  }

  // Manufacturing moves stock between components and finished goods at cost (total value unchanged).
  for (const order of operations.orders) {
    if (!order.production) continue;
    const bom = operations.boms.find((row) => row.product === order.product)!;
    for (const component of bom.components) onHand.set(component.product, (onHand.get(component.product) ?? 0) - component.quantity * order.quantity);
    onHand.set(order.product, (onHand.get(order.product) ?? 0) + order.quantity);
  }

  // Budgets: an allocation row is exceeded when the month's posted actual is above it.
  const today = calendar.asOf;
  const budgetOverruns = operations.budgets.map((budget) => {
    const year = calendar.fiscalYears.find((row) => row.year === budget.fiscalYear)!;
    return {
      name: budget.name,
      reviewedByAssistant: year.start <= today && today <= year.end,
      exceededRows: budget.lines.reduce((sum, line) => sum + (line.factor < 1 ? line.allocations.length : 0), 0),
    };
  });

  const ranking = [...customerSales.entries()].sort((a, b) => b[1] - a[1]);
  const leader = ranking[0] ?? [-1, 0];
  const tracked = masters.products.filter((product) => product.tracked && product.lowStockLevel > 0);
  const deliveredOrders = new Set(sales.deliveries.map((delivery) => delivery.order));

  return {
    asOf,
    counts: {
      customers: masters.customers.length,
      activeCustomers: masters.customers.filter((customer) => customer.status === "active").length,
      suppliers: masters.suppliers.length,
      products: masters.products.length,
      goods: masters.products.filter((product) => product.type === "goods").length,
      services: masters.products.filter((product) => product.type === "service").length,
      warehouses: masters.warehouses.length,
    },
    documents: {
      quotation: sales.quotations.length,
      order: sales.orders.length,
      delivery: deliveredOrders.size,
      return: sales.deliveries.filter((delivery) => delivery.return).length,
      invoice: sales.invoices.length,
      credit: sales.invoices.filter((invoice) => invoice.credit).length,
    },
    inventoryValue: toMoney(stockValue),
    bankBalances: masters.banks.map((bank) => ({ name: bank.name, currency: bank.currency, balance: toMoney(bankCents[bank.index]!) })),
    lowestBankBalances: lowestBankBalances({ masters, sales, purchases, banking, assets }),
    lowStock: {
      current: tracked.filter((p) => onHand.has(p.index) && onHand.get(p.index)! < p.lowStockLevel).map((p) => p.index),
      afterFix: tracked.filter((p) => (onHand.get(p.index) ?? 0) < p.lowStockLevel).map((p) => p.index),
    },
    receivables: Object.fromEntries(
      Object.entries(receivables).map(([currency, totals]) => [
        currency,
        Object.fromEntries(Object.entries(totals).map(([key, cents]) => [key, toMoney(cents)])) as unknown as AgeingTotals,
      ]),
    ),
    fixedAssets: { active: activeAssets, disposed: assets.reduce((sum, purchase) => sum + purchase.units.filter((unit) => unit.disposed).length, 0), cost: toMoney(assetCost), netBookValue: toMoney(netBookValue) },
    budgets: budgetOverruns,
    workforce: {
      registeredEmployees: people.employees.length,
      drivers: people.drivers.length,
      vehicles: people.vehicles.length,
      fuelEntries: people.fuel.length,
      fuelAmount: toMoney(people.fuel.reduce((sum, entry) => sum + (entry.litres * entry.rate) / 10, 0)),
      maintenanceEntries: people.maintenance.length,
      maintenanceAmount: toMoney(people.maintenance.reduce((sum, entry) => sum + entry.labour + entry.parts, 0)),
    },
    manufacturing: {
      boms: operations.boms.length,
      plans: operations.productionPlans.length,
      orders: operations.orders.length,
      approvedOrders: operations.orders.filter((order) => order.approved).length,
    },
    payables: { PKR: Object.fromEntries(Object.entries(payables).map(([key, cents]) => [key, toMoney(cents)])) as unknown as AgeingTotals },
    purchaseDocuments: {
      request: purchases.length,
      rfq: purchases.filter((purchase) => purchase.rfqDate).length,
      order: purchases.filter((purchase) => purchase.orderDate).length,
      receipt: purchases.filter((purchase) => purchase.receiptDate).length,
      bill: purchases.filter((purchase) => purchase.bill).length,
      payment: purchases.reduce((sum, purchase) => sum + purchase.payments.length, 0),
    },
    pendingPurchaseOrders: purchases.filter((purchase) => purchase.orderDate && !purchase.orderApproved).length,
    bankDocuments: {
      payment: banking.documents.filter((document) => document.kind === "payment").length,
      receipt: banking.documents.filter((document) => document.kind === "receipt").length,
      transfer: banking.transfers.length,
      journal: banking.journals.length + 1,
    },
    unpaidInvoices: unpaid,
    overdueInvoices: overdue,
    topCustomer: { customer: leader[0], total: toMoney(leader[1]), tied: ranking.filter(([, total]) => total === leader[1]).length },
    profitAndLoss: calendar.fiscalYears.map((year) => ({
      from: year.start,
      asOf: year.end < asOf ? year.end : asOf,
      salesRevenue: toMoney(revenueByYear.get(year.start) ?? 0),
      costOfSales: toMoney(cogsByYear.get(year.start) ?? 0),
      fxGain: toMoney(fxGain.get(year.start) ?? 0),
      fxLoss: toMoney(fxLoss.get(year.start) ?? 0),
      accounts: Object.fromEntries(
        [...(expenseByYear.get(year.start) ?? new Map<string, number>()).entries()].sort().map(([code, cents]) => [code, toMoney(cents)]),
      ),
    })),
  };
}

export { toCents };

/**
 * Replays every planned bank movement by date (opening capital, customer
 * settlements, supplier payments, bank documents, transfers and asset purchases)
 * and reports each account’s lowest balance, taking a day’s outflows before its inflows.
 */
function lowestBankBalances({ masters, sales, purchases, banking, assets }: Pick<PlanSet, "masters" | "sales" | "purchases" | "banking" | "assets">) {
  const bankFor = (currency: string) => masters.banks.findIndex((bank) => bank.currency === currency);
  const flows: { date: string; bank: number; cents: number }[] = [];
  for (const bank of masters.banks) flows.push({ date: calendar.firstDate, bank: bank.index, cents: bank.openingCapital });
  for (const invoice of sales.invoices)
    if (invoice.posted) for (const settlement of invoice.settlements) flows.push({ date: settlement.date, bank: bankFor(invoice.currency), cents: settlement.amount });
  for (const purchase of purchases)
    if (purchase.bill) for (const payment of purchase.payments) flows.push({ date: payment.date, bank: bankFor("PKR"), cents: -payment.amount });
  for (const document of banking.documents)
    for (const line of document.lines) flows.push({ date: document.date, bank: document.bank, cents: document.kind === "receipt" ? line.amount : -line.amount });
  for (const transfer of banking.transfers) {
    flows.push({ date: transfer.date, bank: transfer.from, cents: -transfer.amount });
    flows.push({ date: transfer.date, bank: transfer.to, cents: transfer.amount });
  }
  for (const purchase of assets)
    flows.push({ date: purchase.date, bank: purchase.bank, cents: -purchase.units.reduce((sum, unit) => sum + unit.cost, 0) });
  flows.sort((a, b) => a.date.localeCompare(b.date) || a.cents - b.cents);
  const balance = masters.banks.map(() => 0);
  const lowest = masters.banks.map(() => ({ cents: Infinity, date: calendar.firstDate as string }));
  for (const flow of flows) {
    balance[flow.bank]! += flow.cents;
    if (flow.cents < 0 && balance[flow.bank]! < lowest[flow.bank]!.cents) lowest[flow.bank] = { cents: balance[flow.bank]!, date: flow.date };
  }
  return masters.banks.map((bank, index) => ({
    name: bank.name,
    currency: bank.currency,
    balance: toMoney(Number.isFinite(lowest[index]!.cents) ? lowest[index]!.cents : balance[index]!),
    date: lowest[index]!.date,
  }));
}
