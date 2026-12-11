import { randomUUID } from "node:crypto";
import {
  bankAccountDirectoryQuerySchema,
  bankPaymentNominalAccountDirectoryQuerySchema,
  bankReconciliationAdjustmentKindSchema,
  bankReconciliationDirectoryQuerySchema,
  bankStatementImportDirectoryQuerySchema,
  createBankReconciliationAdjustmentRequestSchema,
  createBankReconciliationRequestSchema,
  decideBankReconciliationAdjustmentRequestSchema,
  decideBankReconciliationRequestSchema,
  type BankReconciliationDetail,
  type BankReconciliationLedgerCandidate,
  type BankReconciliationSummary,
  type BankStatementImportDetail,
} from "@nexora/contracts";
import { z } from "zod";
import {
  choiceField,
  companyToday,
  dateField,
  money,
  parseDate,
  readableDate,
  recordField,
  textField,
  valueOf,
  type ActionContext,
  type ActionDefinition,
  type ActionField,
  type ActionTarget,
  type FieldValues,
  type ReadBack,
  type RecordChoice,
} from "./fields.js";

/**
 * Bank reconciliation from the chat (assistant plan, Phase B, U6). The user names the
 * bank account and the statement's closing balance; the statement date (today unless
 * said), the period (from the day after the last approved reconciliation) and the
 * opening balance come from Banking's own reconciliation setup. Confirming creates a
 * manual reconciliation and ticks every uncleared ledger line up to the statement
 * date; the difference is then reported with the ticked lines that would explain it.
 * Unticking or ticking a line, submitting and approving are each their own confirmed
 * step, and every rule (zero difference before submitting, maker-checker) is Banking's.
 *
 * Adjustments (bank charges, interest) are made by Banking only against a line of an
 * imported statement; finalizing an import is a confirmed step too. Uploading a
 * statement file stays on the screen.
 */

const recon = (action: ActionContext) => action.sources.reconciliations!;
const zero = (amount: string) => /^-?0(?:\.0+)?$/.test(amount);
const open = ["draft", "in_progress"] as const;
const stateNames: Record<string, string> = {
  draft: "Draft",
  in_progress: "In progress",
  submitted: "Waiting for approval",
  approved: "Approved",
};
const shownState = (state: string) => stateNames[state] ?? state;

// ——— Amounts ———

const units = (amount: string) => {
  const [whole = "0", fraction = ""] = amount.replace(/^-/, "").split(".");
  const value = BigInt(whole) * 100_000_000n + BigInt((fraction + "00000000").slice(0, 8));
  return amount.startsWith("-") ? -value : value;
};
const decimal = (value: bigint) => {
  const negative = value < 0n;
  const magnitude = negative ? -value : value;
  const text = `${magnitude / 100_000_000n}.${(magnitude % 100_000_000n).toString().padStart(8, "0")}`;
  return `${negative ? "-" : ""}${text}`;
};
/** "PKR -1,250.50" for a signed amount. */
const signed = (amount: string, currency: string) =>
  `${currency} ${amount.startsWith("-") ? "-" : ""}${money(amount.replace(/^-/, "") || "0")}`;

/** A statement balance as people type it, possibly overdrawn: "250,000", "-1,250.50", "(1,250.50)". */
function balanceField(key: string, label: string, prompt: string): ActionField {
  return {
    key,
    label,
    prompt,
    required: true,
    input: "amount",
    async parse(text) {
      let cleaned = text.trim().replace(/^[a-z]{3}\s*/i, "");
      let negative = false;
      const bracketed = /^\((.+)\)$/.exec(cleaned);
      if (bracketed) [negative, cleaned] = [true, bracketed[1]!.trim()];
      const overdrawn = /\s*\b(?:dr|overdrawn)$/i.exec(cleaned);
      if (overdrawn) [negative, cleaned] = [true, cleaned.slice(0, overdrawn.index).trim()];
      if (cleaned.startsWith("-")) [negative, cleaned] = [true, cleaned.slice(1).trim()];
      cleaned = cleaned.replace(/(?<=\d),(?=\d{3}\b)/g, "");
      if (!/^\d{1,30}(?:\.\d{1,8})?$/.test(cleaned))
        return { error: "Enter the statement's closing balance, such as 250000, 1,250.50 or -3,000 when overdrawn." };
      const isZero = /^0+(?:\.0+)?$/.test(cleaned);
      return {
        value: negative && !isZero ? `-${cleaned}` : cleaned,
        display: `${negative && !isZero ? "-" : ""}${money(cleaned)}`,
      };
    },
  };
}

// ——— Bank accounts and their reconciliations ———

/** Every reconciliation of the company (newest first), for the last approved and any open one per account. */
async function reconciliations(action: ActionContext): Promise<BankReconciliationSummary[]> {
  return (
    await recon(action).list(
      action.context,
      bankReconciliationDirectoryQuerySchema.parse({ company_id: action.company, limit: 100 }),
    )
  ).items;
}

