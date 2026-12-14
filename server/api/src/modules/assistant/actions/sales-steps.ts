import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  salesActionSchema,
  salesDocumentInputSchema,
  salesLineInputSchema,
  salesLookupQuerySchema,
  salesQuerySchema,
  salesSourcePrepareSchema,
  salesStockPrepareSchema,
  stockActionSchema,
  subledgerActionSchema,
  subledgerQuerySchema,
  type SalesDetail,
  type SalesDocument,
  type SalesKind,
  type assistantSourceSchema,
} from "@nexora/contracts";
import {
  companyToday,
  dateField,
  money,
  readableDate,
  recordField,
  textField,
  valueOf,
  type ActionContext,
  type ActionDefinition,
  type ActionField,
  type ActionTarget,
  type ReadBack,
} from "./fields.js";

/**
 * Phase S (S1): the commercial steps on every sales document, exactly as the Sales screen
 * offers them and the sales module enforces them.
 *
 * - Quotations and recurring templates may name an independent reviewer: submit → the
 *   reviewer approves or rejects (maker-checker; the reviewer is named when anyone else asks).
 * - Orders, deliveries, invoices, returns and credit notes have no reviewer in Sales: their
 *   creator confirms them ("Confirm order"). Posting them is a separate, approved step in
 *   Stock or Finance (S2).
 * - Revise (reset to draft), cancel, and pause or resume a recurring template.
 *
 * S2: posting an approved document. Invoices and credit notes: prepare accounting (Finance's
 * receivable draft, ARI-/ARC-) → submit → another user approves or rejects → post. Deliveries and
 * returns: prepare the stock movement (Stock's draft, STK-) → submit → another user approves or
 * rejects → another user posts; the draft can be cancelled. Finance and Stock name no approver:
 * any other user with the approve permission decides, never whoever prepared it.
 *
 * Every rule is the module's own; the assistant explains a refusal before asking anything
 * where the record already shows it (not the creator, not the reviewer, something made from
 * it, posted stock or accounting).
 */
type Source = z.infer<typeof assistantSourceSchema>;
export type SalesStepKind = SalesKind;
type Act = "submit" | "approve" | "reject" | "revise" | "cancel" | "pause" | "resume";

export const salesKinds: Record<
  SalesStepKind,
  { noun: string; prefix: string; record: Source; reviewed: boolean; approve: string }
> = {
  quotation: { noun: "quotation", prefix: "QTN", record: "quotation", reviewed: true, approve: "Approve" },
  order: { noun: "sales order", prefix: "SO", record: "sales-order", reviewed: false, approve: "Confirm order" },
  delivery: { noun: "delivery", prefix: "DLV", record: "sales-delivery", reviewed: false, approve: "Confirm delivery" },
  invoice: { noun: "sales invoice", prefix: "INV", record: "sales-invoice", reviewed: false, approve: "Approve" },
  return: { noun: "sales return", prefix: "SR", record: "sales-return", reviewed: false, approve: "Confirm return" },
  credit: { noun: "credit note", prefix: "SCN", record: "sales-credit", reviewed: false, approve: "Approve" },
  recurring: { noun: "recurring bill", prefix: "RB", record: "recurring-bill", reviewed: true, approve: "Approve" },
};
export const salesKindOfPrefix = (code: string): SalesStepKind | undefined =>
  (Object.keys(salesKinds) as SalesStepKind[]).find(
    (kind) => salesKinds[kind].prefix === code.split("-")[0]!.toUpperCase(),
  );

const stateWords: Record<string, string> = {
  draft: "a draft",
  submitted: "waiting for its reviewer",
  approved: "approved",
  rejected: "rejected",
  cancelled: "cancelled",
};
const outcomes: Record<Act, string> = {
  submit: "submitted",
  approve: "approved",
  reject: "rejected",
  revise: "draft",
  cancel: "cancelled",
  pause: "approved",
  resume: "approved",
};
const defaultReasons: Partial<Record<Act, string>> = {
  submit: "Submitted for approval from the Nexora assistant.",
  approve: "Approved from the Nexora assistant.",
  revise: "Reset to draft for changes from the Nexora assistant.",
  pause: "Paused from the Nexora assistant.",
  resume: "Resumed from the Nexora assistant.",
};

const sales = (action: ActionContext) => action.sources.sales!;
const reasonText = z.string().trim().max(500);
const reasonField = (prompt: string, required: boolean): ActionField => ({
  ...textField("reason", "Reason", prompt, required ? reasonText.min(3) : reasonText, {
    required,
    hint: required ? "Give a reason of 3 to 500 characters." : "Keep the note to 500 characters.",
  }),
  ...(required ? {} : { skipped: "None given" }),
});

/** One document by its code (exactly), with what was made from it. */
export async function findSalesDocument(
  action: ActionContext,
  kind: SalesStepKind,
  identifier: string,
): Promise<SalesDetail | undefined> {
  const code = identifier.trim().toUpperCase();
  const found = await sales(action).list!(
    action.context,
    salesQuerySchema.parse({ company_id: action.company, kind, search: code, limit: 5 }),
    code.toLowerCase(),
  );
  const match = found.items.filter((item) => item.code.toUpperCase() === code);
  return match.length === 1 ? await sales(action).get(action.context, action.company, match[0]!.id) : undefined;
}

