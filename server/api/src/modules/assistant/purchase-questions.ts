import {
  assistantUnavailableMessage,
  purchaseQuerySchema,
  scaled,
  type AssistantAnswer,
  type AssistantEvidence,
  type PurchaseFlow,
} from "@nexora/contracts";
import type { BankingActorContext } from "../banking/source-repository.js";
import { readableDate } from "./actions/fields.js";
import {
  isPurchaseStepDocument,
  purchaseDecider,
  purchaseKindOfPrefix,
  purchaseKinds,
  type PurchaseStepKind,
} from "./actions/purchase-steps.js";
import { formatAmount } from "./aggregates.js";
import { companyToday, type AssistantSources } from "./records.js";

/**
 * Questions about purchase documents (assistant plan, Phase P, P5), read from Purchases with
 * procurement.document.read exactly as its screens show them:
 * - the document flow: what a request became, what has been received and billed against an
 *   order, what is left to pay on a bill and which payments pay it, which bills a payment pays;
 * - what is waiting for approval, by kind or for every kind, and what is waiting for me (D11:
 *   the grammar only read submitted purchase orders).
 * Rule-based and read-only: nothing here is sent to Gemini.
 */

type Purchases = NonNullable<AssistantSources["purchases"]>;
type Document = Awaited<ReturnType<NonNullable<Purchases["get"]>>>;
type Kind = PurchaseStepKind;

const unavailable: AssistantAnswer = { status: "unavailable", message: assistantUnavailableMessage };
const said = (
  summary: string,
  extra: Partial<Extract<AssistantAnswer, { status: "answered" }>> = {},
): AssistantAnswer => ({ status: "answered", summary, evidence: [], has_more: false, ...extra });
const help = (message: string): AssistantAnswer => ({ status: "help", message, links: [] });
const inaccessible = (error: unknown) =>
  Boolean(error && typeof error === "object" && "status" in error && [401, 403, 404].includes(Number(error.status)));
const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
const list = (names: readonly string[]) =>
  names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const normal = (question: string) =>
  question
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[.!?]+$/, "");
const amountOf = (record: { currency: string; total_amount: string }) =>
  formatAmount(record.total_amount, record.currency);
const stateWords: Record<string, string> = {
  draft: "draft",
  submitted: "waiting for approval",
  approved: "approved",
  rejected: "rejected",
  cancelled: "cancelled",
};
const kindOrder: readonly Kind[] = ["request", "rfq", "order", "receipt", "bill", "payment", "multi_payment"];
const many: Record<Kind, string> = {
  request: "purchase requests",
  rfq: "RFQs",
  order: "purchase orders",
  receipt: "goods receipts",
  bill: "supplier bills",
  payment: "supplier payments",
  multi_payment: "multi-vendor payments",
};
const evidenceOf = (record: { id: string; code: string; kind: Kind }, detail: string): AssistantEvidence => ({
  source: purchaseKinds[record.kind].record,
  record_id: record.id,
  label: record.code,
  detail: detail.slice(0, 500),
});
/** A quantity held in ten-thousandths, written plainly. */
function quantity(value: bigint) {
  const fraction = (value % 10000n).toString().padStart(4, "0").replace(/0+$/, "");
  return `${value / 10000n}${fraction ? `.${fraction}` : ""}`;
}
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
/** Purchases keeps outstanding amounts to eight places; money is counted in cents. */
const centsOf = (amount: string) => scaled(amount.replace(/(\.\d{2})\d*$/, "$1"), 2);
const toAmount = (cents: bigint) => `${cents / 100n}.${(cents % 100n).toString().padStart(2, "0")}`;

// ——— Which question ———

