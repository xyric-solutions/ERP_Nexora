"use client";
import { WorkTable } from "@/shared/ui/work-table";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BankPaymentDetail, DecideBankPaymentRequest } from "@nexora/contracts";
import {
  ArrowLeft,
  CheckCircle2,
  CircleDollarSign,
  FileClock,
  Landmark,
  PencilLine,
  Printer,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  XCircle,
} from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ApiError } from "@/lib/api/generated";
import { useSession } from "@/lib/session/session-provider";
import { useActionFeedback } from "@/shared/ui/action-feedback";
import { SuperAdminOverrideWarning } from "@/shared/ui/super-admin-override-warning";
import { BankingApiClient } from "../api/banking-client";
import { BankApproverReassignment } from "../components/bank-approver-reassignment";

type PaymentAction = "submit" | "approve" | "reject" | "post" | "reverse" | "reassign";
type Confirmation = "post" | "reverse" | "reject" | null;
type LoadFailure = { kind: "denied" | "not-found" | "error"; message: string };

interface RetryAttempt {
  fingerprint: string;
  key: string;
}

export interface BankingPaymentDetailProps {
  paymentId: string;
  onBack: () => void;
  onEdit: (paymentId: string) => void;
  onRegisterAssets?: (paymentId: string) => void;
}

const stateLabels: Record<BankPaymentDetail["state"], string> = {
  draft: "Draft",
  submitted: "Submitted",
  approved: "Approved",
  rejected: "Rejected",
  posted: "Posted",
  reversed: "Reversed",
};

const stateStyles: Record<BankPaymentDetail["state"], string> = {
  draft: "border-border bg-muted text-foreground",
  submitted: "border-[var(--nx-warning-border)] bg-[var(--nx-warning-soft)] text-[var(--nx-warning)]",
  approved: "border-[var(--nx-info-border)] bg-[var(--nx-info-soft)] text-[var(--nx-info)]",
  rejected: "border-[var(--nx-danger-border)] bg-[var(--nx-danger-soft)] text-[var(--nx-danger)]",
  posted: "border-[var(--nx-success-border)] bg-[var(--nx-success-soft)] text-[var(--nx-success-text)]",
  reversed: "border-[var(--nx-border)] bg-[var(--nx-purple-soft)] text-[var(--nx-purple)]",
};

const paymentMethodLabels: Record<BankPaymentDetail["lines"][number]["payment_method"], string> = {
  bank_transfer: "Bank transfer",
  cheque: "Cheque",
  cash: "Cash",
  online: "Online",
  standing_order: "Standing order",
  card: "Card",
};

function exactAmount(value: string, currency: string): string {
  const [integer = "0", rawFraction = ""] = value.split(".");
  const fraction = rawFraction.replace(/0+$/, "").padEnd(2, "0");
  return `${currency} ${integer.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${fraction ? `.${fraction}` : ""}`;
}

function displayDate(value: string | null): string {
  if (!value) return "Not recorded";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" }).format(
    new Date(`${value.slice(0, 10)}T00:00:00.000Z`),
  );
}

function displayDateTime(value: string): string {
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

function maskedReference(value: string | null): string {
  if (!value) return "Not recorded";
  return `•••• ${value.slice(-8)}`;
}

function errorMessage(error: unknown): string {
  if (error instanceof ApiError)
    return `${error.message}${error.correlationId ? ` Reference: ${error.correlationId}` : ""}`;
  return "The Banking API request could not be completed.";
}

function loadFailure(error: unknown): LoadFailure {
  if (error instanceof ApiError && error.status === 403) return { kind: "denied", message: errorMessage(error) };
  if (error instanceof ApiError && error.status === 404)
    return { kind: "not-found", message: "This Bank Payment was not found within your permitted company scope." };
  return { kind: "error", message: errorMessage(error) };
}

function isVersionConflict(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 409 &&
    (error.code === "PAYMENT_VERSION_CONFLICT" || error.code === "PAYMENT_CONFLICT")
  );
}

