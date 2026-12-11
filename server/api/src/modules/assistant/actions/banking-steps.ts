import { randomUUID } from "node:crypto";
import {
  bankPaymentDirectoryQuerySchema,
  bankReceiptDirectoryQuerySchema,
  bankRevaluationDirectoryQuerySchema,
  bankTransferDirectoryQuerySchema,
  bankWorkflowOptionQuerySchema,
  decideBankPaymentRequestSchema,
  postBankPaymentRequestSchema,
  reverseBankPaymentRequestSchema,
  submitBankPaymentRequestSchema,
  type assistantSourceSchema,
} from "@nexora/contracts";
import { z } from "zod";
import {
  money,
  readableDate,
  recordField,
  textField,
  valueOf,
  type ActionContext,
  type ActionDefinition,
  type ActionField,
  type ActionTarget,
  type ReadBack,
  type RecordChoice,
} from "./fields.js";

/**
 * Lifecycle steps on bank payments, receipts, transfers and revaluations (assistant
 * plan, Phases F1 and B): activate (choose the approver and submit) → approve or reject
 * → post → reverse. Each is its own confirmed request; every rule (maker-checker, the
 * assigned approver, an open period, the FX or revaluation policy) is the banking
 * module's own, and a refusal is reported as it gives it.
 */
export type BankStepKind = "payment" | "receipt" | "transfer" | "revaluation";
type Source = z.infer<typeof assistantSourceSchema>;

/** One document as the steps see it, whatever its kind. */
interface StepRecord {
  id: string;
  reference: string;
  state: string;
  version: number;
  /** How much, as it reads: "PKR 5,000", or a revaluation's gain or loss. */
  amount: string;
  /** Where the money is: the bank account, or "from → to". */
  where: string;
  /** What the record is, shown above the step's own details (before the status). */
  facts: { field: string; value: string }[];
  /** The maker: who created and who submitted it. */
  makers: (string | null)[];
  approver_user_id: string | null;
  approver_name: string | null;
  assigned_decision_allowed?: boolean | undefined;
  delegated_self_approval_allowed?: boolean | undefined;
  journal: string | null;
  reversal_journal: string | null;
}
type Mutation = Promise<{ id: string; version: number }>;
type Context = ActionContext["context"];
/** The methods every banking document repository shares. */
interface BankDocuments {
  list(context: Context, query: never): Promise<{ items: unknown[] }>;
  get(context: Context, id: string): Promise<unknown>;
  update(context: Context, id: string, input: never, key: string, correlation: string): Mutation;
  submit(context: Context, id: string, input: never, key: string, correlation: string): Mutation;
  decide(context: Context, id: string, input: never, key: string, correlation: string): Mutation;
  post(context: Context, id: string, input: never, key: string, correlation: string): Mutation;
  reverse(context: Context, id: string, input: never, key: string, correlation: string): Mutation;
}
type Options = { items: { id: string; name: string; eligible: boolean; self_approval?: boolean }[] };

interface KindAdapter {
  noun: string;
  source: Source;
  example: string;
  documents(action: ActionContext): BankDocuments | undefined;
  /** The directory query searching by reference. */
  query(action: ActionContext, search: string): unknown;
  reference(item: unknown): string;
  idOf(item: unknown): string;
  read(action: ActionContext, record: unknown): Promise<StepRecord>;
  approverOptions(action: ActionContext, query: unknown): Promise<Options>;
}

