import { bankAccountDirectoryQuerySchema, decimal, type AssistantEvidence } from "@nexora/contracts";
import type { BankingActorContext } from "../../banking/source-repository.js";
import type { adviceTopics } from "../intents/catalogue.js";
import { companyToday, money, type AssistantSources } from "../records.js";
import { cents, profitAndLoss } from "../report-answers.js";

export type AdviceTopic = (typeof adviceTopics)[number];

/** One labelled figure, quoted exactly as advice may repeat it. */
export interface Fact {
  label: string;
  value: string;
}

/** The only figures advice may use: read from the company's own Nexora data, with links to their sources. */
export interface AdvicePack {
  topic: AdviceTopic;
  asOf: string;
  facts: Fact[];
  basedOn: AssistantEvidence[];
}

/** Calendar months (YYYY-MM-01 to month end) before the one containing `today`, oldest first. */
export function previousMonths(today: string, count: number) {
  const [year, month] = today.split("-").map(Number) as [number, number];
  return Array.from({ length: count }, (_, index) => {
    const start = new Date(Date.UTC(year, month - 1 - (count - index), 1));
    const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0));
    return {
      label: start.toISOString().slice(0, 7),
      from: start.toISOString().slice(0, 10),
      to: end.toISOString().slice(0, 10),
    };
  });
}

const percent = (part: bigint, whole: bigint) =>
  whole === 0n ? "0%" : `${(Number((part * 10_000n) / whole) / 100).toFixed(1)}%`;

