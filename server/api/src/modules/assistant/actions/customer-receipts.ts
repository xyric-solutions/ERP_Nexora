import { customerMasterQuerySchema, subledgerActionSchema, subledgerOperationRequestSchema } from "@nexora/contracts";
import { z } from "zod";
import type { CustomerReceipt } from "../../finance/subledger/assistant-reads.js";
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
  type FieldChoice,
  type FieldScope,
  type FieldValues,
  type ReadBack,
  type RecordChoice,
} from "./fields.js";

/**
 * Customer receipts (assistant plan, Phase S, S5): money a customer paid against their
 * invoices, saved as a Finance settlement (SET-…) exactly as Sales › Receipts saves one —
 * the customer, the bank account it went into, the invoices it pays and how much of each —
 * then submitted, approved by another user and posted (Finance's maker-checker rule), each
 * step confirmed on its own. Receipts in another currency than the invoices (a conversion
 * rate), withholding and dimensions stay on the Receipts screen.
 */

type Subledger = NonNullable<ActionContext["sources"]["subledger"]>;
const subledger = (action: ActionContext) => action.sources.subledger as Required<Subledger>;

interface OpenItem {
  id: string;
  /** What the user calls it: the Sales invoice (INV-…), else Finance's item (ARI-…). */
  code: string;
  item: string;
  currency: string;
  owed: string;
  due: string;
  date: string;
}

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
const total = (amounts: readonly string[]) => text(amounts.reduce((sum, amount) => sum + units(amount), 0n));
const list = (names: readonly string[]) =>
  names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** The customer's open invoices on a date, the oldest due first (credits are applied by an offset, not a receipt). */
async function openInvoices(action: ActionContext, party: string, asOf: string): Promise<OpenItem[]> {
  const { items } = await subledger(action).assistantReceiptOptions(action.context, action.company, party, asOf);
  return items
    .filter((item) => item.kind === "invoice" && units(item.outstanding) > 0n)
    .map((item) => ({
      id: item.id,
      code: item.document_code ?? item.code,
      item: item.code,
      currency: item.currency,
      owed: item.outstanding,
      due: item.due_date,
      date: item.date,
    }))
    .sort((a, b) => a.due.localeCompare(b.due) || a.code.localeCompare(b.code));
}

async function customers(action: ActionContext, search: string): Promise<RecordChoice[]> {
  const found = await action.sources.customers!.customerMasters(
    action.context,
    customerMasterQuerySchema.parse({ company_id: action.company, search, status: "active", limit: 25 }),
  );
  return found.items.map((customer) => ({
    value: customer.id,
    code: customer.code,
    name: customer.name,
    label: `${customer.code} · ${customer.name}`,
  }));
}

/** One or more invoice codes: "INV-011", "INV-011, INV-014 and INV-020". */
const invoiceList = /^(?:inv|ari)-\d{3,}(?:\s*(?:,|;|&|\band\b)?\s*(?:inv|ari)-\d{3,})*$/i;
const codesIn = (text: string) => [...text.matchAll(/(?:inv|ari)-\d{3,}/gi)].map((match) => match[0].toUpperCase());

/**
 * The customer, named by code or name, or by the invoices paid ("record a payment for
 * INV-011 and INV-014"): those invoices are then offered first when the invoices are asked.
 */
const customerField: ActionField = (() => {
  const base = recordField("customer_id", "Customer", "Which customer paid?", customers, {
    noun: "customer",
    sends: "party_id",
  });
  return {
    ...base,
    async parse(answer, action, scope) {
      let parsed: Awaited<ReturnType<ActionField["parse"]>>;
      const requested = invoiceList.test(answer.trim()) ? codesIn(answer) : [];
      if (requested.length) {
        const owner = await subledger(action).assistantInvoiceCustomer(action.context, action.company, requested[0]!);
        if (!owner) return { error: `I couldn't find a customer invoice ${requested[0]}.` };
        parsed = {
          value: owner.party_id,
          display: [owner.customer_code, owner.customer_name].filter(Boolean).join(" · "),
        };
      } else parsed = await base.parse(answer, action, scope);
      if ("error" in parsed) return parsed;
      // A receipt pays open invoices: without any, the money is an advance (Finance's Receipts screen).
      const open = await openInvoices(action, parsed.value, await companyToday(action));
      if (!open.length)
        return {
          error: `${parsed.display} has no open invoices to receive a payment against. Money received before an invoice is an advance: record it in Sales › Receipts.`,
        };
      return {
        ...parsed,
        meta: {
          currencies: [...new Set(open.map((item) => item.currency))].join(","),
          ...(requested.length ? { requested: requested.join(", ") } : {}),
        },
      };
    },
  };
})();

