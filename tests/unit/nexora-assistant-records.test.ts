import { describe, expect, it, vi } from "vitest";
import { answerAssistantQuestion, type AssistantSources } from "../../server/api/src/modules/assistant/service.js";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import { money } from "../../server/api/src/modules/assistant/records.js";

const company = "company-a";
const context = {
  tenantId: "tenant-a",
  actor: { userId: "user-a", permissions: [] },
} as unknown as BankingActorContext;
const ask = (sources: AssistantSources, question: string) =>
  answerAssistantQuestion(sources, context, { company_id: company, question });

const customer = {
  id: "customer-1",
  company_id: company,
  code: "CUS-001",
  name: "Summit Foods & Co",
  tax_id: "",
  status: "active",
  email: "accounts@summit.example",
  phone: "",
  default_currency: "PKR",
  version: 1,
};

function customers() {
  const customerMasters = vi.fn(async () => ({ items: [customer], total: 1, base_currency: "PKR", currencies: [] }));
  return { customerMasters } as unknown as NonNullable<AssistantSources["subledger"]>;
}

describe("Nexora assistant record lookups", () => {
  it("shows ledger amounts at cents without hiding non-zero precision", () => {
    expect(money("25387700.00000000", "PKR")).toBe("PKR 25387700.00");
    expect(money("-76926700.00000000", "PKR")).toBe("PKR -76926700.00");
    expect(money("1.23450000", "USD")).toBe("USD 1.23450000");
    expect(money("99.50", "PKR")).toBe("PKR 99.50");
  });

  it("answers a field asked by name alone for a record whose code is upper case", async () => {
    const answer = await ask({ subledger: customers(), purchases: undefined }, "Email of Summit Foods & Co");
    expect(answer).toMatchObject({
      status: "answered",
      evidence: [{ record_id: "customer-1", label: "CUS-001", detail: "Email: accounts@summit.example" }],
    });
  });

  it("counts with the repository count, past any page limit, and passes status filters to it", async () => {
    const product = {
      id: "p1",
      company_id: company,
      code: "PRD-001",
      name: "Panel",
      status: "active",
      track_inventory: false,
    };
    const list = vi.fn(async () => ({ items: [product], next_cursor: "more" }));
    const count = vi.fn(async () => 600);
    const inventory = { list, count } as unknown as NonNullable<AssistantSources["inventory"]>;
    expect(await ask({ inventory }, "How many products do we have?")).toMatchObject({
      status: "answered",
      summary: "600 products in this company.",
      has_more: true,
    });
    expect(await ask({ inventory }, "How many inactive products are there?")).toMatchObject({
      summary: "600 matching products in this company.",
    });
    expect(count).toHaveBeenLastCalledWith(context, expect.objectContaining({ status: "inactive" }));
    // Only the first page is read for evidence once the count is known.
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("reads a list that cannot count to the end instead of stopping at four pages", async () => {
    const pages = Array.from({ length: 6 }, (_, page) =>
      Array.from({ length: 100 }, (_, row) => ({
        ...customer,
        id: `c-${page}-${row}`,
        code: `CUS-${page}${row}`,
        status: row < 10 ? "inactive" : "active",
      })),
    );
    const customerMasters = vi.fn(async (_: unknown, query: { offset: number }) => ({
      items: pages[query.offset / 100] ?? [],
      // No total: the list cannot count, so the assistant has to read every page.
      base_currency: "PKR",
      currencies: [],
    }));
    const subledger = { customerMasters } as unknown as NonNullable<AssistantSources["subledger"]>;
    expect(await ask({ subledger }, "Count customers with currency PKR.")).toMatchObject({
      summary: "600 matching customers in this company.",
    });
    expect(customerMasters).toHaveBeenCalledTimes(7);
  });
});
