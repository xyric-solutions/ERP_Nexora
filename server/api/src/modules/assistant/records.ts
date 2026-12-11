import {
  assetQuerySchema,
  bankAccountDirectoryQuerySchema,
  bankPaymentDirectoryQuerySchema,
  bankReceiptDirectoryQuerySchema,
  bankPaymentStateSchema,
  bankReceiptStateSchema,
  bankTransferDirectoryQuerySchema,
  bankRevaluationDirectoryQuerySchema,
  bankReconciliationDirectoryQuerySchema,
  bankReconciliationStateSchema,
  bankStatementImportDirectoryQuerySchema,
  bankStatementImportStateSchema,
  bankAccountStateSchema,
  budgetQuerySchema,
  customerMasterQuerySchema,
  financeNominalDirectoryQuerySchema,
  hrEmployeeDirectoryQuerySchema,
  hrEmployeeStatusSchema,
  inventoryDirectoryQuerySchema,
  journalDirectoryQuerySchema,
  journalStateSchema,
  manufacturingDirectoryQuerySchema,
  fleetDirectoryQuerySchema,
  productQuerySchema,
  purchaseQuerySchema,
  purchaseStateSchema,
  referenceMasterQuerySchema,
  salesQuerySchema,
  salesStateSchema,
  stockQuerySchema,
  taxQuerySchema,
  type PurchaseKind,
  type SalesKind,
} from "@nexora/contracts";
import { groupedAmount } from "./live-figures.js";
import type { AppDependencies } from "../../app.js";
import type { BankingActorContext } from "../banking/source-repository.js";
import type { AssetReportService } from "../fixed-assets/reports.js";
import type { BudgetReporting } from "../budget/reporting.js";
import type { SubledgerReports } from "../finance/subledger/reports.js";
import type { ConnectedReports } from "../finance/subledger/connected-reports.js";
import type { SourceCompanyClock } from "../shared/company-clock.js";
import type { Understanding } from "./intents/catalogue.js";
import type { AdvicePack } from "./insights/packs.js";
import type { ActionDefinition } from "./actions/definitions.js";
import type { ActionRequest } from "./actions/engine.js";
import type { AssistantAnswer } from "@nexora/contracts";
import {
  normalizeIdentifier,
  type DirectoryQuestion,
  type RecordField,
  type RecordQuestion,
  type RecordSource,
} from "./question.js";

