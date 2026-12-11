import { subledgerActionSchema, subledgerOperationRequestSchema } from "@nexora/contracts";
import { z } from "zod";
import type { CustomerCredit, SubledgerOperationSummary } from "../../finance/subledger/assistant-reads.js";
import {
  amountField,
  companyToday,
  dateField,
  money,
  readableDate,
  recordField,
  textField,
  valueOf,
  type ActionContext,
  type ActionDefinition,
  type ActionField,
  type ActionTarget,
  type FieldScope,
  type FieldValues,
  type ReadBack,
  type RecordChoice,
} from "./fields.js";

/**
 * Finance's receivable and payable operations (assistant plan, Phase A, A5), saved exactly as
 * Finance › Multi-currency saves them:
 * - a customer offset (OFF-…): an open credit note or advance applied to the same customer's invoice;
 * - an FX revaluation (FXR-…): a foreign currency's open receivables or payables revalued at the
 *   rate on a date, with the unrealized gain or loss Finance works out;
 * - a reversal (REV-…) of a posted customer receipt, offset or revaluation.
 * Each is a draft until it is submitted, approved by another user and posted (Finance's
 * maker-checker rule), every step confirmed on its own. Supplier offsets, one party's revaluation,
 * dimensions and anything made from a Sales or Purchases document stay on their screens.
 */

type Subledger = NonNullable<ActionContext["sources"]["subledger"]>;
const subledger = (action: ActionContext) => action.sources.subledger as Required<Subledger>;

// ——— exact decimal arithmetic (amounts to 8 places, as Finance stores them) ———
const scale = 10n ** 8n;
const units = (value: string) => {
  const negative = value.trim().startsWith("-");
  const [whole, fraction = ""] = value.trim().replace(/^-/, "").split(".");
  const amount = BigInt(whole || "0") * scale + BigInt((fraction + "00000000").slice(0, 8));
  return negative ? -amount : amount;
};
const text = (amount: bigint) => {
  const sign = amount < 0n ? "-" : "";
  const absolute = amount < 0n ? -amount : amount;
  const fraction = (absolute % scale).toString().padStart(8, "0").replace(/0+$/, "");
  return `${sign}${absolute / scale}${fraction ? `.${fraction}` : ""}`;
};
const smaller = (a: string, b: string) => (units(a) <= units(b) ? a : b);
const list = (names: readonly string[]) =>
  names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
const has = (action: ActionContext, permission: string) => action.context.actor.permissions.includes(permission);
const signed = (amount: string, currency: string) =>
  units(amount) < 0n
    ? `a loss of ${currency} ${money(amount.replace(/^-/, ""))}`
    : `a gain of ${currency} ${money(amount)}`;

// ——— reading operations ———

type Operation = SubledgerOperationSummary;
const stateNames: Record<string, string> = {
  draft: "Draft",
  submitted: "Waiting for approval",
  approved: "Approved, not posted",
  rejected: "Rejected",
  posted: "Posted",
};
const typeNames: Record<string, string> = {
  offset: "offset",
  revaluation: "FX revaluation",
  reversal: "reversal",
  settlement: "customer receipt",
  purchase_payment: "supplier payment",
  recognition: "invoice or credit",
};
const sideNames = { receivable: "receivables", payable: "payables" } as const;
/** What an operation is, in a few words ("SCN-001 against INV-011", "USD receivables", "reverses OFF-060"). */
export function operationSummary(operation: Operation) {
  if (operation.type === "offset") {
    // The credits (credit notes, advances) applied, whatever order they were allocated in; the rest are invoices.
    const isCredit = (item: Operation["allocations"][number]) => item.kind === "credit_note" || item.kind === "advance";
    const credits = operation.allocations.filter(isCredit);
    const invoices = operation.allocations.filter((item) => !isCredit(item));
    const name = (item: Operation["allocations"][number]) => item.document ?? item.code;
    const first = credits[0] ?? operation.allocations[0];
    if (!first) return "offset";
    const applied = credits.length ? credits.reduce((sum, item) => sum + units(item.amount), 0n) : units(first.amount);
    return credits.length && invoices.length
      ? `${list(credits.map(name))} against ${list(invoices.map(name))}, ${first.currency ?? ""} ${money(text(applied))}`
      : `${list(operation.allocations.map(name))}, ${first.currency ?? ""} ${money(text(applied))}`;
  }
  if (operation.type === "revaluation") {
    const what = `${operation.currency ?? ""} ${operation.side ? sideNames[operation.side] : ""}`.trim();
    return operation.unrealized_gain && operation.base_currency
      ? `${what}, ${signed(operation.unrealized_gain, operation.base_currency)}`
      : what;
  }
  if (operation.type === "reversal") return `reverses ${operation.original_code ?? "an operation"}`;
  if (operation.type === "settlement" && operation.amount)
    return `${operation.currency ?? ""} ${money(operation.amount)} received`.trim();
  return typeNames[operation.type] ?? operation.type;
}
const partyOf = (operation: Operation) =>
  operation.party_name ? `${operation.party_code ? `${operation.party_code} · ` : ""}${operation.party_name}` : "";

