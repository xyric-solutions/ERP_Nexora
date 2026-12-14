import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  procurementLookupQuerySchema,
  purchaseActionRequestSchema,
  purchaseQuerySchema,
  purchaseTermsSchema,
  savePurchaseInputSchema,
  type PurchaseKind,
  type assistantSourceSchema,
} from "@nexora/contracts";
import {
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
import {
  purchasePostingAllowed,
  purchasePostingOf,
  purchasePostingStage,
  purchasePostingState,
  type PurchasePosting,
} from "./purchase-posting-state.js";

/**
 * Phase P (P1): the approval steps on every purchase document, exactly as Purchases enforces them
 * (procurement/source-repository.ts `action`):
 *
 * - Submit (draft or rejected; procurement.document.submit). A purchase request and a supplier
 *   payment name their approver; an RFQ, order, goods receipt and bill go to the approver of the
 *   request they come from. The approver needs approval access; an approver who made the document
 *   needs self-approval access (procurement.document.self_approve).
 * - Approve or reject (submitted; procurement.document.approve): only the assigned approver, and a
 *   maker only with self-approval access (maker-checker). Approving reserves the budget.
 * - Cancel (draft, rejected or submitted; procurement.document.action). An approved document is
 *   final in Purchases.
 *
 * Every refusal the record already shows is said before anything is asked.
 */
type Source = z.infer<typeof assistantSourceSchema>;
type Document = Awaited<ReturnType<NonNullable<ActionContext["sources"]["purchases"]>["get"]>>;
export type PurchaseStepKind = Exclude<PurchaseKind, "return">;
type Act = "submit" | "approve" | "reject" | "cancel";

export const purchaseKinds: Record<
  PurchaseStepKind,
  { noun: string; prefix: string; record: Source; chooses: boolean; screen: string }
> = {
  request: {
    noun: "purchase request",
    prefix: "PRQ",
    record: "purchase-request",
    chooses: true,
    screen: "Purchase Requests",
  },
  rfq: { noun: "RFQ", prefix: "RFQ", record: "purchase-quotation", chooses: false, screen: "RFQs" },
  order: { noun: "purchase order", prefix: "PO", record: "purchase-order", chooses: false, screen: "Purchase Orders" },
  receipt: { noun: "goods receipt", prefix: "GRN", record: "goods-receipt", chooses: false, screen: "Goods Receipts" },
  bill: { noun: "supplier bill", prefix: "BILL", record: "supplier-bill", chooses: false, screen: "Bills" },
  payment: { noun: "supplier payment", prefix: "PAY", record: "supplier-payment", chooses: true, screen: "Payments" },
  multi_payment: {
    noun: "multi-vendor payment",
    prefix: "MVP",
    record: "multi-supplier-payment",
    chooses: true,
    screen: "Multi-vendor Payments",
  },
};
export const isPurchaseStepDocument = <T extends { kind: PurchaseKind }>(
  record: T,
): record is T & { kind: PurchaseStepKind } => record.kind !== "return";

export const purchaseKindOfPrefix = (code: string): PurchaseStepKind | undefined =>
  (Object.keys(purchaseKinds) as PurchaseStepKind[]).find(
    (kind) => purchaseKinds[kind].prefix === code.split("-")[0]!.toUpperCase(),
  );

const statusWords: Record<string, string> = {
  draft: "Draft",
  submitted: "Waiting for approval",
  approved: "Approved",
  rejected: "Rejected",
  cancelled: "Cancelled",
};
const stateWords: Record<string, string> = {
  draft: "a draft",
  submitted: "waiting for approval",
  approved: "approved",
  rejected: "rejected",
  cancelled: "cancelled",
};
const outcomes: Record<Act, string> = {
  submit: "submitted",
  approve: "approved",
  reject: "rejected",
  cancel: "cancelled",
};
const defaultReasons: Partial<Record<Act, string>> = {
  submit: "Submitted for Purchase approval from the Nexora assistant.",
};

const purchases = (action: ActionContext) => action.sources.purchases!;
const has = (action: ActionContext, permission: string) => action.context.actor.permissions.includes(permission);
const reasonText = z.string().trim().max(512);
const reasonField = (prompt: string, required: boolean): ActionField => ({
  ...textField("reason", "Reason", prompt, required ? reasonText.min(1) : reasonText, {
    required,
    hint: "Keep the reason to 512 characters.",
  }),
  ...(required ? {} : { skipped: "None given" }),
});
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** One purchase document by its code (exactly). */
export async function findPurchase(
  action: ActionContext,
  kind: PurchaseStepKind,
  identifier: string,
): Promise<PurchaseTarget["record"] | undefined> {
  const code = identifier.trim().toUpperCase();
  const found = await purchases(action).list(
    action.context,
    purchaseQuerySchema.parse({ company_id: action.company, kind, search: code, limit: 5 }),
    code.toLowerCase(),
  );
  const match = found.items.filter((item) => item.code.toUpperCase() === code);
  if (match.length !== 1) return undefined;
  const record = await purchases(action).get(action.context, action.company, match[0]!.id);
  return isPurchaseStepDocument(record) && record.kind === kind ? record : undefined;
}

/** Who made it, as Purchases counts makers: its creator and whoever saved or submitted it. */
export const purchaseMakers = (record: Document) => [
  ...new Set([
    record.created_by,
    ...record.events
      .filter((event) => ["created", "saved", "submit"].includes(event.action))
      .map((event) => event.actor_id),
  ]),
];
/** Who decides it: the approver of the request it comes from, else its own (payments name their own). */
const deciderOf = (record: Document) =>
  ["payment", "multi_payment"].includes(record.kind)
    ? { id: record.approver_id ?? null, name: record.approver_name ?? null }
    : {
        id: record.request_approver_id ?? record.approver_id ?? null,
        name: record.request_approver_name ?? record.approver_name ?? null,
      };

/** Whether the current user may approve what they made (Purchases' self-approval access). */
export async function purchaseSelfApproval(action: ActionContext): Promise<boolean> {
  if (!has(action, "procurement.document.self_approve")) return false;
  try {
    return Boolean((await purchases(action).options(action.context, action.company)).can_self_approve);
  } catch {
    return false;
  }
}

interface PurchaseTarget {
  record: Document & { kind: PurchaseStepKind };
  selfApprove: boolean;
}

/** What the current user may do to it now, as Purchases decides it. */
export function purchaseAllowed(record: Document, action: ActionContext, selfApprove: boolean): Act[] {
  if (!isPurchaseStepDocument(record)) return [];
  const me = action.context.actor.userId;
  const allowed: Act[] = [];
  const decider = deciderOf(record).id;
  const maker = purchaseMakers(record).includes(me);
  if (["draft", "rejected"].includes(record.state) && has(action, "procurement.document.submit"))
    allowed.push("submit");
  if (
    record.state === "submitted" &&
    has(action, "procurement.document.approve") &&
    (!decider || decider === me) &&
    (!maker || selfApprove)
  )
    allowed.push("approve", "reject");
  if (["draft", "rejected", "submitted"].includes(record.state) && has(action, "procurement.document.action"))
    allowed.push("cancel");
  return allowed;
}

const amountOf = (record: Document) => `${record.currency} ${money(record.total_amount)}`;
const partyOf = (record: Document) =>
  record.kind === "multi_payment"
    ? `${record.payment_details?.entries.length ?? 0} suppliers`
    : record.kind === "rfq"
      ? `${record.invited_supplier_ids.length} invited supplier${record.invited_supplier_ids.length === 1 ? "" : "s"}`
      : (record.supplier_name ?? (record.kind === "request" ? "no supplier yet" : "—"));

function purchaseTarget(record: PurchaseTarget["record"], selfApprove: boolean): ActionTarget {
  const info = purchaseKinds[record.kind];
  const decider = deciderOf(record);
  const facts = [
    { field: capital(info.noun), value: record.code },
    { field: record.kind === "rfq" ? "Suppliers" : "Supplier", value: partyOf(record) },
    ...(record.source_code ? [{ field: "From", value: record.source_code }] : []),
    { field: "Date", value: readableDate(record.document_date) },
    { field: "Total", value: amountOf(record) },
    ...(decider.name ? [{ field: "Approver", value: decider.name }] : []),
    { field: "Status", value: statusWords[record.state] ?? capital(record.state) },
  ];
  return {
    id: record.id,
    code: record.code,
    name: record.supplier_name ?? "",
    version: record.version,
    state: record.state,
    record: { record, selfApprove } satisfies PurchaseTarget,
    values: {},
    facts,
  };
}

/** What comes after the commercial approval. */
export function purchaseAfterApproval(record: Document, posting?: PurchasePosting | null): string | undefined {
  if (record.state !== "approved") return undefined;
  const code = record.code;
  switch (record.kind) {
    case "request":
      return `Next: ask "create an RFQ from ${code}" or "create a purchase order from ${code}".`;
    case "rfq":
      return `Next: ask "create a purchase order from ${code}".`;
    case "order":
      return `Next: ask "receive the goods for ${code}" (a goods receipt) or "create a bill from ${code}".`;
    case "receipt":
      return `${purchasePostingStage(record, posting)} The supplier's bill is made from its order${record.source_code ? ` (${record.source_code})` : ""} or from ${code}.`;
    case "bill":
      return record.finance_state === "posted"
        ? `It is posted in Finance${record.outstanding_amount ? `; ${record.currency} ${money(record.outstanding_amount)} is still to pay` : ""}. To pay it, ask "pay ${code}".`
        : `${purchasePostingStage(record, posting)} It can be paid once it is posted ("pay ${code}").`;
    case "payment":
    case "multi_payment":
      return record.finance_state === "posted"
        ? "It is posted in Finance: the bills it pays are settled."
        : `The bank payment and the supplier's balance change only once Finance posts it. ${purchasePostingStage(record, posting)}`;
  }
}

async function purchaseReadBack(action: ActionContext, id: string): Promise<ReadBack> {
  const record = await purchases(action).get(action.context, action.company, id);
  if (!isPurchaseStepDocument(record)) throw new Error("This purchase document is unavailable in the assistant.");
  const info = purchaseKinds[record.kind];
  const posting = await purchasePostingOf(action, record);
  const allowed = [
    ...purchaseAllowed(record, action, await purchaseSelfApproval(action)),
    ...purchasePostingAllowed(record, posting, action),
  ];
  const decider = deciderOf(record);
  const waiting =
    record.state === "submitted" && !allowed.includes("approve")
      ? `It is waiting for ${decider.name ?? "an approver with Purchase approval access"} to approve or reject it.`
      : undefined;
  const note = [waiting, purchaseAfterApproval(record, posting)].filter(Boolean).join(" ");
  return {
    name: `for ${partyOf(record)} (${record.state}, ${amountOf(record)})`,
    evidence: {
      source: info.record,
      record_id: record.id,
      label: record.code,
      detail: [partyOf(record), amountOf(record), capital(record.state)].join(" · ").slice(0, 500),
    },
    facts: { state: record.state, posting: purchasePostingState(record, posting), allowed: allowed.join(",") },
    ...(note ? { note } : {}),
  };
}

/** Why the current user can't take this step, from the record as it stands (undefined when they can). */
function blocked(act: Act, target: PurchaseTarget, action: ActionContext): string | undefined {
  const { record, selfApprove } = target;
  const info = purchaseKinds[record.kind];
  const me = action.context.actor.userId;
  const decider = deciderOf(record);
  const maker = purchaseMakers(record).includes(me);
  const missing = (permission: string) =>
    has(action, permission) ? undefined : `It needs the ${permission} permission.`;
  switch (act) {
    case "submit":
      if (!["draft", "rejected"].includes(record.state)) return undefined;
      if (
        !info.chooses &&
        decider.id &&
        (decider.id === me || purchaseMakers(record).includes(decider.id)) &&
        !selfApprove
      )
        return `${record.code} would go to ${decider.name ?? "its approver"}, who made it: an approver who made a purchase document needs self-approval access (procurement.document.self_approve), or the request's approver must be someone else (Purchases' maker-checker rule).`;
      return missing("procurement.document.submit");
    case "approve":
    case "reject":
      if (record.state !== "submitted")
        return record.state === "draft" || record.state === "rejected"
          ? `${record.code} is ${stateWords[record.state]}: submit it first ("submit ${info.noun} ${record.code}"), then its approver decides it.`
          : undefined;
      if (decider.id && decider.id !== me)
        return `${record.code} is waiting for ${decider.name ?? "its assigned approver"}: only the assigned approver can ${act} it (Purchases' rule).`;
      if (maker && !selfApprove)
        return `You made ${record.code}, so an independent approver must ${act} it: approving your own purchase document needs self-approval access (procurement.document.self_approve).`;
      return missing("procurement.document.approve");
    case "cancel":
      if (record.state === "approved")
        return `An approved ${info.noun} is final in Purchases and can't be cancelled.${
          record.kind === "order" ? " Documents made from it (receipts, bills) are cancelled on their own." : ""
        }`;
      return missing("procurement.document.action");
  }
}

/** The document as Purchases' editor holds it (every input field), for saving the approver before submitting. */
export function purchaseEditable(record: Document) {
  const keys = Object.keys(purchaseTermsSchema.shape) as (keyof typeof purchaseTermsSchema.shape)[];
  return savePurchaseInputSchema.parse({
    ...Object.fromEntries(keys.filter((key) => record[key] !== undefined).map((key) => [key, record[key]])),
    expected_version: record.version,
  });
}

/** Users with Purchase approval access; the user themselves only with self-approval access. */
const approverField: ActionField = {
  ...recordField(
    "approver_id",
    "Approver",
    "Who should approve it? Type their name.",
    async (action, search) => {
      const self = await purchaseSelfApproval(action);
      const me = action.context.actor.userId;
      return (
        await purchases(action).approvers(
          action.context,
          procurementLookupQuerySchema.parse({ company_id: action.company, search, limit: 30 }),
        )
      ).items
        .filter((item) => item.id !== me || self)
        .map((item) => ({
          value: item.id,
          code: item.name,
          name: item.name,
          label: item.id === me ? `${item.name} (you)` : item.name,
        }));
    },
    { noun: "approver" },
  ),
  required: true,
};

function purchaseStep(
  kind: PurchaseStepKind,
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
  const info = purchaseKinds[kind];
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
    permissions: ["procurement.document.read"],
    available: (sources) => Boolean(sources.purchases?.action && sources.purchases.approvers),
    fields: options.fields,
    ...(options.manual ? { manual: true } : { offer: (facts) => (facts.allowed ?? "").split(",").includes(act) }),
    ...(options.notice ? { notice: options.notice } : {}),
    ...(options.manualHint ? { manualHint: options.manualHint } : {}),
    load: async (action, identifier) => {
      const record = await findPurchase(action, kind, identifier);
      return record ? purchaseTarget(record, await purchaseSelfApproval(action)) : undefined;
    },
    missing: (identifier) =>
      `I couldn't find a ${info.noun} "${identifier.trim()}". Name it by its code, such as ${info.prefix}-001.`,
    stateLabel: (state) =>
      act === "cancel" && state === "approved"
        ? `is approved, and an approved ${info.noun} is final in Purchases`
        : `is ${stateWords[state] ?? state}`,
    async ready(action, target) {
      return blocked(act, target.record as PurchaseTarget, action);
    },
    refused(target) {
      const record = (target.record as PurchaseTarget).record;
      const decider = deciderOf(record);
      return record.state === "submitted" && decider.name
        ? `${record.code} is waiting for ${decider.name}, its approver.`
        : undefined;
    },
    async execute(action, values, key, target) {
      const record = (target!.record as PurchaseTarget).record;
      let version = record.version;
      if (act === "submit") {
        const approver = valueOf(values, "approver_id");
        if (approver && approver !== record.approver_id) {
          // Saved on the draft first, as the screen does when an approver is chosen.
          const saved = await purchases(action).save(
            action.context,
            record.id,
            { ...purchaseEditable(record), approver_id: approver },
            `${key}-approver`,
            randomUUID(),
          );
          version = saved.record.version;
        }
      }
      await purchases(action).action(
        action.context,
        record.id,
        purchaseActionRequestSchema.parse({
          company_id: action.company,
          expected_version: version,
          action: act,
          reason: valueOf(values, "reason")?.trim() || defaultReasons[act] || "",
        }),
        key,
        randomUUID(),
      );
      return { id: record.id };
    },
    readBack: purchaseReadBack,
    expect: () => ({ state: outcomes[act] }),
  };
}

