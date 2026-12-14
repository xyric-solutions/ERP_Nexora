import type { PoolClient } from "pg";
import { companyAuthoritySql } from "../../security/company-authority.js";

/**
 * Read-only views of customer receipts (Finance settlements on the receivable side) for the
 * Nexora assistant (assistant plan, Phase S, S5). Each is what Finance's Receipts screen
 * already shows a user with finance.subledger.read: a receipt with the invoices it pays,
 * receipts by customer or period, and customer credits not yet applied to an invoice.
 * Additive and assistant-only: nothing here changes a record.
 */

export interface CustomerReceiptAllocation {
  item_id: string;
  /** Finance's receivable item (ARI-…). */
  code: string;
  /** The Sales invoice it was made from (INV-…), when there is one. */
  invoice: string | null;
  amount: string;
}

export interface CustomerReceipt {
  id: string;
  code: string;
  state: "draft" | "submitted" | "approved" | "rejected" | "posted";
  version: number;
  date: string;
  party_id: string;
  customer_code: string | null;
  customer_name: string | null;
  currency: string;
  amount: string;
  bank_fee: string;
  bank_account_id: string;
  bank_name: string | null;
  reference: string;
  reason: string;
  allocations: CustomerReceiptAllocation[];
  maker_id: string;
  maker_name: string;
  approver_id: string | null;
  approver_name: string | null;
}

export interface CustomerReceiptFilter {
  /** A receipt by its id or code (SET-001). */
  identifier?: string | undefined;
  party?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  states?: readonly string[] | undefined;
  limit: number;
}

/** Customer receipts, the newest first, with how many there are and the posted totals per currency. */
export async function customerReceipts(
  client: PoolClient,
  tenant: string,
  company: string,
  filter: CustomerReceiptFilter,
) {
  const rows = (
    await client.query<
      CustomerReceipt & {
        total_count: number;
        posted: { currency: string; amount: string; count: number }[];
      }
    >(
      `with r as (
         select o.id,o.code,o.state,o.version,o.operation_date,o.created_at,o.payload,o.maker_id,o.approver_id
         from finance_subledger_operation o
         where o.tenant_id=$1 and o.company_id=$2 and o.type='settlement' and o.payload->>'side'='receivable'
           and($3::text is null or o.id=$3 or upper(o.code)=upper($3))
           and($4::text is null or o.payload->>'party_id'=$4)
           and($5::date is null or o.operation_date>=$5::date) and($6::date is null or o.operation_date<=$6::date)
           and($7::text[] is null or o.state=any($7::text[])))
       select r.id,r.code,r.state,r.version,r.operation_date::text date,r.payload->>'party_id' party_id,
         p.code customer_code,p.name customer_name,r.payload->>'payment_currency' currency,
         trim_scale((r.payload->>'payment_amount')::numeric)::text amount,
         trim_scale(coalesce(r.payload->>'bank_fee','0')::numeric)::text bank_fee,
         r.payload->>'bank_account_id' bank_account_id,b.account_name bank_name,
         coalesce(r.payload->>'reference','') reference,coalesce(r.payload->>'reason','') reason,
         coalesce((select jsonb_agg(jsonb_build_object('item_id',a.value->>'item_id','code',coalesce(i.code,a.value->>'item_id'),
             'invoice',d.code,'amount',trim_scale((a.value->>'amount')::numeric)::text) order by a.ordinality)
           from jsonb_array_elements(coalesce(r.payload->'allocations','[]'::jsonb)) with ordinality a
           left join finance_subledger_item i on(i.tenant_id,i.company_id,i.id)=($1,$2,a.value->>'item_id')
           left join sales_document d on(d.tenant_id,d.company_id,d.id)=(i.tenant_id,i.company_id,i.sales_document_id)),'[]'::jsonb) allocations,
         r.maker_id,coalesce(nullif(btrim(m.display_name),''),r.maker_id) maker_name,
         r.approver_id,case when r.approver_id is null then null else coalesce(nullif(btrim(v.display_name),''),r.approver_id) end approver_name,
         (select count(*)::int from r) total_count,
         (select coalesce(jsonb_agg(jsonb_build_object('currency',t.currency,'amount',t.amount,'count',t.count) order by t.currency),'[]'::jsonb)
            from(select payload->>'payment_currency' currency,trim_scale(sum((payload->>'payment_amount')::numeric))::text amount,count(*)::int count
              from r where state='posted' group by 1) t) posted
       from r
       left join finance_party_directory p on(p.tenant_id,p.company_id,p.id)=($1,$2,r.payload->>'party_id')
       left join bank_account b on(b.tenant_id,b.company_id,b.id)=($1,$2,r.payload->>'bank_account_id')
       left join security_user_account m on(m.tenant_id,m.id)=($1,r.maker_id)
       left join security_user_account v on(v.tenant_id,v.id)=($1,r.approver_id)
       order by r.operation_date desc,r.created_at desc,r.id limit $8`,
      [
        tenant,
        company,
        filter.identifier?.trim() || null,
        filter.party ?? null,
        filter.from ?? null,
        filter.to ?? null,
        filter.states?.length ? [...filter.states] : null,
        filter.limit,
      ],
    )
  ).rows;
  return {
    items: rows.map((row) => without(row, "total_count", "posted")),
    total: rows[0]?.total_count ?? 0,
    posted: rows[0]?.posted ?? [],
  };
}

