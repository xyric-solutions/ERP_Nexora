import { describe, expect, it, vi } from "vitest";
import { customerMasterInputSchema, type AssistantAnswer } from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import { actionDefinition, type ActionSources } from "../../server/api/src/modules/assistant/actions/definitions.js";
import { formCoverage } from "../../server/api/src/modules/assistant/actions/coverage.js";
import {
  confirmAction,
  continueAction,
  startAction,
  type ActionRuntime,
} from "../../server/api/src/modules/assistant/actions/engine.js";
import { profileProblem } from "../../server/api/src/modules/assistant/actions/party-profile.js";
import { matchStepRequest } from "../../server/api/src/modules/assistant/actions/requests.js";
import { isCustomerQuestion } from "../../server/api/src/modules/assistant/customer-questions.js";
import { answerAssistantQuestion, type AssistantSources } from "../../server/api/src/modules/assistant/service.js";
import { MemoryActions } from "./assistant-action-memory.js";

/**
 * Phase S (S6): customers. Questions read one customer's balance, ageing and statement from
 * Finance's receivables; the customer form asks the whole business profile the Customers screen
 * collects; removing a customer deactivates it (and it can be reactivated), through the screen's
 * own update with the record's version.
 */
const company = "company-a";
const conversationId = "6a1e2f3a-4b5c-4d6e-8f7a-9b0c1d2e3f66";
const all = ["finance.subledger.read", "finance.subledger.manage"];
const actor = (permissions = all) =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId: "user-a", displayName: "User A", permissions },
  }) as unknown as BankingActorContext;

const profile = (extra: Record<string, unknown> = {}) => ({
  entity_type: "company",
  trading_name: "",
  category: "",
  registration_number: "",
  website: "",
  contact_title: "",
  contact_name: "Imran",
  designation: "",
  mobile: "",
  billing_city: "",
  billing_province: "",
  billing_postal_code: "",
  billing_country: "",
  delivery_same_as_billing: true,
  delivery_address: { street: "", city: "", province: "", postal_code: "", country: "" },
  tax_registration: "",
  tax_status: "unregistered",
  withholding_reference: "",
  payment_method: "unspecified",
  credit_days: 0,
  currency: "",
  payment_reference: "",
  bank_accounts: [
    {
      id: "acc-1",
      bank_name: "HBL",
      branch: "",
      branch_code: "",
      country: "",
      account_title: "Lahore Traders",
      account_number: "001",
      iban: "",
      swift: "",
      currency: "",
      is_default: true,
    },
  ],
  notes: "",
  ...extra,
});