const request =
  /^(?:please |can you |could you |i want to |i need to |let'?s )?(?:create|add|make|raise|record|enter|new|edit|change|update|set|submit|approve|reject|post|cancel|send|email|receive|bill|pay|convert|turn|copy|delete|remove|continue|resume)\b/i;
const codeText = /\b((?:PRQ|RFQ|PO|GRN|BILL|PAY|MVP)-\d{3,10})\b/i;
const payComponent = /\bpay(?:roll)? component\b/i;
const flowWords =
  /\b(?:flows?|chain|trail|track|progress|where (?:is|are)|what happened|received|receipts?|billed|bills?|invoiced|paid|payments?|pays|left to|still (?:open|to)|remaining|outstanding|owed?|owing|balance|made from|came from|comes from|based on|against|follow[- ]?ups?|next documents?|delivered|became)\b/i;
const pendingWords =
  /\b(?:pending|awaiting|waiting|unapproved|not (?:yet )?approved|for approval|to approve|to be approved|need(?:s|ing)? (?:approval|approving))\b/i;
const mineWords =
  /\b(?:for me|for my approval|my approval|me to approve|i (?:need|have|must) to approve|i (?:can|should) approve|assigned to me)\b/i;
/** The kinds a question names, most specific first ("multi-vendor payments" before "payments"). */
const kindNouns: readonly (readonly [RegExp, Kind])[] = [
  [/\b(?:multi[- ]?(?:vendor|supplier) payments?|mvps?)\b/i, "multi_payment"],
  [/\b(?:supplier|vendor|purchase) payments?\b/i, "payment"],
  [/\b(?:purchase requests?|purchase requisitions?|requisitions?|prs|prqs?)\b/i, "request"],
  [/\b(?:rfqs?|requests? for quotations?|quotation requests?)\b/i, "rfq"],
  [/\b(?:purchase orders?|pos)\b/i, "order"],
  [/\b(?:goods receipts?(?: notes?)?|grns?)\b/i, "receipt"],
  [/\b(?:(?:supplier|vendor|purchase) (?:bills?|invoices?)|(?<!recurring )bills)\b/i, "bill"],
];
const allPurchases = /\b(?:purchases?|purchasing|procurement|purchase documents?)\b/i;

type Asked =
  { kind: "flow"; code: string } | { kind: "pending"; kinds: readonly Kind[]; mine: boolean; every: boolean };

function askedIn(question: string): Asked | undefined {
  const text = normal(question);
  if (request.test(text) || payComponent.test(text)) return undefined;
  const code = codeText.exec(text)?.[1];
  if (code) {
    if (!flowWords.test(text.replace(codeText, ""))) return undefined;
    return { kind: "flow", code: code.toUpperCase() };
  }
  if (!pendingWords.test(text)) return undefined;
  const kinds = kindNouns.filter(([words]) => words.test(text)).map(([, kind]) => kind);
  if (kinds.length) return { kind: "pending", kinds: [...new Set(kinds)], mine: mineWords.test(text), every: false };
  if (allPurchases.test(text)) return { kind: "pending", kinds: kindOrder, mine: mineWords.test(text), every: true };
  return undefined;
}

export const isPurchaseQuestion = (question: string) => askedIn(question) !== undefined;

export async function answerPurchaseQuestion(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  question: string,
): Promise<AssistantAnswer | undefined> {
  const asked = askedIn(question);
  if (!asked) return undefined;
  const purchases = sources.purchases;
  if (!purchases?.get) return unavailable;
  if (!context.actor.permissions.includes("procurement.document.read"))
    return help("Purchase documents need procurement.document.read, which you don't have in this company.");
  try {
    if (asked.kind === "pending")
      return await pending(purchases, context, company, asked.kinds, asked.mine, asked.every);
    return await flowOf(sources, purchases, context, company, asked.code);
  } catch (error) {
    if (inaccessible(error)) return unavailable;
    throw error;
  }
}

// ——— Waiting for approval (D11) ———

const listed = 10;
const pendingRow = (record: Awaited<ReturnType<Purchases["list"]>>["items"][number]) =>
  [
    record.code,
    record.supplier_name ?? (record.kind === "multi_payment" ? "several suppliers" : null),
    amountOf(record),
    readableDate(record.document_date),
    record.approver_name ? `approver ${record.approver_name}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

async function pending(
  purchases: Purchases,
  context: BankingActorContext,
  company: string,
  kinds: readonly Kind[],
  mine: boolean,
  every: boolean,
): Promise<AssistantAnswer> {
  const query = (kind: Kind, limit: number) =>
    purchaseQuerySchema.parse({ company_id: company, kind, state: "submitted", limit });
  if (mine) return await waitingForMe(purchases, context, company, kinds, every);
  const counts = await Promise.all(
    kinds.map(async (kind) =>
      purchases.count
        ? await purchases.count(context, query(kind, 1))
        : (await purchases.list(context, query(kind, 100))).items.length,
    ),
  );
  const total = counts.reduce((sum, count) => sum + count, 0);
  const asked = every ? "purchase documents" : list(kinds.map((kind) => many[kind]));
  if (!total) return said(`No ${asked} are waiting for approval.`);
  const withSome = kinds.map((kind, index) => ({ kind, count: counts[index]! })).filter((entry) => entry.count);
  const byKind = withSome.map((entry) => plural(entry.count, purchaseKinds[entry.kind].noun)).join(", ");
  // The oldest waiting first (of up to 100 of each kind read).
  const rows = (await Promise.all(withSome.map((entry) => purchases.list(context, query(entry.kind, 100)))))
    .flatMap((page) => page.items)
    .filter(isPurchaseStepDocument)
    .sort(byDate);
  const shown = rows.slice(0, listed);
  const summary =
    withSome.length === 1
      ? `${plural(total, purchaseKinds[withSome[0]!.kind].noun)} ${total === 1 ? "is" : "are"} waiting for approval${total > shown.length ? `; the ${shown.length} oldest` : ""}:`
      : `${plural(total, "purchase document")} ${total === 1 ? "is" : "are"} waiting for approval: ${byKind}.${total > shown.length ? ` The ${shown.length} oldest are listed; ask for one kind, such as "purchase orders waiting for approval", to see more.` : ""}`;
  return said(`${summary}\n${shown.map(pendingRow).join("\n")}`, {
    evidence: shown.map((record) => evidenceOf(record, `${capital(stateWords.submitted!)} · ${pendingRow(record)}`)),
    has_more: total > shown.length,
  });
}

const byDate = (a: { document_date: string; code: string }, b: { document_date: string; code: string }) =>
  a.document_date.localeCompare(b.document_date) || a.code.localeCompare(b.code);

/** At most this many waiting documents are read one by one to find their approver. */
const readForApprover = 100;

async function waitingForMe(
  purchases: Purchases,
  context: BankingActorContext,
  company: string,
  kinds: readonly Kind[],
  every: boolean,
): Promise<AssistantAnswer> {
  const me = context.actor.userId;
  const asked = every ? "purchase documents" : list(kinds.map((kind) => many[kind]));
  if (!context.actor.permissions.includes("procurement.document.approve"))
    return said(
      `No ${asked} are waiting for you: approving purchases needs procurement.document.approve, which you don't have in this company.`,
    );
  const pages = await Promise.all(
    kinds.map((kind) =>
      purchases.list(context, purchaseQuerySchema.parse({ company_id: company, kind, state: "submitted", limit: 100 })),
    ),
  );
  const waiting = pages.flatMap((page) => page.items).filter(isPurchaseStepDocument);
  // The assigned approver of an RFQ, order, receipt or bill is its request's: read each to know it.
  const read = await Promise.all(
    waiting.slice(0, readForApprover).map((record) => purchases.get!(context, company, record.id)),
  );
  const mineOnly = read.filter(isPurchaseStepDocument).filter((record) => purchaseDecider(record).id === me).sort(byDate);
  const partial = waiting.length > readForApprover || pages.some((page) => page.next_cursor);
  if (!mineOnly.length)
    return said(
      `No ${asked} are waiting for your approval${partial ? ` among the first ${readForApprover} waiting` : ""}.`,
    );
  const shown = mineOnly.slice(0, listed);
  const row = (record: Document) =>
    [record.code, record.supplier_name, amountOf(record), readableDate(record.document_date)]
      .filter(Boolean)
      .join(" · ");
  return said(
    `${plural(mineOnly.length, kinds.length === 1 ? purchaseKinds[kinds[0]!].noun : "purchase document")} ${mineOnly.length === 1 ? "is" : "are"} waiting for your approval${mineOnly.length > shown.length ? `; the ${shown.length} oldest are listed` : ""}. Ask "approve ${shown[0]!.code}" to decide one.\n${shown.map(row).join("\n")}`,
    {
      evidence: shown.map((record) => evidenceOf(record, `Waiting for your approval · ${row(record)}`)),
      has_more: mineOnly.length > shown.length || partial,
    },
  );
}

