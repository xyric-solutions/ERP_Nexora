import { randomUUID } from "node:crypto";
import {
  expectedBatchMaterials,
  materialBalanceQuerySchema,
  stockLookupQuerySchema,
  stockMovementInputSchema,
  type ManufacturingOrder,
  type StockOperation,
} from "@nexora/contracts";
import { z } from "zod";
import { units } from "../aggregates.js";
import { quantityText } from "../inventory-questions.js";
import type { ActionRequest } from "./engine.js";
import { loadOrder, orderMissing } from "./manufacturing.js";
import {
  dateField,
  readableDate,
  recordField,
  textField,
  valueOf,
  type ActionContext,
  type ActionDefinition,
  type ActionField,
  type FieldChoice,
  type FieldValues,
} from "./fields.js";

/**
 * Production through Stock (assistant plan, Phase M, M3). From an approved manufacturing order the
 * chat drafts Stock's own movements:
 * - a material issue (manufacturing_issue): the order's approved materials for a number of its
 *   batches, scaled exactly as Stock checks them (no variance), from each material's warehouse;
 * - a completion (manufacturing_completion): output of a posted issue into a finished-goods
 *   warehouse, with the charges review reason Stock asks for when the recipe estimates charges;
 * - a production charge (manufacturing_charge): part of a posted expense journal line allocated
 *   to a posted issue not yet completed.
 * Each is a draft movement (STK-) that moves nothing until it goes through Stock's maker-checker
 * steps (I4): submitted by its maker, approved by another user, posted by a user other than its
 * maker. Only one movement of a kind waits per batch at a time, so Stock's quantities stay exact.
 */

type Movement = StockOperation;
const open: Movement["state"][] = ["draft", "submitted", "approved", "rejected"];
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const amount = (value: string | bigint, unit?: string | null) =>
  `${quantityText(typeof value === "bigint" ? decimal(value) : value)}${unit ? ` ${unit}` : ""}`;
const scale = 10n ** 8n;
function decimal(value: bigint) {
  const fraction = (value % scale).toString().padStart(8, "0").replace(/0+$/, "");
  return `${value / scale}${fraction ? `.${fraction}` : ""}`;
}
const stateWords: Record<string, string> = {
  draft: "a draft",
  submitted: "waiting for approval",
  approved: "approved, waiting to be posted",
  rejected: "rejected",
};
const reasonText = z.string().trim().min(3).max(500);
const reasonField = (prompt: string, skipped: string): ActionField => ({
  ...textField("reason", "Reason", prompt, reasonText.or(z.literal("")), {
    hint: "Give a reason of 3 to 500 characters.",
  }),
  skipped,
});

// ——— Reading an order's batches ———

async function operations(
  action: ActionContext,
  filter: { kinds: Movement["kind"][]; states: Movement["state"][]; source_ids: string[] },
) {
  const stock = action.sources.stock!;
  // Called on the repository itself: its methods use `this`.
  return (await stock.assistantOperations!.call(stock, action.context, action.company, { ...filter, limit: 100 }))
    .items;
}
const orderOf = async (action: ActionContext, values: FieldValues) =>
  action.sources.manufacturing!.getOrder(action.context, action.company, valueOf(values, "_order")!);

interface Batch {
  issue: Movement;
  /** Batches of the issue (in the order's unit) not completed yet, nor waiting on a completion. */
  left: bigint;
  /** A completion of it not posted yet. */
  waiting?: Movement;
  completed: boolean;
}
const issueQuantity = (issue: Movement) => (issue.input.kind === "manufacturing_issue" ? issue.input.quantity : "0");

