import { describe, expect, it, vi } from "vitest";
import type { AssistantAnswer } from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import { actionDefinition, type ActionSources } from "../../server/api/src/modules/assistant/actions/definitions.js";
import {
  confirmAction,
  continueAction,
  startAction,
  type ActionRuntime,
} from "../../server/api/src/modules/assistant/actions/engine.js";
import {
  matchActionRequest,
  matchMoveRequest,
  matchStepRequest,
} from "../../server/api/src/modules/assistant/actions/requests.js";
import { explainingLines, manualOnlyHelp } from "../../server/api/src/modules/assistant/actions/reconciliation.js";
import { recogniseRequest } from "../../server/api/src/modules/assistant/service.js";
import { MemoryActions } from "./assistant-action-memory.js";

/** Phase B (U6): bank reconciliation, bank accounts and statement imports from the chat. */
const company = "company-a";
const owner = { tenantId: "tenant-a", companyId: company, userId: "maker" };
const conversationId = "7e2f3a4b-5c6d-4e7f-8a9b-0c1d2e3f4a5c";
const permissions = [
  "banking.reconciliation.read",
  "banking.reconciliation.create",
  "banking.reconciliation.match",
  "banking.reconciliation.submit",
  "banking.reconciliation.approve",
  "banking.reconciliation_adjustment.read",
  "banking.reconciliation_adjustment.create",
  "banking.reconciliation_adjustment.submit",
  "banking.reconciliation_adjustment.approve",
  "banking.reconciliation_adjustment.post",
  "banking.statement_import.read",
  "banking.statement_import.finalize",
  "banking.bank_account.read",
  "banking.bank_account.create",
  "banking.bank_account.update",
  "banking.bank_account.submit",
  "banking.bank_account.approve",
  "banking.bank_account.reject",
  "banking.bank_account.status",
];
const actor = (userId = "maker", granted = permissions): BankingActorContext =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId, permissions: granted },
  }) as unknown as BankingActorContext;

const units = (amount: string) => Math.round(Number(amount) * 100);
const amount = (cents: number) => (cents / 100).toFixed(8);

type Line = {
  journal_line_id: string;
  reference: string;
  journal_entry_number: string;
  direction: "money_in" | "money_out";
  amount: string;
  currency: string;
  posting_date: string;
  matched: boolean;
  reversed: boolean;
  manual_selected: boolean;
};
const line = (id: string, reference: string, direction: Line["direction"], value: string, date: string): Line => ({
  journal_line_id: id,
  reference,
  journal_entry_number: `JE-${id}`,
  direction,
  amount: value,
  currency: "PKR",
  posting_date: date,
  matched: false,
  reversed: false,
  manual_selected: false,
});

type Account = {
  id: string;
  reference: string;
  account_name: string;
  currency: string;
  state: string;
  version: number;
  bank_name: string;
  branch: string | null;
  swift_bic: string | null;
  account_type: string;
  account_number_masked: string;
  ledger_account_code: string;
  ledger_balance: string;
  overdraft_limit: string;
  unreconciled_count: number | null;
  created_by: string;
  submitted_by: string | null;
  super_admin_override_allowed: boolean;
};
const bankAccount = (id: string, name: string, extra: Partial<Account> = {}): Account => ({
  id,
  reference: `bank-${id}`,
  account_name: name,
  currency: "PKR",
  state: "active",
  version: 1,
  bank_name: "Test Bank",
  branch: null,
  swift_bic: null,
  account_type: "current",
  account_number_masked: "****1234",
  ledger_account_code: "1100",
  ledger_account_name: "Bank",
  ledger_balance: "210000.00000000",
  overdraft_limit: "0.00000000",
  unreconciled_count: 3,
  created_by: "someone",
  submitted_by: null,
  super_admin_override_allowed: false,
  ...extra,
});

