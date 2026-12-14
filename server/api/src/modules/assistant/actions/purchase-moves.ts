import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  billPaymentTerms,
  inheritPurchaseAdjustments,
  money as cents,
  purchaseAvailableAmount,
  purchaseQuerySchema,
  savePurchaseInputSchema,
  scaled,
  type PurchaseKind,
} from "@nexora/contracts";
import {
  choiceField,
  dateField,
  money,
  recordField,
  sum,
  textField,
  valueOf,
  type ActionContext,
  type ActionDefinition,
  type ActionField,
  type FieldValue,
  type FieldValues,
  type ReadBack,
  type RecordChoice,
} from "./fields.js";
import { purchaseAllowed, purchaseKinds, purchaseSelfApproval, type PurchaseStepKind } from "./purchase-steps.js";

/**
 * Phase P (P2): the purchase documents made from an approved one, as the Purchases screen's
 * "approved source" copies them (purchase-document-form.tsx `fromSource`):
 *
 * - an RFQ from an approved purchase request, sent to the suppliers invited to quote;
 * - a goods receipt from an approved purchase order: what is still to receive;
 * - a supplier bill from an approved order (what was received and not billed yet) or from an
 *   approved goods receipt (its lines, against its order);
 * - a supplier payment (one supplier) or multi-vendor payment (two or more) of approved bills.
 *
 * Lines keep their source line, item, unit, price and tax; partial documents take their share of
 * the order's discounts and charges with Purchases' own `inheritPurchaseAdjustments`. Each is saved
 * as a draft for the approver of the request it comes from (a payment names its approver when it
 * is submitted). Purchases checks every quantity and amount again when it is approved.
 */
type Document = Awaited<ReturnType<NonNullable<ActionContext["sources"]["purchases"]>["get"]>>;
type Line = Document["lines"][number];

const purchases = (action: ActionContext) => action.sources.purchases!;
const amountOf = (record: { currency: string; total_amount: string }) =>
  `${record.currency} ${money(record.total_amount)}`;
/** A quantity held in ten-thousandths, as Purchases keeps them, written plainly. */
function quantity(value: bigint) {
  const fraction = (value % 10000n).toString().padStart(4, "0").replace(/0+$/, "");
  return `${value / 10000n}${fraction ? `.${fraction}` : ""}`;
}

async function approved(action: ActionContext, kind: PurchaseKind, search: string, limit = 25) {
  return (
    await purchases(action).list(
      action.context,
      purchaseQuerySchema.parse({ company_id: action.company, kind, state: "approved", search, limit }),
    )
  ).items;
}

/** One approved document by its exact code (a button's value is its id). */
async function approvedByCode(action: ActionContext, kind: PurchaseKind, code: string) {
  const found = await purchases(action).list(
    action.context,
    purchaseQuerySchema.parse({ company_id: action.company, kind, search: code, limit: 5 }),
    code.toLowerCase(),
  );
  return found.items.find((item) => item.code.toUpperCase() === code.toUpperCase());
}

// ——— What is still open on an approved order ———

type Side = "receipt" | "bill";
interface Open {
  line: Line;
  /** The order line it counts against. */
  orderLine: string;
  left: bigint;
}

/** Per order line: still to receive, or received and not billed yet. */
function openOnOrder(order: Document, side: Side): Map<string, bigint> {
  const used = (kind: Side, id: string) =>
    (order.source_consumption?.[kind]?.lines ?? [])
      .filter((line) => line.source_line_id === id)
      .reduce((total, line) => total + scaled(line.quantity, 4), 0n);
  return new Map(
    order.lines.map((line) => {
      const id = line.id ?? "";
      return [
        id,
        side === "receipt" ? scaled(line.quantity, 4) - used("receipt", id) : used("receipt", id) - used("bill", id),
      ];
    }),
  );
}

/** The lines a new receipt or bill would take from its source, with how much is left on each. */
async function openLines(
  action: ActionContext,
  source: Document,
  side: Side,
): Promise<{ order: Document; lines: Open[] }> {
  const order =
    source.kind === "order" ? source : await purchases(action).get(action.context, action.company, source.source_id!);
  const left = openOnOrder(order, side);
  if (source.kind === "order")
    return {
      order,
      lines: order.lines
        .map((line) => ({ line, orderLine: line.id ?? "", left: left.get(line.id ?? "") ?? 0n }))
        .filter((open) => open.left > 0n),
    };
  // A bill from a goods receipt bills that receipt's lines, as far as they are not billed yet.
  return {
    order,
    lines: source.lines
      .map((line) => {
        const orderLine = line.source_line_id ?? "";
        const available = left.get(orderLine) ?? 0n;
        const received = scaled(line.quantity, 4);
        return { line, orderLine, left: received < available ? received : available };
      })
      .filter((open) => open.left > 0n),
  };
}

