import {
  assistantUnavailableMessage,
  purchaseQuerySchema,
  subledgerQuerySchema,
  type AssistantAnswer,
  type AssistantEvidence,
} from "@nexora/contracts";
import type { BankingActorContext } from "../banking/source-repository.js";
import type { StatementLine } from "../finance/subledger/assistant-reads.js";
import { readableDate } from "./actions/fields.js";
import { formatAmount, periodWindow } from "./aggregates.js";
import { cents, text100 } from "./customer-questions.js";
import { parsePeriod, periodPhrase } from "./question.js";
import { companyToday, type AssistantSources } from "./records.js";

/**
 * Questions about one supplier's account (assistant plan, Phase P, P5): what the company owes
 * them (balance), how old it is (ageing) and their statement (every bill, advance and payment
 * with the running balance). The supplier is found in Purchases; every figure is Finance's own
 * payables, read with finance.subledger.read as the Payables screens show them. Rule-based:
 * nothing here is sent to Gemini.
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
  /^(?:please |can you |could you )?(?:create|add|make|record|enter|new|edit|change|update|set|deactivate|activate|reactivate|disable|enable|remove|delete|archive|restore|submit|approve|reject|post|cancel|send|email|pay)\b/i;
const supplierCode = /\b(SUP-\d{3,10})\b/i;
const statementWords = /\b(?:statements?|account history|transactions?|movements?|ledger)\b/i;
const ageingWords = /\b(?:ageing|aging|aged|age analysis|how old|days overdue|overdue)\b/i;
const balanceWords =
  /\b(?:balance|outstanding|owe[sd]?|owing|payables?|due to|unpaid|how much (?:do|does|is) we\b.*\bowe)\b/i;
/** "How much do we owe Summit Textiles?", "What do we owe to SUP-116?", "How much is owed to Summit?" */
const oweQuestion =
  /^(?:how much|what) (?:money )?(?:do we|does the company|is|are we) (?:still )?(?:owe|owed|owing)(?: to)? (?:the )?(?:supplier |vendor )?(.+?)(?: (?:as of|for|in|this|last|since|from)\b.*)?$/i;