/** Documents made from this one that still stand (Sales refuses to correct or cancel it while they do). */
const downstream = (detail: SalesDetail) =>
  detail.linked.filter((item) => item.id !== detail.record.source_id && item.state !== "cancelled");
const listed = (items: SalesDetail["linked"]) =>
  items
    .slice(0, 4)
    .map((item) => `${item.code} (${item.state})`)
    .join(", ") + (items.length > 4 ? ` and ${items.length - 4} more` : "");

/** What the current user may do to it, as the Sales screen works it out. */
export function salesAllowed(record: SalesDocument, action: ActionContext): (Act | PostAct)[] {
  const permissions = action.context.actor.permissions;
  const me = action.context.actor.userId;
  const maker = record.maker_id === me && permissions.includes("sales.document.create");
  const reviewer = record.approver_id === me && permissions.includes("sales.document.approve");
  const reviewed = salesKinds[record.kind]?.reviewed ?? false;
  const allowed: (Act | PostAct)[] = [];
  if (maker && reviewed && ["draft", "rejected"].includes(record.state)) allowed.push("submit");
  if ((record.state === "submitted" && reviewer) || (record.state === "draft" && !record.approver_id && maker))
    allowed.push("approve");
  if (record.state === "submitted" && reviewer) allowed.push("reject");
  if (
    maker &&
    (["submitted", "rejected"].includes(record.state) ||
      (record.state === "approved" && ["quotation", "recurring"].includes(record.kind)))
  )
    allowed.push("revise");
  if (maker && record.state === "approved" && record.kind === "recurring" && record.recurrence)
    allowed.push(record.recurrence.enabled ? "pause" : "resume");
  if (maker && record.state !== "cancelled") allowed.push("cancel");
  return allowed;
}

// ——— S2: posting through Finance (invoices, credit notes) and Stock (deliveries, returns) ———

type PostAct = "prepare" | "submit-posting" | "approve-posting" | "reject-posting" | "post" | "cancel-posting";
type Side = "finance" | "stock";
export const postingSide = (kind: SalesStepKind): Side | undefined =>
  kind === "invoice" || kind === "credit" ? "finance" : kind === "delivery" || kind === "return" ? "stock" : undefined;
const sideWords: Record<Side, { thing: string; permission: string; screen: string; prepare: string; submit: string }> =
  {
    finance: {
      thing: "accounting",
      permission: "finance.subledger",
      screen: "Finance",
      prepare: "prepare accounting for",
      submit: "submit accounting for",
    },
    stock: {
      thing: "stock movement",
      permission: "inventory.stock",
      screen: "Stock",
      prepare: "prepare the stock movement for",
      submit: "submit the stock movement for",
    },
  };
/** The accounting operation or stock movement made from a sales document. */
interface Posting {
  id: string;
  code: string;
  state: string;
  version: number;
  maker_id: string;
  approver_id: string | null;
}
type PostingTarget = SalesDetail & { posting?: Posting | null | undefined };
const has = (action: ActionContext, permission: string) => action.context.actor.permissions.includes(permission);

/** Its accounting or stock movement as Finance or Stock hold it: undefined when none, null when it can't be read. */
async function postingOf(action: ActionContext, record: SalesDocument): Promise<Posting | null | undefined> {
  const side = postingSide(record.kind);
  try {
    if (side === "finance" && record.financial_operation_id) {
      if (!action.sources.subledger) return null;
      const workspace = await action.sources.subledger.workspace(
        action.context,
        subledgerQuerySchema.parse({
          company_id: action.company,
          as_of: await companyToday(action),
          sales_document_id: record.id,
          limit: 5,
        }),
      );
      const found = workspace.operations.find((item) => item.id === record.financial_operation_id);
      return found
        ? {
            id: found.id,
            code: found.code,
            state: found.state,
            version: found.version,
            maker_id: found.maker_id,
            approver_id: found.approver_id,
          }
        : null;
    }
    if (side === "stock" && record.stock_operation_id) {
      if (!action.sources.stock) return null;
      const found = await action.sources.stock.get(action.context, action.company, record.stock_operation_id);
      return {
        id: found.id,
        code: found.code,
        state: found.state,
        version: found.version,
        maker_id: found.maker_id,
        approver_id: found.approver_id,
      };
    }
  } catch {
    return null;
  }
  return undefined;
}

/** The posting steps the current user may take now, by Finance's and Stock's rules. */
export function postingAllowed(record: SalesDocument, posting: Posting | null | undefined, action: ActionContext) {
  const side = postingSide(record.kind);
  if (!side || record.state !== "approved") return [];
  const permission = sideWords[side].permission;
  const allowed: PostAct[] = [];
  const prepared = side === "finance" ? record.financial_operation_id : record.stock_operation_id;
  if (!prepared && has(action, `${permission}.manage`) && has(action, "sales.document.read")) allowed.push("prepare");
  if (!posting) return allowed;
  const mine = posting.maker_id === action.context.actor.userId;
  const draft = ["draft", "rejected"].includes(posting.state);
  if (draft && mine && has(action, `${permission}.manage`)) allowed.push("submit-posting");
  if (posting.state === "submitted" && !mine && has(action, `${permission}.approve`)) allowed.push("approve-posting");
  if (["submitted", "approved"].includes(posting.state) && !mine && has(action, `${permission}.approve`))
    allowed.push("reject-posting");
  if (posting.state === "approved" && has(action, `${permission}.post`) && (side === "finance" || !mine))
    allowed.push("post");
  if (side === "stock" && draft && mine && has(action, `${permission}.manage`)) allowed.push("cancel-posting");
  return allowed;
}

