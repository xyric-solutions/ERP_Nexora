import type { MasterPlan, PlannedProduct } from "./plan-masters.js";
import { addDays, type Random } from "./random.js";
import { calendar, type Volumes } from "./volumes.js";

/**
 * Pure sales plan: quotations → orders → invoices, deliveries → returns,
 * customer settlements and credit notes. Prices are integer cents in the
 * document currency; USD prices are whole dollars so every PKR conversion at
 * the (two-decimal) monthly rate is exact.
 */

export interface SalesLine {
  product: number;
  quantity: number;
  /** Unit price in document-currency cents. */
  price: number;
}

export interface PlannedQuotation {
  index: number;
  customer: number;
  date: string;
  lines: SalesLine[];
  outcome: "converted" | "approved" | "draft";
}

export interface PlannedOrder {
  index: number;
  customer: number;
  quotation: number | null;
  date: string;
  lines: SalesLine[];
  approved: boolean;
  /** Warehouse every line ships from (deliverable orders only). */
  warehouse: number | null;
}

export interface PlannedSettlement {
  index: number;
  date: string;
  /** Cents in the invoice currency. */
  amount: number;
}

export interface PlannedCredit {
  index: number;
  date: string;
  /** Credits one unit of the invoice's first line. */
  amount: number;
}

export interface PlannedInvoice {
  index: number;
  customer: number;
  currency: "PKR" | "USD";
  order: number | null;
  date: string;
  dueDate: string;
  lines: SalesLine[];
  posted: boolean;
  settlements: PlannedSettlement[];
  credit: PlannedCredit | null;
}

export interface PlannedDelivery {
  index: number;
  order: number;
  date: string;
  warehouse: number;
  return: { index: number; date: string } | null;
}

export interface SalesPlan {
  quotations: PlannedQuotation[];
  orders: PlannedOrder[];
  invoices: PlannedInvoice[];
  deliveries: PlannedDelivery[];
}

const lastDate = calendar.asOf;
const firstDocumentDate = addDays(calendar.firstDate, 1);

export const invoiceTotal = (invoice: { lines: SalesLine[] }) =>
  invoice.lines.reduce((sum, line) => sum + line.quantity * line.price, 0);

