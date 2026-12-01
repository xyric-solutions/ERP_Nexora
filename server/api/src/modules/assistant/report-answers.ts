import { decimal, decimalText, type AssistantEvidence } from "@nexora/contracts";
import type { BankingActorContext } from "../banking/source-repository.js";
import type { ReportQuestion } from "./question.js";
import { status, type AssistantSources } from "./records.js";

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
): Promise<{ evidence: AssistantEvidence[]; summary: string; hasMore: boolean } | undefined> {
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
      const total = report?.rows[0];
      if (!report || !total) return;
      return {
        evidence: report.rows.map((row) =>
          cite(
            "stock-movement",
            row,
            `${status(row.kind)} on ${row.date} · Posted stock value change: ${report.currency} ${row.value}`,
          ),
        ),
        hasMore: total.count > limit,
        summary: `Total inventory value as of ${report.asOf}: ${report.currency} ${total.total}, from posted stock entries across all warehouses.`,
      };
    }
    case "fixed-asset-value": {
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
            return `${row.account_code} ${row.account_name}, period ending ${row.period_end}: ${report.currency} ${row.actual} posted against ${report.currency} ${allocated} allocated`;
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
  }
}
