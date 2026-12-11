import {
  assistantEvidenceLimit,
  assistantUnavailableMessage,
  customerMasterQuerySchema,
  type AssistantAnswer,
  type AssistantEvidence,
} from "@nexora/contracts";
import type { BankingActorContext } from "../banking/source-repository.js";
import type { CustomerReceipt } from "../finance/subledger/assistant-reads.js";
import { readableDate } from "./actions/fields.js";
import { formatAmount, periodWindow } from "./aggregates.js";
import { parsePeriod, periodPhrase } from "./question.js";
import type { AssistantSources } from "./records.js";

/**
 * Customer receipts the grammar doesn't read (assistant plan, Phase S, S5): one receipt by its
 * code (SET-…), receipts by customer or period (and those waiting for approval), and customer
 * money not yet applied to an invoice (open advances and credit notes). Every figure is
 * Finance's own, read with finance.subledger.read as the Receipts screen shows it; nothing
 * here is sent to Gemini.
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
const list = (names: readonly string[]) =>
  names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
const normal = (question: string) =>
  question
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[.!?]+$/, "");

// ——— Questions ———

const request =
  /^(?:please |can you |could you |i want to |i need to )?(?:create|add|make|record|enter|log|book|receive|take|register|new|edit|change|update|submit|activate|approve|reject|decline|post|cancel|reverse|delete|remove|apply|allocate|offset)\b/i;
const settlementCode = /\b(SET-\d{3,10})\b/i;
const receiptWords =
  /\bcustomer (?:receipts?|payments?|collections?)\b|\b(?:receipts?|payments?|money|collections?) (?:received )?(?:from|by) (?:our |the |each |every )?(?:customers?|clients?)\b|\bcollections? (?:by|per|for each) customer\b/i;
const unappliedWords =
  /\b(?:unallocated|unapplied|not (?:yet )?(?:been )?(?:allocated|applied)|on account|customer (?:credits?|advances?|prepayments?|deposits?)|(?:advances?|prepayments?|deposits?) (?:from|by|received from) customers?|(?:open|unused|available) credit notes?|credit notes? (?:not (?:yet )?applied|still open|left|available|to apply))\b/i;
const purchaseWords = /\b(?:suppliers?|vendors?|purchases?|payables?|bills?)\b/i;
const waitingWords =
  /\b(?:waiting|pending|awaiting|submitted|for approval|to approve|need(?:s|ing)? approval|unapproved)\b/i;
const draftWords = /\b(?:drafts?|unsubmitted|not (?:yet )?submitted)\b/i;
const approvedWords = /\b(?:approved|not (?:yet )?posted|unposted|to post)\b/i;
const rejectedWords = /\brejected\b/i;
const byCustomer =
  /\b(?:by|per|for each|each|grouped by|split by) customers?\b|\bwhich customers?\b|\btop customers?\b/i;
const periodAt = new RegExp(`(?:^|\\s)(${periodPhrase})(?=$|\\s|\\?)`, "i");

function kindOf(text: string) {
  if (request.test(text)) return undefined;
  if (settlementCode.test(text)) return "receipt" as const;
  if (purchaseWords.test(text)) return undefined;
  if (unappliedWords.test(text)) return "unapplied" as const;
  if (receiptWords.test(text)) return "receipts" as const;
  return undefined;
}

export const isReceiptQuestion = (question: string) => kindOf(normal(question)) !== undefined;

type Subledger = NonNullable<AssistantSources["subledger"]>;

/** The customer a question names after "from", "by" or "for" ("customer receipts from Lahore Traders this month"). */
function customerNamed(text: string) {
  const match =
    /\b(?:from|by|for|of) (?!(?:our |the |each |every )?(?:customers?|clients?|this|last|the|previous|current|approval|me)\b)["“']?(.+?)["”']?$/i.exec(
      text.replace(periodAt, "").replace(waitingWords, "").replace(/\s+/g, " ").trim(),
    );
  const name = match?.[1]?.replace(/\b(?:customer|client)\s+/i, "").trim();
  return name && name.length >= 2 ? name : undefined;
}

async function findCustomer(subledger: Subledger, context: BankingActorContext, company: string, name: string) {
  const exact = await subledger.customerMasters(
    context,
    customerMasterQuerySchema.parse({ company_id: company, search: name, limit: 5 }),
    name.toLowerCase(),
  );
  if (exact.items.length === 1) return exact.items[0];
  const found = await subledger.customerMasters(
    context,
    customerMasterQuerySchema.parse({ company_id: company, search: name, limit: 5 }),
  );
  return found.items.length === 1 ? found.items[0] : found.items.length ? null : undefined;
}