export interface AssistantSources {
  sales?:
    | (Pick<
        NonNullable<AppDependencies["salesRepository"]>,
        "list" | "overdueInvoices" | "ordersInPeriod" | "unpaidInvoices" | "topCustomerSales" | "salesTotal"
      > &
        Partial<
          Pick<
            NonNullable<AppDependencies["salesRepository"]>,
            // Phase S (S4): sales questions (overview notices, open invoices and orders, recurring bills).
            | "assistantTotals"
            | "assistantDocumentTotals"
            | "overview"
            | "assistantOpenInvoices"
            | "assistantOpenOrders"
            | "assistantRecurringBills"
          >
        >)
    | undefined;
  purchases?:
    | (Pick<NonNullable<AppDependencies["procurementRepository"]>, "list" | "suppliers" | "count"> &
        Partial<
          Pick<
            NonNullable<AppDependencies["procurementRepository"]>,
            // P5: one document and its flow (received, billed, paid; pending approval for me).
            "countSuppliers" | "assistantTotals" | "get" | "flow"
          >
        >)
    | undefined;
  inventory?:
    | (Pick<
        NonNullable<AppDependencies["inventoryRepository"]>,
        "list" | "warehouses" | "belowLowStockLevel" | "count"
      > &
        /** Phase I (I3): stock transfers between warehouses. */
        Partial<Pick<NonNullable<AppDependencies["inventoryRepository"]>, "transfers">>)
    | undefined;
  stock?:
    | (Pick<NonNullable<AppDependencies["stockRepository"]>, "workspace" | "valuationSummary"> &
        /** Phase I (I4): stock movements by state, product or warehouse (an assistant-only read). */
        Partial<Pick<NonNullable<AppDependencies["stockRepository"]>, "assistantOperations">>)
    | undefined;
  banking?:
    | (Pick<NonNullable<AppDependencies["bankingRepository"]>, "listAccounts"> &
        Partial<Pick<NonNullable<AppDependencies["bankingRepository"]>, "assistantBalanceTotals">>)
    | undefined;
  payments?:
    | (Pick<NonNullable<AppDependencies["bankingPaymentRepository"]>, "list" | "count"> &
        Partial<Pick<NonNullable<AppDependencies["bankingPaymentRepository"]>, "assistantTotals">>)
    | undefined;
  receipts?:
    | (Pick<NonNullable<AppDependencies["bankingReceiptRepository"]>, "list" | "count"> &
        Partial<Pick<NonNullable<AppDependencies["bankingReceiptRepository"]>, "assistantTotals">>)
    | undefined;
  bankTransfers?:
    | (Pick<NonNullable<AppDependencies["bankingTransferRepository"]>, "list"> &
        Partial<Pick<NonNullable<AppDependencies["bankingTransferRepository"]>, "assistantTotals">>)
    | undefined;
  /** Phase B (U5): bank revaluations, read through their own repository. */
  bankRevaluations?: Pick<NonNullable<AppDependencies["bankingRevaluationRepository"]>, "list"> | undefined;
  /** Phase B (U6): bank reconciliations and statement imports, read through their own repositories. */
  bankReconciliations?:
    Pick<NonNullable<AppDependencies["bankingReconciliationRepository"]>, "list" | "get" | "setup"> | undefined;
  bankStatements?: Pick<NonNullable<AppDependencies["bankingStatementRepository"]>, "list" | "get"> | undefined;
  /** Phase H: HR reads; all optional beyond the directory, so a source without them simply answers less. */
  people?:
    | (Pick<NonNullable<AppDependencies["hrRepository"]>, "listEmployees"> &
        Partial<
          Pick<
            NonNullable<AppDependencies["hrRepository"]>,
            | "getDashboard"
            | "assistantHeadcount"
            | "assistantMovers"
            | "listEmployeeDrafts"
            | "assistantProposedSalary"
            | "listEmployeeHireRequests"
            // H7: who is absent, late or on leave on a day.
            | "listDailyAttendance"
            // H8: leave balances and leave requests waiting for a decision.
            | "listLeaveBalances"
            | "listLeaveRequests"
            // H9: a month's payroll run, totals by cost centre, payslips and loans.
            | "getPayrollRunWorkspace"
            | "assistantPayrollTotals"
            | "getPayslipWorkspace"
            | "getPayslipDetail"
            | "getPayrollWorkspace"
            // H10: open onboarding, probation reviews and exits.
            | "getLifecycleCaseWorkspace"
            // H11: read-only self-service, performance and learning answers.
            | "getSelfService"
            | "getPerformanceWorkspace"
            | "getLearning"
          >
        >)
    | undefined;
  subledger?:
    | (Pick<NonNullable<AppDependencies["subledgerRepository"]>, "customerMasters"> &
        Partial<
          Pick<
            NonNullable<AppDependencies["subledgerRepository"]>,
            // S5: customer receipts and credits not yet applied; S6: one customer's balance, ageing and statement.
            | "ageingTotals"
            | "assistantCustomerReceipts"
            | "assistantCustomerCredits"
            | "workspace"
            | "assistantReceiptOptions"
            | "assistantCustomerStatement"
            // P5: one supplier's payables account and statement.
            | "assistantSupplierAccount"
            | "assistantSupplierStatement"
            // Phase A (A5): offsets, revaluations and reversals.
            | "assistantOperations"
            // Test report 2026-12-10: who owes (or is owed) the most, and open bills with due dates.
            | "assistantPartyBalances"
            | "assistantOpenItems"
          >
        >)
    | undefined;
  manufacturing?:
    | (Pick<NonNullable<AppDependencies["manufacturingRepository"]>, "orders" | "plans" | "boms"> &
        /** Phase M (M1): a product's BOM, one order's progress, requirements and material balance. */
        Partial<
          Pick<
            NonNullable<AppDependencies["manufacturingRepository"]>,
            | "lookups"
            | "getBom"
            | "bomByProduct"
            | "getOrder"
            | "requirements"
            | "materialBalance"
            // Test report 2026-12-10: orders counted and their quantities totalled.
            | "assistantOrderTotals"
          >
        >)
    | undefined;
  fleet?:
    | (Pick<NonNullable<AppDependencies["fleetRepository"]>, "vehicles" | "drivers" | "fuel" | "maintenance"> &
        /** Phase FL (FL1): fuel efficiency (D18) and the tools kept in each vehicle. */
        Partial<
          Pick<NonNullable<AppDependencies["fleetRepository"]>, "assistantFuelTotals" | "fuelEfficiency" | "tools">
        >)
    | undefined;
  // Phase FA (FA1): one asset's detail (valuation, schedule, events) and the options naming its assignment.
  assets?:
    | (Pick<NonNullable<AppDependencies["fixedAssetsService"]>, "workspace"> &
        Partial<Pick<NonNullable<AppDependencies["fixedAssetsService"]>, "detail" | "repository">>)
    | undefined;
  // P6: the dashboard's refunds still owed by suppliers for returned assets. FA1: the in-service register and due lists.
  assetReports?:
    | (Pick<AssetReportService, "registerValue"> &
        Partial<Pick<AssetReportService, "dashboard" | "assistantRegister" | "assistantDue">>)
    | undefined;
  /** BU1: budget against actual, with commitments and availability (D16). */
  budgetReports?:
    (Pick<BudgetReporting, "spendAgainstAllocations"> & Partial<Pick<BudgetReporting, "report">>) | undefined;
  financeReports?: Pick<SubledgerReports, "financialPosition" | "run" | "fiscalYearContaining"> | undefined;
  /** Phase MD: the live Reports pages that read the API, run exactly as the pages run them. */
  connectedReports?: Pick<ConnectedReports, "run"> | undefined;
  /** Phase A (A1): the company's fiscal calendars and their periods (D17, "is December open"). */
  calendars?: Pick<NonNullable<AppDependencies["fiscalCalendarRepository"]>, "list" | "detail"> | undefined;
  /** Phase A (A1): the company's currencies and exchange rates. */
  currencies?:
    | Pick<
        NonNullable<AppDependencies["financeCurrencyRepository"]>,
        "listCompanyCurrencies" | "listCompanyCurrencyRates"
      >
    | undefined;
  /** BU1: a version's lines and the company's budget options (calendars, periods, approvers). */
  budget?:
    | (Pick<NonNullable<AppDependencies["budgetRepository"]>, "directory"> &
        Partial<Pick<NonNullable<AppDependencies["budgetRepository"]>, "detail" | "options">>)
    | undefined;
  tax?: Pick<NonNullable<AppDependencies["taxRepository"]>, "list"> | undefined;
  journals?:
    | (Pick<NonNullable<AppDependencies["financeJournalRepository"]>, "list" | "count"> &
        /** Phase A (A3): recurring journal templates and the drafts they made. */
        Partial<
          Pick<
            NonNullable<AppDependencies["financeJournalRepository"]>,
            // Test report 2026-12-10: journals counted and their debits totalled.
            "listRecurring" | "listOccurrences" | "assistantJournalTotals"
          >
        >)
    | undefined;
  nominals?: Pick<NonNullable<AppDependencies["financeNominalRepository"]>, "list"> | undefined;
  masters?: Pick<NonNullable<AppDependencies["referenceMasterRepository"]>, "list"> | undefined;
  /** The company's calendar (its own time zone); without it dates are UTC. */
  clock?: Pick<SourceCompanyClock, "read"> | undefined;
  /** Phase MD (5b-2): Security, read-only: roles, users and their roles, pending requests, the audit. */
  security?:
    | (Pick<
        NonNullable<AppDependencies["securityRepository"]>,
        "listRoles" | "listUsers" | "getUser" | "listApprovals" | "listAudit"
      > &
        /** New users asked for and not approved yet (an assistant-only read). */
        Partial<Pick<NonNullable<AppDependencies["securityRepository"]>, "assistantUserRequests">>)
    | undefined;
  /** Phase MD: the companies the signed-in user can work in. */
  companies?: Pick<NonNullable<AppDependencies["sessionCompanies"]>, "listAccessibleCompanies"> | undefined;
  /** Gemini reading of questions the rule-based grammar does not cover; without it they are not understood. */
  ai?: AssistantAi | undefined;
  /**
   * Creating and changing records, available only inside a stored conversation (the
   * action is collected over several messages). Without it such requests get guidance.
   */
  actions?: AssistantActions | undefined;
}

