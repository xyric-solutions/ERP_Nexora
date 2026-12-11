import { subledgerQuerySchema } from "@nexora/contracts";
import { companyToday, type ActionContext } from "./fields.js";

/**
 * Phase P (P3): where a purchase document's posting has got to. A goods receipt is received into
 * Stock as a stock receipt (STK-); a supplier bill or payment is prepared in Finance as a payable
 * operation. Both are then submitted by whoever prepared them, approved by another user, and posted
 * (Stock: by another user again). Kept apart from the steps so the read-backs can use it too.
 */
type Document = Awaited<ReturnType<NonNullable<ActionContext["sources"]["purchases"]>["get"]>>;
export type PurchasePostAct =
  "prepare" | "submit-posting" | "approve-posting" | "reject-posting" | "post" | "cancel-posting";
export type PurchaseSide = "finance" | "stock";

export const purchasePostingSide = (kind: Document["kind"]): PurchaseSide | undefined =>
  kind === "receipt" ? "stock" : ["bill", "payment", "multi_payment"].includes(kind) ? "finance" : undefined;

export const purchaseSideWords: Record<
  PurchaseSide,
  { thing: string; permission: string; screen: string; prepare: string; submit: string }
> = {
  finance: {
    thing: "accounting",
    permission: "finance.subledger",
    screen: "Finance",
    prepare: "prepare accounting for",
    submit: "submit accounting for",
  },
  stock: {
    thing: "stock receipt",
    permission: "inventory.stock",
    screen: "Stock",
    prepare: "prepare the stock receipt for",
    submit: "submit the stock receipt for",
  },
};

/** The accounting operation or stock receipt made from a purchase document. */
export interface PurchasePosting {
  id: string;
  code: string;
  state: string;
  version: number;
  maker_id: string;
  approver_id: string | null;
}

const has = (action: ActionContext, permission: string) => action.context.actor.permissions.includes(permission);

/** As Finance or Stock hold it: undefined when there is none, null when it can't be read. */
export async function purchasePostingOf(
  action: ActionContext,
  record: Document,
): Promise<PurchasePosting | null | undefined> {
  const side = purchasePostingSide(record.kind);
  if (!side || record.state !== "approved") return undefined;
  try {
    if (side === "finance") {
      if (!record.finance_operation_id) return undefined;
      if (!action.sources.subledger) return null;
      const workspace = await action.sources.subledger.workspace(
        action.context,
        subledgerQuerySchema.parse({
          company_id: action.company,
          as_of: await companyToday(action),
          side: "payable",
          source_document_id: record.id,
          limit: 100,
        }),
      );
      const found = workspace.operations.find((item) => item.id === record.finance_operation_id);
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
    if (!action.sources.stock?.assistantOperationForSource) return null;
    const found = await action.sources.stock.assistantOperationForSource(
      action.context,
      action.company,
      "receipt",
      record.id,
    );
    return found
      ? {
          id: found.id,
          code: found.code,
          state: found.state,
          version: found.version,
          maker_id: found.maker_id,
          approver_id: found.approver_id,
        }
      : undefined;
  } catch {
    return null;
  }
}

/** Its posting state in one word: unprepared, draft, submitted, approved, rejected, posted, reversed. */
export function purchasePostingState(record: Document, posting: PurchasePosting | null | undefined): string {
  if (posting) return posting.state;
  const side = purchasePostingSide(record.kind);
  if (side === "finance" && record.finance_state) return record.finance_state;
  return "unprepared";
}

/** The posting steps the current user may take now, by Finance's and Stock's rules. */
export function purchasePostingAllowed(
  record: Document,
  posting: PurchasePosting | null | undefined,
  action: ActionContext,
): PurchasePostAct[] {
  const side = purchasePostingSide(record.kind);
  if (!side || record.state !== "approved") return [];
  const permission = purchaseSideWords[side].permission;
  const allowed: PurchasePostAct[] = [];
  const state = purchasePostingState(record, posting);
  if (
    state === "unprepared" &&
    has(action, `${permission}.manage`) &&
    has(action, "procurement.document.read") &&
    (side === "finance" || action.sources.stock?.create)
  )
    allowed.push("prepare");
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
export function purchasePostingStage(record: Document, posting: PurchasePosting | null | undefined): string {
  const side = purchasePostingSide(record.kind)!;
  const words = purchaseSideWords[side];
  const code = record.code;
  const which = posting?.code ? `${words.thing} ${posting.code}` : words.thing;
  switch (purchasePostingState(record, posting)) {
    case "unprepared":
      return `${code}'s ${words.thing} isn't prepared yet: ask "${words.prepare} ${code}".`;
    case "draft":
    case "rejected":
      return `${code}'s ${which} is ${posting?.state === "rejected" ? "rejected" : "a draft"}: whoever prepared it submits it ("${words.submit} ${code}").`;
    case "submitted":
      return `${code}'s ${which} is waiting for approval by a user other than whoever prepared it, with ${words.permission}.approve.`;
    case "approved":
      return `${code}'s ${which} is approved: ${side === "stock" ? "a user other than whoever prepared it" : "a user"} with ${words.permission}.post posts it ("post ${code}").`;
    case "posted":
      return side === "stock"
        ? `${code}'s stock receipt${posting?.code ? ` ${posting.code}` : ""} is posted: the goods are in stock.`
        : `${code}'s accounting${posting?.code ? ` ${posting.code}` : ""} is posted in Finance.`;
    case "reversed":
      return `${code}'s ${which} was reversed in ${words.screen}.`;
    default:
      return `${code}'s ${which} is ${purchasePostingState(record, posting)}.`;
  }
}
