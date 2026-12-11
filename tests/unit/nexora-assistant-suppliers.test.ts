import { describe, expect, it, vi } from "vitest";
import { supplierInputSchema, type AssistantAnswer } from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import { actionDefinition, type ActionSources } from "../../server/api/src/modules/assistant/actions/definitions.js";
import { formCoverage } from "../../server/api/src/modules/assistant/actions/coverage.js";
import {
  confirmAction,
  continueAction,
  startAction,
  type ActionRuntime,
} from "../../server/api/src/modules/assistant/actions/engine.js";
import { matchStepRequest } from "../../server/api/src/modules/assistant/actions/requests.js";
import { isAssetReturnQuestion } from "../../server/api/src/modules/assistant/asset-return-questions.js";
import { isSupplierQuestion } from "../../server/api/src/modules/assistant/supplier-questions.js";
import { answerAssistantQuestion, type AssistantSources } from "../../server/api/src/modules/assistant/service.js";
import { MemoryActions } from "./assistant-action-memory.js";

/**
 * Phase P (P6): suppliers. The supplier form asks the whole business profile the Suppliers screen
 * collects; removing a supplier deactivates it (and it can be reactivated) through the screen's own
 * save with the record's version, saying what is still owed and that Purchases won't pay an inactive
 * supplier; a supplier's risk is read (no screen changes it); asset returns and refunds are read from
 * Fixed Assets.
 */
const company = "company-a";
const conversationId = "6a1e2f3a-4b5c-4d6e-8f7a-9b0c1d2e3f77";
const all = [
  "procurement.vendor.read",
  "procurement.vendor.create",
  "procurement.document.read",
  "finance.subledger.read",
  "assets.asset.read",
];
const actor = (permissions = all) =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId: "user-a", displayName: "User A", permissions },
  }) as unknown as BankingActorContext;

const bankAccount = {
  id: "acc-1",
  bank_name: "HBL",
  branch: "",
  branch_code: "",
  country: "",
  account_title: "Summit Textiles",
  account_number: "001",
  iban: "",
  swift: "",
  currency: "",
  is_default: true,
};
const supplier = (fields: Record<string, unknown>) => ({
  company_id: company,
  tax_id: "",
  email: "",
  phone: "",
  address: "",
  status: "active",
  risk_status: "normal",
  version: 3,
  profile: { contact_name: "Imran", credit_days: 0, bank_accounts: [bankAccount] },
  ...fields,
});

function fakeSuppliers() {
  const records = [
    supplier({ id: "sup-1", code: "SUP-001", name: "Summit Textiles" }),
    supplier({ id: "sup-2", code: "SUP-002", name: "Quetta Foods", status: "inactive", profile: {} }),
    supplier({ id: "sup-3", code: "SUP-003", name: "Risky Traders", risk_status: "blocked", profile: {} }),
    supplier({ id: "sup-4", code: "SUP-004", name: "Watched Ltd", risk_status: "watch", profile: {} }),
  ];
  const source = {
    suppliers: vi.fn(
      async (
        _context: unknown,
        query: { search: string; limit: number },
        exact?: string,
        ordered?: { offset: number },
      ) => {
        const matching = exact
          ? records.filter((item) => item.code.toLowerCase() === exact || item.name.toLowerCase() === exact)
          : records.filter((item) => `${item.code} ${item.name}`.toLowerCase().includes(query.search.toLowerCase()));
        const from = ordered?.offset ?? 0;
        return { items: matching.slice(from, from + query.limit), next_cursor: null };
      },
    ),
    supplierSummary: vi.fn(async (_context: unknown, _company: string, id: string) =>
      records.find((item) => item.id === id)!,
    ),
    saveSupplier: vi.fn(async (_context: unknown, id: string | null, input: Record<string, unknown>) => {
      if (id) {
        const record = records.find((item) => item.id === id)!;
        Object.assign(record, input, { version: Number(record.version) + 1 });
        return { record };
      }
      const record = { ...input, id: "sup-new", code: "SUP-005", version: 1, risk_status: "normal" };
      records.push(record as never);
      return { record };
    }),
    options: vi.fn(async () => ({
      currencies: [
        { code: "PKR", name: "Rupee" },
        { code: "USD", name: "Dollar" },
      ],
    })),
    list: vi.fn(async (_context: unknown, query: { supplier_id?: string; state?: string }) => ({
      items: query.supplier_id === "sup-1" && query.state === "draft" ? [{ code: "PO-009" }] : [],
      next_cursor: null,
    })),
    // Like the repository, it needs `this`: a detached call fails (found live in S6).
    assistantSupplierAccount: vi.fn(async function (this: unknown, _context: unknown, _company: string, id: string) {
      if (this !== source) throw new Error("Called without its repository.");
      return {
        parties: id === "sup-1" ? ["fp-1"] : [],
        items:
          id === "sup-1"
            ? [
                { kind: "invoice", currency: "PKR", outstanding: "1000.00" },
                { kind: "advance", currency: "PKR", outstanding: "-200.00" },
              ]
            : [],
      };
    }),
  };
  return { source, records };
}
type Fake = ReturnType<typeof fakeSuppliers>;

