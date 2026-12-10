"use client";

import { NativeSelect } from "@/components/ui/native-select";
import { WorkTable } from "@/shared/ui/work-table";

import { useEffect, useMemo, useRef, useState } from "react";
import { Trash2 } from "lucide-react";
import type {
  BankReconciliationDirectory,
  BankReconciliationState,
  BankReconciliationSummary,
} from "@nexora/contracts";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ApiError } from "@/lib/api/generated";
import { useSession } from "@/lib/session/session-provider";
import { BankingApiClient } from "../api/banking-client";

export interface BankingReconciliationRegisterProps {
  onAction?: (action: string, subject?: string) => void;
  onOpen: (recordId: string) => void;
}

function errorMessage(error: unknown) {
  if (error instanceof ApiError) {
    return `${error.message}${error.correlationId ? ` Reference: ${error.correlationId}` : ""}`;
  }
  return "The reconciliation register could not be loaded. Check the API connection and try again.";
}

export function bankReconciliationStateLabel(state: BankReconciliationState) {
  switch (state) {
    case "draft":
      return "Draft";
    case "in_progress":
      return "In progress";
    case "submitted":
      return "Waiting for approval";
    case "approved":
      return "Approved";
  }
}

function methodLabel(method: BankReconciliationSummary["method"]) {
  return method === "statement_import" ? "Statement import" : "Manual tick";
}

function formatAmount(amount: string, currency: string) {
  const value = Number(amount);
  if (!Number.isFinite(value)) return `${currency} ${amount}`;
  return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(value);
}