/** Bank payments and receipts: one bank account, a total in its currency. */
type PaymentLike = {
  id: string;
  reference: string;
  state: string;
  version: number;
  currency: string;
  total_amount: string;
  bank_account_name: string;
  posting_date: string;
  line_count: number;
  created_by: string;
  submitted_by: string | null;
  approver_user_id?: string | null;
  approver_name?: string | null;
  assigned_decision_allowed?: boolean;
  delegated_self_approval_allowed?: boolean;
  journal_entry_number: string | null;
  reversal_journal_entry_number: string | null;
};
function paymentLike(kind: "payment" | "receipt"): KindAdapter {
  const documents = (action: ActionContext) =>
    (kind === "payment" ? action.sources.payments : action.sources.receipts) as unknown as BankDocuments | undefined;
  return {
    noun: `bank ${kind}`,
    source: kind === "payment" ? "bank-payment" : "bank-receipt",
    example: kind === "payment" ? "BP-2026-00000012" : "BR-2026-00000012",
    documents,
    query: (action, search) =>
      (kind === "payment" ? bankPaymentDirectoryQuerySchema : bankReceiptDirectoryQuerySchema).parse({
        company_id: action.company,
        search,
        limit: 5,
      }),
    reference: (item) => (item as PaymentLike).reference,
    idOf: (item) => (item as PaymentLike).id,
    async read(_action, raw) {
      const record = raw as PaymentLike;
      const amount = `${record.currency} ${money(record.total_amount)}`;
      return {
        id: record.id,
        reference: record.reference,
        state: record.state,
        version: record.version,
        amount,
        where: record.bank_account_name,
        facts: [
          { field: "Bank account", value: record.bank_account_name },
          { field: "Date", value: readableDate(record.posting_date) },
          { field: "Amount", value: amount },
          { field: "Lines", value: String(record.line_count) },
        ],
        makers: [record.created_by, record.submitted_by],
        approver_user_id: record.approver_user_id ?? null,
        approver_name: record.approver_name ?? null,
        assigned_decision_allowed: record.assigned_decision_allowed,
        delegated_self_approval_allowed: record.delegated_self_approval_allowed,
        journal: record.journal_entry_number,
        reversal_journal: record.reversal_journal_entry_number,
      };
    },
    approverOptions: (action, query) =>
      (
        documents(action) as unknown as { workflowOptions(context: Context, query: never): Promise<Options> }
      ).workflowOptions(action.context, query as never),
  };
}

type TransferRecord = Omit<PaymentLike, "currency" | "total_amount" | "bank_account_name"> & {
  source_bank_summary: string;
  destination_bank_summary: string;
  source_totals: { currency: string; amount: string }[];
};
const transfers: KindAdapter = {
  noun: "bank transfer",
  source: "bank-transfer",
  example: "BT-2026-000018",
  documents: (action) => action.sources.transfers as unknown as BankDocuments | undefined,
  query: (action, search) => bankTransferDirectoryQuerySchema.parse({ company_id: action.company, search, limit: 5 }),
  reference: (item) => (item as TransferRecord).reference,
  idOf: (item) => (item as TransferRecord).id,
  async read(_action, raw) {
    const record = raw as TransferRecord;
    const amount = record.source_totals.map((total) => `${total.currency} ${money(total.amount)}`).join(" + ");
    return {
      id: record.id,
      reference: record.reference,
      state: record.state,
      version: record.version,
      amount,
      where: `${record.source_bank_summary} → ${record.destination_bank_summary}`,
      facts: [
        { field: "From", value: record.source_bank_summary },
        { field: "To", value: record.destination_bank_summary },
        { field: "Date", value: readableDate(record.posting_date) },
        { field: "Amount", value: amount },
        { field: "Lines", value: String(record.line_count) },
      ],
      makers: [record.created_by, record.submitted_by],
      approver_user_id: record.approver_user_id ?? null,
      approver_name: record.approver_name ?? null,
      assigned_decision_allowed: record.assigned_decision_allowed,
      delegated_self_approval_allowed: record.delegated_self_approval_allowed,
      journal: record.journal_entry_number,
      reversal_journal: record.reversal_journal_entry_number,
    };
  },
  approverOptions: (action, query) =>
    (
      action.sources.transfers as unknown as { workflowOptions(context: Context, query: never): Promise<Options> }
    ).workflowOptions(action.context, query as never),
};

type RevaluationRecord = {
  id: string;
  voucher_number: string;
  state: string;
  version: number;
  revaluation_date: string;
  base_currency: string;
  currency: string;
  closing_rate: string;
  gain_loss_amount: string;
  direction: "gain" | "loss" | "none";
  account_count: number;
  maker_user_id: string;
  submitted_by: string | null;
  approver_user_id: string | null;
  journal_entry_id: string | null;
  reversal_journal_entry_id: string | null;
};
/** "Gain PKR 105,000", "Loss PKR 2,500" or "No gain or loss". */
export const gainOrLoss = (direction: string, currency: string, amount: string) =>
  direction === "none"
    ? "No gain or loss"
    : `${direction === "gain" ? "Gain" : "Loss"} ${currency} ${money(amount.replace(/^-/, ""))}`;
