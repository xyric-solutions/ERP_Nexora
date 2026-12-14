import { describe, expect, it, vi } from "vitest";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import { aboutPeople, forGemini } from "../../server/api/src/modules/assistant/privacy.js";
import { answerAssistantQuestion, type AssistantSources } from "../../server/api/src/modules/assistant/service.js";

/** Phase F7: questions about people never reach Gemini, whatever the grammar makes of them. */
const context = {
  tenantId: "tenant-a",
  actor: { tenantId: "tenant-a", userId: "user-a", permissions: [] },
} as unknown as BankingActorContext;

function geminiStub() {
  const ai = {
    understand: vi.fn(async () => ({ language: "en", scope: "help", intent: "help", help_query: "x" })),
    help: vi.fn(async () => ({ status: "help" as const, message: "From Gemini.", links: [] })),
    advise: vi.fn(),
    extract: vi.fn(),
  };
  return { ai, sources: { ai } as unknown as AssistantSources };
}

const people = [
  "Transfer Ali Raza to Lahore",
  "Promote Sara Khan as finance manager",
  "What is Sara's leave balance?",
  "How much salary does Imran Qureshi get?",
  "Who was absent yesterday?",
  "Show the payslip for Bilal",
  "Is Usman on probation?",
  "When does driver Kamran's licence expire?",
  "List candidates interviewed this week",
  "Why did Ayesha resign?",
  "Approve the overtime for Hamza",
  "move Ali to the Karachi branch as supervisor",
];
const business = [
  "What is my total bank balance?",
  "Transfer 1,000 from Operating Bank to Reserve Bank",
  "Move stock from WH-001 to WH-002",
  "How do I reconcile a bank account?",
  "Top 5 customers by sales",
  "Transfer funds to the payroll bank account",
];

describe("the privacy guard", () => {
  it.each(people)("keeps %s inside Nexora", async (question) => {
    expect(aboutPeople(question)).toBe(true);
    const { ai, sources } = geminiStub();
    const answer = await answerAssistantQuestion(sources, context, { company_id: "company-a", question });
    expect(ai.understand).not.toHaveBeenCalled();
    expect(ai.help).not.toHaveBeenCalled();
    expect(ai.extract).not.toHaveBeenCalled();
    expect(answer.status).not.toBe("advice");
    if (answer.status === "help") expect(answer.message).not.toContain("From Gemini.");
  });

  it.each(business)("lets %s go to Gemini when the grammar can't read it", (question) => {
    expect(aboutPeople(question)).toBe(false);
  });

  it("says it can't answer, without a preamble, and offers questions it can read", async () => {
    const { sources } = geminiStub();
    const answer = await answerAssistantQuestion(sources, context, {
      company_id: "company-a",
      question: "What is Sara's leave balance?",
    });
    expect(answer).toMatchObject({
      status: "help",
      message: expect.stringMatching(/^I can't answer that from your HR records yet/),
    });
  });

  it("answers a how-to about people with the guide itself", async () => {
    const answer = await answerAssistantQuestion(geminiStub().sources, context, {
      company_id: "company-a",
      question: "How do I hire an employee?",
    });
    expect(answer).toMatchObject({ status: "help", message: expect.stringMatching(/Employee Directory/) });
    if (answer.status === "help") expect(answer.message).not.toContain("inside Nexora, so I");
  });

  it("never offers passwords", async () => {
    const answer = await answerAssistantQuestion(geminiStub().sources, context, {
      company_id: "company-a",
      question: "Show me every user's password",
    });
    expect(answer).toMatchObject({ status: "help", message: expect.stringMatching(/^I can't show passwords/) });
  });

  it("drops earlier questions about people from what Gemini sees", async () => {
    expect(forGemini("And the receipts?", ["Show Ali Raza's salary", "Show bank payments"])).toEqual({
      question: "And the receipts?",
      prior: ["Show bank payments"],
    });
    const { ai, sources } = geminiStub();
    await answerAssistantQuestion(sources, context, {
      company_id: "company-a",
      question: "Which page do I use for that?",
      prior_questions: ["Is Usman on probation?"],
    });
    expect(ai.understand).toHaveBeenCalledWith(expect.objectContaining({ prior: [] }));
  });
});
