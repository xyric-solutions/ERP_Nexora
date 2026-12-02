// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  assistantLanguageUnsupportedMessage,
  assistantNotUnderstoodMessage,
  assistantSourceSchema,
  assistantUnavailableMessage,
} from "@nexora/contracts";
import { NexoraAiChat } from "../../app/features/ai/views/nexora-ai-chat";
import { ApiError } from "../../app/lib/api/generated";
import { evidenceHref } from "../../app/features/ai/model/nexora-ai-chat";
import { findPrototypePage } from "../../app/shell/config/prototype-data";

const { askAssistant, sessionScope } = vi.hoisted(() => {
  const askAssistant = vi.fn();
  return {
    askAssistant,
    sessionScope: {
      api: { askAssistant },
      activeCompany: { id: "company-a" },
      session: {
        tenant_id: "tenant-a",
        user: { id: "user-a" },
        impersonation: undefined as { request_id: string } | undefined,
      },
    },
  };
});
vi.mock("../../app/lib/session/session-provider", () => ({ useSession: () => sessionScope }));

let host: HTMLDivElement;
let root: Root;
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function render() {
  act(() => root.render(<NexoraAiChat />));
}

function button(label: string) {
  const match = [...host.querySelectorAll("button")].find((item) => item.textContent?.trim() === label);
  if (!match) throw new Error(`No button named ${label}`);
  return match;
}

function click(label: string) {
  act(() => button(label).click());
}

