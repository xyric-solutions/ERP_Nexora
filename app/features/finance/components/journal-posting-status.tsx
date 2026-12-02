"use client";

import { useEffect, useRef, useState } from "react";
import type { JournalPostingEligibility, JournalDetail } from "@nexora/contracts";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api/generated";
import { useSession } from "@/lib/session/session-provider";
import type { FinanceJournalsClient } from "../api/finance-journals-client";

export function useJournalPostingEligibility(
  client: Pick<FinanceJournalsClient, "postingEligibility">,
  companyId: string,
  date: string,
  enabled: boolean,
) {
  const key = `${companyId}:${date}`;
  const [result, setResult] = useState<{
    key: string;
    value?: JournalPostingEligibility;
    failed?: boolean;
  } | null>(null);
  useEffect(() => {
    if (!enabled || !companyId || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    let active = true;
    const timer = setTimeout(() => {
      client.postingEligibility({ company_id: companyId, journal_date: date }).then(
        (value) => active && setResult({ key, value }),
        () => active && setResult({ key, failed: true }),
      );
    }, 150);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [client, companyId, date, enabled, key]);
  const current = result?.key === key ? result : null;
  return {
    eligibility: current?.value,
    failed: !!current?.failed,
    loading: enabled && !!companyId && /^\d{4}-\d{2}-\d{2}$/.test(date) && !current,
    refresh: async () => {
      const value = await client.postingEligibility({ company_id: companyId, journal_date: date });
      setResult({ key, value });
      return value;
    },
  };
}

export function JournalPostingStatus({
  state,
  eligibility,
  loading = false,
  failed = false,
  onPeriodsInitialized,
}: {
  state: JournalDetail["state"];
  eligibility?: JournalPostingEligibility;
  loading?: boolean;
  failed?: boolean;
  onPeriodsInitialized?: () => Promise<unknown>;
}) {
  if (state === "posted" || state === "reversed") return null;
  return (
    <Alert role="status" aria-live="polite" variant={eligibility?.blocker ? "destructive" : "default"}>
      <AlertTitle>{state === "submitted" ? "Awaiting approval — not posted" : "Draft — not posted"}</AlertTitle>
      <AlertDescription className="text-foreground!">
        <p className="m-0">
          {state === "submitted"
            ? "Ledger and Bank balances will update after approval and posting."
            : "Save a draft to continue later, or approve and post to update balances."}
        </p>
        {eligibility?.blocker ? <p className="m-0">{eligibility.blocker.message}</p> : null}
        {eligibility?.blocker?.code === "FINANCE_PERIOD_UNAVAILABLE" && onPeriodsInitialized ? (
          <InitialFiscalYearRecovery
            key={`${eligibility.company_id}:${eligibility.journal_date}`}
            companyId={eligibility.company_id}
            postingDate={eligibility.journal_date}
            onReady={onPeriodsInitialized}
          />
        ) : null}
        {loading ? <p className="m-0">Checking the posting period…</p> : null}
        {failed ? (
          <p className="m-0">
            The posting period could not be checked. You can save a draft; approval will check it again.
          </p>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

function InitialFiscalYearRecovery({
  companyId,
  postingDate,
  onReady,
}: {
  companyId: string;
  postingDate: string;
  onReady: () => Promise<unknown>;
}) {
  const { api, session, csrfToken } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const running = useRef(false);
  const requestKey = useRef<string | null>(null);
  const permissions = session?.user.permissions ?? [];
  if (
    session?.impersonation ||
    !session?.user.roles.includes("super_administrator") ||
    ![
      "platform.approval.override",
      "platform.fiscal_calendar.create",
      "finance.period.reopen",
      "platform.fiscal_calendar.read",
      "platform.accounting_period.read",
    ].every((permission) => permissions.includes(permission))
  )
    return null;
  const initialize = async () => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      requestKey.current ??= `initial-fiscal-year-${crypto.randomUUID()}`;
      await api.initializeFiscalYear(companyId, postingDate, csrfToken(), requestKey.current);
      await onReady();
    } catch (caught) {
      setError(
        caught instanceof ApiError
          ? caught.message
          : "Fiscal setup could not be completed. Retry or review Company Setup.",
      );
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return (
    <div className="mt-2 grid gap-2">
      <p className="m-0 text-sm text-muted-foreground">
        Your financial year defines the year boundaries; Finance periods are its twelve posting months. Initialize
        missing first-year months as Open using your saved setup. Existing periods are preserved. This does not post the
        Journal.
      </p>
      <Button type="button" variant="outline" className="w-fit" disabled={busy} onClick={() => void initialize()}>
        {busy ? "Initializing periods…" : "Initialize first-year periods"}
      </Button>
      {error ? (
        <p role="alert" className="m-0 text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
