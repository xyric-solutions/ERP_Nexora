import { assistantUnavailableMessage, type AssistantAnswer, type AssistantEvidence } from "@nexora/contracts";
import type { BankingActorContext } from "../banking/source-repository.js";
import type { SubledgerOperationSummary } from "../finance/subledger/assistant-reads.js";
import { money, readableDate } from "./actions/fields.js";
import { operationSummary } from "./actions/subledger-operations.js";
import { companyToday, type AssistantSources } from "./records.js";

/**
 * Company-wide receivables and payables, and Finance's own operations on them (assistant plan,
 * Phase A, A5): how much customers owe the company and the company owes suppliers, by age and
 * currency, as Finance's ageing shows it; one offset, FX revaluation or reversal by its code; and
 * those operations listed by kind and state. Read with finance.subledger.read; nothing here is
 * sent to Gemini.
 */

const unavailable: AssistantAnswer = { status: "unavailable", message: assistantUnavailableMessage };
const help = (message: string): AssistantAnswer => ({ status: "help", message, links: [] });
const inaccessible = (error: unknown) =>
  Boolean(error && typeof error === "object" && "status" in error && [401, 403, 404].includes(Number(error.status)));
const normal = (question: string) =>
  question
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[.!?]+$/, "");
const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
const list = (names: readonly string[]) =>
  names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

// ——— Questions ———

type Side = "receivable" | "payable";
const receivableWords = String.raw`(?:accounts? receivables?|receivables?|ar|debtors?|customer balances?|trade receivables?)`;
const payableWords = String.raw`(?:accounts? payables?|payables?|ap|creditors?|supplier balances?|trade payables?)`;
const ageingWord = String.raw`(?:ageing|aging|age analysis|aged analysis)`;
const show = String.raw`^(?:(?:please )?(?:show|give|get|list|tell)(?: me| us)? |what(?:'s| is| are) |how (?:is|are) )?(?:the |our |my |company |total |overall |all )*`;
/** "Receivables ageing", "AP ageing summary", "aged payables", "ageing of receivables". */
const ageingQuestion = new RegExp(
  String.raw`${show}(?:(${receivableWords}|${payableWords}|customer|supplier|vendor) ${ageingWord}|aged (${receivableWords}|${payableWords})|${ageingWord} (?:of|for) (?:the |our |all )*(${receivableWords}|${payableWords}))(?: (?:summary|report|analysis|totals?|by currency|by (?:customer|client|supplier|vendor)))?(?: (?:as of|on|today|now).*)?$`,
  "i",
);
/** "Total receivables", "how much do customers owe us", "how much do we owe suppliers in total". */
const totalQuestion = new RegExp(
  String.raw`${show}(?:total (${receivableWords}|${payableWords})|(${receivableWords}|${payableWords}) (?:in total|total|balance|outstanding)|how much (?:money )?(?:do|does) (?:all |our |the )*(customers|clients) (?:still )?owe(?: us| the company)?(?: in total| altogether| overall)?|how much (?:money )?(?:do|does) (?:we|the company) (?:still )?owe (?:all |our |the )*(suppliers|vendors)(?: in total| altogether| overall)?)(?: (?:as of|today|now).*)?$`,
  "i",
);
/** "Unrealized FX gain on receivables", "unrealised exchange loss on payables", "FX exposure of receivables". */
const fxQuestion = new RegExp(
  String.raw`${show}(?:unreali[sz]ed (?:fx |foreign exchange |exchange |currency )?(?:gains? (?:and|or|\/) loss(?:es)?|gains?|loss(?:es)?|gain\/loss|differences?)|(?:fx|foreign exchange|currency) (?:exposure|risk|revaluation gains?(?: (?:and|or|\/) loss(?:es)?)?))(?: (?:on|for|in|of) (?:the |our |open |foreign(?: currency)? )*(${receivableWords}|${payableWords}|customers|suppliers|vendors))$`,
  "i",
);
const sideOf = (word: string): Side =>
  /^(?:ap\b|accounts? payable|payable|creditor|supplier|vendor|trade payable)/i.test(word) ? "payable" : "receivable";

