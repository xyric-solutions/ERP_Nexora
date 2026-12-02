import {
  assetQuerySchema,
  bankAccountDirectoryQuerySchema,
  bankPaymentDirectoryQuerySchema,
  bankReceiptDirectoryQuerySchema,
  bankTransferDirectoryQuerySchema,
  budgetQuerySchema,
  customerMasterQuerySchema,
  financeNominalDirectoryQuerySchema,
  hrEmployeeDirectoryQuerySchema,
  inventoryDirectoryQuerySchema,
  journalDirectoryQuerySchema,
  manufacturingDirectoryQuerySchema,
  fleetDirectoryQuerySchema,
  productQuerySchema,
  purchaseQuerySchema,
  referenceMasterQuerySchema,
  salesQuerySchema,
  stockQuerySchema,
  taxQuerySchema,
  type PurchaseKind,
  type SalesKind,
} from "@nexora/contracts";
import type { AppDependencies } from "../../app.js";
import type { BankingActorContext } from "../banking/source-repository.js";
import type { AssetReportService } from "../fixed-assets/reports.js";
import type { BudgetReporting } from "../budget/reporting.js";
import type { SubledgerReports } from "../finance/subledger/reports.js";
import {
  normalizeIdentifier,
  type DirectoryQuestion,
  type RecordField,
  type RecordQuestion,
  type RecordSource,
} from "./question.js";

export interface AssistantSources {
  sales?:
    | Pick<
        NonNullable<AppDependencies["salesRepository"]>,
        "list" | "overdueInvoices" | "ordersCreatedThisMonth" | "unpaidInvoices" | "topCustomerSales" | "salesTotal"
      >
    | undefined;
  purchases?: Pick<NonNullable<AppDependencies["procurementRepository"]>, "list" | "suppliers"> | undefined;
  inventory?:
    Pick<NonNullable<AppDependencies["inventoryRepository"]>, "list" | "warehouses" | "belowLowStockLevel"> | undefined;
  stock?: Pick<NonNullable<AppDependencies["stockRepository"]>, "workspace" | "valuationSummary"> | undefined;
  banking?: Pick<NonNullable<AppDependencies["bankingRepository"]>, "listAccounts"> | undefined;
  payments?: Pick<NonNullable<AppDependencies["bankingPaymentRepository"]>, "list"> | undefined;
  receipts?: Pick<NonNullable<AppDependencies["bankingReceiptRepository"]>, "list"> | undefined;
  bankTransfers?: Pick<NonNullable<AppDependencies["bankingTransferRepository"]>, "list"> | undefined;
  people?: Pick<NonNullable<AppDependencies["hrRepository"]>, "listEmployees"> | undefined;
  subledger?: Pick<NonNullable<AppDependencies["subledgerRepository"]>, "customerMasters"> | undefined;
  manufacturing?:
    Pick<NonNullable<AppDependencies["manufacturingRepository"]>, "orders" | "plans" | "boms"> | undefined;
  fleet?:
    Pick<NonNullable<AppDependencies["fleetRepository"]>, "vehicles" | "drivers" | "fuel" | "maintenance"> | undefined;
  assets?: Pick<NonNullable<AppDependencies["fixedAssetsService"]>, "workspace"> | undefined;
  assetReports?: Pick<AssetReportService, "registerValue"> | undefined;
  budgetReports?: Pick<BudgetReporting, "spendAgainstAllocations"> | undefined;
  financeReports?: Pick<SubledgerReports, "financialPosition" | "run" | "fiscalYearContaining"> | undefined;
  budget?: Pick<NonNullable<AppDependencies["budgetRepository"]>, "directory"> | undefined;
  tax?: Pick<NonNullable<AppDependencies["taxRepository"]>, "list"> | undefined;
  journals?: Pick<NonNullable<AppDependencies["financeJournalRepository"]>, "list"> | undefined;
  nominals?: Pick<NonNullable<AppDependencies["financeNominalRepository"]>, "list"> | undefined;
  masters?: Pick<NonNullable<AppDependencies["referenceMasterRepository"]>, "list"> | undefined;
}