const itemsText = (lines: readonly Open[]) =>
  lines.map((open, index) => `${index + 1}. ${open.line.description} × ${quantity(open.left)}`).join(" · ");

/** "1: 5, 2: 10" or "LED panel 5": how much of each line, by its number or its item. */
export function parseQuantities(
  text: string,
  lines: readonly { name: string; left: string }[],
): Record<number, string> | { error: string } {
  const listed = lines.map((line, index) => `${index + 1}. ${line.name} (${line.left} open)`).join(", ");
  const help = `Type how many of each, by line number or item, such as "1: 5, 2: 10". The lines are: ${listed}.`;
  const chosen: Record<number, string> = {};
  for (const part of text
    .split(/\s*(?:[,;]|\band\b)\s*/i)
    .map((entry) => entry.trim())
    .filter(Boolean)) {
    const match = /^(?:line\s*)?(\d+)\s*(?::|=|x|×|-)\s*(\d+(?:\.\d{1,4})?)$/i.exec(part);
    const named = /^(.+?)\s*(?::|=|x|×|-)?\s*(\d+(?:\.\d{1,4})?)$/i.exec(part);
    let index = match ? Number(match[1]) - 1 : -1;
    let amount = match?.[2];
    if (!match && named) {
      const wanted = named[1]!.trim().toLowerCase();
      const found = lines.flatMap((line, at) => (line.name.toLowerCase().includes(wanted) ? [at] : []));
      if (found.length !== 1) return { error: `"${named[1]!.trim()}" isn't one item. ${help}` };
      index = found[0]!;
      amount = named[2];
    }
    const line = lines[index];
    if (!line || !amount) return { error: help };
    if (scaled(amount, 4) <= 0n) return { error: `A quantity must be more than 0. ${help}` };
    if (scaled(amount, 4) > scaled(line.left, 4))
      return { error: `Line ${index + 1} has only ${line.left} open. ${help}` };
    chosen[index] = amount;
  }
  return Object.keys(chosen).length ? chosen : { error: help };
}

/** How much of each open line: everything by default, or some lines and quantities. */
function quantitiesField(side: Side): ActionField {
  const all = side === "receipt" ? "Everything still to receive" : "Everything received and not billed";
  return {
    key: "quantities",
    label: "Quantities",
    prompt: `How much does it cover? Choose "${all}", or type line numbers and quantities, such as "1: 5, 2: 10".`,
    required: false,
    skipped: all,
    sends: "lines",
    async choices() {
      return [{ label: all, value: "all" }];
    },
    async parse(text, _action, scope) {
      if (/^(?:all|everything|full|in full)\b/i.test(text.trim()) || text.trim().toLowerCase() === all.toLowerCase())
        return { value: "all", display: all };
      const open = JSON.parse(scope.values.source?.meta?.open ?? "[]") as { name: string; left: string }[];
      const chosen = parseQuantities(text, open);
      if ("error" in chosen) return chosen;
      return {
        value: JSON.stringify(chosen),
        display: Object.entries(chosen)
          .map(([index, amount]) => `${open[Number(index)]!.name} × ${amount}`)
          .join(", "),
      };
    },
  };
}

/** The new document's lines: chosen quantities (or all that is open), with their share of discounts and charges. */
function takenLines(order: Document, open: readonly Open[], side: Side, answer: FieldValue | null | undefined) {
  const chosen = answer && answer.value !== "all" ? (JSON.parse(answer.value) as Record<string, string>) : undefined;
  const lines = open.flatMap((entry, index) => {
    const amount = chosen ? chosen[index] : quantity(entry.left);
    return amount
      ? [{ ...entry.line, id: `line-${randomUUID()}`, source_line_id: entry.orderLine, quantity: amount }]
      : [];
  });
  return inheritPurchaseAdjustments(order, lines, order.source_consumption?.[side]);
}

function sourceChoice(document: Document | Awaited<ReturnType<typeof approved>>[number]): RecordChoice {
  return {
    value: document.id,
    code: document.code,
    name: document.code,
    label: `${document.code} · ${document.supplier_name ?? "no supplier"} · ${amountOf(document)}`,
  };
}

