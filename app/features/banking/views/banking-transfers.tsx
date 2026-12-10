"use client";
import { DraftDeleteButton } from "@/shared/ui/draft-delete-button";

import { NativeSelect } from "@/components/ui/native-select";
import { WorkTable } from "@/shared/ui/work-table";

import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import type { BankTransferState, BankTransferSummary } from "@nexora/contracts";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ChevronDownIcon } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ApiError } from "@/lib/api/generated";
import { useSession } from "@/lib/session/session-provider";
import { useActionFeedback } from "@/shared/ui/action-feedback";
import { BankingApiClient } from "../api/banking-client";
import { bankTransferStateLabel } from "../model/bank-transfer-status";
import type { BankTransferEntryKind } from "../model/bank-transfer-routing";

const states: readonly BankTransferState[] = ["draft", "submitted", "approved", "rejected", "posted", "reversed"];

export function BankingTransfers({
  onCreate,
  onOpen,
}: {
  onCreate: (kind: BankTransferEntryKind) => void;
  onOpen: (id: string) => void;
}) {
  const { api, session, loading: sessionLoading, csrfToken } = useSession();
  const notify = useActionFeedback();
  const client = useMemo(() => new BankingApiClient(api), [api]);
  const canRead = session?.user.permissions.includes("banking.transfer.read") ?? false;
  const canCreate = session?.user.permissions.includes("banking.transfer.create") ?? false;
  const canPost = session?.user.permissions.includes("banking.transfer.post") ?? false;
  const [postingId, setPostingId] = useState<string | null>(null);
  const posting = useRef(false);
  const postingKeys = useRef(new Map<string, string>());
  const [noCompany, setNoCompany] = useState(false);
  const [companyId, setCompanyId] = useState("");
  const [state, setState] = useState<BankTransferState | "">("");
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search.trim());
  const [rows, setRows] = useState<BankTransferSummary[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (sessionLoading || !canRead) return;
    let active = true;
    client
      .companies()
      .then((result) => {
        if (!active) return;
        setNoCompany(result.items.length === 0);
        setCompanyId((current) => current || result.items[0]?.id || "");
      })
      .catch(
        (caught) => active && setError(caught instanceof ApiError ? caught.message : "Companies could not be loaded."),
      );
    return () => {
      active = false;
    };
  }, [canRead, client, sessionLoading]);

  useEffect(() => {
    if (!companyId || !canRead) return;
    let active = true;
    const timer = window.setTimeout(() => {
      setLoading(true);
      setError("");
      client
        .transfers({
          company_id: companyId,
          state: state || undefined,
          search: deferredSearch || undefined,
          sort_by: "posting_date",
          sort_direction: "desc",
          limit: 100,
        })
        .then((result) => {
          if (!active) return;
          setRows(result.items);
          setNextCursor(result.next_cursor);
        })
        .catch(
          (caught) =>
            active && setError(caught instanceof ApiError ? caught.message : "Bank Transfers could not be loaded."),
        )
        .finally(() => active && setLoading(false));
    }, 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [canRead, client, companyId, deferredSearch, state]);

  async function loadMore() {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    setError("");
    try {
      const result = await client.transfers({
        company_id: companyId,
        state: state || undefined,
        search: deferredSearch || undefined,
        sort_by: "posting_date",
        sort_direction: "desc",
        limit: 100,
        cursor: nextCursor,
      });
      setRows((current) => [...current, ...result.items]);
      setNextCursor(result.next_cursor);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "More Bank Transfers could not be loaded.");
    } finally {
      setLoadingMore(false);
    }
  }

  async function post(row: BankTransferSummary) {
    if (!canPost || row.state !== "approved" || posting.current) return;
    posting.current = true;
    setPostingId(row.id);
    setError("");
    const fingerprint = `${row.id}:${row.version}`;
    let key = postingKeys.current.get(fingerprint);
    if (!key) {
      key = `web-bank-transfer-post-${crypto.randomUUID()}`;
      postingKeys.current.set(fingerprint, key);
    }
    try {
      const result = await client.postTransfer(row.id, { expected_version: row.version }, csrfToken(), key);
      setRows((current) =>
        current.flatMap((item) =>
          item.id !== row.id
            ? [item]
            : state && state !== result.state
              ? []
              : [{ ...item, state: result.state, version: result.version }],
        ),
      );
      notify(`Bank Transfer ${row.reference} posted. Both bank balances have been updated.`);
    } catch (caught) {
      setError(
        caught instanceof ApiError
          ? caught.message
          : "The Bank Transfer could not be posted. Open its details and retry.",
      );
    } finally {
      posting.current = false;
      setPostingId(null);
    }
  }

  if (sessionLoading) return <Notice title="Checking access" detail="Confirming your live Banking permissions." />;
  if (!session)
    return <Notice title="Sign in required" detail="Use an authenticated Nexora session to access Bank Transfers." />;
  if (!canRead) return <Notice title="Permission required" detail="banking.transfer.read is required." />;

  return (
    <div className="space-y-3" aria-busy={loading || postingId !== null}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
          <p className="sr-only">Banking &amp; Treasury</p>
          <h1 className="mt-1 tracking-tight text-page leading-tight font-semibold">Bank Transfers</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Only posted transfers update bank balances. Approved transfers are awaiting posting.
          </p>
        </div>
        {canCreate ? (
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button type="button" />}>
              Add New <ChevronDownIcon aria-hidden="true" data-icon="inline-end" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-48">
              <DropdownMenuItem onClick={() => onCreate("transfer")}>Transfer</DropdownMenuItem>
              <DropdownMenuItem onClick={() => onCreate("fx")}>FX Transfer</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </header>
      <section className="overflow-hidden rounded-lg border border-border bg-card shadow-sm">
        <div className="grid gap-3 border-b border-border bg-muted/25 p-3 md:grid-cols-2">
          <label htmlFor="transfer-directory-state" className="grid gap-1 text-sm font-medium">
            State
            <NativeSelect
              id="transfer-directory-state"
              className="h-(--nx-control-height-sm) rounded-md border border-input bg-background px-3"
              value={state}
              onChange={(event) => setState(event.target.value as BankTransferState | "")}
            >
              <option value="">All states</option>
              {states.map((item) => (
                <option key={item} value={item}>
                  {bankTransferStateLabel(item)}
                </option>
              ))}
            </NativeSelect>
          </label>
          <label htmlFor="transfer-search" className="grid gap-1 text-sm font-medium">
            Search
            <Input
              id="transfer-search"
              value={search}
              maxLength={160}
              placeholder="Reference, bank or details…"
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
        </div>
        {noCompany ? (
          <div className="p-3">
            <Notice
              title="Company unavailable"
              detail="Your session has no authorized company for Bank Transfers."
              destructive
            />
          </div>
        ) : null}
        {error ? (
          <div className="p-3">
            <Notice title="Bank Transfer action could not be completed" detail={error} destructive />
          </div>
        ) : null}
        <div className="overflow-x-auto">
          <WorkTable
            keyboardScroll
            continuation={{
              cursor: nextCursor,
              hasMore: !!nextCursor,
              busy: !!loadingMore,
              loadMore: () => void loadMore(),
            }}
            tableId="app/features/banking/views/banking-transfers:1"
            className="min-w-[980px] w-full text-sm"
          >
            <thead className="bg-muted/50 text-left">
              <tr>
                {[
                  "Reference",
                  "Date",
                  "From Bank",
                  "To Bank",
                  "Source amount",
                  "Base total",
                  "Lines",
                  "State",
                  "Actions",
                ].map((item) => (
                  <th className="px-4 py-1.5 font-semibold" key={item}>
                    {item}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {!loading && rows.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-10 text-center text-muted-foreground">
                    No persisted Bank Transfers match these filters.
                  </td>
                </tr>
              ) : null}
              {rows.map((row) => (
                <tr key={row.id} className="border-t border-border hover:bg-muted/30">
                  <td className="px-4 py-1.5">
                    <button
                      type="button"
                      className="font-semibold text-primary hover:underline"
                      onClick={() => onOpen(row.id)}
                    >
                      {row.reference}
                    </button>
                  </td>
                  <td className="px-4 py-1.5">{row.posting_date}</td>
                  <td className="max-w-56 px-4 py-1.5">{row.source_bank_summary}</td>
                  <td className="max-w-56 px-4 py-1.5">{row.destination_bank_summary}</td>
                  <td className="px-4 py-1.5">
                    {row.source_totals.map((total) => `${total.currency} ${total.amount}`).join(" · ")}
                  </td>
                  <td className="px-4 py-1.5">
                    {row.base_currency} {row.base_total}
                  </td>
                  <td className="px-4 py-1.5">{row.line_count}</td>
                  <td className="px-4 py-1.5">
                    <Badge
                      variant={
                        row.state === "posted" ? "default" : row.state === "rejected" ? "destructive" : "outline"
                      }
                    >
                      {bankTransferStateLabel(row.state)}
                    </Badge>
                  </td>
                  <td className="px-4 py-1.5">
                    {row.state === "draft" &&
                    session?.user.permissions.includes("banking.transfer.update") &&
                    !session.impersonation ? (
                      <DraftDeleteButton
                        label={`Delete draft transfer ${row.reference}`}
                        onDelete={async () => {
                          await client.deleteTransfer(
                            row.id,
                            { expected_version: row.version, reason: "Deleted draft transfer." },
                            csrfToken(),
                            `delete-${row.id}-${row.version}`,
                          );
                          setRows((current) => current.filter((record) => record.id !== row.id));
                        }}
                      />
                    ) : null}
                    {row.state === "approved" && canPost ? (
                      <Button
                        type="button"
                        size="sm"
                        disabled={postingId !== null}
                        aria-label={`Post transfer ${row.reference}`}
                        onClick={() => void post(row)}
                      >
                        {postingId === row.id ? "Posting…" : "Post Transfer"}
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </WorkTable>
        </div>
      </section>
    </div>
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