function runtimeFor(fake: Fake, context = actor()) {
  const store = new MemoryActions();
  const runtime: ActionRuntime = {
    action: {
      sources: { suppliers: fake.source, purchases: fake.source, subledger: fake.source } as unknown as ActionSources,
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
  return { runtime, reply };
}
const action = (answer: AssistantAnswer) => {
  if (answer.status !== "action") throw new Error(`Expected an action, got ${JSON.stringify(answer)}`);
  return answer.action;
};

describe("supplier profile (P6)", () => {
  it("asks every profile detail the Suppliers screen collects, and leaves nothing for later (F8)", () => {
    expect(formCoverage(actionDefinition("supplier.create")!)).toEqual({ missing: [], unknown: [], later: {} });
    const keys = actionDefinition("supplier.create")!.fields.map((field) => field.sends ?? field.key);
    for (const key of [
      "profile.entity_type",
      "profile.credit_days",
      "profile.currency",
      "profile.bank_accounts",
      "profile.notes",
    ])
      expect(keys).toContain(key);
  });

  it("asks from the company's side, and saves the profile with a bank account", async () => {
    const fake = fakeSuppliers();
    const { runtime, reply } = runtimeFor(fake);
    const definition = actionDefinition("supplier.create")!;
    const first = action(
      await startAction(runtime, definition, {
        fields: {
          name: "Sialkot Steel",
          contact_name: "Bilal",
          phone: "052 111",
          email: "accounts@sialkot.example",
          address: "Small Industries Estate",
          tax_id: "NTN-77",
          status: "Active",
          entity_type: "Company",
        },
      }),
    );
    expect(first.prompt).toBe("What is their trading or display name? Skip if it is the same as the name.");
    // Trading name … withholding reference: each optional, skipped.
    let answer = action(await reply("skip"));
    for (let guard = 0; guard < 30 && !/How do you usually pay/.test(answer.prompt ?? ""); guard += 1)
      answer = action(await reply("skip"));
    expect(answer.prompt).toBe("How do you usually pay them?");
    expect(action(await reply("Bank transfer")).prompt).toBe(
      "How many days of credit do they give you (0 to 365)? Skip for none.",
    );
    const currency = action(await reply("30"));
    expect(currency.prompt).toBe("Which currency do they prefer to be paid in? Skip if not specified.");
    expect(currency.choices?.map((choice) => choice.label)).toEqual(["PKR", "USD"]);
    await reply("USD", "skip");
    expect(action(await reply("Yes")).prompt).toBe("Bank account 1: Which bank is the account with?");
    await reply("Meezan Bank", "Sialkot Steel", "0101-555", "skip", "skip", "skip", "skip", "skip", "skip");
    const review = action(await reply("no", "skip"));
    expect(review.state).toBe("awaiting_confirmation");
    expect(await confirmAction(runtime, definition, review.id, review.version)).toMatchObject({ state: "completed" });
    const [, id, input] = fake.source.saveSupplier.mock.calls[0] as unknown as [unknown, null, unknown];
    expect(id).toBeNull();
    expect(supplierInputSchema.parse(input)).toMatchObject({
      name: "Sialkot Steel",
      status: "active",
      profile: {
        contact_name: "Bilal",
        entity_type: "company",
        payment_method: "bank_transfer",
        credit_days: 30,
        currency: "USD",
        bank_accounts: [
          expect.objectContaining({ bank_name: "Meezan Bank", account_number: "0101-555", is_default: true }),
        ],
      },
    });
  });

  it("changes one profile detail against the record's own, keeping its bank accounts", async () => {
    const fake = fakeSuppliers();
    const { runtime } = runtimeFor(fake);
    const definition = actionDefinition("supplier.update")!;
    const started = action(
      await startAction(runtime, definition, { identifier: "SUP-001", fields: { credit_days: "45" } }),
    );
    expect(started).toMatchObject({
      state: "awaiting_confirmation",
      summary: [{ field: "Credit days", before: "0 days", value: "45 days" }],
    });
    expect(await confirmAction(runtime, definition, started.id, started.version)).toMatchObject({ state: "completed" });
    expect(fake.source.saveSupplier).toHaveBeenCalledWith(
      expect.anything(),
      "sup-1",
      expect.objectContaining({
        expected_version: 3,
        profile: expect.objectContaining({
          credit_days: 45,
          contact_name: "Imran",
          bank_accounts: [expect.objectContaining({ id: "acc-1", account_number: "001" })],
        }),
      }),
      expect.stringMatching(/^assistant-action-/),
      expect.any(String),
    );
  });
});

describe("deactivating and reactivating a supplier (P6)", () => {
  it("understands remove, delete and deactivate as deactivate, and activate as reactivate", () => {
    const step = (text: string) => {
      const matched = matchStepRequest(text);
      return matched && "definition" in matched ? [matched.definition.id, matched.request.identifier] : matched;
    };
    expect(step("deactivate supplier SUP-001")).toEqual(["supplier.deactivate", "SUP-001"]);
    expect(step("Remove the supplier Summit Textiles")).toEqual(["supplier.deactivate", "Summit Textiles"]);
    expect(step("delete SUP-001")).toEqual(["supplier.deactivate", "SUP-001"]);
    expect(step("disable Summit Textiles vendor")).toEqual(["supplier.deactivate", "Summit Textiles"]);
    expect(step("reactivate vendor SUP-002")).toEqual(["supplier.activate", "SUP-002"]);
    expect(step("activate SUP-002")).toEqual(["supplier.activate", "SUP-002"]);
    expect(step("remove supplier payment PAY-001")?.[0]).not.toBe("supplier.deactivate");
  });

  it("shows what is owed and the unfinished documents, says it can't be paid while inactive, and keeps the record", async () => {
    const fake = fakeSuppliers();
    const { runtime } = runtimeFor(fake);
    const definition = actionDefinition("supplier.deactivate")!;
    const review = action(await startAction(runtime, definition, { identifier: "SUP-001" }));
    expect(review.state).toBe("awaiting_confirmation");
    expect(review.summary).toContainEqual({ section: "Record", field: "Still owed to them", value: "PKR 800.00" });
    expect(review.summary).toContainEqual({
      section: "Record",
      field: "Drafts and documents waiting for approval",
      value: "PO-009",
    });
    expect(review.summary).toContainEqual({ section: "Record", field: "Risk", value: "Normal" });
    expect(review.prompt).toMatch(/^Removing a supplier deactivates it: .*can't be paid until it is reactivated/);
    expect(await confirmAction(runtime, definition, review.id, review.version)).toMatchObject({ state: "completed" });
    expect(fake.source.saveSupplier).toHaveBeenCalledWith(
      expect.anything(),
      "sup-1",
      expect.objectContaining({
        status: "inactive",
        name: "Summit Textiles",
        expected_version: 3,
        profile: expect.objectContaining({ bank_accounts: [expect.objectContaining({ id: "acc-1" })] }),
      }),
      expect.stringMatching(/^assistant-action-/),
      expect.any(String),
    );
    expect(fake.records[0]!.status).toBe("inactive");
  });

  it("says when the supplier is already in that state, reactivates, and needs the supplier permission", async () => {
    const fake = fakeSuppliers();
    const { runtime } = runtimeFor(fake);
    const already = await startAction(runtime, actionDefinition("supplier.deactivate")!, { identifier: "SUP-002" });
    expect(already.status === "help" && already.message).toMatch(/^SUP-002 is inactive, so I can't deactivate it/);
    const back = action(await startAction(runtime, actionDefinition("supplier.activate")!, { identifier: "SUP-002" }));
    expect(await confirmAction(runtime, actionDefinition("supplier.activate")!, back.id, back.version)).toMatchObject({
      state: "completed",
    });
    expect(fake.records[1]!.status).toBe("active");
    const { runtime: reader } = runtimeFor(fakeSuppliers(), actor(["procurement.vendor.read"]));
    const refused = await startAction(reader, actionDefinition("supplier.deactivate")!, { identifier: "SUP-001" });
    expect(refused.status === "help" && refused.message).toBe(
      "You don't have permission to deactivate suppliers in this company, so I can't do this for you. Ask an administrator for access.",
    );
    expect(fakeSuppliers().source.saveSupplier).not.toHaveBeenCalled();
  });
});

describe("supplier risk (P6)", () => {
  const ask = (question: string, fake = fakeSuppliers()) =>
    answerAssistantQuestion(
      {
        clock: { read: async () => ({ today: "2026-12-04" }) },
        purchases: fake.source,
        subledger: fake.source,
      } as unknown as AssistantSources,
      actor(),
      { company_id: company, question },
    );
  const said = (answer: AssistantAnswer) =>
    answer.status === "answered"
      ? answer.summary
      : "message" in answer
        ? String(answer.message)
        : JSON.stringify(answer);

  it("recognises risk questions and leaves steps alone", () => {
    expect(isSupplierQuestion("what is the risk of supplier SUP-001?")).toBe(true);
    expect(isSupplierQuestion("which suppliers are blocked")).toBe(true);
    expect(isSupplierQuestion("block supplier SUP-001")).toBe(true);
    expect(isSupplierQuestion("deactivate supplier SUP-001")).toBe(false);
  });

  it("says one supplier's risk and what it means, and lists the blocked and watched suppliers", async () => {
    expect(said(await ask("what is the risk of supplier SUP-001?"))).toBe(
      "Summit Textiles (SUP-001) is active and its risk is normal. It can be used on purchase documents.",
    );
    expect(said(await ask("is supplier SUP-003 blocked?"))).toBe(
      "Risky Traders (SUP-003) is active and its risk is blocked. Purchases won't accept it on any document while it is blocked, payments of its bills included.",
    );
    expect(said(await ask("risk status of supplier SUP-002"))).toMatch(
      /is inactive and its risk is normal\. While it is inactive/,
    );
    expect(said(await ask("which suppliers are blocked or on watch?"))).toBe(
      "2 suppliers are blocked or on watch, of 4 suppliers.\nBlocked (1): Risky Traders (SUP-003)\nOn watch (1): Watched Ltd (SUP-004)",
    );
    expect(said(await ask("blocked suppliers"))).toBe(
      "1 supplier is blocked, of 4 suppliers.\nBlocked (1): Risky Traders (SUP-003)",
    );
  });

  it("says plainly that a risk can't be changed", async () => {
    expect(said(await ask("block supplier SUP-001"))).toMatch(/no Nexora screen changes it, so I can't either/);
    expect(said(await ask("put supplier SUP-001 on watch"))).toMatch(/no Nexora screen changes it/);
  });
});

describe("asset returns and refunds (P6)", () => {
  const returnEvent = {
    id: "ev-1",
    code: "AEV-001",
    asset_id: "asset-1",
    asset_code: "FA-001",
    type: "return",
    date: "2026-11-10",
    state: "posted",
    input: { amount: "50000.00", credit_note_reference: "CN-77", expected_refund_date: "2026-12-15" },
  };
  const refundEvent = {
    id: "ev-2",
    code: "AEV-002",
    asset_id: "asset-1",
    asset_code: "FA-001",
    type: "refund",
    date: "2026-11-20",
    state: "posted",
    input: { amount: "20000.00", return_event_id: "ev-1" },
  };
  const assets = {
    workspace: vi.fn(async (_context: unknown, query: { event_type?: string }) => ({
      assets: {
        items: [{ id: "asset-1", base_currency: "PKR", supplier_name: "Summit Textiles" }],
        total: 1,
        next_offset: null,
      },
      events: query.event_type === "return" ? [returnEvent] : query.event_type === "refund" ? [refundEvent] : [],
      runs: [],
    })),
  };
  const assetReports = {
    registerValue: vi.fn(),
    dashboard: vi.fn(async () => ({
      returned: 1,
      refund_outstanding: "30000.00",
      refunds_next_offset: null,
      refunds: [
        {
          asset_id: "asset-1",
          asset_code: "FA-001",
          asset_name: "Laptop",
          supplier_name: "Summit Textiles",
          return_code: "AEV-001",
          date: "2026-11-10",
          amount: "50000.00",
          outstanding: "30000.00",
        },
      ],
    })),
  };
  const ask = (question: string, context = actor()) =>
    answerAssistantQuestion(
      { clock: { read: async () => ({ today: "2026-12-04" }) }, assets, assetReports } as unknown as AssistantSources,
      context,
      { company_id: company, question },
    );
  const said = (answer: AssistantAnswer) =>
    answer.status === "answered"
      ? answer.summary
      : "message" in answer
        ? String(answer.message)
        : JSON.stringify(answer);

  it("recognises return and refund questions, and leaves recording one to Fixed Assets", () => {
    expect(isAssetReturnQuestion("asset returns")).toBe(true);
    expect(isAssetReturnQuestion("which assets were returned to suppliers")).toBe(true);
    expect(isAssetReturnQuestion("asset refunds still owed")).toBe(true);
    expect(isAssetReturnQuestion("return asset FA-001")).toBe(false);
    expect(isAssetReturnQuestion("sales returns")).toBe(false);
  });

  it("lists returns with their credit note and refund still owed, refunds with their return, and what suppliers owe", async () => {
    expect(said(await ask("asset returns"))).toBe(
      "1 asset return, latest first; suppliers still owe PKR 30,000.00 in refunds on them:\nAEV-001 · FA-001 · 10 Nov 2026 · posted · Summit Textiles · PKR 50,000.00 · credit note CN-77 · PKR 30,000.00 still to refund (expected 15 Dec 2026)",
    );
    expect(said(await ask("asset refunds"))).toBe(
      "1 asset refund, latest first:\nAEV-002 · FA-001 · 20 Nov 2026 · posted · PKR 20,000.00 · for return AEV-001",
    );
    expect(said(await ask("asset refunds still owed by suppliers"))).toBe(
      "Suppliers still owe PKR 30,000.00 in refunds for 1 returned asset:\nAEV-001 · FA-001 Laptop · Summit Textiles · returned 10 Nov 2026 · PKR 30,000.00 of PKR 50,000.00 still to refund",
    );
  });

  it("needs Fixed Assets' read access", async () => {
    expect(said(await ask("asset returns", actor(["procurement.vendor.read"])))).toMatch(/needs assets\.asset\.read/);
  });
});