/** Where its posting has got to, and what to ask next. */
function postingStage(record: SalesDocument, posting: Posting | null | undefined): string {
  const side = postingSide(record.kind)!;
  const words = sideWords[side];
  const code = record.code;
  const noun = salesKinds[record.kind].noun;
  const which = posting?.code ? `${words.thing} ${posting.code}` : words.thing;
  switch (record.posting_state) {
    case "unprepared":
      return `${code}'s ${words.thing} isn't prepared yet: ask "${words.prepare} ${noun} ${code}".`;
    case "draft":
    case "rejected":
      return `${code}'s ${which} is ${record.posting_state === "draft" ? "a draft" : "rejected"}: whoever prepared it submits it ("${words.submit} ${code}").`;
    case "submitted":
      return `${code}'s ${which} is waiting for approval by a user other than whoever prepared it, with ${words.permission}.approve.`;
    case "approved":
      return `${code}'s ${which} is approved: ask "post ${code}".`;
    case "posted":
      return `${code} is already posted (${which}).`;
    default:
      return `${code}'s ${which} was reversed.`;
  }
}

/** Why the current user can't take this posting step now (undefined when they can). */
function postingBlocked(act: PostAct, target: PostingTarget, action: ActionContext): string | undefined {
  const record = target.record;
  const posting = target.posting;
  const side = postingSide(record.kind)!;
  const words = sideWords[side];
  const prepared = side === "finance" ? record.financial_operation_id : record.stock_operation_id;
  const need = (permission: string) => (has(action, permission) ? undefined : `It needs the ${permission} permission.`);
  if (act === "prepare")
    return prepared
      ? postingStage(record, posting)
      : (need(`${words.permission}.manage`) ?? need("sales.document.read"));
  if (record.posting_state === "posted" || record.posting_state === "reversed") return postingStage(record, posting);
  if (prepared && posting === null)
    return `I can't read ${record.code}'s ${words.thing}: it needs the ${words.permission}.read permission.`;
  const mine = posting?.maker_id === action.context.actor.userId;
  const independent = (verb: string) =>
    `${posting!.code} needs a different user with ${words.permission}.${verb === "post" ? "post" : "approve"}: nobody ${verb}s the ${words.thing} they prepared (${words.screen}'s maker-checker rule).`;
  switch (act) {
    case "submit-posting":
    case "cancel-posting":
      if (!posting || !["draft", "rejected"].includes(posting.state))
        return act === "cancel-posting" && posting
          ? `Only an unsubmitted stock movement can be cancelled; ${posting.code} is ${posting.state}.`
          : postingStage(record, posting);
      if (!mine)
        return `Only whoever prepared ${posting.code} can ${act === "submit-posting" ? "submit" : "cancel"} it.`;
      return need(`${words.permission}.manage`);
    case "approve-posting":
    case "reject-posting":
      if (!posting || !(posting.state === "submitted" || (act === "reject-posting" && posting.state === "approved")))
        return postingStage(record, posting);
      if (mine) return independent(act === "approve-posting" ? "approve" : "reject");
      return need(`${words.permission}.approve`);
    case "post":
      if (!posting || posting.state !== "approved") return postingStage(record, posting);
      if (side === "stock" && mine) return independent("post");
      return need(`${words.permission}.post`);
  }
}

const amountOf = (record: SalesDocument) => `${record.currency} ${money(record.total_amount)}`;
const partyOf = (record: SalesDocument) =>
  record.customer_name
    ? `${record.customer_code ? `${record.customer_code} · ` : ""}${record.customer_name}`
    : record.kind === "recurring"
      ? `${record.recurring_customers.length} billing customer(s)`
      : "—";