async function accountChoices(action: ActionContext, search: string): Promise<RecordChoice[]> {
  const [accounts, existing] = await Promise.all([
    action.sources.bankAccounts!.listAccounts(
      action.context,
      bankAccountDirectoryQuerySchema.parse({
        company_id: action.company,
        state: "active",
        search: search || undefined,
        limit: 50,
      }),
    ),
    reconciliations(action),
  ]);
  return accounts.items.map((account) => {
    const mine = existing.filter((item) => item.bank_account_id === account.id);
    const last = mine
      .filter((item) => item.state === "approved")
      .map((item) => item.statement_date)
      .sort()
      .at(-1);
    const unfinished = mine.find((item) => item.state !== "approved");
    return {
      value: account.id,
      code: account.reference,
      name: account.account_name,
      label: `${account.account_name} (${account.currency})`,
      meta: {
        name: account.account_name,
        currency: account.currency,
        last: last ?? "",
        unfinished: unfinished ? `${unfinished.statement_reference}|${unfinished.state}` : "",
      },
    };
  });
}

const accountField: ActionField = (() => {
  const base = recordField("bank_account", "Bank account", "Which bank account are you reconciling?", accountChoices, {
    noun: "active bank account",
    sends: "bank_account_id",
  });
  return {
    ...base,
    // One reconciliation at a time per account: an unfinished one is finished first.
    async parse(text, action, scope) {
      const parsed = await base.parse(text, action, scope);
      if ("error" in parsed || !parsed.meta?.unfinished) return parsed;
      const [reference, state] = parsed.meta.unfinished.split("|");
      return {
        error: `${parsed.meta.name} already has a reconciliation ${state === "submitted" ? "waiting for approval" : "in progress"} (${reference}). ${
          state === "submitted"
            ? `It can be approved: ask "approve bank reconciliation for ${parsed.meta.name}".`
            : `Finish it first: ask "submit bank reconciliation for ${parsed.meta.name}", or untick a line.`
        }`,
      };
    },
  };
})();

const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
/** The first day covered: after the last approved reconciliation, or as answered for a first one. */
const periodStart = (values: FieldValues) =>
  values.bank_account?.meta?.last ? nextDay(values.bank_account.meta.last) : valueOf(values, "period_start");

const periodField: ActionField = {
  key: "period_start",
  label: "From",
  prompt:
    "This is the first reconciliation of this account. From which date should it cover? Everything posted before then counts as already cleared, and the ledger balance the day before is the opening balance.",
  required: true,
  input: "date",
  applies: (scope) => Boolean(scope.values.bank_account && !scope.values.bank_account.meta?.last),
  async choices(_action, scope) {
    const end = valueOf(scope.values, "statement_date");
    if (!end) return [];
    return [
      { label: "Start of the statement's month", value: `${end.slice(0, 8)}01` },
      { label: "Start of the year", value: `${end.slice(0, 4)}-01-01` },
    ];
  },
  async parse(text, action, scope) {
    // A suggestion is sent by its label when clicked.
    const suggested = (await periodField.choices!(action, scope)).find(
      (choice) => choice.label.toLowerCase() === text.trim().toLowerCase(),
    );
    const day = suggested?.value ?? parseDate(text, await companyToday(action));
    if (!day) return { error: "Enter a date such as 1 Dec 2026 or 01/12/2026 (day first)." };
    const end = valueOf(scope.values, "statement_date");
    if (end && day > end) return { error: `It must be on or before the statement date, ${readableDate(end)}.` };
    return { value: day, display: readableDate(day) };
  },
};

/** Banking's own setup for the answers: the opening balance and the uncleared lines up to the statement date. */
async function setup(action: ActionContext, values: FieldValues) {
  const account = values.bank_account?.value;
  const end = valueOf(values, "statement_date");
  const start = periodStart(values);
  if (!account || !end || !start) return undefined;
  return recon(action).setup(action.context, {
    company_id: action.company,
    bank_account_id: account,
    period_start: start,
    period_end: end,
    statement_date: end,
  });
}

