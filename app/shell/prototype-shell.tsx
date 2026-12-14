"use client";

import { NativeSelect } from "@/components/ui/native-select";
import { bankWorkspaceLayout } from "@prototype/features/banking/components/bank-workspace-layout";
import { ModuleDesignSurface } from "@/shared/ui/module-design";
import { purchaseSteps } from "@prototype/features/purchasing/model/purchase-workflow";
import { PURCHASE_EXPORT_EVENT } from "@prototype/features/purchasing/model/purchase-export";
import { compactHrWorkspaces } from "@prototype/features/hr/model/hr-section-navigation";
import { usePersistentSalesActivity } from "@prototype/features/sales/model/persistent-sales-activity";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { ActionFeedbackProvider } from "@/shared/ui/action-feedback";
import { WorkspaceCompanySelect } from "./workspace-company-select";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { ChevronsLeft, ChevronsRight, X, Menu, Search, ListChecks, Sparkles, CircleHelp, Bell } from "lucide-react";
import { NexoraMark } from "../shared/ui/nexora-mark";
import { application } from "../shared/constants/application";
import { ModuleIcon } from "./config/module-icons";
import { isModuleInNavigation, isModuleVisible } from "./config/module-access";
import { hashForRoute, type PrototypeRoute } from "./config/prototype-route";
import {
  aiAssistantRoute,
  findPrototypePage,
  prototypeModules,
  prototypePageIndex,
  type PrototypeModule,
} from "./config/prototype-data";
import {
  companies,
  companyModeOptions,
  makeGenericRows,
  notifications,
  roleOptions,
  type CompanyMode,
} from "@prototype/shared/fixtures/mock-data";
import { PrototypeContent, type PrototypeRow, type PrototypeViewState } from "./prototype-content";
import { savedBankingTransactions } from "@prototype/features/banking/views/banking-transaction-detail";
import {
  NexoraIntelligenceLayer,
  type IntelligenceSurface,
} from "@prototype/features/ai/components/nexora-intelligence";

type RouteState = PrototypeRoute;
type DialogState =
  { type: "confirm"; action: string; subject: string } | { type: "notifications" } | { type: "help" } | null;
type Toast = { id: number; tone: "success" | "warning" | "danger" | "info"; title: string; message: string };

const initialRoute: RouteState = { moduleId: "dashboard", pageId: "ceo-executive-dashboard" };
const confirmationActions = new Set([
  "Approve",
  "Reject",
  "Return for revision",
  "Cancel",
  "Delete",
  "Post",
  "Reverse",
  "Submit",
  "Save and submit",
  "Save settings",
  "Discard changes",
  "Start workflow",
]);
const legacyJournalPageIds = new Set([
  "manual-journal",
  "journal-detail",
  "journal-approval",
  "journal-reversal",
  "recurring-journals",
]);
const navigationPageId = (moduleId: string, pageId: string) =>
  moduleId === "assets" && ["add-asset", "asset-detail", "asset-acquisition", "capitalisation"].includes(pageId)
    ? "assets"
    : moduleId === "purchases" && ["purchase-bill-returns", "purchase-asset-returns", "purchase-refunds"].includes(pageId)
      ? "purchase-returns"
      : moduleId === "inventory"
        ? pageId === "stock-movements"
          ? "stock-movements"
          : pageId === "units-of-measure"
            ? "units-of-measure"
            : ["warehouses", "add-warehouse"].includes(pageId)
              ? "warehouses"
              : ["stock-transfers", "add-stock-transfer"].includes(pageId)
                ? "stock-transfers"
                : "products"
        : moduleId === "purchases"
          ? (purchaseSteps.find((step) => step.page === pageId || step.form === pageId)?.page ?? pageId)
          : moduleId === "finance" && legacyJournalPageIds.has(pageId)
            ? "journal-register"
            : pageId;
const moduleParties: Record<string, readonly string[]> = {
  sales: ["Atlas Retail Group", "Crescent Finance", "Northstar Foods", "BluePeak Logistics"],
  revenue: ["Crescent Finance", "Orbit Telecom", "Atlas Retail Group", "Northstar Foods"],
  customers: ["Atlas Retail Group", "Crescent Finance", "Northstar Foods", "BluePeak Logistics"],
  purchases: ["Prime Industrial Supplies", "Kinetic Components", "Vertex Packaging", "Harbor Logistics"],
  suppliers: ["Prime Industrial Supplies", "Kinetic Components", "Vertex Packaging", "Harbor Logistics"],
  inventory: ["Servo Drive SD-220", "Control Panel CP-48", "Sensor Kit SK-14", "Packaging Unit PU-8"],
  manufacturing: ["Atlas Line Upgrade", "Control Panel Assembly", "Sensor Kit Batch", "Drive Unit Rework"],
  projects: [
    "Crescent Finance Transformation",
    "Atlas Retail Rollout",
    "Northstar Data Platform",
    "BluePeak Optimisation",
  ],
  resources: ["Sana Iqbal", "Omar Farooq", "Nadia Javed", "Hamza Ali"],
  hr: ["Sana Iqbal", "Omar Farooq", "Nadia Javed", "Hamza Ali"],
  banking: ["Habib Metro — Operating", "Meezan — Payroll", "Standard Chartered — USD", "Petty Cash — Head Office"],
  finance: ["Trade Receivables", "Service Revenue", "Operating Bank", "Cost of Sales"],
  fleet: ["KHI-6296 - Toyota Hilux", "LHR-8421 - Isuzu NPR", "KHI-3802 - Hino 500"],
};