export interface AssistantActions {
  start(question: string, definitionId: string, request?: ActionRequest): Promise<AssistantAnswer>;
  /** Carries on with a record from its real state (F9): "continue BP-2026-00000012". */
  resume?(record: string, identifier: string): Promise<AssistantAnswer>;
}

export interface AssistantAi {
  understand(input: { question: string; prior: readonly string[]; today: string }): Promise<Understanding | undefined>;
  /** Guidance about Nexora from the knowledge base; undefined when no usable reply was produced. */
  help(input: { question: string; query?: string | undefined }): Promise<AssistantAnswer | undefined>;
  /** Recommendations written only from the pack's figures. */
  advise(input: { question: string; pack: AdvicePack }): Promise<AssistantAnswer>;
  /** Values the user stated in a request to create or change a record. */
  extract?(definition: ActionDefinition, question: string): Promise<ActionRequest | undefined>;
}

/** Today in the company's time zone, or the UTC date when no clock is available. */
export async function companyToday(sources: AssistantSources, actor: BankingActorContext, company: string) {
  return (await sources.clock?.read(actor, company))?.today ?? new Date().toISOString().slice(0, 10);
}

type Lookup = {
  company_id: string;
  search: string;
  limit: number;
  customer_id?: string;
  supplier_id?: string;
  createdByActor?: true;
  /** List-query parameters that apply a directory filter in SQL. */
  query?: Record<string, string>;
  /** Look up one record: the lower-case code or name, matched exactly in SQL (readers with `exact`). */
  exact?: string;
};
type Page = { cursor?: string; offset?: number };
/** `next_cursor`: null at the end of a cursor list; undefined for lists paged by offset. */
type Directory<T> = { items: T[]; total?: number; next_cursor?: string | null | undefined };
type Identity = { id: string; company_id?: string };
type Facts = Partial<Record<RecordField, string | null>>;
/** A number a record can be ranked by, with its currency (`money`) or unit. */
type Measure = { value: number; unit: string | null; money?: true };
type Measures = Partial<Record<RecordField, Measure>>;
type FoundRecord = {
  id: string;
  code: string;
  identifiers: readonly (string | null | undefined)[];
  facts: Facts;
  measures: Measures;
};
type RecordPage = { records: FoundRecord[]; complete: boolean; next?: Page; total?: number };
type DirectoryFilter = NonNullable<DirectoryQuestion["filter"]>;
/** Turns a directory filter into list-query parameters, when the list can apply it in SQL. */
/** A filter the list applies in SQL; `states` are every status its records can have, when known. */
type ListFilter = ((filter: DirectoryFilter) => Record<string, string> | undefined) & { states?: readonly string[] };
type RecordReader = {
  page: (
    sources: AssistantSources,
    actor: BankingActorContext,
    lookup: Lookup,
    page: Page,
  ) => Promise<RecordPage | undefined>;
  filter?: ListFilter | undefined;
  /** The list matches `Lookup.exact` in SQL, so a record lookup needs one small query. */
  exact?: boolean | undefined;
  /** How the list is sorted, in words ("by code"), when its order means something to the user. */
  order?: string | undefined;
  /** The exact number of records the lookup matches, ignoring paging; undefined when it cannot be counted. */
  count?:
    | ((sources: AssistantSources, actor: BankingActorContext, lookup: Lookup) => Promise<number | undefined>)
    | undefined;
};

