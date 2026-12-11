import {
  assistantUnavailableMessage,
  inventoryDirectoryQuerySchema,
  productQuerySchema,
  stockQuerySchema,
  type AssistantAnswer,
  type AssistantEvidence,
  type StockOperation,
  type StockWorkspace,
  type Warehouse,
} from "@nexora/contracts";
import type { BankingActorContext } from "../banking/source-repository.js";
import { parseDate, readableDate } from "./actions/fields.js";
import { formatAmount, units } from "./aggregates.js";
import { companyToday, type AssistantSources } from "./records.js";

/**
 * Stock questions (assistant plan, Phase I): what each warehouse holds and what it is worth.
 * Every figure is Stock's own posted ledger (inventory_stock_entry), read with
 * inventory.stock.read through the Stock screen's workspace, page by page, and summed exactly.
 * Rule-based: nothing here is sent to Gemini.
 */

export type StockBalance = StockWorkspace["balances"][number];
type StockReader = Pick<NonNullable<AssistantSources["stock"]>, "workspace">;

/**
 * Every posted stock balance (product × warehouse) as of a date, for one warehouse or product or
 * all of them, read page by page (Stock returns at most 100 at a time).
 */
export async function stockBalances(
  stock: StockReader,
  context: BankingActorContext,
  company: string,
  asOf: string,
  filter: { warehouse_id?: string; product_id?: string } = {},
): Promise<{ currency: string; rows: StockBalance[] }> {
  const rows: StockBalance[] = [];
  let currency = "";
  for (let offset = 0; offset < 20_000; offset += 100) {
    // Called on the repository itself: its methods use `this`.
    const page = await stock.workspace.call(
      stock,
      context,
      stockQuerySchema.parse({ company_id: company, as_of: asOf, ...filter, limit: 100, offset }),
    );
    currency = page.base_currency;
    rows.push(...page.balances);
    if (page.balances.length < 100 || rows.length >= page.total_balances) break;
  }
  return { currency, rows };
}

const unavailable: AssistantAnswer = { status: "unavailable", message: assistantUnavailableMessage };
const help = (message: string): AssistantAnswer => ({ status: "help", message, links: [] });
const refused = (error: unknown) =>
  Boolean(error && typeof error === "object" && "status" in error && [401, 403].includes(Number(error.status)));
const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
const normal = (question: string) =>
  question
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[.!?]+$/, "");
/** A quantity as Stock keeps it (up to four decimals), without trailing zeros. */
export const quantityText = (value: string) => {
  const [whole = "0", fraction = ""] = value.replace(/^-/, "").split(".");
  const kept = fraction.replace(/0+$/, "");
  return `${value.startsWith("-") ? "-" : ""}${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${kept ? `.${kept}` : ""}`;
};
const share = (part: bigint, whole: bigint) =>
  whole > 0n ? `${(Number((part * 1000n) / whole) / 10).toLocaleString("en-US", { maximumFractionDigits: 1 })}%` : "";

// ——— What is asked ———

const request =
  /^(?:please |can you |could you )?(?:create|add|make|record|enter|new|edit|change|update|set|deactivate|activate|reactivate|disable|enable|remove|delete|archive|restore|submit|approve|reject|post|cancel|move|transfer)\b/i;
const stockWords = /\b(?:stock|inventory|on hand|held|holds?|holding|value|valued|worth|products?|items?|goods)\b/i;
/** The stock words that ask about a named product's stock (not "product" itself). */
const heldWords = /\b(?:stock|inventory|on hand|held|holds?|holding|value|valued|worth|quantity|units?)\b/i;
const warehouseCode = /\b(WH-\d{3,10})\b/i;
/** "By warehouse", "per warehouse", "each warehouse", "across warehouses", "which warehouse … most". */
const perWarehouse =
  /\b(?:by|per|for each|each|across(?: all)?|in each|of each|split by|broken down by|between) warehouses?\b|\bwhich warehouses? (?:holds?|has|have|keeps?|stores?)\b|\bwarehouse(?:s|-wise)? (?:stock|inventory|values?|totals?)\b/i;
const asOfDate = /\b(?:as of|as at|on) (.+)$/i;

type Kind = "per-warehouse" | "in-warehouse" | "in-transit" | "movements" | "valuation" | "product-stock";
/** "What's in WH-002", "what is kept at Lahore Warehouse 1". */
const inside =
  /^(?:what(?:'s| is| do we have)|show(?: me)?(?: what(?:'s| is))?) (?:in|at|inside|stored (?:in|at)|kept (?:in|at)|held (?:in|at))(?= )/i;