async function findOperation(action: ActionContext, identifier: string): Promise<Operation | undefined> {
  const found = await subledger(action).assistantOperations(action.context, action.company, {
    identifier: identifier.trim(),
    limit: 2,
  });
  return found.items.length === 1 ? found.items[0] : undefined;
}

/** Who else may approve what this user made, in words ("A or B"). */
async function approverNames(action: ActionContext, maker: string) {
  const people = await subledger(action).assistantApprovers(action.context, action.company, maker);
  return people.length
    ? list(people.slice(0, 4).map((person) => person.name)) + (people.length > 4 ? " or others" : "")
    : "";
}

type Step = "submit" | "approve" | "reject" | "post";
/** The kinds the chat takes through Finance's steps (receipts have their own, Phase S). */
const stepped = ["offset", "revaluation", "reversal"];
/** The steps the current user may take on it now, by Finance's rules. */
export function operationSteps(operation: Operation, action: ActionContext): Step[] {
  if (!stepped.includes(operation.type)) return [];
  const mine = operation.maker_id === action.context.actor.userId;
  const steps: Step[] = [];
  if (["draft", "rejected"].includes(operation.state) && mine && has(action, "finance.subledger.manage"))
    steps.push("submit");
  if (operation.state === "submitted" && !mine && has(action, "finance.subledger.approve")) steps.push("approve");
  if (["submitted", "approved"].includes(operation.state) && !mine && has(action, "finance.subledger.approve"))
    steps.push("reject");
  if (operation.state === "approved" && has(action, "finance.subledger.post")) steps.push("post");
  return steps;
}

async function operationReadBack(action: ActionContext, id: string): Promise<ReadBack | undefined> {
  const operation = await findOperation(action, id);
  if (!operation) return undefined;
  const state = stateNames[operation.state] ?? operation.state;
  const what = operationSummary(operation);
  let note: string | undefined;
  if (operation.state === "submitted") {
    const names =
      operation.maker_id === action.context.actor.userId ? await approverNames(action, operation.maker_id) : "";
    note = names
      ? `It is waiting for approval by another user with Finance approval: ${names}.`
      : "It is waiting for an independent approver with Finance approval.";
  } else if (operation.state === "approved")
    note = `Approved by ${operation.approver_name ?? "an independent approver"}; it reaches the ledger once it is posted.`;
  else if (operation.state === "posted")
    note =
      operation.type === "reversal"
        ? `It is in the ledger: ${operation.original_code ?? "the original"} is reversed.`
        : operation.type === "revaluation"
          ? `It is in the ledger: the open ${operation.currency} ${operation.side ? sideNames[operation.side] : "balances"} are carried at the new rate.`
          : "It is in the ledger.";
  const party = partyOf(operation);
  return {
    name: `(${state.toLowerCase()}, ${what})`,
    evidence: {
      source: "subledger-operation",
      record_id: operation.id,
      label: operation.code,
      detail: [
        state,
        typeNames[operation.type] ?? operation.type,
        what,
        party,
        readableDate(operation.date),
        `made by ${operation.maker_name}`,
      ]
        .filter(Boolean)
        .join(" · ")
        .slice(0, 500),
    },
    facts: {
      state: operation.state,
      type: operation.type,
      ...(operation.original_code ? { original: operation.original_code } : {}),
      ...(operation.type === "offset" && operation.allocations[0] ? { amount: operation.allocations[0].amount } : {}),
      ...(operation.currency ? { currency: operation.currency } : {}),
      allowed: operationSteps(operation, action).join(","),
    },
    ...(note ? { note } : {}),
  };
}

const referenceField = textField(
  "reference",
  "Reference",
  "Any reference with it? Skip if none.",
  z.string().trim().min(1).max(160),
  { skipped: "None", hint: "Keep the reference to 160 characters." },
);
const reasonText = z.string().trim().min(3).max(500);
const notesField = (skipped: string) =>
  textField("reason", "Reason", `Why is it being made? Skip for "${skipped}".`, reasonText, {
    skipped,
    hint: "Give a reason of 3 to 500 characters.",
  });
const draftNotice =
  "It is saved as a draft: nothing reaches the ledger until it is submitted, approved by another user with Finance approval, and posted.";
const nextStep =
  "Next step: submit it for approval. Another user with Finance approval approves it, then it is posted.";

// ——— customer offset: a credit note or advance applied to an invoice ———

/** Open customer credits (credit notes and advances), the oldest first. */
async function credits(action: ActionContext, party: string | null): Promise<CustomerCredit[]> {
  return (await subledger(action).assistantCustomerCredits(action.context, action.company, party, 200)).items;
}
const creditName = (credit: CustomerCredit) => credit.document ?? credit.code;
const creditLabel = (credit: CustomerCredit) =>
  `${creditName(credit)} · ${credit.kind === "advance" ? "advance" : "credit note"} · ${credit.currency} ${money(credit.available)} to apply`;
const creditCode = /^(?:scn|arc|ara)-\d{3,}$/i;

