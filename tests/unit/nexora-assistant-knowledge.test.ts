import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import * as contracts from "@nexora/contracts";
import { assistantUnavailableMessage, type SalesDocument } from "@nexora/contracts";
import { prototypeModules } from "../../app/shell/config/prototype-data.js";
import {
  createOperations,
  knowledgeModules,
} from "../../server/api/src/modules/assistant/knowledge/catalogue.generated.js";
import { guides, verifiedPages } from "../../server/api/src/modules/assistant/knowledge/guides.js";
import {
  knowledgePassages,
  menuPath,
  pageLink,
  renderGuideText,
  searchKnowledge,
} from "../../server/api/src/modules/assistant/knowledge/index.js";
import { answerHelp, noGuidanceMessage } from "../../server/api/src/modules/assistant/gemini/help.js";
import { answerAdvice, inventedNumbers, numbersIn } from "../../server/api/src/modules/assistant/gemini/advice.js";
import {
  buildAdvicePack,
  previousMonths,
  type AdvicePack,
} from "../../server/api/src/modules/assistant/insights/packs.js";
import { answerAssistantQuestion, type AssistantSources } from "../../server/api/src/modules/assistant/service.js";
import { understandingSchema } from "../../server/api/src/modules/assistant/intents/catalogue.js";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";

describe("assistant knowledge base", () => {
  it("is generated from the current page catalogue and create schemas", () => {
    const pages = prototypeModules.flatMap((module) =>
      module.groups
        .filter((group) => !group.hiddenFromNavigation)
        .flatMap((group) =>
          group.pages.filter((page) => !page.hiddenFromNavigation).map((page) => `${module.id}/${page.id}`),
        ),
    );
    expect(knowledgeModules.flatMap((module) => module.pages.map((page) => `${module.id}/${page.id}`))).toEqual(pages);
    for (const operation of createOperations) {
      const schema = contracts[operation.schema as keyof typeof contracts] as unknown as z.ZodType;
      const json = JSON.stringify(z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }));
      for (const field of [...operation.required, ...operation.optional])
        expect(json, `${operation.schema}.${field}`).toContain(`"${field}"`);
    }
  });

  it("names and links only pages that exist, and links only working pages", () => {
    for (const page of verifiedPages)
      expect(menuPath(page.module_id, page.page_id), `${page.module_id}/${page.page_id}`).toBeDefined();
    const verified = new Set(verifiedPages.map((page) => `${page.module_id}/${page.page_id}`));
    for (const guide of guides) {
      expect(() => renderGuideText(guide.text), guide.id).not.toThrow();
      expect(renderGuideText(guide.text)).not.toMatch(/\{\{|\}\}/);
      for (const [moduleId, pageId] of guide.pages) {
        expect(verified.has(`${moduleId}/${pageId}`), `${guide.id} links ${moduleId}/${pageId}`).toBe(true);
        expect(pageLink(moduleId, pageId)).toBeDefined();
      }
      for (const schema of guide.fields ?? [])
        expect(
          createOperations.some((operation) => operation.schema === schema),
          `${guide.id} ${schema}`,
        ).toBe(true);
    }
    for (const passage of knowledgePassages)
      for (const link of passage.links)
        expect(verified.has(`${link.module_id}/${link.page_id}`), passage.id).toBe(true);
    // Every create operation's field list belongs to a guide, so it links to its page.
    for (const operation of createOperations)
      expect(
        guides.some((guide) => guide.fields?.includes(operation.schema)),
        operation.schema,
      ).toBe(true);
    // Prototype screens are described but never linked.
    expect(pageLink("banking", "cheques")).toBeUndefined();
    expect(renderGuideText("{{sales/invoices}}")).toBe("Sales & Billing > Invoices");
    expect(() => renderGuideText("{{sales/no-such-page}}")).toThrow(/Unknown page/);
  });

  it("finds the guidance for common questions and nothing for unrelated ones", () => {
    const top = (question: string) => searchKnowledge(question).map((passage) => passage.id);
    expect(top("How do I record a bank payment?")[0]).toBe("guide:bank-payments-receipts");
    expect(top("why can't I approve my own payment")[0]).toBe("guide:approvals");
    expect(top("how to add a new supplier")).toContain("guide:suppliers");
    expect(top("what fields do I need for a new product")).toContain("fields:productInputSchema");
    expect(top("What is the capital of France?")).toEqual([]);
  });
});

