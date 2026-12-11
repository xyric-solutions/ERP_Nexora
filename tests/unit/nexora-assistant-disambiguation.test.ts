import { describe, expect, it, vi } from "vitest";
import { assistantAnswerSchema } from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import { disambiguate } from "../../server/api/src/modules/assistant/disambiguation.js";
import { answerAssistantQuestion } from "../../server/api/src/modules/assistant/service.js";

/** Plan F6: "payment", "receipt", "transfer", "return", "project" and "location" are asked about unless context decides. */
const asked = (question: string, prior?: string[]) => {
  const result = disambiguate(question, prior);
  if (!result.answer) throw new Error(`"${question}" was not asked about`);
  const answer = assistantAnswerSchema.parse(result.answer);
  if (answer.status !== "help") throw new Error(`status ${answer.status}`);
  return answer;
};
const rewritten = (question: string, prior?: string[]) => disambiguate(question, prior).question;

describe("assistant disambiguation", () => {
  it("asks which payment a bare question means, offering each meaning as the question asked again", () => {
    const answer = asked("Show me payments");
    expect(answer.message).toBe(
      'Which payments do you mean? In Nexora "payment" can be bank payments, supplier payments or multi-supplier payments.',
    );
    expect(answer.choices).toEqual([
      { label: "Bank payments", value: "Show me bank payments" },
      { label: "Supplier payments", value: "Show me supplier payments" },
      { label: "Multi-supplier payments", value: "Show me multi-supplier payments" },
    ]);
    expect(asked("show me the latest payment").choices?.[0]?.value).toBe("show me the latest bank payment");
  });

  it("asks about receipts, transfers, returns, projects and locations", () => {
    expect(asked("show me receipts").choices?.map((choice) => choice.label)).toEqual([
      "Bank receipts",
      "Customer receipts",
      "Goods receipts",
    ]);
    expect(asked("show transfers").choices).toHaveLength(4);
    expect(asked("list returns").choices?.map((choice) => choice.value)).toEqual([
      "list sales returns",
      "list purchase returns",
    ]);
    const projects = asked("create a project");
    expect(projects.message).toContain("reporting projects or HR projects");
    expect(projects.choices?.map((choice) => choice.value)).toEqual([
      "create a reporting project",
      "create an HR project",
    ]);
    // D13: HR's divisions are its Locations, a third meaning beside work locations.
    expect(asked("how many locations do we have").message).toContain(
      "reporting locations, HR work locations or HR locations",
    );
  });

  it("lets the words around the bare noun decide", () => {
    expect(rewritten("account-wise payments")).toBe("account-wise bank payments");
    expect(rewritten("payments to suppliers this month")).toBe("supplier payments to suppliers this month");
    expect(rewritten("receipts from purchase orders")).toBe("goods receipts from purchase orders");
    expect(rewritten("payments and receipts by account")).toBe("bank payments and bank receipts by account");
    expect(rewritten("Which projects do we report against?")).toBe("Which reporting projects do we report against?");
  });

  it("follows the meaning an earlier question named", () => {
    expect(rewritten("and payments this month?", ["bank payments last month"])).toBe("and bank payments this month?");
    expect(rewritten("and payments?", ["supplier payments", "bank receipts last month"])).toBe("and bank payments?");
    expect(rewritten("and receipts?", ["unpaid supplier bills"])).toBe("and goods receipts?");
    expect(asked("and payments this month?", ["how many customers do we have"]).choices).toHaveLength(3);
  });

  it("leaves qualified nouns, compounds, record codes and verbs alone", () => {
    for (const question of [
      "bank payments by account",
      "list multi-supplier payments",
      "sales returns this month",
      "what are the payment terms of supplier SUP-001",
      "Approve BP-2026-00000319",
      "Transfer 1,000 from one bank account to another",
      "Transfer Ali Raza to Lahore",
      "employees by location",
      "how much did we pay last month",
      "Add an expense",
    ])
      expect(rewritten(question)).toBe(question);
  });

  it("says plainly when the meaning can't be read or created from the chat (D5)", () => {
    // Phase S (S5): customer receipts are read and recorded from the chat now, so they are decided, not refused.
    expect(disambiguate("Show customer receipts")).toEqual({ question: "Show customer receipts" });
    expect(disambiguate("receipts by customer")).toEqual({ question: "customer receipts by customer" });
    expect(disambiguate("record a customer receipt")).toEqual({ question: "record a customer receipt" });
    // Phase P (P2): supplier payments are made from the chat from approved bills.
    expect(disambiguate("create a supplier payment")).toEqual({ question: "create a supplier payment" });
    expect(asked("create a purchase return").message).toMatch(/^I can't create purchase returns from the chat yet/);
    // Phase I (I3): stock transfers are read and made from the chat now.
    expect(disambiguate("stock transfers this month")).toEqual({ question: "stock transfers this month" });
    expect(asked("show employee transfers").message).toMatch(/^I can't read employee transfers/);
  });

  it("asks before the assistant reads anything, and answers the rewritten question", async () => {
    const assistantTotals = vi.fn();
    const setup = {
      payments: { assistantTotals },
      clock: { read: async () => ({ today: "2026-12-03", timeZone: "Asia/Karachi" }) },
    } as never;
    const actor = {
      tenantId: "tenant-a",
      actor: { tenantId: "tenant-a", userId: "user-a", permissions: ["banking.payment.read"] },
    } as unknown as BankingActorContext;
    await answerAssistantQuestion(setup, actor, {
      company_id: "company-a",
      question: "payments by account last month",
    });
    // "payments" became bank payments, grouped by bank account.
    expect(assistantTotals).toHaveBeenCalledOnce();
    expect(JSON.stringify(assistantTotals.mock.calls[0])).toContain('"bank_account"');
    const ask = await answerAssistantQuestion(setup, actor, { company_id: "company-a", question: "Show me payments" });
    expect(ask).toMatchObject({ status: "help", choices: expect.any(Array) });
    expect(assistantTotals).toHaveBeenCalledOnce();
  });
});