/** "Show OFF-060", "what is FXR-001", "status of REV-002". */
const operationCode =
  /^(?:(?:show|open|view|find|get)(?: me)? |details (?:of|for) |status of |what(?:'s| is) (?:the status of )?|where is )?(?:the )?(?:offset |fx revaluation |revaluation |reversal |operation )?((?:off|fxr|rev)-\d{3,})(?: details| status)?$/i;
/** "List offsets", "draft offsets", "reversals waiting for approval", "receivable revaluations". */
const operationList = new RegExp(
  String.raw`^(?:(?:show|list|get|find)(?: me)? (?:all |the |our |my )*|(?:which|what) )?(?:(draft|pending|submitted|approved|posted|rejected) )?(customer offsets?|offsets?|set-?offs?|(?:receivables?|payables?|ar|ap|subledger|customer|supplier) (?:fx )?revaluations?|fx revaluations? of (?:receivables|payables)|subledger reversals?|reversals? of (?:offsets|receipts|revaluations)|(?:subledger|finance|receivables?|payables?) operations?)(?: (?:that are |which are |are )?(draft|pending|submitted|approved|posted|rejected|waiting for approval|pending approval|to approve|not posted))?$`,
  "i",
);

type Kind =
  | { kind: "ageing"; side: Side }
  | { kind: "total"; side: Side }
  | { kind: "fx"; side: Side }
  | { kind: "operation"; code: string }
  | { kind: "list"; types: string[]; states: string[]; noun: string };
function kindOf(question: string): Kind | undefined {
  // Phase MD: "customer payments outstanding" (the Reports page's name) is what customers still owe.
  const text = question.replace(
    /^((?:show |list |what are )?(?:the |all )?)(?:(?:customer|client) payments (?:outstanding|still due)|outstanding (?:customer|client) payments)$/i,
    "$1receivables outstanding",
  );
  const ageing = ageingQuestion.exec(text);
  if (ageing) return { kind: "ageing", side: sideOf(ageing[1] ?? ageing[2] ?? ageing[3] ?? "") };
  const total = totalQuestion.exec(text);
  if (total) return { kind: "total", side: sideOf(total[1] ?? total[2] ?? (total[3] ? "receivable" : "payable")) };
  const fx = fxQuestion.exec(text);
  if (fx) return { kind: "fx", side: sideOf(fx[1]!) };
  const code = operationCode.exec(text);
  if (code) return { kind: "operation", code: code[1]!.toUpperCase() };
  const listed = operationList.exec(text);
  if (listed) {
    const [, before, what, after] = listed;
    const noun = what!.toLowerCase();
    const types = /offset|set-?off/.test(noun)
      ? ["offset"]
      : /revaluation/.test(noun)
        ? ["revaluation"]
        : /reversal/.test(noun)
          ? ["reversal"]
          : ["offset", "revaluation", "reversal"];
    const word = (before ?? after ?? "").toLowerCase();
    const states =
      word === "draft"
        ? ["draft"]
        : /pending|submitted|waiting|approve$/.test(word)
          ? ["submitted"]
          : word === "approved"
            ? ["approved"]
            : word === "posted"
              ? ["posted"]
              : word === "rejected"
                ? ["rejected"]
                : word === "not posted"
                  ? ["draft", "submitted", "approved", "rejected"]
                  : [];
    const named =
      types.length > 1
        ? "offsets, FX revaluations and reversals"
        : { offset: "offsets", revaluation: "FX revaluations", reversal: "reversals" }[types[0]!]!;
    return { kind: "list", types, states, noun: named };
  }
  return undefined;
}

export const isOperationQuestion = (question: string) => kindOf(normal(question)) !== undefined;

export async function answerOperationQuestion(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  question: string,
): Promise<AssistantAnswer | undefined> {
  const asked = kindOf(normal(question));
  if (!asked) return undefined;
  const subledger = sources.subledger;
  if (!context.actor.permissions.includes("finance.subledger.read"))
    return help(
      "Receivables, payables and Finance's operations on them are read with finance.subledger.read, which you don't have in this company.",
    );
  try {
    if (asked.kind === "ageing" || asked.kind === "total") {
      if (!subledger?.ageingTotals) return unavailable;
      return await ageing(
        subledger.ageingTotals.bind(subledger),
        context,
        company,
        asked.side,
        await companyToday(sources, context, company),
        asked.kind === "ageing",
      );
    }
    if (!subledger?.assistantOperations) return unavailable;
    if (asked.kind === "fx")
      return await fxAnswer(
        subledger.assistantOperations.bind(subledger),
        subledger.ageingTotals?.bind(subledger),
        context,
        company,
        asked.side,
        await companyToday(sources, context, company),
      );
    const found = await subledger.assistantOperations(context, company, {
      ...(asked.kind === "operation" ? { identifier: asked.code } : { types: asked.types, states: asked.states }),
      limit: asked.kind === "operation" ? 2 : 10,
    });
    if (asked.kind === "operation") {
      const operation = found.items.length === 1 ? found.items[0]! : undefined;
      return operation
        ? one(operation)
        : help(
            `I couldn't find a Finance operation ${asked.code}. Check the code and ask again; ask "list offsets" to find one.`,
          );
    }
    const which = asked.states.length ? `${stateWords(asked.states)} ` : "";
    if (!found.total)
      return {
        status: "answered",
        summary: `There are no ${which}${asked.noun} in this company yet.`,
        evidence: [],
        has_more: false,
      };
    return {
      status: "answered",
      summary: `${plural(found.total, `${which}${asked.noun.replace(/s(?=,| and|$)/g, "")}`, `${which}${asked.noun}`)}, the newest first.`,
      evidence: found.items.map(evidenceOf),
      has_more: found.total > found.items.length,
    };
  } catch (error) {
    if (inaccessible(error)) return unavailable;
    throw error;
  }
}

const stateNames: Record<string, string> = {
  draft: "draft",
  submitted: "waiting for approval",
  approved: "approved, not posted",
  rejected: "rejected",
  posted: "posted",
};
const stateWords = (states: readonly string[]) =>
  states.length === 1 ? (states[0] === "submitted" ? "pending" : states[0]!) : "unposted";
const typeNames: Record<string, string> = {
  offset: "Offset",
  revaluation: "FX revaluation",
  reversal: "Reversal",
  settlement: "Customer receipt",
  purchase_payment: "Supplier payment",
  recognition: "Invoice or credit",
};
const partyOf = (operation: SubledgerOperationSummary) =>
  operation.party_name ? `${operation.party_name}${operation.party_code ? ` (${operation.party_code})` : ""}` : "";
function evidenceOf(operation: SubledgerOperationSummary): AssistantEvidence {
  return {
    source: "subledger-operation",
    record_id: operation.id,
    label: operation.code,
    detail: [
      typeNames[operation.type] ?? operation.type,
      stateNames[operation.state] ?? operation.state,
      operationSummary(operation),
      partyOf(operation),
      readableDate(operation.date),
    ]
      .filter(Boolean)
      .join(" · ")
      .slice(0, 500),
  };
}

function one(operation: SubledgerOperationSummary): AssistantAnswer {
  const party = partyOf(operation);
  const parts = [
    `${operation.code} is ${/^[aeiou]/i.test(typeNames[operation.type] ?? "") ? "an" : "a"} ${(typeNames[operation.type] ?? operation.type).replace(/^(?!FX)\w/, (c) => c.toLowerCase())} dated ${readableDate(operation.date)}: ${operationSummary(operation)}${party ? ` for ${party}` : ""}.`,
    `It is ${stateNames[operation.state] ?? operation.state}; made by ${operation.maker_name}${operation.approver_name ? `, approved by ${operation.approver_name}` : ""}.`,
  ];
  if (operation.reversal_code)
    parts.push(
      operation.reversal_state === "posted"
        ? `It was reversed by ${operation.reversal_code}.`
        : `${operation.reversal_code} reverses it and is ${stateNames[operation.reversal_state ?? ""] ?? operation.reversal_state}.`,
    );
  if (operation.reason) parts.push(`Reason: ${operation.reason}.`.replace(/\.\.$/, "."));
  return { status: "answered", summary: parts.join(" "), evidence: [evidenceOf(operation)], has_more: false };
}

type AgeingTotals = NonNullable<NonNullable<AssistantSources["subledger"]>["ageingTotals"]>;
const isZero = (amount: string) => /^-?0*(?:\.0*)?$/.test(amount.trim());
const positive = (amount: string) => amount.replace(/^-/, "");
async function ageing(
  totals: AgeingTotals,
  context: BankingActorContext,
  company: string,
  side: Side,
  today: string,
  byAge: boolean,
): Promise<AssistantAnswer> {
  const result = await totals(context, company, side, today);
  const rows = result.currencies.filter((row) => !isZero(row.outstanding));
  const who = side === "receivable" ? "Customers owe the company" : "The company owes suppliers";
  const name = side === "receivable" ? "receivables" : "payables";
  if (!rows.length)
    return {
      status: "answered",
      summary: `There are no open ${name} as of ${readableDate(today)}.`,
      evidence: [],
      has_more: false,
    };
  const amounts = rows.map(
    (row) =>
      `${row.currency} ${money(positive(row.outstanding))} on ${plural(row.items, "open item")}${row.currency !== result.baseCurrency ? ` (carried at ${result.baseCurrency} ${money(positive(row.carrying))})` : ""}`,
  );
  const overdue = rows
    .filter((row) => !isZero(row.days_over_90))
    .map((row) => `${row.currency} ${money(positive(row.days_over_90))}`);
  const summary = [
    `${who} ${list(amounts)} as of ${readableDate(today)}.`,
    overdue.length ? `More than 90 days overdue: ${list(overdue)}.` : "Nothing is more than 90 days overdue.",
    side === "receivable"
      ? 'For one customer, ask "ageing of customer CUS-001".'
      : 'For one supplier, ask "ageing of supplier SUP-001".',
  ].join(" ");
  const buckets: [string, keyof (typeof rows)[number]][] = [
    ["Not yet due", "current"],
    ["1–30 days overdue", "days_1_30"],
    ["31–60 days overdue", "days_31_60"],
    ["61–90 days overdue", "days_61_90"],
    ["Over 90 days overdue", "days_over_90"],
  ];
  const shown = rows.slice(0, 5);
  return {
    status: "answered",
    summary,
    ...(byAge
      ? {
          table: {
            caption: `${side === "receivable" ? "Receivables" : "Payables"} ageing as of ${readableDate(today)}`,
            columns: ["Age", ...shown.map((row) => row.currency)],
            rows: buckets.map(([label, key]) => [label, ...shown.map((row) => money(positive(String(row[key]))))]),
            total: ["Total", ...shown.map((row) => money(positive(row.outstanding)))],
          },
        }
      : {}),
    evidence: [],
    has_more: false,
  };
}

type Operations = NonNullable<NonNullable<AssistantSources["subledger"]>["assistantOperations"]>;
/**
 * Unrealized FX on receivables or payables: what Finance's posted FX revaluations recorded, and the
 * open foreign-currency balances still carried at their booked rates (nothing is estimated here).
 */
async function fxAnswer(
  operations: Operations,
  totals: AgeingTotals | undefined,
  context: BankingActorContext,
  company: string,
  side: Side,
  today: string,
): Promise<AssistantAnswer> {
  const name = side === "receivable" ? "receivables" : "payables";
  const posted = await operations(context, company, { types: ["revaluation"], states: ["posted"], limit: 50 });
  const revaluations = posted.items.filter((operation) => operation.side === side);
  const shown = revaluations.slice(0, 5);
  const recorded = shown.length
    ? `Posted FX revaluations of ${name}, the newest first: ${list(
        shown.map((operation) => {
          const gain = operation.unrealized_gain ?? "0";
          const base = operation.base_currency ?? "";
          return `${operation.code} on ${readableDate(operation.date)} (${operation.currency ?? ""}): ${gain.startsWith("-") ? "loss" : "gain"} of ${base} ${money(positive(gain))}`;
        }),
      )}.`
    : `No FX revaluation of ${name} has been posted, so Finance has recorded no unrealized gain or loss on them.`;
  const ageing = totals ? await totals(context, company, side, today) : undefined;
  const foreign = (ageing?.currencies ?? []).filter(
    (row) => row.currency !== ageing?.baseCurrency && !isZero(row.outstanding),
  );
  const open = foreign.length
    ? `Open foreign-currency ${name}: ${list(
        foreign.map(
          (row) =>
            `${row.currency} ${money(positive(row.outstanding))} carried at ${ageing!.baseCurrency} ${money(positive(row.carrying))}`,
        ),
      )}. To revalue them, ask "revalue ${foreign[0]!.currency} ${name}".`
    : ageing
      ? `There are no open foreign-currency ${name} as of ${readableDate(today)}.`
      : "";
  return {
    status: "answered",
    summary: [recorded, open].filter(Boolean).join(" "),
    evidence: shown.map(evidenceOf),
    has_more: revaluations.length > shown.length,
  };
}
