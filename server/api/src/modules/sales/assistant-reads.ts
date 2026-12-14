import type { PoolClient } from "pg";

/**
 * Read-only views of Sales for the Nexora assistant (assistant plan, Phase S, S4). Each is
 * what the Sales screen already shows a user with sales.document.read: an invoice's amount
 * still owed (the screen's "outstanding"), what an approved order still has to deliver or
 * invoice (the same identity the derive uses), and each recurring bill's schedule with the
 * periods already invoiced. Additive and assistant-only: nothing here changes a record.
 */

export interface OpenInvoice {
  id: string;
  code: string;
  customer_code: string | null;
  customer_name: string | null;
  currency: string;
  total: string;
  outstanding: string;
  document_date: string;
  due_date: string | null;
}

/** Approved invoices with an amount still owed (only those due before `dueBefore`, when given), the oldest due first. */
export async function openInvoices(
  client: PoolClient,
  tenant: string,
  company: string,
  limit: number,
  dueBefore?: string,
) {
  const rows = (
    await client.query<OpenInvoice & { total_count: number; owed: { currency: string; amount: string }[] }>(
      `with open as (
         select d.id,d.code,p.code customer_code,p.name customer_name,d.currency,trim_scale(d.total_amount)::text total,
           trim_scale(balance.outstanding)::text outstanding,d.document_date::text document_date,d.due_date::text due_date,
           d.due_date due,balance.outstanding owed
         from sales_document d
         left join finance_party_directory p on(p.tenant_id,p.company_id,p.id)=(d.tenant_id,d.company_id,d.customer_id)
         join finance_subledger_item item on(item.tenant_id,item.company_id,item.sales_document_id)=(d.tenant_id,d.company_id,d.id)
         cross join lateral(select sum(e.foreign_delta) outstanding from finance_subledger_item_event e
           where(e.tenant_id,e.company_id,e.item_id)=(item.tenant_id,item.company_id,item.id)) balance
         where d.tenant_id=$1 and d.company_id=$2 and d.kind='invoice' and d.state='approved' and balance.outstanding>0
           and($4::date is null or d.due_date<$4::date))
       select o.id,o.code,o.customer_code,o.customer_name,o.currency,o.total,o.outstanding,o.document_date,o.due_date,
         (select count(*)::int from open) total_count,
         (select coalesce(jsonb_agg(jsonb_build_object('currency',c.currency,'amount',c.amount) order by c.currency),'[]'::jsonb)
            from(select currency,trim_scale(sum(owed))::text amount from open group by currency) c) owed
       from open o order by o.due nulls last,o.code,o.id limit $3`,
      [tenant, company, limit, dueBefore ?? null],
    )
  ).rows;
  return {
    items: rows.map((row) => without(row, "total_count", "owed")),
    total: rows[0]?.total_count ?? 0,
    owed: rows[0]?.owed ?? [],
  };
}

export interface OpenOrder {
  id: string;
  code: string;
  customer_code: string | null;
  customer_name: string | null;
  currency: string;
  document_date: string;
  /** Stocked lines with quantity still to deliver. */
  lines_to_deliver: number;
  /** Lines with quantity still to invoice, and their value before tax. */
  lines_to_invoice: number;
  value_to_invoice: string;
}

/**
 * Approved orders with something still to deliver (stocked lines only) or to invoice, as the
 * derive counts it: quantities on approved deliveries and invoices made for the order's lines.
 */
