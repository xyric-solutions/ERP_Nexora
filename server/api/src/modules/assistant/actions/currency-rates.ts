import { randomUUID } from "node:crypto";
import {
  changeCompanyCurrencyRateStatusRequestSchema,
  changeCompanyCurrencyStatusRequestSchema,
  companyCurrencyDirectoryQuerySchema,
  companyCurrencyRateDirectoryQuerySchema,
  correctCompanyCurrencyRateRequestSchema,
  createCompanyCurrencyRateRequestSchema,
  type CompanyCurrency,
  type CompanyCurrencyRate,
} from "@nexora/contracts";
import { z } from "zod";
import {
  choiceField,
  companyToday,
  dateField,
  parseDate,
  readableDate,
  textField,
  valueOf,
  type ActionContext,
  type ActionDefinition,
  type ActionField,
  type ActionTarget,
  type ReadBack,
} from "./fields.js";

/**
 * Exchange rates and company currencies from the chat (assistant plan, Phase A, A4). A rate is how
 * many units of the company's base currency one unit of another currency is worth from a date; it
 * is active as soon as it is added (no approval step). A wrong rate is corrected: Finance keeps the
 * old one as superseded and puts the corrected one in its place, same date. Removing a rate or a
 * currency inactivates it; the base currency can't be inactivated, and Finance refuses a currency
 * that active rates or bank accounts still use.
 */

const currencies = (action: ActionContext) => action.sources.currencies!;
const lead = String.raw`^(?:please |can you |could you |i want to |i need to |i'd like to |let'?s )?`;

/** "285.500000" → "285.50", "285.123400" → "285.1234" (at least two decimals, as the rate answers show it). */
export const rateText = (rate: string) => {
  const [whole = "0", fraction = ""] = rate.split(".");
  const trimmed = fraction.replace(/0+$/, "");
  return `${Number(whole).toLocaleString("en-US")}.${trimmed.padEnd(2, "0")}`;
};
/** The same rate whatever its trailing zeros ("285.5" and "285.500000"). */
const sameRate = (rate: string) => {
  const [whole = "0", fraction = ""] = rate.split(".");
  const trimmed = fraction.replace(/0+$/, "");
  return trimmed ? `${Number(whole)}.${trimmed}` : String(Number(whole));
};

async function companyCurrencies(action: ActionContext): Promise<CompanyCurrency[]> {
  return (
    await currencies(action).listCompanyCurrencies(
      action.context,
      companyCurrencyDirectoryQuerySchema.parse({ company_id: action.company, limit: 100 }),
    )
  ).items;
}
const baseOf = async (action: ActionContext) =>
  (await companyCurrencies(action)).find((currency) => currency.is_base)?.currency_code ?? "the base currency";

const rateSchema = createCompanyCurrencyRateRequestSchema.shape.rate;
const rateField = (prompt: string): ActionField => ({
  key: "rate",
  label: "Rate",
  prompt,
  required: true,
  input: "amount",
  async parse(text) {
    const value = text
      .trim()
      .replace(/^(?:[a-z]{3}\s*)?/i, "")
      .replace(/(?<=\d),(?=\d{3}\b)/g, "");
    return rateSchema.safeParse(value).success
      ? { value, display: rateText(value) }
      : { error: "Enter a rate above zero, such as 280.50 (how much of the base currency one unit buys)." };
  },
});
const reasonSchema = z.string().trim().min(3).max(500);
const reasonField = (prompt: string) =>
  textField("reason", "Reason", prompt, reasonSchema, {
    required: true,
    hint: "Give a reason of 3 to 500 characters.",
  });

// ——— rates ———