/** Banking's reconciliation, bank account and statement repositories in memory, with their rules. */
function bankingSource(options: { approved?: string; imported?: boolean } = {}) {
  const accountRows = new Map<string, Account>([
    ["acc-operating", bankAccount("acc-operating", "Meezan Current")],
    ["acc-reserve", bankAccount("acc-reserve", "HBL Reserve", { unreconciled_count: 0 })],
  ]);
  const lines = [
    line("l1", "BR-2026-00000001", "money_in", "150000.00000000", "2026-12-01"),
    line("l2", "BR-2026-00000002", "money_in", "10000.00000000", "2026-12-02"),
    line("l3", "BP-2026-00000001", "money_out", "50000.00000000", "2026-12-02"),
    line("l4", "BP-2026-00000009", "money_out", "5000.00000000", "2026-12-05"),
  ];
  type Rec = {
    id: string;
    version: number;
    state: string;
    method: string;
    bank_account_id: string;
    bank_account_name: string;
    statement_reference: string;
    statement_date: string;
    import_id: string | null;
    opening: string;
    closing: string;
    prepared_by: string;
    submitted_by: string | null;
    lines: Line[];
  };
  const recs: Rec[] = [];
  if (options.approved)
    recs.push({
      id: "rec-old",
      version: 3,
      state: "approved",
      method: "manual_tick",
      bank_account_id: "acc-operating",
      bank_account_name: "Meezan Current",
      statement_reference: "MANUAL-2026-11-30",
      statement_date: options.approved,
      import_id: null,
      opening: "0",
      closing: "100000.00000000",
      prepared_by: "someone",
      submitted_by: "someone",
      lines: [],
    });
  if (options.imported)
    recs.push({
      id: "rec-import",
      version: 1,
      state: "in_progress",
      method: "statement_import",
      bank_account_id: "acc-reserve",
      bank_account_name: "HBL Reserve",
      statement_reference: "STMT-NOV",
      statement_date: "2026-11-30",
      import_id: "imp-1",
      opening: "0",
      closing: "0",
      prepared_by: "maker",
      submitted_by: null,
      lines: [],
    });
  const difference = (rec: Rec) =>
    units(rec.closing) -
    (units(rec.opening) +
      rec.lines
        .filter((l) => l.manual_selected && l.direction === "money_in")
        .reduce((s, l) => s + units(l.amount), 0) -
      rec.lines
        .filter((l) => l.manual_selected && l.direction === "money_out")
        .reduce((s, l) => s + units(l.amount), 0));
  const summary = (rec: Rec) => ({
    id: rec.id,
    state: rec.state,
    method: rec.method,
    bank_account_id: rec.bank_account_id,
    bank_account_name: rec.bank_account_name,
    statement_reference: rec.statement_reference,
    statement_date: rec.statement_date,
    import_id: rec.import_id,
  });
  const detail = (rec: Rec) => ({
    ...summary(rec),
    version: rec.version,
    prepared_by: rec.prepared_by,
    submitted_by: rec.submitted_by,
    balances: {
      currency: "PKR",
      difference: amount(difference(rec)),
      closing_statement_balance: rec.closing,
      matched_count: rec.lines.filter((l) => l.manual_selected).length,
    },
    ledger_candidates: rec.lines,
    matches: [],
    adjustments: [],
    statement_lines: rec.method === "statement_import" ? [] : [],
  });
  const find = (id: string) => recs.find((rec) => rec.id === id)!;
  const conflict = (message: string, code: string) => Object.assign(new Error(message), { status: 409, code });
  const reconciliations = {
    setup: vi.fn(async (_context: unknown, input: { period_start: string; statement_date: string }) => {
      const inPeriod = lines.filter(
        (l) => l.posting_date >= input.period_start && l.posting_date <= input.statement_date,
      );
      const sum = (direction: Line["direction"]) =>
        amount(inPeriod.filter((l) => l.direction === direction).reduce((s, l) => s + units(l.amount), 0));
      return {
        currency: "PKR",
        opening_statement_balance: "100000.00000000",
        opening_balance_source: options.approved ? "last_approved_reconciliation" : "ledger",
        last_approved_statement_date: options.approved ?? null,
        available_receipts: sum("money_in"),
        available_payments: sum("money_out"),
        available_transaction_count: inPeriod.length,
      };
    }),
    list: vi.fn(async () => ({ items: recs.map(summary), next_cursor: null })),
    get: vi.fn(async (_context: unknown, id: string) => detail(find(id))),
    create: vi.fn(
      async (
        _context: unknown,
        input: {
          bank_account_id: string;
          statement_date: string;
          period_start: string;
          statement_reference: string;
          closing_statement_balance: string;
        },
      ) => {
        const rec: Rec = {
          id: `rec-${recs.length + 1}`,
          version: 1,
          state: "draft",
          method: "manual_tick",
          bank_account_id: input.bank_account_id,
          bank_account_name: accountRows.get(input.bank_account_id)!.account_name,
          statement_reference: input.statement_reference,
          statement_date: input.statement_date,
          import_id: null,
          opening: "100000.00000000",
          closing: input.closing_statement_balance,
          prepared_by: "maker",
          submitted_by: null,
          // Banking's population: posted lines in the period (even after the statement date, up to period end).
          lines: lines.map((l) => ({ ...l })).filter((l) => l.posting_date >= input.period_start),
        };
        recs.push(rec);
        return { id: rec.id, version: rec.version };
      },
    ),
    setManualSelection: vi.fn(
      async (
        _context: unknown,
        id: string,
        input: { expected_version: number; journal_line_id: string; selected: boolean },
      ) => {
        const rec = find(id);
        if (rec.version !== input.expected_version) throw conflict("Stale version.", "VERSION_CONFLICT");
        rec.lines.find((l) => l.journal_line_id === input.journal_line_id)!.manual_selected = input.selected;
        rec.version += 1;
        rec.state = "in_progress";
        return { reconciliation_version: rec.version };
      },
    ),
    submit: vi.fn(async (_context: unknown, id: string) => {
      const rec = find(id);
      if (difference(rec) !== 0)
        throw conflict("The reconciliation difference must be zero before submission.", "RECONCILIATION_NOT_BALANCED");
      rec.state = "submitted";
      rec.submitted_by = "maker";
      rec.version += 1;
      return { id, version: rec.version };
    }),
    decide: vi.fn(async (context: BankingActorContext, id: string, input: { action: string }) => {
      const rec = find(id);
      if ([rec.prepared_by, rec.submitted_by].includes(context.actor.userId))
        throw Object.assign(new Error("An independent authorized checker must decide this reconciliation."), {
          status: 403,
        });
      rec.state = input.action === "approve" ? "approved" : "in_progress";
      rec.version += 1;
      return { id, version: rec.version };
    }),
  };
  const bankAccounts = {
    listAccounts: vi.fn(async (_context: unknown, query: { search?: string; state?: string }) => ({
      items: [...accountRows.values()].filter(
        (row) =>
          (!query.state || row.state === query.state) &&
          (!query.search ||
            row.account_name.toLowerCase().includes(query.search.toLowerCase()) ||
            row.reference === query.search),
      ),
      next_cursor: null,
    })),
    getAccount: vi.fn(async (_context: unknown, id: string) => accountRows.get(id)!),
    listLedgerAccounts: vi.fn(async () => ({
      items: [{ id: "gl-1100", code: "1100", name: "Bank Accounts", currency: null }],
      next_cursor: null,
    })),
    createAccount: vi.fn(async (_context: unknown, input: { account_name: string; currency: string }) => {
      const row = bankAccount("acc-new", input.account_name, {
        state: "draft",
        created_by: "maker",
        currency: input.currency,
        ledger_balance: "0.00000000",
      });
      accountRows.set(row.id, row);
      return { id: row.id, version: row.version };
    }),
    updateAccount: vi.fn(),
    submitAccount: vi.fn(async (_context: unknown, id: string) => {
      const row = accountRows.get(id)!;
      Object.assign(row, { state: "pending_approval", submitted_by: "maker", version: row.version + 1 });
      return { id, version: row.version };
    }),
    decideAccount: vi.fn(async (context: BankingActorContext, id: string) => {
      const row = accountRows.get(id)!;
      if ([row.created_by, row.submitted_by].includes(context.actor.userId))
        throw Object.assign(new Error("A different authorized user must approve this bank account."), { status: 403 });
      Object.assign(row, { state: "active", version: row.version + 1 });
      return { id, version: row.version };
    }),
    changeStatus: vi.fn(async (_context: unknown, id: string, input: { action: string }) => {
      const row = accountRows.get(id)!;
      Object.assign(row, { state: input.action === "close" ? "closed" : "inactive", version: row.version + 1 });
      return { id, version: row.version };
    }),
  };
  return { reconciliations, bankAccounts, recs, accountRows, adjustments: {}, payments: {} };
}

