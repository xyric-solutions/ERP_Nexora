import { randomUUID } from "node:crypto";
import {
  inventoryDirectoryQuerySchema,
  productLookupQuerySchema,
  stockActionSchema,
  stockMovementInputSchema,
  stockTransferInputSchema,
  type StockOperation,
  type StockTransfer,
} from "@nexora/contracts";
import { z } from "zod";
import { units as exact } from "../aggregates.js";
import { quantityText, stockBalances } from "../inventory-questions.js";
import type { ActionRequest } from "./engine.js";
import {
  companyToday,
  dateField,
  linesOf,
  readableDate,
  recordField,
  textField,
  valueOf,
  type ActionContext,
  type ActionDefinition,
  type ActionField,
  type ActionTarget,
  type FieldChoice,
  type FieldValues,
} from "./fields.js";

/**
 * Stock transfers (assistant plan, Phase I, I3). A transfer (ST-) is a request to move products
 * from one warehouse to another, saved through Inventory's own saveTransfer. It moves no stock by
 * itself: Stock's transfer movement (STK-) made from it does, through Stock's maker-checker rule:
 * submitted by whoever sends it (the movement is created then, if it isn't yet), approved by
 * another user with inventory.stock.approve, posted by a user other than its maker with
 * inventory.stock.post, or cancelled by its maker while a draft or rejected. Every step is the
 * Stock screen's own action with the movement's version and a fresh request key.
 */

type Transfer = StockTransfer;
type Movement = StockOperation;
interface TransferTarget {
  transfer: Transfer;
  movement: Movement | null;
}

const has = (action: ActionContext, permission: string) => action.context.actor.permissions.includes(permission);
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const quantity = z
  .string()
  .regex(/^\d{1,12}(\.\d{1,4})?$/)
  .refine((value) => Number(value) > 0);

/** A transfer's state: its latest Stock movement's, or draft while none is made (as Inventory shows it). */
const stateOf = (target: TransferTarget) => target.movement?.state ?? "draft";

// ——— Finding records ———

const inventory = (action: ActionContext) => action.sources.warehouses!;

async function findTransfer(action: ActionContext, code: string): Promise<Transfer | undefined> {
  const source = inventory(action);
  // Called on the repository itself: its methods use `this`.
  const { items } = await source.transfers!(
    action.context,
    inventoryDirectoryQuerySchema
      .omit({ status: true })
      .parse({ company_id: action.company, search: code.trim(), limit: 20 }),
  );
  return items.find((item) => item.code.toUpperCase() === code.trim().toUpperCase());
}

async function movementOf(action: ActionContext, transfer: Transfer): Promise<Movement | null> {
  const stock = action.sources.stock;
  if (!stock?.assistantOperationForSource) return null;
  return stock.assistantOperationForSource(action.context, action.company, "transfer", transfer.id);
}

const lookup = (kind: "warehouse" | "product") => async (action: ActionContext, search: string) =>
  (
    await inventory(action).lookups(
      action.context,
      productLookupQuerySchema.parse({ company_id: action.company, kind, surface: "transfers", search, limit: 25 }),
    )
  ).items;

// ——— The request form ———

const warehouseField = (key: "from_warehouse_id" | "to_warehouse_id", label: string, prompt: string): ActionField =>
  recordField(
    key,
    label,
    prompt,
    async (action, search) =>
      (await lookup("warehouse")(action, search)).map((item) => ({
        value: item.id,
        code: item.code,
        name: item.name,
        label: `${item.code} · ${item.name}`,
      })),
    { noun: "active warehouse" },
  );

/** Units a line's product moves in, carried on the product answer ("[{id,name}]", its own unit first). */
const unitsOf = (line?: FieldValues): FieldChoice[] => {
  try {
    return (JSON.parse(line?.product_id?.meta?.units ?? "[]") as { id: string; name: string }[]).map((unit) => ({
      label: unit.name,
      value: unit.id,
    }));
  } catch {
    return [];
  }
};

const productBase = recordField(
  "product_id",
  "Product",
  "Which product moves? Type its code or name.",
  async (action, search) =>
    (await lookup("product")(action, search)).map((item) => ({
      value: item.id,
      code: item.code,
      name: item.name,
      label: `${item.code} · ${item.name}`,
      meta: { unit: item.unit ?? "" },
    })),
  { noun: "stock-tracked product" },
);
const productField: ActionField = {
  ...productBase,
  async parse(text, action, scope) {
    const picked = await productBase.parse(text, action, scope);
    const units = action.sources.products?.units;
    if ("error" in picked || !units) return picked;
    try {
      const choices = await units.choices(action.context, action.company, picked.value, "transfers");
      return {
        ...picked,
        meta: {
          ...picked.meta,
          units: JSON.stringify(choices.items.map((item) => ({ id: item.unit.id, name: item.unit.name }))),
        },
      };
    } catch {
      return picked;
    }
  },
};

