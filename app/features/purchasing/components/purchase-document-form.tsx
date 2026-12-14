"use client";

import { NativeSelect } from "@/components/ui/native-select";
import { Table as NativeTable } from "@/components/ui/table";
import { WorkForm, WorkFormLayout } from "@/shared/ui/work-form";
import { TransactionCurrencyField } from "@/shared/ui/transaction-currency-field";
import { ProductUnitSelect } from "@/features/inventory/components/product-unit-select";

import { useCallback, useEffect, useRef, useState } from "react";
import { Trash2 } from "lucide-react";
import {
  savePurchaseRequestSchema,
  purchaseTotals,
  purchaseAvailableAmount,
  inheritPurchaseAdjustments,
  formatPurchaseMoney,
  scaled,
  money,
  type SavePurchaseRequest,
  type PurchaseDocument,
  type PurchaseKind,
  type TaxDefinition,
  type PurchaseLine,
  type ProcurementOptions,
  type Supplier,
  type AssetOptions,
} from "@nexora/contracts";
import { useSession } from "@/lib/session/session-provider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { LabeledField } from "@/shared/ui/labeled-field";
import { SearchableSelect } from "@/shared/ui/searchable-select";
import { useActionFeedback } from "@/shared/ui/action-feedback";
import { purchaseSteps, purchaseSelectClass, nextPurchaseStep } from "../model/purchase-workflow";
import { purchaseError } from "../api/purchasing-api";
import { usePurchaseDirectory } from "./use-purchase-directory";
import { downloadPurchaseCsv, PURCHASE_EXPORT_EVENT } from "../model/purchase-export";
import { usePurchaseFlow } from "./use-purchase-flow";
import { PurchaseFlowHeader } from "./purchase-flow-header";
import { PurchaseDocumentActions, type PurchaseFormAction } from "./purchase-document-actions";
import { PurchaseRfqSupplier } from "./purchase-rfq-supplier";
import { purchaseStateLabels } from "../model/purchase-flow";
import { paymentEntries, PurchasePaymentDetailsForm } from "./purchase-payment-details";
import { PurchaseBillDetailsForm } from "./purchase-bill-details";
import { PurchaseReturnDetailsForm } from "./purchase-return-details";
import { PurchaseAssetDetailsDialog } from "@/features/fixed-assets/components/purchase-asset-details-dialog";
import { PurchaseAccounting } from "./purchase-accounting";
import { PurchaseBudgetFields } from "./purchase-budget-fields";
import { PurchaseLineTaxSelect } from "./purchase-line-tax-select";
import { MultiVendorPaymentSections } from "./multi-vendor-payment-sections";
import {
  cardEntry,
  governedEntry,
  inVendorOrder,
  mergeVendorCards,
  vendorCardsError,
  voucherDate,
  type VendorCard,
} from "../model/multi-vendor-payment";

import {
  parseReturnProduct,
  returnableLines,
  returnableQuantity,
  returnLine,
  returnProductOptions,
} from "../model/purchase-return";