function runtimeFor(sources: Record<string, unknown>, context = actor()) {
  const store = new MemoryActions();
  const runtime: ActionRuntime = {
    action: { sources: sources as unknown as ActionSources, context, company, today: async () => "2026-12-03" },
    owner: { ...owner, userId: context.actor.userId },
    conversationId,
    store,
  };
  return { runtime, store };
}

const action = (answer: AssistantAnswer) => {
  if (answer.status !== "action")
    throw new Error(`Expected an action, got ${answer.status}: ${JSON.stringify(answer)}`);
  return answer.action;
};

async function answer(runtime: ActionRuntime, store: MemoryActions, id: string, replies: string[]) {
  let last;
  for (const reply of replies)
    last = action(
      await continueAction(runtime, actionDefinition(id)!, (await store.open(owner, conversationId))!, reply),
    );
  return last!;
}

const row = (summary: { field: string; value: string }[] | undefined, field: string) =>
  summary?.find((entry) => entry.field === field)?.value;

describe("reconciliation, bank account and statement phrasing (U6)", () => {
  it.each([
    [
      "Reconcile Meezan Current with a closing balance of 200,000",
      { bank_account: "Meezan Current", closing_balance: "200,000" },
    ],
    [
      "Reconcile Operating Bank with a closing balance of 1,250,000 as of 30 Nov 2026",
      { bank_account: "Operating Bank", closing_balance: "1,250,000", statement_date: "30 Nov 2026" },
    ],
    ["start a bank reconciliation", {}],
    ["Reconcile my bank account with a closing balance of 250000", { closing_balance: "250000" }],
  ])("%s starts a bank reconciliation", (question, fields) => {
    const matched = matchActionRequest(question);
    expect(matched?.definition.id).toBe("bank-reconciliation.create");
    expect(matched?.request?.fields).toEqual(fields);
  });

  it.each([
    ["untick BP-2026-00000001", "bank-reconciliation.untick", "BP-2026-00000001"],
    ["remove JE-2026-05-00000102 from the reconciliation", "bank-reconciliation.untick", "JE-2026-05-00000102"],
    ["tick BR-2026-00000150", "bank-reconciliation.tick", "BR-2026-00000150"],
    ["submit the reconciliation", "bank-reconciliation.submit", "*"],
    ["approve bank reconciliation for Meezan Current", "bank-reconciliation.approve", "Meezan Current"],
    ["approve adjustment ADJ-1A2B3C4D", "bank-reconciliation-adjustment.approve", "ADJ-1A2B3C4D"],
    ["post adjustment ADJ-1A2B3C4D", "bank-reconciliation-adjustment.post", "ADJ-1A2B3C4D"],
    ["finalize the statement import for Operating Bank", "bank-statement-import.finalize", "Operating Bank"],
    ["deactivate the Reserve Bank account because it moved", "bank-account.deactivate", "Reserve"],
    ["delete bank account HBL Reserve", "bank-account.deactivate", "HBL Reserve"],
    ["close bank account HBL Reserve", "bank-account.close", "HBL Reserve"],
  ])("%s is a step", (question, id, identifier) => {
    const matched = matchStepRequest(question);
    expect(matched && "definition" in matched ? matched.definition.id : matched).toBe(id);
    expect(matched && "request" in matched ? matched.request.identifier : undefined).toContain(identifier);
  });

  it("starts a bank account and an adjustment from plain requests", () => {
    expect(matchActionRequest("add a bank account called Meezan Savings")).toMatchObject({
      definition: { id: "bank-account.create" },
      request: { fields: { account_name: "Meezan Savings" } },
    });
    expect(matchActionRequest("add a bank charge adjustment")).toMatchObject({
      definition: { id: "bank-reconciliation-adjustment.create" },
      request: { fields: { kind: "bank_charge" } },
    });
  });

  it.each([
    ["issue a cheque to Lahore Traders", /cheque/i],
    ["show post-dated cheques", /cheque/i],
    ["record bank charges for November", /bank charge/i],
    ["cash forecast for next month", /forecast/i],
    ["list bank guarantees", /guarantee/i],
    ["open a letter of credit", /letter/i],
    ["book a fixed deposit", /deposit/i],
    ["upload a bank statement", /Bank Statement/],
  ])("%s says it is not available yet", (question, topic) => {
    const said = matchMoveRequest(question);
    expect(said?.message).toMatch(topic);
    expect(said?.message).toMatch(/not available|(?:isn|aren)'t available|Banking ›/i);
  });
});

describe("bank reconciliation (U6)", () => {
  it("fills the period and opening balance from Banking, previews the difference, ticks the lines and names the gap", async () => {
    const source = bankingSource();
    const { runtime, store } = runtimeFor(source);
    const definition = actionDefinition("bank-reconciliation.create")!;
    const request = matchActionRequest("Reconcile Meezan Current with a closing balance of 200,000")!.request!;
    const started = action(await startAction(runtime, definition, request));
    expect(started.prompt).toBe("What is the statement date?");
    // First reconciliation of the account: the start of the period is asked, with suggestions.
    const period = await answer(runtime, store, definition.id, ["today"]);
    expect(period.prompt).toMatch(/first reconciliation/);
    expect(period.choices?.map((choice) => choice.value)).toEqual(["2026-12-01", "2026-01-01"]);
    const summary = await answer(runtime, store, definition.id, ["Start of the statement's month", "skip"]);
    expect(summary.state).toBe("awaiting_confirmation");
    expect(row(summary.summary, "Statement reference")).toBe("MANUAL and the date");
    expect(row(summary.summary, "Opening balance")).toMatch(/^PKR 100,000 \(ledger balance before 1 Dec 2026\)/);
    // Lines after the statement date (BP-…09 on 5 Dec) are not counted.
    expect(row(summary.summary, "Uncleared lines to tick")).toBe("3: money in PKR 160,000, money out PKR 50,000");
    expect(row(summary.summary, "Expected closing balance")).toBe("PKR 210,000");
    expect(row(summary.summary, "Difference")).toBe("PKR -10,000");

    const done = await confirmAction(runtime, definition, summary.id, summary.version);
    expect(done.state).toBe("completed");
    expect(source.reconciliations.create).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        method: "manual_tick",
        bank_account_id: "acc-operating",
        statement_date: "2026-12-03",
        period_start: "2026-12-01",
        period_end: "2026-12-03",
        statement_reference: "MANUAL-2026-12-03",
        closing_statement_balance: "200000",
      }),
      expect.any(String),
      expect.any(String),
    );
    const ticked = source.reconciliations.setManualSelection.mock.calls.map((call) => call[2].journal_line_id);
    expect(ticked).toEqual(["l1", "l2", "l3"]);
    // Versions are chained, one tick after another.
    expect(source.reconciliations.setManualSelection.mock.calls.map((call) => call[2].expected_version)).toEqual([
      1, 2, 3,
    ]);
    expect(done.message).toMatch(/Difference PKR -10,000: BR-2026-00000002 \(in PKR 10,000, 2 Dec 2026\)/);
    expect(done.message).toMatch(/untick BR-2026-00000002/);
    // Not balanced, so submitting is not offered yet.
    expect(done.offers ?? []).toEqual([]);
  });

  it("starts the period after the last approved reconciliation without asking", async () => {
    const source = bankingSource({ approved: "2026-11-30" });
    const { runtime, store } = runtimeFor(source);
    const definition = actionDefinition("bank-reconciliation.create")!;
    action(
      await startAction(runtime, definition, { fields: { bank_account: "Meezan Current", closing_balance: "210000" } }),
    );
    const summary = await answer(runtime, store, definition.id, ["today", "skip"]);
    expect(summary.state).toBe("awaiting_confirmation");
    expect(row(summary.summary, "Period")).toBe("1 Dec 2026 to 3 Dec 2026");
    expect(row(summary.summary, "Opening balance")).toMatch(
      /closing balance of the reconciliation approved for 30 Nov 2026/,
    );
    expect(row(summary.summary, "Difference")).toBe("PKR 0");
  });

  it("refuses an account that already has a reconciliation in progress", async () => {
    const source = bankingSource();
    source.recs.push({
      id: "rec-open",
      version: 2,
      state: "in_progress",
      method: "manual_tick",
      bank_account_id: "acc-operating",
      bank_account_name: "Meezan Current",
      statement_reference: "MANUAL-2026-12-01",
      statement_date: "2026-12-01",
      import_id: null,
      opening: "0",
      closing: "0",
      prepared_by: "maker",
      submitted_by: null,
      lines: [],
    });
    const { runtime } = runtimeFor(source);
    const started = action(
      await startAction(runtime, actionDefinition("bank-reconciliation.create")!, {
        fields: { bank_account: "Meezan Current" },
      }),
    );
    expect(started.note).toMatch(/already has a reconciliation in progress \(MANUAL-2026-12-01\)/);
    expect(started.note).toMatch(/submit bank reconciliation for Meezan Current/);
  });

  it("reads overdrawn balances", async () => {
    const field = actionDefinition("bank-reconciliation.create")!.fields.find(
      (item) => item.key === "closing_balance",
    )!;
    const context = runtimeFor(bankingSource()).runtime.action;
    for (const [typed, value] of [
      ["(1,250.50)", "-1250.50"],
      ["-3,000", "-3000"],
      ["PKR 5,000 overdrawn", "-5000"],
      ["250,000", "250000"],
    ])
      expect(await field.parse(typed, context, { values: {} })).toMatchObject({ value });
    expect(await field.parse("a lot", context, { values: {} })).toHaveProperty("error");
  });

  it("unticks the line that explains the gap, then submits, and maker-checker stops self-approval", async () => {
    const source = bankingSource();
    const { runtime, store } = runtimeFor(source);
    const create = actionDefinition("bank-reconciliation.create")!;
    action(
      await startAction(runtime, create, { fields: { bank_account: "Meezan Current", closing_balance: "200000" } }),
    );
    const summary = await answer(runtime, store, create.id, ["today", "1 Dec 2026", "skip"]);
    await confirmAction(runtime, create, summary.id, summary.version);

    // Submitting while it doesn't balance is refused with the gap explained.
    const submit = actionDefinition("bank-reconciliation.submit")!;
    const early = await startAction(runtime, submit, matchStepRequest("submit the reconciliation")!.request as never);
    const blocked = action(early);
    expect(blocked.note).toMatch(
      /only when the difference is zero\. Difference PKR -10,000: .*untick BR-2026-00000002/,
    );
    expect(blocked.prompt).toMatch(/can't be done until that is fixed/);
    expect(await confirmAction(runtime, submit, blocked.id, blocked.version)).toMatchObject({
      state: "awaiting_confirmation",
    });
    expect(source.reconciliations.submit).not.toHaveBeenCalled();
    await continueAction(runtime, submit, (await store.open(owner, conversationId))!, "cancel");

    const step = matchStepRequest("untick BR-2026-00000002");
    const untick = actionDefinition("bank-reconciliation.untick")!;
    const asked = action(await startAction(runtime, untick, (step as { request: never }).request));
    expect(row(asked.summary, "Untick")).toBe("BR-2026-00000002 (in PKR 10,000, 2 Dec 2026)");
    const unticked = await confirmAction(runtime, untick, asked.id, asked.version);
    expect(unticked.state).toBe("completed");
    expect(unticked.message).toMatch(/It balances/);
    expect(unticked.offers).toEqual([
      { label: "Submit for approval", value: "submit bank reconciliation for Meezan Current" },
    ]);

    const ready = action(await startAction(runtime, submit, { identifier: "for Meezan Current" }));
    const submitted = await confirmAction(runtime, submit, ready.id, ready.version);
    expect(submitted.state).toBe("completed");
    expect(submitted.message).toMatch(/independent approver/);
    // The maker can't approve their own reconciliation, so approving isn't offered…
    expect(submitted.offers ?? []).toEqual([]);
    const approve = actionDefinition("bank-reconciliation.approve")!;
    const mine = action(await startAction(runtime, approve, { identifier: "for Meezan Current" }));
    const refused = await confirmAction(runtime, approve, mine.id, mine.version);
    // …and the module refuses it if asked anyway.
    expect(refused.state).toBe("failed");
    expect(refused.message).toMatch(/independent authorized checker/);

    const checker = runtimeFor(source, actor("checker"));
    const theirs = action(await startAction(checker.runtime, approve, { identifier: "for Meezan Current" }));
    const approved = await confirmAction(checker.runtime, approve, theirs.id, theirs.version);
    expect(approved.state).toBe("completed");
    expect(approved.message).toMatch(/the ticked lines are now reconciled/);
  });

  it("finds the single and paired lines that explain a gap", () => {
    const candidates = [
      { ...line("a", "BR-A", "money_in", "300.00000000", "2026-12-01"), manual_selected: true },
      { ...line("b", "BP-B", "money_out", "100.00000000", "2026-12-01"), manual_selected: true },
      { ...line("c", "BR-C", "money_in", "50.00000000", "2026-12-01"), manual_selected: true },
    ];
    const pick = (difference: string) =>
      explainingLines({ ledger_candidates: candidates, balances: { difference } } as never).map((found) =>
        found.map((entry) => entry.reference),
      );
    expect(pick("-300.00000000")).toEqual([["BR-A"]]);
    expect(pick("100.00000000")).toEqual([["BP-B"]]);
    // Unticking BR-A and BP-B together lowers the expected balance by 200.
    expect(pick("-200.00000000")).toEqual([["BR-A", "BP-B"]]);
    expect(pick("0.00000000")).toEqual([]);
    expect(pick("-7.00000000")).toEqual([]);
  });

  it("explains that adjustments need an imported statement, and doesn't ask anything", async () => {
    const source = bankingSource();
    const { runtime } = runtimeFor(source);
    const said = await startAction(runtime, actionDefinition("bank-reconciliation-adjustment.create")!, {
      fields: { kind: "bank_charge" },
    });
    expect(said).toEqual({ status: "help", message: manualOnlyHelp, links: [] });
    expect(manualOnlyHelp).toMatch(/add an expense/);
  });

  it("asks for an adjustment's reconciliation when a statement-import reconciliation is open", async () => {
    const source = bankingSource({ imported: true });
    const { runtime } = runtimeFor(source);
    const started = action(
      await startAction(runtime, actionDefinition("bank-reconciliation-adjustment.create")!, {
        fields: { kind: "bank_charge" },
      }),
    );
    expect(started.prompt).toBe("Which reconciliation is it for?");
    expect(started.choices?.map((choice) => choice.label)).toEqual(["HBL Reserve · STMT-NOV"]);
  });

  it("refuses without the match permission", async () => {
    const source = bankingSource();
    const { runtime } = runtimeFor(
      source,
      actor(
        "maker",
        permissions.filter((permission) => permission !== "banking.reconciliation.match"),
      ),
    );
    expect(await startAction(runtime, actionDefinition("bank-reconciliation.create")!, {})).toMatchObject({
      status: "help",
      message: expect.stringMatching(/permission/),
    });
    expect(source.reconciliations.list).not.toHaveBeenCalled();
  });
});