const unitField: ActionField = {
  key: "unit_id",
  label: "Unit",
  prompt: "Which unit is that quantity in?",
  required: false,
  input: "choice",
  skipped: "The product's own unit",
  applies: (scope) => unitsOf(scope.line?.values).length > 1,
  choices: async (_action, scope) => unitsOf(scope.line?.values),
  async parse(text, _action, scope) {
    const units = unitsOf(scope.line?.values);
    const wanted = text.trim().toLowerCase();
    const match = units.find((unit) => unit.value.toLowerCase() === wanted || unit.label.toLowerCase() === wanted);
    return match
      ? { value: match.value, display: match.label }
      : { error: `Choose one of: ${units.map((unit) => unit.label).join(", ")}.` };
  },
};

const quantityField: ActionField = {
  key: "quantity",
  label: "Quantity",
  prompt: "How much of it moves?",
  required: true,
  input: "amount",
  async parse(text, _action, scope) {
    const cleaned = text
      .trim()
      .replace(/(?<=\d),(?=\d{3}\b)/g, "")
      .replace(/\s*(?:units?|pcs|pieces|each)$/i, "");
    if (!quantity.safeParse(cleaned).success)
      return { error: "Enter a quantity greater than zero, such as 10 or 2.5 (up to 4 decimal places)." };
    const unit = scope.line?.values.product_id?.meta?.unit;
    return { value: cleaned, display: unit ? `${quantityText(cleaned)} ${unit}` : quantityText(cleaned) };
  },
};

const lineFields: ActionField = {
  key: "lines",
  label: "Products",
  prompt: "",
  required: true,
  lines: {
    noun: "product",
    min: 1,
    // Up to 75 products, so the whole request fits one edit form; Stock transfers takes up to 100 on its screen.
    max: 75,
    fields: [productField, quantityField, unitField],
    describe: (line) =>
      `${line.product_id?.display ?? "?"} × ${line.quantity?.value ?? "?"} ${line.unit_id?.display ?? line.product_id?.meta?.unit ?? ""}`.trim(),
  },
  // Asked line by line through `lines`, never as one answer.
  async parse() {
    return { error: "" };
  },
};

const shape = stockTransferInputSchema.shape;

