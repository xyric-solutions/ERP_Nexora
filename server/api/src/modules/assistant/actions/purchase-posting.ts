import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  purchaseAccountingPrepareSchema,
  stockActionSchema,
  stockLookupQuerySchema,
  stockMovementInputSchema,
  subledgerActionSchema,
  taxQuerySchema,
} from "@nexora/contracts";
import {
  companyToday,
  dateField,
  readableDate,
  recordField,
  textField,
  valueOf,
  type ActionContext,
  type ActionDefinition,
  type ActionField,
  type FieldValues,
} from "./fields.js";
import {
  purchasePostingOf,
  purchasePostingSide,
  purchasePostingStage,
  purchasePostingState,
  purchaseSideWords,
  type PurchasePostAct,
  type PurchasePosting,
} from "./purchase-posting-state.js";
import {
  findPurchase,
  purchaseDocumentReadBack,
  purchaseKindOfPrefix,
  purchaseKinds,
  purchaseStepTarget,
  type PurchaseStepKind,
} from "./purchase-steps.js";

/**
 * Phase P (P3): posting an approved purchase document, through the modules that own the posting:
 *
 * - A goods receipt is received into Stock: Stock's stock receipt (STK-) for the receipt and a
 *   warehouse → submitted by whoever prepared it → approved by another user → posted by another
 *   user (Stock's maker-checker), or cancelled by its maker while a draft.
 * - A supplier bill, supplier payment or multi-vendor payment is prepared in Finance
 *   (`preparePurchase`: the bill's payable, or the payment's bank settlement of the bills) →
 *   submitted by whoever prepared it → approved by another user → posted.
 *
 * Every refusal the record already shows is said before anything is asked.
 */
type Document = Awaited<ReturnType<NonNullable<ActionContext["sources"]["purchases"]>["get"]>>;
interface PostingTarget {
  record: Document;
  posting: PurchasePosting | null | undefined;
}

const has = (action: ActionContext, permission: string) => action.context.actor.permissions.includes(permission);
const reasonText = z.string().trim().min(3).max(500);
const reasonField = (prompt: string, required: boolean): ActionField => ({
  ...textField("reason", "Reason", prompt, required ? reasonText : reasonText.or(z.literal("")), {
    required,
    hint: "Give a reason of 3 to 500 characters.",
  }),
  ...(required ? {} : { skipped: "None given" }),
});
const reasons: Record<PurchasePostAct, string> = {
  prepare: "Prepared from the Nexora assistant.",
  "submit-posting": "Submitted from the Nexora assistant.",
  "approve-posting": "Approved from the Nexora assistant.",
  "reject-posting": "Rejected from the Nexora assistant.",
  post: "Posted from the Nexora assistant.",
  "cancel-posting": "Cancelled from the Nexora assistant.",
};
const outcomes: Record<PurchasePostAct, string> = {
  prepare: "draft",
  "submit-posting": "submitted",
  "approve-posting": "approved",
  "reject-posting": "rejected",
  post: "posted",
  "cancel-posting": "cancelled",
};
const withheld = (record: Document) =>
  (record.payment_details?.entries ?? []).some(
    (entry) => Number(entry.wht_rate) > 0 || Number(entry.additional_wht) > 0,
  );

/** Why the current user can't take this posting step now (undefined when they can). */
function postingBlocked(act: PurchasePostAct, target: PostingTarget, action: ActionContext): string | undefined {
  const { record, posting } = target;
  const side = purchasePostingSide(record.kind)!;
  const words = purchaseSideWords[side];
  const state = purchasePostingState(record, posting);
  const need = (permission: string) => (has(action, permission) ? undefined : `It needs the ${permission} permission.`);
  if (act === "prepare") {
    if (state !== "unprepared") return purchasePostingStage(record, posting);
    if (side === "stock" && !action.sources.stock?.create)
      return `I can't prepare stock receipts from the chat here: prepare it in ${words.screen}.`;
    return need(`${words.permission}.manage`) ?? need("procurement.document.read");
  }
  if (state === "posted" || state === "reversed" || state === "unprepared")
    return purchasePostingStage(record, posting);
  if (posting === null)
    return `I couldn't read ${record.code}'s ${words.thing} from ${words.screen}: open it there to carry on.`;
  const mine = posting?.maker_id === action.context.actor.userId;
  const independent = (verb: string) =>
    `${posting!.code} needs a different user with ${words.permission}.${verb === "post" ? "post" : "approve"}: nobody ${verb}s the ${words.thing} they prepared (${words.screen}'s maker-checker rule).`;
  switch (act) {
    case "submit-posting":
    case "cancel-posting":
      if (!posting || !["draft", "rejected"].includes(posting.state))
        return act === "cancel-posting" && posting
          ? `Only an unsubmitted stock receipt can be cancelled; ${posting.code} is ${posting.state}.`
          : purchasePostingStage(record, posting);
      if (!mine)
        return `Only whoever prepared ${posting.code} can ${act === "submit-posting" ? "submit" : "cancel"} it.`;
      return need(`${words.permission}.manage`);
    case "approve-posting":
    case "reject-posting":
      if (!posting || !(posting.state === "submitted" || (act === "reject-posting" && posting.state === "approved")))
        return purchasePostingStage(record, posting);
      if (mine) return independent(act === "approve-posting" ? "approve" : "reject");
      return need(`${words.permission}.approve`);
    case "post":
      if (!posting || posting.state !== "approved") return purchasePostingStage(record, posting);
      if (side === "stock" && mine) return independent("post");
      return need(`${words.permission}.post`);
  }
}