async function rateReadBack(action: ActionContext, id: string): Promise<ReadBack | undefined> {
  const base = await baseOf(action);
  for (const currency of (await companyCurrencies(action)).filter((entry) => !entry.is_base)) {
    const rate = (
      await currencies(action).listCompanyCurrencyRates(
        action.context,
        companyCurrencyRateDirectoryQuerySchema.parse({
          company_id: action.company,
          source_currency: currency.currency_code,
          limit: 100,
        }),
      )
    ).items.find((item) => item.id === id);
    if (!rate) continue;
    return {
      name: `from ${readableDate(rate.effective_date)}${rate.status === "active" ? "" : ` (${rate.status})`}`,
      evidence: {
        source: "exchange-rate",
        record_id: rate.id,
        label: `1 ${rate.source_currency} = ${rateText(rate.rate)} ${base}`,
        detail: `Effective ${readableDate(rate.effective_date)} · ${rate.status === "active" ? "Active" : rate.status === "inactive" ? "Inactive" : "Superseded"}`,
      },
      facts: {
        state: rate.status,
        rate: sameRate(rate.rate),
        currency: rate.source_currency,
        effective_date: rate.effective_date,
      },
      ...(rate.status === "active" ? { note: "Documents and revaluations dated from then on use it." } : {}),
    };
  }
  return undefined;
}

const foreignCurrencyField: ActionField = {
  sends: "source_currency",
  ...choiceField("currency", "Currency", "Which currency is the rate for?", async (action) =>
    (await companyCurrencies(action))
      .filter((currency) => !currency.is_base && currency.status === "active")
      .map((currency) => ({
        label: `${currency.currency_code} · ${currency.currency_name}`,
        value: currency.currency_code,
      })),
  ),
};

const rateCreate: ActionDefinition = {
  id: "currency-rate.create",
  mode: "create",
  record: "currency-rate",
  noun: "exchange rate",
  label: "New exchange rate",
  permissions: ["finance.company_currency_rate.read", "finance.company_currency_rate.manage"],
  available: (sources) => Boolean(sources.currencies),
  async prepare(action) {
    const list = await companyCurrencies(action);
    if (!list.some((currency) => !currency.is_base && currency.status === "active"))
      return {
        status: "help",
        message: `The company uses only its base currency${list[0] ? `, ${list.find((c) => c.is_base)?.currency_code ?? list[0].currency_code}` : ""}: add another currency in Finance › Currencies first, then its rates.`,
        links: [],
      };
    return undefined;
  },
  fields: [
    foreignCurrencyField,
    rateField("How many units of the company's base currency is one unit worth (for example 280.50)?"),
    dateField("effective_date", "Effective from", "From what date does it apply?"),
  ],
  form: { schema: createCompanyCurrencyRateRequestSchema, set: { company_id: "The company in use." } },
  notice:
    "There is no approval step: the rate is active as soon as it is saved, for documents dated on or after its date. A wrong rate can be corrected later.",
  async execute(action, values, key) {
    const saved = await currencies(action).createCompanyCurrencyRate(
      action.context,
      createCompanyCurrencyRateRequestSchema.parse({
        company_id: action.company,
        source_currency: valueOf(values, "currency"),
        rate: valueOf(values, "rate"),
        effective_date: valueOf(values, "effective_date"),
      }),
      key,
      randomUUID(),
    );
    return { id: saved.id };
  },
  readBack: rateReadBack,
  expect: (values) => ({
    state: "active",
    rate: sameRate(valueOf(values, "rate") ?? "0"),
    currency: valueOf(values, "currency") ?? "",
    effective_date: valueOf(values, "effective_date") ?? "",
  }),
};

/**
 * The rate named "USD" (its latest active rate), "USD 1 Nov 2026" (that day's), or, to activate one,
 * the latest inactive rate. Found among that currency's rates.
 */
async function findRate(action: ActionContext, identifier: string, wanted: "active" | "inactive") {
  const match = /^([a-z]{3})(?:\s+(.+))?$/i.exec(identifier.trim());
  if (!match) return undefined;
  const code = match[1]!.toUpperCase();
  const day = match[2] ? parseDate(match[2], await companyToday(action)) : undefined;
  if (match[2] && !day) return undefined;
  const rates = (
    await currencies(action).listCompanyCurrencyRates(
      action.context,
      companyCurrencyRateDirectoryQuerySchema.parse({
        company_id: action.company,
        source_currency: code,
        ...(day ? { effective_on_or_before: day } : {}),
        limit: 100,
      }),
    )
  ).items
    .filter((rate) => (!day || rate.effective_date === day) && rate.status !== "superseded")
    .sort((a, b) => b.effective_date.localeCompare(a.effective_date));
  return rates.find((rate) => rate.status === wanted) ?? rates[0];
}