export const stockTransferCreate: ActionDefinition = {
  id: "stock-transfer.create",
  mode: "create",
  noun: "stock transfer",
  label: "New stock transfer",
  record: "stock-transfer",
  // saveTransfer: Inventory's write permission and Stock's read permission, both in this company.
  permissions: ["inventory.item.create", "inventory.stock.read"],
  available: (sources) => Boolean(sources.warehouses?.saveTransfer && sources.warehouses.transfers),
  fields: [
    warehouseField("from_warehouse_id", "From", "Which warehouse does the stock leave from?"),
    warehouseField("to_warehouse_id", "To", "Which warehouse does it go to?"),
    dateField("transfer_date", "Transfer date", "On what date does it move?"),
    lineFields,
    { ...textField("reference", "Reference", "Any reference for it? Skip if none.", shape.reference), skipped: "None" },
    { ...textField("notes", "Notes", "Any notes? Skip if none.", shape.notes), skipped: "None" },
  ],
  form: {
    schema: stockTransferInputSchema,
    set: {
      company_id: "The company in use.",
      expected_version: "Only for changes to an existing transfer.",
      from_location_id: "Optional. Set in the Stock Transfer form when needed.",
      from_project_id: "Optional. Set in the Stock Transfer form when needed.",
      to_location_id: "Optional. Set in the Stock Transfer form when needed.",
      to_project_id: "Optional. Set in the Stock Transfer form when needed.",
      "lines.details": "Optional line details are entered in the Stock Transfer form.",
    },
  },
  problem(values) {
    const from = valueOf(values, "from_warehouse_id");
    if (from && from === valueOf(values, "to_warehouse_id")) return "Choose a different destination warehouse.";
    const products = linesOf(values, "lines").map((line) => line.product_id?.value);
    if (new Set(products).size !== products.length) return "Use one line per product.";
    return undefined;
  },
  /** What the source warehouse holds of each product now (Stock's posted ledger), when it can be read. */
  async preview(action, values) {
    const from = valueOf(values, "from_warehouse_id");
    const stock = action.sources.stock;
    if (!from || !stock?.workspace) return {};
    const lines = linesOf(values, "lines").slice(0, 10);
    const rows: { field: string; value: string }[] = [];
    const short: string[] = [];
    const today = await companyToday(action);
    for (const line of lines) {
      const product = line.product_id;
      if (!product) continue;
      try {
        const { rows: balances } = await stockBalances(
          { workspace: stock.workspace.bind(stock) },
          action.context,
          action.company,
          today,
          { warehouse_id: from, product_id: product.value },
        );
        const held = balances.reduce((sum, row) => sum + exact(row.quantity), 0n);
        const unit = product.meta?.unit ?? "";
        rows.push({
          field: `Held in ${values.from_warehouse_id!.display.split(" · ").at(-1)}`,
          value: `${product.display.split(" · ")[0]}: ${quantityText((Number(held) / 1e8).toString())} ${unit}`.trim(),
        });
        // Only the product's own unit can be compared here; another unit is converted by Stock.
        const ownUnit = !line.unit_id || line.unit_id.display === unit;
        if (ownUnit && exact(line.quantity?.value ?? "0") > held) short.push(product.display.split(" · ")[0]!);
      } catch {
        return {};
      }
    }
    return short.length
      ? {
          rows,
          problem: `${short.join(", ")} ${short.length === 1 ? "has" : "have"} less stock in the source warehouse than you're moving; Stock will refuse to post it.`,
        }
      : { rows };
  },
  async execute(action, values, key) {
    return (
      await inventory(action).saveTransfer!(
        action.context,
        null,
        stockTransferInputSchema.parse({
          company_id: action.company,
          from_warehouse_id: valueOf(values, "from_warehouse_id"),
          to_warehouse_id: valueOf(values, "to_warehouse_id"),
          transfer_date: valueOf(values, "transfer_date"),
          reference: valueOf(values, "reference") ?? "",
          notes: valueOf(values, "notes") ?? "",
          lines: linesOf(values, "lines").map((line) => ({
            product_id: line.product_id!.value,
            quantity: line.quantity!.value,
            ...(line.unit_id ? { unit_id: line.unit_id.value } : {}),
          })),
        }),
        key,
        randomUUID(),
      )
    ).record;
  },
  readBack: transferReadBack,
  expect: () => ({ state: "draft" }),
  nextStep: "It moves no stock yet: submitting it sends it to Stock, where another user approves it and it is posted.",
};

async function transferReadBack(action: ActionContext, id: string) {
  const transfer = await inventory(action).getTransfer!(action.context, action.company, id);
  const movement = await movementOf(action, transfer);
  const state = movement?.state ?? "draft";
  return {
    name: `from ${transfer.from_warehouse_name} to ${transfer.to_warehouse_name}`,
    evidence: {
      source: "stock-transfer" as const,
      record_id: transfer.id,
      label: transfer.code,
      detail: `${transfer.from_warehouse_name} → ${transfer.to_warehouse_name} · ${readableDate(transfer.transfer_date)} · ${transfer.lines.length} product${transfer.lines.length === 1 ? "" : "s"} · ${capital(state)}${movement ? ` (${movement.code})` : ""}`,
    },
    facts: {
      state,
      mine: movement ? (movement.maker_id === action.context.actor.userId ? "yes" : "no") : "yes",
    },
  };
}

// ——— Steps ———

type Act = "submit" | "approve" | "reject" | "post" | "cancel";

const stateWords: Record<string, string> = {
  draft: "a draft (not sent to Stock yet)",
  submitted: "waiting for approval in Stock",
  approved: "approved and waiting to be posted",
  rejected: "rejected in Stock",
  posted: "posted: the stock has moved",
  reversed: "posted and then reversed",
  cancelled: "cancelled",
};