// ——— The document flow ———

async function byCode(purchases: Purchases, context: BankingActorContext, company: string, code: string) {
  const kind = purchaseKindOfPrefix(code)!;
  const found = await purchases.list(
    context,
    purchaseQuerySchema.parse({ company_id: company, kind, search: code, limit: 5 }),
    code.toLowerCase(),
  );
  const match = found.items.filter((item) => item.code.toUpperCase() === code);
  return match.length === 1 ? await purchases.get!(context, company, match[0]!.id) : undefined;
}

/** The request-to-bill flow a document belongs to, when it starts from a request. */
async function flowAround(purchases: Purchases, context: BankingActorContext, company: string, id: string) {
  if (!purchases.flow) return undefined;
  try {
    return await purchases.flow(context, id, { company_id: company, limit: 100 });
  } catch (error) {
    // A document not made from a request has no request-to-bill flow (PURCHASE_FLOW_UNAVAILABLE).
    if (error && typeof error === "object" && "code" in error && error.code === "PURCHASE_FLOW_UNAVAILABLE")
      return undefined;
    throw error;
  }
}

/** What was made from `id`: from its flow, else the supplier's receipts and bills that name it as their source. */
async function madeFrom(
  purchases: Purchases,
  context: BankingActorContext,
  company: string,
  record: Document,
  flow: PurchaseFlow | undefined,
) {
  if (flow) return flow.items.filter((item) => item.source_id === record.id);
  if (!record.supplier_id) return [];
  const kinds: Kind[] =
    record.kind === "request" ? ["rfq", "order"] : record.kind === "rfq" ? ["order"] : ["receipt", "bill"];
  const pages = await Promise.all(
    kinds.map((kind) =>
      purchases.list(
        context,
        purchaseQuerySchema.parse({ company_id: company, kind, supplier_id: record.supplier_id!, limit: 100 }),
      ),
    ),
  );
  return pages.flatMap((page) => page.items).filter((item) => item.source_id === record.id);
}