function fakeCustomers() {
  const records = [
    { id: "cus-1", code: "CUS-001", name: "Lahore Traders", status: "active", version: 3 },
    { id: "cus-2", code: "CUS-002", name: "Karachi Mart", status: "active", version: 1 },
    { id: "cus-3", code: "CUS-003", name: "Quetta Foods", status: "inactive", version: 5 },
  ].map((record) => ({
    ...record,
    company_id: company,
    tax_id: "NTN-1",
    email: "",
    phone: "042 111",
    address: "Mall Road",
    default_currency: "PKR",
    profile: profile(),
  }));
  const items = [
    {
      id: "ari-1",
      code: "ARI-001",
      document_code: "INV-001",
      party_id: "cus-1",
      kind: "invoice",
      currency: "PKR",
      outstanding: "1000.00",
      date: "2026-11-01",
      due_date: "2026-11-20",
    },
    {
      id: "ari-5",
      code: "ARI-005",
      document_code: "INV-005",
      party_id: "cus-1",
      kind: "invoice",
      currency: "PKR",
      outstanding: "3540.00",
      date: "2026-12-01",
      due_date: "2026-12-31",
    },
    {
      id: "ari-7",
      code: "ARI-007",
      document_code: "INV-007",
      party_id: "cus-2",
      kind: "invoice",
      currency: "PKR",
      outstanding: "2000.00",
      date: "2026-11-15",
      due_date: "2026-12-15",
    },
    {
      id: "arc-1",
      code: "ARC-001",
      document_code: "SCN-001",
      party_id: "cus-2",
      kind: "credit_note",
      currency: "PKR",
      outstanding: "-250.00",
      date: "2026-11-20",
      due_date: "2026-11-20",
    },
  ];
  const balances = [
    {
      party_id: "cus-1",
      currency: "PKR",
      outstanding: "4540.00",
      current: "3540.00",
      days_1_30: "1000.00",
      days_31_60: "0",
      days_61_90: "0",
      days_over_90: "0",
    },
    {
      party_id: "cus-2",
      currency: "PKR",
      outstanding: "1750.00",
      current: "1750.00",
      days_1_30: "0",
      days_31_60: "0",
      days_61_90: "0",
      days_over_90: "0",
    },
  ];
  const summary = (record: (typeof records)[number]) => ({
    id: record.id,
    code: record.code,
    name: record.name,
    status: record.status,
    default_currency: record.default_currency,
  });
  const source = {
    customerMasters: vi.fn(async (_context: unknown, query: { search?: string }, exact?: string) => {
      const wanted = (exact ?? query.search ?? "").toLowerCase();
      const found = records.filter((record) =>
        exact
          ? record.code.toLowerCase() === wanted || record.name.toLowerCase() === wanted
          : `${record.code} ${record.name}`.toLowerCase().includes(wanted),
      );
      return {
        items: found.map(summary),
        total: found.length,
        base_currency: "PKR",
        currencies: [{ code: "PKR" }, { code: "USD" }],
      };
    }),
    customerMaster: vi.fn(async (_context: unknown, _company: string, id: string) =>
      structuredClone(records.find((record) => record.id === id)!),
    ),
    customerMasterSummary: vi.fn(async (_context: unknown, _company: string, id: string) =>
      summary(
        records.find((record) => record.id === id) ?? { ...records[0]!, id, code: "CUS-004", name: "Sialkot Sports" },
      ),
    ),
    createCustomerMaster: vi.fn(async () => ({ id: "cus-4" })),
    updateCustomerMaster: vi.fn(
      async (_context: unknown, id: string, input: { status: string; expected_version: number }) => {
        const record = records.find((entry) => entry.id === id)!;
        if (record.version !== input.expected_version)
          throw Object.assign(new Error("Customer changed."), { status: 409 });
        Object.assign(record, input, { version: record.version + 1 });
        return { id };
      },
    ),
    workspace: vi.fn(async (_context: unknown, query: { party_id?: string }) => ({
      balances: balances.filter((row) => row.party_id === query.party_id),
    })),
    // Like the repository, it needs `this`: a detached call fails (found live, S6).
    assistantReceiptOptions: vi.fn(async function (
      this: unknown,
      _context: unknown,
      _company: string,
      party: string | null,
    ) {
      if (this !== source) throw new Error("Called without its repository.");
      return { banks: [], items: items.filter((item) => item.party_id === party) };
    }),
    assistantCustomerStatement: vi.fn(async (_context: unknown, _company: string, party: string) => ({
      opening: party === "cus-1" ? [{ currency: "PKR", amount: "1000.00" }] : [],
      lines:
        party === "cus-1"
          ? [
              {
                date: "2026-12-01",
                operation: "ARI-005",
                type: "recognition",
                item_kind: "invoice",
                document: "INV-005",
                currency: "PKR",
                amount: "3540.00",
              },
              {
                date: "2026-12-02",
                operation: "SET-002",
                type: "settlement",
                item_kind: "invoice",
                document: null,
                currency: "PKR",
                amount: "-500.00",
              },
            ]
          : [],
      total: party === "cus-1" ? 2 : 0,
    })),
  };
  return { source, records };
}
type Fake = ReturnType<typeof fakeCustomers>;

