"use client";
import { DraftDeleteButton } from "@/shared/ui/draft-delete-button";

import { NativeSelect } from "@/components/ui/native-select";
import { TransactionCurrencyField } from "@/shared/ui/transaction-currency-field";
import type { BankReceiptMethod } from "@nexora/contracts";
import { receiptMethodLabels } from "@/shared/constants/receipt-methods";
import { Table as NativeTable } from "@/components/ui/table";
import {
  cloneElement,
  useCallback,
  useEffect,
  useLayoutEffect,
  useId,
  useRef,
  useState,
  type ReactElement,
} from "react";
import {
  decimal,
  decimalText,
  purchaseTotals,
  financialPaymentSchedule,
  type TaxDefinition,
  type SubledgerRequest,
  type SubledgerOperation,
  type SubledgerPolicyInput,
  type SubledgerReport,
  type SubledgerWorkspace,
  type SubledgerSupplierDirectory,
} from "@nexora/contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { CustomerReceiptForm } from "../components/customer-receipt-form";
import { PartyFinancialSetup } from "../components/party-financial-setup";
import { Checkbox } from "@/components/ui/checkbox";
import { useSession } from "@/lib/session/session-provider";
import { ApiError } from "@/lib/api/generated";
import { WorkTable, workSelectClass } from "@/shared/ui/work-table";
import { WorkForm } from "@/shared/ui/work-form";
import { LabeledField } from "@/shared/ui/labeled-field";
import { ProfileFormFooter, ProfileFormHeader } from "@/shared/ui/profile-form";
import { useActionFeedback } from "@/shared/ui/action-feedback";
import { reportCsvCell, downloadReportCsv } from "@/features/reports/model/connected-report-export";