export function BankingReconciliationRegister({ onAction, onOpen }: BankingReconciliationRegisterProps) {
  const { api, session, csrfToken } = useSession();
  const client = useMemo(() => new BankingApiClient(api), [api]);
  const canRead = session?.user.permissions.includes("banking.reconciliation.read") ?? false;
  const canDelete = !!session?.user.permissions.includes("banking.reconciliation.match") && !session?.impersonation;
  const [pendingDelete, setPendingDelete] = useState<{ record: BankReconciliationSummary; key: string } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const deleteLock = useRef(false);
  const [deleteError, setDeleteError] = useState("");
  const [noCompany, setNoCompany] = useState(false);
  const [companyId, setCompanyId] = useState("");
  const [bankAccountId, setBankAccountId] = useState("");
  const [state, setState] = useState<BankReconciliationState | "">("");
  const [method, setMethod] = useState<"statement_import" | "manual_tick" | "">("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [search, setSearch] = useState("");
  const [records, setRecords] = useState<BankReconciliationSummary[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  async function deleteReconciliation() {
    if (!pendingDelete || !canDelete || deleteLock.current) return;
    deleteLock.current = true;
    setDeleting(true);
    setDeleteError("");
    try {
      await client.deleteReconciliation(
        pendingDelete.record.id,
        { expected_version: pendingDelete.record.version, reason: "Deleted unsubmitted reconciliation." },
        csrfToken(),
        pendingDelete.key,
      );
      setRecords((current) => current.filter((record) => record.id !== pendingDelete.record.id));
      setPendingDelete(null);
    } catch (caught) {
      setDeleteError(
        caught instanceof ApiError
          ? errorMessage(caught)
          : "The reconciliation could not be deleted. Check your connection and retry.",
      );
    } finally {
      deleteLock.current = false;
      setDeleting(false);
    }
  }

  async function loadDirectory(input: {
    selectedCompanyId: string;
    selectedBankAccountId?: string;
    selectedState?: BankReconciliationState | "";
    selectedMethod?: "statement_import" | "manual_tick" | "";
    selectedDateFrom?: string;
    selectedDateTo?: string;
    selectedSearch?: string;
    cursor?: string;
    append?: boolean;
  }) {
    const result: BankReconciliationDirectory = await client.reconciliations({
      company_id: input.selectedCompanyId,
      bank_account_id: input.selectedBankAccountId || undefined,
      state: input.selectedState || undefined,
      method: input.selectedMethod || undefined,
      statement_date_from: input.selectedDateFrom || undefined,
      statement_date_to: input.selectedDateTo || undefined,
      search: input.selectedSearch?.trim() || undefined,
      limit: 50,
      cursor: input.cursor,
    });
    setRecords((current) => (input.append ? [...current, ...result.items] : result.items));
    setNextCursor(result.next_cursor);
  }

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        if (!canRead) return;
        const directory = await client.companies();
        if (!active) return;
        setNoCompany(directory.items.length === 0);
        const initialCompanyId = directory.items[0]?.id ?? "";
        setCompanyId(initialCompanyId);
        if (!initialCompanyId) return;
        const loadedRecords = await client.reconciliations({ company_id: initialCompanyId, limit: 50 });
        if (!active) return;
        setRecords(loadedRecords.items);
        setNextCursor(loadedRecords.next_cursor);
      } catch (caught) {
        if (active) setError(errorMessage(caught));
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [canRead, client]);

  async function applyFilters() {
    if (!companyId) return;
    setLoading(true);
    setError("");
    try {
      await loadDirectory({
        selectedCompanyId: companyId,
        selectedBankAccountId: bankAccountId,
        selectedState: state,
        selectedMethod: method,
        selectedDateFrom: dateFrom,
        selectedDateTo: dateTo,
        selectedSearch: search,
      });
      onAction?.("Filter", "Bank reconciliations");
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setLoading(false);
    }
  }

  async function loadMore() {
    if (!companyId || !nextCursor) return;
    setLoading(true);
    setError("");
    try {
      await loadDirectory({
        selectedCompanyId: companyId,
        selectedBankAccountId: bankAccountId,
        selectedState: state,
        selectedMethod: method,
        selectedDateFrom: dateFrom,
        selectedDateTo: dateTo,
        selectedSearch: search,
        cursor: nextCursor,
        append: true,
      });
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setLoading(false);
    }
  }

  const liveRecords = records.filter((record) => record.state !== "approved");
  const bankAccounts = [
    ...new Map(
      records.map((record) => [
        record.bank_account_id,
        {
          id: record.bank_account_id,
          account_name: record.bank_account_name,
          currency: record.balances.currency,
        },
      ]),
    ).values(),
  ];
  const awaitingApproval = records.filter((record) => record.state === "submitted").length;
  const openItems = liveRecords.reduce(
    (total, record) => total + record.balances.unmatched_statement_count + record.balances.unmatched_ledger_count,
    0,
  );
  const differences = [...new Set(liveRecords.map((record) => record.balances.currency))].map((currency) => ({
    currency,
    amount: liveRecords
      .filter((record) => record.balances.currency === currency)
      .reduce((total, record) => total + Number(record.balances.difference), 0),
  }));

  if (!canRead) {
    return (
      <Alert variant="destructive">
        <AlertTitle>Permission required</AlertTitle>
        <AlertDescription>banking.reconciliation.read is required.</AlertDescription>
      </Alert>
    );
  }

  return (
    <div className="space-y-3">
      {error ? (
        <Alert variant="destructive">
          <AlertTitle>Reconciliations could not be loaded</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {!error && noCompany ? (
        <Alert variant="destructive">
          <AlertTitle>Company unavailable</AlertTitle>
          <AlertDescription>Your session has no authorized company for bank reconciliations.</AlertDescription>
        </Alert>
      ) : null}

      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="Loaded reconciliation summary">
        <Summary
          label="Live reconciliations"
          value={String(liveRecords.length)}
          detail="Draft, in progress or awaiting approval"
        />
        <Summary
          label="Awaiting approval"
          value={String(awaitingApproval)}
          detail="Balanced and submitted for sign-off"
        />
        <Summary
          label="Open items"
          value={String(openItems)}
          detail="Unmatched statement and ledger lines"
          warning={openItems > 0}
        />
        <Summary
          label="Difference to explain"
          value={
            differences.length
              ? differences.map((item) => formatAmount(String(item.amount), item.currency)).join(" · ")
              : "—"
          }
          detail="Across the currently loaded live records"
          warning={differences.some((item) => item.amount !== 0)}
        />
      </section>

      <section className="rounded-lg border border-border bg-card">
        <div className="grid gap-3 border-b border-border p-3 md:grid-cols-3 xl:grid-cols-6">
          <NativeSelect
            aria-label="Bank account"
            className="h-(--nx-control-height-sm) rounded-md border border-input bg-background px-2 text-sm"
            value={bankAccountId}
            onChange={(event) => setBankAccountId(event.target.value)}
          >
            <option value="">All Bank Accounts</option>
            {bankAccounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.account_name} · {account.currency}
              </option>
            ))}
          </NativeSelect>
          <NativeSelect
            aria-label="Reconciliation status"
            className="h-(--nx-control-height-sm) rounded-md border border-input bg-background px-2 text-sm"
            value={state}
            onChange={(event) => setState(event.target.value as BankReconciliationState | "")}
          >
            <option value="">All statuses</option>
            <option value="draft">Draft</option>
            <option value="in_progress">In progress</option>
            <option value="submitted">Waiting for approval</option>
            <option value="approved">Approved</option>
          </NativeSelect>
          <NativeSelect
            aria-label="Reconciliation method"
            className="h-(--nx-control-height-sm) rounded-md border border-input bg-background px-2 text-sm"
            value={method}
            onChange={(event) => setMethod(event.target.value as typeof method)}
          >
            <option value="">All methods</option>
            <option value="statement_import">Statement import</option>
            <option value="manual_tick">Manual tick</option>
          </NativeSelect>
          <Input
            aria-label="Statement date from"
            type="date"
            value={dateFrom}
            onChange={(event) => setDateFrom(event.target.value)}
          />
          <Input
            aria-label="Statement date to"
            type="date"
            value={dateTo}
            onChange={(event) => setDateTo(event.target.value)}
          />
          <div className="flex gap-2">
            <Input
              aria-label="Search reconciliations"
              placeholder="Reference or account"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            <Button type="button" disabled={loading} onClick={() => void applyFilters()}>
              Search
            </Button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <WorkTable
            keyboardScroll
            continuation={{
              cursor: nextCursor,
              hasMore: !!nextCursor,
              busy: !!loading,
              loadMore: () => void loadMore(),
            }}
            tableId="app/features/banking/views/banking-reconciliation-register:1"
            className="w-full min-w-[1050px] border-collapse text-sm"
          >
            <thead className="bg-primary text-primary-foreground">
              <tr>
                <th className="px-3 py-1.5 text-left font-medium">Reconciliation</th>
                <th className="px-3 py-1.5 text-left font-medium">Bank Account</th>
                <th className="px-3 py-1.5 text-left font-medium">Statement / Period</th>
                <th className="px-3 py-1.5 text-left font-medium">Method</th>
                <th className="px-3 py-1.5 text-right font-medium">Closing balance</th>
                <th className="px-3 py-1.5 text-right font-medium">Difference</th>
                <th className="px-3 py-1.5 text-right font-medium">Open items</th>
                <th className="px-3 py-1.5 text-left font-medium">Status</th>
                <th className="px-3 py-1.5 text-center font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading && records.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-8 text-center text-muted-foreground">
                    Loading reconciliations…
                  </td>
                </tr>
              ) : null}
              {!loading && records.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-8 text-center text-muted-foreground">
                    No reconciliation records match the current filters. Import a statement or start a new
                    reconciliation.
                  </td>
                </tr>
              ) : null}
              {records.map((record) => (
                <tr key={record.id} className="border-t border-border">
                  <td className="px-3 py-1.5">
                    <button
                      type="button"
                      className="font-medium text-primary hover:underline"
                      onClick={() => onOpen(record.id)}
                    >
                      {record.id}
                    </button>
                    <span className="block text-xs text-muted-foreground">v{record.version}</span>
                  </td>
                  <td className="px-3 py-1.5">{record.bank_account_name}</td>
                  <td className="px-3 py-1.5">
                    <span>
                      {record.statement_reference} · {record.statement_date}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      {record.period_start} to {record.period_end}
                    </span>
                  </td>
                  <td className="px-3 py-1.5">{methodLabel(record.method)}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">
                    {formatAmount(record.balances.closing_statement_balance, record.balances.currency)}
                  </td>
                  <td className="px-3 py-1.5 text-right tabular-nums">
                    {formatAmount(record.balances.difference, record.balances.currency)}
                  </td>
                  <td className="px-3 py-1.5 text-right tabular-nums">
                    {record.balances.unmatched_statement_count + record.balances.unmatched_ledger_count}
                  </td>
                  <td className="px-3 py-1.5">
                    <Badge variant={record.state === "submitted" ? "default" : "outline"}>
                      {bankReconciliationStateLabel(record.state)}
                    </Badge>
                  </td>
                  <td className="px-3 py-1.5 text-center">
                    {canDelete && ["draft", "in_progress"].includes(record.state) ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                        aria-label={`Delete reconciliation ${record.statement_reference}`}
                        title="Delete draft or in-progress reconciliation"
                        disabled={loading || deleting}
                        onClick={() => {
                          setDeleteError("");
                          setPendingDelete({ record, key: crypto.randomUUID() });
                        }}
                      >
                        <Trash2 aria-hidden="true" className="size-4" />
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </WorkTable>
        </div>
        <div className="flex items-center justify-between gap-3 border-t border-border px-4 py-3 text-xs text-muted-foreground">
          <span>{records.length} reconciliation record(s) loaded</span>
        </div>
      </section>
      <Dialog
        open={!!pendingDelete}
        onOpenChange={(open) => {
          if (!open && !deleteLock.current) setPendingDelete(null);
        }}
      >
        <DialogContent showCloseButton={!deleting}>
          <DialogHeader>
            <DialogTitle>Delete reconciliation?</DialogTitle>
            <DialogDescription>
              Remove {pendingDelete?.record.statement_reference} from the register? Its audit history will be retained.
              Bank transactions will remain unchanged.
            </DialogDescription>
          </DialogHeader>
          {deleteError ? (
            <Alert variant="destructive">
              <AlertTitle>Reconciliation could not be deleted</AlertTitle>
              <AlertDescription>{deleteError}</AlertDescription>
            </Alert>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={deleting} onClick={() => setPendingDelete(null)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={deleting || !canDelete}
              onClick={() => void deleteReconciliation()}
            >
              {deleting ? "Deleting…" : "Delete reconciliation"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Summary({
  label,
  value,
  detail,
  warning = false,
}: {
  label: string;
  value: string;
  detail: string;
  warning?: boolean;
}) {
  return (
    <article
      className={`rounded-lg border bg-card p-4 ${warning ? "border-[var(--nx-warning-border)]/50" : "border-border"}`}
    >
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      <strong className="mt-1 block text-xl font-semibold tabular-nums">{value}</strong>
      <small className="mt-1 block text-xs text-muted-foreground">{detail}</small>
    </article>
  );
}