async function loadTransfer(action: ActionContext, identifier: string): Promise<ActionTarget | undefined> {
  const transfer = await findTransfer(action, identifier);
  if (!transfer) return undefined;
  const movement = await movementOf(action, transfer);
  const target: TransferTarget = { transfer, movement };
  const products = transfer.lines
    .slice(0, 5)
    .map((line) => `${line.product_code} ${line.product_name} × ${quantityText(line.quantity)} ${line.unit}`);
  return {
    id: transfer.id,
    code: transfer.code,
    name: `from ${transfer.from_warehouse_name} to ${transfer.to_warehouse_name}`,
    version: transfer.version,
    record: target,
    state: stateOf(target),
    values: {},
    facts: [
      { field: "Transfer", value: transfer.code },
      { field: "From", value: transfer.from_warehouse_name },
      { field: "To", value: transfer.to_warehouse_name },
      { field: "Date", value: readableDate(transfer.transfer_date) },
      {
        field: "Products",
        value: `${products.join("; ")}${transfer.lines.length > 5 ? ` and ${transfer.lines.length - 5} more` : ""}`,
      },
      {
        field: "Stock movement",
        value: movement ? `${movement.code} · ${capital(movement.state)}` : "Not sent to Stock yet",
      },
    ],
  };
}

/** Why the current user can't take this step now (undefined when they can). */
function blocked(act: Act, target: TransferTarget, action: ActionContext): string | undefined {
  const { transfer, movement } = target;
  const mine = movement?.maker_id === action.context.actor.userId;
  const need = (permission: string) =>
    has(action, permission)
      ? undefined
      : `It needs the ${permission} permission, which you don't have in this company.`;
  const independent = (verb: string) =>
    `${movement!.code} needs a different user with inventory.stock.${verb === "post" ? "post" : "approve"}: nobody ${verb}s a stock movement they sent (Stock's maker-checker rule).`;
  switch (act) {
    case "submit":
      if (!movement) return need("inventory.stock.manage");
      if (!mine) return `Only whoever sent ${transfer.code} to Stock can submit ${movement.code} again.`;
      return need("inventory.stock.manage");
    case "cancel":
      if (!movement)
        return `${transfer.code} hasn't been sent to Stock, so there is nothing to cancel: it moves no stock unless it is submitted. Nexora keeps transfer requests; it has no cancel for an unsent one.`;
      if (!mine) return `Only whoever sent ${transfer.code} to Stock can cancel ${movement.code}.`;
      return need("inventory.stock.manage");
    case "approve":
    case "reject":
      if (mine) return independent(act);
      return need("inventory.stock.approve");
    case "post":
      if (mine) return independent("post");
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
  cancel: "draft",
};
const reasonText = z.string().trim().min(3).max(500);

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
    id: `stock-transfer.${act}`,
    mode: "step",
    record: "stock-transfer",
    noun: "stock transfer",
    label: options.label,
    done: options.done,
    verbs: [act],
    from: options.from,
    example: "ST-001",
    permissions: ["inventory.stock.read", options.permission],
    available: (sources) =>
      Boolean(
        sources.warehouses?.transfers &&
        sources.warehouses.getTransfer &&
        sources.stock?.assistantOperationForSource &&
        sources.stock.create,
      ),
    fields: options.reason
      ? [
          {
            ...textField(
              "reason",
              "Reason",
              options.reason === "required" ? "Why is it being rejected?" : "Any note with it? Skip if none.",
              options.reason === "required" ? reasonText : reasonText.or(z.literal("")),
              { required: options.reason === "required", hint: "Give a reason of 3 to 500 characters." },
            ),
            ...(options.reason === "optional" ? { skipped: "None given" } : {}),
          },
        ]
      : [],
    notice: options.notice,
    ...(options.manual ? { manual: true } : {}),
    // Approving and posting are offered only to someone other than whoever sent it.
    offer: (facts) => (["approve", "reject", "post"].includes(act) ? facts.mine !== "yes" : facts.mine !== "no"),
    load: loadTransfer,
    missing: (identifier) =>
      `I couldn't find a stock transfer "${identifier.trim()}". Check its code (ST- and a number); ask "list stock transfers" or see them in Inventory › Stock transfers.`,
    stateLabel: (state) => `is ${stateWords[state] ?? state}`,
    async ready(action, target) {
      return blocked(act, target.record as TransferTarget, action);
    },
    async execute(action, values, key, target) {
      const { transfer } = target!.record as TransferTarget;
      const reason = valueOf(values, "reason")?.trim() || reasons[act];
      const stock = action.sources.stock!;
      // Read again: the movement may have moved on since the summary (Stock checks the version too).
      let movement = await movementOf(action, transfer);
      if (act === "submit" && !movement)
        movement = await stock.create!(
          action.context,
          stockMovementInputSchema.parse({
            company_id: action.company,
            kind: "transfer",
            source_id: transfer.id,
            date: transfer.transfer_date,
            reference: transfer.code,
            reason,
          }),
          `${key}.prepare`,
          randomUUID(),
        );
      if (!movement) throw new Error("The stock movement was not found.");
      await stock.action(
        action.context,
        movement.id,
        stockActionSchema.parse({
          company_id: action.company,
          expected_version: movement.version,
          action: act,
          reason,
        }),
        key,
        randomUUID(),
      );
      return { id: transfer.id };
    },
    readBack: transferReadBack,
    expect: () => ({ state: outcomes[act] }),
  };
}