async function rateTarget(action: ActionContext, rate: CompanyCurrencyRate): Promise<ActionTarget> {
  const base = await baseOf(action);
  return {
    id: rate.id,
    code: `${rate.source_currency} rate of ${readableDate(rate.effective_date)}`,
    name: "",
    version: rate.version,
    state: rate.status,
    record: rate,
    values: {},
    facts: [
      { field: "Rate", value: `1 ${rate.source_currency} = ${rateText(rate.rate)} ${base}` },
      { field: "Effective from", value: readableDate(rate.effective_date) },
      { field: "Status", value: rate.status === "active" ? "Active" : "Inactive" },
    ],
  };
}

const missingRate = (identifier: string) =>
  `I couldn't find a rate for "${identifier.trim()}". Name the currency and, for an older rate, its date (for example "USD 1 Nov 2026"); ask "USD rate history" to see them.`;

function rateStep(id: "correct" | "activate" | "deactivate"): ActionDefinition {
  const activate = id === "activate";
  const correct = id === "correct";
  return {
    id: `currency-rate.${id}`,
    mode: "step",
    record: "currency-rate",
    noun: "exchange rate",
    label: correct ? "Correct the rate" : activate ? "Activate" : "Deactivate",
    done: correct ? "Corrected" : activate ? "Activated" : "Deactivated",
    verbs: correct
      ? ["correct", "fix", "change", "update", "amend"]
      : activate
        ? ["activate", "reactivate", "enable"]
        : ["deactivate", "inactivate", "remove", "delete", "disable"],
    from: activate ? ["inactive"] : ["active"],
    example: "USD",
    permissions: ["finance.company_currency_rate.read", "finance.company_currency_rate.manage"],
    fields: correct
      ? [rateField("What is the correct rate (base currency for one unit)?"), reasonField("Why is it being corrected?")]
      : [reasonField(activate ? "Why is it being activated again?" : "Why is it being deactivated?")],
    fresh: true,
    offer: () => false,
    notice: correct
      ? "Finance keeps the old rate as superseded and puts the corrected one in its place from the same date. Documents already posted keep the rate they used."
      : activate
        ? "Once active it applies again from its date."
        : "Deactivating keeps the rate in the history but documents stop using it; an earlier active rate applies instead.",
    available: (sources) => Boolean(sources.currencies),
    load: async (action, identifier) => {
      const rate = await findRate(action, identifier, activate ? "inactive" : "active");
      return rate && rateTarget(action, rate);
    },
    missing: missingRate,
    unnamed: (verb) => `Which currency's rate should I ${verb}? For example "${verb} the USD rate".`,
    problem(values, target) {
      const rate = target?.record as CompanyCurrencyRate | undefined;
      return correct && rate && sameRate(valueOf(values, "rate") ?? "") === sameRate(rate.rate)
        ? `That is the rate already: 1 ${rate.source_currency} = ${rateText(rate.rate)}.`
        : undefined;
    },
    async execute(action, values, key, target) {
      const saved = correct
        ? await currencies(action).correctCompanyCurrencyRate(
            action.context,
            target!.id,
            correctCompanyCurrencyRateRequestSchema.parse({
              expected_version: target!.version,
              rate: valueOf(values, "rate"),
              reason: valueOf(values, "reason"),
            }),
            key,
            randomUUID(),
          )
        : await currencies(action).changeCompanyCurrencyRateStatus(
            action.context,
            target!.id,
            changeCompanyCurrencyRateStatusRequestSchema.parse({
              expected_version: target!.version,
              status: activate ? "active" : "inactive",
              reason: valueOf(values, "reason"),
            }),
            key,
            randomUUID(),
          );
      return { id: saved.id };
    },
    readBack: rateReadBack,
    expect: (values) =>
      correct
        ? { state: "active", rate: sameRate(valueOf(values, "rate") ?? "0") }
        : { state: activate ? "active" : "inactive" },
  };
}