type Lookup = {
  company_id: string;
  search: string;
  limit: number;
  customer_id?: string;
  supplier_id?: string;
  createdByActor?: true;
};
type Page = { cursor?: string; offset?: number };
type Directory<T> = { items: T[]; total?: number; next_cursor?: string | null };
type Identity = { id: string; company_id?: string };
type Facts = Partial<Record<RecordField, string | null>>;
type FoundRecord = { id: string; code: string; identifiers: readonly (string | null | undefined)[]; facts: Facts };
type RecordPage = { records: FoundRecord[]; complete: boolean; next?: Page; total?: number };
type RecordReader = (
  sources: AssistantSources,
  actor: BankingActorContext,
  lookup: Lookup,
  page: Page,
) => Promise<RecordPage | undefined>;

const statusLabels: Record<string, string> = { submitted: "Pending approval", pending_approval: "Pending approval" };
export function status(value: string) {
  return statusLabels[value] ?? value.replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase());
}

export function fact(label: string, value: string | null | undefined) {
  return value?.trim() ? label + ": " + value : null;
}

export function money(value: string, currency: string) {
  return currency + " " + value;
}

export function quantity(value: string, unit: string | null) {
  return unit ? value + " " + unit : value;
}

function read<T extends Identity>(
  load: (
    sources: AssistantSources,
    actor: BankingActorContext,
    lookup: Lookup & Page,
  ) => Promise<Directory<T> | undefined> | undefined,
  identifiers: (row: T) => [string, ...Array<string | null | undefined>],
  facts: (row: T) => Facts,
  options: { offset?: true; include?: (row: T) => boolean } = {},
): RecordReader {
  return async (sources, actor, lookup, page) => {
    const directory = await load(sources, actor, { ...lookup, ...page });
    if (!directory) return undefined;
    const { items, total, next_cursor } = directory;
    const end = (page.offset ?? 0) + items.length;
    const complete =
      typeof total === "number"
        ? end >= total && !next_cursor
        : next_cursor !== undefined
          ? next_cursor === null
          : items.length < lookup.limit;
    const next = next_cursor
      ? { cursor: next_cursor }
      : !complete && options.offset && items.length
        ? { offset: end }
        : undefined;
    const companyRecords = items.filter((row) => row.company_id === undefined || row.company_id === lookup.company_id);
    const records = companyRecords
      .filter((row) => !options.include || options.include(row))
      .map((row) => {
        const keys = identifiers(row);
        return { id: row.id, code: keys[0], identifiers: keys, facts: facts(row) };
      });
    return {
      records,
      complete,
      ...(next ? { next } : {}),
      ...(total !== undefined && !options.include && companyRecords.length === items.length ? { total } : {}),
    };
  };
}

function sale(kind: SalesKind, title: string) {
  return read(
    (s, a, q) => s.sales?.list(a, salesQuerySchema.parse({ ...q, kind })),
    (r) => [r.code],
    (r) => ({
      record: title,
      status: fact("Status", status(r.state)),
      total: fact("Total", money(r.total_amount, r.currency)),
      customer: fact("Customer", r.customer_name),
      currency: fact("Currency", r.currency),
      date: fact(
        kind === "order" ? "Order date" : kind === "invoice" ? "Invoice date" : "Document date",
        r.document_date,
      ),
      due_date: fact("Due date", r.due_date),
      created_date: fact("Created on (UTC)", r.created_at?.slice(0, 10)),
      updated_date: fact("Updated on (UTC)", r.updated_at?.slice(0, 10)),
      reference: fact("Reference", r.reference),
      source_document: fact("Source document reference", r.source_code),
      project: fact("Project", r.project_name),
      location: fact("Location", r.location_name),
    }),
    { offset: true },
  );
}

function purchase(kind: PurchaseKind, title: string) {
  return read(
    (s, a, q) => s.purchases?.list(a, purchaseQuerySchema.parse({ ...q, kind })),
    (r) => [r.code],
    (r) => ({
      record: title,
      status: fact("Status", status(r.state)),
      total: fact("Total", money(r.total_amount, r.currency)),
      supplier: fact("Supplier", r.supplier_name),
      currency: fact("Currency", r.currency),
      date: fact(kind === "order" ? "Order date" : "Document date", r.document_date),
      due_date: fact("Due date", r.due_date),
      created_date: fact("Created on (UTC)", r.created_at?.slice(0, 10)),
      updated_date: fact("Updated on (UTC)", r.updated_at?.slice(0, 10)),
      reference: fact("Reference", r.reference),
      source_document: fact("Source document reference", r.source_code),
    }),
  );
}