export const stockTransferSteps: readonly ActionDefinition[] = [
  step("submit", {
    label: "Submit stock transfer",
    done: "Submitted",
    from: ["draft", "rejected"],
    permission: "inventory.stock.manage",
    notice:
      "Submitting sends it to Stock as a transfer movement for approval; no stock moves yet. Another user with inventory.stock.approve approves it, then a user other than you with inventory.stock.post posts it.",
  }),
  step("approve", {
    label: "Approve stock transfer",
    done: "Approved",
    from: ["submitted"],
    permission: "inventory.stock.approve",
    notice: "Approving checks the movement again against current stock; it is then ready to post. No stock moves yet.",
    reason: "optional",
  }),
  step("reject", {
    label: "Reject stock transfer",
    done: "Rejected",
    from: ["submitted", "approved"],
    permission: "inventory.stock.approve",
    notice: "Rejecting sends it back to whoever submitted it, to resubmit or cancel. No stock moves.",
    reason: "required",
  }),
  step("post", {
    label: "Post stock transfer",
    done: "Posted",
    from: ["approved"],
    permission: "inventory.stock.post",
    notice:
      "Posting moves the stock from one warehouse to the other at its cost and writes the stock journal; only a reversal in Stock undoes it.",
  }),
  step("cancel", {
    label: "Cancel stock transfer",
    done: "Cancelled",
    from: ["draft", "rejected"],
    permission: "inventory.stock.manage",
    notice:
      "Cancelling withdraws its movement from Stock; the transfer request stays as an unsent draft that moves nothing.",
    manual: true,
  }),
];

export const stockTransferActions: readonly ActionDefinition[] = [stockTransferCreate, ...stockTransferSteps];

// ——— What people ask ———

const lead = String.raw`^(?:please |can you |could you |i want to |i need to |i'd like to |let'?s )?`;
/** A place a stock request names: a warehouse code, or words that make it a warehouse. */
const warehouseLike = /\bWH-\d{3,10}\b|\b(?:warehouse|store|godown|depot)\b/i;
const moveWithPlaces = new RegExp(
  String.raw`${lead}(?:move|transfer|shift|send) (?:(\d[\d,]*(?:\.\d{1,4})?) (?:(?:units?|pcs|pieces|each) )?(?:of )?)?(?:the )?(.+?) from (?:the )?(.+?) to (?:the )?(.+?)[.!?]?$`,
  "i",
);
const moveStock = new RegExp(
  String.raw`${lead}(?:move|transfer|shift) (?:the |some )?(?:stock|inventory|items?|goods|products?)\b`,
  "i",
);
const noun = /(?:stock|inventory|warehouse) (?:transfers?|moves?|movements? between warehouses)/;
const createWords = new RegExp(
  String.raw`${lead}(?:create|add|make|record|raise|enter|draft|prepare|new|start|request) (?:a |an )?(?:new )?${noun.source}[.!?]?$`,
  "i",
);

/**
 * "Move 10 PRD-001 from WH-002 to WH-003", "transfer 5 Pro LED Panel from Lahore Warehouse 1 to
 * Karachi Warehouse 1", "move stock from WH-002 to WH-003", "create a stock transfer". Undefined
 * for anything else, such as money moved between bank accounts.
 */
export function matchStockTransferRequest(
  question: string,
): { definition: ActionDefinition; request: ActionRequest } | undefined {
  const text = question.trim().replace(/\s+/g, " ");
  const places = moveWithPlaces.exec(text);
  if (places) {
    const [, amount, what, from, to] = places;
    if (warehouseLike.test(from!) || warehouseLike.test(to!)) {
      const fields: Record<string, string> = { from_warehouse_id: from!, to_warehouse_id: to! };
      if (!/^(?:stock|inventory|items?|goods|products?|some stock)$/i.test(what!.trim())) {
        fields["lines.0.product_id"] = what!.trim();
        if (amount) fields["lines.0.quantity"] = amount;
      }
      return { definition: stockTransferCreate, request: { fields } };
    }
    return undefined;
  }
  if (moveStock.test(text) || createWords.test(text)) return { definition: stockTransferCreate, request: {} };
  return undefined;
}
