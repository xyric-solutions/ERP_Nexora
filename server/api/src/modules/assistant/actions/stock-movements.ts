import { randomUUID } from "node:crypto";
import {
  stockActionSchema,
  stockLookupQuerySchema,
  stockMovementInputSchema,
  type StockOperation,
} from "@nexora/contracts";
import { z } from "zod";
import { quantityText, stockKindLabels } from "../inventory-questions.js";
import {
  dateField,
  linesOf,
  money,
  readableDate,
  recordField,
  sum,
  textField,
  times,
  valueOf,
  type ActionContext,
  type ActionDefinition,
  type ActionField,
  type ActionTarget,
} from "./fields.js";

/**
 * Stock movements (assistant plan, Phase I, I4): Stock's own operations (STK-), whatever made them.
 * Each step is the Stock screen's own action with the movement's version and a fresh request key,
 * under Stock's maker-checker rule: its maker submits or cancels it (while a draft or rejected);
 * another user with inventory.stock.approve approves or rejects it; a user other than its maker with
 * inventory.stock.post posts it. A posted movement is undone only by a reversal, itself a new movement
 * (draft) that goes through the same steps. Opening stock is a new movement made from the chat.
 * Stock has no adjustment movement: asked for, it is said plainly (stockAdjustmentMessage).
 */

type Movement = StockOperation & { moved_quantity?: string | null; moved_value?: string | null };
type Act = "submit" | "approve" | "reject" | "post" | "cancel";

const has = (action: ActionContext, permission: string) => action.context.actor.permissions.includes(permission);
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const kindLabels = stockKindLabels;
const stateWords: Record<string, string> = {
  draft: "a draft (not submitted yet)",
  submitted: "waiting for approval",
  approved: "approved and waiting to be posted",
  rejected: "rejected",
  posted: "posted",
  reversed: "posted and then reversed",
  cancelled: "cancelled",
};

// ——— Finding a movement ———

async function findMovement(action: ActionContext, code: string): Promise<Movement | undefined> {
  const stock = action.sources.stock!;
  // Called on the repository itself: its methods use `this`.
  const { items } = await stock.assistantOperations!.call(stock, action.context, action.company, {
    code: code.trim(),
    limit: 1,
  });
  return items[0];
}

/** What a movement moves: its reviewed entries once submitted, an opening's own lines before. */
function movesOf(movement: Movement): string | undefined {
  const entries = movement.preview?.entries ?? [];
  const lines = entries.length
    ? entries.map(
        (entry) =>
          `${entry.product_code} ${entry.product_name} ${entry.quantity.startsWith("-") ? "out of" : "into"} ${entry.warehouse_name}: ${quantityText(entry.quantity.replace(/^-/, ""))} ${entry.unit}`,
      )
    : [];
  if (!lines.length && movement.input.kind === "opening") {
    const count = movement.input.lines.length;
    return `${count} product line${count === 1 ? "" : "s"} worth ${money(sum(movement.input.lines.map((line) => line.value)))} in all`;
  }
  if (!lines.length) return undefined;
  return `${lines.slice(0, 5).join("; ")}${lines.length > 5 ? ` and ${lines.length - 5} more` : ""}`;
}

async function loadMovement(action: ActionContext, identifier: string): Promise<ActionTarget | undefined> {
  const movement = await findMovement(action, identifier);
  if (!movement) return undefined;
  const moves = movesOf(movement);
  const reference = movement.input.reference;
  return {
    id: movement.id,
    code: movement.code,
    name: `(${kindLabels[movement.kind]})`,
    version: movement.version,
    record: movement,
    state: movement.state,
    values: {},
    facts: [
      { field: "Stock movement", value: `${movement.code} · ${capital(kindLabels[movement.kind])}` },
      { field: "Date", value: readableDate(movement.date) },
      { field: "Status", value: capital(movement.state) },
      ...(reference ? [{ field: "Reference", value: reference }] : []),
      ...(moves
        ? [{ field: "Moves", value: moves }]
        : movement.state === "draft"
          ? [{ field: "Moves", value: "Worked out by Stock when it is submitted" }]
          : []),
      {
        field: "Made by",
        value: movement.maker_id === action.context.actor.userId ? "You" : "Another user",
      },
    ],
  };
}

