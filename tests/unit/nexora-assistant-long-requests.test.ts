import { describe, expect, it } from "vitest";
import { z } from "zod";
import { startAction, type ActionRuntime } from "../../server/api/src/modules/assistant/actions/engine.js";
import {
  choiceField,
  dateField,
  textField,
  type ActionDefinition,
} from "../../server/api/src/modules/assistant/actions/fields.js";
import { matchActionRequest, matchDeriveRequest } from "../../server/api/src/modules/assistant/actions/requests.js";
import { numberedQuestions } from "../../server/api/src/modules/assistant/summary-questions.js";

/** Test report 2026-12-10, issues 10 and 12: long requests keep every value and ask only what is missing. */
const read = (question: string) => {
  const found = matchActionRequest(question);
  return found ? { id: found.definition.id, fields: found.request?.fields, quick: found.request?.quick } : undefined;
};

describe("details in one long request", () => {
  it("reads a customer's details, leaving out the heading and the closing instruction", () => {
    expect(
      read(
        "Create a new Customer TEST: name TEST Customer QA, email test.qa@example.com, phone 03001234567, city Karachi, Pakistan. Give the exact customer ID/code created.",
      ),
    ).toEqual({
      id: "customer.create",
      fields: {
        name: "TEST Customer QA",
        email: "test.qa@example.com",
        phone: "03001234567",
        billing_city: "Karachi",
        billing_country: "Pakistan",
      },
      quick: true,
    });
  });

  it("reads a bank payment's, receipt's and transfer's line details", () => {
    expect(
      read(
        "Create a new Bank Payment TEST for QA audit: pay 1000 PKR from Operating Bank, payee TEST Vendor, description TEST Payment, date today 2026-12-11. Give me the exact payment ID/code created.",
      ),
    ).toEqual({
      id: "bank-payment.create",
      fields: {
        bank_account_id: "Operating Bank",
        posting_date: "2026-12-11",
        "lines.0.amount": "1000",
        "lines.0.narration": "TEST Payment (payee: TEST Vendor)",
      },
      quick: true,
    });
    expect(
      read(
        "Create a bank receipt: receive PKR 2,000 into Operating Bank from Ali Traders, reference BR-X1, date 2026-12-11",
      )?.fields,
    ).toEqual({
      bank_account_id: "Operating Bank",
      posting_date: "2026-12-11",
      "lines.0.payer": "Ali Traders",
      "lines.0.amount": "2000",
      "lines.0.reference": "BR-X1",
    });
    expect(
      read("Create a new Bank Transfer: transfer 750 PKR from Operating Bank to Reserve Bank, reference T-1")?.fields,
    ).toEqual({
      "lines.0.from": "Operating Bank",
      "lines.0.to": "Reserve Bank",
      "lines.0.amount": "750",
      "lines.0.reference": "T-1",
    });
  });

  it("reads a sales document's customer, items and dates", () => {
    expect(
      read("Create a sales invoice for customer CUS-308, 10 units of PRD-001 at 1000 PKR each, due 2026-12-31"),
    ).toEqual({
      id: "sales-invoice.create",
      fields: {
        customer_id: "CUS-308",
        currency: "PKR",
        due_date: "2026-12-31",
        "lines.0.product": "PRD-001",
        "lines.0.quantity": "10",
        "lines.0.price": "1000",
      },
      quick: true,
    });
  });

  it("takes a receipt for a sales invoice as a customer receipt, and a note of a delivery as a delivery", () => {
    const receipt = "Create a receipt for sales invoice INV-703, customer CUS-308, 10000 PKR into Operating Bank";
    expect(matchDeriveRequest(receipt)).toBeUndefined();
    expect(read(receipt)).toMatchObject({
      id: "customer-receipt.create",
      fields: { customer_id: "INV-703", payment_amount: "10000", bank_account_id: "Operating Bank" },
    });
    expect(matchDeriveRequest("Create a sales delivery note for sales order SO-601")).toMatchObject({
      definition: { id: "sales-delivery.derive" },
      request: { fields: { source: "SO-601" } },
    });
    expect(
      matchDeriveRequest("Create a sales order from quotation QTN-454, 10 units of PRD-001 at 1000 PKR each"),
    ).toMatchObject({ definition: { id: "sales-order.derive" }, request: { fields: { source: "QTN-454" } } });
  });

  it("leaves plain requests and questions as they were", () => {
    expect(read("Create a customer")).toEqual({ id: "customer.create", fields: undefined, quick: undefined });
    expect(read("Create a customer called Black, Decker and Sons")?.fields).toEqual({
      name: "Black, Decker and Sons",
    });
    expect(read("How do I create a customer with an email address?")).toBeUndefined();
  });
});

describe("asking only what is missing", () => {
  const definition: ActionDefinition = {
    id: "thing.create",
    mode: "create",
    noun: "thing",
    label: "New thing",
    permissions: [],
    available: () => true,
    fields: [
      textField("name", "Name", "What is its name?", z.string(), { required: true }),
      textField("email", "Email", "What is the email?", z.email()),
      textField("notes", "Notes", "Any notes?", z.string()),
      dateField("document_date", "Date", "What date?"),
      choiceField("status", "Status", "Active?", async () => [
        { label: "Active", value: "active" },
        { label: "Inactive", value: "inactive" },
      ]),
    ],
    execute: async () => ({ id: "1" }),
    readBack: async () => undefined,
  };
  const start = async (request: Parameters<typeof startAction>[2]) => {
    const runtime = {
      action: { sources: {}, context: { actor: { permissions: [] } }, company: "c", today: async () => "2026-12-11" },
      owner: {},
      conversationId: "c",
      store: {
        create: async (_owner: unknown, _conversation: string, input: object) => ({
          id: "8a5f1a0e-0000-4000-8000-000000000001",
          version: 1,
          ...input,
        }),
      },
    } as unknown as ActionRuntime;
    const answer = await startAction(runtime, definition, request);
    if (answer.status !== "action") throw new Error(answer.status);
    return answer.action;
  };

  it("goes straight to the summary, saying what was filled in and left blank", async () => {
    const action = await start({ quick: true, fields: { name: "A", email: "a@b.com" } });
    expect(action.state).toBe("awaiting_confirmation");
    expect(action.summary).toEqual([
      { field: "Name", value: "A" },
      { field: "Email", value: "a@b.com" },
      { field: "Date", value: "11 Dec 2026" },
      { field: "Status", value: "Active" },
      { field: "Filled in for you", value: "Date: 11 Dec 2026 · Status: Active" },
      { field: "Left blank", value: "Notes (add any with Edit)" },
    ]);
  });

  it("asks again for a stated value that isn't accepted, and says what it didn't use", async () => {
    const action = await start({ quick: true, fields: { name: "A", notes: "n", email: "nope" }, unused: ["extra"] });
    expect(action).toMatchObject({ state: "collecting", prompt: "What is the email?" });
    expect(action.note).toMatch(/^Email: .*Not used: extra\.$/);
  });

  it("still asks each question when the request gave no details", async () => {
    expect(await start({ fields: { name: "A" } })).toMatchObject({
      state: "collecting",
      prompt: "What is the email?",
    });
  });
});

describe("several numbered questions", () => {
  it("splits them, and leaves one question or a code alone", () => {
    expect(numberedQuestions("1) How many customers? 2) What is the bank balance?")).toEqual([
      "How many customers?",
      "What is the bank balance?",
    ]);
    expect(numberedQuestions("Answer these: 1. Cash? 2. Sales?")).toEqual(["Cash?", "Sales?"]);
    expect(numberedQuestions("Show invoice INV-001")).toBeUndefined();
  });
});
