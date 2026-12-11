import { decimal, decimalText, type AssistantEvidence } from "@nexora/contracts";
import type { BankingActorContext } from "../banking/source-repository.js";
import { fiscalReports } from "./fiscal-years.js";
import type { ReportPeriod, ReportQuestion } from "./question.js";
import { companyToday, money, status, type AssistantSources } from "./records.js";
import { dashboardSampleNote, grouped, groupedAmount } from "./live-figures.js";

function cite(
  source: AssistantEvidence["source"],
  record: { id: string; code: string },
  detail: string,
): AssistantEvidence {
  return { source, record_id: record.id, label: record.code, detail };
}

export async function readAssistantReport(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  intent: ReportQuestion,
  limit: number,
): Promise<
  | {
      evidence: AssistantEvidence[];
      summary: string;
      hasMore: boolean;
      /** A computed total: zero (nothing posted in the period) is an answer, with no records to cite. */
      total?: boolean;
    }
  | undefined
> {
  switch (intent.report) {
    case "financial-position": {
      const report = await sources.financeReports?.financialPosition(context, company, intent.asOf);
      const total = report?.rows[0];
      if (!report || !total) return;
      const { currency, asOf } = report;
      return {
        evidence: report.rows
          .filter((row) => row.linkable)
          .map((row) =>
            cite(
              "journal",
              row,
              `Posted ${row.date} · Asset change ${currency} ${row.assets} · Liability change ${currency} ${row.liabilities} · Equity change ${currency} ${row.equity}`,
            ),
          ),
        hasMore: total.count > limit || report.rows.some((row) => !row.linkable),
        summary: `Financial position as of ${asOf} from posted ledger entries. Assets: ${currency} ${total.asset_total}. Liabilities: ${currency} ${total.liability_total}. Equity, including accumulated earnings: ${currency} ${total.equity_total}.`,
      };
    }
    case "inventory-value": {
      const report = await sources.stock?.valuationSummary?.(context, company, intent.asOf);
      if (!report) return;
      const total = report.rows[0];
      // D9 (I5): stock entries kept in another currency are said separately, never added to the base total.
      const others = report.others ?? [];
      const apart = others.length
        ? ` Stock entries kept in another currency (posted while the company's base currency was different) are not converted or included: ${others
            .map(
              (other) =>
                `${money(other.total, other.currency)} in ${other.count} movement${other.count === 1 ? "" : "s"}`,
            )
            .join("; ")}.`
        : "";
      if (!total)
        return others.length
          ? {
              evidence: [],
              hasMore: false,
              total: true,
              summary: `No stock is valued in ${report.currency} as of ${report.asOf}.${apart}`,
            }
          : undefined;
      return {
        evidence: report.rows.map((row) =>
          cite(
            "stock-movement",
            row,
            `${status(row.kind)} on ${row.date} · Posted stock value change: ${report.currency} ${groupedAmount(row.value)}`,
          ),
        ),
        hasMore: total.count > limit,
        summary: `Total inventory value as of ${report.asOf}: ${report.currency} ${groupedAmount(total.total)}, from posted stock entries across all warehouses${report.products === undefined ? "" : `, covering ${grouped(report.products)} product${report.products === 1 ? "" : "s"} with stock on hand (${grouped(report.quantity ?? "0")} units in all)`}.${apart} ${dashboardSampleNote}`,
      };
    }
    case "fixed-asset-value": {
      // D8 (Phase FA): only assets in service, totalled per currency; assets not in service yet are said apart.
      const register = await sources.assetReports?.assistantRegister?.(context, company, { limit });
      if (register) {
        if (!register.currencies.length) return;
        const totals = register.currencies.map(
          (row) =>
            `${row.currency} ${row.net_book_value} on ${row.count} asset${row.count === 1 ? "" : "s"} (cost ${row.currency} ${row.cost}, accumulated depreciation ${row.currency} ${row.accumulated_depreciation}${/^0*(?:\.0*)?$/.test(row.impairment) ? "" : `, impairment ${row.currency} ${row.impairment}`})`,
        );
        const pending = register.pending.reduce((count, row) => count + row.count, 0);
        return {
          evidence: register.top.map((row) =>
            cite(
              "asset",
              { id: row.id, code: row.code },
              `${row.name} · Acquisition cost: ${row.currency} ${row.cost} · Net book value: ${row.currency} ${row.net_book_value}`,
            ),
          ),
          hasMore: register.currencies.reduce((count, row) => count + row.count, 0) > register.top.length,
          summary: `The net book value of fixed assets in service is ${totals.join("; ")}.${pending ? ` ${pending} asset${pending === 1 ? " isn't" : "s aren't"} in service yet (draft, submitted or approved) and ${pending === 1 ? "isn't" : "aren't"} counted.` : ""} Returned and disposed assets are excluded.`,
        };
      }
      const rows = (await sources.assetReports?.registerValue(context, company)) ?? [];
      const total = rows[0];
      if (!total) return;
      return {
        evidence: rows.map((row) =>
          cite(
            "asset",
            row,
            `${row.name} · Acquisition cost: ${row.currency} ${row.cost} · Net book value: ${row.currency} ${row.value}`,
          ),
        ),
        hasMore: total.count > limit,
        summary: `The fixed asset register has a total net book value of ${total.currency} ${total.total}. Recorded acquisition cost is ${total.currency} ${total.total_cost}. Totals exclude returned and disposed assets.`,
      };
    }
    case "budget-spend": {
      const results = await sources.budgetReports?.spendAgainstAllocations(context, company, intent.asOf);
      if (!results?.reports.length) return;
      const exceeded: AssistantEvidence[] = [];
      const reviewed: AssistantEvidence[] = [];
      const pending: AssistantEvidence[] = [];
      for (const { version, report } of results.reports) {
        if (!report) {
          pending.push(
            cite(
              "budget-version",
              version,
              `${version.name} · ${status(version.state)} · No approved allocation for this plan`,
            ),
          );
          continue;
        }
        const over = report.rows.filter(
          (row) =>
            ["expense", "asset"].includes(row.account_type) &&
            !row.unbudgeted &&
            decimal(row.actual, 8, true) > decimal(row.budget, 8, true) + decimal(row.transfers, 8, true),
        );
        if (!over.length) {
          reviewed.push(
            cite("budget-version", version, `${version.name} · No approved allocation exceeded by posted actuals`),
          );
          continue;
        }
        const detail = over
          .slice(0, 3)
          .map((row) => {
            const allocated = decimalText(decimal(row.budget, 8, true) + decimal(row.transfers, 8, true), 8);
            return `${row.account_code} ${row.account_name}, period ending ${row.period_end}: ${money(row.actual, report.currency)} posted against ${money(allocated, report.currency)} allocated`;
          })
          .join(" · ");
        exceeded.push(
          cite("budget-version", version, `${version.name} · ${over.length} exceeded allocations · ${detail}`),
        );
      }
      const approved = exceeded.length + reviewed.length;
      const outcome = !approved
        ? "No approved budget allocations were available for comparison."
        : exceeded.length
          ? `${exceeded.length} of ${approved} latest approved budget versions exceeded at least one allocation based on posted actuals.`
          : `Posted actuals did not exceed any allocation in the ${approved} latest approved budget versions reviewed.`;
      return {
        evidence: [...exceeded, ...reviewed, ...pending],
        hasMore: results.hasMore,
        summary: `As of ${results.asOf}. ${results.hasMore ? "Showing results for the first 20 plans. " : ""}${outcome}${approved && pending.length ? ` ${pending.length} other plans had no approved comparison version.` : ""}`,
      };
    }
    case "profit-loss": {
      const reports = sources.financeReports;
      if (!reports?.run) return;
      const window = await resolvePeriod(
        fiscalReports(sources),
        context,
        company,
        intent.period,
        await companyToday(sources, context, company),
      );
      if (!window) return;
      const { rows, currency, revenue, expenses } = await profitAndLoss(
        reports,
        context,
        company,
        window.from,
        window.to,
      );
      const money = (amount: bigint) => `${currency} ${groupedAmount(cents(amount))}`;
      const types =
        intent.measure === "revenue"
          ? ["revenue"]
          : intent.measure === "expenses"
            ? ["expense"]
            : ["revenue", "expense"];
      const accounts = rows
        .filter((row) => types.includes(row.type) && decimal(row.balance, 8, true) !== 0n)
        .sort((a, b) => (abs(decimal(b.balance, 8, true)) > abs(decimal(a.balance, 8, true)) ? 1 : -1));
      const figure = {
        revenue: `Revenue: ${money(revenue)}.`,
        expenses: `Expenses: ${money(expenses)}.`,
        profit: `Net ${revenue - expenses >= 0n ? "profit" : "loss"}: ${money(abs(revenue - expenses))} (revenue ${money(revenue)} less expenses ${money(expenses)}).`,
        statement: `Revenue ${money(revenue)}, expenses ${money(expenses)}, net ${revenue - expenses >= 0n ? "profit" : "loss"} ${money(abs(revenue - expenses))}.`,
      }[intent.measure];
      // Nothing posted to these accounts in the period: the figure is zero, not missing.
      if (!accounts.length)
        return {
          evidence: [],
          hasMore: false,
          total: true,
          summary: `${window.label} (${window.from} to ${window.to}), from posted ledger entries. ${figure} Nothing has been posted to ${
            intent.measure === "revenue" ? "revenue" : intent.measure === "expenses" ? "expense" : "revenue or expense"
          } accounts in this period yet.`,
        };
      return {
        evidence: accounts
          .slice(0, limit)
          .map((row) =>
            cite(
              "nominal-account",
              row,
              `${row.name} · ${row.type === "revenue" ? "Revenue" : "Expense"}: ${money(abs(decimal(row.balance, 8, true)))}`,
            ),
          ),
        hasMore: accounts.length > limit,
        summary: `${window.label} (${window.from} to ${window.to}), from posted ledger entries. ${figure}`,
      };
    }
    case "sales-total": {
      const reports = sources.financeReports;
      if (!sources.sales?.salesTotal || !reports?.fiscalYearContaining) return;
      const window = await resolvePeriod(
        fiscalReports(sources),
        context,
        company,
        intent.period,
        await companyToday(sources, context, company),
      );
      if (!window) return;
      const rows = await sources.sales.salesTotal(context, company, window.from, window.to);
      const first = rows[0];
      if (!first) {
        // No invoice or credit note was posted in the period: total sales are zero.
        const base = reports.run
          ? (
              await reports.run(context, {
                company_id: company,
                report: "profit_loss",
                from: window.from,
                as_of: window.to,
                limit: 1,
                offset: 0,
              })
            ).base_currency
          : "";
        return {
          evidence: [],
          hasMore: false,
          total: true,
          summary: `${window.label} (${window.from} to ${window.to}): total sales ${base ? `${base} ` : ""}0.00. No customer invoices or credit notes have been posted in this period yet; draft invoices and invoices waiting for approval are not counted until they are posted.`,
        };
      }
      if (first.currencies !== 1) return;
      const cents = (value: string) => groupedAmount(value.replace(/(\.\d{2})\d*$/, "$1"));
      return {
        evidence: rows
          .slice(0, limit)
          .map((row) =>
            cite(
              row.kind === "invoice" ? "sales-invoice" : "sales-credit",
              row,
              `${row.kind === "invoice" ? "Posted invoice" : "Posted credit note"}: ${row.base_currency} ${cents(row.amount)}`,
            ),
          ),
        hasMore: rows.length > limit,
        summary: `${window.label} (${window.from} to ${window.to}): total sales ${first.base_currency} ${cents(first.total)} from ${first.invoices} posted customer ${first.invoices === 1 ? "invoice" : "invoices"} less ${first.credits} credit ${first.credits === 1 ? "note" : "notes"}, including tax, in the base currency.`,
      };
    }
    case "sales-orders":
      return salesOrdersInPeriod(sources, context, company, intent.basis, intent.period, limit);
  }
}