const warehouseField: ActionField = {
  ...recordField(
    "warehouse_id",
    "Warehouse",
    "Which warehouse are the goods received into?",
    async (action, search) =>
      (
        await action.sources.stock!.lookups!(
          action.context,
          stockLookupQuerySchema.parse({ company_id: action.company, kind: "warehouse", search, limit: 30 }),
        )
      ).items.map((item) => ({
        value: item.id,
        code: item.code,
        name: item.name,
        label: `${item.code} · ${item.name}`,
      })),
    { noun: "active warehouse" },
  ),
  required: true,
};

/** Withholding tax definitions a supplier payment can post its withholding with (governed; never a bare rate). */
const withholdingField: ActionField = {
  ...recordField(
    "tax_definition_id",
    "Withholding tax",
    "Which withholding tax definition does the payment's withholding post under?",
    async (action, search) => {
      if (!action.sources.tax?.list) return [];
      return (
        await action.sources.tax.list(
          action.context,
          taxQuerySchema.parse({
            company_id: action.company,
            module: "purchases",
            party: "supplier",
            status: "active",
            search,
            limit: 50,
          }),
        )
      ).items
        .filter((tax) => tax.treatment === "withholding" && tax.trigger !== "recognition")
        .map((tax) => ({
          value: tax.id,
          code: tax.code,
          name: tax.name,
          label: `${tax.code} · ${tax.name} · ${tax.rate}%`,
        }));
    },
    { noun: "withholding tax definition" },
  ),
  required: true,
  applies: (scope) => scope.values._withholding?.value === "yes",
};

const bankFeeField: ActionField = {
  key: "bank_fee",
  label: "Bank fee",
  prompt: "Was there a bank fee on it? Skip if none.",
  required: false,
  skipped: "None",
  input: "amount",
  applies: (scope) => scope.values._payment?.value === "yes",
  async parse(text) {
    const cleaned = text
      .trim()
      .replace(/^[a-z]{3}\s*/i, "")
      .replace(/(?<=\d),(?=\d{3}\b)/g, "");
    if (!/^\d+(?:\.\d{1,2})?$/.test(cleaned)) return { error: "Enter an amount such as 150 or 1,250.50." };
    return { value: cleaned, display: cleaned };
  },
};