export interface CustomerCredit {
  id: string;
  /** Finance's receivable item (ARC-… for a credit note, ARA-… for an advance). */
  code: string;
  kind: "credit_note" | "advance";
  /** The Sales credit note it was made from (SCN-…), when there is one. */
  document: string | null;
  document_id: string | null;
  party_id: string;
  customer_code: string | null;
  customer_name: string | null;
  currency: string;
  /** What is still to apply, as a positive amount. */
  available: string;
  date: string;
}

/**
 * Customer credits not yet applied to an invoice: open credit notes and advances (money
 * received on account), the oldest first, with the totals per currency.
 */
export async function customerCredits(
  client: PoolClient,
  tenant: string,
  company: string,
  party: string | null,
  limit: number,
) {
  const rows = (
    await client.query<CustomerCredit & { total_count: number; totals: { currency: string; amount: string }[] }>(
      `with open as (
         select i.id,i.code,i.kind,d.code document,d.id document_id,i.party_id,p.code customer_code,p.name customer_name,i.currency,
           abs(balance.outstanding) available,i.document_date
         from finance_subledger_item i
         left join sales_document d on(d.tenant_id,d.company_id,d.id)=(i.tenant_id,i.company_id,i.sales_document_id)
         left join finance_party_directory p on(p.tenant_id,p.company_id,p.id)=(i.tenant_id,i.company_id,i.party_id)
         cross join lateral(select coalesce(sum(e.foreign_delta),0) outstanding from finance_subledger_item_event e
           where(e.tenant_id,e.company_id,e.item_id)=(i.tenant_id,i.company_id,i.id)) balance
         where i.tenant_id=$1 and i.company_id=$2 and i.side='receivable' and i.kind in('credit_note','advance')
           and balance.outstanding<>0 and($3::text is null or i.party_id=$3))
       select o.id,o.code,o.kind,o.document,o.document_id,o.party_id,o.customer_code,o.customer_name,o.currency,
         trim_scale(o.available)::text available,o.document_date::text date,(select count(*)::int from open) total_count,
         (select coalesce(jsonb_agg(jsonb_build_object('currency',t.currency,'amount',t.amount) order by t.currency),'[]'::jsonb)
            from(select currency,trim_scale(sum(available))::text amount from open group by currency) t) totals
       from open o order by o.document_date,o.code,o.id limit $4`,
      [tenant, company, party, limit],
    )
  ).rows;
  return {
    items: rows.map((row) => without(row, "total_count", "totals")),
    total: rows[0]?.total_count ?? 0,
    totals: rows[0]?.totals ?? [],
  };
}

