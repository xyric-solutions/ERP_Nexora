import type { BankingActorContext } from "../banking/source-repository.js";
import type { SourceAssetRepository } from "./source-repository.js";
import { receiptApprovers } from "../finance/subledger/assistant-reads.js";
import { assetEventSchema } from "@nexora/contracts";
import { assetEventProjection } from "./lifecycle.js";
import { AssetDepreciationService } from "./depreciation.js";

/**
 * Read-only views for the Nexora assistant (assistant plan, Phase FA). Additive and opt-in: no
 * screen uses them. Read in the same authorised, read-only transaction as the asset register
 * (assets.asset.read and company authority).
 *
 * - The register of assets in service (active or fully depreciated), totalled per currency and
 *   optionally grouped as the dashboard groups them; assets not yet in service (draft, submitted,
 *   approved) are totalled apart, never mixed into the net book value (D8).
 * - Assets due for something: verification, warranty ending within 30 days, a month's
 *   depreciation, or under maintenance, with the date that makes them due.
 */

export const assistantRegisterGroups = [
  "category",
  "department",
  "location",
  "project",
  "custodian",
  "branch",
  "acquisition_month",
] as const;
export type AssistantRegisterGroup = (typeof assistantRegisterGroups)[number];

export interface AssistantRegister {
  currencies: {
    currency: string;
    count: number;
    cost: string;
    accumulated_depreciation: string;
    impairment: string;
    net_book_value: string;
  }[];
  pending: { currency: string; status: string; count: number; cost: string }[];
  groups: {
    id: string;
    label: string;
    currency: string;
    count: number;
    cost: string;
    accumulated_depreciation: string;
    impairment: string;
    net_book_value: string;
  }[];
  top: { id: string; code: string; name: string; currency: string; cost: string; net_book_value: string }[];
}

const inService = "status in ('active','fully_depreciated')";
const groupExpression: Record<AssistantRegisterGroup, string> = {
  category: "r.category_id",
  department: "coalesce(r.assignment->>'department_id','unassigned')",
  location: "coalesce(r.assignment->>'location_id','unassigned')",
  project: "coalesce(r.assignment->>'project_id','unassigned')",
  custodian: "coalesce(r.assignment->>'custodian_id','unassigned')",
  branch: "coalesce(r.assignment->>'branch_id','unassigned')",
  acquisition_month: "to_char(r.acquisition_date,'YYYY-MM')",
};
// The same names the dashboard shows for each group.
const groupLabel: Record<AssistantRegisterGroup, { join: string; label: string }> = {
  category: {
    join: "left join fixed_asset_category n on n.tenant_id=$1 and n.company_id=$2 and n.id=g.id",
    label: "coalesce(n.policy->>'name',g.id)",
  },
  department: {
    join: "left join organization_unit n on n.tenant_id=$1 and n.id=g.id",
    label: "coalesce(n.name,g.id)",
  },
  location: {
    join: "left join erp_location n on n.tenant_id=$1 and n.company_id=$2 and n.id=g.id",
    label: "coalesce(n.name,g.id)",
  },
  project: {
    join: "left join erp_project n on n.tenant_id=$1 and n.company_id=$2 and n.id=g.id",
    label: "coalesce(n.name,g.id)",
  },
  custodian: {
    join: "left join employee n on n.tenant_id=$1 and n.id=g.id",
    label: "coalesce(concat_ws(' ',n.first_name,n.last_name),g.id)",
  },
  branch: {
    join: "left join organization_unit n on n.tenant_id=$1 and n.id=g.id",
    label: "coalesce(n.name,g.id)",
  },
  acquisition_month: { join: "", label: "g.id" },
};