/** A status filter the list applies in SQL through `key`, for the states it knows. */
function stateParameter(key: string, states: readonly string[]): ListFilter {
  const apply: ListFilter = (filter) => {
    if (filter.field !== "status" || !("value" in filter)) return undefined;
    const value = filter.value.replaceAll(" ", "_");
    // "Pending approval" is shown for both stored names.
    const pending = ["submitted", "pending_approval"];
    const state = (pending.includes(value) ? pending : [value]).find((candidate) => states.includes(candidate));
    return state ? { [key]: state } : undefined;
  };
  // The record's real states, so an impossible status is answered as such, never as zero (F5).
  return Object.assign(apply, { states });
}

/** Date filters the list applies in SQL, as [from, to] parameter names for each date field. */
function dateParameters(fields: Partial<Record<"date" | "created_date", readonly [string, string]>>): ListFilter {
  return (filter) => {
    if (!("from" in filter)) return undefined;
    const keys = fields[filter.field];
    return keys && { [keys[0]]: filter.from, [keys[1]]: filter.through };
  };
}

/** An exact-value filter (such as a department name) the list applies in SQL through `key`. */
function valueParameter(field: RecordField, key: string): ListFilter {
  return (filter) => (filter.field === field && "value" in filter ? { [key]: filter.value } : undefined);
}

function listFilters(...filters: ListFilter[]): ListFilter {
  const apply: ListFilter = (filter) =>
    filters.reduce<Record<string, string> | undefined>((found, next) => found ?? next(filter), undefined);
  const states = filters.find((filter) => filter.states)?.states;
  return states ? Object.assign(apply, { states }) : apply;
}

/** A copy of an object without the given keys (for strict query schemas). */
function omit<T extends object, K extends keyof T>(value: T, ...keys: K[]): Omit<T, K> {
  const copy = { ...value };
  for (const key of keys) delete copy[key];
  return copy;
}

/** The lookup as list-query fields, with any SQL filter parameters merged in. */
function listQuery<T extends object>(lookup: Lookup, extra: T) {
  return { ...omit(lookup, "query", "exact"), ...lookup.query, ...extra } as Lookup & T;
}

const statusLabels: Record<string, string> = { submitted: "Pending approval", pending_approval: "Pending approval" };
export function status(value: string) {
  return statusLabels[value] ?? value.replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase());
}

export function fact(label: string, value: string | null | undefined) {
  return value?.trim() ? label + ": " + value : null;
}

/** Ledger amounts carry 8 decimal places; zeros past the cents are dropped. */
export function money(value: string, currency: string) {
  return currency + " " + groupedAmount(value.replace(/^(-?\d+\.\d{2})0+$/, "$1"));
}

export function quantity(value: string, unit: string | null) {
  return unit ? value + " " + unit : value;
}

const amountOf = (value: string, currency: string): Measure => ({ value: Number(value), unit: currency, money: true });