const reconciliationCreate: ActionDefinition = {
  id: "bank-reconciliation.create",
  mode: "create",
  record: "bank-reconciliation",
  noun: "bank reconciliation",
  label: "Reconcile a bank account",
  permissions: ["banking.reconciliation.create", "banking.reconciliation.match", "banking.reconciliation.read"],
  available: (sources) => Boolean(sources.reconciliations && sources.bankAccounts),
  fields: [
    accountField,
    {
      ...balanceField("closing_balance", "Closing balance", "What is the closing balance on the bank statement?"),
      sends: "closing_statement_balance",
    },
    {
      ...dateField("statement_date", "Statement date", "What is the statement date?", { notFuture: true }),
      sends: "statement_date",
    },
    { ...periodField, sends: "period_start" },
    {
      ...textField(
        "statement_reference",
        "Statement reference",
        "Is there a statement reference, such as its number? Skip to use MANUAL and the date.",
        createBankReconciliationRequestSchema.shape.statement_reference,
        { hint: "Enter a reference of up to 128 characters." },
      ),
      skipped: "MANUAL and the date",
    },
  ],
  form: {
    schema: createBankReconciliationRequestSchema,
    set: {
      company_id: "The company in use.",
      method: "manual_tick: the ledger lines are ticked in the chat; a statement import is matched on the screen.",
      import_id: "None for a manual reconciliation.",
      reconciliation_date: "Today in the company.",
      period_end: "The statement date.",
      opening_statement_balance:
        "Worked out by Banking: the last approved closing balance, or the ledger before the period.",
    },
  },
  async preview(action, values) {
    const found = await setup(action, values);
    if (!found) return {};
    const currency = found.currency;
    const expected =
      units(found.opening_statement_balance) + units(found.available_receipts) - units(found.available_payments);
    const difference = units(valueOf(values, "closing_balance") ?? "0") - expected;
    const opening =
      found.opening_balance_source === "last_approved_reconciliation"
        ? `${signed(found.opening_statement_balance, currency)} (closing balance of the reconciliation approved for ${readableDate(found.last_approved_statement_date!)})`
        : `${signed(found.opening_statement_balance, currency)} (ledger balance before ${readableDate(periodStart(values)!)})`;
    return {
      rows: [
        {
          field: "Period",
          value: `${readableDate(periodStart(values)!)} to ${readableDate(valueOf(values, "statement_date")!)}`,
        },
        { field: "Opening balance", value: opening },
        {
          field: "Uncleared lines to tick",
          value: `${found.available_transaction_count}: money in ${signed(found.available_receipts, currency)}, money out ${signed(found.available_payments, currency)}`,
        },
        { field: "Expected closing balance", value: signed(decimal(expected), currency) },
        { field: "Difference", value: signed(decimal(difference), currency) },
      ],
    };
  },
  notice:
    "Confirming creates the reconciliation and ticks every uncleared ledger line up to the statement date; you can untick lines that haven't reached the bank.",
  async execute(action, values, key) {
    const date = valueOf(values, "statement_date")!;
    const input = createBankReconciliationRequestSchema.parse({
      company_id: action.company,
      bank_account_id: values.bank_account!.value,
      method: "manual_tick",
      reconciliation_date: await companyToday(action),
      statement_date: date,
      period_start: periodStart(values),
      period_end: date,
      statement_reference: valueOf(values, "statement_reference") ?? `MANUAL-${date}`,
      closing_statement_balance: valueOf(values, "closing_balance"),
    });
    const created = await recon(action).create(action.context, input, `${key}:create`, randomUUID());
    const detail = await recon(action).get(action.context, created.id);
    let version = detail.version;
    // Every uncleared line up to the statement date, each ticked as the screen's checkbox does.
    for (const line of detail.ledger_candidates.filter(
      (candidate) =>
        !candidate.matched && !candidate.reversed && !candidate.manual_selected && candidate.posting_date <= date,
    ))
      version = (
        await recon(action).setManualSelection(
          action.context,
          created.id,
          { expected_version: version, journal_line_id: line.journal_line_id, selected: true },
          `${key}:tick:${line.journal_line_id}`,
          randomUUID(),
        )
      ).reconciliation_version;
    return { id: created.id };
  },
  readBack: (action, id) => reconciliationReadBack(action, id),
  expect: (values) => ({ account: values.bank_account?.meta?.name ?? "" }),
};

// ——— The difference, explained ———

/** The line as the user names it: its reference, else its journal number. */
const lineName = (line: BankReconciliationLedgerCandidate) => line.reference ?? line.journal_entry_number;
const lineText = (line: BankReconciliationLedgerCandidate) =>
  `${lineName(line)} (${line.direction === "money_in" ? "in" : "out"} ${line.currency} ${money(line.amount)}, ${readableDate(line.posting_date)})`;

/**
 * Ticked lines that would explain the difference if they haven't reached the bank: one
 * line, else two, whose unticking brings the difference to zero.
 */
export function explainingLines(detail: Pick<BankReconciliationDetail, "ledger_candidates" | "balances">) {
  const gap = units(detail.balances.difference);
  if (gap === 0n) return [];
  const ticked = detail.ledger_candidates.filter((line) => line.manual_selected && !line.reversed);
  // Unticking money in lowers the expected balance (raising the difference); money out the opposite.
  const effect = (line: BankReconciliationLedgerCandidate) =>
    line.direction === "money_in" ? units(line.amount) : -units(line.amount);
  const single = ticked.filter((line) => effect(line) === -gap).slice(0, 3);
  if (single.length) return single.map((line) => [line]);
  if (ticked.length > 300) return [];
  const pairs: BankReconciliationLedgerCandidate[][] = [];
  for (let first = 0; first < ticked.length && pairs.length < 2; first++)
    for (let second = first + 1; second < ticked.length && pairs.length < 2; second++)
      if (effect(ticked[first]!) + effect(ticked[second]!) === -gap) pairs.push([ticked[first]!, ticked[second]!]);
  return pairs;
}

function gapNote(detail: BankReconciliationDetail) {
  const currency = detail.balances.currency;
  const difference = signed(detail.balances.difference, currency);
  if (zero(detail.balances.difference)) return "It balances: the ticked ledger lines agree with the statement.";
  const found = explainingLines(detail);
  if (found.length)
    return `Difference ${difference}: ${found[0]!.map(lineText).join(" and ")} would explain it if not yet in the bank; say "untick ${lineName(found[0]![0]!)}".`;
  return `Difference ${difference}: no ticked line or pair matches it. It may be a bank charge or interest not yet recorded (ask "add an expense" or "record a bank receipt", then tick it), or check the closing balance.`;
}