function runtimeFor(fake: Fake, context = actor()) {
  const store = new MemoryActions();
  const runtime: ActionRuntime = {
    action: {
      sources: { customers: fake.source, subledger: fake.source } as unknown as ActionSources,
      context,
      company,
      today: async () => "2026-12-04",
    },
    owner: { tenantId: "tenant-a", companyId: company, userId: "user-a" },
    conversationId,
    store,
  };
  const reply = async (...texts: string[]) => {
    let answer: AssistantAnswer | undefined;
    for (const text of texts) {
      const pending = (await store.open(runtime.owner, conversationId))!;
      answer = await continueAction(runtime, actionDefinition(pending.action)!, pending, text);
    }
    return answer!;
  };
  return { runtime, reply, store };
}
const action = (answer: AssistantAnswer) => {
  if (answer.status !== "action") throw new Error(`Expected an action, got ${JSON.stringify(answer)}`);
  return answer.action;
};
const basics = {
  name: "Sialkot Sports",
  contact_name: "Bilal",
  phone: "052 111",
  email: "accounts@sialkot.example",
  address: "Small Industries Estate",
  tax_id: "NTN-77",
  default_currency: "PKR",
  status: "Active",
};

describe("customer balance, ageing and statement (S6)", () => {
  const ask = (question: string, context = actor(), fake = fakeCustomers()) =>
    answerAssistantQuestion(
      { clock: { read: async () => ({ today: "2026-12-04" }) }, subledger: fake.source } as unknown as AssistantSources,
      context,
      { company_id: company, question },
    );
  const said = (answer: AssistantAnswer) =>
    answer.status === "answered"
      ? answer.summary
      : "message" in answer
        ? String(answer.message)
        : JSON.stringify(answer);

  it("recognises customer questions, and leaves requests and other questions alone", () => {
    expect(isCustomerQuestion("balance of CUS-001")).toBe(true);
    expect(isCustomerQuestion("how much does Lahore Traders owe us?")).toBe(true);
    expect(isCustomerQuestion("statement of customer Lahore Traders last month")).toBe(true);
    expect(isCustomerQuestion("deactivate customer CUS-001")).toBe(false);
    expect(isCustomerQuestion("customer receipts this month")).toBe(false);
    expect(isCustomerQuestion("supplier balance of SUP-001")).toBe(false);
  });

  it("says what a customer owes, how old it is and its oldest overdue invoice", async () => {
    expect(said(await ask("balance of CUS-001"))).toBe(
      "Lahore Traders (CUS-001) owes PKR 4,540.00 as of 4 Dec 2026, on 2 open invoices (INV-001 and INV-005): not yet due PKR 3,540.00, 1–30 days overdue PKR 1,000.00. The oldest overdue is INV-001, due 20 Nov 2026 (14 days overdue).",
    );
    expect(said(await ask("ageing for customer Lahore Traders"))).toBe(
      "Ageing of Lahore Traders (CUS-001) as of 4 Dec 2026: PKR 4,540.00 owed on 2 open invoices (INV-001 and INV-005): not yet due PKR 3,540.00, 1–30 days overdue PKR 1,000.00. The oldest overdue is INV-001, due 20 Nov 2026 (14 days overdue).",
    );
    expect(said(await ask("how much does Karachi Mart owe"))).toBe(
      "Karachi Mart (CUS-002) owes PKR 1,750.00 as of 4 Dec 2026, on 1 open invoice (INV-007): not yet due PKR 1,750.00. None of it is overdue. It is net of 1 credit not yet applied (SCN-001).",
    );
    expect(said(await ask("balance of customer Quetta Foods"))).toBe(
      "Quetta Foods (CUS-003) owes nothing as of 4 Dec 2026: they have no open invoices.",
    );
  });

  it("writes a statement with the opening, each movement, the running and closing balance", async () => {
    expect(said(await ask("statement of CUS-001"))).toBe(
      [
        "Statement of Lahore Traders (CUS-001), this calendar year to date (2026-01-01 to 2026-12-04): 2 movements.",
        "Opening balance: PKR 1,000.00",
        "1 Dec 2026 · Invoice INV-005 · +PKR 3,540.00 · balance PKR 4,540.00",
        "2 Dec 2026 · Receipt SET-002 · −PKR 500.00 · balance PKR 4,040.00",
        "Closing balance: PKR 4,040.00",
      ].join("\n"),
    );
    expect(said(await ask("statement of customer Karachi Mart last month"))).toBe(
      "Statement of Karachi Mart (CUS-002), last month (2026-11-01 to 2026-11-30): no invoices, credit notes or receipts in the period. Balance owed throughout: nothing.",
    );
  });

  it("says when the customer can't be found, is ambiguous, or the user can't read receivables", async () => {
    expect(said(await ask("balance of CUS-099"))).toBe(
      "I couldn't find customer CUS-099. Check the code and ask again.",
    );
    expect(said(await ask("balance of customer ra"))).toBe(
      "Several customers match that name. Name the customer by its code, such as CUS-001.",
    );
    expect(said(await ask("balance of CUS-001", actor(["sales.document.read"])))).toMatch(
      /needs finance\.subledger\.read, which you don't have in this company/,
    );
  });
});