function read<T extends Identity>(
  load: (
    sources: AssistantSources,
    actor: BankingActorContext,
    lookup: Lookup & Page,
    exact: string | undefined,
  ) => Promise<Directory<T> | undefined> | undefined,
  identifiers: (row: T) => [string, ...Array<string | null | undefined>],
  facts: (row: T) => Facts,
  options: {
    offset?: true;
    exact?: true;
    include?: (row: T) => boolean;
    filter?: ListFilter;
    order?: string;
    count?: (sources: AssistantSources, actor: BankingActorContext, lookup: Lookup) => Promise<number> | undefined;
    /** The numbers each record can be ranked by (see rankFields). */
    measures?: (row: T) => Measures;
  } = {},
): RecordReader {
  const page: RecordReader["page"] = async (sources, actor, lookup, page) => {
    const directory = await load(sources, actor, listQuery(lookup, page), lookup.exact);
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
        return {
          id: row.id,
          code: keys[0],
          identifiers: keys,
          facts: facts(row),
          measures: options.measures?.(row) ?? {},
        };
      });
    return {
      records,
      complete,
      ...(next ? { next } : {}),
      ...(total !== undefined && !options.include && companyRecords.length === items.length ? { total } : {}),
    };
  };
  const { count } = options;
  return {
    page,
    filter: options.filter,
    exact: options.exact,
    order: options.order,
    count: count && (async (sources, actor, lookup) => count(sources, actor, listQuery(lookup, {}))),
  };
}

const documentDates = dateParameters({
  date: ["document_date_from", "document_date_to"],
  created_date: ["created_from", "created_to"],
});
const postingDates = dateParameters({ date: ["posting_date_from", "posting_date_to"] });

function sale(kind: SalesKind, title: string) {
  return read(
    (s, a, q, exact) => s.sales?.list(a, salesQuerySchema.parse({ ...q, kind }), exact),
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
    {
      offset: true,
      exact: true,
      order: "newest document date first",
      filter: listFilters(stateParameter("state", salesStateSchema.options), documentDates),
      measures: (r) => ({ total: amountOf(r.total_amount, r.currency) }),
    },
  );
}