const revaluations: KindAdapter = {
  noun: "bank revaluation",
  source: "bank-revaluation",
  example: "BRV-2026-000001",
  documents: (action) => action.sources.revaluations as unknown as BankDocuments | undefined,
  query: (action, search) =>
    bankRevaluationDirectoryQuerySchema.parse({ company_id: action.company, search, limit: 5 }),
  reference: (item) => (item as RevaluationRecord).voucher_number,
  idOf: (item) => (item as RevaluationRecord).id,
  async read(action, raw) {
    const record = raw as RevaluationRecord;
    // The revaluation names its approver by id only: the approver list gives the name.
    const approver = record.approver_user_id
      ? (
          await revaluations.approverOptions(
            action,
            bankWorkflowOptionQuerySchema.parse({
              company_id: action.company,
              kind: "approver",
              limit: 50,
              selected_id: record.approver_user_id,
            }),
          )
        ).items.find((item) => item.id === record.approver_user_id)?.name
      : undefined;
    const amount = gainOrLoss(record.direction, record.base_currency, record.gain_loss_amount);
    return {
      id: record.id,
      reference: record.voucher_number,
      state: record.state,
      version: record.version,
      amount,
      where: `${record.currency} bank accounts`,
      facts: [
        { field: "Currency", value: record.currency },
        { field: "Date", value: readableDate(record.revaluation_date) },
        { field: "Closing rate", value: `1 ${record.currency} = ${record.closing_rate} ${record.base_currency}` },
        { field: "Accounts", value: String(record.account_count) },
        { field: "Result", value: amount },
      ],
      makers: [record.maker_user_id, record.submitted_by],
      approver_user_id: record.approver_user_id,
      approver_name: approver ?? null,
      journal: null,
      reversal_journal: null,
    };
  },
  approverOptions: (action, query) =>
    (
      action.sources.revaluations as unknown as { approverOptions(context: Context, query: never): Promise<Options> }
    ).approverOptions(action.context, query as never),
};

const adapters: Record<BankStepKind, KindAdapter> = {
  payment: paymentLike("payment"),
  receipt: paymentLike("receipt"),
  transfer: transfers,
  revaluation: revaluations,
};

const stateNames: Record<string, string> = {
  draft: "Draft",
  submitted: "Waiting for approval",
  approved: "Approved, not posted",
  rejected: "Rejected",
  posted: "Posted",
  reversed: "Reversed",
};

/** The document named by its reference (BP-…, BT-…, BRV-…), read in full; undefined when none or several match. */
async function load(action: ActionContext, kind: BankStepKind, identifier: string): Promise<ActionTarget | undefined> {
  const adapter = adapters[kind];
  const source = adapter.documents(action)!;
  const wanted = identifier.trim();
  const directory = await source.list(action.context, adapter.query(action, wanted) as never);
  const exact = directory.items.filter((item) => adapter.reference(item).toLowerCase() === wanted.toLowerCase());
  const found = exact.length === 1 ? exact[0] : directory.items.length === 1 ? directory.items[0] : undefined;
  if (!found) return undefined;
  const raw = await source.get(action.context, adapter.idOf(found));
  const record = await adapter.read(action, raw);
  return {
    id: record.id,
    code: record.reference,
    name: "",
    version: record.version,
    state: record.state,
    record: { ...record, raw },
    // The approver already on the draft: a submit offers it rather than asking again (F9).
    values:
      record.approver_user_id && record.approver_name
        ? {
            approver: {
              value: record.approver_user_id,
              display: record.approver_name,
              meta: { name: record.approver_name },
            },
          }
        : {},
    facts: [
      { field: "Reference", value: record.reference },
      ...record.facts,
      { field: "Status", value: stateNames[record.state] ?? record.state },
      ...(record.approver_name ? [{ field: "Approver", value: record.approver_name }] : []),
    ],
  };
}