/** "Supplier Summit Textiles", "vendor Summit Textiles". */
const namedSupplier =
  /\b(?:supplier|vendor) ["“']?([^"“”']+?)["”']?(?=$| (?:for|in|during|this|last|as of|since|from|between)\b|'s\b|,)/i;
/** "… of Summit Textiles", "… with Summit Textiles", "Summit Textiles' statement". */
const afterPreposition = /\b(?:of|for|with|to) (?:the )?["“']?([^"“”']+?)["”']?$/i;
const periodAt = new RegExp(`(?:^|\\s)(${periodPhrase})(?=$|\\s)`, "i");

/** A supplier's risk (P6): normal, on watch or blocked. */
const riskWords =
  /\b(?:risks?|risky|block(?:ed)?|unblock(?:ed)?|on (?:a |the )?watch(?: ?list)?|watch ?list(?:ed)?)\b/i;
/** "Block SUP-001", "put supplier X on watch": a change no screen makes. */
const riskChange =
  /^(?:please |can you |could you )?(?:(?:block|unblock)\b|(?:flag|mark|put|set|change|update|remove|take)\b.*\b(?:block(?:ed)?|unblock(?:ed)?|watch|risk)\b)/i;

type Kind = "statement" | "ageing" | "balance" | "risk";
function kindOf(text: string): Kind | undefined {
  if (/\b(?:customers?|clients?|receivables?|bank|employees?|drivers?|leave)\b/i.test(text)) return undefined;
  if (riskWords.test(text) && (supplierCode.test(text) || /\b(?:suppliers?|vendors?)\b/i.test(text))) {
    if (riskChange.test(text)) return "risk";
    if (!request.test(text) && !/\b(?:supplier|vendor) (?:bills?|payments?|orders?)\b/i.test(text)) return "risk";
  }
  if (request.test(text)) return undefined;
  if (!supplierCode.test(text) && !/\b(?:supplier|vendor)\b/i.test(text) && !oweQuestion.test(text)) return undefined;
  // "Supplier bills", "supplier payments", "list suppliers" are other questions.
  if (
    /\b(?:supplier|vendor) (?:bills?|payments?|invoices?|orders?|quotations?|advances?|risk|profile|details?)\b/i.test(
      text,
    )
  )
    return undefined;
  if (statementWords.test(text)) return "statement";
  if (ageingWords.test(text)) return "ageing";
  if (balanceWords.test(text) || oweQuestion.test(text)) return "balance";
  return undefined;
}

export const isSupplierQuestion = (question: string) => kindOf(normal(question)) !== undefined;

type Supplier = { id: string; code: string; name: string; status?: string; risk_status?: string };

/** The supplier the question names: by code, as "supplier X", or a name that matches exactly one supplier. */
async function namedIn(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  text: string,
): Promise<Supplier | null | undefined> {
  const withoutPeriod = text.replace(periodAt, "").replace(/\s+/g, " ").trim();
  const code = supplierCode.exec(text)?.[1];
  const owed = oweQuestion.exec(withoutPeriod)?.[1];
  const name =
    code ??
    owed ??
    namedSupplier.exec(withoutPeriod)?.[1] ??
    afterPreposition.exec(
      withoutPeriod.replace(/\b(?:statement|balance|ageing|aging|account|payables?|risk status|risk)\b/gi, "").trim(),
    )?.[1];
  const cleaned = name
    ?.replace(/'s$|'$/, "")
    .replace(/^(?:the )?(?:supplier|vendor) /i, "")
    .replace(/ (?:supplier|vendor)$/i, "")
    .replace(/ (?:blocked|on (?:a |the )?watch(?: ?list)?|risky|at risk)$/i, "")
    .trim();
  if (!cleaned || cleaned.length < 2) return undefined;
  const purchases = sources.purchases!;
  const query = (search: string) => purchaseQuerySchema.parse({ company_id: company, search, limit: 5 });
  const exact = await purchases.suppliers(context, query(cleaned), cleaned.toLowerCase());
  if (exact.items.length === 1) return exact.items[0]!;
  // A code names one supplier or none: one that isn't there is said as missing.
  if (code) return exact.items.length ? null : undefined;
  const found = await purchases.suppliers(context, query(cleaned));
  return found.items.length === 1 ? found.items[0]! : found.items.length ? null : undefined;
}

export async function answerSupplierQuestion(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  question: string,
): Promise<AssistantAnswer | undefined> {
  const text = normal(question);
  const kind = kindOf(text);
  if (!kind) return undefined;
  if (kind === "risk") {
    if (!sources.purchases) return unavailable;
    try {
      return await risk(sources, context, company, text);
    } catch (error) {
      if (inaccessible(error)) return unavailable;
      throw error;
    }
  }
  const subledger = sources.subledger;
  if (
    !sources.purchases ||
    !subledger?.workspace ||
    !subledger.assistantSupplierAccount ||
    !subledger.assistantSupplierStatement
  )
    return unavailable;
  try {
    const supplier = await namedIn(sources, context, company, text);
    if (supplier === undefined) {
      // A code that isn't there is said; a phrase that names no supplier is someone else's question.
      const code = supplierCode.exec(text)?.[1];
      return code ? help(`I couldn't find supplier ${code.toUpperCase()}. Check the code and ask again.`) : undefined;
    }
    if (supplier === null)
      return help("Several suppliers match that name. Name the supplier by its code, such as SUP-001.");
    if (!context.actor.permissions.includes("finance.subledger.read"))
      return help(
        `What is owed to a supplier, its ageing and statement are Finance's payables: reading them needs finance.subledger.read, which you don't have in this company. Purchases still shows each bill: ask "how much is left to pay on BILL-001".`,
      );
    const today = await companyToday(sources, context, company);
    if (kind === "statement") return await statement(sources, context, company, supplier, text, today);
    return await balance(sources, context, company, supplier, today, kind === "ageing");
  } catch (error) {
    if (inaccessible(error)) return unavailable;
    throw error;
  }
}

const who = (supplier: Supplier) => `${supplier.name} (${supplier.code})`;
const supplierEvidence = (supplier: Supplier, detail: string): AssistantEvidence => ({
  source: "supplier",
  record_id: supplier.id,
  label: supplier.code,
  detail: `${supplier.name} · ${detail}`.slice(0, 500),
});
const isZero = (amount: string) => /^-?0*(?:\.0*)?$/.test(amount.trim());
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

async function balance(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  supplier: Supplier,
  today: string,
  ageing: boolean,
) {
  const subledger = sources.subledger!;
  const account = await subledger.assistantSupplierAccount!(context, company, supplier.id, today);
  if (!account.parties.length)
    return said(
      `${who(supplier)} has no account in Finance's payables yet: no bill or payment to them has been posted, so nothing is owed in the ledger.`,
      { evidence: [supplierEvidence(supplier, "No payables account")] },
    );
  const workspaces = await Promise.all(
    account.parties.map((party) =>
      subledger.workspace!(
        context,
        subledgerQuerySchema.parse({ company_id: company, as_of: today, party_id: party, side: "payable", limit: 20 }),
      ),
    ),
  );
  const balances = workspaces
    .flatMap((workspace) => workspace.balances)
    .filter((row) => account.parties.includes(row.party_id) && !isZero(row.outstanding));
  if (!balances.length)
    return said(`Nothing is owed to ${who(supplier)} as of ${readableDate(today)}: they have no unpaid bills.`, {
      evidence: [supplierEvidence(supplier, "Nothing owed")],
    });
  const bills = account.items.filter((item) => item.kind === "invoice" && !isZero(item.outstanding));
  const advances = account.items.filter((item) => item.kind !== "invoice" && !isZero(item.outstanding));
  const owed = balances.map((row) => formatAmount(row.outstanding, row.currency)).join(" and ");
  const overdue = bills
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
  const advanceText = advances.length
    ? ` It is net of ${plural(advances.length, "advance or credit", "advances or credits")} not yet applied (${list(advances.map((item) => item.document_code ?? item.code))}).`
    : "";
  const open = `${plural(bills.length, "unpaid bill")}${bills.length && bills.length <= 5 ? ` (${list(bills.map((item) => item.document_code ?? item.code))})` : ""}`;
  const summary = ageing
    ? `Ageing of what is owed to ${who(supplier)} as of ${readableDate(today)}: ${owed} on ${open}: ${ageingText}.${oldestText}${advanceText}`
    : `The company owes ${who(supplier)} ${owed} as of ${readableDate(today)}, on ${open}: ${ageingText}.${oldestText}${advanceText}`;
  return said(summary, { evidence: [supplierEvidence(supplier, `Owed ${owed}`)] });
}

const lineLabel = (line: StatementLine) => {
  if (line.type === "recognition")
    return `${line.item_kind === "credit_note" ? "Credit" : line.item_kind === "advance" ? "Advance" : "Bill"} ${line.document ?? line.operation}`;
  if (line.type === "purchase_payment" || line.type === "settlement")
    return `Payment ${line.document ?? line.operation}`;
  if (line.type === "offset") return `Credit applied ${line.operation}`;
  if (line.type === "reversal") return `Reversal ${line.operation}`;
  if (line.type === "revaluation") return `Revaluation ${line.operation}`;
  return line.document ?? line.operation;
};

/** At most this many lines are written out; the rest are counted. */
const shownLines = 15;

async function statement(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  supplier: Supplier,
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
  const found = await sources.subledger!.assistantSupplierStatement!(
    context,
    company,
    supplier.id,
    window.from,
    window.to,
  );
  const running = new Map<string, bigint>(found.opening.map((row) => [row.currency, cents(row.amount)]));
  const opening = found.opening.length
    ? found.opening.map((row) => formatAmount(row.amount, row.currency)).join(" and ")
    : "nothing";
  const lines = found.lines.map((line) => {
    const balance = (running.get(line.currency) ?? 0n) + cents(line.amount);
    running.set(line.currency, balance);
    const amount = cents(line.amount);
    return `${readableDate(line.date)} · ${lineLabel(line)} · ${amount < 0n ? "−" : "+"}${formatAmount(text100(amount < 0n ? -amount : amount), line.currency)} · owed ${formatAmount(text100(balance), line.currency)}`;
  });
  const closing = [...running].filter(([, amount]) => amount !== 0n);
  const closingText = closing.length
    ? closing.map(([currency, amount]) => formatAmount(text100(amount), currency)).join(" and ")
    : "nothing";
  const label = window.label.replace(/^./, (letter) => letter.toLowerCase());
  if (!found.lines.length)
    return said(
      `Statement of ${who(supplier)}, ${label}: no bills, advances or payments in the period. Owed to them throughout: ${opening}.`,
      { evidence: [supplierEvidence(supplier, `Owed ${closingText}`)] },
    );
  const skipped = lines.length > shownLines ? lines.length - shownLines : 0;
  const body = [
    `Opening balance owed: ${opening}`,
    ...(skipped ? [`… ${plural(skipped, "earlier line")} not shown`] : []),
    ...lines.slice(skipped),
    `Closing balance owed: ${closingText}`,
  ];
  const more =
    found.total > found.lines.length
      ? ` Only the first ${found.lines.length.toLocaleString("en-US")} movements were read: ask for a shorter period.`
      : "";
  return said(
    `Statement of ${who(supplier)}, ${label}: ${plural(found.lines.length, "movement")}.${skipped ? " The latest are listed; ask for a shorter period to see every line." : ""}${more}\n${body.join("\n")}`,
    {
      evidence: [supplierEvidence(supplier, `Owed ${closingText}`)],
      has_more: Boolean(skipped) || found.total > found.lines.length,
    },
  );
}

// ——— Risk (P6) ———

const riskNames: Record<string, string> = { normal: "normal", watch: "on watch", blocked: "blocked" };
const riskMeaning: Record<string, string> = {
  normal: "It can be used on purchase documents.",
  watch: "It can still be used on purchase documents; it is flagged for attention.",
  blocked: "Purchases won't accept it on any document while it is blocked, payments of its bills included.",
};
const capitalFirst = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
/** At most this many suppliers are read for a list by risk (20 pages of 100, in code order). */
const riskPages = 20;

async function risk(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  text: string,
): Promise<AssistantAnswer> {
  if (riskChange.test(text))
    return help(
      `A supplier's risk (normal, on watch or blocked) comes with its record: no Nexora screen changes it, so I can't either. To stop buying from a supplier, ask "deactivate supplier SUP-…".`,
    );
  if (supplierCode.test(text) || namedSupplier.test(text)) {
    const supplier = await namedIn(sources, context, company, text);
    if (supplier === undefined) {
      const code = supplierCode.exec(text)?.[1];
      return help(
        code
          ? `I couldn't find supplier ${code.toUpperCase()}. Check the code and ask again.`
          : "I couldn't find a supplier with that name. Name it by its code, such as SUP-001.",
      );
    }
    if (supplier === null)
      return help("Several suppliers match that name. Name the supplier by its code, such as SUP-001.");
    const level = supplier.risk_status ?? "normal";
    const inactive = supplier.status === "inactive";
    const meaning = inactive
      ? `While it is inactive it can't be used on purchase documents; ask "reactivate supplier ${supplier.code}" to use it again.`
      : (riskMeaning[level] ?? "");
    return said(
      `${who(supplier)} is ${inactive ? "inactive" : "active"} and its risk is ${riskNames[level] ?? level}. ${meaning}`.trim(),
      {
        evidence: [
          supplierEvidence(supplier, `${inactive ? "Inactive" : "Active"} · Risk ${riskNames[level] ?? level}`),
        ],
      },
    );
  }
  // "Blocked suppliers", "suppliers on watch", or both ("blocked or on watch", "risky suppliers").
  const blocked = /\bblock/i.test(text);
  const watched = /\bwatch/i.test(text);
  const wanted: readonly string[] =
    blocked && !watched ? ["blocked"] : watched && !blocked ? ["watch"] : ["blocked", "watch"];
  const found: (Supplier & { status: string; risk_status: string })[] = [];
  let read = 0;
  let complete = false;
  for (let page = 0; page < riskPages; page += 1) {
    const { items } = await sources.purchases!.suppliers(
      context,
      purchaseQuerySchema.parse({ company_id: company, limit: 100 }),
      undefined,
      { offset: page * 100 },
    );
    read += items.length;
    found.push(...items.filter((item) => wanted.includes(item.risk_status)));
    if (items.length < 100) {
      complete = true;
      break;
    }
  }
  const partial = complete ? "" : ` among the first ${read.toLocaleString("en-US")} suppliers`;
  const asked = wanted.length === 1 ? riskNames[wanted[0]!]! : "blocked or on watch";
  if (!found.length)
    return said(`No suppliers are ${asked}${partial}${complete ? `, of ${plural(read, "supplier")}` : ""}.`);
  const shown = 15;
  const lines = wanted
    .map((level) => ({ level, items: found.filter((item) => item.risk_status === level) }))
    .filter((group) => group.items.length)
    .map(
      (group) =>
        `${capitalFirst(riskNames[group.level]!)} (${group.items.length.toLocaleString("en-US")}): ${group.items
          .slice(0, shown)
          .map((item) => `${item.name} (${item.code}${item.status === "inactive" ? ", inactive" : ""})`)
          .join(", ")}${group.items.length > shown ? ` and ${group.items.length - shown} more` : ""}`,
    );
  return said(
    `${plural(found.length, "supplier")} ${found.length === 1 ? "is" : "are"} ${asked}${partial}, of ${plural(read, "supplier")}.\n${lines.join("\n")}`,
    {
      evidence: found
        .slice(0, 20)
        .map((item) => supplierEvidence(item, `Risk ${riskNames[item.risk_status] ?? item.risk_status}`)),
      has_more: found.length > 20 || !complete,
    },
  );
}