export async function assistantRegister(
  repository: SourceAssetRepository,
  context: BankingActorContext,
  company: string,
  options: { group?: AssistantRegisterGroup | undefined; category_id?: string | undefined; limit?: number } = {},
): Promise<AssistantRegister> {
  const limit = Math.min(Math.max(options.limit ?? 10, 1), 50);
  return repository.transaction(context, company, "read", false, async (client) => {
    const values: unknown[] = [context.tenantId, company, options.category_id ?? null];
    const scope = "r.tenant_id=$1 and r.company_id=$2 and ($3::text is null or r.category_id=$3)";
    const totals = await client.query<AssistantRegister["currencies"][number]>(
      `select r.base_currency as currency,count(*)::int as count,round(sum(r.cost),max(r.decimal_places))::text as cost,
        round(sum(r.accumulated_depreciation),max(r.decimal_places))::text as accumulated_depreciation,
        round(sum(r.impairment),max(r.decimal_places))::text as impairment,
        round(sum(r.cost-r.accumulated_depreciation-r.impairment),max(r.decimal_places))::text as net_book_value
       from fixed_asset_record r where ${scope} and r.${inService} group by r.base_currency order by r.base_currency`,
      values,
    );
    const pending = await client.query<AssistantRegister["pending"][number]>(
      `select r.base_currency as currency,r.status,count(*)::int as count,round(sum(r.cost),max(r.decimal_places))::text as cost
       from fixed_asset_record r where ${scope} and r.status in ('draft','submitted','approved')
       group by r.base_currency,r.status order by r.base_currency,r.status`,
      values,
    );
    let groups: AssistantRegister["groups"] = [];
    if (options.group) {
      const { join, label } = groupLabel[options.group];
      groups = (
        await client.query<AssistantRegister["groups"][number]>(
          `with g as(select ${groupExpression[options.group]} as id,r.base_currency as currency,count(*)::int as count,
             round(sum(r.cost),max(r.decimal_places))::text as cost,
             round(sum(r.accumulated_depreciation),max(r.decimal_places))::text as accumulated_depreciation,
             round(sum(r.impairment),max(r.decimal_places))::text as impairment,
             round(sum(r.cost-r.accumulated_depreciation-r.impairment),max(r.decimal_places))::text as net_book_value
             from fixed_asset_record r where ${scope} and r.${inService} group by 1,2)
           select g.id,case when g.id='unassigned' then 'Unassigned' else ${label} end as label,g.currency,g.count,g.cost,
             g.accumulated_depreciation,g.impairment,g.net_book_value
           from g ${join} order by g.currency,g.net_book_value::numeric desc,g.id limit 50`,
          values,
        )
      ).rows;
    }
    const top = await client.query<AssistantRegister["top"][number]>(
      `select r.id,r.code,r.details->>'name' as name,r.base_currency as currency,round(r.cost,r.decimal_places)::text as cost,
        round(r.cost-r.accumulated_depreciation-r.impairment,r.decimal_places)::text as net_book_value
       from fixed_asset_record r where ${scope} and r.${inService}
       order by r.cost-r.accumulated_depreciation-r.impairment desc,r.code limit ${limit}`,
      values,
    );
    return { currencies: totals.rows, pending: pending.rows, groups, top: top.rows };
  });
}

export type AssistantDueKind = "verification" | "warranty" | "depreciation" | "maintenance";
export interface AssistantDue {
  total: number;
  items: { id: string; code: string; name: string; date: string | null; detail: string | null }[];
}