const CUSTOM_PRODUCT_VALUE = "__custom_product__";
const newLine = (): PurchaseLine => ({
  id: `line-${crypto.randomUUID()}`,
  source_line_id: null,
  item_code: "",
  product_id: null,
  unit_id: undefined,
  unit_snapshot: undefined,
  product_name: "",
  description: "",
  quantity: "1",
  uom: "Each",
  unit_price: "0.00",
  tax_percent: "0",
});
/** Discounts and charges come from the approved source; a return never takes the bill's charges back. */
function inheritSource(kind: PurchaseKind, origin: PurchaseDocument, lines: PurchaseLine[]) {
  return inheritPurchaseAdjustments(
    kind === "return" ? { ...origin, additional_charges: [] } : origin,
    lines,
    kind === "receipt" || kind === "bill" || kind === "return" ? origin.source_consumption?.[kind] : undefined,
  );
}
export function PurchaseDocumentForm({
  company,
  kind,
  reference,
  options,
  suppliers,
  onMoreSuppliers,
  onClose,
  onNavigate,
  onDirtyChange,
}: {
  company: string;
  kind: PurchaseKind;
  reference?: string;
  options: ProcurementOptions;
  suppliers: Supplier[];
  onMoreSuppliers?: () => void;
  onClose: () => void;
  onNavigate: (page: string, reference?: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const { api, csrfToken, session } = useSession(),
    notify = useActionFeedback(),
    step = purchaseSteps.find((item) => item.kind === kind)!;
  const payment = kind === "payment" || kind === "multi_payment";
  const receiving = kind === "receipt";
  const returning = kind === "return";
  const unpricedLines = kind === "request" || kind === "rfq" || receiving;
  const pricedLineColumns = kind === "order" || kind === "bill" || returning;
  const [assetOptions, setAssetOptions] = useState<AssetOptions | null>(null),
    [assetOptionsError, setAssetOptionsError] = useState(""),
    [assetLineIndex, setAssetLineIndex] = useState<number | null>(null);
  useEffect(() => {
    if (kind !== "bill" || !session?.user.permissions.includes("assets.asset.read")) return;
    let active = true;
    api
      .getFixedAssetOptions(company)
      .then((value) => {
        if (active) setAssetOptions(value);
      })
      .catch(() => {
        if (active) {
          setAssetOptions(null);
          setAssetOptionsError("Asset Policies could not be loaded. Refresh the bill before entering asset details.");
        }
      });
    return () => {
      active = false;
    };
  }, [api, company, kind, session]);
  const [record, setRecord] = useState<PurchaseDocument | null>(null);
  const [allocationResult, setAllocationResult] = useState<{ key: string; source: PurchaseDocument | null } | null>(
    null,
  );
  const [manualAmounts, setManualAmounts] = useState<Set<string>>(new Set());
  const [vendorCards, setVendorCards] = useState<VendorCard[]>([]);
  const [customLines, setCustomLines] = useState<Set<string | number>>(new Set());
  const [selectedPaymentSupplier, setSelectedPaymentSupplier] = useState<Supplier | null>(null);
  const [input, setInput] = useState<SavePurchaseRequest>({
    company_id: company,
    kind,
    supplier_id: null,
    approver_id: null,
    invited_supplier_ids: [],
    source_id: null,
    document_date: new Date().toLocaleDateString("en-CA"),
    ...(kind === "bill" ? { bill_date: new Date().toLocaleDateString("en-CA"), payment_term: null } : {}),
    due_date: null,
    currency: payment ? "" : (options.currencies[0]?.code ?? ""),
    reference: "",
    notes: "",
    lines: kind === "request" ? [newLine()] : [],
    allocations: [],
    payment_details: payment ? { bank_account_id: "", entries: [] } : null,
  });
  const [taxChoices, setTaxChoices] = useState<TaxDefinition[]>([]),
    [taxSearch, setTaxSearch] = useState("");
  useEffect(() => {
    let cancelled = false;
    if (!session?.user.permissions.includes("finance.tax.read")) return;
    const timer = setTimeout(
      () =>
        Promise.all(
          ["purchases", "fixed_assets"].map((moduleContext) =>
            api.getTaxes(
              `?${new URLSearchParams({ company_id: company, status: "active", module: moduleContext, party: "supplier", as_of: input.bill_date ?? input.document_date, search: taxSearch, limit: "100" })}`,
            ),
          ),
        )
          .then((directories) => {
            if (!cancelled)
              setTaxChoices(
                directories
                  .flatMap((value) => value.items)
                  .filter((t) => t.treatment === "recoverable" && t.trigger === "recognition"),
              );
          })
          .catch(() => {
            if (!cancelled) setTaxChoices([]);
          }),
      150,
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [api, company, session, taxSearch, input.bill_date, input.document_date]);
  const [sources, setSources] = useState<PurchaseDocument[]>([]),
    [sourceCursors, setSourceCursors] = useState<Partial<Record<PurchaseKind, string | null>>>({});
  const [sourceSearch, setSourceSearch] = useState("");
  const sourceSupplierId = kind === "payment" || returning ? input.supplier_id : null;
  const sourceQuery = JSON.stringify([company, kind, payment ? "" : sourceSearch, sourceSupplierId]);
  const [loadedSourceQuery, setLoadedSourceQuery] = useState("");
  const sourceGeneration = useRef({ active: false });
  const [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(!!reference),
    [loadFailed, setLoadFailed] = useState(false),
    [sourcesLoading, setSourcesLoading] = useState(false),
    [error, setError] = useState(""),
    [dirty, setDirty] = useState(false),
    [reason, setReason] = useState("");
  const [reload, setReload] = useState(0);
  const [pendingAction, setPendingAction] = useState<"reject" | "cancel" | null>(null);
  const review = reference?.startsWith("review:") ?? false;
  const [approverName, setApproverName] = useState("");
  const selectedInput = useRef(input);
  useEffect(() => {
    selectedInput.current = input;
  }, [input]);
  const recordReference = useRef(reference);
  const operation = useRef(false),
    retries = useRef(new Map<string, { body: string; key: string }>());
  const permissions = session?.user.permissions ?? [];
  const editable = (!record || ["draft", "rejected"].includes(record.state)) && !session?.impersonation;
  const canSave =
    editable && permissions.includes(record ? "procurement.document.action" : "procurement.document.create");
  const canSubmit = editable && permissions.includes("procurement.document.submit");
  const canDecide =
    record?.state === "submitted" && permissions.includes("procurement.document.approve") && !session?.impersonation;
  const ownRecord =
    record?.created_by === session?.user.id ||
    record?.events.some(
      (event) => ["created", "saved", "submit"].includes(event.action) && event.actor_id === session?.user.id,
    );
  const canOverride =
    !!session?.user.roles.includes("super_administrator") && permissions.includes("platform.approval.override");
  const effectiveApprover = record?.request_approver_id ?? record?.approver_id ?? input.approver_id;
  const mayDecide =
    canDecide &&
    (!effectiveApprover || effectiveApprover === session?.user.id || (canOverride && ownRecord)) &&
    (!ownRecord || options.can_self_approve || canOverride);
  const assignedSelf = !!session && input.approver_id === session.user.id;
  const canSaveApprove =
    !payment &&
    canSubmit &&
    canSave &&
    assignedSelf &&
    permissions.includes("procurement.document.approve") &&
    !!(options.can_self_approve || canOverride);
  const next = nextPurchaseStep(kind);
  const allocationKey = `${company}:${kind}:${input.source_id ?? ""}:${editable}:${reload}`;
  const allocationSource = allocationResult?.key === allocationKey ? allocationResult.source : null;
  const allocationLoading =
    (kind === "receipt" || kind === "bill" || returning) &&
    !!input.source_id &&
    allocationResult?.key !== allocationKey;
  const canContinue =
    !!next &&
    ["request", "rfq", "order", "receipt"].includes(kind) &&
    permissions.includes("procurement.document.create") &&
    !session?.impersonation;
  const loadProducts = useCallback((query: string) => api.listPurchaseProducts(query), [api]);
  const loadApprovers = useCallback((query: string) => api.listPurchaseApprovers(query), [api]);
  const products = usePurchaseDirectory(company, loadProducts, canSave && kind === "request" && !loading);
  const approvers = usePurchaseDirectory(
    company,
    loadApprovers,
    (kind === "request" || payment) && canSave && !loading,
  );
  const flowReference = reference?.startsWith("from:")
    ? reference.slice(5)
    : reference?.startsWith("review:")
      ? reference.slice(7)
      : reference;
  const flow = usePurchaseFlow(
    company,
    payment || returning || loading ? null : (record?.id ?? input.source_id ?? flowReference ?? null),
    (record?.version ?? 0) + reload,
  );
  useEffect(() => {
    const exportRecord = () => {
      if (!record || dirty || busy || loading) {
        setError("Save the document and wait for changes to finish before exporting.");
        return;
      }
      downloadPurchaseCsv([record], `${record.code}.csv`);
    };
    window.addEventListener(PURCHASE_EXPORT_EVENT, exportRecord);
    return () => window.removeEventListener(PURCHASE_EXPORT_EVENT, exportRecord);
  }, [record, dirty, busy, loading]);
  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [dirty, onDirtyChange]);
  useEffect(() => {
    const handler = (event: BeforeUnloadEvent) => {
      if (dirty) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty]);
  const fromSource = useCallback(
    (source: PurchaseDocument, onlyLine?: string) => {
      setSources((current) => (current.some((item) => item.id === source.id) ? current : [source, ...current]));
      setInput((current) => ({
        ...current,
        approver_id: payment ? current.approver_id : (source.request_approver_id ?? source.approver_id ?? null),
        source_id: payment ? null : kind === "bill" && source.kind === "receipt" ? source.source_id : source.id,
        currency: source.currency,
        discount_amount: payment || returning ? undefined : source.discount_amount,
        additional_charges:
          payment || returning
            ? undefined
            : source.additional_charges?.map((charge) => ({
                ...charge,
                id: `charge-${crypto.randomUUID()}`,
                source_charge_id: charge.id,
              })),
        supplier_id:
          kind === "rfq"
            ? current.supplier_id
            : (source.supplier_id ??
              (source.kind === "rfq" && source.invited_supplier_ids.length === 1
                ? source.invited_supplier_ids[0]
                : null)),
        lines: payment
          ? []
          : returning
            ? returnableLines(source)
                .filter((line) => !onlyLine || line.id === onlyLine)
                .map((line) => returnLine(source, line))
            : source.lines.map((line) => ({
                ...line,
                id: `line-${crypto.randomUUID()}`,
                source_line_id: kind === "bill" && source.kind === "receipt" ? line.source_line_id : (line.id ?? null),
              })),
        allocations:
          payment && purchaseAvailableAmount(source) !== "0.00"
            ? [{ bill_id: source.id, amount: purchaseAvailableAmount(source) }]
            : [],
      }));
    },
    [kind, payment, returning],
  );
  useEffect(() => {
    const target = recordReference.current;
    if (!target) return;
    let active = true;
    api
      .getPurchaseDocument(
        target.startsWith("from:") ? target.slice(5) : target.startsWith("review:") ? target.slice(7) : target,
        company,
      )
      .then(async (result) => {
        if (!active) return;
        if (target.startsWith("from:")) {
          fromSource(result);
          if (kind === "bill" && result.kind === "receipt" && result.source_id) {
            const parent = await api.getPurchaseDocument(result.source_id, company);
            if (active) setSources((current) => [parent, ...current.filter((item) => item.id !== parent.id)]);
          }
          setDirty(true);
        } else {
          if (result.kind !== kind) throw new Error("Wrong Purchase form");
          setRecord(result);
          setManualAmounts(new Set(result.payment_details?.entries.map((entry) => entry.supplier_id) ?? []));
          setVendorCards([]);
          setApproverName(result.approver_name ?? "");
          setInput({
            company_id: company,
            kind,
            supplier_id: result.supplier_id,
            approver_id: result.request_approver_id ?? result.approver_id ?? null,
            source_id: result.source_id,
            invited_supplier_ids: result.invited_supplier_ids,
            document_date: result.document_date,
            bill_date: result.bill_date,
            payment_term: result.payment_term,
            due_date: result.due_date,
            currency: result.currency,
            reference: result.reference,
            notes: result.notes,
            lines: result.lines,
            discount_amount: result.discount_amount,
            additional_charges: result.additional_charges,
            allocations: result.allocations,
            payment_details: result.payment_details ?? null,
            expected_version: result.version,
          });
          const ids = [result.source_id, ...result.allocations.map((item) => item.bill_id)].filter(
            (id): id is string => !!id,
          );
          const linked = await Promise.all([...new Set(ids)].map((id) => api.getPurchaseDocument(id, company)));
          if (active)
            setSources((current) => [
              ...linked,
              ...current.filter((item) => !linked.some((existing) => existing.id === item.id)),
            ]);
        }
      })
      .catch((caught) => {
        if (active) {
          setError(purchaseError(caught));
          setLoadFailed(true);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [api, company, reference, kind, reload, fromSource]);
  useEffect(() => {
    const scope = { active: true };
    sourceGeneration.current = scope;
    if (kind === "request") return;
    let active = true;
    const timer = setTimeout(() => {
      setSourceCursors({});
      if ((kind === "payment" || kind === "return") && !sourceSupplierId) {
        setSources([]);
        setSourcesLoading(false);
        return;
      }
      setSourcesLoading(true);
      Promise.all(
        step.source.map((source) =>
          api
            .listPurchaseDocuments(
              `?${new URLSearchParams({ company_id: company, kind: source, state: "approved", search: payment ? "" : sourceSearch, ...(sourceSupplierId ? { supplier_id: sourceSupplierId } : {}), limit: "100" })}`,
            )
            .then((result) => ({ kind: source, result })),
        ),
      )
        .then((results) => {
          if (!active) return;
          setSources((current) => {
            const selected = new Set([
              selectedInput.current.source_id,
              ...selectedInput.current.allocations.map((item) => item.bill_id),
            ]);
            const incoming = results.flatMap((item) => item.result.items);
            return [
              ...current.filter(
                (item) =>
                  (selected.has(item.id) || kind === "multi_payment") &&
                  !incoming.some((other) => other.id === item.id),
              ),
              ...incoming,
            ];
          });
          setSourceCursors(Object.fromEntries(results.map((item) => [item.kind, item.result.next_cursor])));
          setLoadedSourceQuery(sourceQuery);
        })
        .catch((caught) => {
          if (active) setError(purchaseError(caught));
        })
        .finally(() => {
          if (active) setSourcesLoading(false);
        });
    }, 200);
    return () => {
      active = false;
      scope.active = false;
      clearTimeout(timer);
    };
  }, [api, company, kind, step, sourceSearch, payment, sourceSupplierId, sourceQuery, reload]);
  function change(patch: Partial<SavePurchaseRequest>) {
    setInput((current) => {
      let next = { ...current, ...patch };
      if ((kind === "receipt" || kind === "bill" || kind === "return") && patch.lines) {
        const origin =
          allocationSource?.id === next.source_id
            ? allocationSource
            : sources.find((item) => item.id === next.source_id);
        if (origin?.source_consumption) {
          try {
            next = { ...next, ...inheritSource(kind, origin, next.lines) };
          } catch {
            /* Incomplete quantities remain editable and are validated before save. */
          }
        }
      }
      if (payment && next.payment_details) {
        const details = { ...next.payment_details };
        delete details.fx_snapshot;
        next.payment_details = details;
      }
      return next;
    });
    setDirty(true);
  }
  const mergeLoadedBills = useCallback((items: PurchaseDocument[]) => {
    setSources((current) => [...current.filter((item) => !items.some((other) => other.id === item.id)), ...items]);
  }, []);
  function updateLine(index: number, patch: Partial<PurchaseLine>) {
    change({ lines: input.lines.map((line, i) => (i === index ? { ...line, ...patch } : line)) });
  }
  function isCustomLine(line: PurchaseLine, index: number) {
    return !line.product_id && (customLines.has(line.id ?? index) || !!(line.item_code || line.product_name));
  }
  function retryKey(action: string, payload: unknown) {
    const body = JSON.stringify(payload),
      previous = retries.current.get(action);
    if (previous?.body === body) return previous.key;
    const key = `purchase-${action}-${crypto.randomUUID()}`;
    retries.current.set(action, { body, key });
    return key;
  }
  async function persist() {
    if (allocationLoading) {
      setError("Wait for the approved source allocations to finish loading.");
      return null;
    }
    if (kind === "rfq" && !input.invited_supplier_ids.length) {
      setError("Select a supplier for the Request for Quotation.");
      return null;
    }
    const vendorError = kind === "multi_payment" ? vendorCardsError(multiVendorCards, input.allocations, sources) : "";
    if (vendorError) {
      setError(vendorError);
      return null;
    }
    const parsed = savePurchaseRequestSchema.safeParse({
      ...input,
      ...(kind === "multi_payment" ? { document_date: voucherDate(multiVendorCards, input.document_date) } : {}),
      payment_details: details,
    });
    if (!parsed.success) {
      setError(parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join(" "));
      return null;
    }
    const result = await api.savePurchaseDocument(
      record?.id ?? null,
      payment && parsed.data.payment_details ? { ...parsed.data, currency: undefined } : parsed.data,
      csrfToken(),
      retryKey("save", { id: record?.id ?? null, input: parsed.data }),
    );
    recordReference.current = result.record.id;
    window.history.replaceState(null, "", `#/purchases/${step.form}/${encodeURIComponent(result.record.id)}`);
    retries.current.delete("save");
    setRecord(result.record);
    setInput((current) => ({
      ...current,
      expected_version: result.record.version,
      document_date: result.record.document_date,
      currency: result.record.currency,
      lines: result.record.lines,
      discount_amount: result.record.discount_amount,
      additional_charges: result.record.additional_charges,
      approver_id: result.record.approver_id ?? null,
      payment_details: result.record.payment_details ?? null,
      bill_date: result.record.bill_date,
      payment_term: result.record.payment_term,
      due_date: result.record.due_date,
    }));
    setDirty(false);
    onDirtyChange?.(false);
    return result.record;
  }
  async function perform(action: PurchaseFormAction, continueFlow = false) {
    if (operation.current || loading) return;
    if (action === "save" && !canSave) return;
    if (action === "submit" && !canSubmit) return;
    if (action === "save_approve" && !canSaveApprove) return;
    if ((action === "approve" || action === "reject") && !mayDecide) return;
    if (action === "submit" && continueFlow && (kind === "request" || payment) && !input.approver_id) {
      setError("Select an approver before continuing.");
      return;
    }
    if ((action === "reject" || action === "cancel") && !reason.trim()) {
      setPendingAction(action);
      return;
    }
    operation.current = true;
    setBusy(true);
    setError("");
    try {
      let current = record;
      if (action === "save" || action === "submit" || action === "save_approve") {
        if (dirty || !current) {
          current = await persist();
          if (!current) return;
        }
        if (action === "save") {
          notify(`${current.code} saved.`);
          return;
        }
      }
      if (!current) return;
      const decisionAction = action === "save_approve" ? "approve" : action;
      if (action === "save_approve") {
        const submission = {
          company_id: company,
          expected_version: current.version,
          action: "submit" as const,
          reason: "Submitted for Purchase approval.",
        };
        const submitted = await api.actOnPurchaseDocument(
          current.id,
          submission,
          csrfToken(),
          retryKey("submit", { id: current.id, payload: submission }),
        );
        retries.current.delete("submit");
        current = submitted.record;
        // Retain the persisted submission when approval fails so retrying cannot
        // create or submit a duplicate document.
        setRecord(current);
        setInput((previous) => ({ ...previous, expected_version: submitted.record.version }));
      }
      const payload = {
        company_id: company,
        expected_version: current.version,
        action: decisionAction,
        reason:
          decisionAction === "approve"
            ? ""
            : reason.trim() ||
              (decisionAction === "submit"
                ? "Submitted for Purchase approval."
                : "Assigned creator approval via Purchase workflow."),
      };
      const result = await api.actOnPurchaseDocument(
        current.id,
        payload,
        csrfToken(),
        retryKey(decisionAction, { id: current.id, payload }),
      );
      retries.current.delete(decisionAction);
      setRecord(result.record);
      setInput((previous) => ({ ...previous, expected_version: result.record.version }));
      setDirty(false);
      onDirtyChange?.(false);
      setReason("");
      setPendingAction(null);
      notify(
        `${result.record.code} ${result.record.state}.${result.budget_warnings?.length ? ` ${result.budget_warnings.join(" ")}` : ""}`,
      );
      if (action === "submit" && continueFlow) {
        if (result.record.approver_id === session?.user.id) onNavigate(step.form, `review:${result.record.id}`);
      }
      if (decisionAction === "approve") {
        if (continueFlow && canContinue && next) onNavigate(next.form, `from:${result.record.id}`);
        else if (!continueFlow) onClose();
      }
    } catch (caught) {
      setError(purchaseError(caught));
    } finally {
      operation.current = false;
      setBusy(false);
    }
  }
  /** One return covers one bill, so picking a product also picks its bill. */
  async function selectReturnBill(id: string, onlyLine?: string) {
    if (!id) {
      change({ source_id: null, lines: [] });
      return;
    }
    setSourcesLoading(true);
    setError("");
    try {
      const bill = await api.getPurchaseDocument(id, company);
      setSources((current) => [bill, ...current.filter((item) => item.id !== bill.id)]);
      if (!returnableLines(bill).some((line) => !onlyLine || line.id === onlyLine))
        setError(`${onlyLine ? "This product" : "Every product"} on ${bill.code} is already returned.`);
      fromSource(bill, onlyLine);
      setDirty(true);
    } catch (caught) {
      setError(purchaseError(caught));
    } finally {
      setSourcesLoading(false);
    }
  }
  async function moreSources() {
    if (sourcesLoading || loadedSourceQuery !== sourceQuery) return;
    const scope = sourceGeneration.current;
    setSourcesLoading(true);
    try {
      const result = await Promise.all(
        step.source
          .filter((source) => sourceCursors[source])
          .map((source) =>
            api
              .listPurchaseDocuments(
                `?${new URLSearchParams({ company_id: company, kind: source, state: "approved", search: payment ? "" : sourceSearch, ...(sourceSupplierId ? { supplier_id: sourceSupplierId } : {}), limit: "100", cursor: sourceCursors[source]! })}`,
              )
              .then((result) => ({ kind: source, result })),
          ),
      );
      if (!scope.active) return;
      setSources((current) => [
        ...current,
        ...result
          .flatMap((item) => item.result.items)
          .filter((item) => !current.some((existing) => existing.id === item.id)),
      ]);
      setSourceCursors((current) => ({
        ...current,
        ...Object.fromEntries(result.map((item) => [item.kind, item.result.next_cursor])),
      }));
    } catch (caught) {
      if (scope.active) setError(purchaseError(caught));
    } finally {
      if (scope.active) setSourcesLoading(false);
    }
  }
  const source =
    allocationSource?.id === input.source_id ? allocationSource : sources.find((item) => item.id === input.source_id);
  let total = "—";
  let breakdown: ReturnType<typeof purchaseTotals> | null = null;
  let amountError = "";
  const paymentSuppliers = selectedPaymentSupplier
    ? [selectedPaymentSupplier, ...suppliers.filter((supplier) => supplier.id !== selectedPaymentSupplier.id)]
    : suppliers;
  const multiVendorCards =
    kind === "multi_payment"
      ? mergeVendorCards(vendorCards, input.allocations, sources, input.payment_details?.entries ?? [], {
          bank_account_id: input.payment_details?.bank_account_id,
          payment_date: input.document_date,
        })
      : [];
  const details =
    payment && input.payment_details
      ? {
          ...input.payment_details,
          ...(kind === "multi_payment"
            ? { bank_account_id: multiVendorCards.find((card) => card.bank_account_id)?.bank_account_id ?? "" }
            : {}),
          entries: inVendorOrder(paymentEntries(input, sources, paymentSuppliers), multiVendorCards).map((entry) =>
            governedEntry(
              {
                ...cardEntry(
                  entry,
                  multiVendorCards.find((card) => card.supplier_id === entry.supplier_id),
                ),
                amount: manualAmounts.has(entry.supplier_id)
                  ? multiVendorCards.find((card) => card.supplier_id === entry.supplier_id)?.amount || entry.amount
                  : (paymentEntries({ ...input, payment_details: null }, sources, paymentSuppliers).find(
                      (item) => item.supplier_id === entry.supplier_id,
                    )?.amount ?? "0.00"),
              },
              options.withholding_taxes ?? [],
            ),
          ),
        }
      : null;
  function changeVendorCards(next: VendorCard[], removed?: string) {
    setVendorCards(next);
    if (removed && !next.some((card) => card.supplier_id === removed)) {
      setManualAmounts((current) => {
        const remaining = new Set(current);
        remaining.delete(removed);
        return remaining;
      });
      change({
        allocations: input.allocations.filter(
          (allocation) => sources.find((bill) => bill.id === allocation.bill_id)?.supplier_id !== removed,
        ),
        payment_details: input.payment_details
          ? {
              ...input.payment_details,
              entries: input.payment_details.entries.filter((entry) => entry.supplier_id !== removed),
            }
          : null,
      });
    } else {
      // The first bank sets the voucher currency; its bills belong to that currency.
      const bank = options.bank_accounts?.find(
        (item) => item.id === next.find((card) => card.bank_account_id)?.bank_account_id,
      );
      if (bank && bank.currency !== input.currency) {
        setManualAmounts(new Set());
        change({
          currency: bank.currency,
          allocations: [],
          payment_details: input.payment_details ? { ...input.payment_details, entries: [] } : null,
        });
      } else change({});
    }
  }
  try {
    const preview =
      editable && (kind === "receipt" || kind === "bill" || returning) && source?.source_consumption
        ? { ...input, ...inheritSource(kind, source, input.lines) }
        : input;
    total = payment
      ? money(
          details
            ? details.entries.reduce((sum, entry) => sum + scaled(entry.amount, 2), 0n)
            : input.allocations.reduce((sum, item) => sum + scaled(item.amount, 2), 0n),
        )
      : (breakdown = purchaseTotals(preview.lines, preview)).total;
  } catch (error) {
    amountError = error instanceof Error ? error.message : "Complete the amounts to calculate the total.";
  }
  // A request's preferred supplier is a suggestion: another may still be chosen.
  const sourceSupplier =
    (source?.kind === "request" ? null : source?.supplier_id) ??
    (source?.kind === "rfq" && source.invited_supplier_ids.length === 1 ? source.invited_supplier_ids[0] : null);
  const sourceLocked = kind === "receipt" || kind === "bill" || returning;
  useEffect(() => {
    if (!sourceLocked || !input.source_id) return;
    let active = true;
    api
      .getPurchaseDocument(input.source_id, company)
      .then((origin) => {
        if (!active) return;
        setAllocationResult({ key: allocationKey, source: origin });
        setSources((current) => [origin, ...current.filter((item) => item.id !== origin.id)]);
        if (editable)
          setInput((current) => {
            try {
              return {
                ...current,
                ...inheritSource(kind, origin, current.lines),
              };
            } catch {
              return current;
            }
          });
      })
      .catch((caught) => {
        if (active) {
          setAllocationResult({ key: allocationKey, source: null });
          setError(purchaseError(caught));
        }
      });
    return () => {
      active = false;
    };
  }, [api, company, sourceLocked, kind, input.source_id, editable, allocationKey]);
  const currentSupplier = record?.supplier_id && !suppliers.some((item) => item.id === record.supplier_id);
  const returnProducts = returning
    ? returnProductOptions(
        sources.filter((item) => item.supplier_id === input.supplier_id),
        input.source_id,
        input.lines,
      )
    : [];
  const selectedReturnSupplier =
    selectedPaymentSupplier?.id === input.supplier_id ? selectedPaymentSupplier : undefined;
  const paymentBills = sources.filter(
    (bill) => bill.kind === "bill" && (kind === "multi_payment" || bill.supplier_id === input.supplier_id),
  );
  const approverControl =
    (kind === "request" && canSave) || payment ? (
      <SearchableSelect
        label="Purchase approver"
        value={input.approver_id ?? ""}
        placeholder="Select approver"
        disabled={!canSave || busy}
        options={[
          ...approvers.items.map((item) => ({
            value: item.id,
            label: item.id === session?.user.id ? `${item.name} (you)` : item.name,
            disabled: item.id === session?.user.id && !options.can_self_approve && !canOverride,
          })),
          ...(input.approver_id && !approvers.items.some((item) => item.id === input.approver_id)
            ? [
                {
                  value: input.approver_id,
                  label: approverName || record?.approver_name || "Selected approver",
                },
              ]
            : []),
        ]}
        search={approvers.search}
        onSearchChange={approvers.setSearch}
        loading={approvers.busy}
        onValueChange={(value) => {
          setApproverName(approvers.items.find((item) => item.id === value)?.name ?? "");
          change({ approver_id: value || null });
        }}
        footer={
          <div className="grid gap-1 text-sm">
            {approvers.error ? (
              <p role="alert" className="text-destructive">
                {approvers.error}{" "}
                <Button type="button" variant="link" onClick={approvers.retry}>
                  Retry
                </Button>
              </p>
            ) : null}
            {approvers.cursor ? (
              <Button type="button" variant="outline" disabled={approvers.busy} onClick={() => void approvers.more()}>
                Load more approvers
              </Button>
            ) : null}
          </div>
        }
      />
    ) : null;
  const approverField = approverControl ? (
    payment ? (
      <div className="grid min-w-0 gap-2 sm:col-span-2 sm:grid-cols-[7rem_minmax(0,1fr)] sm:items-center sm:gap-x-3">
        <span className="text-sm font-medium">Approver</span>
        {approverControl}
      </div>
    ) : (
      <LabeledField label="Approver">{approverControl}</LabeledField>
    )
  ) : null;
  const paymentSupplierField =
    kind === "payment" ? (
      <div className="grid min-w-0 gap-1.5 sm:col-span-2 sm:grid-cols-[7rem_minmax(0,1fr)] sm:items-center sm:gap-x-3">
        <span className="text-sm font-medium">Supplier *</span>
        <PurchaseRfqSupplier
          company={company}
          value={input.supplier_id ?? ""}
          name={record?.supplier_name ?? null}
          suppliers={suppliers}
          disabled={!canSave || busy}
          onValueChange={(supplier_id, supplier) => {
            setSelectedPaymentSupplier(supplier ?? null);
            setManualAmounts(new Set());
            change({
              supplier_id: supplier_id || null,
              allocations: [],
              payment_details: input.payment_details ? { ...input.payment_details, entries: [] } : null,
            });
          }}
        />
      </div>
    ) : null;
  if (loading)
    return (
      <WorkFormLayout>
        <p role="status">Loading the persisted Purchase form…</p>
      </WorkFormLayout>
    );
  if (loadFailed)
    return (
      <WorkFormLayout>
        <Alert variant="destructive">
          <AlertDescription>
            {error}{" "}
            <Button
              type="button"
              variant="link"
              onClick={() => {
                setLoading(true);
                setLoadFailed(false);
                setError("");
                setReload((value) => value + 1);
              }}
            >
              Retry loading record
            </Button>
            <Button type="button" variant="outline" onClick={onClose}>
              Close
            </Button>
          </AlertDescription>
        </Alert>
      </WorkFormLayout>
    );
  return (
    <WorkForm
      onSubmit={(event) => {
        event.preventDefault();
        void perform("save");
      }}
      className="grid min-w-0 gap-3"
      aria-label={`${step.label} form`}
      aria-busy={busy}
    >
      {!payment && !returning ? (
        <PurchaseFlowHeader
          flow={flow.flow}
          kind={kind}
          record={record}
          loading={flow.loading}
          error={flow.error}
          disabled={busy || dirty}
          canCreate={permissions.includes("procurement.document.create") && !session?.impersonation}
          onNavigate={onNavigate}
          onMore={() => void flow.more()}
          moreBusy={flow.moreBusy}
          onRetry={flow.retry}
        />
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong className="text-base">
          {step.label} ·{" "}
          {review ? `Review ${record?.code ?? "document"}` : (record?.code ?? "New draft · code assigned when saved")}
        </strong>
        <Badge variant="outline" className="capitalize">
          {record?.state ?? "draft"}
        </Badge>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
        <PurchaseDocumentActions
          kind={kind}
          record={record}
          canSave={canSave}
          canSubmit={canSubmit}
          canDecide={canDecide}
          mayDecide={!!mayDecide}
          canSaveApprove={canSaveApprove}
          approvalReasonRequired={false}
          deferActionReason
          canContinue={canContinue}
          canCancel={
            !!record &&
            ["draft", "rejected", "submitted"].includes(record.state) &&
            permissions.includes("procurement.document.action") &&
            !session?.impersonation
          }
          busy={busy}
          dirty={dirty}
          reason={reason}
          onAction={(action, continueFlow) => {
            if (action === "reject" || action === "cancel") {
              setPendingAction(action);
              setReason("");
            } else void perform(action, continueFlow);
          }}
        />
        {kind === "bill" &&
        record?.state === "approved" &&
        record.lines.some((line) => !line.asset_category_id) &&
        permissions.includes("procurement.document.create") &&
        !session?.impersonation ? (
          <Button
            type="button"
            variant="outline"
            disabled={busy || dirty}
            onClick={() => onNavigate("add-purchase-return", `from:${record.id}`)}
          >
            Purchase Return
          </Button>
        ) : null}
        {kind === "bill" &&
          record?.state === "approved" &&
          record.lines.some((line) => line.asset_category_id) &&
          permissions.includes("assets.asset.read") &&
          permissions.includes("assets.asset.return") &&
          !session?.impersonation && (
            <Button
              type="button"
              variant="outline"
              disabled={busy || dirty}
              onClick={() => onNavigate("purchase-bill-returns", record.id)}
            >
              Asset Return
            </Button>
          )}
        <ol aria-label="Document status" className="m-0 flex list-none flex-wrap gap-1 p-0 text-xs">
          {(["draft", "submitted", "approved"] as const).map((state) => (
            <li
              key={state}
              aria-current={(record?.state ?? "draft") === state ? "step" : undefined}
              className={`rounded-md border px-2 py-1 ${(record?.state ?? "draft") === state ? "border-primary bg-accent font-semibold text-accent-foreground" : "border-border text-muted-foreground"}`}
            >
              {purchaseStateLabels[state]}
            </li>
          ))}
          {record && ["rejected", "cancelled"].includes(record.state) ? (
            <li className="rounded-md border border-border px-2 py-1 font-semibold" aria-current="step">
              {purchaseStateLabels[record.state]}
            </li>
          ) : null}
        </ol>
        {record ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="print:hidden"
            disabled={busy || dirty}
            onClick={() => {
              setLoading(true);
              setLoadFailed(false);
              setError("");
              setReload((value) => value + 1);
            }}
          >
            Refresh status
          </Button>
        ) : null}
      </div>
      {pendingAction ? (
        <div className="grid gap-2 print:hidden">
          <LabeledField label={pendingAction === "reject" ? "Reason for rejection *" : "Reason for cancellation *"}>
            <Input
              maxLength={512}
              value={reason}
              disabled={busy || !!session?.impersonation}
              onChange={(event) => setReason(event.target.value)}
              placeholder="Enter a reason for this action"
            />
          </LabeledField>
          {pendingAction ? (
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                disabled={busy || dirty || !reason.trim()}
                onClick={() => void perform(pendingAction)}
              >
                {pendingAction === "reject" ? "Confirm rejection" : "Confirm cancellation"}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setPendingAction(null);
                  setReason("");
                }}
              >
                Keep document
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
      {record?.state === "submitted" && effectiveApprover ? (
        <p role="status" className="m-0 text-sm text-muted-foreground">
          {effectiveApprover === session?.user.id
            ? !mayDecide
              ? "Self-approval access is required to approve your own document."
              : "You are the assigned approver. You can approve when ready."
            : `Awaiting approval from ${record.request_approver_name ?? record.approver_name ?? "the assigned approver"}.`}
        </p>
      ) : null}
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>
            {error}
            {reference ? (
              <Button
                type="button"
                variant="link"
                disabled={busy}
                onClick={() => {
                  if (!dirty || window.confirm("Reload and discard unsaved changes?")) {
                    setDirty(false);
                    setLoading(true);
                    setLoadFailed(false);
                    setError("");
                    setReload((value) => value + 1);
                  }
                }}
              >
                Reload persisted record
              </Button>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}
      {payment ? (
        <PurchasePaymentDetailsForm
          input={input}
          value={details}
          bills={sources}
          suppliers={paymentSuppliers}
          options={options}
          disabled={!canSave || busy}
          approver={approverField}
          supplier={paymentSupplierField}
          onChange={(payment_details) => change({ payment_details })}
          onGrossChange={(supplier) => setManualAmounts((current) => new Set([...current, supplier]))}
          onBankChange={(bankAccountId) => {
            const bank = options.bank_accounts?.find((item) => item.id === bankAccountId);
            if (bankAccountId && !bank) return;
            const currency = bank?.currency ?? "";
            const currencyChanged = currency !== input.currency;
            if (currencyChanged) setManualAmounts(new Set());
            change({
              currency,
              ...(currencyChanged ? { allocations: [] } : {}),
              payment_details: {
                bank_account_id: bankAccountId,
                entries: currencyChanged ? [] : (details?.entries ?? []),
              },
            });
          }}
          onTermsChange={(patch) => change({ ...patch, due_date: null })}
          onEnableDetails={() => change({ payment_details: { bank_account_id: "", entries: [] } })}
        />
      ) : kind === "bill" ? (
        <PurchaseBillDetailsForm
          input={input}
          options={options}
          disabled={!canSave || busy}
          supplier={suppliers.find((supplier) => supplier.id === input.supplier_id)}
          supplierName={record?.supplier_name ?? source?.supplier_name}
          onChange={change}
          sourceField={
            <div className="grid min-w-0 gap-1.5 sm:grid-cols-[7rem_minmax(0,1fr)] sm:items-center sm:gap-x-3">
              <span className="text-sm font-medium">Purchase order *</span>
              <SearchableSelect
                label="Approved source *"
                required
                disabled={!canSave || busy}
                value={input.source_id ?? ""}
                placeholder="Select an approved purchase order"
                searchLabel="Search approved purchase orders"
                search={sourceSearch}
                onSearchChange={setSourceSearch}
                loading={sourcesLoading}
                options={sources
                  .filter((item) => item.kind === "order")
                  .map((item) => ({ value: item.id, label: `${item.code} · ${item.supplier_name ?? item.reference}` }))}
                onValueChange={(value) => {
                  const selected = sources.find((item) => item.id === value);
                  if (selected) {
                    fromSource(selected);
                    setDirty(true);
                  } else change({ source_id: null, lines: [], supplier_id: null });
                }}
                footer={
                  Object.values(sourceCursors).some(Boolean) ? (
                    <Button type="button" variant="link" disabled={sourcesLoading} onClick={() => void moreSources()}>
                      Load more source records
                    </Button>
                  ) : null
                }
              />
            </div>
          }
        />
      ) : returning ? (
        <PurchaseReturnDetailsForm
          input={input}
          options={options}
          disabled={!canSave || busy}
          supplier={suppliers.find((supplier) => supplier.id === input.supplier_id) ?? selectedReturnSupplier}
          bill={source}
          onChange={change}
          supplierField={
            <div className="grid min-w-0 gap-1.5 sm:grid-cols-[7rem_minmax(0,1fr)] sm:items-center sm:gap-x-3">
              <span className="text-sm font-medium">Vendor *</span>
              <PurchaseRfqSupplier
                label="Vendor *"
                company={company}
                value={input.supplier_id ?? ""}
                name={record?.supplier_name ?? source?.supplier_name ?? null}
                suppliers={suppliers}
                disabled={!canSave || busy}
                onValueChange={(supplier_id, supplier) => {
                  setSelectedPaymentSupplier(supplier ?? null);
                  setSourceSearch("");
                  change({ supplier_id: supplier_id || null, source_id: null, lines: [] });
                }}
              />
            </div>
          }
          billField={
            <div className="grid min-w-0 gap-1.5 sm:grid-cols-[7rem_minmax(0,1fr)] sm:items-center sm:gap-x-3">
              <span className="text-sm font-medium">Purchase bill *</span>
              <SearchableSelect
                label="Purchase bill *"
                required
                disabled={!canSave || busy || !input.supplier_id}
                value={input.source_id ?? ""}
                placeholder={input.supplier_id ? "Select a purchase bill" : "Select the vendor first"}
                searchLabel="Search purchase bills"
                search={sourceSearch}
                onSearchChange={setSourceSearch}
                loading={sourcesLoading}
                options={sources
                  .filter((item) => item.kind === "bill" && item.supplier_id === input.supplier_id)
                  .map((item) => ({
                    value: item.id,
                    label: `${item.code} · ${item.reference || item.document_date} · ${item.currency} ${item.total_amount}`,
                  }))}
                onValueChange={(value) => void selectReturnBill(value)}
                footer={
                  Object.values(sourceCursors).some(Boolean) ? (
                    <Button type="button" variant="link" disabled={sourcesLoading} onClick={() => void moreSources()}>
                      Load more bills
                    </Button>
                  ) : null
                }
              />
            </div>
          }
        />
      ) : (
        <fieldset disabled={!editable || busy} className="contents">
          <div className="grid items-start gap-3 rounded-lg border border-border bg-card p-3 sm:grid-cols-2 lg:grid-cols-4">
            {approverField}
            <LabeledField label="Document date *">
              <Input
                required
                type="date"
                value={input.document_date}
                onChange={(event) => change({ document_date: event.target.value })}
              />
            </LabeledField>
            <TransactionCurrencyField
              id="purchase-document-currency"
              className="gap-1.5 [&_label]:text-xs [&_label]:leading-tight"
              value={input.currency ?? ""}
              options={options.currencies}
              onChange={(currency) =>
                change({
                  currency,
                  ...(payment
                    ? {
                        allocations: [],
                        payment_details: input.payment_details ? { bank_account_id: "", entries: [] } : null,
                      }
                    : {}),
                })
              }
            />
            <LabeledField label="External reference">
              <Input
                maxLength={128}
                value={input.reference}
                onChange={(event) => change({ reference: event.target.value })}
              />
            </LabeledField>
            <LabeledField label="Due / expected date">
              <Input
                type="date"
                value={input.due_date ?? ""}
                onChange={(event) => change({ due_date: event.target.value || null })}
              />
            </LabeledField>
            {["order", "receipt", "bill"].includes(kind) ? (
              <LabeledField label="Supplier *" className="lg:col-span-2">
                <NativeSelect
                  className={purchaseSelectClass}
                  required
                  disabled={sourceLocked || !!sourceSupplier}
                  value={input.supplier_id ?? ""}
                  onChange={(event) =>
                    change({ supplier_id: event.target.value || null, allocations: payment ? [] : input.allocations })
                  }
                >
                  <option value="">Select supplier</option>
                  {suppliers.map((supplier) => (
                    <option
                      key={supplier.id}
                      value={supplier.id}
                      disabled={supplier.status !== "active" || supplier.risk_status === "blocked"}
                    >
                      {supplier.code} · {supplier.name}
                      {supplier.status !== "active" ? " · inactive" : ""}
                    </option>
                  ))}
                  {currentSupplier ? (
                    <option value={record!.supplier_id!}>{record!.supplier_name ?? "Saved supplier"}</option>
                  ) : null}
                  {input.supplier_id && !suppliers.some((item) => item.id === input.supplier_id) && !currentSupplier ? (
                    <option value={input.supplier_id}>{source?.supplier_name ?? "Selected supplier"}</option>
                  ) : null}
                </NativeSelect>
              </LabeledField>
            ) : null}
            {kind === "request" ? (
              <div className="grid min-w-0 gap-1.5 lg:col-span-2">
                <span className="text-sm font-medium">Preferred supplier</span>
                <PurchaseRfqSupplier
                  company={company}
                  value={input.supplier_id ?? ""}
                  name={record?.supplier_name ?? null}
                  suppliers={suppliers}
                  disabled={!canSave || busy}
                  optional
                  onValueChange={(value) => change({ supplier_id: value || null })}
                />
              </div>
            ) : null}
            {kind === "rfq" ? (
              <div className="grid min-w-0 gap-1.5 lg:col-span-2">
                <span className="text-sm font-medium">Supplier *</span>
                <PurchaseRfqSupplier
                  company={company}
                  value={
                    input.supplier_id ?? (input.invited_supplier_ids.length === 1 ? input.invited_supplier_ids[0] : "")
                  }
                  name={record?.supplier_name ?? null}
                  suppliers={suppliers}
                  disabled={!canSave || busy}
                  onValueChange={(value) =>
                    change({ supplier_id: value || null, invited_supplier_ids: value ? [value] : [] })
                  }
                />
                {input.invited_supplier_ids.length > 1 ? (
                  <p className="m-0 text-xs text-muted-foreground">
                    Saved suppliers:{" "}
                    {input.invited_supplier_ids
                      .map((id) => suppliers.find((supplier) => supplier.id === id)?.name ?? id)
                      .join(", ")}
                    . Select one supplier to replace these saved selections.
                  </p>
                ) : null}
              </div>
            ) : null}
            {kind !== "request" && kind !== "rfq" ? (
              <LabeledField label="Search approved source records" className="lg:col-span-2">
                <Input
                  placeholder="Code, supplier or reference"
                  value={sourceSearch}
                  onChange={(event) => setSourceSearch(event.target.value)}
                />
              </LabeledField>
            ) : null}
            {kind === "rfq" ? (
              <div className="grid min-w-0 gap-1.5 sm:col-span-2 lg:col-span-2">
                <span className="text-sm font-medium">Purchase Request *</span>
                <SearchableSelect
                  label="Purchase Request *"
                  required
                  value={input.source_id ?? ""}
                  placeholder="Select an approved Purchase Request"
                  disabled={!canSave || busy}
                  searchLabel="Search approved Purchase Requests"
                  search={sourceSearch}
                  onSearchChange={setSourceSearch}
                  loading={sourcesLoading}
                  options={sources
                    .filter((item) => item.kind === "request")
                    .map((item) => ({
                      value: item.id,
                      label: `${item.code} · ${item.reference || item.document_date}`,
                    }))}
                  onValueChange={(value) => {
                    const selected = sources.find((item) => item.id === value);
                    if (selected) {
                      fromSource(selected);
                      setDirty(true);
                    }
                  }}
                  footer={
                    Object.values(sourceCursors).some(Boolean) ? (
                      <Button type="button" variant="link" disabled={sourcesLoading} onClick={() => void moreSources()}>
                        Load more Purchase Requests
                      </Button>
                    ) : null
                  }
                />
              </div>
            ) : null}
            {kind !== "request" && kind !== "rfq" && !payment ? (
              <LabeledField label="Approved source *" className="sm:col-span-2 lg:col-span-2">
                <NativeSelect
                  className={purchaseSelectClass}
                  value={input.source_id ?? ""}
                  onChange={(event) => {
                    const selected = sources.find((item) => item.id === event.target.value);
                    if (selected) {
                      fromSource(selected);
                      setDirty(true);
                    } else change({ source_id: null, lines: [], supplier_id: null });
                  }}
                >
                  <option value="">
                    {sourcesLoading ? "Loading approved records…" : "Select source to copy its lines"}
                  </option>
                  {sources
                    .filter((item) => step.source.some((source) => source === item.kind))
                    .map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.code} · {(item.supplier_name ?? item.reference) || item.document_date}
                      </option>
                    ))}
                </NativeSelect>
              </LabeledField>
            ) : null}
            {kind !== "rfq" && (onMoreSuppliers || Object.values(sourceCursors).some(Boolean)) ? (
              <div className="flex flex-wrap gap-2 sm:col-span-2 lg:col-span-4">
                {onMoreSuppliers ? (
                  <Button type="button" size="sm" variant="outline" onClick={onMoreSuppliers}>
                    Load more suppliers
                  </Button>
                ) : null}
                {Object.values(sourceCursors).some(Boolean) ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={sourcesLoading}
                    onClick={() => void moreSources()}
                  >
                    Load more source records
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
        </fieldset>
      )}
      {kind === "multi_payment" ? (
        <MultiVendorPaymentSections
          company={company}
          input={input}
          details={details}
          cards={multiVendorCards}
          bills={sources}
          suppliers={paymentSuppliers}
          options={options}
          manualAmounts={manualAmounts}
          disabled={!canSave || busy}
          reserved={record?.state === "approved"}
          onCardsChange={changeVendorCards}
          onAllocationsChange={(allocations) => change({ allocations })}
          onEntryChange={(supplier, patch) => {
            if (!details) return;
            change({
              payment_details: {
                ...details,
                entries: details.entries.map((entry) =>
                  entry.supplier_id === supplier ? { ...entry, ...patch } : entry,
                ),
              },
            });
          }}
          onGrossChange={(supplier, manual) =>
            setManualAmounts((current) => {
              const next = new Set(current);
              if (manual) next.add(supplier);
              else next.delete(supplier);
              return next;
            })
          }
          onBillsLoaded={mergeLoadedBills}
        />
      ) : payment ? (
        <section
          className="min-w-0 overflow-hidden rounded-lg border border-border bg-card"
          aria-label="Bill allocations"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
            <div className="grid gap-1">
              <h2 className="m-0 text-section leading-tight font-semibold">Supplier bills</h2>
              <p className="m-0 text-xs text-muted-foreground">Select open bills to allocate this payment.</p>
            </div>
            <Badge variant="outline" aria-live="polite">
              {input.allocations.length} selected
            </Badge>
          </div>
          {/* eslint-disable jsx-a11y/no-noninteractive-tabindex -- WCAG 2.1.1: labelled read-only scroll regions need keyboard focus even when fieldset controls are disabled. */}
          <div
            role="region"
            aria-label="Bill allocations table"
            tabIndex={0}
            className="overflow-x-auto outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            {/* eslint-enable jsx-a11y/no-noninteractive-tabindex */}
            <fieldset disabled={!canSave || busy} className="m-0 min-w-0 border-0 p-0">
              <NativeTable className="w-full min-w-[1100px] border-collapse text-sm">
                <thead className="bg-muted text-left">
                  <tr>
                    {[
                      "Include",
                      "Document date",
                      "Bill date",
                      "Bill ID",
                      "Bill No.",
                      "Due date",
                      "Supplier",
                      "Currency",
                      "Allocation status",
                      "Original amount",
                      "Open balance",
                      "Discount",
                      "Payment",
                      "Total",
                    ].map((label) => (
                      <th key={label} scope="col" className="whitespace-nowrap px-3 py-2 font-medium">
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {paymentBills.map((bill) => {
                    const allocation = input.allocations.find((item) => item.bill_id === bill.id);
                    const available = purchaseAvailableAmount(bill);
                    return (
                      <tr
                        key={bill.id}
                        data-selected={allocation ? "true" : undefined}
                        className="border-t border-border data-[selected=true]:[&>td]:bg-accent!"
                      >
                        <td className="px-3 py-2">
                          <Checkbox
                            aria-label={`Include ${bill.code}`}
                            checked={!!allocation}
                            disabled={!allocation && (available === "0.00" || bill.currency !== input.currency)}
                            onCheckedChange={(checked) => {
                              let amount = scaled(available, 2);
                              if (checked && bill.supplier_id && manualAmounts.has(bill.supplier_id)) {
                                const gross = details?.entries.find(
                                  (entry) => entry.supplier_id === bill.supplier_id,
                                )?.amount;
                                try {
                                  const remaining =
                                    scaled(gross ?? "0", 2) -
                                    input.allocations.reduce(
                                      (sum, item) =>
                                        sources.find((source) => source.id === item.bill_id)?.supplier_id ===
                                        bill.supplier_id
                                          ? sum + scaled(item.amount, 2)
                                          : sum,
                                      0n,
                                    );
                                  if (remaining <= 0n) {
                                    setError("Increase the gross payment amount before selecting another bill.");
                                    return;
                                  }
                                  if (remaining < amount) amount = remaining;
                                } catch {
                                  setError("Enter a valid gross payment amount before selecting bills.");
                                  return;
                                }
                              }
                              change({
                                allocations: checked
                                  ? [...input.allocations, { bill_id: bill.id, amount: money(amount) }]
                                  : input.allocations.filter((item) => item.bill_id !== bill.id),
                              });
                            }}
                          />
                        </td>
                        <td className="whitespace-nowrap px-3 py-2">{bill.document_date}</td>
                        <td className="whitespace-nowrap px-3 py-2">{bill.bill_date ?? bill.document_date}</td>
                        <td className="whitespace-nowrap px-3 py-2">{bill.code}</td>
                        <td className="px-3 py-2">{bill.reference || "—"}</td>
                        <td className="whitespace-nowrap px-3 py-2">{bill.due_date ?? "—"}</td>
                        <td className="px-3 py-2">{bill.supplier_name}</td>
                        <td className="px-3 py-2">{bill.currency}</td>
                        <td className="px-3 py-2">
                          <Badge variant="outline">
                            {available === "0.00"
                              ? "Fully allocated"
                              : bill.reserved_amount !== "0.00"
                                ? "Partially allocated"
                                : "Unallocated"}
                          </Badge>
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">{bill.total_amount}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{available}</td>
                        <td className="px-3 py-2">
                          <Input
                            className="min-w-24"
                            aria-label={`Discount ${bill.code}`}
                            inputMode="decimal"
                            disabled={!allocation}
                            value={allocation?.discount ?? (allocation ? "0.00" : "")}
                            onChange={(event) =>
                              change({
                                allocations: input.allocations.map((item) =>
                                  item.bill_id === bill.id ? { ...item, discount: event.target.value } : item,
                                ),
                              })
                            }
                          />
                        </td>
                        <td className="px-3 py-2">
                          <Input
                            className="min-w-28"
                            aria-label={`Allocate ${bill.code}`}
                            inputMode="decimal"
                            disabled={!allocation}
                            value={allocation?.amount ?? ""}
                            onChange={(event) =>
                              change({
                                allocations: input.allocations.map((item) =>
                                  item.bill_id === bill.id ? { ...item, amount: event.target.value } : item,
                                ),
                              })
                            }
                          />
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {(() => {
                            try {
                              return allocation
                                ? money(scaled(allocation.amount, 2) + scaled(allocation.discount ?? "0", 2))
                                : "0.00";
                            } catch {
                              return "—";
                            }
                          })()}
                        </td>
                      </tr>
                    );
                  })}
                  {!paymentBills.length ? (
                    <tr>
                      <td colSpan={14} className="px-3 py-6 text-center text-muted-foreground">
                        {sourcesLoading
                          ? "Loading supplier bills…"
                          : kind === "payment" && !input.supplier_id
                            ? "Select a supplier to load its bills."
                            : "No approved bills are available for this supplier."}
                      </td>
                    </tr>
                  ) : null}
                </tbody>
                <tfoot className="border-t border-border bg-muted font-medium">
                  <tr>
                    <td colSpan={11} className="px-3 py-2">
                      Totals · {input.currency}
                    </td>
                    {["discount", "amount", "total"].map((field) => (
                      <td key={field} className="px-3 py-2 text-right tabular-nums">
                        {(() => {
                          try {
                            return money(
                              input.allocations.reduce(
                                (sum, item) =>
                                  sum +
                                  (field === "discount"
                                    ? scaled(item.discount ?? "0", 2)
                                    : field === "amount"
                                      ? scaled(item.amount, 2)
                                      : scaled(item.amount, 2) + scaled(item.discount ?? "0", 2)),
                                0n,
                              ),
                            );
                          } catch {
                            return "—";
                          }
                        })()}
                      </td>
                    ))}
                  </tr>
                </tfoot>
              </NativeTable>
            </fieldset>
          </div>
          {Object.values(sourceCursors).some(Boolean) ? (
            <div className="border-t border-border px-3 py-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={sourcesLoading || loadedSourceQuery !== sourceQuery}
                onClick={() => void moreSources()}
              >
                {sourcesLoading ? "Loading bills…" : "Load more bills"}
              </Button>
            </div>
          ) : null}
          <p className="m-0 border-t border-border px-3 py-2 text-xs text-muted-foreground">
            Select checkboxes to allocate open balances; edit Payment for a partial allocation. Fully allocated bills
            remain visible. Only {input.currency} bills can be included.
          </p>
        </section>
      ) : (
        <section
          className="min-w-0 overflow-hidden rounded-lg border border-border bg-card"
          aria-label="Purchase lines"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
            <h2 className="m-0 text-section leading-tight font-semibold">Products and services</h2>
            {kind === "request" ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!editable || busy || input.lines.length >= 100}
                onClick={() => change({ lines: [...input.lines, newLine()] })}
              >
                Add line
              </Button>
            ) : null}
            {returning && canSave ? (
              <div className="w-full sm:w-96">
                <SearchableSelect
                  label="Add product to return"
                  disabled={busy || !input.supplier_id || sourcesLoading || input.lines.length >= 100}
                  value=""
                  placeholder={
                    !input.supplier_id
                      ? "Select the vendor first"
                      : sourcesLoading
                        ? "Loading products…"
                        : returnProducts.length
                          ? "Add product to return"
                          : "No more products to return"
                  }
                  searchLabel="Search products to return"
                  options={returnProducts}
                  onValueChange={(value) => {
                    const picked = parseReturnProduct(value);
                    if (!picked) return;
                    const line = source?.lines.find((item) => item.id === picked.line);
                    if (source && source.id === picked.bill && line)
                      change({ lines: [...input.lines, returnLine(source, line)] });
                    else void selectReturnBill(picked.bill, picked.line);
                  }}
                />
              </div>
            ) : null}
          </div>
          {/* eslint-disable jsx-a11y/no-noninteractive-tabindex -- WCAG 2.1.1: labelled read-only scroll regions need keyboard focus even when fieldset controls are disabled. */}
          <div
            role="region"
            aria-label="Products and services table"
            tabIndex={0}
            className="overflow-x-auto outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            {/* eslint-enable jsx-a11y/no-noninteractive-tabindex */}
            <fieldset disabled={!editable || busy} className="m-0 min-w-0 border-0 p-0">
              <NativeTable
                data-print-lines
                presentation="document"
                className={`w-full table-fixed border-collapse text-sm [&_td]:align-top print:min-w-0 print:table-auto ${unpricedLines ? "min-w-[680px]" : pricedLineColumns ? "min-w-[1400px]" : "min-w-[1080px]"}`}
              >
                <colgroup className="print:hidden">
                  {unpricedLines ? (
                    <>
                      <col className="w-[30%]" />
                      <col className="w-[30%]" />
                      <col className="w-[15%]" />
                      <col className="w-[15%]" />
                      <col className="w-[10%]" />
                    </>
                  ) : pricedLineColumns ? (
                    <>
                      <col className="w-[17%]" />
                      <col className="w-[20%]" />
                      <col className="w-[8%]" />
                      <col className="w-[8%]" />
                      <col className="w-[9%]" />
                      <col className="w-[8%]" />
                      <col className="w-[15%]" />
                      <col className="w-[10%]" />
                      <col className="w-[5%]" />
                    </>
                  ) : (
                    <>
                      <col className="w-[25%]" />
                      <col className="w-[20%]" />
                      <col className="w-[12%]" />
                      <col className="w-[10%]" />
                      <col className="w-[13%]" />
                      <col className="w-[10%]" />
                      <col className="w-[10%]" />
                    </>
                  )}
                </colgroup>
                <thead className="bg-muted text-left">
                  <tr>
                    <th scope="col" className="hidden px-2 py-2 font-medium print:table-cell">
                      Product Code
                    </th>
                    <th scope="col" className="hidden px-2 py-2 font-medium print:table-cell">
                      Product Name
                    </th>
                    {[
                      "Product code · name",
                      receiving ? "Description" : "Description *",
                      ...(unpricedLines || pricedLineColumns ? ["Unit *", "Quantity *"] : ["Quantity *", "Unit *"]),
                      ...(unpricedLines
                        ? []
                        : pricedLineColumns
                          ? ["Unit price", "Discount", "Tax", "Amount"]
                          : ["Unit price", "Tax"]),
                      "Actions",
                    ].map((label) => (
                      <th
                        key={label}
                        scope="col"
                        className={`px-2 py-2 font-medium ${label === "Product code · name" || label === "Actions" ? "print:hidden" : ""}`}
                      >
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {input.lines.map((line, index) => {
                    const lineAmount = breakdown?.lines[index]?.total;
                    const discountInput = (
                      <Input
                        id={`purchase-discount-${line.id ?? index}`}
                        aria-label={`Line ${index + 1} discount`}
                        disabled={sourceLocked}
                        inputMode="decimal"
                        value={line.discount_amount ?? "0.00"}
                        onChange={(event) => updateLine(index, { discount_amount: event.target.value })}
                      />
                    );
                    const quantityCell = (
                      <td className="p-2">
                        <Input
                          aria-label={`Line ${index + 1} quantity`}
                          required
                          inputMode="decimal"
                          value={line.quantity}
                          onChange={(event) => updateLine(index, { quantity: event.target.value })}
                        />
                        {returning && editable && source ? (
                          <p className="m-0 mt-1 text-xs text-muted-foreground print:hidden">
                            {(() => {
                              const billed = source.lines.find((item) => item.id === line.source_line_id);
                              return billed ? `Can return ${returnableQuantity(source, billed)}` : null;
                            })()}
                          </p>
                        ) : null}
                      </td>
                    );
                    return (
                      <tr key={line.id} className="border-t border-border align-top">
                        <td className="hidden p-2 print:table-cell">{line.item_code}</td>
                        <td className="hidden p-2 print:table-cell">{line.product_name ?? ""}</td>
                        <td className="p-2 print:hidden">
                          {kind === "request" ? (
                            <div className="grid gap-2">
                              <SearchableSelect
                                label={`Line ${index + 1} product`}
                                value={line.product_id ?? (isCustomLine(line, index) ? CUSTOM_PRODUCT_VALUE : "")}
                                placeholder="Select product or service"
                                disabled={!canSave || busy}
                                options={[
                                  { value: CUSTOM_PRODUCT_VALUE, label: "Enter custom product / service" },
                                  ...products.items.map((item) => ({
                                    value: item.id,
                                    label: `${item.code} · ${item.name}`,
                                  })),
                                  ...(line.product_id && !products.items.some((item) => item.id === line.product_id)
                                    ? [
                                        {
                                          value: line.product_id,
                                          label: `${line.item_code} · ${line.product_name ?? ""}`,
                                        },
                                      ]
                                    : []),
                                ]}
                                search={products.search}
                                searchLabel={`Search products and services for line ${index + 1}`}
                                onSearchChange={products.setSearch}
                                loading={products.busy}
                                onValueChange={(value) => {
                                  if (value === CUSTOM_PRODUCT_VALUE) {
                                    setCustomLines((current) => new Set(current).add(line.id ?? index));
                                    updateLine(index, {
                                      product_id: null,
                                      unit_id: undefined,
                                      unit_snapshot: undefined,
                                      ...(line.product_id ? { item_code: "", product_name: "" } : {}),
                                    });
                                    return;
                                  }
                                  setCustomLines((current) => {
                                    const next = new Set(current);
                                    next.delete(line.id ?? index);
                                    return next;
                                  });
                                  const selected = products.items.find((item) => item.id === value);
                                  if (selected)
                                    updateLine(index, {
                                      product_id: selected.id,
                                      unit_id: undefined,
                                      unit_snapshot: undefined,
                                      item_code: selected.code,
                                      product_name: selected.name,
                                      uom: selected.uom,
                                      description: line.description || selected.name,
                                    });
                                  else if (!value)
                                    updateLine(index, {
                                      product_id: null,
                                      unit_id: undefined,
                                      unit_snapshot: undefined,
                                      item_code: "",
                                      product_name: "",
                                    });
                                }}
                                footer={
                                  <div className="grid gap-1 text-sm">
                                    {products.error ? (
                                      <p role="alert" className="text-destructive">
                                        {products.error}{" "}
                                        <Button type="button" variant="link" onClick={products.retry}>
                                          Retry
                                        </Button>
                                      </p>
                                    ) : null}
                                    {products.cursor ? (
                                      <Button
                                        type="button"
                                        variant="outline"
                                        disabled={products.busy}
                                        onClick={() => void products.more()}
                                      >
                                        Load more products
                                      </Button>
                                    ) : null}
                                  </div>
                                }
                              />
                              {isCustomLine(line, index) ? (
                                <div className="grid gap-2">
                                  <Input
                                    aria-label={`Line ${index + 1} item code`}
                                    placeholder="Custom code"
                                    maxLength={64}
                                    value={line.item_code}
                                    onChange={(event) => updateLine(index, { item_code: event.target.value })}
                                  />
                                  <Input
                                    aria-label={`Line ${index + 1} product name`}
                                    placeholder="Product / service name"
                                    maxLength={200}
                                    value={line.product_name ?? ""}
                                    onChange={(event) => updateLine(index, { product_name: event.target.value })}
                                  />
                                </div>
                              ) : null}
                            </div>
                          ) : (
                            <span className="block break-words py-2">
                              {[line.item_code, line.product_name].filter(Boolean).join(" · ") || "Custom service"}
                            </span>
                          )}
                        </td>
                        <td className="p-2">
                          {receiving ? (
                            <span className="block break-words py-2">{line.description}</span>
                          ) : (
                            <Input
                              aria-label={`Line ${index + 1} description`}
                              required
                              maxLength={500}
                              value={line.description}
                              onChange={(event) => updateLine(index, { description: event.target.value })}
                            />
                          )}
                          {!receiving &&
                          !returning &&
                          kind !== "request" &&
                          (options.asset_categories?.length || line.asset_category_id) ? (
                            <NativeSelect
                              className={`${purchaseSelectClass} mt-2`}
                              aria-label={`Line ${index + 1} asset category`}
                              value={line.asset_category_id ?? ""}
                              onChange={(event) => {
                                if (
                                  line.asset_registration &&
                                  !window.confirm("Changing the category clears the saved asset details. Continue?")
                                )
                                  return;
                                const category = assetOptions?.categories.find(
                                  (value) => value.id === event.target.value,
                                );
                                updateLine(index, {
                                  asset_category_id: event.target.value || undefined,
                                  ...(!event.target.value &&
                                  (line.tax_snapshot?.module === "fixed_assets" ||
                                    taxChoices.some(
                                      (tax) => tax.id === line.tax_definition_id && tax.module === "fixed_assets",
                                    ))
                                    ? { tax_definition_id: undefined, tax_snapshot: undefined, tax_percent: "0" }
                                    : {}),
                                  nominal_account_id: category?.asset_account_id,
                                  create_fixed_asset: false,
                                  asset_registration: undefined,
                                });
                              }}
                            >
                              <option value="">Expense / inventory purchase</option>
                              {options.asset_categories?.map((category) => (
                                <option key={category.id} value={category.id}>
                                  Fixed asset · {category.code} · {category.name}
                                </option>
                              ))}
                            </NativeSelect>
                          ) : null}
                          {!receiving && !returning && kind !== "request" && kind !== "rfq" && (
                            <PurchaseBudgetFields
                              line={line}
                              index={index}
                              options={options}
                              disabled={!canSave || busy || (["receipt", "bill"].includes(kind) && !!input.source_id)}
                              onChange={(patch) => updateLine(index, patch)}
                            />
                          )}
                          {kind === "bill" &&
                          options.nominals?.some(
                            (nominal) => nominal.id === line.nominal_account_id && nominal.fixed_asset,
                          ) ? (
                            <div className="mt-2 flex flex-wrap items-center gap-2">
                              <label
                                htmlFor={`purchase-create-asset-${line.id ?? index}`}
                                className="inline-flex items-center gap-2 text-sm"
                              >
                                <Checkbox
                                  id={`purchase-create-asset-${line.id ?? index}`}
                                  checked={line.create_fixed_asset ?? false}
                                  onCheckedChange={(checked) => {
                                    if (
                                      !checked &&
                                      line.asset_registration &&
                                      !window.confirm("Remove the saved asset registration details?")
                                    )
                                      return;
                                    updateLine(index, {
                                      create_fixed_asset: checked === true,
                                      ...(!checked ? { asset_registration: undefined } : {}),
                                    });
                                  }}
                                />
                                Create Fixed Asset
                              </label>
                              {line.create_fixed_asset && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  disabled={!assetOptions || !line.asset_category_id || !breakdown}
                                  onClick={() => setAssetLineIndex(index)}
                                >
                                  {line.asset_registration ? "Edit Asset Details" : "Add Asset Details"}
                                </Button>
                              )}
                              {line.create_fixed_asset && !line.asset_category_id && (
                                <span className="text-xs text-destructive">
                                  Configure an asset category for this nominal first.
                                </span>
                              )}
                              {line.create_fixed_asset && assetOptionsError && (
                                <span role="alert" className="text-xs text-destructive">
                                  {assetOptionsError}
                                </span>
                              )}
                              {line.asset_registration && (
                                <span className="text-xs text-muted-foreground">
                                  {line.asset_registration.units.length} individual asset details saved
                                </span>
                              )}
                            </div>
                          ) : null}
                        </td>
                        {!unpricedLines && !pricedLineColumns && quantityCell}
                        <td className="p-2">
                          {line.product_id && kind === "request" ? (
                            <ProductUnitSelect
                              surface="purchases"
                              company={company}
                              product={line.product_id}
                              quantity={line.quantity}
                              value={line.unit_id}
                              fallback={line.uom}
                              label={`Line ${index + 1} unit`}
                              disabled={sourceLocked}
                              onChange={(id, name) => {
                                if (
                                  Number(line.unit_price) > 0 &&
                                  !window.confirm("Changing this unit clears the saved unit price. Continue?")
                                )
                                  return;
                                updateLine(index, {
                                  unit_id: id,
                                  uom: name,
                                  unit_price: "0.00",
                                  unit_snapshot: undefined,
                                });
                              }}
                            />
                          ) : (
                            <>
                              <Input
                                aria-label={`Line ${index + 1} unit`}
                                required
                                disabled={kind !== "request" || !!line.product_id}
                                maxLength={32}
                                value={line.uom}
                                onChange={(event) => updateLine(index, { uom: event.target.value })}
                              />
                              {!receiving && kind !== "rfq" && line.unit_snapshot ? (
                                <p className="mt-1 text-xs text-muted-foreground">
                                  {line.unit_snapshot.base_quantity} {line.unit_snapshot.base_unit_name}
                                </p>
                              ) : null}
                            </>
                          )}
                        </td>
                        {(unpricedLines || pricedLineColumns) && quantityCell}
                        {!unpricedLines && (
                          <>
                            <td className="p-2">
                              <Input
                                aria-label={`Line ${index + 1} unit price`}
                                disabled={sourceLocked}
                                inputMode="decimal"
                                value={line.unit_price}
                                onChange={(event) => updateLine(index, { unit_price: event.target.value })}
                              />
                              {!pricedLineColumns && (
                                <label
                                  htmlFor={`purchase-discount-${line.id ?? index}`}
                                  className="mt-2 grid gap-1 text-xs text-muted-foreground"
                                >
                                  Line discount
                                  {discountInput}
                                </label>
                              )}
                            </td>
                            {pricedLineColumns && <td className="p-2">{discountInput}</td>}
                            <td className="p-2">
                              <PurchaseLineTaxSelect
                                line={line}
                                index={index}
                                taxes={taxChoices.filter(
                                  (tax) => tax.module === "purchases" || !!line.asset_category_id,
                                )}
                                canReadDefinitions={!!session?.user.permissions.includes("finance.tax.read")}
                                disabled={sourceLocked}
                                onChange={(patch) => updateLine(index, patch)}
                                onSearchChange={setTaxSearch}
                              />
                            </td>
                            {pricedLineColumns && (
                              <td className="p-2">
                                <output
                                  aria-label={`Line ${index + 1} amount`}
                                  className="block py-2 text-right tabular-nums"
                                >
                                  {lineAmount !== undefined
                                    ? `${input.currency} ${formatPurchaseMoney(lineAmount)}`
                                    : "—"}
                                </output>
                              </td>
                            )}
                          </>
                        )}
                        <td className="p-2 print:hidden">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`Delete line ${index + 1}`}
                            title={`Delete line ${index + 1}`}
                            disabled={!returning && input.lines.length === 1}
                            onClick={() => change({ lines: input.lines.filter((_, i) => i !== index) })}
                          >
                            <Trash2 aria-hidden="true" />
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </NativeTable>
            </fieldset>
          </div>
          {!input.lines.length ? (
            <p className="m-0 px-3 py-6 text-sm text-muted-foreground">
              {returning
                ? "Select the vendor, then add the products you are returning."
                : "Select an approved source document to load its products."}
            </p>
          ) : null}
        </section>
      )}
      {!payment && !receiving && !returning && kind !== "request" && (
        <details
          className="min-w-0 rounded-lg border border-border bg-card p-3"
          open={!!input.additional_charges?.length || undefined}
        >
          <summary className="cursor-pointer text-sm font-semibold focus-visible:outline-ring">
            Discounts and additional charges
          </summary>
          <fieldset disabled={!editable || busy || sourceLocked} className="mt-3 grid min-w-0 gap-3 border-0 p-0">
            <LabeledField label={`Overall purchase discount (${input.currency})`}>
              <Input
                aria-label="Overall purchase discount"
                inputMode="decimal"
                value={input.discount_amount ?? "0.00"}
                onChange={(event) => change({ discount_amount: event.target.value })}
              />
            </LabeledField>
            {(input.additional_charges ?? []).map((charge, index) => {
              const update = (patch: Partial<typeof charge>) =>
                change({
                  additional_charges: input.additional_charges!.map((item, itemIndex) =>
                    itemIndex === index ? { ...item, ...patch } : item,
                  ),
                });
              return (
                <div
                  key={charge.id}
                  className="grid min-w-0 gap-3 rounded-md border border-border p-3 sm:grid-cols-2 lg:grid-cols-3"
                >
                  <LabeledField label="Charge type">
                    <NativeSelect
                      aria-label={`Charge ${index + 1} type`}
                      className={purchaseSelectClass}
                      value={charge.type}
                      onChange={(event) => update({ type: event.target.value === "freight" ? "freight" : "other" })}
                    >
                      <option value="freight">Freight</option>
                      <option value="other">Other expense</option>
                    </NativeSelect>
                  </LabeledField>
                  <LabeledField label="Description *">
                    <Input
                      aria-label={`Charge ${index + 1} description`}
                      required
                      maxLength={500}
                      value={charge.description}
                      onChange={(event) => update({ description: event.target.value })}
                    />
                  </LabeledField>
                  <LabeledField label={`Amount (${input.currency})`}>
                    <Input
                      aria-label={`Charge ${index + 1} amount`}
                      inputMode="decimal"
                      value={charge.amount}
                      onChange={(event) => update({ amount: event.target.value })}
                    />
                  </LabeledField>
                  <LabeledField label="Expense account">
                    <NativeSelect
                      aria-label={`Charge ${index + 1} account`}
                      className={purchaseSelectClass}
                      value={charge.nominal_account_id ?? ""}
                      onChange={(event) => update({ nominal_account_id: event.target.value || undefined })}
                    >
                      <option value="">Select expense account</option>
                      {options.nominals
                        ?.filter((nominal) => nominal.type === "expense")
                        .map((nominal) => (
                          <option key={nominal.id} value={nominal.id}>
                            {nominal.code} · {nominal.name}
                          </option>
                        ))}
                    </NativeSelect>
                  </LabeledField>
                  <LabeledField label="Tax %">
                    <Input
                      aria-label={`Charge ${index + 1} tax percent`}
                      inputMode="decimal"
                      disabled={!!charge.tax_definition_id}
                      value={charge.tax_percent}
                      onChange={(event) => update({ tax_percent: event.target.value })}
                    />
                  </LabeledField>
                  {session?.user.permissions.includes("finance.tax.read") && (
                    <LabeledField label="Tax definition">
                      <NativeSelect
                        aria-label={`Charge ${index + 1} tax definition`}
                        className={purchaseSelectClass}
                        value={charge.tax_definition_id ?? ""}
                        onChange={(event) => {
                          const choice = taxChoices.find((item) => item.id === event.target.value);
                          update({
                            tax_definition_id: choice?.id,
                            tax_snapshot: undefined,
                            tax_percent: choice?.rate ?? "0",
                          });
                        }}
                      >
                        <option value="">Manual tax</option>
                        {taxChoices
                          .filter((tax) => tax.module === "purchases")
                          .map((tax) => (
                            <option key={tax.id} value={tax.id}>
                              {tax.code} · {tax.print_label || tax.name} · {tax.name}
                            </option>
                          ))}
                        {charge.tax_definition_id && !taxChoices.some((tax) => tax.id === charge.tax_definition_id) && (
                          <option value={charge.tax_definition_id}>Saved tax · {charge.tax_percent}%</option>
                        )}
                      </NativeSelect>
                    </LabeledField>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label={`Remove charge ${index + 1}`}
                    onClick={() =>
                      change({
                        additional_charges: input.additional_charges!.filter((_, itemIndex) => itemIndex !== index),
                      })
                    }
                  >
                    Remove charge
                  </Button>
                </div>
              );
            })}
            {!sourceLocked && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="justify-self-start"
                disabled={(input.additional_charges?.length ?? 0) >= 30}
                onClick={() =>
                  change({
                    additional_charges: [
                      ...(input.additional_charges ?? []),
                      {
                        id: `charge-${crypto.randomUUID()}`,
                        type: "freight",
                        description: "",
                        amount: "0.00",
                        tax_percent: "0",
                      },
                    ],
                  })
                }
              >
                Add charge
              </Button>
            )}
          </fieldset>
        </details>
      )}
      {!payment && !receiving && kind !== "request" && (
        <section
          aria-label={returning ? "Total Return Amount" : "Total Purchase Amount"}
          className="grid min-w-0 gap-3 rounded-lg border border-border bg-muted/40 p-4 sm:grid-cols-[minmax(0,1fr)_minmax(16rem,24rem)]"
        >
          <div>
            <h2 className="m-0 text-section leading-tight font-semibold">
              {returning ? "Total Return Amount" : "Total Purchase Amount"}
            </h2>
            <p className="m-0 mt-1 text-sm text-muted-foreground">
              {input.lines.length} product / service line(s) · {input.currency}
            </p>
          </div>
          <dl className="m-0 grid grid-cols-[1fr_auto] gap-x-6 gap-y-2 text-sm" aria-live="polite" aria-atomic="true">
            {(
              [
                ["Subtotal", breakdown?.subtotal],
                ["Total Discount", breakdown?.discount],
                ["Total Tax", breakdown?.tax],
                ["Additional Charges", breakdown?.additional_charges],
                ["Grand Total", breakdown?.total],
              ] as const
            ).map(([label, amount]) => (
              <div
                key={label}
                className={`col-span-2 grid grid-cols-subgrid ${label === "Grand Total" ? "mt-1 border-t border-border pt-3 text-lg font-semibold" : ""}`}
              >
                <dt>{label}</dt>
                <dd className="m-0 text-right tabular-nums">
                  {amount !== undefined ? `${input.currency} ${formatPurchaseMoney(amount)}` : "—"}
                </dd>
              </div>
            ))}
          </dl>
          {amountError && (
            <p role="status" className="m-0 text-sm text-destructive sm:col-span-2">
              {amountError}
            </p>
          )}
          {allocationLoading && (
            <p role="status" className="m-0 text-sm text-muted-foreground sm:col-span-2">
              Loading approved source allocations…
            </p>
          )}
        </section>
      )}
      <LabeledField label={returning ? "Reason for return / notes" : "Notes / business purpose"}>
        <Textarea
          rows={2}
          disabled={!editable || busy}
          maxLength={2000}
          value={input.notes}
          onChange={(event) => change({ notes: event.target.value })}
        />
      </LabeledField>
      {payment && (
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-y border-border py-3">
          <span className="text-sm text-muted-foreground">
            {payment
              ? `${input.allocations.length} bill allocation(s)`
              : `${input.lines.length} product / service line(s)`}
          </span>
          <strong className="text-lg tabular-nums">
            Total {input.currency} {record && !dirty ? record.total_amount : total}
          </strong>
        </div>
      )}
      {returning ? (
        <p className="m-0 text-xs text-muted-foreground">
          Approval confirms the products going back to the vendor. The vendor balance changes when Finance posts the
          credit note.
        </p>
      ) : null}
      {kind === "receipt" || kind === "bill" ? (
        <p className="m-0 text-xs text-muted-foreground">
          {kind === "receipt"
            ? "Record partial deliveries against the approved order. Approval rechecks the remaining ordered quantity. This receipt does not post a stock or accounting ledger entry."
            : "Approval matches this bill to the approved order and products already received. It does not post an accounts-payable journal."}
        </p>
      ) : null}
      {record?.state === "approved" && (record.kind === "bill" || returning || payment) ? (
        <PurchaseAccounting
          key={`${record.id}:${record.version}`}
          record={record}
          disabled={busy || dirty}
          onReview={() => onNavigate("supplier-currency-accounts", record.id)}
          onSetup={() => onNavigate("supplier-currency-accounts", "accounting-setup")}
        />
      ) : null}
      {payment ? (
        <p className="m-0 text-xs text-muted-foreground">
          This is a payment instruction. Approval reserves these allocations; it does not transfer funds or mark the
          bills paid.
        </p>
      ) : null}
      <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3 print:hidden">
        {record ? (
          <Button
            type="button"
            variant="outline"
            disabled={dirty || busy}
            onClick={() => downloadPurchaseCsv([record], `${record.code}.csv`)}
          >
            Export CSV
          </Button>
        ) : null}
        <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
          Close
        </Button>
      </footer>
      {record?.events.length ? (
        <details className="rounded-lg border border-border bg-card p-3">
          <summary className="cursor-pointer text-sm font-medium">Record history</summary>
          <ol className="mt-3 grid gap-2 pl-5 text-xs text-muted-foreground">
            {record.events.map((event, index) => (
              <li key={index}>
                {event.action} · {event.actor_id} · {event.occurred_at}
                <span className="block">{event.reason}</span>
              </li>
            ))}
          </ol>
        </details>
      ) : null}
      {record?.source_id ? (
        <Button
          className="w-fit"
          type="button"
          variant="link"
          onClick={() => {
            const source = sources.find((item) => item.id === record.source_id);
            if (source) {
              const route = purchaseSteps.find((step) => step.kind === source.kind)!;
              onNavigate(route.form, source.id);
            }
          }}
        >
          Open source {record.source_code}
        </Button>
      ) : null}
      {assetLineIndex !== null &&
        assetOptions &&
        input.lines[assetLineIndex]?.asset_category_id &&
        (() => {
          const line = input.lines[assetLineIndex]!,
            category = assetOptions.categories.find((value) => value.id === line.asset_category_id);
          return category ? (
            <PurchaseAssetDetailsDialog
              key={line.id}
              company={input.company_id}
              line={line}
              netAmount={breakdown?.lines[assetLineIndex]?.net}
              category={category}
              options={assetOptions}
              currency={input.currency}
              date={input.bill_date ?? input.document_date}
              onClose={() => setAssetLineIndex(null)}
              onSave={(registration) => {
                updateLine(assetLineIndex, { asset_registration: registration, create_fixed_asset: true });
                setAssetLineIndex(null);
              }}
            />
          ) : null;
        })()}
    </WorkForm>
  );
}