// ——— currencies ———

async function findCurrency(action: ActionContext, identifier: string) {
  const code = identifier.trim().toUpperCase();
  return (await companyCurrencies(action)).find((currency) => currency.currency_code === code);
}

async function currencyReadBack(action: ActionContext, id: string): Promise<ReadBack | undefined> {
  const currency = (await companyCurrencies(action)).find((entry) => entry.id === id || entry.currency_code === id);
  if (!currency) return undefined;
  return {
    name: `(${currency.status})`,
    evidence: {
      source: "exchange-rate",
      record_id: currency.id,
      label: `${currency.currency_code} · ${currency.currency_name}`,
      detail: `${currency.status === "active" ? "Active" : "Inactive"}${currency.is_base ? " · base currency" : ""}${currency.latest_rate ? ` · latest rate ${rateText(currency.latest_rate)}` : ""}`,
    },
    facts: { state: currency.status },
  };
}

function currencyStep(id: "activate" | "deactivate"): ActionDefinition {
  const activate = id === "activate";
  return {
    id: `company-currency.${id}`,
    mode: "step",
    record: "company-currency",
    noun: "currency",
    label: activate ? "Activate" : "Deactivate",
    done: activate ? "Activated" : "Deactivated",
    verbs: activate
      ? ["activate", "reactivate", "enable"]
      : ["deactivate", "inactivate", "remove", "delete", "disable"],
    from: activate ? ["inactive"] : ["active"],
    example: "USD",
    permissions: ["finance.company_currency_rate.read", "finance.company_currency.manage"],
    fields: [reasonField(activate ? "Why is it being activated again?" : "Why is it being deactivated?")],
    fresh: true,
    offer: () => false,
    notice: activate
      ? "Once active, bank accounts, documents and rates can use it again."
      : "Deactivating keeps the currency and its history, but nothing new can use it. Finance refuses while active rates or bank accounts still use it.",
    available: (sources) => Boolean(sources.currencies),
    load: async (action, identifier) => {
      const currency = await findCurrency(action, identifier);
      return (
        currency && {
          id: currency.id,
          code: currency.currency_code,
          name: currency.currency_name,
          version: currency.version,
          state: currency.status,
          record: currency,
          values: {},
          facts: [
            { field: "Currency", value: `${currency.currency_code} · ${currency.currency_name}` },
            ...(currency.latest_rate
              ? [
                  {
                    field: "Latest rate",
                    value: `${rateText(currency.latest_rate)} from ${readableDate(currency.latest_rate_effective_date!)}`,
                  },
                ]
              : []),
            { field: "Status", value: currency.status === "active" ? "Active" : "Inactive" },
          ],
        }
      );
    },
    async ready(_action, target) {
      const currency = target.record as CompanyCurrency;
      return currency.is_base
        ? `${currency.currency_code} is the company's base currency: Finance keeps it active, because every amount is converted into it.`
        : undefined;
    },
    missing: (identifier) =>
      `${identifier.trim().toUpperCase()} isn't one of this company's currencies. Ask "which currencies does the company use" to see them.`,
    async execute(action, values, key, target) {
      const currency = target!.record as CompanyCurrency;
      await currencies(action).changeCompanyCurrencyStatus(
        action.context,
        action.company,
        currency.currency_code,
        changeCompanyCurrencyStatusRequestSchema.parse({
          expected_version: target!.version,
          status: activate ? "active" : "inactive",
          reason: valueOf(values, "reason"),
        }),
        key,
        randomUUID(),
      );
      return { id: currency.id };
    },
    readBack: currencyReadBack,
    expect: () => ({ state: activate ? "active" : "inactive" }),
  };
}

export const currencyRateActions: readonly ActionDefinition[] = [
  rateCreate,
  rateStep("correct"),
  rateStep("activate"),
  rateStep("deactivate"),
  currencyStep("activate"),
  currencyStep("deactivate"),
];
const byId = (id: string) => currencyRateActions.find((definition) => definition.id === id)!;

// ——— what people ask for ———