export async function answerReceiptQuestion(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  question: string,
): Promise<AssistantAnswer | undefined> {
  const text = normal(question);
  const kind = kindOf(text);
  if (!kind) return undefined;
  const subledger = sources.subledger;
  if (!subledger?.assistantCustomerReceipts || !subledger.assistantCustomerCredits) return unavailable;
  if (!context.actor.permissions.includes("finance.subledger.read"))
    return help(
      "Customer receipts are Finance's settlements of customer invoices: reading them needs Finance's receivables access (finance.subledger.read), which you don't have in this company. Sales still shows what is owed on each invoice: ask \"unpaid invoices\".",
    );
  try {
    if (kind === "receipt")
      return await oneReceipt(subledger, context, company, settlementCode.exec(text)![1]!.toUpperCase());
    // A customer named in the question narrows the answer to them.
    const name = customerNamed(text);
    let customer: { id: string; code: string; name: string } | undefined;
    if (name) {
      const found = await findCustomer(subledger, context, company, name);
      if (found === null)
        return help(`Several customers match "${name}". Name the customer by its code, such as CUS-001.`);
      if (!found) return help(`I couldn't find a customer "${name}". Name the customer by its code or exact name.`);
      customer = found;
    }
    if (kind === "unapplied") return await unapplied(subledger, context, company, customer);
    return await receipts(sources, subledger, context, company, text, customer);
  } catch (error) {
    if (inaccessible(error)) return unavailable;
    throw error;
  }
}

const stateWords: Record<string, string> = {
  draft: "a draft",
  submitted: "waiting for approval",
  approved: "approved but not posted",
  rejected: "rejected",
  posted: "posted",
};
const customerOf = (row: { customer_code: string | null; customer_name: string | null }) =>
  row.customer_name ? `${row.customer_name}${row.customer_code ? ` (${row.customer_code})` : ""}` : "no customer";
const pays = (receipt: CustomerReceipt) =>
  list(
    receipt.allocations.map((item) => `${item.invoice ?? item.code} (${formatAmount(item.amount, receipt.currency)})`),
  );
const evidenceOf = (receipt: CustomerReceipt): AssistantEvidence => ({
  source: "customer-receipt",
  record_id: receipt.id,
  label: receipt.code,
  detail:
    `${readableDate(receipt.date)} · ${customerOf(receipt)} · ${formatAmount(receipt.amount, receipt.currency)} · ${capital(stateWords[receipt.state] ?? receipt.state)} · pays ${receipt.allocations.map((item) => item.invoice ?? item.code).join(", ")}`.slice(
      0,
      500,
    ),
});

async function oneReceipt(subledger: Subledger, context: BankingActorContext, company: string, code: string) {
  const found = await subledger.assistantCustomerReceipts!(context, company, { identifier: code, limit: 2 });
  const receipt = found.items.length === 1 ? found.items[0]! : undefined;
  if (!receipt) return help(`I couldn't find customer receipt ${code}. Check the code and ask again.`);
  const fee =
    Number(receipt.bank_fee) > 0 ? `, less ${formatAmount(receipt.bank_fee, receipt.currency)} bank charges` : "";
  const who =
    receipt.state === "posted" || receipt.state === "approved"
      ? ` Recorded by ${receipt.maker_name}, approved by ${receipt.approver_name ?? "an independent approver"}.`
      : ` Recorded by ${receipt.maker_name}.`;
  const next: Record<string, string> = {
    draft: ` It isn't in the ledger yet: ask "submit ${receipt.code}" to send it for approval.`,
    rejected: ` It was rejected: ask "submit ${receipt.code}" to send it again.`,
    submitted: ` It isn't in the ledger yet: another user with Finance approval approves it ("approve ${receipt.code}").`,
    approved: ` It reaches the ledger once it is posted ("post ${receipt.code}").`,
    posted: "",
  };
  return said(
    `${receipt.code} is ${stateWords[receipt.state] ?? receipt.state}: ${formatAmount(receipt.amount, receipt.currency)} from ${customerOf(receipt)} on ${readableDate(receipt.date)}, into ${receipt.bank_name ?? "a bank account"}${fee}, paying ${pays(receipt)}.${receipt.reference ? ` Reference ${receipt.reference}.` : ""}${who}${next[receipt.state] ?? ""}`,
    { evidence: [evidenceOf(receipt)] },
  );
}