const orders = (count: number) => `${count} sales ${count === 1 ? "order" : "orders"}`;

/**
 * Sales orders in a period, counted by both dates an order has: when it was created
 * (entered in Nexora) and its order date. They differ when orders are entered after
 * the date on the order, so the answer always gives both and says which is which.
 */
export async function salesOrdersInPeriod(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  basis: "created" | "dated",
  period: ReportPeriod,
  limit: number,
) {
  if (!sources.sales?.ordersInPeriod) return;
  const window = await resolvePeriod(
    fiscalReports(sources),
    context,
    company,
    period,
    await companyToday(sources, context, company),
  );
  if (!window) return;
  const found = await sources.sales.ordersInPeriod(context, company, window.from, window.to, basis);
  const were = (count: number) => (count === 1 ? "was" : "were");
  const are = (count: number) => (count === 1 ? "is" : "are");
  const [asked, other] =
    basis === "created"
      ? [
          `${orders(found.created)} (any status) ${were(found.created)} created in Nexora in this period (creation date)`,
          `By order date, ${found.dated} ${are(found.dated)} dated in this period`,
        ]
      : [
          `${orders(found.dated)} (any status) ${are(found.dated)} dated in this period (order date)`,
          `By creation date, ${found.created} ${were(found.created)} created in Nexora in this period`,
        ];
  const differ =
    found.created === found.dated
      ? ""
      : " The counts differ because the creation date is when an order was entered in Nexora and the order date is the date on the order, so orders entered later (such as imported older orders) fall in different periods.";
  const count = basis === "created" ? found.created : found.dated;
  return {
    evidence: found.orders
      .slice(0, limit)
      .map((row) =>
        cite(
          "sales-order",
          row,
          `Created ${row.created_on} · Order date ${row.document_date} · Status: ${status(row.state)}`,
        ),
      ),
    hasMore: count > Math.min(found.orders.length, limit),
    total: true,
    summary: `${window.label} (${window.from} to ${window.to}): ${asked}. ${other}.${differ}`,
  };
}

