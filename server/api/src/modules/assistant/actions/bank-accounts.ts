import { randomUUID } from "node:crypto";
import {
  bankAccountDirectoryQuerySchema,
  bankAccountTypeSchema,
  changeBankAccountStatusRequestSchema,
  createBankAccountRequestSchema,
  decideBankAccountRequestSchema,
  submitBankAccountRequestSchema,
  type BankAccountDetail,
} from "@nexora/contracts";
import { z } from "zod";
import {
  amountField,
  choiceField,
  money,
  recordField,
  shown,
  textField,
  valueOf,
  type ActionContext,
  type ActionDefinition,
  type ActionField,
  type ActionTarget,
  type FieldValues,
  type ReadBack,
} from "./fields.js";

/**
 * Bank accounts from the chat (assistant plan, Phase B). A new account is a draft that
 * is submitted with a reason and approved by someone else before it can be used; only a
 * draft or rejected account can be changed; removing one means deactivating it, and an
 * inactive account can then be closed. Every rule (maker-checker, the eligible ledger
 * account, the zero opening balance) is Banking's. Account numbers and IBANs are never
 * sent to Gemini (the definitions are private) and are shown masked once saved.
 */

const accounts = (action: ActionContext) => action.sources.bankAccounts!;
const shape = createBankAccountRequestSchema.shape;
const stateNames: Record<string, string> = {
  draft: "Draft",
  pending_approval: "Waiting for approval",
  active: "Active",
  rejected: "Rejected",
  inactive: "Inactive",
  closed: "Closed",
  review_required: "Review required",
};
const typeNames: Record<string, string> = { current: "Current", deposit: "Deposit", escrow: "Escrow", cash: "Cash" };

const typeField = choiceField("account_type", "Type", "What type of account is it?", async () =>
  bankAccountTypeSchema.options.map((type) => ({ label: typeNames[type]!, value: type })),
);
const ledgerField = recordField(
  "ledger_account",
  "Ledger account",
  "Which ledger (bank or cash) account does it post to?",
  async (action, search) =>
    (
      await accounts(action).listLedgerAccounts(action.context, {
        company_id: action.company,
        ...(search ? { search } : {}),
        limit: 100,
      })
    ).items.map((account) => ({
      value: account.id,
      code: account.code,
      name: account.name,
      label: `${account.code} · ${account.name}${account.currency ? ` (${account.currency})` : ""}`,
      ...(account.currency ? { meta: { currency: account.currency } } : {}),
    })),
  { noun: "eligible ledger account", sends: "ledger_account_id" },
);
const optional = (field: ActionField, skipped: string): ActionField => ({ ...field, required: false, skipped });

const createFields: readonly ActionField[] = [
  textField("account_name", "Name", "What is the account called in Nexora?", shape.account_name, {
    required: true,
    hint: "Enter a name of up to 160 characters.",
  }),
  typeField,
  textField("bank_name", "Bank", "Which bank is it with?", shape.bank_name, {
    required: true,
    hint: "Enter the bank's name (up to 200 characters).",
  }),
  optional(textField("branch", "Branch", "Which branch? Skip if none.", shape.branch.unwrap()), "None"),
  textField("account_number", "Account number", "What is the account number?", shape.account_number, {
    required: true,
    hint: "Enter 4 to 64 letters, digits, spaces, dots, slashes or hyphens.",
  }),
  optional(textField("iban", "IBAN", "What is the IBAN? Skip if none.", shape.iban.unwrap()), "None"),
  optional(
    textField("swift_bic", "SWIFT / BIC", "What is the SWIFT or BIC code? Skip if none.", shape.swift_bic.unwrap(), {
      hint: "Enter 8 or 11 capital letters and digits.",
    }),
    "None",
  ),
  {
    ...choiceField(
      "currency",
      "Currency",
      "Which currency is it in?",
      async (action) =>
        [
          ...new Set(
            (
              await accounts(action).listAccounts(
                action.context,
                bankAccountDirectoryQuerySchema.parse({ company_id: action.company, limit: 100 }),
              )
            ).items.map((account) => account.currency),
          ),
        ].map((code) => ({ label: code, value: code })),
      true,
      async (_action, text) =>
        /^[a-z]{3}$/i.test(text) ? [{ label: text.toUpperCase(), value: text.toUpperCase() }] : [],
    ),
  },
  ledgerField,
  {
    ...amountField(
      "overdraft_limit",
      "Overdraft limit",
      "Is there an overdraft limit? Skip if none.",
      shape.overdraft_limit.removeDefault(),
      {
        required: false,
      },
    ),
    skipped: "None",
  },
];

/** The draft as entered, for create; a change sends only what was answered. */
function accountInput(values: FieldValues) {
  const text = (key: string) => (values[key] ? values[key]!.value : undefined);
  return Object.fromEntries(
    Object.entries({
      account_name: text("account_name"),
      account_type: text("account_type"),
      bank_name: text("bank_name"),
      branch: text("branch"),
      account_number: text("account_number"),
      iban: text("iban"),
      swift_bic: text("swift_bic")?.toUpperCase(),
      currency: text("currency"),
      ledger_account_id: text("ledger_account"),
      overdraft_limit: text("overdraft_limit"),
    }).filter(([, value]) => value !== undefined),
  );
}