/** Customers with an open credit to apply. */
async function creditCustomers(action: ActionContext, search: string): Promise<RecordChoice[]> {
  const wanted = search.trim().toLowerCase();
  const seen = new Map<string, RecordChoice>();
  for (const credit of await credits(action, null)) {
    if (seen.has(credit.party_id)) continue;
    const code = credit.customer_code ?? credit.party_id;
    const name = credit.customer_name ?? code;
    seen.set(credit.party_id, { value: credit.party_id, code, name, label: `${code} · ${name}` });
  }
  return [...seen.values()].filter(
    (choice) => !wanted || choice.code.toLowerCase().includes(wanted) || choice.name.toLowerCase().includes(wanted),
  );
}

/** The customer, by code or name, or by the credit to apply ("apply SCN-004 to INV-011"). */
const customerField: ActionField = (() => {
  const base = recordField("customer_id", "Customer", "Which customer's credit is it?", creditCustomers, {
    noun: "customer with a credit to apply",
    sends: "party_id",
  });
  return {
    ...base,
    async parse(answer, action, scope) {
      if (creditCode.test(answer.trim())) {
        const credit = (await credits(action, null)).find((item) =>
          [item.code, item.document].some((code) => code?.toUpperCase() === answer.trim().toUpperCase()),
        );
        if (!credit) return { error: `${answer.trim().toUpperCase()} isn't an open customer credit to apply.` };
        return {
          value: credit.party_id,
          display: [credit.customer_code, credit.customer_name].filter(Boolean).join(" · "),
        };
      }
      const parsed = await base.parse(answer, action, scope);
      if ("error" in parsed && !(await creditCustomers(action, "")).length)
        return { error: "No customer has an open credit note or advance to apply right now." };
      return parsed;
    },
  };
})();

async function customerCredits(action: ActionContext, scope: FieldScope) {
  const date = await dateOf(action, scope);
  return (await credits(action, scope.values.customer_id!.value)).filter((credit) => credit.date <= date);
}
const creditField: ActionField = {
  key: "credit",
  label: "Credit to apply",
  prompt: "Which credit note or advance is applied?",
  required: true,
  sends: "allocations.item_id",
  input: "choice",
  async choices(action, scope) {
    return (await customerCredits(action, scope))
      .slice(0, 6)
      .map((credit) => ({ label: creditLabel(credit), value: creditName(credit) }));
  },
  async parse(answer, action, scope) {
    const open = await customerCredits(action, scope);
    const customer = scope.values.customer_id!.display;
    if (!open.length)
      return {
        error: `${customer} has no open credit note or advance dated on or before ${readableDate(await dateOf(action, scope))}.`,
      };
    const wanted = (answer.includes(" · ") ? answer.split(" · ")[0]! : answer).trim().toUpperCase();
    const credit =
      open.find((item) => [item.code, item.document].some((code) => code?.toUpperCase() === wanted)) ??
      (open.length === 1 && /^(?:it|that|the credit|yes)$/i.test(wanted) ? open[0] : undefined);
    if (!credit)
      return {
        error: `${wanted} isn't an open credit of ${customer}. Its open credits are ${list(open.slice(0, 6).map(creditName))}.`,
      };
    return {
      value: credit.id,
      display: creditLabel(credit),
      meta: { code: creditName(credit), currency: credit.currency, available: credit.available, date: credit.date },
    };
  },
};

interface OpenInvoice {
  id: string;
  code: string;
  currency: string;
  owed: string;
  due: string;
  date: string;
}
/** The offset date, or today while it isn't asked yet (the request may name the credit and invoice first). */
const dateOf = async (action: ActionContext, scope: FieldScope) =>
  scope.values.date?.value ?? (await companyToday(action));
async function customerInvoices(action: ActionContext, scope: FieldScope): Promise<OpenInvoice[]> {
  const currency = scope.values.credit?.meta?.currency;
  const { items } = await subledger(action).assistantReceiptOptions(
    action.context,
    action.company,
    scope.values.customer_id!.value,
    await dateOf(action, scope),
  );
  return items
    .filter((item) => item.kind === "invoice" && units(item.outstanding) > 0n && item.currency === currency)
    .map((item) => ({
      id: item.id,
      code: item.document_code ?? item.code,
      currency: item.currency,
      owed: item.outstanding,
      due: item.due_date,
      date: item.date,
    }))
    .sort((a, b) => a.due.localeCompare(b.due) || a.code.localeCompare(b.code));
}
const invoiceLabel = (item: OpenInvoice) =>
  `${item.code} · ${item.currency} ${money(item.owed)} owed · due ${readableDate(item.due)}`;
const invoiceField: ActionField = {
  key: "invoice",
  label: "Invoice",
  prompt: "Which invoice is it applied to?",
  sends: "allocations.item_id",
  required: true,
  input: "choice",
  async choices(action, scope) {
    return (await customerInvoices(action, scope))
      .slice(0, 6)
      .map((item) => ({ label: invoiceLabel(item), value: item.code }));
  },
  async parse(answer, action, scope) {
    const open = await customerInvoices(action, scope);
    const customer = scope.values.customer_id!.display;
    const currency = scope.values.credit?.meta?.currency ?? "";
    if (!open.length)
      return {
        error: `${customer} has no open invoice in ${currency} on ${readableDate(await dateOf(action, scope))} to apply the credit to.`,
      };
    const wanted = (answer.includes(" · ") ? answer.split(" · ")[0]! : answer).trim().toUpperCase();
    const invoice = open.find((item) => item.code.toUpperCase() === wanted);
    if (!invoice)
      return {
        error: `${wanted} isn't an open ${currency} invoice of ${customer}. Its open invoices are ${list(open.slice(0, 6).map((item) => item.code))}${open.length > 6 ? " and more" : ""}.`,
      };
    return {
      value: invoice.id,
      display: invoiceLabel(invoice),
      meta: { code: invoice.code, owed: invoice.owed, date: invoice.date },
    };
  },
};