function stepsFor(kind: PurchaseStepKind): ActionDefinition[] {
  const info = purchaseKinds[kind];
  const approveNotice =
    kind === "receipt"
      ? "Approving records the delivery against its order; the stock itself is received through Stock next."
      : kind === "bill"
        ? "Approving doesn't post it yet: its payable is prepared, approved and posted through Finance next."
        : kind === "payment" || kind === "multi_payment"
          ? "Approving reserves the bills it pays; the bank and the supplier's balance change only once Finance posts it."
          : "Approving reserves its budget; the next document is made from it.";
  return [
    purchaseStep(kind, "submit", {
      label: "Submit for approval",
      done: "Submitted",
      verbs: ["submit", "activate", "send"],
      from: ["draft", "rejected"],
      fields: info.chooses ? [approverField] : [],
      notice: info.chooses
        ? "Once submitted, the approver you choose approves or rejects it; you can't approve your own submission without self-approval access."
        : "It goes to the approver of the purchase request it comes from; you can't approve your own submission without self-approval access.",
    }),
    purchaseStep(kind, "approve", {
      label: "Approve",
      done: "Approved",
      verbs: ["approve"],
      from: ["submitted"],
      fields: [reasonField("Any note with it? Skip if none.", false)],
      notice: approveNotice,
    }),
    purchaseStep(kind, "reject", {
      label: "Reject",
      done: "Rejected",
      verbs: ["reject", "decline"],
      from: ["submitted"],
      fields: [reasonField("Why is it rejected?", true)],
      notice: "It goes back to its maker, who can change it and submit it again.",
    }),
    purchaseStep(kind, "cancel", {
      label: "Cancel",
      done: "Cancelled",
      verbs: ["cancel", "void"],
      from: ["draft", "rejected", "submitted"],
      fields: [reasonField("Why is it cancelled?", true)],
      manual: true,
      notice: "Cancelling can't be undone: the document stays on record as cancelled.",
      manualHint: (code, target, action) =>
        target && action && blocked("cancel", target.record as PurchaseTarget, action)
          ? ""
          : `To cancel it, ask "cancel ${info.noun} ${code} because …".`,
    }),
  ];
}

