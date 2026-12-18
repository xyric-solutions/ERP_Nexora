// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const harness = vi.hoisted(() => ({
  client: {
    companies: vi.fn(),
    statementImportOptions: vi.fn(),
    statementImport: vi.fn(),
    uploadStatementImport: vi.fn(),
    downloadStatementTemplate: vi.fn(),
    updateStatementImportMapping: vi.fn(),
    updateStatementLine: vi.fn(),
    validateStatementImport: vi.fn(),
    finalizeStatementImport: vi.fn(),
  },
  session: {
    tenant_id: "tenant-1",
    user: {
      id: "maker-1",
      email: "maker@example.test",
      roles: ["bank_statement_operator"],
      permissions: [
        "banking.statement_import.read",
        "banking.statement_import.create",
        "banking.statement_import.update",
        "banking.statement_import.finalize",
      ],
    },
  },
}));

vi.mock("@/lib/session/session-provider", () => ({
  useSession: () => ({ api: {}, session: harness.session, loading: false, csrfToken: () => "csrf-token" }),
}));

vi.mock("../../app/features/banking/api/banking-client.js", () => ({
  BankingApiClient: class {
    constructor() {
      return harness.client;
    }
  },
}));

import { BankingStatementImport } from "../../app/features/banking/views/banking-statement-import.js";
import { ApiError } from "../../app/lib/api/generated.js";

let container: HTMLDivElement;
let root: Root;
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, PointerEvent: MouseEvent });

const detail = {
  id: "123e4567-e89b-42d3-a456-426614174000",
  company_id: "company-1",
  bank_account_id: "bank-1",
  bank_account_name: "Operating Account",
  statement_reference: "OCT-2026",
  original_filename: "october.csv",
  file_format: "csv",
  detected_media_type: "text/csv",
  byte_size: 256,
  checksum_sha256: "a".repeat(64),
  state: "validated",
  counts: { total: 1, valid: 1, warning: 0, error: 0, duplicate: 0, excluded: 0, finalized: 0 },
  version: 2,
  created_by: "maker-1",
  created_at: "2026-10-23T10:00:00.000Z",
  finalized_by: null,
  finalized_at: null,
  mapping_profile_id: null,
  supersedes_import_id: null,
  mapping_snapshot: {
    file_format: "csv",
    delimiter: ",",
    encoding: "utf-8",
    worksheet: null,
    header_row: 1,
    date_format: "dd/MM/yyyy",
    amount_convention: "separate_debit_credit",
    signed_amount_direction: null,
    columns: {
      date: "Date",
      payment: "Payment",
      receipt: "Receipts",
      signed_amount: null,
      reference: "RefNo.",
      details: "Detail",
      transaction_type: "Transaction Type",
      account_text: "Account",
      payment_mode: "Payment Mode",
    },
  },
  lines: [
    {
      id: "line-1",
      import_id: "123e4567-e89b-42d3-a456-426614174000",
      source_row_number: 2,
      raw_row: { Date: "22/10/2026" },
      transaction_date: "2026-10-22",
      direction: "money_out",
      amount: "125.50",
      currency: "USD",
      reference: "PAY-1",
      details: "Supplier payment",
      transaction_type: "Payment",
      account_text: "Supplier",
      payment_mode: "Wire",
      row_fingerprint: "b".repeat(64),
      inclusion_state: "included",
      exclusion_reason: null,
      validation_state: "valid",
      duplicate_disposition: "not_applicable",
      issues: [],
      version: 1,
    },
  ],
} as const;