const abs = (value: bigint) => (value < 0n ? -value : value);
/** An 8-decimal ledger amount at currency precision. */
export const cents = (amount: bigint) => decimalText(amount, 8).replace(/(\.\d{2})\d*$/, "$1");

/**
 * Posted revenue and expenses between two dates, from the profit and loss report.
 * Balances are debit minus credit: revenue is credit-natured, so it is negated.
 */
export async function profitAndLoss(
  reports: Pick<NonNullable<AssistantSources["financeReports"]>, "run">,
  context: BankingActorContext,
  company: string,
  from: string,
  to: string,
) {
  const rows: { id: string; code: string; name: string; type: string; balance: string }[] = [];
  let currency = "";
  for (let offset = 0; ; offset += 100) {
    const page = await reports.run(context, {
      company_id: company,
      report: "profit_loss",
      from,
      as_of: to,
      limit: 100,
      offset,
    });
    currency = page.base_currency;
    rows.push(...page.rows);
    if (offset + 100 >= page.total_rows) break;
  }
  const revenue = rows
    .filter((row) => row.type === "revenue")
    .reduce((sum, row) => sum - decimal(row.balance, 8, true), 0n);
  const expenses = rows
    .filter((row) => row.type === "expense")
    .reduce((sum, row) => sum + decimal(row.balance, 8, true), 0n);
  return { rows, currency, revenue, expenses };
}
const day = (date: Date) => date.toISOString().slice(0, 10);
const addDays = (date: string, days: number) => day(new Date(Date.parse(date + "T00:00:00Z") + days * 86_400_000));