export const purchaseStepActions: readonly ActionDefinition[] = (
  Object.keys(purchaseKinds) as PurchaseStepKind[]
).flatMap((kind) => stepsFor(kind));

// ——— Requests ———

const lead = String.raw`^(?:please |can you |could you |i want to |i need to |i'd like to |let'?s )?`;
const purchaseWords = String.raw`(?:purchase request|purchase requisition|requisition|request for quotation|rfq|purchase order|order|po|goods receipt(?: note)?|grn|receipt|supplier bill|vendor bill|purchase invoice|purchase bill|bill|supplier payment|vendor payment|payment|multi[- ]vendor payment|multi[- ]supplier payment)`;
const code = String.raw`((?:PRQ|RFQ|PO|GRN|BILL|PAY|MVP)-\d{3,10})`;
const verbs: readonly (readonly [RegExp, Act])[] = [
  [/^(?:submit|activate|send)$/, "submit"],
  [/^approve$/, "approve"],
  [/^(?:reject|decline)$/, "reject"],
  [/^(?:cancel|void|withdraw|delete|remove)$/, "cancel"],
];
const stepText = new RegExp(
  String.raw`${lead}(submit|activate|send|approve|reject|decline|cancel|void|withdraw|delete|remove) (?:the )?(?:${purchaseWords} )?(?:no\.? |number |#)?${code}(?: for approval| now| please)*(?:[,.]? (?:because|as|reason:?|since) (.+?))?[.!?]?$`,
  "i",
);
/** "PAY-003" names an HR pay component when the request says so (P-D1: both use PAY- codes). */
const payComponent = /\bpay(?:roll)? component\b/i;