/** An approved order (or receipt) with something still open for the new receipt or bill. */
function openSourceField(side: Side): ActionField {
  const kinds: PurchaseKind[] = side === "receipt" ? ["order"] : ["order", "receipt"];
  const nouns = side === "receipt" ? "approved purchase order" : "approved purchase order or goods receipt";
  const base = recordField(
    "source",
    "From",
    `Which ${nouns} is it for? Type its code.`,
    async (action, search) => {
      const found = (await Promise.all(kinds.map((kind) => approved(action, kind, search, search ? 25 : 12)))).flat();
      // A code typed is taken as it is (and told plainly when nothing is open on it); the buttons
      // offer only documents with something still open.
      if (search) return found.map(sourceChoice);
      const open = await Promise.all(
        found.map(async (document) => {
          const full = await purchases(action).get(action.context, action.company, document.id);
          return (await openLines(action, full, side)).lines.length ? document : undefined;
        }),
      );
      return open.flatMap((document) => (document ? [sourceChoice(document)] : []));
    },
    { noun: nouns, sends: "source_id" },
  );
  return {
    ...base,
    async parse(text, action, scope) {
      const picked = await base.parse(text, action, scope);
      if ("error" in picked) return picked;
      const source = await purchases(action).get(action.context, action.company, picked.value);
      const { order, lines } = await openLines(action, source, side);
      if (!lines.length)
        return {
          error:
            side === "receipt"
              ? `Everything ordered on ${source.code} has already been received, so there is nothing left for a new goods receipt.`
              : source.kind === "order"
                ? `Nothing received on ${source.code} is waiting to be billed: receive the goods first (ask "receive the goods for ${source.code}"), then bill them.`
                : `Everything on ${source.code} has already been billed.`,
        };
      return {
        value: source.id,
        display: `${source.code} · ${source.supplier_name ?? ""}`.replace(/ · $/, ""),
        meta: {
          code: source.code,
          kind: source.kind,
          order: order.id,
          currency: order.currency,
          supplier: order.supplier_id ?? "",
          open: JSON.stringify(lines.map((open) => ({ name: open.line.description, left: quantity(open.left) }))),
          items: itemsText(lines),
        },
      };
    },
  };
}

// ——— The drafts ———

const draftReadBack =
  (kind: PurchaseStepKind) =>
  async (action: ActionContext, id: string): Promise<ReadBack> => {
    const record = await purchases(action).get(action.context, action.company, id);
    const party =
      record.kind === "rfq"
        ? `to ${record.invited_supplier_ids.length} supplier${record.invited_supplier_ids.length === 1 ? "" : "s"}`
        : record.kind === "multi_payment"
          ? `to ${record.payment_details?.entries.length ?? 0} suppliers`
          : `for ${record.supplier_name ?? "the supplier"}`;
    return {
      name: `${party}${record.source_code ? ` from ${record.source_code}` : ""} (${record.state}, ${amountOf(record)})`,
      evidence: {
        source: purchaseKinds[kind].record,
        record_id: record.id,
        label: record.code,
        detail: `${record.state === "draft" ? "Draft" : record.state} · ${record.supplier_name ?? party} · ${amountOf(record)}`,
      },
      facts: {
        source: record.source_id ?? "",
        state: record.state,
        lines: String(record.lines.length),
        allocations: String(record.allocations.length),
        allowed: purchaseAllowed(record, action, await purchaseSelfApproval(action)).join(","),
      },
    };
  };

/** What every purchase draft fills without asking. */
const commonSet = {
  company_id: "The company in use.",
  expected_version: "Only for changes to an existing document.",
  kind: "The document made.",
  bill_date: "Supplier bills only.",
  payment_term: "Supplier bills only.",
  allocations: "Supplier payments only.",
  payment_details: "Supplier payments only.",
};
const copiedLines = {
  lines:
    "Copied from the approved source, as the Purchases screen does (item, unit, price, tax, nominal, dimensions); Purchases checks every quantity again on approval.",
  discount_amount: "The source's discount, shared by quantity with Purchases' inheritPurchaseAdjustments.",
  additional_charges: "The source's charges, shared the same way.",
  currency: "The source's currency.",
  approver_id: "The approver of the request it comes from, as the screen does.",
};

const referenceField = (prompt: string, required = false) =>
  textField("reference", "Reference", prompt, savePurchaseInputSchema.shape.reference, {
    required,
    hint: "Enter a reference of up to 128 characters.",
  });
const notesField = textField("notes", "Notes", "Any notes? Skip if none.", savePurchaseInputSchema.shape.notes);

// RFQ from an approved purchase request.