export function BankingPaymentDetail({ paymentId, onBack, onEdit, onRegisterAssets }: BankingPaymentDetailProps) {
  const { api, csrfToken, session, loading: sessionLoading } = useSession();
  const notify = useActionFeedback();
  const client = useMemo(() => new BankingApiClient(api), [api]);
  const permissions = useMemo(() => new Set(session?.user.permissions ?? []), [session]);
  const canRead = permissions.has("banking.payment.read");
  const [payment, setPayment] = useState<BankPaymentDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<PaymentAction | null>(null);
  const [failure, setFailure] = useState<LoadFailure | null>(null);
  const [actionError, setActionError] = useState("");
  const [conflict, setConflict] = useState("");
  const [success, setSuccess] = useState("");
  const [decisionReason, setDecisionReason] = useState("");
  const [reversalReason, setReversalReason] = useState("");
  const [confirmation, setConfirmation] = useState<Confirmation>(null);
  const attempts = useRef<Partial<Record<PaymentAction, RetryAttempt>>>({});

  const load = useCallback(async () => {
    if (!paymentId || !session || !canRead) {
      setLoading(false);
      return false;
    }
    setLoading(true);
    setFailure(null);
    try {
      setPayment(await client.payment(paymentId));
      return true;
    } catch (error) {
      setPayment(null);
      setFailure(loadFailure(error));
      return false;
    } finally {
      setLoading(false);
    }
  }, [canRead, client, paymentId, session]);

  useEffect(() => {
    if (sessionLoading) return;
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load, sessionLoading]);

  function keyFor(action: PaymentAction, fingerprint: string): string {
    const current = attempts.current[action];
    if (current?.fingerprint === fingerprint) return current.key;
    const next = { fingerprint, key: `web-bank-payment-${action}-${crypto.randomUUID()}` };
    attempts.current[action] = next;
    return next.key;
  }

  async function mutate(
    action: PaymentAction,
    fingerprint: string,
    operation: (idempotencyKey: string) => Promise<unknown>,
    message: string,
  ) {
    setBusy(action);
    setActionError("");
    setConflict("");
    setSuccess("");
    try {
      await operation(keyFor(action, fingerprint));
      delete attempts.current[action];
      setConfirmation(null);
      setDecisionReason("");
      setReversalReason("");
      setSuccess(message);
      notify(message);
      await load();
    } catch (error) {
      if (isVersionConflict(error)) {
        setConflict("This payment changed in another session. The latest persisted version has been reloaded.");
        await load();
      } else {
        setActionError(errorMessage(error));
      }
    } finally {
      setBusy(null);
    }
  }

  function submit() {
    if (!payment) return;
    const fingerprint = JSON.stringify({ id: payment.id, version: payment.version });
    void mutate(
      "submit",
      fingerprint,
      (key) => client.submitPayment(payment.id, { expected_version: payment.version }, csrfToken(), key),
      `${payment.reference} was submitted for independent approval.`,
    );
  }

  function decide(action: "approve" | "reject") {
    if (!payment) return;
    const reason = action === "reject" ? decisionReason.trim() : "";
    const input: DecideBankPaymentRequest = {
      action,
      expected_version: payment.version,
      ...(reason ? { reason } : {}),
    };
    const fingerprint = JSON.stringify({ id: payment.id, ...input });
    void mutate(
      action,
      fingerprint,
      (key) => client.decidePayment(payment.id, input, csrfToken(), key),
      `${payment.reference} was ${action === "approve" ? "approved" : "rejected"}.`,
    );
  }

  function post() {
    if (!payment) return;
    const fingerprint = JSON.stringify({ id: payment.id, version: payment.version });
    void mutate(
      "post",
      fingerprint,
      (key) => client.postPayment(payment.id, { expected_version: payment.version }, csrfToken(), key),
      `${payment.reference} was posted to Finance.`,
    );
  }

  function reverse() {
    if (!payment) return;
    const reason = reversalReason.trim();
    const fingerprint = JSON.stringify({ id: payment.id, version: payment.version, reason });
    void mutate(
      "reverse",
      fingerprint,
      (key) => client.reversePayment(payment.id, { expected_version: payment.version, reason }, csrfToken(), key),
      `${payment.reference} was reversed through a compensating Finance entry.`,
    );
  }

  if (sessionLoading || (loading && !payment))
    return (
      <DetailState title="Loading Bank Payment" detail="Retrieving the persisted transaction and authority." busy />
    );
  if (!session)
    return <DetailState title="Sign in required" detail="A valid Nexora session is required to view Bank Payments." />;
  if (!canRead)
    return <DetailState title="Permission denied" detail="Your session does not include banking.payment.read." />;
  if (!paymentId)
    return <DetailState title="Payment not selected" detail="Open a persisted Bank Payment from the live directory." />;
  if (!payment && failure)
    return (
      <DetailState
        title={
          failure.kind === "denied"
            ? "Permission denied"
            : failure.kind === "not-found"
              ? "Bank Payment not found"
              : "Bank Payment unavailable"
        }
        detail={failure.message}
        onRetry={failure.kind === "error" ? () => void load() : undefined}
      />
    );
  if (!payment)
    return <DetailState title="Bank Payment unavailable" detail="The persisted transaction could not be loaded." />;

  const impersonating = session.impersonation !== undefined;
  const canEdit = !impersonating && payment.state === "draft" && permissions.has("banking.payment.update");
  const canSubmit = !impersonating && payment.state === "draft" && permissions.has("banking.payment.submit");
  const canDecide =
    !impersonating &&
    payment.state === "submitted" &&
    payment.assigned_decision_allowed !== false &&
    permissions.has("banking.payment.approve");
  const canPost = !impersonating && payment.state === "approved" && permissions.has("banking.payment.post");
  const canReverse = !impersonating && payment.state === "posted" && permissions.has("banking.payment.reverse");
  const makerDecision = payment.state === "submitted" && payment.self_decision_requires_override;
  const overrideAllowed = makerDecision && payment.super_admin_override_allowed;
  const independentCheckerRequired = makerDecision && !overrideAllowed && !payment.delegated_self_approval_allowed;
  const mutationBusy = busy !== null;
  const afterPosting = payment.state === "posted" || payment.state === "reversed";

  return (
    <section className="min-w-0 space-y-3" aria-busy={mutationBusy || loading}>
      <header className="overflow-hidden rounded-2xl border border-border bg-[var(--nx-emphasis-background)] text-[var(--nx-emphasis-text)] shadow-sm">
        <div className="grid gap-4 px-5 py-6 lg:grid-cols-[minmax(0,1fr)_auto] lg:px-7">
          <div className="min-w-0">
            <div className="mb-4 flex flex-wrap items-center gap-3">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="border-[var(--nx-emphasis-border)] bg-[var(--nx-emphasis-surface)] text-[var(--nx-emphasis-text)] hover:bg-[var(--nx-emphasis-surface)] hover:text-[var(--nx-emphasis-text)]"
                onClick={onBack}
              >
                <ArrowLeft aria-hidden="true" />
                Bank Payments
              </Button>
              <Badge className={`border ${stateStyles[payment.state]}`} variant="outline">
                {stateLabels[payment.state]}
              </Badge>
              <span className="text-xs font-semibold uppercase tracking-[0.18em] text-[var(--nx-emphasis-muted)]">Persisted payment</span>
            </div>
            <p className="text-sm text-[var(--nx-emphasis-muted)]">Banking &amp; Treasury / Transaction detail</p>
            <h1 className="mt-1 truncate font-serif tracking-tight sm: text-page leading-tight font-semibold">
              {payment.reference}
            </h1>
            <p className="mt-3 max-w-3xl text-sm leading-6 text-[var(--nx-emphasis-muted)]">
              {payment.lines[0]?.narration ?? "Governed Bank Payment"} · version {payment.version}
            </p>
          </div>
          <div className="flex flex-wrap items-start gap-2 lg:max-w-md lg:justify-end">
            {payment.state === "posted" && onRegisterAssets && session?.user.permissions.includes("assets.asset.create") && (
              <Button type="button" variant="secondary" onClick={()=>onRegisterAssets(payment.id)}>Register acquired assets</Button>
            )}
            {canEdit ? (
              <Button type="button" variant="secondary" disabled={mutationBusy} onClick={() => onEdit(payment.id)}>
                <PencilLine aria-hidden="true" />
                Edit draft
              </Button>
            ) : null}
            {canSubmit ? (
              <Button type="button" disabled={mutationBusy} onClick={submit}>
                <Send aria-hidden="true" />
                {busy === "submit" ? "Submitting…" : "Submit"}
              </Button>
            ) : null}
            <Button type="button" variant="outline" disabled aria-describedby="payment-print-unavailable">
              <Printer aria-hidden="true" />
              Print
            </Button>
            <span id="payment-print-unavailable" className="sr-only">
              Printing is unavailable until a governed print endpoint is implemented.
            </span>
          </div>
        </div>
      </header>

      {impersonating ? (
        <Alert>
          <ShieldCheck aria-hidden="true" />
          <AlertTitle>Read-only impersonation session</AlertTitle>
          <AlertDescription>
            Bank Payment lifecycle actions are unavailable while impersonating another user.
          </AlertDescription>
        </Alert>
      ) : null}
      {actionError ? (
        <Alert variant="destructive">
          <XCircle aria-hidden="true" />
          <AlertTitle>Action not completed</AlertTitle>
          <AlertDescription>{actionError} You can retry the same action safely.</AlertDescription>
        </Alert>
      ) : null}
      {conflict ? (
        <Alert variant="destructive">
          <RefreshCw aria-hidden="true" />
          <AlertTitle>Version conflict</AlertTitle>
          <AlertDescription>{conflict}</AlertDescription>
        </Alert>
      ) : null}
      {success ? (
        <Alert>
          <CheckCircle2 aria-hidden="true" />
          <AlertTitle>Lifecycle updated</AlertTitle>
          <AlertDescription>{success}</AlertDescription>
        </Alert>
      ) : null}

      <BankApproverReassignment
        key={`${payment.id}:${payment.version}`}
        transaction="payments"
        record={payment}
        disabled={mutationBusy}
        onUpdated={load}
        onBusyChange={(active) => setBusy(active ? "reassign" : null)}
      />
      {payment.delegated_self_approval_allowed && payment.state === "submitted" && (
        <Alert>
          <AlertDescription>
            Your explicit company/kind grant permits this assigned self-decision. The exact grant version will be
            audited; approval does not post.
          </AlertDescription>
        </Alert>
      )}
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0 space-y-3">
          <Card>
            <CardHeader className="border-b border-border">
              <CardTitle className="flex items-center gap-2 font-serif text-xl">
                <Landmark className="size-5 text-[var(--nx-info)]" aria-hidden="true" />
                Payment particulars
              </CardTitle>
              <CardDescription>Server-authoritative header and masked Bank Account identity.</CardDescription>
            </CardHeader>
            <CardContent>
              <dl className="grid gap-x-6 gap-y-5 sm:grid-cols-2 xl:grid-cols-4">
                <Datum label="Bank" value={payment.bank_name ?? "Nominal account"} />
                <Datum
                  label="Bank Account"
                  value={[payment.bank_account_name, payment.account_number_masked].filter(Boolean).join(" · ")}
                />
                <Datum label="Posting date" value={displayDate(payment.posting_date)} />
                <Datum label="Project" value={payment.project_name ?? payment.project_id ?? "Not selected"} />
                <Datum label="Location / City" value={payment.location_name ?? payment.location_id ?? "Not selected"} />
                <Datum
                  label="Assigned approver"
                  value={payment.approver_name ?? payment.approver_user_id ?? "Legacy independent checker queue"}
                />
                <Datum label="Value date" value={displayDate(payment.value_date)} />
                <Datum label="Currency" value={payment.currency} />
                <Datum label="Base currency" value={payment.base_currency} />
                <Datum label="Exchange rate" value={payment.exchange_rate ?? "Base currency · 1.00"} />
                <Datum label="Persisted total" value={exactAmount(payment.total_amount, payment.currency)} strong />
              </dl>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="border-b border-border">
              <CardTitle className="font-serif text-xl">Payment lines</CardTitle>
              <CardDescription>
                {payment.line_count} persisted line item(s), ordered exactly as submitted.
              </CardDescription>
            </CardHeader>
            <CardContent className="p-0">
              <div className="overflow-x-auto">
                <WorkTable keyboardScroll tableId="app/features/banking/views/banking-payment-detail:1" className="w-full min-w-[920px] text-left text-sm">
                  <thead className="bg-card text-xs uppercase tracking-wider text-muted-foreground">
                    <tr>
                      <th scope="col" className="px-4 py-3">
                        Line
                      </th>
                      <th scope="col" className="px-4 py-3">
                        Document
                      </th>
                      <th scope="col" className="px-4 py-3">
                        References
                      </th>
                      <th scope="col" className="px-4 py-3">
                        Method
                      </th>
                      <th scope="col" className="px-4 py-3">
                        Narration
                      </th>
                      <th scope="col" className="px-4 py-3 text-right">
                        Amount
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {payment.lines.map((line) => (
                      <tr key={line.id} className="border-t border-border align-top">
                        <td className="px-4 py-4 font-medium">{line.line_order}</td>
                        <td className="px-4 py-4 whitespace-nowrap">{displayDate(line.document_date)}</td>
                        <td className="px-4 py-4">
                          <span className="block font-medium">{line.external_reference}</span>
                          <span className="mt-1 block text-xs text-muted-foreground">
                            {line.document_reference ?? "No document reference"}
                          </span>
                        </td>
                        <td className="px-4 py-4 whitespace-nowrap">{paymentMethodLabels[line.payment_method]}</td>
                        <td className="max-w-sm px-4 py-4">
                          <span className="block">{line.narration}</span>
                          {Object.keys(line.dimensions).length ? (
                            <span className="mt-1 block text-xs text-muted-foreground">
                              {Object.entries(line.dimensions)
                                .map(([key, value]) => `${key}: ${value}`)
                                .join(" · ")}
                            </span>
                          ) : null}
                        </td>
                        <td className="px-4 py-4 text-right font-semibold tabular-nums">
                          {exactAmount(line.amount, payment.currency)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="border-t-2 border-border bg-card">
                    <tr>
                      <th scope="row" colSpan={5} className="px-4 py-4 text-right font-semibold">
                        Persisted total
                      </th>
                      <td className="px-4 py-4 text-right text-base font-bold tabular-nums">
                        {exactAmount(payment.total_amount, payment.currency)}
                      </td>
                    </tr>
                  </tfoot>
                </WorkTable>
              </div>
            </CardContent>
          </Card>

          {!afterPosting ? <AccountingPreview payment={payment} /> : <AccountingLinks payment={payment} />}
        </div>

        <aside className="space-y-3">
          {(canDecide || independentCheckerRequired) && payment.state === "submitted" ? (
            <Card className="border-[var(--nx-info-border)]">
              <CardHeader>
                <CardTitle className="flex items-center gap-2 font-serif text-xl">
                  <ShieldCheck className="size-5 text-[var(--nx-info)]" aria-hidden="true" />
                  Checker decision
                </CardTitle>
                <CardDescription>Approval remains separate from Finance posting.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {independentCheckerRequired ? (
                  <Alert variant="destructive">
                    <AlertTitle>Independent checker required</AlertTitle>
                    <AlertDescription>
                      You created or submitted this payment and cannot decide it with ordinary approval authority.
                    </AlertDescription>
                  </Alert>
                ) : (
                  <>
                    {overrideAllowed ? <SuperAdminOverrideWarning reasonRequired={confirmation === "reject"} /> : null}
                    {confirmation === "reject" && (
                      <div className="space-y-2">
                        <Label htmlFor="bank-payment-decision-reason">Rejection reason (required)</Label>
                        <Textarea
                          id="bank-payment-decision-reason"
                          maxLength={500}
                          disabled={mutationBusy}
                          value={decisionReason}
                          onChange={(event) => setDecisionReason(event.target.value)}
                        />
                        <p className="text-xs text-muted-foreground">
                          Rejection always requires at least 3 characters.
                        </p>
                        <Button
                          variant="destructive"
                          disabled={mutationBusy || decisionReason.trim().length < 3}
                          onClick={() => decide("reject")}
                        >
                          Confirm rejection
                        </Button>
                        <Button
                          variant="outline"
                          disabled={mutationBusy}
                          onClick={() => {
                            setConfirmation(null);
                            setDecisionReason("");
                          }}
                        >
                          Cancel
                        </Button>
                      </div>
                    )}
                    <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-1">
                      <Button type="button" disabled={mutationBusy} onClick={() => decide("approve")}>
                        <CheckCircle2 aria-hidden="true" />
                        {busy === "approve" ? "Approving…" : "Approve"}
                      </Button>
                      <Button
                        type="button"
                        variant="destructive"
                        disabled={mutationBusy}
                        onClick={() => setConfirmation("reject")}
                      >
                        <XCircle aria-hidden="true" />
                        {busy === "reject" ? "Rejecting…" : "Reject"}
                      </Button>
                    </div>
                  </>
                )}
              </CardContent>
            </Card>
          ) : null}

          {canPost ? (
            <Card className="border-[var(--nx-success-border)]">
              <CardHeader>
                <CardTitle className="flex items-center gap-2 font-serif text-xl">
                  <CircleDollarSign className="size-5 text-[var(--nx-success-text)]" aria-hidden="true" />
                  Finance posting
                </CardTitle>
                <CardDescription>Creates the governed accounting event and balanced journal.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {confirmation === "post" ? (
                  <Alert>
                    <AlertTitle>Confirm Finance posting</AlertTitle>
                    <AlertDescription>
                      This is separate from approval. Finance will revalidate period, FX rate and accounts before any
                      journal is committed.
                    </AlertDescription>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button type="button" disabled={mutationBusy} onClick={post}>
                        {busy === "post" ? "Posting…" : "Confirm post"}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={mutationBusy}
                        onClick={() => setConfirmation(null)}
                      >
                        Cancel
                      </Button>
                    </div>
                  </Alert>
                ) : (
                  <Button type="button" disabled={mutationBusy} onClick={() => setConfirmation("post")}>
                    <CircleDollarSign aria-hidden="true" />
                    Prepare posting
                  </Button>
                )}
              </CardContent>
            </Card>
          ) : null}

          {canReverse ? (
            <Card className="border-[var(--nx-border)]">
              <CardHeader>
                <CardTitle className="flex items-center gap-2 font-serif text-xl">
                  <RotateCcw className="size-5 text-[var(--nx-purple)]" aria-hidden="true" />
                  Compensating reversal
                </CardTitle>
                <CardDescription>The original journal remains immutable.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="space-y-2">
                  <Label htmlFor="bank-payment-reversal-reason">Reversal reason</Label>
                  <Textarea
                    id="bank-payment-reversal-reason"
                    maxLength={500}
                    disabled={mutationBusy}
                    value={reversalReason}
                    onChange={(event) => {
                      setReversalReason(event.target.value);
                      setConfirmation(null);
                    }}
                  />
                </div>
                {confirmation === "reverse" ? (
                  <Alert variant="destructive">
                    <AlertTitle>Confirm compensating reversal</AlertTitle>
                    <AlertDescription>
                      A new opposite journal will be posted using the server current date and an open Finance period.
                    </AlertDescription>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button type="button" variant="destructive" disabled={mutationBusy} onClick={reverse}>
                        {busy === "reverse" ? "Reversing…" : "Confirm reverse"}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={mutationBusy}
                        onClick={() => setConfirmation(null)}
                      >
                        Cancel
                      </Button>
                    </div>
                  </Alert>
                ) : (
                  <Button
                    type="button"
                    variant="destructive"
                    disabled={mutationBusy || reversalReason.trim().length < 3}
                    onClick={() => setConfirmation("reverse")}
                  >
                    <RotateCcw aria-hidden="true" />
                    Review reversal
                  </Button>
                )}
              </CardContent>
            </Card>
          ) : null}

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 font-serif text-xl">
                <FileClock className="size-5 text-muted-foreground" aria-hidden="true" />
                Lifecycle timeline
              </CardTitle>
              <CardDescription>Persisted actors and transition evidence.</CardDescription>
            </CardHeader>
            <CardContent>
              <ol className="relative space-y-3 border-l border-border pl-5">
                {payment.timeline.map((event) => (
                  <li key={event.id} className="relative">
                    <span className="absolute -left-[1.55rem] top-1 size-3 rounded-full border-2 border-border bg-[var(--nx-info-soft)] ring-1 ring-[var(--nx-info-border)]" />
                    <p className="font-semibold capitalize">{event.action}</p>
                    <p className="text-sm text-muted-foreground">
                      {event.actor_label} · {displayDateTime(event.occurred_at)}
                    </p>
                    {event.reason ? <p className="mt-1 text-sm text-muted-foreground">{event.reason}</p> : null}
                  </li>
                ))}
              </ol>
            </CardContent>
          </Card>
        </aside>
      </div>
    </section>
  );
}

function AccountingPreview({ payment }: { payment: BankPaymentDetail }) {
  return (
    <Card className="border-[var(--nx-warning-border)] bg-[var(--nx-warning-soft)]/20">
      <CardHeader className="border-b border-[var(--nx-warning-border)]">
        <CardTitle className="font-serif text-xl">Accounting preview</CardTitle>
        <CardDescription>No journal exists yet. Finance revalidates this projection when posting.</CardDescription>
      </CardHeader>
      <CardContent className="p-0">
        <div className="overflow-x-auto">
          <WorkTable keyboardScroll tableId="app/features/banking/views/banking-payment-detail:2" className="w-full min-w-[680px] text-left text-sm">
            <thead className="bg-[var(--nx-warning-soft)] text-xs uppercase tracking-wider text-[var(--nx-warning)]/65">
              <tr>
                <th scope="col" className="px-4 py-3">
                  Account
                </th>
                <th scope="col" className="px-4 py-3">
                  Role
                </th>
                <th scope="col" className="px-4 py-3 text-right">
                  Debit
                </th>
                <th scope="col" className="px-4 py-3 text-right">
                  Credit
                </th>
              </tr>
            </thead>
            <tbody>
              {payment.accounting_preview.lines.map((line) => (
                <tr key={`${line.line_order}-${line.account_id}`} className="border-t border-[var(--nx-warning-border)]">
                  <td className="px-4 py-3">
                    <strong>{line.account_code}</strong>
                    <span className="ml-2 text-muted-foreground">{line.account_name}</span>
                  </td>
                  <td className="px-4 py-3">{line.is_bank_control ? "Bank control" : "Nominal"}</td>
                  <td className="px-4 py-3 text-right tabular-nums">
                    {line.side === "debit" ? exactAmount(line.amount, payment.currency) : "—"}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums">
                    {line.side === "credit" ? exactAmount(line.amount, payment.currency) : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </WorkTable>
        </div>
      </CardContent>
    </Card>
  );
}

function AccountingLinks({ payment }: { payment: BankPaymentDetail }) {
  return (
    <Card className="border-[var(--nx-success-border)] bg-[var(--nx-success-soft)]/20">
      <CardHeader className="border-b border-[var(--nx-success-border)]">
        <CardTitle className="font-serif text-xl">Recorded accounting linkage</CardTitle>
        <CardDescription>
          Actual Finance entry number with masked internal event and journal references.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-5 sm:grid-cols-2">
        <div className="rounded-lg border border-[var(--nx-success-border)] bg-card/70 p-3">
          <p className="text-xs font-semibold uppercase tracking-wider text-[var(--nx-success-text)]">Original posting</p>
          <dl className="mt-3 space-y-3">
            <Datum label="Entry number" value={payment.journal_entry_number ?? "Unavailable"} strong />
            <Datum label="Accounting event" value={maskedReference(payment.accounting_event_id)} />
            <Datum label="Journal reference" value={maskedReference(payment.journal_id)} />
          </dl>
        </div>
        {payment.state === "reversed" ? (
          <div className="rounded-lg border border-[var(--nx-border)] bg-card/70 p-3">
            <p className="text-xs font-semibold uppercase tracking-wider text-[var(--nx-purple)]">Compensating reversal</p>
            <dl className="mt-3 space-y-3">
              <Datum label="Entry number" value={payment.reversal_journal_entry_number ?? "Unavailable"} strong />
              <Datum label="Accounting event" value={maskedReference(payment.reversal_accounting_event_id)} />
              <Datum label="Journal reference" value={maskedReference(payment.reversal_journal_id)} />
            </dl>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

function Datum({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return (
    <div>
      <dt className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{label}</dt>
      <dd className={`mt-1 break-words text-sm ${strong ? "font-bold text-foreground" : "text-foreground"}`}>
        {value}
      </dd>
    </div>
  );
}

function DetailState({
  title,
  detail,
  busy = false,
  onRetry,
}: {
  title: string;
  detail: string;
  busy?: boolean;
  onRetry?: () => void;
}) {
  return (
    <div
      className="rounded-2xl border border-dashed border-border bg-card/70 p-10 text-center"
      role={busy ? "status" : "alert"}
    >
      {busy ? <RefreshCw className="mx-auto mb-4 size-6 animate-spin text-[var(--nx-info)]" aria-hidden="true" /> : null}
      <h2 className="font-serif text-foreground text-section leading-tight font-semibold">{title}</h2>
      <p className="mx-auto mt-2 max-w-xl text-sm text-muted-foreground">{detail}</p>
      {onRetry ? (
        <Button type="button" className="mt-5" onClick={onRetry}>
          <RefreshCw aria-hidden="true" />
          Retry
        </Button>
      ) : null}
    </div>
  );
}