const amountSchema = z.string().regex(/^(0|[1-9]\d{0,29})(\.\d{1,8})?$/);
/** The most that can be applied: the smaller of the credit and what the invoice owes. */
const most = (values: FieldValues) => smaller(values.credit?.meta?.available ?? "0", values.invoice?.meta?.owed ?? "0");
const applied = (values: FieldValues) => valueOf(values, "amount") ?? most(values);
const offsetAmountField: ActionField = {
  ...amountField(
    "amount",
    "Amount",
    "How much is applied? Skip to apply as much as the credit and invoice allow.",
    amountSchema,
    {
      required: false,
      suggest: async (_action, scope) => {
        const currency = scope.values.credit?.meta?.currency ?? "";
        const amount = most(scope.values);
        return units(amount) > 0n ? [{ label: `${currency} ${money(amount)}`, value: amount }] : [];
      },
    },
  ),
  sends: "allocations.amount",
  skipped: "As much as possible",
};
const offsetReason = (values: FieldValues) =>
  `Apply ${values.credit?.meta?.code ?? "the credit"} to ${values.invoice?.meta?.code ?? "the invoice"}`;

const offsetCreate: ActionDefinition = {
  id: "customer-offset.create",
  mode: "create",
  record: "subledger-operation",
  noun: "customer offset",
  label: "New customer offset",
  permissions: ["finance.subledger.manage", "finance.subledger.read"],
  available: (sources) =>
    Boolean(
      sources.subledger?.create &&
      sources.subledger.assistantCustomerCredits &&
      sources.subledger.assistantReceiptOptions &&
      sources.subledger.assistantOperations,
    ),
  async prepare(action) {
    if ((await credits(action, null)).length) return undefined;
    return {
      status: "help",
      message:
        "No customer has an open credit note or advance to apply to an invoice right now, so there is nothing to offset. A credit note is made from a sales invoice in Sales › Credit notes.",
      links: [],
    };
  },
  fields: [
    customerField,
    dateField("date", "Date", "What is the offset date?", { notFuture: true }),
    creditField,
    invoiceField,
    offsetAmountField,
    referenceField,
    notesField("Apply the credit to the invoice"),
  ],
  form: {
    schema: subledgerOperationRequestSchema,
    variant: "offset",
    set: {
      company_id: "The company in use.",
      type: "offset: a customer's credit applied to their invoice.",
      side: "receivable: the customer's side (supplier offsets stay on Finance › Multi-currency).",
      dimensions:
        "Not asked: Finance carries the items' own dimensions; any other is set on the Multi-currency screen.",
    },
  },
  problem(values) {
    const amount = valueOf(values, "amount");
    const currency = values.credit?.meta?.currency ?? "";
    const date = valueOf(values, "date");
    for (const item of [values.credit?.meta, values.invoice?.meta])
      if (date && item?.date && item.date > date)
        return `${item.code} is dated ${readableDate(item.date)}, after the offset date: date the offset on or after it.`;
    if (amount !== undefined && units(amount) <= 0n) return "The amount applied must be more than zero.";
    const available = values.credit?.meta?.available;
    if (amount !== undefined && available && units(amount) > units(available))
      return `That is more than the ${currency} ${money(available)} left on ${values.credit!.meta!.code}.`;
    const owed = values.invoice?.meta?.owed;
    if (amount !== undefined && owed && units(amount) > units(owed))
      return `That is more than the ${currency} ${money(owed)} owed on ${values.invoice!.meta!.code}.`;
    return undefined;
  },
  totals(values) {
    const currency = values.credit?.meta?.currency ?? "";
    const amount = applied(values);
    const owed = values.invoice?.meta?.owed ?? "0";
    const available = values.credit?.meta?.available ?? "0";
    return [
      { field: "Applied", value: `${currency} ${money(amount)}` },
      {
        field: `${values.invoice?.meta?.code ?? "Invoice"} still owes`,
        value: `${currency} ${money(text(units(owed) - units(amount)))}`,
      },
      {
        field: `${values.credit?.meta?.code ?? "Credit"} left to apply`,
        value: `${currency} ${money(text(units(available) - units(amount)))}`,
      },
    ];
  },
  notice: draftNotice,
  async execute(action, values, key) {
    const amount = applied(values);
    const input = subledgerOperationRequestSchema.parse({
      type: "offset",
      side: "receivable",
      company_id: action.company,
      party_id: valueOf(values, "customer_id")!,
      date: valueOf(values, "date")!,
      reference: valueOf(values, "reference") ?? "",
      reason: valueOf(values, "reason") ?? offsetReason(values),
      allocations: [
        { item_id: valueOf(values, "credit")!, amount },
        { item_id: valueOf(values, "invoice")!, amount },
      ],
    });
    return { id: (await subledger(action).create(action.context, input, key)).id };
  },
  readBack: operationReadBack,
  expect: (values) => ({ state: "draft", type: "offset", amount: applied(values) }),
  nextStep,
};

