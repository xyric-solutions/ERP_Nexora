import { randomUUID } from "node:crypto";
import {
  budgetMoneySchema,
  budgetQuerySchema,
  budgetRequestActionSchema,
  budgetRequestInputSchema,
  decimal,
  decimalText,
  type BudgetDetail,
  type BudgetRequest,
} from "@nexora/contracts";
import { z } from "zod";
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
  type ActionTarget,
  type FieldValues,
  type ReadBack,
} from "./fields.js";

/**
 * Budget requests (assistant plan, Phase BU, BU4), through Budget's own governance:
 * - A transfer between two allocations of an approved baseline or revision (budget.transfer.create),
 *   approved by another user with budget.transfer.approve. Budget re-checks on approval that the
 *   source still has the amount available and that both months are open and haven't ended, so those
 *   are checked here first.
 * - Closing what is left of a purchase order's budget commitment (budget.plan.submit), approved by
 *   another user with budget.commitment.close, effective today.
 * - Approving or rejecting a request (never by whoever raised it). An exception is raised from the
 *   purchase order that exceeds a budget under approval-mode control: said plainly.
 */

type Budget = NonNullable<ActionContext["sources"]["budget"]>;
const budget = (action: ActionContext) => action.sources.budget as Budget;
const query = (action: ActionContext, extra: Record<string, unknown> = {}) =>
  budgetQuerySchema.parse({ company_id: action.company, limit: 100, ...extra });
const big = (value: string) => decimal(value, 8, true);
const monthLabel = (date: string) => readableDate(date).replace(/^\d+ /, "");
const kindNames: Record<BudgetRequest["kind"], string> = {
  transfer: "budget transfer",
  exception: "budget exception",
  closure: "commitment closure",
};
const requestStates: Record<string, string> = {
  submitted: "Waiting for approval",
  approved: "Approved",
  rejected: "Rejected",
};
const approvePermission: Record<BudgetRequest["kind"], string> = {
  transfer: "budget.transfer.approve",
  exception: "budget.exception.approve",
  closure: "budget.commitment.close",
};

async function detailOf(action: ActionContext, id: string) {
  return budget(action).records.detail(action.context, action.company, id);
}
async function periodsOf(action: ActionContext) {
  return (await budget(action).records.options(action.context, query(action, { limit: 1 }))).periods;
}

// ——— a budget transfer ———

/** Approved baselines and revisions with a month left that is open and hasn't ended: money moves only within those. */
async function transferVersions(action: ActionContext, search: string) {
  const { versions } = await budget(action).records.directory(action.context, query(action, { state: "approved" }));
  const [periods, today] = await Promise.all([periodsOf(action), companyToday(action)]);
  const movable = new Set(
    periods.filter((period) => period.status === "open" && period.end >= today).map((period) => period.id),
  );
  const open = [];
  for (const version of versions.filter((row) => ["baseline", "revision"].includes(row.kind)).slice(0, 20)) {
    const detail = await detailOf(action, version.id);
    if (detail.lines.some((line) => line.allocations.some((allocation) => movable.has(allocation.period_id))))
      open.push(version);
  }
  const wanted = search
    .trim()
    .toLowerCase()
    .replace(/^(?:the|our) /, "")
    .replace(/\bbudget\b/g, "")
    .trim();
  return open
    .filter(
      (version) =>
        !wanted || version.plan_code.toLowerCase() === wanted || version.plan_name.toLowerCase().includes(wanted),
    )
    .map((version) => ({
      value: version.id,
      code: version.plan_code,
      name: version.plan_name,
      label: `${version.plan_code} v${version.number} · ${version.plan_name}`,
    }));
}

/** One line of the chosen version by its account's code or name. */
function lineField(key: "from_line_id" | "to_line_id", label: string, prompt: string): ActionField {
  return recordField(
    key,
    label,
    prompt,
    async (action, search, scope) => {
      const id = valueOf(scope.values, "version_id");
      if (!id) return [];
      const detail = await detailOf(action, id);
      const wanted = search.trim().toLowerCase();
      return detail.lines
        .filter(
          (line) =>
            !wanted ||
            line.account_code === wanted ||
            line.account_name.toLowerCase() === wanted ||
            line.account_name.toLowerCase().includes(wanted),
        )
        .map((line) => ({
          value: line.id,
          code: line.account_code,
          name: line.account_name,
          label: `${line.account_code} ${line.account_name}`,
        }));
    },
    { noun: "budget line" },
  );
}

