import type { PoolClient } from "pg";
import {
  importChartTemplateRequestSchema,
  businessTemplateRolesSchema,
  type ImportChartTemplateRequest,
  type SystemChartMappingResult,
  type SystemChartMappingRequest,
} from "@nexora/contracts";
import type { FinanceNominalActorContext } from "../nominals/source-repository.js";
import { companyChartPermission } from "./company-adoption.js";
import { operationalAudit } from "../../shared/operational-transaction.js";
import { ChartTemplateError } from "./template-shared.js";

export async function readSystemChart(client: PoolClient, releaseId?: string) {
  const row = (
    await client.query<{ id: string; manifest: unknown; roles: Record<string, string> }>(
      "select id,manifest,roles from finance_system_chart_release where catalog_key='nexora-standard-coa' and ($1::text is null or id=$1) order by created_at desc,id desc limit 1",
      [releaseId ?? null],
    )
  ).rows[0];
  if (!row)
    throw new ChartTemplateError(
      503,
      "SYSTEM_CHART_UNAVAILABLE",
      "The system accounting catalogue migration is required.",
    );
  return { ...row, manifest: importChartTemplateRequestSchema.parse(row.manifest) };
}

/** Immutable tenant snapshot of database definitions, never a frontend seed. */
export async function systemBusinessTemplate(
  client: PoolClient,
  nature: string,
): Promise<{ releaseId: string; manifest: ImportChartTemplateRequest }> {
  const release = await readSystemChart(client);
  const roles = Object.fromEntries(
    Object.entries(release.roles).filter(([role]) =>
      [
        "receivable",
        "payable",
        "revenue",
        "expense",
        "realized_gain",
        "realized_loss",
        "unrealized_gain",
        "unrealized_loss",
        "bank_charge",
        "rounding",
        "cash_and_bank_section",
      ].includes(role),
    ),
  );
  return {
    releaseId: release.id,
    manifest: importChartTemplateRequestSchema.parse({
      ...release.manifest,
      catalog_key: `nexora-system-${nature}`,
      business_nature_key: nature,
      initialization_roles: businessTemplateRolesSchema.parse(roles),
    }),
  };
}

/** Adds provenance only. Existing IDs, status, policies, currency and journals are untouched. */
export async function mapSystemChart(
  client: PoolClient,
  context: FinanceNominalActorContext,
  company: string,
  correlation: string,
  decision?: Pick<SystemChartMappingRequest, "mappings" | "reason">,
): Promise<SystemChartMappingResult> {
  await companyChartPermission(client, context, company, "finance.chart_template.adopt");
  await client.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [
    `system-chart:${context.tenantId}:${company}`,
  ]);
  const snapshot = (
    await client.query<{ release_id: string }>(
      `select s.release_id from finance_system_chart_snapshot s join finance_company_business_setup c
     on c.tenant_id=s.tenant_id and c.template_id=s.template_id where c.tenant_id=$1 and c.company_id=$2`,
      [context.tenantId, company],
    )
  ).rows[0];
  const release = await readSystemChart(client, snapshot?.release_id);
  const nodes = (
    await client.query<{
      node_key: string;
      kind: string;
      code: string | null;
      name: string;
      parent_key: string | null;
      account_type: string;
    }>(
      "select * from finance_system_chart_node where release_id=$1 order by case kind when 'category' then 1 when 'section' then 2 else 3 end,node_key",
      [release.id],
    )
  ).rows;
  const existing = (
    await client.query<{
      id: string;
      code: string;
      name: string;
      type: string;
      is_header: boolean;
      parent_id: string | null;
    }>(
      "select id,code,name,type,is_header,parent_id from account where tenant_id=$1 and company_id=$2 order by id limit 10001 for share",
      [context.tenantId, company],
    )
  ).rows;
  if (existing.length > 10000)
    throw new ChartTemplateError(
      409,
      "SYSTEM_CHART_MAPPING_BATCH_LIMIT",
      "This company's chart exceeds the bounded mapping limit and requires a staged migration.",
    );
  const bindings = (
    await client.query<{ node_key: string; account_id: string }>(
      "select node_key,account_id from finance_system_chart_binding where tenant_id=$1 and company_id=$2 and release_id=$3",
      [context.tenantId, company, release.id],
    )
  ).rows;
  const resolved = new Map(bindings.map((b) => [b.node_key, b.account_id]));
  const used = new Set(bindings.map((b) => b.account_id));
  const added: Array<{ node_key: string; account_id: string }> = [];
  const issues: SystemChartMappingResult["issues"] = [];
  const decisions = new Map((decision?.mappings ?? []).map((m) => [m.node_key, m.account_id]));
  for (const [node, account] of decisions) {
    if (!nodes.some((n) => n.node_key === node) || !existing.some((a) => a.id === account))
      throw new ChartTemplateError(
        409,
        "SYSTEM_CHART_MAPPING_CONFLICT",
        "Select existing system definitions and accounts from this company.",
      );
    if (resolved.has(node) && resolved.get(node) !== account)
      throw new ChartTemplateError(
        409,
        "SYSTEM_CHART_MAPPING_CONFLICT",
        "An existing permanent binding cannot be replaced.",
      );
  }
  for (const node of nodes) {
    if (resolved.has(node.node_key)) continue;
    const parent = node.parent_key ? resolved.get(node.parent_key) : null;
    const chosen = decisions.get(node.node_key);
    const candidates = existing.filter(
      (a) =>
        !used.has(a.id) &&
        a.type === node.account_type &&
        a.is_header === (node.kind !== "nominal") &&
        (chosen
          ? a.id === chosen
          : a.name.trim().toLowerCase() === node.name.trim().toLowerCase() &&
            (node.kind === "category" || a.code === node.code)) &&
        (!node.parent_key || parent !== undefined) &&
        a.parent_id === parent,
    );
    if (chosen && candidates.length !== 1)
      throw new ChartTemplateError(
        409,
        "SYSTEM_CHART_MAPPING_CONFLICT",
        "The selected account must preserve this definition's type and mapped parent hierarchy.",
      );
    if (candidates.length === 1) {
      const account_id = candidates[0]!.id;
      resolved.set(node.node_key, account_id);
      used.add(account_id);
      added.push({ node_key: node.node_key, account_id });
    } else {
      const conflicts = existing.filter((a) =>
        node.code ? a.code === node.code : a.name.trim().toLowerCase() === node.name.trim().toLowerCase(),
      );
      issues.push({
        node_key: node.node_key,
        code: node.code,
        status: conflicts.length ? "review_required" : "missing",
      });
    }
  }
  // Successful retries are read-only, even if unresolved Bank definitions remain.
  if (!added.length && bindings.length)
    return { release_id: release.id, mapped: 0, existing: bindings.length, issues, audit_event_id: null };
  const evidence = {
    release_id: release.id,
    bindings: added,
    issues,
    reason: decision?.reason ?? "Exact existing account identity and hierarchy",
    decisions: decision?.mappings ?? [],
  };
  const auditId = await operationalAudit(client, context, {
    company,
    entity: "finance_system_chart",
    id: company,
    action: "finance.system_chart.mapped",
    before: bindings,
    after: evidence,
    correlation,
  });
  for (const binding of added)
    await client.query(
      `insert into finance_system_chart_binding(tenant_id,company_id,release_id,node_key,account_id,created_by,audit_event_id)
     values($1,$2,$3,$4,$5,$6,$7)`,
      [context.tenantId, company, release.id, binding.node_key, binding.account_id, context.actor.userId, auditId],
    );
  await client.query(
    `insert into finance_system_chart_review(tenant_id,company_id,release_id,audit_event_id,result)
    values($1,$2,$3,$4,$5)`,
    [context.tenantId, company, release.id, auditId, JSON.stringify(evidence)],
  );
  return { release_id: release.id, mapped: added.length, existing: bindings.length, issues, audit_event_id: auditId };
}

