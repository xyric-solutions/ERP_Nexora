// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { salesDetailSchema, salesDocumentInputSchema } from "@nexora/contracts";
import type { SearchableSelectProps } from "../../app/shared/ui/searchable-select";

const harness = vi.hoisted(() => ({
  api: { getSalesLookups: vi.fn(), createSalesDocument: vi.fn(), actOnSalesDocument: vi.fn() },
  session: {
    user: {
      id: "maker",
      display_name: "Super Admin",
      permissions: ["sales.document.read", "sales.document.create"],
    },
  },
  selects: new Map<string, SearchableSelectProps>(),
}));
vi.mock("@/lib/session/session-provider", () => ({
  useSession: () => ({ api: harness.api, session: harness.session, csrfToken: () => "csrf" }),
}));
vi.mock("@/shared/ui/searchable-select", async () => {
  const { SearchableSelectDouble } = await import("./searchable-select-double");
  return {
    SearchableSelect: (props: SearchableSelectProps) => {
      harness.selects.set(props.label, props);
      return <SearchableSelectDouble {...props} />;
    },
  };
});
import { PersistentSalesLookup } from "../../app/features/sales/components/persistent-sales-lookup";
import { PersistentSalesForm } from "../../app/features/sales/components/persistent-sales-form";
import { PersistentSalesRecord } from "../../app/features/sales/components/persistent-sales-record";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let container: HTMLDivElement, root: Root;
const choice = (id: string) => ({
  id,
  code: id,
  name: id,
  type: "approver",
  currency: null,
  price: null,
  unit: null,
  quantity: null,
  decimal_places: null,
  unit_id: null,
  tax_rate: null,
  financial_configuration: null,
});
beforeEach(() => {
  vi.useFakeTimers();
  harness.api.getSalesLookups.mockResolvedValue({ items: [choice("maker"), choice("reviewer")], total: 2 });
  harness.selects.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.clearAllMocks();
});
async function lookup(value = "", onChange = vi.fn()) {
  await act(async () =>
    root.render(
      <PersistentSalesLookup
        company="company"
        kind="approver"
        label="Approver"
        value={value}
        selectedLabel={value}
        onChange={onChange}
      />,
    ),
  );
  await act(async () => vi.advanceTimersByTimeAsync(150));
}
it("shows the creator's name and eligible reviewers without assigning independent self review", async () => {
  await lookup();
  expect(container.textContent).not.toContain("Choose another reviewer");
  expect(container.querySelector("p")).toBeNull();
  const options = harness.selects.get("Approver")!.options;
  expect(options).toContainEqual({ value: "", label: "Super Admin · Creator approval" });
  expect(options).toContainEqual({ value: "reviewer", label: "reviewer" });
  expect(options.some((option) => option.value === "maker")).toBe(false);
  expect(options.some((option) => option.value === "reviewer")).toBe(true);
});
it("clears the assigned reviewer for the creator-approval path", async () => {
  const onChange = vi.fn();
  await lookup("reviewer", onChange);
  await act(async () => harness.selects.get("Approver")!.onValueChange(""));
  expect(onChange).toHaveBeenCalledWith(null);
});
it("disables a stale self selection and refuses to reselect it", async () => {
  const onChange = vi.fn();
  await lookup("maker", onChange);
  expect(harness.selects.get("Approver")!.options.find((option) => option.value === "maker")?.disabled).toBe(true);
  await act(async () => harness.selects.get("Approver")!.onValueChange("maker"));
  expect(onChange).not.toHaveBeenCalled();
});
function draft(approver_id: string | null) {
  return salesDocumentInputSchema.parse({
    company_id: "company",
    kind: "quotation",
    customer_id: "customer",
    document_date: "2026-11-23",
    currency: "USD",
    project_id: "project",
    location_id: "location",
    approver_id,
    reference: "",
    notes: "",
    no_tax_reason: "No applicable governed tax",
    lines: [
      {
        product_id: null,
        unit_id: "each",
        description: "Other charge",
        quantity: "1",
        unit_price: "10",
        discount_amount: "0",
        tax_definition_id: null,
        dimensions: {},
      },
    ],
  });
}
it("explains stale self review before sending a save request", async () => {
  await act(async () =>
    root.render(
      <PersistentSalesForm
        company="company"
        kind="quotation"
        initial={draft("maker")}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
      />,
    ),
  );
  await act(async () =>
    container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Choose your name for Creator approval");
  expect(harness.api.createSalesDocument).not.toHaveBeenCalled();
});
it("sends an unassigned reviewer when saving through creator approval", async () => {
  harness.api.createSalesDocument.mockRejectedValue(new Error("Captured request"));
  await act(async () =>
    root.render(
      <PersistentSalesForm
        company="company"
        kind="quotation"
        initial={draft(null)}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
      />,
    ),
  );
  await act(async () =>
    container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(harness.api.createSalesDocument).toHaveBeenCalledWith(
    expect.objectContaining({ approver_id: null }),
    "csrf",
    expect.any(String),
  );
});

function detail(approver: string | null = null, state = "draft") {
  const input = draft(approver);
  return salesDetailSchema.parse({
    record: {
      ...input,
      id: "quotation",
      code: "QTN-001",
      version: 1,
      state,
      maker_id: "maker",
      maker_name: "Super Admin",
      approver_name: approver,
      customer_code: "CUS-001",
      customer_name: "Customer",
      project_name: "Project",
      location_name: "Location",
      warehouse_name: null,
      source_code: null,
      source_kind: null,
      recurring_customers: [],
      net_amount: "10",
      tax_amount: "0",
      total_amount: "10",
      decimal_places: 2,
      base_currency: "USD",
      exchange_rate_id: null,
      exchange_rate: "1",
      exchange_rate_date: null,
      readiness: [],
      created_at: "2026-12-03T00:00:00Z",
      updated_at: "2026-12-03T00:00:00Z",
      posting_state: "unprepared",
      stock_operation_id: null,
      financial_operation_id: null,
      subledger_item_id: null,
      outstanding: null,
      no_tax_reason: "",
      lines: [
        {
          ...input.lines[0],
          id: "line",
          product_code: null,
          product_name: null,
          product_version: null,
          product_type: "charge",
          track_inventory: false,
          invoice_policy: "ordered",
          unit: "Each",
          unit_snapshot: null,
          base_quantity: "1",
          fulfillment_source_id: null,
          fulfillment_source_line_id: null,
          net_amount: "10",
          tax_amount: "0",
          total_amount: "10",
          tax_snapshot: null,
          allocated_discount_amount: "0",
        },
      ],
    },
    events: [],
    linked: [],
  });
}
async function record(approver: string | null = null, state = "draft") {
  await act(async () =>
    root.render(
      <PersistentSalesRecord
        initial={detail(approver, state)}
        onNavigate={vi.fn()}
        onEdit={vi.fn()}
        onDerive={vi.fn()}
        onBack={vi.fn()}
      />,
    ),
  );
}
function button(label: string) {
  const found = [...container.querySelectorAll("button")].find((item) => item.textContent?.trim() === label);
  if (!found) throw new Error(`Missing button: ${label}`);
  return found;
}
it("approves an untaxed quotation with a standard audit note when the optional note is empty", async () => {
  harness.api.actOnSalesDocument.mockResolvedValue(detail(null, "approved"));
  await record();
  expect(button("Approve").disabled).toBe(false);
  expect(button("Cancel document").disabled).toBe(true);
  await act(async () => button("Approve").click());
  expect(harness.api.actOnSalesDocument).toHaveBeenCalledWith(
    "quotation",
    { company_id: "company", expected_version: 1, action: "approve", reason: "Approved quotation." },
    "csrf",
    expect.any(String),
  );
  expect(container.textContent).toContain("Approved");
});
it("submits to an independent reviewer without requiring an extra note", async () => {
  harness.api.actOnSalesDocument.mockResolvedValue(detail("reviewer", "submitted"));
  await record("reviewer");
  expect(container.textContent).toContain("Submit for approval");
  expect([...container.querySelectorAll("button")].some((item) => item.textContent === "Approve")).toBe(false);
  await act(async () => button("Submit for approval").click());
  expect(harness.api.actOnSalesDocument).toHaveBeenCalledWith(
    "quotation",
    expect.objectContaining({ action: "submit", reason: "Submitted for named reviewer approval." }),
    "csrf",
    expect.any(String),
  );
});
it("allows the assigned reviewer to approve without enabling rejection without a reason", async () => {
  harness.session.user.permissions.push("sales.document.approve");
  try {
    harness.api.actOnSalesDocument.mockResolvedValue(detail("maker", "approved"));
    const initial = detail("maker", "submitted");
    initial.record.maker_id = "other-maker";
    await act(async () =>
      root.render(
        <PersistentSalesRecord
          initial={initial}
          onNavigate={vi.fn()}
          onEdit={vi.fn()}
          onDerive={vi.fn()}
          onBack={vi.fn()}
        />,
      ),
    );
    expect(button("Approve").disabled).toBe(false);
    expect(button("Reject").disabled).toBe(true);
    await act(async () => button("Approve").click());
    expect(harness.api.actOnSalesDocument).toHaveBeenCalledWith(
      "quotation",
      expect.objectContaining({ action: "approve", reason: "Approved quotation." }),
      "csrf",
      expect.any(String),
    );
  } finally {
    harness.session.user.permissions.pop();
  }
});