/** The order's posted issues, and how much of each is completed or waiting on a completion. */
async function batchesOf(
  action: ActionContext,
  order: ManufacturingOrder,
): Promise<{ batches: Batch[]; waitingIssues: Movement[] }> {
  const [posted, waitingIssues] = await Promise.all([
    operations(action, { kinds: ["manufacturing_issue"], states: ["posted"], source_ids: [order.id] }),
    operations(action, { kinds: ["manufacturing_issue"], states: open, source_ids: [order.id] }),
  ]);
  const completions = posted.length
    ? await operations(action, {
        kinds: ["manufacturing_completion"],
        states: ["posted", ...open],
        source_ids: posted.map((issue) => issue.id),
      })
    : [];
  const batches = posted
    .map((issue) => {
      const own = completions.filter(
        (entry) => entry.input.kind === "manufacturing_completion" && entry.input.source_id === issue.id,
      );
      const done = own
        .filter((entry) => entry.state === "posted")
        .reduce(
          (sum, entry) => sum + units(entry.input.kind === "manufacturing_completion" ? entry.input.quantity : "0"),
          0n,
        );
      const waiting = own.find((entry) => entry.state !== "posted");
      const left = units(issueQuantity(issue)) - done;
      return { issue, left: left > 0n ? left : 0n, completed: done > 0n, ...(waiting ? { waiting } : {}) };
    })
    .sort((a, b) => a.issue.code.localeCompare(b.issue.code, "en", { numeric: true }));
  return { batches, waitingIssues };
}

const mentioned = (movements: Movement[]) =>
  movements.map((entry) => `${entry.code} (${stateWords[entry.state] ?? entry.state})`).join(", ");

/** "STK-497 · 10 Each left" choices for a batch question. */
function batchChoices(batches: Batch[], unit: string, ofLeft = true): FieldChoice[] {
  return batches.map((batch) => ({
    value: batch.issue.code,
    label: `${batch.issue.code} · ${ofLeft ? `${amount(batch.left, unit)} left` : `issued ${readableDate(batch.issue.date)}`}`,
  }));
}
function batchField(prompt: string, eligible: (batches: Batch[]) => Batch[], ofLeft = true): ActionField {
  const options = async (action: ActionContext, values: FieldValues) => {
    const order = await orderOf(action, values);
    return batchChoices(eligible((await batchesOf(action, order)).batches), order.unit, ofLeft);
  };
  return {
    key: "batch",
    label: "Material issue",
    prompt,
    required: true,
    input: "choice",
    // Asked only when the order has more than one batch to choose from.
    applies: (scope) => Number(scope.values._batches?.value ?? "0") > 1,
    choices: (action, scope) => options(action, scope.values),
    async parse(text, action, scope) {
      const choices = await options(action, scope.values);
      const wanted = text.trim().split(" · ")[0]!.toUpperCase();
      const match = choices.find((choice) => choice.value.toUpperCase() === wanted);
      return match
        ? { value: match.value, display: match.label }
        : { error: `Choose one of: ${choices.map((choice) => choice.label).join(", ")}.` };
    },
  };
}
async function chosenBatch(action: ActionContext, values: FieldValues, eligible: (batches: Batch[]) => Batch[]) {
  const order = await orderOf(action, values);
  const batches = eligible((await batchesOf(action, order)).batches);
  const code = valueOf(values, "batch");
  return { order, batch: code ? batches.find((entry) => entry.issue.code === code) : batches[0] };
}

/** A quantity of the order's output, at most what is left (offered as "All N left"). */
function batchQuantityField(
  label: string,
  prompt: string,
  leftOf: (action: ActionContext, values: FieldValues) => Promise<{ left: bigint; unit: string }>,
): ActionField {
  return {
    key: "quantity",
    label,
    prompt,
    required: true,
    input: "amount",
    async choices(action, scope) {
      const { left, unit } = await leftOf(action, scope.values);
      return left > 0n ? [{ label: `All ${amount(left, unit)} left`, value: decimal(left) }] : [];
    },
    async parse(text, action, scope) {
      const { left, unit } = await leftOf(action, scope.values);
      const all = /^all\b/i.test(text.trim());
      const cleaned = all
        ? decimal(left)
        : text
            .trim()
            .replace(/(?<=\d),(?=\d{3}\b)/g, "")
            .replace(/\s*(?:units?|pcs|pieces|each)$/i, "");
      if (!/^\d{1,12}(\.\d{1,4})?$/.test(cleaned) || units(cleaned) <= 0n)
        return { error: "Enter a quantity greater than zero, such as 10 or 2.5 (up to 4 decimal places)." };
      if (units(cleaned) > left) return { error: `Only ${amount(left, unit)} is left; enter that or less.` };
      return { value: cleaned, display: amount(cleaned, unit) };
    },
  };
}

