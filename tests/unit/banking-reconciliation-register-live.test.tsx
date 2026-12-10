// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const harness = vi.hoisted(() => ({
  client: {
    companies: vi.fn(),
    statementImportOptions: vi.fn(),
    reconciliations: vi.fn(),
    deleteReconciliation: vi.fn(),
  },
  session: {
    tenant_id: "tenant-1",
    user: {
      id: "user-1",
      email: "user@example.test",
      roles: ["reconciliation_reader"],
      permissions: ["banking.reconciliation.read"],
    },
  },
}));

vi.mock("@/lib/session/session-provider", () => ({
  useSession: () => ({ api: {}, session: harness.session, loading: false, csrfToken: () => "csrf" }),
}));

vi.mock("../../app/features/banking/api/banking-client.js", () => ({
  BankingApiClient: class {
    constructor() {
      return harness.client;
    }
  },
}));

import {
  BankingReconciliationRegister,
  bankReconciliationStateLabel,
} from "../../app/features/banking/views/banking-reconciliation-register.js";

const reconciliationId = "bank-reconciliation-123e4567-e89b-42d3-a456-426614174000";
const reconciliation = {
  id: reconciliationId,
  company_id: "company-1",
  bank_account_id: "bank-1",
  bank_account_name: "Operating Account",
  method: "statement_import",
  import_id: "123e4567-e89b-42d3-a456-426614174000",
  statement_date: "2026-10-22",
  period_start: "2026-10-01",
  period_end: "2026-10-22",
  statement_reference: "OCT-2026",
  balances: {
    currency: "USD",
    opening_statement_balance: "1000.00",
    statement_money_in: "500.00",
    statement_money_out: "125.25",
    reconstructed_statement_balance: "1374.75",
    closing_statement_balance: "1374.75",
    ledger_balance_at_cutoff: "1374.75",
    unmatched_ledger_money_in: "0.00",
    unmatched_ledger_money_out: "0.00",
    adjusted_ledger_balance: "1374.75",
    difference: "0.00",
    matched_count: 2,
    unmatched_statement_count: 0,
    unmatched_ledger_count: 1,
    adjustment_count: 0,
  },
  state: "submitted",
  prepared_by: "maker-1",
  submitted_by: "maker-1",
  approved_by: null,
  version: 2,
  created_at: "2026-10-23T10:00:00.000Z",
  submitted_at: "2026-10-23T10:05:00.000Z",
  approved_at: null,
} as const;

let container: HTMLDivElement;
let root: Root;
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