/** The Sales document each receivable item was made from (ARI-… → INV-…). */
export async function itemDocuments(client: PoolClient, tenant: string, company: string, ids: readonly string[]) {
  if (!ids.length) return new Map<string, string>();
  const rows = (
    await client.query<{ id: string; code: string }>(
      `select i.id,d.code from finance_subledger_item i
       join sales_document d on(d.tenant_id,d.company_id,d.id)=(i.tenant_id,i.company_id,i.sales_document_id)
       where i.tenant_id=$1 and i.company_id=$2 and i.id=any($3::text[])`,
      [tenant, company, [...ids]],
    )
  ).rows;
  return new Map(rows.map((row) => [row.id, row.code]));
}

/** Active bank accounts a receipt can go into, as Finance's Receipts screen lists them. */
export async function receiptBanks(client: PoolClient, tenant: string, company: string) {
  return (
    await client.query<{ id: string; name: string; currency: string }>(
      "select id,account_name as name,currency from bank_account where tenant_id=$1 and company_id=$2 and status='active' order by account_name",
      [tenant, company],
    )
  ).rows;
}

/**
 * Who may approve a receipt: users with current company approval authority
 * (finance.subledger.approve), other than the user named (its maker). Names only, for the
 * chat's own answer; the server still checks the approver when they decide.
 */
export async function receiptApprovers(
  client: PoolClient,
  tenant: string,
  company: string,
  except: string,
  limit = 20,
  /** The company permission an approver holds (Phase A: journals use finance.journal.approve). */
  permission = "finance.subledger.approve",
) {
  const users = (
    await client.query<{ id: string; name: string }>(
      `select distinct u.id,coalesce(nullif(btrim(u.display_name),''),u.id) as name
       from security_user_account u
       join security_user_company_access c on c.tenant_id=u.tenant_id and c.user_id=u.id and c.revoked_at is null and c.company_id=$2
       where u.tenant_id=$1 and u.status='active' and u.archived_at is null and u.id<>$3
       order by 2,1 limit 200`,
      [tenant, company, except],
    )
  ).rows;
  const approvers: { id: string; name: string }[] = [];
  for (const user of users) {
    if (approvers.length >= limit) break;
    if ((await client.query(companyAuthoritySql, [tenant, user.id, company, permission])).rowCount)
      approvers.push(user);
  }
  return approvers;
}

/** The customer an invoice (INV-… or Finance's ARI-…) is owed by. */
export async function invoiceCustomer(client: PoolClient, tenant: string, company: string, code: string) {
  return (
    await client.query<{ party_id: string; customer_code: string | null; customer_name: string | null }>(
      `select i.party_id,p.code customer_code,p.name customer_name from finance_subledger_item i
       left join sales_document d on(d.tenant_id,d.company_id,d.id)=(i.tenant_id,i.company_id,i.sales_document_id)
       left join finance_party_directory p on(p.tenant_id,p.company_id,p.id)=(i.tenant_id,i.company_id,i.party_id)
       where i.tenant_id=$1 and i.company_id=$2 and i.side='receivable' and i.kind='invoice'
         and(upper(i.code)=upper($3) or upper(d.code)=upper($3))
       order by i.id limit 2`,
      [tenant, company, code.trim()],
    )
  ).rows;
}

export interface StatementLine {
  date: string;
  /** Finance's operation (ARI-…, SET-…, OFF-…, REV-…). */
  operation: string;
  type: string;
  /** For an invoice, credit note or advance: what it is. */
  item_kind: "invoice" | "credit_note" | "advance" | null;
  /** The Sales document it came from (INV-…, SCN-…), when there is one. */
  document: string | null;
  currency: string;
  /** What it added to (positive) or took off (negative) the customer's balance, in the item's currency. */
  amount: string;
}

/**
 * A customer's statement: the balance owed before `from` per currency, then every movement up to
 * `to` (invoices, credit notes, receipts, offsets, reversals), one line per operation and
 * currency, in date order. Read from the same item events as Finance's statement report.
 */
