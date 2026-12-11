import {
  assistantUnavailableMessage,
  customerMasterQuerySchema,
  subledgerQuerySchema,
  type AssistantAnswer,
  type AssistantEvidence,
} from "@nexora/contracts";
import type { BankingActorContext } from "../banking/source-repository.js";
import type { StatementLine } from "../finance/subledger/assistant-reads.js";
import { readableDate } from "./actions/fields.js";
import { formatAmount, periodWindow } from "./aggregates.js";
import { parsePeriod, periodPhrase } from "./question.js";
import { companyToday, type AssistantSources } from "./records.js";

/**
 * Questions about one customer's account (assistant plan, Phase S, S6): what they owe (balance),
 * how old it is (ageing) and their statement (every invoice, credit note and receipt with the
 * running balance). Every figure is Finance's own receivables, read with finance.subledger.read
 * as the Receivables screens show them; nothing here is sent to Gemini.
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
const list = (names: readonly string[]) =>
  names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
const normal = (question: string) =>
  question
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[.!?]+$/, "");

// ——— Questions ———

const request =
  /^(?:please |can you |could you )?(?:create|add|make|record|enter|new|edit|change|update|set|deactivate|activate|reactivate|disable|enable|remove|delete|archive|restore|submit|approve|reject|post|cancel|send|email)\b/i;
const customerCode = /\b(CUS-\d{3,10})\b/i;
const statementWords = /\b(?:statements?|account history|transactions?|movements?|ledger)\b/i;
const ageingWords = /\b(?:ageing|aging|aged|age analysis|how old|days overdue|overdue)\b/i;
const balanceWords =
  /\b(?:balance|outstanding|owe[sd]?|owing|receivables?|due from|unpaid|how much (?:is|does|do)\b.*\bowe)\b/i;
/** "How much does Lahore Traders owe (us)?" */
const oweQuestion =
  /^how much (?:money )?(?:does|do|is) (?:the customer |customer |client )?(.+?) (?:still )?(?:owe|owing|due)(?: us| to us| the company)?(?: (.+))?$/i;
