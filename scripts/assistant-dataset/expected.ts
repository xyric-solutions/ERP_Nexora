import { usdRate } from "./company.js";
import type { MasterPlan } from "./plan-masters.js";
import { invoiceTotal, type SalesPlan } from "./plan-sales.js";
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
  lowStock: { current: number[]; afterFix: number[] };
  receivables: Record<string, AgeingTotals>;
  unpaidInvoices: number;
  overdueInvoices: number;
  /** Customer plan index with the highest posted sales (base currency, gross, less credits). */
  topCustomer: { customer: number; total: string; tied: number };
  /** Per fiscal year (start date) in PKR. */
  profitAndLoss: { from: string; asOf: string; salesRevenue: string; costOfSales: string; fxGain: string; fxLoss: string }[];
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

export function expectedFromPlan(masters: MasterPlan, sales: SalesPlan): Expected {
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
    })),
  };
}

export { toCents };