// ——— FX revaluation: a foreign currency's open receivables or payables at the rate on a date ———

interface OpenBalance {
  currency: string;
  items: number;
  outstanding: string;
  carrying: string;
  base: string;
}
/** Foreign-currency open balances on a side today (the base currency needs no revaluation). */
async function foreignBalances(action: ActionContext, side: "receivable" | "payable"): Promise<OpenBalance[]> {
  const totals = await subledger(action).ageingTotals(action.context, action.company, side, await companyToday(action));
  return totals.currencies
    .filter((row) => row.currency !== totals.baseCurrency && units(row.outstanding) !== 0n)
    .map((row) => ({
      currency: row.currency,
      items: row.items,
      outstanding: row.outstanding,
      carrying: row.carrying,
      base: totals.baseCurrency,
    }));
}
const sideField: ActionField = {
  key: "side",
  label: "Side",
  prompt: "Revalue receivables (what customers owe) or payables (what is owed to suppliers)?",
  required: true,
  input: "choice",
  async choices(action) {
    const sides: ("receivable" | "payable")[] = [];
    for (const side of ["receivable", "payable"] as const)
      if ((await foreignBalances(action, side)).length) sides.push(side);
    return sides.map((side) => ({ label: side === "receivable" ? "Receivables" : "Payables", value: side }));
  },
  async parse(answer, action) {
    const wanted = answer.trim().toLowerCase();
    const side = /^(?:receivables?|ar|accounts? receivable|customers?|debtors?)$/.test(wanted)
      ? "receivable"
      : /^(?:payables?|ap|accounts? payable|suppliers?|vendors?|creditors?)$/.test(wanted)
        ? "payable"
        : undefined;
    if (!side) return { error: "Choose Receivables or Payables." };
    if (!(await foreignBalances(action, side)).length)
      return {
        error: `There are no open ${sideNames[side]} in a foreign currency to revalue: every open ${side} item is in the base currency.`,
      };
    return { value: side, display: side === "receivable" ? "Receivables" : "Payables" };
  },
};
const sideOf = (values: FieldValues) => (valueOf(values, "side") ?? "receivable") as "receivable" | "payable";
const currencyField: ActionField = {
  key: "currency",
  label: "Currency",
  prompt: "Which currency is revalued?",
  required: true,
  input: "choice",
  async choices(action, scope) {
    return (await foreignBalances(action, sideOf(scope.values))).map((row) => ({
      label: row.currency,
      value: row.currency,
    }));
  },
  async parse(answer, action, scope) {
    const wanted = answer.trim().toUpperCase();
    const open = await foreignBalances(action, sideOf(scope.values));
    const row = open.find((item) => item.currency === wanted);
    if (!row)
      return {
        error: open.length
          ? `There are no open ${wanted} ${sideNames[sideOf(scope.values)]} to revalue. Choose ${list(open.map((item) => item.currency))}.`
          : `There are no open ${sideNames[sideOf(scope.values)]} in a foreign currency to revalue.`,
      };
    return {
      value: row.currency,
      display: row.currency,
      meta: {
        items: String(row.items),
        outstanding: row.outstanding,
        carrying: row.carrying,
        base: row.base,
      },
    };
  },
};
const revaluationReason = (values: FieldValues) =>
  `FX revaluation of ${valueOf(values, "currency") ?? ""} ${sideNames[sideOf(values)]} as of ${readableDate(valueOf(values, "date") ?? "")}`.replace(
    /\s+/g,
    " ",
  );

const revaluationCreate: ActionDefinition = {
  id: "fx-revaluation.create",
  mode: "create",
  record: "subledger-operation",
  noun: "FX revaluation",
  label: "New FX revaluation",
  permissions: ["finance.subledger.manage", "finance.subledger.read"],
  available: (sources) =>
    Boolean(sources.subledger?.create && sources.subledger.ageingTotals && sources.subledger.assistantOperations),
  async prepare(action) {
    if ((await foreignBalances(action, "receivable")).length || (await foreignBalances(action, "payable")).length)
      return undefined;
    return {
      status: "help",
      message:
        'There are no open receivables or payables in a foreign currency, so there is nothing to revalue. Bank balances in a foreign currency are revalued as a bank revaluation: ask "revalue USD bank balances".',
      links: [],
    };
  },
  fields: [
    sideField,
    currencyField,
    dateField("date", "Date", "As of which date is it revalued? Finance uses the rate on that date.", {
      notFuture: true,
    }),
    referenceField,
    notesField("FX revaluation of the currency's open balances"),
  ],
  form: {
    schema: subledgerOperationRequestSchema,
    variant: "revaluation",
    set: {
      company_id: "The company in use.",
      type: "revaluation: open foreign-currency items carried at the rate on the date.",
      party_id:
        "Not asked: every party's open items in the currency are revalued; one party's stays on Finance › Multi-currency.",
      dimensions:
        "Not asked: Finance carries the items' own dimensions; any other is set on the Multi-currency screen.",
    },
  },
  totals(values) {
    const meta = values.currency?.meta;
    if (!meta) return [];
    const currency = valueOf(values, "currency")!;
    return [
      {
        field: `Open ${currency} ${sideNames[sideOf(values)]} today`,
        value: `${currency} ${money(meta.outstanding!.replace(/^-/, ""))} on ${meta.items} item${meta.items === "1" ? "" : "s"}`,
      },
      { field: "Carried at", value: `${meta.base} ${money(meta.carrying!.replace(/^-/, ""))}` },
    ];
  },
  notice: `${draftNotice} Finance works out the gain or loss at the rate on the date when it is saved, and refuses it if nothing needs adjusting.`,
  async execute(action, values, key) {
    const input = subledgerOperationRequestSchema.parse({
      type: "revaluation",
      side: sideOf(values),
      currency: valueOf(values, "currency")!,
      company_id: action.company,
      date: valueOf(values, "date")!,
      reference: valueOf(values, "reference") ?? "",
      reason: valueOf(values, "reason") ?? revaluationReason(values),
    });
    return { id: (await subledger(action).create(action.context, input, key)).id };
  },
  readBack: operationReadBack,
  expect: (values) => ({ state: "draft", type: "revaluation", currency: valueOf(values, "currency")! }),
  nextStep,
};