/** Suppliers that can be invited: active and not blocked. */
export async function supplierChoices(action: ActionContext, search: string): Promise<RecordChoice[]> {
  const directory = await purchases(action).suppliers(
    action.context,
    purchaseQuerySchema.parse({ company_id: action.company, search, limit: 50 }),
  );
  return directory.items
    .filter((supplier) => supplier.status === "active" && supplier.risk_status !== "blocked")
    .map((supplier) => ({
      value: supplier.id,
      code: supplier.code,
      name: supplier.name,
      label: `${supplier.code} · ${supplier.name}`,
    }));
}

/** One or more suppliers, by code or name, separated by commas or "and". */
const invitedField: ActionField = {
  key: "invited_supplier_ids",
  label: "Suppliers invited",
  prompt: 'Which suppliers should quote? Type their codes or names, separated by commas (such as "SUP-001, SUP-004").',
  required: true,
  input: "text",
  async choices(action) {
    return (await supplierChoices(action, "")).slice(0, 8).map(({ label, value }) => ({ label, value }));
  },
  async parse(text, action) {
    const ids: string[] = [];
    const names: string[] = [];
    for (const part of text
      .split(/\s*(?:,|;|\band\b)\s*/i)
      .map((entry) => entry.trim())
      .filter(Boolean)) {
      const wanted = part.split(" · ")[0]!.toLowerCase();
      const options = await supplierChoices(action, part.split(" · ")[0]!);
      const exact = options.filter(
        (option) =>
          option.value === part ||
          option.code.toLowerCase() === wanted ||
          option.name.toLowerCase() === wanted ||
          option.label.toLowerCase() === part.toLowerCase(),
      );
      const found = exact.length ? exact : options.filter((option) => option.label.toLowerCase().includes(wanted));
      if (found.length !== 1)
        return {
          error: found.length
            ? `Several active suppliers match "${part}". Use its code, such as SUP-001.`
            : `I couldn't find an active supplier "${part}" that isn't blocked.`,
        };
      if (!ids.includes(found[0]!.value)) {
        ids.push(found[0]!.value);
        names.push(found[0]!.name);
      }
    }
    if (!ids.length) return { error: "Name at least one supplier to invite." };
    if (ids.length > 50) return { error: "An RFQ can invite at most 50 suppliers." };
    return { value: ids.join(","), display: names.join(", ") };
  },
};

export const rfqCreate: ActionDefinition = {
  id: "purchase-quotation.create",
  mode: "create",
  record: "purchase-quotation",
  noun: "RFQ",
  label: "New RFQ from an approved purchase request",
  permissions: ["procurement.document.create", "procurement.document.read", "procurement.vendor.read"],
  available: (sources) => Boolean(sources.purchases),
  async prepare(action) {
    if ((await approved(action, "request", "", 1)).length) return undefined;
    return {
      status: "help",
      message:
        'An RFQ starts from an approved purchase request, and there is none in this company yet. Say "Raise a purchase request"; once it is approved, ask me for the RFQ again.',
      links: [],
    };
  },
  fields: [
    recordField(
      "source",
      "From",
      "Which approved purchase request is it for? Type its code.",
      async (action, search) => (await approved(action, "request", search)).map(sourceChoice),
      { noun: "approved purchase request", sends: "source_id" },
    ),
    invitedField,
    dateField("document_date", "Date", "What is the RFQ date?"),
    dateField("due_date", "Quotes due", "By when should the quotes come in? Skip if there is no date.", {
      required: false,
    }),
    referenceField("Is there an external reference for it? Skip if none."),
    notesField,
  ],
  form: {
    schema: savePurchaseInputSchema,
    set: {
      ...commonSet,
      ...copiedLines,
      supplier_id: "None: an RFQ goes to the invited suppliers; the order names the one chosen.",
    },
  },
  async execute(action, values, key) {
    const source = await purchases(action).get(action.context, action.company, valueOf(values, "source")!);
    const input = savePurchaseInputSchema.parse({
      company_id: action.company,
      kind: "rfq",
      source_id: source.id,
      supplier_id: null,
      invited_supplier_ids: valueOf(values, "invited_supplier_ids")!.split(","),
      approver_id: source.request_approver_id ?? source.approver_id ?? null,
      currency: source.currency,
      document_date: valueOf(values, "document_date")!,
      ...(values.due_date ? { due_date: values.due_date.value } : {}),
      ...(values.reference ? { reference: values.reference.value } : {}),
      ...(values.notes ? { notes: values.notes.value } : {}),
      ...(source.discount_amount ? { discount_amount: source.discount_amount } : {}),
      ...(source.additional_charges?.length
        ? {
            additional_charges: source.additional_charges.map((charge) => ({
              ...charge,
              id: `charge-${randomUUID()}`,
              source_charge_id: charge.id,
            })),
          }
        : {}),
      lines: source.lines.map((line) => ({ ...line, id: `line-${randomUUID()}`, source_line_id: line.id ?? null })),
    });
    return (await purchases(action).save(action.context, null, input, key, randomUUID())).record;
  },
  readBack: draftReadBack("rfq"),
  expect: (values) => ({ source: valueOf(values, "source") ?? "", state: "draft" }),
  nextStep:
    "Next step: submit it for approval; it goes to the request's approver. Once approved, the purchase order is made from it for the supplier chosen.",
};