/** Active bank accounts in a currency the customer owes in (a receipt in another currency needs the Receipts screen). */
async function banks(action: ActionContext, search: string, scope: FieldScope): Promise<RecordChoice[]> {
  const { banks: accounts } = await subledger(action).assistantReceiptOptions(
    action.context,
    action.company,
    null,
    await companyToday(action),
  );
  const owed = (scope.values.customer_id?.meta?.currencies ?? "").split(",").filter(Boolean);
  const wanted = search.toLowerCase();
  return accounts
    .filter((bank) => !owed.length || owed.includes(bank.currency))
    .filter((bank) => !wanted || `${bank.name} (${bank.currency})`.toLowerCase().includes(wanted))
    .map((bank) => ({
      value: bank.id,
      code: bank.name,
      name: bank.name,
      label: `${bank.name} (${bank.currency})`,
      meta: { currency: bank.currency },
    }));
}
const bankField: ActionField = (() => {
  const base = recordField("bank_account_id", "Bank account", "Which bank account was it received into?", banks, {
    noun: "bank account",
  });
  return {
    ...base,
    async parse(answer, action, scope) {
      const parsed = await base.parse(answer, action, scope);
      if (!("error" in parsed)) return parsed;
      const owed = scope.values.customer_id?.meta?.currencies;
      return owed && !(await banks(action, "", scope)).length
        ? {
            error: `There is no active bank account in ${owed.replace(/,/g, " or ")}, the currency ${scope.values.customer_id!.display} owes in. A receipt in another currency needs a conversion rate: record it in Sales › Receipts.`,
          }
        : parsed;
    },
  };
})();

const currencyOf = (values: FieldValues) => values.bank_account_id?.meta?.currency ?? "";
/** The invoices chosen, in the order they are paid. */
const chosen = (values: FieldValues): OpenItem[] => JSON.parse(values.invoices?.meta?.items ?? "[]") as OpenItem[];
/** How much of each invoice the receipt pays: in full unless less was received, then in the order chosen. */
export function allocate(items: readonly OpenItem[], received?: string) {
  let left = received === undefined ? undefined : units(received);
  return items
    .map((item) => {
      const owed = units(item.owed);
      const amount = left === undefined ? owed : left < owed ? left : owed;
      if (left !== undefined) left -= amount;
      return { ...item, amount: text(amount) };
    })
    .filter((item) => units(item.amount) > 0n);
}

async function invoiceChoices(action: ActionContext, scope: FieldScope) {
  const open = await openInvoices(action, scope.values.customer_id!.value, scope.values.date!.value);
  return open.filter((item) => item.currency === currencyOf(scope.values));
}
const invoiceLabel = (item: OpenItem) =>
  `${item.code} · ${item.currency} ${money(item.owed)} owed · due ${readableDate(item.due)}`;

