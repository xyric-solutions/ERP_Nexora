import { randomUUID } from "node:crypto";
import {
  budgetGenerateSchema,
  budgetPlanInputSchema,
  budgetQuerySchema,
  budgetVersionInputSchema,
  type BudgetVersion,
} from "@nexora/contracts";
import { z } from "zod";
import { budgetReadBack, budgetStateNames } from "./budget-steps.js";
import { readDetails } from "./details.js";
import type { ActionRequest } from "./engine.js";
import {
  amountField,
  choiceField,
  companyToday,
  money,
  readableDate,
  recordField,
  textField,
  valueOf,
  type ActionContext,
  type ActionDefinition,
  type ActionField,
  type ReadBack,
} from "./fields.js";

/**
 * New budget versions and plans (assistant plan, Phase BU, BU3), through Budget's own service:
 * - A revision, scenario or forecast generated from an existing version: its amounts copied with a
 *   growth rate, or worked out from actual spending (the months to date as posted, the rest from the
 *   average of the months posted so far). It is saved as a draft of the same plan, to be submitted
 *   for approval (BU2). Revisions need budget.plan.create; scenarios and forecasts budget.forecast.create.
 * - A new budget plan for a fiscal year (budget.plan.create). Its allocations by account and month are
 *   entered in Budget & Planning › Budget Entry or imported from a spreadsheet: not in the chat.
 */

type Budget = NonNullable<ActionContext["sources"]["budget"]>;
const budget = (action: ActionContext) => action.sources.budget as Budget;
const query = (action: ActionContext, extra: Record<string, unknown> = {}) =>
  budgetQuerySchema.parse({ company_id: action.company, limit: 100, ...extra });
const yearLabel = (calendar: { start: string; end: string }) =>
  `FY${calendar.start.slice(0, 4)}-${calendar.end.slice(2, 4)}`;
const kindNames = { revision: "revision", scenario: "scenario", forecast: "forecast" } as const;
type Kind = keyof typeof kindNames;

/** The versions a new one may be made from: every version with allocations, newest year first. */
async function sourceChoices(action: ActionContext, search: string) {
  const [{ versions }, { calendars }] = await Promise.all([
    budget(action).records.directory(action.context, query(action)),
    budget(action).records.options(action.context, query(action, { limit: 1 })),
  ]);
  const start = (version: BudgetVersion) =>
    calendars.find((calendar) => calendar.id === version.fiscal_calendar_id)?.start ?? "";
  const wanted = search.trim().toLowerCase();
  const number = /\b(?:version|v) ?(\d{1,4})\b/.exec(wanted)?.[1];
  const words = wanted
    .replace(/\b(?:version|v) ?\d{1,4}\b/, "")
    .replace(/^(?:the|our) /, "")
    .replace(/\bbudget\b/g, "")
    .trim();
  const matching = versions
    .filter(
      (version) =>
        !words ||
        version.plan_code.toLowerCase() === words ||
        version.plan_name.toLowerCase().includes(words) ||
        version.name.toLowerCase().includes(words),
    )
    .filter((version) => !number || version.number === Number(number))
    .sort(
      (a, b) =>
        start(b).localeCompare(start(a)) ||
        a.plan_code.localeCompare(b.plan_code) ||
        // The approved version first, then the newest.
        Number(b.state === "approved") - Number(a.state === "approved") ||
        b.number - a.number,
    );
  // A plan named without a version means its approved (else newest) version.
  const chosen = number
    ? matching
    : matching.filter((version, index) => matching.findIndex((other) => other.plan_id === version.plan_id) === index);
  return chosen.map((version) => ({
    value: version.id,
    code: version.plan_code,
    name: version.plan_name,
    label: `${version.plan_code} v${version.number} · ${version.plan_name} · ${budgetStateNames[version.state] ?? version.state} · ${version.currency} ${money(version.total)}`,
    meta: {
      plan: version.plan_name,
      code: version.plan_code,
      number: String(version.number),
      calendar: version.fiscal_calendar_id,
    },
  }));
}

