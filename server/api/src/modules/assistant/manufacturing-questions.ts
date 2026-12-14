import {
  manufacturingDirectoryQuerySchema,
  manufacturingLookupQuerySchema,
  materialBalanceQuerySchema,
  requirementsQuerySchema,
  expectedBatchMaterials,
  type AssistantAnswer,
  type AssistantEvidence,
  type Bom,
  type ManufacturingOrder,
  type ProductionPlan,
} from "@nexora/contracts";
import type { BankingActorContext } from "../banking/source-repository.js";
import { ManufacturingError } from "../manufacturing/source-repository.js";
import { readableDate } from "./actions/fields.js";
import { units } from "./aggregates.js";
import { quantityText } from "./inventory-questions.js";
import type { AssistantSources } from "./records.js";

/**
 * Manufacturing questions (assistant plan, Phase M, M1): what a product is made from (its BOM)
 * and where a material is used; production plans not yet converted; one manufacturing order's
 * progress (D12: materials issued and output completed, from posted Stock movements); orders
 * not completed, by product; what an order or a quantity needs and what is short; a material's
 * balance in a warehouse. Everything is read through Manufacturing's own repository with the
 * user's permissions. Rule-based: nothing here is sent to Gemini.
 *
 * Routings, MRP, work in progress, work centres, capacity, scrap, subcontracting, order release
 * and production variances have no screen in Nexora: they are said to be not available yet.
 */

type Manufacturing = NonNullable<AssistantSources["manufacturing"]>;
type Surface = "boms" | "plans" | "orders";
interface Product {
  id: string;
  code: string;
  name: string;
  unit: string | null;
}

const help = (message: string): AssistantAnswer => ({ status: "help", message, links: [] });
const answered = (summary: string, evidence: AssistantEvidence[] = [], has_more = false): AssistantAnswer => ({
  status: "answered",
  summary,
  evidence,
  has_more,
});
const refused = (error: unknown) =>
  Boolean(error && typeof error === "object" && "status" in error && [401, 403].includes(Number(error.status)));