const invoicesField: ActionField = {
  key: "invoices",
  label: "Invoices",
  prompt: 'Which invoices does it pay? Name them (INV-011, INV-014) or say "all".',
  required: true,
  sends: "allocations.item_id",
  async choices(action, scope) {
    const open = await invoiceChoices(action, scope);
    // The invoices named in the request ("record a payment for INV-011 and INV-014") come first.
    const requested = scope.values.customer_id?.meta?.requested;
    const asked: FieldChoice[] = requested && requested.includes(",") ? [{ label: requested, value: requested }] : [];
    const first = requested && !requested.includes(",") ? requested : undefined;
    const offered: FieldChoice[] = [...open]
      .sort((a, b) => Number(b.code === first) - Number(a.code === first))
      .slice(0, 6)
      .map((item) => ({ label: invoiceLabel(item), value: item.code }));
    return [...asked, ...offered, ...(open.length > 1 ? [{ label: "All open invoices", value: "all" }] : [])];
  },
  async parse(answer, action, scope) {
    const open = await invoiceChoices(action, scope);
    const customer = scope.values.customer_id!.display;
    const date = readableDate(scope.values.date!.value);
    if (!open.length)
      return {
        error: `${customer} has no open invoices in ${currencyOf(scope.values)} on ${date}. Check the receipt date: an invoice dated after it can't be paid by it.`,
      };
    const wanted = answer.trim();
    let picked: OpenItem[];
    if (/^(?:all|all (?:open |of )?(?:the )?(?:open )?invoices|everything|all of them)$/i.test(wanted)) picked = open;
    else {
      const codes = (wanted.includes(" · ") ? wanted.split(" · ")[0]! : wanted)
        .split(/\s*(?:,|;|&|\band\b|\s)\s*/i)
        .map((part) => part.trim().toUpperCase())
        .filter((part) => /^[A-Z]{2,5}-\d+$/.test(part));
      if (!codes.length) return { error: 'Name the invoices by their codes, such as INV-011, or say "all".' };
      const unknown = codes.filter((code) => !open.some((item) => item.code === code || item.item === code));
      if (unknown.length)
        return {
          error: `${list(unknown)} ${unknown.length === 1 ? "isn't an open invoice" : "aren't open invoices"} of ${customer} on ${date}. Its open invoices are ${list(open.slice(0, 6).map((item) => item.code))}${open.length > 6 ? " and more" : ""}.`,
        };
      picked = [...new Set(codes)].map((code) => open.find((item) => item.code === code || item.item === code)!);
    }
    if (picked.length > 40)
      return { error: "A receipt can pay at most 40 invoices. Name the ones this payment is for." };
    return {
      value: picked.map((item) => item.id).join(","),
      display: list(picked.map((item) => item.code)),
      meta: {
        items: JSON.stringify(picked),
        owed: total(picked.map((item) => item.owed)),
      },
    };
  },
};

const amountSchema = z.string().regex(/^(0|[1-9]\d{0,29})(\.\d{1,8})?$/);
const receivedField: ActionField = {
  ...amountField(
    "payment_amount",
    "Amount received",
    "How much was received? Skip if it pays the invoices in full.",
    amountSchema,
    {
      required: false,
      suggest: async (_action, scope) => {
        const owed = scope.values.invoices?.meta?.owed;
        return owed ? [{ label: `${currencyOf(scope.values)} ${money(owed)}`, value: owed }] : [];
      },
    },
  ),
  alsoSends: ["allocations.amount"],
  skipped: "In full",
};
const feeField: ActionField = {
  ...amountField("bank_fee", "Bank charges", "Did the bank deduct any charges from it? Skip if none.", amountSchema, {
    required: false,
  }),
  skipped: "None",
};
const referenceField = textField(
  "reference",
  "Reference",
  "What is its reference, such as the cheque or bank transfer number? Skip if none.",
  z.string().trim().min(1).max(160),
  { skipped: "None", hint: "Keep the reference to 160 characters." },
);
const notesField = textField(
  "reason",
  "Notes",
  'Any note with it? Skip for "Customer payment for" its invoices.',
  z.string().trim().min(3).max(500),
  {
    skipped: "Customer payment for its invoices",
    hint: "Give a note of 3 to 500 characters.",
  },
);

const received = (values: FieldValues) => valueOf(values, "payment_amount") ?? values.invoices?.meta?.owed ?? "0";
const defaultReason = (items: readonly OpenItem[]) =>
  `Customer payment for ${items.map((item) => item.code).join(", ")}`.slice(0, 500);

