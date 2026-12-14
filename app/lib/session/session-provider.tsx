"use client";

import { Fragment, createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type {
  AuthenticationCompletionResponse,
  CancelTenantSelectionRequest,
  ChangeInitialPasswordRequest,
  PasswordLoginRequest,
  PasswordLoginResponse,
  SelectTenantRequest,
  SessionCompany,
  SessionCompanyDirectory,
  SessionResponse,
} from "@nexora/contracts";

import { NexoraApiClient } from "../api/generated";
import { BrowserSessionClient } from "../auth/session-client";
import { apiBaseUrl } from "../../shared/config/runtime";
import { Button } from "../../components/ui/button";
import { setActiveCompanyId } from "./active-company";

interface SessionContextValue {
  api: NexoraApiClient;
  session: SessionResponse | null;
  loading: boolean;
  login(payload: PasswordLoginRequest): Promise<PasswordLoginResponse>;
  selectTenant(payload: SelectTenantRequest): Promise<AuthenticationCompletionResponse>;
  cancelTenantSelection(payload: CancelTenantSelectionRequest): Promise<void>;
  changeInitialPassword(payload: ChangeInitialPasswordRequest): Promise<SessionResponse>;
  /** The company chosen after sign-in; every screen works in it. Null until chosen. */
  activeCompany: SessionCompany | null;
  /** Companies the signed-in user can choose. */
  listCompanies(): Promise<SessionCompanyDirectory>;
  /** Enters a company for this session. */
  selectCompany(companyId: string): Promise<SessionResponse>;
  /** Leaves the company but stays signed in, so another company can be chosen. */
  leaveCompany(): Promise<void>;
  logout(): Promise<void>;
  endImpersonation(): Promise<void>;
  refresh(): Promise<void>;
  csrfToken(): string;
}

const SessionContext = createContext<SessionContextValue | null>(null);

const activityRetryDelayMs = 15_000;
const activityCheckMaximumMs = 5 * 60_000;

function nextSessionActivityCheck(idleExpiresAt: string) {
  const now = Date.now();
  const halfRemainingIdleWindow = (Date.parse(idleExpiresAt) - now) / 2;
  return now + Math.min(activityCheckMaximumMs, Math.max(activityRetryDelayMs, halfRemainingIdleWindow));
}

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<SessionResponse | null>(null);
  const api = useMemo(() => new NexoraApiClient(apiBaseUrl(), 20_000, () => setSession(null)), []);
  const client = useMemo(() => new BrowserSessionClient(api), [api]);
  const [loading, setLoading] = useState(true);
  const activeCompany = session?.active_company ?? null;
  const idleExpiresAt = session?.idle_expires_at;
  // Feature API clients read this to keep their company lists to the chosen company.
  setActiveCompanyId(activeCompany?.id ?? null);

  const refresh = useCallback(async () => {
    try {
      setSession(await client.restore());
    } catch {
      setSession(null);
    } finally {
      setLoading(false);
    }
  }, [client]);

  useEffect(() => {
    let active = true;
    client
      .restore()
      .then((restored) => {
        if (active) setSession(restored);
      })
      .catch(() => {
        if (active) setSession(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [client]);

  useEffect(() => {
    if (!idleExpiresAt) return;
    const listeners = new AbortController();
    let nextCheckAt = nextSessionActivityCheck(idleExpiresAt);
    let checking = false;

    async function checkActivity(event: Event) {
      if (!event.isTrusted || document.visibilityState !== "visible" || checking || Date.now() < nextCheckAt) return;
      checking = true;
      try {
        // Use the existing cookie to extend server-side idle time without replacing the current workspace state.
        const current = await api.getSession();
        nextCheckAt = nextSessionActivityCheck(current.idle_expires_at);
      } catch {
        // The client's 401 handler ends expired sessions. Wait for another interaction to retry other failures.
        nextCheckAt = Date.now() + activityRetryDelayMs;
      } finally {
        checking = false;
      }
    }

    // Renew only in response to browser interaction so an idle tab can still expire.
    for (const event of ["pointerdown", "keydown", "input", "wheel"]) {
      window.addEventListener(event, checkActivity, { capture: true, passive: true, signal: listeners.signal });
    }
    return () => listeners.abort();
  }, [api, idleExpiresAt]);

  const value = useMemo<SessionContextValue>(
    () => ({
      api,
      session,
      loading,
      async login(payload) {
        const result = await client.loginWithPassword(payload);
        if (result.status === "authenticated") setSession(result);
        else setSession(null);
        return result;
      },
      async selectTenant(payload) {
        const result = await client.selectTenant(payload);
        if (result.status === "authenticated") setSession(result);
        else setSession(null);
        return result;
      },
      async cancelTenantSelection(payload) {
        await client.cancelTenantSelection(payload);
      },
      async changeInitialPassword(payload) {
        const result = await client.changeInitialPassword(payload);
        setSession(result);
        return result;
      },
      activeCompany,
      listCompanies: () => client.listCompanies(),
      async selectCompany(companyId) {
        const result = await client.selectCompany(companyId);
        setActiveCompanyId(result.active_company?.id ?? null);
        setSession(result);
        return result;
      },
      async leaveCompany() {
        const result = await client.leaveCompany();
        setActiveCompanyId(null);
        setSession(result);
      },
      async logout() {
        try {
          await client.logout();
        } finally {
          setSession(null);
        }
      },
      async endImpersonation() {
        if (!session?.impersonation) return;
        try {
          await api.actOnSecurityImpersonation(
            {
              action: "end",
              request_id: session.impersonation.request_id,
              expected_version: session.impersonation.expected_version,
              reason: "Ended by the real actor",
            },
            client.csrfTokenForRequest(),
            `web-impersonation-end-${crypto.randomUUID()}`,
          );
        } finally {
          await refresh();
        }
      },
      refresh,
      csrfToken: () => client.csrfTokenForRequest(),
    }),
    [activeCompany, api, client, loading, refresh, session],
  );
  return (
    <SessionContext.Provider value={value}>
      {session?.impersonation ? (
        <div
          className="sticky top-0 z-[100] flex flex-wrap items-center justify-between gap-3 border-b border-[var(--nx-warning-border)] bg-[var(--nx-warning-soft)] px-4 py-3 text-sm text-[var(--nx-warning)]"
          role="alert"
        >
          <p>
            <strong>
              {session.impersonation.real_user.display_name} is impersonating {session.user.display_name}.
            </strong>{" "}
            Read-only operational access ends at {new Date(session.impersonation.expires_at).toLocaleTimeString()}.
          </p>
          <Button type="button" variant="destructive" size="sm" onClick={() => void value.endImpersonation()}>
            End session
          </Button>
        </div>
      ) : null}
      <Fragment
        key={
          session
            ? session.tenant_id +
              ":" +
              session.user.id +
              ":" +
              (session.impersonation?.request_id ?? "") +
              ":" +
              (activeCompany?.id ?? "")
            : "anonymous"
        }
      >
        {children}
      </Fragment>
    </SessionContext.Provider>
  );
}

export function useSession(): SessionContextValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error("SessionProvider is missing");
  return value;
}
