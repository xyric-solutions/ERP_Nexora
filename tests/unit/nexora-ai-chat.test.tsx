// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  assistantLanguageUnsupportedMessage,
  assistantNotUnderstoodMessage,
  assistantSourceSchema,
  assistantUnavailableMessage,
  type AssistantAnswer,
  type AssistantConversation,
  type AssistantMessage,
} from "@nexora/contracts";
import { NexoraAiChat } from "../../app/features/ai/views/nexora-ai-chat";
import { ApiError } from "../../app/lib/api/generated";
import { evidenceHref, legacyHistoryKey } from "../../app/features/ai/model/nexora-ai-chat";
import { findPrototypePage } from "../../app/shell/config/prototype-data";

const { api, sessionScope } = vi.hoisted(() => {
  const api = {
    askAssistant: vi.fn(),
    listAssistantConversations: vi.fn(),
    createAssistantConversation: vi.fn(),
    getAssistantConversation: vi.fn(),
    updateAssistantConversation: vi.fn(),
    deleteAssistantConversation: vi.fn(),
    postAssistantMessage: vi.fn(),
    confirmAssistantAction: vi.fn(),
    cancelAssistantAction: vi.fn(),
    getAssistantActionForm: vi.fn(),
    editAssistantAction: vi.fn(),
  };
  return {
    api,
    sessionScope: {
      api,
      csrfToken: () => "csrf-token",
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

const at = "2026-12-02T10:00:00.000Z";
const unavailable: AssistantAnswer = { status: "unavailable", message: assistantUnavailableMessage };
const record: AssistantAnswer = {
  status: "answered",
  evidence: [{ source: "sales-order", record_id: "sales-id/001", label: "SO-001", detail: "Status: Approved" }],
  has_more: false,
};
const conversation = (id: string, title: string | null = null): AssistantConversation => ({
  id,
  company_id: "company-a",
  title,
  archived: false,
  created_at: at,
  updated_at: at,
});
let created = 0;

async function render() {
  await act(async () => root.render(<NexoraAiChat />));
}

function button(label: string) {
  const match = [...host.querySelectorAll("button")].find((item) => item.textContent?.trim() === label);
  if (!match) throw new Error(`No button named ${label}`);
  return match;
}
const hasButton = (label: string) =>
  [...host.querySelectorAll("button")].some((item) => item.textContent?.trim() === label);

async function click(label: string) {
  await act(async () => button(label).click());
}

function typeInto(element: HTMLTextAreaElement | HTMLInputElement, value: string) {
  const prototype = element instanceof HTMLTextAreaElement ? window.HTMLTextAreaElement : window.HTMLInputElement;
  act(() => {
    Object.getOwnPropertyDescriptor(prototype.prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return element;
}
const typeQuestion = (value: string) => typeInto(host.querySelector("textarea")!, value);
const messages = () => host.querySelector('[role="log"]')?.textContent;

/** The server answers each posted question with the next queued answer (unavailable by default). */
const answers: AssistantAnswer[] = [];
Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });
beforeEach(async () => {
  created = 0;
  answers.length = 0;
  for (const mock of Object.values(api)) mock.mockReset();
  api.listAssistantConversations.mockResolvedValue({ items: [] });
  api.createAssistantConversation.mockImplementation(async (_company: string, _csrf: string, title?: string) =>
    conversation(`00000000-0000-4000-8000-00000000000${++created}`, title ?? null),
  );
  api.postAssistantMessage.mockImplementation(async (_company: string, id: string, question: string) => ({
    conversation: conversation(id, question),
    messages: [
      { role: "user", sequence: 1, question, created_at: at },
      { role: "assistant", sequence: 2, answer: answers.shift() ?? unavailable, created_at: at },
    ],
  }));
  api.askAssistant.mockResolvedValue(unavailable);
  sessionStorage.clear();
  sessionScope.activeCompany.id = "company-a";
  sessionScope.session.user.id = "user-a";
  sessionScope.session.impersonation = undefined;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await render();
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

describe("Nexora AI Assistant chat", () => {
  it("builds record-specific links for all connected sources", () => {
    const evidence = { record_id: "record/id", label: "Record", detail: "Source fact" };
    for (const source of assistantSourceSchema.options) {
      const [moduleId, pageId, path] = evidenceHref({ ...evidence, source })
        .slice(2)
        .split("/");
      const route = findPrototypePage(moduleId, pageId);
      expect(route.module.id, source).toBe(moduleId);
      expect(route.page.id, source).toBe(pageId);
      expect(decodeURIComponent(path), source).toMatch(/record\/id$/);
    }
    expect(evidenceHref({ ...evidence, source: "sales-invoice" })).toBe("#/sales/invoices/record%2Fid");
    expect(evidenceHref({ ...evidence, source: "bank-account" })).toBe(
      "#/banking/bank-account-detail/ledger%3Arecord%2Fid",
    );
  });

  it("stores a new chat on the server and sends only the question; follow-up context stays on the server", async () => {
    answers.push(record);
    expect(api.listAssistantConversations).toHaveBeenCalledWith("company-a");
    expect(api.postAssistantMessage).not.toHaveBeenCalled();
    expect(button("Send").disabled).toBe(true);
    const input = typeQuestion("What is the status of sales order SO-001?");
    act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true }));
    });
    expect(messages()).toContain("What can I help you with?");
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    const id = "00000000-0000-4000-8000-000000000001";
    expect(api.createAssistantConversation).toHaveBeenCalledWith("company-a", "csrf-token", undefined);
    expect(api.postAssistantMessage).toHaveBeenLastCalledWith(
      "company-a",
      id,
      "What is the status of sales order SO-001?",
      "csrf-token",
    );
    const source = host.querySelector("a")!;
    expect(source.textContent).toContain("Status: Approved");
    expect(source.getAttribute("href")).toBe("#/sales/sales-orders/sales-id%2F001");
    expect(button("What is the status of sales order SO-001?").getAttribute("aria-current")).toBe("true");

    typeQuestion("What is its total?");
    await click("Send");
    expect(api.createAssistantConversation).toHaveBeenCalledTimes(1);
    expect(api.postAssistantMessage).toHaveBeenLastCalledWith("company-a", id, "What is its total?", "csrf-token");
    expect(api.askAssistant).not.toHaveBeenCalled();
    expect(messages()).toContain(assistantUnavailableMessage);

    await click("New chat");
    await click("Overdue customer invoices");
    expect(api.createAssistantConversation).toHaveBeenLastCalledWith(
      "company-a",
      "csrf-token",
      "Overdue customer invoices",
    );
    expect(messages()).not.toContain("What is its total?");
  });

  it("reopens a 20-message conversation with one request and asks nothing again", async () => {
    const stored: AssistantMessage[] = Array.from({ length: 20 }, (_, index) =>
      index % 2 === 0
        ? { role: "user", sequence: index + 1, question: `Question ${index / 2 + 1}`, created_at: at }
        : { role: "assistant", sequence: index + 1, answer: index === 19 ? record : unavailable, created_at: at },
    );
    api.listAssistantConversations.mockResolvedValue({ items: [conversation("c-1", "Earlier questions")] });
    api.getAssistantConversation.mockResolvedValue({
      conversation: conversation("c-1", "Earlier questions"),
      messages: stored,
    });
    // A reload (or another device) starts from the stored history.
    act(() => root.unmount());
    root = createRoot(host);
    await render();
    await click("Earlier questions");
    expect(api.getAssistantConversation).toHaveBeenCalledTimes(1);
    expect(api.getAssistantConversation).toHaveBeenCalledWith("company-a", "c-1");
    expect(api.postAssistantMessage).not.toHaveBeenCalled();
    expect(api.askAssistant).not.toHaveBeenCalled();
    expect(messages()).toContain("Question 1");
    expect(messages()).toContain("Question 10");
    expect(host.querySelectorAll('[role="log"] article')).toHaveLength(10);
    expect(host.querySelector("a")?.textContent).toContain("SO-001");
    // Switching away and back uses what was already loaded.
    await click("New chat");
    await click("Earlier questions");
    expect(api.getAssistantConversation).toHaveBeenCalledTimes(1);
    expect(api.postAssistantMessage).not.toHaveBeenCalled();
  });

  it("offers suggested questions when a request is not understood and asks the one chosen", async () => {
    answers.push(
      {
        status: "not_understood",
        message: assistantNotUnderstoodMessage,
        suggestions: ["Show me all unpaid invoices."],
      },
      { status: "language_unsupported", message: assistantLanguageUnsupportedMessage },
    );
    typeQuestion("Where do things stand?");
    await click("Send");
    expect(messages()).toContain(assistantNotUnderstoodMessage);
    await click("Show me all unpaid invoices.");
    expect(api.postAssistantMessage).toHaveBeenLastCalledWith(
      "company-a",
      expect.any(String),
      "Show me all unpaid invoices.",
      "csrf-token",
    );
    expect(messages()).toContain(assistantLanguageUnsupportedMessage);
  });

  it("renames and deletes a conversation", async () => {
    api.listAssistantConversations.mockResolvedValue({ items: [conversation("c-1", "Cash")] });
    api.getAssistantConversation.mockResolvedValue({ conversation: conversation("c-1", "Cash"), messages: [] });
    api.updateAssistantConversation.mockResolvedValue(conversation("c-1", "Cash review"));
    act(() => root.unmount());
    root = createRoot(host);
    await render();
    await click("Cash");
    await click("Rename");
    typeInto(host.querySelector<HTMLInputElement>("header input")!, "Cash review");
    await click("Save");
    expect(api.updateAssistantConversation).toHaveBeenCalledWith(
      "company-a",
      "c-1",
      { title: "Cash review" },
      "csrf-token",
    );
    expect(hasButton("Cash review")).toBe(true);
    await click("Delete");
    await act(async () =>
      [...host.querySelectorAll('[aria-label="Delete conversation"] button')][0]!.dispatchEvent(
        new MouseEvent("click", { bubbles: true }),
      ),
    );
    expect(api.deleteAssistantConversation).toHaveBeenCalledWith("company-a", "c-1", "csrf-token");
    expect(hasButton("Cash review")).toBe(false);
    expect(messages()).toContain("What can I help you with?");
  });

  it("deletes a conversation from the history list after asking, keeping the open one", async () => {
    api.listAssistantConversations.mockResolvedValue({
      items: [conversation("c-1", "Cash"), conversation("c-2", "Bank"), conversation("c-3", "Stock")],
    });
    api.getAssistantConversation.mockResolvedValue({ conversation: conversation("c-3", "Stock"), messages: [] });
    api.deleteAssistantConversation.mockResolvedValue(undefined);
    act(() => root.unmount());
    root = createRoot(host);
    await render();
    await click("Stock");
    const trash = (name: string) =>
      host.querySelector<HTMLButtonElement>(`button[aria-label="Delete conversation: ${name}"]`)!;
    const confirmation = () => host.querySelector('[role="group"][aria-label="Delete conversation: Bank"]');
    expect(trash("Cash")).not.toBeNull();

    // Asked first; cancelling changes nothing and returns to the delete button.
    await act(async () => trash("Bank").click());
    expect(confirmation()?.textContent).toContain("Delete “Bank” and its answers?");
    expect(document.activeElement?.textContent).toBe("Cancel");
    expect(api.deleteAssistantConversation).not.toHaveBeenCalled();
    act(() => {
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(confirmation()).toBeNull();
    expect(document.activeElement).toBe(trash("Bank"));

    await act(async () => trash("Bank").click());
    await act(async () => confirmation()!.querySelector("button")!.click());
    expect(api.deleteAssistantConversation).toHaveBeenCalledWith("company-a", "c-2", "csrf-token");
    expect(hasButton("Bank")).toBe(false);
    // The keyboard moves to the conversation now in its place; the open one stays open.
    expect(document.activeElement?.textContent).toBe("Stock");
    expect(button("Stock").getAttribute("aria-current")).toBe("true");
    expect(host.querySelector("header")?.textContent).toContain("Stock");

    // Deleting the open one starts a new chat.
    await act(async () => trash("Stock").click());
    await act(async () =>
      host
        .querySelector('[role="group"][aria-label="Delete conversation: Stock"] button')!
        .dispatchEvent(new MouseEvent("click", { bubbles: true })),
    );
    expect(hasButton("Stock")).toBe(false);
    expect(document.activeElement?.textContent).toBe("Cash");
    expect(messages()).toContain("What can I help you with?");

    api.deleteAssistantConversation.mockRejectedValueOnce(new Error("offline"));
    await act(async () => trash("Cash").click());
    await act(async () =>
      host
        .querySelector('[role="group"][aria-label="Delete conversation: Cash"] button')!
        .dispatchEvent(new MouseEvent("click", { bubbles: true })),
    );
    // A failed delete keeps the conversation, still asking, so it can be tried again or kept.
    expect(host.textContent).toContain("The conversation couldn’t be deleted. Please try again.");
    expect(host.querySelector('[role="group"][aria-label="Delete conversation: Cash"]')).not.toBeNull();
    await click("Cancel");
    expect(hasButton("Cash")).toBe(true);
  });

  it("keeps history per user and company, and stores nothing while impersonating", async () => {
    expect(api.listAssistantConversations).toHaveBeenLastCalledWith("company-a");
    sessionScope.activeCompany.id = "company-b";
    await render();
    expect(api.listAssistantConversations).toHaveBeenLastCalledWith("company-b");
    sessionScope.activeCompany.id = "company-a";

    sessionScope.session.impersonation = { request_id: "temporary-access" };
    api.listAssistantConversations.mockResolvedValue({ items: [conversation("c-9", "Their question")] });
    api.askAssistant.mockResolvedValueOnce(record);
    await render();
    expect(hasButton("Their question")).toBe(true);
    expect(host.querySelector('button[aria-label^="Delete conversation"]')).toBeNull();
    typeQuestion("Show SO-001");
    await click("Send");
    typeQuestion("What is its total?");
    await click("Send");
    expect(api.createAssistantConversation).not.toHaveBeenCalled();
    expect(api.postAssistantMessage).not.toHaveBeenCalled();
    // The unsaved conversation still carries follow-up context.
    expect(api.askAssistant).toHaveBeenLastCalledWith({
      company_id: "company-a",
      question: "What is its total?",
      prior_questions: ["Show SO-001"],
      prior_record: { source: "sales-order", record_id: "sales-id/001" },
    });
    expect(host.textContent).toContain("Answers aren’t saved while impersonating.");
    expect(hasButton("Rename")).toBe(false);
  });

  it("shows help with links to Nexora pages and advice with the figures it is based on", async () => {
    answers.push(
      {
        status: "help",
        message: "1. Go to Banking & Treasury > Bank > Bank Payments.\n2. Add the lines.",
        links: [{ label: "Banking & Treasury › Bank Payments", module_id: "banking", page_id: "bank-payments" }],
      },
      {
        status: "advice",
        message: "1. Chase the PKR 100.00 over 90 days overdue.",
        figures: [{ label: "Receivables over 90 days overdue (PKR)", value: "PKR 100.00" }],
        based_on: [{ source: "sales-invoice", record_id: "inv-1", label: "INV-001", detail: "Overdue: PKR 100.00" }],
      },
    );
    typeQuestion("How do I record a bank payment?");
    await click("Send");
    const link = host.querySelector<HTMLAnchorElement>('[aria-label="Open in Nexora"] a')!;
    expect(link.textContent).toContain("Bank Payments");
    expect(link.getAttribute("href")).toBe("#/banking/bank-payments");
    typeQuestion("Who should we chase?");
    await click("Send");
    expect(messages()).toContain("Chase the PKR 100.00");
    expect(host.querySelector("details summary")?.textContent).toBe("Based on");
    expect(host.querySelector("details dd")?.textContent).toBe("PKR 100.00");
    expect(
      host.querySelector<HTMLAnchorElement>('[aria-label="Records behind these figures"] a')?.getAttribute("href"),
    ).toBe("#/sales/invoices/inv-1");
  });

  it("retries a failed question and explains the question limit", async () => {
    api.postAssistantMessage.mockRejectedValueOnce(new Error("Connection lost"));
    typeQuestion("Show cash position");
    await click("Send");
    expect(messages()).toContain("Please retry");
    await click("Retry");
    expect(api.postAssistantMessage).toHaveBeenCalledTimes(2);
    expect(messages()).toContain(assistantUnavailableMessage);
    api.postAssistantMessage.mockRejectedValueOnce(new ApiError(429, "Too many questions.", "ASSISTANT_RATE_LIMITED"));
    typeQuestion("Show cash position again");
    await click("Send");
    expect(messages()).toContain("Please wait a moment, then retry.");
  });

  it("moves tab-only history from before stored conversations to the server once", async () => {
    const scope = JSON.stringify(["tenant-a", "company-a", "user-a"]);
    sessionStorage.setItem(
      legacyHistoryKey(scope),
      JSON.stringify({
        activeId: null,
        threads: [
          { id: "newer", questions: ["Show SO-2"] },
          { id: "older", questions: ["Show SO-1", "And its total?"] },
        ],
      }),
    );
    act(() => root.unmount());
    root = createRoot(host);
    await render();
    expect(api.postAssistantMessage.mock.calls.map((call) => call[2])).toEqual([
      "Show SO-1",
      "And its total?",
      "Show SO-2",
    ]);
    expect(sessionStorage.getItem(legacyHistoryKey(scope))).toBeNull();
    act(() => root.unmount());
    root = createRoot(host);
    await render();
    expect(api.postAssistantMessage).toHaveBeenCalledTimes(3);
  });

  it("shows why an answer was not taken, then a success card that opens the saved record", async () => {
    const id = "6f1e2d3c-4b5a-4978-8a6b-5c4d3e2f1a0b";
    const base = { id, label: "New customer", version: 3 };
    answers.push({
      status: "action",
      action: {
        ...base,
        state: "collecting",
        note: "Enter a valid email address, such as accounts@example.com.",
        prompt: "What is their email address?",
        skippable: true,
      },
    });
    typeQuestion("not-an-email");
    await click("Send");
    const log = host.querySelector('[role="log"]')!;
    expect(log.textContent).toContain("Not accepted: Enter a valid email address, such as accounts@example.com.");
    expect(log.textContent).toContain("What is their email address?");
    answers.push({
      status: "action",
      action: {
        ...base,
        version: 9,
        state: "awaiting_confirmation",
        summary: [{ field: "Name", value: "Lahore Traders" }],
        prompt: "Check the details.",
      },
    });
    typeQuestion("accounts@lahore.example");
    await click("Send");
    api.confirmAssistantAction.mockResolvedValue({
      ...base,
      version: 11,
      state: "completed",
      message: "Created customer CUS-301 Lahore Traders.",
      result: { source: "customer", record_id: "party-301", label: "CUS-301", detail: "Lahore Traders · Active · PKR" },
    });
    await click("Confirm");
    expect(api.confirmAssistantAction).toHaveBeenCalledWith("company-a", id, 9, "csrf-token");
    const open = [...log.querySelectorAll("a")].find((link) => link.textContent?.includes("Open CUS-301"));
    expect(open?.getAttribute("href")).toBe(
      evidenceHref({ source: "customer", record_id: "party-301", label: "CUS-301", detail: "" }),
    );
    expect(log.textContent).toContain("Created customer CUS-301 Lahore Traders.");
    expect(hasButton("Confirm")).toBe(false);
    // The keyboard goes back to the message box once the buttons are gone.
    expect(document.activeElement).toBe(host.querySelector("textarea"));
  });

  it("edits a request's details by hand before it is confirmed", async () => {
    const id = "6f1e2d3c-4b5a-4978-8a6b-5c4d3e2f1a0b";
    const base = { id, label: "New employee draft", state: "awaiting_confirmation" as const };
    answers.push({
      status: "action",
      action: {
        ...base,
        version: 4,
        summary: [
          { field: "First name", value: "Shoaib" },
          { field: "Location", value: "LCN-001 · Head Office" },
        ],
        prompt: "Check the details, then confirm to create the employee draft.",
      },
    });
    typeQuestion("Add employee Shoaib");
    await click("Send");
    api.getAssistantActionForm.mockResolvedValue({
      id,
      version: 4,
      fields: [
        { key: "first_name", label: "First name", input: "text", text: "Shoaib", required: true },
        { key: "joined_on", label: "Joining date", input: "date", text: "2026-12-03", required: true },
        {
          key: "location_id",
          label: "Location",
          input: "record",
          text: "LCN-001 · Head Office",
          required: false,
          open: true,
          options: ["LCN-001 · Head Office", "LCN-002 · Karachi"],
        },
        {
          key: "status",
          label: "Status",
          input: "choice",
          text: "Active",
          required: true,
          options: ["Active", "Inactive"],
        },
      ],
    });
    await click("Edit");
    expect(api.getAssistantActionForm).toHaveBeenCalledWith("company-a", id);
    const form = host.querySelector<HTMLFormElement>('form[aria-label="Edit details"]')!;
    expect(hasButton("Confirm")).toBe(false);
    const name = form.querySelector<HTMLInputElement>("input")!;
    expect(document.activeElement).toBe(name);
    expect(form.querySelector<HTMLInputElement>('input[type="date"]')!.value).toBe("2026-12-03");
    expect([...form.querySelectorAll("datalist option")].map((option) => option.getAttribute("value"))).toEqual([
      "LCN-001 · Head Office",
      "LCN-002 · Karachi",
    ]);
    expect([...form.querySelectorAll("select option")].map((option) => option.textContent)).toEqual([
      "Active",
      "Inactive",
    ]);

    // A detail that isn't accepted is shown beside it and nothing changes.
    typeInto(name, "");
    api.editAssistantAction.mockResolvedValueOnce({
      action: { ...base, version: 4 },
      errors: [{ field: "first_name", message: "First name is needed." }],
    });
    await click("Save changes");
    expect(api.editAssistantAction).toHaveBeenLastCalledWith("company-a", id, 4, { first_name: "" }, "csrf-token");
    expect(name.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(name.getAttribute("aria-describedby")!)?.textContent).toBe("First name is needed.");
    expect(document.activeElement).toBe(name);

    typeInto(name, "Shoaib Ali");
    api.editAssistantAction.mockResolvedValueOnce({
      action: {
        ...base,
        version: 5,
        summary: [
          { field: "First name", value: "Shoaib Ali" },
          { field: "Location", value: "LCN-001 · Head Office" },
        ],
        prompt: "Check the details, then confirm to create the employee draft.",
      },
      errors: [],
    });
    await click("Save changes");
    // Only the changed detail is sent.
    expect(api.editAssistantAction).toHaveBeenLastCalledWith(
      "company-a",
      id,
      4,
      { first_name: "Shoaib Ali" },
      "csrf-token",
    );
    expect(host.querySelector('form[aria-label="Edit details"]')).toBeNull();
    expect(messages()).toContain("Shoaib Ali");
    expect(document.activeElement).toBe(button("Edit"));

    // The confirmation goes out at the edited version.
    api.confirmAssistantAction.mockResolvedValue({ ...base, version: 6, state: "completed", message: "Created." });
    await click("Confirm");
    expect(api.confirmAssistantAction).toHaveBeenCalledWith("company-a", id, 5, "csrf-token");
  });

  it("says why a request can't be edited, and closes the form when the chat moves on", async () => {
    const id = "6f1e2d3c-4b5a-4978-8a6b-5c4d3e2f1a0b";
    const waiting: AssistantAnswer = {
      status: "action",
      action: { id, label: "New customer", state: "awaiting_confirmation", version: 2, prompt: "Check the details." },
    };
    answers.push(waiting);
    typeQuestion("Create customer");
    await click("Send");
    api.getAssistantActionForm.mockRejectedValueOnce(
      new ApiError(409, "This request can no longer be edited.", "ASSISTANT_ACTION_NOT_EDITABLE"),
    );
    await click("Edit");
    expect(host.textContent).toContain(
      "The details couldn’t be opened for editing. This request can no longer be edited.",
    );
    expect(host.querySelector('form[aria-label="Edit details"]')).toBeNull();

    api.getAssistantActionForm.mockResolvedValue({
      id,
      version: 2,
      fields: [{ key: "phone", label: "Phone", input: "text", text: "1", required: false }],
    });
    await click("Edit");
    expect(host.querySelector('form[aria-label="Edit details"]')).not.toBeNull();
    // Telling the assistant in chat instead answers on the same request; the old form closes.
    answers.push({ ...waiting, action: { ...waiting.action, version: 3 } });
    typeQuestion("change the phone to 2");
    await click("Send");
    expect(host.querySelector('form[aria-label="Edit details"]')).toBeNull();
    expect(hasButton("Edit")).toBe(true);
  });

  it("explains failures from the API's problem details", async () => {
    api.postAssistantMessage.mockRejectedValueOnce(
      new ApiError(409, "This conversation is full.", "ASSISTANT_CONVERSATION_FULL", "corr-123"),
    );
    typeQuestion("One more question");
    await click("Send");
    expect(messages()).toContain("This conversation is full. Start a new chat to keep asking.");
    expect(hasButton("Retry")).toBe(false);
    await click("New chat");
    expect(messages()).toContain("What can I help you with?");
    api.postAssistantMessage.mockRejectedValueOnce(
      new ApiError(503, "Unavailable", "ASSISTANT_SOURCE_UNAVAILABLE", "corr-456"),
    );
    typeQuestion("Show cash position");
    await click("Send");
    expect(messages()).toContain("can’t reach Nexora’s records right now");
    expect(messages()).toContain("Reference: corr-456");
    expect(hasButton("Retry")).toBe(true);
  });

  it("shows help as steps and states how long conversations are kept", async () => {
    answers.push({
      status: "help",
      message: "To raise an invoice: 1. Open Sales > Invoices. 2. Choose New invoice. 3. Save it as a draft.",
      links: [],
    });
    typeQuestion("How do I raise an invoice?");
    await click("Send");
    const steps = [...host.querySelectorAll('[role="log"] ol li')].map((item) => item.textContent);
    expect(steps).toEqual(["Open Sales > Invoices.", "Choose New invoice.", "Save it as a draft."]);
    expect(host.textContent).toContain("Conversations are kept for 180 days after the last message.");
  });
});
