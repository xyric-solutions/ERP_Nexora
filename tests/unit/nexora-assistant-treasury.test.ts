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
  definitionForActionType,
  matchActionRequest,
  matchResumeRequest,
  matchStepRequest,
} from "../../server/api/src/modules/assistant/actions/requests.js";
import { MemoryActions } from "./assistant-action-memory.js";

/** Phase B (U4, U5): bank transfers and bank revaluations from the chat, and their steps. */
const company = "company-a";
const owner = { tenantId: "tenant-a", companyId: company, userId: "maker" };
const conversationId = "6d1f2a3b-4c5d-4e6f-8a9b-0c1d2e3f4a5b";
const permissions = [
  "banking.transfer.read",
  "banking.transfer.create",
  "banking.transfer.submit",
  "banking.transfer.approve",
  "banking.transfer.post",
  "banking.revaluation.read",
  "banking.revaluation.create",
  "banking.revaluation.submit",
  "banking.revaluation.approve",
  "banking.revaluation.post",
];
const actor = (userId = "maker", granted = permissions): BankingActorContext =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId, permissions: granted },
  }) as unknown as BankingActorContext;

const account = (id: string, reference: string, name: string, currency: string) => ({
  id,
  reference,
  account_name: name,
  bank_name: "Test Bank",
  account_number_masked: "****1234",
  currency,
  ledger_account_code: "1100",
  ledger_account_name: "Bank",
});
const accounts = [
  account("acc-current", "BA-001", "Meezan Current", "PKR"),
  account("acc-payroll", "BA-002", "HBL Payroll", "PKR"),
  account("acc-usd", "BA-003", "Standard Chartered USD", "USD"),
];

type Transfer = {
  id: string;
  reference: string;
  state: string;
  version: number;
  posting_date: string;
  source_totals: { currency: string; amount: string }[];
  source_bank_summary: string;
  destination_bank_summary: string;
  line_count: number;
  created_by: string;
  submitted_by: string | null;
  approver_user_id: string | null;
  approver_name: string | null;
  assigned_decision_allowed: boolean;
  delegated_self_approval_allowed: boolean;
  journal_entry_number: string | null;
  reversal_journal_entry_number: string | null;
};

function transferSource(fxPolicy = true, start: Partial<Transfer> = {}) {
  let transfer: Transfer = {
    id: "transfer-1",
    reference: "BT-2026-000019",
    state: "draft",
    version: 1,
    posting_date: "2026-12-03",
    source_totals: [{ currency: "PKR", amount: "1000.00000000" }],
    source_bank_summary: "Meezan Current",
    destination_bank_summary: "HBL Payroll",
    line_count: 1,
    created_by: "maker",
    submitted_by: null,
    approver_user_id: null,
    approver_name: null,
    assigned_decision_allowed: true,
    delegated_self_approval_allowed: false,
    journal_entry_number: null,
    reversal_journal_entry_number: null,
    ...start,
  };
  const move = (state: string, extra: Partial<Transfer> = {}) => {
    transfer = { ...transfer, ...extra, state, version: transfer.version + 1 };
    return { id: transfer.id, version: transfer.version };
  };
  const transfers = {
    options: vi.fn(async () => ({
      bank_accounts: accounts,
      fx_policy_configured: fxPolicy,
      transfer_modes: [
        { value: "internal", label: "Internal" },
        { value: "wire_swift", label: "Wire / SWIFT" },
      ],
    })),
    workflowOptions: vi.fn(async (_context: unknown, query: { kind: string }) => ({
      items:
        query.kind === "approver"
          ? [
              { id: "checker", code: "", name: "Chris Checker", eligible: true, self_approval: false },
              { id: "maker", code: "", name: "Maya Maker", eligible: false, self_approval: false },
            ]
          : [],
      selected: null,
      next_cursor: null,
    })),
    create: vi.fn(async () => ({ id: transfer.id, version: transfer.version })),
    list: vi.fn(async (_context: unknown, query: { search?: string }) => ({
      items: query.search?.toUpperCase() === transfer.reference ? [transfer] : [],
      next_cursor: null,
    })),
    get: vi.fn(async () => transfer),
    update: vi.fn(async (_context: unknown, _id: string, input: { approver_user_id: string }) =>
      move(transfer.state, { approver_user_id: input.approver_user_id, approver_name: "Chris Checker" }),
    ),
    submit: vi.fn(async () => move("submitted", { submitted_by: "maker" })),
    decide: vi.fn(async (context: BankingActorContext, _id: string, input: { action: string }) => {
      if (context.actor.userId === transfer.created_by)
        throw Object.assign(new Error("An independent authorized checker must decide this Bank Transfer."), {
          status: 403,
        });
      return move(input.action === "approve" ? "approved" : "rejected");
    }),
    post: vi.fn(async () => move("posted", { journal_entry_number: "JE-2026-000050" })),
  };
  return { transfers, current: () => transfer };
}