function salesTarget(detail: SalesDetail): ActionTarget {
  const record = detail.record;
  const info = salesKinds[record.kind];
  const facts = [
    { field: capital(info.noun), value: record.code },
    { field: record.kind === "recurring" ? "Customers" : "Customer", value: partyOf(record) },
    { field: "Date", value: readableDate(record.document_date) },
    { field: "Total", value: amountOf(record) },
  ];
  if (record.approver_name) facts.push({ field: "Reviewer", value: record.approver_name });
  if (record.kind === "recurring" && record.recurrence)
    facts.push({
      field: "Billing",
      value: `${capital(record.recurrence.frequency)} from ${readableDate(record.recurrence.start_date)}${
        record.recurrence.enabled ? "" : " (paused)"
      }`,
    });
  facts.push({ field: "Status", value: capital(record.state) });
  return {
    id: record.id,
    code: record.code,
    name: record.customer_name ?? "",
    version: record.version,
    state: record.state,
    record: detail,
    values: {},
    facts,
  };
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** What comes after the commercial approval, said once a document is approved. */
function afterApproval(record: SalesDocument, posting?: Posting | null): string | undefined {
  if (record.state !== "approved") return undefined;
  const code = record.code;
  switch (record.kind) {
    case "quotation":
      return `Next: ask "create a sales order from ${code}".`;
    case "order":
      return `Next: ask "create a delivery from ${code}" or "create an invoice from ${code}".`;
    case "delivery":
    case "return":
      return record.posting_state === "posted" ? "Its stock movement is posted." : postingStage(record, posting);
    case "invoice":
    case "credit":
      return record.posting_state === "posted"
        ? record.kind === "invoice" && record.outstanding !== null
          ? `Its receivable is posted; ${record.currency} ${money(record.outstanding.replace(/^-/, ""))} is outstanding.`
          : "Its receivable is posted."
        : postingStage(record, posting);
    case "recurring":
      return record.recurrence?.enabled
        ? `Invoices are made from it for each billing period (ask "create an invoice from ${code}").`
        : `It is paused: ask "resume recurring bill ${code}" before billing from it.`;
  }
}

async function salesReadBack(action: ActionContext, id: string): Promise<ReadBack | undefined> {
  const detail = await sales(action).get(action.context, action.company, id);
  const record = detail.record;
  const info = salesKinds[record.kind];
  const posting = postingSide(record.kind) && record.state === "approved" ? await postingOf(action, record) : undefined;
  const allowed = [...salesAllowed(record, action), ...postingAllowed(record, posting, action)];
  const waiting =
    record.state === "submitted" && !allowed.includes("approve")
      ? `It is waiting for ${record.approver_name ?? "its named reviewer"} to approve or reject it.`
      : undefined;
  return {
    name: `for ${partyOf(record)} (${record.state}, ${amountOf(record)})`,
    evidence: {
      source: info.record,
      record_id: record.id,
      label: record.code,
      detail: [partyOf(record), amountOf(record), capital(record.state)].join(" · ").slice(0, 500),
    },
    facts: { state: record.state, posting: record.posting_state, allowed: allowed.join(",") },
    ...((waiting ?? afterApproval(record, posting))
      ? { note: [waiting, afterApproval(record, posting)].filter(Boolean).join(" ") }
      : record.readiness.length
        ? { note: `Before it can go ahead: ${record.readiness.join(" ")}` }
        : {}),
  };
}

/** Why the current user can't take this step, from the record as it stands (undefined when they can). */
function blocked(act: Act, detail: SalesDetail, action: ActionContext): string | undefined {
  const record = detail.record;
  const info = salesKinds[record.kind];
  const me = action.context.actor.userId;
  const permissions = action.context.actor.permissions;
  const maker = record.maker_id === me;
  const creatorOnly = `Only ${record.maker_name}, who created ${record.code}, can ${act === "approve" ? "confirm" : act} it.`;
  const missing = (permission: string) => `It needs the ${permission} permission.`;
  switch (act) {
    case "submit":
      if (!info.reviewed)
        return `A ${info.noun} has no reviewer in Sales: its creator confirms it ("${info.approve.toLowerCase()}"), and its posting is approved separately.`;
      if (!maker) return creatorOnly;
      if (!permissions.includes("sales.document.create")) return missing("sales.document.create");
      return undefined;
    case "approve":
    case "reject":
      if (record.state === "submitted") {
        if (record.approver_id !== me)
          return `${record.code} is waiting for ${record.approver_name ?? "its named reviewer"}: only the named reviewer can ${act} it (Sales' maker-checker rule).`;
        if (!permissions.includes("sales.document.approve")) return missing("sales.document.approve");
        return undefined;
      }
      if (act === "reject") return `Only a ${info.noun} waiting for its reviewer can be rejected.`;
      if (record.approver_id)
        return `${record.code} names ${record.approver_name ?? "a reviewer"} as its reviewer: submit it first ("submit ${info.noun} ${record.code}"), then they approve it.`;
      if (!maker) return creatorOnly;
      if (!permissions.includes("sales.document.create")) return missing("sales.document.create");
      return undefined;
    case "revise": {
      if (!maker) return creatorOnly;
      if (record.state === "approved" && !["quotation", "recurring"].includes(record.kind))
        return `An approved ${info.noun} can't go back to draft in Sales. Cancel it instead, once nothing depends on it.`;
      const made = record.kind === "recurring" ? [] : downstream(detail);
      if (record.state === "approved" && made.length)
        return `${listed(made)} ${made.length === 1 ? "was" : "were"} made from ${record.code}: cancel ${made.length === 1 ? "it" : "them"} first.`;
      return undefined;
    }
    case "cancel": {
      if (!maker) return creatorOnly;
      if (record.state !== "approved") return undefined;
      const made = downstream(detail);
      if (made.length)
        return `${listed(made)} ${made.length === 1 ? "was" : "were"} made from ${record.code}: cancel ${made.length === 1 ? "it" : "them"} first.`;
      if (record.stock_operation_id && record.posting_state !== "reversed")
        return `${record.code}'s stock movement is ${record.posting_state}: it must be cancelled or reversed in Stock first.`;
      if (record.financial_operation_id && ["submitted", "approved", "posted"].includes(record.posting_state))
        return `${record.code}'s accounting is ${record.posting_state}: it must be reversed in Finance first.`;
      return undefined;
    }
    case "pause":
    case "resume":
      if (record.kind !== "recurring") return `Only a recurring bill can be ${act}d.`;
      if (!maker) return creatorOnly;
      if (record.state !== "approved") return `Only an approved recurring bill can be ${act}d.`;
      if (record.recurrence?.enabled === (act === "resume"))
        return `${record.code} is already ${act === "resume" ? "running" : "paused"}.`;
      return undefined;
  }
}

/** The document as Sales' editor holds it (every input field), for saving the reviewer before submitting. */
function editable(record: SalesDocument) {
  return salesDocumentInputSchema.strip().parse({
    ...record,
    lines: record.lines.map((line) => salesLineInputSchema.strip().parse(line)),
  });
}

const approverField = recordField(
  "approver_id",
  "Reviewer",
  "Who should review and approve it? Type their name.",
  async (action, search) =>
    (
      await sales(action).lookups(
        action.context,
        salesLookupQuerySchema.parse({ company_id: action.company, kind: "approver", search, limit: 25 }),
      )
    ).items.map((item) => ({ value: item.id, code: item.name, name: item.name, label: item.name })),
  { noun: "reviewer" },
);

function salesStep(
  kind: SalesStepKind,
  act: Act,
  options: {
    label: string;
    done: string;
    verbs: readonly string[];
    from: readonly string[];
    fields: readonly ActionField[];
    manual?: boolean;
    notice?: string | undefined;
    manualHint?: ActionDefinition["manualHint"];
  },
): ActionDefinition {
  const info = salesKinds[kind];
  return {
    id: `${info.record}.${act}`,
    mode: "step",
    record: info.record,
    noun: info.noun,
    label: options.label,
    done: options.done,
    verbs: options.verbs,
    from: options.from,
    example: `${info.prefix}-001`,
    permissions: ["sales.document.read"],
    available: (sources) => Boolean(sources.sales?.action && sources.sales.list),
    fields: options.fields,
    ...(options.manual ? { manual: true } : { offer: (facts) => (facts.allowed ?? "").split(",").includes(act) }),
    ...(options.notice ? { notice: options.notice } : {}),
    ...(options.manualHint ? { manualHint: options.manualHint } : {}),
    load: async (action, identifier) => {
      const detail = await findSalesDocument(action, kind, identifier);
      return detail ? salesTarget(detail) : undefined;
    },
    missing: (identifier) =>
      `I couldn't find a ${info.noun} "${identifier.trim()}". Name it by its code, such as ${info.prefix}-001.`,
    stateLabel: (state) => `is ${stateWords[state] ?? state}`,
    async ready(action, target) {
      return blocked(act, target.record as SalesDetail, action);
    },
    refused(target) {
      const record = (target.record as SalesDetail).record;
      return record.state === "submitted" && record.approver_name
        ? `${record.code} is waiting for ${record.approver_name}, its named reviewer.`
        : undefined;
    },
    async execute(action, values, key, target) {
      const record = (target!.record as SalesDetail).record;
      let version = record.version;
      if (act === "submit") {
        const approver = valueOf(values, "approver_id");
        if (approver && approver !== record.approver_id) {
          const saved = await sales(action).save(
            action.context,
            record.id,
            { ...editable(record), approver_id: approver, expected_version: record.version },
            `${key}-reviewer`,
            randomUUID(),
          );
          version = saved.record.version;
        }
      }
      const reason = valueOf(values, "reason")?.trim() || defaultReasons[act] || "From the Nexora assistant.";
      await sales(action).action!(
        action.context,
        record.id,
        salesActionSchema.parse({ company_id: action.company, expected_version: version, action: act, reason }),
        key,
        randomUUID(),
      );
      return { id: record.id };
    },
    readBack: salesReadBack,
    expect: () => ({ state: outcomes[act] }),
  };
}

function stepsFor(kind: SalesStepKind): ActionDefinition[] {
  const info = salesKinds[kind];
  const steps: ActionDefinition[] = [];
  if (info.reviewed)
    steps.push(
      salesStep(kind, "submit", {
        label: "Submit for approval",
        done: "Submitted",
        verbs: ["submit", "activate", "send"],
        from: ["draft", "rejected"],
        fields: [
          {
            ...approverField,
            // The reviewer already named on the draft is kept unless another is chosen.
            required: true,
          },
        ],
        notice: "Once submitted, the reviewer approves or rejects it; you can't approve your own submission.",
      }),
    );
  steps.push(
    salesStep(kind, "approve", {
      label: info.approve,
      done: info.approve.startsWith("Confirm") ? "Confirmed" : "Approved",
      verbs: ["approve", "confirm"],
      from: ["submitted", "draft"],
      fields: [reasonField("Any note with it? Skip if none.", false)],
      notice:
        kind === "order"
          ? "Confirming makes the order final in Sales: deliveries and invoices are made from it, and it can no longer be edited."
          : kind === "delivery" || kind === "return"
            ? "Confirming doesn't move stock yet: its stock movement is prepared, approved and posted through Stock next."
            : kind === "invoice" || kind === "credit"
              ? "Approving doesn't post it yet: its receivable is prepared, approved and posted through Finance next."
              : undefined,
    }),
  );
  if (info.reviewed)
    steps.push(
      salesStep(kind, "reject", {
        label: "Reject",
        done: "Rejected",
        verbs: ["reject", "decline"],
        from: ["submitted"],
        fields: [reasonField("Why is it rejected?", true)],
      }),
    );
  steps.push(
    salesStep(kind, "revise", {
      label: "Reset to draft",
      done: "Reset to draft",
      verbs: ["revise", "reset", "reopen"],
      from:
        kind === "quotation" || kind === "recurring"
          ? ["submitted", "rejected", "approved"]
          : ["submitted", "rejected"],
      fields: [reasonField("Why does it go back to draft? Skip if you'd rather not say.", false)],
      notice: "It goes back to draft for changes and needs approving again.",
    }),
  );
  if (kind === "recurring")
    steps.push(
      salesStep(kind, "pause", {
        label: "Pause",
        done: "Paused",
        verbs: ["pause", "suspend"],
        from: ["approved"],
        fields: [reasonField("Any note with it? Skip if none.", false)],
        notice: "No invoices are made from it while it is paused.",
      }),
      salesStep(kind, "resume", {
        label: "Resume",
        done: "Resumed",
        verbs: ["resume", "unpause"],
        from: ["approved"],
        fields: [reasonField("Any note with it? Skip if none.", false)],
      }),
    );
  steps.push(
    salesStep(kind, "cancel", {
      label: "Cancel",
      done: "Cancelled",
      verbs: ["cancel", "void"],
      from: ["draft", "submitted", "rejected", "approved"],
      fields: [reasonField("Why is it cancelled?", true)],
      manual: true,
      notice: "Cancelling can't be undone: the document stays on record as cancelled.",
      // Not suggested while the record blocks it (posted stock or accounting, documents made from it).
      manualHint: (code, target, action) =>
        target && action && blocked("cancel", target.record as SalesDetail, action)
          ? ""
          : `To cancel it, ask "cancel ${info.noun} ${code} because …".`,
    }),
  );
  return steps;
}

const postingOutcomes: Record<PostAct, string> = {
  prepare: "draft",
  "submit-posting": "submitted",
  "approve-posting": "approved",
  "reject-posting": "rejected",
  post: "posted",
  "cancel-posting": "unprepared",
};
const postingReasons: Record<PostAct, string> = {
  prepare: "Prepared from the Nexora assistant.",
  "submit-posting": "Submitted for approval from the Nexora assistant.",
  "approve-posting": "Approved from the Nexora assistant.",
  "reject-posting": "Rejected from the Nexora assistant.",
  post: "Posted from the Nexora assistant.",
  "cancel-posting": "Cancelled from the Nexora assistant.",
};

function postingStep(
  kind: SalesStepKind,
  act: PostAct,
  options: { label: string; done: string; verbs: readonly string[]; fields: readonly ActionField[]; notice?: string },
): ActionDefinition {
  const info = salesKinds[kind];
  const side = postingSide(kind)!;
  const words = sideWords[side];
  const permission = `${words.permission}.${
    act === "approve-posting" || act === "reject-posting" ? "approve" : act === "post" ? "post" : "manage"
  }`;
  return {
    id: `${info.record}.${act}`,
    mode: "step",
    record: info.record,
    noun: info.noun,
    label: options.label,
    done: options.done,
    verbs: options.verbs,
    from: ["approved"],
    example: `${info.prefix}-001`,
    permissions: ["sales.document.read", permission],
    available: (sources) =>
      Boolean(
        sources.sales?.list &&
        (side === "finance"
          ? sources.subledger && sources.sales.prepareAccounting
          : sources.stock && sources.sales.prepareStock),
      ),
    fields: options.fields,
    offer: (facts) => (facts.allowed ?? "").split(",").includes(act),
    ...(options.notice ? { notice: options.notice } : {}),
    load: async (action, identifier) => {
      const detail = await findSalesDocument(action, kind, identifier);
      if (!detail) return undefined;
      const posting = await postingOf(action, detail.record);
      const target = salesTarget(detail);
      target.record = { ...detail, posting } satisfies PostingTarget;
      target.facts = [
        ...(target.facts ?? []).filter((fact) => fact.field !== "Status"),
        {
          field: capital(words.thing),
          value: posting ? `${posting.code} · ${capital(posting.state)}` : capital(detail.record.posting_state),
        },
      ];
      return target;
    },
    missing: (identifier) =>
      `I couldn't find a ${info.noun} "${identifier.trim()}". Name it by its code, such as ${info.prefix}-001.`,
    stateLabel: (state) => `is ${stateWords[state] ?? state}`,
    async ready(action, target) {
      return postingBlocked(act, target.record as PostingTarget, action);
    },
    problem(values, target) {
      const record = (target?.record as PostingTarget | undefined)?.record;
      const date = valueOf(values, "date");
      return record && date && date < record.document_date
        ? `The stock can't move before the ${info.noun}'s date, ${readableDate(record.document_date)}.`
        : undefined;
    },
    async execute(action, values, key, target) {
      const { record, posting } = target!.record as PostingTarget;
      const reason = valueOf(values, "reason")?.trim() || postingReasons[act];
      if (act === "prepare") {
        if (side === "finance")
          await sales(action).prepareAccounting!(
            action.context,
            record.id,
            salesSourcePrepareSchema.parse({ company_id: action.company, expected_version: record.version, reason }),
            key,
          );
        else
          await sales(action).prepareStock!(
            action.context,
            record.id,
            salesStockPrepareSchema.parse({
              company_id: action.company,
              expected_version: record.version,
              reason,
              date: valueOf(values, "date") ?? (await companyToday(action)),
            }),
            key,
            randomUUID(),
          );
        return { id: record.id };
      }
      const step = {
        "submit-posting": "submit",
        "approve-posting": "approve",
        "reject-posting": "reject",
        post: "post",
        "cancel-posting": "cancel",
      }[act];
      if (side === "finance")
        await action.sources.subledger!.action(
          action.context,
          posting!.id,
          subledgerActionSchema.parse({
            company_id: action.company,
            expected_version: posting!.version,
            action: step,
            reason,
          }),
          key,
        );
      else
        await action.sources.stock!.action(
          action.context,
          posting!.id,
          stockActionSchema.parse({
            company_id: action.company,
            expected_version: posting!.version,
            action: step,
            reason,
          }),
          key,
          randomUUID(),
        );
      return { id: record.id };
    },
    readBack: salesReadBack,
    expect: () => ({ posting: postingOutcomes[act] }),
  };
}

function postingStepsFor(kind: SalesStepKind): ActionDefinition[] {
  const side = postingSide(kind);
  if (!side) return [];
  const words = sideWords[side];
  const note = reasonField("Any note with it? Skip if none.", false);
  const steps = [
    postingStep(kind, "prepare", {
      label: side === "finance" ? "Prepare accounting" : "Prepare stock movement",
      done: side === "finance" ? "Prepared the accounting of" : "Prepared the stock movement of",
      verbs: [words.prepare],
      fields:
        side === "stock"
          ? [
              dateField("date", "Stock date", "On what date does the stock move? Skip for today.", {
                required: false,
                notFuture: true,
                skipped: "Today",
              }),
              note,
            ]
          : [note],
      notice:
        side === "finance"
          ? "This prepares its receivable as a draft in Finance; nothing is posted yet. It is then submitted, approved by another user and posted."
          : "This prepares its stock movement as a draft in Stock; no stock moves yet. It is then submitted, approved and posted by other users.",
    }),
    postingStep(kind, "submit-posting", {
      label: side === "finance" ? "Submit accounting" : "Submit stock movement",
      done: side === "finance" ? "Submitted the accounting of" : "Submitted the stock movement of",
      verbs: [words.submit],
      fields: [note],
      notice: `Once submitted, a different user with ${words.permission}.approve approves or rejects it; you can't approve what you prepared.`,
    }),
    postingStep(kind, "approve-posting", {
      label: side === "finance" ? "Approve accounting" : "Approve stock movement",
      done: side === "finance" ? "Approved the accounting of" : "Approved the stock movement of",
      verbs: [side === "finance" ? "approve accounting for" : "approve the stock movement for"],
      fields: [note],
    }),
    postingStep(kind, "reject-posting", {
      label: side === "finance" ? "Reject accounting" : "Reject stock movement",
      done: side === "finance" ? "Rejected the accounting of" : "Rejected the stock movement of",
      verbs: [side === "finance" ? "reject accounting for" : "reject the stock movement for"],
      fields: [reasonField("Why is it rejected?", true)],
    }),
    postingStep(kind, "post", {
      label: "Post",
      done: "Posted",
      verbs: ["post"],
      fields: [note],
      notice:
        side === "finance"
          ? "Posting writes its receivable and journal to the ledger; only a reversal undoes it."
          : "Posting moves the stock and its cost to the ledger; only a reversal undoes it.",
    }),
  ];
  if (side === "stock")
    steps.push(
      postingStep(kind, "cancel-posting", {
        label: "Cancel stock movement",
        done: "Cancelled the stock movement of",
        verbs: ["cancel the stock movement for"],
        fields: [reasonField("Why is it cancelled?", true)],
      }),
    );
  return steps;
}

export const salesStepActions: readonly ActionDefinition[] = (Object.keys(salesKinds) as SalesStepKind[]).flatMap(
  (kind) => [...stepsFor(kind), ...postingStepsFor(kind)],
);

// ——— Requests ———

const lead = String.raw`^(?:please |can you |could you |i want to |i need to |i'd like to |let'?s )?`;
const salesWords = String.raw`(?:sales |customer )?(?:quotation|quote|order|delivery|delivery note|invoice|return|credit note|credit memo|recurring bill|recurring invoice|template)`;
const verbs: readonly (readonly [RegExp, Act])[] = [
  [/^(?:submit|activate|send)$/, "submit"],
  [/^(?:approve|confirm)$/, "approve"],
  [/^(?:reject|decline)$/, "reject"],
  [/^(?:revise|reset|reopen|unsubmit)$/, "revise"],
  [/^(?:cancel|void|withdraw|delete|remove)$/, "cancel"],
  [/^(?:pause|suspend|stop)$/, "pause"],
  [/^(?:resume|unpause|restart)$/, "resume"],
];
const salesStepText = new RegExp(
  String.raw`${lead}(submit|activate|send|approve|confirm|reject|decline|revise|reset|reopen|unsubmit|cancel|void|withdraw|delete|remove|pause|suspend|stop|resume|unpause|restart) (?:the )?(?:${salesWords} )?(?:no\.? |number |#)?((?:QTN|SO|DLV|INV|SR|SCN|RB)-\d{3,10})(?: (?:back )?to draft| for approval| now| please)*(?:[,.]? (?:because|as|reason:?|since) (.+?))?[.!?]?$`,
  "i",
);

/**
 * "Approve QTN-001", "confirm sales order SO-014", "submit quotation QTN-009 for approval",
 * "reset INV-012 to draft", "cancel DLV-003 because …", "pause recurring bill RB-001". A
 * message when the step doesn't exist for that kind (a sales order has no reviewer to submit to).
 */
const tail = String.raw`(?:[,.]? (?:because|as|reason:?|since) (.+?))?[.!?]?$`;
const code = String.raw`((?:QTN|SO|DLV|INV|SR|SCN|RB)-\d{3,10})`;
const postingText = new RegExp(
  String.raw`${lead}(prepare|create|submit|send|approve|reject|decline|post|cancel)(?: the)? (accounting|receivable|journal|posting|stock movement|stock accounting|stock) (?:for|of|on) (?:the )?(?:${salesWords} )?(?:no\.? |number |#)?${code}(?: for approval| now| please)*${tail}`,
  "i",
);
const postText = new RegExp(
  String.raw`${lead}post (?:the )?(?:${salesWords} )?(?:no\.? |number |#)?${code}(?: to (?:the )?(?:ledger|accounts|books|stock))?(?: now| please)*${tail}`,
  "i",
);
const postingVerbs: Record<string, PostAct> = {
  prepare: "prepare",
  create: "prepare",
  submit: "submit-posting",
  send: "submit-posting",
  approve: "approve-posting",
  reject: "reject-posting",
  decline: "reject-posting",
  post: "post",
  cancel: "cancel-posting",
};

/** "Prepare accounting for INV-059", "approve the stock movement for DLV-003", "post INV-059" (S2). */
function matchPostingRequest(text: string) {
  const keyed = postingText.exec(text);
  const bare = keyed ? undefined : postText.exec(text);
  if (!keyed && !bare) return undefined;
  const [verb, reference, reason] = keyed ? [keyed[1]!, keyed[3]!, keyed[4]] : ["post", bare![1]!, bare![2]];
  const found = reference.toUpperCase();
  const kind = salesKindOfPrefix(found);
  if (!kind) return undefined;
  const info = salesKinds[kind];
  const side = postingSide(kind);
  if (!side)
    return {
      message: `A ${info.noun} isn't posted itself: ${
        kind === "quotation"
          ? "a sales order is made from it, and that order's deliveries and invoices are posted"
          : kind === "order"
            ? `its deliveries and invoices are (ask "create an invoice from ${found}")`
            : "the invoices made from it are"
      }.`,
    };
  const act = postingVerbs[verb.toLowerCase()]!;
  if (act === "cancel-posting" && side === "finance")
    return {
      message: `Finance has no cancel for a prepared accounting draft: it stays a draft until it is submitted, and a submitted one is rejected by its approver.`,
    };
  const definition = salesStepActions.find((step) => step.id === `${info.record}.${act}`);
  if (!definition) return undefined;
  return {
    definition,
    request: { identifier: found, ...(reason ? { fields: { reason } } : {}) },
  };
}

export function matchSalesStepRequest(
  question: string,
):
  | { definition: ActionDefinition; request: { identifier: string; fields?: Record<string, string> } }
  | { message: string }
  | undefined {
  const text = question.trim().replace(/\s+/g, " ");
  const posting = matchPostingRequest(text);
  if (posting) return posting;
  const match = salesStepText.exec(text);
  if (!match) return undefined;
  const [, verb, code, reason] = match;
  const kind = salesKindOf(code!);
  const act = verbs.find(([pattern]) => pattern.test(verb!.toLowerCase()))?.[1];
  if (!kind || !act) return undefined;
  const info = salesKinds[kind];
  // "Resume SO-001" is carrying on with it (F9); only a recurring bill is resumed as a step.
  if ((act === "resume" || act === "pause") && kind !== "recurring")
    return act === "resume"
      ? undefined
      : {
          message: `Only a recurring bill can be paused. To stop ${code!.toUpperCase()}, ask "cancel ${info.noun} ${code!.toUpperCase()}".`,
        };
  if (act === "submit" && !info.reviewed)
    return {
      message: `A ${info.noun} has no reviewer in Sales: whoever created it confirms it. Ask "${info.approve.toLowerCase()} ${code!.toUpperCase()}"${
        kind === "invoice" || kind === "credit"
          ? "; its accounting is then approved and posted separately in Finance"
          : kind === "delivery" || kind === "return"
            ? "; its stock movement is then approved and posted separately in Stock"
            : ""
      }.`,
    };
  if (act === "reject" && !info.reviewed)
    return {
      message: `A ${info.noun} has no reviewer in Sales, so it can't be rejected. Its creator can cancel it: ask "cancel ${info.noun} ${code!.toUpperCase()} because …".`,
    };
  const definition = salesStepActions.find((step) => step.id === `${info.record}.${act}`);
  if (!definition) return undefined;
  return {
    definition,
    request: {
      identifier: code!.toUpperCase(),
      ...(reason && definition.fields.some((field) => field.key === "reason") ? { fields: { reason } } : {}),
    },
  };
}
const salesKindOf = salesKindOfPrefix;

/** S3 (sales-forms.ts): the editable input, the step target and the shared read-back. */
export { editable as salesEditable, salesTarget as salesStepTarget, salesReadBack as salesDocumentReadBack };