/** Downstream defaults resolve to the same active company account; explicit settings always win. */
export async function resolveSystemAccount(
  client: PoolClient,
  tenant: string,
  company: string,
  role: string,
): Promise<string | null> {
  const available = (
    await client.query<{ available: boolean }>(
      "select to_regclass('public.finance_system_chart_binding') is not null as available",
    )
  ).rows[0]?.available;
  if (!available) return null;
  // Resolve the small shared definition first. Keeping the release/JSON lookup
  // out of the company hierarchy join avoids a costly plan on fresh databases.
  const definition = (
    await client.query<{ id: string; code: string | null }>(
      `select r.id,r.roles->>$1 as code from finance_system_chart_release r
     where r.catalog_key='nexora-standard-coa' and exists(select 1 from finance_system_chart_binding b
       where b.tenant_id=$2 and b.company_id=$3 and b.release_id=r.id and b.node_key='nominal:'||(r.roles->>$1))
     order by r.created_at desc,r.id desc limit 1`,
      [role, tenant, company],
    )
  ).rows[0];
  if (!definition?.code) return null;
  const binding = (
    await client.query<{ account_id: string }>(
      "select account_id from finance_system_chart_binding where tenant_id=$1 and company_id=$2 and release_id=$3 and node_key=$4",
      [tenant, company, definition.id, `nominal:${definition.code}`],
    )
  ).rows[0];
  if (!binding) return null;
  // Bounded primary-key reads also keep RLS-expanded hierarchy plans small.
  const account = async (id: string | null) =>
    id
      ? (
          await client.query<{
            id: string;
            parent_id: string | null;
            is_header: boolean;
            status: string;
            managed_general_nominal: boolean;
            managed_bank_nominal: boolean;
            is_system_account: boolean;
            reconciliation_required: boolean;
            manual_posting_allowed: boolean;
          }>(
            "select id,parent_id,is_header,status,managed_general_nominal,managed_bank_nominal,is_system_account,reconciliation_required,manual_posting_allowed from account where tenant_id=$1 and company_id=$2 and id=$3",
            [tenant, company, id],
          )
        ).rows[0]
      : undefined;
  const nominal = await account(binding.account_id);
  if (
    !nominal ||
    nominal.status !== "active" ||
    nominal.is_header ||
    nominal.managed_bank_nominal ||
    nominal.is_system_account ||
    nominal.reconciliation_required ||
    !nominal.manual_posting_allowed
  )
    return null;
  if (
    nominal.managed_general_nominal &&
    !(
      await client.query(
        "select 1 from finance_general_nominal where tenant_id=$1 and company_id=$2 and nominal_id=$3 and state='active'",
        [tenant, company, nominal.id],
      )
    ).rowCount
  )
    return null;
  const section = await account(nominal.parent_id);
  if (!section?.is_header || section.status !== "active") return null;
  const category = await account(section.parent_id);
  return category?.is_header && category.status === "active" && category.parent_id === null ? nominal.id : null;
}
