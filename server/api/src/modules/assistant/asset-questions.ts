import { assetQuerySchema, type AssistantAnswer, type AssistantEvidence } from "@nexora/contracts";
import type { BankingActorContext } from "../banking/source-repository.js";
import type { AssistantRegisterGroup } from "../fixed-assets/assistant-reads.js";
import { periodDate } from "./accounting-questions.js";
import { money, readableDate } from "./actions/fields.js";
import { fiscalReports } from "./fiscal-years.js";
import { parsePeriod } from "./question.js";
import { companyToday, type AssistantSources } from "./records.js";
import { resolvePeriod } from "./report-answers.js";

/**
 * Fixed-asset questions (assistant plan, Phase FA, FA1), read through Fixed Assets' own service with
 * the user's permissions (assets.asset.read). Rule-based: nothing here is sent to Gemini.
 * - One asset by its code: cost, accumulated depreciation, impairment and net book value, its
 *   depreciation to today, remaining life, assignment and anything pending (D8: NBV, location and
 *   custodian); its depreciation schedule; its history of events.
 * - The register of assets in service, in total and by category, location, department, project,
 *   custodian, branch or month acquired; assets not in service yet are said apart (D8).
 * - Assets due for verification, with a warranty ending, due for a month's depreciation, or in
 *   maintenance.
 * - Depreciation runs: one by its code, by state, the latest, and a month's depreciation.
 * - Lifecycle events (transfers, maintenance, verifications, impairments, disposals): one by its
 *   code and lists by type, state and period, with a disposal's gain or loss.
 * - What is waiting for approval in Fixed Assets; whether the register agrees with the ledger;
 *   categories and their depreciation policies. Leases are not available yet: said plainly.
 */

type Assets = NonNullable<AssistantSources["assets"]>;
type Workspace = Awaited<ReturnType<Assets["workspace"]>>;
type Asset = Workspace["assets"]["items"][number];
type AssetEvent = Workspace["events"][number];
type Run = Workspace["runs"][number];
type Detail = Awaited<ReturnType<NonNullable<Assets["detail"]>>>;
type Options = Awaited<ReturnType<NonNullable<Assets["repository"]>["options"]>>;

const help = (message: string): AssistantAnswer => ({ status: "help", message, links: [] });
const answered = (
  summary: string,
  evidence: AssistantEvidence[] = [],
  extra: Partial<Extract<AssistantAnswer, { status: "answered" }>> = {},
): AssistantAnswer => ({ status: "answered", summary, evidence, has_more: false, ...extra });
const refused = (error: unknown) =>
  Boolean(error && typeof error === "object" && "status" in error && [401, 403].includes(Number(error.status)));
const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
const list = (names: readonly string[]) =>
  names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
const normal = (question: string) =>
  question
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[.!?]+$/, "");
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const amount = (currency: string, value: string) => `${currency} ${money(value.replace(/^-/, ""))}`;
const isZero = (value: string) => /^-?0*(?:\.0*)?$/.test(value.trim());
const monthName = (date: string) => readableDate(date).replace(/^\d+ /, "");
const shown = 15;
/** How a state filter reads around a noun: "draft asset events", "asset events waiting for approval". */
function stateWords(states: readonly string[]): [string, string] {
  if (!states.length) return ["", ""];
  if (states.length > 1) return ["unposted ", ""];
  const state = states[0]!;
  if (state === "submitted") return ["", " waiting for approval"];
  if (state === "approved") return ["", " approved but not posted"];
  return [`${state} `, ""];
}

const statusNames: Record<string, string> = {
  draft: "a draft",
  submitted: "waiting for approval",
  approved: "approved, not activated yet",
  active: "in service",
  fully_depreciated: "in service and fully depreciated",
  returned: "returned to the supplier",
  disposed: "disposed of",
};
const stateNames: Record<string, string> = {
  draft: "draft",
  submitted: "waiting for approval",
  approved: "approved, not posted",
  rejected: "rejected",
  posted: "posted",
  reversed: "reversed",
};
const methods: Record<string, string> = {
  straight_line: "straight line",
  reducing_balance: "reducing balance",
  double_declining: "double declining balance",
};
const eventNames: Record<string, string> = {
  transfer: "transfer",
  maintenance: "maintenance",
  verification: "verification",
  impairment: "impairment",
  disposal: "disposal",
  return: "return to supplier",
  refund: "supplier refund",
};
const eventNouns: Record<EventType, [string, string]> = {
  transfer: ["asset transfer", "asset transfers"],
  maintenance: ["asset maintenance entry", "asset maintenance entries"],
  verification: ["asset verification", "asset verifications"],
  impairment: ["asset impairment", "asset impairments"],
  disposal: ["asset disposal", "asset disposals"],
};
const pendingNames: Record<string, string> = { draft: "draft", submitted: "submitted", approved: "approved" };
const groupNames: Record<AssistantRegisterGroup, string> = {
  category: "category",
  department: "department",
  location: "location",
  project: "project",
  custodian: "custodian",
  branch: "branch",
  acquisition_month: "month acquired",
};

// ——— What is asked ———

type EventType = "transfer" | "maintenance" | "verification" | "impairment" | "disposal";
type DueKind = "verification" | "warranty" | "depreciation" | "maintenance";
type Kind =
  | { kind: "lease" }
  | { kind: "asset"; code: string; what: "overview" | "schedule" | "events" }
  | { kind: "event"; code: string }
  | { kind: "run"; code: string }
  | { kind: "category"; code: string }
  | { kind: "reconciliation" }
  | { kind: "due"; due: DueKind }
  | { kind: "runs"; states: string[]; latest: boolean }
  | { kind: "month"; period: string }
  | { kind: "events"; type?: EventType | undefined; states: string[]; period?: string | undefined }
  | { kind: "approvals" }
  | { kind: "categories"; target?: string | undefined; policy: boolean }
  | { kind: "register"; group?: AssistantRegisterGroup | undefined; top?: number | undefined; category?: string };

const request =
  /^(?:please |can you |could you |i want to |i need to |i'd like to |let'?s |go ahead and )?(?:create|add|make|record|register|enter|new|edit|change|update|modify|submit|send|approve|reject|decline|post|cancel|delete|remove|activate|dispose|transfer|move|relocate|scrap|sell|impair|write ?down|verify|run|reverse|capitali[sz]e|prepare|generate)\b/i;
const assetWord = /\b(?:fixed )?assets?\b/i;
const leaseWords =
  /\b(?:leases?|leased assets?|lease (?:liabilit(?:y|ies)|register|schedule|payments?)|right[- ]of[- ]use|rou assets?|ifrs ?16)\b/i;
const statePattern = String.raw`(draft|pending|submitted|approved|posted|rejected|reversed|unposted|not posted|waiting for approval|pending approval|awaiting approval|to approve)`;
const stateOf = (word: string | undefined): string[] => {
  const said = (word ?? "").toLowerCase();
  if (!said) return [];
  if (/^(?:pending|submitted|waiting for approval|pending approval|awaiting approval|to approve)$/.test(said))
    return ["submitted"];
  if (/^(?:unposted|not posted)$/.test(said)) return ["draft", "submitted", "approved"];
  return [said];
};
const eventTypeOf = (word: string): EventType | undefined => {
  const said = word.toLowerCase();
  if (/^(?:disposals?|disposed|scrapped|sold|sales?|write[- ]?offs?|written off)$/.test(said)) return "disposal";
  if (/^(?:transfers?|transferred|movements?|moved|reassignments?|reassigned)$/.test(said)) return "transfer";
  if (/^(?:maintenance|repairs?|services?|servicing)$/.test(said)) return "maintenance";
  if (/^(?:verifications?|verified|physical verifications?|counts?|audits?)$/.test(said)) return "verification";
  if (/^(?:impairments?|impaired|write[- ]?downs?|written down)$/.test(said)) return "impairment";
  return undefined;
};
const groupOf = (word: string): AssistantRegisterGroup | undefined => {
  const said = word.toLowerCase().replace(/s$/, "");
  if (/^(?:categor(?:y|ie)|class|type|asset class|asset categor(?:y|ie))$/.test(said)) return "category";
  if (/^(?:location|site|place)$/.test(said)) return "location";
  if (/^(?:department|dept)$/.test(said)) return "department";
  if (/^project$/.test(said)) return "project";
  if (/^(?:custodian|holder|user|person|employee|owner)$/.test(said)) return "custodian";
  if (/^branch$/.test(said)) return "branch";
  if (/^(?:month|acquisition month|month acquired|month of acquisition|purchase month)$/.test(said))
    return "acquisition_month";
  return undefined;
};