const stateNames: Record<string, string> = {
  draft: "Draft",
  submitted: "Waiting for approval",
  approved: "Approved, not posted",
  rejected: "Rejected",
  posted: "Posted",
};
const amountOf = (receipt: CustomerReceipt) => `${receipt.currency} ${money(receipt.amount)}`;
const customerOf = (receipt: CustomerReceipt) =>
  receipt.customer_name ? `${receipt.customer_code ? `${receipt.customer_code} · ` : ""}${receipt.customer_name}` : "—";
const paysOf = (receipt: CustomerReceipt) =>
  receipt.allocations
    .map((item) => `${item.invoice ?? item.code} ${receipt.currency} ${money(item.amount)}`)
    .join(", ");
const has = (action: ActionContext, permission: string) => action.context.actor.permissions.includes(permission);

type Step = "submit" | "approve" | "reject" | "post";
/** The steps the current user may take on it now, by Finance's rules. */
export function receiptSteps(receipt: CustomerReceipt, action: ActionContext): Step[] {
  const mine = receipt.maker_id === action.context.actor.userId;
  const steps: Step[] = [];
  if (["draft", "rejected"].includes(receipt.state) && mine && has(action, "finance.subledger.manage"))
    steps.push("submit");
  if (receipt.state === "submitted" && !mine && has(action, "finance.subledger.approve")) steps.push("approve");
  if (["submitted", "approved"].includes(receipt.state) && !mine && has(action, "finance.subledger.approve"))
    steps.push("reject");
  if (receipt.state === "approved" && has(action, "finance.subledger.post")) steps.push("post");
  return steps;
}

/** One receipt by its code (SET-001) or id. */
async function findReceipt(action: ActionContext, identifier: string): Promise<CustomerReceipt | undefined> {
  const found = await subledger(action).assistantCustomerReceipts(action.context, action.company, {
    identifier: identifier.trim(),
    limit: 2,
  });
  return found.items.length === 1 ? found.items[0] : undefined;
}

/** Who else may approve what this user recorded, in words ("A or B"). */
async function approverNames(action: ActionContext, maker: string) {
  const people = await subledger(action).assistantApprovers(action.context, action.company, maker);
  return people.length
    ? list(people.slice(0, 4).map((person) => person.name)) + (people.length > 4 ? " or others" : "")
    : "";
}

async function receiptReadBack(action: ActionContext, id: string): Promise<ReadBack | undefined> {
  const receipt = await findReceipt(action, id);
  if (!receipt) return undefined;
  const state = stateNames[receipt.state] ?? receipt.state;
  let note: string | undefined;
  if (receipt.state === "submitted") {
    const names = receipt.maker_id === action.context.actor.userId ? await approverNames(action, receipt.maker_id) : "";
    note = names
      ? `It is waiting for approval by another user with Finance approval: ${names}.`
      : "It is waiting for an independent approver with Finance approval.";
  } else if (receipt.state === "posted")
    note = `It is in the ledger: ${receipt.bank_name ?? "the bank account"} received ${amountOf(receipt)}, and ${list(receipt.allocations.map((item) => item.invoice ?? item.code))} ${receipt.allocations.length === 1 ? "owes" : "owe"} that much less.`;
  else if (receipt.state === "approved")
    note = `Approved by ${receipt.approver_name ?? "an independent approver"}; it reaches the ledger once it is posted.`;
  return {
    name: `(${state.toLowerCase()}, ${amountOf(receipt)})`,
    evidence: {
      source: "customer-receipt",
      record_id: receipt.id,
      label: receipt.code,
      detail: `${state} · ${amountOf(receipt)} · ${customerOf(receipt)} · pays ${paysOf(receipt)}`,
    },
    facts: {
      state: receipt.state,
      amount: receipt.amount,
      invoices: String(receipt.allocations.length),
      allowed: receiptSteps(receipt, action).join(","),
    },
    ...(note ? { note } : {}),
  };
}