function postingStep(
  kind: PurchaseStepKind,
  act: PurchasePostAct,
  options: { label: string; done: string; verbs: readonly string[]; fields: readonly ActionField[]; notice?: string },
): ActionDefinition {
  const info = purchaseKinds[kind];
  const side = purchasePostingSide(kind)!;
  const words = purchaseSideWords[side];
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
    permissions: ["procurement.document.read", permission],
    available: (sources) =>
      Boolean(
        sources.purchases &&
        (side === "finance"
          ? sources.subledger?.preparePurchase
          : sources.stock?.assistantOperationForSource && sources.stock.create && sources.stock.lookups),
      ),
    fields: options.fields,
    offer: (facts) => (facts.allowed ?? "").split(",").includes(act),
    ...(options.notice ? { notice: options.notice } : {}),
    given(target) {
      const { record } = target.record as PostingTarget;
      return {
        _payment: { value: kind === "bill" ? "no" : "yes", display: "" },
        _withholding: { value: withheld(record) ? "yes" : "no", display: "" },
      } satisfies FieldValues;
    },
    load: async (action, identifier) => {
      const record = await findPurchase(action, kind, identifier);
      if (!record) return undefined;
      const posting = await purchasePostingOf(action, record);
      const target = purchaseStepTarget(record, false);
      target.record = { record, posting } satisfies PostingTarget;
      target.facts = [
        ...(target.facts ?? []).filter((fact) => fact.field !== "Status"),
        {
          field: words.thing.charAt(0).toUpperCase() + words.thing.slice(1),
          value: posting
            ? `${posting.code} · ${posting.state.charAt(0).toUpperCase()}${posting.state.slice(1)}`
            : purchasePostingState(record, posting) === "unprepared"
              ? "Not prepared"
              : purchasePostingState(record, posting),
        },
      ];
      return target;
    },
    missing: (identifier) =>
      `I couldn't find a ${info.noun} "${identifier.trim()}". Name it by its code, such as ${info.prefix}-001.`,
    stateLabel: (state) =>
      state === "approved" ? undefined : `is ${state === "submitted" ? "waiting for approval" : state} in Purchases`,
    async ready(action, target) {
      return postingBlocked(act, target.record as PostingTarget, action);
    },
    problem(values, target) {
      const record = (target?.record as PostingTarget | undefined)?.record;
      const date = valueOf(values, "date");
      return record && date && date < record.document_date
        ? `The stock can't be received before the goods receipt's date, ${readableDate(record.document_date)}.`
        : undefined;
    },
    async execute(action, values, key, target) {
      const { record, posting } = target!.record as PostingTarget;
      const reason = valueOf(values, "reason")?.trim() || reasons[act];
      if (act === "prepare") {
        if (side === "finance")
          await action.sources.subledger!.preparePurchase!(
            action.context,
            record.id,
            purchaseAccountingPrepareSchema.parse({
              company_id: action.company,
              expected_version: record.version,
              ...(valueOf(values, "tax_definition_id")
                ? { tax_definition_id: valueOf(values, "tax_definition_id") }
                : {}),
              ...(valueOf(values, "bank_fee") ? { bank_fee: valueOf(values, "bank_fee") } : {}),
            }),
            key,
          );
        else
          await action.sources.stock!.create!(
            action.context,
            stockMovementInputSchema.parse({
              company_id: action.company,
              kind: "receipt",
              source_id: record.id,
              warehouse_id: valueOf(values, "warehouse_id"),
              date: valueOf(values, "date") ?? (await companyToday(action)),
              reference: record.code,
              reason,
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
    readBack: purchaseDocumentReadBack,
    expect: () => ({ posting: outcomes[act] }),
  };
}

function postingStepsFor(kind: PurchaseStepKind): ActionDefinition[] {
  const side = purchasePostingSide(kind);
  if (!side) return [];
  const words = purchaseSideWords[side];
  const note = reasonField("Any note with it? Skip if none.", false);
  const finance = side === "finance";
  const steps = [
    postingStep(kind, "prepare", {
      label: finance ? "Prepare accounting" : "Prepare stock receipt",
      done: finance ? "Prepared the accounting of" : "Prepared the stock receipt of",
      verbs: [words.prepare],
      fields: finance
        ? [withholdingField, bankFeeField]
        : [
            warehouseField,
            dateField("date", "Stock date", "On what date are the goods received into stock? Skip for today.", {
              required: false,
              notFuture: true,
              skipped: "Today",
            }),
            note,
          ],
      notice: finance
        ? kind === "bill"
          ? "This prepares its payable as a draft in Finance; nothing is posted yet. It is then submitted, approved by another user and posted."
          : "This prepares the bank payment and the settlement of its bills as a draft in Finance; no money moves yet. It is then submitted, approved by another user and posted."
        : "This prepares its stock receipt as a draft in Stock; no stock moves yet. It is then submitted, approved and posted by other users.",
    }),
    postingStep(kind, "submit-posting", {
      label: finance ? "Submit accounting" : "Submit stock receipt",
      done: finance ? "Submitted the accounting of" : "Submitted the stock receipt of",
      verbs: [words.submit],
      fields: [note],
      notice: `Once submitted, a different user with ${words.permission}.approve approves or rejects it; you can't approve what you prepared.`,
    }),
    postingStep(kind, "approve-posting", {
      label: finance ? "Approve accounting" : "Approve stock receipt",
      done: finance ? "Approved the accounting of" : "Approved the stock receipt of",
      verbs: [finance ? "approve accounting for" : "approve the stock receipt for"],
      fields: [note],
    }),
    postingStep(kind, "reject-posting", {
      label: finance ? "Reject accounting" : "Reject stock receipt",
      done: finance ? "Rejected the accounting of" : "Rejected the stock receipt of",
      verbs: [finance ? "reject accounting for" : "reject the stock receipt for"],
      fields: [reasonField("Why is it rejected?", true)],
    }),
    postingStep(kind, "post", {
      label: "Post",
      done: "Posted",
      verbs: ["post"],
      fields: [note],
      notice: finance
        ? kind === "bill"
          ? "Posting writes the supplier's payable and its journal to the ledger; only a reversal undoes it."
          : "Posting pays the bills from the bank and writes its journal to the ledger; only a reversal undoes it."
        : "Posting puts the goods into stock at their cost and writes the journal; only a reversal undoes it.",
    }),
  ];
  if (side === "stock")
    steps.push(
      postingStep(kind, "cancel-posting", {
        label: "Cancel stock receipt",
        done: "Cancelled the stock receipt of",
        verbs: ["cancel the stock receipt for"],
        fields: [reasonField("Why is it cancelled?", true)],
      }),
    );
  return steps;
}

export const purchasePostingActions: readonly ActionDefinition[] = (
  ["receipt", "bill", "payment", "multi_payment"] as const
).flatMap((kind) => postingStepsFor(kind));

// ——— Requests ———

const lead = String.raw`^(?:please |can you |could you |i want to |i need to |i'd like to |let'?s )?`;
const nouns = String.raw`(?:goods receipt(?: note)?|grn|receipt|supplier bill|vendor bill|purchase invoice|purchase bill|bill|supplier payment|vendor payment|payment|multi[- ](?:vendor|supplier) payment)`;
const code = String.raw`((?:GRN|BILL|PAY|MVP|PO|PRQ|RFQ)-\d{3,10})`;
const tail = String.raw`(?:[,.]? (?:because|as|reason:?|since) (.+?))?[.!?]?$`;
const postingText = new RegExp(
  String.raw`${lead}(prepare|create|submit|send|approve|reject|decline|post|cancel)(?: the)? (accounting|payable|journal|posting|stock receipt|stock movement|stock) (?:for|of|on) (?:the )?(?:${nouns} )?(?:no\.? |number |#)?${code}(?: for approval| now| please)*${tail}`,
  "i",
);
const postText = new RegExp(
  String.raw`${lead}post (?:the )?(?:${nouns} )?(?:no\.? |number |#)?${code}(?: to (?:the )?(?:ledger|accounts|books|stock))?(?: now| please)*${tail}`,
  "i",
);
const verbs: Record<string, PurchasePostAct> = {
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

/**
 * "Prepare the stock receipt for GRN-005", "prepare accounting for BILL-004", "approve accounting
 * for PAY-132", "post BILL-004" (P3). PAY- is a supplier payment unless a pay component is named.
 */
export function matchPurchasePostingRequest(
  question: string,
):
  | { definition: ActionDefinition; request: { identifier: string; fields?: Record<string, string> } }
  | { message: string }
  | undefined {
  const text = question.trim().replace(/\s+/g, " ");
  if (/\bpay(?:roll)? component\b/i.test(text)) return undefined;
  const keyed = postingText.exec(text);
  const bare = keyed ? undefined : postText.exec(text);
  if (!keyed && !bare) return undefined;
  const [verb, thing, reference, reason] = keyed
    ? [keyed[1]!, keyed[2]!.toLowerCase(), keyed[3]!, keyed[4]]
    : ["post", "", bare![1]!, bare![2]];
  const found = reference.toUpperCase();
  const kind = purchaseKindOfPrefix(found);
  if (!kind) return undefined;
  const info = purchaseKinds[kind];
  const side = purchasePostingSide(kind);
  if (!side)
    return {
      message: `A ${info.noun} isn't posted itself: ${
        kind === "order"
          ? `its goods receipts go into stock and its bills into Finance (ask "receive the goods for ${found}" or "bill ${found}")`
          : "the purchase order made from it is received and billed, and those are posted"
      }.`,
    };
  if (side === "stock" && /accounting|payable|journal/.test(thing))
    return {
      message: `A goods receipt's cost reaches the ledger through its stock receipt: ask "prepare the stock receipt for ${found}". The supplier's payable comes from its bill.`,
    };
  if (side === "finance" && /stock/.test(thing))
    return {
      message: `A ${info.noun} doesn't move stock: its accounting is posted in Finance ("prepare accounting for ${found}").`,
    };
  const act = verbs[verb.toLowerCase()]!;
  if (act === "cancel-posting" && side === "finance")
    return {
      message:
        "Finance has no cancel for a prepared accounting draft: it stays a draft until it is submitted, and a submitted one is rejected by its approver.",
    };
  const definition = purchasePostingActions.find((step) => step.id === `${info.record}.${act}`);
  if (!definition) return undefined;
  return { definition, request: { identifier: found, ...(reason ? { fields: { reason } } : {}) } };
}