/** "5%", "+5", "-10 percent", "a 5% increase", "cut by 10%": the growth on the copied amounts. */
export function growthOf(text: string): string | undefined {
  const value = text.trim().toLowerCase();
  if (/^(?:none|no|zero|0|no change|same|unchanged|skip)$/.test(value)) return "0";
  const found = /([+-]?)\s*(\d{1,4}(?:\.\d{1,4})?)\s*(?:%|percent|per cent)?/.exec(value);
  if (!found) return undefined;
  const negative =
    found[1] === "-" || /\b(?:decrease|reduce|reduction|cut|lower|less|down|minus|decline)\b/.test(value);
  const number = Number(found[2]);
  if (!Number.isFinite(number) || number > 1000 || (negative && number >= 100)) return undefined;
  return `${negative && number !== 0 ? "-" : ""}${found[2]}`;
}

const growthField: ActionField = {
  key: "growth_percent",
  label: "Change on the amounts",
  prompt: 'By what percentage should the amounts change? For example "5%", "-10%", or "none".',
  required: false,
  skipped: "None (0%)",
  applies: (scope) => valueOf(scope.values, "method") !== "historical",
  async parse(text) {
    const growth = growthOf(text);
    if (growth === undefined)
      return { error: 'Give a percentage such as "5%", "-10%" or "none" (a cut must be under 100%).' };
    return { value: growth, display: growth === "0" ? "None (0%)" : `${growth.startsWith("-") ? "" : "+"}${growth}%` };
  },
};

const kindField = choiceField("kind", "Kind", "Is it a revision, a scenario or a forecast?", async () => [
  { value: "revision", label: "Revision" },
  { value: "scenario", label: "Scenario" },
  { value: "forecast", label: "Forecast" },
]);
const methodField = choiceField(
  "method",
  "Amounts",
  "Copy the amounts of the version it is made from, or work them out from actual spending?",
  async () => [
    { value: "copy", label: "Copy its amounts" },
    { value: "historical", label: "From actual spending" },
  ],
);
const caseField: ActionField = {
  ...choiceField("case", "Case", "Is it the best, expected or worst case?", async () => [
    { value: "expected", label: "Expected" },
    { value: "best", label: "Best" },
    { value: "worst", label: "Worst" },
  ]),
  required: false,
  skipped: "Expected",
  applies: (scope) => ["scenario", "forecast"].includes(valueOf(scope.values, "kind") ?? ""),
};
const nameText = z.string().trim().min(1).max(200);
const reasonText = z.string().trim().min(3).max(2000);

/** The last month of the source's fiscal year that has ended: actual spending is read up to it. */
async function actualsCutoff(action: ActionContext, calendarId: string) {
  const today = await companyToday(action);
  const { periods } = await budget(action).records.options(action.context, query(action, { limit: 1 }));
  return periods
    .filter((period) => period.fiscal_calendar_id === calendarId && period.end < today)
    .sort((a, b) => b.end.localeCompare(a.end))[0];
}

