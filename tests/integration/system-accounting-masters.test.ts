import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrateSourceSchema, migrateSourceModule, type DatabasePool } from "../../packages/db/src/index.js";
import { createDisposableSourceDatabase } from "../security/disposable-source-database.js";
import { ensureSourceSuperAdministratorFixture, sourceTestTenantId as tenant } from "./source-security-fixture.js";
import { SourceChartTemplateRepository } from "../../server/api/src/modules/finance/templates/source-repository.js";
import type { FinanceNominalActorContext } from "../../server/api/src/modules/finance/nominals/source-repository.js";
import {
  resolveSystemAccount,
  systemBusinessTemplate,
} from "../../server/api/src/modules/finance/templates/system-chart.js";
import {
  authorizeCompanyChartSetup,
  hasCompanyChartSetupAuthority,
} from "../../server/api/src/modules/finance/templates/company-adoption.js";
import {
  bootstrapTenant,
  readTenantBootstrapConfig,
} from "../../server/api/src/modules/administration/operator-tenant-bootstrap.js";

const url = process.env.TEST_SOURCE_BOOTSTRAP_DATABASE_URL;
const run = url ? describe : describe.skip;
run("permanent system accounting masters on isolated PostgreSQL", () => {
  let pool: DatabasePool,
    close: () => Promise<void>,
    repo: SourceChartTemplateRepository,
    context: FinanceNominalActorContext;
  let company: string;
  beforeAll(async () => {
    if (!url || !["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname))
      throw new Error("Loopback test database required");
    ({ pool, close } = await createDisposableSourceDatabase(url));
    await migrateSourceSchema(pool);
    await ensureSourceSuperAdministratorFixture(pool);
    await pool.query("select sync_super_administrator_permissions()");
    const permissions = (
      await pool.query<{ permission_key: string }>(
        "select permission_key from security_permission_definition where status='active'",
      )
    ).rows.map((r) => r.permission_key);
    context = {
      tenantId: tenant,
      actor: {
        tenantId: tenant,
        userId: "r06.override-admin",
        email: "system-chart@example.invalid",
        displayName: "Synthetic administrator",
        organizationName: "Synthetic",
        roles: ["super_administrator"],
        permissions,
        sessionVersion: 1,
      },
    };
    repo = new SourceChartTemplateRepository(pool);
  }, 60000);
  afterAll(async () => {
    await close?.();
  });
  const input = () => ({
    company_name: `System catalogue ${randomUUID()}`,
    business_nature_key: "other",
    organisation_type: "private_limited" as const,
    country_code: "PK",
    base_currency: "PKR",
    financial_year_start_month: 7,
    accounting_method: "accrual" as const,
  });

  it("migrates the complete shared catalogue once with exact source codes and provenance", async () => {
    expect(await migrateSourceSchema(pool)).toEqual([]);
    const counts = (
      await pool.query("select kind,count(*)::int n from finance_system_chart_node group by kind order by kind")
    ).rows;
    expect(counts).toEqual([
      { kind: "category", n: 14 },
      { kind: "nominal", n: 234 },
      { kind: "section", n: 78 },
    ]);
    expect(
      (
        await pool.query(
          "select sum(jsonb_array_length(n->'source_rows'))::int n from finance_system_chart_release r cross join lateral jsonb_array_elements(r.manifest->'nominals') n",
        )
      ).rows[0].n,
    ).toBe(237);
  });
  it("provisions all ordinary masters and mappings atomically and retries without duplicates", async () => {
    const request = input(),
      key = randomUUID();
    const [first, replay] = await Promise.all([
      repo.initializeBusiness(context, request, key, randomUUID()),
      repo.initializeBusiness(context, request, key, randomUUID()),
    ]);
    expect([first.replayed, replay.replayed].sort()).toEqual([false, true]);
    company = first.setup.company_id;
    expect(replay.setup).toEqual(first.setup);
    expect(
      (
        await pool.query(
          `select count(*) filter(where is_header and parent_id is null)::int categories,
      count(*) filter(where is_header and parent_id is not null)::int sections,
      count(*) filter(where not is_header)::int nominals from account where tenant_id=$1 and company_id=$2`,
          [tenant, company],
        )
      ).rows[0],
    ).toEqual({ categories: 14, sections: 78, nominals: 227 });
    expect(
      (
        await pool.query(
          "select count(*)::int n from finance_system_chart_binding where tenant_id=$1 and company_id=$2",
          [tenant, company],
        )
      ).rows[0].n,
    ).toBe(319);
    expect(
      (
        await pool.query("select count(*)::int n from journal_entry where tenant_id=$1 and company_id=$2", [
          tenant,
          company,
        ])
      ).rows[0].n,
    ).toBe(0);
    expect(
      (
        await pool.query("select count(*)::int n from bank_account where tenant_id=$1 and company_id=$2", [
          tenant,
          company,
        ])
      ).rows[0].n,
    ).toBe(0);
    const mapped = await repo.mapSystemChart(context, company, randomUUID());
    expect(mapped).toMatchObject({ mapped: 0, existing: 319, audit_event_id: null });
    expect(mapped.issues).toHaveLength(7);
  }, 60000);
  it("links AP/AR, payroll and stock roles to the same active company records", async () => {
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("select set_config('nexora.tenant_id',$1,true),set_config('nexora.user_id',$2,true)", [
        tenant,
        context.actor.userId,
      ]);
      const payable = await resolveSystemAccount(client, tenant, company, "payable");
      const receivable = await resolveSystemAccount(client, tenant, company, "receivable");
      const policy = (
        await client.query(
          "select payable_account_id,receivable_account_id from finance_subledger_policy where tenant_id=$1 and company_id=$2",
          [tenant, company],
        )
      ).rows[0];
      expect(policy).toEqual({ payable_account_id: payable, receivable_account_id: receivable });
      for (const [role, code] of [
        ["payroll_payable", "120603"],
        ["salary_expense", "710103"],
        ["inventory_stock", "230101"],
        ["employee_loan", "230502"],
      ]) {
        const id = await resolveSystemAccount(client, tenant, company, role!);
        expect(
          (
            await client.query("select code from account where tenant_id=$1 and company_id=$2 and id=$3", [
              tenant,
              company,
              id,
            ])
          ).rows[0]?.code,
        ).toBe(code);
      }
      await client.query("rollback");
    } finally {
      client.release();
    }
  });
  it("shares one release between companies while keeping account identities and policies separate", async () => {
    const second = await repo.initializeBusiness(context, input(), randomUUID(), randomUUID());
    const rows = (
      await pool.query(
        "select company_id,release_id,account_id from finance_system_chart_binding where tenant_id=$1 and company_id=any($2::text[]) and node_key='nominal:120101'",
        [tenant, [company, second.setup.company_id]],
      )
    ).rows;
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((r) => r.release_id)).size).toBe(1);
    expect(new Set(rows.map((r) => r.account_id)).size).toBe(2);
  }, 60000);
  it("maps legacy inactive identities without renumbering or replacing their journal references", async () => {
    const legacy = `legacy-${randomUUID()}`,
      category = randomUUID(),
      section = randomUUID(),
      nominal = randomUUID(),
      journal = randomUUID();
    await pool.query(
      "insert into organization_unit(tenant_id,id,type,code,name,status) values($1,$2,'company',$2,'Synthetic legacy','active')",
      [tenant, legacy],
    );
    await pool.query(
      `insert into security_user_company_access(tenant_id,access_id,user_id,company_id,is_default,granted_by,source_kind,source_reference)
      values($1,$2,$3,$4,false,$3,'governed_administration','system-chart-test')`,
      [tenant, randomUUID(), context.actor.userId, legacy],
    );
    await pool.query(
      `insert into account(tenant_id,company_id,id,code,name,type,parent_id,is_header,status,manual_posting_allowed,created_at) values
      ($1,$2,$3,'LEGACY-EXP','Expenses','expense',null,true,'active',false,now()),
      ($1,$2,$4,'7101','Wages & Salaries','expense',$3,true,'active',false,now()),
      ($1,$2,$5,'710103','Staff Salaries','expense',$4,false,'inactive',true,now())`,
      [tenant, legacy, category, section, nominal],
    );
    await pool.query(
      `insert into journal_entry(id,tenant_id,company_id,created_by,posting_date,source_type,source_id,status,created_at)
      values($1,$2,$3,$4,current_date,'manual','historical-reference','draft',now())`,
      [journal, tenant, legacy, context.actor.userId],
    );
    await pool.query(
      `insert into journal_line(id,tenant_id,journal_id,line_number,account_id,debit,credit,currency,base_debit,base_credit)
      values($1,$2,$3,1,$4,10,0,'PKR',10,0)`,
      [randomUUID(), tenant, journal, nominal],
    );
    const snapshot = async () => ({
      accounts: (
        await pool.query("select * from account where tenant_id=$1 and company_id=$2 order by id", [tenant, legacy])
      ).rows,
      lines: (await pool.query("select * from journal_line where tenant_id=$1 and journal_id=$2", [tenant, journal]))
        .rows,
    });
    const before = await snapshot();
    expect(await repo.mapSystemChart(context, legacy, randomUUID())).toMatchObject({ mapped: 3, existing: 0 });
    expect(await snapshot()).toEqual(before);
    expect(
      (
        await pool.query(
          "select account_id from finance_system_chart_binding where tenant_id=$1 and company_id=$2 and node_key='nominal:710103'",
          [tenant, legacy],
        )
      ).rows[0].account_id,
    ).toBe(nominal);
    const aliasSection = randomUUID(),
      aliasNominal = randomUUID();
    await pool.query(
      `insert into account(tenant_id,company_id,id,code,name,type,parent_id,is_header,status,created_at) values
      ($1,$2,$3,'LEGACY-SUB','Legacy subscriptions','expense',$5,true,'active',now()),
      ($1,$2,$4,'LEGACY-CLOUD','Cloud subscriptions','expense',$3,false,'active',now())`,
      [tenant, legacy, aliasSection, aliasNominal, category],
    );
    const aliases = {
      reason: "Reviewed legacy subscription codes; retain their historical identities",
      mappings: [
        { node_key: "section:7113", account_id: aliasSection },
        { node_key: "nominal:711301", account_id: aliasNominal },
      ],
    };
    expect(await repo.mapSystemChart(context, legacy, randomUUID(), aliases)).toMatchObject({ mapped: 2, existing: 3 });
    expect(
      (await pool.query("select code from account where tenant_id=$1 and id=$2", [tenant, aliasNominal])).rows[0].code,
    ).toBe("LEGACY-CLOUD");
    await expect(
      pool.query("update account set code='RENAMED' where tenant_id=$1 and id=$2", [tenant, aliasNominal]),
    ).rejects.toThrow(/identity/i);
    await expect(
      repo.mapSystemChart(context, legacy, randomUUID(), {
        reason: "Invalid cross-company account",
        mappings: [{ node_key: "nominal:711302", account_id: company }],
      }),
    ).rejects.toMatchObject({ status: 409 });
  });
  it("cannot reuse setup authorization in another transaction or company", async () => {
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("select set_config('nexora.tenant_id',$1,true),set_config('nexora.user_id',$2,true)", [
        tenant,
        context.actor.userId,
      ]);
      const proof = await authorizeCompanyChartSetup(client, context, company);
      expect(await hasCompanyChartSetupAuthority(proof, client, context, company)).toBe(true);
      expect(await hasCompanyChartSetupAuthority(proof, client, context, "another-company")).toBe(false);
      await client.query("commit");
      await client.query("begin");
      expect(await hasCompanyChartSetupAuthority(proof, client, context, company)).toBe(false);
      await client.query("rollback");
    } finally {
      await client.query("rollback").catch(() => undefined);
      client.release();
    }
  });
  it("rejects unauthorized mapping, deletion and duplicate core definitions", async () => {
    await expect(
      repo.mapSystemChart(
        { ...context, actor: { ...context.actor, roles: [], permissions: [] } },
        company,
        randomUUID(),
      ),
    ).rejects.toMatchObject({ status: 403 });
    await expect(pool.query("delete from finance_system_chart_release")).rejects.toMatchObject({ code: "23514" });
    await expect(
      pool.query("delete from finance_system_chart_node where node_key='nominal:710103'"),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      pool.query("delete from finance_system_chart_binding where company_id=$1", [company]),
    ).rejects.toBeDefined();
    await expect(
      pool.query(
        "insert into finance_system_chart_node select * from finance_system_chart_node where node_key='nominal:710103'",
      ),
    ).rejects.toMatchObject({ code: "23505" });
  });
  it("isolates company bindings under a non-bypass role and rejects tenant publication", async () => {
    const role = `system_chart_test_${randomUUID().replaceAll("-", "")}`;
    const client = await pool.connect();
    try {
      await pool.query(`create role ${role} nologin nosuperuser nobypassrls`);
      await pool.query(
        `grant select on finance_system_chart_release,finance_system_chart_binding,security_user_company_access to ${role}`,
      );
      await pool.query(`grant insert on finance_system_chart_node to ${role}`);
      await client.query("begin");
      await client.query(`set local role ${role}`);
      await client.query("select set_config('nexora.tenant_id',$1,true),set_config('nexora.user_id',$2,true)", [
        tenant,
        context.actor.userId,
      ]);
      expect(
        (await client.query("select count(*)::int n from finance_system_chart_binding")).rows[0].n,
      ).toBeGreaterThan(0);
      await client.query("select set_config('nexora.user_id','r06.restricted',true)");
      expect((await client.query("select count(*)::int n from finance_system_chart_binding")).rows[0].n).toBe(0);
      await client.query("rollback");
      await client.query(`set session authorization ${role}`);
      await expect(
        client.query(`insert into finance_system_chart_node(release_id,node_key,kind,code,name,parent_key,account_type)
        values('nexora-standard-20261020-v1','nominal:710199','nominal','710199','Unauthorized extension','section:7101','expense')`),
      ).rejects.toMatchObject({ code: "42501" });
    } finally {
      await client.query("rollback").catch(() => undefined);
      await client.query("reset session authorization");
      client.release();
      await pool.query(`drop owned by ${role}`);
      await pool.query(`drop role ${role}`);
    }
  });
  it("backfills exact legacy records when upgrading Finance 44 without attributing migration work to a user", async () => {
    const isolated = await createDisposableSourceDatabase(url!);
    try {
      for (const moduleName of ["platform", "security", "workflow", "master_data"])
        await migrateSourceModule(isolated.pool, moduleName);
      await migrateSourceModule(isolated.pool, "finance", { throughVersion: 44 });
      const t = `t-${randomUUID()}`,
        co = `co-${randomUUID()}`;
      await isolated.pool.query(
        "insert into tenant(id,name,plan,region,status,default_locale) values($1,'Synthetic upgrade','enterprise','PK','active','en-US')",
        [t],
      );
      await isolated.pool.query(
        "insert into organization_unit(tenant_id,id,type,code,name,status) values($1,$2,'company','CO-001','Synthetic upgrade','active')",
        [t, co],
      );
      await isolated.pool.query(
        `insert into account(tenant_id,company_id,id,code,name,type,parent_id,is_header,status,created_at) values
        ($1,$2,'old-category','OLD-CAT','Expenses','expense',null,true,'active',now()),
        ($1,$2,'old-section','7101','Wages & Salaries','expense','old-category',true,'active',now()),
        ($1,$2,'old-nominal','710103','Staff Salaries','expense','old-section',false,'inactive',now())`,
        [t, co],
      );
      const before = (await isolated.pool.query("select * from account order by id")).rows;
      await migrateSourceModule(isolated.pool, "finance");
      expect((await isolated.pool.query("select * from account order by id")).rows).toEqual(before);
      const bindings = (
        await isolated.pool.query(
          "select account_id,mapping_origin,created_by,audit_event_id,migration_version from finance_system_chart_binding order by account_id",
        )
      ).rows;
      expect(bindings).toHaveLength(3);
      expect(
        bindings.every(
          (b) =>
            b.mapping_origin === "schema_migration" &&
            b.created_by === null &&
            b.audit_event_id === null &&
            b.migration_version === 45,
        ),
      ).toBe(true);
    } finally {
      await isolated.close();
    }
  }, 60000);
  it("initializes the full chart in the same transaction as a newly registered tenant", async () => {
    const config = readTenantBootstrapConfig({
      NEXORA_BOOTSTRAP_ENABLED: "true",
      NEXORA_BOOTSTRAP_TENANT_ID: `t-${randomUUID()}`,
      NEXORA_BOOTSTRAP_ORGANISATION_NAME: "Synthetic new organisation",
      NEXORA_BOOTSTRAP_COUNTRY_CODE: "PK",
      NEXORA_BOOTSTRAP_FINANCIAL_YEAR_START_MONTH: "7",
      NEXORA_BOOTSTRAP_ADMIN_FULL_NAME: "Synthetic administrator",
      NEXORA_BOOTSTRAP_ADMIN_EMAIL: `${randomUUID()}@example.invalid`,
      NEXORA_BOOTSTRAP_ADMIN_PASSWORD: randomBytes(24).toString("hex"),
      DATABASE_MIGRATION_URL: url,
      AUTH_LOGIN_DIRECTORY_SECRET: randomBytes(32).toString("hex"),
    });
    const created = await bootstrapTenant(pool, config);
    expect(
      (
        await pool.query("select count(*)::int n from account where tenant_id=$1 and company_id=$2", [
          created.tenantId,
          created.companyId,
        ])
      ).rows[0].n,
    ).toBe(319);
    expect(
      (
        await pool.query("select count(*)::int n from finance_subledger_policy where tenant_id=$1 and company_id=$2", [
          created.tenantId,
          created.companyId,
        ])
      ).rows[0].n,
    ).toBe(1);
    expect((await bootstrapTenant(pool, config)).status).toBe("already_bootstrapped");
  }, 60000);
  it("preserves adopted role mappings when a later system release is published", async () => {
    const release = `synthetic-release-${randomUUID()}`;
    await pool.query(
      `insert into finance_system_chart_release(id,catalog_key,revision,manifest,roles)
      select $1,catalog_key,'synthetic-v2',jsonb_set(manifest,'{revision}','"synthetic-v2"'::jsonb),
      jsonb_set(roles,'{salary_expense}','"710101"'::jsonb) from finance_system_chart_release where id='nexora-standard-20261020-v1'`,
      [release],
    );
    await pool.query(
      `insert into finance_system_chart_node(release_id,node_key,kind,code,name,parent_key,account_type)
      select $1,node_key,kind,code,name,parent_key,account_type from finance_system_chart_node where release_id='nexora-standard-20261020-v1'`,
      [release],
    );
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("select set_config('nexora.tenant_id',$1,true),set_config('nexora.user_id',$2,true)", [
        tenant,
        context.actor.userId,
      ]);
      const salary = await resolveSystemAccount(client, tenant, company, "salary_expense");
      expect(
        (
          await client.query("select code from account where tenant_id=$1 and company_id=$2 and id=$3", [
            tenant,
            company,
            salary,
          ])
        ).rows[0].code,
      ).toBe("710103");
      expect((await systemBusinessTemplate(client, "other")).releaseId).toBe(release);
      await client.query("rollback");
    } finally {
      client.release();
    }
    expect(await repo.mapSystemChart(context, company, randomUUID())).toMatchObject({
      release_id: "nexora-standard-20261020-v1",
      mapped: 0,
    });
  });
});