describe("bank accounts (Phase B)", () => {
  it("drafts an account with a zero opening balance, and never shares it with Gemini", async () => {
    const source = bankingSource();
    const { runtime, store } = runtimeFor(source);
    const definition = actionDefinition("bank-account.create")!;
    expect(definition.private).toBe(true);
    action(await startAction(runtime, definition, { fields: { account_name: "Meezan Savings" } }));
    const summary = await answer(runtime, store, definition.id, [
      "1100",
      "Deposit",
      "Meezan Bank",
      "skip",
      "0123-4567-89",
      "skip",
      "skip",
      "PKR",
      "skip",
      "skip",
    ]);
    expect(summary.state, JSON.stringify(summary)).toBe("awaiting_confirmation");
    expect(summary.prompt).toMatch(/saved as a draft/);
    const done = await confirmAction(runtime, definition, summary.id, summary.version);
    expect(done.state).toBe("completed");
    expect(source.bankAccounts.createAccount).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        company_id: company,
        account_name: "Meezan Savings",
        account_type: "deposit",
        bank_name: "Meezan Bank",
        account_number: "0123-4567-89",
        currency: "PKR",
        ledger_account_id: "gl-1100",
        opening_balance: "0",
      }),
      expect.any(String),
      expect.any(String),
    );
    // The saved account is shown masked.
    expect(JSON.stringify(done.result)).not.toContain("0123-4567-89");
    expect(done.offers).toEqual([{ label: "Submit for approval", value: "submit bank account Meezan Savings" }]);
  });

  it("submits with a reason; the maker can't approve, another user can", async () => {
    const source = bankingSource();
    source.accountRows.set(
      "acc-new",
      bankAccount("acc-new", "Meezan Savings", { state: "draft", created_by: "maker" }),
    );
    const { runtime, store } = runtimeFor(source);
    const submit = actionDefinition("bank-account.submit")!;
    const matched = matchStepRequest("submit bank account Meezan Savings because new payroll account");
    const asked = action(await startAction(runtime, submit, (matched as { request: never }).request));
    expect(asked.state).toBe("awaiting_confirmation");
    expect(row(asked.summary, "Reason")).toBe("new payroll account");
    const submitted = await confirmAction(runtime, submit, asked.id, asked.version);
    expect(submitted.state).toBe("completed");
    expect(submitted.offers ?? []).toEqual([]);

    const approve = actionDefinition("bank-account.approve")!;
    const mine = action(await startAction(runtime, approve, { identifier: "Meezan Savings" }));
    expect((await confirmAction(runtime, approve, mine.id, mine.version)).message).toMatch(/different authorized user/);

    const checker = runtimeFor(source, actor("checker"));
    const theirs = action(await startAction(checker.runtime, approve, { identifier: "Meezan Savings" }));
    expect((await confirmAction(checker.runtime, approve, theirs.id, theirs.version)).state).toBe("completed");
    expect(source.accountRows.get("acc-new")!.state).toBe("active");
    void store;
  });

  it("removing an account deactivates it with a reason; closing needs it inactive first", async () => {
    const source = bankingSource();
    const { runtime, store } = runtimeFor(source);
    const close = actionDefinition("bank-account.close")!;
    const early = await startAction(runtime, close, { identifier: "HBL Reserve" });
    expect(JSON.stringify(early)).toMatch(/active/i);
    expect(source.bankAccounts.changeStatus).not.toHaveBeenCalled();

    const remove = matchStepRequest("remove bank account HBL Reserve") as {
      definition: { id: string };
      request: never;
    };
    expect(remove.definition.id).toBe("bank-account.deactivate");
    const deactivate = actionDefinition("bank-account.deactivate")!;
    const asked = action(await startAction(runtime, deactivate, remove.request));
    expect(asked.prompt).toBe("Why is it being deactivated?");
    const summary = await answer(runtime, store, deactivate.id, ["moved to another bank"]);
    expect(summary.prompt).toMatch(/Confirm to deactivate/);
    expect((await confirmAction(runtime, deactivate, summary.id, summary.version)).state).toBe("completed");
    expect(source.bankAccounts.changeStatus).toHaveBeenCalledWith(
      expect.anything(),
      "acc-reserve",
      { action: "deactivate", expected_version: 1, reason: "moved to another bank" },
      expect.any(String),
      expect.any(String),
    );
    expect(source.accountRows.get("acc-reserve")!.state).toBe("inactive");
  });

  it("refuses to change an approved account's details", async () => {
    const source = bankingSource();
    const { runtime, store } = runtimeFor(source);
    const update = actionDefinition("bank-account.update")!;
    action(
      await startAction(runtime, update, { identifier: "HBL Reserve", fields: { account_name: "HBL Reserve 2" } }),
    );
    const summary = (await store.open(owner, conversationId))!;
    const done = await confirmAction(runtime, update, summary.id, summary.version);
    expect(done.state).toBe("failed");
    expect(done.message).toMatch(/Only a draft or rejected bank account can be changed/);
    expect(source.bankAccounts.updateAccount).not.toHaveBeenCalled();
  });
});