const stockWarehouses = async (action: ActionContext, search: string) =>
  (
    await action.sources.stock!.lookups!(
      action.context,
      stockLookupQuerySchema.parse({ company_id: action.company, kind: "warehouse", search, limit: 25 }),
    )
  ).items.map((item) => ({ value: item.id, code: item.code, name: item.name, label: `${item.code} · ${item.name}` }));
const finishedWarehouse = recordField(
  "warehouse_id",
  "Into warehouse",
  "Which warehouse does the finished output go into?",
  stockWarehouses,
  { noun: "active warehouse" },
);

async function productionReadBack(action: ActionContext, id: string) {
  const movement = await action.sources.stock!.get(action.context, action.company, id);
  const label =
    {
      manufacturing_issue: "material issue",
      manufacturing_completion: "production completion",
      manufacturing_charge: "production charge",
    }[movement.kind as "manufacturing_issue"] ?? movement.kind;
  return {
    name: `for ${movement.input.reference || "the order"}`,
    evidence: {
      source: "stock-movement" as const,
      record_id: movement.id,
      label: movement.code,
      detail: `${capital(label)} for ${movement.input.reference || "the order"} · ${readableDate(movement.date)} · ${capital(movement.state)}`,
    },
    facts: { state: movement.state, mine: movement.maker_id === action.context.actor.userId ? "yes" : "no" },
  };
}

const stepBase = {
  mode: "step" as const,
  record: "manufacturing-order",
  // Done, it is a Stock movement: its own steps (submit, approve, post) are offered next.
  follows: "stock-movement",
  // Each movement has its own quantity, date and note: nothing is carried from the order or the last one.
  fresh: true,
  noun: "manufacturing order",
  from: ["approved"],
  example: "MO-001",
  load: loadOrder,
  missing: orderMissing,
  stateLabel: (state: string) =>
    state === "approved" ? "is approved" : `is ${state === "draft" ? "a draft, not approved yet" : state}`,
  readBack: productionReadBack,
  expect: () => ({ state: "draft" }),
  nextStep:
    "It is a draft in Stock and moves nothing yet: submit it, then another user approves it and a user other than you posts it.",
};
const stockReady = (sources: ActionContext["sources"]) =>
  Boolean(sources.stock?.create && sources.stock.assistantOperations && sources.manufacturing);

// ——— Issuing materials ———

async function issueLeft(action: ActionContext, order: ManufacturingOrder) {
  const waiting = await operations(action, { kinds: ["manufacturing_issue"], states: open, source_ids: [order.id] });
  const left = units(order.quantity) - units(order.issued_quantity ?? "0");
  return { waiting, left: left > 0n ? left : 0n };
}

/** The materials an issue of `quantity` batches takes: the order's recipe, scaled as Stock checks it. */
function materialsFor(order: ManufacturingOrder, quantity: string, warehouse?: string) {
  const recipe = order.recipe!;
  return expectedBatchMaterials(recipe, order.issued_quantity ?? "0", quantity).map((line) => ({
    product_id: line.product_id,
    product_code: line.product_code,
    product_name: line.product_name,
    unit: line.unit,
    quantity: line.quantity,
    warehouse_id: line.warehouse_id ?? recipe.warehouse_id ?? warehouse ?? null,
    warehouse_name: line.warehouse_name,
  }));
}