/** A month of that line that is open and hasn't ended: Budget moves money only between those. */
function monthField(key: "from_period_id" | "to_period_id", label: string, line: string): ActionField {
  const months = async (action: ActionContext, values: FieldValues) => {
    const id = valueOf(values, "version_id");
    const lineId = valueOf(values, line);
    if (!id || !lineId) return [];
    const [detail, periods, today] = await Promise.all([detailOf(action, id), periodsOf(action), companyToday(action)]);
    const allocated = new Set(detail.lines.find((row) => row.id === lineId)?.allocations.map((a) => a.period_id));
    return periods
      .filter((period) => allocated.has(period.id) && period.status === "open" && period.end >= today)
      .map((period) => ({ value: period.id, label: monthLabel(period.start) }));
  };
  const field = choiceField(
    key,
    label,
    key === "from_period_id" ? "Which month is it taken from?" : "Which month does it go to?",
    (action, scope) => months(action, scope.values),
  );
  return {
    ...field,
    async parse(text, action, scope) {
      const options = await months(action, scope.values);
      const wanted = text.trim().toLowerCase();
      // "Dec 2026", "December", "dec": the month by its label or the first letters of its name.
      const month = wanted.split(" ")[0]!.slice(0, 3);
      const match =
        options.find((option) => option.value === text.trim() || option.label.toLowerCase() === wanted) ??
        (month.length === 3 ? options.find((option) => option.label.toLowerCase().startsWith(month)) : undefined);
      if (match) return { value: match.value, display: match.label };
      return {
        error: options.length
          ? `Choose one of: ${options.map((option) => option.label).join(", ")}.`
          : "This line has no month left that is open and hasn't ended: Budget moves money only between those. A past month is changed by a new revision.",
      };
    },
  };
}

const reasonText = z.string().trim().min(3).max(2000);
const reasonField = (prompt: string): ActionField =>
  textField("reason", "Reason", prompt, reasonText, {
    required: true,
    hint: "Give a reason of 3 to 2,000 characters.",
  });

/** What the source allocation still has available, read from Budget's own report. */
async function availableIn(action: ActionContext, values: FieldValues) {
  const version = valueOf(values, "version_id");
  const line = valueOf(values, "from_line_id");
  const period = valueOf(values, "from_period_id");
  if (!version || !line || !period || !budget(action).reporting) return undefined;
  const report = await budget(action).reporting!.report(
    action.context,
    query(action, { version_id: version, period_id: period }),
  );
  const row = report.rows.find((entry) => entry.id === `${line}:${period}`);
  return row ? { available: big(row.available), currency: report.currency } : undefined;
}