const accountLabel = (detail: Pick<BankReconciliationSummary, "bank_account_name">) =>
  `for ${detail.bank_account_name}`;

async function reconciliationReadBack(action: ActionContext, id: string): Promise<ReadBack> {
  const detail = await recon(action).get(action.context, id);
  const currency = detail.balances.currency;
  const me = action.context.actor.userId;
  return {
    name: `(${shownState(detail.state).toLowerCase()}, difference ${signed(detail.balances.difference, currency)})`,
    evidence: {
      source: "bank-reconciliation",
      record_id: detail.id,
      label: accountLabel(detail),
      detail: `${shownState(detail.state)} · statement ${detail.statement_reference} of ${readableDate(detail.statement_date)} · closing ${signed(detail.balances.closing_statement_balance, currency)} · difference ${signed(detail.balances.difference, currency)}`,
    },
    facts: {
      account: detail.bank_account_name,
      state: detail.state,
      balanced: String(zero(detail.balances.difference)),
      may_decide: String(![detail.prepared_by, detail.submitted_by].includes(me)),
    },
    note:
      detail.state === "submitted"
        ? "It is waiting for an independent approver."
        : detail.state === "approved"
          ? "It is approved: the ticked lines are now reconciled."
          : gapNote(detail),
  };
}

// ——— Steps on a reconciliation ———

/** The account (or statement reference) a request names, without "for", "of" or "the". */
const named = (identifier: string) =>
  identifier
    .trim()
    .replace(/^(?:for|of|on)\s+/i, "")
    .replace(/^the\s+/i, "")
    .replace(/\s+(?:bank\s+)?account$/i, "")
    .toLowerCase();

/** "*": the only reconciliation in one of `states`; otherwise the one whose account or statement reference is named. */
async function findReconciliation(action: ActionContext, identifier: string, states: readonly string[]) {
  const candidates = (await reconciliations(action)).filter((item) => states.includes(item.state));
  const wanted = named(identifier);
  const found =
    identifier === "*"
      ? candidates
      : candidates.filter(
          (item) =>
            item.statement_reference.toLowerCase() === wanted ||
            item.bank_account_name.toLowerCase() === wanted ||
            item.bank_account_name.toLowerCase().includes(wanted),
        );
  return found.length === 1 ? found[0] : undefined;
}

function reconciliationTarget(detail: BankReconciliationDetail, extra: Record<string, unknown> = {}): ActionTarget {
  const currency = detail.balances.currency;
  return {
    id: detail.id,
    code: accountLabel(detail),
    name: "",
    version: detail.version,
    state: detail.state,
    record: { detail, ...extra },
    values: {},
    facts: [
      { field: "Bank account", value: detail.bank_account_name },
      { field: "Statement", value: `${detail.statement_reference} of ${readableDate(detail.statement_date)}` },
      { field: "Closing balance", value: signed(detail.balances.closing_statement_balance, currency) },
      { field: "Ticked lines", value: String(detail.balances.matched_count) },
      { field: "Difference", value: signed(detail.balances.difference, currency) },
      { field: "Status", value: shownState(detail.state) },
    ],
  };
}

const detailOf = (target: ActionTarget) => (target.record as { detail: BankReconciliationDetail }).detail;
const reasonSchema = z.string().trim().min(3).max(500);

function reconciliationStep(
  id: "submit" | "approve" | "reject",
  options: {
    label: string;
    done: string;
    verbs: readonly string[];
    from: readonly string[];
    permission: string;
    notice?: string;
    fields?: readonly ActionField[];
    offer?: ActionDefinition["offer"];
    run(action: ActionContext, target: ActionTarget, values: FieldValues, key: string): Promise<{ id: string }>;
  },
): ActionDefinition {
  return {
    id: `bank-reconciliation.${id}`,
    mode: "step",
    record: "bank-reconciliation",
    noun: "bank reconciliation",
    label: options.label,
    done: options.done,
    verbs: options.verbs,
    from: options.from,
    example: "for Scale Test Operating Bank",
    permissions: ["banking.reconciliation.read", options.permission],
    fields: options.fields ?? [],
    ...(options.notice ? { notice: options.notice } : {}),
    ...(options.offer ? { offer: options.offer } : {}),
    available: (sources) => Boolean(sources.reconciliations),
    async load(action, identifier) {
      // Any state, so a reconciliation in the wrong one is named with what can be done instead.
      const found = await findReconciliation(
        action,
        identifier,
        ["draft", "in_progress", "submitted", "approved"].filter(
          (state) => identifier !== "*" || options.from.includes(state),
        ),
      );
      return found && reconciliationTarget(await recon(action).get(action.context, found.id));
    },
    missing: (identifier) =>
      identifier === "*"
        ? `I couldn't tell which bank reconciliation you mean. Name its bank account, for example "${options.verbs[0]} bank reconciliation for Scale Test Operating Bank".`
        : `I couldn't find exactly one bank reconciliation ${/^(?:for|of|on)\s/i.test(identifier.trim()) ? identifier.trim() : `for "${identifier.trim()}"`}. Ask "list bank reconciliations" to see them.`,
    execute: (action, values, key, target) => options.run(action, target!, values, key),
    readBack: (action, recordId) => reconciliationReadBack(action, recordId),
    expect: () => ({}),
    // Banking submits only a balanced reconciliation: the summary says so and explains the gap first.
    ...(id === "submit"
      ? {
          problem: (_values: FieldValues, target?: ActionTarget) =>
            target && !zero(detailOf(target).balances.difference)
              ? `Banking submits a reconciliation only when the difference is zero. ${gapNote(detailOf(target))}`
              : undefined,
        }
      : {}),
    refused: (target) => {
      const detail = detailOf(target);
      return id === "submit" && !zero(detail.balances.difference) ? gapNote(detail) : undefined;
    },
  };
}