const flowItem = (item: {
  code: string;
  state: string;
  currency: string;
  total_amount: string;
  document_date: string;
}) => `${item.code} (${stateWords[item.state] ?? item.state}, ${readableDate(item.document_date)}, ${amountOf(item)})`;
const groupedItems = (items: readonly PurchaseFlow["items"][number][]) =>
  kindOrder
    .map((kind) => ({ kind, items: items.filter((item) => item.kind === kind) }))
    .filter((group) => group.items.length)
    .map((group) => `${capital(many[group.kind])}: ${group.items.map(flowItem).join(", ")}`);

async function flowOf(
  sources: AssistantSources,
  purchases: Purchases,
  context: BankingActorContext,
  company: string,
  code: string,
): Promise<AssistantAnswer> {
  const record = await byCode(purchases, context, company, code);
  if (!record || !isPurchaseStepDocument(record)) return help(`I couldn't find ${code}. Check the code and ask again.`);
  const today = await companyToday(sources, context, company);
  const head = `${record.code} (${purchaseKinds[record.kind].noun}${record.supplier_name ? `, ${record.supplier_name}` : ""}, ${amountOf(record)}, ${stateWords[record.state] ?? record.state})`;
  const evidence = [evidenceOf(record, `${capital(stateWords[record.state] ?? record.state)} · ${amountOf(record)}`)];
  if (record.kind === "payment" || record.kind === "multi_payment")
    return said(await paymentText(purchases, context, company, record, head), { evidence });
  if (record.kind === "bill")
    return said(await billText(purchases, context, company, record, head, today), { evidence });
  const flow = await flowAround(purchases, context, company, record.id);
  const lineage = flow
    ? sourceChain(flow, record)
    : record.source_code
      ? `It was made from ${record.source_code}.`
      : "";
  if (record.kind === "order" || record.kind === "receipt") {
    const order =
      record.kind === "order"
        ? record
        : record.source_id
          ? await purchases.get!(context, company, record.source_id)
          : undefined;
    const children = order ? await madeFrom(purchases, context, company, order, flow) : [];
    const lead =
      record.kind === "receipt"
        ? `${head} received ${record.lines.map((line) => `${line.description} × ${quantity(scaled(line.quantity, 4))}`).join(", ")} against ${order?.code ?? "its order"}.`
        : `${head}.`;
    return said([lead, lineage, order ? orderProgress(order, children) : ""].filter(Boolean).join("\n"), {
      evidence,
    });
  }
  // A request or RFQ: what it became, down to the bills.
  const below = flow ? descendants(flow, record.id) : await madeFrom(purchases, context, company, record, undefined);
  const made = below.length
    ? `Made from it so far:\n${groupedItems(below).join("\n")}`
    : `Nothing has been made from it yet${record.state === "approved" ? ` (ask "create a ${record.kind === "request" ? "RFQ" : "purchase order"} from ${record.code}" to go on)` : `: it is ${stateWords[record.state] ?? record.state}, and only an approved ${purchaseKinds[record.kind].noun} can be taken further`}.`;
  return said([`${head}.`, lineage, made].filter(Boolean).join("\n"), {
    evidence,
    has_more: Boolean(flow?.next_cursor),
  });
}

