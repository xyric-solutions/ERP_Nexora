import { fiscalCalendarQuerySchema, type FiscalCalendar } from "@nexora/contracts";
import type { BankingActorContext } from "../banking/source-repository.js";
import type { AssistantSources } from "./records.js";

/**
 * The company's fiscal year that contains a date (assistant plan, Phase A, D17).
 *
 * Finance's report helper picks any calendar whose generated periods cover the date (`limit 1`,
 * no order, no status), so a draft or closed calendar could win and a calendar with only some
 * periods generated gave a short year. Here the company's own calendars are read first: the
 * active one covering the date, with its declared first and last day. Only without a readable
 * calendar list does it fall back to the report helper, as before.
 */
export async function fiscalCalendars(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
): Promise<FiscalCalendar[] | undefined> {
  const calendars = sources.calendars;
  if (!calendars) return undefined;
  try {
    const items: FiscalCalendar[] = [];
    let after: string | undefined;
    for (let page = 0; page < 10; page += 1) {
      const found = await calendars.list.call(
        calendars,
        context,
        fiscalCalendarQuerySchema.parse({ company_id: company, limit: 100, ...(after ? { after } : {}) }),
      );
      items.push(...found.items);
      if (!found.next_cursor) break;
      after = found.next_cursor;
    }
    return items;
  } catch {
    // Without calendar access the report helper is used, as before.
    return undefined;
  }
}

const covering = (calendars: FiscalCalendar[], date: string) =>
  calendars
    .filter((entry) => entry.period_start <= date && date <= entry.period_end)
    // Active first; among equals, the latest year.
    .sort((a, b) => Number(b.status === "active") - Number(a.status === "active") || b.year - a.year)[0];

export async function fiscalYearOf(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  date: string,
): Promise<{ start: string; end: string; year?: number; status?: FiscalCalendar["status"] } | null> {
  const calendars = await fiscalCalendars(sources, context, company);
  if (calendars) {
    const found = covering(calendars, date);
    if (found?.status === "active")
      return { start: found.period_start, end: found.period_end, year: found.year, status: found.status };
  }
  return (await sources.financeReports?.fiscalYearContaining?.(context, company, date)) ?? null;
}

/**
 * The finance report source with its fiscal-year lookup reading active calendars first (D17).
 * Pass it wherever `sources.financeReports` resolved a fiscal period.
 */
export function fiscalReports(sources: AssistantSources): AssistantSources["financeReports"] {
  const reports = sources.financeReports;
  if (!sources.calendars) return reports;
  return {
    ...(reports ?? {}),
    financialPosition: reports?.financialPosition.bind(reports),
    run: reports?.run.bind(reports),
    fiscalYearContaining: (context: BankingActorContext, company: string, date: string) =>
      fiscalYearOf(sources, context, company, date),
  } as AssistantSources["financeReports"];
}