/** I3: "which stock transfers are in transit", "stock in transit", "pending warehouse transfers". */
const transferWords = /\b(?:stock|inventory|warehouse) transfers?\b|\btransfers? between warehouses\b/i;
const inTransit =
  /\bin[- ]transit\b|\b(?:pending|open|waiting|outstanding|unposted|not (?:yet )?posted|awaiting (?:approval|posting))\b/i;
/** I4: Stock's movements for a product or warehouse, or by where they are in their approval. */
const movementWords = /\b(?:stock|inventory) (?:movements?|operations?|history|ledger)\b|\bmovements?\b/i;
const productCode = /\b(PRD-\d{3,10})\b/i;
const forProduct = /\b(?:for|of|on) (?:the )?(?:product |item )?(.+?)(?: (?:in|at|from|into) .+)?$/i;
type MovementStates = { states: StockOperation["state"][]; words: string; notMine?: true };
function movementStatesOf(text: string): MovementStates | undefined {
  if (
    /\b(?:waiting for|awaiting|pending|needing|needs?) my (?:approval|review)\b|\bfor me to approve\b|\b(?:i|me) (?:need|have) to approve\b/i.test(
      text,
    )
  )
    return { states: ["submitted"], words: "waiting for your approval", notMine: true };
  if (
    /\b(?:waiting for|awaiting|pending|needing|needs?) (?:approval|review)\b|\bto (?:be )?approved?\b|\bsubmitted\b/i.test(
      text,
    )
  )
    return { states: ["submitted"], words: "waiting for approval" };
  if (
    /\b(?:waiting|awaiting|ready) (?:to be |for )?post(?:ed|ing)?\b|\bapproved (?:but )?not (?:yet )?posted\b/i.test(
      text,
    )
  )
    return { states: ["approved"], words: "approved and waiting to be posted" };
  if (
    /\bunposted\b|\bnot (?:yet )?posted\b|\b(?:pending|open|outstanding|in progress|unfinished|incomplete)\b/i.test(
      text,
    )
  )
    return { states: ["draft", "submitted", "approved", "rejected"], words: "not posted yet" };
  if (/\bdrafts?\b/i.test(text)) return { states: ["draft"], words: "still drafts" };
  if (/\brejected\b/i.test(text)) return { states: ["rejected"], words: "rejected" };
  return undefined;
}
/** A movement question this module answers (others, such as "list stock movements", are the record reader's). */
const isMovementQuestion = (text: string) =>
  movementWords.test(text) &&
  !/\b(?:STK|ST)-\d+\b/i.test(text) &&
  (productCode.test(text) ||
    warehouseCode.test(text) ||
    /\b(?:warehouse|store|godown)\b/i.test(text) ||
    movementStatesOf(text) !== undefined ||
    /\b(?:for|of) (?:the )?(?:product |item )?\w/i.test(text));

/** I5: how products are valued ("valuation method of PRD-001", "which products use FIFO"). */
const valuationWords =
  /\bvaluation(?: methods?| polic(?:y|ies)| basis)?\b|\bcost(?:ing)?(?: flow)? methods?\b|\bfifo\b|\bfirst[- ]in[- ]first[- ]out\b|\bweighted[- ]average\b|\bhow (?:is|are) .+ valued\b/i;
/** I5: a product named by a stock question without its code ("how much Pro LED Panel do we have"). */
const productPhrases = [
  // Step 7: "how much PRD-001 is in Karachi Warehouse 1" (the warehouse is read by the answer).
  /^how (?:much|many) (?:of )?(?:the )?(.+?) (?:is|are|do we have|have we got) (?:there )?(?:in|at) .+$/i,
  /^how much (?:of )?(?:the )?(.+?) (?:do we (?:have|hold|keep)|have we got|is there|are there|is left|are left|is (?:in stock|on hand|available)|are (?:in stock|on hand|available)|in stock|on hand|available)\b/i,
  /\b(?:stock|on[- ]hand(?: quantity)?|quantity|stock level|inventory value|stock value|value|worth) (?:of|for) (?:the )?(.+?)(?: (?:in|at|as of|as at|on) .+)?$/i,
  /^where (?:is|are) (?:the |our )?(.+?) (?:held|stored|kept|in stock|located)\b/i,
];
const notAProduct =
  /^(?:products?|items?|goods|stock|inventory|everything|all|each|every|warehouses?|stores?|units?|it|them|this|that)$|\bWH-\d+\b|\b(?:warehouse|store|godown)s?\b|\b(?:money|cash|funds?|balances?|revenue|sales|profit|income|expenses?|tax(?:es)?|leave|salary|salaries|payroll|budget|credit|debt|time|fuel)\b/i;
const productPhrase = (text: string) => {
  for (const pattern of productPhrases) {
    const named = pattern.exec(text)?.[1]?.trim();
    if (named && !notAProduct.test(named)) return named;
  }
  return undefined;
};