// ——— steps on a saved operation: submit → approve (or reject) → post ———

const optionalReason = (prompt: string): ActionField => ({
  ...textField("reason", "Reason", prompt, z.string().trim().max(500), {
    hint: "Keep the note to 500 characters.",
  }),
  skipped: "None given",
});
const requiredReason = (prompt: string): ActionField =>
  textField("reason", "Reason", prompt, reasonText, { required: true, hint: "Give a reason of 3 to 500 characters." });
const defaultReasons: Record<Step, string> = {
  submit: "Submitted for approval from the Nexora assistant.",
  approve: "Approved from the Nexora assistant.",
  reject: "Rejected from the Nexora assistant.",
  post: "Posted from the Nexora assistant.",
};
const outcomes: Record<Step, string> = { submit: "submitted", approve: "approved", reject: "rejected", post: "posted" };
const permissionOf: Record<Step, string> = {
  submit: "finance.subledger.manage",
  approve: "finance.subledger.approve",
  reject: "finance.subledger.approve",
  post: "finance.subledger.post",
};

function operationTarget(operation: Operation): ActionTarget {
  const party = partyOf(operation);
  return {
    id: operation.id,
    code: operation.code,
    name: "",
    version: operation.version,
    state: operation.state,
    record: operation,
    values: {},
    facts: [
      { field: "Operation", value: `${operation.code} · ${typeNames[operation.type] ?? operation.type}` },
      { field: "What", value: operationSummary(operation) },
      ...(party ? [{ field: "Party", value: party }] : []),
      { field: "Date", value: readableDate(operation.date) },
      ...(operation.reference ? [{ field: "Reference", value: operation.reference }] : []),
      { field: "Status", value: stateNames[operation.state] ?? operation.state },
      { field: "Made by", value: operation.maker_name },
      ...(operation.approver_name ? [{ field: "Approved by", value: operation.approver_name }] : []),
    ],
  };
}
const missing = (identifier: string) =>
  `I couldn't find a Finance operation "${identifier.trim()}". Name it by its code, such as OFF-061, FXR-001 or REV-001; ask "list offsets" to find one.`;

function operationStep(
  step: Step,
  options: {
    label: string;
    done: string;
    verbs: readonly string[];
    from: readonly string[];
    field: ActionField;
    notice: string;
  },
): ActionDefinition {
  return {
    id: `subledger-operation.${step}`,
    mode: "step",
    record: "subledger-operation",
    noun: "operation",
    label: options.label,
    done: options.done,
    verbs: options.verbs,
    from: options.from,
    example: "OFF-061",
    permissions: ["finance.subledger.read", permissionOf[step]],
    available: (sources) => Boolean(sources.subledger?.action && sources.subledger.assistantOperations),
    fields: [options.field],
    offer: (facts) => (facts.allowed ?? "").split(",").includes(step),
    notice: options.notice,
    async load(action, identifier) {
      const operation = await findOperation(action, identifier);
      return operation ? operationTarget(operation) : undefined;
    },
    missing,
    stateLabel: (state) => `is ${(stateNames[state] ?? state).toLowerCase()}`,
    async ready(action, target) {
      const operation = target.record as Operation;
      if (!stepped.includes(operation.type))
        return operation.type === "settlement"
          ? `${operation.code} is a customer receipt: ask "${step} customer receipt ${operation.code}".`
          : `${operation.code} is a ${typeNames[operation.type] ?? operation.type} made from a Sales or Purchases document: it is ${outcomes[step]} there.`;
      const mine = operation.maker_id === action.context.actor.userId;
      if (step === "submit" && !mine)
        return `Only ${operation.maker_name}, who made ${operation.code}, can submit it (Finance's rule).`;
      if ((step === "approve" || step === "reject") && mine) {
        const names = await approverNames(action, operation.maker_id);
        return `You made ${operation.code}, so another user with Finance approval must ${step} it${names ? `: ${names}` : ""} (Finance's maker-checker rule).`;
      }
      return undefined;
    },
    async preview(action) {
      if (step !== "submit") return {};
      const names = await approverNames(action, action.context.actor.userId);
      return names
        ? { rows: [{ field: "Can approve it", value: names }] }
        : {
            problem:
              "Nobody else in this company has Finance approval (finance.subledger.approve), so it couldn't be approved once submitted. Ask an administrator to give someone that permission first.",
          };
    },
    async execute(action, values, key, target) {
      const operation = target!.record as Operation;
      await subledger(action).action(
        action.context,
        operation.id,
        subledgerActionSchema.parse({
          company_id: action.company,
          expected_version: operation.version,
          action: step,
          reason: valueOf(values, "reason")?.trim() || defaultReasons[step],
        }),
        key,
      );
      return { id: operation.id };
    },
    readBack: operationReadBack,
    expect: () => ({ state: outcomes[step] }),
  };
}