export const budgetTransferCreate: ActionDefinition = {
  id: "budget-request.transfer",
  mode: "create",
  record: "budget-request",
  noun: "budget transfer",
  label: "New budget transfer",
  permissions: ["budget.plan.read", "budget.transfer.create"],
  available: (sources) => Boolean(sources.budget?.governance && sources.budget.records),
  async prepare(action) {
    if ((await transferVersions(action, "")).length) return undefined;
    const { versions } = await budget(action).records.directory(action.context, query(action, { state: "approved" }));
    const approved = versions.filter((version) => ["baseline", "revision"].includes(version.kind));
    return {
      status: "help",
      message: approved.length
        ? `No approved budget has a month left that is open and hasn't ended, and Budget moves money only between such months: ${approved
            .map((version) => version.plan_code)
            .join(
              ", ",
            )} cover only months that have ended. A past month is changed by a new revision (ask "revise ${approved[0]!.plan_code}").`
        : 'There is no approved budget to move money within yet. A budget is approved first (ask "budgets waiting for approval").',
      links: [],
    };
  },
  fields: [
    recordField(
      "version_id",
      "Budget",
      "Which approved budget is the money moved within? Name it by its code, such as BGT-001.",
      (action, search) => transferVersions(action, search),
      { noun: "approved budget", sends: "request.version_id" },
    ),
    { ...lineField("from_line_id", "From", "Which account is the money taken from?"), sends: "request.from_line_id" },
    { ...monthField("from_period_id", "From month", "from_line_id"), sends: "request.from_period_id" },
    { ...lineField("to_line_id", "To", "Which account receives it?"), sends: "request.to_line_id" },
    { ...monthField("to_period_id", "To month", "to_line_id"), sends: "request.to_period_id" },
    {
      ...amountField(
        "amount",
        "Amount",
        "How much is moved?",
        budgetMoneySchema.refine((value) => /[1-9]/.test(value), "Enter a positive amount."),
      ),
      sends: "request.amount",
    },
    reasonField("Why is it moved?"),
  ],
  form: {
    schema: budgetRequestInputSchema,
    variant: "transfer",
    set: {
      company_id: "The company in use.",
      "request.kind": "transfer: money moved between two lines or months of one approved budget.",
    },
  },
  problem(values) {
    if (
      valueOf(values, "from_line_id") &&
      valueOf(values, "from_line_id") === valueOf(values, "to_line_id") &&
      valueOf(values, "from_period_id") === valueOf(values, "to_period_id")
    )
      return "The money must go to a different account or month than it comes from.";
    return undefined;
  },
  async preview(action, values) {
    const amount = valueOf(values, "amount");
    const source = await availableIn(action, values);
    if (!amount || !source) return {};
    if (source.available < decimal(amount, 8))
      return {
        problem: `Only ${source.currency} ${money(decimalText(source.available < 0n ? 0n : source.available, 8))} is available in ${values.from_line_id?.display ?? "that line"} for ${values.from_period_id?.display ?? "that month"}, after its spending and purchase commitments.`,
      };
    return {
      rows: [
        {
          field: "Available to move",
          value: `${source.currency} ${money(decimalText(source.available, 8))} in ${values.from_line_id?.display} for ${values.from_period_id?.display}`,
        },
      ],
    };
  },
  async execute(action, values, key) {
    const saved = await budget(action).governance.request(
      action.context,
      budgetRequestInputSchema.parse({
        company_id: action.company,
        request: {
          kind: "transfer",
          version_id: values.version_id!.value,
          from_line_id: values.from_line_id!.value,
          from_period_id: values.from_period_id!.value,
          to_line_id: values.to_line_id!.value,
          to_period_id: values.to_period_id!.value,
          amount: values.amount!.value,
        },
        reason: values.reason!.value,
      }),
      key,
      randomUUID(),
    );
    return { id: saved.id };
  },
  readBack: requestReadBack,
  expect: () => ({ state: "submitted" }),
  notice:
    "A transfer is raised for approval: nothing moves until another user with budget transfer approval approves it, and Budget checks again then that the money is still available.",
  nextStep: "Next step: another user with budget transfer approval approves or rejects it.",
};

// ——— closing a purchase commitment ———

/** Open commitments (approved purchase orders not yet billed) by the order's code or the account. */
async function openCommitments(action: ActionContext, search: string) {
  const reporting = budget(action).reporting;
  if (!reporting) return [];
  const today = await companyToday(action);
  const { versions } = await budget(action).records.directory(action.context, query(action));
  // Commitments belong to the fiscal year: one report of any version of each year has them all.
  const years = [...new Map(versions.map((version) => [version.fiscal_calendar_id, version])).values()];
  const wanted = search.trim().toLowerCase();
  const found = [];
  for (const version of years.slice(0, 6)) {
    for (let offset = 0; offset < 1000; offset += 100) {
      const report = await reporting.report(
        action.context,
        query(action, { version_id: version.id, as_of: today, offset }),
      );
      found.push(
        ...report.commitments.filter(
          (row) =>
            big(row.remaining) > 0n &&
            (!wanted ||
              row.source_code.toLowerCase() === wanted ||
              row.account_name.toLowerCase().includes(wanted) ||
              row.account_code === wanted),
        ),
      );
      if (offset + 100 >= report.commitment_total) break;
    }
  }
  return [...new Map(found.map((row) => [row.id, row])).values()].map((row) => ({
    value: row.id,
    code: row.source_code,
    name: `${row.account_code} ${row.account_name}`,
    label: `${row.source_code} · ${row.account_code} ${row.account_name} · open ${row.currency} ${money(row.remaining)}`,
    meta: { remaining: row.remaining, source: row.source_code },
  }));
}