async function movementReadBack(action: ActionContext, id: string) {
  const movement = await action.sources.stock!.get(action.context, action.company, id);
  return {
    name: `(${kindLabels[movement.kind]})`,
    evidence: {
      source: "stock-movement" as const,
      record_id: movement.id,
      label: movement.code,
      detail: `${capital(kindLabels[movement.kind])} · ${readableDate(movement.date)} · ${capital(movement.state)}`,
    },
    facts: {
      state: movement.state,
      mine: movement.maker_id === action.context.actor.userId ? "yes" : "no",
    },
  };
}

// ——— Steps ———

/** Why the current user can't take this step now (undefined when they can). */
function blocked(act: Act, movement: Movement, action: ActionContext): string | undefined {
  const mine = movement.maker_id === action.context.actor.userId;
  const need = (permission: string) =>
    has(action, permission)
      ? undefined
      : `It needs the ${permission} permission, which you don't have in this company.`;
  switch (act) {
    case "submit":
    case "cancel":
      if (!mine) return `Only whoever made ${movement.code} can ${act} it (Stock's maker-checker rule).`;
      return need("inventory.stock.manage");
    case "approve":
    case "reject":
      if (mine)
        return `${movement.code} needs a different user with inventory.stock.approve: nobody ${act}s a stock movement they made (Stock's maker-checker rule).`;
      return need("inventory.stock.approve");
    case "post":
      if (mine)
        return `${movement.code} needs a different user with inventory.stock.post: nobody posts a stock movement they made (Stock's maker-checker rule).`;
      return need("inventory.stock.post");
  }
}

const reasons: Record<Act, string> = {
  submit: "Submitted from the Nexora assistant.",
  approve: "Approved from the Nexora assistant.",
  reject: "Rejected from the Nexora assistant.",
  post: "Posted from the Nexora assistant.",
  cancel: "Cancelled from the Nexora assistant.",
};
const outcomes: Record<Act, string> = {
  submit: "submitted",
  approve: "approved",
  reject: "rejected",
  post: "posted",
  cancel: "cancelled",
};
const reasonText = z.string().trim().min(3).max(500);
const reasonField = (required: boolean, prompt: string): ActionField => ({
  ...textField("reason", "Reason", prompt, required ? reasonText : reasonText.or(z.literal("")), {
    required,
    hint: "Give a reason of 3 to 500 characters.",
  }),
  ...(required ? {} : { skipped: "None given" }),
});

const available = (sources: ActionContext["sources"]) => Boolean(sources.stock?.assistantOperations);
const missing = (identifier: string) =>
  `I couldn't find a stock movement "${identifier.trim()}". Check its code (STK- and a number); ask "list stock movements" or see them in Inventory › Stock.`;

function step(
  act: Act,
  options: {
    label: string;
    done: string;
    from: readonly string[];
    permission: string;
    notice: string;
    reason?: "required" | "optional";
    manual?: boolean;
  },
): ActionDefinition {
  return {
    id: `stock-movement.${act}`,
    mode: "step",
    record: "stock-movement",
    noun: "stock movement",
    label: options.label,
    done: options.done,
    verbs: [act],
    from: options.from,
    example: "STK-001",
    permissions: ["inventory.stock.read", options.permission],
    available,
    fields: options.reason
      ? [
          reasonField(
            options.reason === "required",
            options.reason === "required" ? "Why is it being rejected?" : "Any note with it? Skip if none.",
          ),
        ]
      : [],
    notice: options.notice,
    ...(options.manual ? { manual: true } : {}),
    // Approving and posting are offered only to someone other than its maker; submitting to its maker.
    offer: (facts) => (["approve", "reject", "post"].includes(act) ? facts.mine !== "yes" : facts.mine !== "no"),
    load: loadMovement,
    missing,
    stateLabel: (state) => `is ${stateWords[state] ?? state}`,
    async ready(action, target) {
      return blocked(act, target.record as Movement, action);
    },
    async execute(action, values, key, target) {
      const stock = action.sources.stock!;
      // Read again: Stock checks the version, and the movement may have moved on since the summary.
      const movement = await stock.get(action.context, action.company, target!.id);
      await stock.action(
        action.context,
        movement.id,
        stockActionSchema.parse({
          company_id: action.company,
          expected_version: movement.version,
          action: act,
          reason: valueOf(values, "reason")?.trim() || reasons[act],
        }),
        key,
        randomUUID(),
      );
      return { id: movement.id };
    },
    readBack: movementReadBack,
    expect: () => ({ state: outcomes[act] }),
  };
}

