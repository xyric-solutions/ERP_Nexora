import { answerAssistantQuestion } from "../../server/api/src/modules/assistant/service.js";
import { loadActors } from "./actors.js";
import { assistantSources } from "./assistant-sources.js";
import { closePools, tenantQuery } from "./guard.js";
import { readRunRecord } from "./run-record.js";

/**
 * Checks the assistant's directory counts against independent count(*) queries
 * on the seeded company: plain, status-filtered and date-filtered counts, most
 * of them over more than 400 records. $1 in each query is the company id.
 * Usage: tsx scripts/assistant-dataset/verify-counts.ts [--run=full]
 */
const sales = (where: string) => `select count(*) from sales_document where company_id=$1 and ${where}`;
const purchases = (where: string) => `select count(*) from procurement_document where company_id=$1 and ${where}`;
const utcDay = (column: string) => `(${column} at time zone 'UTC')::date`;

const checks: [question: string, sql: string][] = [
  ["How many sales orders are there?", sales("kind='order'")],
  ["How many approved sales orders are there?", sales("kind='order' and state='approved'")],
  ["How many draft sales orders are there?", sales("kind='order' and state='draft'")],
  ["How many draft quotations are there?", sales("kind='quotation' and state='draft'")],
  ["How many approved quotations are there?", sales("kind='quotation' and state='approved'")],
  ["How many sales invoices are there?", sales("kind='invoice'")],
  ["How many approved sales invoices are there?", sales("kind='invoice' and state='approved'")],
  ["How many pending approval sales invoices are there?", sales("kind='invoice' and state='submitted'")],
  [
    "How many sales orders dated between 2026-01-01 and 2026-03-31?",
    sales("kind='order' and document_date between '2026-01-01' and '2026-03-31'"),
  ],
  [
    "How many sales invoices dated between 2025-07-01 and 2026-06-30?",
    sales("kind='invoice' and document_date between '2025-07-01' and '2026-06-30'"),
  ],
  [
    "How many quotations created between 2026-01-01 and 2026-12-31?",
    sales(`kind='quotation' and ${utcDay("created_at")} between '2026-01-01' and '2026-12-31'`),
  ],
  ["How many products do we have?", "select count(*) from inventory_product where company_id=$1"],
  ["How many active products are there?", "select count(*) from inventory_product where company_id=$1 and status='active'"],
  ["How many customers do we have?", "select count(*) from finance_party_directory where company_id=$1 and kind='customer'"],
  [
    "How many inactive customers are there?",
    `select count(*) from finance_party_directory d join party p on (p.tenant_id,p.company_id,p.id)=(d.tenant_id,d.company_id,d.canonical_party_id)
      where d.company_id=$1 and d.kind='customer' and p.status='inactive'`,
  ],
  ["How many purchase orders are there?", purchases("kind='order'")],
  ["How many approved purchase requests are there?", purchases("kind='request' and state='approved'")],
  [
    "How many purchase orders dated between 2026-07-01 and 2026-11-30?",
    purchases("kind='order' and document_date between '2026-07-01' and '2026-11-30'"),
  ],
  ["How many bank payments are there?", "select count(*) from bank_payment where company_id=$1"],
  ["How many posted bank payments are there?", "select count(*) from bank_payment where company_id=$1 and state='posted'"],
  ["How many posted bank receipts are there?", "select count(*) from bank_receipt where company_id=$1 and state='posted'"],
  [
    "How many bank receipts dated between 2026-01-01 and 2026-06-30?",
    "select count(*) from bank_receipt where company_id=$1 and posting_date between '2026-01-01' and '2026-06-30'",
  ],
  [
    "How many journal entries are there?",
    `select (select count(*) from manual_journal where company_id=$1)
          + (select count(*) from journal_entry entry join accounting_event event
               on event.tenant_id=entry.tenant_id and entry.source_type='accounting_event' and event.id=entry.source_id
             where entry.company_id=$1 and event.source_type<>'finance_manual_journal')`,
  ],
  ["How many fleet fuel entries are there?", "select count(*) from fleet_fuel_entry where company_id=$1"],
  ["How many draft purchase orders are there?", purchases("kind='order' and state='draft'")],
  ["How many employees are in the Sales department?", employees("department", "Sales")],
  ["How many employees are in the Finance department?", employees("department", "Finance")],
  ["Who works in Production?", employees("department", "Production")],
];

/** Employees with a current assignment in the company to the named unit, as the HR directory lists them. */
function employees(unit: "department" | "branch", name: string) {
  return `select count(distinct e.id) from employee e
    join employee_assignment a on a.tenant_id=e.tenant_id and a.employee_id=e.id
    join organization_unit u on u.tenant_id=a.tenant_id and u.id=a.${unit}_id
   where a.company_id=$1 and a.assignment_status in ('active','legacy_compatibility')
     and a.effective_from<=current_date and (a.effective_to is null or a.effective_to>=current_date)
     and e.status<>'inactive' and lower(u.name)=lower('${name}')`;
}

const label = process.argv.find((argument) => argument.startsWith("--run="))?.slice("--run=".length) ?? "full";
let failures = 0;
try {
  const record = await readRunRecord(label);
  const { maker } = await loadActors(record.companyId);
  const sources = assistantSources();
  for (const [question, sql] of checks) {
    const [row] = await tenantQuery<Record<string, string>>(sql, [record.companyId], maker.actor.userId);
    const expected = Number(Object.values(row!)[0]);
    const started = performance.now();
    const answer = await answerAssistantQuestion(sources, maker, { company_id: record.companyId, question });
    const ms = Math.round(performance.now() - started);
    const reported = answer.status === "answered" ? Number(/\b(\d+) /.exec(answer.summary ?? "")?.[1]) : NaN;
    // With nothing to cite the assistant answers "not found"; that is right only for zero.
    const ok = reported === expected || (expected === 0 && answer.status === "unavailable");
    if (!ok) failures++;
    console.log(
      `${ok ? "PASS" : "FAIL"}  ${question}  expected ${expected}, assistant ${
        answer.status === "answered" ? (Number.isNaN(reported) ? `"${answer.summary}"` : reported) : `[${answer.status}]`
      }  (${ms} ms)`,
    );
  }
  console.log(`\n${checks.length - failures}/${checks.length} counts match.`);
} finally {
  await closePools();
}
process.exitCode = failures ? 1 : 0;