// Goods receipt from an approved order; supplier bill from an approved order or goods receipt.

function receivedOrBilled(side: Side): ActionDefinition {
  const kind: PurchaseKind = side;
  const noun = purchaseKinds[kind].noun;
  const fields: ActionField[] = [
    openSourceField(side),
    quantitiesField(side),
    ...(side === "bill"
      ? [
          referenceField("What is the supplier's invoice number? (Each supplier invoice is recorded once.)", true),
          dateField("bill_date", "Bill date", "What is the date on the supplier's invoice?", { notFuture: true }),
          {
            ...choiceField(
              "payment_term",
              "Payment term",
              "When is it due? Choose a payment term, or skip to use the supplier's usual terms.",
              async () => [
                ...billPaymentTerms.map((term) => ({ label: term.label, value: term.value })),
                { label: "On a date I give", value: "manual" },
              ],
              false,
            ),
            skipped: "The supplier's usual terms",
          },
          dateField("due_date", "Due date", "What is the due date?", {
            applies: (scope) => scope.values.payment_term?.value === "manual",
          }),
        ]
      : [
          dateField("document_date", "Date", "On what date were the goods received?", { notFuture: true }),
          referenceField("What is the supplier's delivery note number? Skip if none."),
        ]),
    notesField,
  ];
  return {
    id: `${purchaseKinds[kind].record}.create`,
    mode: "create",
    record: purchaseKinds[kind].record,
    noun,
    label: side === "receipt" ? "New goods receipt from an approved order" : "New supplier bill from an approved order",
    permissions: ["procurement.document.create", "procurement.document.read"],
    available: (sources) => Boolean(sources.purchases),
    fields,
    form: {
      schema: savePurchaseInputSchema,
      set: {
        ...commonSet,
        ...copiedLines,
        supplier_id: "The order's supplier.",
        invited_supplier_ids: "RFQs only.",
        ...(side === "bill"
          ? {
              document_date: "The bill date, as the screen keeps them together.",
              bill_date: "Asked: the supplier invoice's date.",
              payment_term: "Asked; Purchases works out the due date from it.",
            }
          : { due_date: "Not used on a goods receipt." }),
      },
    },
    notice:
      side === "receipt"
        ? "It records the delivery against the order; the stock is received through Stock once it is approved."
        : "Purchases checks the quantities against what was received, and the prices and tax against the order, when it is approved.",
    totals: (values: FieldValues) => {
      const meta = values.source?.meta;
      return meta ? [{ field: "Open on the source", value: meta.items ?? "—" }] : [];
    },
    async execute(action, values, key) {
      const source = await purchases(action).get(action.context, action.company, valueOf(values, "source")!);
      const { order, lines } = await openLines(action, source, side);
      const taken = takenLines(order, lines, side, values.quantities);
      const term = valueOf(values, "payment_term");
      const input = savePurchaseInputSchema.parse({
        company_id: action.company,
        kind,
        source_id: order.id,
        supplier_id: order.supplier_id,
        approver_id: order.request_approver_id ?? order.approver_id ?? null,
        currency: order.currency,
        ...(side === "bill"
          ? {
              document_date: valueOf(values, "bill_date")!,
              bill_date: valueOf(values, "bill_date")!,
              ...(term === "manual"
                ? { payment_term: null, due_date: valueOf(values, "due_date")! }
                : term
                  ? { payment_term: term }
                  : {}),
            }
          : { document_date: valueOf(values, "document_date")! }),
        ...(values.reference ? { reference: values.reference.value } : {}),
        ...(values.notes ? { notes: values.notes.value } : {}),
        ...taken,
      });
      return (await purchases(action).save(action.context, null, input, key, randomUUID())).record;
    },
    readBack: draftReadBack(kind),
    expect: () => ({ state: "draft" }),
    nextStep:
      side === "receipt"
        ? "Next step: submit it for approval; it goes to the request's approver. Once approved, its stock is received through Stock."
        : "Next step: submit it for approval; it goes to the request's approver. Once approved, its payable is posted through Finance and it can be paid.",
  };
}