/** "Customer Lahore Traders", "client Lahore Traders". */
const namedCustomer =
  /\b(?:customer|client) ["“']?([^"“”']+?)["”']?(?=$| (?:for|in|during|this|last|as of|since|from|between)\b|'s\b|,)/i;
/** "… of Lahore Traders", "… for Lahore Traders", "Lahore Traders' statement". */
const afterPreposition = /\b(?:of|for|from) (?:the )?["“']?([^"“”']+?)["”']?$/i;
const periodAt = new RegExp(`(?:^|\\s)(${periodPhrase})(?=$|\\s)`, "i");

type Kind = "statement" | "ageing" | "balance";
function kindOf(text: string): Kind | undefined {
  if (request.test(text)) return undefined;
  if (/\b(?:suppliers?|vendors?|payables?|bank|employees?|drivers?|leave)\b/i.test(text)) return undefined;
  // "How much do we owe X" is what the company owes a supplier (P5), not a customer named "we".
  if (/\b(?:do|does|did) (?:we|i|the company)\b.*\bow(?:e|ed|ing)\b/i.test(text)) return undefined;
  if (!customerCode.test(text) && !/\b(?:customer|client)\b/i.test(text) && !oweQuestion.test(text)) return undefined;
  // "Customer receipts", "customer invoices", "list customers" are other questions.
  if (/\bcustomer (?:receipts?|payments?|credits?|advances?|invoices?|orders?|quotations?)\b/i.test(text))
    return undefined;
  if (statementWords.test(text)) return "statement";
  if (ageingWords.test(text)) return "ageing";
  if (balanceWords.test(text) || oweQuestion.test(text)) return "balance";
  return undefined;
}

export const isCustomerQuestion = (question: string) => kindOf(normal(question)) !== undefined;

type Subledger = NonNullable<AssistantSources["subledger"]>;
type Customer = { id: string; code: string; name: string };

/** The customer the question names: by code, as "customer X", or a name that matches exactly one customer. */
async function namedIn(
  subledger: Subledger,
  context: BankingActorContext,
  company: string,
  text: string,
): Promise<Customer | null | undefined> {
  const withoutPeriod = text.replace(periodAt, "").replace(/\s+/g, " ").trim();
  const code = customerCode.exec(text)?.[1];
  const owed = oweQuestion.exec(withoutPeriod)?.[1];
  const name =
    code ??
    owed ??
    namedCustomer.exec(withoutPeriod)?.[1] ??
    afterPreposition.exec(withoutPeriod.replace(/\b(?:statement|balance|ageing|aging)\b/gi, "").trim())?.[1];
  const cleaned = name
    ?.replace(/'s$|'$/, "")
    .replace(/^(?:the )?(?:customer|client) /i, "")
    .trim();
  if (!cleaned || cleaned.length < 2) return undefined;
  const query = (search: string) => customerMasterQuerySchema.parse({ company_id: company, search, limit: 5 });
  const exact = await subledger.customerMasters(context, query(cleaned), cleaned.toLowerCase());
  if (exact.items.length === 1) return exact.items[0]!;
  // A code names one customer or none: one that isn't there is said as missing.
  if (code) return exact.items.length ? null : undefined;
  const found = await subledger.customerMasters(context, query(cleaned));
  return found.items.length === 1 ? found.items[0]! : found.items.length ? null : undefined;
}

export async function answerCustomerQuestion(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  question: string,
): Promise<AssistantAnswer | undefined> {
  const text = normal(question);
  const kind = kindOf(text);
  if (!kind) return undefined;
  const subledger = sources.subledger;
  if (!subledger?.workspace || !subledger.assistantReceiptOptions || !subledger.assistantCustomerStatement)
    return unavailable;
  try {
    const customer = await namedIn(subledger, context, company, text);
    if (customer === undefined) {
      // A code that isn't there is said; a phrase that names no customer is someone else's question.
      const code = customerCode.exec(text)?.[1];
      return code ? help(`I couldn't find customer ${code.toUpperCase()}. Check the code and ask again.`) : undefined;
    }
    if (customer === null)
      return help("Several customers match that name. Name the customer by its code, such as CUS-001.");
    if (!context.actor.permissions.includes("finance.subledger.read"))
      return help(
        `A customer's balance, ageing and statement are Finance's receivables: reading them needs finance.subledger.read, which you don't have in this company. Sales still shows what is owed on each invoice: ask "unpaid invoices".`,
      );
    const today = await companyToday(sources, context, company);
    if (kind === "statement") return await statement(sources, subledger, context, company, customer, text, today);
    return await balance(subledger, context, company, customer, today, kind === "ageing");
  } catch (error) {
    if (inaccessible(error)) return unavailable;
    throw error;
  }
}

const who = (customer: Customer) => `${customer.name} (${customer.code})`;
const customerEvidence = (customer: Customer, detail: string): AssistantEvidence => ({
  source: "customer",
  record_id: customer.id,
  label: customer.code,
  detail: `${customer.name} · ${detail}`.slice(0, 500),
});
const isZero = (amount: string) => /^-?0*(?:\.0*)?$/.test(amount.trim());
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

async function balance(
  subledger: Subledger,
  context: BankingActorContext,
  company: string,
  customer: Customer,
  today: string,
  ageing: boolean,
) {
  const [workspace, options] = await Promise.all([
    subledger.workspace!(
      context,
      subledgerQuerySchema.parse({
        company_id: company,
        as_of: today,
        party_id: customer.id,
        side: "receivable",
        limit: 20,
      }),
    ),
    subledger.assistantReceiptOptions!(context, company, customer.id, today),
  ]);
  const balances = workspace.balances.filter((row) => row.party_id === customer.id && !isZero(row.outstanding));
  if (!balances.length)
    return said(`${who(customer)} owes nothing as of ${readableDate(today)}: they have no open invoices.`, {
      evidence: [customerEvidence(customer, "Nothing owed")],
    });
  const invoices = options.items.filter((item) => item.kind === "invoice" && !isZero(item.outstanding));
  const credits = options.items.filter((item) => item.kind !== "invoice" && !isZero(item.outstanding));
  const owed = balances.map((row) => formatAmount(row.outstanding, row.currency)).join(" and ");
  const overdue = invoices
    .filter((item) => item.due_date < today)
    .sort((a, b) => a.due_date.localeCompare(b.due_date) || a.code.localeCompare(b.code));
  const buckets = (row: (typeof balances)[number]) =>
    (
      [
        ["not yet due", row.current],
        ["1–30 days overdue", row.days_1_30],
        ["31–60 days", row.days_31_60],
        ["61–90 days", row.days_61_90],
        ["over 90 days", row.days_over_90],
      ] as const
    )
      .filter(([, amount]) => !isZero(amount))
      .map(([label, amount]) => `${label} ${formatAmount(amount, row.currency)}`);
  const ageingText = balances
    .map((row) => `${balances.length > 1 ? `${row.currency}: ` : ""}${buckets(row).join(", ")}`)
    .join("; ");
  const oldest = overdue[0];
  const oldestText = oldest
    ? ` The oldest overdue is ${oldest.document_code ?? oldest.code}, due ${readableDate(oldest.due_date)} (${plural(daysBetween(oldest.due_date, today), "day")} overdue).`
    : " None of it is overdue.";
  const creditText = credits.length
    ? ` It is net of ${plural(credits.length, "credit")} not yet applied (${list(credits.map((item) => item.document_code ?? item.code))}).`
    : "";
  const open = `${plural(invoices.length, "open invoice")}${invoices.length && invoices.length <= 5 ? ` (${list(invoices.map((item) => item.document_code ?? item.code))})` : ""}`;
  const summary = ageing
    ? `Ageing of ${who(customer)} as of ${readableDate(today)}: ${owed} owed on ${open}: ${ageingText}.${oldestText}${creditText}`
    : `${who(customer)} owes ${owed} as of ${readableDate(today)}, on ${open}: ${ageingText}.${oldestText}${creditText}`;
  return said(summary, { evidence: [customerEvidence(customer, `Owes ${owed}`)] });
}

const lineLabel = (line: StatementLine) => {
  if (line.type === "recognition")
    return `${line.item_kind === "credit_note" ? "Credit note" : line.item_kind === "advance" ? "Advance" : "Invoice"} ${line.document ?? line.operation}`;
  if (line.type === "settlement") return `Receipt ${line.operation}`;
  if (line.type === "offset") return `Credit applied ${line.operation}`;
  if (line.type === "reversal") return `Reversal ${line.operation}`;
  if (line.type === "revaluation") return `Revaluation ${line.operation}`;
  return line.operation;
};

/** At most this many lines are written out; the rest are counted. */
const shownLines = 15;

async function statement(
  sources: AssistantSources,
  subledger: Subledger,
  context: BankingActorContext,
  company: string,
  customer: Customer,
  text: string,
  today: string,
) {
  const phrase = periodAt.exec(text)?.[1];
  const period = phrase ? parsePeriod(phrase.toLowerCase()) : null;
  const window = period
    ? await periodWindow(sources, context, company, period)
    : {
        label: `This calendar year to date (${today.slice(0, 4)}-01-01 to ${today})`,
        from: `${today.slice(0, 4)}-01-01`,
        to: today,
      };
  if (!window?.from || !window.to) return help("That period hasn't started yet, so there is no statement for it.");
  const found = await subledger.assistantCustomerStatement!(context, company, customer.id, window.from, window.to);
  const running = new Map<string, bigint>(found.opening.map((row) => [row.currency, cents(row.amount)]));
  const opening = found.opening.length
    ? found.opening.map((row) => formatAmount(row.amount, row.currency)).join(" and ")
    : "nothing";
  const lines = found.lines.map((line) => {
    const balance = (running.get(line.currency) ?? 0n) + cents(line.amount);
    running.set(line.currency, balance);
    const amount = cents(line.amount);
    return `${readableDate(line.date)} · ${lineLabel(line)} · ${amount < 0n ? "−" : "+"}${formatAmount(text100(amount < 0n ? -amount : amount), line.currency)} · balance ${formatAmount(text100(balance), line.currency)}`;
  });
  const closing = [...running].filter(([, amount]) => amount !== 0n);
  const closingText = closing.length
    ? closing.map(([currency, amount]) => formatAmount(text100(amount), currency)).join(" and ")
    : "nothing";
  const label = window.label.replace(/^./, (letter) => letter.toLowerCase());
  if (!found.lines.length)
    return said(
      `Statement of ${who(customer)}, ${label}: no invoices, credit notes or receipts in the period. Balance owed throughout: ${opening}.`,
      { evidence: [customerEvidence(customer, `Owes ${closingText}`)] },
    );
  const skipped = lines.length > shownLines ? lines.length - shownLines : 0;
  const body = [
    `Opening balance: ${opening}`,
    ...(skipped ? [`… ${plural(skipped, "earlier line")} not shown`] : []),
    ...lines.slice(skipped),
    `Closing balance: ${closingText}`,
  ];
  const more =
    found.total > found.lines.length
      ? ` Only the first ${found.lines.length.toLocaleString("en-US")} movements were read: ask for a shorter period.`
      : "";
  return said(
    `Statement of ${who(customer)}, ${label}: ${plural(found.lines.length, "movement")}.${skipped ? " The latest are listed; ask for a shorter period to see every line." : ""}${more}\n${body.join("\n")}`,
    {
      evidence: [customerEvidence(customer, `Owes ${closingText}`)],
      has_more: Boolean(skipped) || found.total > found.lines.length,
    },
  );
}
export const cents = (amount: string) => {
  const negative = amount.trim().startsWith("-");
  const [whole, fraction = ""] = amount.trim().replace(/^-/, "").split(".");
  const value = BigInt(whole || "0") * 100n + BigInt((fraction + "00").slice(0, 2));
  return negative ? -value : value;
};
export const text100 = (amount: bigint) => {
  const negative = amount < 0n;
  const absolute = negative ? -amount : amount;
  return `${negative ? "-" : ""}${absolute / 100n}.${(absolute % 100n).toString().padStart(2, "0")}`;
};
