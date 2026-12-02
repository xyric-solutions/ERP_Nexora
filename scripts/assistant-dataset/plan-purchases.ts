import { accountCodes } from "./accounts.js";
import type { MasterPlan } from "./plan-masters.js";
import { addDays, type Random } from "./random.js";
import { calendar, type Volumes } from "./volumes.js";

/**
 * Pure procurement plan: request → (RFQ) → order → goods receipt → bill →
 * supplier payments. Goods are bought at the product's planned unit cost, so
 * weighted-average cost never moves and stock values stay exact. Expense
 * chains (no product) debit an expense nominal when the bill posts.
 */
export interface PurchaseLine {
  product: number | null;
  /** Expense account code for non-stock lines. */
  expense: string | null;
  description: string;
  quantity: number;
  /** PKR cents. */
  price: number;
}

export interface PlannedSupplierPayment {
  index: number;
  date: string;
  amount: number;
}

export interface PlannedPurchase {
  index: number;
  supplier: number;
  /** Suppliers invited to the RFQ (includes the winning supplier); empty = no RFQ. */
  invited: number[];
  requestDate: string;
  lines: PurchaseLine[];
  /** Stops at "pending" = request left awaiting approval. */
  requestApproved: boolean;
  rfqDate: string | null;
  orderDate: string | null;
  orderApproved: boolean;
  receiptDate: string | null;
  bill: { date: string; dueDate: string; reference: string } | null;
  payments: PlannedSupplierPayment[];
}

const expenseServices: readonly [string, string][] = [
  ["710306", "Office and warehouse cleaning"],
  ["710203", "Staff safety training"],
  ["710503", "Delivery van servicing"],
  ["710402", "Electricity — workshop"],
  ["710302", "Warehouse rent"],
];

export const purchaseTotal = (purchase: { lines: PurchaseLine[] }) =>
  purchase.lines.reduce((sum, line) => sum + line.quantity * line.price, 0);

export function purchasePlan(seed: Random, volumes: Volumes, masters: MasterPlan): PlannedPurchase[] {
  const random = seed.fork("purchases");
  const lastDate = calendar.asOf;
  const goods = masters.products.filter((product) => product.group === "stocked" || product.group === "component");
  const purchases: PlannedPurchase[] = [];
  let ordered = 0;
  let paymentIndex = 0;
  for (let index = 0; index < volumes.purchaseRequests; index++) {
    const supplier = random.int(0, masters.suppliers.length - 1);
    const requestDate = random.date(addDays(calendar.firstDate, 1), addDays(lastDate, -20));
    const expense = random.chance(0.2) || !goods.length;
    const lines: PurchaseLine[] = expense
      ? [(() => {
          const [code, description] = random.pick(expenseServices);
          return { product: null, expense: code, description, quantity: 1, price: random.int(20, 600) * 500_00 };
        })()]
      : random.sample(goods, random.int(1, Math.min(3, goods.length))).map((product) => ({
          product: product.index,
          expense: null,
          description: product.name,
          quantity: random.int(10, 120),
          price: product.unitCost,
        }));
    const requestApproved = random.chance(0.95);
    const wantsOrder = requestApproved && ordered < volumes.purchaseOrders && random.chance(volumes.purchaseOrders / volumes.purchaseRequests + 0.05);
    const invited = wantsOrder && random.chance(0.5) && masters.suppliers.length > 1
      ? [supplier, (supplier + 1 + random.int(0, masters.suppliers.length - 2)) % masters.suppliers.length]
      : [];
    const rfqDate = invited.length ? addDays(requestDate, random.int(1, 3)) : null;
    const orderDate = wantsOrder ? addDays(rfqDate ?? requestDate, random.int(1, 5)) : null;
    if (orderDate) ordered++;
    const orderApproved = orderDate !== null && random.chance(0.92);
    const receiptDate = orderApproved ? addDays(orderDate!, random.int(3, 15)) : null;
    const billDate = receiptDate && random.chance(0.9) ? addDays(receiptDate, random.int(0, 7)) : null;
    const bill = billDate && billDate <= lastDate
      ? { date: billDate, dueDate: addDays(billDate, random.pick([15, 30, 45, 60])), reference: `SINV-${String(index + 1).padStart(5, "0")}` }
      : null;
    const payments: PlannedSupplierPayment[] = [];
    if (bill) {
      const outcome = random.weighted([["paid", 50], ["part-paid", 15], ["unpaid", 35]] as const);
      const date = addDays(bill.date, random.int(10, 60));
      const total = purchaseTotal({ lines });
      if (outcome !== "unpaid" && date <= lastDate)
        payments.push({ index: paymentIndex++, date, amount: outcome === "paid" ? total : Math.round((total * random.int(30, 70)) / 100 / 100) * 100 });
    }
    purchases.push({
      index,
      supplier,
      invited,
      requestDate,
      lines,
      requestApproved,
      rfqDate,
      orderDate,
      orderApproved,
      receiptDate: receiptDate && receiptDate <= lastDate ? receiptDate : null,
      bill: receiptDate && receiptDate <= lastDate ? bill : null,
      payments: receiptDate && receiptDate <= lastDate ? payments : [],
    });
  }
  return purchases;
}

export { accountCodes };
