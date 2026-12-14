import {
  assistantEvidenceLimit,
  assistantUnavailableMessage,
  salesQuerySchema,
  type AssistantAnswer,
  type AssistantEvidence,
  type SalesDocument,
} from "@nexora/contracts";
import type { BankingActorContext } from "../banking/source-repository.js";
import { readableDate } from "./actions/fields.js";
import { nextPeriod, periodsUntil } from "./actions/sales-forms.js";
import { formatAmount } from "./aggregates.js";
import { companyToday, type AssistantSources } from "./records.js";

/**
 * Sales questions the grammar doesn't read (assistant plan, Phase S, S4): what is still owed on
 * one invoice (D10), approved orders with something left to deliver or invoice, the sales
 * documents waiting for the user's approval, and recurring bills with their next billing
 * period. Every figure is the Sales module's own (what the Sales screen shows a user with
 * sales.document.read); nothing here is sent to Gemini.
 */

const unavailable: AssistantAnswer = { status: "unavailable", message: assistantUnavailableMessage };
const said = (
  summary: string,
  extra: Partial<Extract<AssistantAnswer, { status: "answered" }>> = {},
): AssistantAnswer => ({ status: "answered", summary, evidence: [], has_more: false, ...extra });
const help = (message: string): AssistantAnswer => ({ status: "help", message, links: [] });
const inaccessible = (error: unknown) =>
  Boolean(error && typeof error === "object" && "status" in error && [401, 403, 404].includes(Number(error.status)));
const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const customerOf = (row: { customer_code: string | null; customer_name: string | null }) =>
  row.customer_name ? `${row.customer_name}${row.customer_code ? ` (${row.customer_code})` : ""}` : "no customer";
const days = (from: string, to: string) =>
  Math.round((new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) / 86400000);

const normal = (question: string) =>
  question
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[.!]+$/, "");

// ——— Questions ———

/** Anything asking to do something is a request, never one of these questions. */
const request =
  /^(?:please |can you |could you )?(?:create|add|make|set up|new|edit|change|update|modify|pause|resume|stop|submit|approve|confirm|reject|cancel|void|generate|bill|invoice|revise|reset|post|prepare|deliver|send)\b/i;
const invoiceCode = /\b(INV-\d{3,10})\b/i;
const owedWords =
  /\b(?:outstanding|owed?|owing|due|unpaid|paid|balance|remaining|left to pay|left|settled|open amount)\b/i;
const salesWords =
  /\b(?:sales|quotations?|quotes?|recurring (?:bills?|invoices?|templates?)|sales orders?|invoices?)\b/i;
const approvalsQuestion =
  /\b(?:waiting|pending|awaiting|need(?:s|ing)?)\b.*\b(?:my approval|me|for me|my decision|my review)\b|\b(?:what|which)\b.*\b(?:do|should|can|must) i (?:need to )?(?:approve|review)\b|\b(?:my )?sales (?:approvals|notifications|notices|inbox)\b/i;
const ordersWord = /\b(?:sales )?orders?\b/i;
const openOrders = /\b(?:open|outstanding|pending|unfulfilled|incomplete|unfinished)\b/i;
const toDeliver =
  /\b(?:undelivered|not (?:yet )?(?:been )?delivered|(?:still |yet )?to (?:be )?deliver(?:ed)?|left to deliver|awaiting (?:delivery|dispatch)|pending (?:delivery|deliveries|dispatch)|not (?:yet )?shipped|unshipped)\b/i;
const toInvoice =
  /\b(?:uninvoiced|un-invoiced|not (?:yet )?(?:been )?(?:invoiced|billed)|(?:still |yet )?to (?:be )?(?:invoiced|billed)|left to (?:invoice|bill)|awaiting (?:invoic(?:e|ing)|billing)|unbilled|pending (?:invoic(?:e|ing)|billing))\b/i;