async function receipts(
  sources: AssistantSources,
  subledger: Subledger,
  context: BankingActorContext,
  company: string,
  text: string,
  customer: { id: string; code: string; name: string } | undefined,
) {
  const phrase = periodAt.exec(text)?.[1];
  const period = phrase ? parsePeriod(phrase.toLowerCase()) : null;
  const window = period ? await periodWindow(sources, context, company, period) : undefined;
  if (period && !window) return help("That period hasn't started yet, so there are no receipts in it.");
  const states = waitingWords.test(text)
    ? ["submitted"]
    : draftWords.test(text)
      ? ["draft"]
      : rejectedWords.test(text)
        ? ["rejected"]
        : approvedWords.test(text)
          ? ["approved"]
          : undefined;
  const grouped = byCustomer.test(text) && !customer;
  const found = await subledger.assistantCustomerReceipts!(context, company, {
    party: customer?.id,
    from: window?.from,
    to: window?.to,
    states,
    limit: grouped ? 1000 : assistantEvidenceLimit,
  });
  const scope = [
    customer ? `from ${customer.name} (${customer.code})` : "",
    window ? window.label.replace(/^./, (letter) => letter.toLowerCase()) : "",
  ]
    .filter(Boolean)
    .join(", ");
  const state = states ? ` ${stateWords[states[0]!]}` : "";
  if (!found.total) return said(`There are no customer receipts${state}${scope ? ` ${scope}` : ""}.`);
  const posted = found.posted.map((entry) => `${formatAmount(entry.amount, entry.currency)}`).join(" and ");
  const postedCount = found.posted.reduce((sum, entry) => sum + entry.count, 0);
  const head = `${capital(plural(found.total, "customer receipt"))}${state}${scope ? ` ${scope}` : ""}${
    !states && postedCount
      ? `: ${plural(postedCount, "posted receipt")} ${postedCount === 1 ? "brings" : "bring"} in ${posted}`
      : ""
  }${!states && postedCount < found.total ? `${postedCount ? "; " : ": "}${plural(found.total - postedCount, "is", "are")} not posted yet` : ""}.`;
  if (grouped) {
    // Ranked within each currency: amounts in different currencies are never added together.
    const totals = new Map<string, { name: string; currency: string; count: number; amount: bigint }>();
    for (const receipt of found.items.filter((item) => item.state === "posted")) {
      const key = `${receipt.party_id}@${receipt.currency}`;
      const entry = totals.get(key) ?? { name: customerOf(receipt), currency: receipt.currency, count: 0, amount: 0n };
      entry.count += 1;
      entry.amount += cents(receipt.amount);
      totals.set(key, entry);
    }
    // In the order of the posted totals (by currency code), any other after them.
    const rank = (currency: string) => {
      const index = found.posted.findIndex((entry) => entry.currency === currency);
      return index < 0 ? found.posted.length : index;
    };
    const currencies = [...new Set([...totals.values()].map((entry) => entry.currency))].sort(
      (a, b) => rank(a) - rank(b) || a.localeCompare(b),
    );
    let more = false;
    const sections = currencies.map((currency) => {
      const entries = [...totals.values()].filter((entry) => entry.currency === currency);
      const ranked = entries.sort((a, b) => (b.amount > a.amount ? 1 : b.amount < a.amount ? -1 : 0)).slice(0, 10);
      more ||= entries.length > ranked.length;
      const lines = ranked.map(
        (entry, index) =>
          `${index + 1}. ${entry.name}: ${formatAmount(text100(entry.amount), currency)} (${plural(entry.count, "receipt")})`,
      );
      return `${currencies.length > 1 ? `In ${currency}:\n` : ""}${lines.join("\n")}`;
    });
    const partial =
      found.total > found.items.length ? ` Counted from the latest ${found.items.length.toLocaleString("en-US")}.` : "";
    return said(`${head} By customer, the largest first:\n${sections.join("\n")}${partial}`, { has_more: more });
  }
  const shown = found.items.slice(0, assistantEvidenceLimit);
  return said(`${head} ${found.total > shown.length ? `The latest ${shown.length} are listed.` : "Newest first."}`, {
    evidence: shown.map(evidenceOf),
    has_more: found.total > shown.length,
  });
}
const cents = (amount: string) => {
  const [whole, fraction = ""] = amount.split(".");
  return BigInt(whole || "0") * 100n + BigInt((fraction + "00").slice(0, 2));
};
const text100 = (amount: bigint) => `${amount / 100n}.${(amount % 100n).toString().padStart(2, "0")}`;

async function unapplied(
  subledger: Subledger,
  context: BankingActorContext,
  company: string,
  customer: { id: string; code: string; name: string } | undefined,
) {
  const found = await subledger.assistantCustomerCredits!(
    context,
    company,
    customer?.id ?? null,
    assistantEvidenceLimit,
  );
  const who = customer ? `${customer.name} (${customer.code})` : "customers";
  const verb = customer ? "has" : "have";
  if (!found.total)
    return said(
      `No customer money is waiting to be applied: ${who} ${verb} no open advances or credit notes. Every receipt in Nexora pays its invoices exactly (a receipt can't be saved with an amount left over).`,
    );
  const totals = found.totals.map((entry) => formatAmount(entry.amount, entry.currency)).join(" and ");
  const advances = found.items.filter((item) => item.kind === "advance").length;
  return said(
    `${capital(who)} ${verb} ${plural(found.total, "credit")} not yet applied to an invoice, ${totals} in all${advances ? ` (${plural(advances, "advance")} received before invoicing)` : ""}, the oldest first. They are applied to invoices in Sales › Receipts (an offset).`,
    {
      evidence: found.items.map((item) => ({
        source: item.document_id ? "sales-credit" : "customer",
        record_id: item.document_id ?? item.party_id,
        label: item.document ?? item.code,
        detail: `${item.kind === "advance" ? "Advance" : "Credit note"} · ${customerOf(item)} · ${formatAmount(item.available, item.currency)} available · ${readableDate(item.date)}`,
      })),
      has_more: found.total > found.items.length,
    },
  );
}