const reconciliationSteps: ActionDefinition[] = [
  reconciliationStep("submit", {
    label: "Submit for approval",
    done: "Submitted",
    verbs: ["submit", "activate", "send"],
    from: open,
    permission: "banking.reconciliation.submit",
    notice: "Once submitted, nothing can be ticked or unticked; an independent approver approves it.",
    offer: (facts) => facts.balanced === "true",
    run: (action, target, _values, key) =>
      recon(action).submit(action.context, target.id, { expected_version: target.version }, key, randomUUID()),
  }),
  reconciliationStep("approve", {
    label: "Approve",
    done: "Approved",
    verbs: ["approve"],
    from: ["submitted"],
    permission: "banking.reconciliation.approve",
    notice: "Approving marks the ticked ledger lines as reconciled.",
    offer: (facts) => facts.may_decide === "true",
    run: (action, target, _values, key) =>
      recon(action).decide(
        action.context,
        target.id,
        decideBankReconciliationRequestSchema.parse({ action: "approve", expected_version: target.version }),
        key,
        randomUUID(),
      ),
  }),
  reconciliationStep("reject", {
    label: "Reject",
    done: "Rejected",
    verbs: ["reject", "decline"],
    from: ["submitted"],
    permission: "banking.reconciliation.approve",
    offer: (facts) => facts.may_decide === "true",
    fields: [
      textField("reason", "Reason", "Why is it rejected?", reasonSchema, {
        required: true,
        hint: "Give a reason of 3 to 500 characters.",
      }),
    ],
    run: (action, target, values, key) =>
      recon(action).decide(
        action.context,
        target.id,
        decideBankReconciliationRequestSchema.parse({
          action: "reject",
          expected_version: target.version,
          reason: valueOf(values, "reason"),
        }),
        key,
        randomUUID(),
      ),
  }),
];

/** Ticking or unticking one ledger line ("untick BP-2026-00000012") on the open manual reconciliation holding it. */
function selectionStep(select: boolean): ActionDefinition {
  const verb = select ? "tick" : "untick";
  return {
    id: `bank-reconciliation.${verb}`,
    mode: "step",
    record: "bank-reconciliation",
    noun: "bank reconciliation",
    label: select ? "Tick a line" : "Untick a line",
    done: select ? "Ticked a line on" : "Unticked a line on",
    verbs: [verb],
    from: open,
    example: "BP-2026-00000012",
    manual: true,
    permissions: ["banking.reconciliation.read", "banking.reconciliation.match"],
    fields: [],
    available: (sources) => Boolean(sources.reconciliations),
    async load(action, identifier) {
      const wanted = identifier.trim().toLowerCase();
      const manual = (await reconciliations(action)).filter(
        (item) => item.method === "manual_tick" && (open as readonly string[]).includes(item.state),
      );
      const hits: { detail: BankReconciliationDetail; line: BankReconciliationLedgerCandidate }[] = [];
      for (const item of manual) {
        const detail = await recon(action).get(action.context, item.id);
        for (const line of detail.ledger_candidates)
          if (
            !line.reversed &&
            line.manual_selected !== select &&
            [line.reference, line.journal_entry_number].some((text) => text?.toLowerCase() === wanted)
          )
            hits.push({ detail, line });
      }
      if (hits.length !== 1) return undefined;
      const { detail, line } = hits[0]!;
      const target = reconciliationTarget(detail, { line });
      return { ...target, facts: [{ field: select ? "Tick" : "Untick", value: lineText(line) }, ...target.facts!] };
    },
    missing: (identifier) =>
      `I couldn't find "${identifier.trim()}" among the ${select ? "unticked" : "ticked"} lines of an open manual bank reconciliation. Use the line's reference or journal number as the reconciliation shows it.`,
    async execute(action, _values, key, target) {
      const { line } = target!.record as { line: BankReconciliationLedgerCandidate };
      await recon(action).setManualSelection(
        action.context,
        target!.id,
        { expected_version: target!.version, journal_line_id: line.journal_line_id, selected: select },
        key,
        randomUUID(),
      );
      return { id: target!.id };
    },
    readBack: (action, id) => reconciliationReadBack(action, id),
    expect: () => ({}),
  };
}

// ——— Adjustments (on an imported statement's line) ———

const adjustments = (action: ActionContext) => action.sources.adjustments!;
const kindNames: Record<string, string> = {
  bank_charge: "Bank charge",
  interest_earned: "Interest earned",
  unidentified_credit: "Unidentified credit",
  unidentified_debit: "Unidentified debit",
  other: "Other",
};