describe("statement import finalize (Phase B)", () => {
  function statementSource(state = "validated") {
    let current = {
      id: "imp-1",
      version: 4,
      state,
      statement_reference: "STMT-NOV-2026",
      original_filename: "november.csv",
      bank_account_name: "Meezan Current",
      counts: { total: 12, valid: 11, warning: 1, error: 0, excluded: 0, finalized: 0 },
    };
    const statements = {
      list: vi.fn(async () => ({ items: [current], next_cursor: null })),
      get: vi.fn(async () => current),
      finalize: vi.fn(async () => {
        current = { ...current, state: "finalized", version: 5, counts: { ...current.counts, finalized: 12 } };
        return { id: current.id, version: current.version };
      }),
    };
    return { statements };
  }

  it("finalizes the validated import named by its account, after a confirmation", async () => {
    const { statements } = statementSource();
    const { runtime } = runtimeFor({ statements });
    const finalize = actionDefinition("bank-statement-import.finalize")!;
    const matched = matchStepRequest("finalize the statement import for Meezan Current") as { request: never };
    const asked = action(await startAction(runtime, finalize, matched.request));
    expect(asked.state).toBe("awaiting_confirmation");
    expect(row(asked.summary, "Lines")).toBe("12 (11 valid, 1 warnings, 0 errors, 0 excluded)");
    expect(statements.finalize).not.toHaveBeenCalled();
    const done = await confirmAction(runtime, finalize, asked.id, asked.version);
    expect(done.state).toBe("completed");
    expect(done.message).toMatch(/STMT-NOV-2026.*finalized, 12 lines/);
    expect(statements.finalize).toHaveBeenCalledWith(
      expect.anything(),
      "imp-1",
      { expected_version: 4 },
      expect.any(String),
      expect.any(String),
    );
  });

  it("says where uploading happens when nothing is validated", async () => {
    const { statements } = statementSource("draft");
    const { runtime } = runtimeFor({ statements });
    const said = await startAction(runtime, actionDefinition("bank-statement-import.finalize")!, { identifier: "*" });
    expect(JSON.stringify(said)).toMatch(/Banking › Bank Statement/);
    expect(statements.finalize).not.toHaveBeenCalled();
  });
});