export const budgetVersionGenerate: ActionDefinition = {
  id: "budget-version.generate",
  mode: "create",
  record: "budget-version",
  noun: "budget version",
  label: "New budget revision, scenario or forecast",
  permissions: ["budget.plan.read"],
  available: (sources) => Boolean(sources.budget?.forecasting && sources.budget.records),
  fields: [
    recordField(
      "source_version_id",
      "Made from",
      "Which budget is it made from? Name it by its code, such as BGT-001.",
      (action, search) => sourceChoices(action, search),
      { noun: "budget" },
    ),
    kindField,
    methodField,
    growthField,
    caseField,
    textField("name", "Name", "What is it called? Skip to name it after the budget.", nameText, {
      skipped: "Named after the budget",
    }),
    textField("reason", "Reason", "Why is it prepared? Skip if no reason.", reasonText, {
      skipped: "Prepared through the Nexora assistant",
      hint: "Give a reason of 3 to 2,000 characters.",
    }),
  ],
  form: {
    schema: budgetGenerateSchema,
    set: {
      company_id: "The company in use.",
      cutoff:
        "Today when the amounts are copied; when they come from actual spending, the end of the last month of its fiscal year that has ended.",
      history_from: "From actual spending: the start of its fiscal year.",
      history_to: "From actual spending: the same cut-off.",
      horizon: "12 months: its fiscal year.",
    },
  },
  async prepare(action) {
    const can = (permission: string) => action.context.actor.permissions.includes(permission);
    return can("budget.plan.create") || can("budget.forecast.create")
      ? undefined
      : {
          status: "help",
          message:
            "Making a budget revision needs budget.plan.create, and a scenario or forecast budget.forecast.create; you have neither in this company.",
          links: [],
        };
  },
  async preview(action, values) {
    const source = values.source_version_id;
    if (!source) return {};
    const kind = (valueOf(values, "kind") ?? "revision") as Kind;
    const permission = kind === "revision" ? "budget.plan.create" : "budget.forecast.create";
    if (!action.context.actor.permissions.includes(permission))
      return { problem: `Making a ${kindNames[kind]} needs ${permission}, which you don't have in this company.` };
    const rows = [];
    if (valueOf(values, "method") === "historical") {
      const cutoff = await actualsCutoff(action, source.meta?.calendar ?? "");
      if (!cutoff)
        return {
          problem:
            "No month of its fiscal year has ended yet, so there is no actual spending to work from. Copy its amounts instead.",
        };
      rows.push({
        field: "Worked out from",
        value: `Actual spending to ${readableDate(cutoff.end)}; later months at the average of the months posted so far`,
      });
    }
    return { rows };
  },
  async execute(action, values, key) {
    const source = values.source_version_id!;
    const kind = (valueOf(values, "kind") ?? "revision") as Kind;
    const method = valueOf(values, "method") === "historical" ? "historical" : "copy";
    const today = await companyToday(action);
    const cutoff = method === "historical" ? await actualsCutoff(action, source.meta?.calendar ?? "") : undefined;
    const calendarStart = (
      await budget(action).records.options(action.context, query(action, { limit: 1 }))
    ).calendars.find((calendar) => calendar.id === source.meta?.calendar)?.start;
    const name =
      valueOf(values, "name")?.trim() ||
      `${source.meta?.plan ?? "Budget"} — ${kindNames[kind].charAt(0).toUpperCase()}${kindNames[kind].slice(1)} ${readableDate(today)}`;
    const detail = await budget(action).forecasting.generate(
      action.context,
      budgetGenerateSchema.parse({
        company_id: action.company,
        source_version_id: source.value,
        name: name.slice(0, 200),
        kind,
        case: valueOf(values, "case") ?? "expected",
        method,
        growth_percent: method === "copy" ? (valueOf(values, "growth_percent") ?? "0") : "0",
        cutoff: cutoff?.end ?? today,
        ...(cutoff && calendarStart ? { history_from: calendarStart, history_to: cutoff.end } : {}),
        horizon: 12,
        reason: valueOf(values, "reason")?.trim() || "Prepared through the Nexora assistant.",
      }),
      key,
      randomUUID(),
    );
    return { id: detail.record.id };
  },
  readBack: budgetReadBack,
  expect: () => ({ state: "draft" }),
  notice:
    "It is saved as a draft of the same plan. Nothing changes in the approved budget until the new version is submitted and approved.",
  nextStep: 'Next step: check its amounts, then ask "submit BGT-…" to send it for approval.',
};

// ——— a new budget plan ———

/** The fiscal year today is in. */
async function calendarNow(action: ActionContext) {
  const today = await companyToday(action);
  const { calendars } = await budget(action).records.options(action.context, query(action, { limit: 1 }));
  const now = calendars.find((calendar) => calendar.start <= today && calendar.end >= today);
  return now && yearLabel(now);
}