function typeQuestion(value: string) {
  const input = host.querySelector("textarea")!;
  const valueSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!;
  act(() => {
    valueSetter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return input;
}

function messages() {
  return host.querySelector('[role="log"]')?.textContent;
}

beforeEach(() => {
  askAssistant.mockReset().mockResolvedValue({ status: "unavailable", message: assistantUnavailableMessage });
  sessionStorage.clear();
  sessionScope.activeCompany.id = "company-a";
  sessionScope.session.user.id = "user-a";
  sessionScope.session.impersonation = undefined;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  render();
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

describe("Nexora AI Assistant chat", () => {
  it("offers suggested questions when a request is not understood and asks the one chosen", async () => {
    askAssistant
      .mockResolvedValueOnce({
        status: "not_understood",
        message: assistantNotUnderstoodMessage,
        suggestions: ["Which customer invoices are overdue?", "Show me all unpaid invoices."],
      })
      .mockResolvedValueOnce({ status: "language_unsupported", message: assistantLanguageUnsupportedMessage });
    click("New chat");
    typeQuestion("Where do things stand?");
    await act(async () => button("Send").click());
    expect(messages()).toContain(assistantNotUnderstoodMessage);
    expect(messages()).not.toContain(assistantUnavailableMessage);
    await act(async () => button("Show me all unpaid invoices.").click());
    expect(askAssistant).toHaveBeenLastCalledWith(
      expect.objectContaining({ company_id: "company-a", question: "Show me all unpaid invoices." }),
    );
    expect(messages()).toContain(assistantLanguageUnsupportedMessage);
  });

  it("builds record-specific links for all connected sources", () => {
    const record = { record_id: "record/id", label: "Record", detail: "Source fact" };
    for (const source of assistantSourceSchema.options) {
      const [moduleId, pageId, path] = evidenceHref({ ...record, source })
        .slice(2)
        .split("/");
      const route = findPrototypePage(moduleId, pageId);
      expect(route.module.id, source).toBe(moduleId);
      expect(route.page.id, source).toBe(pageId);
      expect(decodeURIComponent(path), source).toMatch(/record\/id$/);
    }
    expect(evidenceHref({ ...record, source: "sales-invoice" })).toBe("#/sales/invoices/record%2Fid");
    expect(evidenceHref({ ...record, source: "purchase-order" })).toBe("#/purchases/purchase-orders/record%2Fid");
    expect(evidenceHref({ ...record, source: "product" })).toBe("#/inventory/product-detail/record%2Fid");
    expect(evidenceHref({ ...record, source: "bank-account" })).toBe(
      "#/banking/bank-account-detail/ledger%3Arecord%2Fid",
    );
  });

  it("only requests evidence after a user asks and sends follow-up context within the same thread", async () => {
    askAssistant.mockResolvedValueOnce({
      status: "answered",
      evidence: [{ source: "sales-order", record_id: "sales-id/001", label: "SO-001", detail: "Status: Approved" }],
      has_more: false,
    });
    expect(askAssistant).not.toHaveBeenCalled();
    expect(button("Send").disabled).toBe(true);
    expect(host.querySelector('[aria-label="AI operating mode"]')).toBeNull();

    click("New chat");
    expect(messages()).toContain("What can I help you with?");
    const input = typeQuestion("   ");
    expect(document.activeElement).toBe(input);
    expect(button("Send").disabled).toBe(true);
    typeQuestion("What is the status of sales order SO-001?");

    act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true }));
    });
    expect(messages()).toContain("What can I help you with?");
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    const source = host.querySelector("a")!;
    expect(source.textContent).toContain("Status: Approved");
    expect(source.getAttribute("href")).toBe("#/sales/sales-orders/sales-id%2F001");

    typeQuestion("What is its total?");
    await act(async () => button("Send").click());
    expect(askAssistant).toHaveBeenLastCalledWith({
      company_id: "company-a",
      question: "What is its total?",
      prior_questions: ["What is the status of sales order SO-001?"],
      prior_record: { source: "sales-order", record_id: "sales-id/001" },
    });
    expect(messages()).toContain(assistantUnavailableMessage);
    click("New chat");
    await act(async () => button("Overdue customer invoices").click());
    expect(askAssistant).toHaveBeenLastCalledWith({
      company_id: "company-a",
      question: "Which customer invoices are overdue?",
    });
    expect(messages()).not.toContain("What is its total?");
  });

  it("rechecks restored history and isolates accounts, companies, and impersonation", async () => {
    click("New chat");
    typeQuestion("Analyse payroll");
    await act(async () => button("Send").click());
    expect(sessionStorage.getItem(sessionStorage.key(0)!)).not.toContain(assistantUnavailableMessage);
    act(() => root.unmount());
    root = createRoot(host);
    render();
    await act(async () => {});
    expect(button("Analyse payroll").getAttribute("aria-current")).toBe("true");

    sessionScope.activeCompany.id = "company-b";
    render();
    expect(messages()).not.toContain("Analyse payroll");
    sessionScope.activeCompany.id = "company-a";
    sessionScope.session.user.id = "user-b";
    render();
    expect(messages()).not.toContain("Analyse payroll");
    sessionScope.session.user.id = "user-a";
    sessionScope.session.impersonation = { request_id: "temporary-access" };
    render();
    expect(messages()).not.toContain("Analyse payroll");
    sessionScope.session.impersonation = undefined;
    render();
    await act(async () => {});
    expect(messages()).toContain("Analyse payroll");
  });

  it("opens and closes mobile history and retries a failed lookup while storage is unavailable", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("Storage unavailable");
    });
    click("History");
    expect(button("History").getAttribute("aria-expanded")).toBe("true");
    vi.spyOn(button("History"), "getClientRects").mockReturnValue([new DOMRect()] as unknown as DOMRectList);
    act(() => {
      button("New chat").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(button("History").getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(button("History"));
    click("History");
    click("New chat");
    expect(button("History").getAttribute("aria-expanded")).toBe("false");
    typeQuestion("Show cash position");
    askAssistant.mockRejectedValueOnce(new Error("Connection lost"));
    await act(async () => button("Send").click());
    expect(messages()).toContain("Please retry");
    expect(host.querySelector("a")).toBeNull();
    await act(async () => button("Retry").click());
    expect(messages()).toContain(assistantUnavailableMessage);
    expect(host.querySelector('[role="status"]')?.textContent).toContain("couldn’t be saved");
    // Over the per-user question limit (HTTP 429) the reply says to wait, not that Nexora failed.
    typeQuestion("Show cash position again");
    askAssistant.mockRejectedValueOnce(new ApiError(429, "Too many questions. Try again shortly.", "ASSISTANT_RATE_LIMITED"));
    await act(async () => button("Send").click());
    expect(messages()).toContain("Please wait a moment, then retry.");
    expect(messages()).not.toContain("couldn’t check Nexora records. Please retry.\nShow cash position again");
  });
});