/** "It comes from PRQ-274 → RFQ-114." */
function sourceChain(flow: PurchaseFlow, record: Document) {
  const byId = new Map(flow.items.map((item) => [item.id, item]));
  const chain: string[] = [];
  let at = record.source_id ? byId.get(record.source_id) : undefined;
  while (at && chain.length < 6) {
    chain.unshift(at.code);
    at = at.source_id ? byId.get(at.source_id) : undefined;
  }
  return chain.length ? `It comes from ${chain.join(" → ")}.` : "";
}

function descendants(flow: PurchaseFlow, id: string) {
  const found: PurchaseFlow["items"] = [];
  let level = [id];
  for (let depth = 0; depth < 5 && level.length; depth += 1) {
    const next = flow.items.filter((item) => item.source_id && level.includes(item.source_id));
    found.push(...next);
    level = next.map((item) => item.id);
  }
  return found;
}

/** Per order line: ordered, received and billed (approved receipts and bills, as Purchases counts them). */
function orderProgress(
  order: Document,
  children: readonly PurchaseFlow["items"][number][],
) {
  const used = (kind: "receipt" | "bill", id: string) =>
    (order.source_consumption?.[kind]?.lines ?? [])
      .filter((line) => line.source_line_id === id)
      .reduce((total, line) => total + scaled(line.quantity, 4), 0n);
  const lines = order.lines.map((line) => {
    const ordered = scaled(line.quantity, 4);
    const received = used("receipt", line.id ?? "");
    const billed = used("bill", line.id ?? "");
    return { line, ordered, received, billed };
  });
  const toReceive = lines.filter((entry) => entry.received < entry.ordered).length;
  const toBill = lines.filter((entry) => entry.billed < entry.received).length;
  const status =
    order.state !== "approved"
      ? `${order.code} is ${stateWords[order.state] ?? order.state}: nothing can be received or billed against it until it is approved.`
      : !toReceive && !toBill
        ? `${order.code} is fully received and billed.`
        : `${order.code}: ${[
            toReceive ? `${plural(toReceive, "line")} still to receive` : "everything received",
            toBill ? `${plural(toBill, "line")} received but not billed yet` : "everything received is billed",
          ].join("; ")}.`;
  const table = lines.map(
    ({ line, ordered, received, billed }, index) =>
      `${index + 1}. ${line.description}: ordered ${quantity(ordered)} ${line.uom}, received ${quantity(received)}, billed ${quantity(billed)}`,
  );
  const documents = groupedItems(
    children.filter((item) => item.kind === "receipt" || item.kind === "bill"),
  );
  return [
    status,
    ...table,
    ...(documents.length
      ? documents
      : order.state === "approved"
        ? ["No goods receipts or bills have been made from it yet."]
        : []),
    ...(order.state === "approved" ? ["Only approved receipts and bills count against the order."] : []),
  ].join("\n");
}