function purchase(kind: PurchaseKind, title: string) {
  return read(
    // One ordered page at a time (newest first), so a position in the list means something.
    (s, a, { offset, ...q }, exact) =>
      s.purchases?.list(a, purchaseQuerySchema.parse({ ...q, kind }), exact, { offset: offset ?? 0 }),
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
    {
      offset: true,
      exact: true,
      order: "newest document date first",
      filter: listFilters(stateParameter("state", purchaseStateSchema.options), documentDates),
      count: (s, a, q) => s.purchases?.count?.(a, purchaseQuerySchema.parse({ ...q, kind })),
      measures: (r) => ({ total: amountOf(r.total_amount, r.currency) }),
    },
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
    (s, a, q, exact) => s.subledger?.customerMasters(a, customerMasterQuerySchema.parse(q), exact),
    (r) => [r.code, r.name],
    (r) => ({
      record: r.name,
      name: fact("Name", r.name),
      status: fact("Status", status(r.status)),
      email: fact("Email", r.email),
      phone: fact("Phone", r.phone),
      currency: fact("Default currency", r.default_currency),
    }),
    {
      offset: true,
      exact: true,
      order: "by code, newest first",
      filter: stateParameter("status", ["active", "inactive"]),
    },
  ),
  supplier: read(
    (s, a, { offset, ...q }, exact) =>
      s.purchases?.suppliers(a, purchaseQuerySchema.parse(q), exact, { offset: offset ?? 0 }),
    (r) => [r.code, r.name],
    (r) => ({
      record: r.name,
      name: fact("Name", r.name),
      status: fact("Status", status(r.status)),
      email: fact("Email", r.email),
      phone: fact("Phone", r.phone),
      risk: fact("Risk status", status(r.risk_status)),
    }),
    {
      offset: true,
      exact: true,
      order: "by code",
      count: (s, a, q) => s.purchases?.countSuppliers?.(a, purchaseQuerySchema.parse(q)),
    },
  ),
  product: read(
    (s, a, q, exact) => s.inventory?.list(a, productQuerySchema.parse(q), exact),
    (r) => [r.code, r.name],
    (r) => ({
      record: r.name,
      name: fact("Name", r.name),
      status: fact("Status", status(r.status)),
      // A tracked product with no posted stock entries has nothing on hand.
      on_hand: fact(
        "On hand",
        !r.track_inventory
          ? null
          : r.on_hand_quantity !== null
            ? quantity(r.on_hand_quantity, r.unit)
            : quantity("0", r.unit) + " (no stock posted yet)",
      ),
      low_stock: fact("Low stock level", r.track_inventory ? quantity(r.low_stock_level, r.unit) : null),
      sale_price: fact("Sale price", money(r.sale_price, r.currency)),
      cost: fact("Cost", money(r.cost, r.currency)),
      currency: fact("Currency", r.currency),
    }),
    {
      exact: true,
      order: "by code",
      filter: stateParameter("status", ["active", "inactive"]),
      count: (s, a, q) => s.inventory?.count?.(a, productQuerySchema.parse(q)),
      measures: (r) => ({
        sale_price: amountOf(r.sale_price, r.currency),
        cost: amountOf(r.cost, r.currency),
        // Only tracked products have stock; one with no posted entries has none on hand.
        ...(r.track_inventory ? { on_hand: { value: Number(r.on_hand_quantity ?? 0), unit: r.unit } } : {}),
      }),
    },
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
    { order: "by code" },
  ),
  // Phase I (I3): a transfer's state is its Stock movement's (draft until it is sent to Stock).
  "stock-transfer": read(
    (s, a, q) => s.inventory?.transfers?.(a, inventoryDirectoryQuerySchema.omit({ status: true }).parse(q)),
    (r) => [r.code, r.reference],
    (r) => ({
      record: `${r.from_warehouse_name} to ${r.to_warehouse_name}`,
      status: fact("Status", status(r.state)),
      date: fact("Transfer date", r.transfer_date),
      reference: fact("Reference", r.reference),
      location: fact("From → to", `${r.from_warehouse_name} → ${r.to_warehouse_name}`),
      quantity: fact(
        "Products",
        r.lines
          .map((line) => `${line.product_code} ${line.product_name} × ${quantity(line.quantity, line.unit)}`)
          .join("; "),
      ),
    }),
    // The list can't filter by state in SQL: a status is matched on each transfer as it is read.
    { order: "by code" },
  ),
  "stock-movement": read(
    async (s, a, q) => {
      const result = await s.stock?.workspace(
        a,
        stockQuerySchema.parse({ ...q, as_of: await companyToday(s, a, q.company_id) }),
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
    {
      measures: (r) => ({ balance: amountOf(r.ledger_balance, r.currency) }),
      filter: listFilters(stateParameter("state", bankAccountStateSchema.options)),
    },
  ),
  "bank-payment": read(
    (s, a, q, exact) => s.payments?.list(a, bankPaymentDirectoryQuerySchema.parse(q), exact),
    (r) => [r.reference],
    (r) => ({ record: "Bank payment", ...bankTransaction(r) }),
    {
      exact: true,
      filter: listFilters(stateParameter("state", bankPaymentStateSchema.options), postingDates),
      count: (s, a, q) => s.payments?.count?.(a, bankPaymentDirectoryQuerySchema.parse(q)),
    },
  ),
  "bank-receipt": read(
    (s, a, { createdByActor, ...q }, exact) =>
      s.receipts?.list(
        a,
        bankReceiptDirectoryQuerySchema.parse(q),
        createdByActor ? "created-by-actor" : undefined,
        exact,
      ),
    (r) => [r.reference],
    (r) => ({ record: "Bank receipt", ...bankTransaction(r), payer: fact("Payer", r.payer_summary) }),
    {
      exact: true,
      filter: listFilters(stateParameter("state", bankReceiptStateSchema.options), postingDates),
      count: (s, a, { createdByActor, ...q }) =>
        s.receipts?.count?.(
          a,
          bankReceiptDirectoryQuerySchema.parse(q),
          createdByActor ? "created-by-actor" : undefined,
        ),
    },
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
  "bank-revaluation": read(
    (s, a, q) => s.bankRevaluations?.list(a, bankRevaluationDirectoryQuerySchema.parse(q)),
    (r) => [r.voucher_number, r.external_reference],
    (r) => ({
      record: `Bank revaluation of ${r.currency} balances`,
      status: fact("Status", status(r.state)),
      total: fact(
        "Unrealized gain or loss",
        r.direction === "none"
          ? "None"
          : `${r.direction === "gain" ? "Gain" : "Loss"} ${money(r.gain_loss_amount.replace(/^-/, ""), r.base_currency)}`,
      ),
      currency: fact("Currency", `${r.currency} at ${r.closing_rate} ${r.base_currency}`),
      date: fact("Revaluation date", r.revaluation_date),
    }),
  ),
  "bank-reconciliation": read(
    (s, a, q) => s.bankReconciliations?.list(a, bankReconciliationDirectoryQuerySchema.parse(q)),
    (r) => [r.statement_reference, r.bank_account_name],
    (r) => ({
      record: `Bank reconciliation of ${r.bank_account_name}`,
      status: fact("Status", status(r.state)),
      bank_account: fact("Bank account", r.bank_account_name),
      balance: fact("Closing statement balance", money(r.balances.closing_statement_balance, r.balances.currency)),
      total: fact("Difference", money(r.balances.difference, r.balances.currency)),
      date: fact("Statement date", r.statement_date),
    }),
    { filter: listFilters(stateParameter("state", bankReconciliationStateSchema.options)) },
  ),
  "bank-statement-import": read(
    (s, a, q) => s.bankStatements?.list(a, bankStatementImportDirectoryQuerySchema.parse(q)),
    (r) => [r.statement_reference, r.original_filename, r.bank_account_name],
    (r) => ({
      record: `Bank statement import for ${r.bank_account_name}`,
      status: fact("Status", status(r.state)),
      bank_account: fact("Bank account", r.bank_account_name),
      total: fact(
        "Lines",
        `${r.counts.total} (${r.counts.finalized} finalized, ${r.counts.error} with errors, ${r.counts.excluded} excluded)`,
      ),
      date: fact(
        "Statement dates",
        r.statement_date_from && r.statement_date_to ? `${r.statement_date_from} to ${r.statement_date_to}` : null,
      ),
    }),
    { filter: listFilters(stateParameter("state", bankStatementImportStateSchema.options)) },
  ),
  employee: read(
    // Registered employees (with a current company assignment) come with an exact total, a page at a time.
    async (s, a, { offset, ...q }) => {
      const directory = await s.people?.listEmployees(a, hrEmployeeDirectoryQuerySchema.parse(q), "registered", offset);
      return directory && { ...directory, next_cursor: null };
    },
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
    {
      offset: true,
      order: "by surname",
      filter: listFilters(
        stateParameter("status", hrEmployeeStatusSchema.options),
        valueParameter("department", "department"),
        valueParameter("branch", "branch"),
      ),
    },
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
    (s, a, { search, ...q }) => s.journals?.list(a, journalDirectoryQuerySchema.parse(q), search),
    (r) => [r.display_number, r.reference_number],
    (r) => ({
      record: r.source_label,
      status: fact("Status", status(r.state)),
      total: fact("Total debits", money(r.total, r.currency)),
      currency: fact("Currency", r.currency),
      date: fact("Journal date", r.journal_date),
      type: fact("Source", r.source_label),
    }),
    {
      filter: listFilters(
        stateParameter("state", journalStateSchema.options),
        dateParameters({ date: ["date_from", "date_to"] }),
      ),
      count: (s, a, q) => s.journals?.count?.(a, journalDirectoryQuerySchema.parse(omit(q, "search"))),
    },
  ),
  "expense-account": nominal(true),
  "nominal-account": nominal(false),
  project: referenceMaster("projects"),
  location: referenceMaster("locations"),
} satisfies Record<RecordSource, RecordReader>;
export const assistantRecordSources = Object.keys(readers) as RecordSource[];

const maxPages = 4;
/**
 * Directory questions on lists that cannot count or filter in SQL read on to the
 * end; this only bounds a runaway (5,000 records).
 */
const directoryPages = 50;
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
/** A ranked field in words, where its name is not already plain ("by sale price"). */
const rankLabels: Partial<Record<RecordField, string>> = {
  on_hand: "stock on hand",
  balance: "ledger balance",
};
const summarizeRecord = (record: FoundRecord) =>
  [record.facts.record, ...catalogFacts.map((field) => record.facts[field])].filter(Boolean).join(" · ");

function describeRecord(record: FoundRecord) {
  const heading = record.facts.record;
  return [
    heading,
    ...Object.entries(record.facts)
      .filter(([field]) => field !== "record" && field !== "name")
      // One record shown on its own says when it has no email or phone, rather than leaving it out.
      .map(
        ([field, value]) =>
          value ??
          (field === "email" || field === "phone"
            ? `${field === "email" ? "Email" : "Phone"}: not recorded`
            : undefined),
      ),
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
  pages = maxPages,
) {
  const records = new Map<string, FoundRecord>();
  let page: Page = {};
  // The list's total, as the first page reports it (later pages may report none).
  let total: number | undefined;
  for (let index = 0; index < pages; index++) {
    const result = await readers[source].page(sources, actor, lookup, page);
    if (!result) return undefined;
    if (!index) total = result.total;
    for (const record of result.records) records.set(record.id, record);
    if (result.complete || !result.next || stopAfter(records, result) || index === pages - 1)
      return { records: Array.from(records.values()), complete: result.complete, total };
    page = result.next;
  }
}

export async function readAssistantRecordCandidates(
  sources: AssistantSources,
  actor: BankingActorContext,
  company_id: string,
  intent: RecordQuestion,
) {
  // Lists that match exactly in SQL need one query for at most two rows: one is the
  // answer, two means the identifier is ambiguous. Others scan substring matches.
  const result = readers[intent.source].exact
    ? await scan(
        sources,
        actor,
        intent.source,
        { company_id, search: "", exact: intent.identifier, limit: 2 },
        () => false,
        1,
      )
    : await scan(
        sources,
        actor,
        intent.source,
        {
          company_id,
          search: /^[a-z0-9./_-]+$/.test(intent.identifier) ? intent.identifier.toUpperCase() : intent.identifier,
          limit: pageSize,
        },
        () => false,
      );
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
  const reader = readers[source];
  // Filters the list can apply in SQL are pushed down, so totals stay exact at any volume.
  const pushed = filter && !related ? reader.filter?.(filter) : undefined;
  // A status these records never have ("posted" sales orders) is said so, never counted as zero.
  const states = reader.filter?.states;
  if (filter && "value" in filter && filter.field === "status" && !pushed && states) return { impossible: states };
  if (pushed) lookup.query = pushed;
  const filteredInSql = !filter || related || pushed !== undefined;
  // Lists are counted too, so an answer can say how many there are in all.
  const counted = filteredInSql ? await reader.count?.(sources, actor, lookup) : undefined;
  const matches = (row: FoundRecord) => {
    if (filteredInSql) return true;
    const fact = row.facts[filter.field];
    if (!fact) return false;
    const value = normalizeIdentifier(fact.slice(fact.indexOf(": ") + 2));
    if ("from" in filter) return value >= filter.from && value <= filter.through;
    const expected = filter.field === "status" && filter.value === "submitted" ? "pending approval" : filter.value;
    return value === expected;
  };
  const { position, rank } = intent;
  // A position from the start reads only up to it; one from the end, or a ranking, reads the whole list.
  const needed = rank || position?.fromEnd ? Infinity : position ? position.start - 1 + position.count : limit;
  // A count that is known exactly needs only the first page for evidence; otherwise
  // the scan reads on until it is complete (bounded by directoryPages).
  const result = await scan(
    sources,
    actor,
    source,
    lookup,
    (records, page) =>
      action === "count"
        ? filteredInSql && (counted !== undefined || page.total !== undefined)
        : [...records.values()].filter(matches).length > needed,
    directoryPages,
  );
  if (!result) return undefined;
  let records = result.records.filter(matches);
  let count = counted ?? (filteredInSql ? result.total : undefined) ?? (result.complete ? records.length : undefined);
  if (action === "count" && count === undefined) return undefined;
  let order = reader.order;
  let ranking: { label: string; lowest: boolean; left: number } | undefined;
  if (rank) {
    // A ranking needs every record: one that was not read could be the top one.
    if (!result.complete) return undefined;
    const ranked = records.filter((row) => row.measures[rank.field] !== undefined);
    const label = rankLabels[rank.field] ?? rank.field.replaceAll("_", " ");
    // Amounts in different currencies cannot be compared without converting them.
    const currencies = [
      ...new Set(ranked.flatMap((row) => (row.measures[rank.field]!.money ? [row.measures[rank.field]!.unit!] : []))),
    ].sort();
    if (currencies.length > 1) return { currencies, label };
    const value = (row: FoundRecord) => row.measures[rank.field]!.value;
    // A stable sort: equal values keep the order Nexora lists them in.
    ranked.sort((a, b) => (rank.lowest ? value(a) - value(b) : value(b) - value(a)));
    ranking = { label, lowest: rank.lowest === true, left: records.length - ranked.length };
    records = ranked;
    count = ranked.length;
    order = `by ${label}, ${rank.lowest ? "lowest" : "highest"} first`;
  }
  if (position) {
    // Counting from the end needs the end of the list.
    const total = position.fromEnd ? (result.complete ? records.length : undefined) : count;
    if (position.fromEnd && total === undefined) return undefined;
    const end = position.fromEnd ? total! - position.start + 1 : position.start - 1 + position.count;
    const begin = Math.max(0, position.fromEnd ? end - position.count : position.start - 1);
    const picked = records.slice(begin, Math.max(begin, end));
    // Past the end of a list that was not read to the end: nothing can be said.
    if (!picked.length && !result.complete) return undefined;
    const asked = intent.fields;
    return {
      count: total,
      order,
      ...(ranking ? { ranking } : {}),
      hasMore: picked.length > limit,
      /** The 1-based place of the first record shown, counted from the start of the list. */
      first: begin + 1,
      records: picked.slice(0, limit).map((row) => {
        const values = asked?.map((field) => row.facts[field]);
        const detail = values
          ? values.every(Boolean)
            ? values.join(" · ")
            : ""
          : picked.length === 1
            ? describeRecord(row)
            : // A ranked row shows the value it was ranked by.
              rank && !catalogFacts.includes(rank.field)
              ? [row.facts.record, row.facts[rank.field]].filter(Boolean).join(" · ")
              : summarizeRecord(row);
        return { id: row.id, code: row.code, detail };
      }),
    };
  }
  return {
    count,
    order,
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
