import type { AssistantAnswer, AssistantHelpLink } from "@nexora/contracts";

/**
 * F6: a bare "payment", "receipt", "transfer", "return", "project" or "location" can
 * mean several different records in Nexora. Unless the question (or an earlier one in
 * the conversation) settles which, the assistant asks, offering each meaning as a
 * ready-made question. A meaning the assistant can't read or create from the chat is
 * answered plainly with where to find it, never with a different record.
 *
 * Runs locally, before the grammar and before Gemini; questions with a record code
 * (BP-…, GRN-…) are left alone because the code names the record.
 */

type Mode = "read" | "create";
type Meaning = {
  /** The choice as shown ("Bank payments"). */
  label: string;
  /** The singular noun put in place of the bare word ("bank payment"). */
  noun: string;
  /** Words that name this meaning when they appear with the bare word. */
  decides: RegExp;
  /** Why this can't be done from the chat, per mode; absent when it can. */
  unavailable?: Partial<Record<Mode, string>>;
  links?: AssistantHelpLink[];
  /** Asked about only when the question points at it (not one of the offered choices). */
  hidden?: true;
};
type Family = {
  word: string;
  /** The bare word used as a noun ("payments", "the payment", "a receipt"). */
  bare: RegExp;
  meanings: Meaning[];
};

const determiner =
  "(?:a|an|the|this|that|these|those|my|our|any|all|each|every|last|latest|recent|new|pending|draft|posted|approved|open|unpaid|which|what|how many|total|top|largest|biggest|major|show|list|find|count)";
/** "Payments" anywhere, or "payment" after a determiner, and never part of a compound ("payment terms"). */
function bareNoun(word: string, qualifiers: string, compounds: string) {
  return new RegExp(
    `(?<!\\b(?:${qualifiers})[- ])\\b(?:${word}s|(?<=\\b${determiner} )${word})\\b(?! (?:${compounds})\\b)`,
    "i",
  );
}

const link = (label: string, module_id: string, page_id: string): AssistantHelpLink => ({ label, module_id, page_id });
const notFromChat = (what: string, where: string) =>
  `I can't read ${what} from the chat yet. You can see them in ${where}.`;
const notCreated = (what: string, where: string) =>
  `I can't create ${what} from the chat yet. You can create one in ${where}.`;