/**
 * "Approve PO-011", "submit purchase request PRQ-301", "reject GRN-005 because …", "cancel BILL-004
 * because …", "submit supplier payment PAY-132". PAY- is also the HR pay component prefix: a
 * request naming a pay component is left to Payroll.
 */
export function matchPurchaseStepRequest(
  question: string,
): { definition: ActionDefinition; request: { identifier: string; fields?: Record<string, string> } } | undefined {
  const text = question.trim().replace(/\s+/g, " ");
  if (payComponent.test(text)) return undefined;
  const match = stepText.exec(text);
  if (!match) return undefined;
  const [, verb, found, reason] = match;
  const kind = purchaseKindOfPrefix(found!);
  const act = verbs.find(([pattern]) => pattern.test(verb!.toLowerCase()))?.[1];
  if (!kind || !act) return undefined;
  const definition = purchaseStepActions.find((step) => step.id === `${purchaseKinds[kind].record}.${act}`);
  if (!definition) return undefined;
  return {
    definition,
    request: {
      identifier: found!.toUpperCase(),
      ...(reason && definition.fields.some((field) => field.key === "reason") ? { fields: { reason } } : {}),
    },
  };
}

export {
  purchaseTarget as purchaseStepTarget,
  purchaseReadBack as purchaseDocumentReadBack,
  deciderOf as purchaseDecider,
};