// ——— reversal: a posted receipt, offset or revaluation undone by a compensating operation ———

/** What the chat reverses: a posted customer receipt, offset or revaluation. */
const reversible = ["settlement", "offset", "revaluation"];
const reverseStep: ActionDefinition = {
  id: "subledger-operation.reverse",
  mode: "step",
  record: "subledger-operation",
  noun: "reversal",
  label: "Reverse",
  done: "Drafted",
  verbs: ["reverse"],
  from: ["posted"],
  example: "OFF-060",
  manual: true,
  fresh: true,
  permissions: ["finance.subledger.read", "finance.subledger.manage"],
  available: (sources) => Boolean(sources.subledger?.create && sources.subledger.assistantOperations),
  fields: [
    dateField("date", "Date", "What is the reversal date?", { notFuture: true }),
    requiredReason("Why is it being reversed?"),
  ],
  notice:
    "The reversal is saved as a draft (REV-…) that undoes it in the ledger once it is submitted, approved by another user with Finance approval, and posted. The original stays as it is.",
  async load(action, identifier) {
    const operation = await findOperation(action, identifier);
    return operation ? operationTarget(operation) : undefined;
  },
  missing,
  stateLabel: (state) => `is ${(stateNames[state] ?? state).toLowerCase()}`,
  async ready(_action, target) {
    const operation = target.record as Operation;
    if (operation.type === "reversal")
      return `${operation.code} is itself a reversal (of ${operation.original_code ?? "another operation"}), so it can't be reversed.`;
    if (operation.from_document || !reversible.includes(operation.type) || operation.type === "purchase_payment")
      return `${operation.code} was made from a Sales or Purchases document, so it is undone there (a credit note, return or cancelled payment), not by a Finance reversal.`;
    if (operation.reversal_code && operation.reversal_state === "posted")
      return `${operation.code} is already reversed by ${operation.reversal_code}.`;
    if (operation.reversal_code)
      return `${operation.reversal_code} already reverses ${operation.code} and is ${(stateNames[operation.reversal_state ?? ""] ?? "").toLowerCase()}: ask "continue ${operation.reversal_code}" to carry on with it.`;
    return undefined;
  },
  problem(values, target) {
    const operation = target?.record as Operation | undefined;
    const date = valueOf(values, "date");
    if (operation && date && date < operation.date)
      return `The reversal can't be dated before ${operation.code} itself (${readableDate(operation.date)}).`;
    return undefined;
  },
  async execute(action, values, key, target) {
    const operation = target!.record as Operation;
    const input = subledgerOperationRequestSchema.parse({
      type: "reversal",
      company_id: action.company,
      operation_id: operation.id,
      date: valueOf(values, "date")!,
      reference: operation.code,
      reason: valueOf(values, "reason")!,
    });
    return { id: (await subledger(action).create(action.context, input, key)).id };
  },
  readBack: operationReadBack,
  expect: (_values, target) => ({ state: "draft", type: "reversal", original: target!.code }),
  nextStep,
};

export const subledgerOperationActions: readonly ActionDefinition[] = [
  offsetCreate,
  revaluationCreate,
  operationStep("submit", {
    label: "Submit for approval",
    done: "Submitted",
    verbs: ["submit", "activate"],
    from: ["draft", "rejected"],
    field: optionalReason("Any note for the approver? Skip if none."),
    notice: "Submitting sends it to another user with Finance approval; it can't be changed while it waits.",
  }),
  operationStep("approve", {
    label: "Approve",
    done: "Approved",
    verbs: ["approve"],
    from: ["submitted"],
    field: optionalReason("Any note with it? Skip if none."),
    notice: "Approving lets it be posted. Finance checks the balances again before it is approved and posted.",
  }),
  operationStep("reject", {
    label: "Reject",
    done: "Rejected",
    verbs: ["reject"],
    from: ["submitted", "approved"],
    field: requiredReason("Why is it rejected?"),
    notice: "Rejecting returns it to whoever made it, who can submit it again.",
  }),
  operationStep("post", {
    label: "Post to the ledger",
    done: "Posted",
    verbs: ["post"],
    from: ["approved"],
    field: optionalReason("Any note with it? Skip if none."),
    notice:
      "Posting puts it in the ledger. A posted operation can't be changed; it can only be reversed by another operation.",
  }),
  reverseStep,
];