function revaluationSource(options: { policy?: boolean; previewError?: { code: string; message: string } } = {}) {
  const revaluation = {
    id: "revaluation-1",
    voucher_number: "BRV-2026-000001",
    state: "draft",
    version: 1,
    revaluation_date: "2026-11-30",
    base_currency: "PKR",
    currency: "USD",
    closing_rate: "281.5",
    gain_loss_amount: "105000.00000000",
    direction: "gain" as const,
    account_count: 1,
    maker_user_id: "maker",
    submitted_by: null,
    approver_user_id: null,
    journal_entry_id: null,
    reversal_journal_entry_id: null,
  };
  const revaluations = {
    getPolicy: vi.fn(async () => {
      if (options.policy === false)
        throw Object.assign(new Error("Configure the company Bank Revaluation policy before creating a revaluation."), {
          status: 404,
          code: "REVALUATION_POLICY_NOT_FOUND",
        });
      return { id: "policy-1" };
    }),
    preview: vi.fn(async (_context: unknown, input: { currency: string; revaluation_date: string }) => {
      if (options.previewError) throw Object.assign(new Error(options.previewError.message), options.previewError);
      return {
        base_currency: "PKR",
        currency: input.currency,
        revaluation_date: input.revaluation_date,
        rate_snapshot: { rate: "281.5", effective_date: "2026-11-30" },
        lines: [
          {
            bank_account_name: "Standard Chartered USD",
            foreign_balance: "10000.00000000",
            revalued_base_balance: "2815000.00000000",
            adjustment: "105000.00000000",
            direction: "gain",
          },
        ],
        totals: { net_gain_loss: "105000.00000000" },
      };
    }),
    create: vi.fn(async () => ({ id: revaluation.id, version: revaluation.version })),
    list: vi.fn(async (_context: unknown, query: { search?: string }) => ({
      items: query.search?.toUpperCase() === revaluation.voucher_number ? [revaluation] : [],
      next_cursor: null,
    })),
    get: vi.fn(async () => revaluation),
    approverOptions: vi.fn(async () => ({ items: [], selected: null, next_cursor: null })),
  };
  return { revaluations };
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

/** Answers the questions in turn, returning the last action. */
async function answer(runtime: ActionRuntime, store: MemoryActions, id: string, replies: string[]) {
  let last;
  for (const reply of replies)
    last = action(
      await continueAction(runtime, actionDefinition(id)!, (await store.open(owner, conversationId))!, reply),
    );
  return last!;
}

describe("transfer and revaluation phrasing (U4, U5)", () => {
  it.each([
    [
      "Transfer 1,000 from Meezan Current to HBL Payroll",
      { "lines.0.from": "Meezan Current", "lines.0.to": "HBL Payroll", "lines.0.amount": "1,000" },
    ],
    [
      "send PKR 50,000 from the current account into HBL Payroll",
      { "lines.0.from": "current account", "lines.0.to": "HBL Payroll", "lines.0.amount": "50,000" },
    ],
    ["Make a bank transfer", {}],
    ["Transfer money from one account to another", {}],
    ["move funds to HBL Payroll", { "lines.0.to": "HBL Payroll" }],
    ["create a funds transfer of 2500", { "lines.0.amount": "2500" }],
  ])("%s starts a bank transfer", (question, fields) => {
    const matched = matchActionRequest(question);
    expect(matched?.definition.id).toBe("bank-transfer.create");
    expect(matched?.request?.fields).toEqual(fields);
  });

  it.each([
    "Transfer Ali Raza from Lahore to Karachi",
    "Move 5 from Lahore warehouse to Karachi warehouse",
    "transfer the payroll",
  ])("%s is not a bank transfer", (question) => {
    expect(matchActionRequest(question)?.definition.id).not.toBe("bank-transfer.create");
  });

  it.each([
    ["Run a bank revaluation for USD", { currency: "USD" }],
    ["revalue USD balances as of 30 Nov 2026", { currency: "USD", revaluation_date: "30 Nov 2026" }],
    ["create a revaluation", {}],
    ["do an FX revaluation of the bank accounts", {}],
  ])("%s starts a bank revaluation", (question, fields) => {
    const matched = matchActionRequest(question);
    expect(matched?.definition.id).toBe("bank-revaluation.create");
    expect(matched?.request?.fields).toEqual(fields);
  });

  it("leaves questions about revaluations and asset revaluations alone", () => {
    expect(matchActionRequest("show the last revaluation")).toBeUndefined();
    expect(matchActionRequest("create an asset revaluation")).toBeUndefined();
    expect(definitionForActionType("create bank transfer")?.id).toBe("bank-transfer.create");
    expect(definitionForActionType("transfer stock between warehouses")).toBeUndefined();
  });

  it.each([
    ["Approve BT-2026-000018", "bank-transfer.approve"],
    ["activate bank transfer BT-2026-000019", "bank-transfer.submit"],
    ["post revaluation BRV-2026-000001", "bank-revaluation.post"],
    ["Submit BRV-2026-000001 for approval", "bank-revaluation.submit"],
  ])("%s starts %s", (question, id) => {
    const matched = matchStepRequest(question);
    expect(matched && "definition" in matched ? matched.definition.id : matched).toBe(id);
  });

  it("carries on with transfers and revaluations by reference", () => {
    expect(matchResumeRequest("continue BT-2026-000019")).toEqual({
      record: "bank-transfer",
      identifier: "BT-2026-000019",
    });
    expect(matchResumeRequest("what's next for BRV-2026-000001")).toEqual({
      record: "bank-revaluation",
      identifier: "BRV-2026-000001",
    });
  });
});

describe("bank transfer drafts (U4)", () => {
  it("pre-fills the accounts and amount, asks the rest, then saves through the transfer repository", async () => {
    const { transfers } = transferSource();
    const { runtime, store } = runtimeFor({ transfers });
    const definition = actionDefinition("bank-transfer.create")!;
    const request = matchActionRequest("Transfer 1,000 from Meezan Current to HBL Payroll")!.request!;
    const started = action(await startAction(runtime, definition, request));
    expect(started.prompt).toBe("What is the transfer date?");
    const mode = await answer(runtime, store, definition.id, ["today", "skip"]);
    // Same currency, so no conversion rate is asked.
    expect(mode.prompt).toBe("Transfer 1: How is it transferred?");
    expect(mode.choices?.map((choice) => choice.label)).toEqual(["Internal", "Wire / SWIFT"]);
    const summary = await answer(runtime, store, definition.id, [
      "Internal",
      "skip the rest",
      "that's all",
      "skip the rest",
    ]);
    expect(summary.state).toBe("awaiting_confirmation");
    expect(summary.summary).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: "Total sent", value: "PKR 1,000" })]),
    );
    expect(JSON.stringify(summary.summary)).toContain("Meezan Current (PKR) → HBL Payroll (PKR)");
    expect(summary.prompt).toMatch(/worked out by Banking when it is saved/);
    const done = await confirmAction(runtime, definition, summary.id, summary.version);
    expect(done.state).toBe("completed");
    expect(transfers.create).toHaveBeenCalledWith(
      expect.anything(),
      {
        company_id: company,
        posting_date: "2026-12-03",
        lines: [
          {
            line_order: 1,
            document_date: "2026-12-03",
            from_bank_account_id: "acc-current",
            to_bank_account_id: "acc-payroll",
            transfer_mode: "internal",
            source_amount: "1000",
            bank_charge_amount: "0",
          },
        ],
      },
      expect.any(String),
      expect.any(String),
    );
    expect(done.message).toMatch(/BT-2026-000019/);
    expect(done.offers).toEqual([{ label: "Submit for approval", value: "submit bank transfer BT-2026-000019" }]);
  });

  it("asks a conversion rate between currencies and explains a missing FX policy before saving", async () => {
    const { transfers } = transferSource(false);
    const { runtime, store } = runtimeFor({ transfers });
    const definition = actionDefinition("bank-transfer.create")!;
    action(
      await startAction(runtime, definition, {
        fields: {
          "lines.0.from": "Meezan Current",
          "lines.0.to": "Standard Chartered USD",
          "lines.0.amount": "281500",
        },
      }),
    );
    const rate = await answer(runtime, store, definition.id, ["today", "skip", "Wire / SWIFT"]);
    expect(rate.prompt).toMatch(/different currencies/);
    const summary = await answer(runtime, store, definition.id, ["skip the rest", "that's all", "skip the rest"]);
    expect(summary.note).toMatch(/bank transfer FX policy/);
    expect(summary.prompt).toMatch(/^Tell me which detail to change/);
    await expect(confirmAction(runtime, definition, summary.id, summary.version)).resolves.not.toMatchObject({
      state: "completed",
    });
    expect(transfers.create).not.toHaveBeenCalled();
  });

  it("says plainly when a named account isn't one of the company's", async () => {
    const { transfers } = transferSource();
    const { runtime } = runtimeFor({ transfers });
    const started = action(
      await startAction(runtime, actionDefinition("bank-transfer.create")!, {
        fields: { "lines.0.from": "Nowhere Bank" },
      }),
    );
    expect(started.note).toMatch(/^From: I couldn't find a bank account matching "Nowhere Bank"/);
  });

  it("refuses without create permission", async () => {
    const { transfers } = transferSource();
    const { runtime } = runtimeFor({ transfers }, actor("maker", ["banking.transfer.read"]));
    expect(await startAction(runtime, actionDefinition("bank-transfer.create")!, {})).toMatchObject({
      status: "help",
      message: expect.stringMatching(/permission/),
    });
    expect(transfers.options).not.toHaveBeenCalled();
  });

  it("activates a transfer with an approver, and the module's maker-checker rule stops self-approval", async () => {
    const { transfers, current } = transferSource();
    const { runtime, store } = runtimeFor({ transfers });
    const submit = actionDefinition("bank-transfer.submit")!;
    const asked = action(await startAction(runtime, submit, { identifier: "BT-2026-000019" }));
    expect(asked.prompt).toBe("Who should approve it?");
    const summary = action(await continueAction(runtime, submit, (await store.open(owner, conversationId))!, "1"));
    expect(summary.summary).toEqual(
      expect.arrayContaining([
        { field: "From", value: "Meezan Current", section: "Record" },
        { field: "Amount", value: "PKR 1,000", section: "Record" },
      ]),
    );
    const done = await confirmAction(runtime, submit, summary.id, summary.version);
    expect(done.state).toBe("completed");
    expect(current().state).toBe("submitted");
    expect(transfers.submit).toHaveBeenCalled();

    const approve = actionDefinition("bank-transfer.approve")!;
    const started = action(await startAction(runtime, approve, { identifier: "BT-2026-000019" }));
    const refused = await confirmAction(runtime, approve, started.id, started.version);
    expect(refused.state).toBe("failed");
    expect(refused.message).toMatch(/independent authorized checker.*Chris Checker/);
    expect(current().state).toBe("submitted");
  });
});