const code = String.raw`([a-z]{3})`;
const rateWords = String.raw`(?:exchange |fx |currency |conversion )?rate`;
const because = String.raw`(?:[,.]? (?:because|as|reason:?|since) (.+?))?`;
const dated = String.raw`(?: (?:of|on|for|dated|from|effective(?: from)?) (.+?))?`;
/** Not a currency: words that could sit where the code is ("the new rate", "tax rate"). */
const notCurrency = /^(?:the|new|tax|this|that|its|one|any)$/i;

const addRate = new RegExp(
  String.raw`${lead}(?:add|enter|record|set|save|create|put in) (?:a |an |the |today'?s |new |)*(?:${code} ${rateWords}|${rateWords} (?:for|of) ${code})(?:,? (?:of|at|as|=|to|is|:) ?([\d,]+(?:\.\d+)?))?(?:,? (?:from|on|for|effective(?: from)?|dated|as of|with effect from) (.+?))?[.!?]?$`,
  "i",
);
const correctRate = new RegExp(
  String.raw`${lead}(?:correct|fix|change|update|amend) (?:the )?${code} ${rateWords}${dated}(?: to ([\d,]+(?:\.\d+)?))?${because}[.!?]?$`,
  "i",
);
const rateStatus = new RegExp(
  String.raw`${lead}(activate|reactivate|re-activate|enable|deactivate|inactivate|disable|remove|delete) (?:the )?${code} ${rateWords}${dated}${because}[.!?]?$`,
  "i",
);
const currencyStatus = new RegExp(
  String.raw`${lead}(activate|reactivate|re-activate|enable|deactivate|inactivate|disable|remove|delete) (?:the )?(?:currency ${code}|${code} currency)${because}[.!?]?$`,
  "i",
);
type Matched = { definition: ActionDefinition; request: { identifier: string; fields?: Record<string, string> } };
const activating = (verb: string) => /^(?:activate|reactivate|re-activate|enable)$/i.test(verb);

/**
 * "Add a USD rate of 285.50 from 1 Dec 2026", "set today's USD exchange rate to 284", "correct the USD rate
 * to 282.75 because …", "correct the USD rate of 1 Nov 2026 to 279", "deactivate the USD rate of 1 Nov
 * 2026", "deactivate currency USD".
 */
export function matchCurrencyRateRequest(question: string): Matched | undefined {
  const message = question.trim().replace(/\s+/g, " ");
  const currency = currencyStatus.exec(message);
  if (currency)
    return {
      definition: byId(activating(currency[1]!) ? "company-currency.activate" : "company-currency.deactivate"),
      request: {
        identifier: (currency[2] ?? currency[3])!.toUpperCase(),
        ...(currency[4] ? { fields: { reason: currency[4] } } : {}),
      },
    };
  const status = rateStatus.exec(message);
  if (status && !notCurrency.test(status[2]!))
    return {
      definition: byId(activating(status[1]!) ? "currency-rate.activate" : "currency-rate.deactivate"),
      request: {
        identifier: `${status[2]!.toUpperCase()}${status[3] ? ` ${status[3]}` : ""}`,
        ...(status[4] ? { fields: { reason: status[4] } } : {}),
      },
    };
  const correct = correctRate.exec(message);
  if (correct && !notCurrency.test(correct[1]!))
    return {
      definition: byId("currency-rate.correct"),
      request: {
        identifier: `${correct[1]!.toUpperCase()}${correct[2] ? ` ${correct[2]}` : ""}`,
        fields: {
          ...(correct[3] ? { rate: correct[3] } : {}),
          ...(correct[4] ? { reason: correct[4] } : {}),
        },
      },
    };
  const add = addRate.exec(message);
  const added = add && (add[1] ?? add[2]);
  if (add && added && !notCurrency.test(added))
    return {
      definition: byId("currency-rate.create"),
      request: {
        identifier: "",
        fields: {
          currency: added.toUpperCase(),
          ...(add[3] ? { rate: add[3] } : {}),
          ...(add[4] ? { effective_date: add[4] } : /\btoday'?s\b/i.test(message) ? { effective_date: "today" } : {}),
        },
      },
    };
  return undefined;
}