describe("help answers", () => {
  const reply = (value: object) => ({
    generateJson: vi.fn(async (request: { parse: (value: unknown) => unknown }) => request.parse(value)),
  });

  it("links only the verified pages of the passages the answer relied on", async () => {
    const client = reply({
      answer: "Record it in Banking & Treasury > Bank > Bank Payments.",
      answered: true,
      used: ["guide:bank-payments-receipts"],
    });
    const answer = await answerHelp(client as never, { question: "How do I record a bank payment?" });
    expect(answer).toMatchObject({
      status: "help",
      message: "Record it in Banking & Treasury > Bank > Bank Payments.",
    });
    expect(answer?.status === "help" && answer.links.map((link) => `${link.module_id}/${link.page_id}`)).toEqual([
      "banking/bank-payments",
      "banking/bank-receipts",
      "sales/receipts",
      "purchases/payments",
    ]);
    const [request] = client.generateJson.mock.calls[0] as unknown as [{ user: string }];
    expect(request.user).toContain("[guide:bank-payments-receipts]");
  });

  it("drops links when nothing was answered, refuses invented routes, and skips the model when nothing is found", async () => {
    const none = await answerHelp(
      reply({ answer: "I don't have guidance on that.", answered: false, used: ["guide:approvals"] }) as never,
      {
        question: "Why can't I approve my own payment?",
      },
    );
    expect(none).toMatchObject({ links: [] });
    expect(
      await answerHelp(reply({ answer: "Open https://evil.example now", answered: true, used: [] }) as never, {
        question: "How do I record a bank payment?",
      }),
    ).toBeUndefined();
    expect(
      await answerHelp(reply({ answer: "Use the bank_payment_form page", answered: true, used: [] }) as never, {
        question: "How do I record a bank payment?",
      }),
    ).toBeUndefined();
    const unused = reply({ answer: "x", answered: true, used: [] });
    expect(await answerHelp(unused as never, { question: "What is the capital of France?" })).toEqual({
      status: "help",
      message: noGuidanceMessage,
      links: [],
    });
    expect(unused.generateJson).not.toHaveBeenCalled();
  });
});

const pack: AdvicePack = {
  topic: "receivables",
  asOf: "2026-12-02",
  facts: [
    { label: "Receivables outstanding (PKR, 373 open items)", value: "PKR 298151632.00" },
    { label: "Receivables over 90 days overdue (PKR)", value: "PKR 209519278.00" },
    { label: "Share of receivables over 90 days overdue (PKR)", value: "70.3%" },
  ],
  basedOn: [{ source: "sales-invoice", record_id: "inv-1", label: "INV-001", detail: "Overdue: PKR 50000.00" }],
};

describe("advice answers", () => {
  it("finds every number a reply invents", () => {
    expect(numbersIn("PKR 1,250.50 is 12.5% of 10")).toEqual(["1250.50", "12.5", "10"]);
    expect(inventedNumbers("1. Chase the PKR 209519278.00 over 90 days (70.3%).", pack.facts)).toEqual([]);
    expect(inventedNumbers("Collect about PKR 200 million (70%) by 2027.", pack.facts)).toEqual(["200", "70", "2027"]);
  });

  it("keeps a reply whose figures all come from the pack and replaces one that invents any", async () => {
    const client = (advice: string) => ({
      generateJson: vi.fn(async (request: { parse: (value: unknown) => unknown }) => request.parse({ advice })),
    });
    const good = await answerAdvice(
      client("1. Follow up the PKR 209519278.00 over 90 days overdue (70.3%).") as never,
      { question: "Who should we chase?", pack },
    );
    expect(good).toMatchObject({
      status: "advice",
      message: "1. Follow up the PKR 209519278.00 over 90 days overdue (70.3%).",
      based_on: pack.basedOn,
    });
    expect(good.status === "advice" && good.figures).toEqual(pack.facts);
    const bad = await answerAdvice(client("Collect PKR 150000000.00 this month.") as never, {
      question: "Who should we chase?",
      pack,
    });
    expect(bad).toMatchObject({ status: "advice", figures: pack.facts });
    expect(bad.status === "advice" && bad.message).toMatch(/here are the figures/);
    const down = await answerAdvice({ generateJson: vi.fn(async () => Promise.reject(new Error("down"))) } as never, {
      question: "q",
      pack,
    });
    expect(down.status === "advice" && down.message).toMatch(/here are the figures/);
  });

  it("builds packs from existing readers without personal data, and none without data", async () => {
    expect(previousMonths("2026-01-15", 3).map((month) => month.label)).toEqual(["2025-10", "2025-11", "2025-12"]);
    const context = { tenantId: "tenant-a", actor: { userId: "user-a" } } as unknown as BankingActorContext;
    const sources = {
      banking: {
        listAccounts: async () => ({
          items: [
            {
              id: "bank-1",
              account_name: "Operating Bank",
              ledger_balance: "1500.00000000",
              currency: "PKR",
              account_number_masked: "****4321",
              iban: "PK36SCBL0000001123456702",
            },
          ],
        }),
      },
      subledger: {
        customerMasters: async () => ({ items: [], total: 0 }),
        ageingTotals: async (_c: unknown, _co: string, side: string) => ({
          asOf: "2026-12-02",
          baseCurrency: "PKR",
          currencies:
            side === "receivable"
              ? [
                  {
                    currency: "PKR",
                    items: 3,
                    outstanding: "300.00",
                    carrying: "300.00",
                    current: "100.00",
                    days_1_30: "50.00",
                    days_31_60: "25.00",
                    days_61_90: "25.00",
                    days_over_90: "100.00",
                  },
                ]
              : [],
        }),
      },
    } as unknown as AssistantSources;
    const built = await buildAdvicePack(sources, context, "company-a", "cash-flow");
    expect(built?.facts).toEqual(
      expect.arrayContaining([
        { label: "Bank balance: Operating Bank", value: "PKR 1,500.00" },
        { label: "Receivables over 90 days overdue (PKR)", value: "PKR 100.00" },
        { label: "Share of receivables over 90 days overdue (PKR)", value: "33.3%" },
        { label: "Receivables 31–90 days overdue (PKR)", value: "PKR 50.00" },
      ]),
    );
    expect(JSON.stringify(built)).not.toMatch(/4321|PK36|@|\+92/);
    expect(await buildAdvicePack({} as AssistantSources, context, "company-a", "payables")).toBeUndefined();
  });
});