async function accountReadBack(action: ActionContext, id: string): Promise<ReadBack> {
  const account = await accounts(action).getAccount(action.context, id);
  const me = action.context.actor.userId;
  return {
    name: account.account_name,
    evidence: {
      source: "bank-account",
      record_id: account.id,
      label: account.account_name,
      detail: `${stateNames[account.state] ?? account.state} · ${account.bank_name ?? "—"} · ${account.account_number_masked ?? "—"} · ${account.currency} · ledger ${account.ledger_account_code}`,
    },
    facts: {
      state: account.state,
      may_decide: String(
        ![account.created_by, account.submitted_by].includes(me) || account.super_admin_override_allowed,
      ),
    },
    ...(account.state === "pending_approval" ? { note: "It is waiting for an independent approver." } : {}),
  };
}

const bankAccountCreate: ActionDefinition = {
  id: "bank-account.create",
  mode: "create",
  record: "bank-account",
  noun: "bank account",
  label: "New bank account",
  permissions: ["banking.bank_account.create", "banking.bank_account.read"],
  private: true,
  available: (sources) => Boolean(sources.bankAccounts),
  fields: createFields,
  form: {
    schema: createBankAccountRequestSchema,
    set: {
      company_id: "The company in use.",
      opening_balance:
        "Always 0: Banking keeps it zero until Finance posting is available; post an opening entry instead.",
    },
  },
  notice: "It is saved as a draft: it can be used only after it is submitted and approved by someone else.",
  async execute(action, values, key) {
    const input = createBankAccountRequestSchema.parse({ company_id: action.company, ...accountInput(values) });
    return accounts(action).createAccount(action.context, input, key, randomUUID());
  },
  readBack: accountReadBack,
  expect: (values) => ({ name: valueOf(values, "account_name") ?? "", state: "draft" }),
};

/** The account named by its reference or exact name (any state); undefined when none or several match. */
async function loadAccount(action: ActionContext, identifier: string): Promise<BankAccountDetail | undefined> {
  const wanted = identifier
    .trim()
    .replace(/^the\s+/i, "")
    .replace(/\s+(?:bank\s+)?account$/i, "");
  const directory = await accounts(action).listAccounts(
    action.context,
    bankAccountDirectoryQuerySchema.parse({ company_id: action.company, search: wanted, limit: 20 }),
  );
  const lower = wanted.toLowerCase();
  const exact = directory.items.filter(
    (item) => item.reference.toLowerCase() === lower || item.account_name.toLowerCase() === lower,
  );
  const found = exact.length === 1 ? exact[0] : directory.items.length === 1 ? directory.items[0] : undefined;
  return found && accounts(action).getAccount(action.context, found.id);
}

function accountTarget(account: BankAccountDetail, values: FieldValues = {}): ActionTarget {
  return {
    id: account.id,
    code: account.account_name,
    name: "",
    version: account.version,
    state: account.state,
    record: account,
    values,
    facts: [
      { field: "Account", value: account.account_name },
      { field: "Bank", value: shown(account.bank_name) },
      { field: "Number", value: shown(account.account_number_masked) },
      { field: "Currency", value: account.currency },
      {
        field: "Ledger balance",
        value: `${account.currency} ${money(account.ledger_balance.replace(/^-/, ""))}${account.ledger_balance.startsWith("-") ? " (overdrawn)" : ""}`,
      },
      { field: "Status", value: stateNames[account.state] ?? account.state },
    ],
  };
}

const display = (value: string | null | undefined) => ({ value: value ?? "", display: shown(value) });

/** Changeable while a draft or rejected: name, type, bank, branch, SWIFT and overdraft limit. */
const bankAccountUpdate: ActionDefinition = {
  id: "bank-account.update",
  mode: "update",
  record: "bank-account",
  noun: "bank account",
  label: "Change bank account",
  permissions: ["banking.bank_account.update", "banking.bank_account.read"],
  private: true,
  available: (sources) => Boolean(sources.bankAccounts),
  fields: createFields.filter((field) =>
    ["account_name", "account_type", "bank_name", "branch", "swift_bic", "overdraft_limit"].includes(field.key),
  ),
  async load(action, identifier) {
    const account = await loadAccount(action, identifier);
    return (
      account &&
      accountTarget(account, {
        account_name: display(account.account_name),
        account_type: { value: account.account_type, display: typeNames[account.account_type]! },
        bank_name: display(account.bank_name),
        branch: display(account.branch),
        swift_bic: display(account.swift_bic),
        overdraft_limit: { value: account.overdraft_limit, display: money(account.overdraft_limit) },
      })
    );
  },
  async execute(action, values, key, target) {
    const account = target!.record as BankAccountDetail;
    if (!["draft", "rejected"].includes(account.state))
      throw Object.assign(
        new Error(
          `Only a draft or rejected bank account can be changed, and ${account.account_name} is ${(stateNames[account.state] ?? account.state).toLowerCase()}. Banking keeps an approved account's details fixed.`,
        ),
        { status: 409 },
      );
    const changed = accountInput(values);
    return accounts(action).updateAccount(
      action.context,
      target!.id,
      { expected_version: target!.version, ...changed } as never,
      key,
      randomUUID(),
    );
  },
  readBack: accountReadBack,
  expect: (values, target) => ({ name: valueOf(values, "account_name") ?? target!.code }),
};