describe("a new request typed while one is pending (Phase B conversation gap)", () => {
  function switchable(source = bankingSource()) {
    const { runtime, store } = runtimeFor(source);
    const answered = vi.fn(async (text: string): Promise<AssistantAnswer> => ({
      status: "help",
      message: `Answered: ${text}`,
      links: [],
    }));
    const live: ActionRuntime = { ...runtime, switching: { recognise: recogniseRequest, answer: answered } };
    const reply = async (text: string) =>
      continueAction(
        live,
        actionDefinition("bank-reconciliation.create")!,
        (await store.open(owner, conversationId))!,
        text,
      );
    return { live, store, answered, reply, source };
  }
  const start = async (live: ActionRuntime) =>
    action(
      await startAction(live, actionDefinition("bank-reconciliation.create")!, {
        fields: { bank_account: "Meezan Current", closing_balance: "200000" },
      }),
    );

  it("recognises requests and questions, but not answers", () => {
    expect(recogniseRequest("show bank balances")).toBe("answer that");
    expect(recogniseRequest("What is the exchange difference on transfers?")).toBe("answer that");
    expect(recogniseRequest("add a bank account called Meezan Savings")).toBe("start a bank account");
    expect(recogniseRequest("approve BT-2026-000019")).toMatch(/^approve BT-2026-000019$/);
    expect(recogniseRequest("continue BP-2026-00000012")).toBe("carry on with BP-2026-00000012");
    for (const answer of ["Meezn Current", "2", "today", "30 Nov 2026", "skip", "PKR 200,000"])
      expect(recogniseRequest(answer)).toBeUndefined();
  });

  it("offers to switch instead of only repeating the question, and carries on when asked", async () => {
    const { live, reply, answered } = switchable();
    expect((await start(live)).prompt).toBe("What is the statement date?");
    const offered = action(await reply("show bank balances"));
    expect(offered.state).toBe("collecting");
    expect(offered.prompt).toMatch(
      /^"show bank balances" looks like a new request\. Stop this bank reconciliation \(nothing is saved\) and answer that instead/,
    );
    expect(offered.choices?.map((choice) => choice.label)).toEqual(["Switch", "Carry on"]);
    const back = action(await reply("Carry on"));
    expect(back.prompt).toBe("What is the statement date?");
    expect(answered).not.toHaveBeenCalled();
    // A real answer after an offer is read as the answer.
    action(await reply("show bank balances"));
    const next = action(await reply("today"));
    expect(next.prompt).toMatch(/first reconciliation/);
  });

  it("switches: stops the pending request without saving and answers the new one", async () => {
    const { live, reply, answered, store, source } = switchable();
    await start(live);
    action(await reply("approve BT-2026-000019"));
    const switched = await reply("Switch");
    expect(answered).toHaveBeenCalledWith("approve BT-2026-000019");
    expect(switched).toEqual({
      status: "help",
      message: "I stopped the bank reconciliation; nothing was saved. Answered: approve BT-2026-000019",
      links: [],
    });
    expect(await store.open(owner, conversationId)).toBeUndefined();
    expect(source.reconciliations.create).not.toHaveBeenCalled();
  });

  it("offers it at the summary too, and 'no' goes back to the summary", async () => {
    const { live, reply } = switchable();
    await start(live);
    const summary = action(await (async () => (await reply("today"), await reply("1 Dec 2026"), reply("skip")))());
    expect(summary.state).toBe("awaiting_confirmation");
    const offered = action(await reply("Reconcile HBL Reserve with a closing balance of 5,000"));
    expect(offered.prompt).toMatch(/and start a bank reconciliation instead/);
    const back = action(await reply("no"));
    expect(back.state).toBe("awaiting_confirmation");
    expect(row(back.summary, "Difference")).toBe("PKR -10,000");
  });

  it("never offers a switch without the router's hook", async () => {
    const source = bankingSource();
    const { runtime, store } = runtimeFor(source);
    await start(runtime);
    const asked = action(
      await continueAction(
        runtime,
        actionDefinition("bank-reconciliation.create")!,
        (await store.open(owner, conversationId))!,
        "show bank balances",
      ),
    );
    expect(asked.prompt).toBe("What is the statement date?");
    expect(asked.note).toMatch(/date/i);
  });
});