/** The document after a step, with the facts that decide what can follow. */
async function readBack(action: ActionContext, kind: BankStepKind, id: string): Promise<ReadBack> {
  const adapter = adapters[kind];
  const record = await adapter.read(action, await adapter.documents(action)!.get(action.context, id));
  const me = action.context.actor.userId;
  const journal = record.state === "reversed" ? record.reversal_journal : record.journal;
  return {
    name: `(${(stateNames[record.state] ?? record.state).toLowerCase()}, ${record.amount})`,
    evidence: {
      source: adapter.source,
      record_id: record.id,
      label: record.reference,
      detail: `${stateNames[record.state] ?? record.state} · ${record.amount} · ${record.where}`,
    },
    facts: {
      state: record.state,
      // The approver may decide; the maker (creator or submitter) only with a self-approval grant.
      may_decide: String(
        record.assigned_decision_allowed !== false &&
          (!record.makers.includes(me) || record.delegated_self_approval_allowed === true),
      ),
    },
    ...(record.state === "submitted"
      ? {
          note: record.approver_name
            ? `It is waiting for approval by ${record.approver_user_id === me ? "you" : record.approver_name}.`
            : "It is waiting for an independent approver.",
        }
      : (record.state === "posted" || record.state === "reversed") && journal
        ? { note: `Journal ${journal}.` }
        : {}),
  };
}

/** Approvers who may decide it, the record's current one first; the maker only with a self-approval grant. */
async function approvers(action: ActionContext, kind: BankStepKind, search: string, current?: string | null) {
  const options = await adapters[kind].approverOptions(
    action,
    bankWorkflowOptionQuerySchema.parse({
      company_id: action.company,
      kind: "approver",
      search: search || undefined,
      limit: 50,
      ...(current ? { selected_id: current } : {}),
    }),
  );
  return options.items
    .filter((item) => item.eligible)
    .sort((a, b) => Number(b.id === current) - Number(a.id === current))
    .map((item): RecordChoice => ({
      value: item.id,
      code: item.id,
      name: item.name,
      label: item.self_approval ? `${item.name} (you)` : item.name,
      // The plain name finds it again when an earlier answer is reused (F9).
      meta: { name: item.name },
    }));
}

const reasonSchema = z.string().trim().min(3).max(500);
const stepRecord = (target: ActionTarget) => target.record as StepRecord;

function step(
  kind: BankStepKind,
  id: "submit" | "approve" | "reject" | "post" | "reverse",
  options: {
    label: string;
    done: string;
    verbs: readonly string[];
    from: readonly string[];
    permission: string;
    fields?: readonly ActionField[];
    notice?: string;
    to: string;
    offer?: ActionDefinition["offer"];
    manual?: boolean;
    run(
      source: BankDocuments,
      action: ActionContext,
      target: ActionTarget,
      values: Parameters<ActionDefinition["execute"]>[1],
      key: string,
    ): Mutation;
  },
): ActionDefinition {
  const adapter = adapters[kind];
  return {
    id: `bank-${kind}.${id}`,
    mode: "step",
    record: `bank-${kind}`,
    noun: adapter.noun,
    label: options.label,
    done: options.done,
    verbs: options.verbs,
    from: options.from,
    example: adapter.example,
    permissions: [`banking.${kind}.read`, options.permission],
    fields: options.fields ?? [],
    ...(options.notice ? { notice: options.notice } : {}),
    ...(options.offer ? { offer: options.offer } : {}),
    ...(options.manual ? { manual: true } : {}),
    available: (sources) => Boolean(adapter.documents({ sources } as ActionContext)),
    load: (action, identifier) => load(action, kind, identifier),
    execute: async (action, values, key, target) =>
      options.run(adapter.documents(action)!, action, target!, values, key),
    readBack: (action, recordId) => readBack(action, kind, recordId),
    expect: () => ({ state: options.to }),
    refused: (target) => {
      const approver = stepRecord(target).approver_name;
      return id === "approve" || id === "reject"
        ? approver
          ? `The assigned approver is ${approver}.`
          : undefined
        : undefined;
    },
  };
}

