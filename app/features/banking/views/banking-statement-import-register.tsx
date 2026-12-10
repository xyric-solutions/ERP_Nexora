"use client";

import { NativeSelect } from "@/components/ui/native-select";
import { WorkTable, WorkPagination } from "@/shared/ui/work-table";
import { WorkForm } from "@/shared/ui/work-form";

import { useEffect, useMemo, useRef, useState } from "react";
import type {
  BankStatementImportDirectory,
  BankStatementImportOptions,
  BankStatementImportSummary,
} from "@nexora/contracts";
import { Eye, Plus, Search, Trash2, X } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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

export interface BankingStatementImportRegisterProps {
  onAddNew: () => void;
  onOpen: (importId: string) => void;
}

function errorMessage(error: unknown) {
  if (error instanceof ApiError) {
    return `${error.message}${error.correlationId ? ` Reference: ${error.correlationId}` : ""}`;
  }
  return "The statement-import work page could not be loaded. Check the API connection and try again.";
}

function formatDate(value: string | null) {
  if (!value) return "—";
  const [year, month, day] = value.split("-");
  return year && month && day ? `${day}/${month}/${year}` : value;
}

function stateLabel(state: BankStatementImportSummary["state"]) {
  switch (state) {
    case "uploaded":
      return "Uploaded";
    case "draft":
      return "Draft";
    case "validated":
      return "Validated";
    case "finalized":
      return "Finalized";
    case "rejected":
      return "Rejected";
  }
}