const recurringWords = /\brecurring (?:bills?|invoices?|templates?|billing)\b|\b(RB-\d{3,10})\b/i;
const recurringDue =
  /\b(?:next (?:run|billing|bill|invoice|period|date)|when (?:is|will|does)\b.*\b(?:next|billed|bill|run|due)|due (?:now|for billing|to (?:be )?bill(?:ed)?)|(?:to|need(?:s)? to) be billed|not (?:yet )?billed|unbilled|owing an invoice)\b/i;

function kindOf(text: string) {
  if (request.test(text)) return undefined;
  if (invoiceCode.test(text) && owedWords.test(text)) return "invoice-balance" as const;
  if (recurringWords.test(text)) return "recurring" as const;
  if (/\bpurchase\b/i.test(text)) return undefined;
  if (salesWords.test(text) && approvalsQuestion.test(text)) return "approvals" as const;
  if (ordersWord.test(text) && (toDeliver.test(text) || toInvoice.test(text) || openOrders.test(text)))
    return "orders" as const;
  if (
    /^(?:what(?:'s| is)? )?(?:still |left )?(?:to (?:be )?deliver(?:ed)?|left to deliver)(?: to customers)?\??$/i.test(
      text,
    )
  )
    return "orders" as const;
  return undefined;
}

export const isSalesQuestion = (question: string) => kindOf(normal(question)) !== undefined;

type Sales = NonNullable<AssistantSources["sales"]>;

export async function answerSalesQuestion(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  question: string,
): Promise<AssistantAnswer | undefined> {
  const text = normal(question);
  const kind = kindOf(text);
  if (!kind) return undefined;
  const sales = sources.sales;
  if (!sales) return unavailable;
  try {
    switch (kind) {
      case "invoice-balance":
        return await invoiceBalance(sales, context, company, invoiceCode.exec(text)![1]!.toUpperCase(), sources);
      case "orders": {
        if (!sales.assistantOpenOrders) return undefined;
        const want =
          toDeliver.test(text) && !toInvoice.test(text)
            ? "deliver"
            : toInvoice.test(text) && !toDeliver.test(text)
              ? "invoice"
              : "any";
        return await ordersLeft(sales, context, company, want);
      }
      case "approvals":
        if (!sales.overview) return undefined;
        return await approvalsWaiting(sales, context, company);
      case "recurring":
        if (!sales.assistantRecurringBills) return undefined;
        return await recurring(sources, sales, context, company, text);
    }
  } catch (error) {
    if (inaccessible(error)) return unavailable;
    throw error;
  }
}

// ——— What is owed on one invoice (D10) ———

async function invoiceBalance(
  sales: Sales,
  context: BankingActorContext,
  company: string,
  code: string,
  sources: AssistantSources,
): Promise<AssistantAnswer> {
  const found = await sales.list(
    context,
    salesQuerySchema.parse({ company_id: company, kind: "invoice", search: code, limit: 5 }),
    code.toLowerCase(),
  );
  const record = found.items.find((item) => item.code.toUpperCase() === code);
  if (!record) return help(`I couldn't find sales invoice ${code}. Check the code and ask again.`);
  const customer = customerOf(record);
  const total = formatAmount(record.total_amount, record.currency);
  const evidence: AssistantEvidence[] = [
    {
      source: "sales-invoice",
      record_id: record.id,
      label: record.code,
      detail: `${customer} · ${total} · ${capital(record.state)}`.slice(0, 500),
    },
  ];
  const states: Record<string, string> = {
    draft: "is a draft",
    submitted: "is waiting for approval",
    rejected: "was rejected",
    cancelled: "is cancelled",
  };
  if (record.state !== "approved")
    return said(
      `${record.code} for ${customer} (${total}) ${states[record.state] ?? `is ${record.state}`}, so nothing is owed on it: an invoice is owed once it is approved and its accounting is posted.`,
      { evidence },
    );
  if (record.posting_state === "reversed")
    return said(`${record.code} for ${customer} (${total}) had its accounting reversed, so nothing is owed on it.`, {
      evidence,
    });
  if (record.outstanding === null)
    return said(
      `${record.code} for ${customer} (${total}) is approved, but its accounting isn't posted yet (${
        record.posting_state === "unprepared" ? "not prepared" : record.posting_state
      }), so nothing is owed on it in receivables yet.`,
      { evidence },
    );
  const owed = Number(record.outstanding);
  if (owed === 0) return said(`${record.code} for ${customer} is fully paid (${total}).`, { evidence });
  if (owed < 0)
    return said(
      `${record.code} for ${customer} is overpaid: ${formatAmount(record.outstanding.replace(/^-/, ""), record.currency)} more than its ${total} was received or credited.`,
      { evidence },
    );
  const today = await companyToday(sources, context, company);
  const due = record.due_date
    ? record.due_date < today
      ? `, due ${readableDate(record.due_date)} (${plural(days(record.due_date, today), "day")} overdue)`
      : `, due ${readableDate(record.due_date)}`
    : "";
  const whole = Number(record.total_amount) === owed;
  return said(
    `${record.code} for ${customer}: ${formatAmount(record.outstanding, record.currency)} ${whole ? "(the whole invoice)" : `of ${total}`} is still owed${due}.`,
    { evidence },
  );
}

/**
 * Unpaid or overdue invoices from Sales' own figures (D10): for a user without Finance's
 * receivables access, as the Sales screen shows them each invoice's outstanding amount.
 */
export async function openInvoicesFromSales(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  overdueOnly: boolean,
): Promise<AssistantAnswer | undefined> {
  const sales = sources.sales;
  if (!sales?.assistantOpenInvoices) return undefined;
  const today = await companyToday(sources, context, company);
  const open = await sales.assistantOpenInvoices(
    context,
    company,
    assistantEvidenceLimit,
    overdueOnly ? today : undefined,
  );
  const evidence = open.items.map((row): AssistantEvidence => ({
    source: "sales-invoice",
    record_id: row.id,
    label: row.code,
    detail:
      `${customerOf(row)} · ${formatAmount(row.outstanding, row.currency)} owed of ${formatAmount(row.total, row.currency)}${
        row.due_date ? ` · due ${readableDate(row.due_date)}` : ""
      }`.slice(0, 500),
  }));
  const access = "From Sales' own invoice balances (you don't have Finance's receivables access)";
  const owed = open.owed.map((entry) => formatAmount(entry.amount, entry.currency)).join(" + ");
  const has = open.total === 1 ? "has" : "have";
  return said(
    open.total
      ? overdueOnly
        ? `${access}: ${plural(open.total, "invoice")} past ${open.total === 1 ? "its" : "their"} due date still ${has} an amount owed, ${owed} in all, the oldest first.`
        : `${access}: ${plural(open.total, "approved invoice")} still ${has} an amount owed, ${owed} in all, the oldest due first.`
      : overdueOnly
        ? `${access}: no invoice past its due date has an amount owed.`
        : `${access}: no approved invoice has an amount owed.`,
    { evidence, has_more: open.total > evidence.length },
  );
}

/** Why sales totals can't be given to a user without Finance's receivables access (D10). */
export const salesTotalsNeedReceivables = help(
  `Sales totals are read from posted receivables, which needs Finance's receivables access (finance.subledger.read), and you don't have it in this company. Sales still shows you each invoice and what is owed on it: ask "unpaid invoices" or "how much is outstanding on INV-001".`,
);

// ——— Orders with something left to deliver or invoice ———

async function ordersLeft(
  sales: Sales,
  context: BankingActorContext,
  company: string,
  want: "any" | "deliver" | "invoice",
): Promise<AssistantAnswer> {
  const open = await sales.assistantOpenOrders!(context, company, want, assistantEvidenceLimit);
  const what = {
    any: "something still to deliver or invoice",
    deliver: "goods still to deliver",
    invoice: "something still to invoice",
  }[want];
  if (!open.total) return said(`No approved sales order has ${what}.`);
  const evidence = open.items.map((row): AssistantEvidence => ({
    source: "sales-order",
    record_id: row.id,
    label: row.code,
    detail: [
      customerOf(row),
      readableDate(row.document_date),
      row.lines_to_deliver ? `${plural(row.lines_to_deliver, "line")} to deliver` : "",
      row.lines_to_invoice
        ? `${formatAmount(row.value_to_invoice, row.currency)} to invoice (${plural(row.lines_to_invoice, "line")})`
        : "",
    ]
      .filter(Boolean)
      .join(" · ")
      .slice(0, 500),
  }));
  return said(
    `${plural(open.total, "approved sales order")} ${open.total === 1 ? "has" : "have"} ${what}, the oldest first. Quantities count approved deliveries and invoices made from each order, as Sales does when one is made from it; amounts are before tax.`,
    { evidence, has_more: open.total > evidence.length },
  );
}

// ——— Sales documents waiting for my approval ———

const kindNouns: Record<SalesDocument["kind"], { noun: string; source: AssistantEvidence["source"] }> = {
  quotation: { noun: "quotation", source: "quotation" },
  order: { noun: "sales order", source: "sales-order" },
  delivery: { noun: "delivery", source: "sales-delivery" },
  invoice: { noun: "sales invoice", source: "sales-invoice" },
  return: { noun: "sales return", source: "sales-return" },
  credit: { noun: "credit note", source: "sales-credit" },
  recurring: { noun: "recurring bill", source: "recurring-bill" },
};

async function approvalsWaiting(sales: Sales, context: BankingActorContext, company: string): Promise<AssistantAnswer> {
  const overview = await sales.overview!(context, company);
  const waiting = overview.notices.filter((notice) => notice.action === "submit");
  // Decisions by another reviewer (quotations and recurring bills): the user's own approvals are no news.
  const me = [context.actor.userId, context.actor.displayName?.trim()].filter(Boolean);
  const decided = overview.notices
    .filter(
      (notice) =>
        notice.action !== "submit" &&
        (notice.kind === "quotation" || notice.kind === "recurring") &&
        !me.includes(notice.actor_name),
    )
    .slice(0, 5);
  const evidence = [...waiting, ...decided].slice(0, assistantEvidenceLimit).map((notice): AssistantEvidence => ({
    source: kindNouns[notice.kind].source,
    record_id: notice.document_id,
    label: notice.code,
    detail: `${
      notice.action === "submit"
        ? `Waiting for you · submitted by ${notice.actor_name}`
        : `${notice.action === "approve" ? "Approved" : "Rejected"} by ${notice.actor_name}`
    } · ${readableDate(notice.at.slice(0, 10))}`,
  }));
  const decisions = decided.length
    ? ` Recent decisions on your documents: ${decided
        .map(
          (notice) => `${notice.code} ${notice.action === "approve" ? "approved" : "rejected"} by ${notice.actor_name}`,
        )
        .join(", ")}.`
    : "";
  return said(
    waiting.length
      ? `${plural(waiting.length, "sales document")} ${waiting.length === 1 ? "is" : "are"} waiting for your approval: ${waiting
          .slice(0, 5)
          .map((notice) => `${kindNouns[notice.kind].noun} ${notice.code} from ${notice.actor_name}`)
          .join(
            ", ",
          )}${waiting.length > 5 ? ` and ${waiting.length - 5} more` : ""}. Ask "approve ${waiting[0]!.code}" to decide one.${decisions}`
      : `No sales document is waiting for your approval: only quotations and recurring bills go to a named reviewer.${decisions}`,
    { evidence },
  );
}

// ——— Recurring bills ———

async function recurring(
  sources: AssistantSources,
  sales: Sales,
  context: BankingActorContext,
  company: string,
  text: string,
): Promise<AssistantAnswer> {
  const today = await companyToday(sources, context, company);
  const code = recurringWords.exec(text)?.[1]?.toUpperCase();
  const bills = (await sales.assistantRecurringBills!(context, company)).filter((bill) => !code || bill.code === code);
  if (code && !bills.length) return help(`I couldn't find recurring bill ${code}. Check the code and ask again.`);
  if (!bills.length)
    return said('There are no recurring bills in this company. Ask "create a recurring bill" to set one up.');
  const facts = bills.map((bill) => {
    const schedule = { frequency: bill.frequency, start: bill.start_date, end: bill.end_date };
    const current = periodsUntil(schedule, today, 1)[0];
    const unbilled = current
      ? bill.customers.filter((customer) => !bill.billed.includes(`${customer.id}@${current}`))
      : [];
    const next = nextPeriod(schedule, today);
    const active = bill.state === "approved" && bill.enabled;
    return { bill, current, unbilled, next, active };
  });
  const describe = ({ bill, current, unbilled, next, active }: (typeof facts)[number]) => {
    const amount = formatAmount(bill.net_amount, bill.currency);
    const status = bill.state !== "approved" ? capital(bill.state) : bill.enabled ? "Active" : "Paused";
    const due =
      active && current && unbilled.length
        ? `${readableDate(current)} not yet invoiced for ${unbilled.map((customer) => customer.code).join(", ")}`
        : "";
    const upcoming = active ? (next ? `next period ${readableDate(next)}` : "schedule ended") : "";
    return [status, `${capital(bill.frequency)} · ${amount} before tax`, due, upcoming].filter(Boolean).join(" · ");
  };
  const evidence = facts.slice(0, assistantEvidenceLimit).map((fact): AssistantEvidence => ({
    source: "recurring-bill",
    record_id: fact.bill.id,
    label: fact.bill.code,
    detail: describe(fact).slice(0, 500),
  }));
  if (code) {
    const fact = facts[0]!;
    const customers = fact.bill.customers.map((customer) => customer.code).join(", ") || "no customers";
    return said(
      `${fact.bill.code} (${customers}): ${describe(fact)}.${
        fact.active && fact.current && fact.unbilled.length
          ? ` Ask "generate an invoice from ${fact.bill.code}" to bill it.`
          : fact.bill.state === "approved" && !fact.bill.enabled
            ? ` Ask "resume ${fact.bill.code}" to bill it again.`
            : ""
      }`,
      { evidence },
    );
  }
  const active = facts.filter((fact) => fact.active);
  const due = active.filter((fact) => fact.current && fact.unbilled.length);
  const askedDue = recurringDue.test(text);
  const shown = askedDue ? due : facts;
  return said(
    askedDue
      ? due.length
        ? `${plural(due.length, "active recurring bill")} ${due.length === 1 ? "has" : "have"} a billing period not yet invoiced: ${due
            .map((fact) => `${fact.bill.code} for ${readableDate(fact.current!)}`)
            .join(", ")}. Ask "generate an invoice from ${due[0]!.bill.code}" to bill one.`
        : `Every active recurring bill is invoiced for its current period.${
            active.length
              ? ` Next: ${active
                  .filter((fact) => fact.next)
                  .map((fact) => `${fact.bill.code} on ${readableDate(fact.next!)}`)
                  .join(", ")}.`
              : ""
          }`
      : `${plural(active.length, "recurring bill")} ${active.length === 1 ? "is" : "are"} active${
          facts.length > active.length
            ? ` (${facts.length - active.length} more paused, draft or waiting for approval)`
            : ""
        }.${due.length ? ` ${due.length} of them ${due.length === 1 ? "has" : "have"} a period not yet invoiced.` : ""}`,
    {
      evidence: askedDue
        ? evidence.filter((entry) => shown.some((fact) => fact.bill.id === entry.record_id))
        : evidence,
      has_more: shown.length > assistantEvidenceLimit,
    },
  );
}
