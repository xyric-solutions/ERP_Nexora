"use client";

import { NativeSelect } from "@/components/ui/native-select";
import { Table as NativeTable } from "@/components/ui/table";
import { WorkTable, WorkPagination } from "@/shared/ui/work-table";
import { WorkFormLayout } from "@/shared/ui/work-form";
import { TransactionCurrencyField } from "@/shared/ui/transaction-currency-field";

import { cloneElement, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { convertMinor } from "@nexora/contracts";
import type {
  JournalDetail,
  JournalLineInput,
  JournalOptions,
  JournalSummary,
  RecurringJournalOccurrenceDirectory,
  RecurringJournalTemplate,
} from "@nexora/contracts";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { AmountInput } from "@/shared/ui/amount-input";
import { Label } from "@/components/ui/label";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { ApiError } from "@/lib/api/generated";
import { inActiveCompany } from "@/lib/session/active-company";
import { useSession } from "@/lib/session/session-provider";
import { useActionFeedback } from "@/shared/ui/action-feedback";
import { SearchableSelect } from "@/shared/ui/searchable-select";
import { JournalPostingStatus, useJournalPostingEligibility } from "../components/journal-posting-status";
import { FinanceJournalsClient } from "../api/finance-journals-client";
import { formatJournalAmount, formatJournalDisplayAmount, parseJournalAmount, validateJournalLines } from "../lib/finance-journal-form";
import { ManualJournalActions, ManualJournalActionError, manualJournalActionVisibility, type ManualJournalActionVisibility, type ManualJournalIntent } from "../lib/manual-journal-actions";

export const financeJournalPages = [
  "journal-register",
  "manual-journal",
  "journal-detail",
  "journal-approval",
  "journal-reversal",
  "recurring-journals",
] as const;
export type FinanceJournalPage = (typeof financeJournalPages)[number];
type JournalWorkspaceTab = "transactions" | "recurring";
type JournalDrawerMode = "create" | "detail" | "edit" | "approval" | "reversal" | null;
type JournalRegisterView = "all" | "approval" | "reversal";

type Navigate = (
  moduleId: string,
  pageId: string,
  recordRef?: string,
  options?: { bypassUnsavedGuard?: boolean },
) => void;
type DraftLine = JournalLineInput & { client_id: string };

// Local to the Journal workspace and its portalled drawers; shared controls keep
// their default sizing everywhere else in the ERP.
const journalDensity =
  "min-w-0 [--nx-control-height:2rem] [&_h2]:m-0! [&_h3]:m-0! [&_p]:my-0! [&_input]:h-8 [&_input]:px-2 [&_input]:py-1 [&_select]:h-8 [&_select]:px-2 [&_[data-slot=button]]:h-8 [&_[data-slot=button]]:min-h-7 [&_[data-slot=button]]:px-2.5 [&_[data-slot=button]]:py-1 [&_[data-slot=textarea]]:min-h-14 [&_[data-work-table]>div:first-child]:p-2 [&_nav]:py-2";

const today = () => {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
};
const emptyLine = (): DraftLine => ({
  client_id: crypto.randomUUID(),
  account_id: "",
  description: "",
  debit: "0",
  credit: "0",
  dimensions: {},
});
const key = (action: string) => `web-finance-journal-${action}-${crypto.randomUUID()}`;
const errorText = (error: unknown) =>
  error instanceof ApiError
    ? `${error.message}${error.correlationId ? ` Reference: ${error.correlationId}` : ""}`
    : "The Journal request failed safely.";
const money = (value: string, currency: string, decimalPlaces: number) =>
  `${currency} ${formatJournalDisplayAmount(value, decimalPlaces)}`;
const linePayload = (lines: DraftLine[]): JournalLineInput[] =>
  lines.map(({ account_id, description, debit, credit, dimensions }) => ({
    account_id,
    description: description.trim(),
    debit: debit || "0",
    credit: credit || "0",
    dimensions,
  }));
const requiredDimensionErrors = (lines: DraftLine[], options: JournalOptions | null) =>
  lines.flatMap((line, index) => {
    const nominal = options?.nominals.find((item) => item.id === line.account_id);
    return (nominal?.required_dimensions ?? [])
      .filter((dimension) => !line.dimensions[dimension]?.trim())
      .map((dimension) => `Line ${index + 1}: enter the required ${dimension.replaceAll("_", " ")} dimension.`);
  });

export function FinanceJournalWorkspace({
  page,
  recordRef,
  onDirtyChange,
  actionVisibility,
}: {
  page: FinanceJournalPage;
  recordRef?: string;
  onNavigate: Navigate;
  onDirtyChange?: (dirty: boolean) => void;
  actionVisibility?: Partial<ManualJournalActionVisibility>;
}) {
  const { api, session, loading: sessionLoading, csrfToken } = useSession();
  const notify = useActionFeedback();
  const client = useMemo(() => new FinanceJournalsClient(api), [api]);
  const permissions = useMemo(() => new Set(session?.user.permissions ?? []), [session]);
  const canReadTransactions = permissions.has("finance.journal.read");
  const canReadRecurring = permissions.has("finance.recurring_journal.read");
  const canRead = canReadTransactions || canReadRecurring;
  const [options, setOptions] = useState<JournalOptions | null>(null);
  const [companyId, setCompanyId] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [displayDecimalPlaces, setDisplayDecimalPlaces] = useState(2);
  const [activeTab, setActiveTab] = useState<JournalWorkspaceTab>(
    page === "recurring-journals" && canReadRecurring ? "recurring" : "transactions",
  );
  const [drawerMode, setDrawerMode] = useState<JournalDrawerMode>(() => {
    if (page === "manual-journal") return recordRef ? "edit" : "create";
    if (page === "journal-detail" && recordRef) return "detail";
    if (page === "journal-approval" && recordRef) return "approval";
    if (page === "journal-reversal" && recordRef) return "reversal";
    return null;
  });
  const [selectedJournalId, setSelectedJournalId] = useState(recordRef);
  const [registerView, setRegisterView] = useState<JournalRegisterView>(
    page === "journal-approval" ? "approval" : page === "journal-reversal" ? "reversal" : "all",
  );
  const [drawerDirty, setDrawerDirty] = useState(false);
  const [drawerBusy, setDrawerBusy] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);
  const displayPreferenceKey = session ? `nexora:journal:display-decimals:${session.tenant_id}:${session.user.id}` : "";

  // Route props are external shell state. Synchronizing them here keeps legacy
  // deep links compatible with the consolidated tabs and drawers.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (page === "recurring-journals") {
      if (canReadRecurring) setActiveTab("recurring");
      setDrawerMode(null);
      setSelectedJournalId(undefined);
      return;
    }
    setActiveTab("transactions");
    setSelectedJournalId(recordRef);
    setRegisterView(page === "journal-approval" ? "approval" : page === "journal-reversal" ? "reversal" : "all");
    if (page === "manual-journal") setDrawerMode(recordRef ? "edit" : "create");
    else if (page === "journal-detail" && recordRef) setDrawerMode("detail");
    else if (page === "journal-approval" && recordRef) setDrawerMode("approval");
    else if (page === "journal-reversal" && recordRef) setDrawerMode("reversal");
    else setDrawerMode(null);
  }, [canReadRecurring, page, recordRef]);
  /* eslint-enable react-hooks/set-state-in-effect */

  useEffect(() => {
    if (!displayPreferenceKey) return;
    const timer = window.setTimeout(() => {
      try {
        const stored = window.localStorage.getItem(displayPreferenceKey);
        setDisplayDecimalPlaces(stored !== null && /^[0-8]$/.test(stored) ? Number(stored) : 2);
      } catch {
        setDisplayDecimalPlaces(2);
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [displayPreferenceKey]);

  const changeDisplayDecimalPlaces = (value: number) => {
    setDisplayDecimalPlaces(value);
    try {
      window.localStorage.setItem(displayPreferenceKey, String(value));
    } catch {
      // The display choice still applies when browser storage is unavailable.
    }
  };

  const loadOptions = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const initial = await client.options();
      // Only the company chosen at sign-in is available to Journals.
      const selected = companyId || inActiveCompany({ items: initial.companies }).items[0]?.id || "";
      setCompanyId(selected);
      setOptions(selected ? await client.options(selected) : initial);
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setLoading(false);
    }
  }, [client, companyId]);

  useEffect(() => {
    if (sessionLoading || !session || !canRead) return;
    const timer = window.setTimeout(() => void loadOptions(), 0);
    return () => window.clearTimeout(timer);
  }, [canRead, loadOptions, session, sessionLoading]);
  useEffect(() => {
    if (!companyId || !canRead) return;
    let active = true;
    client
      .options(companyId)
      .then((value) => active && setOptions(value))
      .catch((caught) => active && setError(errorText(caught)));
    return () => {
      active = false;
    };
  }, [canRead, client, companyId]);

  if (sessionLoading) return <Notice title="Checking Finance access" detail="Confirming Journal permissions." />;
  if (!session) return <Notice title="Sign in required" detail="An authenticated Nexora session is required." />;
  if (!canRead)
    return <Notice title="Permission required" detail="A Journal or Recurring Journal read permission is required." />;

  const changeDirtyState = (dirty: boolean) => {
    setDrawerDirty(dirty);
    onDirtyChange?.(dirty);
  };
  const confirmDrawerClose = (bypass = false) => {
    if (drawerBusy && !bypass) return false;
    if (bypass || !drawerDirty || typeof window === "undefined") return true;
    return window.confirm("You have unsaved Journal changes. Close the drawer and discard them?");
  };
  const closeDrawer = (bypass = false) => {
    if (!confirmDrawerClose(bypass)) return false;
    setDrawerMode(null);
    setSelectedJournalId(undefined);
    changeDirtyState(false);
    return true;
  };
  const navigateWithinWorkspace: Navigate = (_moduleId, nextPage, nextRecordRef, navigationOptions) => {
    const bypass = navigationOptions?.bypassUnsavedGuard === true;
    if (nextPage === "journal-register") {
      if (!closeDrawer(bypass)) return;
      setActiveTab("transactions");
      setRegisterView("all");
      if (bypass) setRefreshToken((value) => value + 1);
      return;
    }
    if (!confirmDrawerClose(bypass)) return;
    changeDirtyState(false);
    setActiveTab(nextPage === "recurring-journals" ? "recurring" : "transactions");
    setSelectedJournalId(nextRecordRef);
    if (nextPage === "manual-journal") setDrawerMode(nextRecordRef ? "edit" : "create");
    else if (nextPage === "journal-detail") setDrawerMode(nextRecordRef ? "detail" : null);
    else if (nextPage === "journal-approval") {
      setRegisterView("approval");
      setDrawerMode(nextRecordRef ? "approval" : null);
    } else if (nextPage === "journal-reversal") {
      setRegisterView("reversal");
      setDrawerMode(nextRecordRef ? "reversal" : null);
    } else setDrawerMode(null);
    if (bypass) setRefreshToken((value) => value + 1);
  };

  const common = {
    client,
    companyId,
    options,
    csrfToken,
    permissions,
    notify,
    setError,
    onNavigate: navigateWithinWorkspace,
    displayDecimalPlaces,
    refreshToken,
    actionVisibility: { ...manualJournalActionVisibility, ...actionVisibility },
    impersonating: !!session.impersonation,
    approvalOverride: session.user.roles.includes("super_administrator") && permissions.has("platform.approval.override"),
  };
  const drawerTitle =
    drawerMode === "create"
      ? "New Manual Journal"
      : drawerMode === "edit"
        ? "Edit Manual Journal"
        : drawerMode === "approval"
          ? "Review and Post Journal"
          : drawerMode === "reversal"
            ? "Reverse Journal"
            : "Journal Details";
  return (
    <div className={`grid gap-2 ${journalDensity}`} aria-busy={loading}>
      <WorkspaceHeader
        activeTab={activeTab}
        options={options}
        permissions={permissions}
        displayDecimalPlaces={displayDecimalPlaces}
        onDisplayDecimalPlaces={changeDisplayDecimalPlaces}
        onNewJournal={() => navigateWithinWorkspace("finance", "manual-journal")}
      />
      {error ? <Notice title="Journal request could not be completed" detail={error} destructive /> : null}
      {!loading && !error && !companyId ? (
        <Notice title="Company not available" detail="The company chosen at sign-in is not available for Journals." />
      ) : null}
      <Tabs
        value={activeTab}
        onValueChange={(value) => {
          if (value !== "transactions" && value !== "recurring") return;
          if (!closeDrawer()) return;
          setActiveTab(value);
        }}
      >
        <TabsList variant="line" aria-label="Journal workspace sections">
          {canReadTransactions ? <TabsTrigger value="transactions">Transactions</TabsTrigger> : null}
          {canReadRecurring ? <TabsTrigger value="recurring">Recurring</TabsTrigger> : null}
        </TabsList>
        {canReadTransactions ? (
          <TabsContent value="transactions">
            <JournalRegister key={`${companyId}:${registerView}`} {...common} initialView={registerView} />
          </TabsContent>
        ) : null}
        {canReadRecurring ? (
          <TabsContent value="recurring">
            <RecurringJournals key={`${companyId}:${activeTab}`} {...common} onDirtyChange={changeDirtyState} />
          </TabsContent>
        ) : null}
      </Tabs>

      <Sheet
        open={drawerMode !== null}
        onOpenChange={(open) => {
          if (!open) closeDrawer();
        }}
      >
        <SheetContent
          portalClassName="relative isolate z-[1300]"
          className={`${journalDensity} gap-0 data-[side=right]:w-full data-[side=right]:max-w-none data-[side=right]:sm:max-w-[min(96vw,80rem)]`}
        >
          <SheetHeader className="shrink-0 gap-1 border-b border-border p-3! pr-12! [&_h2]:m-0! [&_p]:m-0!">
            <SheetTitle className="text-lg">{drawerTitle}</SheetTitle>
            <SheetDescription>
              {drawerMode === "create" || drawerMode === "edit"
                ? "Select a currency and prepare a balanced Journal draft."
                : "Review the Journal, lifecycle evidence and permitted actions without leaving the register."}
            </SheetDescription>
          </SheetHeader>
          <div className="min-h-0 min-w-0 flex-1 overflow-y-auto p-2 sm:p-3">
            {(drawerMode === "create" || drawerMode === "edit") && companyId && options?.selected_company_id === companyId ? (
              <ManualJournalForm
                key={`${companyId}:${selectedJournalId ?? "new"}`}
                {...common}
                journalId={selectedJournalId}
                onDirtyChange={changeDirtyState}
                onBusyChange={setDrawerBusy}
              />
            ) : null}
            {drawerMode === "detail" ? (
              <JournalDetailView
                key={`${companyId}:${selectedJournalId ?? "none"}`}
                {...common}
                journalId={selectedJournalId}
              />
            ) : null}
            {drawerMode === "approval" ? (
              <JournalApproval
                key={`${companyId}:${selectedJournalId ?? "none"}`}
                {...common}
                initialId={selectedJournalId}
                embedded
                onComplete={(id) => {
                  setRefreshToken((value) => value + 1);
                  setSelectedJournalId(id);
                  setDrawerMode("detail");
                }}
              />
            ) : null}
            {drawerMode === "reversal" ? (
              <JournalReversal
                key={`${companyId}:${selectedJournalId ?? "none"}`}
                {...common}
                initialId={selectedJournalId}
                embedded
                onComplete={(id) => {
                  setRefreshToken((value) => value + 1);
                  setSelectedJournalId(id);
                  setDrawerMode("detail");
                }}
              />
            ) : null}
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}

type Common = {
  client: FinanceJournalsClient;
  companyId: string;
  options: JournalOptions | null;
  csrfToken: () => string;
  permissions: Set<string>;
  notify: (message: string) => void;
  setError: (message: string) => void;
  onNavigate: Navigate;
  displayDecimalPlaces: number;
  refreshToken: number;
  actionVisibility: ManualJournalActionVisibility;
  impersonating: boolean;
  approvalOverride: boolean;
};

function WorkspaceHeader({
  activeTab,
  options,
  permissions,
  displayDecimalPlaces,
  onDisplayDecimalPlaces,
  onNewJournal,
}: {
  activeTab: JournalWorkspaceTab;
  options: JournalOptions | null;
  permissions: Set<string>;
  displayDecimalPlaces: number;
  onDisplayDecimalPlaces: (value: number) => void;
  onNewJournal: () => void;
}) {
  return (
    <header
      aria-label="Journal workspace"
      className="grid min-w-0 gap-2 lg:grid-cols-[auto_minmax(0,1fr)] lg:items-center"
    >
      <div className="flex items-center gap-2">
        <h1 className="m-0 text-page leading-tight font-semibold">Journals</h1>
        {options?.base_currency ? (
          <span
            className="text-xs text-muted-foreground"
            title="Company base currency"
            aria-label={`Base currency ${options.base_currency}`}
          >
            {options.base_currency}
          </span>
        ) : null}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2 lg:justify-end">
        <div className="flex min-w-0 items-center gap-2">
          <Label htmlFor="journal-display-decimals" className="text-xs">
            Decimals
          </Label>
          <NativeSelect
            id="journal-display-decimals"
            aria-label="Display decimals"
            title="Display only. Entry precision follows the transaction currency; base totals follow the company base currency."
            className="h-(--nx-control-height-sm) min-h-(--nx-control-height-sm) rounded-md border border-input bg-card px-2 text-sm focus-visible:outline-2 focus-visible:outline-ring"
            value={displayDecimalPlaces}
            onChange={(event) => onDisplayDecimalPlaces(Number(event.target.value))}
            aria-describedby="journal-display-decimals-hint"
          >
            {Array.from({ length: 9 }, (_, value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </NativeSelect>
        </div>
        {activeTab === "transactions" && permissions.has("finance.journal.create") ? (
          <Button className="h-(--nx-control-height-sm)" onClick={onNewJournal}>
            ＋ New Journal
          </Button>
        ) : null}
      </div>
      <p id="journal-display-decimals-hint" className="sr-only">
        Display only. Entry precision follows the transaction currency; base totals follow the company base currency.
      </p>
    </header>
  );
}

function JournalRegister({
  client,
  companyId,
  options,
  onNavigate,
  setError,
  displayDecimalPlaces,
  refreshToken,
  initialView = "all",
}: Common & { initialView?: JournalRegisterView }) {
 const [workPageSize, setWorkPageSize] = useState(25);
  const [items, setItems] = useState<JournalSummary[]>([]);
  const [view, setView] = useState<JournalRegisterView>(initialView);
  const [state, setState] = useState(
    initialView === "approval" ? "submitted" : initialView === "reversal" ? "posted" : "",
  );
  const [source, setSource] = useState(initialView === "reversal" ? "manual" : "");
  const [nominalId, setNominalId] = useState("");
  const [reference, setReference] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [filters, setFilters] = useState({
    view: initialView,
    state: initialView === "approval" ? "submitted" : initialView === "reversal" ? "posted" : "",
    source: initialView === "reversal" ? "manual" : "",
    nominalId: "",
    reference: "",
    dateFrom: "",
    dateTo: "",
  });
  const [cursor, setCursor] = useState<string | undefined>();
  const [cursorHistory, setCursorHistory] = useState<(string | undefined)[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    void refreshToken;
    if (!companyId) return;
    setBusy(true);
    try {
      const result = await client.list({
        company_id: companyId,
        ...(filters.state ? { state: filters.state as "draft" | "submitted" | "posted" | "reversed" } : {}),
        ...(filters.source ? { source: filters.source as "manual" | "bank" | "payroll" | "finance" | "other" } : {}),
        ...(filters.nominalId ? { nominal_id: filters.nominalId } : {}),
        ...(filters.reference ? { reference: filters.reference } : {}),
        ...(filters.dateFrom ? { date_from: filters.dateFrom } : {}),
        ...(filters.dateTo ? { date_to: filters.dateTo } : {}),
        approval_queue: filters.view === "approval",
        limit: workPageSize,
        ...(cursor ? { cursor } : {}),
      });
      setItems(result.items);
      setNextCursor(result.next_cursor);
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  }, [client, companyId, cursor, filters, refreshToken, setError, workPageSize]);
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);
  const apply = () => {
    setFilters({
      view,
      state,
      source,
      nominalId,
      reference: reference.trim(),
      dateFrom,
      dateTo,
    });
    setCursor(undefined);
    setCursorHistory([]);
  };
  const clear = () => {
    setView("all");
    setState("");
    setSource("");
    setNominalId("");
    setReference("");
    setDateFrom("");
    setDateTo("");
    setFilters({ view: "all", state: "", source: "", nominalId: "", reference: "", dateFrom: "", dateTo: "" });
    setCursor(undefined);
    setCursorHistory([]);
  };
  return (
    <section className="@container overflow-hidden rounded-lg border border-border bg-card" aria-label="Journal register">
      <div className="flex flex-wrap items-center gap-2 border-b border-border p-3" aria-label="Journal register views">
        {(
          [
            ["all", "All transactions"],
            ["approval", "Awaiting approval"],
            ["reversal", "Posted Manual Journals"],
          ] as const
        ).map(([value, label]) => (
          <Button
            key={value}
            type="button"
            size="sm"
            variant={view === value ? "default" : "outline"}
            aria-pressed={view === value}
            onClick={() => {
              const nextState = value === "approval" ? "submitted" : value === "reversal" ? "posted" : "";
              const nextSource = value === "reversal" ? "manual" : "";
              setView(value);
              setState(nextState);
              setSource(nextSource);
              setFilters((current) => ({ ...current, view: value, state: nextState, source: nextSource }));
              setCursor(undefined);
              setCursorHistory([]);
            }}
          >
            {label}
          </Button>
        ))}
      </div>
      <div aria-label="Journal filters" className="grid min-w-0 gap-2 border-b border-border p-3 @min-[24rem]:grid-cols-2 @min-[36rem]:grid-cols-3 @min-[60rem]:grid-cols-[minmax(8rem,1.3fr)_minmax(6rem,0.8fr)_minmax(6rem,0.8fr)_minmax(8rem,1fr)_minmax(9rem,1fr)_minmax(9rem,1fr)_auto]">
        <Input
          aria-label="Reference search"
          placeholder="Reference or source"
          value={reference}
          onChange={(event) => setReference(event.target.value)}
        />
        <NativeSelect
          aria-label="State"
          className="h-(--nx-control-height-sm) min-w-0 rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-2 focus-visible:outline-ring"
          value={state}
          onChange={(event) => setState(event.target.value)}
        >
          <option value="">All states</option>
          <option value="draft">Draft</option>
          <option value="submitted">Submitted</option>
          <option value="posted">Posted</option>
          <option value="reversed">Reversed</option>
        </NativeSelect>
        <NativeSelect
          aria-label="Source"
          className="h-(--nx-control-height-sm) min-w-0 rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-2 focus-visible:outline-ring"
          value={source}
          onChange={(event) => setSource(event.target.value)}
        >
          <option value="">All sources</option>
          <option value="manual">Manual</option>
          <option value="bank">Bank</option>
          <option value="payroll">Payroll</option>
          <option value="finance">Finance</option>
          <option value="other">Other</option>
        </NativeSelect>
        <NativeSelect
          aria-label="Nominal account"
          className="h-(--nx-control-height-sm) min-w-0 rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-2 focus-visible:outline-ring"
          value={nominalId}
          onChange={(event) => setNominalId(event.target.value)}
        >
          <option value="">All nominals</option>
          {options?.nominals.map((nominal) => (
            <option key={nominal.id} value={nominal.id}>
              {nominal.code} · {nominal.name}
            </option>
          ))}
        </NativeSelect>
        <Input
          aria-label="Date from"
          type="date"
          value={dateFrom}
          onChange={(event) => setDateFrom(event.target.value)}
        />
        <Input aria-label="Date to" type="date" value={dateTo} onChange={(event) => setDateTo(event.target.value)} />
        <div className="flex gap-2">
          <Button variant="outline" onClick={clear}>
            Clear
          </Button>
          <Button onClick={apply}>Apply</Button>
        </div>
      </div>
      <JournalTable
        items={items}
        busy={busy}
        displayDecimalPlaces={displayDecimalPlaces}
        onOpen={(item) => onNavigate("finance", "journal-detail", item.id)}
      />
      <WorkPagination size={workPageSize} page={cursorHistory.length} start={items.length ? cursorHistory.length * workPageSize + 1 : 0} end={cursorHistory.length * workPageSize + items.length} total={nextCursor ? undefined : cursorHistory.length * workPageSize + items.length} hasMore={Boolean(nextCursor)} previous={cursorHistory.length > 0} next={Boolean(nextCursor)} busy={busy} onPrevious={() => {
          const previous = cursorHistory.at(-1);
          setCursorHistory((value) => value.slice(0, -1));
          setCursor(previous);
        }} onNext={() => {
          if (!nextCursor) return;
          setCursorHistory((value) => [...value, cursor]);
          setCursor(nextCursor);
        }} onSizeChange={(size) => { setWorkPageSize(size); setCursor(undefined); setCursorHistory([]); }} />
    </section>
  );
}

function JournalTable({
  items,
  busy,
  onOpen,
  displayDecimalPlaces,
}: {
  items: JournalSummary[];
  busy: boolean;
  onOpen: (item: JournalSummary) => void;
  displayDecimalPlaces: number;
}) {
  return (
    <div className="overflow-x-auto">
      <WorkTable paging={false} tableId="app/features/finance/views/finance-journals-workspace:1" className="w-full min-w-[920px] text-sm">
        <thead className="bg-primary text-left text-primary-foreground">
          <tr>
            {["Journal ID", "Date", "Reference", "Source", "State", "Total", "Action"].map((label) => (
              <th key={label} className="px-3 py-2 font-semibold">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {busy ? (
            <tr>
              <td colSpan={7} className="px-3 py-6 text-center text-muted-foreground">
                Loading Journals…
              </td>
            </tr>
          ) : null}
          {items.map((item) => (
            <tr key={item.id} className="border-t border-border">
              <td className="px-3 py-2 font-semibold text-primary">{item.display_number}</td>
              <td className="px-3 py-2">{item.journal_date}</td>
              <td className="px-3 py-2">{item.reference_number ?? "—"}</td>
              <td className="px-3 py-2">{item.source_label}</td>
              <td className="px-3 py-2">
                <StateBadge state={item.state} />
              </td>
              <td className="px-3 py-2 text-right tabular-nums">
                {money(item.total, item.currency, displayDecimalPlaces)}
              </td>
              <td className="px-3 py-2">
                <Button size="sm" variant="outline" onClick={() => onOpen(item)}>
                  View
                </Button>
              </td>
            </tr>
          ))}
          {!busy && items.length === 0 ? (
            <tr>
              <td colSpan={7} className="px-3 py-6 text-center text-muted-foreground">
                No Journals match the current filters.
              </td>
            </tr>
          ) : null}
        </tbody>
      </WorkTable>
    </div>
  );
}

function ManualJournalForm({
  client,
  companyId,
  options,
  csrfToken,
  permissions,
  notify,
  setError,
  onNavigate,
  journalId,
  onDirtyChange,
  displayDecimalPlaces,
  actionVisibility,
  impersonating,
  approvalOverride,
  onBusyChange,
}: Common & {
  journalId?: string;
  onDirtyChange?: (dirty: boolean) => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const [date, setDate] = useState(today());
  const [currency, setCurrency] = useState(options?.base_currency ?? "");
  const [currencyLookup, setCurrencyLookup] = useState<{key: string; value: JournalOptions | null; error: string} | null>(null);
  const [currencyReload, setCurrencyReload] = useState(0);
  const [reference, setReference] = useState("");
  const [lines, setLines] = useState<DraftLine[]>([emptyLine(), emptyLine()]);
  const [detail, setDetail] = useState<JournalDetail | null>(null);
  const [busy, setBusy] = useState("");
  const [loadingDetail, setLoadingDetail] = useState(Boolean(journalId));
  const [loadFailed, setLoadFailed] = useState(false);
  const [actionError, setActionError] = useState("");
  const [dirty, setDirty] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [overrideReason, setOverrideReason] = useState("");
  const [retryIntent, setRetryIntent] = useState<ManualJournalIntent | null>(null);
  const [actions] = useState(() => new ManualJournalActions());
  const operation = useRef(false);
  const [validationErrors, setValidationErrors] = useState<string[]>([]);
  const validationSummary = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (validationErrors.length) {
      validationSummary.current?.focus({ preventScroll: true });
      validationSummary.current?.scrollIntoView({ block: "nearest" });
    }
  }, [validationErrors]);
  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [dirty, onDirtyChange]);
  useEffect(() => {
    if (!journalId) return;
    client
      .detail(journalId)
      .then((value) => {
        setDetail(value);
        setDate(value.journal_date);
        setCurrency(value.currency);
        setReference(value.reference_number ?? "");
        setLines(
          value.lines.map((line) => ({
            client_id: line.id,
            account_id: line.account_id,
            description: line.description,
            debit: line.debit,
            credit: line.credit,
            dimensions: line.dimensions,
          })),
        );
        setDirty(false);
      })
      .catch((caught) => {
        setLoadFailed(true);
        setActionError(errorText(caught));
      })
      .finally(() => setLoadingDetail(false));
  }, [client, journalId, setError]);
  const currencyKey = `${companyId}:${currency}:${date}`;
  useEffect(() => {
    if (!companyId || !currency || !date || loadingDetail) return;
    let active = true;
    client.options(companyId, currency, date)
      .then((value) => active && setCurrencyLookup({key: currencyKey, value, error: ""}))
      .catch((caught) => active && setCurrencyLookup({key: currencyKey, value: null, error: errorText(caught)}));
    return () => { active = false; };
  }, [client, companyId, currency, currencyKey, currencyReload, date, loadingDetail]);
  const currentLookup = currencyLookup?.key === currencyKey ? currencyLookup : null;
  const currencyLoading = !currentLookup && Boolean(companyId && currency && date);
  const entryOptions = currentLookup?.value ?? (currency === options?.base_currency ? options : null);
  const decimalPlaces = entryOptions?.transaction_decimal_places ?? entryOptions?.decimal_places ?? detail?.transaction_decimal_places ?? 2;
  const rateSnapshot = entryOptions?.rate_snapshot;
  const currencyError = currentLookup?.error || entryOptions?.rate_error ||
    (currency !== options?.base_currency && !currencyLoading && !rateSnapshot ? "An active company exchange rate is required for this currency and date." : "");
  const validation = useMemo(
    () => validateJournalLines(linePayload(lines), decimalPlaces),
    [decimalPlaces, lines],
  );
  const baseTotals = useMemo(() => {
    if (!rateSnapshot || currency === options?.base_currency) return null;
    try {
      let debit = 0n, credit = 0n;
      for (const line of lines) {
        const nativeDebit = parseJournalAmount(line.debit || "0", decimalPlaces);
        const nativeCredit = parseJournalAmount(line.credit || "0", decimalPlaces);
        if (nativeDebit === null || nativeCredit === null) return null;
        debit += convertMinor(nativeDebit, decimalPlaces, rateSnapshot.rate, options?.decimal_places ?? 2);
        credit += convertMinor(nativeCredit, decimalPlaces, rateSnapshot.rate, options?.decimal_places ?? 2);
      }
      return {debit, credit};
    } catch { return null; }
  }, [currency, decimalPlaces, lines, options, rateSnapshot]);
  const validate = (reviewErrors: string[] = []) => {
    const errors = [...validation.errors, ...requiredDimensionErrors(lines, entryOptions), ...reviewErrors];
    if (!date) errors.unshift("Select the Journal date.");
    if (!currency) errors.unshift("Select the Journal currency.");
    if (currencyLoading) errors.unshift("Wait for the company currency options to load.");
    if (currencyError) errors.unshift(currencyError);
    if (baseTotals && (baseTotals.debit !== baseTotals.credit || baseTotals.debit <= 0n))
      errors.push("Converted base-currency debits and credits must balance and be greater than zero.");
    setValidationErrors(errors);
    return errors.length === 0;
  };
  const state = actions.progress?.state ?? detail?.state ?? "draft";
  const posting = useJournalPostingEligibility(client, companyId, date, state === "draft" || state === "submitted");
  const editable = state === "draft" && !busy && !retryIntent && !impersonating;
  const canSave =
    !impersonating &&
    state === "draft" &&
    permissions.has(detail || actions.progress ? "finance.journal.update" : "finance.journal.create");
  const canContinue =
    !impersonating &&
    (state === "submitted" ||
      ((canSave || actions.progress?.state === "draft") &&
        (detail ? detail.capabilities.submit : permissions.has("finance.journal.submit"))));
  const ownApproval =
    permissions.has("finance.journal.approve") &&
    (permissions.has("finance.journal.self_approve") || approvalOverride);
  const needsReview = actions.review?.capabilities.approve ?? ownApproval;
  const needsOverride =
    actions.review?.capabilities.super_admin_override_available ??
    (ownApproval && !permissions.has("finance.journal.self_approve"));
  const run = async (intent: ManualJournalIntent) => {
    if (
      operation.current ||
      !companyId ||
      (retryIntent && retryIntent !== intent) ||
      (intent === "save" ? !canSave : !canContinue)
    )
      return;
    const reviewErrors: string[] = [];
    if (intent === "approve" && needsReview) {
      if (!confirmed) reviewErrors.push("Confirm the final review before approving this Journal.");
      if (needsOverride && overrideReason.trim().length < 3)
        reviewErrors.push("Enter a self-approval override reason of at least 3 characters.");
    }
    if (!validate(reviewErrors)) return;
    operation.current = true;
    onBusyChange?.(true);
    setBusy(intent);
    setError("");
    setActionError("");
    try {
      if (intent === "approve" && needsReview) {
        const current = await posting.refresh();
        if (current.blocker) throw new ManualJournalActionError(current.blocker.message);
      }
      const result = await actions.run({
        client,
        csrfToken,
        initial: detail,
        intent,
        confirmed,
        reason: overrideReason,
        payload: {
          company_id: companyId,
          currency,
          journal_date: date,
          ...(reference.trim() ? { reference_number: reference.trim() } : {}),
          lines: linePayload(lines),
        },
      });
      if (!result) return;
      setDirty(false);
      setRetryIntent(null);
      notify(
        intent === "save"
          ? "Manual Journal draft saved."
          : result.state === "posted"
            ? "Journal approved and posted."
            : "Journal submitted. Awaiting approval.",
      );
      onNavigate(
        "finance",
        intent === "save" ? "journal-detail" : "journal-register",
        intent === "save" ? result.id : undefined,
        { bypassUnsavedGuard: true },
      );
    } catch (caught) {
      const uncertain =
        !(caught instanceof ApiError && caught.status >= 400 && caught.status < 500) &&
        !(caught instanceof ManualJournalActionError);
      setRetryIntent(uncertain ? intent : null);
      setActionError(caught instanceof ManualJournalActionError ? caught.message : errorText(caught));
    } finally {
      operation.current = false;
      onBusyChange?.(false);
      setBusy("");
    }
  };
  if (loadingDetail)
    return <Notice title="Loading Journal" detail="Reading the draft and its current version." />;
  if (loadFailed) return <Notice title="Journal could not be loaded" detail={actionError} destructive />;
  return (
    <WorkFormLayout>
      <section
        data-manual-journal-editor
        className="grid min-w-0 gap-3 rounded-lg border border-border bg-card p-3"
      >
        <div className="grid min-w-0 gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,2fr)]">
          <div className="grid gap-1">
            <Label htmlFor="journal-date">Date *</Label>
            <Input
              id="journal-date"
              type="date"
              value={date}
              disabled={!editable}
              onChange={(event) => {
                setDate(event.target.value);
                setConfirmed(false);
                setDirty(true);
              }}
            />
          </div>
          <TransactionCurrencyField
            id="journal-currency" value={currency}
            options={currentLookup?.value?.currencies ?? options?.currencies ?? (options?.base_currency ? [{code: options.base_currency}] : [])}
            disabled={!editable || Boolean(detail?.source_label === "Recurring Journal Draft")}
            onChange={(next) => {
              if (next === currency) return;
              setCurrency(next);
              setLines((current) => current.map((line) => ({...line, account_id: "", debit: "", credit: "", dimensions: {}})));
              setConfirmed(false);
              setDirty(true);
            }}
          />
          <div className="grid gap-1">
            <Label htmlFor="journal-reference">Ref. No.</Label>
            <Input
              id="journal-reference"
              value={reference}
              disabled={!editable}
              onChange={(event) => {
                setReference(event.target.value);
                setConfirmed(false);
                setDirty(true);
              }}
            />
          </div>
        </div>
        <p className="m-0 text-xs text-muted-foreground" role="status">
          Enter amounts in {currency || "the selected currency"}. Changing currency clears line accounts and amounts.
          {rateSnapshot && currency !== options?.base_currency ? ` 1 ${currency} = ${rateSnapshot.rate} ${rateSnapshot.target_currency}; effective ${rateSnapshot.effective_date}.` : ""}
          {currencyLoading ? " Loading company exchange rate and accounts…" : ""}
        </p>
        {currencyError ? <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="m-0 text-sm text-destructive">{currencyError}</p>
          <Button type="button" variant="link" disabled={!!busy} onClick={() => {setCurrencyLookup(null); setCurrencyReload((value) => value + 1);}}>Reload currency options</Button>
        </div> : null}
        <LineEditor
          lines={lines}
          options={entryOptions}
          displayDecimalPlaces={displayDecimalPlaces}
          disabled={!editable || currencyLoading}
          onChange={(value) => {
            setLines(value);
            setConfirmed(false);
            setDirty(true);
          }}
        />
        <JournalPostingStatus
          state={state}
          {...posting}
          onPeriodsInitialized={async () => {
            await posting.refresh();
            setActionError("");
          }}
        />
        {actionError ? (
          <Notice title="Journal action could not be completed" detail={actionError} destructive />
        ) : null}
        {validationErrors.length ? (
          <Alert ref={validationSummary} id="manual-journal-validation" tabIndex={-1} variant="destructive" role="alert">
            <AlertTitle>Review the Journal form</AlertTitle>
            <AlertDescription>
              <ul className="list-disc space-y-1 pl-5 text-destructive">
                {validationErrors.map((message) => (
                  <li key={message}>{message}</li>
                ))}
              </ul>
            </AlertDescription>
          </Alert>
        ) : null}
        <div className="flex justify-end">
          <div
            className={`grid w-full max-w-sm grid-cols-2 border text-right tabular-nums ${validation.debit === validation.credit && validation.debit > 0n ? "border-[var(--nx-success-border)]" : "border-destructive/40"}`}
          >
            <span className="bg-muted px-3 py-2 font-semibold">
              <span className="mb-1 block text-xs font-normal text-muted-foreground">Total debit</span>
              {formatJournalDisplayAmount(
                formatJournalAmount(validation.debit, decimalPlaces),
                displayDecimalPlaces,
              )}
            </span>
            <span className="bg-muted px-3 py-2 font-semibold">
              <span className="mb-1 block text-xs font-normal text-muted-foreground">Total credit</span>
              {formatJournalDisplayAmount(
                formatJournalAmount(validation.credit, decimalPlaces),
                displayDecimalPlaces,
              )}
            </span>
          </div>
        </div>
        {baseTotals ? <p className="m-0 text-right text-xs text-muted-foreground" role="status">
          Base currency totals · {options?.base_currency}: debit {formatJournalDisplayAmount(formatJournalAmount(baseTotals.debit, options?.decimal_places ?? 2), displayDecimalPlaces)} / credit {formatJournalDisplayAmount(formatJournalAmount(baseTotals.credit, options?.decimal_places ?? 2), displayDecimalPlaces)}
        </p> : null}
        {actionVisibility.approveAndClose && canContinue ? (
          <div className="grid gap-2 border-t border-border pt-2">
            <p className="m-0 text-xs text-muted-foreground" role="status">
              {needsReview
                ? "Approve & Close saves, submits and posts this Journal after final review."
                : "Approve & Close saves and submits this Journal. It will remain Awaiting approval for an authorized approver."}
            </p>
            {needsReview ? (
              <div className="flex items-start gap-2">
                <Checkbox
                  id="manual-journal-final-review"
                  checked={confirmed}
                  disabled={!!busy}
                  onCheckedChange={(value) => setConfirmed(value === true)}
                />
                <Label htmlFor="manual-journal-final-review" className="text-xs font-normal">
                  Final review confirmed: I verified the date, currency, exchange rate, nominal accounts, balance
                  and reference.
                </Label>
              </div>
            ) : null}
            {needsReview && needsOverride ? (
              <div className="grid gap-1">
                <Label htmlFor="manual-journal-override">Self-approval override reason *</Label>
                <Input
                  id="manual-journal-override"
                  value={overrideReason}
                  maxLength={500}
                  disabled={!!busy}
                  onChange={(event) => setOverrideReason(event.target.value)}
                />
              </div>
            ) : null}
          </div>
        ) : null}
        {retryIntent ? (
          <p role="status" className="m-0 text-xs text-muted-foreground">
            The last request could not be confirmed. Retry the same action to resume safely; your lines are
            retained.
          </p>
        ) : null}
        <footer
          aria-label="Manual Journal actions"
          className="flex flex-wrap justify-end gap-2 border-t border-border pt-2"
        >
          {actionVisibility.saveDraft && canSave ? (
            <Button
              type="button"
              variant="outline"
              disabled={!!busy || (retryIntent !== null && retryIntent !== "save")}
              onClick={() => void run("save")}
            >
              {busy === "save" ? "Saving…" : "Save Draft"}
            </Button>
          ) : null}
          {actionVisibility.approveAndClose && canContinue ? (
            <Button
              type="button"
              disabled={
                !!busy ||
                (retryIntent !== null && retryIntent !== "approve")
              }
              aria-describedby={validationErrors.length ? "manual-journal-validation" : undefined}
              onClick={() => void run("approve")}
            >
              {busy === "approve" ? "Processing…" : "Approve & Close"}
            </Button>
          ) : null}
        </footer>
      </section>
    </WorkFormLayout>
  );
}

function LineEditor({
  lines,
  options,
  displayDecimalPlaces,
  mode = "manual",
  disabled,
  onChange,
}: {
  lines: DraftLine[];
  options: JournalOptions | null;
  displayDecimalPlaces: number;
  mode?: "manual" | "recurring";
  disabled?: boolean;
  onChange: (lines: DraftLine[]) => void;
}) {
  const change = (index: number, field: keyof JournalLineInput, value: string) =>
    onChange(lines.map((line, i) => (i === index ? { ...line, [field]: value } : line)));
  const changeAccount = (index: number, accountId: string) =>
    onChange(
      lines.map((line, i) => (i === index ? { ...line, account_id: accountId, dimensions: {} } : line)),
    );
  const changeDimension = (index: number, dimension: string, value: string) =>
    onChange(
      lines.map((line, i) =>
        i === index ? { ...line, dimensions: { ...line.dimensions, [dimension]: value } } : line,
      ),
    );
  const nominalOptions = (options?.nominals ?? [])
    .filter((item) => mode === "manual" || item.kind === "general")
    .map((item) => ({
      value: item.id,
      label: `${item.code} · ${item.name}${item.kind === "bank" ? " · Bank" : ""}`,
    }));
  return (
    <WorkFormLayout>
      <div className="min-w-0">
        <NativeTable className="block w-full table-fixed text-sm md:table">
          <caption className="sr-only">Journal lines</caption>
          <thead className="sr-only bg-primary text-left text-primary-foreground md:not-sr-only">
            <tr>
              <th scope="col" className="w-[32%] px-2 py-2">
                Nominal Account
              </th>
              <th scope="col" className="w-[26%] px-2 py-2">
                Description
              </th>
              <th scope="col" className="w-[15%] px-2 py-2 text-right">
                Debit
              </th>
              <th scope="col" className="w-[15%] px-2 py-2 text-right">
                Credit
              </th>
              <th scope="col" className="w-[12%] px-2 py-2">
                Action
              </th>
            </tr>
          </thead>
          <tbody className="grid gap-2 md:table-row-group">
            {lines.map((line, index) => (
              <tr
                key={line.client_id}
                className="grid min-w-0 grid-cols-2 gap-2 rounded-lg border border-border p-2 md:table-row md:rounded-none md:border-x-0 md:border-b-0 md:p-0"
              >
                <td className="col-span-2 grid min-w-0 content-start gap-1.5 md:table-cell md:p-1.5">
                  <span aria-hidden="true" className="text-sm font-medium md:hidden">
                    Nominal Account · Line {index + 1}
                  </span>
                  <SearchableSelect
                    label={`Nominal account line ${index + 1}`}
                    searchLabel={`Search nominal account line ${index + 1}`}
                    value={line.account_id}
                    options={nominalOptions}
                    placeholder="Select nominal"
                    disabled={disabled}
                    required
                    onValueChange={(value) => changeAccount(index, value)}
                  />
                  {(() => {
                    const dimensions =
                      options?.nominals.find((item) => item.id === line.account_id)?.required_dimensions ??
                      [];
                    if (dimensions.length === 0) return null;
                    return (
                      <div className="grid gap-1.5">
                        {dimensions.map((dimension) => (
                          <Input
                            key={dimension}
                            aria-label={`${dimension.replaceAll("_", " ")} dimension line ${index + 1}`}
                            placeholder={dimension.replaceAll("_", " ")}
                            value={line.dimensions[dimension] ?? ""}
                            disabled={disabled}
                            onChange={(event) => changeDimension(index, dimension, event.target.value)}
                          />
                        ))}
                      </div>
                    );
                  })()}
                </td>
                <td className="col-span-2 grid min-w-0 content-start gap-1.5 md:table-cell md:p-1.5">
                  <span aria-hidden="true" className="text-sm font-medium md:hidden">
                    Description
                  </span>
                  <Input
                    aria-label={`Description line ${index + 1}`}
                    value={line.description}
                    disabled={disabled}
                    onChange={(event) => change(index, "description", event.target.value)}
                  />
                </td>

                <td className="grid min-w-0 content-start gap-1.5 md:table-cell md:p-1.5">
                  <span aria-hidden="true" className="text-sm font-medium md:hidden">
                    Debit
                  </span>
                  <JournalAmountInput
                    label={`Debit line ${index + 1}`}
                    value={line.debit}
                    displayDecimalPlaces={displayDecimalPlaces}
                    disabled={disabled}
                    onChange={(value) => change(index, "debit", value || "0")}
                  />
                </td>
                <td className="grid min-w-0 content-start gap-1.5 md:table-cell md:p-1.5">
                  <span aria-hidden="true" className="text-sm font-medium md:hidden">
                    Credit
                  </span>
                  <JournalAmountInput
                    label={`Credit line ${index + 1}`}
                    value={line.credit}
                    displayDecimalPlaces={displayDecimalPlaces}
                    disabled={disabled}
                    onChange={(value) => change(index, "credit", value || "0")}
                  />
                </td>
                <td className="col-span-2 flex justify-end md:table-cell md:p-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={disabled || lines.length <= 2}
                    onClick={() => onChange(lines.filter((_, i) => i !== index))}
                  >
                    Remove
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </NativeTable>
        {!disabled ? (
          <Button
            type="button"
            className="mt-2"
            variant="outline"
            onClick={() => onChange([...lines, emptyLine()])}
          >
            ＋ Add More
          </Button>
        ) : null}
      </div>
    </WorkFormLayout>
  );
}

function JournalDetailView({
  client,
  journalId,
  setError,
  onNavigate,
  displayDecimalPlaces,
  csrfToken,
  notify,
  actionVisibility,
}: Common & { journalId?: string }) {
  const [detail, setDetail] = useState<JournalDetail | null>(null);
  useEffect(() => {
    if (!journalId) return;
    client
      .detail(journalId)
      .then(setDetail)
      .catch((caught) => setError(errorText(caught)));
  }, [client, journalId, setError]);
  if (!journalId)
    return <Notice title="Select a Journal" detail="Open a Journal from the register to view its detail." />;
  if (!detail) return <Notice title="Loading Journal" detail="Reading lines and lifecycle evidence." />;
  return (
    <div className="space-y-3">
      <section className="rounded-lg border border-border bg-card p-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-sm text-muted-foreground">{detail.source_label}</p>
            <h2 className="text-section leading-tight font-semibold">{detail.display_number}</h2>
            <p className="mt-1 text-sm">
              {detail.journal_date} · {detail.currency} · {detail.reference_number ?? "No reference"}
            </p>
            {detail.rate_snapshot && detail.currency !== detail.base_currency && detail.base_currency ? (
              <p className="mt-1 text-xs text-muted-foreground">1 {detail.currency} = {detail.rate_snapshot.rate} {detail.base_currency} · Effective {detail.rate_snapshot.effective_date}</p>
            ) : null}
          </div>
          <div className="flex gap-2">
            <StateBadge state={detail.state} />
            {detail.capabilities.update ? (
              <Button variant="outline" onClick={() => onNavigate("finance", "manual-journal", detail.id)}>
                Edit draft
              </Button>
            ) : null}
            {detail.capabilities.approve || detail.capabilities.reject ? (
              <Button onClick={() => onNavigate("finance", "journal-approval", detail.id)}>Final review</Button>
            ) : null}
            {detail.capabilities.reverse ? (
              <Button variant="destructive" onClick={() => onNavigate("finance", "journal-reversal", detail.id)}>
                Reverse
              </Button>
            ) : null}
          </div>
        </div>
      </section>
      {actionVisibility.deleteDraft && detail.capabilities.delete_draft ? (
        <DraftJournalDeletion detail={detail} client={client} csrfToken={csrfToken} notify={notify}
          setError={setError} onNavigate={onNavigate} />
      ) : null}
      <section className="overflow-hidden rounded-lg border border-border bg-card">
        <div className="overflow-x-auto">
          <WorkTable tableId="app/features/finance/views/finance-journals-workspace:3" className="w-full min-w-[560px] text-sm">
            <thead className="bg-primary text-left text-primary-foreground">
              <tr>
                {["Nominal Account", "Description", "Debit", "Credit"].map((value) => (
                  <th key={value} className="px-3 py-2">
                    {value}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {detail.lines.map((line) => (
                <tr key={line.id} className="border-t border-border">
                  <td className="px-3 py-2 font-medium">
                    {line.account_code} · {line.account_name}
                  </td>
                  <td className="px-3 py-2">{line.description}</td>
                  <td className="px-3 py-2 text-right tabular-nums">
                    {formatJournalDisplayAmount(line.debit, displayDecimalPlaces)}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">
                    {formatJournalDisplayAmount(line.credit, displayDecimalPlaces)}
                  </td>
                </tr>
              ))}
            </tbody>
          </WorkTable>
        </div>
        <div className="border-t border-border bg-muted/30 px-3 py-2 text-right font-semibold">
          Total · {money(detail.total, detail.currency, displayDecimalPlaces)}
        </div>
      </section>
      <JournalPostingStatus
        state={detail.state}
        eligibility={detail.posting_eligibility}
        onPeriodsInitialized={async () => {
          const refreshed = await client.detail(detail.id);
          setDetail((current) => current?.id === refreshed.id ? refreshed : current);
        }}
      />
      <section className="rounded-lg border border-border bg-card p-3">
        <h3 className="font-semibold">Lifecycle evidence</h3>
        <ol className="mt-3 space-y-2">
          {detail.events.map((event) => (
            <li
              key={event.id}
              className="flex flex-col justify-between gap-1 border-l-2 border-primary/30 pl-3 text-sm sm:flex-row"
            >
              <span>
                <strong className="capitalize">{event.event_type}</strong> by {event.actor_name}
                {event.reason ? ` · ${event.reason}` : ""}
              </span>
              <time className="text-muted-foreground">{new Date(event.occurred_at).toLocaleString()}</time>
            </li>
          ))}
          {detail.events.length === 0 ? (
            <li className="text-sm text-muted-foreground">Source evidence is owned by the originating module.</li>
          ) : null}
        </ol>
      </section>
    </div>
  );
}

function DraftJournalDeletion({
  detail,
  client,
  csrfToken,
  notify,
  setError,
  onNavigate,
}: Pick<Common, "client" | "csrfToken" | "notify" | "setError" | "onNavigate"> & { detail: JournalDetail }) {
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const pending = useRef(false);
  const request = useRef<{ body: string; key: string } | null>(null);
  const remove = async () => {
    if (
      pending.current ||
      !detail.version ||
      !detail.capabilities.delete_draft ||
      !confirmed ||
      reason.trim().length < 3
    )
      return;
    const body = { expected_version: detail.version, reason: reason.trim() };
    const serialized = JSON.stringify(body);
    if (request.current?.body !== serialized) request.current = { body: serialized, key: key("delete") };
    pending.current = true;
    setBusy(true);
    setFailure("");
    try {
      await client.delete(detail.id, body, csrfToken(), request.current.key);
      notify("Draft Journal content permanently deleted; audit tombstone retained.");
      onNavigate("finance", "journal-register", undefined, { bypassUnsavedGuard: true });
    } catch (caught) {
      setFailure(errorText(caught));
      setError(errorText(caught));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  return (
    <details className="rounded-lg border border-border p-3">
      <summary className="cursor-pointer text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        Draft actions
      </summary>
      <div className="mt-3 grid gap-2">
        {failure ? (
          <Notice title="Draft deletion could not be completed" detail={failure} destructive />
        ) : null}
        <Label htmlFor="delete-reason">Permanent deletion reason</Label>
        <Input
          id="delete-reason"
          value={reason}
          maxLength={500}
          disabled={busy}
          onChange={(event) => setReason(event.target.value)}
        />
        <div className="flex items-center gap-2">
          <Checkbox
            id="confirm-draft-delete"
            checked={confirmed}
            disabled={busy}
            onCheckedChange={(value) => setConfirmed(value === true)}
          />
          <Label htmlFor="confirm-draft-delete" className="font-normal">
            Confirm permanent deletion
          </Label>
        </div>
        <Button
          type="button"
          variant="destructive"
          className="justify-self-start"
          disabled={busy || !confirmed || reason.trim().length < 3}
          onClick={() => void remove()}
        >
          {busy ? "Deleting…" : "Delete draft permanently"}
        </Button>
      </div>
    </details>
  );
}

function JournalApproval({
  client,
  companyId,
  csrfToken,
  notify,
  setError,
  initialId,
  displayDecimalPlaces,
  embedded = false,
  onComplete,
}: Common & { initialId?: string; embedded?: boolean; onComplete?: (id: string) => void }) {
 const [workPageSize, setWorkPageSize] = useState(25);
  const [items, setItems] = useState<JournalSummary[]>([]);
  const [selected, setSelected] = useState(initialId ?? "");
  const [detail, setDetail] = useState<JournalDetail | null>(null);
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [cursor, setCursor] = useState<string | undefined>();
  const [cursorHistory, setCursorHistory] = useState<(string | undefined)[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const load = useCallback(async () => {
    if (!companyId) return;
    setLoading(true);
    try {
      const result = await client.list({
        company_id: companyId,
        approval_queue: true,
        limit: workPageSize,
        ...(cursor ? { cursor } : {}),
      });
      setItems(result.items);
      setNextCursor(result.next_cursor);
      setSelected((value) => value || result.items[0]?.id || "");
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setLoading(false);
    }
  }, [client, companyId, cursor, setError, workPageSize]);
  useEffect(() => {
    if (embedded) return;
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [embedded, load]);
  useEffect(() => {
    if (!selected) return;
    client
      .detail(selected)
      .then(setDetail)
      .catch((caught) => setError(errorText(caught)));
  }, [client, selected, setError]);
  const decide = async (action: "reject" | "post") => {
    if (!detail?.version) return;
    setBusy(true);
    try {
      if (action === "post") {
        const current = await client.postingEligibility({ company_id: detail.company_id, journal_date: detail.journal_date });
        setDetail({ ...detail, posting_eligibility: current });
        if (current.blocker) {
          setError(current.blocker.message);
          return;
        }
      }
      await client.decide(
        detail.id,
        {
          expected_version: detail.version,
          action,
          ...(reason.trim() ? { reason: reason.trim() } : {}),
          ...(note.trim() ? { approval_note: note.trim() } : {}),
          confirmed: action === "post" && confirmed,
        },
        csrfToken(),
        key(action),
      );
      notify(action === "post" ? "Journal confirmed and posted." : "Journal rejected back to draft.");
      if (embedded) {
        onComplete?.(detail.id);
        return;
      }
      setSelected("");
      setDetail(null);
      setReason("");
      setNote("");
      setConfirmed(false);
      await load();
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={embedded ? "" : "grid gap-3 xl:grid-cols-[22rem_1fr]"}>
      {!embedded ? (
        <aside className="rounded-lg border border-border bg-card">
          <div className="border-b border-border p-3 font-semibold">Submitted queue</div>
          {loading ? <p className="p-3 text-sm text-muted-foreground">Loading submitted Journals…</p> : null}
          {items.map((item) => (
            <button
              type="button"
              key={item.id}
              className={`block w-full border-b border-border p-3 text-left hover:bg-muted/40 ${selected === item.id ? "bg-primary/10" : ""}`}
              onClick={() => setSelected(item.id)}
            >
              <strong>{item.display_number}</strong>
              <span className="mt-1 block text-sm text-muted-foreground">
                {item.journal_date} · {money(item.total, item.currency, displayDecimalPlaces)}
              </span>
            </button>
          ))}
          {items.length === 0 ? <p className="p-3 text-sm text-muted-foreground">No Journals await approval.</p> : null}
          <WorkPagination size={workPageSize} page={cursorHistory.length} start={items.length ? cursorHistory.length * workPageSize + 1 : 0} end={cursorHistory.length * workPageSize + items.length} total={nextCursor ? undefined : cursorHistory.length * workPageSize + items.length} hasMore={Boolean(nextCursor)} previous={cursorHistory.length > 0} next={Boolean(nextCursor)} busy={loading} onPrevious={() => {
              setSelected("");
              setDetail(null);
              setCursorHistory((value) => value.slice(0, -1));
              setCursor(cursorHistory.at(-1));
            }} onNext={() => {
              if (!nextCursor) return;
              setSelected("");
              setDetail(null);
              setCursorHistory((value) => [...value, cursor]);
              setCursor(nextCursor);
            }} onSizeChange={(size) => { setWorkPageSize(size); setCursor(undefined); setCursorHistory([]); }} />
        </aside>
      ) : null}
      <section className="rounded-lg border border-border bg-card p-3">
        {detail ? (
          <>
            <div className="flex flex-wrap justify-between gap-3">
              <div>
                <h2 className="text-section leading-tight font-semibold">{detail.display_number}</h2>
                <p className="text-sm text-muted-foreground">
                  Prepared by {detail.maker_user_id} · {detail.currency} transaction currency
                </p>
              </div>
              <Badge variant="outline">Balanced · {money(detail.total, detail.currency, displayDecimalPlaces)}</Badge>
            </div>
            <div className="mt-3">
              <JournalPostingStatus
                state={detail.state}
                eligibility={detail.posting_eligibility}
                onPeriodsInitialized={async () => {
                  const refreshed = await client.detail(detail.id);
                  setDetail((current) => current?.id === refreshed.id ? refreshed : current);
                }}
              />
            </div>
            <div className="mt-2">
              <ReadOnlyLines detail={detail} displayDecimalPlaces={displayDecimalPlaces} />
            </div>
            <div className="mt-2 grid gap-3 md:grid-cols-2">
              <div className="grid gap-1">
                <Label htmlFor="decision-note">Approval note</Label>
                <Textarea id="decision-note" value={note} onChange={(event) => setNote(event.target.value)} />
              </div>
              <div className="grid gap-1">
                <Label htmlFor="decision-reason">
                  {detail.capabilities.super_admin_override_available
                    ? "Self-approval override reason *"
                    : "Rejection reason"}
                </Label>
                <Textarea
                  id="decision-reason"
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  maxLength={500}
                  required={detail.capabilities.super_admin_override_available}
                  aria-describedby="journal-approval-guidance"
                />
              </div>
            </div>
            <p id="journal-approval-guidance" className="mt-3 text-sm text-muted-foreground" role="status">
              {!detail.capabilities.approve
                ? "Approval is unavailable for your account. An authorized approver must review this Journal."
                : detail.capabilities.super_admin_override_available
                  ? "You prepared this Journal. Enter an override reason of at least 3 characters to approve it as Super Administrator."
                  : detail.capabilities.self_approval_required
                    ? "Your assigned self-approval permission allows you to approve this Journal. An override reason is not required."
                    : "Confirm the final review to approve and post. A reason is required only when rejecting to draft."}
            </p>
            <div className="mt-2 flex items-start gap-3 rounded-md border border-border bg-muted/30 p-3">
              <Checkbox
                id="journal-final-confirmation"
                checked={confirmed}
                onCheckedChange={(value) => setConfirmed(value === true)}
              />
              <Label htmlFor="journal-final-confirmation" className="block text-sm font-normal">
                <strong>Final review confirmed.</strong>{" "}
                I verified the date, currency, exchange rate, nominal accounts, balance and supporting reference.
              </Label>
            </div>
            <div className="mt-2 flex justify-end gap-2">
              <Button
                variant="outline"
                disabled={busy || reason.trim().length < 3 || !detail.capabilities.reject}
                onClick={() => void decide("reject")}
              >
                Reject to draft
              </Button>
              <Button
                disabled={
                  busy ||
                  !confirmed ||
                  !detail.capabilities.approve ||
                  (detail.capabilities.self_approval_required &&
                    detail.capabilities.super_admin_override_available &&
                    reason.trim().length < 3)
                }
                onClick={() => void decide("post")}
              >
                Approve and Post
              </Button>
            </div>
          </>
        ) : (
          <Notice
            title="Select a submitted Journal"
            detail="Choose an item from the approval queue for final review."
          />
        )}
      </section>
    </div>
  );
}

function JournalReversal({
  client,
  companyId,
  csrfToken,
  notify,
  setError,
  initialId,
  displayDecimalPlaces,
  embedded = false,
  onComplete,
}: Common & { initialId?: string; embedded?: boolean; onComplete?: (id: string) => void }) {
 const [workPageSize, setWorkPageSize] = useState(25);
  const [items, setItems] = useState<JournalSummary[]>([]);
  const [selected, setSelected] = useState(initialId ?? "");
  const [detail, setDetail] = useState<JournalDetail | null>(null);
  const [date, setDate] = useState(today());
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [cursor, setCursor] = useState<string | undefined>();
  const [cursorHistory, setCursorHistory] = useState<(string | undefined)[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const load = useCallback(async () => {
    if (!companyId) return;
    setLoading(true);
    try {
      const result = await client.list({
        company_id: companyId,
        source: "manual",
        state: "posted",
        approval_queue: false,
        limit: workPageSize,
        ...(cursor ? { cursor } : {}),
      });
      setItems(result.items);
      setNextCursor(result.next_cursor);
      setSelected((value) => value || result.items[0]?.id || "");
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setLoading(false);
    }
  }, [client, companyId, cursor, setError, workPageSize]);
  useEffect(() => {
    if (embedded) return;
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [embedded, load]);
  useEffect(() => {
    if (selected)
      client
        .detail(selected)
        .then(setDetail)
        .catch((caught) => setError(errorText(caught)));
  }, [client, selected, setError]);
  const reverse = async () => {
    if (!detail?.version || date < detail.journal_date || reason.trim().length < 3 || !confirmed) return;
    setBusy(true);
    try {
      await client.reverse(
        detail.id,
        { expected_version: detail.version, reversal_date: date, reason: reason.trim() },
        csrfToken(),
        key("reverse"),
      );
      notify("Compensating reversal posted.");
      if (embedded) {
        onComplete?.(detail.id);
        return;
      }
      setDetail(null);
      setSelected("");
      setReason("");
      setConfirmed(false);
      await load();
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={embedded ? "" : "grid gap-3 lg:grid-cols-[20rem_1fr]"}>
      {!embedded ? (
        <section className="rounded-lg border border-border bg-card p-3">
          <Label htmlFor="reversal-source">Posted Manual Journal</Label>
          <NativeSelect
            id="reversal-source"
            className="mt-2 h-(--nx-control-height) w-full rounded-md border border-input bg-background px-3"
            value={selected}
            onChange={(event) => setSelected(event.target.value)}
          >
            <option value="">Select Journal</option>
            {items.map((item) => (
              <option key={item.id} value={item.id}>
                {item.display_number} · {item.journal_date}
              </option>
            ))}
          </NativeSelect>
          {loading ? <p className="mt-3 text-sm text-muted-foreground">Loading posted Journals…</p> : null}
          <WorkPagination size={workPageSize} page={cursorHistory.length} start={items.length ? cursorHistory.length * workPageSize + 1 : 0} end={cursorHistory.length * workPageSize + items.length} total={nextCursor ? undefined : cursorHistory.length * workPageSize + items.length} hasMore={Boolean(nextCursor)} previous={cursorHistory.length > 0} next={Boolean(nextCursor)} busy={loading} onPrevious={() => {
              setSelected("");
              setDetail(null);
              setCursorHistory((value) => value.slice(0, -1));
              setCursor(cursorHistory.at(-1));
            }} onNext={() => {
              if (!nextCursor) return;
              setSelected("");
              setDetail(null);
              setCursorHistory((value) => [...value, cursor]);
              setCursor(nextCursor);
            }} onSizeChange={(size) => { setWorkPageSize(size); setCursor(undefined); setCursorHistory([]); }} />
        </section>
      ) : null}
      <section className="rounded-lg border border-border bg-card p-3">
        {detail ? (
          <>
            <h2 className="text-section leading-tight font-semibold">Reverse {detail.display_number}</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              The original posting remains immutable. A new compensating Journal will be posted.
            </p>
            <div className="mt-2">
              <ReadOnlyLines detail={detail} displayDecimalPlaces={displayDecimalPlaces} />
            </div>
            <div className="mt-2 grid gap-3 md:grid-cols-2">
              <div className="grid gap-1">
                <Label htmlFor="reversal-date">Reversal date</Label>
                <Input
                  id="reversal-date"
                  type="date"
                  min={detail.journal_date}
                  value={date}
                  onChange={(event) => setDate(event.target.value)}
                />
              </div>
              <div className="grid gap-1">
                <Label htmlFor="reversal-reason">Reason</Label>
                <Input id="reversal-reason" value={reason} onChange={(event) => setReason(event.target.value)} />
              </div>
            </div>
            {date < detail.journal_date ? (
              <p className="mt-3 text-sm text-destructive">The reversal date cannot be before {detail.journal_date}.</p>
            ) : null}
            <div className="mt-2 flex items-start gap-3 rounded-md border border-border bg-muted/30 p-3">
              <Checkbox
                id="confirm-reversal"
                checked={confirmed}
                onCheckedChange={(value) => setConfirmed(value === true)}
              />
              <Label htmlFor="confirm-reversal" className="font-normal">
                I confirm this creates an immutable compensating posting; it does not alter the original Journal.
              </Label>
            </div>
            <div className="mt-2 flex justify-end">
              <Button
                variant="destructive"
                disabled={
                  busy ||
                  !confirmed ||
                  date < detail.journal_date ||
                  reason.trim().length < 3 ||
                  !detail.capabilities.reverse
                }
                onClick={() => void reverse()}
              >
                Post compensating reversal
              </Button>
            </div>
          </>
        ) : (
          <Notice
            title="Select a posted Manual Journal"
            detail="Bank and Payroll sources must be reversed in their owning module."
          />
        )}
      </section>
    </div>
  );
}

function RecurringJournals({
  client,
  companyId,
  options,
  csrfToken,
  permissions,
  notify,
  setError,
  displayDecimalPlaces,
  onDirtyChange,
}: Common & { onDirtyChange?: (dirty: boolean) => void }) {
 const [workPageSize, setWorkPageSize] = useState(25);
 const [occurrencePageSize, setOccurrencePageSize] = useState(25);
  const [items, setItems] = useState<RecurringJournalTemplate[]>([]);
  const [selected, setSelected] = useState<RecurringJournalTemplate | null>(null);
  const [status, setStatus] = useState<"" | "active" | "inactive">("");
  const [cursor, setCursor] = useState<string | undefined>();
  const [cursorHistory, setCursorHistory] = useState<(string | undefined)[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [schedule, setSchedule] = useState<"monthly" | "quarterly">("monthly");
  const [start, setStart] = useState(today());
  const [end, setEnd] = useState("");
  const [reference, setReference] = useState("");
  const [narration, setNarration] = useState("");
  const [lines, setLines] = useState<DraftLine[]>([emptyLine(), emptyLine()]);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [formErrors, setFormErrors] = useState<string[]>([]);
  const [pendingStatus, setPendingStatus] = useState<RecurringJournalTemplate | null>(null);
  const [historyTemplate, setHistoryTemplate] = useState<RecurringJournalTemplate | null>(null);
  const [occurrences, setOccurrences] = useState<RecurringJournalOccurrenceDirectory["items"]>([]);
  const [occurrenceCursor, setOccurrenceCursor] = useState<string | undefined>();
  const [occurrenceHistory, setOccurrenceHistory] = useState<(string | undefined)[]>([]);
  const [occurrenceNext, setOccurrenceNext] = useState<string | null>(null);
  const [occurrenceLoading, setOccurrenceLoading] = useState(false);
  const [drawerMode, setDrawerMode] = useState<"form" | "history" | null>(null);
  const [formDirty, setFormDirty] = useState(false);
  const canManage = permissions.has("finance.recurring_journal.manage");
  const decimalPlaces = options?.decimal_places ?? 2;
  const lineValidation = useMemo(() => validateJournalLines(linePayload(lines), decimalPlaces), [decimalPlaces, lines]);

  useEffect(() => {
    onDirtyChange?.(drawerMode === "form" && formDirty);
    return () => onDirtyChange?.(false);
  }, [drawerMode, formDirty, onDirtyChange]);

  const load = useCallback(async () => {
    if (!companyId) return;
    setLoading(true);
    try {
      const result = await client.recurring({
        company_id: companyId,
        ...(status ? { status } : {}),
        limit: workPageSize,
        ...(cursor ? { cursor } : {}),
      });
      setItems(result.items);
      setNextCursor(result.next_cursor);
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setLoading(false);
    }
  }, [client, companyId, cursor, setError, status, workPageSize]);
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const loadOccurrences = useCallback(
    async (item: RecurringJournalTemplate, next?: string, requestedSize = occurrencePageSize) => {
      setOccurrenceLoading(true);
      try {
        const result = await client.occurrences(item.id, { limit: requestedSize, ...(next ? { cursor: next } : {}) });
        setOccurrences(result.items);
        setOccurrenceNext(result.next_cursor);
        setHistoryTemplate(item);
      } catch (caught) {
        setError(errorText(caught));
      } finally {
        setOccurrenceLoading(false);
      }
    },
    [client, setError, occurrencePageSize],
  );
  const openHistory = (item: RecurringJournalTemplate) => {
    setOccurrenceCursor(undefined);
    setOccurrenceHistory([]);
    setDrawerMode("history");
    void loadOccurrences(item);
  };
  const edit = (item: RecurringJournalTemplate) => {
    setSelected(item);
    setName(item.name);
    setSchedule(item.schedule);
    setStart(item.start_date);
    setEnd(item.end_date ?? "");
    setReference(item.reference_pattern ?? "");
    setNarration(item.narration);
    setLines(item.lines.map((line) => ({ ...line, client_id: crypto.randomUUID() })));
    setFormErrors([]);
    setFormDirty(false);
    setDrawerMode("form");
  };
  const reset = () => {
    setSelected(null);
    setName("");
    setSchedule("monthly");
    setStart(today());
    setEnd("");
    setReference("");
    setNarration("");
    setLines([emptyLine(), emptyLine()]);
    setFormErrors([]);
    setFormDirty(false);
  };
  const openCreate = () => {
    reset();
    setDrawerMode("form");
  };
  const closeDrawer = () => {
    if (drawerMode === "form" && formDirty && typeof window !== "undefined") {
      if (!window.confirm("You have unsaved recurring Journal changes. Close the drawer and discard them?")) return;
    }
    setDrawerMode(null);
    setHistoryTemplate(null);
    setFormDirty(false);
  };
  const validate = () => {
    const errors = [...lineValidation.errors, ...requiredDimensionErrors(lines, options)];
    if (!name.trim()) errors.unshift("Enter a template name.");
    if (!narration.trim()) errors.push("Enter a narration.");
    if (!start) errors.push("Select a start date.");
    if (end && start && end < start) errors.push("The end date cannot be before the start date.");
    setFormErrors(errors);
    return errors.length === 0;
  };
  const save = async () => {
    if (!companyId || !validate()) return;
    setBusy(true);
    try {
      const input = {
        name: name.trim(),
        schedule,
        start_date: start,
        ...(end ? { end_date: end } : {}),
        ...(reference.trim() ? { reference_pattern: reference.trim() } : {}),
        narration: narration.trim(),
        lines: linePayload(lines),
      };
      if (selected) {
        await client.updateRecurring(
          selected.id,
          { ...input, expected_version: selected.version },
          csrfToken(),
          key("recurring-update"),
        );
        notify("Recurring Journal template updated.");
      } else {
        await client.createRecurring({ ...input, company_id: companyId }, csrfToken(), key("recurring-create"));
        notify("Recurring Journal template saved inactive for review.");
      }
      reset();
      setDrawerMode(null);
      await load();
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  };
  const confirmStatus = async () => {
    if (!pendingStatus || reason.trim().length < 3) return;
    setBusy(true);
    try {
      const action = pendingStatus.status === "active" ? "inactivate" : "activate";
      await client.recurringStatus(
        pendingStatus.id,
        { expected_version: pendingStatus.version, action, reason: reason.trim() },
        csrfToken(),
        key("recurring-status"),
      );
      notify(`Recurring Journal ${action === "activate" ? "activated" : "inactivated"}.`);
      setPendingStatus(null);
      setReason("");
      await load();
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-3">
      <section className="overflow-hidden rounded-lg border border-border bg-card">
        <div className="flex flex-wrap items-end justify-between gap-3 border-b border-border p-3">
          <Field label="Template status">
            <NativeSelect
              aria-label="Template status"
              className="h-(--nx-control-height) min-w-48 rounded-md border border-input bg-background px-3"
              value={status}
              onChange={(event) => {
                setStatus(event.target.value as typeof status);
                setCursor(undefined);
                setCursorHistory([]);
              }}
            >
              <option value="">All statuses</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </NativeSelect>
          </Field>
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-sm text-muted-foreground">
              Worker output is draft-only and remains subject to the normal approval workflow.
            </span>
            {canManage ? <Button onClick={openCreate}>＋ New template</Button> : null}
          </div>
        </div>
        <div className="overflow-x-auto">
          <WorkTable paging={false} tableId="app/features/finance/views/finance-journals-workspace:4" className="w-full min-w-[820px] text-sm">
            <thead className="bg-primary text-left text-primary-foreground">
              <tr>
                {["Template", "Schedule", "Next draft", "Last generated", "Status", "Action"].map((value) => (
                  <th key={value} className="px-3 py-2">
                    {value}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={6} className="px-3 py-6 text-center text-muted-foreground">
                    Loading recurring templates…
                  </td>
                </tr>
              ) : null}
              {items.map((item) => (
                <tr key={item.id} className="border-t border-border">
                  <td className="px-3 py-2">
                    <strong>{item.name}</strong>
                    <span className="block text-muted-foreground">{item.narration}</span>
                  </td>
                  <td className="px-3 py-2 capitalize">{item.schedule}</td>
                  <td className="px-3 py-2">{item.next_scheduled_date ?? "Complete"}</td>
                  <td className="px-3 py-2">{item.last_generated_date ?? "Not generated"}</td>
                  <td className="px-3 py-2">
                    <Badge variant={item.status === "active" ? "default" : "outline"}>{item.status}</Badge>
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" variant="outline" onClick={() => openHistory(item)}>
                        History
                      </Button>
                      {canManage ? (
                        <Button size="sm" variant="outline" onClick={() => edit(item)}>
                          Edit
                        </Button>
                      ) : null}
                      {canManage ? (
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => setPendingStatus(item)}>
                          {item.status === "active" ? "Inactivate" : "Activate"}
                        </Button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
              {!loading && items.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-3 py-6 text-center text-muted-foreground">
                    No recurring templates match the selected status.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </WorkTable>
        </div>
        <WorkPagination size={workPageSize} page={cursorHistory.length} start={items.length ? cursorHistory.length * workPageSize + 1 : 0} end={cursorHistory.length * workPageSize + items.length} total={nextCursor ? undefined : cursorHistory.length * workPageSize + items.length} hasMore={Boolean(nextCursor)} previous={cursorHistory.length > 0} next={Boolean(nextCursor)} busy={loading} onPrevious={() => {
            setCursorHistory((value) => value.slice(0, -1));
            setCursor(cursorHistory.at(-1));
          }} onNext={() => {
            if (nextCursor) {
              setCursorHistory((value) => [...value, cursor]);
              setCursor(nextCursor);
            }
          }} onSizeChange={(size) => { setWorkPageSize(size); setCursor(undefined); setCursorHistory([]); }} />
      </section>

      {pendingStatus ? (
        <section
          className="space-y-3 rounded-lg border border-border bg-card p-3"
          aria-label="Confirm recurring status change"
        >
          <h2 className="text-section leading-tight font-semibold">
            Confirm {pendingStatus.status === "active" ? "inactivation" : "activation"} of {pendingStatus.name}
          </h2>
          <p className="text-sm text-muted-foreground">
            Activation permits the worker to generate due drafts. It never posts them automatically.
          </p>
          <Field label="Status change reason">
            <Input value={reason} onChange={(event) => setReason(event.target.value)} />
          </Field>
          <div className="flex justify-end gap-2">
            <Button
              variant="outline"
              onClick={() => {
                setPendingStatus(null);
                setReason("");
              }}
            >
              Cancel
            </Button>
            <Button disabled={busy || reason.trim().length < 3} onClick={() => void confirmStatus()}>
              Confirm status change
            </Button>
          </div>
        </section>
      ) : null}

      <Sheet
        open={drawerMode !== null}
        onOpenChange={(open) => {
          if (!open) closeDrawer();
        }}
      >
        <SheetContent
          portalClassName="relative isolate z-[1300]"
          className={`${journalDensity} gap-0 data-[side=right]:w-full data-[side=right]:max-w-none data-[side=right]:sm:max-w-[min(96vw,80rem)]`}
        >
          <SheetHeader className="shrink-0 gap-1 border-b border-border p-3! pr-12!">
            <SheetTitle>
              {drawerMode === "history"
                ? "Recurring generation history"
                : selected
                  ? `Edit ${selected.name}`
                  : "New recurring template"}
            </SheetTitle>
            <SheetDescription>
              {drawerMode === "history"
                ? "Review generated drafts, retries and failures for this template."
                : "Recurring templates generate drafts only and remain subject to Journal approval."}
            </SheetDescription>
          </SheetHeader>
          <div className="min-h-0 min-w-0 flex-1 overflow-y-auto p-2 sm:p-3">
            {drawerMode === "history" && historyTemplate ? (
              <section className="overflow-hidden rounded-lg border border-border bg-card">
                <div className="border-b border-border p-3">
                  <h2 className="text-section leading-tight font-semibold">Generation history · {historyTemplate.name}</h2>
                  <p className="text-sm text-muted-foreground">
                    Failures remain isolated to their occurrence; exhausted retries require operator review.
                  </p>
                </div>
                <div className="overflow-x-auto">
                  <WorkTable paging={false} tableId="app/features/finance/views/finance-journals-workspace:5" className="w-full min-w-[720px] text-sm">
                    <thead className="bg-muted">
                      <tr>
                        {["Scheduled date", "State", "Attempts", "Draft", "Last error", "Updated"].map((value) => (
                          <th key={value} className="px-3 py-2 text-left">
                            {value}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {occurrenceLoading ? (
                        <tr>
                          <td colSpan={6} className="px-3 py-6 text-center text-muted-foreground">
                            Loading generation history…
                          </td>
                        </tr>
                      ) : null}
                      {occurrences.map((occurrence) => (
                        <tr key={occurrence.id} className="border-t border-border">
                          <td className="px-3 py-2">{occurrence.scheduled_date}</td>
                          <td className="px-3 py-2">
                            <Badge
                              variant={
                                occurrence.state === "exhausted" || occurrence.state === "failed"
                                  ? "destructive"
                                  : "outline"
                              }
                            >
                              {occurrence.state.replaceAll("_", " ")}
                            </Badge>
                          </td>
                          <td className="px-3 py-2">{occurrence.attempt_count}</td>
                          <td className="px-3 py-2">{occurrence.manual_journal_id ?? "—"}</td>
                          <td className="px-3 py-2">{occurrence.last_error_code ?? "—"}</td>
                          <td className="px-3 py-2">{new Date(occurrence.updated_at).toLocaleString()}</td>
                        </tr>
                      ))}
                      {!occurrenceLoading && occurrences.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="px-3 py-6 text-center text-muted-foreground">
                            No occurrences have been generated.
                          </td>
                        </tr>
                      ) : null}
                    </tbody>
                  </WorkTable>
                </div>
                <WorkPagination size={occurrencePageSize} page={occurrenceHistory.length} start={occurrences.length ? occurrenceHistory.length * occurrencePageSize + 1 : 0} end={occurrenceHistory.length * occurrencePageSize + occurrences.length} total={occurrenceNext ? undefined : occurrenceHistory.length * occurrencePageSize + occurrences.length} hasMore={Boolean(occurrenceNext)} previous={occurrenceHistory.length > 0} next={Boolean(occurrenceNext)} busy={occurrenceLoading} onPrevious={() => {
                    const previous = occurrenceHistory.at(-1);
                    setOccurrenceHistory((value) => value.slice(0, -1));
                    setOccurrenceCursor(previous);
                    void loadOccurrences(historyTemplate, previous);
                  }} onNext={() => {
                    if (occurrenceNext) {
                      setOccurrenceHistory((value) => [...value, occurrenceCursor]);
                      setOccurrenceCursor(occurrenceNext);
                      void loadOccurrences(historyTemplate, occurrenceNext);
                    }
                  }} onSizeChange={(size) => { setOccurrencePageSize(size); setOccurrenceCursor(undefined); setOccurrenceHistory([]); if (historyTemplate) void loadOccurrences(historyTemplate, undefined, size); }} />
              </section>
            ) : null}

            {drawerMode === "form" && canManage ? (
              <section className="space-y-3 rounded-lg border border-border bg-card p-3">
                <h2 className="text-section leading-tight font-semibold">
                  {selected ? `Edit ${selected.name}` : "Add recurring template"}
                </h2>
                <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-4">
                  <Field label="Name">
                    <Input
                      value={name}
                      onChange={(event) => {
                        setName(event.target.value);
                        setFormDirty(true);
                      }}
                    />
                  </Field>
                  <Field label="Schedule">
                    <NativeSelect
                      className="h-(--nx-control-height-sm) min-w-0 rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-2 focus-visible:outline-ring"
                      value={schedule}
                      onChange={(event) => {
                        setSchedule(event.target.value as typeof schedule);
                        setFormDirty(true);
                      }}
                    >
                      <option value="monthly">Monthly</option>
                      <option value="quarterly">Quarterly</option>
                    </NativeSelect>
                  </Field>
                  <Field label="Start date">
                    <Input
                      type="date"
                      value={start}
                      onChange={(event) => {
                        setStart(event.target.value);
                        setFormDirty(true);
                      }}
                    />
                  </Field>
                  <TransactionCurrencyField id="recurring-journal-currency" value={options?.base_currency ?? ""} hint="Recurring templates use the company base currency." />
                  <Field label="Reference pattern">
                    <Input
                      placeholder="Accrual {date}"
                      value={reference}
                      onChange={(event) => {
                        setReference(event.target.value);
                        setFormDirty(true);
                      }}
                    />
                  </Field>
                  <Field label="End date">
                    <Input
                      type="date"
                      min={start}
                      value={end}
                      onChange={(event) => {
                        setEnd(event.target.value);
                        setFormDirty(true);
                      }}
                    />
                  </Field>

                  <Field label="Narration">
                    <Input
                      value={narration}
                      onChange={(event) => {
                        setNarration(event.target.value);
                        setFormDirty(true);
                      }}
                    />
                  </Field>
                </div>
                <LineEditor
                  lines={lines}
                  options={options}
                  displayDecimalPlaces={displayDecimalPlaces}
                  mode="recurring"
                  onChange={(value) => {
                    setLines(value);
                    setFormDirty(true);
                  }}
                />
                {formErrors.length ? (
                  <Alert variant="destructive">
                    <AlertTitle>Review the recurring template</AlertTitle>
                    <AlertDescription>
                      <ul className="list-disc space-y-1 pl-5">
                        {formErrors.map((message) => (
                          <li key={message}>{message}</li>
                        ))}
                      </ul>
                    </AlertDescription>
                  </Alert>
                ) : null}
                <div className="flex justify-end gap-2">
                  <Button disabled={busy} onClick={() => void save()}>
                    {busy ? "Saving…" : "Save template"}
                  </Button>
                </div>
              </section>
            ) : null}
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}

function JournalAmountInput({
  label,
  value,
  displayDecimalPlaces,
  disabled,
  onChange,
}: {
  label: string;
  value: string;
  displayDecimalPlaces: number;
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  // Remount after editing so the field re-renders at the selected display precision.
  const [views, setViews] = useState(0);
  const displayed = formatJournalDisplayAmount(value, displayDecimalPlaces);
  return (
    <AmountInput
      key={views}
      aria-label={label}
      decimals={8}
      value={editing || displayed === "—" ? value : displayed}
      disabled={disabled}
      onFocus={() => setEditing(true)}
      onBlur={() => {
        setEditing(false);
        setViews((count) => count + 1);
      }}
      onValueChange={(raw) => onChange(raw)}
    />
  );
}

/* eslint-disable jsx-a11y/no-noninteractive-tabindex -- A named overflow region needs keyboard focus to scroll its read-only table (WCAG 2.1.1). */
function ReadOnlyLines({ detail, displayDecimalPlaces }: { detail: JournalDetail; displayDecimalPlaces: number }) {
  return (
    <div
      role="region"
      aria-label="Journal lines"
      tabIndex={0}
      className="overflow-x-auto rounded-sm focus-visible:outline-2 focus-visible:outline-ring"
    >
      <NativeTable className="w-full min-w-[560px] text-sm">
        <thead className="bg-muted">
          <tr>
            <th scope="col" className="px-3 py-2 text-left">Nominal Account</th>
            <th scope="col" className="px-3 py-2 text-left">Description</th>
            <th scope="col" className="px-3 py-2 text-right">Debit</th>
            <th scope="col" className="px-3 py-2 text-right">Credit</th>
          </tr>
        </thead>
        <tbody>
          {detail.lines.map((line) => (
            <tr key={line.id} className="border-t border-border">
              <td className="px-3 py-2">
                {line.account_code} · {line.account_name}
              </td>
              <td className="px-3 py-2">{line.description}</td>
              <td className="px-3 py-2 text-right tabular-nums">
                {formatJournalDisplayAmount(line.debit, displayDecimalPlaces)}
              </td>
              <td className="px-3 py-2 text-right tabular-nums">
                {formatJournalDisplayAmount(line.credit, displayDecimalPlaces)}
              </td>
            </tr>
          ))}
        </tbody>
      </NativeTable>
    </div>
  );
}

/* eslint-enable jsx-a11y/no-noninteractive-tabindex */

function Field({ label, children }: { label: string; children: React.ReactElement<{ id?: string }> }) {
  const generatedId = useId();
  const id = children.props.id ?? generatedId;
  return (
    <div className="grid min-w-0 gap-1">
      <Label htmlFor={id}>{label}</Label>
      {cloneElement(children, { id })}
    </div>
  );
}
function StateBadge({ state }: { state: JournalSummary["state"] }) {
  return (
    <Badge
      variant={state === "posted" ? "default" : state === "reversed" ? "destructive" : "outline"}
      className="capitalize"
    >
      {state === "submitted" ? "Awaiting approval" : state}
    </Badge>
  );
}
function Notice({ title, detail, destructive = false }: { title: string; detail: string; destructive?: boolean }) {
  return (
    <Alert variant={destructive ? "destructive" : "default"}>
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>{detail}</AlertDescription>
    </Alert>
  );
}