export function BankingStatementImportRegister({ onAddNew, onOpen }: BankingStatementImportRegisterProps) {
  const { api, session, csrfToken } = useSession();
  const client = useMemo(() => new BankingApiClient(api), [api]);
  const permissions = session?.user.permissions ?? [];
  const canRead = permissions.includes("banking.statement_import.read");
  const canCreate = permissions.includes("banking.statement_import.create") && !session?.impersonation;
  const canDelete = permissions.includes("banking.statement_import.update") && !session?.impersonation;
  const [pendingDelete, setPendingDelete] = useState<{ record: BankStatementImportSummary; key: string } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const deleteLock = useRef(false);

  async function deleteDraft() {
    if (!pendingDelete || !canDelete || deleteLock.current) return;
    deleteLock.current = true;
    setDeleting(true);
    setDeleteError("");
    try {
      await client.deleteStatementImport(
        pendingDelete.record.id,
        { expected_version: pendingDelete.record.version, reason: "Deleted draft statement import." },
        csrfToken(),
        pendingDelete.key,
      );
      setRecords((current) => current.filter((record) => record.id !== pendingDelete.record.id));
      setSelected((current) => {
        const next = new Set(current);
        next.delete(pendingDelete.record.id);
        return next;
      });
      setPendingDelete(null);
    } catch (caught) {
      setDeleteError(
        caught instanceof ApiError
          ? errorMessage(caught)
          : "The draft statement could not be deleted. Check your connection and retry.",
      );
    } finally {
      deleteLock.current = false;
      setDeleting(false);
    }
  }

  const [noCompany, setNoCompany] = useState(false);
  const [companyId, setCompanyId] = useState("");
  const [options, setOptions] = useState<BankStatementImportOptions | null>(null);
  const [bankAccountId, setBankAccountId] = useState("");
  const [reference, setReference] = useState("");
  const [records, setRecords] = useState<BankStatementImportSummary[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pageSize, setPageSize] = useState(25);
  const [pageIndex, setPageIndex] = useState(0);
  const [pageCursors, setPageCursors] = useState<(string | undefined)[]>([undefined]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  async function queryDirectory(input: {
    selectedCompanyId: string;
    selectedBankAccountId?: string;
    selectedReference?: string;
    limit?: number;
    cursor?: string;
  }) {
    return client.statementImports({
      company_id: input.selectedCompanyId,
      bank_account_id: input.selectedBankAccountId || undefined,
      search: input.selectedReference?.trim() || undefined,
      limit: input.limit ?? pageSize,
      cursor: input.cursor,
    });
  }

  function applyDirectory(result: BankStatementImportDirectory, nextPageIndex: number) {
    setRecords(result.items);
    setNextCursor(result.next_cursor);
    setPageIndex(nextPageIndex);
    setSelected(new Set());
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
        const [loadedOptions, imports] = await Promise.all([
          client.statementImportOptions({ company_id: initialCompanyId }),
          client.statementImports({ company_id: initialCompanyId, limit: 25 }),
        ]);
        if (!active) return;
        setOptions(loadedOptions);
        applyDirectory(imports, 0);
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

  async function runQuery(
    input: {
      nextCompanyId?: string;
      nextBankAccountId?: string;
      nextReference?: string;
      nextPageSize?: number;
      cursor?: string;
      targetPage?: number;
    } = {},
  ) {
    const selectedCompanyId = input.nextCompanyId ?? companyId;
    if (!selectedCompanyId) return;
    setLoading(true);
    setError("");
    try {
      const result = await queryDirectory({
        selectedCompanyId,
        selectedBankAccountId: input.nextBankAccountId ?? bankAccountId,
        selectedReference: input.nextReference ?? reference,
        limit: input.nextPageSize ?? pageSize,
        cursor: input.cursor,
      });
      applyDirectory(result, input.targetPage ?? 0);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setLoading(false);
    }
  }

  async function clearFilters() {
    setBankAccountId("");
    setReference("");
    setPageCursors([undefined]);
    await runQuery({ nextBankAccountId: "", nextReference: "" });
  }

  async function search() {
    setPageCursors([undefined]);
    await runQuery();
  }

  async function changePageSize(nextPageSize: number) {
    setPageSize(nextPageSize);
    setPageCursors([undefined]);
    await runQuery({ nextPageSize });
  }

  async function nextPage() {
    if (!nextCursor) return;
    const targetPage = pageIndex + 1;
    setPageCursors((current) => [...current.slice(0, targetPage), nextCursor]);
    await runQuery({ cursor: nextCursor, targetPage });
  }

  async function previousPage() {
    if (pageIndex === 0) return;
    const targetPage = pageIndex - 1;
    await runQuery({ cursor: pageCursors[targetPage], targetPage });
  }

  function toggleAll(checked: boolean) {
    setSelected(checked ? new Set(records.map((record) => record.id)) : new Set());
  }

  function toggleRecord(recordId: string, checked: boolean) {
    setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(recordId);
      else next.delete(recordId);
      return next;
    });
  }

  if (!canRead) {
    return (
      <Alert variant="destructive">
        <AlertTitle>Permission required</AlertTitle>
        <AlertDescription>banking.statement_import.read is required.</AlertDescription>
      </Alert>
    );
  }

  const firstRow = records.length ? pageIndex * pageSize + 1 : 0;
  const lastRow = records.length ? firstRow + records.length - 1 : 0;

  return (
    <section aria-labelledby="statement-import-register-heading" className="space-y-3">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
          <h1 id="statement-import-register-heading" className="tracking-tight text-page leading-tight font-semibold">
            Import Statement
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">Review imported Bank Statements or start a new upload.</p>
        </div>
        <Button type="button" disabled={!canCreate} className="h-(--nx-control-height-sm)" onClick={onAddNew}>
          <Plus aria-hidden="true" className="size-4" />
          Add New
        </Button>
      </header>

      {error ? (
        <Alert variant="destructive">
          <AlertTitle>Statement imports could not be loaded</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {!error && noCompany ? (
        <Alert variant="destructive">
          <AlertTitle>Company unavailable</AlertTitle>
          <AlertDescription>Your session has no authorized company for bank statement imports.</AlertDescription>
        </Alert>
      ) : null}

      <section className="rounded-lg border border-border bg-card p-3 sm:p-4" aria-label="Statement import filters">
        <WorkForm
          className="flex flex-col gap-3 lg:flex-row lg:items-end"
          onSubmit={(event) => {
            event.preventDefault();
            void search();
          }}
        >
          <label className="min-w-56 flex-1 space-y-1 text-sm">
            <span>Bank</span>
            <NativeSelect
              aria-label="Bank"
              className="h-(--nx-control-height-sm) w-full rounded-md border border-input bg-background px-3 text-sm"
              value={bankAccountId}
              onChange={(event) => setBankAccountId(event.target.value)}
            >
              <option value="">All Banks</option>
              {options?.bank_accounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.account_name} · {account.currency}
                </option>
              ))}
            </NativeSelect>
          </label>
          <label htmlFor="statement-import-reference-filter" className="min-w-56 flex-1 space-y-1 text-sm">
            <span>Ref No.</span>
            <Input
              id="statement-import-reference-filter"
              aria-label="Reference number"
              placeholder="Ref No."
              maxLength={160}
              value={reference}
              onChange={(event) => setReference(event.target.value)}
            />
          </label>
          <div className="flex gap-2">
            <Button type="submit" variant="outline" disabled={loading}>
              <Search aria-hidden="true" className="size-4" />
              Search
            </Button>
            <Button type="button" variant="outline" disabled={loading} onClick={() => void clearFilters()}>
              <X aria-hidden="true" className="size-4" />
              Clear
            </Button>
          </div>
        </WorkForm>
      </section>

      <section className="overflow-hidden rounded-lg border border-border bg-card">
        <div className="overflow-x-auto">
          <WorkTable
            keyboardScroll
            paging={false}
            tableId="app/features/banking/views/banking-statement-import-register:1"
            className="w-full min-w-[980px] border-collapse text-sm"
          >
            <thead className="bg-primary text-primary-foreground">
              <tr>
                <th className="w-12 px-3 py-1.5 text-center">
                  <Checkbox
                    aria-label="Select all statement imports"
                    checked={records.length > 0 && selected.size === records.length}
                    onCheckedChange={(checked) => toggleAll(checked === true)}
                  />
                </th>
                <th className="px-3 py-1.5 text-left font-medium">ID</th>
                <th className="px-3 py-1.5 text-left font-medium">Bank</th>
                <th className="px-3 py-1.5 text-left font-medium">From Date</th>
                <th className="px-3 py-1.5 text-left font-medium">To Date</th>
                <th className="px-3 py-1.5 text-left font-medium">Ref. No.</th>
                <th className="px-3 py-1.5 text-left font-medium">Status</th>
                <th className="px-3 py-1.5 text-center font-medium">Action</th>
              </tr>
            </thead>
            <tbody>
              {loading && records.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-muted-foreground">
                    Loading statement imports…
                  </td>
                </tr>
              ) : null}
              {!loading && records.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-muted-foreground">
                    No statement imports match the current filters.
                  </td>
                </tr>
              ) : null}
              {records.map((record) => (
                <tr key={record.id} className="border-t border-border hover:bg-muted/40">
                  <td className="px-3 py-1.5 text-center">
                    <Checkbox
                      aria-label={`Select statement ${record.statement_reference}`}
                      checked={selected.has(record.id)}
                      onCheckedChange={(checked) => toggleRecord(record.id, checked === true)}
                    />
                  </td>
                  <td className="px-3 py-1.5 font-medium text-primary">{record.id}</td>
                  <td className="px-3 py-1.5">{record.bank_account_name}</td>
                  <td className="px-3 py-1.5 tabular-nums">{formatDate(record.statement_date_from)}</td>
                  <td className="px-3 py-1.5 tabular-nums">{formatDate(record.statement_date_to)}</td>
                  <td className="px-3 py-1.5">{record.statement_reference}</td>
                  <td className="px-3 py-1.5">
                    <Badge variant={record.state === "rejected" ? "destructive" : "outline"}>
                      {stateLabel(record.state)}
                    </Badge>
                  </td>
                  <td className="px-3 py-1.5 text-center">
                    <div className="flex items-center justify-center gap-1">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        aria-label={`Open statement ${record.statement_reference}`}
                        onClick={() => onOpen(record.id)}
                      >
                        <Eye aria-hidden="true" className="size-4" />
                        View
                      </Button>
                      {canDelete && record.state === "draft" ? (
                        <Button
                          type="button"
                          size="icon-sm"
                          variant="ghost"
                          aria-label={`Delete draft statement ${record.statement_reference}`}
                          title={`Delete draft statement ${record.statement_reference}`}
                          onClick={() => {
                            setDeleteError("");
                            setPendingDelete({ record, key: `web-bank-statement-delete-${crypto.randomUUID()}` });
                          }}
                        >
                          <Trash2 aria-hidden="true" />
                        </Button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </WorkTable>
        </div>
        <WorkPagination
          size={pageSize}
          start={firstRow}
          end={lastRow}
          total={nextCursor ? undefined : lastRow}
          hasMore={!!nextCursor}
          page={pageIndex}
          previous={pageIndex > 0}
          next={!!nextCursor}
          busy={loading}
          onSizeChange={(size) => void changePageSize(size)}
          onPrevious={() => void previousPage()}
          onNext={() => void nextPage()}
        />
      </section>
      <Dialog
        open={!!pendingDelete}
        onOpenChange={(open) => {
          if (!open && !deleteLock.current) setPendingDelete(null);
        }}
      >
        <DialogContent showCloseButton={!deleting}>
          <DialogHeader>
            <DialogTitle>Delete draft statement?</DialogTitle>
            <DialogDescription>
              Remove {pendingDelete?.record.statement_reference} from the register? Its source file and audit history
              will be retained. Bank transactions will remain unchanged.
            </DialogDescription>
          </DialogHeader>
          {deleteError ? (
            <Alert variant="destructive">
              <AlertTitle>Draft statement could not be deleted</AlertTitle>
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
              onClick={() => void deleteDraft()}
            >
              {deleting ? "Deleting…" : "Delete draft statement"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
