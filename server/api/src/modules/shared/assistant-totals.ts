import type { PoolClient } from "pg";

/**
 * Grouped totals for the Nexora assistant only (assistant plan, Phase F4): the shared
 * SQL shape behind each module's read-only `assistant…Totals` hook. The calling
 * repository checks the read permission and company scope first and runs this inside
 * its read-only transaction. Nothing is converted here: base amounts are what each
 * document stored (or the amount itself when it is already in the base currency).
 */
export type AssistantTotalsOrder = "highest" | "lowest" | "key";

export interface AssistantTotalsQuery<Group extends string, State extends string = string> {
  company_id: string;
  group_by: Group;
  /** Document dates, inclusive. */
  from?: string | undefined;
  to?: string | undefined;
  /** Empty: every state (sources without states ignore it). */
  states: readonly State[];
  /** Largest base amount first (the default), smallest first, or by the group's own order (months, names). */
  order?: AssistantTotalsOrder | undefined;
  /** Groups returned (1–100); `groups` says how many there are in all. */
  limit: number;
}

export interface AssistantTotalsRow {
  key: string;
  label: string;
  code: string | null;
  /** The record behind the group, when it is one (a document, a customer, a vehicle). */
  record_id: string | null;
  /** Documents in the group (a document with lines in two groups counts in both). */
  count: number;
  /** In the base currency; null when a document in the group has no base amount. */
  base_amount: string | null;
  /** The same total in each document currency. */
  amounts: { currency: string; amount: string }[];
  /** A summed quantity (litres of fuel), when the source has one. */
  quantity: string | null;
}

export interface AssistantTotals {
  base_currency: string | null;
  /** Documents matched in all, each counted once. */
  count: number;
  base_total: string | null;
  /** Documents without a base amount (left out of base totals). */
  unrated: number;
  /** Every document currency, with its total. */
  amounts: { currency: string; amount: string }[];
  quantity: string | null;
  groups: number;
  rows: AssistantTotalsRow[];
}

const limitOf = (limit: number) => Math.max(1, Math.min(100, Math.trunc(limit)));

/**
 * Groups `lines`: a select giving one row per line with `key, label, code, record_id,
 * doc, currency, base_currency, amount, base, quantity`. `values` starts with the tenant
 * and company ids.
 */
export async function groupedTotals(
  client: PoolClient,
  lines: string,
  values: unknown[],
  order: AssistantTotalsOrder | undefined,
  limit: number,
): Promise<AssistantTotals> {
  values.push(limitOf(limit));
  const direction =
    order === "key"
      ? "g.key asc"
      : order === "lowest"
        ? "g.base_amount asc nulls last,g.key"
        : "g.base_amount desc nulls last,g.key";
  const result = await client.query<{
    key: string;
    label: string;
    code: string | null;
    record_id: string | null;
    count: number;
    base_amount: string | null;
    amounts: { currency: string; amount: string }[];
    quantity: string | null;
    groups: number;
    total_count: number;
    base_total: string | null;
    unrated: number;
    base_currency: string | null;
    all_amounts: { currency: string; amount: string }[];
    total_quantity: string | null;
  }>(
    `with lines as (${lines}),
     totals as (
       select count(distinct doc)::int as total_count,
              case when count(*) filter (where base is null)=0 then sum(base)::text end as base_total,
              count(distinct doc) filter (where base is null)::int as unrated,
              case when count(distinct base_currency)=1 then min(base_currency) end as base_currency,
              sum(quantity)::text as total_quantity
         from lines),
     currencies as (select currency,sum(amount) as amount from lines group by currency),
     amounts as (select key,currency,sum(amount) as amount from lines group by key,currency),
     g as (
       select key,max(label) as label,max(code) as code,max(record_id) as record_id,count(distinct doc)::int as count,
              case when count(*) filter (where base is null)=0 then sum(base) end as base_amount,
              sum(quantity) as quantity
         from lines group by key)
     select g.key,g.label,g.code,g.record_id,g.count,g.base_amount::text as base_amount,g.quantity::text as quantity,
            (select json_agg(json_build_object('currency',a.currency,'amount',a.amount::text) order by a.currency)
               from amounts a where a.key=g.key) as amounts,
            (select json_agg(json_build_object('currency',c.currency,'amount',c.amount::text) order by c.currency)
               from currencies c) as all_amounts,
            count(*) over()::int as groups,t.total_count,t.base_total,t.unrated,t.base_currency,t.total_quantity
       from g cross join totals t
      order by ${direction}
      limit $${values.length}`,
    values,
  );
  const first = result.rows[0];
  if (!first) {
    // Nothing matched: the total is zero, in the company's base currency.
    const base = await client.query<{ code: string }>(
      `select base_currency as code from company_currency_profile
        where tenant_id=$1 and company_id=$2 and status='active' limit 1`,
      values.slice(0, 2),
    );
    return {
      base_currency: base.rows[0]?.code ?? null,
      count: 0,
      base_total: "0",
      unrated: 0,
      amounts: [],
      quantity: null,
      groups: 0,
      rows: [],
    };
  }
  return {
    base_currency: first.base_currency,
    count: first.total_count,
    base_total: first.base_total,
    unrated: first.unrated,
    amounts: first.all_amounts ?? [],
    quantity: first.total_quantity,
    groups: first.groups,
    rows: result.rows.map((row) => ({
      key: row.key,
      label: row.label,
      code: row.code,
      record_id: row.record_id,
      count: row.count,
      base_amount: row.base_amount,
      amounts: row.amounts ?? [],
      quantity: row.quantity,
    })),
  };
}

/** The common filters on the document `alias`: tenant, company, states (when given) and dates on `dateColumn`. */
export function totalsFilters(
  values: unknown[],
  query: AssistantTotalsQuery<string>,
  alias: string,
  dateColumn: string,
  stateColumn: string | null = "state",
) {
  const where = [`${alias}.tenant_id=$1`, `${alias}.company_id=$2`];
  if (stateColumn && query.states.length) {
    values.push([...query.states]);
    where.push(`${alias}.${stateColumn}=any($${values.length}::text[])`);
  }
  if (query.from) {
    values.push(query.from);
    where.push(`${alias}.${dateColumn}>=$${values.length}::date`);
  }
  if (query.to) {
    values.push(query.to);
    where.push(`${alias}.${dateColumn}<=$${values.length}::date`);
  }
  return where.join(" and ");
}