const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
const normal = (question: string) =>
  question
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[.!?]+$/, "");
const scale = 10n ** 8n;
/** A 10⁻⁸ integer as a decimal string. */
const decimal = (value: bigint) => {
  const negative = value < 0n;
  const magnitude = negative ? -value : value;
  const fraction = (magnitude % scale).toString().padStart(8, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${magnitude / scale}${fraction ? `.${fraction}` : ""}`;
};
const amount = (value: string | bigint, unit?: string | null) =>
  `${quantityText(typeof value === "bigint" ? decimal(value) : value)}${unit ? ` ${unit}` : ""}`;
const percent = (part: bigint, whole: bigint) =>
  whole > 0n ? `${Math.floor(Number((part * 1000n) / whole) / 10).toLocaleString("en-US")}%` : "0%";
const productName = (product: { product_code: string; product_name: string }) =>
  `${product.product_code} ${product.product_name}`;

// ——— What is asked ———

/** Requests (create, change, issue…) belong to the actions; never answered here. */
const request =
  /^(?:please |can you |could you |i want to |i need to |let'?s )?(?:create|add|make a|make an|new|edit|change|update|set|delete|remove|submit|approve|reject|post|cancel|convert|issue|complete|record|draft|prepare|allocate)\b/i;
const orderCode = /\b(MO-\d{3,10})\b/i;
const bomCode = /\b(BOM-\d{3,10})\b/i;
const orderWords = /\b(?:manufacturing|production|work) orders?\b|\bMOs\b/i;
const planWords = /\bproduction plans?\b/i;
const materialWords = String.raw`(?:components?|materials?|raw materials?|parts?|ingredients?|inputs?)`;

/** Things Manufacturing has no screen for (plan Phase M: not live). */
const notLive: readonly (readonly [RegExp, string])[] = [
  // Not a bank's routing number or code.
  [/\broutings?\b(?! (?:numbers?|no\b|codes?))|\b(?:production |manufacturing )?operations? sequences?\b/i, "Routings"],
  [/\bwork ?cent(?:re|er)s?\b/i, "Work centres"],
  [/\b(?:machine |production |plant )?capacity (?:planning|plan|utili[sz]ation|load)\b/i, "Capacity planning"],
  [/\bmrp\b|\bmaterial requirements? planning\b/i, "MRP (material requirements planning)"],
  [/\bsub-?contract(?:ing|ed|ors?|s)?\b/i, "Subcontracting"],
  [/\bshop ?floor\b/i, "Shop-floor control"],
];
/** Only in a manufacturing question: WIP, scrap, release and variances mean other things elsewhere. */
const manufacturingContext =
  /\b(?:manufactur\w*|production|produc(?:e|ed|ing)|MO-\d+|bom|bill of materials|factory)\b/i;
const notLiveInContext: readonly (readonly [RegExp, string])[] = [
  [/\bwip\b|\bwork[- ]in[- ](?:progress|process)\b/i, "Work in progress (WIP) reporting"],
  [/\bscrap(?:ped|s)?\b|\bwastage\b|\byield loss\b/i, "Production scrap"],
  [/\brelease[sd]?\b/i, "Releasing manufacturing orders"],
  [/\bvariances?\b/i, "Production variance reporting"],
];
const notLiveMessage = (topic: string) =>
  `${topic} ${/s$/.test(topic.split(" (")[0]!) && !/planning|control|reporting|subcontracting/i.test(topic) ? "aren't" : "isn't"} available in Nexora yet. Manufacturing has bills of materials, production plans and manufacturing orders; materials are issued and output is completed through Stock movements.`;

type Kind =
  | { kind: "not-live"; topic: string }
  | { kind: "components"; target: string }
  | { kind: "where-used"; target: string }
  | { kind: "order-requirements"; code: string; short: boolean }
  | { kind: "make-requirements"; quantity: string; target: string; short: boolean }
  | { kind: "progress"; code: string }
  | { kind: "orders"; product?: string | undefined; waiting: boolean }
  | { kind: "plans"; product?: string | undefined }
  | { kind: "material-balance"; target: string; warehouse?: string | undefined };

const componentsPatterns = [
  new RegExp(
    String.raw`^(?:what|which) (?:are|is) (?:the )?${materialWords} (?:of|for|in|needed for|needed to make|used (?:in|for)|required for|to make|that go into|going into) (?:a |an |the |one )?(.+)$`,
    "i",
  ),
  new RegExp(String.raw`^(?:list|show)(?: me)? (?:the )?${materialWords} (?:of|for|in) (?:a |an |the )?(.+)$`, "i"),
  /^what (?:goes|go|went) into (?:making )?(?:a |an |the |one )?(.+)$/i,
  /^what (?:is|are) (?:a |an |the )?(.+?) made (?:of|from|with)$/i,
  /^how (?:is|are|do we make) (?:a |an |the )?(.+?)(?: made)?$/i,
  /^(?:what(?:'s| is) |show(?: me)? )?(?:the )?(?:bom|bill of materials|recipe|formula) (?:of|for) (?:a |an |the )?(.+)$/i,
  /^(?:what(?:'s| is) |show(?: me)? )?(?:the )?(.+?)(?:'s)? (?:bom|bill of materials|recipe)$/i,
];
const whereUsedPatterns = [
  /^(?:which|what) (?:finished )?(?:products?|goods|items?|boms?|bills of materials|recipes?) (?:use|uses|need|needs|contain|contains|consume|consumes|include|includes) (?:a |an |the )?(.+)$/i,
  /^where (?:is|are) (?:a |an |the )?(.+?) used(?: in (?:manufacturing|production|boms?))?$/i,
  /^(?:what|which) (?:is|are) (?:a |an |the )?(.+?) used (?:in|for)$/i,
];
const shortWords = /\b(?:shortages?|short(?:fall)?s?|missing|lacking|not enough|enough|insufficient)\b/i;
const makePatterns = [
  /^(?:what|how much|which materials?|what materials?)(?: materials?| components?)? (?:do|would|will) we need (?:to|for) (?:make|produce|manufacture|build)?\s*(\d[\d,]*(?:\.\d+)?) (?:units? |each |pcs |pieces )?(?:of )?(.+)$/i,
  /^(?:what(?: materials?)? (?:is|are) )?(?:needed|required) (?:to|for) (?:make|produce|manufacture|build|making|producing) (\d[\d,]*(?:\.\d+)?) (?:units? |each |pcs |pieces )?(?:of )?(.+)$/i,
  /^(?:material |component )?requirements? (?:for|to make|to produce) (\d[\d,]*(?:\.\d+)?) (?:units? |each |pcs |pieces )?(?:of )?(.+)$/i,
  /^(?:can|could) we (?:make|produce|manufacture|build) (\d[\d,]*(?:\.\d+)?) (?:units? |each |pcs |pieces )?(?:of )?(.+?)(?: (?:now|today|with (?:the |our )?(?:current |existing )?stock))?$/i,
  /^do we have enough (?:stock|materials?|components?) (?:to|for) (?:make|produce|manufacture|build|making|producing) (\d[\d,]*(?:\.\d+)?) (?:units? |each |pcs |pieces )?(?:of )?(.+)$/i,
];
const progressWords =
  /\b(?:progress|how far|how much|how many|completed?|produced|finished|issued|done|status|remaining|left|outstanding|update on)\b/i;
const openWords =
  /\b(?:open|in progress|ongoing|running|active|not (?:yet )?(?:completed|finished|done|started)|unfinished|incomplete|outstanding|pending|remaining)\b/i;
const waitingWords =
  /\b(?:waiting for (?:approval|confirmation)|awaiting approval|to (?:be )?approve[d]?|unapproved|not (?:yet )?approved|need(?:s|ing)? approval)\b/i;
const materialBalance =
  /^(?:what(?:'s| is) |show(?: me)? )?(?:the )?material balance (?:of|for) (?:the )?(.+?)(?: (?:in|at) (?:the )?(.+))?$/i;

function kindOf(text: string): Kind | undefined {
  if (request.test(text)) return undefined;
  for (const [pattern, topic] of notLive) if (pattern.test(text)) return { kind: "not-live", topic };
  if (manufacturingContext.test(text) || orderWords.test(text))
    for (const [pattern, topic] of notLiveInContext) if (pattern.test(text)) return { kind: "not-live", topic };
  const balance = materialBalance.exec(text);
  if (balance) return { kind: "material-balance", target: balance[1]!, warehouse: balance[2] };
  const order = orderCode.exec(text)?.[1]?.toUpperCase();
  if (order) {
    if (
      shortWords.test(text) ||
      /\brequirements?\b|\bmaterials? (?:needed|required)\b|\bwhat (?:does|do) .* need\b/i.test(text)
    )
      return { kind: "order-requirements", code: order, short: shortWords.test(text) };
    if (progressWords.test(text)) return { kind: "progress", code: order };
    return undefined;
  }
  for (const pattern of makePatterns) {
    const made = pattern.exec(text);
    if (made)
      return {
        kind: "make-requirements",
        quantity: made[1]!.replace(/,/g, ""),
        target: made[2]!,
        short: shortWords.test(text) || /^(?:can|could) we\b|\benough\b/i.test(text),
      };
  }
  for (const pattern of whereUsedPatterns) {
    const used = pattern.exec(text);
    if (used) return { kind: "where-used", target: used[1]! };
  }
  for (const pattern of componentsPatterns) {
    const found = pattern.exec(text);
    // "How is X made" only with "made" (never "how is the weather").
    if (found && !(pattern.source.startsWith("^how") && !/\bmade$/i.test(text)))
      return { kind: "components", target: found[1]! };
  }
  if (orderWords.test(text) && !planWords.test(text)) {
    const waiting = waitingWords.test(text);
    const product = /\b(?:manufacturing|production|work) orders? (?:for|of) (.+?)$/i.exec(text)?.[1];
    if (waiting || openWords.test(text) || product) return { kind: "orders", product, waiting };
    return undefined;
  }
  if (planWords.test(text)) {
    const product = /\bproduction plans? (?:for|of) (.+?)$/i.exec(text)?.[1];
    if (
      openWords.test(text) ||
      /\b(?:not (?:yet )?converted|unconverted|to (?:be )?convert(?:ed)?)\b/i.test(text) ||
      product
    )
      return { kind: "plans", product };
  }
  return undefined;
}

export const isManufacturingQuestion = (question: string) => kindOf(normal(question)) !== undefined;

// ——— Finding records ———

/** "the PRD-023", "Slim Motion Sensor?", "PRD-023 Slim Motion Sensor": the words naming a product. */
const cleanTarget = (text: string) =>
  text
    .trim()
    .replace(/^(?:the|a|an|one|our|product|item|finished product)\s+/i, "")
    .replace(/\s+(?:product|item|please|now|today)$/i, "")
    .replace(/^["“']|["”']$/g, "")
    .trim();

/**
 * The product a question names, found through Manufacturing's lookups (so only its own read
 * permission is needed): by its code, its exact name, or the one product the words match.
 * Null when several match or none does.
 */
async function findProduct(
  manufacturing: Manufacturing,
  context: BankingActorContext,
  company: string,
  target: string,
  kind: "finished_product" | "component",
  surface: Surface,
): Promise<Product | null> {
  const wanted = cleanTarget(target);
  const code = /\b(PRD-\d{3,10})\b/i.exec(wanted)?.[1];
  const search = code ?? wanted;
  if (!search || !manufacturing.lookups) return null;
  const { items } = await manufacturing.lookups.call(
    manufacturing,
    context,
    manufacturingLookupQuerySchema.parse({ company_id: company, surface, kind, search, limit: 25 }),
  );
  const lower = search.toLowerCase();
  return (
    items.find((item) => item.code.toLowerCase() === lower || item.name.toLowerCase() === lower) ??
    (items.length === 1 && !code ? items[0]! : null)
  );
}

async function findOrder(
  manufacturing: Manufacturing,
  context: BankingActorContext,
  company: string,
  code: string,
): Promise<ManufacturingOrder | undefined> {
  const { items } = await manufacturing.orders.call(
    manufacturing,
    context,
    manufacturingDirectoryQuerySchema.parse({ company_id: company, search: code, limit: 10 }),
  );
  const found = items.find((item) => item.code.toUpperCase() === code.toUpperCase());
  if (!found) return undefined;
  // The order itself, with its recipe as approved and its events.
  return manufacturing.getOrder ? manufacturing.getOrder.call(manufacturing, context, company, found.id) : found;
}

/** Every page of a Manufacturing list (at most 100 a page), up to 2,000 records. */
async function every<T>(read: (cursor?: string) => Promise<{ items: T[]; next_cursor?: string | null }>): Promise<T[]> {
  const rows: T[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 20; page++) {
    const result = await read(cursor);
    rows.push(...result.items);
    if (!result.next_cursor) break;
    cursor = result.next_cursor;
  }
  return rows;
}

// ——— Answers ———

export async function answerManufacturingQuestion(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  question: string,
): Promise<AssistantAnswer | undefined> {
  const asked = kindOf(normal(question));
  if (!asked) return undefined;
  if (asked.kind === "not-live") return help(notLiveMessage(asked.topic));
  const manufacturing = sources.manufacturing;
  if (!manufacturing) return undefined;
  try {
    switch (asked.kind) {
      case "components":
        return await componentsAnswer(manufacturing, context, company, asked.target);
      case "where-used":
        return await whereUsedAnswer(manufacturing, context, company, asked.target);
      case "progress":
        return await progressAnswer(manufacturing, context, company, asked.code);
      case "order-requirements":
        return await orderRequirementsAnswer(manufacturing, context, company, asked.code, asked.short);
      case "make-requirements":
        return await makeRequirementsAnswer(manufacturing, context, company, asked.quantity, asked.target, asked.short);
      case "orders":
        return await ordersAnswer(manufacturing, context, company, asked.product, asked.waiting);
      case "plans":
        return await plansAnswer(manufacturing, context, company, asked.product);
      case "material-balance":
        return await materialBalanceAnswer(manufacturing, context, company, asked.target, asked.warehouse);
    }
  } catch (error) {
    if (refused(error))
      return help(
        "Manufacturing can't be read with your access in this company: BOMs need manufacturing.bom.read, production plans manufacturing.plan.read and manufacturing orders manufacturing.order.read.",
      );
    if (error instanceof ManufacturingError && error.status < 500) return help(error.message);
    throw error;
  }
}

/**
 * A product that isn't found: said plainly when it was named by its code (or the question can only
 * mean Manufacturing); otherwise left to the other answers ("the components of salary structure …").
 */
const notFound = (target: string, what: string, strict = false) =>
  !strict && !/\b(?:PRD|BOM)-\d+/i.test(target)
    ? undefined
    : help(
        `I couldn't find exactly one ${what} matching "${cleanTarget(target)}". Name it by its code, such as PRD-023, or its exact name.`,
      );

/** The product's BOM, or a BOM named by its code. */
async function bomOf(
  manufacturing: Manufacturing,
  context: BankingActorContext,
  company: string,
  target: string,
): Promise<Bom | { missing: AssistantAnswer | undefined }> {
  const code = bomCode.exec(target)?.[1];
  if (code) {
    const { items } = await manufacturing.boms.call(
      manufacturing,
      context,
      manufacturingDirectoryQuerySchema.parse({ company_id: company, search: code, limit: 10 }),
    );
    const bom = items.find((item) => item.code.toUpperCase() === code.toUpperCase());
    return bom ?? { missing: help(`I couldn't find ${code.toUpperCase()}. Ask "list BOMs" to see them.`) };
  }
  const product = await findProduct(manufacturing, context, company, target, "finished_product", "boms");
  if (!product) {
    // A product that isn't made here (not enabled for manufacturing) has no BOM.
    const any = await findProduct(manufacturing, context, company, target, "component", "boms");
    return {
      missing: any
        ? help(
            `${any.code} ${any.name} isn't set up as a manufactured product, so it has no bill of materials. Ask "which products use ${any.code}" to see the BOMs it is a component of.`,
          )
        : notFound(target, "manufactured product"),
    };
  }
  try {
    return await manufacturing.bomByProduct!.call(manufacturing, context, company, product.id, "boms");
  } catch (error) {
    if (error instanceof ManufacturingError && error.code === "BOM_REQUIRED")
      return {
        missing: help(
          `${product.code} ${product.name} has no bill of materials yet. One can be added in Manufacturing › Bills of Materials.`,
        ),
      };
    throw error;
  }
}

async function componentsAnswer(
  manufacturing: Manufacturing,
  context: BankingActorContext,
  company: string,
  target: string,
): Promise<AssistantAnswer | undefined> {
  if (!manufacturing.bomByProduct || !manufacturing.lookups) return help(notLiveMessage("Reading a BOM"));
  const bom = await bomOf(manufacturing, context, company, target);
  if ("missing" in bom) return bom.missing;
  const lines = bom.lines;
  const listed = lines
    .slice(0, 8)
    .map((line) => `${amount(line.quantity, line.unit)} of ${productName(line)}`)
    .join("; ");
  const charges = bom.charges?.length
    ? ` It also carries ${plural(bom.charges.length, "estimated charge")} (${bom.charges
        .slice(0, 3)
        .map((charge) =>
          `${charge.description || charge.product_name || charge.account_name}: ${bom.currency ?? ""} ${quantityText(charge.amount)}`.trim(),
        )
        .join("; ")}).`
    : "";
  return answered(
    `${productName(bom)} is made from ${plural(lines.length, "component")} for every ${amount(bom.output_quantity, bom.unit)} (${bom.code}${bom.template_name ? `, ${bom.template_name}` : ""}): ${listed}${lines.length > 8 ? ` and ${lines.length - 8} more` : ""}.${charges}`,
    lines.slice(0, 20).map((line) => ({
      source: "product",
      record_id: line.product_id,
      label: line.product_code,
      detail: `${line.product_name} · ${amount(line.quantity, line.unit)} per ${amount(bom.output_quantity, bom.unit)}${line.description ? ` · ${line.description}` : ""}`,
    })),
    lines.length > 20,
  );
}

async function whereUsedAnswer(
  manufacturing: Manufacturing,
  context: BankingActorContext,
  company: string,
  target: string,
): Promise<AssistantAnswer | undefined> {
  if (!manufacturing.lookups) return help(notLiveMessage("Reading BOMs"));
  const product = await findProduct(manufacturing, context, company, target, "component", "boms");
  if (!product) return notFound(target, "product");
  const boms = await every((cursor) =>
    manufacturing.boms.call(
      manufacturing,
      context,
      manufacturingDirectoryQuerySchema.parse({ company_id: company, search: "", limit: 100, cursor }),
    ),
  );
  const using = boms
    .flatMap((bom) => {
      const line = bom.lines.find((entry) => entry.product_id === product.id);
      return line ? [{ bom, line }] : [];
    })
    .sort((a, b) => a.bom.code.localeCompare(b.bom.code, "en", { numeric: true }));
  if (!using.length)
    return answered(
      `${product.code} ${product.name} isn't a component of any bill of materials (${plural(boms.length, "BOM")} checked).`,
    );
  return answered(
    `${product.code} ${product.name} is a component of ${plural(using.length, "bill of materials", "bills of materials")}: ${using
      .slice(0, 8)
      .map(
        ({ bom, line }) =>
          `${productName(bom)} (${amount(line.quantity, line.unit)} per ${amount(bom.output_quantity, bom.unit)})`,
      )
      .join("; ")}${using.length > 8 ? ` and ${using.length - 8} more` : ""}.`,
    using.slice(0, 20).map(({ bom, line }) => ({
      source: "bill-of-materials",
      record_id: bom.id,
      label: bom.code,
      detail: `${productName(bom)} · uses ${amount(line.quantity, line.unit)} per ${amount(bom.output_quantity, bom.unit)}`,
    })),
    using.length > 20,
  );
}

const stateWords: Record<string, string> = {
  draft: "a draft, not approved yet",
  submitted: "submitted (made before one-step approval), not approved yet",
  returned: "returned for changes, not approved yet",
  approved: "approved",
};

/** D12: how far an order is: materials issued and output completed, from posted Stock movements. */
function progressOf(order: ManufacturingOrder) {
  const ordered = units(order.quantity);
  const issued = units(order.issued_quantity ?? "0");
  const completed = units(order.completed_quantity ?? "0");
  return { ordered, issued, completed, remaining: ordered > completed ? ordered - completed : 0n };
}

async function progressAnswer(
  manufacturing: Manufacturing,
  context: BankingActorContext,
  company: string,
  code: string,
): Promise<AssistantAnswer | undefined> {
  const order = await findOrder(manufacturing, context, company, code);
  if (!order) return help(`I couldn't find manufacturing order ${code}. Ask "list manufacturing orders" to see them.`);
  const { ordered, issued, completed, remaining } = progressOf(order);
  const name = `${order.code} (${productName(order)})`;
  const quantity = (value: bigint) => amount(value, order.unit);
  let summary: string;
  if (order.state !== "approved")
    summary = `${name} is ${stateWords[order.state] ?? order.state}: ${quantity(ordered)} ordered, and nothing can be issued or completed until it is approved.`;
  else if (completed >= ordered && ordered > 0n)
    summary = `${name} is complete: all ${quantity(ordered)} produced, with materials issued for ${quantity(issued)}.`;
  else if (issued === 0n)
    summary = `${name} is approved but not started: ${quantity(ordered)} ordered, no materials issued and nothing completed yet.`;
  else
    summary = `${name} is in progress: ${quantity(ordered)} ordered; materials issued for ${quantity(issued)} (${percent(issued, ordered)}); ${quantity(completed)} completed (${percent(completed, ordered)}); ${quantity(remaining)} still to produce.${
      issued > completed
        ? ` ${quantity(issued - completed)} ${issued - completed === 1n * scale ? "has" : "have"} materials issued but not completed yet.`
        : ""
    }`;
  const approved = order.approved_by_name ? ` Approved by ${order.approved_by_name}.` : "";
  return answered(
    `${summary}${approved} Counted from posted Stock movements only; a movement not posted yet isn't included.`,
    [
      {
        source: "manufacturing-order",
        record_id: order.id,
        label: order.code,
        detail: `${productName(order)} · ${quantity(ordered)} · ordered ${readableDate(order.order_date)} · ${order.state === "approved" ? `${percent(completed, ordered)} completed` : (stateWords[order.state] ?? order.state)}`,
      },
    ],
  );
}

interface Need {
  product_id: string;
  product_code: string;
  product_name: string;
  unit: string;
  required: bigint;
  warehouse_id: string | null;
  warehouse_name: string | null;
  on_hand: bigint | null;
}

/** On hand of each material in its warehouse (Manufacturing's material balance), as of today. */
async function withBalances(
  manufacturing: Manufacturing,
  context: BankingActorContext,
  company: string,
  needs: Omit<Need, "on_hand">[],
): Promise<Need[]> {
  return Promise.all(
    needs.map(async (need) => {
      if (!need.warehouse_id || !manufacturing.materialBalance) return { ...need, on_hand: null };
      const balance = await manufacturing.materialBalance.call(
        manufacturing,
        context,
        materialBalanceQuerySchema.parse({
          company_id: company,
          surface: "orders",
          product_id: need.product_id,
          warehouse_id: need.warehouse_id,
        }),
      );
      return { ...need, on_hand: balance.on_hand === null ? null : units(balance.on_hand) };
    }),
  );
}

function needsAnswer(lead: string, needs: Need[], short: boolean, evidenceRecord?: AssistantEvidence): AssistantAnswer {
  const shortOf = (need: Need) =>
    need.on_hand !== null && need.required > need.on_hand ? need.required - need.on_hand : 0n;
  const shortages = needs.filter((need) => shortOf(need) > 0n);
  const unknown = needs.filter((need) => need.on_hand === null);
  const where = (need: Need) => (need.warehouse_name ? ` in ${need.warehouse_name}` : "");
  const line = (need: Need) =>
    `${amount(need.required, need.unit)} of ${need.product_code} ${need.product_name}${
      need.on_hand === null
        ? " (no warehouse set, so availability isn't checked)"
        : `, ${amount(need.on_hand, need.unit)} on hand${where(need)}${shortOf(need) > 0n ? `, short ${amount(shortOf(need), need.unit)}` : ""}`
    }`;
  const verdict = shortages.length
    ? `${plural(shortages.length, "material")} ${shortages.length === 1 ? "is" : "are"} short: ${shortages
        .map((need) => `${need.product_code} short ${amount(shortOf(need), need.unit)}${where(need)}`)
        .join("; ")}.`
    : unknown.length === needs.length
      ? "Availability can't be checked: no material has a warehouse set."
      : `Every material ${unknown.length ? "with a warehouse set " : ""}is available in its warehouse.`;
  const listed = (short && shortages.length ? shortages : needs).slice(0, 8).map(line).join("; ");
  const evidence: AssistantEvidence[] = [
    ...(evidenceRecord ? [evidenceRecord] : []),
    ...needs.slice(0, 19).map((need) => ({
      source: "product" as const,
      record_id: need.product_id,
      label: need.product_code,
      detail: `${need.product_name} · needs ${amount(need.required, need.unit)}${
        need.on_hand === null
          ? ""
          : ` · ${amount(need.on_hand, need.unit)} on hand${where(need)}${shortOf(need) > 0n ? ` · short ${amount(shortOf(need), need.unit)}` : ""}`
      }`,
    })),
  ];
  return answered(
    `${lead} ${verdict} ${short && shortages.length ? "Short" : "Needed"}: ${listed}.  On hand is from posted stock entries as of today.`.replace(
      /\.\s{2,}/,
      ". ",
    ),
    evidence,
    needs.length > 19,
  );
}

async function orderRequirementsAnswer(
  manufacturing: Manufacturing,
  context: BankingActorContext,
  company: string,
  code: string,
  short: boolean,
): Promise<AssistantAnswer | undefined> {
  const order = await findOrder(manufacturing, context, company, code);
  if (!order) return help(`I couldn't find manufacturing order ${code}. Ask "list manufacturing orders" to see them.`);
  const { ordered, issued } = progressOf(order);
  const recipe = order.recipe;
  if (!recipe)
    return help(
      `${order.code} has no recipe saved with it (it was made before BOM recipes were kept), so its materials can't be worked out here. Open it in Manufacturing › Manufacturing Orders.`,
    );
  if (issued >= ordered)
    return answered(
      `Materials for all of ${order.code} (${amount(ordered, order.unit)} of ${productName(order)}) are already issued, so it needs nothing more.`,
    );
  const left = decimal(ordered - issued);
  const needs = expectedBatchMaterials(recipe, decimal(issued), left).map((line) => ({
    product_id: line.product_id,
    product_code: line.product_code,
    product_name: line.product_name,
    unit: line.unit,
    required: units(line.quantity),
    warehouse_id: line.warehouse_id ?? recipe.warehouse_id,
    warehouse_name: line.warehouse_name,
  }));
  const lead = `${order.code} (${productName(order)}) still needs materials for ${amount(left, order.unit)}${
    issued > 0n ? ` of its ${amount(ordered, order.unit)} (materials for ${amount(issued, order.unit)} are issued)` : ""
  }${order.state !== "approved" ? `; it is ${stateWords[order.state] ?? order.state}` : ""}.`;
  return needsAnswer(lead, await withBalances(manufacturing, context, company, needs), short, {
    source: "manufacturing-order",
    record_id: order.id,
    label: order.code,
    detail: `${productName(order)} · ${amount(ordered, order.unit)} · ${order.state}`,
  });
}

async function makeRequirementsAnswer(
  manufacturing: Manufacturing,
  context: BankingActorContext,
  company: string,
  quantity: string,
  target: string,
  short: boolean,
): Promise<AssistantAnswer | undefined> {
  if (!manufacturing.requirements || !manufacturing.lookups) return help(notLiveMessage("Working out requirements"));
  if (!/^\d{1,12}(?:\.\d{1,4})?$/.test(quantity) || units(quantity) <= 0n)
    return help("Give a quantity greater than zero, such as 10 or 2.5.");
  const product = await findProduct(manufacturing, context, company, target, "finished_product", "orders");
  if (!product) return notFound(target, "manufactured product");
  let preview;
  try {
    preview = await manufacturing.requirements.call(
      manufacturing,
      context,
      requirementsQuerySchema.parse({ company_id: company, surface: "orders", product_id: product.id, quantity }),
    );
  } catch (error) {
    if (error instanceof ManufacturingError && error.code === "BOM_REQUIRED")
      return help(
        `${product.code} ${product.name} has no bill of materials yet, so its materials can't be worked out.`,
      );
    throw error;
  }
  const needs: Need[] = preview.recipe.lines.map((line, index) => {
    const available = preview.availability[index];
    return {
      product_id: line.product_id,
      product_code: line.product_code,
      product_name: line.product_name,
      unit: line.unit,
      required: units(line.quantity),
      warehouse_id: line.warehouse_id,
      warehouse_name: line.warehouse_name ?? available?.warehouse_name ?? null,
      on_hand: available?.on_hand == null ? null : units(available.on_hand),
    };
  });
  return needsAnswer(
    `Making ${amount(quantity, product.unit)} of ${product.code} ${product.name} needs ${plural(needs.length, "material")} (from ${preview.recipe.bom_code}).`,
    needs,
    short,
  );
}

const completedOf = (order: ManufacturingOrder) => {
  const { ordered, completed } = progressOf(order);
  return ordered > 0n && completed >= ordered;
};

async function ordersAnswer(
  manufacturing: Manufacturing,
  context: BankingActorContext,
  company: string,
  target: string | undefined,
  waiting: boolean,
): Promise<AssistantAnswer | undefined> {
  let product: Product | null | undefined;
  const named = target && !openWords.test(target) && !waitingWords.test(target) ? target : undefined;
  if (named) {
    if (!manufacturing.lookups) return help(notLiveMessage("Finding a product"));
    product = await findProduct(manufacturing, context, company, named, "finished_product", "orders");
    if (!product) return notFound(named, "manufactured product", true);
  }
  const orders = (
    await every((cursor) =>
      manufacturing.orders.call(
        manufacturing,
        context,
        manufacturingDirectoryQuerySchema.parse({
          company_id: company,
          search: product?.code ?? "",
          limit: 100,
          cursor,
        }),
      ),
    )
  ).filter((order) => !product || order.product_id === product.id);
  const open = orders.filter((order) => (waiting ? order.state !== "approved" : !completedOf(order)));
  const what = `${waiting ? "manufacturing orders waiting for approval" : "open manufacturing orders"}${product ? ` for ${product.code} ${product.name}` : ""}`;
  if (!open.length)
    return answered(
      `No ${what}${orders.length ? `: ${waiting ? "every one is approved" : "every one is fully completed"} (${plural(orders.length, "order")})` : ""}.`,
    );
  const drafts = open.filter((order) => order.state !== "approved").length;
  const started = open.filter((order) => order.state === "approved" && units(order.issued_quantity ?? "0") > 0n).length;
  const notStarted = open.length - drafts - started;
  const totals = product
    ? (() => {
        const left = open.reduce((sum, order) => sum + progressOf(order).remaining, 0n);
        return ` Together ${amount(left, product.unit)} still to produce.`;
      })()
    : "";
  const breakdown = waiting
    ? ""
    : ` ${[
        drafts ? `${plural(drafts, "draft")} not approved yet` : "",
        notStarted ? `${notStarted} approved but not started` : "",
        started ? `${started} in progress` : "",
      ]
        .filter(Boolean)
        .join(", ")}.`;
  const forWhat = product ? ` for ${product.code} ${product.name}` : "";
  const headline = waiting
    ? `${plural(open.length, "manufacturing order")}${forWhat} ${open.length === 1 ? "is" : "are"} waiting for approval.`
    : `${plural(open.length, "open manufacturing order")}${forWhat} (not fully completed):${breakdown.replace(/\.$/, ".")}`;
  return answered(
    `${headline}${totals}${waiting ? " Confirming a draft approves it in one step; it needs manufacturing.order.approve." : ""}${
      open.length > 20 ? " The 20 latest are listed." : ""
    }`,
    open.slice(0, 20).map((order) => {
      const { ordered, completed } = progressOf(order);
      return {
        source: "manufacturing-order" as const,
        record_id: order.id,
        label: order.code,
        detail: `${productName(order)} · ${amount(ordered, order.unit)} · ${readableDate(order.order_date)} · ${
          order.state === "approved"
            ? units(order.issued_quantity ?? "0") > 0n
              ? `${amount(completed, order.unit)} completed`
              : "approved, not started"
            : (stateWords[order.state] ?? order.state)
        }`,
      };
    }),
    open.length > 20,
  );
}

async function plansAnswer(
  manufacturing: Manufacturing,
  context: BankingActorContext,
  company: string,
  target: string | undefined,
): Promise<AssistantAnswer | undefined> {
  let product: Product | null | undefined;
  const named = target && !openWords.test(target) ? target : undefined;
  if (named) {
    if (!manufacturing.lookups) return help(notLiveMessage("Finding a product"));
    product = await findProduct(manufacturing, context, company, named, "finished_product", "plans");
    if (!product) return notFound(named, "manufactured product", true);
  }
  const plans: ProductionPlan[] = (
    await every((cursor) =>
      manufacturing.plans.call(
        manufacturing,
        context,
        manufacturingDirectoryQuerySchema.parse({
          company_id: company,
          search: product?.code ?? "",
          state: "draft",
          limit: 100,
          cursor,
        }),
      ),
    )
  ).filter((plan) => !product || plan.product_id === product.id);
  const what = `open production plans${product ? ` for ${product.code} ${product.name}` : ""}`;
  if (!plans.length)
    return answered(
      `No ${what}: every production plan${product ? " for it" : ""} is converted to a manufacturing order.`,
    );
  return answered(
    `${plural(plans.length, "production plan")} ${plans.length === 1 ? "is" : "are"} open (draft, not converted to a manufacturing order yet)${product ? ` for ${product.code} ${product.name}` : ""}.${
      product
        ? ` Together they plan ${amount(
            plans.reduce((sum, plan) => sum + units(plan.planned_quantity), 0n),
            product.unit,
          )}.`
        : ""
    }${plans.length > 20 ? " The 20 latest are listed." : ""}`,
    plans.slice(0, 20).map((plan) => ({
      source: "production-plan" as const,
      record_id: plan.id,
      label: plan.code,
      detail: `${productName(plan)} · ${amount(plan.planned_quantity, plan.unit)} planned · draft`,
    })),
    plans.length > 20,
  );
}

async function materialBalanceAnswer(
  manufacturing: Manufacturing,
  context: BankingActorContext,
  company: string,
  target: string,
  warehouseName: string | undefined,
): Promise<AssistantAnswer | undefined> {
  if (!manufacturing.materialBalance || !manufacturing.lookups) return help(notLiveMessage("Material balance"));
  const product = await findProduct(manufacturing, context, company, target, "component", "boms");
  if (!product) return notFound(target, "stock-tracked product");
  if (!warehouseName)
    return help(
      `A material balance is read for one warehouse. Ask "material balance of ${product.code} in WH-002", or "how much ${product.code} do we have" for every warehouse.`,
    );
  const warehouse = await findWarehouse(manufacturing, context, company, warehouseName);
  if (!warehouse)
    return help(
      `I couldn't find exactly one warehouse matching "${cleanTarget(warehouseName)}". Name it by its code, such as WH-002.`,
    );
  const balance = await manufacturing.materialBalance.call(
    manufacturing,
    context,
    materialBalanceQuerySchema.parse({
      company_id: company,
      surface: "boms",
      product_id: product.id,
      warehouse_id: warehouse.id,
    }),
  );
  return answered(
    `${product.code} ${product.name} has ${amount(balance.on_hand ?? "0", balance.unit)} on hand in ${warehouse.name} (${warehouse.code}) as of ${readableDate(balance.as_of)}${
      balance.category ? ` (category ${balance.category})` : ""
    }, from posted stock entries.`,
    [
      {
        source: "warehouse",
        record_id: warehouse.id,
        label: warehouse.code,
        detail: `${warehouse.name} · ${product.code} · ${amount(balance.on_hand ?? "0", balance.unit)}`,
      },
    ],
  );
}

async function findWarehouse(
  manufacturing: Manufacturing,
  context: BankingActorContext,
  company: string,
  text: string,
): Promise<Product | null> {
  const wanted = cleanTarget(text).replace(/\s+warehouse$/i, (match) => (/^WH-/i.test(text) ? "" : match));
  const code = /\b(WH-\d{3,10})\b/i.exec(wanted)?.[1];
  const search = code ?? wanted;
  const { items } = await manufacturing.lookups!.call(
    manufacturing,
    context,
    manufacturingLookupQuerySchema.parse({
      company_id: company,
      surface: "boms",
      kind: "warehouse",
      search,
      limit: 25,
    }),
  );
  const lower = search.toLowerCase();
  return (
    items.find((item) => item.code.toLowerCase() === lower || item.name.toLowerCase() === lower) ??
    (items.length === 1 && !code ? items[0]! : null)
  );
}