const lead = String.raw`^(?:(?:please )?(?:show|give|get|list|tell|find|display|what(?:'s| is| are| were| was)|which|how (?:much|many)(?: is| are)?)(?: me| us)? )?(?:(?:the|our|all|my|any|total|current|company) )*`;
const groupWords = String.raw`(categor(?:y|ies)|class(?:es)?|types?|locations?|sites?|departments?|depts?|projects?|custodians?|holders?|users?|employees?|branch(?:es)?|months?|acquisition months?|month acquired|month of acquisition|purchase months?)`;
const measureWords = String.raw`(?:net book values?|nbv|book values?|carrying (?:amounts?|values?)|values?|costs?|accumulated depreciation|depreciation)`;

const assetCodePattern = /\b(fa-\d{1,9})\b/i;
const anyCodePattern = /\b(?:fixed )?asset (?:code |no\.? |number |#)?([a-z][a-z0-9]{1,9}-\d{1,9})\b/i;
const reconcilePattern =
  /\b(?:fixed )?assets?(?: register)?\b.*\b(?:reconcil\w*|agrees?|match(?:es)?|tie(?:s)? (?:up|out|in)?|tally|vs\.?|versus|against|compared? (?:to|with))\b.*\b(?:ledger|gl|general ledger|accounts?|books)\b|\b(?:fixed )?asset (?:register )?reconciliation\b|\breconcile (?:the )?(?:fixed )?assets?(?: register)?\b|\b(?:ledger|gl|general ledger|books)\b.*\b(?:agree|match|reconcile)s? with (?:the )?(?:fixed )?asset register\b/i;
const verificationDue =
  /\b(?:assets? )?(?:due|overdue|pending|outstanding) (?:for )?(?:a |the )?(?:physical )?verifications?\b|\bverifications? (?:are |is )?(?:due|overdue|pending|outstanding)\b|\bassets? (?:to|that need to|which need to|needing to) (?:be )?(?:physically )?verif(?:y|ied)\b|\bwhich assets? (?:need|needs|are due for) (?:a )?(?:physical )?verification\b/i;
const warrantyDue =
  /\bwarrant(?:y|ies)\b.*\b(?:expir\w*|ending|ends?|run(?:ning)? out|due|lapse\w*)\b|\b(?:expiring|ending|lapsing) warrant(?:y|ies)\b/i;
const maintenanceDue =
  /\bassets? (?:under|in|undergoing|due for|needing|that need) maintenance\b|\b(?:asset )?maintenance (?:is |are )?(?:due|overdue|in progress)\b|\bassets? (?:being|currently being) (?:repaired|maintained|serviced)\b/i;
const depreciationDue =
  /\bassets? (?:due for|pending|awaiting|needing|that need) depreciation\b|\b(?:assets? )?(?:not|haven'?t been|have not been|not yet|never) (?:been )?depreciated\b|\bdepreciation (?:is |are )?(?:due|pending|outstanding|overdue)\b|\bwhen is (?:the )?next depreciation(?: run| due)?\b|\bnext depreciation(?: run| period| month)?\b/i;
const runsList = new RegExp(
  String.raw`${lead}(?:(last|latest|most recent|recent|newest) )?(?:${statePattern} )?(?:fixed )?(?:asset )?depreciation (?:runs?|batch(?:es)?|journals?|report|schedule|register)(?: (?:that are |which are |are )?${statePattern})?$`,
  "i",
);
const monthQuestion = [
  /^(?:(?:please )?(?:show|give|get|tell|what(?:'s| is| was| were)|how much(?: is| was)?)(?: me| us)? )?(?:(?:the|our|total|monthly) )*(?:fixed )?(?:asset )?depreciation(?: charges?| expenses?| amounts?| posted| total| run| booked)?(?: was)?(?: posted| charged| booked)?(?: for| in| of| during| over)? (.+)$/i,
  /^(?:was|were|has|have) (.+?) (?:been )?depreciat(?:ed|ion (?:run|posted|done))$/i,
  /^(?:has|have|was|were|did) (?:the )?depreciation (?:been |got |get )?(?:run|posted|done|booked)(?: for| in)? (.+)$/i,
];
const eventCode = /\b(fae-\d{1,9})\b/i;
const runCode = /\b(dep-\d{1,9})\b/i;
const categoryCode = /\b(fac-\d{1,9})\b/i;
const eventsList = new RegExp(
  String.raw`${lead}(?:(?:${statePattern}) )?(?:fixed )?(?:asset )?(disposals?|transfers?|movements?|reassignments?|maintenance|repairs?|verifications?|physical verifications?|impairments?|write[- ]?downs?|write[- ]?offs?|events?|lifecycle events?)(?: (?:of|on|for) (?:fixed )?assets?)?(?: (?:that are |which are |are )?${statePattern})?(?: (.+))?$`,
  "i",
);
const disposedAssets = new RegExp(
  String.raw`${lead}(?:fixed )?assets? (?:that were |which were |were )?(disposed(?: of)?|scrapped|sold|written off|transferred|moved|impaired|written down|verified)(?: (.+))?$|${lead}(disposed|scrapped|sold|written[- ]off|transferred|impaired|verified) (?:fixed )?assets?(?: (.+))?$`,
  "i",
);
const disposalResult =
  /\b(?:gains?|loss(?:es)?|profit)\b.*\b(?:on|from) (?:the )?(?:fixed )?(?:asset )?(?:disposals?|sales? of (?:fixed )?assets?|scrapp(?:ing|ed))\b(?: (.+))?$/i;
const approvals =
  /\b(?:waiting|pending)(?: for (?:my |an )?approval)? in (?:the )?fixed assets?\b|\b(?:fixed )?assets?\b.*\b(?:waiting for|pending|awaiting|need(?:s|ing)?|to) (?:my |an )?approv\w*|\b(?:pending|unapproved|unposted) (?:fixed )?asset (?:approvals?|items?|work)\b|\bwhat(?:'s| is) (?:waiting|pending) in fixed assets\b|\bfixed assets? approvals?\b/i;
const categoryQuestion = new RegExp(
  String.raw`${lead}(?:fixed )?asset (?:categor(?:y|ies)|class(?:es)?)(?: and (?:their )?(?:depreciation )?polic(?:y|ies))?(?: (?:called |named )?(.+))?$`,
  "i",
);
const policyQuestion =
  /^(?:(?:please )?(?:show|give|get|tell|what(?:'s| is| are))(?: me| us)? )?(?:(?:the|our|company|company's|company-wide|default) )*(?:fixed )?(?:asset )?depreciation (?:polic(?:y|ies)|methods?|rates?|settings?|rules?)(?: (?:of|for|on) (?:the )?(.+))?$/i;
const lifeQuestion =
  /^(?:(?:please )?(?:what(?:'s| is| are)|tell me|show me) )?(?:the )?(?:useful )?(?:life|lives|depreciation (?:method|rate)) (?:of|for) (?:the )?(.+?)(?: category| class| assets?)?$|^how (?:are|is) (?:the )?(.+?) depreciated$/i;
const registerQuestion = new RegExp(
  String.raw`${lead}(?:(?:fixed )?asset register|fixed assets?|assets?|${measureWords}(?: of (?:the |our |all )?(?:fixed )?assets?)?)(?: (?:summary|overview|totals?|report))?(?: (?:by|per|for each|grouped by|split by|across) ${groupWords})?$`,
  "i",
);
const registerTop =
  /^(?:(?:please )?(?:show|give|get|list|which are|what are)(?: me| us)? )?(?:the |our )?(?:top|largest|biggest|highest|most valuable)(?: (\d{1,2}))?(?: fixed)? assets?(?: by (?:net book value|nbv|book value|value|cost))?$|^(?:which|what) (?:fixed )?assets? (?:are|is) (?:the )?(?:most valuable|worth the most|largest)$/i;
const assetsInCategory =
  /^(?:(?:please )?(?:show|list|get|what are)(?: me| us)? )?(?:the |our |all )?(?:fixed )?assets? (?:in|under|of) (?:the )?(?:category |class )?(.+?)(?: category| class)?$/i;

function kindOf(text: string): Kind | undefined {
  if (leaseWords.test(text)) return { kind: "lease" };
  if (request.test(text)) return undefined;
  // Returns to suppliers and their refunds are read by asset-return-questions (Phase P, P6).
  if (/\b(?:returns?|returned|refunds?|refunded)\b/i.test(text) && assetWord.test(text)) return undefined;
  const run = runCode.exec(text);
  if (run) return { kind: "run", code: run[1]!.toUpperCase() };
  const event = eventCode.exec(text);
  if (event) return { kind: "event", code: event[1]!.toUpperCase() };
  const category = categoryCode.exec(text);
  if (category) return { kind: "category", code: category[1]!.toUpperCase() };
  const code = assetCodePattern.exec(text) ?? anyCodePattern.exec(text);
  if (code) {
    const what =
      /\b(?:schedule|forecast|future depreciation|depreciation plan|depreciation table|projected depreciation|year[- ]by[- ]year|month[- ]by[- ]month)\b/i.test(
        text,
      )
        ? "schedule"
        : /\b(?:history|events?|transfers?|movements?|maintenance|verifications?|what happened)\b/i.test(text)
          ? "events"
          : "overview";
    return { kind: "asset", code: code[1]!.toUpperCase(), what };
  }
  if (reconcilePattern.test(text)) return { kind: "reconciliation" };
  if (verificationDue.test(text)) return { kind: "due", due: "verification" };
  if (warrantyDue.test(text)) return { kind: "due", due: "warranty" };
  if (maintenanceDue.test(text)) return { kind: "due", due: "maintenance" };
  const runs = runsList.exec(text);
  if (runs) {
    const [, latest, before, after] = runs;
    return { kind: "runs", states: stateOf(before ?? after), latest: Boolean(latest) && !before && !after };
  }
  if (depreciationDue.test(text)) return { kind: "due", due: "depreciation" };
  for (const pattern of monthQuestion) {
    const month = pattern.exec(text);
    if (month && month[1] && periodOf(month[1])) return { kind: "month", period: month[1].trim() };
  }
  const disposal = disposalResult.exec(text);
  if (disposal) return { kind: "events", type: "disposal", states: ["posted"], period: disposal[1] };
  // Events by type before "waiting for approval" in general ("asset transfers waiting for approval").
  const events = eventsList.exec(text);
  if (events && (assetWord.test(text) || /\b(?:disposals?|impairments?|write[- ]?downs?)\b/i.test(events[2]!))) {
    const [, before, what, after, rest] = events;
    const period = rest?.trim();
    if (!period || periodOf(period))
      return {
        kind: "events",
        type: eventTypeOf(what!.replace(/^physical /i, "")),
        states: stateOf(before ?? after),
        period,
      };
  }
  const done = disposedAssets.exec(text);
  if (done) {
    const what = (done[1] ?? done[3] ?? "").replace(/ of$/i, "").replace(/-/g, " ");
    const period = (done[2] ?? done[4])?.trim();
    const type = eventTypeOf(what);
    if (type && (!period || periodOf(period))) return { kind: "events", type, states: ["posted"], period };
  }
  if (approvals.test(text)) return { kind: "approvals" };
  const categories = categoryQuestion.exec(text);
  if (categories) return { kind: "categories", target: categories[1]?.trim(), policy: /polic/i.test(text) };
  const policy = policyQuestion.exec(text);
  if (policy) return { kind: "categories", target: policy[1]?.trim(), policy: true };
  const life = lifeQuestion.exec(text);
  if (life) return { kind: "categories", target: (life[1] ?? life[2])?.trim(), policy: true };
  const top = registerTop.exec(text);
  if (top) return { kind: "register", top: Number(top[1] ?? 10) };
  const register = registerQuestion.exec(text);
  // "Net book value by location" and "accumulated depreciation" need no word "asset": only assets have them.
  if (register && (assetWord.test(text) || /\b(?:net book values?|nbv|accumulated depreciation)\b/i.test(text))) {
    const group = register[1] ? groupOf(register[1]) : undefined;
    // "Assets" alone is the existing directory list; the register is asked for with a measure or a grouping.
    if (
      group ||
      /\b(?:register|summary|overview|totals?|net book|nbv|book value|carrying|value|cost|depreciation)\b/i.test(text)
    )
      return { kind: "register", group };
  }
  const inCategory = assetsInCategory.exec(text);
  if (inCategory && !/\b(?:service|use|draft|stock|the register)\b/i.test(inCategory[1]!))
    return { kind: "register", category: inCategory[1]!.trim() };
  return undefined;
}

/** A month or period people name: "November 2026", "this month", "last year", "2026". */
function periodOf(phrase: string) {
  const text = phrase
    .trim()
    .toLowerCase()
    .replace(/^(?:for|in|during|over|of|from) (?:the )?/, "");
  return parsePeriod(text) ?? (/^(?:this|last|the last|previous) month$|^the month of /.test(text) ? text : null);
}

export const isAssetQuestion = (question: string) => kindOf(normal(question)) !== undefined;

// ——— Answers ———

export async function answerAssetQuestion(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  question: string,
): Promise<AssistantAnswer | undefined> {
  const asked = kindOf(normal(question));
  if (!asked) return undefined;
  if (asked.kind === "lease")
    return help(
      "Leases aren't available in Nexora yet: the Lease Register, Lease Schedule & Payments and lease reports in Fixed Assets are prototype pages, so there are no lease records or lease liabilities to report. Owned assets are in Fixed Assets › Asset Register.",
    );
  const assets = sources.assets;
  if (!assets) return undefined;
  if (!context.actor.permissions.includes("assets.asset.read"))
    return help(
      "Fixed assets are read with assets.asset.read, which you don't have in this company. Ask an administrator for Fixed Assets access.",
    );
  try {
    const today = await companyToday(sources, context, company);
    switch (asked.kind) {
      case "asset":
        return await assetAnswer(sources, context, company, asked.code, asked.what, today);
      case "event":
        return await eventAnswer(assets, context, company, asked.code);
      case "run":
        return await runAnswer(assets, context, company, asked.code);
      case "category":
      case "categories":
        return await categoryAnswer(
          sources,
          context,
          company,
          asked.kind === "category" ? asked.code : asked.target,
          asked.kind === "categories" && asked.policy,
        );
      case "reconciliation":
        return await reconciliationAnswer(sources, context, company);
      case "due":
        return await dueAnswer(sources, context, company, asked.due, today);
      case "runs":
        return await runsAnswer(assets, context, company, asked.states, asked.latest);
      case "month":
        return await monthAnswer(sources, context, company, asked.period, today);
      case "events":
        return await eventsAnswer(sources, context, company, asked.type, asked.states, asked.period, today);
      case "approvals":
        return await approvalsAnswer(assets, context, company);
      case "register":
        return await registerAnswer(sources, context, company, asked);
    }
  } catch (error) {
    if (refused(error))
      return help(
        "Fixed Assets didn't let you read that in this company (Fixed Assets access is set per company). Ask an administrator for access.",
      );
    throw error;
  }
}

// ——— One asset ———

async function findAsset(assets: Assets, context: BankingActorContext, company: string, code: string) {
  const found = await assets.workspace(
    context,
    assetQuerySchema.parse({ company_id: company, search: code, limit: 5 }),
  );
  return found.assets.items.find((item) => item.code.toLowerCase() === code.toLowerCase());
}

const assetEvidence = (asset: Asset, detail: string): AssistantEvidence => ({
  source: "asset",
  record_id: asset.id,
  label: asset.code,
  detail: detail.slice(0, 500),
});
const named = (options: readonly { id: string; code: string; name: string }[], id: string | null) =>
  id ? (options.find((option) => option.id === id)?.name ?? "—") : undefined;

function assignmentOf(asset: Asset, options: Options | undefined) {
  if (!options) return [];
  const parts: string[] = [];
  const a = asset.assignment;
  const add = (label: string, value: string | undefined) => value && parts.push(`${label} ${value}`);
  add("location", named(options.locations, a.location_id));
  add("department", named(options.departments, a.department_id));
  add("branch", named(options.branches, a.branch_id));
  add("project", named(options.projects, a.project_id));
  add("custodian", named(options.employees, a.custodian_id));
  return parts;
}

async function assetAnswer(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  code: string,
  what: "overview" | "schedule" | "events",
  today: string,
): Promise<AssistantAnswer> {
  const assets = sources.assets!;
  const found = await findAsset(assets, context, company, code);
  if (!found)
    return help(
      `I couldn't find a fixed asset ${code} in this company. Check the code (such as FA-001), or ask "fixed asset register" to see them.`,
    );
  if (!assets.detail) return assetBasics(found);
  const detail = await assets.detail(context, company, found.id);
  if (what === "schedule") return scheduleAnswer(detail, today);
  if (what === "events") return historyAnswer(detail);
  const options = await assets.repository?.options(context, company).catch(() => undefined);
  return overviewAnswer(detail, options, today);
}

function assetBasics(asset: Asset): AssistantAnswer {
  const c = asset.base_currency;
  return answered(
    `${asset.code} ${asset.details.name} is ${statusNames[asset.status] ?? asset.status}: cost ${amount(c, asset.cost)}, net book value ${amount(c, asset.net_book_value)}.`,
    [assetEvidence(asset, `${asset.category_name} · ${statusNames[asset.status] ?? asset.status}`)],
  );
}

function overviewAnswer(detail: Detail, options: Options | undefined, today: string): AssistantAnswer {
  const { asset, valuation, events } = detail;
  const c = asset.base_currency;
  const status = statusNames[asset.status] ?? asset.status;
  const inService = ["active", "fully_depreciated"].includes(asset.status);
  const parts: string[] = [
    `${asset.code} ${asset.details.name} (${asset.category_name}) is ${status}${inService ? ` since ${readableDate(asset.in_service_date)}` : ""}.`,
  ];
  const values = [
    `cost ${amount(c, asset.cost)}`,
    `accumulated depreciation ${amount(c, asset.accumulated_depreciation)}`,
    ...(isZero(asset.impairment) ? [] : [`impairment ${amount(c, asset.impairment)}`]),
    `net book value ${amount(c, asset.net_book_value)}`,
  ];
  parts.push(
    `${capital(list(values))}${asset.last_depreciation_end ? `, with depreciation posted to ${readableDate(asset.last_depreciation_end)}` : inService ? ", with no depreciation posted yet" : ""}.`,
  );
  parts.push(
    `It is depreciated ${methods[asset.method] ?? asset.method}${asset.method === "straight_line" ? ` over ${plural(asset.useful_life_months, "month")}` : ` at ${asset.annual_rate_percent}% a year`}${isZero(asset.residual_value) ? "" : ` to a residual value of ${amount(c, asset.residual_value)}`}, from ${readableDate(asset.depreciation_start)}.`,
  );
  if (valuation && inService) {
    const unposted = valuation.unposted_accrual;
    parts.push(
      `${isZero(unposted) ? `Nothing more has accrued since the last posting` : `To ${readableDate(today)} a further ${amount(c, unposted)} has accrued but isn't posted yet`}, so its book value today is ${amount(c, valuation.projected_net_book_value)}; its useful life ends on ${readableDate(valuation.useful_life_end)} (${plural(Math.round(valuation.remaining_life_days / 30.44), "month")} left).`,
    );
  }
  const assigned = assignmentOf(asset, options);
  parts.push(
    assigned.length ? `Assigned to: ${list(assigned)}.` : "It isn't assigned to a location, department or custodian.",
  );
  if (asset.supplier_name || asset.purchase_reference)
    parts.push(
      `Bought${asset.supplier_name ? ` from ${asset.supplier_name}` : ""}${asset.purchase_reference ? ` on ${asset.purchase_reference}` : ""}.`,
    );
  if (asset.details.verification_due)
    parts.push(`Next verification due ${readableDate(asset.details.verification_due)}.`);
  if (asset.details.warranty_end) parts.push(`Warranty to ${readableDate(asset.details.warranty_end)}.`);
  const open = events.filter((event) => ["draft", "submitted", "approved"].includes(event.state));
  if (open.length)
    parts.push(
      `Not posted yet: ${list(open.slice(0, 4).map((event) => `${event.code} ${eventNames[event.type] ?? event.type} (${stateNames[event.state]})`))}.`,
    );
  const next = nextSteps(asset.status, asset.code);
  if (next) parts.push(next);
  return answered(parts.join(" "), [
    assetEvidence(
      asset,
      `${asset.category_name} · ${capital(status)} · Cost ${amount(c, asset.cost)} · NBV ${amount(c, asset.net_book_value)}`,
    ),
  ]);
}

function nextSteps(status: string, code: string) {
  if (status === "draft") return `It is a draft: ask "submit asset ${code}" to send it for approval.`;
  if (status === "submitted") return "Another user with Fixed Assets approval approves it next.";
  if (status === "approved")
    return `Once its in-service date has come, another user activates it ("activate asset ${code}").`;
  return "";
}

function scheduleAnswer(detail: Detail, today: string): AssistantAnswer {
  const { asset, schedule } = detail;
  const c = asset.base_currency;
  const coming = schedule.rows.filter((row) => !row.posted);
  if (!schedule.rows.length)
    return answered(
      `${asset.code} ${asset.details.name} has no depreciation schedule yet: it is ${statusNames[asset.status] ?? asset.status}.`,
      [assetEvidence(asset, `${asset.category_name} · ${statusNames[asset.status] ?? asset.status}`)],
    );
  const rows = (coming.length ? coming : schedule.rows.slice(-12)).slice(0, 12);
  const left = coming.reduce((total, row) => total + Number(row.amount), 0);
  const summary = coming.length
    ? `${asset.code} ${asset.details.name}: ${plural(coming.length, "period")} of depreciation still to post, ${amount(c, left.toFixed(asset.decimal_places))} in all, ending on ${readableDate(coming.at(-1)!.end)}. The next ${plural(rows.length, "period")} are below.`
    : `${asset.code} ${asset.details.name} is fully depreciated in its schedule: nothing is left to post (as of ${readableDate(today)}).`;
  return answered(summary, [assetEvidence(asset, `${asset.category_name} · NBV ${amount(c, asset.net_book_value)}`)], {
    table: {
      caption: `Depreciation schedule of ${asset.code} (${c})`,
      columns: ["Period", "Depreciation", "Accumulated", "Net book value", "Posted"],
      rows: rows.map((row) => [
        `${readableDate(row.start)} – ${readableDate(row.end)}`,
        money(row.amount),
        money(row.accumulated_depreciation),
        money(row.net_book_value),
        row.posted ? "Yes" : "No",
      ]),
    },
    has_more: coming.length > rows.length,
  });
}

function historyAnswer(detail: Detail): AssistantAnswer {
  const { asset, events } = detail;
  if (!events.length)
    return answered(
      `${asset.code} ${asset.details.name} has no transfers, maintenance, verifications, impairments or disposals recorded.`,
      [assetEvidence(asset, `${asset.category_name} · ${statusNames[asset.status] ?? asset.status}`)],
    );
  return answered(
    `${asset.code} ${asset.details.name} has ${plural(events.length, "event")}, the newest first.`,
    events.slice(0, shown).map((event) => eventEvidence(event, asset.base_currency)),
    { has_more: events.length > shown },
  );
}

// ——— Events ———

function eventSummary(event: AssetEvent, currency: string) {
  const input = event.input as Record<string, unknown>;
  const preview = event.preview;
  switch (event.type) {
    case "disposal": {
      const gain = preview.gain;
      return `${input.kind === "sale" ? `sold for ${amount(currency, String(input.proceeds ?? "0"))}` : "scrapped"}, carrying amount ${amount(currency, preview.carrying)}, ${isZero(gain) ? "no gain or loss" : `${gain.startsWith("-") ? "loss" : "gain"} of ${amount(currency, gain)}`}`;
    }
    case "impairment":
      return `written down to ${amount(currency, String(input.recoverable_amount ?? "0"))} (loss ${amount(currency, preview.amount)})`;
    case "maintenance":
      return `${String(input.maintenance_type ?? "maintenance")}${input.treatment === "capital_improvement" ? " (added to cost)" : ""}, ${amount(currency, String(input.cost ?? "0"))}`;
    case "verification":
      return `found ${String(input.result ?? "").replace(/_/g, " ")}, condition ${String(input.condition ?? "")}`;
    case "transfer":
      return "assignment changed";
    default:
      return isZero(preview.amount) ? "" : amount(currency, preview.amount);
  }
}
function eventEvidence(event: AssetEvent, currency: string): AssistantEvidence {
  return {
    source: "asset",
    record_id: event.asset_id,
    label: event.code,
    detail: [
      capital(eventNames[event.type] ?? event.type),
      event.asset_code,
      readableDate(event.date),
      capital(stateNames[event.state] ?? event.state),
      eventSummary(event, currency),
    ]
      .filter(Boolean)
      .join(" · ")
      .slice(0, 500),
  };
}

/** Every event, a page at a time, the newest first (at most 1,000). */
async function allEvents(
  assets: Assets,
  context: BankingActorContext,
  company: string,
  filter: { event_type?: EventType | undefined; event_from?: string; event_to?: string } = {},
) {
  const events: AssetEvent[] = [];
  for (let offset = 0; offset < 1000; offset += 100) {
    const page = await assets.workspace(
      context,
      assetQuerySchema.parse({ company_id: company, limit: 100, offset, ...filter }),
    );
    events.push(...page.events);
    if (page.events.length < 100) break;
  }
  return events;
}

async function eventAnswer(
  assets: Assets,
  context: BankingActorContext,
  company: string,
  code: string,
): Promise<AssistantAnswer> {
  const event = (await allEvents(assets, context, company)).find((entry) => entry.code === code);
  if (!event) return help(`I couldn't find an asset event ${code} in this company. Ask "asset events" to see them.`);
  const asset = await findAsset(assets, context, company, event.asset_code);
  const currency = asset?.base_currency ?? "";
  const input = event.input as Record<string, unknown>;
  const parts = [
    `${event.code} is a ${eventNames[event.type] ?? event.type} of ${event.asset_code}${asset ? ` ${asset.details.name}` : ""} dated ${readableDate(event.date)}: ${eventSummary(event, currency)}.`,
    `It is ${stateNames[event.state] ?? event.state}${event.journal_reference ? `, journal ${event.journal_reference}` : ""}.`,
  ];
  if (typeof input.reason === "string" && input.reason) parts.push(`Reason: ${input.reason.replace(/\.$/, "")}.`);
  if (event.state === "draft") parts.push(`Next: submit it for approval ("submit asset event ${event.code}").`);
  if (event.state === "submitted") parts.push("Another user with Fixed Assets approval approves or rejects it next.");
  if (event.state === "approved") parts.push(`Next: post it ("post asset event ${event.code}").`);
  return answered(parts.join(" "), [eventEvidence(event, currency)]);
}

async function eventsAnswer(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  type: EventType | undefined,
  states: string[],
  period: string | undefined,
  today: string,
): Promise<AssistantAnswer> {
  const assets = sources.assets!;
  const window = period ? await windowOf(sources, context, company, period, today) : undefined;
  if (period && !window)
    return help(`I couldn't read "${period}" as a period. Try "this year", "last month" or "November 2026".`);
  const events = (
    await allEvents(assets, context, company, {
      ...(type ? { event_type: type } : {}),
      ...(window ? { event_from: window.from, event_to: window.to } : {}),
    })
  ).filter((event) => !states.length || states.includes(event.state));
  const base = (await assets.repository?.options(context, company).catch(() => undefined))?.base_currency ?? "";
  const [one, many] = type ? eventNouns[type] : ["asset event", "asset events"];
  const [which, after] = stateWords(states);
  const when = window
    ? ` ${window.label.toLowerCase().startsWith("period") ? `from ${readableDate(window.from)} to ${readableDate(window.to)}` : `in ${window.label.toLowerCase()}`}`
    : "";
  if (!events.length) return answered(`There are no ${which}${many}${after}${when}.`);
  const parts = [
    `${capital(plural(events.length, `${which}${one}`, `${which}${many}`))}${after}${when}, the newest first.`,
  ];
  if (type === "disposal") {
    const posted = events.filter((event) => event.state === "posted");
    const gain = posted.reduce((total, event) => total + Number(event.preview.gain), 0);
    const carrying = posted.reduce((total, event) => total + Number(event.preview.carrying), 0);
    const proceeds = posted.reduce(
      (total, event) => total + Number((event.input as { proceeds?: string }).proceeds ?? 0),
      0,
    );
    if (posted.length)
      parts.push(
        `Posted disposals: carrying amount ${amount(base, carrying.toFixed(2))}, proceeds ${amount(base, proceeds.toFixed(2))}, net ${gain < 0 ? "loss" : "gain"} ${amount(base, Math.abs(gain).toFixed(2))}.`,
      );
  }
  return answered(
    parts.join(" "),
    events.slice(0, shown).map((event) => eventEvidence(event, base)),
    { has_more: events.length > shown },
  );
}

async function windowOf(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  phrase: string,
  today: string,
) {
  const text = phrase
    .trim()
    .toLowerCase()
    .replace(/^(?:for|in|during|over|of|from) (?:the )?/, "");
  const parsed = parsePeriod(text);
  if (parsed) return resolvePeriod(fiscalReports(sources), context, company, parsed, today);
  const date = periodDate(text, today);
  if (!date) return undefined;
  const start = `${date.slice(0, 7)}-01`;
  const end = new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)), 0)).toISOString().slice(0, 10);
  return { from: start, to: end, label: monthName(start) };
}

// ——— Depreciation runs ———

async function allRuns(assets: Assets, context: BankingActorContext, company: string, until?: (run: Run) => boolean) {
  const runs: Run[] = [];
  for (let offset = 0; offset < 2000; offset += 100) {
    const page = await assets.workspace(context, assetQuerySchema.parse({ company_id: company, limit: 100, offset }));
    runs.push(...page.runs);
    if (page.runs.length < 100 || (until && page.runs.some(until))) break;
  }
  return runs;
}
const assetsIn = (run: Run) => run.details.filter((detail) => !detail.skip_reason).length;
function runEvidence(run: Run, currency: string): AssistantEvidence {
  return {
    source: "asset-depreciation-run",
    record_id: run.id,
    label: run.code,
    detail: [
      monthName(run.start),
      capital(stateNames[run.state] ?? run.state),
      amount(currency, run.total),
      plural(assetsIn(run), "asset"),
      run.journal_reference ? `journal ${run.journal_reference}` : "",
    ]
      .filter(Boolean)
      .join(" · "),
  };
}
async function baseCurrency(assets: Assets, context: BankingActorContext, company: string) {
  return (await assets.repository?.options(context, company).catch(() => undefined))?.base_currency ?? "";
}

async function runAnswer(
  assets: Assets,
  context: BankingActorContext,
  company: string,
  code: string,
): Promise<AssistantAnswer> {
  const run = (await allRuns(assets, context, company, (entry) => entry.code === code)).find(
    (entry) => entry.code === code,
  );
  if (!run)
    return help(`I couldn't find a depreciation run ${code} in this company. Ask "depreciation runs" to see them.`);
  const currency = await baseCurrency(assets, context, company);
  const skipped = run.details.filter((detail) => detail.skip_reason);
  const parts = [
    `${run.code} depreciates ${monthName(run.start)} (${readableDate(run.start)} to ${readableDate(run.end)}): ${amount(currency, run.total)} for ${plural(assetsIn(run), "asset")}.`,
    `It is ${stateNames[run.state] ?? run.state}${run.journal_reference ? `, journal ${run.journal_reference}` : ""}${run.reversal_journal_reference ? `, reversed by ${run.reversal_journal_reference}` : ""}.`,
  ];
  if (skipped.length)
    parts.push(
      `${plural(skipped.length, "asset")} ${skipped.length === 1 ? "was" : "were"} skipped: ${list(skipped.slice(0, 3).map((detail) => `${detail.code} (${detail.skip_reason})`))}${skipped.length > 3 ? " and others" : ""}.`,
    );
  if (run.state === "draft") parts.push(`Next: submit it ("submit depreciation run ${run.code}").`);
  if (run.state === "submitted") parts.push("Another user with Fixed Assets approval approves or rejects it next.");
  if (run.state === "approved")
    parts.push(`Next: post it once ${monthName(run.start)} has ended ("post depreciation run ${run.code}").`);
  const largest = run.details
    .filter((detail) => !detail.skip_reason)
    .sort((a, b) => Number(b.amount) - Number(a.amount))
    .slice(0, 6);
  return answered(parts.join(" "), [runEvidence(run, currency)], {
    ...(largest.length
      ? {
          table: {
            caption: `${run.code}: depreciation per asset (${currency})`,
            columns: ["Asset", "Depreciation", "Book value before", "Book value after"],
            rows: largest.map((detail) => [
              detail.code,
              money(detail.amount),
              money(detail.opening_carrying),
              money(detail.closing_carrying),
            ]),
          },
          has_more: assetsIn(run) > largest.length,
        }
      : {}),
  });
}

async function runsAnswer(
  assets: Assets,
  context: BankingActorContext,
  company: string,
  states: string[],
  latest: boolean,
): Promise<AssistantAnswer> {
  const runs = await allRuns(assets, context, company);
  const currency = await baseCurrency(assets, context, company);
  if (!runs.length)
    return answered(
      'No depreciation has been run in this company yet. Ask "run depreciation for <month>" to prepare one.',
    );
  if (latest) {
    const month = runs[0]!.start;
    const same = runs.filter((run) => run.start === month);
    const posted = same.filter((run) => run.state === "posted");
    const total = posted.reduce((sum, run) => sum + Number(run.total), 0);
    return answered(
      `The latest depreciation is for ${monthName(month)}: ${plural(same.length, "run")}, ${posted.length === same.length ? "all posted" : `${posted.length} posted`}, ${amount(currency, total.toFixed(2))} posted for ${plural(
        posted.reduce((sum, run) => sum + assetsIn(run), 0),
        "asset",
      )}.`,
      same.slice(0, shown).map((run) => runEvidence(run, currency)),
      { has_more: same.length > shown },
    );
  }
  const matching = runs.filter((run) => !states.length || states.includes(run.state));
  const [which, after] = stateWords(states);
  if (!matching.length) return answered(`There are no ${which}depreciation runs${after} in this company.`);
  const months = new Set(matching.map((run) => run.start)).size;
  return answered(
    `${capital(plural(matching.length, `${which}depreciation run`))}${after} across ${plural(months, "month")}, the newest first.`,
    matching.slice(0, shown).map((run) => runEvidence(run, currency)),
    { has_more: matching.length > shown },
  );
}

async function monthAnswer(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  phrase: string,
  today: string,
): Promise<AssistantAnswer> {
  const assets = sources.assets!;
  const window = await windowOf(sources, context, company, phrase, today);
  if (!window) return help(`I couldn't read "${phrase}" as a period. Try "November 2026" or "last month".`);
  const runs = (await allRuns(assets, context, company, (run) => run.end < window.from)).filter(
    (run) => run.start >= `${window.from.slice(0, 7)}-01` && run.start <= window.to,
  );
  const currency = await baseCurrency(assets, context, company);
  const posted = runs.filter((run) => run.state === "posted");
  const open = runs.filter((run) => ["draft", "submitted", "approved"].includes(run.state));
  const total = posted.reduce((sum, run) => sum + Number(run.total), 0);
  const months = [...new Set(posted.map((run) => run.start))].sort();
  const span =
    window.from.slice(0, 7) === window.to.slice(0, 7)
      ? monthName(window.from)
      : `${readableDate(window.from)} to ${readableDate(window.to)}`;
  const parts: string[] = [];
  if (posted.length)
    parts.push(
      `Depreciation posted for ${span}: ${amount(currency, total.toFixed(2))} in ${plural(posted.length, "run")}${months.length > 1 ? ` over ${plural(months.length, "month")}` : ""}.`,
    );
  else parts.push(`No depreciation has been posted for ${span}.`);
  if (open.length)
    parts.push(
      `Not posted yet: ${list(open.slice(0, 5).map((run) => `${run.code} (${stateNames[run.state]}, ${amount(currency, run.total)})`))}${open.length > 5 ? " and others" : ""}.`,
    );
  // The current month: what is still to run.
  if (window.to >= `${today.slice(0, 7)}-01` && sources.assetReports?.assistantDue) {
    const due = await sources.assetReports.assistantDue(context, company, "depreciation", 1);
    if (due.total)
      parts.push(
        `${plural(due.total, "asset")} in service ${due.total === 1 ? "is" : "are"} not depreciated for ${monthName(today)} yet; a month's run can be prepared now and posted once the month has ended.`,
      );
  }
  const shownRuns = [...open, ...posted].slice(0, shown);
  return answered(
    parts.join(" "),
    shownRuns.map((run) => runEvidence(run, currency)),
    {
      has_more: runs.length > shownRuns.length,
      ...(months.length > 1
        ? {
            table: {
              caption: `Depreciation posted by month (${currency})`,
              columns: ["Month", "Runs", "Assets", "Depreciation"],
              rows: months.slice(-24).map((month) => {
                const of = posted.filter((run) => run.start === month);
                return [
                  monthName(month),
                  String(of.length),
                  String(of.reduce((sum, run) => sum + assetsIn(run), 0)),
                  money(of.reduce((sum, run) => sum + Number(run.total), 0).toFixed(2)),
                ];
              }),
              total: ["Total", String(posted.length), "", money(total.toFixed(2))],
            },
          }
        : {}),
    },
  );
}

// ——— Due lists ———

async function dueAnswer(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  due: DueKind,
  today: string,
): Promise<AssistantAnswer | undefined> {
  const reports = sources.assetReports;
  if (!reports?.assistantDue) return undefined;
  const found = await reports.assistantDue(context, company, due, shown);
  const none: Record<DueKind, string> = {
    verification: "No asset in service is due for physical verification.",
    warranty: "No asset in service has a warranty ending in the next 30 days.",
    depreciation: `Every asset in service is depreciated to the end of last month, and ${monthName(today)} isn't due yet.`,
    maintenance: "No asset is in maintenance or past its next maintenance date.",
  };
  if (!found.total) return answered(none[due]);
  const say: Record<DueKind, string> = {
    verification: `${plural(found.total, "asset")} ${found.total === 1 ? "is" : "are"} due for physical verification.`,
    warranty: `${plural(found.total, "asset")} ${found.total === 1 ? "has" : "have"} a warranty ending in the next 30 days.`,
    depreciation: `${plural(found.total, "asset")} in service ${found.total === 1 ? "is" : "are"} not depreciated for ${monthName(today)} yet (depreciation is posted to the date shown). A month's run can be prepared now and posted once the month has ended: ask "run depreciation for ${monthName(today)}".`,
    maintenance: `${plural(found.total, "asset")} ${found.total === 1 ? "is" : "are"} in maintenance or past ${found.total === 1 ? "its" : "their"} next maintenance date.`,
  };
  const detailOf = (item: (typeof found.items)[number]) => {
    switch (due) {
      case "verification":
        return item.date ? `Due ${readableDate(item.date)}` : "Due";
      case "warranty":
        return `Warranty ends ${item.date ? readableDate(item.date) : "—"}${item.detail ? ` · ${item.detail}` : ""}`;
      case "depreciation":
        return item.date
          ? `Depreciated to ${readableDate(item.date)}`
          : `Not depreciated yet (from ${readableDate(item.detail ?? "")})`;
      case "maintenance":
        return `${item.detail === "in_progress" ? "In progress" : "Next maintenance"}${item.date ? ` · ${readableDate(item.date)}` : ""}`;
    }
  };
  return answered(
    say[due],
    found.items.map((item) => ({
      source: "asset" as const,
      record_id: item.id,
      label: item.code,
      detail: `${item.name} · ${detailOf(item)}`.slice(0, 500),
    })),
    { has_more: found.total > found.items.length },
  );
}

// ——— What is waiting ———

async function approvalsAnswer(
  assets: Assets,
  context: BankingActorContext,
  company: string,
): Promise<AssistantAnswer> {
  const waiting = await Promise.all(
    (["submitted", "approved", "draft"] as const).map((status) =>
      assets.workspace(context, assetQuerySchema.parse({ company_id: company, status, limit: 20 })),
    ),
  );
  const [submitted, approved, drafts] = waiting.map((page) => page!.assets);
  const events = (await allEvents(assets, context, company)).filter((event) =>
    ["draft", "submitted", "approved"].includes(event.state),
  );
  const runs = (await allRuns(assets, context, company)).filter((run) =>
    ["draft", "submitted", "approved"].includes(run.state),
  );
  const currency = await baseCurrency(assets, context, company);
  const parts: string[] = [];
  const count = (n: number, one: string, many?: string) => (n ? plural(n, one, many) : "");
  const byState = (state: string) => events.filter((event) => event.state === state).length;
  const runsIn = (state: string) => runs.filter((run) => run.state === state).length;
  const waitingParts = [
    count(submitted!.total, "asset", "assets"),
    count(byState("submitted"), "lifecycle event", "lifecycle events"),
    count(runsIn("submitted"), "depreciation run", "depreciation runs"),
  ].filter(Boolean);
  const nextParts = [
    count(approved!.total, "approved asset to activate", "approved assets to activate"),
    count(byState("approved"), "approved event to post", "approved events to post"),
    count(runsIn("approved"), "approved depreciation run to post", "approved depreciation runs to post"),
  ].filter(Boolean);
  const draftParts = [
    count(drafts!.total, "asset", "assets"),
    count(byState("draft"), "event", "events"),
    count(runsIn("draft"), "depreciation run", "depreciation runs"),
  ].filter(Boolean);
  parts.push(
    waitingParts.length
      ? `Waiting for approval: ${list(waitingParts)}. Another user with Fixed Assets approval approves them: the maker never approves their own.`
      : "Nothing in Fixed Assets is waiting for approval.",
  );
  if (nextParts.length) parts.push(`Approved, with one more step: ${list(nextParts)}.`);
  if (draftParts.length) parts.push(`Drafts not submitted yet: ${list(draftParts)}.`);
  const evidence: AssistantEvidence[] = [
    ...[...submitted!.items, ...approved!.items, ...drafts!.items].map((asset) =>
      assetEvidence(
        asset,
        `${asset.details.name} · ${capital(statusNames[asset.status] ?? asset.status)} · Cost ${amount(asset.base_currency, asset.cost)}`,
      ),
    ),
    ...events.map((event) => eventEvidence(event, currency)),
    ...runs.map((run) => runEvidence(run, currency)),
  ];
  return answered(parts.join(" "), evidence.slice(0, shown), { has_more: evidence.length > shown });
}

// ——— Register vs ledger ———

async function reconciliationAnswer(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
): Promise<AssistantAnswer | undefined> {
  const dashboard = sources.assetReports?.dashboard;
  if (!dashboard) return undefined;
  const result = await dashboard.call(sources.assetReports, context, assetQuerySchema.parse({ company_id: company }));
  const rows = result.reconciliation;
  if (!rows.length)
    return answered("There are no asset or accumulated depreciation accounts in the register to compare yet.");
  const off = rows.filter((row) => !isZero(row.difference));
  const currency = await baseCurrency(sources.assets!, context, company);
  const role = (value: string) => (value === "asset" ? "Cost" : "Accumulated depreciation");
  // Posted amounts on an asset account not registered as an asset (or capitalised) yet explain a cost difference.
  const unregistered = off.some((row) => row.role === "asset")
    ? (
        (await sources
          .assets!.repository?.sources(context, assetQuerySchema.parse({ company_id: company, limit: 100 }))
          .catch(() => undefined)) ?? { items: [] }
      ).items.filter((line) => Number(line.available) > 0)
    : [];
  const explained = off
    .filter((row) => row.role === "asset")
    .flatMap((row) => {
      const lines = unregistered.filter((line) => line.account_id === row.account_id);
      return lines.length
        ? [
            `${amount(currency, lines.reduce((total, line) => total + Number(line.available), 0).toFixed(2))} posted to ${row.account_name} on ${list(lines.slice(0, 3).map((line) => line.reference))} ${lines.length === 1 ? "is" : "are"} not registered as an asset or capitalised yet`,
          ]
        : [];
    });
  return answered(
    off.length
      ? `The asset register and the general ledger differ on ${plural(off.length, "account")}: ${list(off.slice(0, 4).map((row) => `${row.account_name} (${role(row.role).toLowerCase()}) by ${amount(currency, row.difference)}`))}. ${explained.length ? `${capital(list(explained))}; registering or capitalising ${explained.length === 1 && !/ and /.test(explained[0]!) ? "it" : "them"} clears the difference. ` : ""}Any other difference means something was posted to the account outside Fixed Assets; open the account's ledger to find it.`
      : `The asset register agrees with the general ledger on all ${plural(rows.length, "account")} (cost and accumulated depreciation, posted entries).`,
    [],
    {
      table: {
        caption: `Fixed asset register vs general ledger (${currency})`,
        columns: ["Account", "Role", "Register", "Ledger", "Difference"],
        rows: rows
          .slice(0, 50)
          .map((row) => [
            row.account_name,
            role(row.role),
            money(row.register_balance.replace(/^-/, "")),
            money(row.gl_balance.replace(/^-/, "")),
            isZero(row.difference)
              ? "0"
              : `${row.difference.startsWith("-") ? "−" : ""}${money(row.difference.replace(/^-/, ""))}`,
          ]),
      },
    },
  );
}

// ——— Categories and policies ———

async function categoryAnswer(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  target: string | undefined,
  policy: boolean,
): Promise<AssistantAnswer | undefined> {
  const options = await sources.assets!.repository?.options(context, company);
  if (!options) return undefined;
  const wanted = target
    ?.toLowerCase()
    .replace(/^(?:the |our )/, "")
    .replace(/ (?:category|class|assets?)$/, "");
  const describe = (category: Options["categories"][number]) =>
    `${methods[category.method] ?? category.method}${category.method === "straight_line" ? ` over ${plural(category.useful_life_months, "month")}` : ` at ${category.annual_rate_percent}% a year`}, residual ${category.residual_percent}%, ${category.convention === "full_month" ? "full months" : "actual days"}`;
  const evidence = (category: Options["categories"][number]): AssistantEvidence => ({
    source: "asset-category",
    record_id: category.id,
    label: category.code,
    detail: `${category.name} · ${category.active ? "Active" : "Inactive"} · ${describe(category)}`,
  });
  const company_policy = options.company_policy;
  const companyLine = company_policy
    ? `The company-wide policy is ${methods[company_policy.method]} over ${plural(company_policy.useful_life_months, "month")}, residual ${company_policy.residual_percent}%, starting ${company_policy.start_rule === "next_month" ? "the month after it is available for use" : "when it is available for use"}${company_policy.allow_category_overrides ? "; categories may set their own" : ""}.`
    : "There is no company-wide depreciation policy: each category sets its own.";
  if (wanted && !/^(?:company|company-wide|default|the company)$/.test(wanted)) {
    const match = options.categories.filter(
      (category) =>
        category.code.toLowerCase() === wanted ||
        category.name.toLowerCase() === wanted ||
        category.name.toLowerCase().includes(wanted),
    );
    if (match.length !== 1) {
      if (target && /^fac-\d+$/i.test(target))
        return help(`I couldn't find an asset category ${target.toUpperCase()}. Ask "asset categories" to see them.`);
      return match.length
        ? help(`Several asset categories match "${target}": ${list(match.map((category) => category.name))}. Name one.`)
        : undefined;
    }
    const category = match[0]!;
    const register = await sources.assetReports?.assistantRegister?.(context, company, {
      category_id: category.id,
      limit: 1,
    });
    const totals = register?.currencies[0];
    return answered(
      `${category.name} (${category.code}) is ${category.active ? "active" : "inactive"}: depreciated ${describe(category)}${category.capitalization_threshold && !isZero(category.capitalization_threshold) ? `; items under ${amount(options.base_currency, category.capitalization_threshold)} aren't capitalised` : ""}. New assets are numbered ${category.numbering_prefix}-.${totals ? ` In service: ${plural(totals.count, "asset")}, cost ${amount(totals.currency, totals.cost)}, net book value ${amount(totals.currency, totals.net_book_value)}.` : " No asset of it is in service."}`,
      [evidence(category)],
    );
  }
  if (!options.categories.length) return answered(`There are no asset categories yet. ${companyLine}`);
  return answered(
    `${capital(plural(options.categories.length, "asset category", "asset categories"))}${policy ? " and their depreciation policies" : ""}. ${companyLine}`,
    options.categories.slice(0, shown).map(evidence),
    { has_more: options.categories.length > shown },
  );
}

// ——— The register ———

async function registerAnswer(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  asked: Extract<Kind, { kind: "register" }>,
): Promise<AssistantAnswer | undefined> {
  const reports = sources.assetReports;
  if (!reports?.assistantRegister) return undefined;
  let category: { id: string; name: string } | undefined;
  if (asked.category) {
    const options = await sources.assets!.repository?.options(context, company);
    const wanted = asked.category.toLowerCase();
    const match = (options?.categories ?? []).filter(
      (entry) =>
        entry.name.toLowerCase() === wanted ||
        entry.code.toLowerCase() === wanted ||
        entry.name.toLowerCase().includes(wanted),
    );
    if (match.length !== 1) return undefined;
    category = match[0]!;
  }
  const register = await reports.assistantRegister(context, company, {
    group: asked.group,
    category_id: category?.id,
    limit: asked.top ?? 10,
  });
  const scope = category ? ` in ${category.name}` : "";
  const pending = register.pending.length
    ? ` Not in service yet, and not counted: ${list(register.pending.map((row) => `${plural(row.count, `${pendingNames[row.status] ?? row.status} asset`)} costing ${amount(row.currency, row.cost)}`))}.`
    : "";
  if (!register.currencies.length) return answered(`No fixed asset${scope} is in service yet.${pending}`);
  const totals = register.currencies.map(
    (row) =>
      `${plural(row.count, "asset")} costing ${amount(row.currency, row.cost)}, accumulated depreciation ${amount(row.currency, row.accumulated_depreciation)}${isZero(row.impairment) ? "" : `, impairment ${amount(row.currency, row.impairment)}`}, net book value ${amount(row.currency, row.net_book_value)}`,
  );
  const evidence = register.top.map((asset) => ({
    source: "asset" as const,
    record_id: asset.id,
    label: asset.code,
    detail: `${asset.name} · Cost ${amount(asset.currency, asset.cost)} · NBV ${amount(asset.currency, asset.net_book_value)}`,
  }));
  if (asked.top)
    return answered(
      `The ${plural(register.top.length, "asset")} in service with the highest net book value${scope}, the largest first.`,
      evidence,
    );
  const summary = `In service${scope}: ${list(totals)}.${pending}`;
  if (!asked.group) return answered(`${summary} The largest by net book value are below.`, evidence);
  const groups = register.groups;
  const currencies = new Set(groups.map((row) => row.currency));
  const single = currencies.size <= 1;
  const currency = [...currencies][0] ?? "";
  const assigned = groups.filter((row) => row.id !== "unassigned");
  const note =
    asked.group !== "category" && asked.group !== "acquisition_month" && !assigned.length
      ? ` No asset in service has a ${groupNames[asked.group]} assigned yet.`
      : "";
  return answered(`${summary}${note}`, [], {
    table: {
      caption: `Fixed assets in service by ${groupNames[asked.group]}${single ? ` (${currency})` : ""}`,
      columns: [capital(groupNames[asked.group]), "Assets", "Cost", "Accumulated depreciation", "Net book value"],
      rows: groups
        .slice(0, 50)
        .map((row) => [
          asked.group === "acquisition_month" ? monthName(`${row.id}-01`) : row.label,
          String(row.count),
          `${single ? "" : `${row.currency} `}${money(row.cost)}`,
          `${single ? "" : `${row.currency} `}${money(row.accumulated_depreciation)}`,
          `${single ? "" : `${row.currency} `}${money(row.net_book_value)}`,
        ]),
      ...(single && register.currencies[0]
        ? {
            total: [
              "Total",
              String(register.currencies[0].count),
              money(register.currencies[0].cost),
              money(register.currencies[0].accumulated_depreciation),
              money(register.currencies[0].net_book_value),
            ],
          }
        : {}),
    },
    has_more: groups.length > 50,
  });
}