export async function customerStatement(
  client: PoolClient,
  tenant: string,
  company: string,
  party: string,
  from: string,
  to: string,
  limit: number,
) {
  const values = [tenant, company, party, from, to];
  const opening = (
    await client.query<{ currency: string; amount: string }>(
      `select i.currency,trim_scale(sum(e.foreign_delta))::text amount
       from finance_subledger_item_event e
       join finance_subledger_item i on(i.tenant_id,i.company_id,i.id)=(e.tenant_id,e.company_id,e.item_id)
       where e.tenant_id=$1 and e.company_id=$2 and i.party_id=$3 and i.side='receivable' and e.event_date<$4::date
       group by i.currency having sum(e.foreign_delta)<>0 order by i.currency`,
      values.slice(0, 4),
    )
  ).rows;
  const lines = (
    await client.query<StatementLine & { total_count: number }>(
      `with moves as (
         select e.event_date,min(e.created_at) created_at,o.code operation,o.type,
           case when o.type='recognition' then min(i.kind) end item_kind,d.code document,i.currency,sum(e.foreign_delta) amount
         from finance_subledger_item_event e
         join finance_subledger_item i on(i.tenant_id,i.company_id,i.id)=(e.tenant_id,e.company_id,e.item_id)
         join finance_subledger_operation o on(o.tenant_id,o.company_id,o.id)=(e.tenant_id,e.company_id,e.operation_id)
         left join sales_document d on(d.tenant_id,d.company_id,d.id)=(o.tenant_id,o.company_id,o.sales_document_id)
         where e.tenant_id=$1 and e.company_id=$2 and i.party_id=$3 and i.side='receivable'
           and e.event_date>=$4::date and e.event_date<=$5::date
         group by e.event_date,o.id,o.code,o.type,d.code,i.currency having sum(e.foreign_delta)<>0)
       select event_date::text date,operation,type,item_kind,document,currency,trim_scale(amount)::text amount,
         (select count(*)::int from moves) total_count
       from moves order by event_date,created_at,operation limit $6`,
      [...values, limit],
    )
  ).rows;
  return {
    opening,
    lines: lines.map((line) => without(line, "total_count")),
    total: lines[0]?.total_count ?? 0,
  };
}

/** A row without the window totals the query adds to every row. */
function without<T extends object, K extends keyof T>(row: T, ...keys: K[]): Omit<T, K> {
  const copy = { ...row };
  for (const key of keys) delete copy[key];
  return copy;
}

// ——— Suppliers (assistant plan, Phase P, P5) ———

/** The Finance payable parties kept for a Purchases supplier (usually one). */
export async function supplierParties(client: PoolClient, tenant: string, company: string, supplier: string) {
  return (
    await client.query<{ id: string }>(
      `select id from finance_party_directory where tenant_id=$1 and company_id=$2 and source_supplier_id=$3 order by id`,
      [tenant, company, supplier],
    )
  ).rows.map((row) => row.id);
}

/** The Purchases document (BILL-…, PAY-…) each payable item was made from. */
export async function payableItemDocuments(
  client: PoolClient,
  tenant: string,
  company: string,
  ids: readonly string[],
) {
  if (!ids.length) return new Map<string, string>();
  const rows = (
    await client.query<{ id: string; code: string }>(
      `select i.id,d.code from finance_subledger_item i
       join procurement_document d on(d.tenant_id,d.company_id,d.id)=(i.tenant_id,i.company_id,i.source_document_id)
       where i.tenant_id=$1 and i.company_id=$2 and i.id=any($3::text[])`,
      [tenant, company, [...ids]],
    )
  ).rows;
  return new Map(rows.map((row) => [row.id, row.code]));
}

/**
 * A supplier's statement: the balance owed to them before `from` per currency, then every
 * movement up to `to` (bills, advances, payments, offsets, reversals), one line per operation
 * and currency, in date order, each with the Purchases document it came from. The same item
 * events as Finance's statement report, on the payable side.
 */