const calendarField = choiceField("fiscal_calendar_id", "Fiscal year", "Which fiscal year is it for?", async (action) =>
  (await budget(action).records.options(action.context, query(action, { limit: 1 }))).calendars.map((calendar) => ({
    value: calendar.id,
    label: yearLabel(calendar),
  })),
);

/** The accounts a budget line may be on: posting accounts, expenses first in mind. */
async function budgetAccounts(action: ActionContext, search: string) {
  const { accounts } = await budget(action).records.options(action.context, query(action, { search, limit: 100 }));
  const wanted = search.trim().toLowerCase();
  return accounts
    .filter((account) => account.type === "expense" && !account.required_dimensions.length)
    .filter((account) => !wanted || `${account.code} ${account.name}`.toLowerCase().includes(wanted));
}

const planAmount: ActionField = {
  ...amountField(
    "amount",
    "Amount for the year",
    "What is the total amount for the year? Skip to enter the allocations later.",
    z.string().regex(/^\d{1,12}(\.\d{1,2})?$/),
    { required: false },
  ),
  skipped: "Entered later in Budget & Planning",
};
const planAccount: ActionField = {
  ...recordField(
    "account_id",
    "Account",
    "Which expense account is the amount for? Type its code or name.",
    async (action, search) =>
      (await budgetAccounts(action, search)).map((account) => ({
        value: account.id,
        code: account.code,
        name: account.name,
        label: `${account.code} · ${account.name}`,
      })),
    { noun: "expense account", applies: (scope) => Boolean(scope.values.amount) },
  ),
  // One amount with no account: the company's general expense account, shown to be changed.
  usual: async (action) => {
    // Searched one by one: the list comes a page at a time.
    for (const name of ["general expense", "miscellaneous expense", "other expense", "sundry", ""]) {
      const [account] = await budgetAccounts(action, name);
      if (account) return `${account.code} · ${account.name}`;
    }
    return undefined;
  },
};

/** The year's amount spread over its months, the last one taking what doesn't divide. */
function monthly(total: string, periods: readonly { id: string }[]) {
  const [whole = "0", fraction = ""] = total.split(".");
  const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0").slice(0, 2));
  const share = cents / BigInt(periods.length);
  return periods
    .map((period, index) => ({
      period_id: period.id,
      value: index === periods.length - 1 ? cents - share * BigInt(periods.length - 1) : share,
    }))
    .filter((entry) => entry.value > 0n)
    .map((entry) => ({
      period_id: entry.period_id,
      amount: `${entry.value / 100n}.${String(entry.value % 100n).padStart(2, "0")}`,
    }));
}

async function planReadBack(action: ActionContext, id: string): Promise<ReadBack | undefined> {
  const [{ plans, versions }, { calendars }] = await Promise.all([
    budget(action).records.directory(action.context, query(action)),
    budget(action).records.options(action.context, query(action, { limit: 1 })),
  ]);
  const version = versions.find((row) => row.plan_id === id);
  const plan = plans.find((row) => row.id === id);
  if (!plan) return undefined;
  const calendar = calendars.find((row) => row.id === plan.fiscal_calendar_id);
  return {
    name: `${plan.name}${calendar ? ` (${yearLabel(calendar)})` : ""}`,
    evidence: {
      source: "budget-version",
      record_id: plan.id,
      label: plan.code,
      detail: `${plan.name} · ${calendar ? yearLabel(calendar) : "Budget plan"} · ${version ? `${version.currency} ${money(version.total)} (${version.state})` : "no version yet"}`,
    },
    facts: { name: plan.name, state: "plan", total: version?.total ?? "" },
    note: version
      ? `Its first version is a ${version.state} of ${version.currency} ${money(version.total)}, spread evenly over the year's months; change the allocations in Budget & Planning › Budget Entry, or ask "submit ${plan.code}" to send it for approval.`
      : `${plan.code} has no version yet: its allocations by account and month are entered in Budget & Planning › Budget Entry, or imported from a spreadsheet there.`,
  };
}

