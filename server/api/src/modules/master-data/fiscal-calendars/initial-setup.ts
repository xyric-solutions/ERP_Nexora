import { randomUUID } from "node:crypto";
import { monthlyFiscalPeriods } from "@nexora/contracts";
import type { PoolClient } from "pg";
import { calendarAudit, FiscalCalendarError, type CalendarContext } from "./transaction.js";

/** Caller owns authorization and the transaction. Only an empty first year is initialized;
 * existing periods, including closed ones, are never altered or extended. */
export async function initializeCompanyFiscalYear(
  client: PoolClient,
  context: CalendarContext,
  company: string,
  startMonth: number,
  correlation: string,
  now = new Date(),
  postingDate?: string,
) {
  await client.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [
    `nexora:calendar:${context.tenantId}:${company}`,
  ]);
  const calendars = (
    await client.query<{ id: string; company_id: string; period_start: string; period_end: string; status: string }>(
      "select id,company_id,period_start::text,period_end::text,status from fiscal_calendar where tenant_id=$1 and company_id=$2 order by period_start limit 2 for update",
      [context.tenantId, company],
    )
  ).rows;
  // Established companies continue to use the explicit fiscal-year/period controls.
  if (calendars.length > 1)
    throw new FiscalCalendarError(
      409,
      "FISCAL_SETUP_REVIEW_REQUIRED",
      "Multiple fiscal years exist. Review the posting date and periods in Company Setup.",
    );
  let calendar = calendars[0];
  if (calendar && (calendar.status !== "active" || Number(calendar.period_start.slice(5, 7)) !== startMonth))
    throw new FiscalCalendarError(
      409,
      "FISCAL_SETUP_REVIEW_REQUIRED",
      "The saved fiscal year differs from company setup or is inactive. Review it in Company Setup.",
    );
  if (!Number.isInteger(startMonth) || startMonth < 1 || startMonth > 12)
    throw new FiscalCalendarError(
      409,
      "FISCAL_SETUP_REQUIRED",
      "Choose a financial-year start month in company setup.",
    );
  const year = now.getUTCFullYear() - Number(now.getUTCMonth() + 1 < startMonth);
  const start = calendar?.period_start ?? `${year}-${String(startMonth).padStart(2, "0")}-01`;
  let months: ReturnType<typeof monthlyFiscalPeriods>;
  try {
    months = monthlyFiscalPeriods(start);
  } catch {
    throw new FiscalCalendarError(
      409,
      "FISCAL_SETUP_REVIEW_REQUIRED",
      "Review the saved fiscal-year boundaries in Company Setup.",
    );
  }
  if (calendar && months[11]!.period_end !== calendar.period_end)
    throw new FiscalCalendarError(
      409,
      "FISCAL_SETUP_REVIEW_REQUIRED",
      "The saved fiscal year is not twelve complete months. Review it in Company Setup.",
    );
  if (postingDate && (postingDate < start || postingDate > months[11]!.period_end))
    throw new FiscalCalendarError(
      409,
      "FISCAL_DATE_OUTSIDE_INITIAL_YEAR",
      "The posting date is outside the first financial year. Choose a date within the saved year or configure another year in Company Setup.",
    );
  if (calendar) {
    const count = (
      await client.query<{ count: number }>(
        "select count(*)::int as count from financial_period where tenant_id=$1 and company_id=$2",
        [context.tenantId, company],
      )
    ).rows[0]!.count;
    if (count === 12) return calendar.id;
    if (count > 0)
      throw new FiscalCalendarError(
        409,
        "FISCAL_SETUP_REVIEW_REQUIRED",
        "Some Finance periods already exist. Review the incomplete setup in Company Setup; existing periods were preserved.",
      );
  }
  if (!calendar) {
    calendar = {
      id: `fiscal-calendar-${randomUUID()}`,
      company_id: company,
      period_start: start,
      period_end: months[11]!.period_end,
      status: "active",
    };
    await client.query(
      "insert into fiscal_calendar(tenant_id,company_id,id,year,period_start,period_end,status) values($1,$2,$3,$4,$5,$6,'active')",
      [context.tenantId, company, calendar.id, year, start, calendar.period_end],
    );
    await calendarAudit(
      client,
      context,
      calendar,
      null,
      "calendar_created",
      null,
      "active",
      "Initial company financial setup.",
      correlation,
    );
  } else {
    await client.query(
      "update fiscal_calendar set row_version=row_version+1,updated_at=clock_timestamp() where tenant_id=$1 and company_id=$2 and id=$3",
      [context.tenantId, company, calendar.id],
    );
  }
  for (const month of months) {
    const period = { id: `financial-period-${randomUUID()}`, version: 1 };
    await client.query(
      "insert into financial_period(tenant_id,company_id,id,fiscal_calendar_id,period_number,period_start,period_end,status,created_at) values($1,$2,$3,$4,$5,$6,$7,'open',clock_timestamp())",
      [context.tenantId, company, period.id, calendar.id, month.period_number, month.period_start, month.period_end],
    );
    await calendarAudit(
      client,
      context,
      calendar,
      period,
      "period_created",
      null,
      "open",
      "Initial company financial setup; ready for entry.",
      correlation,
    );
  }
  return calendar.id;
}