export const stockMovementSteps: readonly ActionDefinition[] = [
  step("submit", {
    label: "Submit stock movement",
    done: "Submitted",
    from: ["draft", "rejected"],
    permission: "inventory.stock.manage",
    notice:
      "Submitting asks Stock to work out what it moves and its cost, for approval; no stock moves yet. Another user with inventory.stock.approve approves it, then a user other than you with inventory.stock.post posts it.",
  }),
  step("approve", {
    label: "Approve stock movement",
    done: "Approved",
    from: ["submitted"],
    permission: "inventory.stock.approve",
    notice: "Approving checks it again against current stock and costs; it is then ready to post. No stock moves yet.",
    reason: "optional",
  }),
  step("reject", {
    label: "Reject stock movement",
    done: "Rejected",
    from: ["submitted", "approved"],
    permission: "inventory.stock.approve",
    notice: "Rejecting sends it back to its maker, to resubmit or cancel. No stock moves.",
    reason: "required",
  }),
  step("post", {
    label: "Post stock movement",
    done: "Posted",
    from: ["approved"],
    permission: "inventory.stock.post",
    notice:
      "Posting moves the stock and writes its stock journal; only a reversal (a new movement, approved and posted in turn) undoes it.",
  }),
  step("cancel", {
    label: "Cancel stock movement",
    done: "Cancelled",
    from: ["draft", "rejected"],
    permission: "inventory.stock.manage",
    notice: "Cancelling withdraws it for good; nothing was moved. Its source document can be sent to Stock again.",
    manual: true,
  }),
];

// ——— Reversing a posted movement ———

export const stockMovementReverse: ActionDefinition = {
  id: "stock-movement.reverse",
  mode: "step",
  record: "stock-movement",
  noun: "stock movement",
  label: "Reverse stock movement",
  done: "Reversal prepared for",
  verbs: ["reverse"],
  from: ["posted"],
  example: "STK-001",
  permissions: ["inventory.stock.read", "inventory.stock.manage"],
  available: (sources) => available(sources) && Boolean(sources.stock?.create),
  fields: [
    dateField("date", "Reversal date", "On what date is it reversed?"),
    reasonField(true, "Why is it being reversed?"),
  ],
  notice:
    "Reversing makes a new stock movement that undoes this one at its original cost. It is a draft: it moves nothing until you submit it, another user approves it and a user other than you posts it.",
  manual: true,
  offer: () => false,
  load: loadMovement,
  missing,
  stateLabel: (state) => `is ${stateWords[state] ?? state}`,
  async ready(action, target) {
    const movement = target.record as Movement;
    if (movement.kind === "reversal")
      return `${movement.code} is itself a reversal, so it can't be reversed. Reverse the original movement again if needed.`;
    if (!has(action, "inventory.stock.manage"))
      return "It needs the inventory.stock.manage permission, which you don't have in this company.";
    const stock = action.sources.stock!;
    const { items } = await stock.assistantOperations!.call(stock, action.context, action.company, {
      kinds: ["reversal"],
      reversal_of: movement.id,
      states: ["draft", "submitted", "approved", "rejected"],
      limit: 1,
    });
    const open = items[0];
    return open
      ? `${open.code} already reverses ${movement.code} and is ${stateWords[open.state] ?? open.state}. Carry on with it ("submit ${open.code}") or cancel it first.`
      : undefined;
  },
  async execute(action, values, key, target) {
    const movement = target!.record as Movement;
    const reversal = await action.sources.stock!.create!(
      action.context,
      stockMovementInputSchema.parse({
        company_id: action.company,
        kind: "reversal",
        operation_id: movement.id,
        date: valueOf(values, "date"),
        reference: movement.code,
        reason: valueOf(values, "reason")!.trim(),
      }),
      key,
      randomUUID(),
    );
    return { id: reversal.id };
  },
  readBack: movementReadBack,
  expect: () => ({ state: "draft" }),
  nextStep: "The reversal is a draft: submit it to send it for approval.",
};