function bankSteps(kind: BankStepKind): ActionDefinition[] {
  const noun = adapters[kind].noun;
  return [
    step(kind, "submit", {
      label: "Submit for approval",
      done: "Submitted",
      verbs: ["submit", "activate", "send"],
      from: ["draft"],
      to: "submitted",
      permission: `banking.${kind}.submit`,
      notice: `Once submitted, the ${noun} can't be edited; the approver approves or rejects it.`,
      fields: [
        recordField(
          "approver",
          "Approver",
          "Who should approve it?",
          (action, search) => approvers(action, kind, search),
          { noun: "approver" },
        ),
      ],
      async run(source, action, target, values, key) {
        const approver = valueOf(values, "approver")!;
        let version = target.version;
        // The approver is part of the draft; it is set first when it changes.
        if (stepRecord(target).approver_user_id !== approver)
          version = (
            await source.update(
              action.context,
              target.id,
              { expected_version: version, approver_user_id: approver } as never,
              `${key}:approver`,
              randomUUID(),
            )
          ).version;
        return source.submit(
          action.context,
          target.id,
          submitBankPaymentRequestSchema.parse({ expected_version: version }) as never,
          `${key}:submit`,
          randomUUID(),
        );
      },
    }),
    step(kind, "approve", {
      label: "Approve",
      done: "Approved",
      verbs: ["approve"],
      from: ["submitted"],
      to: "approved",
      permission: `banking.${kind}.approve`,
      notice: "Once approved it can be posted to the ledger.",
      offer: (facts) => facts.may_decide === "true",
      run: (source, action, target, _values, key) =>
        source.decide(
          action.context,
          target.id,
          decideBankPaymentRequestSchema.parse({ action: "approve", expected_version: target.version }) as never,
          key,
          randomUUID(),
        ),
    }),
    step(kind, "reject", {
      label: "Reject",
      done: "Rejected",
      verbs: ["reject", "decline"],
      from: ["submitted"],
      to: "rejected",
      permission: `banking.${kind}.approve`,
      offer: (facts) => facts.may_decide === "true",
      fields: [
        textField("reason", "Reason", "Why is it rejected?", reasonSchema, {
          required: true,
          hint: "Give a reason of 3 to 500 characters.",
        }),
      ],
      run: (source, action, target, values, key) =>
        source.decide(
          action.context,
          target.id,
          decideBankPaymentRequestSchema.parse({
            action: "reject",
            expected_version: target.version,
            reason: valueOf(values, "reason"),
          }) as never,
          key,
          randomUUID(),
        ),
    }),
    step(kind, "post", {
      label: "Post to the ledger",
      done: "Posted",
      verbs: ["post"],
      from: ["approved"],
      to: "posted",
      permission: `banking.${kind}.post`,
      notice:
        kind === "revaluation"
          ? "Posting writes the unrealized gain or loss to the ledger; it reverses automatically on the first day of the next open period."
          : "Posting writes the journal entry to the ledger; afterwards it can only be reversed.",
      run: (source, action, target, _values, key) =>
        source.post(
          action.context,
          target.id,
          postBankPaymentRequestSchema.parse({ expected_version: target.version }) as never,
          key,
          randomUUID(),
        ),
    }),
    step(kind, "reverse", {
      label: "Reverse",
      done: "Reversed",
      verbs: ["reverse"],
      from: ["posted"],
      to: "reversed",
      permission: `banking.${kind}.reverse`,
      notice: "Reversing posts an opposite journal entry; the original stays in the ledger.",
      manual: true,
      fields: [
        textField("reason", "Reason", "Why is it reversed?", reasonSchema, {
          required: true,
          hint: "Give a reason of 3 to 500 characters.",
        }),
      ],
      run: (source, action, target, values, key) =>
        source.reverse(
          action.context,
          target.id,
          reverseBankPaymentRequestSchema.parse({
            expected_version: target.version,
            reason: valueOf(values, "reason"),
          }) as never,
          key,
          randomUUID(),
        ),
    }),
  ];
}

export const bankingSteps: readonly ActionDefinition[] = (
  ["payment", "receipt", "transfer", "revaluation"] as const
).flatMap(bankSteps);
