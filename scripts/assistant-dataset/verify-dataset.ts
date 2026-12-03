import * as contract from "@nexora/contracts";
import { loadConfig } from "../../server/api/src/config.js";
import { SourceBankingRepository } from "../../server/api/src/modules/banking/source-repository.js";
import { BankingIdentifierCrypto } from "../../server/api/src/modules/banking/crypto.js";
import { SourceSalesRepository } from "../../server/api/src/modules/sales/source-repository.js";
import { SubledgerReports } from "../../server/api/src/modules/finance/subledger/reports.js";
import { FixedAssetsService } from "../../server/api/src/modules/fixed-assets/service.js";
import { BudgetService } from "../../server/api/src/modules/budget/service.js";
import { SourceBudgetRepository } from "../../server/api/src/modules/budget/source-repository.js";
import { SourceHrRepository } from "../../server/api/src/modules/hr/source-repository.js";
import { SourceFleetRepository } from "../../server/api/src/modules/fleet/source-repository.js";
import { SourceManufacturingRepository } from "../../server/api/src/modules/manufacturing/source-repository.js";
import { loadActors } from "./actors.js";
import { closePools, pool } from "./guard.js";
import { createRepositories } from "./masters.js";
import { readRunRecord } from "./run-record.js";
import { toCents } from "./random.js";

interface Check {
  area: string;
  expected: string;
  actual: string;
}

// `--run=trial` / `--run=trial-2`; the full Scale Test run by default.
const label = process.argv.find((argument) => argument.startsWith("--run="))?.slice("--run=".length) ?? "full";
const record = await readRunRecord(label);
const checks: Check[] = [];
const check = (area: string, expected: unknown, actual: unknown) =>
  checks.push({ area, expected: String(expected), actual: String(actual) });
/** Walks a cursor-paged directory and counts every item. */
async function countPages(page: (cursor: string | null) => Promise<{ items: unknown[]; next_cursor: string | null }>) {
  let count = 0;
  let cursor: string | null = null;
  do {
    const result = await page(cursor);
    count += result.items.length;
    cursor = result.next_cursor;
  } while (cursor);
  return count;
}
/** Decimal strings from different sources differ in trailing zeros; compare numerically to the cent. */
const money = (value: string | null | undefined) => (value == null ? "missing" : Number(value).toFixed(2));