export const budgetPlanCreate: ActionDefinition = {
  id: "budget-plan.create",
  mode: "create",
  record: "budget-plan",
  noun: "budget plan",
  label: "New budget plan",
  permissions: ["budget.plan.read", "budget.plan.create"],
  available: (sources) => Boolean(sources.budget?.records),
  fields: [
    textField(
      "name",
      "Name",
      "What is the budget called, for example FY2027-28 Marketing Budget?",
      z.string().trim().min(2).max(200),
      { required: true, hint: "Give it a name of 2 to 200 characters." },
    ),
    { ...calendarField, usual: async (action) => calendarNow(action) },
    planAmount,
    planAccount,
    textField("reason", "Reason", "Why is it created? Skip if no reason.", reasonText, {
      skipped: "Created through the Nexora assistant",
      hint: "Give a reason of 3 to 2,000 characters.",
    }),
  ],
  form: {
    // The amount and its account make the plan's first version, saved right after the plan.
    schema: budgetPlanInputSchema.extend({ amount: z.string().optional(), account_id: z.string().optional() }),
    set: { company_id: "The company in use." },
  },
  async execute(action, values, key) {
    const plan = await budget(action).records.createPlan(
      action.context,
      budgetPlanInputSchema.parse({
        company_id: action.company,
        name: values.name!.value,
        fiscal_calendar_id: values.fiscal_calendar_id!.value,
        reason: valueOf(values, "reason")?.trim() || "Created through the Nexora assistant.",
      }),
      key,
      randomUUID(),
    );
    const total = valueOf(values, "amount");
    if (total) {
      const { periods } = await budget(action).records.options(action.context, query(action, { limit: 1 }));
      const months = periods
        .filter((period) => period.fiscal_calendar_id === plan.fiscal_calendar_id)
        .sort((a, b) => a.start.localeCompare(b.start));
      if (!months.length)
        throw new Error(`${plan.code} was saved, but its fiscal year has no periods yet, so its amount could not be.`);
      await budget(action).records.createVersion(
        action.context,
        budgetVersionInputSchema.parse({
          company_id: action.company,
          plan_id: plan.id,
          name: plan.name,
          lines: [{ account_id: values.account_id!.value, allocations: monthly(total, months) }],
          reason: valueOf(values, "reason")?.trim() || "Created through the Nexora assistant.",
        }),
        `${key}-version`,
        randomUUID(),
      );
    }
    return { id: plan.id };
  },
  readBack: planReadBack,
  expect: (values) => ({ name: values.name!.value, ...(values.amount ? { total: values.amount.value } : {}) }),
  notice:
    "It is saved as a draft: nothing is controlled by it until a version is submitted and approved. An amount is spread evenly over the year's months; without one, the allocations are entered in Budget & Planning.",
  nextStep:
    "Next step: enter its allocations in Budget & Planning › Budget Entry (or import a spreadsheet there), then ask to submit it.",
};

// ——— matching ———

