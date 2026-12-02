import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createHrManpowerRequisitionRequestSchema,
  hrManpowerRequisitionQuerySchema,
  hrRequisitionProjectDirectorySchema,
} from "@nexora/contracts";
import { SourceHrRepository, type HrActorContext } from "../../server/api/src/modules/hr/source-repository.js";
import { SourceReferenceMasterRepository } from "../../server/api/src/modules/master-data/source-repository.js";
import { createDisposableSourceDatabase } from "../security/disposable-source-database.js";
import {
  ensureSourceAuthorizationFixture,
  ensureCompanyCurrencyFixture,
  sourceTestCompanyId as company,
  sourceTestTenantId as tenant,
} from "./source-security-fixture.js";

const bootstrap = process.env.TEST_SOURCE_BOOTSTRAP_DATABASE_URL;
const run = bootstrap ? describe : describe.skip;
const key = () => randomUUID();
const context: HrActorContext = {
  tenantId: tenant,
  actor: {
    tenantId: tenant,
    userId: "r06.maker",
    organizationName: "Project integration tests",
    displayName: "Project maker",
    email: "projects@example.invalid",
    roles: ["hr_manager"],
    permissions: [
      "hr.organization.read",
      "hr.organization.update",
      "hr.master.create",
      "hr.employee.read",
      "hr.employee.create",
      "hr.employee.submit",
    ],
    sessionVersion: 1,
  },
};

