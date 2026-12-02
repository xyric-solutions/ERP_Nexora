import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DatabasePool } from "../../packages/db/src/index.js";
import { loginDirectorySecretVerifier } from "../../packages/db/src/index.js";
import { provisionTenant } from "../../server/api/src/modules/administration/tenant-provisioning.js";
import { SourceFiscalCalendarRepository } from "../../server/api/src/modules/master-data/fiscal-calendars/source-repository.js";
import { initializeCompanyFiscalYear } from "../../server/api/src/modules/master-data/fiscal-calendars/initial-setup.js";
import type { CalendarContext } from "../../server/api/src/modules/master-data/fiscal-calendars/transaction.js";
import { SourceFinanceJournalRepository } from "../../server/api/src/modules/finance/journals/source-repository.js";
import { createDisposableSourceDatabase } from "../security/disposable-source-database.js";
import {
  ensureSourceSuperAdministratorFixture,
  ensureCompanyCurrencyFixture,
  sourceTestTenantId as tenant,
} from "./source-security-fixture.js";

const url = process.env.TEST_SOURCE_BOOTSTRAP_DATABASE_URL;
(url ? describe : describe.skip)("initial company Finance periods", () => {
  let disposable: Awaited<ReturnType<typeof createDisposableSourceDatabase>>;
  let pool: DatabasePool;
  let repo: SourceFiscalCalendarRepository;
  let admin: CalendarContext;
  beforeAll(async () => {
    if (!url || !["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname))
      throw Error("Isolated loopback database required");
    disposable = await createDisposableSourceDatabase(url);
    pool = disposable.pool;
    await ensureSourceSuperAdministratorFixture(pool);
    await pool.query("select sync_super_administrator_permissions()");
    const permissions = (
      await pool.query<{ permission_key: string }>(
        "select permission_key from security_permission_definition where status='active'",
      )
    ).rows.map((p) => p.permission_key);
    admin = {
      tenantId: tenant,
      actor: {
        tenantId: tenant,
        userId: "r06.override-admin",
        roles: ["super_administrator"],
        permissions,
        email: "fiscal@example.invalid",
        displayName: "Synthetic fiscal admin",
        organizationName: "Synthetic",
        sessionVersion: 1,
      },
    };
    await pool.query("update tenant set financial_year_start_month=7 where id=$1", [tenant]);
    repo = new SourceFiscalCalendarRepository(pool);
  }, 120_000);
  afterAll(async () => {
    await disposable?.close();
  });
  async function company() {
    const id = `fiscal-initial-${randomUUID()}`;
    await pool.query(
      "insert into organization_unit(tenant_id,id,type,code,name,status) values($1,$2,'company',$2,'Synthetic initial fiscal setup','active')",
      [tenant, id],
    );
    await pool.query(
      "insert into security_user_company_access(tenant_id,access_id,user_id,company_id,is_default,granted_by,source_kind,source_reference) values($1,$2,$3,$4,false,$3,'governed_administration','synthetic-initial-fiscal')",
      [tenant, randomUUID(), admin.actor.userId, id],
    );
    return id;
  }
  it("registers a July organisation with all monthly periods ready immediately", async () => {
    const secret = randomBytes(32).toString("hex"),
      tenantId = `registration-${randomUUID()}`,
      password = randomBytes(24).toString("base64url");
    await pool.query(
      "insert into security_login_directory_state(singleton,secret_verifier,last_reconciled_at) values(true,$1,now()) on conflict(singleton) do update set secret_verifier=excluded.secret_verifier",
      [loginDirectorySecretVerifier(secret)],
    );
    const result = await provisionTenant(
      pool,
      {
        tenantId,
        username: `admin-${randomUUID()}`,
        loginDirectorySecret: secret,
        emailDelivery: null,
        registration: {
          organisation_type: "private_limited",
          organisation_name: "Synthetic July registration",
          country_code: "PK",
          financial_year_start_month: 7,
          base_currency: "PKR",
          admin_full_name: "Synthetic initial administrator",
          admin_email: `${randomUUID()}@example.invalid`,
          admin_password: password,
          admin_password_confirmation: password,
        },
      },
      new Date("2026-12-01T00:00:00Z"),
      randomUUID(),
    );
    expect(result?.status).toBe("created");
    expect(
      (
        await pool.query(
          "select period_start::text,period_end::text from fiscal_calendar where tenant_id=$1 and id=$2",
          [tenantId, result!.calendarId],
        )
      ).rows,
    ).toEqual([{ period_start: "2026-07-01", period_end: "2027-06-30" }]);
    expect(
      (
        await pool.query(
          "select count(*)::int n from financial_period where tenant_id=$1 and company_id=$2 and status='open'",
          [tenantId, result!.companyId],
        )
      ).rows[0].n,
    ).toBe(12);
    expect(
      (
        await pool.query("select count(*)::int n from fiscal_calendar_event where tenant_id=$1 and actor_id=$2", [
          tenantId,
          result!.userId,
        ])
      ).rows[0].n,
    ).toBe(13);
  });
  it("repairs the saved July year for December, with atomic audit, unchanged identity and idempotent retries", async () => {
    const id = await company(),
      calendar = randomUUID(),
      request = randomUUID();
    await pool.query(
      "insert into fiscal_calendar(tenant_id,company_id,id,year,period_start,period_end,status) values($1,$2,$3,2026,'2026-07-01','2027-06-30','active')",
      [tenant, id, calendar],
    );
    await ensureCompanyCurrencyFixture(pool, id, "USD", []);
    const journals = new SourceFinanceJournalRepository(pool);
    const query = { company_id: id, journal_date: "2026-12-01" };
    expect(await journals.postingEligibility(admin, query)).toMatchObject({
      eligible: false,
      blocker: { code: "FINANCE_PERIOD_UNAVAILABLE" },
    });
    const result = await repo.initialize(admin, id, request, randomUUID());
    expect(result.calendar).toMatchObject({
      id: calendar,
      period_start: "2026-07-01",
      period_end: "2027-06-30",
      version: 2,
    });
    expect(result.periods).toHaveLength(12);
    expect(result.periods.every((p) => p.status === "open")).toBe(true);
    expect(result.history).toHaveLength(12);
    expect(result.history.every((e) => e.action === "period_created" && e.actor_id === admin.actor.userId)).toBe(true);
    expect(await journals.postingEligibility(admin, query)).toMatchObject({
      eligible: true,
      period: { period_number: 6, status: "open" },
    });
    expect(await repo.initialize(admin, id, request, randomUUID())).toEqual(result);
    expect(
      (await pool.query("select count(*)::int n from journal_entry where tenant_id=$1 and company_id=$2", [tenant, id]))
        .rows[0].n,
    ).toBe(0);
    const december = result.periods[5]!;
    await pool.query("update financial_period set status='closed' where tenant_id=$1 and id=$2", [tenant, december.id]);
    await repo.initialize(admin, id, randomUUID(), randomUUID());
    expect(await journals.postingEligibility(admin, query)).toMatchObject({
      eligible: false,
      period: { status: "closed" },
    });
  });
  it.each(["2026-12-01", "2027-01-01"])("creates the first July year containing %s for a new company", async (date) => {
    const id = await company(),
      client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("select set_config('nexora.tenant_id',$1,true)", [tenant]);
      const calendar = await initializeCompanyFiscalYear(
        client,
        admin,
        id,
        7,
        randomUUID(),
        new Date(`${date}T00:00:00Z`),
      );
      const result = (
        await client.query(
          "select period_start::text,period_end::text from fiscal_calendar where tenant_id=$1 and id=$2",
          [tenant, calendar],
        )
      ).rows[0];
      expect(result).toEqual({ period_start: "2026-07-01", period_end: "2027-06-30" });
      expect(
        (
          await client.query(
            "select count(*)::int n from financial_period where tenant_id=$1 and company_id=$2 and status='open'",
            [tenant, id],
          )
        ).rows[0].n,
      ).toBe(12);
    } finally {
      await client.query("rollback");
      client.release();
    }
  });
  it("serializes concurrent initializations without duplicate periods or history", async () => {
    const id = await company();
    const results = await Promise.all([
      repo.initialize(admin, id, randomUUID(), randomUUID()),
      repo.initialize(admin, id, randomUUID(), randomUUID()),
    ]);
    expect(results[0].periods).toEqual(results[1].periods);
    expect(results[1].history).toHaveLength(13);
  });
  it("rejects impersonation, forged admin roles, missing grants and a different tenant", async () => {
    const id = await company();
    for (const actor of [
      { ...admin, realActorId: "r06.maker" },
      { ...admin, actor: { ...admin.actor, userId: "r06.maker" } },
      {
        ...admin,
        actor: { ...admin.actor, permissions: admin.actor.permissions.filter((p) => p !== "finance.period.reopen") },
      },
      { ...admin, tenantId: "other-tenant" },
    ])
      await expect(repo.initialize(actor, id, randomUUID(), randomUUID())).rejects.toMatchObject({ status: 403 });
    expect(
      (
        await pool.query("select count(*)::int n from fiscal_calendar where tenant_id=$1 and company_id=$2", [
          tenant,
          id,
        ])
      ).rows[0].n,
    ).toBe(0);
  });
  it("rolls back irregular saved boundaries without periods or invented historical events", async () => {
    const id = await company();
    await pool.query(
      "insert into fiscal_calendar(tenant_id,company_id,id,year,period_start,period_end,status) values($1,$2,$3,2026,'2026-07-01','2026-12-31','active')",
      [tenant, id, randomUUID()],
    );
    await expect(repo.initialize(admin, id, randomUUID(), randomUUID())).rejects.toMatchObject({
      code: "FISCAL_SETUP_REVIEW_REQUIRED",
    });
    expect(
      (
        await pool.query("select count(*)::int n from fiscal_calendar_event where tenant_id=$1 and company_id=$2", [
          tenant,
          id,
        ])
      ).rows[0].n,
    ).toBe(0);
  });
  it("does not generate another year to accommodate an out-of-range posting date", async () => {
    const id = await company();
    await pool.query(
      "insert into fiscal_calendar(tenant_id,company_id,id,year,period_start,period_end,status) values($1,$2,$3,2026,'2026-07-01','2027-06-30','active')",
      [tenant, id, randomUUID()],
    );
    await expect(repo.initialize(admin, id, randomUUID(), randomUUID(), "2027-07-01")).rejects.toMatchObject({
      code: "FISCAL_DATE_OUTSIDE_INITIAL_YEAR",
    });
    expect(
      (
        await pool.query("select count(*)::int n from financial_period where tenant_id=$1 and company_id=$2", [
          tenant,
          id,
        ])
      ).rows[0].n,
    ).toBe(0);
  });
  it("preserves a partial set of periods for explicit review", async () => {
    const id = await company(),
      calendar = randomUUID(),
      period = randomUUID();
    await pool.query(
      "insert into fiscal_calendar(tenant_id,company_id,id,year,period_start,period_end,status) values($1,$2,$3,2026,'2026-07-01','2027-06-30','active')",
      [tenant, id, calendar],
    );
    await pool.query(
      "insert into financial_period(tenant_id,company_id,id,fiscal_calendar_id,period_number,period_start,period_end,status,created_at) values($1,$2,$3,$4,1,'2026-07-01','2026-07-31','soft_close',now())",
      [tenant, id, period, calendar],
    );
    await expect(repo.initialize(admin, id, randomUUID(), randomUUID())).rejects.toMatchObject({
      code: "FISCAL_SETUP_REVIEW_REQUIRED",
    });
    expect(
      (await pool.query("select id,status from financial_period where tenant_id=$1 and company_id=$2", [tenant, id]))
        .rows,
    ).toEqual([{ id: period, status: "soft_close" }]);
  });
});