/** Open reconciliations made from an imported statement: the only ones that take adjustments. */
async function importedOpen(action: ActionContext) {
  return (await reconciliations(action)).filter(
    (item) => item.method === "statement_import" && (open as readonly string[]).includes(item.state),
  );
}

const manualOnlyHelp =
  'Adjustments (a bank charge, interest) are made against a line of an imported bank statement that has no ledger match, and no reconciliation from an imported statement is in progress. In a manual reconciliation, record a bank charge as a bank payment (ask "add an expense") or interest as a bank receipt, then tick it.';

/** Statement lines with no confirmed match and no adjustment yet. */
function unmatchedLines(detail: BankReconciliationDetail) {
  const matched = new Set(
    detail.matches.filter((match) => match.state === "confirmed").map((match) => match.statement_line_id),
  );
  const adjusted = new Set(
    detail.adjustments.filter((entry) => entry.state !== "reversed").map((entry) => entry.statement_line_id),
  );
  return detail.statement_lines.filter(
    (line) => line.inclusion_state === "included" && !matched.has(line.id) && !adjusted.has(line.id),
  );
}

const adjustmentCode = (id: string) =>
  `ADJ-${id
    .replace(/[^a-z0-9]/gi, "")
    .slice(-8)
    .toUpperCase()}`;

const adjustmentCreate: ActionDefinition = {
  id: "bank-reconciliation-adjustment.create",
  mode: "create",
  record: "bank-reconciliation-adjustment",
  noun: "reconciliation adjustment",
  label: "New reconciliation adjustment",
  permissions: ["banking.reconciliation_adjustment.create", "banking.reconciliation.read"],
  available: (sources) => Boolean(sources.reconciliations && sources.adjustments && sources.payments),
  async prepare(action) {
    return (await importedOpen(action)).length ? undefined : { status: "help", message: manualOnlyHelp, links: [] };
  },
  fields: [
    {
      ...recordField(
        "reconciliation",
        "Reconciliation",
        "Which reconciliation is it for?",
        async (action, search) =>
          (await importedOpen(action))
            .filter(
              (item) =>
                !search ||
                `${item.bank_account_name} ${item.statement_reference}`.toLowerCase().includes(search.toLowerCase()),
            )
            .map((item) => ({
              value: item.id,
              code: item.statement_reference,
              name: item.bank_account_name,
              label: `${item.bank_account_name} · ${item.statement_reference}`,
            })),
        { noun: "reconciliation from an imported statement" },
      ),
      under: true,
    },
    recordField(
      "statement_line",
      "Statement line",
      "Which statement line is it for?",
      async (action, search, scope) => {
        const id = scope.values.reconciliation?.value;
        if (!id) return [];
        const detail = await recon(action).get(action.context, id);
        return unmatchedLines(detail)
          .map((line) => {
            const text = `Row ${line.source_row_number}: ${line.transaction_date ? readableDate(line.transaction_date) : "no date"} · ${
              line.direction === "money_in" ? "in" : "out"
            } ${line.currency} ${money((line.amount ?? "0") || "0")}${line.details ? ` · ${line.details}` : ""}`;
            return {
              value: line.id,
              code: `Row ${line.source_row_number}`,
              name: line.reference ?? "",
              label: text.slice(0, 120),
            };
          })
          .filter((choice) => !search || choice.label.toLowerCase().includes(search.toLowerCase()));
      },
      { noun: "unmatched statement line", sends: "statement_line_id" },
    ),
    choiceField("kind", "Kind", "What is it?", async () =>
      bankReconciliationAdjustmentKindSchema.options.map((kind) => ({ label: kindNames[kind]!, value: kind })),
    ),
    recordField(
      "offset",
      "Account",
      "Which ledger account takes the other side (for a bank charge, the bank charges expense)?",
      async (action, search, scope) => {
        const kind = valueOf(scope.values, "kind");
        const type = kind === "bank_charge" ? "expense" : kind === "interest_earned" ? "revenue" : undefined;
        const directory = await action.sources.payments!.listNominalAccounts(
          action.context,
          bankPaymentNominalAccountDirectoryQuerySchema.parse({
            company_id: action.company,
            search: search || undefined,
            ...(type && !search ? { account_type: type } : {}),
            limit: 50,
          }),
        );
        return directory.items.map((account) => ({
          value: account.id,
          code: account.code,
          name: account.name,
          label: `${account.code} · ${account.name}`,
        }));
      },
      { noun: "ledger account", sends: "offset_nominal_id" },
    ),
    textField(
      "narrative",
      "Narrative",
      "Describe it for the journal (3 to 500 characters).",
      createBankReconciliationAdjustmentRequestSchema.shape.narrative,
      {
        required: true,
        hint: "Describe it in 3 to 500 characters.",
      },
    ),
  ],
  form: {
    schema: createBankReconciliationAdjustmentRequestSchema,
    set: { expected_version: "The reconciliation's version when it is saved." },
  },
  notice: "The adjustment is saved as a draft; it is submitted, approved and posted as its own steps.",
  async execute(action, values, key) {
    const reconciliation = values.reconciliation!.value;
    const detail = await recon(action).get(action.context, reconciliation);
    const saved = await adjustments(action).create(
      action.context,
      reconciliation,
      createBankReconciliationAdjustmentRequestSchema.parse({
        expected_version: detail.version,
        statement_line_id: values.statement_line!.value,
        kind: valueOf(values, "kind"),
        offset_nominal_id: values.offset!.value,
        narrative: valueOf(values, "narrative"),
      }),
      key,
      randomUUID(),
    );
    return { id: `${reconciliation}::${saved.adjustment.id}` };
  },
  readBack: (action, id) => adjustmentReadBack(action, id),
  expect: (values) => ({ kind: valueOf(values, "kind") ?? "", state: "draft" }),
};