const lead = String.raw`^(?:please |can you |could you |i want to |i need to |i'd like to |let'?s )?`;
const percentPart = String.raw`(?:,? (?:with|at|by|plus|minus|and)? ?(?:an? )?([+-]?\d{1,4}(?:\.\d{1,4})? ?(?:%|percent|per cent))(?: (increase|growth|more|higher|decrease|reduction|cut|less|lower))?)`;
/** "Create a revision of BGT-001", "make a scenario from the fleet budget with 10% growth", "forecast BGT-001". */
const generateRequest = new RegExp(
  String.raw`${lead}(?:create|make|prepare|draft|generate|start|build|do|run|add) (?:a |an )?(?:new )?(?:budget )?(revision|scenario|forecast|reforecast)(?: version)?(?: (?:of|from|for|based on|on) (?:the |our )?(.+?))?${percentPart}?[.!]?$`,
  "i",
);
const reviseRequest = new RegExp(
  String.raw`${lead}(revise|reforecast|forecast) (?:the |our )?(?!(?:vs\.?|versus|against|compared|and|or)\b)((?:BGT-\d{1,6}|[a-z][a-z0-9 -]{1,60}? budget)(?: (?:version|v) ?\d{1,4})?)${percentPart}?[.!]?$`,
  "i",
);
const copyRequest = new RegExp(
  String.raw`${lead}copy (?:the |our )?((?:BGT-\d{1,6}|[a-z][a-z0-9 -]{1,60}? budget)(?: (?:version|v) ?\d{1,4})?) (?:as|into|to) (?:a |an )?(?:new )?(revision|scenario|forecast)${percentPart}?[.!]?$`,
  "i",
);
const planRequest = new RegExp(
  String.raw`${lead}(?:create|add|make|set up|start|open) (?:a |an )?(?:new )?budget(?: plan)?(?: (?:for|in) (?:fy ?)?(\d{4}(?:[-/]\d{2,4})?|next year|this year))?(?:,? (?:called|named) ["“']?(.+?)["”']?)?[.!]?$`,
  "i",
);
const newVersion = new RegExp(
  String.raw`${lead}(?:(?:create|add|make|start) )?(?:a |an )?new (?:budget )?version(?: (?:of|for) (?:the )?(.+?))?[.!]?$`,
  "i",
);

function growthText(amount: string | undefined, word: string | undefined) {
  if (!amount) return undefined;
  return growthOf(`${amount} ${word ?? ""}`);
}

export function matchBudgetVersionRequest(
  question: string,
): { definition: ActionDefinition; request: ActionRequest } | { message: string } | undefined {
  const text = question.trim().replace(/\s+/g, " ");
  const generate = (kind: string, source: string | undefined, amount?: string, word?: string) => {
    const growth = growthText(amount, word);
    return {
      definition: budgetVersionGenerate,
      request: {
        fields: {
          kind: /^re?forecast$/i.test(kind) ? "forecast" : kind.toLowerCase(),
          ...(source ? { source_version_id: source.trim() } : {}),
          ...(growth !== undefined ? { method: "copy", growth_percent: growth } : {}),
        },
      },
    };
  };
  let match = generateRequest.exec(text);
  if (match) return generate(match[1]!, match[2], match[3], match[4]);
  match = copyRequest.exec(text);
  if (match) {
    const request = generate(match[2]!, match[1], match[3], match[4]);
    request.request.fields.method = "copy";
    return request;
  }
  match = reviseRequest.exec(text);
  if (match) return generate(/^revise$/i.test(match[1]!) ? "revision" : "forecast", match[2], match[3], match[4]);
  match = newVersion.exec(text);
  if (match)
    return {
      message: `A new version of a budget is made from an existing one: ask "revise ${match[1] && /bgt-\d+/i.test(match[1]) ? match[1].toUpperCase() : "BGT-001"}" for a revision (its amounts copied, with a percentage change if you like), or "make a scenario of …" or "forecast …". A version with amounts entered account by account is made in Budget & Planning › Budget Entry.`,
    };
  match = planRequest.exec(text);
  if (match) {
    const fields: Record<string, string> = {};
    const read = match[2] ? readDetails(budgetPlanCreate, match[2]) : undefined;
    // "named X with amount PKR 100,000": the amount is its own detail, never part of the name.
    if (read) Object.assign(fields, read.fields.name ? read.fields : { name: match[2] });
    if (match[1] && /^\d{4}/.test(match[1])) {
      const year = Number(match[1].slice(0, 4));
      fields.fiscal_calendar_id = `FY${year}-${String((year + 1) % 100).padStart(2, "0")}`;
    }
    return {
      definition: budgetPlanCreate,
      request: {
        fields,
        ...(fields.amount ? { quick: true } : {}),
        ...(read?.unused.length ? { unused: read.unused } : {}),
      },
    };
  }
  return undefined;
}

export const budgetVersionActions: readonly ActionDefinition[] = [budgetVersionGenerate, budgetPlanCreate];