export const budgetClosureCreate: ActionDefinition = {
  id: "budget-request.closure",
  mode: "create",
  record: "budget-request",
  noun: "commitment closure",
  label: "Close a purchase commitment",
  permissions: ["budget.plan.read", "budget.report.read", "budget.plan.submit"],
  available: (sources) => Boolean(sources.budget?.governance && sources.budget.reporting),
  fields: [
    recordField(
      "commitment_id",
      "Commitment",
      "Which purchase order's commitment is closed? Name the order, such as PO-001.",
      (action, search) => openCommitments(action, search),
      { noun: "open commitment", sends: "request.commitment_id" },
    ),
    reasonField("Why is it closed (for example, the rest of the order won't be delivered)?"),
  ],
  form: {
    schema: budgetRequestInputSchema,
    variant: "closure",
    set: {
      company_id: "The company in use.",
      "request.kind": "closure: what is left of a purchase commitment is released.",
      "request.effective_date": "Today (Budget closes a commitment only on the day it is approved).",
    },
  },
  async execute(action, values, key) {
    const saved = await budget(action).governance.request(
      action.context,
      budgetRequestInputSchema.parse({
        company_id: action.company,
        request: {
          kind: "closure",
          commitment_id: values.commitment_id!.value,
          effective_date: await companyToday(action),
        },
        reason: values.reason!.value,
      }),
      key,
      randomUUID(),
    );
    return { id: saved.id };
  },
  readBack: requestReadBack,
  expect: () => ({ state: "submitted" }),
  notice:
    "Closing releases what is left of the commitment back to the budget once another user with commitment closure approval approves it, on the same day (Budget dates the closure today).",
  nextStep: "Next step: another user with budget.commitment.close approves it today.",
};

// ——— approving or rejecting a request ———

async function findRequest(action: ActionContext, code: string) {
  const wanted = code.trim().toUpperCase();
  for (let offset = 0; offset < 1000; offset += 100) {
    const directory = await budget(action).records.directory(action.context, query(action, { offset }));
    const found = directory.requests.find((request) => request.code.toUpperCase() === wanted);
    if (found) return found;
    if (offset + 100 >= directory.request_total) break;
  }
  return undefined;
}

async function describeRequest(action: ActionContext, request: BudgetRequest) {
  const p = request.payload;
  if (p.kind === "transfer") {
    const [detail, periods]: [BudgetDetail, Awaited<ReturnType<typeof periodsOf>>] = await Promise.all([
      detailOf(action, p.version_id),
      periodsOf(action),
    ]);
    const line = (id: string) => detail.lines.find((row) => row.id === id);
    const month = (id: string) => {
      const period = periods.find((row) => row.id === id);
      return period ? monthLabel(period.start) : "a month";
    };
    const from = line(p.from_line_id);
    const to = line(p.to_line_id);
    return `${detail.record.currency} ${money(p.amount)} from ${from ? `${from.account_code} ${from.account_name}` : "a line"} (${month(p.from_period_id)}) to ${to ? `${to.account_code} ${to.account_name}` : "a line"} (${month(p.to_period_id)}) in ${detail.record.plan_code}`;
  }
  if (p.kind === "closure") return `the open commitment, effective ${readableDate(p.effective_date)}`;
  return "a purchase over budget";
}