function bankTransaction(row: {
  state: string;
  total_amount: string;
  currency: string;
  posting_date: string;
  bank_account_name: string;
}) {
  return {
    status: fact("Status", status(row.state)),
    total: fact("Total", money(row.total_amount, row.currency)),
    currency: fact("Currency", row.currency),
    date: fact("Posting date", row.posting_date),
    bank_account: fact("Bank account", row.bank_account_name),
  };
}

function nominal(expensesOnly: boolean) {
  return read(
    (s, a, q) => s.nominals?.list(a, financeNominalDirectoryQuerySchema.parse(q)),
    (r) => [r.code, r.name],
    (r) => ({
      record: r.name,
      name: fact("Name", r.name),
      status: fact("Account status", status(r.account_status)),
      type: fact("Account type", status(r.type)),
      currency: fact("Currency", r.currency),
    }),
    { include: (row) => !expensesOnly || row.type === "expense" },
  );
}

function referenceMaster(kind: "projects" | "locations") {
  return read(
    (s, a, q) => s.masters?.list(a, kind, referenceMasterQuerySchema.parse(q)),
    (r) => [r.code, r.name],
    (r) => ({ record: r.name, name: fact("Name", r.name), status: fact("Status", status(r.status)) }),
  );
}

const readers = {
  "sales-order": sale("order", "Sales order"),
  "sales-invoice": sale("invoice", "Sales invoice"),
  quotation: sale("quotation", "Sales quotation"),
  "sales-delivery": sale("delivery", "Sales delivery"),
  "sales-return": sale("return", "Sales return"),
  "sales-credit": sale("credit", "Sales credit note"),
  "recurring-bill": sale("recurring", "Recurring bill"),
  "purchase-order": purchase("order", "Purchase order"),
  "purchase-request": purchase("request", "Purchase request"),
  "purchase-quotation": purchase("rfq", "Request for quotation"),
  "goods-receipt": purchase("receipt", "Goods receipt"),
  "supplier-bill": purchase("bill", "Supplier bill"),
  "supplier-payment": purchase("payment", "Supplier payment"),
  "multi-supplier-payment": purchase("multi_payment", "Multi-supplier payment"),
  customer: read(
    (s, a, q) => s.subledger?.customerMasters(a, customerMasterQuerySchema.parse(q)),
    (r) => [r.code, r.name],
    (r) => ({
      record: r.name,
      name: fact("Name", r.name),
      status: fact("Status", status(r.status)),
      email: fact("Email", r.email),
      phone: fact("Phone", r.phone),
      currency: fact("Default currency", r.default_currency),
    }),
    { offset: true },
  ),
  supplier: read(
    (s, a, q) => s.purchases?.suppliers(a, purchaseQuerySchema.parse(q)),
    (r) => [r.code, r.name],
    (r) => ({
      record: r.name,
      name: fact("Name", r.name),
      status: fact("Status", status(r.status)),
      email: fact("Email", r.email),
      phone: fact("Phone", r.phone),
      risk: fact("Risk status", status(r.risk_status)),
    }),
  ),
  product: read(
    (s, a, q) => s.inventory?.list(a, productQuerySchema.parse(q)),
    (r) => [r.code, r.name],
    (r) => ({
      record: r.name,
      name: fact("Name", r.name),
      status: fact("Status", status(r.status)),
      on_hand: fact(
        "On hand",
        r.track_inventory && r.on_hand_quantity !== null ? quantity(r.on_hand_quantity, r.unit) : null,
      ),
      low_stock: fact("Low stock level", r.track_inventory ? quantity(r.low_stock_level, r.unit) : null),
    }),
  ),
  warehouse: read(
    (s, a, q) => s.inventory?.warehouses(a, inventoryDirectoryQuerySchema.parse(q)),
    (r) => [r.code, r.name],
    (r) => ({
      record: r.name,
      name: fact("Name", r.name),
      status: fact("Status", status(r.status)),
      location: fact("Location", r.location_name),
    }),
  ),
  "stock-movement": read(
    async (s, a, q) => {
      const result = await s.stock?.workspace(
        a,
        stockQuerySchema.parse({ ...q, as_of: new Date().toISOString().slice(0, 10) }),
      );
      return result && { items: result.operations, total: result.total_operations };
    },
    (r) => [r.code],
    (r) => ({
      record: "Stock movement",
      status: fact("Status", status(r.state)),
      date: fact("Movement date", r.date),
      type: fact("Movement type", status(r.kind)),
    }),
    { offset: true },
  ),
  "bank-account": read(
    (s, a, q) => s.banking?.listAccounts(a, bankAccountDirectoryQuerySchema.parse(q)),
    (r) => [r.reference, r.account_name, r.ledger_account_code],
    (r) => ({
      record: r.account_name,
      name: fact("Name", r.account_name),
      status: fact("Status", status(r.state)),
      balance: fact("Ledger balance", money(r.ledger_balance, r.currency)),
      currency: fact("Currency", r.currency),
    }),
  ),
  "bank-payment": read(
    (s, a, q) => s.payments?.list(a, bankPaymentDirectoryQuerySchema.parse(q)),
    (r) => [r.reference],
    (r) => ({ record: "Bank payment", ...bankTransaction(r) }),
  ),
  "bank-receipt": read(
    (s, a, { createdByActor, ...q }) =>
      s.receipts?.list(a, bankReceiptDirectoryQuerySchema.parse(q), createdByActor ? "created-by-actor" : undefined),
    (r) => [r.reference],
    (r) => ({ record: "Bank receipt", ...bankTransaction(r), payer: fact("Payer", r.payer_summary) }),
  ),
  "bank-transfer": read(
    (s, a, q) => s.bankTransfers?.list(a, bankTransferDirectoryQuerySchema.parse(q)),
    (r) => [r.reference],
    (r) => ({
      record: "Bank transfer",
      status: fact("Status", status(r.state)),
      total: fact("Base total", money(r.base_total, r.base_currency)),
      currency: fact("Base currency", r.base_currency),
      date: fact("Posting date", r.posting_date),
    }),
  ),
  employee: read(
    (s, a, q) => s.people?.listEmployees(a, hrEmployeeDirectoryQuerySchema.parse(q)),
    (r) => [r.employee_number, r.display_name],
    (r) => ({
      record: r.display_name,
      name: fact("Name", r.display_name),
      status: fact("Status", status(r.status)),
      department: fact("Department", r.department),
      designation: fact("Designation", r.designation),
      date: fact("Joined on", r.joined_on),
      branch: fact("Branch", r.branch),
    }),
    { include: (row) => row.source !== "offer" },
  ),
  "manufacturing-order": read(
    (s, a, q) => s.manufacturing?.orders(a, manufacturingDirectoryQuerySchema.parse(q)),
    (r) => [r.code],
    (r) => ({
      record: "Manufacturing order",
      status: fact("Status", status(r.state)),
      product: fact("Product", r.product_name),
      quantity: fact("Order quantity", quantity(r.quantity, r.unit)),
      date: fact("Order date", r.order_date),
    }),
  ),
  "production-plan": read(
    (s, a, q) => s.manufacturing?.plans(a, manufacturingDirectoryQuerySchema.parse(q)),
    (r) => [r.code],
    (r) => ({
      record: "Production plan",
      status: fact("Status", status(r.state)),
      product: fact("Product", r.product_name),
      quantity: fact("Planned quantity", quantity(r.planned_quantity, r.unit)),
    }),
  ),
  "bill-of-materials": read(
    (s, a, q) => s.manufacturing?.boms(a, manufacturingDirectoryQuerySchema.parse(q)),
    (r) => [r.code, r.template_name],
    (r) => ({
      record: r.template_name || "Bill of materials",
      name: fact("Template name", r.template_name),
      product: fact("Product", r.product_name),
      quantity: fact("Output quantity", quantity(r.output_quantity, r.unit)),
    }),
  ),
  "fleet-vehicle": read(
    (s, a, q) => s.fleet?.vehicles(a, fleetDirectoryQuerySchema.parse(q)),
    (r) => [r.code, r.registration_no],
    (r) => ({
      record: r.make_model,
      name: fact("Make and model", r.make_model),
      status: fact("Status", status(r.status)),
      registration: fact("Registration", r.registration_no),
      driver: fact("Assigned driver", r.current_driver_name),
      odometer: fact("Current odometer (km)", r.current_odometer),
    }),
  ),
  "fleet-driver": read(
    (s, a, q) => s.fleet?.drivers(a, fleetDirectoryQuerySchema.parse(q)),
    (r) => [r.code, r.employee_name, r.employee_number],
    (r) => ({
      record: r.employee_name,
      name: fact("Name", r.employee_name),
      status: fact("Status", status(r.status)),
      designation: fact("Designation", r.designation),
      assigned_vehicle_registration: fact("Assigned vehicle registration", r.assigned_vehicle_registration),
    }),
  ),
  "fleet-fuel": read(
    (s, a, q) => s.fleet?.fuel(a, fleetDirectoryQuerySchema.parse(q)),
    (r) => [r.code],
    (r) => ({
      record: "Fleet fuel entry",
      total: fact("Recorded amount", r.amount),
      status: fact("Billing status", status(r.billing_status)),
      date: fact("Entry date", r.entry_date),
      supplier: fact("Supplier", r.supplier_name),
      quantity: fact("Fuel", quantity(r.litres, "L")),
      registration: fact("Vehicle registration", r.vehicle_registration),
    }),
  ),
  "fleet-maintenance": read(
    (s, a, q) => s.fleet?.maintenance(a, fleetDirectoryQuerySchema.parse(q)),
    (r) => [r.code],
    (r) => ({
      record: "Fleet maintenance entry",
      total: fact("Recorded total", r.total_amount),
      status: fact("Billing status", status(r.billing_status)),
      date: fact("Entry date", r.entry_date),
      supplier: fact("Supplier", r.supplier_name),
      registration: fact("Vehicle registration", r.vehicle_registration),
      description: fact("Work description", r.work_description),
    }),
  ),
  asset: read(
    async (s, a, q) => (await s.assets?.workspace(a, assetQuerySchema.parse(q)))?.assets,
    (r) => [r.code, r.details.name],
    (r) => ({
      record: r.details.name,
      name: fact("Name", r.details.name),
      status: fact("Status", status(r.status)),
      cost: fact("Acquisition cost", money(r.cost, r.base_currency)),
      currency: fact("Currency", r.base_currency),
      date: fact("Acquisition date", r.acquisition_date),
    }),
    { offset: true },
  ),
  "budget-version": read(
    async (s, a, q) => {
      const result = await s.budget?.directory(a, budgetQuerySchema.parse(q));
      return result && { items: result.versions, total: result.total };
    },
    (r) => [r.plan_code + " / " + r.name, r.name, r.plan_code],
    (r) => ({
      record: "Budget version " + r.number,
      name: fact("Name", r.name),
      status: fact("Status", status(r.state)),
      type: fact("Version type", status(r.kind)),
      currency: fact("Currency", r.currency),
      total: fact("Total", money(r.total, r.currency)),
    }),
    { offset: true },
  ),
  "tax-definition": read(
    (s, a, q) => s.tax?.list(a, taxQuerySchema.parse(q)),
    (r) => [r.code, r.name],
    (r) => ({
      record: r.name,
      name: fact("Name", r.name),
      status: fact("Status", status(r.status)),
      type: fact("Tax type", status(r.tax_type)),
      rate: fact("Defined rate", r.rate + "%"),
      date: fact("Effective date", r.effective_date),
    }),
    { offset: true },
  ),
  journal: read(
    (s, a, q) =>
      s.journals?.list(
        a,
        journalDirectoryQuerySchema.parse({ company_id: q.company_id, limit: q.limit, cursor: q.cursor }),
        q.search,
      ),
    (r) => [r.display_number, r.reference_number],
    (r) => ({
      record: r.source_label,
      status: fact("Status", status(r.state)),
      total: fact("Total debits", money(r.total, r.currency)),
      currency: fact("Currency", r.currency),
      date: fact("Journal date", r.journal_date),
      type: fact("Source", r.source_label),
    }),
  ),
  "expense-account": nominal(true),
  "nominal-account": nominal(false),
  project: referenceMaster("projects"),
  location: referenceMaster("locations"),
} satisfies Record<RecordSource, RecordReader>;
export const assistantRecordSources = Object.keys(readers) as RecordSource[];