export const goodsReceiptCreate = receivedOrBilled("receipt");
export const supplierBillCreate = receivedOrBilled("bill");

// Supplier payment (one supplier) and multi-vendor payment (two or more) of approved bills.

type Payment = "payment" | "multi_payment";
interface BillPick {
  id: string;
  code: string;
  supplier: string;
  supplier_name: string;
  currency: string;
  available: string;
}

/** Approved bills with something left to pay (net of payments already waiting). */
async function openBills(action: ActionContext, search: string): Promise<BillPick[]> {
  return (await approved(action, "bill", search, 50))
    .map((bill) => ({
      id: bill.id,
      code: bill.code,
      supplier: bill.supplier_id ?? "",
      supplier_name: bill.supplier_name ?? "",
      currency: bill.currency,
      available: purchaseAvailableAmount(bill),
    }))
    .filter((bill) => bill.available !== "0.00" && bill.supplier);
}

function billsField(kind: Payment): ActionField {
  return {
    key: "source",
    label: "Bills",
    prompt:
      kind === "payment"
        ? 'Which approved bills does it pay? Type their codes, such as "BILL-004, BILL-007" (one supplier\'s).'
        : 'Which approved bills does it pay? Type their codes, such as "BILL-004, BILL-012" (two or more suppliers).',
    required: true,
    sends: "allocations",
    alsoSends: ["supplier_id", "currency"],
    input: "text",
    async choices(action) {
      return (await openBills(action, "")).slice(0, 8).map((bill) => ({
        label: `${bill.code} · ${bill.supplier_name} · ${bill.currency} ${money(bill.available)} open`,
        value: bill.code,
      }));
    },
    async parse(text, action) {
      const codes = [
        ...new Set(
          text
            .split(/\s*(?:,|;|\band\b|\s)\s*/i)
            .map((entry) => entry.trim().toUpperCase())
            .filter((entry) => /^BILL-\d{3,10}$/.test(entry)),
        ),
      ];
      if (!codes.length) return { error: 'Type the bills by their codes, such as "BILL-004, BILL-007".' };
      const picks: BillPick[] = [];
      for (const code of codes) {
        const bill = await approvedByCode(action, "bill", code);
        if (!bill || bill.state !== "approved")
          return { error: `${code} isn't an approved supplier bill: only approved bills can be paid.` };
        const available = purchaseAvailableAmount(bill);
        if (available === "0.00")
          return { error: `${code} has nothing left to pay (it is paid, or a payment for it is already waiting).` };
        picks.push({
          id: bill.id,
          code: bill.code,
          supplier: bill.supplier_id ?? "",
          supplier_name: bill.supplier_name ?? "",
          currency: bill.currency,
          available,
        });
      }
      const currencies = new Set(picks.map((bill) => bill.currency));
      if (currencies.size > 1) return { error: "The bills must be in one currency: pay each currency separately." };
      const suppliers = new Set(picks.map((bill) => bill.supplier));
      if (kind === "payment" && suppliers.size > 1)
        return {
          error:
            'A supplier payment pays one supplier\'s bills. For bills from several suppliers, ask for "a multi-vendor payment".',
        };
      if (kind === "multi_payment" && suppliers.size < 2)
        return {
          error:
            'A multi-vendor payment pays bills from at least two suppliers. For one supplier\'s bills, ask for "a supplier payment".',
        };
      return {
        value: picks.map((bill) => bill.id).join(","),
        display: picks.map((bill) => `${bill.code} (${bill.supplier_name}, ${money(bill.available)})`).join(", "),
        meta: {
          bills: JSON.stringify(picks),
          currency: picks[0]!.currency,
          total: sum(picks.map((bill) => bill.available)),
        },
      };
    },
  };
}

const paymentModes = [
  { label: "Bank transfer", value: "bank_transfer" },
  { label: "Cheque", value: "cheque" },
  { label: "Online", value: "online" },
  { label: "Cash", value: "cash" },
  { label: "Standing order", value: "standing_order" },
  { label: "Card", value: "card" },
] as const;