const adjustmentStates: Record<string, string> = {
  draft: "Draft",
  submitted: "Waiting for approval",
  approved: "Approved, not posted",
  posted: "Posted",
  reversed: "Reversed",
};

async function adjustmentReadBack(action: ActionContext, id: string): Promise<ReadBack> {
  const [reconciliation, adjustmentId] = id.split("::") as [string, string];
  const entry = await adjustments(action).get(action.context, reconciliation, adjustmentId);
  const amount = `${entry.currency} ${money(entry.amount || "0")}`;
  return {
    name: `(${(adjustmentStates[entry.state] ?? entry.state).toLowerCase()}, ${kindNames[entry.kind]!.toLowerCase()} ${amount})`,
    evidence: {
      source: "bank-reconciliation",
      record_id: reconciliation,
      label: adjustmentCode(entry.id),
      detail: `${kindNames[entry.kind]} · ${amount} · ${entry.offset_nominal_code} ${entry.offset_nominal_name} · ${adjustmentStates[entry.state] ?? entry.state}`,
    },
    facts: {
      kind: entry.kind,
      state: entry.state,
      may_decide: String(![entry.created_by, entry.submitted_by].includes(action.context.actor.userId)),
    },
  };
}

/** The adjustment named by its code (ADJ-…), on any reconciliation of the company. */
async function findAdjustment(action: ActionContext, identifier: string): Promise<ActionTarget | undefined> {
  const wanted = identifier.trim().toUpperCase();
  for (const item of await reconciliations(action)) {
    if (item.method !== "statement_import") continue;
    const detail = await recon(action).get(action.context, item.id);
    const entry = detail.adjustments.find((candidate) => adjustmentCode(candidate.id) === wanted);
    if (!entry) continue;
    const amount = `${entry.currency} ${money(entry.amount || "0")}`;
    return {
      id: `${item.id}::${entry.id}`,
      code: adjustmentCode(entry.id),
      name: "",
      version: entry.version,
      state: entry.state,
      record: { reconciliation: item.id, adjustment: entry.id },
      values: {},
      facts: [
        { field: "Reconciliation", value: `${item.bank_account_name} · ${item.statement_reference}` },
        { field: "Kind", value: kindNames[entry.kind]! },
        { field: "Amount", value: amount },
        { field: "Account", value: `${entry.offset_nominal_code} · ${entry.offset_nominal_name}` },
        { field: "Status", value: adjustmentStates[entry.state] ?? entry.state },
      ],
    };
  }
  return undefined;
}

function adjustmentStep(
  id: "submit" | "approve" | "reject" | "post",
  options: {
    label: string;
    done: string;
    verbs: readonly string[];
    from: readonly string[];
    permission: string;
    notice?: string;
  },
): ActionDefinition {
  return {
    id: `bank-reconciliation-adjustment.${id}`,
    mode: "step",
    record: "bank-reconciliation-adjustment",
    noun: "reconciliation adjustment",
    label: options.label,
    done: options.done,
    verbs: options.verbs,
    from: options.from,
    example: "ADJ-1A2B3C4D",
    permissions: ["banking.reconciliation_adjustment.read", options.permission],
    fields:
      id === "reject"
        ? [
            textField("reason", "Reason", "Why is it rejected?", reasonSchema, {
              required: true,
              hint: "Give a reason of 3 to 500 characters.",
            }),
          ]
        : [],
    ...(options.notice ? { notice: options.notice } : {}),
    ...(id === "approve" || id === "reject"
      ? { offer: (facts: Record<string, string>) => facts.may_decide === "true" }
      : {}),
    available: (sources) => Boolean(sources.reconciliations && sources.adjustments),
    load: findAdjustment,
    async execute(action, values, key, target) {
      const { reconciliation, adjustment } = target!.record as { reconciliation: string; adjustment: string };
      const input = { expected_version: target!.version };
      const source = adjustments(action);
      if (id === "submit") await source.submit(action.context, reconciliation, adjustment, input, key, randomUUID());
      else if (id === "post") await source.post(action.context, reconciliation, adjustment, input, key, randomUUID());
      else
        await source.decide(
          action.context,
          reconciliation,
          adjustment,
          decideBankReconciliationAdjustmentRequestSchema.parse({
            action: id,
            ...input,
            ...(id === "reject" ? { reason: valueOf(values, "reason") } : {}),
          }),
          key,
          randomUUID(),
        );
      return { id: target!.id };
    },
    readBack: (action, recordId) => adjustmentReadBack(action, recordId),
    expect: () => ({}),
  };
}