const maxPages = 4;
const pageSize = 100;
const catalogFacts: readonly RecordField[] = [
  "status",
  "date",
  "customer",
  "supplier",
  "payer",
  "product",
  "total",
  "type",
];
const summarizeRecord = (record: FoundRecord) =>
  [record.facts.record, ...catalogFacts.map((field) => record.facts[field])].filter(Boolean).join(" · ");

function describeRecord(record: FoundRecord) {
  const heading = record.facts.record;
  return [
    heading,
    ...Object.entries(record.facts)
      .filter(([field]) => field !== "record" && field !== "name" && field !== "email" && field !== "phone")
      .map(([, value]) => value),
  ]
    .filter(Boolean)
    .join(" · ");
}

async function scan(
  sources: AssistantSources,
  actor: BankingActorContext,
  source: RecordSource,
  lookup: Lookup,
  stopAfter: (records: ReadonlyMap<string, FoundRecord>, page: RecordPage) => boolean,
) {
  const records = new Map<string, FoundRecord>();
  let page: Page = {};
  for (let index = 0; index < maxPages; index++) {
    const result = await readers[source](sources, actor, lookup, page);
    if (!result) return undefined;
    for (const record of result.records) records.set(record.id, record);
    if (result.complete || !result.next || stopAfter(records, result) || index === maxPages - 1)
      return {
        records: Array.from(records.values()),
        complete: result.complete,
        total: index ? undefined : result.total,
      };
    page = result.next;
  }
}