export const productionIssue: ActionDefinition = {
  ...stepBase,
  id: "manufacturing-order.issue",
  label: "Issue materials for manufacturing order",
  done: "Drafted the material issue",
  verbs: ["issue materials for"],
  permissions: ["inventory.stock.manage", "inventory.stock.read", "manufacturing.order.read"],
  available: (sources) => stockReady(sources) && Boolean(sources.stock?.lookups),
  given: (target) => {
    const order = target.record as ManufacturingOrder;
    const unset = order.recipe?.lines.some((line) => !line.warehouse_id) && !order.recipe?.warehouse_id;
    return { _order: { value: order.id, display: "" }, _unset: { value: unset ? "yes" : "no", display: "" } };
  },
  async ready(action, target) {
    const order = target.record as ManufacturingOrder;
    if (!order.recipe)
      return `${order.code} has no recipe saved with it, so its materials can't be worked out here. Issue them on Stock's screen.`;
    const { waiting, left } = await issueLeft(action, order);
    if (waiting.length)
      return `${order.code} already has a material issue waiting in Stock: ${mentioned(waiting)}. Post or cancel it first, so the next one is scaled from what was really issued.`;
    if (left === 0n)
      return `Materials for all of ${order.code} (${amount(order.quantity, order.unit)}) are already issued.`;
    return undefined;
  },
  fields: [
    batchQuantityField(
      "Issued for",
      "How much of the order's output are materials issued for?",
      async (action, values) => {
        const order = await orderOf(action, values);
        return { left: (await issueLeft(action, order)).left, unit: order.unit };
      },
    ),
    dateField("date", "Issue date", "On what date are they issued?", { notFuture: true }),
    recordField(
      "warehouse_id",
      "From warehouse",
      "Some materials have no warehouse in the order's recipe. Which warehouse are they taken from?",
      stockWarehouses,
      { noun: "active warehouse", applies: (scope) => scope.values._unset?.value === "yes" },
    ),
    reasonField(
      "Any note with it? Skip to say it was issued from the assistant chat.",
      "Issued from the assistant chat",
    ),
  ],
  notice:
    "This drafts a material issue in Stock with the order's approved materials, scaled to that quantity; nothing leaves stock until another user approves it and it is posted.",
  async preview(action, values) {
    const quantity = valueOf(values, "quantity");
    if (!valueOf(values, "_order") || !quantity) return {};
    const order = await orderOf(action, values);
    const lines = materialsFor(order, quantity, valueOf(values, "warehouse_id"));
    const balance = action.sources.manufacturing!.materialBalance;
    const short: string[] = [];
    const rows: { field: string; value: string }[] = [];
    for (const line of lines.slice(0, 10)) {
      let held = "";
      if (balance && line.warehouse_id) {
        try {
          const found = await balance.call(
            action.sources.manufacturing!,
            action.context,
            materialBalanceQuerySchema.parse({
              company_id: action.company,
              surface: "orders",
              product_id: line.product_id,
              warehouse_id: line.warehouse_id,
            }),
          );
          if (found.on_hand !== null) {
            held = `; ${amount(found.on_hand, line.unit)} on hand${line.warehouse_name ? ` in ${line.warehouse_name}` : ""}`;
            if (units(line.quantity) > units(found.on_hand)) short.push(line.product_code);
          }
        } catch {
          // Availability is a help only: Stock checks it again when it is posted.
        }
      }
      rows.push({
        field: `Issues ${line.product_code}`,
        value: `${amount(line.quantity, line.unit)} ${line.product_name}${held}`,
      });
    }
    return short.length
      ? {
          rows,
          problem: `${short.join(", ")} ${short.length === 1 ? "has" : "have"} less on hand than this issue takes; Stock will refuse to post it.`,
        }
      : { rows };
  },
  async execute(action, values, key, target) {
    const order = await action.sources.manufacturing!.getOrder(action.context, action.company, target!.id);
    const quantity = valueOf(values, "quantity")!;
    const lines = materialsFor(order, quantity, valueOf(values, "warehouse_id"));
    const movement = await action.sources.stock!.create!(
      action.context,
      stockMovementInputSchema.parse({
        company_id: action.company,
        kind: "manufacturing_issue",
        source_id: order.id,
        quantity,
        date: valueOf(values, "date"),
        reference: order.code,
        reason: valueOf(values, "reason")?.trim() || `Materials issued for ${order.code} from the assistant chat.`,
        lines: lines.map((line) => ({
          product_id: line.product_id,
          warehouse_id: line.warehouse_id,
          quantity: line.quantity,
        })),
      }),
      key,
      randomUUID(),
    );
    return { id: movement.id };
  },
};