const families: Family[] = [
  {
    word: "payment",
    bare: bareNoun(
      "payment",
      "bank|supplier|vendor|purchase|multi-supplier|multi-vendor|multi supplier|multi vendor|salary|payroll|tax|loan|customer|advance|down",
      "terms?|methods?|modes?|details|dates?|status|references?|runs?|instructions?|schedules?|plans?|gateways?",
    ),
    meanings: [
      {
        label: "Bank payments",
        noun: "bank payment",
        decides:
          /\bbank\b|\baccount[- ]?wise\b|\b(?:by|per|each|for each) (?:bank )?accounts?\b|\bnominal\b|\bexpenses?\b|\bcheques?\b|\bby (?:payment )?method\b|\bcash\b/i,
      },
      {
        label: "Supplier payments",
        noun: "supplier payment",
        decides: /\b(?:suppliers?|vendors?|bills?|creditors?|payables?)\b/i,
        // Phase P (P2): created from the chat from approved bills.
        links: [link("Supplier payments", "purchases", "payments")],
      },
      {
        label: "Multi-supplier payments",
        noun: "multi-supplier payment",
        decides: /\bmulti[- ]?(?:supplier|vendor)\b/i,
        // P2: created from the chat from approved bills of two or more suppliers.
        links: [link("Multi-vendor payments", "purchases", "multi-vendor-payments")],
      },
    ],
  },
  {
    word: "receipt",
    bare: bareNoun(
      "receipt",
      "bank|customer|goods|stock|purchase|grn|sales|cash",
      "methods?|modes?|dates?|status|numbers?|references?|vouchers?",
    ),
    meanings: [
      {
        label: "Bank receipts",
        noun: "bank receipt",
        decides:
          /\bbank\b|\baccount[- ]?wise\b|\b(?:by|per|each|for each) (?:bank )?accounts?\b|\bpayers?\b|\bnominal\b/i,
      },
      {
        label: "Customer receipts",
        noun: "customer receipt",
        decides: /\b(?:customers?|clients?|invoices?|settlements?|receivables?|debtors?)\b/i,
        // Phase S (S5): read and recorded from the chat (receipt questions and the customer-receipt action).
        links: [link("Customer receipts", "sales", "receipts")],
      },
      {
        label: "Goods receipts",
        noun: "goods receipt",
        decides: /\b(?:goods|grns?|purchase orders?|pos?|warehouses?|delivered|received goods|suppliers?|vendors?)\b/i,
        // P2: created from the chat from an approved purchase order.
        links: [link("Receive products", "purchases", "goods-receipts")],
      },
    ],
  },
  {
    word: "transfer",
    bare: bareNoun(
      "transfer",
      "bank|stock|inventory|warehouse|asset|employee|staff|budget|inter-account|internal|account",
      "policy|policies|rates?|modes?|fees?|charges?",
    ),
    meanings: [
      {
        label: "Bank transfers",
        noun: "bank transfer",
        decides: /\bbank\b|\b(?:bank |cash )?accounts?\b|\bcash\b/i,
      },
      {
        label: "Stock transfers",
        noun: "stock transfer",
        decides: /\b(?:stock|inventory|warehouses?|items?|products?|goods)\b/i,
        // Phase I (I3): read and made from the chat (the stock-transfer reader and action).
        links: [link("Stock transfers", "inventory", "stock-transfers")],
      },
      {
        label: "Asset transfers",
        noun: "asset transfer",
        decides: /\b(?:assets?|custodians?|fixed assets?)\b/i,
        unavailable: {
          read: notFromChat("asset transfers", "Fixed Assets › Transfer and Assignment"),
          create: notCreated("asset transfers", "Fixed Assets › Transfer and Assignment"),
        },
        links: [link("Asset transfers", "assets", "asset-transfer")],
      },
      {
        label: "Employee transfers",
        noun: "employee transfer",
        decides: /\b(?:employees?|staff|people|hr)\b/i,
        unavailable: {
          read: notFromChat("employee transfers", "HR › Transfers"),
        },
        links: [link("Employee transfers", "hr", "employee-movements")],
      },
    ],
  },
  {
    word: "return",
    bare: bareNoun(
      "return",
      "sales|customer|purchase|supplier|vendor|asset|stock|tax",
      "on|dates?|policy|policies|rates?|reasons?",
    ),
    meanings: [
      {
        label: "Sales returns",
        noun: "sales return",
        decides: /\b(?:sales|customers?|clients?|deliver(?:y|ies)|credit notes?)\b/i,
        unavailable: { create: notCreated("sales returns", "Sales › Delivery, from the delivery they came from") },
        links: [link("Sales returns", "sales", "pick-pack-delivery")],
      },
      {
        label: "Purchase returns",
        noun: "purchase return",
        decides: /\b(?:purchases?|suppliers?|vendors?|bills?|assets?)\b/i,
        unavailable: {
          read: notFromChat("purchase returns", "Purchases › Purchase Returns"),
          create: notCreated("purchase returns", "Purchases › Purchase Returns"),
        },
        links: [link("Purchase returns", "purchases", "purchase-returns")],
      },
    ],
  },
  {
    word: "project",
    bare: bareNoun("project", "reporting|finance|accounting|hr|employee|work|migration", "codes?|managers?"),
    meanings: [
      {
        label: "Reporting projects (Accounting)",
        noun: "reporting project",
        decides:
          /\b(?:report(?:ing|ed)? (?:against|on|by)|reporting|journals?|finance|accounting|dimensions?|budgets?|ledger|nominal|sales|invoices?|payments?|receipts?)\b/i,
      },
      {
        label: "HR projects (employee branches)",
        noun: "HR project",
        decides: /\b(?:employees?|staff|hr|branch(?:es)?|people|headcount)\b/i,
        unavailable: {
          read: `${notFromChat("HR projects", "HR › Organisation & Masters")} You can count or list the employees in one: ask "how many employees are in the <name> branch".`,
        },
        links: [link("HR organisation masters", "hr", "organisation-masters")],
      },
    ],
  },
  {
    word: "location",
    bare: bareNoun(
      "location",
      "reporting|finance|accounting|hr|employee|work|asset|stock|warehouse",
      "codes?|changes?",
    ),
    meanings: [
      {
        label: "Reporting locations (Accounting)",
        noun: "reporting location",
        decides:
          /\b(?:reporting|journals?|finance|accounting|dimensions?|budgets?|ledger|nominal|cit(?:y|ies)|sales|invoices?|payments?|receipts?)\b/i,
      },
      {
        label: "HR work locations",
        noun: "work location",
        decides: /\b(?:employees?|staff|people|headcount|work|remote|hybrid|on-site)\b/i,
        unavailable: { read: notFromChat("HR work locations", "HR › Work Locations") },
        links: [link("Work locations", "hr", "work-locations")],
      },
      {
        // D13: HR calls its divisions Locations (company → Location → Project → department).
        label: "HR locations (divisions)",
        noun: "HR location",
        decides: /\b(?:hr|divisions?)\b/i,
        unavailable: {
          read: `${notFromChat("HR locations", "HR › Organisation & Masters")} You can count the employees in one: ask "how many employees are in the <name> division".`,
        },
        links: [link("HR organisation masters", "hr", "organisation-masters")],
      },
    ],
  },
];