const reasonSchema = z.string().trim().min(3).max(500);
const reasonField = (prompt: string) =>
  textField("reason", "Reason", prompt, reasonSchema, {
    required: true,
    hint: "Give a reason of 3 to 500 characters.",
  });

function accountStep(
  id: "submit" | "approve" | "reject" | "deactivate" | "close",
  options: {
    label: string;
    done: string;
    verbs: readonly string[];
    from: readonly string[];
    permission: string;
    reason?: string;
    notice?: string;
    offer?: ActionDefinition["offer"];
    run(action: ActionContext, target: ActionTarget, reason: string | undefined, key: string): Promise<{ id: string }>;
  },
): ActionDefinition {
  return {
    id: `bank-account.${id}`,
    mode: "step",
    record: "bank-account",
    noun: "bank account",
    label: options.label,
    done: options.done,
    verbs: options.verbs,
    from: options.from,
    example: "Scale Test Reserve Bank",
    permissions: ["banking.bank_account.read", options.permission],
    private: true,
    fields: options.reason ? [reasonField(options.reason)] : [],
    ...(options.notice ? { notice: options.notice } : {}),
    ...(options.offer ? { offer: options.offer } : {}),
    available: (sources) => Boolean(sources.bankAccounts),
    load: async (action, identifier) => {
      const account = await loadAccount(action, identifier);
      return account && accountTarget(account);
    },
    missing: (identifier) =>
      `I couldn't find exactly one bank account named "${identifier.trim()}". Use its exact name or reference; ask "list bank accounts" to see them.`,
    execute: (action, values, key, target) => options.run(action, target!, valueOf(values, "reason"), key),
    readBack: accountReadBack,
    expect: () => ({}),
  };
}

const bankAccountSteps: ActionDefinition[] = [
  accountStep("submit", {
    label: "Submit for approval",
    done: "Submitted",
    verbs: ["submit", "activate", "send"],
    from: ["draft"],
    permission: "banking.bank_account.submit",
    reason: "Why is the account needed? (Banking asks for a reason with each submission.)",
    notice: "Once submitted it can't be changed; someone else approves it before it can be used.",
    run: (action, target, reason, key) =>
      accounts(action).submitAccount(
        action.context,
        target.id,
        submitBankAccountRequestSchema.parse({ expected_version: target.version, reason }),
        key,
        randomUUID(),
      ),
  }),
  accountStep("approve", {
    label: "Approve",
    done: "Approved",
    verbs: ["approve"],
    from: ["pending_approval"],
    permission: "banking.bank_account.approve",
    notice: "Once approved the account is active and can be used for payments, receipts and transfers.",
    offer: (facts) => facts.may_decide === "true",
    run: (action, target, _reason, key) =>
      accounts(action).decideAccount(
        action.context,
        target.id,
        decideBankAccountRequestSchema.parse({ action: "approve", expected_version: target.version }),
        key,
        randomUUID(),
      ),
  }),
  accountStep("reject", {
    label: "Reject",
    done: "Rejected",
    verbs: ["reject", "decline"],
    from: ["pending_approval"],
    permission: "banking.bank_account.reject",
    reason: "Why is it rejected?",
    offer: (facts) => facts.may_decide === "true",
    run: (action, target, reason, key) =>
      accounts(action).decideAccount(
        action.context,
        target.id,
        decideBankAccountRequestSchema.parse({ action: "reject", expected_version: target.version, reason }),
        key,
        randomUUID(),
      ),
  }),
  accountStep("deactivate", {
    label: "Deactivate",
    done: "Deactivated",
    verbs: ["deactivate", "remove", "delete", "disable"],
    from: ["active"],
    permission: "banking.bank_account.status",
    reason: "Why is it being deactivated?",
    notice:
      "Deactivating keeps the account and its history but stops new payments, receipts and transfers on it. An inactive account can later be closed.",
    run: (action, target, reason, key) =>
      accounts(action).changeStatus(
        action.context,
        target.id,
        changeBankAccountStatusRequestSchema.parse({ action: "deactivate", expected_version: target.version, reason }),
        key,
        randomUUID(),
      ),
  }),
  accountStep("close", {
    label: "Close",
    done: "Closed",
    verbs: ["close"],
    from: ["inactive"],
    permission: "banking.bank_account.status",
    reason: "Why is it being closed?",
    notice: "Closing is final: a closed account can't be reactivated.",
    run: (action, target, reason, key) =>
      accounts(action).changeStatus(
        action.context,
        target.id,
        changeBankAccountStatusRequestSchema.parse({ action: "close", expected_version: target.version, reason }),
        key,
        randomUUID(),
      ),
  }),
];

export const bankAccountActions: readonly ActionDefinition[] = [
  bankAccountCreate,
  bankAccountUpdate,
  ...bankAccountSteps,
];