// ——— requests ———

const lead = String.raw`^(?:please |can you |could you |i want to |i need to |i'd like to |let'?s )?`;
const creditRef = String.raw`(?:scn|arc|ara)-\d{3,}`;
const invoiceRef = String.raw`(?:inv|ari)-\d{3,}`;
/** "Apply SCN-004 to INV-011", "offset SCN-004 against INV-011". */
const applyCredit = new RegExp(
  String.raw`${lead}(?:apply|offset|set off|use|knock off|adjust) (?:the )?(?:credit(?: note)? |advance )?(${creditRef})(?: (?:to|against|on|with) (?:the )?(?:invoice )?(${invoiceRef}))?[.!?]?$`,
  "i",
);
/** "Create a customer offset", "offset a credit note against an invoice", "apply a customer's advance to an invoice". */
const newOffset = new RegExp(
  String.raw`${lead}(?:(?:create|add|make|record|enter|new|do|prepare|start) (?:a |an |the )?(?:new )?(?:customer |receivable |ar )?(?:offset|set-?off)|(?:offset|apply|set off|use) (?:a |an |the |my |our )?(?:customer(?:'s)? |open )?(?:credit(?: note)?s?|advances?)(?: (?:against|to|on|with) (?:an? |the |their )?(?:open )?invoices?)?)(?: (?:for|of) (?:customer )?["“']?(.+?)["”']?)?[.!?]?$`,
  "i",
);
/** A supplier's credit or advance applied to a bill: said plainly, not done here. */
const supplierOffset =
  /^(?:please |can you |could you )?(?:create|add|make|record|new|do|offset|apply|set off|use)\b.*\b(?:supplier|vendor|payable|ap|debit note)s?\b.*\b(?:offset|set-?off|credit|advance|debit note|against (?:a |the )?bills?)\b/i;
export const supplierOffsetMessage =
  "I can apply a customer's credit note or advance to their invoice. A supplier's advance or debit note is applied to a bill in Finance › Multi-currency.";
const sideWords = String.raw`(receivables?|payables?|ar|ap|debtors?|creditors?|customer balances?|supplier balances?|customers?|suppliers?)`;
/** "Revalue USD receivables", "run an FX revaluation of USD payables as of 30 Nov 2026". */
const revalue = new RegExp(
  String.raw`${lead}(?:revalue|(?:run|do|create|make|start|prepare|record|add) (?:a |an |the )?(?:new )?(?:month-end )?(?:fx |currency |foreign currency |exchange )?revaluation(?: of| for| on)?)(?: (?:the |our |open )*([a-z]{3})(?= ))? (?:the |our |all |open )*${sideWords}(?: in ([a-z]{3}))?(?: (?:as (?:of|at)|at|on|for|dated) (.+?))?[.!?]?$`,
  "i",
);
const sideOfWord = (word: string) =>
  /^(?:receivables?|ar|debtors?|customer|customers?|customer balances?)$/i.test(word) ? "Receivables" : "Payables";
/** "Reverse SET-363", "reverse customer receipt SET-363 because …": SET- is a customer receipt (Phase S). */
const reverseReceipt = new RegExp(
  String.raw`${lead}reverse (?:the )?(?:customer )?(?:receipt |payment |operation )?(set-\d{3,})(?:[,.]? (?:because|as|reason:?|since) (.+?))?[.!?]?$`,
  "i",
);

/** Offsets, FX revaluations and reversals asked for in words (Phase A, A5). */
export function matchSubledgerOperationRequest(
  question: string,
):
  | { definition: ActionDefinition; request: { identifier?: string; fields?: Record<string, string> } }
  | { message: string }
  | undefined {
  const typed = question.trim().replace(/\s+/g, " ");
  const byId = (id: string) => subledgerOperationActions.find((definition) => definition.id === id)!;
  const reverse = reverseReceipt.exec(typed);
  if (reverse)
    return {
      definition: byId("subledger-operation.reverse"),
      request: { identifier: reverse[1]!.toUpperCase(), ...(reverse[2] ? { fields: { reason: reverse[2] } } : {}) },
    };
  const apply = applyCredit.exec(typed);
  if (apply)
    return {
      definition: byId("customer-offset.create"),
      request: {
        fields: {
          customer_id: apply[1]!.toUpperCase(),
          credit: apply[1]!.toUpperCase(),
          ...(apply[2] ? { invoice: apply[2].toUpperCase() } : {}),
        },
      },
    };
  if (supplierOffset.test(typed)) return { message: supplierOffsetMessage };
  const offset = newOffset.exec(typed);
  if (offset)
    return {
      definition: byId("customer-offset.create"),
      request: offset[1] ? { fields: { customer_id: offset[1] } } : {},
    };
  const revaluation = revalue.exec(typed);
  if (revaluation) {
    const [, before, side, after, date] = revaluation;
    const currency = (before ?? after)?.toUpperCase();
    return {
      definition: byId("fx-revaluation.create"),
      request: {
        fields: {
          side: sideOfWord(side!),
          ...(currency && !/^(?:ALL|OUR|THE|ANY)$/.test(currency) ? { currency } : {}),
          ...(date ? { date } : {}),
        },
      },
    };
  }
  return undefined;
}