/** The figures for one advice topic, or undefined when the company has no data for it (or access is refused). */
export async function buildAdvicePack(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  topic: AdviceTopic,
): Promise<AdvicePack | undefined> {
  const asOf = await companyToday(sources, context, company);
  const facts: Fact[] = [];
  const basedOn: AssistantEvidence[] = [];
  const fact = (label: string, value: string) => facts.push({ label, value });

  const ageing = async (side: "receivable" | "payable") => {
    const totals = await sources.subledger?.ageingTotals?.(context, company, side, asOf);
    const name = side === "receivable" ? "Receivables" : "Payables";
    for (const row of totals?.currencies ?? []) {
      const outstanding = decimal(row.outstanding, 8, true);
      if (outstanding === 0n) continue;
      fact(`${name} outstanding (${row.currency}, ${row.items} open items)`, money(row.outstanding, row.currency));
      fact(`${name} not yet due (${row.currency})`, money(row.current, row.currency));
      fact(`${name} 1–30 days overdue (${row.currency})`, money(row.days_1_30, row.currency));
      fact(
        `${name} 31–90 days overdue (${row.currency})`,
        money(cents(decimal(row.days_31_60, 8, true) + decimal(row.days_61_90, 8, true)), row.currency),
      );
      fact(`${name} over 90 days overdue (${row.currency})`, money(row.days_over_90, row.currency));
      fact(
        `Share of ${name.toLowerCase()} over 90 days overdue (${row.currency})`,
        percent(decimal(row.days_over_90, 8, true), outstanding),
      );
    }
  };
  const monthly = async (measures: ("revenue" | "expenses")[]) => {
    const reports = sources.financeReports;
    if (!reports?.run) return;
    for (const month of previousMonths(asOf, 3)) {
      const result = await profitAndLoss(reports, context, company, month.from, month.to);
      if (measures.includes("revenue"))
        fact(`Revenue in ${month.label}`, money(cents(result.revenue), result.currency));
      if (measures.includes("expenses"))
        fact(`Expenses in ${month.label}`, money(cents(result.expenses), result.currency));
    }
  };

  switch (topic) {
    case "cash-flow": {
      const accounts = await sources.banking?.listAccounts(
        context,
        bankAccountDirectoryQuerySchema.parse({ company_id: company, limit: 20 }),
      );
      for (const account of accounts?.items ?? []) {
        const balance = money(cents(decimal(account.ledger_balance, 8, true)), account.currency);
        fact(`Bank balance: ${account.account_name}`, balance);
        basedOn.push({
          source: "bank-account",
          record_id: account.id,
          label: account.account_name,
          detail: `Ledger balance: ${balance}`,
        });
      }
      await ageing("receivable");
      await ageing("payable");
      await monthly(["revenue", "expenses"]);
      break;
    }
    case "receivables": {
      await ageing("receivable");
      const overdue = (await sources.sales?.overdueInvoices(context, company)) ?? [];
      fact("Overdue customer invoices", String(overdue.length));
      for (const invoice of [...overdue]
        .sort((a, b) => (decimal(b.overdue, 8, true) > decimal(a.overdue, 8, true) ? 1 : -1))
        .slice(0, 5)) {
        const amount = money(cents(decimal(invoice.overdue, 8, true)), invoice.currency);
        fact(`Overdue invoice ${invoice.code}`, amount);
        basedOn.push({
          source: "sales-invoice",
          record_id: invoice.id,
          label: invoice.code,
          detail: `Overdue: ${amount}`,
        });
      }
      break;
    }
    case "payables":
      await ageing("payable");
      break;
    case "inventory": {
      const valuation = await sources.stock?.valuationSummary?.(context, company, asOf);
      const total = valuation?.rows[0];
      if (valuation && total) fact("Inventory value", money(cents(decimal(total.total, 8, true)), valuation.currency));
      // D9 (I5): entries kept in another currency are listed apart, never added to the base value.
      for (const other of valuation?.others ?? [])
        fact(
          `Stock entries kept in ${other.currency} (not converted or included above)`,
          `${money(other.total, other.currency)} in ${other.count} movement${other.count === 1 ? "" : "s"}`,
        );
      const low = (await sources.inventory?.belowLowStockLevel(context, company)) ?? [];
      fact("Products below their low-stock level", String(low.length));
      for (const product of low.slice(0, 5)) {
        const detail = `On hand ${product.on_hand}${product.unit ? " " + product.unit : ""}, low-stock level ${product.level}`;
        fact(`Low stock: ${product.code} ${product.name}`, detail);
        basedOn.push({ source: "product", record_id: product.id, label: product.code, detail });
      }
      break;
    }
    case "expenses": {
      const reports = sources.financeReports;
      if (!reports?.run) break;
      const [first, , last] = previousMonths(asOf, 3);
      const result = await profitAndLoss(reports, context, company, first!.from, last!.to);
      fact(`Expenses from ${first!.from} to ${last!.to}`, money(cents(result.expenses), result.currency));
      const accounts = result.rows
        .filter((row) => row.type === "expense" && decimal(row.balance, 8, true) > 0n)
        .sort((a, b) => (decimal(b.balance, 8, true) > decimal(a.balance, 8, true) ? 1 : -1))
        .slice(0, 5);
      for (const account of accounts) {
        const amount = money(cents(decimal(account.balance, 8, true)), result.currency);
        fact(`Expense account ${account.code} ${account.name}`, amount);
        fact(`Share of expenses: ${account.code}`, percent(decimal(account.balance, 8, true), result.expenses));
        basedOn.push({
          source: "nominal-account",
          record_id: account.id,
          label: account.code,
          detail: `${account.name}: ${amount}`,
        });
      }
      await monthly(["expenses"]);
      break;
    }
    case "sales": {
      const reports = sources.financeReports;
      for (const month of previousMonths(asOf, 3)) {
        const rows = (await sources.sales?.salesTotal?.(context, company, month.from, month.to)) ?? [];
        const first = rows[0];
        if (first && first.currencies === 1)
          fact(`Sales in ${month.label}`, money(cents(decimal(first.total, 8, true)), first.base_currency));
      }
      const leaders = (await sources.sales?.topCustomerSales?.(context, company)) ?? [];
      const leader = leaders[0];
      if (leader) {
        const total = money(cents(decimal(leader.total, 8, true)), leader.base_currency);
        fact(`Top customer by sales: ${leader.customer_name}`, total);
        basedOn.push({
          source: "customer",
          record_id: leader.customer_id,
          label: leader.customer_code,
          detail: `${leader.customer_name}: ${total}`,
        });
      }
      if (!reports) break;
      break;
    }
  }
  // Facts without a linkable record still need something to point at: the figures stand alone then.
  const meaningful = facts.filter((entry) => !/^0(\.0+)?%?$|^[A-Z]{3} 0\.00$/.test(entry.value));
  return meaningful.length ? { topic, asOf, facts, basedOn } : undefined;
}