export async function readAssistantRecordCandidates(
  sources: AssistantSources,
  actor: BankingActorContext,
  company_id: string,
  intent: RecordQuestion,
) {
  const search = /^[a-z0-9./_-]+$/.test(intent.identifier) ? intent.identifier.toUpperCase() : intent.identifier;
  const result = await scan(sources, actor, intent.source, { company_id, search, limit: pageSize }, () => false);
  if (!result) return [];
  if (!result.complete) return null;
  const requested = [intent.field, ...(intent.additionalFields ?? [])];
  return result.records
    .filter((row) => row.identifiers.some((value) => value && normalizeIdentifier(value) === intent.identifier))
    .map((row) => {
      const values = requested.map((field) => row.facts[field]);
      const detail =
        intent.field === "record" ? describeRecord(row) : values.every(Boolean) ? values.join(" · ") : undefined;
      return { id: row.id, code: row.code, detail };
    });
}

export async function readAssistantRecord(
  sources: AssistantSources,
  actor: BankingActorContext,
  company_id: string,
  intent: RecordQuestion,
) {
  const candidates = await readAssistantRecordCandidates(sources, actor, company_id, intent);
  return candidates?.length === 1 ? candidates[0] : undefined;
}

export async function readAssistantDirectory(
  sources: AssistantSources,
  actor: BankingActorContext,
  company_id: string,
  intent: DirectoryQuestion,
  limit: number,
) {
  const { source, action, filter } = intent;
  const lookup: Lookup = { company_id, search: "", limit: pageSize };
  if (intent.createdByActor) lookup.createdByActor = true;
  let related = false;
  if (filter && "value" in filter && (filter.field === "customer" || filter.field === "supplier")) {
    const party = await readAssistantRecord(sources, actor, company_id, {
      kind: "record",
      source: filter.field,
      identifier: filter.value,
      field: "record",
    });
    if (!party) return undefined;
    const key = filter.field === "customer" ? "customer_id" : "supplier_id";
    lookup[key] = party.id;
    related = true;
  }
  const matches = (row: FoundRecord) => {
    if (!filter || related) return true;
    const fact = row.facts[filter.field];
    if (!fact) return false;
    const value = normalizeIdentifier(fact.slice(fact.indexOf(": ") + 2));
    if ("from" in filter) return value >= filter.from && value <= filter.through;
    const expected = filter.field === "status" && filter.value === "submitted" ? "pending approval" : filter.value;
    return value === expected;
  };
  const result = await scan(sources, actor, source, lookup, (records, page) =>
    action === "count"
      ? (!filter || related) && page.total !== undefined
      : [...records.values()].filter(matches).length > limit,
  );
  if (!result) return undefined;
  const records = result.records.filter(matches);
  const count = (!filter || related ? result.total : undefined) ?? (result.complete ? records.length : undefined);
  if (action === "count" && count === undefined) return undefined;
  return {
    count,
    hasMore: !result.complete || records.length > limit || (count !== undefined && count > limit),
    records: records.slice(0, limit).map((row) => {
      const detail =
        filter && !related
          ? [row.facts.record, row.facts[filter.field]].filter(Boolean).join(" · ")
          : summarizeRecord(row);
      return { id: row.id, code: row.code, detail };
    }),
  };
}