async function requestReadBack(action: ActionContext, id: string): Promise<ReadBack | undefined> {
  const { requests } = await budget(action).records.directory(action.context, query(action));
  const request = requests.find((row) => row.id === id);
  if (!request) return undefined;
  const state = requestStates[request.state] ?? request.state;
  const what = await describeRequest(action, request);
  return {
    name: `${kindNames[request.kind]} ${request.code} (${state.toLowerCase()}): ${what}`,
    evidence: {
      source: "budget-version",
      record_id: request.payload.kind === "transfer" ? request.payload.version_id : request.id,
      label: request.code,
      detail: `${capital(kindNames[request.kind])} · ${state} · ${what}`,
    },
    facts: { state: request.state, maker: request.created_by, kind: request.kind },
    ...(request.state === "submitted"
      ? { note: `It is waiting for another user with ${approvePermission[request.kind]} to approve or reject it.` }
      : {}),
  };
}
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function requestTarget(request: BudgetRequest, what: string): ActionTarget {
  return {
    id: request.id,
    code: request.code,
    name: `${kindNames[request.kind]} ${request.code}`,
    version: request.version,
    state: request.state,
    record: request,
    values: {},
    facts: [
      { field: "Request", value: `${request.code} · ${capital(kindNames[request.kind])}` },
      { field: "What", value: what },
      { field: "Reason", value: request.reason || "—" },
      { field: "State", value: requestStates[request.state] ?? request.state },
    ],
  };
}

type Decision = "approve" | "reject";
function requestStep(step: Decision): ActionDefinition {
  return {
    id: `budget-request.${step}`,
    mode: "step",
    record: "budget-request",
    noun: "budget request",
    label: step === "approve" ? "Approve" : "Reject",
    done: step === "approve" ? "Approved" : "Rejected",
    verbs: step === "approve" ? ["approve"] : ["reject", "decline"],
    from: ["submitted"],
    example: "BTR-001",
    permissions: ["budget.plan.read"],
    available: (sources) => Boolean(sources.budget?.governance && sources.budget.records),
    fields:
      step === "approve"
        ? [
            {
              ...textField("reason", "Approval note", "Any approval note? Skip if none.", z.string().trim().max(2000)),
              skipped: "None given",
            },
          ]
        : [reasonField("Why is it rejected?")],
    notice:
      step === "approve"
        ? "Approving a transfer moves the money between the two allocations; approving a closure releases what is left of the commitment. Budget checks again first."
        : "Rejecting is final: a new request is raised if it is still needed.",
    fresh: true,
    offer: (facts, action) =>
      facts.maker !== action.context.actor.userId &&
      action.context.actor.permissions.includes(approvePermission[(facts.kind ?? "transfer") as BudgetRequest["kind"]]),
    async load(action, identifier) {
      const request = await findRequest(action, identifier);
      return request ? requestTarget(request, await describeRequest(action, request)) : undefined;
    },
    missing: (identifier) =>
      `I couldn't find a budget request "${identifier.trim()}". Ask "budget requests" to see them; they are numbered BTR- (transfers), BEX- (exceptions) and BCL- (commitment closures).`,
    stateLabel: (state) => `is ${(requestStates[state] ?? state).toLowerCase()}`,
    async ready(action, target) {
      const request = target.record as BudgetRequest;
      const permission = approvePermission[request.kind];
      if (request.created_by === action.context.actor.userId)
        return `You raised ${request.code}, so another user with ${permission} must ${step} it (Budget's maker-checker rule).`;
      if (!action.context.actor.permissions.includes(permission))
        return `Deciding a ${kindNames[request.kind]} needs ${permission}, which you don't have in this company.`;
      if (
        step === "approve" &&
        request.payload.kind === "closure" &&
        request.payload.effective_date !== (await companyToday(action))
      )
        return `${request.code} closes the commitment on ${readableDate(request.payload.effective_date)}, and Budget approves a closure only on that day. Reject it and raise a new one today.`;
      return undefined;
    },
    async execute(action, values, key, target) {
      const request = (await findRequest(action, target!.code!))!;
      const reason = valueOf(values, "reason")?.trim();
      await budget(action).governance.requestAction(
        action.context,
        request.id,
        budgetRequestActionSchema.parse({
          company_id: action.company,
          expected_version: request.version,
          action: step,
          reason:
            reason && reason.length >= 3
              ? reason
              : step === "approve"
                ? "Approved through the Nexora assistant."
                : "Rejected through the Nexora assistant.",
        }),
        key,
        randomUUID(),
      );
      return { id: request.id };
    },
    readBack: requestReadBack,
    expect: () => ({ state: step === "approve" ? "approved" : "rejected" }),
  };
}