describe("assistant help, advice and action routing", () => {
  const context = {
    tenantId: "tenant-a",
    actor: { userId: "user-a", permissions: [] },
  } as unknown as BankingActorContext;
  const read = (value: object) =>
    understandingSchema.parse({ language: "en", scope: "data", intent: "unclear", ...value });

  it("answers help and action requests with guidance, advice from a pack, and missing data as not found", async () => {
    const help = vi.fn(async () => ({
      status: "help" as const,
      message: "Go to Sales & Billing > Customers.",
      links: [],
    }));
    const advise = vi.fn();
    const ask = async (reading: object, question: string, extra: Partial<AssistantSources> = {}) =>
      answerAssistantQuestion(
        { ai: { understand: async () => read(reading), help, advise }, ...extra } as AssistantSources,
        context,
        { company_id: "company-a", question },
      );
    expect(
      await ask({ scope: "help", intent: "help", help_query: "add customer" }, "How do I add a customer?"),
    ).toMatchObject({ status: "help" });
    expect(help).toHaveBeenLastCalledWith({ question: "How do I add a customer?", query: "add customer" });
    await ask(
      { scope: "action", intent: "action", action_type: "create customer" },
      "Create a customer called Lahore Traders",
    );
    expect(help).toHaveBeenLastCalledWith({
      question: "Create a customer called Lahore Traders",
      query: "create customer",
    });
    // No data for the topic: the not-found message, and no model call.
    expect(
      await ask({ scope: "advice", intent: "advice", advice_topic: "payables" }, "How should we pay suppliers?"),
    ).toEqual({
      status: "unavailable",
      message: assistantUnavailableMessage,
    });
    expect(advise).not.toHaveBeenCalled();
    expect(await ask({ scope: "advice", intent: "advice" }, "Any tips?")).toMatchObject({ status: "not_understood" });
  });

  it("never sends personal data from records to the model", async () => {
    const payloads: string[] = [];
    const generateJson = vi.fn(
      async (request: { system: string; user: string; parse: (value: unknown) => unknown }) => {
        payloads.push(request.system + request.user);
        return request.parse({ advice: "1. Review the figures." });
      },
    );
    const order = {
      id: "o",
      code: "SO-1",
      state: "approved",
      kind: "order",
      currency: "PKR",
      total_amount: "1.00",
    } as SalesDocument;
    const sources = {
      ai: {
        understand: async () => read({ scope: "advice", intent: "advice", advice_topic: "receivables" }),
        help: vi.fn(),
        advise: (input: { question: string; pack: AdvicePack }) => answerAdvice({ generateJson } as never, input),
      },
      sales: {
        list: async () => ({ items: [order], total: 1 }),
        overdueInvoices: async () => [
          {
            id: "inv-1",
            code: "INV-001",
            currency: "PKR",
            overdue: "500.00",
            as_of: "2026-12-02",
            customer_email: "ayesha@example.com",
            phone: "+92 300 1234567",
          },
        ],
      },
    } as unknown as AssistantSources;
    const answer = await answerAssistantQuestion(sources, context, {
      company_id: "company-a",
      question: "Which customers should we chase?",
    });
    expect(answer.status).toBe("advice");
    expect(payloads.join("\n")).toContain("INV-001");
    expect(payloads.join("\n")).not.toMatch(/ayesha@example\.com|\+92 300/);
  });
});