// ——— Opening stock ———

const stockLookup = (kind: "product" | "warehouse") => async (action: ActionContext, search: string) =>
  (
    await action.sources.stock!.lookups!(
      action.context,
      stockLookupQuerySchema.parse({ company_id: action.company, kind, search, limit: 25 }),
    )
  ).items.map((item) => ({
    value: item.id,
    code: item.code,
    name: item.name,
    label: `${item.code} · ${item.name}`,
    ...(item.unit ? { meta: { unit: item.unit } } : {}),
  }));

const quantityPattern = /^(0|[1-9]\d{0,11})(\.\d{1,4})?$/;
const valuePattern = /^(0|[1-9]\d{0,21})(\.\d{1,8})?$/;
const openingQuantity: ActionField = {
  key: "quantity",
  label: "Quantity",
  prompt: "How much of it is held there?",
  required: true,
  input: "amount",
  async parse(text, _action, scope) {
    const cleaned = text
      .trim()
      .replace(/(?<=\d),(?=\d{3}\b)/g, "")
      .replace(/\s*(?:units?|pcs|pieces|each)$/i, "");
    if (!quantityPattern.test(cleaned) || !/[1-9]/.test(cleaned))
      return { error: "Enter a quantity greater than zero, such as 10 or 2.5 (up to 4 decimal places)." };
    const unit = scope.line?.values.product_id?.meta?.unit;
    return { value: cleaned, display: unit ? `${quantityText(cleaned)} ${unit}` : quantityText(cleaned) };
  },
};
/** Its total cost; "30 each" (or "@ 30") is the cost per unit, multiplied by the quantity. */
const openingValue: ActionField = {
  key: "value",
  label: "Value",
  prompt: 'What is that quantity worth in total, at cost? You can also give a cost per unit, such as "30 each".',
  required: true,
  input: "amount",
  async parse(text, _action, scope) {
    const cleaned = text
      .trim()
      .replace(/^[a-z]{3}\s*/i, "")
      .replace(/(?<=\d),(?=\d{3}\b)/g, "");
    const each =
      /^(?:at |@ ?)?(\d+(?:\.\d+)?)(?: ?[a-z]{3})? ?(?:each|per unit|a unit|\/ ?unit)$|^(?:at |@ ?)(\d+(?:\.\d+)?)$/i.exec(
        cleaned,
      );
    const quantity = scope.line?.values.quantity?.value;
    const total = each && quantity ? times(quantity, (each[1] ?? each[2])!) : cleaned;
    if (!valuePattern.test(total) || (total.split(".")[1]?.length ?? 0) > 8)
      return { error: 'Enter the total value, such as 30000 or 1,250.50, or a cost per unit such as "30 each".' };
    return { value: total, display: each ? `${money(total)} (${money(each[1] ?? each[2]!)} each)` : money(total) };
  },
};
const openingLines: ActionField = {
  key: "lines",
  label: "Products",
  prompt: "",
  required: true,
  lines: {
    noun: "product",
    min: 1,
    // Up to 50 lines (4 questions each) so the whole request fits one edit form; Stock takes up to 100.
    max: 50,
    fields: [
      recordField("product_id", "Product", "Which product? Type its code or name.", stockLookup("product"), {
        noun: "stock-tracked product",
      }),
      recordField("warehouse_id", "Warehouse", "In which warehouse is it held?", stockLookup("warehouse"), {
        noun: "active warehouse",
      }),
      openingQuantity,
      openingValue,
    ],
    describe: (line) =>
      `${line.product_id?.display ?? "?"} in ${line.warehouse_id?.display ?? "?"} × ${line.quantity?.display ?? "?"} = ${line.value?.display ?? "?"}`,
  },
  // Asked line by line through `lines`, never as one answer.
  async parse() {
    return { error: "" };
  },
};
const openingSchema = stockMovementInputSchema.options.find((option) => option.shape.kind.value === "opening")!;