type Tab = "balances" | "documents" | "settlement" | "revaluation" | "reports" | "setup";
type Side = "receivable" | "payable";
const titles: Record<Tab, string> = {
  balances: "Currency balances",
  documents: "Invoices & credits",
  settlement: "Receipts & payments",
  revaluation: "Outstanding balance valuation",
  reports: "Statements & financial reports",
  setup: "Accounting setup",
};
const policyRoles = [
  "receivable",
  "payable",
  "revenue",
  "expense",
  "realized_gain",
  "realized_loss",
  "unrealized_gain",
  "unrealized_loss",
] as const;
function today() {
  const date = new Date();
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
function queryString(value: Record<string, string | number | undefined>) {
  const params = new URLSearchParams();
  Object.entries(value).forEach(([key, item]) => {
    if (item !== undefined && item !== "") params.set(key, String(item));
  });
  return `?${params}`;
}
function Field({ label, children }: { label: string; children: ReactElement<{ id?: string }> }) {
  const id = useId();
  return (
    <div className="grid min-w-0 gap-1.5 text-sm">
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      {cloneElement(children, { id })}
    </div>
  );
}
function Money({ currency, value }: { currency: string; value: string }) {
  const [integer = "0", fraction] = value.split(".");
  const formatted = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return (
    <span className="whitespace-nowrap font-mono text-xs tabular-nums">
      {currency} {formatted}
      {fraction !== undefined ? `.${fraction}` : ""}
    </span>
  );
}

type WorkspaceProps = {
  operational?: boolean;
  embedded?: boolean;
  focusedReceipt?: boolean;
  initialReceiptFormOpen?: boolean;
  initialTab?: Tab;
  initialSide?: Side;
  initialReport?: SubledgerReport["report"];
  sourceDocumentId?: string;
  salesDocumentId?: string;
  initialPartyId?: string;
  initialCurrency?: string;
  initialReference?: string;
  initialDimensions?: Record<string, string>;
  onOpenCustomerForm?: () => void;
  onCloseCustomerForm?: () => void;
};

export function MultiCurrencyWorkspace(props: WorkspaceProps) {
  const { activeCompany } = useSession();
  return (
    <CompanyCurrencyWorkspace
      key={`${activeCompany?.id}:${props.initialSide}:${props.initialTab}:${props.initialReport}:${props.sourceDocumentId}:${props.salesDocumentId}:${props.initialPartyId}:${props.focusedReceipt}:${props.initialReceiptFormOpen}`}
      {...props}
    />
  );
}

function CompanyCurrencyWorkspace({
  operational = false,
  embedded = false,
  focusedReceipt = false,
  initialReceiptFormOpen = false,
  initialTab = "balances",
  initialSide = "receivable",
  initialReport = "statement",
  sourceDocumentId,
  salesDocumentId,
  initialPartyId,
  initialCurrency,
  initialReference,
  initialDimensions,
  onOpenCustomerForm,
  onCloseCustomerForm,
}: WorkspaceProps) {
  const { api, activeCompany, session, csrfToken } = useSession();
  const notify = useActionFeedback();
  const [tab, setTab] = useState<Tab>(initialTab),
    [side, setSide] = useState<Side>(initialSide);
  const [asOf, setAsOf] = useState(today),
    [partyId, setPartyId] = useState(initialPartyId ?? ""),
    [currency, setCurrency] = useState(initialCurrency ?? "");
  const [loaded, setLoaded] = useState<{ scope: string; value: SubledgerWorkspace } | null>(null),
    [report, setReport] = useState<SubledgerReport | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [message, setMessage] = useState("");
  const [dimensions, setDimensions] = useState<Record<string, string>>(initialDimensions ?? {});
  const [debitNote, setDebitNote] = useState(false);
  const [offset, setOffset] = useState(0),
    [reportKind, setReportKind] = useState(initialReport),
    [presentation, setPresentation] = useState(""),
    [reportFrom, setReportFrom] = useState("");
  const [operationDate, setOperationDate] = useState(today),
    [dueDate, setDueDate] = useState(today),
    [reference, setReference] = useState(initialReference ?? ""),
    [reason, setReason] = useState("");
  const [kind, setKind] = useState<"invoice" | "credit_note" | "advance">("invoice"),
    [documentAmount, setDocumentAmount] = useState(""),
    [taxAmount, setTaxAmount] = useState("0"),
    [taxAccount, setTaxAccount] = useState("");
  const [settlementTax, setSettlementTax] = useState(""),
    [taxDefinition, setTaxDefinition] = useState(""),
    [taxDefinitions, setTaxDefinitions] = useState<TaxDefinition[]>([]),
    [taxSearch, setTaxSearch] = useState("");
  useEffect(() => {
    let cancelled = false;
    if (!activeCompany || !session?.user.permissions.includes("finance.tax.read")) return;
    const timer = setTimeout(
      () =>
        api
          .getTaxes(
            queryString({
              company_id: activeCompany!.id,
              status: "active",
              module: side === "receivable" ? "sales" : "purchases",
              party: side === "receivable" ? "customer" : "supplier",
              as_of: operationDate,
              search: taxSearch,
              limit: 100,
            }),
          )
          .then((value) => {
            if (!cancelled) setTaxDefinitions(value.items);
          })
          .catch(() => {
            if (!cancelled) setTaxDefinitions([]);
          }),
      150,
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [api, activeCompany, session, side, taxSearch, operationDate]);
  function companyTaxContext() {
    return !!activeCompany && !!session?.user.permissions.includes("finance.tax.read");
  }
  const [receiptFormOpen, setReceiptFormOpen] = useState(initialReceiptFormOpen || !!salesDocumentId);
  const [receiptMethod, setReceiptMethod] = useState<BankReceiptMethod | "">("");
  const receiptRequest = useRef<{ body: string; key: string } | null>(null);
  const [bankId, setBankId] = useState(""),
    [paymentAmount, setPaymentAmount] = useState("");
  const [bankFee, setBankFee] = useState("0"),
    [dealRate, setDealRate] = useState(""),
    [dealReference, setDealReference] = useState(""),
    [monetary, setMonetary] = useState(true),
    [allocations, setAllocations] = useState<Record<string, string>>({});
  const [customerCurrency, setCustomerCurrency] = useState<string>();
  const [partyName, setPartyName] = useState(""),
    [advanceAccount, setAdvanceAccount] = useState(""),
    [documentCounterAccount, setDocumentCounterAccount] = useState(""),
    [originalItemId, setOriginalItemId] = useState(""),
    [sourceSupplier, setSourceSupplier] = useState(""),
    [sourceBill, setSourceBill] = useState("");
  const [sourceGovernedTax, setSourceGovernedTax] = useState(false);
  const [policyValues, setPolicyValues] = useState<Record<string, string>>({});
  const [supplierSearch, setSupplierSearch] = useState("");
  const [supplierMasters, setSupplierMasters] = useState<SubledgerSupplierDirectory>({ items: [], total: 0 });
  const [supplierLoading, setSupplierLoading] = useState(false);
  const permissions = new Set(session?.user.permissions ?? []);
  const canRead = permissions.has("finance.subledger.read"),
    canManage = permissions.has("finance.subledger.manage"),
    canApprove = permissions.has("finance.subledger.approve"),
    canPost = permissions.has("finance.subledger.post"),
    canReport = permissions.has("finance.subledger.report");
  const company = activeCompany?.id;
  useEffect(() => {
    if (!company || !canRead || tab !== "setup" || side !== "payable") return;
    let cancelled = false;
    const timer = setTimeout(() => {
      setSupplierLoading(true);
      api
        .getSubledgerSupplierMasters(queryString({ company_id: company, search: supplierSearch, limit: 20 }))
        .then((value) => {
          if (!cancelled) setSupplierMasters(value);
        })
        .catch((caught: unknown) => {
          if (!cancelled) {
            setSupplierMasters({ items: [], total: 0 });
            setError(caught instanceof Error ? caught.message : "Supplier masters could not be loaded.");
          }
        })
        .finally(() => {
          if (!cancelled) setSupplierLoading(false);
        });
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [api, company, canRead, tab, side, supplierSearch]);
  const preparedSource = useRef("");
  const currentScope = useRef("");
  const scopeKey = queryString({
    company_id: company,
    as_of: asOf,
    side,
    party_id: partyId,
    currency,
    source_document_id: sourceDocumentId,
    sales_document_id: salesDocumentId,
    offset,
    limit: 50,
  });
  const currentReportScope = useRef("");
  const reportScopeKey = JSON.stringify([company, asOf, side, partyId, currency, reportKind, presentation, reportFrom]);
  const data = loaded?.scope === scopeKey ? loaded.value : null;
  const selectedBank = data?.banks.find((bank) => bank.id === bankId);
  const paymentCurrency = selectedBank?.currency ?? "";
  const financialTerms = data?.parties.find((p) => p.id === partyId)?.financial_configuration;
  let reviewedDueDate = dueDate;
  let reviewedDueDateInvalid = false;
  if (kind === "invoice" && !sourceBill && financialTerms?.payment_term && operationDate) {
    try {
      reviewedDueDate = financialPaymentSchedule(operationDate, financialTerms.payment_term, "0", 0).at(-1)!.due_date;
    } catch {
      reviewedDueDate = "";
      reviewedDueDateInvalid = true;
    }
  }
  function selectBank(id: string) {
    setBankId(id);
    setPaymentAmount("");
    setBankFee("0");
    setDealRate("");
    setDealReference("");
    if (kind === "advance") setDocumentAmount("");
  }
  useLayoutEffect(() => {
    currentScope.current = scopeKey;
    currentReportScope.current = reportScopeKey;
  }, [scopeKey, reportScopeKey]);
  const explain = (caught: unknown) =>
    caught instanceof ApiError
      ? `${caught.message}${caught.correlationId ? ` Reference ${caught.correlationId}` : ""}`
      : caught instanceof Error
        ? caught.message
        : "The financial request failed. Refresh before retrying.";

  const load = useCallback(async () => {
    if (!company || !canRead) return;
    const scope = queryString({
      company_id: company,
      as_of: asOf,
      side,
      party_id: partyId,
      currency,
      source_document_id: sourceDocumentId,
      sales_document_id: salesDocumentId,
      offset,
      limit: 50,
    });
    const result = await api.getSubledgerWorkspace(scope);
    if (currentScope.current !== scope) return;
    setLoaded({ scope, value: result });
    setPolicyValues(
      Object.fromEntries(
        policyRoles.map((role) => [`${role}_account_id`, result.policy?.[`${role}_account_id`] ?? ""]),
      ),
    );
  }, [api, company, canRead, asOf, side, partyId, currency, offset, sourceDocumentId, salesDocumentId]);
  useEffect(() => {
    let cancelled = false;
    if (!company || !canRead) return;
    api
      .getSubledgerWorkspace(
        queryString({
          company_id: company,
          as_of: asOf,
          side,
          party_id: partyId,
          currency,
          source_document_id: sourceDocumentId,
          sales_document_id: salesDocumentId,
          offset,
          limit: 50,
        }),
      )
      .then((result) => {
        if (!cancelled) {
          setError("");
          setLoaded({
            scope: queryString({
              company_id: company,
              as_of: asOf,
              side,
              party_id: partyId,
              currency,
              source_document_id: sourceDocumentId,
              sales_document_id: salesDocumentId,
              offset,
              limit: 50,
            }),
            value: result,
          });
          setPolicyValues(
            Object.fromEntries(
              policyRoles.map((role) => [`${role}_account_id`, result.policy?.[`${role}_account_id`] ?? ""]),
            ),
          );
        }
      })
      .catch((caught) => {
        if (!cancelled) setError(explain(caught));
      });
    return () => {
      cancelled = true;
    };
  }, [api, company, canRead, asOf, side, partyId, currency, offset, sourceDocumentId, salesDocumentId]);
  useEffect(() => {
    if (!company || !sourceDocumentId || !canManage || preparedSource.current === `${company}:${sourceDocumentId}`)
      return;
    let cancelled = false;
    void (async () => {
      const [bill, current] = await Promise.all([
        api.getPurchaseDocument(sourceDocumentId, company),
        api.getSubledgerWorkspace(
          queryString({ company_id: company, as_of: today(), source_document_id: sourceDocumentId, limit: 50 }),
        ),
      ]);
      const linked =
        current.operations.find((operation) => operation.id === bill.finance_operation_id) ??
        current.operations.find(
          (operation) => "source_document_id" in operation.input && operation.input.source_document_id === bill.id,
        );
      if (linked) {
        if (cancelled) return;
        preparedSource.current = `${company}:${sourceDocumentId}`;
        setSide("payable");
        setTab("documents");
        setMessage(`Open ${linked.code} in the financial operations below for independent review and posting.`);
        return;
      }
      if (bill.kind === "payment" || bill.kind === "multi_payment")
        throw new Error("Prepare this instruction's source-linked accounting from its Purchase detail first.");
      if (bill.kind !== "bill" || bill.state !== "approved" || !bill.supplier_id || !bill.supplier_name)
        throw new Error("Select an approved bill with an active supplier.");
      const existing = current.parties.find((party) => party.source_supplier_id === bill.supplier_id);
      if (!existing)
        throw new Error(
          "Link this existing supplier in Accounting setup before preparing the bill. Opening a bill does not create a financial account.",
        );
      const party = existing;
      const scale = current.currencies.find((item) => item.code === bill.currency)?.decimal_places;
      if (scale === undefined) throw new Error("Activate the bill's currency for this company first.");
      // Purchase totals round each line's net to its two-decimal source precision.
      const netAtStorageScale = decimal(purchaseTotals(bill.lines, bill).net, 8);
      const grossAtStorageScale = decimal(bill.total_amount, 8);
      const currencyUnit = 10n ** BigInt(8 - scale);
      if (grossAtStorageScale % currencyUnit !== 0n || netAtStorageScale % currencyUnit !== 0n)
        throw new Error(
          "The source bill exceeds the currency's supported precision. Correct the source bill before posting.",
        );
      const gross = grossAtStorageScale / currencyUnit;
      const net = netAtStorageScale / currencyUnit;
      if (cancelled) return;
      preparedSource.current = `${company}:${sourceDocumentId}`;
      setSide("payable");
      setTab("documents");
      setPartyId(party.id);
      setCurrency(bill.currency);
      const governedBill =
        bill.lines.some((line) => line.tax_definition_id) ||
        !!bill.additional_charges?.some((charge) => charge.tax_definition_id);
      setSourceGovernedTax(governedBill);
      setDocumentAmount(decimalText(governedBill ? net : gross, scale));
      setTaxAmount(decimalText(gross > net ? gross - net : 0n, scale));
      setOperationDate(bill.bill_date ?? bill.document_date);
      setDueDate(bill.due_date ?? bill.document_date);
      setSourceBill(bill.id);
      setReference(bill.reference || bill.code);
      setReason(`Recognize approved supplier bill ${bill.code}`);
      setMessage(
        "Approved bill loaded. Select any required tax account, then save for independent financial approval.",
      );
    })().catch((caught) => {
      if (!cancelled) {
        preparedSource.current = "";
        setError(explain(caught));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [api, company, sourceDocumentId, canManage]);

  async function perform<T>(work: () => Promise<T>, success: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await work();
      await load();
      setMessage(success);
      setAllocations({});
      return result;
    } catch (caught) {
      setError(explain(caught));
    } finally {
      setBusy(false);
    }
  }
  async function runReport(nextOffset = offset) {
    if (!company || busy) return;
    const scope = currentReportScope.current;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await api.getSubledgerReport(
        queryString({
          company_id: company,
          as_of: asOf,
          from: reportFrom,
          ...(["statement", "fx"].includes(reportKind) ? { side, party_id: partyId, currency } : {}),
          report: reportKind,
          presentation_currency: presentation,
          offset: nextOffset,
          limit: 50,
        }),
      );
      if (scope !== currentReportScope.current) return;
      setReport(result);
      setOffset(nextOffset);
      setMessage("Report refreshed from posted records.");
    } catch (caught) {
      if (scope === currentReportScope.current) setError(explain(caught));
    } finally {
      setBusy(false);
    }
  }
  async function exportPostedReport(balances: boolean) {
    if (!company || busy || !data || (!balances && !report)) return;
    const scope = balances ? currentScope.current : currentReportScope.current;
    const total = balances ? data.total_balances : report!.total_rows;
    setBusy(true);
    setError("");
    try {
      if (total > 100000) throw new Error("Narrow the filters to 100,000 rows or fewer before exporting.");
      const records: Record<string, string>[] = [];
      for (let start = 0; start < Math.max(1, total); start += 100) {
        if (balances) {
          const result = await api.getSubledgerWorkspace(
            queryString({
              company_id: company,
              as_of: asOf,
              side,
              party_id: partyId,
              currency,
              offset: start,
              limit: 100,
            }),
          );
          if (
            result.total_balances !== total ||
            result.carrying_total !== data.carrying_total ||
            currentScope.current !== scope
          )
            throw new Error("Balance evidence changed during export. Reopen the report and try again.");
          records.push(
            ...result.balances.map((row) =>
              Object.fromEntries(Object.entries(row).map(([key, value]) => [key, String(value)])),
            ),
          );
        } else {
          const result = await api.getSubledgerReport(
            queryString({
              company_id: company,
              as_of: asOf,
              from: reportFrom,
              ...(["statement", "fx"].includes(reportKind) ? { side, party_id: partyId, currency } : {}),
              report: reportKind,
              presentation_currency: presentation,
              offset: start,
              limit: 100,
            }),
          );
          if (
            result.total_rows !== total ||
            result.debit !== report!.debit ||
            result.credit !== report!.credit ||
            result.balance !== report!.balance ||
            currentReportScope.current !== scope
          )
            throw new Error("Posted evidence changed during export. Run the report again before exporting.");
          records.push(
            ...result.rows.map((row) =>
              Object.fromEntries(Object.entries(row).map(([key, value]) => [key, value === null ? "" : String(value)])),
            ),
          );
        }
      }
      const columns = balances
        ? [
            "party_name",
            "side",
            "currency",
            "base_currency",
            "outstanding",
            "carrying",
            "unrealized",
            "current",
            "days_1_30",
            "days_31_60",
            "days_61_90",
            "days_over_90",
          ]
        : [
            "date",
            "code",
            "name",
            "type",
            "currency",
            "original",
            "debit",
            "credit",
            "balance",
            "presentation_balance",
            "rate",
            "journal_id",
          ];
      const lines = [
        [
          balances ? "Posted payables/receivables ageing" : reportKind,
          `As of ${asOf}`,
          `From ${reportFrom || "Report default"}`,
        ],
        [
          `Company ${company}`,
          `Side ${side}`,
          `Party ${partyId || "All"}`,
          `Currency ${currency || "All original currencies"}`,
        ],
        columns,
        ...records.map((row) => columns.map((key) => row[key] ?? "")),
        [],
        balances
          ? ["Full-filter functional carrying", data.base_currency, data.carrying_total]
          : [
              "Full-filter debit / credit / balance",
              report!.base_currency,
              report!.debit,
              report!.credit,
              report!.balance,
            ],
        ["Presentation currency", balances ? data.base_currency : report!.presentation_currency],
        ...(!balances ? [[report!.translation_method]] : []),
      ];
      downloadReportCsv(
        "\uFEFF" + lines.map((line) => line.map(reportCsvCell).join(",")).join("\r\n"),
        `${balances ? "ageing" : reportKind}-${asOf}.csv`,
      );
    } catch (caught) {
      setError(explain(caught));
    } finally {
      setBusy(false);
    }
  }
  async function create(type: "recognition" | "settlement" | "offset" | "revaluation") {
    if (!company) return;
    const common = {
      company_id: company,
      date: operationDate,
      reason,
      reference,
      ...(Object.keys(dimensions).length ? { dimensions } : {}),
    };
    const alloc = Object.entries(allocations)
      .filter(([, value]) => value && !/^0(?:\.0*)?$/.test(value))
      .map(([item_id, amount]) => ({ item_id, amount }));
    let input: SubledgerRequest;
    if (type === "recognition")
      input = {
        ...common,
        type,
        side,
        party_id: partyId,
        kind,
        ...(kind === "invoice" && debitNote ? { document_type: "debit_note" as const } : {}),
        ...(kind === "advance" ? {} : { currency }),
        amount: documentAmount,
        due_date: reviewedDueDate,
        monetary,
        ...(kind !== "advance"
          ? sourceGovernedTax
            ? {}
            : taxDefinition
              ? { tax_definition_id: taxDefinition }
              : { tax_amount: taxAmount, ...(taxAccount ? { tax_account_id: taxAccount } : {}) }
          : {}),
        ...(!monetary && kind === "advance" ? { counter_account_id: advanceAccount } : {}),
        ...(kind !== "advance" && documentCounterAccount ? { counter_account_id: documentCounterAccount } : {}),
        ...(kind === "advance" ? { bank_account_id: bankId } : {}),
        ...(sourceBill && kind === "invoice" ? { source_document_id: sourceBill } : {}),
        ...(kind === "credit_note" && originalItemId ? { original_item_id: originalItemId } : {}),
      };
    else if (type === "settlement")
      input = {
        ...common,
        type,
        side,
        party_id: partyId,
        bank_account_id: bankId,
        payment_amount: paymentAmount,
        ...(receiptMethod ? { receipt_method: receiptMethod } : {}),
        ...(settlementTax ? { tax_definition_id: settlementTax } : {}),
        bank_fee: bankFee,
        ...(dealRate ? { conversion_rate: dealRate, conversion_reference: dealReference } : {}),
        allocations: alloc,
      };
    else if (type === "offset") input = { ...common, type, side, party_id: partyId, allocations: alloc };
    else input = { ...common, type, side, currency, ...(partyId ? { party_id: partyId } : {}) };
    const body = JSON.stringify(input);
    let requestKey = crypto.randomUUID();
    if (type === "settlement" && focusedReceipt) {
      const attempt = receiptRequest.current?.body === body ? receiptRequest.current : { body, key: requestKey };
      receiptRequest.current = attempt;
      requestKey = attempt.key;
    }
    const result = await perform(
      () => api.createSubledgerOperation(input, csrfToken(), requestKey),
      "Draft saved. Review the calculated posting, then submit for independent approval.",
    );
    if (result && type === "settlement" && focusedReceipt) receiptRequest.current = null;
    return result;
  }
  const currencyOptions = (
    <>
      <option value="">Choose currency</option>
      {data?.currencies.map((item) => (
        <option key={item.code} value={item.code}>
          {item.code} · {item.decimal_places} decimal places
        </option>
      ))}
    </>
  );
  const partyOptions = (
    <>
      <option value="">All / choose {side === "receivable" ? "customer" : "supplier"}</option>
      {data?.parties
        .filter((party) => party.kind === (side === "receivable" ? "customer" : "supplier"))
        .map((party) => (
          <option key={party.id} value={party.id}>
            {party.code} · {party.name}
            {party.status === "inactive" ? " (inactive)" : party.risk_status === "blocked" ? " (blocked)" : ""}
          </option>
        ))}
    </>
  );
  const bankOptions = (
    <>
      <option value="">Choose bank account</option>
      {data?.banks.map((bank) => (
        <option key={bank.id} value={bank.id}>
          {bank.name} · {bank.currency}
        </option>
      ))}
    </>
  );
  const receiptEntry = focusedReceipt && operational && side === "receivable" && tab === "settlement";
  const receiptPage = receiptEntry;
  const dimensionFields = (
    <>
      {(
        [
          "project",
          "department",
          "cost_centre",
          "branch",
          "division",
          "business_unit",
          "warehouse",
          "location",
        ] as const
      ).map((dimension) => {
        const options = data?.dimension_options?.filter((option) => option.dimension === dimension) ?? [];
        return (
          options.length > 0 && (
            <Field
              key={dimension}
              label={dimension.replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase())}
            >
              <NativeSelect
                className={workSelectClass}
                value={dimensions[dimension] ?? ""}
                onChange={(event) =>
                  setDimensions((previous) => {
                    const next = { ...previous };
                    if (event.target.value) next[dimension] = event.target.value;
                    else delete next[dimension];
                    return next;
                  })
                }
              >
                <option value="">Choose if applicable</option>
                {options.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.code} · {option.name}
                  </option>
                ))}
              </NativeSelect>
            </Field>
          )
        );
      })}
    </>
  );
  const commonFields = (
    <>
      <Field label="Posting date">
        <Input type="date" value={operationDate} onChange={(event) => setOperationDate(event.target.value)} required />
      </Field>
      <TransactionCurrencyField
        id="subledger-transaction-currency"
        value={tab === "settlement" || (tab === "documents" && kind === "advance") ? paymentCurrency : currency}
        options={data?.currencies ?? []}
        onChange={tab === "settlement" || (tab === "documents" && kind === "advance") || Boolean(sourceBill || salesDocumentId) ? undefined : (value) => {setCurrency(value); setAllocations({}); setOffset(0); setReport(null);}}
        hint={tab === "settlement" || (tab === "documents" && kind === "advance") ? "Currency follows the selected cash or bank account." : undefined}
      />
      <Field label="Reference">
        <Input value={reference} onChange={(event) => setReference(event.target.value)} maxLength={160} />
      </Field>
      <Field label="Reason">
        <Input
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          required
          minLength={3}
          maxLength={500}
        />
      </Field>
      {dimensionFields}
    </>
  );
  if (!company)
    return (
      <div className="rounded-lg border border-border bg-card p-5 text-muted-foreground">
        Choose a company at sign-in to open its currency accounts.
      </div>
    );
  if (!canRead)
    return (
      <div role="alert" className="rounded-lg border border-border bg-card p-5">
        Company currency accounting requires the subledger read permission. Ask your administrator to assign the
        appropriate company-scoped role.
      </div>
    );
  const customerSetup =
    operational && side === "receivable" && tab === "setup" && (!onOpenCustomerForm || !!onCloseCustomerForm);
  const defaultCustomerCurrency = currency || data?.base_currency || "";
  const customerCurrencyValue = customerCurrency ?? defaultCustomerCurrency;
  const customerDirty = Boolean(partyName.trim()) || customerCurrencyValue !== defaultCustomerCurrency;
  const partyFinancialSetup = data ? (
    <PartyFinancialSetup
      company={company}
      parties={data.parties}
      baseCurrency={data.base_currency}
      disabled={busy || !canManage}
      onSave={(id, input) => {
        void perform(
          () => api.configureSubledgerParty(id, input, csrfToken(), crypto.randomUUID()),
          "Reviewed financial terms saved.",
        );
      }}
    />
  ) : null;
  return (
    <section
      className="grid min-w-0 gap-4 text-foreground"
      aria-label={receiptPage ? "Customer receipts" : "Multi-currency accounting"}
    >
      {!onCloseCustomerForm && !receiptPage && (
        <header
          className={
            embedded
              ? "flex justify-end"
              : "flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4"
          }
        >
          {!embedded && (
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Finance</p>
              <h1 className="mt-1 text-page leading-tight font-semibold">
                {operational
                  ? side === "receivable"
                    ? "Customer receipts & invoices"
                    : "Supplier payments & bills"
                  : "Multi-currency accounting"}
              </h1>
              <p className="mt-1 text-sm text-muted-foreground">
                Original currency balances, posted carrying values and auditable exchange movements.
              </p>
            </div>
          )}
          <div className="flex items-center gap-2">
            <Badge variant="outline">{data?.base_currency ?? "—"} functional currency</Badge>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => void perform(load, "Balances refreshed.")}
            >
              Refresh
            </Button>
            {onOpenCustomerForm && canManage ? (
              <Button type="button" onClick={onOpenCustomerForm}>
                Add Customer
              </Button>
            ) : null}
          </div>
        </header>
      )}
      {!onCloseCustomerForm && !receiptPage && (
        <nav className="flex flex-wrap gap-1" aria-label="Currency accounting sections">
          {(Object.keys(titles) as Tab[])
            .filter((key) => !operational || key !== "revaluation")
            .map((key) => (
              <Button
                type="button"
                key={key}
                variant={tab === key ? "default" : "outline"}
                aria-pressed={tab === key}
                onClick={() => {
                  setTab(key);
                  if (operational && key === "settlement") {
                    setCurrency("");
                    setAllocations({});
                  }
                  setOffset(0);
                  setReport(null);
                }}
              >
                {operational && key === "setup"
                  ? side === "receivable"
                    ? onOpenCustomerForm
                      ? "Financial terms"
                      : "Add customer"
                    : "Add supplier account"
                  : titles[key]}
              </Button>
            ))}
        </nav>
      )}
      {!customerSetup && !receiptEntry && (
        <div className="grid gap-3 rounded-lg border border-border bg-card p-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Ledger">
            <NativeSelect
              className={workSelectClass}
              value={side}
              disabled={operational}
              onChange={(event) => {
                setSide(event.target.value === "payable" ? "payable" : "receivable");
                setPartyId("");
                setCurrency("");
                setAllocations({});
                setBankId("");
                setOffset(0);
                setReport(null);
              }}
            >
              <option value="receivable">Customer receivables</option>
              <option value="payable">Supplier payables</option>
            </NativeSelect>
          </Field>
          <Field label="Customer / supplier">
            <NativeSelect
              className={workSelectClass}
              value={partyId}
              onChange={(event) => {
                setPartyId(event.target.value);
                setAllocations({});
                setOffset(0);
                setReport(null);
              }}
            >
              {partyOptions}
            </NativeSelect>
          </Field>
          {!["documents", "settlement", "revaluation"].includes(tab) && (
            <Field label="Original currency">
              <NativeSelect
                className={workSelectClass}
                value={currency}
                onChange={(event) => {
                  setCurrency(event.target.value);
                  setOffset(0);
                  setReport(null);
                }}
              >
                {currencyOptions}
              </NativeSelect>
            </Field>
          )}
          <Field label="Balances as of">
            <Input
              type="date"
              value={asOf}
              onChange={(event) => {
                setAsOf(event.target.value);
                setOffset(0);
                setReport(null);
              }}
            />
          </Field>
        </div>
      )}
      {error && (
        <div
          role="alert"
          className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
        >
          {error}
        </div>
      )}
      {message && (
        <div role="status" className="rounded-lg border border-border bg-muted p-3 text-sm">
          {message}
        </div>
      )}
      {!data && !error && (
        <p role="status" className="p-4 text-sm text-muted-foreground">
          Loading company currency balances…
        </p>
      )}
      {data && (
        <>
          {data.readiness &&
            (!data.readiness.policy_configured ||
              data.readiness.unconfigured_customers > 0 ||
              data.readiness.unconfigured_suppliers > 0 ||
              data.readiness.active_tax_definitions === 0) && (
              <p role="status" className="rounded-lg border border-border bg-muted p-3 text-sm text-muted-foreground">
                Financial setup requires review: {!data.readiness.policy_configured && "company control policy; "}
                {data.readiness.unconfigured_customers} customers and {data.readiness.unconfigured_suppliers} suppliers
                without reviewed financial terms.
                {data.readiness.active_tax_definitions === 0 &&
                  " Tax treatment has no active definitions and requires review."}
              </p>
            )}
          {tab === "balances" && (
            <>
              <div className="flex justify-end gap-2 print:hidden">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void exportPostedReport(true)}
                >
                  Export CSV
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={() => window.print()}>
                  Print
                </Button>
              </div>
              <p className="hidden text-xs print:block">
                As of {asOf}. Printed page: {data.balances.length} of {data.total_balances} balance rows. CSV includes
                all filtered rows.
              </p>
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="rounded-lg border border-border bg-card p-4">
                  <p className="text-xs text-muted-foreground">Posted open-item carrying value</p>
                  <p className="mt-2 text-lg font-semibold">
                    <Money currency={data.base_currency} value={data.carrying_total} />
                  </p>
                </div>
                <div className="rounded-lg border border-border bg-card p-4">
                  <p className="text-xs text-muted-foreground">Currency balances</p>
                  <p className="mt-2 text-lg font-semibold">{data.total_balances}</p>
                </div>
                <div className="rounded-lg border border-border bg-card p-4">
                  <p className="text-xs text-muted-foreground">Recognized unrealized movement</p>
                  <p className="mt-2 text-lg font-semibold">
                    <Money currency={data.base_currency} value={data.unrealized_total} />
                  </p>
                </div>
              </div>
              <div className="overflow-x-auto rounded-lg border border-border bg-card">
                <WorkTable tableId="multi-currency-balances">
                  <caption className="p-3 text-left font-semibold">
                    Balances and ageing in each original currency
                  </caption>
                  <thead>
                    <tr>
                      {[
                        "Party",
                        "Currency",
                        "Outstanding",
                        `Carrying ${data.base_currency}`,
                        "Current",
                        "1–30 days",
                        "31–60 days",
                        "61–90 days",
                        "Over 90 days",
                      ].map((label) => (
                        <th key={label} className="whitespace-nowrap p-3 text-left text-xs">
                          {label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {data.balances.map((row) => (
                      <tr key={`${row.party_id}-${row.currency}`} className="border-t border-border">
                        <td className="p-3">{row.party_name}</td>
                        <td className="p-3 font-mono">{row.currency}</td>
                        <td className="p-3">
                          <Money currency={row.currency} value={row.outstanding} />
                        </td>
                        <td className="p-3">
                          <Money currency={row.base_currency} value={row.carrying} />
                        </td>
                        {[row.current, row.days_1_30, row.days_31_60, row.days_61_90, row.days_over_90].map(
                          (value, i) => (
                            <td key={`ageing-${i}`} className="p-3">
                              <Money currency={row.currency} value={value} />
                            </td>
                          ),
                        )}
                      </tr>
                    ))}
                  </tbody>
                </WorkTable>
                {!data.balances.length && (
                  <p className="p-5 text-sm text-muted-foreground">
                    No posted balances match these filters. Add a party, configure the accounts, and post an
                    independently approved invoice.
                  </p>
                )}
              </div>
            </>
          )}
          {tab === "documents" && !salesDocumentId && (
            <WorkForm
              className="grid gap-4 rounded-xl border border-border bg-card p-4 sm:grid-cols-2 sm:p-5 lg:grid-cols-3"
              onSubmit={(event) => {
                event.preventDefault();
                void create("recognition");
              }}
            >
              <h2 className="col-span-full text-section leading-tight font-semibold">
                Recognize an invoice, credit or classified advance
              </h2>
              <Field label="Document kind">
                <NativeSelect
                  className={workSelectClass}
                  value={kind}
                  onChange={(event) =>
                    setKind(
                      event.target.value === "advance"
                        ? "advance"
                        : event.target.value === "credit_note"
                          ? "credit_note"
                          : "invoice",
                    )
                  }
                >
                  <option value="invoice">{side === "receivable" ? "Customer invoice" : "Supplier bill"}</option>
                  <option value="credit_note">Credit note / refund obligation</option>
                  <option value="advance">On-account receipt / prepayment</option>
                </NativeSelect>
              </Field>
              {kind === "invoice" && !sourceBill && (
                <Field label="Invoice classification">
                  <NativeSelect
                    className={workSelectClass}
                    value={debitNote ? "debit_note" : "invoice"}
                    onChange={(event) => setDebitNote(event.target.value === "debit_note")}
                  >
                    <option value="invoice">Invoice</option>
                    <option value="debit_note">
                      {side === "payable"
                        ? "Supplier-issued debit note (increases payable)"
                        : "Customer debit note (increases receivable)"}
                    </option>
                  </NativeSelect>
                </Field>
              )}
              <Field
                label={taxDefinition || sourceGovernedTax ? "Taxable amount before tax" : "Amount in original currency"}
              >
                <Input
                  inputMode="decimal"
                  value={documentAmount}
                  onChange={(event) => setDocumentAmount(event.target.value)}
                  required
                />
              </Field>
              <Field label="Due date">
                <Input
                  type="date"
                  value={reviewedDueDate}
                  readOnly={kind === "invoice" && !sourceBill && !!financialTerms?.payment_term}
                  onChange={(event) => setDueDate(event.target.value)}
                  required
                />
              </Field>
              {kind === "invoice" && financialTerms && !sourceBill && (
                <p className="col-span-full text-sm text-muted-foreground">
                  {financialTerms.payment_term
                    ? "Due dates use reviewed financial terms."
                    : "Enter the reviewed document due date."}{" "}
                  Customer credit is checked again at approval and posting.
                </p>
              )}
              {reviewedDueDateInvalid && (
                <p role="alert" className="col-span-full text-sm text-destructive">
                  The posting date cannot produce a valid payment schedule. Choose a supported posting date.
                </p>
              )}
              {kind === "invoice" && side === "receivable" && partyId && !financialTerms && (
                <p role="alert" className="col-span-full text-sm text-destructive">
                  Review this customer&apos;s financial terms and credit limit in{" "}
                  {operational ? "Add customer" : "Accounting setup"} before preparing an invoice.
                </p>
              )}
              {kind !== "advance" && (
                <>
                  {companyTaxContext() && !sourceGovernedTax && (
                    <>
                      <Field label="Search governed taxes">
                        <Input
                          value={taxSearch}
                          onChange={(e) => setTaxSearch(e.target.value)}
                          placeholder="Search tax name or code"
                        />
                      </Field>
                      <Field label="Tax definition">
                        <NativeSelect
                          className={workSelectClass}
                          value={taxDefinition}
                          onChange={(e) => {
                            setTaxDefinition(e.target.value);
                            if (sourceBill && e.target.value && !taxDefinition) {
                              const scale = data?.currencies.find((c) => c.code === currency)?.decimal_places ?? 2;
                              setDocumentAmount(
                                decimalText(decimal(documentAmount, scale) - decimal(taxAmount, scale), scale),
                              );
                            } else if (sourceBill && taxDefinition && !e.target.value) {
                              const scale = data?.currencies.find((c) => c.code === currency)?.decimal_places ?? 2;
                              setDocumentAmount(
                                decimalText(decimal(documentAmount, scale) + decimal(taxAmount, scale), scale),
                              );
                            }
                          }}
                        >
                          <option value="">Manual tax (legacy)</option>
                          {taxDefinitions
                            .filter((t) => t.trigger === "recognition")
                            .map((t) => (
                              <option key={t.id} value={t.id}>
                                {t.code} / {t.print_label || t.name} / {t.name} / {t.rate}%
                              </option>
                            ))}
                        </NativeSelect>
                      </Field>
                    </>
                  )}
                  {!taxDefinition && !sourceGovernedTax && (
                    <>
                      <Field label="Tax included in the total">
                        <Input
                          inputMode="decimal"
                          value={taxAmount}
                          onChange={(event) => setTaxAmount(event.target.value)}
                        />
                      </Field>
                      {!/^0(?:\.0*)?$/.test(taxAmount) && (
                        <Field label="Tax control account">
                          <NativeSelect
                            className={workSelectClass}
                            value={taxAccount}
                            onChange={(event) => setTaxAccount(event.target.value)}
                            required
                          >
                            <option value="">Choose tax control</option>
                            {data.accounts
                              .filter((account) => account.type === (side === "receivable" ? "liability" : "asset"))
                              .map((account) => (
                                <option key={account.id} value={account.id}>
                                  {account.code} · {account.name}
                                </option>
                              ))}
                          </NativeSelect>
                        </Field>
                      )}
                    </>
                  )}
                </>
              )}
              {commonFields}
              {side === "payable" && kind === "invoice" && (
                <Field label="Approved procurement bill ID (optional)">
                  <Input value={sourceBill} onChange={(event) => setSourceBill(event.target.value)} />
                </Field>
              )}
              {kind === "credit_note" && (
                <Field label="Original invoice">
                  <NativeSelect
                    className={workSelectClass}
                    value={originalItemId}
                    onChange={(event) => {
                      const item = data.items.find((item) => item.id === event.target.value);
                      setOriginalItemId(event.target.value);
                      if (item) setCurrency(item.currency);
                    }}
                  >
                    <option value="">Select original invoice (required for asset returns)</option>
                    {data.items
                      .filter((item) => item.kind === "invoice" && item.side === side && item.party_id === partyId)
                      .map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.code} · {item.date} · {item.currency} {item.original_amount}
                        </option>
                      ))}
                  </NativeSelect>
                </Field>
              )}
              {side === "payable" && kind !== "advance" && (
                <>
                  <Field label="Purchase accounting account">
                    <NativeSelect
                      className={workSelectClass}
                      value={documentCounterAccount}
                      onChange={(event) => setDocumentCounterAccount(event.target.value)}
                    >
                      <option value="">Approved bill categories / default purchase expense</option>
                      {data.accounts
                        .filter((account) => account.type === "expense" || account.type === "asset")
                        .map((account) => (
                          <option key={account.id} value={account.id}>
                            {account.code} · {account.name}
                          </option>
                        ))}
                    </NativeSelect>
                  </Field>
                  <p className="text-xs text-muted-foreground">
                    Asset accounts must be configured in Fixed Assets. Acquisitions require an approved Purchase bill;
                    supplier credit notes use the original asset account.
                  </p>
                </>
              )}
              {kind === "advance" && (
                <>
                  <Field label="Bank account">
                    <NativeSelect
                      className={workSelectClass}
                      value={bankId}
                      onChange={(event) => selectBank(event.target.value)}
                      required
                    >
                      {bankOptions}
                    </NativeSelect>
                  </Field>
                  <label htmlFor="advance-monetary" className="flex items-center gap-2 text-sm">
                    <Checkbox
                      id="advance-monetary"
                      checked={monetary}
                      onCheckedChange={(checked) => setMonetary(checked === true)}
                    />
                    Refundable monetary deposit (eligible for FX valuation)
                  </label>
                  {!monetary && (
                    <Field label="Nonmonetary advance control account">
                      <NativeSelect
                        className={workSelectClass}
                        value={advanceAccount}
                        onChange={(event) => setAdvanceAccount(event.target.value)}
                        required
                      >
                        <option value="">Choose deferred-income / prepayment account</option>
                        {data.accounts
                          .filter((account) => account.type === (side === "receivable" ? "liability" : "asset"))
                          .map((account) => (
                            <option key={account.id} value={account.id}>
                              {account.code} · {account.name}
                            </option>
                          ))}
                      </NativeSelect>
                    </Field>
                  )}
                </>
              )}
              <p className="col-span-full text-sm text-muted-foreground">
                {kind === "advance"
                  ? "Select the party and bank account."
                  : "Select the party and original currency above."}{" "}
                Exchange rates come from Accounting for the posting date. Saving creates a draft; approval and posting
                are separate.
              </p>
              <Button
                type="submit"
                disabled={
                  busy ||
                  !canManage ||
                  !partyId ||
                  !(kind === "advance" ? paymentCurrency : currency) ||
                  !data.policy ||
                  (kind === "invoice" && side === "receivable" && !financialTerms)
                }
              >
                Save financial draft
              </Button>
            </WorkForm>
          )}
          {receiptPage && !receiptFormOpen && (
            <header className="flex items-center justify-between gap-3">
              <h1 className="text-page leading-tight font-semibold">Receipts</h1>
              <Button type="button" disabled={busy || !canManage} onClick={() => setReceiptFormOpen(true)}>
                Add New
              </Button>
            </header>
          )}
          {receiptEntry && (!receiptPage || receiptFormOpen) && (
            <CustomerReceiptForm
              data={data}
              party={partyId}
              bank={bankId}
              mode={receiptMethod}
              date={operationDate}
              reference={reference}
              amount={paymentAmount}
              fee={bankFee}
              notes={reason}
              allocations={allocations}
              busy={busy}
              canManage={canManage}
              contextFields={dimensionFields}
              onParty={(value) => {
                setPartyId(value);
                setAllocations({});
                setOffset(0);
                setReport(null);
              }}
              onBank={selectBank}
              onMode={setReceiptMethod}
              onDate={setOperationDate}
              onReference={setReference}
              onAmount={setPaymentAmount}
              onFee={setBankFee}
              onNotes={setReason}
              onAllocate={(id, value) => setAllocations((previous) => ({ ...previous, [id]: value }))}
              onSave={async (action) => {
                const operation = await create("settlement");
                if (operation && action !== "print") {
                  setPartyId(initialPartyId ?? "");
                  setBankId("");
                  setReceiptMethod("");
                  setPaymentAmount("");
                  setBankFee("0");
                  setReason("");
                  setReference(initialReference ?? "");
                  setDimensions(initialDimensions ?? {});
                  if (action === "close") setReceiptFormOpen(false);
                }
                return operation;
              }}
              onOffset={() => void create("offset")}
              onCancel={() => {
                setReceiptFormOpen(false);
                setPartyId("");
                setBankId("");
                setReceiptMethod("");
                setPaymentAmount("");
                setBankFee("0");
                setReason("");
                setReference("");
                setAllocations({});
                setDimensions({});
                setOffset(0);
              }}
            />
          )}
          {tab === "settlement" && !receiptEntry && (
            <>
              <WorkForm
                className="grid gap-4 rounded-xl border border-border bg-card p-4 sm:grid-cols-2 sm:p-5 lg:grid-cols-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  void create("settlement");
                }}
              >
                <h2 className="col-span-full text-section leading-tight font-semibold">
                  Allocate a receipt or payment
                </h2>
                {commonFields}
                <Field label="Bank account">
                  <NativeSelect
                    className={workSelectClass}
                    value={bankId}
                    onChange={(event) => selectBank(event.target.value)}
                    required
                  >
                    {bankOptions}
                  </NativeSelect>
                </Field>
                <Field label="Payment amount before bank fee">
                  <Input
                    inputMode="decimal"
                    value={paymentAmount}
                    onChange={(event) => setPaymentAmount(event.target.value)}
                    required
                  />
                </Field>
                {side === "payable" && companyTaxContext() && (
                  <Field label="Supplier withholding definition">
                    <NativeSelect
                      className={workSelectClass}
                      value={settlementTax}
                      onChange={(e) => setSettlementTax(e.target.value)}
                    >
                      <option value="">No governed withholding</option>
                      {taxDefinitions
                        .filter((t) => t.trigger === "settlement")
                        .map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.code} / {t.print_label || t.name} / {t.name} / {t.rate}%
                          </option>
                        ))}
                    </NativeSelect>
                  </Field>
                )}
                <Field label="Bank fee in payment currency">
                  <Input
                    inputMode="decimal"
                    value={bankFee}
                    onChange={(event) => setBankFee(event.target.value)}
                    required
                  />
                </Field>
                {!operational && paymentCurrency && paymentCurrency !== currency && (
                  <>
                    <Field label="Bank deal rate (optional, payment units per invoice unit)">
                      <Input
                        inputMode="decimal"
                        value={dealRate}
                        onChange={(event) => setDealRate(event.target.value)}
                      />
                    </Field>
                    {dealRate && (
                      <Field label="Bank conversion evidence reference">
                        <Input
                          value={dealReference}
                          onChange={(event) => setDealReference(event.target.value)}
                          required
                          minLength={3}
                        />
                      </Field>
                    )}
                  </>
                )}
                <div className="col-span-full flex flex-wrap gap-2">
                  <Button type="submit" disabled={busy || !canManage || !partyId || !selectedBank}>
                    Save settlement draft
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy || !canManage || !partyId}
                    onClick={() => void create("offset")}
                  >
                    Save credit offset draft
                  </Button>
                </div>
              </WorkForm>
              <div className="overflow-x-auto rounded-lg border border-border bg-card">
                <WorkTable tableId="multi-currency-allocation" paging={false}>
                  <caption className="p-3 text-left font-semibold">
                    Open items · amounts cleared in original currency
                  </caption>
                  <thead>
                    <tr>
                      {["Document", "Party", "Currency", "Outstanding", "Carrying", "Allocate"].map((label) => (
                        <th key={label} className="p-3 text-left">
                          {label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {data.items
                      .filter((item) => !/^0(?:\.0*)?$/.test(item.outstanding))
                      .map((item) => (
                        <tr key={item.id} className="border-t border-border">
                          <td className="p-3 font-mono">{item.code}</td>
                          <td className="p-3">{item.party_name}</td>
                          <td className="p-3">{item.currency}</td>
                          <td className="p-3">
                            <Money currency={item.currency} value={item.outstanding} />
                          </td>
                          <td className="p-3">
                            <Money currency={item.base_currency} value={item.carrying} />
                          </td>
                          <td className="min-w-36 p-3">
                            <Input
                              aria-label={`Allocate ${item.code}`}
                              inputMode="decimal"
                              disabled={!partyId || busy}
                              value={allocations[item.id] ?? ""}
                              onChange={(event) =>
                                setAllocations((previous) => ({ ...previous, [item.id]: event.target.value }))
                              }
                            />
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </WorkTable>
              </div>
            </>
          )}
          {tab === "revaluation" && (
            <form
              className="grid gap-3 rounded-lg border border-border bg-card p-4 sm:grid-cols-2 lg:grid-cols-3"
              onSubmit={(event) => {
                event.preventDefault();
                void create("revaluation");
              }}
            >
              <h2 className="col-span-full text-section leading-tight font-semibold">
                Revalue outstanding monetary balances
              </h2>
              {commonFields}
              <p className="col-span-full text-sm text-muted-foreground">
                Uses the selected foreign currency and optional party filter. Only remaining monetary balances
                participate. The draft records the closing rates and carrying values; changed evidence requires fresh
                approval. Posted adjustments remain in carrying value until settlement, another valuation or a governed
                reversal.
              </p>
              <Button type="submit" disabled={busy || !canManage || !currency || currency === data.base_currency}>
                Calculate valuation draft
              </Button>
            </form>
          )}
          {tab === "reports" && (
            <>
              <form
                className="grid gap-3 rounded-lg border border-border bg-card p-4 sm:grid-cols-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  void runReport(0);
                }}
              >
                <Field label="Report">
                  <NativeSelect
                    className={workSelectClass}
                    value={reportKind}
                    onChange={(event) => {
                      setReportKind(event.target.value);
                      setOffset(0);
                      setReport(null);
                    }}
                  >
                    <option value="statement">Party statement</option>
                    <option value="fx">Currency movements</option>
                    <option value="trial_balance">Trial balance</option>
                    <option value="general_ledger">General ledger</option>
                    <option value="profit_loss">Profit and loss</option>
                    <option value="balance_sheet">Balance sheet</option>
                  </NativeSelect>
                </Field>
                {!["statement", "fx"].includes(reportKind) && (
                  <p className="text-sm text-muted-foreground md:col-span-3">
                    This company report includes all parties and original currencies. Party and currency filters apply
                    to statements and currency movements.
                  </p>
                )}
                <Field label="Presentation currency">
                  <NativeSelect
                    className={workSelectClass}
                    value={presentation}
                    onChange={(event) => {
                      setPresentation(event.target.value);
                      setReport(null);
                    }}
                  >
                    <option value="">Functional currency · {data.base_currency}</option>
                    {data.currencies.map((item) => (
                      <option key={item.code}>{item.code}</option>
                    ))}
                  </NativeSelect>
                </Field>
                <Field label="Report from (optional)">
                  <Input
                    type="date"
                    value={reportFrom}
                    onChange={(event) => {
                      setReportFrom(event.target.value);
                      setReport(null);
                    }}
                  />
                </Field>
                <Button type="submit" className="self-end" disabled={busy || !canReport}>
                  Run posted report
                </Button>
              </form>
              {report && (
                <div className="grid gap-3 rounded-lg border border-border bg-card p-4">
                  <div className="flex justify-end gap-2 print:hidden">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => void exportPostedReport(false)}
                    >
                      Export CSV
                    </Button>
                    <Button type="button" size="sm" variant="outline" onClick={() => window.print()}>
                      Print
                    </Button>
                  </div>
                  <p className="hidden text-xs print:block">
                    As of {report.as_of}. Printed page: {report.rows.length} of {report.total_rows} rows. CSV includes
                    all filtered rows.
                  </p>
                  <p className="text-sm text-muted-foreground">{report.translation_method}</p>
                  <div className="flex flex-wrap gap-4">
                    <span>
                      Debit <Money currency={report.base_currency} value={report.debit} />
                    </span>
                    <span>
                      Credit <Money currency={report.base_currency} value={report.credit} />
                    </span>
                    <span>
                      Presented total{" "}
                      <Money currency={report.presentation_currency} value={report.presentation_balance} />
                    </span>
                  </div>
                  <div className="overflow-x-auto">
                    <WorkTable tableId="multi-currency-report" paging={false}>
                      <thead>
                        <tr>
                          {[
                            "Date",
                            "Code",
                            "Account / party",
                            "Original movement",
                            "Functional balance",
                            "Presented balance",
                          ].map((label) => (
                            <th key={label} className="p-3 text-left">
                              {label}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {report.rows.map((row) => (
                          <tr key={row.id} className="border-t border-border">
                            <td className="whitespace-nowrap p-3">{row.date ?? "—"}</td>
                            <td className="p-3 font-mono">{row.code}</td>
                            <td className="p-3">{row.name}</td>
                            <td className="p-3">
                              <Money currency={row.currency} value={row.original} />
                            </td>
                            <td className="p-3">
                              <Money currency={report.base_currency} value={row.balance} />
                            </td>
                            <td className="p-3">
                              <Money currency={report.presentation_currency} value={row.presentation_balance} />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </WorkTable>
                  </div>
                  {report.reconciliation.map((row) => (
                    <p
                      key={row.account_id}
                      className={
                        /^0(?:\.0*)?$/.test(row.difference)
                          ? "text-sm text-muted-foreground"
                          : "text-sm text-destructive"
                      }
                    >
                      Control reconciliation · <Money currency={report.base_currency} value={row.ledger_balance} /> GL /{" "}
                      <Money currency={report.base_currency} value={row.subledger_balance} /> subledger · difference{" "}
                      <Money currency={report.base_currency} value={row.difference} />
                    </p>
                  ))}
                </div>
              )}
            </>
          )}
          {customerSetup && (
            <>
              <WorkForm
                aria-label="Customer form"
                aria-busy={busy}
                className="grid gap-4"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!company || !canManage || !customerCurrencyValue || !partyName.trim()) return;
                  void perform(async () => {
                    await api.createSubledgerParty(
                      {
                        company_id: company,
                        kind: "customer",
                        name: partyName,
                        default_currency: customerCurrencyValue,
                      },
                      csrfToken(),
                      crypto.randomUUID(),
                    );
                    if (onCloseCustomerForm) {
                      notify("Customer saved with its stable reference.");
                      onCloseCustomerForm();
                    } else {
                      setPartyName("");
                      setCustomerCurrency(undefined);
                      setTab("balances");
                    }
                  }, "Customer saved with its stable reference.");
                }}
              >
                <ProfileFormHeader
                  action="New customer"
                  title={partyName.trim() || "Create a customer"}
                  codeLabel="Customer code"
                  code="Assigned on save"
                />
                <section className="grid gap-3 rounded-xl border border-border bg-card p-4 sm:p-5">
                  <h3 className="m-0 text-base font-semibold">Customer details</h3>
                  <fieldset disabled={!canManage || busy} className="m-0 grid gap-4 border-0 p-0 sm:grid-cols-2">
                    <LabeledField label="Customer name *">
                      <Input
                        value={partyName}
                        onChange={(event) => setPartyName(event.target.value)}
                        required
                        maxLength={200}
                      />
                    </LabeledField>
                    <LabeledField label="Default currency *">
                      <NativeSelect
                        className={workSelectClass}
                        value={customerCurrencyValue}
                        required
                        onChange={(event) => setCustomerCurrency(event.target.value)}
                      >
                        {currencyOptions}
                      </NativeSelect>
                    </LabeledField>
                  </fieldset>
                </section>
                <ProfileFormFooter message={customerDirty ? "Unsaved changes" : undefined}>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() => {
                      if (customerDirty && !window.confirm("Discard the unsaved customer changes?")) return;
                      if (onCloseCustomerForm) onCloseCustomerForm();
                      else {
                        setPartyName("");
                        setCustomerCurrency(undefined);
                        setError("");
                        setTab("balances");
                      }
                    }}
                  >
                    Cancel
                  </Button>
                  <Button type="submit" disabled={busy || !canManage || !customerCurrencyValue}>
                    {busy ? "Saving…" : "Save Customer"}
                  </Button>
                </ProfileFormFooter>
              </WorkForm>
              {!onCloseCustomerForm && partyFinancialSetup}
            </>
          )}
          {tab === "setup" && !customerSetup && (
            <div className={operational ? "grid gap-4" : "grid gap-4 lg:grid-cols-2"}>
              {!onOpenCustomerForm && (
                <form
                  className="grid content-start gap-3 rounded-lg border border-border bg-card p-4"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (company)
                      void perform(
                        () =>
                          api.createSubledgerParty(
                            {
                              company_id: company,
                              name: partyName,
                              kind: side === "receivable" ? "customer" : "supplier",
                              default_currency: currency,
                              ...(side === "payable" && sourceSupplier ? { source_supplier_id: sourceSupplier } : {}),
                            },
                            csrfToken(),
                            crypto.randomUUID(),
                          ),
                        "Shared master account saved with its stable reference.",
                      );
                  }}
                >
                  <h2 className="text-section leading-tight font-semibold">
                    Add a financial {side === "receivable" ? "customer" : "supplier"}
                  </h2>
                  <Field label="Name">
                    <Input
                      value={partyName}
                      onChange={(event) => setPartyName(event.target.value)}
                      required
                      maxLength={200}
                      readOnly={side === "payable" && !!sourceSupplier}
                    />
                  </Field>
                  {side === "payable" && (
                    <>
                      <Field label="Find existing supplier">
                        <Input
                          value={supplierSearch}
                          maxLength={100}
                          onChange={(event) => setSupplierSearch(event.target.value)}
                        />
                      </Field>
                      <Field label="Existing supplier (optional)">
                        <NativeSelect
                          className={workSelectClass}
                          value={sourceSupplier}
                          disabled={supplierLoading}
                          onChange={(event) => {
                            const id = event.target.value;
                            setSourceSupplier(id);
                            setPartyName(supplierMasters.items.find((item) => item.id === id)?.name ?? "");
                          }}
                        >
                          <option value="">Create a new supplier master</option>
                          {sourceSupplier && !supplierMasters.items.some((item) => item.id === sourceSupplier) && (
                            <option value={sourceSupplier}>{partyName}</option>
                          )}
                          {supplierMasters.items.map((item) => (
                            <option key={item.id} value={item.id}>
                              {item.code} · {item.name}
                            </option>
                          ))}
                        </NativeSelect>
                      </Field>
                      <p className="text-sm text-muted-foreground" role="status">
                        {supplierLoading
                          ? "Loading suppliers…"
                          : `${supplierMasters.items.length} of ${supplierMasters.total} matching suppliers. Search to narrow the list.`}{" "}
                        New suppliers require vendor review before use in Purchasing.
                      </p>
                    </>
                  )}
                  <Button type="submit" disabled={busy || !canManage || !currency}>
                    Create financial party
                  </Button>
                </form>
              )}
              {!operational && (
                <form
                  className="grid gap-3 rounded-lg border border-border bg-card p-4"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (!company) return;
                    const input: SubledgerPolicyInput = {
                      company_id: company,
                      expected_version: data.policy?.version ?? 0,
                      receivable_account_id: policyValues.receivable_account_id ?? "",
                      payable_account_id: policyValues.payable_account_id ?? "",
                      revenue_account_id: policyValues.revenue_account_id ?? "",
                      expense_account_id: policyValues.expense_account_id ?? "",
                      realized_gain_account_id: policyValues.realized_gain_account_id ?? "",
                      realized_loss_account_id: policyValues.realized_loss_account_id ?? "",
                      unrealized_gain_account_id: policyValues.unrealized_gain_account_id ?? "",
                      unrealized_loss_account_id: policyValues.unrealized_loss_account_id ?? "",
                    };
                    void perform(
                      () => api.configureSubledgerPolicy(input, csrfToken(), crypto.randomUUID()),
                      "Versioned accounting policy saved.",
                    );
                  }}
                >
                  <h2 className="text-section leading-tight font-semibold">
                    Control and exchange accounts · version {data.policy?.version ?? 0}
                  </h2>
                  {policyRoles.map((role) => (
                    <Field key={role} label={role.replaceAll("_", " ")}>
                      <NativeSelect
                        className={workSelectClass}
                        value={policyValues[`${role}_account_id`] ?? ""}
                        onChange={(event) =>
                          setPolicyValues((previous) => ({ ...previous, [`${role}_account_id`]: event.target.value }))
                        }
                        required
                      >
                        <option value="">Choose posting account</option>
                        {data.accounts.map((account) => (
                          <option key={account.id} value={account.id}>
                            {account.code} · {account.name}
                          </option>
                        ))}
                      </NativeSelect>
                    </Field>
                  ))}
                  <Button type="submit" disabled={busy || !canManage}>
                    Save accounting policy
                  </Button>
                </form>
              )}
              {partyFinancialSetup}
            </div>
          )}
          {!["reports", "setup"].includes(tab) && (
            <div className="overflow-x-auto rounded-lg border border-border bg-card">
              <WorkTable tableId="multi-currency-operations" paging={false} keyboardScroll>
                <caption className="p-3 text-left font-semibold">Financial drafts and posting history</caption>
                <thead>
                  <tr>
                    {["Code", "Date", "Type", "State", "Maker / approver", "Journal", "Actions"].map((label) => (
                      <th key={label} className="p-3 text-left">
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.operations.map((operation) => (
                    <OperationRow
                      key={operation.id}
                      operation={operation}
                      accounts={data.accounts}
                      busy={busy}
                      canManage={canManage}
                      canApprove={canApprove}
                      canPost={canPost}
                      canRegisterAssets={permissions.has("assets.asset.create")}
                      actor={session?.user.id ?? ""}
                      remove={
                        !session?.impersonation
                          ? async () => {
                              await api.deleteSubledgerDraft(
                                operation.id,
                                {
                                  company_id: company,
                                  expected_version: operation.version,
                                  reason: "Deleted draft financial operation.",
                                },
                                csrfToken(),
                                `delete-${operation.id}-${operation.version}`,
                              );
                              await load();
                              setMessage("Draft financial operation deleted.");
                            }
                          : undefined
                      }
                      act={(action) =>
                        void perform(
                          () =>
                            api.actOnSubledgerOperation(
                              operation.id,
                              {
                                company_id: company,
                                expected_version: operation.version,
                                action,
                                reason: reason || "Reviewed financial operation",
                              },
                              csrfToken(),
                              crypto.randomUUID(),
                            ),
                          `Operation ${action} completed.`,
                        )
                      }
                      reverse={() =>
                        void perform(
                          () =>
                            api.createSubledgerOperation(
                              {
                                company_id: company,
                                type: "reversal",
                                operation_id: operation.id,
                                date: operationDate,
                                reference,
                                reason,
                              },
                              csrfToken(),
                              crypto.randomUUID(),
                            ),
                          "Compensating reversal draft prepared; independent approval is required.",
                        )
                      }
                    />
                  ))}
                </tbody>
              </WorkTable>
              {!data.operations.length && (
                <p className="p-4 text-sm text-muted-foreground">
                  No financial operations have been created for this reporting date.
                </p>
              )}
            </div>
          )}
          <footer className="flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground">
            <span>
              Page {Math.floor(offset / 50) + 1} · {tab === "reports" && report ? report.total_rows : data.total_items}{" "}
              items / {data.total_operations} operations · totals cover the full filter
            </span>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={busy || offset === 0}
                onClick={() => {
                  if (tab === "reports") void runReport(Math.max(0, offset - 50));
                  else setOffset(Math.max(0, offset - 50));
                }}
              >
                Previous
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={
                  busy ||
                  offset + 50 >=
                    (tab === "reports"
                      ? (report?.total_rows ?? 0)
                      : Math.max(data.total_items, data.total_operations, data.total_balances))
                }
                onClick={() => {
                  if (tab === "reports") void runReport(offset + 50);
                  else setOffset(offset + 50);
                }}
              >
                Next
              </Button>
            </div>
          </footer>
        </>
      )}
    </section>
  );
}

function OperationRow({
  operation,
  accounts,
  busy,
  canManage,
  canApprove,
  canPost,
  canRegisterAssets,
  actor,
  act,
  reverse,
  remove,
}: {
  operation: SubledgerOperation;
  accounts: SubledgerWorkspace["accounts"];
  busy: boolean;
  canManage: boolean;
  canApprove: boolean;
  canPost: boolean;
  canRegisterAssets: boolean;
  actor: string;
  act: (action: "submit" | "approve" | "reject" | "post") => void;
  reverse: () => void;
  remove?: () => Promise<void>;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <>
      <tr className="border-t border-border">
        <td className="p-3">
          <Button
            type="button"
            variant="link"
            className="font-mono"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {operation.code}
          </Button>
        </td>
        <td className="whitespace-nowrap p-3">{operation.date}</td>
        <td className="p-3">
          {operation.type}
          {operation.input.type === "recognition" && operation.input.document_type === "debit_note" && (
            <span className="block text-xs text-muted-foreground">Debit note</span>
          )}
        </td>
        <td className="p-3">
          <Badge variant="outline">{operation.state}</Badge>
        </td>
        <td className="p-3 text-xs">
          {operation.maker_id}
          <br />
          {operation.approver_id ?? "Awaiting independent review"}
        </td>
        <td className="p-3 text-xs">{operation.journal_id ?? "Unposted"}</td>
        <td className="p-3">
          <div className="flex flex-wrap gap-1">
            {operation.state === "draft" && canManage && actor === operation.maker_id && remove && (
              <DraftDeleteButton
                label={`Delete draft financial operation ${operation.code}`}
                onDelete={remove}
                disabled={busy}
              />
            )}
            {["draft", "rejected"].includes(operation.state) && canManage && actor === operation.maker_id && (
              <Button type="button" size="sm" disabled={busy} onClick={() => act("submit")}>
                Submit
              </Button>
            )}
            {["submitted", "approved"].includes(operation.state) && canApprove && actor !== operation.maker_id && (
              <>
                <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => act("reject")}>
                  Reject
                </Button>
                {operation.state === "submitted" && (
                  <Button type="button" size="sm" disabled={busy} onClick={() => act("approve")}>
                    Approve
                  </Button>
                )}
              </>
            )}
            {operation.state === "approved" && canPost && (
              <Button type="button" size="sm" disabled={busy} onClick={() => act("post")}>
                Post
              </Button>
            )}
            {operation.state === "posted" && operation.type !== "reversal" && canManage && (
              <Button type="button" size="sm" variant="outline" disabled={busy} onClick={reverse}>
                Prepare reversal
              </Button>
            )}
            {operation.state === "posted" &&
              operation.input.type === "recognition" &&
              operation.input.side === "payable" &&
              operation.input.kind === "invoice" &&
              operation.input.source_document_id &&
              canRegisterAssets && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    if (operation.input.type === "recognition" && operation.input.source_document_id)
                      window.location.hash = `/assets/add-asset/${encodeURIComponent(operation.input.source_document_id)}`;
                  }}
                >
                  Register acquired assets
                </Button>
              )}
          </div>
        </td>
      </tr>
      {expanded && (
        <tr>
          <td colSpan={7} className="bg-muted p-4">
            <p className="mb-2 text-sm font-medium">
              {operation.input.reason} · {operation.input.reference || "No external reference"}
            </p>
            {operation.input.type === "settlement" && operation.input.receipt_method ? (
              <p className="mb-2 text-sm">Mode: {receiptMethodLabels[operation.input.receipt_method]}</p>
            ) : null}
            {operation.preview && (
              <>
                <div className="mb-3 flex flex-wrap gap-4 text-sm">
                  <span>
                    Realized FX{" "}
                    <Money currency={operation.preview.base_currency} value={operation.preview.realized_gain} />
                  </span>
                  <span>
                    Unrealized FX{" "}
                    <Money currency={operation.preview.base_currency} value={operation.preview.unrealized_gain} />
                  </span>
                  <span>Accounting policy version {operation.preview.policy_version}</span>
                  {operation.preview.item?.due_schedule &&
                    operation.preview.item.due_schedule.length > 1 &&
                    operation.preview.item.due_schedule.map((part, index) => (
                      <span key={index}>
                        Due {part.due_date}: <Money currency={operation.preview!.item!.currency} value={part.amount} />
                      </span>
                    ))}
                  {operation.preview.party_configuration && (
                    <span>
                      Financial terms version {operation.preview.party_configuration.version}
                      {operation.preview.party_configuration.credit_limit !== null && (
                        <>
                          {" "}
                          · customer credit limit{" "}
                          <Money
                            currency={operation.preview.party_configuration.credit_currency}
                            value={operation.preview.party_configuration.credit_limit}
                          />
                        </>
                      )}
                    </span>
                  )}
                  {operation.preview.taxes.map((tax, index) => (
                    <span key={`${tax.definition_id}:${index}`}>
                      {tax.print_label || tax.name} / {tax.code} / revision {tax.revision} / {tax.rate}% on{" "}
                      <Money currency={tax.currency} value={tax.basis} /> ={" "}
                      <Money currency={tax.currency} value={tax.amount} /> / {tax.treatment}
                    </span>
                  ))}
                  <span>
                    Conversion rounding{" "}
                    <Money currency={operation.preview.base_currency} value={operation.preview.rounding} />
                  </span>
                  {operation.input.type === "settlement" && operation.input.conversion_rate && (
                    <span>
                      Bank deal {operation.input.conversion_rate} {operation.input.payment_currency} per invoice unit ·{" "}
                      {operation.input.conversion_reference}
                    </span>
                  )}
                </div>
                {operation.preview.purchase_suppliers?.length ? (
                  <WorkTable
                    tableId={`purchase-financial-preview:${operation.id}`}
                    label="Supplier payment preview"
                    keyboardScroll
                    tools={false}
                    className="w-full text-left text-xs"
                  >
                    <caption className="mb-2 text-left font-semibold">
                      Supplier allocations — one atomic payment group
                    </caption>
                    <thead>
                      <tr>
                        {["Supplier", "Gross", "Bill allocation", "Discount", "Withholding", "Advance", "Net cash"].map(
                          (label) => (
                            <th key={label} scope="col" className="p-2">
                              {label}
                            </th>
                          ),
                        )}
                      </tr>
                    </thead>
                    <tbody>
                      {operation.preview.purchase_suppliers.map((supplier) => (
                        <tr key={supplier.supplier_id} className="border-t border-border">
                          <td className="p-2">{supplier.name}</td>
                          {(["gross", "allocated", "discount", "withholding", "advance", "net"] as const).map((key) => (
                            <td key={key} className="p-2">
                              <Money currency={supplier.currency} value={supplier[key]} />
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </WorkTable>
                ) : null}
                <div className="overflow-x-auto">
                  <NativeTable className="w-full text-left text-xs">
                    <caption className="mb-2 text-left font-semibold">Posting lines and exchange-rate evidence</caption>
                    <thead>
                      <tr>
                        <th className="p-2">Nominal account</th>
                        <th className="p-2">Description</th>
                        <th className="p-2">Debit</th>
                        <th className="p-2">Credit</th>
                        <th className="p-2">Functional units per original unit</th>
                        <th className="p-2">Rate date</th>
                      </tr>
                    </thead>
                    <tbody>
                      {operation.preview.lines.map((line, index) => (
                        <tr key={index} className="border-t border-border">
                          <td className="p-2">
                            {accounts.find((account) => account.id === line.accountId)?.code ?? line.accountId} ·{" "}
                            {accounts.find((account) => account.id === line.accountId)?.name ?? "Account reference"}
                          </td>
                          <td className="p-2">{line.description}</td>
                          <td className="p-2">
                            <Money currency={line.currency} value={line.debit} />
                          </td>
                          <td className="p-2">
                            <Money currency={line.currency} value={line.credit} />
                          </td>
                          <td className="p-2 font-mono">{line.exchangeRateValue}</td>
                          <td className="p-2">{line.exchangeRateDate ?? "Functional currency"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </NativeTable>
                </div>
              </>
            )}
          </td>
        </tr>
      )}
    </>
  );
}