export async function supplierStatement(
  client: PoolClient,
  tenant: string,
  company: string,
  parties: readonly string[],
  from: string,
  to: string,
  limit: number,
) {
  const values = [tenant, company, [...parties], from, to];
  const opening = (
    await client.query<{ currency: string; amount: string }>(
      `select i.currency,trim_scale(sum(e.foreign_delta))::text amount
       from finance_subledger_item_event e
       join finance_subledger_item i on(i.tenant_id,i.company_id,i.id)=(e.tenant_id,e.company_id,e.item_id)
       where e.tenant_id=$1 and e.company_id=$2 and i.party_id=any($3::text[]) and i.side='payable' and e.event_date<$4::date
       group by i.currency having sum(e.foreign_delta)<>0 order by i.currency`,
      values.slice(0, 4),
    )
  ).rows;
  const lines = (
    await client.query<StatementLine & { total_count: number }>(
      `with moves as (
         select e.event_date,min(e.created_at) created_at,o.code operation,o.type,
           case when o.type='recognition' then min(i.kind) end item_kind,
           coalesce(min(d.code),min(item_document.code)) document,i.currency,sum(e.foreign_delta) amount
         from finance_subledger_item_event e
         join finance_subledger_item i on(i.tenant_id,i.company_id,i.id)=(e.tenant_id,e.company_id,e.item_id)
         join finance_subledger_operation o on(o.tenant_id,o.company_id,o.id)=(e.tenant_id,e.company_id,e.operation_id)
         left join procurement_document d on(d.tenant_id,d.company_id,d.id)=(o.tenant_id,o.company_id,o.payload->>'source_document_id')
         left join procurement_document item_document
           on(item_document.tenant_id,item_document.company_id,item_document.id)=(i.tenant_id,i.company_id,i.source_document_id)
           and o.type='recognition'
         where e.tenant_id=$1 and e.company_id=$2 and i.party_id=any($3::text[]) and i.side='payable'
           and e.event_date>=$4::date and e.event_date<=$5::date
         group by e.event_date,o.id,o.code,o.type,i.currency having sum(e.foreign_delta)<>0)
       select event_date::text date,operation,type,item_kind,document,currency,trim_scale(amount)::text amount,
         (select count(*)::int from moves) total_count
       from moves order by event_date,created_at,operation limit $6`,
      [...values, limit],
    )
  ).rows;
  return {
    opening,
    lines: lines.map((line) => without(line, "total_count")),
    total: lines[0]?.total_count ?? 0,
  };
}

// ——— Finance operations: offsets, revaluations and reversals (assistant plan, Phase A, A5) ———

export interface SubledgerOperationAllocation {
  item_id: string;
  /** Finance's item (ARI-…, ARC-…, API-…). */
  code: string;
  /** The Sales or Purchases document it came from (INV-…, SCN-…, BILL-…), when there is one. */
  document: string | null;
  kind: "invoice" | "credit_note" | "advance" | null;
  currency: string | null;
  amount: string;
}

export interface SubledgerOperationSummary {
  id: string;
  code: string;
  type: "recognition" | "settlement" | "offset" | "revaluation" | "reversal" | "purchase_payment";
  state: "draft" | "submitted" | "approved" | "rejected" | "posted";
  version: number;
  date: string;
  /** Receivable or payable; a reversal takes its original's. */
  side: "receivable" | "payable" | null;
  party_id: string | null;
  party_code: string | null;
  party_name: string | null;
  /** A revaluation's currency, a settlement's payment currency. */
  currency: string | null;
  /** A settlement's payment amount. */
  amount: string | null;
  reference: string;
  reason: string;
  allocations: SubledgerOperationAllocation[];
  base_currency: string | null;
  /** A revaluation's gain (positive) or loss (negative), in the base currency. */
  unrealized_gain: string | null;
  /** For a reversal: the operation it reverses. */
  original_id: string | null;
  original_code: string | null;
  original_type: string | null;
  /** The newest reversal of this operation that isn't rejected, if any. */
  reversal_code: string | null;
  reversal_state: string | null;
  /** Made from a Sales or Purchases document (those are changed there, not here). */
  from_document: boolean;
  maker_id: string;
  maker_name: string;
  approver_id: string | null;
  approver_name: string | null;
}

export interface SubledgerOperationFilter {
  /** An operation by its id or code (OFF-061). */
  identifier?: string | undefined;
  types?: readonly string[] | undefined;
  states?: readonly string[] | undefined;
  limit: number;
}