function readHashRoute(): RouteState {
  if (typeof window === "undefined") return initialRoute;
  const [moduleId, pageId, ...recordParts] = window.location.hash.replace(/^#\/?/, "").split("/");
  const resolved = findPrototypePage(moduleId || initialRoute.moduleId, pageId || initialRoute.pageId);
  const recordRef = recordParts.length ? decodeURIComponent(recordParts.join("/")) : resolved.redirectRecordRef;
  return { moduleId: resolved.module.id, pageId: resolved.page.id, recordRef };
}

function isIdentityWorkspaceHash(): boolean {
  if (typeof window === "undefined") return false;
  const route = window.location.hash.replace(/^#\/?/, "");
  return route === "identity/access" || route.startsWith("identity/access?");
}

function rowsFor(moduleId: string, moduleLabel: string, pageLabel: string): PrototypeRow[] {
  const parties = moduleParties[moduleId] ?? [
    "Nexora Services",
    "Corporate Operations",
    "Regional Office",
    "Shared Services",
  ];
  return makeGenericRows({ moduleId, moduleLabel: pageLabel, count: 8 }).map((row, index) => ({
    id: row.id,
    document: row.reference,
    date: row.date,
    party: parties[index % parties.length],
    reference: index % 2 === 0 ? row.name : `${moduleLabel} review ${String(index + 1).padStart(2, "0")}`,
    amount: row.displayAmount
      ? `${row.currency} ${row.displayAmount.toLocaleString("en-US", { minimumFractionDigits: 2 })}`
      : "—",
    currency: row.currency,
    status: row.status,
    owner: row.owner,
  }));
}

type GlobalSearchResult =
  | {
      kind: "page";
      key: string;
      moduleId: string;
      pageId: string;
      moduleCode: string;
      label: string;
      context: string;
      meta: string;
      searchable: string;
    }
  | {
      kind: "record";
      key: string;
      moduleId: string;
      pageId: string;
      recordRef: string;
      moduleCode: string;
      label: string;
      context: string;
      meta: string;
      searchable: string;
    };

const genericRecordSearchIndex: readonly GlobalSearchResult[] = prototypePageIndex
  .filter(
    (page) =>
      page.moduleId !== "purchases" &&
      page.moduleId !== "inventory" &&
      !page.hiddenFromNavigation &&
      !page.groupHiddenFromNavigation &&
      /list|register|queue|detail/i.test(page.archetype),
  )
  .flatMap((page) =>
    rowsFor(page.moduleId, page.moduleLabel, page.label)
      .slice(0, 4)
      .map((row) => ({
        kind: "record" as const,
        key: `record:${page.moduleId}:${page.id}:${row.document}`,
        moduleId: page.moduleId,
        pageId: page.id,
        recordRef: row.document,
        moduleCode: page.moduleCode,
        label: row.document,
        context: `${row.party} · ${row.reference}`,
        meta: `${page.moduleLabel} / ${page.label}`,
        searchable: [
          row.document,
          row.party,
          row.reference,
          row.amount,
          row.status,
          row.owner,
          page.label,
          page.moduleLabel,
        ]
          .join(" ")
          .toLowerCase(),
      })),
  );

const bankingRecordSearchIndex: readonly GlobalSearchResult[] = savedBankingTransactions.map((transaction) => ({
  kind: "record" as const,
  key: `record:banking:${transaction.reference}`,
  moduleId: "banking",
  pageId: "transaction-detail",
  recordRef: transaction.reference,
  moduleCode: "BNK",
  label: transaction.reference,
  context: `${transaction.party} · ${transaction.description}`,
  meta: `Banking · ${transaction.status} · ${transaction.currency} ${transaction.amount.toLocaleString("en-US")}`,
  searchable: [
    transaction.reference,
    transaction.party,
    transaction.description,
    transaction.notes,
    transaction.status,
    transaction.method,
    transaction.currency,
    transaction.amount,
  ]
    .join(" ")
    .toLowerCase(),
}));

/**
 * Reviewer preferences persist per browser so a long review session survives a
 * reload. Storage is read in an effect, never during render, so the
 * server-rendered markup stays deterministic. Every access is guarded: private
 * windows and blocked site data must not break the prototype.
 */
// Version the key whenever a review-wide navigation default changes. This
// prevents an older saved role/company scope from silently hiding modules for
// returning reviewers after the prototype has moved to an all-module review.
const PREF_KEY = "nexora-prototype-preferences-v2";

type Preferences = {
  density: "comfortable" | "compact";
  roleId: string;
  companyMode: CompanyMode;
  roleScoped: boolean;
  modeScoped: boolean;
  sidebarCollapsed: boolean;
};

function readPreferences(): Partial<Preferences> | null {
  try {
    const raw = window.localStorage.getItem(PREF_KEY);
    return raw ? (JSON.parse(raw) as Partial<Preferences>) : null;
  } catch {
    return null;
  }
}

function writePreferences(prefs: Preferences): void {
  try {
    window.localStorage.setItem(PREF_KEY, JSON.stringify(prefs));
  } catch {
    /* storage unavailable - preferences simply do not persist */
  }
}

export function PrototypeShell({
  headerControls,
  identityContent,
  permissions,
}: {
  headerControls?: ReactNode;
  identityContent?: ReactNode;
  /** Signed-in user's permission keys. Hides modules the user cannot use; omitted = no filtering. */
  permissions?: readonly string[];
}) {
  const [route, setRoute] = useState<RouteState>(initialRoute);
  // The sidebar starts fully collapsed after sign-in/reload; menus open only when the user expands them or navigates.
  const [expandedModule, setExpandedModule] = useState<string | null>(null);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => new Set());
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [roleId, setRoleId] = useState("chief-executive");
  const [companyMode, setCompanyMode] = useState<CompanyMode>("service");
  const [roleScoped, setRoleScoped] = useState(false);
  const [modeScoped, setModeScoped] = useState(false);
  const [density, setDensity] = useState<"comfortable" | "compact">("comfortable");
  const [preferencesRestored, setPreferencesRestored] = useState(false);
  const [viewState, setViewState] = useState<PrototypeViewState>("data");
  const [dialog, setDialog] = useState<DialogState>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [drawerModuleId, setDrawerModuleId] = useState<string | null>(null);
  const [intelligenceSurface, setIntelligenceSurface] = useState<IntelligenceSurface>(null);
  const [activeWorkspace, setActiveWorkspace] = useState<"prototype" | "identity">("prototype");
  const [paymentEntryDirty, setPaymentEntryDirty] = useState(false);
  const routeRef = useRef(route);
  const paymentEntryDirtyRef = useRef(paymentEntryDirty);
  const reportEntryDirty = useCallback((dirty: boolean) => {
    paymentEntryDirtyRef.current = dirty;
    setPaymentEntryDirty(dirty);
  }, []);

  const current = useMemo(() => findPrototypePage(route.moduleId, route.pageId), [route]);
  const permissionSet = useMemo(() => (permissions ? new Set(permissions) : undefined), [permissions]);
  const currentModuleAllowed = isModuleVisible(current.module.id, permissionSet);
  const isAiAssistantLanding =
    current.module.id === aiAssistantRoute.moduleId && current.page.id === aiAssistantRoute.pageId;
  const isChatWorkspace = activeWorkspace === "prototype" && isAiAssistantLanding && currentModuleAllowed;
  const isCompactHrWorkspace = current.module.id === "hr" && Object.hasOwn(compactHrWorkspaces, current.group.id);
  const currentNavigationPageId = navigationPageId(current.module.id, current.page.id);
  const {
    counts: salesNavigationCounts,
    notifications: salesNotifications,
    markRead: markSalesNotificationRead,
    error: salesActivityError,
    retry: retrySalesActivity,
  } = usePersistentSalesActivity();
  const unreadSalesNotifications = salesNotifications.filter((item) => !item.read).length;
  const isCentralChartPage =
    current.module.id === "finance" && ["central-chart-template", "section-management"].includes(current.page.id);
  const isReferenceMasterPage =
    current.module.id === "finance" && ["reporting-projects", "reporting-locations"].includes(current.page.id);
  const isLiveFinanceChartPage =
    isReferenceMasterPage ||
    isCentralChartPage ||
    (current.module.id === "finance" &&
      [
        "chart-of-accounts",
        "coa-categories",
        "coa-sections",
        "add-coa-category",
        "add-coa-section",
        "nominals",
        "nominal-detail",
        "add-nominal",
      ].includes(current.page.id));
  const isLiveBankMasterDataPage =
    current.module.id === "banking" &&
    ["bank-accounts", "add-bank-account", "bank-account-detail", "bank-account-approvals"].includes(current.page.id);
  const isLiveMasterDataPage =
    isLiveFinanceChartPage ||
    isLiveBankMasterDataPage ||
    ["purchases", "inventory", "budget"].includes(current.module.id);
  const currentRole = roleOptions.find((role) => role.id === roleId) ?? roleOptions[0];
  const currentCompany = companies.find((company) => company.mode === companyMode) ?? companies[0];
  const currentMode = companyModeOptions.find((mode) => mode.id === companyMode) ?? companyModeOptions[0];
  const rows = useMemo(() => rowsFor(current.module.id, current.module.label, current.page.label), [current]);

  const visibleModules = useMemo(() => {
    const allowedByRole = currentRole.visibleModuleIds;
    const modules = prototypeModules.filter((module) => {
      if (!isModuleInNavigation(module.id)) return false;
      const allowedModuleIds: readonly string[] = allowedByRole === "all" ? [] : allowedByRole;
      const supportedModes: readonly CompanyMode[] = module.modes;
      const roleMatch =
        !roleScoped ||
        allowedByRole === "all" ||
        allowedModuleIds.includes(module.id) ||
        (module.id === "purchases" && allowedModuleIds.includes("suppliers"));
      const modeMatch = !modeScoped || supportedModes.includes(companyMode);
      return roleMatch && modeMatch && isModuleVisible(module.id, permissionSet);
    });
    return modules.sort(
      (a, b) => Number(b.id === aiAssistantRoute.moduleId) - Number(a.id === aiAssistantRoute.moduleId),
    );
  }, [companyMode, currentRole.visibleModuleIds, modeScoped, permissionSet, roleScoped]);

  const searchResults = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    const pageResults: GlobalSearchResult[] = prototypePageIndex
      .filter(
        (page) =>
          !page.hiddenFromNavigation &&
          !page.groupHiddenFromNavigation &&
          isModuleInNavigation(page.moduleId) &&
          isModuleVisible(page.moduleId, permissionSet),
      )
      .map((page) => ({
        kind: "page",
        key: `page:${page.moduleId}:${page.id}`,
        moduleId: page.moduleId,
        pageId: page.id,
        moduleCode: page.moduleCode,
        label: page.label,
        context: `${page.moduleLabel} / ${page.groupLabel}`,
        meta:
          page.status === "in-progress"
            ? "API · in progress"
            : page.status === "live"
              ? "Live API"
              : page.status === "read-only"
                ? "API · read only"
                : page.status === "prototype"
                  ? page.archetype
                  : "Coming soon",
        searchable: [page.label, page.groupLabel, page.moduleLabel, page.moduleCode, page.archetype]
          .join(" ")
          .toLowerCase(),
      }));
    if (!query) return pageResults.slice(0, 12);
    const terms = query.split(/\s+/).filter(Boolean);
    const matches = (item: GlobalSearchResult) => terms.every((term) => item.searchable.includes(term));
    const exactRecords = [...bankingRecordSearchIndex, ...genericRecordSearchIndex].filter(
      (item) => isModuleInNavigation(item.moduleId) && isModuleVisible(item.moduleId, permissionSet) && matches(item),
    );
    const pages = pageResults.filter(matches);
    return [...exactRecords.slice(0, 12), ...pages.slice(0, Math.max(0, 18 - exactRecords.length))].slice(0, 18);
  }, [permissionSet, searchQuery]);

  const confirmPaymentEntryDiscard = useCallback((bypass = false) => {
    if (bypass || !paymentEntryDirtyRef.current || typeof window === "undefined") return true;
    if (!window.confirm("You have unsaved form changes. Leave this page and discard them?")) return false;
    paymentEntryDirtyRef.current = false;
    setPaymentEntryDirty(false);
    return true;
  }, []);

  const navigate = useCallback(
    (
      moduleId: string,
      pageId: string,
      recordRef?: string,
      options?: { replace?: boolean; bypassUnsavedGuard?: boolean },
    ) => {
      if (!confirmPaymentEntryDiscard(options?.bypassUnsavedGuard)) return;
      const resolved = findPrototypePage(moduleId, pageId);
      const next = {
        moduleId: resolved.module.id,
        pageId: resolved.page.id,
        recordRef: recordRef ?? resolved.redirectRecordRef,
      };
      routeRef.current = next;
      paymentEntryDirtyRef.current = false;
      setPaymentEntryDirty(false);
      setActiveWorkspace("prototype");
      setRoute(next);
      setExpandedModule(next.moduleId);
      setExpandedGroups((previous) => new Set(previous).add(`${next.moduleId}:${resolved.group.id}`));
      setMobileOpen(false);
      setDrawerModuleId(null);
      setSearchOpen(false);
      setIntelligenceSurface(null);
      if (typeof window !== "undefined") {
        const url = hashForRoute(next);
        if (options?.replace) window.history.replaceState(null, "", url);
        else window.history.pushState(null, "", url);
      }
    },
    [confirmPaymentEntryDiscard],
  );

  const pushToast = useCallback((tone: Toast["tone"], title: string, message: string) => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((previous) => [...previous.slice(-2), { id, tone, title, message }]);
    window.setTimeout(() => setToasts((previous) => previous.filter((toast) => toast.id !== id)), 4200);
  }, []);

  useEffect(() => {
    const syncRoute = () => {
      if (isIdentityWorkspaceHash()) {
        if (!confirmPaymentEntryDiscard()) {
          window.history.pushState(null, "", hashForRoute(routeRef.current));
          return;
        }
        paymentEntryDirtyRef.current = false;
        setPaymentEntryDirty(false);
        setActiveWorkspace("identity");
        return;
      }
      const next = readHashRoute();
      const currentRoute = routeRef.current;
      const routeUnchanged =
        next.moduleId === currentRoute.moduleId &&
        next.pageId === currentRoute.pageId &&
        next.recordRef === currentRoute.recordRef;
      if (routeUnchanged) {
        setActiveWorkspace("prototype");
        return;
      }
      if (!confirmPaymentEntryDiscard()) {
        window.history.pushState(null, "", hashForRoute(currentRoute));
        return;
      }
      routeRef.current = next;
      paymentEntryDirtyRef.current = false;
      setPaymentEntryDirty(false);
      setActiveWorkspace("prototype");
      setRoute(next);
      setExpandedModule(next.moduleId);
    };
    syncRoute();
    window.addEventListener("hashchange", syncRoute);
    window.addEventListener("popstate", syncRoute);
    return () => {
      window.removeEventListener("hashchange", syncRoute);
      window.removeEventListener("popstate", syncRoute);
    };
  }, [confirmPaymentEntryDiscard]);

  useEffect(() => {
    routeRef.current = route;
  }, [route]);

  useEffect(() => {
    paymentEntryDirtyRef.current = paymentEntryDirty;
  }, [paymentEntryDirty]);

  // Restore saved reviewer preferences once, on the client only.
  //
  // `set-state-in-effect` is disabled deliberately for this one effect. The
  // rule guards against cascading renders, but restoring persisted UI
  // preferences genuinely belongs here: reading localStorage during render
  // (or in a lazy useState initializer) would make the client's first render
  // disagree with the server-rendered markup and break hydration. This runs
  // once on mount, is not in any render path, and is the documented React
  // pattern for hydration-safe restoration of external preferences.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    const saved = readPreferences();
    setPreferencesRestored(true);
    if (!saved) {
      if (window.innerWidth >= 768 && window.innerWidth < 1200) setSidebarCollapsed(true);
      return;
    }
    if (saved.density === "comfortable" || saved.density === "compact") setDensity(saved.density);
    if (saved.roleId && roleOptions.some((role) => role.id === saved.roleId)) setRoleId(saved.roleId);
    if (saved.companyMode && companyModeOptions.some((mode) => mode.id === saved.companyMode))
      setCompanyMode(saved.companyMode);
    if (typeof saved.roleScoped === "boolean") setRoleScoped(saved.roleScoped);
    if (typeof saved.modeScoped === "boolean") setModeScoped(saved.modeScoped);
    if (typeof saved.sidebarCollapsed === "boolean") setSidebarCollapsed(saved.sidebarCollapsed);
  }, []);
  /* eslint-enable react-hooks/set-state-in-effect */

  useEffect(() => {
    if (!preferencesRestored) return;
    writePreferences({ density, roleId, companyMode, roleScoped, modeScoped, sidebarCollapsed });
  }, [preferencesRestored, density, roleId, companyMode, roleScoped, modeScoped, sidebarCollapsed]);

  // Portalled controls share the workspace's presentation density.
  useEffect(() => {
    document.documentElement.dataset.density = density;
    return () => {
      delete document.documentElement.dataset.density;
    };
  }, [density]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = Boolean(
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable),
      );
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSearchOpen(true);
        window.setTimeout(() => document.querySelector<HTMLInputElement>(".nx-command-search input")?.focus(), 0);
      }
      // Power-user keys, inert while a field has focus so typing is never stolen.
      if (!typing && !event.ctrlKey && !event.metaKey && !event.altKey) {
        if (event.key === "/") {
          event.preventDefault();
          setSearchOpen(true);
          window.setTimeout(() => document.querySelector<HTMLInputElement>(".nx-command-search input")?.focus(), 0);
        }
        if (event.key === "?") {
          event.preventDefault();
          setDialog({ type: "help" });
        }
      }
      if (event.key === "Escape") {
        setSearchOpen(false);
        setDialog(null);
        setDrawerModuleId(null);
        setMobileOpen(false);
        setIntelligenceSurface(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const handleAction = useCallback(
    (action: string, subject = current.page.label) => {
      const normalized = action.toLowerCase();
      const modulePages = current.module.groups.flatMap((group) => group.pages);
      if (normalized === "explain number") {
        setIntelligenceSurface({ kind: "explain", subject });
        return;
      }
      if (normalized === "print") {
        window.print();
        return;
      }
      if (normalized === "export") {
        if (
          current.module.id === "purchases" &&
          purchaseSteps.some((step) => step.page === current.page.id || step.form === current.page.id)
        ) {
          window.dispatchEvent(new Event(PURCHASE_EXPORT_EVENT));
          return;
        }
        const header = "Document,Date,Party,Reference,Amount,Status,Owner\n";
        const csv = rows
          .map((row) =>
            [row.document, row.date, row.party, row.reference, row.amount, row.status, row.owner]
              .map((value) => `"${String(value).replaceAll('"', '""')}"`)
              .join(","),
          )
          .join("\n");
        const url = URL.createObjectURL(new Blob([header + csv], { type: "text/csv;charset=utf-8" }));
        const link = document.createElement("a");
        link.href = url;
        link.download = `nexora-prototype-${current.module.id}-${current.page.id}.csv`;
        link.click();
        URL.revokeObjectURL(url);
        pushToast("success", "Mock export prepared", `${subject} was exported from local prototype data.`);
        return;
      }
      if (normalized === "refresh" || normalized === "refresh workflow") {
        setViewState("loading");
        window.setTimeout(() => {
          setViewState("data");
          pushToast("success", "Prototype refreshed", "Local mock records were re-rendered; no server was contacted.");
        }, 650);
        return;
      }
      const desiredArchetype =
        normalized.includes("add") || normalized.includes("create") || normalized === "edit"
          ? "form"
          : normalized.includes("view") || normalized.includes("drill")
            ? "detail"
            : normalized.includes("report")
              ? "report"
              : null;
      if (desiredArchetype) {
        const target = modulePages.find((page) => page.archetype === desiredArchetype);
        if (target && target.id !== current.page.id) {
          navigate(current.module.id, target.id);
          pushToast("info", `${action} opened`, `${target.label} is shown with safe mock data.`);
          return;
        }
      }
      if (confirmationActions.has(action)) {
        setDialog({ type: "confirm", action, subject });
        return;
      }
      pushToast(
        normalized.includes("error") ? "danger" : "info",
        `${action} — prototype`,
        `${subject}: visual interaction completed locally. No business transaction was created.`,
      );
    },
    [current, navigate, pushToast, rows],
  );

  const confirmAction = () => {
    if (!dialog || dialog.type !== "confirm") return;
    const tone: Toast["tone"] = dialog.action === "Reject" || dialog.action === "Delete" ? "warning" : "success";
    pushToast(tone, `${dialog.action} simulated`, `${dialog.subject} was updated only in the current mock interface.`);
    setDialog(null);
  };

  const toggleGroup = (moduleId: string, groupId: string) => {
    const key = `${moduleId}:${groupId}`;
    setExpandedGroups((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const changeCompanyMode = (nextMode: CompanyMode) => {
    setCompanyMode(nextMode);
    if (modeScoped && !current.module.modes.some((mode) => mode === nextMode)) {
      const target = prototypeModules.find((candidate) => candidate.modes.some((mode) => mode === nextMode));
      if (target) navigate(target.id, target.groups[0].pages[0].id);
    }
  };

  const changeRole = (nextRoleId: string) => {
    setRoleId(nextRoleId);
    const nextRole = roleOptions.find((role) => role.id === nextRoleId);
    if (nextRole) navigate("dashboard", nextRole.dashboardPageId);
  };

  const toggleModeScope = () => {
    const next = !modeScoped;
    setModeScoped(next);
    if (next && !current.module.modes.some((mode) => mode === companyMode)) {
      const target = prototypeModules.find((candidate) => candidate.modes.some((mode) => mode === companyMode));
      if (target) navigate(target.id, target.groups[0].pages[0].id);
    }
  };

  const toggleRoleScope = () => {
    const next = !roleScoped;
    setRoleScoped(next);
    if (next && currentRole.visibleModuleIds !== "all") {
      const visibleIds: readonly string[] = currentRole.visibleModuleIds;
      if (!visibleIds.includes(current.module.id)) {
        const target = prototypeModules.find((candidate) => visibleIds.includes(candidate.id));
        if (target) navigate(target.id, target.groups[0].pages[0].id);
      }
    }
  };

  const openModule = (module: PrototypeModule) => {
    if (module.id === aiAssistantRoute.moduleId) {
      navigate(aiAssistantRoute.moduleId, aiAssistantRoute.pageId);
      return;
    }
    if (module.id === "reports") {
      setExpandedModule(null);
      setDrawerModuleId(null);
      navigate("reports", "report-catalogue");
      return;
    }
    if (sidebarCollapsed && window.innerWidth >= 768) {
      setDrawerModuleId(module.id);
      setExpandedModule(module.id);
      return;
    }
    if (expandedModule === module.id) {
      setExpandedModule(null);
      return;
    }
    setExpandedModule(module.id);
    if (module.id !== route.moduleId) navigate(module.id, module.groups[0].pages[0].id);
  };

  const drawerModule = drawerModuleId ? prototypeModules.find((module) => module.id === drawerModuleId) : null;

  return (
    <ModuleDesignSurface moduleId={current.module.id} pageId={current.page.id}>
      <div className="nx-prototype" data-density={density} data-role-theme={roleId}>
        <div
          className={`nx-shell${isChatWorkspace ? " h-dvh min-h-0 grid-rows-[minmax(0,1fr)] overflow-clip" : ""}`}
          data-sidebar={sidebarCollapsed ? "collapsed" : "expanded"}
          data-mobile-nav={mobileOpen ? "open" : "closed"}
        >
          <button
            className="nx-mobile-overlay"
            data-open={mobileOpen ? "true" : "false"}
            aria-label="Close navigation"
            type="button"
            onClick={() => setMobileOpen(false)}
          />
          <aside
            className={`nx-sidebar bg-none!${isChatWorkspace ? " h-dvh" : ""}`}
            id="nexora-navigation"
            data-mobile-open={mobileOpen ? "true" : "false"}
            aria-label="Nexora navigation"
          >
            <div className="nx-sidebar__header">
              <button
                className="nx-sidebar__brand"
                type="button"
                onClick={() => navigate("dashboard", currentRole.dashboardPageId)}
                aria-label="Open dashboard"
              >
                <span className="nx-sidebar__logo bg-transparent! text-[var(--nx-sidebar-accent)]! shadow-none!">
                  <NexoraMark className="size-8" />
                </span>
                <span className="nx-sidebar__identity">
                  <strong>{application.name}</strong>
                </span>
              </button>
              <button
                className="nx-sidebar__close"
                type="button"
                aria-label="Close sidebar"
                onClick={() => setMobileOpen(false)}
              >
                <X className="h-[1em] w-[1em]" aria-hidden="true" />
              </button>
            </div>
            <div className="nx-sidebar__scroll pb-12">
              <nav className="nx-sidebar__nav" aria-label="All Nexora modules">
                {["Command centre", "Finance & trade", "Operations & people", "Platform & governance"].map(
                  (category) => {
                    const modules = visibleModules.filter((module) => module.category === category);
                    if (!modules.length) return null;
                    return (
                      <section className="nx-sidebar__section" key={category}>
                        <h2 className="nx-sidebar__section-label text-xs leading-tight font-semibold">{category}</h2>
                        <ul className="nx-module-list">
                          {modules.map((module) => {
                            const active = module.id === current.module.id;
                            const isAiAssistant = module.id === aiAssistantRoute.moduleId;
                            const hasInlineMenu = module.id !== "reports" && !isAiAssistant;
                            const expanded = hasInlineMenu && expandedModule === module.id && !sidebarCollapsed;
                            return (
                              <li className="nx-module-item" key={module.id}>
                                <button
                                  className={`nx-module-button${active ? " nx-module-button--active" : ""}`}
                                  aria-expanded={hasInlineMenu ? expanded : undefined}
                                  aria-current={active ? "page" : undefined}
                                  title={module.label}
                                  type="button"
                                  onClick={() => openModule(module)}
                                >
                                  <span className="nx-module-button__icon size-6! rounded-none! bg-transparent! text-[13px]! shadow-none!">
                                    <ModuleIcon moduleId={module.id} />
                                  </span>
                                  <span className="nx-module-button__label text-[13px]!">{module.shortLabel}</span>
                                  {!isAiAssistant ? (
                                    <span className="nx-module-button__meta">
                                      <i className="nx-module-button__chevron" />
                                    </span>
                                  ) : null}
                                </button>
                                {expanded ? (
                                  <ul className="nx-submenu">
                                    {module.groups
                                      .filter((group) => !group.hiddenFromNavigation)
                                      .map((group) => {
                                        if (
                                          ["purchases", "inventory"].includes(module.id) ||
                                          (module.id === "finance" && group.id === "taxes")
                                        )
                                          return group.pages
                                            .filter((page) => !page.hiddenFromNavigation)
                                            .map((page) => (
                                              <li key={page.id}>
                                                <button
                                                  type="button"
                                                  className={`nx-submenu-link${page.id === currentNavigationPageId ? " nx-submenu-link--active" : ""}`}
                                                  aria-current={
                                                    page.id === currentNavigationPageId ? "page" : undefined
                                                  }
                                                  onClick={() => navigate(module.id, page.id)}
                                                >
                                                  <span>{page.label}</span>
                                                </button>
                                              </li>
                                            ));
                                        if (module.id === "hr" && Object.hasOwn(compactHrWorkspaces, group.id)) {
                                          return (
                                            <li key={group.id}>
                                              <button
                                                className={`nx-submenu-button${current.module.id === "hr" && current.group.id === group.id ? " bg-[color-mix(in_srgb,var(--nx-sidebar-accent)_14%,var(--nx-sidebar-surface))]! font-semibold text-[var(--nx-sidebar-accent)]! shadow-[inset_2px_0_0_var(--nx-sidebar-accent)]" : ""}`}
                                                type="button"
                                                aria-current={
                                                  current.module.id === "hr" && current.group.id === group.id
                                                    ? "page"
                                                    : undefined
                                                }
                                                onClick={() => navigate("hr", compactHrWorkspaces[group.id])}
                                              >
                                                <span>{group.label}</span>
                                              </button>
                                            </li>
                                          );
                                        }
                                        const visiblePages = group.pages.filter((page) => !page.hiddenFromNavigation);
                                        const pageLinks = visiblePages.map((page) => {
                                          const isCurrent =
                                            module.id === current.module.id && page.id === currentNavigationPageId;
                                          const count =
                                            module.id === "sales" ? (salesNavigationCounts[page.id] ?? 0) : 0;
                                          return (
                                            <li key={page.id}>
                                              <button
                                                className={`nx-submenu-link${isCurrent ? " nx-submenu-link--active" : ""}`}
                                                aria-current={isCurrent ? "page" : undefined}
                                                type="button"
                                                onClick={() => navigate(module.id, page.id)}
                                              >
                                                <span>{page.label}</span>
                                                {count ? (
                                                  <small
                                                    className="ml-auto min-w-5 rounded-full bg-[var(--nx-sidebar-accent)] px-1.5 text-center font-bold text-[var(--nx-action-text)]"
                                                    aria-label={`${count} waiting`}
                                                  >
                                                    {count}
                                                  </small>
                                                ) : page.status === "in-progress" ? (
                                                  <small>In progress</small>
                                                ) : page.status === "live" ? (
                                                  <small>Live</small>
                                                ) : page.status === "read-only" ? (
                                                  <small>Read only</small>
                                                ) : page.status !== "prototype" ? (
                                                  <small>Soon</small>
                                                ) : null}
                                              </button>
                                            </li>
                                          );
                                        });
                                        // Inline groups list their pages directly under the module, with no group header.
                                        if (group.inline) {
                                          return (
                                            <li key={group.id}>
                                              <ul className="nx-submenu__list">{pageLinks}</ul>
                                            </li>
                                          );
                                        }
                                        const groupKey = `${module.id}:${group.id}`;
                                        // Navigating into a group adds it to expandedGroups, so its chevron can still close it.
                                        const groupOpen = expandedGroups.has(groupKey);
                                        return (
                                          <li key={group.id}>
                                            <button
                                              className="nx-submenu-button"
                                              type="button"
                                              aria-expanded={groupOpen}
                                              onClick={() => toggleGroup(module.id, group.id)}
                                            >
                                              <span>{group.label}</span>
                                              <i className="nx-submenu-button__chevron" />
                                            </button>
                                            {groupOpen ? <ul className="nx-submenu__list">{pageLinks}</ul> : null}
                                          </li>
                                        );
                                      })}
                                  </ul>
                                ) : null}
                              </li>
                            );
                          })}
                        </ul>
                      </section>
                    );
                  },
                )}
              </nav>
            </div>
          </aside>
          <button
            className="fixed bottom-4 z-[85] hidden size-8 items-center justify-center rounded-full border border-[var(--nx-sidebar-line)] bg-[var(--nx-sidebar-surface)] text-sm text-[var(--nx-sidebar-text)] shadow-sm transition-[left] duration-200 focus-visible:ring-2 focus-visible:ring-[var(--nx-sidebar-accent)] md:flex print:hidden!"
            style={{
              left: sidebarCollapsed
                ? "calc(var(--nx-sidebar-rail-width) - 16px)"
                : "calc(var(--nx-sidebar-width) - 16px)",
            }}
            type="button"
            aria-label={sidebarCollapsed ? "Expand sidebar menu" : "Collapse sidebar"}
            aria-expanded={!sidebarCollapsed}
            aria-controls="nexora-navigation"
            onClick={() => setSidebarCollapsed((value) => !value)}
          >
            {sidebarCollapsed ? (
              <ChevronsRight className="h-[1em] w-[1em] text-[var(--nx-sidebar-text)]!" aria-hidden="true" />
            ) : (
              <ChevronsLeft className="h-[1em] w-[1em] text-[var(--nx-sidebar-text)]!" aria-hidden="true" />
            )}
          </button>
          <main className={`nx-main bg-[var(--nx-sidebar)]!${isChatWorkspace ? " h-full min-h-0" : ""}`}>
            <header className={`nx-topbar${isChatWorkspace ? " shrink-0" : ""}`}>
              <button
                className="nx-mobile-menu-button"
                type="button"
                aria-label="Open navigation"
                onClick={() => setMobileOpen(true)}
              >
                <Menu className="h-[1em] w-[1em]" aria-hidden="true" />
              </button>
              <span className="nx-topbar__brand max-sm:hidden!">{application.name}</span>
              <button
                className="nx-global-search w-auto! min-w-0! flex-1! max-xl:w-10! max-xl:min-w-10! max-xl:flex-none!"
                type="button"
                onClick={() => setSearchOpen(true)}
                aria-label="Search transactions and pages"
              >
                <Search className="h-[1em] w-[1em] shrink-0" aria-hidden="true" />
                <span className="nx-shell-search-copy max-xl:hidden!">Search transactions and pages</span>
                <kbd className="max-xl:hidden!">Ctrl K</kbd>
              </button>
              <WorkspaceCompanySelect
                beforeSwitch={() =>
                  !paymentEntryDirtyRef.current ||
                  window.confirm("You have unsaved form changes. Switch company and discard them?")
                }
                onSwitched={() => {
                  reportEntryDirty(false);
                  window.location.hash = hashForRoute(initialRoute);
                }}
              />
              <div className="nx-topbar__actions">
                <button
                  className="nx-intelligence-trigger max-lg:hidden!"
                  type="button"
                  onClick={() => setIntelligenceSurface({ kind: "work" })}
                >
                  <ListChecks className="h-[1em] w-[1em] shrink-0" aria-hidden="true" />
                  <span className="max-lg:hidden!">My Work</span>
                  <b>4</b>
                </button>
                <button
                  className="nx-intelligence-trigger nx-intelligence-trigger--ai max-lg:hidden!"
                  type="button"
                  aria-label="Nexora AI"
                  onClick={() => navigate(aiAssistantRoute.moduleId, aiAssistantRoute.pageId)}
                >
                  <Sparkles className="h-[1em] w-[1em] shrink-0 text-[var(--nx-sidebar-text)]!" aria-hidden="true" />
                  <span className="max-lg:hidden!">Nexora AI</span>
                </button>
                <button
                  className="nx-icon-button max-sm:hidden!"
                  type="button"
                  aria-label="Prototype help"
                  onClick={() => setDialog({ type: "help" })}
                >
                  <CircleHelp className="h-[1em] w-[1em]" aria-hidden="true" />
                </button>
                <button
                  className="nx-icon-button"
                  type="button"
                  aria-label="Open notifications"
                  onClick={() => setDialog({ type: "notifications" })}
                >
                  <Bell className="h-[1em] w-[1em]" aria-hidden="true" />
                  <span className="nx-icon-button__badge">{3 + unreadSalesNotifications}</span>
                </button>
                {headerControls}
              </div>
            </header>
            {activeWorkspace === "prototype" && isLiveMasterDataPage ? (
              <section
                className="nx-prototype-toolbar"
                aria-label={
                  current.module.id === "inventory"
                    ? "Inventory display controls"
                    : current.module.id === "purchases"
                      ? "Purchase display controls"
                      : isLiveMasterDataPage
                        ? "Account master data controls"
                        : "Prototype controls"
                }
              >
                <div className="nx-prototype-toolbar__controls">
                  {!isLiveMasterDataPage && (
                    <>
                      <NativeSelect
                        className="nx-context-control"
                        value={companyMode}
                        onChange={(event) => changeCompanyMode(event.target.value as CompanyMode)}
                        aria-label="Company navigation variant"
                      >
                        {companyModeOptions.map((mode) => (
                          <option key={mode.id} value={mode.id}>
                            Company: {mode.shortLabel}
                          </option>
                        ))}
                      </NativeSelect>
                      <NativeSelect
                        className="nx-context-control"
                        value={roleId}
                        onChange={(event) => changeRole(event.target.value)}
                        aria-label="Role visibility prototype"
                      >
                        {roleOptions.map((role) => (
                          <option key={role.id} value={role.id}>
                            Role: {role.shortLabel}
                          </option>
                        ))}
                      </NativeSelect>
                      <button
                        className="nx-context-control"
                        type="button"
                        aria-pressed={modeScoped}
                        onClick={toggleModeScope}
                      >
                        Company menus: {modeScoped ? "Scoped" : "All"}
                      </button>
                      <button
                        className="nx-context-control"
                        type="button"
                        aria-pressed={roleScoped}
                        onClick={toggleRoleScope}
                      >
                        Role menus: {roleScoped ? "Scoped" : "All"}
                      </button>
                    </>
                  )}
                  <button
                    className="nx-context-control"
                    type="button"
                    aria-pressed={density === "compact"}
                    onClick={() => setDensity((value) => (value === "comfortable" ? "compact" : "comfortable"))}
                  >
                    Density: {density === "comfortable" ? "Comfortable" : "Compact"}
                  </button>
                  {!isLiveMasterDataPage && (
                    <NativeSelect
                      className="nx-context-control"
                      value={viewState}
                      onChange={(event) => setViewState(event.target.value as PrototypeViewState)}
                      aria-label="Preview page state"
                    >
                      <option value="data">State: Data</option>
                      <option value="loading">State: Loading</option>
                      <option value="empty">State: Empty</option>
                      <option value="error">State: Error</option>
                    </NativeSelect>
                  )}
                </div>
              </section>
            ) : null}

            <div
              data-bank-workspace={current.module.id === "banking" ? "" : undefined}
              className={`nx-content flex-1 rounded-tl-3xl bg-background${isChatWorkspace ? " mt-2 flex min-h-0 flex-col px-3 py-2 sm:px-4 lg:px-5 2xl:px-6" : " mt-3"}${isCompactHrWorkspace ? " pt-3! sm:pt-4!" : ""}${current.module.id === "banking" ? ` ${bankWorkspaceLayout}` : ""}`}
            >
              {activeWorkspace === "identity" && identityContent ? (
                identityContent
              ) : (
                <>
                  {!isCompactHrWorkspace ? (
                    <>
                      <ol
                        className={`nx-breadcrumbs${isChatWorkspace ? " mb-2 shrink-0" : ""}`}
                        aria-label="Breadcrumb"
                      >
                        <li>
                          <button type="button" onClick={() => navigate("dashboard", currentRole.dashboardPageId)}>
                            Workspace
                          </button>
                        </li>
                        {!isAiAssistantLanding ? (
                          <li>
                            <button
                              type="button"
                              onClick={() => navigate(current.module.id, current.module.groups[0].pages[0].id)}
                            >
                              {current.module.shortLabel}
                            </button>
                          </li>
                        ) : null}
                        {current.module.id === "hr" &&
                        current.group.id === "organisation" &&
                        current.page.id !== "organisation-masters" ? (
                          <li>
                            <button type="button" onClick={() => navigate("hr", "organisation-masters")}>
                              {current.group.label}
                            </button>
                          </li>
                        ) : !isAiAssistantLanding &&
                          !current.group.inline &&
                          !["purchases", "inventory"].includes(current.module.id) &&
                          current.group.label !== current.page.label &&
                          current.group.label !== current.module.shortLabel &&
                          current.group.label !== current.module.label ? (
                          <li>{current.group.label}</li>
                        ) : null}
                        <li aria-current="page">{current.page.label}</li>
                      </ol>
                    </>
                  ) : null}
                  <ActionFeedbackProvider
                    onSuccess={(message) =>
                      pushToast(
                        "success",
                        current.module.id === "inventory"
                          ? "Inventory updated successfully"
                          : current.module.id === "purchases"
                            ? "Purchases updated successfully"
                            : isLiveFinanceChartPage
                              ? "Finance updated successfully"
                              : ["sales", "revenue", "customers", "administration", "manufacturing", "fleet"].includes(
                                    current.module.id,
                                  )
                                ? `${current.module.shortLabel} updated successfully`
                                : "Bank updated successfully",
                        message,
                      )
                    }
                  >
                    {!currentModuleAllowed ? (
                      <NoModuleAccess
                        moduleLabel={current.module.label}
                        onHome={() => navigate("dashboard", currentRole.dashboardPageId)}
                      />
                    ) : (
                      <PrototypeContent
                        context={{
                          moduleId: current.module.id,
                          moduleLabel: current.module.label,
                          moduleCode: current.module.code,
                          moduleDescription: current.module.description,
                          pageLabel: current.page.label,
                          pageId: current.page.id,
                          archetype: current.page.archetype,
                          status: current.page.status,
                          mode: currentMode.label,
                          role: currentRole.label,
                          roleId: currentRole.id,
                          companyMode,
                          recordRef: route.recordRef,
                        }}
                        rows={rows}
                        viewState={viewState}
                        onAction={handleAction}
                        onOpenPage={(pageId) => navigate(current.module.id, pageId)}
                        onNavigate={(moduleId, pageId, recordRef, options) =>
                          navigate(moduleId, pageId, recordRef, options)
                        }
                        onPaymentEntryDirtyChange={reportEntryDirty}
                        onReceiptEntryDirtyChange={setPaymentEntryDirty}
                      />
                    )}
                  </ActionFeedbackProvider>
                </>
              )}
            </div>
          </main>
        </div>

        {drawerModule ? (
          <aside
            className={`nx-submenu-drawer rounded-2xl! ${drawerModule.id === "hr" ? "md:w-60!" : ""} [--nx-surface:var(--nx-sidebar-surface)] [--nx-surface-raised:var(--nx-sidebar)] [--nx-text:var(--nx-sidebar-text)] [--nx-text-strong:var(--nx-sidebar-text)] [--nx-text-muted:var(--nx-sidebar-muted)] [--nx-text-subtle:var(--nx-sidebar-muted)] [--nx-border:var(--nx-sidebar-line)] [--nx-brand-soft:var(--nx-sidebar-hover)] [--nx-brand-strong:var(--nx-sidebar-accent)]`}
            aria-label={`${drawerModule.label} pages`}
          >
            <div className="nx-submenu-drawer__header">
              <div>
                <h2 className="text-section leading-tight font-semibold">{drawerModule.label}</h2>
                <p>Browse module pages</p>
              </div>
              <button
                className="nx-icon-button"
                type="button"
                aria-label="Close module pages"
                onClick={() => setDrawerModuleId(null)}
              >
                ×
              </button>
            </div>
            <div className="nx-submenu-drawer__body">
              {drawerModule.groups
                .filter((group) => !group.hiddenFromNavigation)
                .map((group) =>
                  drawerModule.id === "hr" && Object.hasOwn(compactHrWorkspaces, group.id) ? (
                    <section className="nx-submenu-drawer__group" key={group.id}>
                      <button
                        className="nx-submenu-drawer__link w-full rounded-lg! border-0! bg-transparent! text-left hover:bg-[var(--nx-sidebar-hover)]! aria-[current=page]:bg-[var(--nx-sidebar-hover)]!"
                        type="button"
                        onClick={() => navigate("hr", compactHrWorkspaces[group.id])}
                        aria-current={current.module.id === "hr" && current.group.id === group.id ? "page" : undefined}
                      >
                        <span>{group.label}</span>
                      </button>
                    </section>
                  ) : (
                    <section className="nx-submenu-drawer__group" key={group.id}>
                      {!group.inline && !["purchases", "inventory"].includes(drawerModule.id) ? (
                        <h3 className="nx-submenu-drawer__group-title">{group.label}</h3>
                      ) : null}
                      {group.pages
                        .filter((page) => !page.hiddenFromNavigation)
                        .map((page) => (
                          <button
                            className="nx-submenu-drawer__link w-full rounded-lg! border-0! bg-transparent! text-left hover:bg-[var(--nx-sidebar-hover)]! aria-[current=page]:bg-[var(--nx-sidebar-hover)]!"
                            aria-current={page.id === currentNavigationPageId ? "page" : undefined}
                            type="button"
                            key={page.id}
                            onClick={() => navigate(drawerModule.id, page.id)}
                          >
                            <span>{page.label}</span>
                            {!["purchases", "inventory"].includes(drawerModule.id) ? (
                              <small>{page.archetype}</small>
                            ) : null}
                          </button>
                        ))}
                    </section>
                  ),
                )}
            </div>
          </aside>
        ) : null}

        <NexoraIntelligenceLayer
          surface={intelligenceSurface}
          roleId={currentRole.id}
          roleLabel={currentRole.label}
          companyName={currentCompany.name}
          onClose={() => setIntelligenceSurface(null)}
          onNavigate={navigate}
          onAction={handleAction}
        />

        {searchOpen ? (
          <Dialog open={searchOpen} onOpenChange={setSearchOpen}>
            <DialogContent
              className="nx-modal nx-modal--wide z-[161]! w-[calc(100%-2rem)]! max-w-3xl! max-h-[calc(100dvh-2rem)]! gap-0! p-0!"
              overlayClassName="z-[160]"
              showCloseButton={false}
              initialFocus={() => document.getElementById("erp-command-search")}
              aria-label="Global prototype search"
            >
              <div className="nx-modal__header">
                <div>
                  <DialogTitle>Search pages and transactions</DialogTitle>
                  <DialogDescription>Type any reference, party, amount, status, page or module</DialogDescription>
                </div>
                <button
                  className="nx-icon-button"
                  type="button"
                  aria-label="Close search"
                  onClick={() => setSearchOpen(false)}
                >
                  ×
                </button>
              </div>
              <div className="nx-modal__body">
                <label className="nx-command-search" htmlFor="erp-command-search">
                  <span>⌕</span>
                  <Input
                    id="erp-command-search"
                    className="h-auto! min-w-0 rounded-none! border-0! bg-transparent! p-0! shadow-none! focus-visible:ring-0! focus-visible:outline-none!"
                    autoComplete="off"
                    spellCheck={false}
                    aria-label="Search pages and transactions"
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                    placeholder="Try ‘PAY-2026-0418’, ‘Atlas’, ‘approved’, ‘invoice’ or ‘nominals’"
                  />
                </label>
                <div className="nx-command-results">
                  {searchResults.map((result) => (
                    <button
                      type="button"
                      key={result.key}
                      onClick={() =>
                        navigate(
                          result.moduleId,
                          result.pageId,
                          result.kind === "record" ? result.recordRef : undefined,
                        )
                      }
                    >
                      <b>{result.kind === "record" ? "TX" : result.moduleCode}</b>
                      <span>
                        <strong>{result.label}</strong>
                        <small>
                          {result.context}
                          <br />
                          {result.meta}
                        </small>
                      </span>
                      <em>{result.kind === "record" ? "Transaction" : "Page"}</em>
                    </button>
                  ))}
                </div>
                {searchQuery.trim() && searchResults.length === 0 ? (
                  <div className="nx-command-empty">
                    <strong>No matching page or transaction</strong>
                    <span>Try a shorter reference, party name, status or module name.</span>
                  </div>
                ) : null}
              </div>
              <div className="nx-modal__footer">
                <span className="nx-modal-note">
                  Ctrl/Cmd + K to open · type any word · select a result to drill down
                </span>
                <Button variant="outline" type="button" onClick={() => setSearchOpen(false)}>
                  Close
                </Button>
              </div>
            </DialogContent>
          </Dialog>
        ) : null}

        {dialog?.type === "confirm" ? (
          <div className="nx-modal-layer">
            <section
              className="nx-modal nx-modal--confirm"
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="confirm-title"
            >
              <div className="nx-modal__body nx-confirmation">
                <span className="nx-confirmation__symbol">{dialog.action.slice(0, 2).toUpperCase()}</span>
                <h2 className="text-section leading-tight font-semibold" id="confirm-title">
                  Simulate “{dialog.action}”?
                </h2>
                <p>
                  This changes only the temporary visual state for {dialog.subject}. It will not call an API, post
                  accounting, or modify Demo data.
                </p>
              </div>
              <div className="nx-modal__footer">
                <Button variant="outline" type="button" onClick={() => setDialog(null)}>
                  Cancel
                </Button>
                <Button
                  variant={dialog.action === "Reject" || dialog.action === "Delete" ? "destructive" : "default"}
                  type="button"
                  onClick={confirmAction}
                >
                  Confirm mock action
                </Button>
              </div>
            </section>
          </div>
        ) : null}

        {dialog?.type === "notifications" ? (
          <div
            className="nx-modal-layer"
            role="presentation"
            onMouseDown={(event) => {
              if (event.currentTarget === event.target) setDialog(null);
            }}
          >
            <section className="nx-modal" role="dialog" aria-modal="true" aria-label="Prototype notifications">
              <div className="nx-modal__header">
                <div>
                  <h2 className="text-section leading-tight font-semibold">Notification centre</h2>
                  <p>Realistic local reminders and exceptions</p>
                </div>
                <button
                  className="nx-icon-button"
                  type="button"
                  aria-label="Close notifications"
                  onClick={() => setDialog(null)}
                >
                  ×
                </button>
              </div>
              <div className="nx-modal__body">
                <div className="nx-notification-list">
                  {salesActivityError ? (
                    <p role="alert" className="p-3 text-sm text-destructive">
                      {salesActivityError}
                      <Button type="button" variant="link" onClick={retrySalesActivity}>
                        Retry Sales activity
                      </Button>
                    </p>
                  ) : null}
                  {salesNotifications.map((notification) => (
                    <button
                      type="button"
                      key={notification.id}
                      onClick={() => {
                        setDialog(null);
                        markSalesNotificationRead(notification.id);
                        navigate("sales", notification.page, notification.recordId);
                      }}
                    >
                      <i className={`nx-notification-dot nx-notification-dot--${notification.tone}`} />
                      <span>
                        <strong>{notification.title}</strong>
                        <small>{notification.message}</small>
                        <em>
                          For {notification.to} · {notification.at} · {notification.read ? "Read" : "New"}
                        </em>
                      </span>
                    </button>
                  ))}
                  {notifications.map((notification) => (
                    <button
                      type="button"
                      key={notification.id}
                      onClick={() => {
                        setDialog(null);
                        pushToast("info", notification.title, notification.message);
                      }}
                    >
                      <i className={`nx-notification-dot nx-notification-dot--${notification.tone}`} />
                      <span>
                        <strong>{notification.title}</strong>
                        <small>{notification.message}</small>
                        <em>
                          {notification.type} · {notification.read ? "Read" : "New"}
                        </em>
                      </span>
                    </button>
                  ))}
                </div>
              </div>
              <div className="nx-modal__footer">
                <Button
                  variant="outline"
                  type="button"
                  onClick={() => {
                    setDialog(null);
                    navigate("notifications", "notification-centre");
                  }}
                >
                  Open notification centre
                </Button>
              </div>
            </section>
          </div>
        ) : null}

        {dialog?.type === "help" ? (
          <div
            className="nx-modal-layer"
            role="presentation"
            onMouseDown={(event) => {
              if (event.currentTarget === event.target) setDialog(null);
            }}
          >
            <section className="nx-modal" role="dialog" aria-modal="true" aria-label="Prototype guide">
              <div className="nx-modal__header">
                <div>
                  <h2 className="text-section leading-tight font-semibold">How to review this prototype</h2>
                  <p>A safe visual product tour — not an ERP transaction system</p>
                </div>
                <button
                  className="nx-icon-button"
                  type="button"
                  aria-label="Close help"
                  onClick={() => setDialog(null)}
                >
                  ×
                </button>
              </div>
              <div className="nx-modal__body">
                <ol className="nx-help-list">
                  <li>
                    <b>1</b>
                    <span>
                      <strong>Explore every module</strong>
                      <small>Open sidebar groups and pages, or use Ctrl/Cmd + K.</small>
                    </span>
                  </li>
                  <li>
                    <b>2</b>
                    <span>
                      <strong>Compare navigation variants</strong>
                      <small>Choose a company and role, then turn scoped menus on or off.</small>
                    </span>
                  </li>
                  <li>
                    <b>3</b>
                    <span>
                      <strong>Review interaction states</strong>
                      <small>
                        Try forms, lists, approvals, exports, confirmation dialogs, loading, empty and error states.
                      </small>
                    </span>
                  </li>
                  <li>
                    <b>4</b>
                    <span>
                      <strong>Treat all data as invented</strong>
                      <small>No screen is connected to production, the Demo Account, APIs or databases.</small>
                    </span>
                  </li>
                </ol>
                <div className="nx-help-keys">
                  <span className="nx-help-keys__label">Keyboard</span>
                  <dl>
                    <div>
                      <dt>
                        <kbd>Ctrl</kbd>
                        <kbd>K</kbd>
                      </dt>
                      <dd>Open global search</dd>
                    </div>
                    <div>
                      <dt>
                        <kbd>/</kbd>
                      </dt>
                      <dd>Jump to search</dd>
                    </div>
                    <div>
                      <dt>
                        <kbd>?</kbd>
                      </dt>
                      <dd>Open this guide</dd>
                    </div>
                    <div>
                      <dt>
                        <kbd>Esc</kbd>
                      </dt>
                      <dd>Close search, dialog or drawer</dd>
                    </div>
                  </dl>
                </div>
              </div>
              <div className="nx-modal__footer">
                <Button type="button" onClick={() => setDialog(null)}>
                  Start reviewing
                </Button>
              </div>
            </section>
          </div>
        ) : null}

        <div className="nx-toast-stack" role="region" aria-label="Action notifications" aria-live="polite">
          {toasts.map((toast) => (
            <div className={`nx-toast nx-toast--${toast.tone}`} key={toast.id}>
              <span className="nx-toast__symbol">
                {toast.tone === "success" ? "OK" : toast.tone === "warning" ? "!" : "i"}
              </span>
              <span>
                <strong>{toast.title}</strong>
                <p>{toast.message}</p>
              </span>
              <button
                className="nx-toast__close"
                type="button"
                aria-label="Dismiss message"
                onClick={() => setToasts((previous) => previous.filter((item) => item.id !== toast.id))}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      </div>
    </ModuleDesignSurface>
  );
}

/** Shown when a direct link opens a module the signed-in user was not given. */
function NoModuleAccess({ moduleLabel, onHome }: { moduleLabel: string; onHome: () => void }) {
  return (
    <section
      role="alert"
      className="mx-auto my-10 grid max-w-lg gap-3 rounded-[var(--nx-radius-lg)] border border-border bg-card p-6 text-center"
    >
      <h1 className="m-0 text-foreground text-page leading-tight font-semibold">You don&rsquo;t have access</h1>
      <p className="m-0 text-sm text-muted-foreground">
        {moduleLabel} has not been assigned to your account. Ask a Super Admin if you need it.
      </p>
      <div>
        <Button type="button" onClick={onHome}>
          Go to dashboard
        </Button>
      </div>
    </section>
  );
}