function kindOf(text: string): Kind | undefined {
  if (request.test(text)) return undefined;
  if (valuationWords.test(text) && !/\bbank\b|\brevaluat/i.test(text)) return "valuation";
  if (isMovementQuestion(text)) return "movements";
  // "Product PRD-001 details" asks for the product's record, not its stock (Step 7: "product" alone is no stock word).
  if (
    productCode.test(text) &&
    /\b(?:details?|info(?:rmation)?|profile|record|card)\b/i.test(text) &&
    !/\b(?:stock|inventory|on hand|held|holds?|value|valued|worth)\b/i.test(text)
  )
    return undefined;
  // "Stock of PRD-001", "how much Pro LED Panel do we have", "where is PRD-001 stored" (not its other details).
  if (
    !perWarehouse.test(text) &&
    // "Show product PRD-001" names the product, not its stock: "product" or "item" beside a code is no stock word.
    ((productCode.test(text) && (heldWords.test(text) || /^where\b/i.test(text))) || productPhrase(text))
  )
    return "product-stock";
  if (
    /\bin[- ]transit\b/i.test(text) &&
    (transferWords.test(text) || stockWords.test(text) || /^(?:what(?:'s| is)|show)/i.test(text))
  )
    return "in-transit";
  if (transferWords.test(text) && inTransit.test(text)) return "in-transit";
  if (!(stockWords.test(text) || inside.test(text))) return undefined;
  // Stock transfers and movements are their own records.
  if (/\b(?:transfers?|movements?|receipts?|deliver(?:y|ies)|orders?|bills?|invoices?)\b/i.test(text)) return undefined;
  if (perWarehouse.test(text)) return "per-warehouse";
  if (warehouseCode.test(text) || /\bwarehouse\b|\bstore\b|\bgodown\b/i.test(text)) return "in-warehouse";
  // "What is in Lahore Warehouse 1": a warehouse's name usually says warehouse.
  return undefined;
}

export const isInventoryQuestion = (question: string) => kindOf(normal(question)) !== undefined;

/** The warehouse a question names: by code, or by a name that matches exactly one warehouse. */
async function namedWarehouse(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  text: string,
): Promise<Warehouse | null | undefined> {
  const inventory = sources.inventory!;
  const find = async (search: string) =>
    (
      await inventory.warehouses(
        context,
        inventoryDirectoryQuerySchema.parse({ company_id: company, search, limit: 100 }),
      )
    ).items;
  const code = warehouseCode.exec(text)?.[1];
  if (code) {
    const found = (await find(code)).filter((item) => item.code.toUpperCase() === code.toUpperCase());
    return found[0];
  }
  // Every warehouse whose name appears in the question; the longest name wins ("Lahore Warehouse 10" over "… 1").
  const all = await find("");
  const lower = text.toLowerCase();
  const named = all
    .filter((item) =>
      new RegExp(`(?:^|\\W)${item.name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:$|\\W)`).test(lower),
    )
    .sort((a, b) => b.name.length - a.name.length);
  if (named.length) return named[0]!;
  // "the Lahore warehouse": one warehouse whose name has every word left.
  const words = lower
    .replace(
      /\b(?:what|whats|what's|is|are|in|at|the|stock|inventory|value|valued|worth|of|how|much|many|products?|items?|goods|held|holds?|do|does|we|have|our|show|me|list|on|hand|warehouse|store|godown|there|currently|now)\b/g,
      " ",
    )
    .split(/\W+/)
    .filter((word) => word.length > 1);
  if (!words.length) return null;
  const candidates = all.filter((item) => words.every((word) => item.name.toLowerCase().includes(word)));
  return candidates.length === 1 ? candidates[0]! : candidates.length ? null : undefined;
}

export async function answerInventoryQuestion(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  question: string,
): Promise<AssistantAnswer | undefined> {
  const text = normal(question);
  const kind = kindOf(text);
  if (!kind) return undefined;
  if (kind === "in-transit") return inTransitAnswer(sources, context, company);
  if (kind === "movements") return movementsAnswer(sources, context, company, text);
  // Without Stock's ledger, a product's on-hand quantity is still the product reader's to answer.
  if (kind === "product-stock" && !(sources.stock?.workspace && sources.inventory?.warehouses)) return undefined;
  if (!sources.stock?.workspace || !sources.inventory?.warehouses) return unavailable;
  if (!context.actor.permissions.includes("inventory.stock.read"))
    return help(
      "What a warehouse holds and what it is worth come from Stock's posted ledger: reading it needs inventory.stock.read, which you don't have in this company.",
    );
  try {
    const today = await companyToday(sources, context, company);
    const typedDate = asOfDate.exec(text)?.[1];
    const asOf = (typedDate && parseDate(typedDate, today)) || today;
    if (kind === "per-warehouse") return await perWarehouseAnswer(sources, context, company, asOf);
    if (kind === "valuation") return await valuationAnswer(sources, context, company, text);
    if (kind === "product-stock") return await productStockAnswer(sources, context, company, asOf, text);
    const warehouse = await namedWarehouse(sources, context, company, text.replace(asOfDate, ""));
    if (warehouse === undefined) {
      const code = warehouseCode.exec(text)?.[1];
      return code
        ? help(`I couldn't find warehouse ${code.toUpperCase()}. Check the code and ask again.`)
        : // "Stock in the warehouse" with no warehouse named: every warehouse.
          await perWarehouseAnswer(sources, context, company, asOf);
    }
    if (warehouse === null)
      return help("Several warehouses match that name. Name the warehouse by its code, such as WH-002.");
    return await inWarehouseAnswer(sources, context, company, asOf, warehouse, /\bhow many\b/i.test(text));
  } catch (error) {
    if (refused(error))
      return help(
        "Stock can't be read with your access in this company: what a warehouse holds needs inventory.stock.read and inventory.bin.read.",
      );
    throw error;
  }
}

async function perWarehouseAnswer(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  asOf: string,
): Promise<AssistantAnswer> {
  const [{ currency, rows }, directory] = await Promise.all([
    stockBalances(sources.stock!, context, company, asOf),
    sources.inventory!.warehouses(context, inventoryDirectoryQuerySchema.parse({ company_id: company, limit: 100 })),
  ]);
  const byWarehouse = new Map<string, { name: string; products: number; value: bigint }>();
  for (const row of rows) {
    if (units(row.quantity) === 0n && units(row.value) === 0n) continue;
    const entry = byWarehouse.get(row.warehouse_id) ?? { name: row.warehouse_name, products: 0, value: 0n };
    if (units(row.quantity) !== 0n) entry.products += 1;
    entry.value += units(row.value);
    byWarehouse.set(row.warehouse_id, entry);
  }
  const total = [...byWarehouse.values()].reduce((sum, entry) => sum + entry.value, 0n);
  const codes = new Map(directory.items.map((item) => [item.id, item]));
  const ranked = [...byWarehouse].sort(([, a], [, b]) => (b.value > a.value ? 1 : b.value < a.value ? -1 : 0));
  const empty = directory.items.filter((item) => item.status === "active" && !byWarehouse.has(item.id));
  const when = readableDate(asOf);
  if (!ranked.length)
    return {
      status: "answered",
      summary: `No stock is posted in any warehouse as of ${when}.`,
      evidence: [],
      has_more: false,
    };
  const evidence: AssistantEvidence[] = ranked.slice(0, 20).map(([id, entry]) => ({
    source: "warehouse",
    record_id: id,
    label: codes.get(id)?.code ?? entry.name,
    detail: `${entry.name} · ${plural(entry.products, "product")} · ${formatAmount(entry.value, currency)} (${share(entry.value, total)})`,
  }));
  const [top] = ranked;
  return {
    status: "answered",
    summary: `Stock on hand as of ${when} is valued at ${formatAmount(total, currency)} across ${plural(ranked.length, "warehouse")}, from posted stock entries. By warehouse, largest first: ${top![1].name} holds the most (${formatAmount(top![1].value, currency)}).${
      empty.length
        ? ` ${empty.map((item) => `${item.name} (${item.code})`).join(", ")} ${empty.length === 1 ? "holds" : "hold"} nothing.`
        : ""
    }`,
    evidence,
    has_more: ranked.length > 20,
  };
}

async function inWarehouseAnswer(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  asOf: string,
  warehouse: Warehouse,
  counting: boolean,
): Promise<AssistantAnswer> {
  const { currency, rows } = await stockBalances(sources.stock!, context, company, asOf, {
    warehouse_id: warehouse.id,
  });
  const held = rows.filter((row) => units(row.quantity) !== 0n);
  const negative = held.filter((row) => units(row.quantity) < 0n);
  const value = held.reduce((sum, row) => sum + units(row.value), 0n);
  const when = readableDate(asOf);
  const name = `${warehouse.name} (${warehouse.code})`;
  if (!held.length)
    return {
      status: "answered",
      summary: `${name} holds no stock as of ${when}.${warehouse.status === "inactive" ? " It is inactive." : ""}`,
      evidence: [],
      has_more: false,
    };
  const ranked = [...held].sort((a, b) => {
    const [x, y] = [units(a.value), units(b.value)];
    return y > x ? 1 : y < x ? -1 : a.product_code.localeCompare(b.product_code);
  });
  const evidence: AssistantEvidence[] = ranked.slice(0, 20).map((row) => ({
    source: "product",
    record_id: row.product_id,
    label: row.product_code,
    detail: `${row.product_name} · ${quantityText(row.quantity)} ${row.unit} · ${formatAmount(row.value, currency)}`,
  }));
  return {
    status: "answered",
    summary: `${name} holds ${plural(held.length, "product")} valued at ${formatAmount(value, currency)} as of ${when}, from posted stock entries.${
      counting ? "" : ` The ${Math.min(20, held.length)} largest by value are listed.`
    }${negative.length ? ` ${plural(negative.length, "product")} ${negative.length === 1 ? "is" : "are"} below zero there.` : ""}${
      warehouse.status === "inactive" ? " The warehouse is inactive." : ""
    }`,
    evidence,
    has_more: held.length > 20,
  };
}

/**
 * I3: transfers sent to Stock but not posted yet (submitted or approved), read through Inventory's
 * transfer list (inventory.stock.read). A transfer's state is its Stock movement's; drafts that were
 * never sent move nothing and are counted separately.
 */
async function inTransitAnswer(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
): Promise<AssistantAnswer> {
  const inventory = sources.inventory;
  if (!inventory?.transfers) return unavailable;
  if (!context.actor.permissions.includes("inventory.stock.read"))
    return help("Stock transfers are read with inventory.stock.read, which you don't have in this company.");
  type Transfer = Awaited<ReturnType<NonNullable<typeof inventory.transfers>>>["items"][number];
  const all: Transfer[] = [];
  let cursor: string | undefined;
  try {
    for (let page = 0; page < 50; page += 1) {
      // Called on the repository itself: its methods use `this`.
      const result = await inventory.transfers.call(
        inventory,
        context,
        inventoryDirectoryQuerySchema.parse({ company_id: company, limit: 100, ...(cursor ? { cursor } : {}) }),
      );
      all.push(...result.items);
      if (!result.next_cursor) break;
      cursor = result.next_cursor;
    }
  } catch (error) {
    if (refused(error)) return help("Stock transfers can't be read with your access in this company.");
    throw error;
  }
  const moving = all.filter((item) => item.state === "submitted" || item.state === "approved");
  const drafts = all.filter((item) => item.state === "draft" || item.state === "rejected").length;
  const unsent = drafts
    ? ` ${plural(drafts, "transfer")} ${drafts === 1 ? "is" : "are"} still a draft or rejected, not sent to Stock.`
    : "";
  if (!moving.length)
    return {
      status: "answered",
      summary: all.length
        ? `No stock transfer is in transit: none is waiting for approval or posting in Stock.${unsent}`
        : "There are no stock transfers in this company yet, so nothing is in transit.",
      evidence: [],
      has_more: false,
    };
  const evidence: AssistantEvidence[] = moving.slice(0, 20).map((item) => ({
    source: "stock-transfer",
    record_id: item.id,
    label: item.code,
    detail: `${item.from_warehouse_name} → ${item.to_warehouse_name} · ${readableDate(item.transfer_date)} · ${plural(item.lines.length, "product")} · ${item.state === "submitted" ? "Waiting for approval" : "Approved, waiting to be posted"}`,
  }));
  const waiting = moving.filter((item) => item.state === "submitted").length;
  return {
    status: "answered",
    summary: `${plural(moving.length, "stock transfer")} ${moving.length === 1 ? "is" : "are"} in transit (sent to Stock, not posted yet): ${waiting.toLocaleString("en-US")} waiting for approval and ${(moving.length - waiting).toLocaleString("en-US")} approved and waiting to be posted. Their stock stays in the source warehouse until each is posted.${unsent}`,
    evidence,
    has_more: moving.length > 20,
  };
}

/** What each kind of stock movement is called. */
export const stockKindLabels: Record<StockOperation["kind"], string> = {
  opening: "opening stock",
  receipt: "stock receipt",
  transfer: "stock transfer",
  manufacturing_issue: "manufacturing issue",
  manufacturing_completion: "manufacturing completion",
  manufacturing_charge: "manufacturing charge",
  delivery: "delivery",
  return: "customer return",
  reversal: "reversal",
};

/** The product a question names: by code, or by a name after "for" or "of" that matches one product. */
async function namedProduct(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  text: string,
  phrase?: string,
): Promise<
  | { id: string; code: string; name: string; unit: string; low_stock_level: string; track_inventory: boolean }
  | null
  | undefined
> {
  const inventory = sources.inventory!;
  const code = productCode.exec(text)?.[1];
  // "Waiting for my approval", "for posting", "of last month": approval and time words, never a product.
  const named = phrase ?? forProduct.exec(text)?.[1]?.trim() ?? "";
  const notProduct =
    /^(?:my |me\b|us\b|approval|review|posting|post\b|approve|stock$|inventory$|this |last |next |today|yesterday|the (?:month|week|year)|\d{4}\b|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b)/i;
  const wanted = (code ?? (notProduct.test(named) ? "" : named)).trim();
  if (!wanted) return undefined;
  const { items } = await inventory.list.call(
    inventory,
    context,
    productQuerySchema.parse({ company_id: company, search: wanted, limit: 20 }),
  );
  const lower = wanted.toLowerCase();
  const found =
    items.filter((item) => item.code.toLowerCase() === lower || item.name.toLowerCase() === lower)[0] ??
    (items.length === 1 && !code ? items[0] : undefined);
  if (found)
    return {
      id: found.id,
      code: found.code,
      name: found.name,
      unit: found.unit,
      low_stock_level: found.low_stock_level,
      track_inventory: found.track_inventory,
    };
  return code ? null : undefined;
}

/**
 * I4: stock movements for a product or warehouse (those whose posted entries touched it, with the net
 * quantity moved for a product), or by where they are in Stock's approval ("unposted stock movements",
 * "stock movements waiting for my approval"). Read with inventory.stock.read through an assistant-only
 * read of Stock's movements, newest first.
 */
async function movementsAnswer(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  text: string,
): Promise<AssistantAnswer | undefined> {
  const stock = sources.stock;
  if (!stock?.assistantOperations || !sources.inventory) return unavailable;
  if (!context.actor.permissions.includes("inventory.stock.read"))
    return help("Stock movements are read with inventory.stock.read, which you don't have in this company.");
  try {
    const states = movementStatesOf(text);
    const product = await namedProduct(sources, context, company, text);
    if (product === null)
      return help(
        `I couldn't find product ${productCode.exec(text)![1]!.toUpperCase()}. Check the code and ask again.`,
      );
    const placeNamed = warehouseCode.test(text) || /\b(?:warehouse|store|godown)\b/i.test(text);
    const warehouse = placeNamed ? await namedWarehouse(sources, context, company, text) : undefined;
    if (placeNamed && warehouse === null)
      return help("Several warehouses match that name. Name the warehouse by its code, such as WH-002.");
    if (warehouseCode.test(text) && !warehouse)
      return help(
        `I couldn't find warehouse ${warehouseCode.exec(text)![1]!.toUpperCase()}. Check the code and ask again.`,
      );
    // Nothing this module narrows by: the record reader lists them ("list stock movements").
    if (!states && !product && !warehouse) return undefined;
    // Called on the repository itself: its methods use `this`.
    const { items, total } = await stock.assistantOperations.call(stock, context, company, {
      ...(states ? { states: states.states } : {}),
      ...(product ? { product_id: product.id } : {}),
      ...(warehouse ? { warehouse_id: warehouse.id } : {}),
      limit: states?.notMine ? 100 : 20,
    });
    const shown = states?.notMine ? items.filter((item) => item.maker_id !== context.actor.userId) : items;
    const count = states?.notMine ? shown.length : total;
    const what = [
      product ? `for ${product.code} ${product.name}` : "",
      warehouse ? `in ${warehouse.name} (${warehouse.code})` : "",
      states ? states.words : "",
    ]
      .filter(Boolean)
      .join(" ");
    if (!count)
      return {
        status: "answered",
        summary:
          states?.words === "not posted yet"
            ? `Every stock movement${product || warehouse ? ` ${what.replace(/ not posted yet$/, "")}` : ""} is posted or cancelled: none is a draft, waiting for approval or posting, or rejected.`
            : `No stock movements ${what}.${states?.notMine && total ? " The ones waiting are yours: another user approves them." : ""}`,
        evidence: [],
        has_more: false,
      };
    const listed = shown.slice(0, 20);
    const evidence: AssistantEvidence[] = listed.map((item) => {
      const moved =
        product && item.moved_quantity && item.state === "posted"
          ? ` · ${item.moved_quantity.startsWith("-") ? "out" : "in"} ${quantityText(item.moved_quantity.replace(/^-/, ""))} ${product.unit}`
          : "";
      const label = stockKindLabels[item.kind];
      return {
        source: "stock-movement",
        record_id: item.id,
        label: item.code,
        detail: `${label.charAt(0).toUpperCase()}${label.slice(1)} · ${readableDate(item.date)} · ${status(item.state)}${moved}${item.input.reference ? ` · ${item.input.reference}` : ""}`,
      };
    });
    const capped = states?.notMine && total > 100 ? " (from the 100 latest waiting)" : "";
    return {
      status: "answered",
      summary: `${plural(count, "stock movement")} ${what}${capped}${count > listed.length ? `; the ${listed.length} latest are listed` : ""}.${
        product && !states
          ? " A posted movement shows the quantity it moved in or out; one not posted yet moves nothing."
          : ""
      }${states?.notMine ? ' Ask "approve STK-…" to take one.' : ""}`,
      evidence,
      has_more: count > listed.length,
    };
  } catch (error) {
    if (refused(error)) return help("Stock movements can't be read with your access in this company.");
    throw error;
  }
}

const status = (state: string) =>
  state === "submitted" ? "Waiting for approval" : `${state.charAt(0).toUpperCase()}${state.slice(1)}`;

const methodNames: Record<string, string> = {
  fifo: "FIFO (first in, first out)",
  weighted_average: "weighted average cost",
};

/** The product's current valuation (Stock's latest version of it), or null when none is set. */
async function valuationOf(
  stock: StockReader,
  context: BankingActorContext,
  company: string,
  asOf: string,
  productId: string,
) {
  const page = await stock.workspace.call(
    stock,
    context,
    stockQuerySchema.parse({ company_id: company, as_of: asOf, product_id: productId, limit: 1 }),
  );
  return page.valuations.find((valuation) => valuation.product_id === productId) ?? null;
}
const notValued =
  "No valuation method is set for it, so Stock won't post its movements until one is set in Inventory › Stock › Valuation.";

/**
 * I5: one product's stock, warehouse by warehouse, with its value and valuation method, as of a date,
 * from Stock's posted ledger ("stock of PRD-002", "how much Pro LED Panel do we have", "where is
 * PRD-001 stored", "PRD-001 stock value in WH-002").
 */
async function productStockAnswer(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  asOf: string,
  text: string,
): Promise<AssistantAnswer | undefined> {
  const plain = text.replace(asOfDate, "");
  const product = await namedProduct(sources, context, company, plain, productPhrase(plain));
  if (product === null)
    return help(`I couldn't find product ${productCode.exec(text)![1]!.toUpperCase()}. Check the code and ask again.`);
  // A name that isn't one product: left to the other answers (and Gemini).
  if (!product) return undefined;
  if (!product.track_inventory)
    return help(`${product.code} ${product.name} doesn't track stock, so it has no quantity on hand or stock value.`);
  const placeNamed = warehouseCode.test(plain) || /\b(?:warehouse|store|godown)\b/i.test(plain);
  const warehouse = placeNamed ? await namedWarehouse(sources, context, company, plain) : undefined;
  if (placeNamed && !warehouse)
    return help(
      warehouse === null
        ? "Several warehouses match that name. Name the warehouse by its code, such as WH-002."
        : "I couldn't find that warehouse. Name it by its code, such as WH-002.",
    );
  const [{ currency, rows }, valuation] = await Promise.all([
    stockBalances(sources.stock!, context, company, asOf, {
      product_id: product.id,
      ...(warehouse ? { warehouse_id: warehouse.id } : {}),
    }),
    valuationOf(sources.stock!, context, company, asOf, product.id),
  ]);
  const held = rows.filter((row) => units(row.quantity) !== 0n || units(row.value) !== 0n);
  const quantity = held.reduce((sum, row) => sum + units(row.quantity), 0n);
  const value = held.reduce((sum, row) => sum + units(row.value), 0n);
  const when = readableDate(asOf);
  const name = `${product.code} ${product.name}`;
  const where = warehouse ? ` in ${warehouse.name} (${warehouse.code})` : "";
  const method = valuation ? ` It is valued by ${methodNames[valuation.method] ?? valuation.method}.` : ` ${notValued}`;
  const low =
    !warehouse && units(product.low_stock_level) > 0n && quantity < units(product.low_stock_level)
      ? ` That is below its low-stock level of ${quantityText(product.low_stock_level)} ${product.unit}.`
      : "";
  if (!held.length)
    return {
      status: "answered",
      summary: `${name} has no stock on hand${where} as of ${when}, from posted stock entries.${low}${method}`,
      evidence: [],
      has_more: false,
    };
  const amount = (value: bigint) => formatAmount(value, currency);
  const quantityOf = (value: bigint) => `${quantityText(decimalOf(value))} ${product.unit}`;
  const ranked = [...held].sort((a, b) =>
    units(b.quantity) > units(a.quantity) ? 1 : units(b.quantity) < units(a.quantity) ? -1 : 0,
  );
  const evidence: AssistantEvidence[] = ranked.slice(0, 20).map((row) => ({
    source: "warehouse",
    record_id: row.warehouse_id,
    label: row.warehouse_name,
    detail: `${quantityOf(units(row.quantity))} · ${amount(units(row.value))}${!warehouse && held.length > 1 ? ` (${share(units(row.value), value)})` : ""}`,
  }));
  const unitCost = quantity > 0n ? ` (${amount((value * 10n ** 8n) / quantity)} per ${product.unit} on average)` : "";
  const spread = warehouse
    ? ""
    : held.length === 1
      ? `, all in ${held[0]!.warehouse_name}`
      : ` across ${plural(held.length, "warehouse")}; ${ranked[0]!.warehouse_name} holds the most`;
  return {
    status: "answered",
    summary: `${name} has ${quantityOf(quantity)} on hand${where} valued at ${amount(value)}${unitCost} as of ${when}${spread}, from posted stock entries.${
      quantity < 0n ? " The quantity is below zero." : ""
    }${low}${method}`,
    evidence,
    has_more: held.length > 20,
  };
}
/** A 10⁻⁸ integer as a decimal string (the inverse of `units`). */
const decimalOf = (value: bigint) => {
  const negative = value < 0n;
  const magnitude = negative ? -value : value;
  const fraction = (magnitude % 10n ** 8n).toString().padStart(8, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${magnitude / 10n ** 8n}${fraction ? `.${fraction}` : ""}`;
};

/**
 * I5: how products are valued. For a named product, its method (or that none is set); otherwise how
 * many products use each method, naming those with none and those valued by the less common method.
 * Read from Stock's valuations (inventory.stock.read).
 */
async function valuationAnswer(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  text: string,
): Promise<AssistantAnswer | undefined> {
  const stock = sources.stock!;
  const today = await companyToday(sources, context, company);
  const product =
    productCode.test(text) || forProduct.test(text) ? await namedProduct(sources, context, company, text) : undefined;
  if (product === null)
    return help(`I couldn't find product ${productCode.exec(text)![1]!.toUpperCase()}. Check the code and ask again.`);
  if (product) {
    const valuation = await valuationOf(stock, context, company, today, product.id);
    return {
      status: "answered",
      summary: valuation
        ? `${product.code} ${product.name} is valued by ${methodNames[valuation.method] ?? valuation.method} (valuation version ${valuation.version}).${valuation.reason ? ` Reason recorded: ${valuation.reason}` : ""}`
        : `${product.code} ${product.name}: ${notValued.charAt(0).toLowerCase()}${notValued.slice(1)}`,
      evidence: [{ source: "product", record_id: product.id, label: product.code, detail: product.name }],
      has_more: false,
    };
  }
  // Every product's current valuation, page by page (Stock returns at most 100 at a time).
  type Valuation = StockWorkspace["valuations"][number];
  const valuations: Valuation[] = [];
  for (let offset = 0; offset < 20_000; offset += 100) {
    const page = await stock.workspace.call(
      stock,
      context,
      stockQuerySchema.parse({ company_id: company, as_of: today, limit: 100, offset }),
    );
    valuations.push(...page.valuations);
    if (page.valuations.length < 100) break;
  }
  const byMethod = new Map<string, Valuation[]>();
  for (const valuation of valuations)
    byMethod.set(valuation.method, [...(byMethod.get(valuation.method) ?? []), valuation]);
  if (!valuations.length)
    return {
      status: "answered",
      summary: "No product has a valuation method set yet; Stock won't post a product's movements until one is set.",
      evidence: [],
      has_more: false,
    };
  const counts = [...byMethod]
    .sort(([, a], [, b]) => b.length - a.length)
    .map(([method, list]) => `${plural(list.length, "product")} by ${methodNames[method] ?? method}`);
  const minority = [...byMethod].sort(([, a], [, b]) => a.length - b.length)[0]!;
  // "Which products use FIFO?": the method asked about is answered first.
  const asked = /\bfifo\b|\bfirst[- ]in\b/i.test(text)
    ? "fifo"
    : /\bweighted[- ]average\b/i.test(text)
      ? "weighted_average"
      : undefined;
  const evidence: AssistantEvidence[] =
    byMethod.size > 1
      ? minority[1].slice(0, 20).map((valuation) => ({
          source: "product",
          record_id: valuation.product_id,
          label: valuation.product_code,
          detail: `${valuation.product_name} · ${methodNames[valuation.method] ?? valuation.method}`,
        }))
      : [];
  return {
    status: "answered",
    summary: `${asked ? `${byMethod.get(asked)?.length ? `${plural(byMethod.get(asked)!.length, "product")} ${byMethod.get(asked)!.length === 1 ? "is" : "are"}` : "No product is"} valued by ${methodNames[asked]}. ` : ""}${plural(valuations.length, "product")} ${valuations.length === 1 ? "has" : "have"} a valuation method: ${counts.join(" and ")}.${
      byMethod.size > 1 ? ` Those valued by ${methodNames[minority[0]] ?? minority[0]} are listed.` : ""
    } A product without one can't have stock movements posted until one is set in Inventory › Stock › Valuation. Ask "valuation method of PRD-001" for one product.`,
    evidence,
    has_more: byMethod.size > 1 && minority[1].length > 20,
  };
}