/** Bank accounts in the bills' currency, from Purchases' own options. */
const bankField: ActionField = {
  ...recordField(
    "bank_account_id",
    "Paid from",
    "Which bank account is it paid from?",
    async (action, search, scope) => {
      const currency = scope.values.source?.meta?.currency;
      const wanted = search.toLowerCase();
      return ((await purchases(action).options(action.context, action.company)).bank_accounts ?? [])
        .filter((bank) => !currency || bank.currency === currency)
        .filter(
          (bank) =>
            !wanted || `${bank.account_name} ${bank.account_number_masked ?? ""}`.toLowerCase().includes(wanted),
        )
        .map((bank) => ({
          value: bank.id,
          code: bank.account_name,
          name: bank.account_name,
          label: `${bank.account_name}${bank.account_number_masked ? ` · ${bank.account_number_masked}` : ""} · ${bank.currency}`,
        }));
    },
    { noun: "bank account in the bills' currency", sends: "payment_details.bank_account_id" },
  ),
  required: true,
};

/** Each bill paid in full, or an amount spread over the bills in the order they were named. */
function allocations(bills: readonly BillPick[], amount: string | undefined) {
  let left = amount && amount !== "full" ? scaled(amount, 2) : undefined;
  return bills.flatMap((bill) => {
    const open = scaled(bill.available, 2);
    const paid = left === undefined ? open : left < open ? left : open;
    if (left !== undefined) left -= paid;
    return paid > 0n ? [{ bill_id: bill.id, amount: cents(paid), supplier: bill.supplier }] : [];
  });
}

const paidField: ActionField = {
  key: "amount",
  label: "Amount",
  prompt: "How much is paid? Skip to pay the bills in full.",
  required: false,
  skipped: "In full",
  input: "amount",
  async parse(text, _action, scope) {
    if (/^(?:(?:pay |paid )?in full|full|all|everything)$/i.test(text.trim()))
      return { value: "full", display: "In full" };
    const cleaned = text
      .trim()
      .replace(/^[a-z]{3}\s*/i, "")
      .replace(/(?<=\d),(?=\d{3}\b)/g, "");
    if (!/^\d+(?:\.\d{1,2})?$/.test(cleaned) || scaled(cleaned, 2) <= 0n)
      return { error: "Enter an amount such as 5000 or 1,250.50." };
    const total = scope.values.source?.meta?.total ?? "0";
    if (scaled(cleaned, 2) > scaled(total, 2)) return { error: `That is more than the bills' open ${money(total)}.` };
    return { value: cleaned, display: money(cleaned) };
  },
  sends: "allocations.amount",
};