// ——— Completing production ———

const completable = (batches: Batch[]) => batches.filter((batch) => batch.left > 0n && !batch.waiting);

export const productionComplete: ActionDefinition = {
  ...stepBase,
  id: "manufacturing-order.complete",
  label: "Complete production for manufacturing order",
  done: "Drafted the production completion",
  verbs: ["complete production of"],
  permissions: ["inventory.stock.manage", "inventory.stock.read", "manufacturing.order.read"],
  available: (sources) => stockReady(sources) && Boolean(sources.stock?.lookups),
  given: (target) => {
    const order = target.record as ManufacturingOrder;
    return {
      _order: { value: order.id, display: "" },
      _charges: { value: order.recipe?.charges.length ? "yes" : "no", display: "" },
      _batches: target.values._batches ?? { value: "1", display: "" },
    };
  },
  async ready(action, target) {
    const order = target.record as ManufacturingOrder;
    const { batches, waitingIssues } = await batchesOf(action, order);
    const ready = completable(batches);
    // How many batches there are to choose from decides whether the batch is asked (kept hidden, see `given`).
    target.values = { ...target.values, _batches: { value: String(ready.length), display: "" } };
    if (ready.length) return undefined;
    const waiting = batches.flatMap((batch) => (batch.waiting ? [batch.waiting] : []));
    if (waiting.length)
      return `${order.code}'s output is already on a completion waiting in Stock: ${mentioned(waiting)}. Post or cancel it first.`;
    if (!batches.length)
      return `No material issue for ${order.code} is posted yet, so there is nothing to complete.${
        waitingIssues.length
          ? ` Its issue ${mentioned(waitingIssues)} must be posted first.`
          : ` Ask "issue materials for ${order.code}" first.`
      }`;
    return `Every posted material issue of ${order.code} is completed.`;
  },
  fields: [
    batchField("Which material issue is the output from?", completable),
    batchQuantityField("Output completed", "How much finished output is completed?", async (action, values) => {
      const { order, batch } = await chosenBatch(action, values, completable);
      return { left: batch?.left ?? 0n, unit: order.unit };
    }),
    finishedWarehouse,
    dateField("date", "Completion date", "On what date is it completed?", { notFuture: true }),
    {
      ...textField(
        "charges_review_reason",
        "Charges review",
        "The order's recipe estimates production charges. Have the actual charges been allocated, or why are they waived?",
        reasonText,
        { required: true, hint: "Give a reason of 3 to 500 characters." },
      ),
      applies: (scope) => scope.values._charges?.value === "yes",
    },
    reasonField(
      "Any note with it? Skip to say it was completed from the assistant chat.",
      "Completed from the assistant chat",
    ),
  ],
  notice:
    "This drafts a production completion in Stock: the finished output goes into the warehouse at the batch's cost (its materials and charges) once another user approves it and it is posted.",
  async preview(action, values) {
    if (!valueOf(values, "_order")) return {};
    const { order, batch } = await chosenBatch(action, values, completable);
    return batch
      ? {
          rows: [
            {
              field: "From material issue",
              value: `${batch.issue.code} · ${readableDate(batch.issue.date)} · ${amount(batch.left, order.unit)} left of ${amount(issueQuantity(batch.issue), order.unit)}`,
            },
          ],
        }
      : { problem: "That material issue has nothing left to complete." };
  },
  async execute(action, values, key, target) {
    const order = await action.sources.manufacturing!.getOrder(action.context, action.company, target!.id);
    const { batch } = await chosenBatch(action, { ...values, _order: { value: order.id, display: "" } }, completable);
    if (!batch) throw new Error("That material issue has nothing left to complete.");
    const review = valueOf(values, "charges_review_reason");
    const movement = await action.sources.stock!.create!(
      action.context,
      stockMovementInputSchema.parse({
        company_id: action.company,
        kind: "manufacturing_completion",
        source_id: batch.issue.id,
        quantity: valueOf(values, "quantity"),
        warehouse_id: valueOf(values, "warehouse_id"),
        date: valueOf(values, "date"),
        reference: order.code,
        reason: valueOf(values, "reason")?.trim() || `Production completed for ${order.code} from the assistant chat.`,
        ...(review ? { charges_review_reason: review } : {}),
      }),
      key,
      randomUUID(),
    );
    return { id: movement.id };
  },
};