run("Organisation Structure projects in manpower requisitions", () => {
  let database: Awaited<ReturnType<typeof createDisposableSourceDatabase>>;
  let hr: SourceHrRepository;
  let masters: SourceReferenceMasterRepository;
  let projectId: string;
  let departmentId: string;
  let inactiveId: string;
  let gradeId: string;
  let financeId: string;
  const financeContext = {
    ...context,
    actor: { ...context.actor, permissions: ["master_data.project.read", "master_data.project.manage"] },
  };
  const input = (extra: Record<string, unknown> = {}) =>
    createHrManpowerRequisitionRequestSchema.parse({
      company_id: company,
      job_title: "Project accountant",
      designation_id: "r06-uat-designation",
      job_grade_id: gradeId,
      cost_center_id: "r06-uat-cost-center",
      branch_id: projectId,
      hiring_basis: "project_based",
      work_arrangement: "on_site",
      department_id: departmentId,
      positions_requested: 1,
      position_type: "new_position",
      salary_minimum: "100",
      salary_maximum: "200",
      currency_code: "PKR",
      target_start_date: "2026-12-31",
      reason: "Project recruitment",
      ...extra,
    });

  beforeAll(async () => {
    database = await createDisposableSourceDatabase(bootstrap!);
    await ensureSourceAuthorizationFixture(database.pool);
    await ensureCompanyCurrencyFixture(database.pool, company, "PKR", []);
    hr = new SourceHrRepository(database.pool);
    masters = new SourceReferenceMasterRepository(database.pool);
    const create = async (type: "division" | "branch" | "department", parent_id: string, name: string) =>
      (
        await hr.createOrganizationUnit(
          context,
          { company_id: company, parent_id, type, code: "AUTO", name },
          key(),
          key(),
        )
      ).id;
    const location = await create("division", company, "Project location");
    projectId = await create("branch", location, "User created project");
    departmentId = await create("department", projectId, "Accounts & Finance");
    inactiveId = await create("branch", location, "Inactive project");
    await hr.changeOrganizationUnitStatus(
      context,
      inactiveId,
      { company_id: company, status: "inactive" },
      key(),
      key(),
    );
    gradeId = (
      await hr.createJobGrade(
        context,
        {
          company_id: company,
          code: "AUTO",
          name: "Project grade",
          description: "Integration fixture",
          grade_level: 1,
          currency_code: "PKR",
          band_minimum: "100",
          band_midpoint: "150",
          band_maximum: "200",
        },
        key(),
        key(),
      )
    ).id;
    for (const permission of financeContext.actor.permissions) {
      await database.pool.query(
        "insert into security_role_permission_grant(tenant_id,role_policy_id,permission_key,field_allow_mode) values($1,'r06-uat-policy-maker',$2,'all') on conflict do nothing",
        [tenant, permission],
      );
      await database.pool.query(
        "insert into security_role_scope_grant(tenant_id,role_policy_id,permission_key,scope_kind,scope_value) values($1,'r06-uat-policy-maker',$2,'company',$3) on conflict do nothing",
        [tenant, permission, company],
      );
    }
    financeId = (
      await masters.create(
        financeContext,
        "projects",
        { company_id: company, name: "Existing Finance project" },
        key(),
        key(),
      )
    ).record.id;
  }, 180_000);
  afterAll(async () => {
    await database?.close();
  });

  it("offers the actual created organisation project without Finance permissions or a duplicate Finance record", async () => {
    const directory = hrRequisitionProjectDirectorySchema.parse(await hr.listRequisitionProjects(context, company));
    expect(directory.items).toContainEqual(
      expect.objectContaining({ id: projectId, name: "User created project", source: "organization" }),
    );
    expect(directory.items).toContainEqual(expect.objectContaining({ id: financeId, source: "finance" }));
    expect(directory.items.some((item) => item.id === inactiveId)).toBe(false);
    expect(directory.items.some((item) => item.id === "nexora-r06-uat-branch-two")).toBe(false);
    const copies = await database.pool.query(
      "select id from erp_project where tenant_id=$1 and name='User created project'",
      [tenant],
    );
    expect(copies.rowCount).toBe(0);
  });

  it("saves, replays, reloads, edits and submits a requisition linked to the organisation project", async () => {
    const payload = input();
    const requestKey = key();
    const created = await hr.createManpowerRequisition(context, payload, requestKey, key());
    expect((await hr.createManpowerRequisition(context, payload, requestKey, key())).replayed).toBe(true);
    await hr.updateManpowerRequisition(
      context,
      created.id,
      input({ job_title: "Senior project accountant" }),
      key(),
      key(),
    );
    const records = await hr.listManpowerRequisitions(
      context,
      hrManpowerRequisitionQuerySchema.parse({ company_id: company }),
    );
    expect(records.items.find((item) => item.id === created.id)).toMatchObject({
      job_title: "Senior project accountant",
      branch_id: projectId,
      project_id: null,
      project: "User created project",
      department_id: departmentId,
    });
    await hr.submitManpowerRequisition(context, created.id, { reason: "Review project headcount" }, key(), key());
    const row = await database.pool.query(
      "select state,branch_id,project_id from hr_manpower_requisition where tenant_id=$1 and id=$2",
      [tenant, created.id],
    );
    expect(row.rows[0]).toEqual({ state: "submitted", branch_id: projectId, project_id: null });
    const audit = await database.pool.query<{ action: string; actor_id: string; event_hash: string }>(
      "select action,actor_id,event_hash from platform_admin_audit_event where tenant_id=$1 and entity_id=$2 order by sequence",
      [tenant, created.id],
    );
    expect(audit.rows).toHaveLength(3);
    expect(audit.rows.filter((event) => event.action === "hr.manpower_requisition.create")).toHaveLength(1);
    expect(audit.rows.some((event) => event.action === "hr.manpower_requisition.update")).toBe(true);
    for (const event of audit.rows) {
      expect(event.actor_id).toBe(context.actor.userId);
      expect(event.event_hash).toMatch(/^[a-f0-9]{64}$/);
    }
  });

  it("retains Finance project creation and switches a draft between project sources", async () => {
    const finance = input({ branch_id: undefined, project_id: financeId });
    const created = await hr.createManpowerRequisition(context, finance, key(), key());
    await hr.updateManpowerRequisition(context, created.id, input(), key(), key());
    await hr.updateManpowerRequisition(context, created.id, finance, key(), key());
    const row = await database.pool.query(
      "select branch_id,project_id from hr_manpower_requisition where tenant_id=$1 and id=$2",
      [tenant, created.id],
    );
    expect(row.rows[0]).toEqual({ branch_id: null, project_id: financeId });
  });

  it("rejects inactive or other-company projects and mismatched departments, including draft updates", async () => {
    for (const branch_id of [inactiveId, "nexora-r06-uat-branch-two"]) {
      await expect(hr.createManpowerRequisition(context, input({ branch_id }), key(), key())).rejects.toMatchObject({
        code: "HR_MANPOWER_REQUISITION_INVALID",
      });
    }
    const created = await hr.createManpowerRequisition(context, input(), key(), key());
    await expect(
      hr.createManpowerRequisition(context, input({ department_id: "nexora-r06-uat-department" }), key(), key()),
    ).rejects.toMatchObject({ code: "HR_MANPOWER_REQUISITION_INVALID" });
    await expect(
      hr.updateManpowerRequisition(
        context,
        created.id,
        input({ department_id: "nexora-r06-uat-department" }),
        key(),
        key(),
      ),
    ).rejects.toMatchObject({ status: 409 });
    const row = await database.pool.query(
      "select department_id from hr_manpower_requisition where tenant_id=$1 and id=$2",
      [tenant, created.id],
    );
    expect(row.rows[0].department_id).toBe(departmentId);
  });

  it("enforces HR read permission and company access for the combined picker", async () => {
    await expect(
      hr.listRequisitionProjects({ ...context, actor: { ...context.actor, permissions: [] } }, company),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      hr.listRequisitionProjects(
        { ...context, actor: { ...context.actor, userId: "r06.restricted" } },
        "nexora-r06-uat-company-two",
      ),
    ).rejects.toMatchObject({ code: "COMPANY_ACCESS_DENIED" });
  });
});