const receiptCreate: ActionDefinition = {
  id: "customer-receipt.create",
  mode: "create",
  record: "customer-receipt",
  noun: "customer receipt",
  label: "New customer receipt",
  permissions: ["finance.subledger.manage", "finance.subledger.read"],
  available: (sources) =>
    Boolean(
      sources.customers &&
      sources.subledger?.create &&
      sources.subledger.assistantReceiptOptions &&
      sources.subledger.assistantCustomerReceipts &&
      sources.subledger.assistantInvoiceCustomer,
    ),
  async prepare(action) {
    const { banks: accounts } = await subledger(action).assistantReceiptOptions(
      action.context,
      action.company,
      null,
      await companyToday(action),
    );
    if (accounts.length) return undefined;
    return {
      status: "help",
      message:
        "There is no active bank account to receive into in this company yet. Add one in Banking › Bank accounts, then ask me again.",
      links: [],
    };
  },
  fields: [
    customerField,
    bankField,
    dateField("date", "Date", "What is the receipt date?", { notFuture: true }),
    invoicesField,
    receivedField,
    feeField,
    referenceField,
    notesField,
  ],
  form: {
    schema: subledgerOperationRequestSchema,
    variant: "settlement",
    set: {
      company_id: "The company in use.",
      type: "settlement: a customer receipt is Finance's settlement of the customer's invoices.",
      side: "receivable: the customer's side.",
      receipt_method: "Optional; omitted in chat. Choose a method in Sales › Receipts when needed.",
      payment_currency:
        "The bank account's currency (Finance sets it from the account); only invoices in it are offered.",
      tax_definition_id: "Withholding is not taken on customer receipts (the Receipts screen says the same).",
      conversion_rate:
        "Receipts in another currency than the invoices need a bank deal rate: they stay on Sales › Receipts.",
      conversion_reference: "Only with a conversion rate (see conversion_rate).",
      dimensions: "Not asked: Finance carries the invoices' own dimensions; any other is set on the Receipts screen.",
    },
  },
  problem(values) {
    const amount = valueOf(values, "payment_amount");
    const owed = values.invoices?.meta?.owed;
    const currency = currencyOf(values);
    if (amount !== undefined && units(amount) <= 0n) return "The amount received must be more than zero.";
    if (amount !== undefined && owed && units(amount) > units(owed))
      return `That is more than the ${currency} ${money(owed)} owed on ${values.invoices!.display}. A receipt pays invoices exactly: record money received in advance in Sales › Receipts.`;
    const fee = valueOf(values, "bank_fee");
    if (fee && units(fee) >= units(received(values))) return "The bank charges must be less than the amount received.";
    return undefined;
  },
  totals(values) {
    const currency = currencyOf(values);
    const paid = allocate(chosen(values), valueOf(values, "payment_amount"));
    const fee = valueOf(values, "bank_fee");
    return [
      ...paid.map((item) => ({
        field: `Pays ${item.code}`,
        value: `${currency} ${money(item.amount)}${units(item.amount) < units(item.owed) ? ` of ${money(item.owed)} owed` : " (in full)"}`,
      })),
      { field: "Received", value: `${currency} ${money(received(values))}` },
      ...(fee && units(fee) > 0n
        ? [{ field: "Into the bank", value: `${currency} ${money(text(units(received(values)) - units(fee)))}` }]
        : []),
    ];
  },
  notice:
    "It is saved as a draft: nothing reaches the ledger until it is submitted, approved by another user with Finance approval, and posted.",
  async execute(action, values, key) {
    const paid = allocate(chosen(values), valueOf(values, "payment_amount"));
    const input = subledgerOperationRequestSchema.parse({
      type: "settlement",
      side: "receivable",
      company_id: action.company,
      party_id: valueOf(values, "customer_id")!,
      bank_account_id: valueOf(values, "bank_account_id")!,
      date: valueOf(values, "date")!,
      payment_amount: received(values),
      bank_fee: valueOf(values, "bank_fee") ?? "0",
      reference: valueOf(values, "reference") ?? "",
      reason: valueOf(values, "reason") ?? defaultReason(paid),
      allocations: paid.map((item) => ({ item_id: item.id, amount: item.amount })),
    });
    const operation = await subledger(action).create(action.context, input, key);
    return { id: operation.id };
  },
  readBack: receiptReadBack,
  expect: (values) => ({
    state: "draft",
    amount: received(values),
    invoices: String(allocate(chosen(values), valueOf(values, "payment_amount")).length),
  }),
  nextStep: "Next step: submit it for approval. Another user with Finance approval approves it, then it is posted.",
};

