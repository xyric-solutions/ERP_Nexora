import assert from "node:assert/strict";
import * as contract from "@nexora/contracts";
import { SourceChartTemplateRepository } from "../../server/api/src/modules/finance/templates/source-repository.js";
import { SourceFiscalCalendarRepository } from "../../server/api/src/modules/master-data/fiscal-calendars/source-repository.js";
import { SourceFinancePeriodRepository } from "../../server/api/src/modules/finance/periods/source-repository.js";
import { SourceFinanceCurrencyRepository } from "../../server/api/src/modules/finance/currencies/source-repository.js";
import { corr, loadActors, type Actors } from "./actors.js";
import { scaleKey, type Checkpoint } from "./checkpoint.js";
import { operator, pool, tenant, tenantQuery } from "./guard.js";
import { calendar } from "./volumes.js";

const reason = "Assistant Scale Test dataset setup";

/** Deterministic PKR per USD for the month containing `date` (first-of-month rates). */
export function usdRate(date: string) {
  const [year, month] = date.split("-").map(Number) as [number, number];
  const index = (year - 2025) * 12 + (month - 7);
  return (278.5 + index * 0.35 + (index % 3) * 0.15).toFixed(4);
}

/** First day of every month from the first data month up to the as-of month. */
export function rateMonths() {
  const months: string[] = [];
  for (let cursor: string = calendar.firstDate; cursor <= calendar.asOf; ) {
    months.push(cursor);
    const [year, month] = cursor.split("-").map(Number) as [number, number];
    cursor = month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, "0")}-01`;
  }
  return months;
}

async function companyIdByCode(code: string) {
  const row = await tenantQuery<{ id: string }>(
    "select id from organization_unit where tenant_id=$1 and type='company' and code=$2",
    [tenant, code],
  );
  return row[0]?.id;
}

/**
 * Creates and configures CO-003 through the governed setup services:
 * chart + base currency (business setup), checker/poster access, two fiscal
 * years of open periods, and USD with monthly rates. Every step is idempotent.
 */
export async function setUpScaleCompany(
  progress: Checkpoint,
  scaleCompanyName: string,
): Promise<{ companyId: string; actors: Actors }> {
  const original = await companyIdByCode("CO-001");
  assert(original, "The original synthetic company CO-001 is missing.");
  const bootstrapActors = await loadActors(original);

  const companyId = await progress.step("company:setup", async () => {
    const result = await new SourceChartTemplateRepository(pool).initializeBusiness(
      bootstrapActors.maker,
      contract.businessSetupInputSchema.parse({
        company_name: scaleCompanyName,
        business_nature_key: "other",
        organisation_type: "other",
        country_code: "PK",
        base_currency: "PKR",
        financial_year_start_month: 7,
        accounting_method: "accrual",
      }),
      scaleKey("company", "setup"),
      corr(),
    );
    return result.setup.company_id;
  });
  const code = await tenantQuery<{ code: string; name: string }>(
    "select code,name from organization_unit where tenant_id=$1 and id=$2",
    [tenant, companyId],
  );
  assert.equal(code[0]?.name, scaleCompanyName, "Business setup returned an unexpected company");
  assert.notEqual(code[0]?.code, "CO-001", "The Scale Test company must not be CO-001");

  await progress.step("company:access:v2", async () => {
    const db = await operator.connect();
    try {
      await db.query("begin");
      await db.query("select set_config('nexora.tenant_id',$1,true)", [tenant]);
      for (const user of [bootstrapActors.userIds.checker, bootstrapActors.userIds.poster]) {
        // is_default=false: each user already has one default company, and a second
        // default would be silently skipped by the partial unique index.
        await db.query(
          `insert into security_user_company_access (tenant_id,access_id,user_id,company_id,is_default,granted_by,source_kind,source_reference)
           values ($1,$2,$3,$4,false,$5,'governed_administration','assistant-scale-dataset') on conflict do nothing`,
          [tenant, `${user}-access-${companyId}`, user, companyId, bootstrapActors.userIds.maker],
        );
      }
      // `on conflict do nothing` can hide a skipped grant, so confirm both rows exist.
      const granted = await db.query(
        "select user_id from security_user_company_access where tenant_id=$1 and company_id=$2 and user_id = any($3)",
        [tenant, companyId, [bootstrapActors.userIds.checker, bootstrapActors.userIds.poster]],
      );
      assert.equal(granted.rowCount, 2, "Checker and poster company access was not granted");
      await db.query("commit");
    } catch (error) {
      await db.query("rollback");
      throw error;
    } finally {
      db.release();
    }
    return true;
  });

  const actors = await loadActors(companyId);
  const calendars = new SourceFiscalCalendarRepository(pool);
  const periods = new SourceFinancePeriodRepository(pool);
  for (const year of calendar.fiscalYears) {
    await progress.step(`company:fiscal-year:${year.year}`, async () => {
      const created = await calendars.create(
        actors.maker,
        contract.createFiscalCalendarSchema.parse({ company_id: companyId, period_start: year.start }),
        scaleKey("fiscal-year", year.year),
        corr(),
      );
      const closed = created.periods.filter((period) => period.status !== "open");
      if (closed.length)
        await periods.change(
          actors.maker,
          created.calendar.id,
          contract.changeFiscalPeriodsSchema.parse({
            company_id: companyId,
            periods: closed.map((period) => ({ id: period.id, expected_version: period.version })),
            status: "open",
            reason,
          }),
          scaleKey("fiscal-year", year.year, "open"),
          corr(),
        );
      return created.calendar.id;
    });
  }

  const currencies = new SourceFinanceCurrencyRepository(pool);
  const [firstMonth, ...laterMonths] = rateMonths();
  await progress.step("company:usd", async () => {
    await currencies.activateCompanyCurrency(
      actors.maker,
      contract.activateCompanyCurrencyRequestSchema.parse({
        company_id: companyId,
        country_code: "US",
        currency_code: "USD",
        rate: usdRate(firstMonth!),
        effective_date: firstMonth,
      }),
      scaleKey("currency", "usd"),
      corr(),
    );
    return true;
  });
  for (const month of laterMonths)
    await progress.step(`company:usd-rate:${month}`, async () => {
      await currencies.createCompanyCurrencyRate(
        actors.maker,
        contract.createCompanyCurrencyRateRequestSchema.parse({
          company_id: companyId,
          source_currency: "USD",
          rate: usdRate(month),
          effective_date: month,
        }),
        scaleKey("usd-rate", month),
        corr(),
      );
      return true;
    });

  return { companyId, actors };
}