/**
 * Turns a period phrase into dates. Relative periods count from `today` in the
 * company's time zone and end today when they are still running.
 */
export async function resolvePeriod(
  reports: AssistantSources["financeReports"],
  context: BankingActorContext,
  company: string,
  period: ReportPeriod,
  today: string,
): Promise<{ from: string; to: string; label: string } | undefined> {
  const capped = (from: string, to: string, label: string) =>
    from > today ? undefined : { from, to: to < today ? to : today, label };
  if (period.kind === "range") return capped(period.from, period.to, "Period");
  if (period.kind === "fiscal-label") {
    const year = await reports?.fiscalYearContaining?.(context, company, `${period.startYear}-12-31`);
    return year
      ? capped(year.start, year.end, `Fiscal year ${period.startYear}-${String(period.startYear + 1).slice(2)}`)
      : undefined;
  }
  const [y, m] = today.split("-").map(Number) as [number, number];
  const back = period.offset === -1;
  switch (period.unit) {
    case "month": {
      const start = new Date(Date.UTC(y, m - 1 + (back ? -1 : 0), 1));
      const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0));
      return capped(day(start), day(end), back ? "Last month" : "This month to date");
    }
    case "quarter": {
      const quarter = Math.floor((m - 1) / 3) + (back ? -1 : 0);
      const start = new Date(Date.UTC(y, quarter * 3, 1));
      const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 3, 0));
      return capped(day(start), day(end), back ? "Last quarter" : "This quarter to date");
    }
    case "year": {
      const year = y + (back ? -1 : 0);
      return capped(`${year}-01-01`, `${year}-12-31`, back ? `Calendar year ${year}` : "This calendar year to date");
    }
    case "fiscal-year": {
      const current = await reports?.fiscalYearContaining?.(context, company, today);
      if (!current) return;
      if (!back) return capped(current.start, current.end, "This fiscal year to date");
      const previous = await reports?.fiscalYearContaining?.(context, company, addDays(current.start, -1));
      return previous ? capped(previous.start, previous.end, "Last fiscal year") : undefined;
    }
  }
}