export function salesPlan(seed: Random, volumes: Volumes, masters: MasterPlan): SalesPlan {
  const random = seed.fork("sales");
  const customers = masters.customers.filter((customer) => customer.status === "active");
  const sellable = masters.products.filter((product) => product.group === "stocked" || product.group === "service");
  const stocked = masters.products.filter((product) => product.group === "stocked");
  const priceFor = (product: PlannedProduct, currency: "PKR" | "USD") =>
    currency === "PKR" ? product.salePrice : Math.max(1, Math.round(product.salePrice / 100 / 280)) * 100;
  const linesFor = (currency: "PKR" | "USD", pool: readonly PlannedProduct[]): SalesLine[] =>
    random.sample(pool, random.int(1, Math.min(4, pool.length))).map((product) => ({
      product: product.index,
      quantity: product.type === "service" ? random.int(1, 12) : random.int(1, 25),
      price: priceFor(product, currency),
    }));

  const quotations: PlannedQuotation[] = Array.from({ length: volumes.quotations }, (_, index) => {
    const customer = random.pick(customers);
    return {
      index,
      customer: customer.index,
      date: random.date(firstDocumentDate, addDays(lastDate, -10)),
      lines: linesFor(customer.currency, sellable),
      outcome: random.weighted([["converted", 60], ["approved", 25], ["draft", 15]] as const),
    };
  });

  const orders: PlannedOrder[] = [];
  for (const quotation of quotations.filter((row) => row.outcome === "converted")) {
    if (orders.length >= volumes.salesOrders) break;
    orders.push({
      index: orders.length,
      customer: quotation.customer,
      quotation: quotation.index,
      date: addDays(quotation.date, random.int(0, 10)),
      lines: quotation.lines,
      approved: true,
      warehouse: null,
    });
  }
  // Deliverable orders contain only stocked goods from one warehouse, so stock is always on hand.
  const deliverableTarget = Math.min(volumes.salesDeliveries, volumes.salesOrders - orders.length);
  while (orders.length < volumes.salesOrders) {
    const customer = random.pick(customers);
    const deliverable = orders.filter((order) => order.warehouse !== null).length < deliverableTarget;
    const warehouse = deliverable ? random.int(0, masters.warehouses.length - 1) : null;
    const pool = warehouse === null ? sellable : stocked.filter((product) => product.warehouse === warehouse);
    orders.push({
      index: orders.length,
      customer: customer.index,
      quotation: null,
      date: random.date(firstDocumentDate, addDays(lastDate, -5)),
      lines: linesFor(customer.currency, pool.length ? pool : stocked).map((line) => (warehouse === null ? line : { ...line, quantity: random.int(1, 10) })),
      approved: deliverable || random.chance(0.9),
      warehouse: pool.length ? warehouse : null,
    });
  }

  const deliveries: PlannedDelivery[] = [];
  const returnTarget = volumes.salesReturns;
  for (const order of orders.filter((row) => row.warehouse !== null && row.approved)) {
    const date = addDays(order.date, random.int(1, 7));
    if (date > lastDate) continue;
    const returnDate = addDays(date, random.int(2, 15));
    const withReturn = deliveries.filter((row) => row.return).length < returnTarget && random.chance(0.3) && returnDate <= lastDate;
    deliveries.push({
      index: deliveries.length,
      order: order.index,
      date,
      warehouse: order.warehouse!,
      return: withReturn ? { index: deliveries.filter((row) => row.return).length, date: returnDate } : null,
    });
  }

  const invoices: PlannedInvoice[] = [];
  const invoiceFrom = (customer: number, order: number | null, date: string, lines: SalesLine[]) => {
    const currency = masters.customers[customer]!.currency;
    const dueDate = addDays(date, random.pick([0, 15, 30, 45, 60]));
    const total = invoiceTotal({ lines });
    const posted = random.chance(0.95);
    const outcome = posted ? random.weighted([["paid", 45], ["part-paid", 15], ["unpaid", 40]] as const) : "unpaid";
    const settlements: PlannedSettlement[] = [];
    let credit: PlannedCredit | null = null;
    if (outcome !== "unpaid") {
      const settleDate = addDays(date, random.int(3, 90));
      if (settleDate <= lastDate) {
        const amount = outcome === "paid" ? total : Math.max(100, Math.round((total * random.int(30, 70)) / 100 / 100) * 100);
        if (amount < total || outcome === "paid") settlements.push({ index: 0, date: settleDate, amount });
      }
    } else if (posted) {
      const creditDate = addDays(date, random.int(3, 30));
      const amount = lines[0]!.price;
      if (creditDate <= lastDate && amount < total && random.chance(0.25)) credit = { index: 0, date: creditDate, amount };
    }
    invoices.push({ index: invoices.length, customer, currency, order, date, dueDate, lines, posted, settlements, credit });
  };
  for (const order of orders.filter((row) => row.approved)) {
    if (invoices.length >= volumes.salesInvoices) break;
    const date = addDays(order.date, random.int(0, 15));
    if (date <= lastDate && random.chance(0.7)) invoiceFrom(order.customer, order.index, date, order.lines);
  }
  while (invoices.length < volumes.salesInvoices) {
    const customer = random.pick(customers);
    invoiceFrom(customer.index, null, random.date(firstDocumentDate, addDays(lastDate, -1)), linesFor(customer.currency, sellable));
  }

  // Number credit notes and settlements in date order (indexes only label idempotency keys).
  let creditIndex = 0;
  let settlementIndex = 0;
  for (const invoice of invoices) {
    if (invoice.credit) {
      if (creditIndex >= volumes.salesCredits) invoice.credit = null;
      else invoice.credit.index = creditIndex++;
    }
    for (const settlement of invoice.settlements) settlement.index = settlementIndex++;
  }

  return { quotations, orders, invoices, deliveries };
}