async function settle() {
  for (let index = 0; index < 5; index += 1)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

describe("live Bank Reconciliation register", () => {
  it("uses the approved business labels for every lifecycle state", () => {
    expect(bankReconciliationStateLabel("draft")).toBe("Draft");
    expect(bankReconciliationStateLabel("in_progress")).toBe("In progress");
    expect(bankReconciliationStateLabel("submitted")).toBe("Waiting for approval");
    expect(bankReconciliationStateLabel("approved")).toBe("Approved");
  });

  beforeEach(() => {
    harness.session.user.permissions = ["banking.reconciliation.read"];
    harness.client.companies.mockResolvedValue({ items: [{ id: "company-1", code: "C01", name: "Nexora" }] });
    harness.client.statementImportOptions.mockResolvedValue({
      bank_accounts: [
        {
          id: "bank-1",
          reference: "BA-1",
          account_name: "Operating Account",
          bank_name: "Bank A",
          account_number_masked: "**** 1001",
          currency: "USD",
        },
      ],
      mapping_profiles: [],
      date_formats: ["dd/MM/yyyy"],
      max_file_bytes: 26_214_400,
      max_rows: 1_000,
    });
    harness.client.reconciliations.mockResolvedValue({ items: [reconciliation], next_cursor: null });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  });

  it("renders bounded live status, totals, and persisted navigation", async () => {
    const onOpen = vi.fn();
    await act(async () => root.render(<BankingReconciliationRegister onOpen={onOpen} />));
    await settle();

    expect(harness.client.reconciliations).toHaveBeenCalledWith(
      expect.objectContaining({ company_id: "company-1", limit: 50 }),
    );
    expect(container.textContent).toContain("Waiting for approval");
    expect(container.textContent).toContain("OCT-2026");
    expect(container.textContent).toContain("Operating Account");
    const link = [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === reconciliationId,
    );
    await act(async () => link?.click());
    expect(onOpen).toHaveBeenCalledWith(reconciliationId);
  });

  it("shows permission denial without querying business data", async () => {
    harness.session.user.permissions = [];
    await act(async () => root.render(<BankingReconciliationRegister onOpen={vi.fn()} />));
    await settle();
    expect(container.textContent).toContain("banking.reconciliation.read is required");
    expect(harness.client.reconciliations).not.toHaveBeenCalled();
  });

  it("offers deletion only for draft and in-progress rows with management permission", async () => {
    harness.session.user.permissions.push("banking.reconciliation.match");
    harness.client.reconciliations.mockResolvedValue({
      items: ["draft", "in_progress", "submitted", "approved"].map((state) => ({
        ...reconciliation,
        id: state,
        state,
        statement_reference: state,
      })),
      next_cursor: null,
    });
    await act(async () => root.render(<BankingReconciliationRegister onOpen={vi.fn()} />));
    await settle();
    expect(container.querySelectorAll('button[aria-label^="Delete reconciliation"]')).toHaveLength(2);
    expect(container.querySelector('[aria-label="Delete reconciliation draft"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="Delete reconciliation in_progress"]')).not.toBeNull();
  });

  it("hides deletion from read-only users even for an in-progress row", async () => {
    harness.client.reconciliations.mockResolvedValue({
      items: [{ ...reconciliation, state: "in_progress" }],
      next_cursor: null,
    });
    await act(async () => root.render(<BankingReconciliationRegister onOpen={vi.fn()} />));
    await settle();
    expect(container.querySelectorAll('button[aria-label^="Delete reconciliation"]')).toHaveLength(0);
  });

  async function openDelete() {
    harness.session.user.permissions.push("banking.reconciliation.match");
    harness.client.reconciliations.mockResolvedValue({
      items: [{ ...reconciliation, state: "in_progress" }],
      next_cursor: null,
    });
    await act(async () => root.render(<BankingReconciliationRegister onOpen={vi.fn()} />));
    await settle();
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Delete reconciliation OCT-2026"]')!.click(),
    );
    await settle();
  }
  function dialogButton(name: string) {
    const button = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
      (item) => item.textContent?.trim() === name,
    );
    if (!button) throw new Error(`Missing dialog button ${name}`);
    return button;
  }
  it("requires confirmation and cancellation leaves the row unchanged", async () => {
    await openDelete();
    expect(harness.client.deleteReconciliation).not.toHaveBeenCalled();
    await act(async () => dialogButton("Cancel").click());
    expect(container.textContent).toContain(reconciliationId);
    expect(harness.client.deleteReconciliation).not.toHaveBeenCalled();
  });
  it("removes the row only after confirmed success and sends its version and CSRF", async () => {
    harness.client.deleteReconciliation.mockResolvedValue({
      id: reconciliationId,
      deleted: true,
      version: 3,
      audit_event_id: "audit-delete",
      replayed: false,
    });
    await openDelete();
    await act(async () => dialogButton("Delete reconciliation").click());
    await settle();
    expect(harness.client.deleteReconciliation).toHaveBeenCalledWith(
      reconciliationId,
      { expected_version: 2, reason: "Deleted unsubmitted reconciliation." },
      "csrf",
      expect.any(String),
    );
    expect(container.textContent).not.toContain(reconciliationId);
    expect(container.textContent).toContain("No reconciliation records match");
  });
  it("keeps the row on failure and reuses the idempotency key on retry", async () => {
    harness.client.deleteReconciliation.mockRejectedValue(new Error("offline"));
    await openDelete();
    await act(async () => dialogButton("Delete reconciliation").click());
    await settle();
    expect(document.body.textContent).toContain("The reconciliation could not be deleted");
    expect(container.textContent).toContain(reconciliationId);
    const firstKey = harness.client.deleteReconciliation.mock.calls[0]![3];
    await act(async () => dialogButton("Delete reconciliation").click());
    expect(harness.client.deleteReconciliation.mock.calls[1]![3]).toBe(firstKey);
  });
});