// ——— Production charges ———

/** Charges go to a posted batch with no completion posted yet (Stock's rule). */
const chargeable = (batches: Batch[]) => batches.filter((batch) => !batch.completed && !batch.waiting);
const available = /available base amount (\d+(?:\.\d+)?)$/;

const expenseField = recordField(
  "journal_line_id",
  "Expense",
  "Which posted expense is allocated? Type its journal number or account.",
  async (action, search) =>
    (
      await action.sources.stock!.lookups!(
        action.context,
        stockLookupQuerySchema.parse({ company_id: action.company, kind: "production_expense", search, limit: 25 }),
      )
    ).items.map((item) => ({
      value: item.id,
      code: item.code.split(" / ")[0]!,
      name: item.name,
      label: `${item.code.split(" / ")[0]} · ${item.name}`,
      meta: { available: available.exec(item.name)?.[1] ?? "0" },
    })),
  { noun: "posted expense with an amount left to allocate" },
);
const chargeAmount: ActionField = {
  key: "amount",
  label: "Amount",
  prompt: "How much of it is allocated to this batch (in the base currency)?",
  required: true,
  input: "amount",
  async choices(_action, scope) {
    const left = scope.values.journal_line_id?.meta?.available;
    return left && units(left) > 0n ? [{ label: `All ${quantityText(left)} left`, value: left }] : [];
  },
  async parse(text, _action, scope) {
    const left = scope.values.journal_line_id?.meta?.available;
    const cleaned =
      /^all\b/i.test(text.trim()) && left
        ? left
        : text
            .trim()
            .replace(/^[a-z]{3}\s*/i, "")
            .replace(/(?<=\d),(?=\d{3}\b)/g, "");
    if (!/^\d{1,22}(\.\d{1,8})?$/.test(cleaned) || units(cleaned) <= 0n)
      return { error: "Enter an amount greater than zero, such as 5000 or 1,250.50." };
    if (left && units(cleaned) > units(left))
      return { error: `Only ${quantityText(left)} of it is left to allocate; enter that or less.` };
    return { value: cleaned, display: quantityText(cleaned) };
  },
};