/** Assets in service due for a verification, a warranty ending, a month's depreciation, or in maintenance. */
export async function assistantDue(
  repository: SourceAssetRepository,
  context: BankingActorContext,
  company: string,
  kind: AssistantDueKind,
  limit = 15,
): Promise<AssistantDue> {
  const bounded = Math.min(Math.max(limit, 1), 50);
  return repository.transaction(context, company, "read", false, async (client) => {
    // The same conditions as the dashboard's counts.
    const condition: Record<AssistantDueKind, { where: string; date: string; detail: string; order: string }> = {
      verification: {
        where: `r.${inService} and r.details->>'verification_due' is not null and (r.details->>'verification_due')::date<=current_date`,
        date: "r.details->>'verification_due'",
        detail: "null",
        order: "(r.details->>'verification_due')::date,r.code",
      },
      warranty: {
        where: `r.${inService} and (r.details->>'warranty_end')::date between current_date and current_date+30`,
        date: "r.details->>'warranty_end'",
        detail: "nullif(r.details->>'warranty_provider','')",
        order: "(r.details->>'warranty_end')::date,r.code",
      },
      depreciation: {
        where:
          "r.status='active' and r.depreciation_start<=current_date and (r.last_depreciation_end is null or r.last_depreciation_end<date_trunc('month',current_date))",
        date: "r.last_depreciation_end::text",
        detail: "r.depreciation_start::text",
        order: "r.last_depreciation_end nulls first,r.code",
      },
      maintenance: {
        where: `r.status not in ('returned','disposed') and exists(select 1 from fixed_asset_event e where e.tenant_id=r.tenant_id and e.company_id=r.company_id and e.asset_id=r.id and e.type='maintenance' and e.state='posted' and (e.input->>'maintenance_status'='in_progress' or ((e.input->>'next_date')::date<=current_date)) and not exists(select 1 from fixed_asset_event n where n.tenant_id=e.tenant_id and n.company_id=e.company_id and n.asset_id=e.asset_id and n.type='maintenance' and n.state='posted' and (n.event_date,n.created_at,n.id)>(e.event_date,e.created_at,e.id)))`,
        date: "(select coalesce(e.input->>'next_date',e.event_date::text) from fixed_asset_event e where e.tenant_id=r.tenant_id and e.company_id=r.company_id and e.asset_id=r.id and e.type='maintenance' and e.state='posted' order by e.event_date desc,e.created_at desc,e.id limit 1)",
        detail:
          "(select e.input->>'maintenance_status' from fixed_asset_event e where e.tenant_id=r.tenant_id and e.company_id=r.company_id and e.asset_id=r.id and e.type='maintenance' and e.state='posted' order by e.event_date desc,e.created_at desc,e.id limit 1)",
        order: "r.code",
      },
    };
    const { where, date, detail, order } = condition[kind];
    const rows = await client.query<AssistantDue["items"][number] & { total: number }>(
      `select r.id,r.code,r.details->>'name' as name,${date} as date,${detail} as detail,count(*) over()::int as total
       from fixed_asset_record r where r.tenant_id=$1 and r.company_id=$2 and ${where} order by ${order} limit $3`,
      [context.tenantId, company, bounded],
    );
    return {
      total: rows.rows[0]?.total ?? 0,
      items: rows.rows.map(({ total, ...item }) => {
        void total;
        return item;
      }),
    };
  });
}

/**
 * Who may approve, reject or activate an asset (or an asset event or depreciation run) made by
 * the user named: active users with company access holding assets.asset.approve, other than
 * that maker. Names only, for the chat's own answer; the server still checks the checker.
 */
export async function assistantApprovers(
  repository: SourceAssetRepository,
  context: BankingActorContext,
  company: string,
  except: string,
  limit = 20,
  permission = "assets.asset.approve",
) {
  return repository.transaction(context, company, "read", false, (client) =>
    receiptApprovers(client, context.tenantId, company, except, limit, permission),
  );
}

/** One asset event by its code (FAE-011), as the lifecycle reads it; undefined when none has it. */
export async function assistantEvent(
  repository: SourceAssetRepository,
  context: BankingActorContext,
  company: string,
  code: string,
) {
  return repository.transaction(context, company, "read", false, async (client) => {
    const row = (
      await client.query(
        `select ${assetEventProjection} from fixed_asset_event e join fixed_asset_record a on a.tenant_id=e.tenant_id and a.company_id=e.company_id and a.id=e.asset_id where e.tenant_id=$1 and e.company_id=$2 and upper(e.code)=upper($3) limit 1`,
        [context.tenantId, company, code.trim()],
      )
    ).rows[0];
    return row ? assetEventSchema.parse(row) : undefined;
  });
}

/** One depreciation run by its code (DEP-140), as the depreciation service reads it; undefined when none has it. */
export async function assistantRun(
  repository: SourceAssetRepository,
  context: BankingActorContext,
  company: string,
  code: string,
) {
  return repository.transaction(context, company, "read", false, async (client) => {
    const found = (
      await client.query<{ id: string }>(
        "select id from fixed_asset_depreciation_run where tenant_id=$1 and company_id=$2 and (upper(code)=upper($3) or id=$3) limit 1",
        [context.tenantId, company, code.trim()],
      )
    ).rows[0];
    return found
      ? new AssetDepreciationService(repository).run(client, context.tenantId, company, found.id)
      : undefined;
  });
}