describe("bank revaluation drafts (U5)", () => {
  it("explains a missing revaluation policy before asking anything", async () => {
    const { transfers } = transferSource();
    const { revaluations } = revaluationSource({ policy: false });
    const { runtime } = runtimeFor({ transfers, revaluations });
    const answer = await startAction(runtime, actionDefinition("bank-revaluation.create")!, {
      fields: { currency: "USD" },
    });
    expect(answer).toMatchObject({ status: "help", message: expect.stringMatching(/policy .* is missing/) });
    expect(revaluations.preview).not.toHaveBeenCalled();
  });

  it("shows the module's preview per account in the summary, then saves the draft", async () => {
    const { transfers } = transferSource();
    const { revaluations } = revaluationSource();
    const { runtime, store } = runtimeFor({ transfers, revaluations });
    const definition = actionDefinition("bank-revaluation.create")!;
    const request = matchActionRequest("revalue USD balances as of 30 Nov 2026")!.request!;
    const started = action(await startAction(runtime, definition, request));
    expect(revaluations.preview).toHaveBeenCalledWith(expect.anything(), {
      company_id: company,
      currency: "USD",
      revaluation_date: "2026-11-30",
    });
    expect(started.prompt).toMatch(/reference/);
    const summary = await answer(runtime, store, definition.id, ["skip the rest"]);
    expect(summary.summary).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: "Closing rate", value: "1 USD = 281.5 PKR (rate of 30 Nov 2026)" }),
        expect.objectContaining({
          field: "Accounts",
          value: "Standard Chartered USD: USD 10,000 → PKR 2,815,000 (gain pkr 105,000)",
        }),
        expect.objectContaining({ field: "Unrealized result", value: "Gain PKR 105,000" }),
      ]),
    );
    expect(summary.prompt).toMatch(/reverses on the first day of the next open period/);
    const done = await confirmAction(runtime, definition, summary.id, summary.version);
    expect(done.state).toBe("completed");
    expect(revaluations.create).toHaveBeenCalledWith(
      expect.anything(),
      { company_id: company, currency: "USD", revaluation_date: "2026-11-30" },
      expect.any(String),
      expect.any(String),
    );
    expect(done.message).toMatch(/BRV-2026-000001/);
  });

  it("says which rate is missing instead of failing at save", async () => {
    const { transfers } = transferSource();
    const { revaluations } = revaluationSource({
      previewError: { code: "REVALUATION_RATE_MISSING", message: "No rate." },
    });
    const { runtime } = runtimeFor({ transfers, revaluations });
    const started = action(
      await startAction(runtime, actionDefinition("bank-revaluation.create")!, {
        fields: { currency: "USD", revaluation_date: "30 Nov 2026" },
      }),
    );
    expect(started.note).toBe(
      "Date: There is no company exchange rate for USD on or before 30 Nov 2026. Add the closing rate in Finance › Exchange rates, then try again.",
    );
    expect(started.prompt).toMatch(/At what date/);
  });

  it("refuses to post a draft and says what comes first", async () => {
    const { revaluations } = revaluationSource();
    const { runtime } = runtimeFor({ revaluations });
    expect(
      await startAction(runtime, actionDefinition("bank-revaluation.post")!, { identifier: "BRV-2026-000001" }),
    ).toMatchObject({
      status: "help",
      message: expect.stringMatching(/^BRV-2026-000001 is a draft bank revaluation, so I can't post it/),
    });
  });
});