async function paymentsOf(purchases: Purchases, context: BankingActorContext, company: string, bill: Document) {
  const pages = await Promise.all(
    (["payment", "multi_payment"] as const).map((kind) =>
      purchases.list(
        context,
        purchaseQuerySchema.parse({
          company_id: company,
          kind,
          ...(kind === "payment" && bill.supplier_id ? { supplier_id: bill.supplier_id } : {}),
          limit: 100,
        }),
      ),
    ),
  );
  return pages
    .flatMap((page) => page.items)
    .filter((payment) => ["draft", "submitted", "approved"].includes(payment.state))
    .flatMap((payment) =>
      payment.allocations
        .filter((allocation) => allocation.bill_id === bill.id)
        .map((allocation) => ({ payment, allocation })),
    );
}

async function billText(
  purchases: Purchases,
  context: BankingActorContext,
  company: string,
  bill: Document,
  head: string,
  today: string,
) {
  const source = bill.source_code ? ` It bills ${bill.source_code}.` : "";
  if (bill.state !== "approved") return `${head}.${source} Nothing can be paid on it until it is approved.`;
  const total = centsOf(bill.total_amount);
  const left = centsOf(bill.outstanding_amount ?? bill.total_amount);
  const paid = total - left;
  const payments = await paymentsOf(purchases, context, company, bill);
  const done = payments.filter((entry) => entry.payment.state === "approved");
  const waiting = payments.filter((entry) => entry.payment.state !== "approved");
  const due = bill.due_date
    ? left > 0n
      ? bill.due_date < today
        ? `, due ${readableDate(bill.due_date)} (${plural(daysBetween(bill.due_date, today), "day")} overdue)`
        : `, due ${readableDate(bill.due_date)}`
      : ""
    : "";
  const status =
    left <= 0n
      ? `It is fully paid.`
      : paid > 0n
        ? `${formatAmount(toAmount(paid), bill.currency)} is paid and ${formatAmount(toAmount(left), bill.currency)} is left to pay${due}.`
        : `Nothing is paid yet: ${formatAmount(toAmount(left), bill.currency)} is left to pay${due}.`;
  const posted =
    bill.finance_state && bill.finance_state !== "posted"
      ? ` Its accounting is ${bill.finance_state === "draft" ? "prepared but not posted" : `${bill.finance_state}, not posted`}, so Finance doesn't count it as owed yet.`
      : !bill.finance_state
        ? ` Its accounting isn't prepared yet, so Finance doesn't count it as owed.`
        : "";
  const paidBy = done.length
    ? ` Paid by ${list(done.map((entry) => `${entry.payment.code} (${formatAmount(entry.allocation.amount, bill.currency)})`))}.`
    : "";
  const comingText = waiting.length
    ? ` Not yet approved: ${list(waiting.map((entry) => `${entry.payment.code} (${stateWords[entry.payment.state]}, ${formatAmount(entry.allocation.amount, bill.currency)})`))}.`
    : "";
  return `${head}.${source} ${status}${paidBy}${comingText}${posted}`;
}

async function paymentText(
  purchases: Purchases,
  context: BankingActorContext,
  company: string,
  payment: Document,
  head: string,
) {
  if (!payment.allocations.length) return `${head}. It pays no bills yet.`;
  const bills = await Promise.all(
    payment.allocations.map(async (allocation) => {
      try {
        return { allocation, bill: await purchases.get!(context, company, allocation.bill_id) };
      } catch (error) {
        if (inaccessible(error)) return { allocation, bill: undefined };
        throw error;
      }
    }),
  );
  const pays = bills.map(
    ({ allocation, bill }) =>
      `${bill?.code ?? "a bill"}${bill?.supplier_name && payment.kind === "multi_payment" ? ` (${bill.supplier_name})` : ""}: ${formatAmount(allocation.amount, payment.currency)}${allocation.discount && Number(allocation.discount) > 0 ? ` and a discount of ${formatAmount(allocation.discount, payment.currency)}` : ""}`,
  );
  return `${head} pays ${plural(bills.length, "bill")}: ${pays.join("; ")}.${payment.state === "approved" ? "" : ` It counts only once it is approved.`}`;
}