try {
  const company_id = record.companyId;
  const { maker } = await loadActors(company_id);
  const repos = createRepositories();
  const config = loadConfig();
  const banking = new SourceBankingRepository(pool, new BankingIdentifierCrypto(config.bankingDataEncryptionKey, config.bankingDataEncryptionKeyVersion));
  const { expected, ids } = record;

  const customers = await repos.subledger.customerMasters(maker, contract.customerMasterQuerySchema.parse({ company_id, limit: 1 }));
  check("Customers (total)", expected.counts.customers, customers.total);
  check("Products (listed)", expected.counts.products, await countPages((cursor) =>
    repos.inventory.list(maker, contract.productQuerySchema.parse({ company_id, limit: 100, ...(cursor ? { cursor } : {}) })),
  ));
  check("Suppliers (listed)", expected.counts.suppliers, await countPages((cursor) =>
    repos.procurement.suppliers(maker, contract.purchaseQuerySchema.parse({ company_id, limit: 100, ...(cursor ? { cursor } : {}) })),
  ));

  const valuation = await repos.stock.valuationSummary(maker, company_id, expected.asOf);
  check(`Inventory value as of ${expected.asOf}`, money(expected.inventoryValue), money(valuation.rows[0]?.total ?? "0"));

  for (const [index, bank] of expected.bankBalances.entries()) {
    const detail = await banking.getAccount(maker, ids.banks[index]!.bankAccountId);
    check(`Bank balance: ${bank.name} (${bank.currency})`, money(bank.balance), money(detail.ledger_balance));
  }
  // Realism: the plan never pays out of an account more than it holds on any day.
  for (const low of expected.lowestBankBalances)
    check(
      `Never overdrawn: ${low.name} (${low.currency})`,
      "not below zero",
      toCents(low.balance) >= 0 ? "not below zero" : `${low.currency} ${low.balance} on ${low.date}`,
    );

  const lowStock = await repos.inventory.belowLowStockLevel(maker, company_id);
  // Since the Phase 2 fix, tracked products that never had a stock entry count as zero on hand.
  const expectedLow = expected.lowStock.afterFix.slice(0, 21).map((index) => ids.products[index]);
  check(
    `Low-stock products (first 21 by code of ${expected.lowStock.afterFix.length}, incl. ${expected.lowStock.afterFix.length - expected.lowStock.current.length} never stocked)`,
    expectedLow.join(","),
    lowStock.map((row) => row.id).join(","),
  );

  // Sales documents by kind.
  const sales = new SourceSalesRepository(pool);
  for (const [kind, count] of Object.entries(expected.documents)) {
    const listed = await sales.list(maker, contract.salesQuerySchema.parse({ company_id, kind, limit: 1 }));
    check(`Sales documents: ${kind}`, count, listed.total);
  }

  // Receivables and payables ageing from the finance workspace, summed across parties per currency.
  const ageingFields = ["outstanding", "current", "days_1_30", "days_31_60", "days_61_90", "days_over_90"] as const;
  for (const [side, label, planned] of [["receivable", "Receivables", expected.receivables], ["payable", "Payables", expected.payables]] as const) {
    const ageing: Record<string, Record<string, number>> = {};
    for (let offset = 0; ; offset += 100) {
      const page = await repos.subledger.workspace(maker, contract.subledgerQuerySchema.parse({ company_id, as_of: expected.asOf, side, limit: 100, offset }));
      for (const balance of page.balances) {
        const totals = (ageing[balance.currency] ??= {});
        for (const field of ageingFields) totals[field] = (totals[field] ?? 0) + Number(balance[field]);
      }
      if (offset + 100 >= page.total_balances) break;
    }
    for (const currency of new Set([...Object.keys(planned), ...Object.keys(ageing)]))
      for (const field of ageingFields)
        check(`${label} ${currency} ${field}`, money(planned[currency]?.[field] ?? "0"), (ageing[currency]?.[field] ?? 0).toFixed(2));
  }

  // Procurement documents by kind, and orders still awaiting approval (the assistant's "pending purchases").
  const countPurchases = (kind: string, state?: string) =>
    countPages((cursor) =>
      repos.procurement.list(maker, contract.purchaseQuerySchema.parse({ company_id, kind, ...(state ? { state } : {}), limit: 100, ...(cursor ? { cursor } : {}) })),
    );
  for (const [kind, count] of Object.entries(expected.purchaseDocuments))
    check(`Purchase documents: ${kind}`, count, await countPurchases(kind));
  check("Purchase orders awaiting approval", expected.pendingPurchaseOrders, await countPurchases("order", "submitted"));

  const unpaid = await sales.unpaidInvoices(maker, company_id, expected.asOf);
  check("Unpaid invoices listed (capped at 21)", Math.min(expected.unpaidInvoices, 21), unpaid.length);
  const overdue = await sales.overdueInvoices(maker, company_id, expected.asOf);
  check("Overdue invoices listed (capped at 21)", Math.min(expected.overdueInvoices, 21), overdue.length);

  const top = await sales.topCustomerSales(maker, company_id, expected.asOf);
  check("Top customer by sales", ids.customers[expected.topCustomer.customer], top[0]?.customer_id);
  check("Top customer sales total (PKR)", money(expected.topCustomer.total), money(top[0]?.total));

  // Profit and loss lines the sales activity drives, per fiscal year.
  const reports = new SubledgerReports(repos.subledger);
  for (const year of expected.profitAndLoss) {
    const rows: { code: string; balance: string }[] = [];
    for (let offset = 0; ; offset += 100) {
      const page = await reports.run(maker, contract.subledgerReportQuerySchema.parse({ company_id, report: "profit_loss", from: year.from, as_of: year.asOf, limit: 100, offset }));
      rows.push(...page.rows);
      if (offset + 100 >= page.total_rows) break;
    }
    const sum = (match: (code: string) => boolean) => rows.filter((row) => match(row.code)).reduce((total, row) => total + Number(row.balance), 0);
    const label = `P&L ${year.from}..${year.asOf}`;
    check(`${label} sales revenue (4101xx)`, money(year.salesRevenue), Math.abs(sum((code) => code.startsWith("4101"))).toFixed(2));
    check(`${label} cost of sales (510401)`, money(year.costOfSales), Math.abs(sum((code) => code === "510401")).toFixed(2));
    check(`${label} realised FX gain (710706)`, money(year.fxGain), Math.abs(sum((code) => code === "710706")).toFixed(2));
    check(`${label} realised FX loss (710707)`, money(year.fxLoss), Math.abs(sum((code) => code === "710707")).toFixed(2));
    for (const [code, amount] of Object.entries(year.accounts))
      check(`${label} account ${code}`, money(amount), Math.abs(sum((row) => row === code)).toFixed(2));
  }

  // Fixed assets: the register total the assistant quotes.
  const fa = new FixedAssetsService(pool);
  const register = await fa.reports.registerValue(maker, company_id);
  check("Fixed assets net book value", money(expected.fixedAssets.netBookValue), money(register[0]?.total ?? "0"));
  check("Fixed assets cost (excluding disposed)", money(expected.fixedAssets.cost), money(register[0]?.total_cost ?? "0"));

  // Budgets: exceeded allocation rows per latest approved version, as the assistant counts them.
  // A failing report is a finding in itself: record it and continue with the other checks.
  const budgets = await new BudgetService(new SourceBudgetRepository(pool)).reporting.spendAgainstAllocations(maker, company_id).catch((error: Error) => {
    check("Budget spend report loads", "loads", `error: ${error.message.split("\n")[0]!.slice(0, 160)}`);
    return undefined;
  });
  if (budgets) for (const budget of expected.budgets.filter((row) => row.reviewedByAssistant)) {
    const found = budgets?.reports.find((row) => row.version.name.startsWith(budget.name));
    const over = found?.report?.rows.filter(
      (row) => ["expense", "asset"].includes(row.account_type) && !row.unbudgeted && Number(row.actual) > Number(row.budget) + Number(row.transfers),
    ).length;
    check(`Budget exceeded allocations: ${budget.name}`, budget.exceededRows, over ?? "missing");
  }

  // Workforce and fleet.
  const hr = new SourceHrRepository(pool);
  const registered = await hr.listEmployees(maker, contract.hrEmployeeDirectoryQuerySchema.parse({ company_id, limit: 1 }), "registered");
  check("Registered employees", expected.workforce.registeredEmployees, registered.total);
  const fleet = new SourceFleetRepository(pool);
  const fleetPages = async (read: (query: contract.FleetDirectoryQuery) => Promise<{ items: object[]; next_cursor: string | null }>) => {
    let count = 0;
    let amount = 0;
    let cursor: string | null = null;
    do {
      const page = await read(contract.fleetDirectoryQuerySchema.parse({ company_id, limit: 100, ...(cursor ? { cursor } : {}) }));
      count += page.items.length;
      amount += page.items.reduce((sum: number, item) => { const row = item as { amount?: string; total_amount?: string }; return sum + Number(row.amount ?? row.total_amount ?? 0); }, 0);
      cursor = page.next_cursor;
    } while (cursor);
    return { count, amount: amount.toFixed(2) };
  };
  check("Fleet vehicles", expected.workforce.vehicles, (await fleetPages((query) => fleet.vehicles(maker, query))).count);
  check("Fleet drivers", expected.workforce.drivers, (await fleetPages((query) => fleet.drivers(maker, query))).count);
  const fuel = await fleetPages((query) => fleet.fuel(maker, query));
  check("Fleet fuel entries", expected.workforce.fuelEntries, fuel.count);
  check("Fleet fuel amount", money(expected.workforce.fuelAmount), fuel.amount);
  const maintenance = await fleetPages((query) => fleet.maintenance(maker, query));
  check("Fleet maintenance entries", expected.workforce.maintenanceEntries, maintenance.count);
  check("Fleet maintenance amount", money(expected.workforce.maintenanceAmount), maintenance.amount);

  // Manufacturing.
  const manufacturing = new SourceManufacturingRepository(pool);
  const manufacturingPages = (read: (cursor: string | null) => Promise<{ items: unknown[]; next_cursor: string | null }>) => countPages(read);
  const mfgQuery = (cursor: string | null, extra: Record<string, unknown> = {}) =>
    contract.manufacturingDirectoryQuerySchema.parse({ company_id, limit: 100, ...extra, ...(cursor ? { cursor } : {}) });
  check("Bills of materials", expected.manufacturing.boms, await manufacturingPages((cursor) => manufacturing.boms(maker, mfgQuery(cursor))));
  check("Production plans", expected.manufacturing.plans, await manufacturingPages((cursor) => manufacturing.plans(maker, mfgQuery(cursor))));
  check("Manufacturing orders", expected.manufacturing.orders, await manufacturingPages((cursor) => manufacturing.orders(maker, mfgQuery(cursor))));

  const failures = checks.filter((item) => item.expected !== item.actual);
  for (const item of checks)
    console.log(`${item.expected === item.actual ? "PASS" : "FAIL"}  ${item.area}: expected ${item.expected}${item.expected === item.actual ? "" : `, Nexora returned ${item.actual}`}`);
  console.log(`\n${record.companyName}: ${checks.length - failures.length}/${checks.length} checks passed.`);
  process.exitCode = failures.length ? 1 : 0;
} finally {
  await closePools();
}