describe("customer profile (S6)", () => {
  it("asks every profile detail the Customers screen collects, and documents the rest (F8)", () => {
    expect(formCoverage(actionDefinition("customer.create")!)).toEqual({ missing: [], unknown: [], later: {} });
    // Every profile key reaches the schema the screen saves.
    const keys = actionDefinition("customer.create")!.fields.map((field) => field.sends ?? field.key);
    for (const key of [
      "profile.entity_type",
      "profile.credit_days",
      "profile.currency",
      "profile.bank_accounts",
      "profile.notes",
    ])
      expect(keys).toContain(key);
  });

  it("collects the profile, a different delivery address and a bank account, and saves them together", async () => {
    const fake = fakeCustomers();
    const { runtime, reply } = runtimeFor(fake);
    const definition = actionDefinition("customer.create")!;
    const first = action(
      await startAction(runtime, definition, {
        fields: { ...basics, entity_type: "Individual", tax_status: "Registered", credit_days: "30" },
      }),
    );
    expect(first.prompt).toBe("What is their trading or display name? Skip if it is the same as the name.");
    await reply("skip", "skip", "skip");
    expect(action(await reply("not a web address")).note).toBe(
      "Enter a full web address, such as https://example.com.",
    );
    await reply(
      "https://sialkot.example",
      "Mr",
      "Accounts Manager",
      "0300 1112223",
      "Sialkot",
      "Punjab",
      "51310",
      "Pakistan",
    );
    // A different delivery address is asked line by line.
    expect(action(await reply("No")).prompt).toBe("What is the delivery street address?");
    await reply("Plot 4, Export Zone", "Sialkot", "skip", "skip", "skip");
    expect(action(await reply("STRN-55")).prompt).toBe("What is their withholding tax reference? Skip if none.");
    await reply("skip", "Cheque");
    const currency = action(await reply("USD"));
    expect(currency.prompt).toBe(
      "What reference should their payments carry (such as their account code)? Skip if none.",
    );
    expect(action(await reply("skip", "Yes")).prompt).toBe("Bank account 1: Which bank is the account with?");
    await reply("Meezan Bank", "Sialkot Sports", "0101-555", "skip", "skip", "Paris Road", "skip", "skip", "skip");
    expect(action(await reply("no")).prompt).toBe("Any internal notes about them? Skip if none.");
    const review = action(await reply("Pays by the 10th"));
    expect(review.state).toBe("awaiting_confirmation");
    expect(review.summary).toContainEqual({ field: "Credit days", value: "30 days" });
    expect(review.summary).toContainEqual({ field: "Delivery street", value: "Plot 4, Export Zone" });

    expect(await confirmAction(runtime, definition, review.id, review.version)).toMatchObject({ state: "completed" });
    const [, input] = fake.source.createCustomerMaster.mock.calls[0] as unknown as [unknown, unknown];
    const saved = customerMasterInputSchema.parse(input);
    expect(saved).toMatchObject({
      name: "Sialkot Sports",
      default_currency: "PKR",
      status: "active",
      profile: {
        entity_type: "individual",
        website: "https://sialkot.example",
        contact_title: "Mr",
        contact_name: "Bilal",
        designation: "Accounts Manager",
        mobile: "0300 1112223",
        billing_city: "Sialkot",
        billing_province: "Punjab",
        billing_postal_code: "51310",
        billing_country: "Pakistan",
        delivery_same_as_billing: false,
        delivery_address: {
          street: "Plot 4, Export Zone",
          city: "Sialkot",
          province: "",
          postal_code: "",
          country: "",
        },
        tax_status: "registered",
        tax_registration: "STRN-55",
        payment_method: "cheque",
        credit_days: 30,
        currency: "USD",
        notes: "Pays by the 10th",
      },
    });
    expect(saved.profile.bank_accounts).toEqual([
      expect.objectContaining({
        bank_name: "Meezan Bank",
        account_title: "Sialkot Sports",
        account_number: "0101-555",
        branch: "Paris Road",
        is_default: true,
      }),
    ]);
  });

  it("refuses a bank account with neither an account number nor an IBAN, and days out of range", async () => {
    expect(
      profileProblem({
        add_bank_account: { value: "yes", display: "Yes" },
        "bank_accounts.n": { value: "1", display: "1" },
        "bank_accounts.0.bank_name": { value: "HBL", display: "HBL" },
        "bank_accounts.0.account_title": { value: "X", display: "X" },
      }),
    ).toBe("Bank account 1 needs an account number or an IBAN.");
    const { runtime } = runtimeFor(fakeCustomers());
    const started = action(
      await startAction(runtime, actionDefinition("customer.create")!, { fields: { ...basics, credit_days: "400" } }),
    );
    expect(started.note).toBe("Credit days: Enter a whole number of days from 0 to 365.");
  });

  it("changes one profile detail against the record's own, keeping its bank accounts", async () => {
    const fake = fakeCustomers();
    const { runtime } = runtimeFor(fake);
    const definition = actionDefinition("customer.update")!;
    const started = action(
      await startAction(runtime, definition, {
        identifier: "CUS-001",
        fields: { credit_days: "45", payment_method: "Bank transfer" },
      }),
    );
    expect(started).toMatchObject({
      state: "awaiting_confirmation",
      summary: [
        { field: "Payment method", before: "Not specified", value: "Bank transfer" },
        { field: "Credit days", before: "0 days", value: "45 days" },
      ],
    });
    expect(await confirmAction(runtime, definition, started.id, started.version)).toMatchObject({ state: "completed" });
    expect(fake.source.updateCustomerMaster).toHaveBeenCalledWith(
      expect.anything(),
      "cus-1",
      expect.objectContaining({
        expected_version: 3,
        profile: expect.objectContaining({
          credit_days: 45,
          payment_method: "bank_transfer",
          contact_name: "Imran",
          bank_accounts: [expect.objectContaining({ id: "acc-1", account_number: "001", is_default: true })],
        }),
      }),
      expect.stringMatching(/^assistant-action-/),
    );
  });
});

