import type { Pool, PoolClient } from "pg";

/** "Now" in a company's own time zone, as calendar dates (YYYY-MM-DD). */
export interface CompanyClock {
  /** IANA zone: the company's own, else its organisation's, else UTC. */
  timeZone: string;
  today: string;
  /** First and last day of the month containing `today`. */
  monthStart: string;
  monthEnd: string;
}

/**
 * The calendar in `timeZone` at the instant `now`. An unknown zone falls back to
 * UTC, so a bad stored value degrades to the old behaviour instead of failing.
 */
export function clockAt(timeZone: string, now = new Date()): CompanyClock {
  let zone = timeZone;
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-US", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  } catch {
    zone = "UTC";
    parts = new Intl.DateTimeFormat("en-US", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  }
  const part = (type: "year" | "month" | "day") => parts.find((entry) => entry.type === type)!.value;
  const [year, month, day] = [part("year"), part("month"), part("day")];
  const lastDay = new Date(Date.UTC(Number(year), Number(month), 0)).getUTCDate();
  return {
    timeZone: zone,
    today: `${year}-${month}-${day}`,
    monthStart: `${year}-${month}-01`,
    monthEnd: `${year}-${month}-${String(lastDay).padStart(2, "0")}`,
  };
}

/**
 * The company's clock, read inside the caller's transaction (which has already
 * set `nexora.tenant_id`). A company without its own zone uses its organisation's.
 */
export async function companyClock(
  client: Pick<PoolClient, "query">,
  tenantId: string,
  companyId: string,
  now = new Date(),
): Promise<CompanyClock> {
  const row = (
    await client.query<{ time_zone: string | null }>(
      `select coalesce(company.time_zone, tenant.time_zone) as time_zone
         from tenant
         left join organization_unit company
           on company.tenant_id = tenant.id and company.id = $2 and company.type = 'company'
        where tenant.id = $1`,
      [tenantId, companyId],
    )
  ).rows[0];
  return clockAt(row?.time_zone ?? "UTC", now);
}

/** Reads a company's clock in its own short transaction, for callers without one (the assistant). */
export class SourceCompanyClock {
  constructor(private readonly pool: Pool) {}

  async read(context: { tenantId: string }, companyId: string, now = new Date()): Promise<CompanyClock> {
    const client = await this.pool.connect();
    try {
      await client.query("begin read only");
      await client.query("select set_config('nexora.tenant_id',$1,true)", [context.tenantId]);
      const clock = await companyClock(client, context.tenantId, companyId, now);
      await client.query("commit");
      return clock;
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
}