async function settle() {
  for (let index = 0; index < 5; index += 1)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

function change(label: string, value: string) {
  const element = container.querySelector(`[aria-label="${label}"]`);
  if (!(element instanceof HTMLInputElement || element instanceof HTMLSelectElement))
    throw new Error(`Missing form control: ${label}`);
  act(() => {
    const prototype = element instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLSelectElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(element, value);
    element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
}

describe("BankingStatementImport", () => {
  beforeEach(() => {
    harness.session.user.permissions = [
      "banking.statement_import.read",
      "banking.statement_import.create",
      "banking.statement_import.update",
      "banking.statement_import.finalize",
    ];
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
      date_formats: ["dd/MM/yyyy", "MM/dd/yyyy", "yyyy-MM-dd", "dd-MM-yyyy"],
      max_file_bytes: 26_214_400,
      max_rows: 1_000,
    });
    harness.client.statementImport.mockResolvedValue(detail);
    harness.client.uploadStatementImport.mockResolvedValue({
      id: detail.id,
      state: "draft",
      version: 1,
      audit_event_id: "audit-1",
      replayed: false,
    });
    harness.client.finalizeStatementImport.mockResolvedValue({
      id: detail.id,
      state: "finalized",
      version: 3,
      audit_event_id: "audit-2",
      replayed: false,
    });
    harness.client.updateStatementImportMapping.mockResolvedValue({
      id: detail.id,
      state: "draft",
      version: 3,
      audit_event_id: "audit-3",
      replayed: false,
    });
    harness.client.updateStatementLine.mockResolvedValue({
      id: detail.id,
      state: "draft",
      version: 3,
      audit_event_id: "audit-4",
      replayed: false,
    });
    harness.client.validateStatementImport.mockResolvedValue({
      id: detail.id,
      state: "validated",
      version: 2,
      audit_event_id: "audit-5",
      replayed: false,
    });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  });

  it("keeps internal account IDs out of cash labels and preserves the selected ID", async () => {
    const accountId = "bank-fce07795-a341-4f99-86e2-c3f840ff5df8";
    harness.client.statementImportOptions.mockResolvedValueOnce({
      bank_accounts: [
        {
          id: accountId,
          reference: accountId,
          account_name: "Cash on hand",
          bank_name: null,
          account_number_masked: null,
          currency: "PKR",
        },
      ],
      mapping_profiles: [],
      date_formats: ["dd/MM/yyyy"],
      max_file_bytes: 26_214_400,
      max_rows: 1_000,
    });
    await act(async () =>
      root.render(<BankingStatementImport onCancel={vi.fn()} onOpenImport={vi.fn()} onStartReconciliation={vi.fn()} />),
    );
    await settle();
    const option = container.querySelector(`[aria-label="Bank"] option[value="${accountId}"]`);
    expect(option?.textContent).toBe("Cash on hand · PKR");
    change("Bank", accountId);
    const select = container.querySelector<HTMLSelectElement>('[aria-label="Bank"]');
    expect(select?.value).toBe(accountId);
  });

  it("uploads an authenticated statement and renders its persisted preview", async () => {
    const onOpenImport = vi.fn();
    await act(async () =>
      root.render(
        <BankingStatementImport onCancel={vi.fn()} onOpenImport={onOpenImport} onStartReconciliation={vi.fn()} />,
      ),
    );
    await settle();

    expect(container.textContent).toContain("Search");
    expect(container.textContent).toContain("Download Excel template");
    expect(container.textContent).toContain("Download CSV template");
    expect(container.textContent).toContain("Account is optional: enter the supplier, customer or other bank name");
    expect(container.textContent).toContain("No parsed statement rows are available");
    expect(container.querySelector('[aria-label="Company"]')).toBeNull();
    for (const heading of [
      "Date",
      "Payment",
      "Receipts",
      "Transaction Type",
      "Account",
      "Payment Mode",
      "RefNo.",
      "Detail",
      "Status",
    ]) {
      expect([...container.querySelectorAll("th")].some((cell) => cell.textContent?.trim() === heading)).toBe(true);
    }

    change("Bank", "bank-1");
    change("Statement reference", "OCT-2026");
    const fileInput = container.querySelector('[aria-label="Statement file"]');
    const file = new File(["Date,Payment,Receipts\n22/10/2026,125.50,"], "october.csv", { type: "text/csv" });
    if (!(fileInput instanceof HTMLInputElement)) throw new Error("Missing statement file input");
    Object.defineProperty(fileInput, "files", { configurable: true, value: [file] });
    act(() => fileInput.dispatchEvent(new Event("change", { bubbles: true })));
    const upload = [...container.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Upload");
    await act(async () => upload?.click());
    await settle();

    expect(harness.client.uploadStatementImport).toHaveBeenCalledWith(
      expect.objectContaining({
        company_id: "company-1",
        bank_account_id: "bank-1",
        statement_reference: "OCT-2026",
        date_format: "dd/MM/yyyy",
      }),
      file,
      "csrf-token",
      expect.stringMatching(/^web-bank-statement-upload-/),
    );
    expect(onOpenImport).toHaveBeenCalledWith(detail.id);
    expect(container.textContent).toContain("Supplier payment");
    expect(container.textContent).toContain("125.50");
    expect(container.querySelector('[aria-label="valid: 1"]')).not.toBeNull();
  });

  it("identifies the missing reference, focuses it, and keeps the selected Excel attachment for retry", async () => {
    await act(async () =>
      root.render(<BankingStatementImport onCancel={vi.fn()} onOpenImport={vi.fn()} onStartReconciliation={vi.fn()} />),
    );
    await settle();
    const input = container.querySelector('[aria-label="Statement file"]');
    if (!(input instanceof HTMLInputElement)) throw new Error("Missing file input");
    const file = new File(["Excel bytes"], "bank_feed.xlsx");
    Object.defineProperty(input, "files", { configurable: true, value: [file] });
    act(() => input.dispatchEvent(new Event("change", { bubbles: true })));
    const upload = [...container.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Upload");
    await act(async () => upload?.click());
    expect(harness.client.uploadStatementImport).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Enter Statement Ref. No. before uploading");
    const reference = container.querySelector('[aria-label="Statement reference"]');
    expect(document.activeElement).toBe(reference);
    expect(reference?.getAttribute("aria-invalid")).toBe("true");
    expect(input.files?.[0]).toBe(file);
    expect(reference?.compareDocumentPosition(upload!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    change("Statement reference", "  DEC-2026  ");
    await act(async () => upload?.click());
    await settle();
    expect(harness.client.uploadStatementImport).toHaveBeenCalledWith(
      expect.objectContaining({ statement_reference: "DEC-2026" }),
      file,
      "csrf-token",
      expect.any(String),
    );
  });

  it("identifies a missing bank and then a missing file without calling the upload API", async () => {
    await act(async () =>
      root.render(<BankingStatementImport onCancel={vi.fn()} onOpenImport={vi.fn()} onStartReconciliation={vi.fn()} />),
    );
    await settle();
    const upload = [...container.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Upload");
    change("Bank", "");
    await act(async () => upload?.click());
    expect(container.textContent).toContain("Select a bank before uploading");
    expect(document.activeElement).toBe(container.querySelector('[aria-label="Bank"]'));
    change("Bank", "bank-1");
    change("Statement reference", "DEC-2026");
    await act(async () => upload?.click());
    expect(container.textContent).toContain("Choose a CSV or Excel (.xlsx) statement file");
    expect(document.activeElement).toBe(container.querySelector('[aria-label="Statement file"]'));
    expect(harness.client.uploadStatementImport).not.toHaveBeenCalled();
  });

  it("validates valid draft rows before finalizing with the new version", async () => {
    harness.client.statementImport.mockResolvedValueOnce({ ...detail, state: "draft", version: 1 });
    const onStartReconciliation = vi.fn();
    await act(async () =>
      root.render(
        <BankingStatementImport
          importId={detail.id}
          onCancel={vi.fn()}
          onOpenImport={vi.fn()}
          onStartReconciliation={onStartReconciliation}
        />,
      ),
    );
    await settle();
    const finalize = [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Finalize Statement",
    );
    expect(finalize?.disabled).toBe(false);
    await act(async () => finalize?.click());
    await settle();
    expect(harness.client.validateStatementImport).toHaveBeenCalledWith(
      detail.id,
      { expected_version: 1 },
      "csrf-token",
      expect.stringMatching(/^web-bank-statement-validate-/),
    );
    expect(harness.client.finalizeStatementImport).toHaveBeenCalledWith(
      detail.id,
      { expected_version: 2 },
      "csrf-token",
      expect.stringMatching(/^web-bank-statement-finalize-/),
    );
    expect(harness.client.validateStatementImport.mock.invocationCallOrder[0]).toBeLessThan(
      harness.client.finalizeStatementImport.mock.invocationCallOrder[0],
    );
    expect(onStartReconciliation).toHaveBeenCalledWith({ importId: detail.id, bankAccountId: "bank-1" });
  });

  it("stays on the import when server validation detects a conflict", async () => {
    harness.client.statementImport.mockResolvedValue({ ...detail, state: "draft", version: 1 });
    harness.client.validateStatementImport.mockRejectedValue(
      new ApiError(409, "Resolve duplicate rows before continuing.", "STATEMENT_VALIDATION_UNRESOLVED"),
    );
    const onStartReconciliation = vi.fn();
    await act(async () =>
      root.render(
        <BankingStatementImport
          importId={detail.id}
          onCancel={vi.fn()}
          onOpenImport={vi.fn()}
          onStartReconciliation={onStartReconciliation}
        />,
      ),
    );
    await settle();
    const finalize = [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Finalize Statement",
    );
    await act(async () => finalize?.click());
    await settle();
    expect(container.textContent).toContain("Resolve duplicate rows before continuing.");
    expect(harness.client.finalizeStatementImport).not.toHaveBeenCalled();
    expect(onStartReconciliation).not.toHaveBeenCalled();
  });

  it("finalizes a validated import and hands it to reconciliation without posting the ledger", async () => {
    const onStartReconciliation = vi.fn();
    await act(async () =>
      root.render(
        <BankingStatementImport
          importId={detail.id}
          onCancel={vi.fn()}
          onOpenImport={vi.fn()}
          onStartReconciliation={onStartReconciliation}
        />,
      ),
    );
    await settle();

    expect(container.textContent).toContain(
      "Bank Reconciliation matches imported rows to posted transactions for the selected account.",
    );
    const finalize = [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Finalize Statement",
    );
    await act(async () => finalize?.click());
    await settle();

    expect(harness.client.finalizeStatementImport).toHaveBeenCalledWith(
      detail.id,
      { expected_version: 2 },
      "csrf-token",
      expect.stringMatching(/^web-bank-statement-finalize-/),
    );
    expect(onStartReconciliation).toHaveBeenCalledWith({ importId: detail.id, bankAccountId: "bank-1" });
    expect(harness.client.validateStatementImport).not.toHaveBeenCalled();
  });

  it("validates an all-valid draft before finalizing with the returned version", async () => {
    harness.client.statementImport.mockResolvedValue({ ...detail, state: "draft", version: 1 });
    const onStartReconciliation = vi.fn();
    await act(async () =>
      root.render(
        <BankingStatementImport
          importId={detail.id}
          onCancel={vi.fn()}
          onOpenImport={vi.fn()}
          onStartReconciliation={onStartReconciliation}
        />,
      ),
    );
    await settle();
    const finalize = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Finalize Statement",
    );
    expect(finalize?.disabled).toBe(false);
    await act(async () => finalize?.click());
    await settle();
    expect(harness.client.validateStatementImport).toHaveBeenCalledWith(
      detail.id,
      { expected_version: 1 },
      "csrf-token",
      expect.any(String),
    );
    expect(harness.client.finalizeStatementImport).toHaveBeenCalledWith(
      detail.id,
      { expected_version: 2 },
      "csrf-token",
      expect.any(String),
    );
    expect(harness.client.validateStatementImport.mock.invocationCallOrder[0]).toBeLessThan(
      harness.client.finalizeStatementImport.mock.invocationCallOrder[0],
    );
    expect(onStartReconciliation).toHaveBeenCalledWith({ importId: detail.id, bankAccountId: "bank-1" });
    expect(harness.client.validateStatementImport).toHaveBeenCalledOnce();
  });

  it("stops when server validation fails and keeps the draft open", async () => {
    harness.client.statementImport.mockResolvedValue({ ...detail, state: "draft", version: 1 });
    harness.client.validateStatementImport.mockRejectedValueOnce(new Error("Validation unavailable"));
    const onStartReconciliation = vi.fn();
    await act(async () =>
      root.render(
        <BankingStatementImport
          importId={detail.id}
          onCancel={vi.fn()}
          onOpenImport={vi.fn()}
          onStartReconciliation={onStartReconciliation}
        />,
      ),
    );
    await settle();
    const finalize = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Finalize Statement",
    );
    await act(async () => finalize?.click());
    await settle();
    expect(harness.client.validateStatementImport).toHaveBeenCalledOnce();
    expect(harness.client.finalizeStatementImport).not.toHaveBeenCalled();
    expect(onStartReconciliation).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Bank Statement could not be completed");
    expect(finalize?.disabled).toBe(false);
  });

  it("retries finalization after validation succeeds without validating again", async () => {
    harness.client.statementImport.mockResolvedValue({ ...detail, state: "draft", version: 1 });
    harness.client.finalizeStatementImport.mockRejectedValueOnce(new Error("Connection lost"));
    const onStartReconciliation = vi.fn();
    await act(async () =>
      root.render(
        <BankingStatementImport
          importId={detail.id}
          onCancel={vi.fn()}
          onOpenImport={vi.fn()}
          onStartReconciliation={onStartReconciliation}
        />,
      ),
    );
    await settle();
    const finalize = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Finalize Statement",
    );
    await act(async () => finalize?.click());
    await settle();
    expect(onStartReconciliation).not.toHaveBeenCalled();
    await act(async () => finalize?.click());
    await settle();
    expect(harness.client.validateStatementImport).toHaveBeenCalledOnce();
    expect(harness.client.finalizeStatementImport).toHaveBeenCalledTimes(2);
    expect(harness.client.finalizeStatementImport.mock.calls[1]).toEqual(
      harness.client.finalizeStatementImport.mock.calls[0],
    );
    expect(onStartReconciliation).toHaveBeenCalledOnce();
  });

  it.each([
    { name: "invalid included row", line: { validation_state: "error" }, message: "Resolve or exclude" },
    {
      name: "unresolved duplicate",
      line: { validation_state: "duplicate", duplicate_disposition: "unresolved" },
      message: "Resolve or exclude",
    },
    { name: "missing date", line: { transaction_date: null }, message: "Resolve or exclude" },
    {
      name: "no included rows",
      line: { inclusion_state: "excluded", exclusion_reason: "Not ours" },
      message: "Include at least one",
    },
  ])("blocks a draft with $name and explains why", async ({ line, message }) => {
    harness.client.statementImport.mockResolvedValue({
      ...detail,
      state: "draft",
      lines: [{ ...detail.lines[0], ...line }],
    });
    await act(async () =>
      root.render(
        <BankingStatementImport
          importId={detail.id}
          onCancel={vi.fn()}
          onOpenImport={vi.fn()}
          onStartReconciliation={vi.fn()}
        />,
      ),
    );
    await settle();
    const finalize = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Finalize Statement",
    );
    expect(finalize?.disabled).toBe(true);
    expect(container.querySelector("#bank-statement-finalization-status")?.textContent).toContain(message);
    await act(async () => finalize?.click());
    expect(harness.client.validateStatementImport).not.toHaveBeenCalled();
    expect(harness.client.finalizeStatementImport).not.toHaveBeenCalled();
  });

  it.each(["warning", "duplicate"])("allows a resolved %s row through server validation", async (validation_state) => {
    harness.client.statementImport.mockResolvedValue({
      ...detail,
      state: "draft",
      version: 1,
      lines: [
        {
          ...detail.lines[0],
          validation_state,
          duplicate_disposition: validation_state === "duplicate" ? "accepted_duplicate" : "not_applicable",
        },
      ],
    });
    await act(async () =>
      root.render(
        <BankingStatementImport
          importId={detail.id}
          onCancel={vi.fn()}
          onOpenImport={vi.fn()}
          onStartReconciliation={vi.fn()}
        />,
      ),
    );
    await settle();
    const finalize = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Finalize Statement",
    );
    expect(finalize?.disabled).toBe(false);
    await act(async () => finalize?.click());
    await settle();
    expect(harness.client.validateStatementImport).toHaveBeenCalledOnce();
    expect(harness.client.finalizeStatementImport).toHaveBeenCalledOnce();
  });

  it("requires pending row and mapping changes to be saved before finalization", async () => {
    await act(async () =>
      root.render(
        <BankingStatementImport
          importId={detail.id}
          onCancel={vi.fn()}
          onOpenImport={vi.fn()}
          onStartReconciliation={vi.fn()}
        />,
      ),
    );
    await settle();
    const finalize = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Finalize Statement",
    );
    const include = container.querySelector<HTMLElement>('[aria-label="Include row 2"]');
    await act(async () => include?.click());
    expect(finalize?.disabled).toBe(true);
    expect(container.textContent).toContain("Apply your row changes before continuing.");
    await act(async () => include?.click());
    expect(finalize?.disabled).toBe(false);
    const editMapping = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Edit mapping",
    );
    await act(async () => editMapping?.click());
    change("Mapping date format", "dd-MM-yyyy");
    expect(finalize?.disabled).toBe(true);
    expect(container.textContent).toContain("Save your mapping changes before continuing.");
    await act(async () => finalize?.click());
    expect(harness.client.finalizeStatementImport).not.toHaveBeenCalled();
  });

  it("requires update permission for a draft but allows a permitted finalizer to finish a validated statement", async () => {
    harness.session.user.permissions = harness.session.user.permissions.filter(
      (permission) => permission !== "banking.statement_import.update",
    );
    harness.client.statementImport.mockResolvedValueOnce({ ...detail, state: "draft" });
    await act(async () =>
      root.render(
        <BankingStatementImport
          importId={detail.id}
          onCancel={vi.fn()}
          onOpenImport={vi.fn()}
          onStartReconciliation={vi.fn()}
        />,
      ),
    );
    await settle();
    const finalize = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Finalize Statement",
    );
    expect(finalize?.disabled).toBe(true);
    expect(container.textContent).toContain(
      "Permission banking.statement_import.update is required to validate this draft.",
    );
    act(() => root.unmount());
    root = createRoot(container);
    await act(async () =>
      root.render(
        <BankingStatementImport
          importId={detail.id}
          onCancel={vi.fn()}
          onOpenImport={vi.fn()}
          onStartReconciliation={vi.fn()}
        />,
      ),
    );
    await settle();
    const validatedFinalize = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Finalize Statement",
    );
    expect(validatedFinalize?.disabled).toBe(false);
    await act(async () => validatedFinalize?.click());
    expect(harness.client.validateStatementImport).not.toHaveBeenCalled();
    expect(harness.client.finalizeStatementImport).toHaveBeenCalledOnce();
  });

  it("reloads the authoritative detail after validation returns a mutation result", async () => {
    harness.client.statementImport.mockResolvedValueOnce({ ...detail, state: "draft", version: 1 });
    await act(async () =>
      root.render(
        <BankingStatementImport
          importId={detail.id}
          onCancel={vi.fn()}
          onOpenImport={vi.fn()}
          onStartReconciliation={vi.fn()}
        />,
      ),
    );
    await settle();
    harness.client.statementImport.mockClear();
    const validate = [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Validate Statement",
    );
    await act(async () => validate?.click());
    await settle();

    expect(harness.client.validateStatementImport).toHaveBeenCalledWith(
      detail.id,
      { expected_version: 1 },
      "csrf-token",
      expect.stringMatching(/^web-bank-statement-validate-/),
    );
    expect(harness.client.statementImport).toHaveBeenCalledWith(detail.id);
    expect(container.textContent).toContain("Statement validated.");
  });

  it("saves native-bank mapping profiles and auditable row exclusions through guarded APIs", async () => {
    await act(async () =>
      root.render(
        <BankingStatementImport
          importId={detail.id}
          onCancel={vi.fn()}
          onOpenImport={vi.fn()}
          onStartReconciliation={vi.fn()}
        />,
      ),
    );
    await settle();

    const editMapping = [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Edit mapping",
    );
    await act(async () => editMapping?.click());
    change("Mapping date format", "dd-MM-yyyy");
    change("Header row", "2");
    change("Mapping profile name", "Bank A native export");
    const saveMapping = [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Save mapping",
    );
    await act(async () => saveMapping?.click());
    await settle();

    expect(harness.client.updateStatementImportMapping).toHaveBeenCalledWith(
      detail.id,
      expect.objectContaining({
        expected_version: 2,
        mapping: expect.objectContaining({ header_row: 2, date_format: "dd-MM-yyyy" }),
        save_profile: { name: "Bank A native export" },
      }),
      "csrf-token",
      expect.stringMatching(/^web-bank-statement-mapping-/),
    );

    const include = container.querySelector('[aria-label="Include row 2"]');
    if (!(include instanceof HTMLElement)) throw new Error("Missing row inclusion control");
    await act(async () => include.click());
    change("Exclusion reason row 2", "Not a company transaction");
    const apply = [...container.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Apply");
    await act(async () => apply?.click());
    await settle();

    expect(harness.client.updateStatementLine).toHaveBeenCalledWith(
      detail.id,
      "line-1",
      {
        expected_version: 1,
        inclusion_state: "excluded",
        exclusion_reason: "Not a company transaction",
        duplicate_disposition: "not_applicable",
      },
      "csrf-token",
      expect.stringMatching(/^web-bank-statement-line-/),
    );
  });

  it.each(["12-04-2026", ""])("shows the original invalid date %s so the mapping can be corrected", async (value) => {
    harness.client.statementImport.mockResolvedValue({
      ...detail,
      state: "draft",
      counts: { ...detail.counts, valid: 0, error: 1 },
      mapping_snapshot: {
        ...detail.mapping_snapshot,
        columns: { ...detail.mapping_snapshot.columns, date: " DATE " },
      },
      lines: [
        {
          ...detail.lines[0],
          transaction_date: null,
          raw_row: { Date: value },
          validation_state: "error",
          issues: [{ code: "DATE_INVALID", severity: "error", field: "date", message: "Invalid transaction date." }],
        },
      ],
    });
    await act(async () =>
      root.render(
        <BankingStatementImport
          importId={detail.id}
          onCancel={vi.fn()}
          onOpenImport={vi.fn()}
          onStartReconciliation={vi.fn()}
        />,
      ),
    );
    await settle();
    expect(container.textContent).toContain(`File value: ${value || "Blank"}`);
    const fixMapping = [...container.querySelectorAll("button")].find((button) => button.textContent === "Fix mapping");
    expect(fixMapping).toBeDefined();
    await act(async () => fixMapping?.click());
    expect(container.querySelector('[aria-label="Mapping date format"]')).not.toBeNull();
    expect(harness.client.updateStatementLine).not.toHaveBeenCalled();
    expect(
      [...container.querySelectorAll("button")].find((button) => button.textContent === "Finalize Statement")?.disabled,
    ).toBe(true);
  });

  it.each([true, false])("offers reconciliation on finalized imports when read access is %s", async (canRead) => {
    harness.session.user.permissions = ["banking.statement_import.read"];
    if (canRead) harness.session.user.permissions.push("banking.reconciliation.read");
    harness.client.statementImport.mockResolvedValue({
      ...detail,
      state: "finalized",
      counts: { ...detail.counts, finalized: 1 },
    });
    const onStartReconciliation = vi.fn();
    await act(async () =>
      root.render(
        <BankingStatementImport
          importId={detail.id}
          onCancel={vi.fn()}
          onOpenImport={vi.fn()}
          onStartReconciliation={onStartReconciliation}
        />,
      ),
    );
    await settle();

    expect(container.textContent).toContain("Statement ready for reconciliation");
    const buttons = [...container.querySelectorAll("button")];
    expect(buttons.some((button) => button.textContent === "Finalize Statement")).toBe(false);
    const open = buttons.find((button) => button.textContent === "Open Bank Reconciliation");
    if (canRead) {
      expect(open?.disabled).toBe(false);
      await act(async () => open?.click());
      expect(onStartReconciliation).toHaveBeenCalledWith({
        importId: detail.id,
        bankAccountId: detail.bank_account_id,
      });
    } else {
      expect(open).toBeUndefined();
      expect(onStartReconciliation).not.toHaveBeenCalled();
    }
    expect(harness.client.validateStatementImport).not.toHaveBeenCalled();
    expect(harness.client.finalizeStatementImport).not.toHaveBeenCalled();
  });

  it("keeps finalization unavailable when the authenticated user lacks that permission", async () => {
    harness.session.user.permissions = harness.session.user.permissions.filter(
      (permission) => permission !== "banking.statement_import.finalize",
    );
    await act(async () =>
      root.render(
        <BankingStatementImport
          importId={detail.id}
          onCancel={vi.fn()}
          onOpenImport={vi.fn()}
          onStartReconciliation={vi.fn()}
        />,
      ),
    );
    await settle();

    const finalize = [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Finalize Statement",
    );
    expect(finalize?.disabled).toBe(true);
  });
});