export const productionCharge: ActionDefinition = {
  ...stepBase,
  id: "manufacturing-order.charge",
  label: "Allocate a production charge to manufacturing order",
  done: "Drafted the production charge",
  verbs: ["allocate a production charge to"],
  permissions: ["inventory.stock.manage", "inventory.stock.read", "manufacturing.order.read", "finance.journal.read"],
  available: (sources) => stockReady(sources) && Boolean(sources.stock?.lookups),
  given: (target) => ({
    _order: { value: (target.record as ManufacturingOrder).id, display: "" },
    _batches: target.values._batches ?? { value: "1", display: "" },
  }),
  async ready(action, target) {
    const order = target.record as ManufacturingOrder;
    const { batches } = await batchesOf(action, order);
    const ready = chargeable(batches);
    target.values = { ...target.values, _batches: { value: String(ready.length), display: "" } };
    if (ready.length) return undefined;
    if (!batches.length)
      return `No material issue for ${order.code} is posted yet: production charges are allocated to a posted issue. Ask "issue materials for ${order.code}" first.`;
    return `Every posted material issue of ${order.code} already has output completed (or waiting), and Stock allocates charges only before a batch's output is completed.`;
  },
  fields: [
    batchField("Which material issue (batch) does the charge belong to?", chargeable, false),
    expenseField,
    chargeAmount,
    dateField("date", "Charge date", "On what date is it allocated?", { notFuture: true }),
    reasonField(
      "Any note with it? Skip to say it was allocated from the assistant chat.",
      "Allocated from the assistant chat",
    ),
  ],
  notice:
    "This drafts a production charge in Stock: the amount moves from the expense into the batch's work in progress once another user approves it and it is posted, and the batch's output then carries it.",
  async execute(action, values, key, target) {
    const order = await action.sources.manufacturing!.getOrder(action.context, action.company, target!.id);
    const { batch } = await chosenBatch(action, { ...values, _order: { value: order.id, display: "" } }, chargeable);
    if (!batch) throw new Error("That material issue can no longer take charges.");
    const movement = await action.sources.stock!.create!(
      action.context,
      stockMovementInputSchema.parse({
        company_id: action.company,
        kind: "manufacturing_charge",
        source_id: batch.issue.id,
        allocations: [{ journal_line_id: valueOf(values, "journal_line_id"), amount: valueOf(values, "amount") }],
        date: valueOf(values, "date"),
        reference: order.code,
        reason:
          valueOf(values, "reason")?.trim() || `Production charge allocated to ${order.code} from the assistant chat.`,
      }),
      key,
      randomUUID(),
    );
    return { id: movement.id };
  },
};

export const productionActions: readonly ActionDefinition[] = [productionIssue, productionComplete, productionCharge];

// ——— What people ask ———

const lead = String.raw`^(?:please |can you |could you |i want to |i need to |i'd like to |let'?s )?`;
const order = String.raw`(?:the )?(?:(?:manufacturing|production|work) order )?(MO-\d{3,10})`;
const end = String.raw`[.!?]?$`;
const patterns: readonly (readonly [RegExp, ActionDefinition])[] = [
  [
    new RegExp(
      String.raw`${lead}(?:issue|draw|pick|send) (?:the )?(?:raw )?materials? (?:for|to|against) ${order}${end}`,
      "i",
    ),
    productionIssue,
  ],
  [new RegExp(String.raw`${lead}(?:issue|draw) ${order}${end}`, "i"), productionIssue],
  [
    new RegExp(
      String.raw`${lead}(?:complete|finish|record (?:the )?(?:output|completion|production) (?:of|for)|receive (?:the )?(?:finished goods|output) (?:of|for|from)) (?:the )?(?:production|output) (?:of|for) ${order}${end}|${lead}(?:complete|finish) ${order}${end}|${lead}record (?:the )?(?:output|completion|production) (?:of|for) ${order}${end}`,
      "i",
    ),
    productionComplete,
  ],
  [
    new RegExp(
      String.raw`${lead}(?:allocate|add|apply|record|assign|post|charge) (?:a |an |the )?(?:production |actual |manufacturing )?(?:charges?|costs?|expenses?|overheads?) (?:to|for|on|against) ${order}${end}`,
      "i",
    ),
    productionCharge,
  ],
];

/**
 * "Issue materials for MO-024", "complete production of MO-024", "allocate production charges to
 * MO-024". Undefined for anything else.
 */
export function matchProductionRequest(
  question: string,
): { definition: ActionDefinition; request: ActionRequest } | undefined {
  const text = question.trim().replace(/\s+/g, " ");
  for (const [pattern, definition] of patterns) {
    const match = pattern.exec(text);
    if (match) return { definition, request: { identifier: match.slice(1).find(Boolean)!.toUpperCase() } };
  }
  return undefined;
}
