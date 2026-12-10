"use client";

import { useDeferredValue, useEffect, useMemo, useState } from "react";
import type { BankRevaluationPolicy, FinanceNominalSummary } from "@nexora/contracts";
import { Settings2, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { ApiError } from "@/lib/api/generated";
import { useSession } from "@/lib/session/session-provider";
import { FinanceNominalsClient } from "@/features/finance/api/finance-nominals-client";
import type { BankingApiClient } from "../api/banking-client";

function message(error: unknown) {
  return error instanceof ApiError
    ? `${error.message}${error.correlationId ? ` Reference: ${error.correlationId}` : ""}`
    : "Bank Revaluation policy could not be loaded or saved. Retry the request.";
}

export function BankingRevaluationPolicy({
  companyId,
  banking,
  permissions,
  onStatusChange,
  onSaved,
}: {
  companyId: string;
  banking: BankingApiClient;
  permissions: ReadonlySet<string>;
  onStatusChange: (ready: boolean | null) => void;
  onSaved: () => void;
}) {
  const { api, session, csrfToken } = useSession();
  const client = useMemo(() => new FinanceNominalsClient(api), [api]);
  const canRead = permissions.has("banking.revaluation_policy.read");
  const canManage = canRead && permissions.has("banking.revaluation_policy.manage") && !session?.impersonation;
  const canList = permissions.has("finance.nominal.read");
  const [policy, setPolicy] = useState<BankRevaluationPolicy | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [open, setOpen] = useState(false);
  const [gain, setGain] = useState("");
  const [loss, setLoss] = useState("");
  const [reason, setReason] = useState("");
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search.trim());
  const [nominals, setNominals] = useState<FinanceNominalSummary[]>([]);
  const [directoryError, setDirectoryError] = useState("");
  const [directoryLoading, setDirectoryLoading] = useState(false);

  useEffect(() => {
    if (!canRead || !companyId) return;
    let active = true;
    banking
      .revaluationPolicy(companyId)
      .then((value) => {
        if (!active) return;
        setPolicy(value);
        setGain(value.unrealized_gain_nominal_id);
        setLoss(value.unrealized_loss_nominal_id);
        onStatusChange(value.status === "active");
        setDirectoryLoading(value.status !== "active" && canManage && canList);
        setOpen(value.status !== "active");
      })
      .catch((caught) => {
        if (!active) return;
        if (caught instanceof ApiError && caught.status === 404 && caught.code === "REVALUATION_POLICY_NOT_FOUND") {
          setPolicy(null);
          setGain("");
          setLoss("");
          onStatusChange(false);
          setDirectoryLoading(canManage && canList);
          setOpen(true);
        } else {
          setError(message(caught));
        }
      })
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [banking, canList, canManage, canRead, companyId, onStatusChange, reload]);

  useEffect(() => {
    if (!canManage || !canList || !companyId || !open) return;
    let active = true;
    client
      .list({
        company_id: companyId,
        account_status: "active",
        state: "active",
        nominal_kind: "general",
        sort_by: "code",
        sort_direction: "asc",
        limit: 100,
        ...(deferredSearch ? { search: deferredSearch } : {}),
      })
      .then((result) => {
        if (!active) return;
        setNominals((current) => [
          ...new Map(
            [
              ...current.filter((item) => item.id === gain || item.id === loss),
              ...result.items.filter(
                (item) =>
                  !item.is_header &&
                  !item.bank_account_id &&
                  item.posting_classification !== "module_controlled" &&
                  item.posting_classification !== "review_required",
              ),
            ].map((item) => [item.id, item]),
          ).values(),
        ]);
      })
      .catch((caught) => active && setDirectoryError(message(caught)))
      .finally(() => active && setDirectoryLoading(false));
    return () => {
      active = false;
    };
  }, [canList, canManage, client, companyId, deferredSearch, gain, loss, open]);

  async function save() {
    if (!canManage || saving || loading || !gain || !loss || gain === loss || reason.trim().length < 3) return;
    onStatusChange(false);
    setSaving(true);
    setError("");
    try {
      await banking.saveRevaluationPolicy(
        {
          company_id: companyId,
          ...(policy ? { expected_version: policy.version } : {}),
          unrealized_gain_nominal_id: gain,
          unrealized_loss_nominal_id: loss,
          status: "active",
          reason: reason.trim(),
        },
        csrfToken(),
        `web-bank-revaluation-policy-${crypto.randomUUID()}`,
      );
      // Re-read the committed policy before enabling a new preview.
      onSaved();
      setReason("");
      setLoading(true);
      setReload((value) => value + 1);
    } catch (caught) {
      setError(message(caught));
    } finally {
      setSaving(false);
    }
  }

  if (!canRead) return null;
  return (
    <section aria-label="Bank Revaluation policy" className="rounded-lg border border-border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div className="flex min-w-0 items-start gap-3">
          <ShieldCheck aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
          <div>
            <h2 className="text-sm font-semibold">Gain &amp; loss policy</h2>
            <p role="status" className="mt-1 text-sm text-muted-foreground">
              {loading
                ? "Checking company configuration..."
                : error
                  ? "Configuration could not be verified."
                  : policy?.status === "active"
                    ? `Active · Gain ${policy.unrealized_gain_nominal_code} · Loss ${policy.unrealized_loss_nominal_code}`
                    : "Setup required: select the accounts for unrealized exchange gains and losses."}
            </p>
          </div>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={loading || saving}
          aria-expanded={open}
          aria-controls="revaluation-policy-fields"
          onClick={() => {
            if (!open && canManage && canList) setDirectoryLoading(true);
            setOpen((value) => !value);
          }}
        >
          <Settings2 aria-hidden="true" />
          {open ? "Hide policy" : canManage ? "Configure policy" : "View policy"}
        </Button>
      </div>
      {error ? (
        <div className="px-4 pb-3">
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
          <Button
            type="button"
            variant="link"
            disabled={saving || loading}
            onClick={() => {
              setError("");
              setLoading(true);
              onStatusChange(null);
              setReload((value) => value + 1);
            }}
          >
            Reload policy
          </Button>
        </div>
      ) : null}
      {open ? (
        <div id="revaluation-policy-fields" className="space-y-4 border-t border-border p-4">
          <p className="text-sm text-muted-foreground">
            Use two distinct, active posting accounts. Reversals are scheduled for the first day of the next open
            period.
          </p>
          {!canManage ? (
            <p className="text-sm text-muted-foreground">
              An authorized administrator must configure or activate this company policy.
            </p>
          ) : null}
          {canManage && canList ? (
            <div className="grid gap-1 sm:max-w-md">
              <Label htmlFor="revaluation-policy-search">Find a ledger account</Label>
              <Input
                id="revaluation-policy-search"
                value={search}
                maxLength={160}
                placeholder="Search by account code or name"
                disabled={saving}
                onChange={(event) => {
                  if (event.target.value.trim() !== deferredSearch) setDirectoryLoading(true);
                  setDirectoryError("");
                  setSearch(event.target.value);
                }}
              />
              <p className="text-xs text-muted-foreground">
                Showing up to 100 matching accounts. Search to find another account.
              </p>
            </div>
          ) : null}
          {canManage && !canList ? (
            <p className="text-sm text-destructive">
              Chart of Accounts read permission is required to select ledger accounts.
            </p>
          ) : null}
          {directoryError ? (
            <p role="alert" className="text-sm text-destructive">
              {directoryError}
            </p>
          ) : null}
          <div className="grid gap-4 md:grid-cols-2">
            {[
              {
                id: "gain",
                label: "Unrealized gain account",
                value: gain,
                change: setGain,
                savedId: policy?.unrealized_gain_nominal_id,
                code: policy?.unrealized_gain_nominal_code,
                name: policy?.unrealized_gain_nominal_name,
              },
              {
                id: "loss",
                label: "Unrealized loss account",
                value: loss,
                change: setLoss,
                savedId: policy?.unrealized_loss_nominal_id,
                code: policy?.unrealized_loss_nominal_code,
                name: policy?.unrealized_loss_nominal_name,
              },
            ].map((field) => (
              <div key={field.id} className="grid gap-1">
                <Label htmlFor={`revaluation-policy-${field.id}`}>{field.label} *</Label>
                <NativeSelect
                  id={`revaluation-policy-${field.id}`}
                  value={field.value}
                  required
                  disabled={!canManage || !canList || loading || saving || directoryLoading}
                  onChange={(event) => {
                    setDirectoryLoading(true);
                    field.change(event.target.value);
                  }}
                >
                  <option value="">Select ledger account</option>
                  {field.savedId && !nominals.some((item) => item.id === field.savedId) ? (
                    <option value={field.savedId}>
                      {field.code} · {field.name}
                    </option>
                  ) : null}
                  {nominals.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.code} · {item.name}
                    </option>
                  ))}
                </NativeSelect>
              </div>
            ))}
          </div>
          {gain && gain === loss ? (
            <p role="alert" className="text-sm text-destructive">
              Gain and loss accounts must be different.
            </p>
          ) : null}
          {canManage ? (
            <>
              <div className="grid gap-1">
                <Label htmlFor="revaluation-policy-reason">Reason for configuration *</Label>
                <Input
                  id="revaluation-policy-reason"
                  value={reason}
                  maxLength={500}
                  disabled={saving || loading}
                  placeholder="Explain this policy change for the audit history"
                  onChange={(event) => setReason(event.target.value)}
                />
              </div>
              <Button
                type="button"
                disabled={
                  saving ||
                  loading ||
                  Boolean(error) ||
                  directoryLoading ||
                  Boolean(directoryError) ||
                  !canList ||
                  !gain ||
                  !loss ||
                  gain === loss ||
                  reason.trim().length < 3
                }
                onClick={() => void save()}
              >
                {saving ? "Saving policy..." : "Save and activate policy"}
              </Button>
            </>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