export const stockOpeningCreate: ActionDefinition = {
  id: "stock-opening.create",
  mode: "create",
  noun: "opening stock entry",
  label: "New opening stock entry",
  record: "stock-movement",
  permissions: ["inventory.stock.read", "inventory.stock.manage"],
  available: (sources) => Boolean(sources.stock?.create && sources.stock.lookups && sources.stock.get),
  fields: [
    dateField("date", "Opening date", "As of what date is this stock held?"),
    openingLines,
    {
      ...textField("reference", "Reference", "Any reference for it? Skip if none.", z.string().trim().max(160)),
      skipped: "None",
    },
    {
      ...reasonField(false, "Why is it being recorded? Skip to say it was added in the assistant chat."),
      skipped: "Added in the assistant chat",
    },
  ],
  form: {
    schema: openingSchema,
    set: {
      company_id: "The company in use.",
      kind: "Always opening.",
      dimensions: "None: Stock's screen sets no dimensions on opening stock either.",
      "lines.variance_reason": "Only for manufacturing issues, never opening stock.",
    },
  },
  problem(values) {
    const pairs = linesOf(values, "lines").map((line) => `${line.product_id?.value}|${line.warehouse_id?.value}`);
    return new Set(pairs).size !== pairs.length ? "Use one line per product and warehouse." : undefined;
  },
  async execute(action, values, key) {
    return action.sources.stock!.create!(
      action.context,
      stockMovementInputSchema.parse({
        company_id: action.company,
        kind: "opening",
        date: valueOf(values, "date"),
        reference: valueOf(values, "reference") ?? "",
        reason: valueOf(values, "reason")?.trim() || "Opening stock added in the assistant chat.",
        lines: linesOf(values, "lines").map((line) => ({
          product_id: line.product_id!.value,
          warehouse_id: line.warehouse_id!.value,
          quantity: line.quantity!.value,
          value: line.value!.value,
        })),
      }),
      key,
      randomUUID(),
    );
  },
  readBack: movementReadBack,
  expect: () => ({ state: "draft" }),
  nextStep:
    "It is a draft in Stock and moves nothing yet: submit it, then another user approves it and a user other than you posts it.",
};

export const stockMovementActions: readonly ActionDefinition[] = [
  stockOpeningCreate,
  ...stockMovementSteps,
  stockMovementReverse,
];

// ——— What people ask ———

const lead = String.raw`^(?:please |can you |could you |i want to |i need to |i'd like to |let'?s )?`;
const openingWords = new RegExp(
  String.raw`${lead}(?:(?:create|add|record|enter|make|post|set up|load|put in|bring in) (?:an? |the |some |our )?(?:new )?opening (?:stock|inventory|balances? (?:of|for) (?:stock|inventory)|stock balances?|quantit(?:y|ies))(?: entry| entries)?|(?:new )?opening stock(?: entry)?)\b`,
  "i",
);
/**
 * Stock has no adjustment movement (gains, losses, write-offs, counts): said plainly, with what the
 * chat can do instead (requests.ts moveRequests). Never turned into opening stock or a reversal.
 */
export const stockAdjustmentRequest =
  /\b(?:stock|inventory|quantity) (?:adjustments?|write[- ]?(?:offs?|downs?)|counts?|takes?|corrections?)\b|\badjust(?:ing|ment)? (?:the |our |a )?(?:stock|inventory|quantity|quantities|on[- ]hand)\b|\bwrite[- ]?(?:off|down) (?:the |some |our )?(?:stock|inventory|items?|goods|products?)\b|\b(?:physical|cycle) (?:stock )?counts?\b|\b(?:increase|decrease|reduce|correct) (?:the )?(?:stock|inventory|on[- ]hand)(?: quantity| level)?\b|\b(?:damaged|lost|expired|missing|shrinkage|stolen) (?:stock|inventory|goods|items?)\b/i;
export const stockAdjustmentMessage =
  'Stock adjustments (counts, write-offs, damaged or lost stock) aren\'t available in Nexora yet: Stock has no adjustment movement to record one. A posted movement that was wrong can be reversed ("reverse STK-001"), and opening stock can be recorded ("add opening stock").';

/** "Add opening stock", "record opening stock for PRD-001": starts an opening stock entry. */
export function matchOpeningStockRequest(
  question: string,
): { definition: ActionDefinition; request: { fields?: Record<string, string> } } | undefined {
  const text = question.trim().replace(/\s+/g, " ");
  return openingWords.test(text) ? { definition: stockOpeningCreate, request: {} } : undefined;
}
