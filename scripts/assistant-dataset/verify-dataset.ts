import * as contract from "@nexora/contracts";
import { loadConfig } from "../../server/api/src/config.js";
import { SourceBankingRepository } from "../../server/api/src/modules/banking/source-repository.js";
import { BankingIdentifierCrypto } from "../../server/api/src/modules/banking/crypto.js";
import { SourceSalesRepository } from "../../server/api/src/modules/sales/source-repository.js";
import { SubledgerReports } from "../../server/api/src/modules/finance/subledger/reports.js";
import { loadActors } from "./actors.js";
import { closePools, pool } from "./guard.js";
import { createRepositories } from "./masters.js";
import { readRunRecord } from "./run-record.js";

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

  const lowStock = await repos.inventory.belowLowStockLevel(maker, company_id);
  const expectedLow = expected.lowStock.current.slice(0, 21).map((index) => ids.products[index]);
  check("Low-stock products (current behaviour, first 21 by code)", expectedLow.join(","), lowStock.map((row) => row.id).join(","));
  console.log(
    `Note: after the Phase 2 low-stock fix, ${expected.lowStock.afterFix.length} products are expected (currently ${expected.lowStock.current.length}; ` +
      `${expected.lowStock.afterFix.length - expected.lowStock.current.length} tracked products have no stock entries).`,
  );

  // Sales documents by kind.
  const sales = new SourceSalesRepository(pool);
  for (const [kind, count] of Object.entries(expected.documents)) {
    const listed = await sales.list(maker, contract.salesQuerySchema.parse({ company_id, kind, limit: 1 }));
    check(`Sales documents: ${kind}`, count, listed.total);
  }

  // Receivables ageing from the finance workspace, summed across customers per currency.
  const ageing: Record<string, Record<string, number>> = {};
  for (let offset = 0; ; offset += 100) {
    const page = await repos.subledger.workspace(maker, contract.subledgerQuerySchema.parse({ company_id, as_of: expected.asOf, side: "receivable", limit: 100, offset }));
    for (const balance of page.balances) {
      const totals = (ageing[balance.currency] ??= {});
      for (const field of ["outstanding", "current", "days_1_30", "days_31_60", "days_61_90", "days_over_90"] as const)
        totals[field] = (totals[field] ?? 0) + Number(balance[field]);
    }
    if (offset + 100 >= page.total_balances) break;
  }
  for (const currency of new Set([...Object.keys(expected.receivables), ...Object.keys(ageing)]))
    for (const field of ["outstanding", "current", "days_1_30", "days_31_60", "days_61_90", "days_over_90"] as const)
      check(`Receivables ${currency} ${field}`, money(expected.receivables[currency]?.[field] ?? "0"), (ageing[currency]?.[field] ?? 0).toFixed(2));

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
  }

  const failures = checks.filter((item) => item.expected !== item.actual);
  for (const item of checks)
    console.log(`${item.expected === item.actual ? "PASS" : "FAIL"}  ${item.area}: expected ${item.expected}${item.expected === item.actual ? "" : `, Nexora returned ${item.actual}`}`);
  console.log(`\n${record.companyName}: ${checks.length - failures.length}/${checks.length} checks passed.`);
  process.exitCode = failures.length ? 1 : 0;
} finally {
  await closePools();
}