/** A record code names its record, so the question needs no choice ("approve BP-2026-00000012"). */
const recordCode = /\b[a-z]{2,5}[-/]\d/i;
const creating =
  /^(?:(?:please|can you|could you|i want to|i need to|i'd like to|let's|lets) )*(?:create|add|make|set up|register|record|raise|enter|draft|prepare|book|issue|new)\b/i;

/** The question with the bare word replaced by the meaning's noun, keeping its number ("payments" → "bank payments"). */
function rewrite(question: string, family: Family, meaning: Meaning) {
  const at = family.bare.exec(question);
  if (!at) return question;
  const found = at[0];
  const noun = found.toLowerCase().endsWith("s") ? `${meaning.noun}s` : meaning.noun;
  const word = /^[A-Z]/.test(found) ? noun.replace(/^./, (letter) => letter.toUpperCase()) : noun;
  // "a project" → "an HR project".
  const before = question
    .slice(0, at.index)
    .replace(/\b([aA])n? $/, (_, article: string) =>
      /^(?:[aeiou]|HR\b)/i.test(word) ? `${article}n ` : `${article} `,
    );
  return before + word + question.slice(at.index + found.length);
}
/** A label mid-sentence: "Bank payments" → "bank payments", while "HR projects" keeps its capitals. */
const inSentence = (label: string) =>
  label.replace(/ \(.*\)$/, "").replace(/^[A-Z](?=[a-z])/, (letter) => letter.toLowerCase());

const names = (meaning: Meaning) => new RegExp(`\\b${meaning.noun.replace(/[- ]/g, "[- ]?")}s?\\b`, "i");
/** The meaning a question names without the bare word ("customer receipts"), with its family; the longest name wins. */
function qualifiedMeaning(question: string) {
  return families
    .flatMap((family) => family.meanings.map((meaning) => ({ family, meaning })))
    .filter(({ meaning }) => names(meaning).test(question))
    .sort((a, b) => b.meaning.noun.length - a.meaning.noun.length)[0];
}

export type Disambiguation =
  /** The question, with any bare word replaced by the meaning the context decides. */
  | { question: string; answer?: undefined }
  /** A choice to ask, or why the chosen meaning can't be done from the chat. */
  | { answer: AssistantAnswer; question?: undefined };

export function disambiguate(question: string, prior: readonly string[] = []): Disambiguation {
  if (recordCode.test(question)) return { question };
  const mode: Mode = creating.test(question.trim()) ? "create" : "read";
  // Already specific: "customer receipts" is answered plainly when it can't be read here.
  const named = qualifiedMeaning(question);
  if (named?.meaning.unavailable?.[mode] && !named.family.bare.test(question))
    return { answer: help(named.meaning.unavailable[mode]!, named.meaning.links) };
  let text = question;
  for (const family of families) {
    if (!family.bare.test(text)) continue;
    const decided = family.meanings.filter((meaning) => meaning.decides.test(text.replace(family.bare, " ")));
    let meaning = decided.length === 1 ? decided[0] : undefined;
    // An earlier question that named one meaning ("bank payments last month", then "and payments this month?"),
    // or the question just before deciding one by its words ("bank receipts last month", then "and payments?").
    if (!meaning && !decided.length)
      for (const [index, earlier] of [...prior].reverse().entries()) {
        const found = family.meanings
          .filter((candidate) => names(candidate).test(earlier))
          .sort((a, b) => b.noun.length - a.noun.length)[0];
        const byWords = index === 0 ? family.meanings.filter((candidate) => candidate.decides.test(earlier)) : [];
        meaning = found ?? (byWords.length === 1 ? byWords[0] : undefined);
        if (meaning) break;
      }
    if (meaning) {
      if (meaning.unavailable?.[mode]) return { answer: help(meaning.unavailable[mode]!, meaning.links) };
      text = rewrite(text, family, meaning);
      continue;
    }
    const choices = (decided.length ? decided : family.meanings.filter((candidate) => !candidate.hidden)).map(
      (candidate) => ({ label: candidate.label, value: rewrite(text, family, candidate) }),
    );
    const plural = family.bare.exec(text)![0].toLowerCase().endsWith("s");
    return {
      answer: {
        status: "help",
        message: `Which ${plural ? `${family.word}s` : family.word} do you mean? In Nexora "${family.word}" can be ${list(choices.map((choice) => inSentence(choice.label)))}.`,
        links: [],
        choices,
      },
    };
  }
  return { question: text };
}

function list(items: string[]) {
  return items.length < 3 ? items.join(" or ") : `${items.slice(0, -1).join(", ")} or ${items.at(-1)}`;
}

function help(message: string, links: AssistantHelpLink[] = []): AssistantAnswer {
  return { status: "help", message, links };
}