export const budgetRequestActions: readonly ActionDefinition[] = [
  budgetTransferCreate,
  budgetClosureCreate,
  requestStep("approve"),
  requestStep("reject"),
];

// ——— matching ———

const lead = String.raw`^(?:please |can you |could you |i want to |i need to |i'd like to |let'?s )?`;
/** "Transfer 50,000 budget from rent to gas", "move budget from vehicle fuel to repairs in BGT-001 for December". */
const transferRequest = new RegExp(
  String.raw`${lead}(?:transfer|move|shift|reallocate|reassign)(?: (?:pkr |rs\.? )?([\d,]+(?:\.\d+)?)(?: (?:pkr|rupees))?)?(?: of)? (?:the )?budget(?: (?:of|worth) (?:pkr |rs\.? )?([\d,]+(?:\.\d+)?))?(?: from (?:the )?(.+?) (?:budget )?to (?:the )?(.+?))?(?: (?:in|within|on) (?:the )?(BGT-\d{1,6}|[a-z][a-z -]{1,40}? budget))?[.!]?$`,
  "i",
);
const transferWords = new RegExp(
  String.raw`${lead}(?:request|raise|create|make|start|add) (?:a |an )?(?:new )?budget transfer(?: request)?[.!]?$`,
  "i",
);
const closureRequest = new RegExp(
  String.raw`${lead}(?:close|release|cancel|end) (?:the )?(?:budget )?commitments?(?: (?:on|of|for|against) (?:purchase order )?(PO-[\w-]+))?[.!]?$|${lead}(?:request|raise) (?:a |an )?(?:commitment )?closure(?: (?:for|of|on) (PO-[\w-]+))?[.!]?$`,
  "i",
);
const exceptionRequest = new RegExp(
  String.raw`${lead}(?:request|raise|create|make|add|approve) (?:a |an )?(?:new )?budget exception\b`,
  "i",
);
const decideRequest = new RegExp(
  String.raw`${lead}(approve|reject|decline) (?:the )?(?:budget (?:transfer|exception|request) |commitment closure |request )?((?:BTR|BEX|BCL)-\d{1,6})(?:,? (?:because|as|since|reason:?) (.+))?[.!]?$`,
  "i",
);

export function matchBudgetRequest(
  question: string,
): { definition: ActionDefinition; request: ActionRequest } | { message: string } | undefined {
  const text = question.trim().replace(/\s+/g, " ");
  let match = decideRequest.exec(text);
  if (match) {
    const step = /^approve$/i.test(match[1]!) ? "approve" : "reject";
    return {
      definition: budgetRequestActions.find((action) => action.id === `budget-request.${step}`)!,
      request: { identifier: match[2]!.toUpperCase(), ...(match[3] ? { fields: { reason: match[3] } } : {}) },
    };
  }
  if (exceptionRequest.test(text))
    return {
      message:
        'A budget exception is raised from a purchase order that goes over budget while budget control is in approval mode, on the order\'s budget check in Purchases; it is then approved by a user with budget.exception.approve. Ask "budget control policy" to see whether control is on.',
    };
  match = closureRequest.exec(text);
  if (match) {
    const order = match[1] ?? match[2];
    return {
      definition: budgetClosureCreate,
      request: { fields: order ? { commitment_id: order.toUpperCase() } : {} },
    };
  }
  if (transferWords.test(text)) return { definition: budgetTransferCreate, request: { fields: {} } };
  match = transferRequest.exec(text);
  if (match) {
    const [, amount, amountAfter, from, to, plan] = match;
    const fields: Record<string, string> = {};
    if (plan) fields.version_id = plan;
    if (from) fields.from_line_id = from;
    if (to) fields.to_line_id = to;
    if (amount ?? amountAfter) fields.amount = (amount ?? amountAfter)!.replace(/,/g, "");
    return { definition: budgetTransferCreate, request: { fields } };
  }
  return undefined;
}