// ——— steps on a saved receipt: submit → approve (or reject) → post ———

const reasonText = z.string().trim().max(500);
const reasonField = (prompt: string, required: boolean): ActionField => ({
  ...textField("reason", "Reason", prompt, required ? reasonText.min(3) : reasonText, {
    required,
    hint: required ? "Give a reason of 3 to 500 characters." : "Keep the note to 500 characters.",
  }),
  ...(required ? {} : { skipped: "None given" }),
});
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

function receiptStep(
  step: Step,
  options: {
    label: string;
    done: string;
    verbs: readonly string[];
    from: readonly string[];
    fields: readonly ActionField[];
    notice?: string;
  },
): ActionDefinition {
  return {
    id: `customer-receipt.${step}`,
    mode: "step",
    record: "customer-receipt",
    noun: "customer receipt",
    label: options.label,
    done: options.done,
    verbs: options.verbs,
    from: options.from,
    example: "SET-001",
    permissions: ["finance.subledger.read", permissionOf[step]],
    available: (sources) => Boolean(sources.subledger?.action && sources.subledger.assistantCustomerReceipts),
    fields: options.fields,
    offer: (facts) => (facts.allowed ?? "").split(",").includes(step),
    ...(options.notice ? { notice: options.notice } : {}),
    async load(action, identifier) {
      const receipt = await findReceipt(action, identifier);
      if (!receipt) return undefined;
      return {
        id: receipt.id,
        code: receipt.code,
        name: "",
        version: receipt.version,
        state: receipt.state,
        record: receipt,
        values: {},
        facts: [
          { field: "Receipt", value: receipt.code },
          { field: "Customer", value: customerOf(receipt) },
          { field: "Date", value: readableDate(receipt.date) },
          { field: "Amount", value: amountOf(receipt) },
          { field: "Bank account", value: receipt.bank_name ?? "—" },
          { field: "Pays", value: paysOf(receipt) },
          ...(receipt.reference ? [{ field: "Reference", value: receipt.reference }] : []),
          { field: "Status", value: stateNames[receipt.state] ?? receipt.state },
          { field: "Recorded by", value: receipt.maker_name },
          ...(receipt.approver_name ? [{ field: "Approved by", value: receipt.approver_name }] : []),
        ],
      };
    },
    missing: (identifier) =>
      `I couldn't find a customer receipt "${identifier.trim()}". Name it by its code, such as SET-001; ask "customer receipts this month" to find it.`,
    stateLabel: (state) => `is ${(stateNames[state] ?? state).toLowerCase()}`,
    async ready(action, target) {
      const receipt = target.record as CustomerReceipt;
      const mine = receipt.maker_id === action.context.actor.userId;
      if (step === "submit" && !mine)
        return `Only ${receipt.maker_name}, who recorded ${receipt.code}, can submit it (Finance's rule).`;
      if ((step === "approve" || step === "reject") && mine) {
        const names = await approverNames(action, receipt.maker_id);
        return `You recorded ${receipt.code}, so another user with Finance approval must ${step} it${names ? `: ${names}` : ""} (Finance's maker-checker rule).`;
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
      const receipt = target!.record as CustomerReceipt;
      await subledger(action).action(
        action.context,
        receipt.id,
        subledgerActionSchema.parse({
          company_id: action.company,
          expected_version: receipt.version,
          action: step,
          reason: valueOf(values, "reason")?.trim() || defaultReasons[step],
        }),
        key,
      );
      return { id: receipt.id };
    },
    readBack: receiptReadBack,
    expect: () => ({ state: outcomes[step] }),
  };
}

export const customerReceiptActions: readonly ActionDefinition[] = [
  receiptCreate,
  receiptStep("submit", {
    label: "Submit for approval",
    done: "Submitted",
    verbs: ["submit", "activate"],
    from: ["draft", "rejected"],
    fields: [reasonField("Any note for the approver? Skip if none.", false)],
    notice: "Submitting sends it to another user with Finance approval; it can't be changed while it waits.",
  }),
  receiptStep("approve", {
    label: "Approve",
    done: "Approved",
    verbs: ["approve"],
    from: ["submitted"],
    fields: [reasonField("Any note with it? Skip if none.", false)],
    notice:
      "Approving lets it be posted. Finance checks the invoices' balances again before it is approved and posted.",
  }),
  receiptStep("reject", {
    label: "Reject",
    done: "Rejected",
    verbs: ["reject"],
    from: ["submitted", "approved"],
    fields: [reasonField("Why is it rejected?", true)],
    notice: "Rejecting returns it to whoever recorded it, who can submit it again.",
  }),
  receiptStep("post", {
    label: "Post to the ledger",
    done: "Posted",
    verbs: ["post"],
    from: ["approved"],
    fields: [reasonField("Any note with it? Skip if none.", false)],
    notice:
      "Posting puts it in the ledger: the bank account receives the money and the invoices owe that much less. A posted receipt can't be changed or removed from the chat.",
  }),
];

/** "Record a customer receipt", "record a payment from Lahore Traders", "receive payment for INV-011 and INV-014". */
const lead = String.raw`^(?:please |can you |could you |i want to |i need to |i'd like to |let'?s )?`;
const receiptWords = new RegExp(
  String.raw`${lead}(?:record|enter|add|create|make|log|book|receive|post|register|take) (?:a |an |the )?(?:new )?(?:customer (?:receipt|payment)|(?:receipt|payment) (?:from|by) (?:the )?customer)(?: (?:from|for|by) ["“']?(.+?)["”']?)?[.!?]?$`,
  "i",
);
const fromCustomer = new RegExp(
  String.raw`${lead}(?:record|enter|log|book|receive) (?:a |an |the )?(?:payment|receipt) (?:from|by) ["“']?(.+?)["”']?(?: (?:for|against) ((?:inv|ari)-\d{3,}(?:(?:,|;|&| and)\s*(?:inv|ari)-\d{3,})*))?[.!?]?$`,
  "i",
);
const forInvoices = new RegExp(
  String.raw`${lead}(?:record|enter|log|book|receive|take) (?:a |an |the )?(?:customer )?(?:payment|receipt) (?:for|against|on) ((?:inv|ari)-\d{3,}(?:(?:,|;|&| and)\s*(?:inv|ari)-\d{3,})*)[.!?]?$`,
  "i",
);
export function matchCustomerReceiptRequest(
  question: string,
): { definition: ActionDefinition; request: { fields?: Record<string, string> } } | undefined {
  const text = question.trim().replace(/\s+/g, " ");
  const create = customerReceiptActions[0]!;
  const words = receiptWords.exec(text);
  if (words) return { definition: create, request: words[1] ? { fields: { customer_id: words[1] } } : {} };
  // The invoices name the customer; they are offered first once the bank account and date are known.
  const invoices = forInvoices.exec(text);
  if (invoices) return { definition: create, request: { fields: { customer_id: codesIn(invoices[1]!).join(", ") } } };
  const from = fromCustomer.exec(text);
  // "Record a payment from Lahore Traders": only when it names a customer's invoices, or plainly a customer.
  if (from?.[2]) return { definition: create, request: { fields: { customer_id: codesIn(from[2]).join(", ") } } };
  if (from && /^(?:customer|client)\b/i.test(from[1]!))
    return {
      definition: create,
      request: { fields: { customer_id: from[1]!.replace(/^(?:customer|client)\s+/i, "") } },
    };
  return undefined;
}