/**
 * Finance's subledger operations, the newest first: what the Multi-currency workspace lists to a
 * user with finance.subledger.read, each with its party, the items it allocates, a revaluation's
 * gain or loss and, for a reversal, the operation it reverses. Read-only.
 */
export async function subledgerOperations(
  client: PoolClient,
  tenant: string,
  company: string,
  filter: SubledgerOperationFilter,
) {
  const rows = (
    await client.query<SubledgerOperationSummary & { total_count: number }>(
      `with o as (
         select o.* from finance_subledger_operation o
         where o.tenant_id=$1 and o.company_id=$2
           and($3::text is null or o.id=$3 or upper(o.code)=upper($3))
           and($4::text[] is null or o.type=any($4::text[]))
           and($5::text[] is null or o.state=any($5::text[])))
       select o.id,o.code,o.type,o.state,o.version,o.operation_date::text date,
         coalesce(o.payload->>'side',original.payload->>'side') side,
         coalesce(o.payload->>'party_id',original.payload->>'party_id') party_id,p.code party_code,p.name party_name,
         coalesce(o.payload->>'currency',o.payload->>'payment_currency') currency,
         trim_scale((o.payload->>'payment_amount')::numeric)::text amount,
         coalesce(o.payload->>'reference','') reference,coalesce(o.payload->>'reason','') reason,
         coalesce((select jsonb_agg(jsonb_build_object('item_id',a.value->>'item_id','code',coalesce(i.code,a.value->>'item_id'),
             'document',coalesce(sd.code,pd.code),'kind',i.kind,'currency',i.currency,
             'amount',trim_scale((a.value->>'amount')::numeric)::text) order by a.ordinality)
           from jsonb_array_elements(coalesce(o.payload->'allocations','[]'::jsonb)) with ordinality a
           left join finance_subledger_item i on(i.tenant_id,i.company_id,i.id)=($1,$2,a.value->>'item_id')
           left join sales_document sd on(sd.tenant_id,sd.company_id,sd.id)=(i.tenant_id,i.company_id,i.sales_document_id)
           left join procurement_document pd on(pd.tenant_id,pd.company_id,pd.id)=(i.tenant_id,i.company_id,i.source_document_id)),
           '[]'::jsonb) allocations,
         o.preview->>'base_currency' base_currency,
         case when o.type='revaluation' then trim_scale((o.preview->>'unrealized_gain')::numeric)::text end unrealized_gain,
         original.id original_id,original.code original_code,original.type original_type,
         reversal.code reversal_code,reversal.state reversal_state,
         (o.sales_document_id is not null or o.payload->>'source_document_id' is not null) from_document,
         o.maker_id,coalesce(nullif(btrim(m.display_name),''),o.maker_id) maker_name,
         o.approver_id,case when o.approver_id is null then null else coalesce(nullif(btrim(v.display_name),''),o.approver_id) end approver_name,
         (select count(*)::int from o) total_count
       from o
       left join finance_subledger_operation original
         on o.type='reversal' and(original.tenant_id,original.company_id,original.id)=($1,$2,o.payload->>'operation_id')
       left join finance_party_directory p
         on(p.tenant_id,p.company_id,p.id)=($1,$2,coalesce(o.payload->>'party_id',original.payload->>'party_id'))
       left join lateral(select r.code,r.state from finance_subledger_operation r
           where r.tenant_id=$1 and r.company_id=$2 and r.type='reversal' and r.payload->>'operation_id'=o.id and r.state<>'rejected'
           order by r.created_at desc limit 1) reversal on true
       left join security_user_account m on(m.tenant_id,m.id)=($1,o.maker_id)
       left join security_user_account v on(v.tenant_id,v.id)=($1,o.approver_id)
       order by o.operation_date desc,o.created_at desc,o.id limit $6`,
      [
        tenant,
        company,
        filter.identifier?.trim() || null,
        filter.types?.length ? [...filter.types] : null,
        filter.states?.length ? [...filter.states] : null,
        filter.limit,
      ],
    )
  ).rows;
  return { items: rows.map((row) => without(row, "total_count")), total: rows[0]?.total_count ?? 0 };
}