function paymentCreate(kind: Payment): ActionDefinition {
  const noun = purchaseKinds[kind].noun;
  return {
    id: `${purchaseKinds[kind].record}.create`,
    mode: "create",
    record: purchaseKinds[kind].record,
    noun,
    label: kind === "payment" ? "New supplier payment of approved bills" : "New multi-vendor payment of approved bills",
    permissions: ["procurement.document.create", "procurement.document.read"],
    available: (sources) => Boolean(sources.purchases),
    async prepare(action) {
      if ((await openBills(action, "")).length) return undefined;
      return {
        status: "help",
        message:
          "A supplier payment pays approved supplier bills, and no approved bill in this company has anything left to pay.",
        links: [],
      };
    },
    fields: [
      billsField(kind),
      paidField,
      bankField,
      {
        ...choiceField(
          "mode",
          "Paid by",
          "How is it paid?",
          async () => paymentModes.map((mode) => ({ label: mode.label, value: mode.value })),
          false,
        ),
        skipped: "Bank transfer",
        sends: "payment_details.entries.mode",
      },
      dateField("document_date", "Date", "What is the payment date?"),
      {
        ...textField(
          "payment_reference",
          "Payment reference",
          "Is there a payment reference (a cheque or transfer number)? Skip if none.",
          savePurchaseInputSchema.shape.reference,
        ),
        sends: "payment_details.entries.reference",
        alsoSends: ["reference"],
      },
      {
        ...textField(
          "wht_rate",
          "Withholding tax",
          "What withholding tax rate applies, in percent? Skip if none.",
          z
            .string()
            .regex(/^\d{1,3}(\.\d{1,2})?$/)
            .refine((value) => Number(value) <= 100),
          { hint: "Enter a rate from 0 to 100, such as 4.5." },
        ),
        skipped: "None",
        sends: "payment_details.entries.wht_rate",
      },
      notesField,
    ],
    form: {
      schema: savePurchaseInputSchema,
      set: {
        company_id: "The company in use.",
        expected_version: "Only for changes to an existing document.",
        kind: `A ${noun}.`,
        approver_id: "Chosen when it is submitted for approval, as the payment screen does.",
        invited_supplier_ids: "RFQs only.",
        source_id: "None: a payment pays bills, not an order.",
        bill_date: "Supplier bills only.",
        payment_term: "Supplier bills only.",
        due_date: "Not used on a payment.",
        lines: "None: a payment pays bills.",
        discount_amount: "Not used on a payment.",
        additional_charges: "Not used on a payment.",
        "allocations.bill_id": "From the bills named.",
        "allocations.discount": "No settlement discount from the chat; Finance applies one when it posts.",
        "payment_details.bank_account_name": "Filled by Purchases from the bank account.",
        "payment_details.account_number_masked": "Filled by Purchases from the bank account.",
        "payment_details.fx_snapshot": "Computed by Purchases from the company's rates.",
        "payment_details.entries.supplier_id": "Each supplier of the bills.",
        "payment_details.entries.supplier_name": "Filled by Purchases.",
        "payment_details.entries.supplier_code": "Filled by Purchases.",
        "payment_details.entries.amount": "What is paid to each supplier, from the allocations.",
        "payment_details.entries.bank_account_id": "Each supplier uses the payment's bank account by default.",
        "payment_details.entries.bank_account_name": "Filled by Purchases for a supplier-specific bank account.",
        "payment_details.entries.account_number_masked": "Filled by Purchases for a supplier-specific bank account.",
        "payment_details.entries.payment_date": "Each supplier uses the payment date by default.",
        "payment_details.entries.wht_tax_definition_id": "Optional tax selection in Purchases; chat can enter a rate.",
        "payment_details.entries.additional_wht": "None from the chat (0.00).",
        "payment_details.entries.additional_wht_tax_definition_id": "Optional selection when additional withholding applies.",
        "payment_details.entries.mailing_address": "Filled by Purchases from the supplier.",
      },
    },
    notice:
      "Saving it reserves nothing yet: once approved, the bills are reserved for it, and the bank and the suppliers' balances change only when Finance posts it.",
    totals: (values: FieldValues) => {
      const meta = values.source?.meta;
      if (!meta) return [];
      const amount = valueOf(values, "amount");
      const paid = amount && amount !== "full" ? amount : (meta.total ?? "0");
      return [{ field: "Total paid", value: `${meta.currency ?? ""} ${money(paid)}`.trim() }];
    },
    async execute(action, values, key) {
      const bills = JSON.parse(values.source!.meta!.bills!) as BillPick[];
      const allocated = allocations(bills, valueOf(values, "amount"));
      const suppliers = [...new Set(allocated.map((item) => item.supplier))];
      const reference = valueOf(values, "payment_reference") ?? "";
      const input = savePurchaseInputSchema.parse({
        company_id: action.company,
        kind,
        supplier_id: kind === "payment" ? suppliers[0]! : null,
        currency: bills[0]!.currency,
        document_date: valueOf(values, "document_date")!,
        reference,
        ...(values.notes ? { notes: values.notes.value } : {}),
        allocations: allocated.map((item) => ({ bill_id: item.bill_id, amount: item.amount })),
        payment_details: {
          bank_account_id: valueOf(values, "bank_account_id")!,
          entries: suppliers.map((supplier) => ({
            supplier_id: supplier,
            amount: cents(
              allocated
                .filter((item) => item.supplier === supplier)
                .reduce((total, item) => total + scaled(item.amount, 2), 0n),
            ),
            mode: valueOf(values, "mode") ?? "bank_transfer",
            reference,
            wht_rate: valueOf(values, "wht_rate") ?? "0",
            additional_wht: "0.00",
          })),
        },
      });
      return (await purchases(action).save(action.context, null, input, key, randomUUID())).record;
    },
    readBack: draftReadBack(kind),
    expect: (values) => ({
      allocations: String(
        allocations(JSON.parse(values.source!.meta!.bills!) as BillPick[], valueOf(values, "amount")).length,
      ),
      state: "draft",
    }),
    nextStep:
      "Next step: submit it for approval (I ask who should approve it). Once approved, Finance prepares and posts the bank payment.",
  };
}

export const supplierPaymentCreate = paymentCreate("payment");
export const multiVendorPaymentCreate = paymentCreate("multi_payment");

export const purchaseMoveActions: readonly ActionDefinition[] = [
  rfqCreate,
  goodsReceiptCreate,
  supplierBillCreate,
  supplierPaymentCreate,
  multiVendorPaymentCreate,
];