const adjustmentSteps = [
  adjustmentStep("submit", {
    label: "Submit for approval",
    done: "Submitted",
    verbs: ["submit", "activate", "send"],
    from: ["draft"],
    permission: "banking.reconciliation_adjustment.submit",
  }),
  adjustmentStep("approve", {
    label: "Approve",
    done: "Approved",
    verbs: ["approve"],
    from: ["submitted"],
    permission: "banking.reconciliation_adjustment.approve",
    notice: "Once approved it can be posted to the ledger.",
  }),
  adjustmentStep("reject", {
    label: "Reject",
    done: "Rejected",
    verbs: ["reject", "decline"],
    from: ["submitted"],
    permission: "banking.reconciliation_adjustment.approve",
  }),
  adjustmentStep("post", {
    label: "Post to the ledger",
    done: "Posted",
    verbs: ["post"],
    from: ["approved"],
    permission: "banking.reconciliation_adjustment.post",
    notice: "Posting writes the adjustment's journal to the ledger; afterwards it can only be reversed.",
  }),
];

// ——— Statement imports: finalize ———

const statementStates: Record<string, string> = {
  uploaded: "Uploaded",
  draft: "Draft",
  validated: "Validated",
  finalized: "Finalized",
  rejected: "Rejected",
};

function importTarget(detail: BankStatementImportDetail): ActionTarget {
  return {
    id: detail.id,
    code: detail.statement_reference,
    name: "",
    version: detail.version,
    state: detail.state,
    record: detail,
    values: {},
    facts: [
      { field: "Bank account", value: detail.bank_account_name },
      { field: "File", value: detail.original_filename },
      {
        field: "Lines",
        value: `${detail.counts.total} (${detail.counts.valid} valid, ${detail.counts.warning} warnings, ${detail.counts.error} errors, ${detail.counts.excluded} excluded)`,
      },
      { field: "Status", value: statementStates[detail.state] ?? detail.state },
    ],
  };
}

const statementFinalize: ActionDefinition = {
  id: "bank-statement-import.finalize",
  mode: "step",
  record: "bank-statement-import",
  noun: "bank statement import",
  label: "Finalize",
  done: "Finalized",
  verbs: ["finalize", "finalise"],
  from: ["validated"],
  example: "for Scale Test Operating Bank",
  permissions: ["banking.statement_import.read", "banking.statement_import.finalize"],
  fields: [],
  notice: "Finalizing locks the statement's lines so the statement can be reconciled; it can't be edited afterwards.",
  available: (sources) => Boolean(sources.statements),
  async load(action, identifier) {
    const items = (
      await action.sources.statements!.list(
        action.context,
        bankStatementImportDirectoryQuerySchema.parse({ company_id: action.company, limit: 100 }),
      )
    ).items.filter((item) => item.state !== "rejected");
    const wanted = named(identifier);
    const found =
      identifier === "*"
        ? items.filter((item) => item.state === "validated")
        : items.filter(
            (item) =>
              item.statement_reference.toLowerCase() === wanted ||
              item.original_filename.toLowerCase() === wanted ||
              (item.bank_account_name.toLowerCase().includes(wanted) && item.state === "validated"),
          );
    return found.length === 1
      ? importTarget(await action.sources.statements!.get(action.context, found[0]!.id))
      : undefined;
  },
  missing: (identifier) =>
    identifier === "*"
      ? `I couldn't tell which statement import you mean. Name it, for example "finalize the statement import for Scale Test Operating Bank". Uploading and checking a file is done in Banking › Bank Statement.`
      : `I couldn't find exactly one validated bank statement import for "${identifier.trim().replace(/^(?:for|of)\s+/i, "")}". Ask "list bank statement imports" to see them; uploading and validating a file is done in Banking › Bank Statement.`,
  async execute(action, _values, key, target) {
    const done = await action.sources.statements!.finalize(
      action.context,
      target!.id,
      { expected_version: target!.version },
      key,
      randomUUID(),
    );
    return { id: done.id };
  },
  async readBack(action, id): Promise<ReadBack> {
    const detail = await action.sources.statements!.get(action.context, id);
    return {
      name: `(${(statementStates[detail.state] ?? detail.state).toLowerCase()}, ${detail.counts.finalized} lines)`,
      evidence: {
        source: "bank-statement-import",
        record_id: detail.id,
        label: detail.statement_reference,
        detail: `${statementStates[detail.state] ?? detail.state} · ${detail.bank_account_name} · ${detail.original_filename}`,
      },
      facts: { state: detail.state },
      ...(detail.state === "finalized"
        ? { note: `It can now be reconciled: open Banking › Reconciliation to match it to the ledger.` }
        : {}),
    };
  },
  expect: () => ({ state: "finalized" }),
};

export const reconciliationActions: readonly ActionDefinition[] = [
  reconciliationCreate,
  ...reconciliationSteps,
  selectionStep(false),
  selectionStep(true),
  adjustmentCreate,
  ...adjustmentSteps,
  statementFinalize,
];
export { adjustmentCode, manualOnlyHelp };