describe("deactivating and reactivating a customer (S6)", () => {
  it("understands remove, delete and deactivate as deactivate, and activate as reactivate", () => {
    const step = (text: string) => {
      const matched = matchStepRequest(text);
      return matched && "definition" in matched ? [matched.definition.id, matched.request.identifier] : matched;
    };
    expect(step("deactivate customer CUS-001")).toEqual(["customer.deactivate", "CUS-001"]);
    expect(step("Remove the customer Lahore Traders")).toEqual(["customer.deactivate", "Lahore Traders"]);
    expect(step("delete CUS-001")).toEqual(["customer.deactivate", "CUS-001"]);
    expect(step("disable Lahore Traders customer")).toEqual(["customer.deactivate", "Lahore Traders"]);
    expect(step("reactivate customer CUS-003")).toEqual(["customer.activate", "CUS-003"]);
    // "Activate" is submit for documents, but a customer is reactivated.
    expect(step("activate CUS-003")).toEqual(["customer.activate", "CUS-003"]);
    expect(step("remove customer receipt SET-001")?.[0]).not.toBe("customer.deactivate");
  });

  it("shows what the customer still owes, keeps its history, and sends the whole record with its version", async () => {
    const fake = fakeCustomers();
    const { runtime } = runtimeFor(fake);
    const definition = actionDefinition("customer.deactivate")!;
    const review = action(await startAction(runtime, definition, { identifier: "CUS-001" }));
    expect(review.state).toBe("awaiting_confirmation");
    expect(review.summary).toContainEqual({ section: "Record", field: "Still owes", value: "PKR 4,540.00" });
    expect(review.prompt).toMatch(/^Removing a customer deactivates it: it keeps its code, invoices, receipts/);
    expect(await confirmAction(runtime, definition, review.id, review.version)).toMatchObject({ state: "completed" });
    expect(fake.source.updateCustomerMaster).toHaveBeenCalledWith(
      expect.anything(),
      "cus-1",
      expect.objectContaining({
        status: "inactive",
        name: "Lahore Traders",
        expected_version: 3,
        profile: expect.objectContaining({
          contact_name: "Imran",
          bank_accounts: [expect.objectContaining({ id: "acc-1" })],
        }),
      }),
      expect.stringMatching(/^assistant-action-/),
    );
    expect(fake.records[0]!.status).toBe("inactive");
  });

  it("nets credits from what is owed, and says when the customer is already in that state", async () => {
    const fake = fakeCustomers();
    const { runtime } = runtimeFor(fake);
    const review = action(
      await startAction(runtime, actionDefinition("customer.deactivate")!, { identifier: "Karachi Mart" }),
    );
    expect(review.summary).toContainEqual({ section: "Record", field: "Still owes", value: "PKR 1,750.00" });
    const already = await startAction(runtime, actionDefinition("customer.deactivate")!, { identifier: "CUS-003" });
    expect(already.status === "help" && already.message).toMatch(/^CUS-003 is inactive, so I can't deactivate it/);
    const back = action(await startAction(runtime, actionDefinition("customer.activate")!, { identifier: "CUS-003" }));
    expect(back.summary).toContainEqual({ section: "Record", field: "Still owes", value: "Nothing" });
    expect(await confirmAction(runtime, actionDefinition("customer.activate")!, back.id, back.version)).toMatchObject({
      state: "completed",
    });
    expect(fake.records[2]!.status).toBe("active");
  });

  it("needs Finance's manage permission, and names a customer it can't find", async () => {
    const fake = fakeCustomers();
    const refused = await startAction(
      runtimeFor(fake, actor(["finance.subledger.read"])).runtime,
      actionDefinition("customer.deactivate")!,
      {
        identifier: "CUS-001",
      },
    );
    expect(refused.status).toBe("help");
    expect(fake.source.updateCustomerMaster).not.toHaveBeenCalled();
    const missing = await startAction(runtimeFor(fake).runtime, actionDefinition("customer.deactivate")!, {
      identifier: "Nobody Ltd",
    });
    expect(missing.status === "help" && missing.message).toBe(
      `I couldn't find exactly one customer "Nobody Ltd". Use its code, such as CUS-001, or its exact name; you can see them in Sales › Customers.`,
    );
  });
});