export async function openOrders(
  client: PoolClient,
  tenant: string,
  company: string,
  want: "any" | "deliver" | "invoice",
  limit: number,
) {
  const condition =
    want === "deliver"
      ? "o.lines_to_deliver>0"
      : want === "invoice"
        ? "o.lines_to_invoice>0"
        : "(o.lines_to_deliver>0 or o.lines_to_invoice>0)";
  const rows = (
    await client.query<OpenOrder & { total_count: number }>(
      `with lines as (
         select d.id,l.base_quantity ordered,coalesce((l.product_snapshot->>'track_inventory')::boolean,false) stocked,l.net_amount,
           coalesce((select sum(u.base_quantity) from sales_document_line u join sales_document x on(x.tenant_id,x.company_id,x.id)=(u.tenant_id,u.company_id,u.document_id)
             where(u.tenant_id,u.company_id,u.fulfillment_source_id,u.fulfillment_source_line_id)=(l.tenant_id,l.company_id,l.fulfillment_source_id,l.fulfillment_source_line_id)
               and u.active and x.kind='delivery' and x.state='approved'),0) delivered,
           coalesce((select sum(u.base_quantity) from sales_document_line u join sales_document x on(x.tenant_id,x.company_id,x.id)=(u.tenant_id,u.company_id,u.document_id)
             where(u.tenant_id,u.company_id,u.fulfillment_source_id,u.fulfillment_source_line_id)=(l.tenant_id,l.company_id,l.fulfillment_source_id,l.fulfillment_source_line_id)
               and u.active and x.kind='invoice' and x.state='approved'),0) invoiced
         from sales_document d join sales_document_line l on(l.tenant_id,l.company_id,l.document_id)=(d.tenant_id,d.company_id,d.id) and l.active
         where d.tenant_id=$1 and d.company_id=$2 and d.kind='order' and d.state='approved'),
       orders as (
         select id,count(*) filter(where stocked and ordered>delivered)::int lines_to_deliver,
           count(*) filter(where ordered>invoiced)::int lines_to_invoice,
           trim_scale(round(coalesce(sum(net_amount*(ordered-invoiced)/ordered) filter(where ordered>invoiced),0),2))::text value_to_invoice
         from lines group by id),
       open as (select o.* from orders o where ${condition})
       select d.id,d.code,p.code customer_code,p.name customer_name,d.currency,d.document_date::text document_date,
         o.lines_to_deliver,o.lines_to_invoice,o.value_to_invoice,(select count(*)::int from open) total_count
       from open o join sales_document d on(d.tenant_id,d.company_id,d.id)=($1,$2,o.id)
       left join finance_party_directory p on(p.tenant_id,p.company_id,p.id)=(d.tenant_id,d.company_id,d.customer_id)
       order by d.document_date,d.code,d.id limit $3`,
      [tenant, company, limit],
    )
  ).rows;
  return { items: rows.map((row) => without(row, "total_count")), total: rows[0]?.total_count ?? 0 };
}

export interface RecurringBill {
  id: string;
  code: string;
  state: string;
  enabled: boolean;
  frequency: string;
  start_date: string;
  end_date: string | null;
  currency: string;
  net_amount: string;
  customers: { id: string; code: string; name: string }[];
  /** "customer_id@billing_period" of every invoice generated from it that isn't cancelled. */
  billed: string[];
}

/** Recurring bills that aren't cancelled, with their schedule and the periods already invoiced. */
export async function recurringBills(client: PoolClient, tenant: string, company: string, limit: number) {
  return (
    await client.query<RecurringBill>(
      `select d.id,d.code,d.state,coalesce((d.details#>>'{recurrence,enabled}')::boolean,false) enabled,
         d.details#>>'{recurrence,frequency}' frequency,d.details#>>'{recurrence,start_date}' start_date,
         nullif(d.details#>>'{recurrence,end_date}','') end_date,d.currency,trim_scale(d.net_amount)::text net_amount,
         coalesce((select jsonb_agg(jsonb_build_object('id',c.id,'code',c.code,'name',c.name) order by c.code,c.id) from finance_party_directory c
           where(c.tenant_id,c.company_id)=(d.tenant_id,d.company_id) and c.id in(select jsonb_array_elements_text(coalesce(d.details#>'{recurrence,customer_ids}','[]'::jsonb)))),'[]'::jsonb) customers,
         coalesce((select jsonb_agg(distinct i.customer_id||'@'||i.billing_period::text) from sales_document i
           where(i.tenant_id,i.company_id,i.template_id)=(d.tenant_id,d.company_id,d.id) and i.state<>'cancelled'),'[]'::jsonb) billed
       from sales_document d
       where d.tenant_id=$1 and d.company_id=$2 and d.kind='recurring' and d.state<>'cancelled'
       order by d.code,d.id limit $3`,
      [tenant, company, limit],
    )
  ).rows;
}

/** A row without the window totals the query adds to every row. */
function without<T extends object, K extends keyof T>(row: T, ...keys: K[]): Omit<T, K> {
  const copy = { ...row };
  for (const key of keys) delete copy[key];
  return copy;
}
