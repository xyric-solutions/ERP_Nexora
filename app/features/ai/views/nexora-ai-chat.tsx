"use client";

import { ArrowUp, ArrowUpRight, MessageSquare, Plus } from "lucide-react";
import {
  assistantAnswerSchema,
  assistantConversationTitleLimit,
  assistantFollowUpContext,
  assistantQuestionLimit,
  type AssistantAction,
  type AssistantAnswer,
  type AssistantConversation,
  type AssistantEvidence,
} from "@nexora/contracts";
import { cn } from "cn";
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApiError } from "@/lib/api/generated";
import { Textarea } from "@/components/ui/textarea";
import { useSession } from "@/lib/session/session-provider";
import { application } from "@/shared/constants/application";
import { NexoraMark } from "@/shared/ui/nexora-mark";
import {
  conversationTitle,
  evidenceHref,
  helpHref,
  exampleQuestions,
  legacyHistoryKey,
  restoreChatHistory,
  turnsFromMessages,
  type Failure,
  type Turn,
} from "../model/nexora-ai-chat";

/** The unsaved conversation used while impersonating (answers are not stored then). */
const unsaved = "unsaved";

const failureOf = (error: unknown): Failure =>
  error instanceof ApiError && error.status === 429 ? "rate-limited" : "error";

function AssistantAvatar() {
  return (
    <span className="grid size-8 shrink-0 place-items-center rounded-[9px] border border-(--nx-brand-line) bg-accent text-brand-strong">
      <NexoraMark className="size-4" />
    </span>
  );
}

function EvidenceList({ evidence, label }: { evidence: readonly AssistantEvidence[]; label: string }) {
  return (
    <ul aria-label={label} className="m-0 grid list-none gap-1 p-0.5">
      {evidence.map((entry) => (
        <li key={`${entry.source}:${entry.record_id}`}>
          <a
            href={evidenceHref(entry)}
            className="group flex min-h-11 items-start justify-between gap-2 rounded-md border border-border bg-card px-2.5 py-2 text-foreground hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
          >
            <span className="min-w-0">
              <strong className="block text-brand-strong underline underline-offset-2">{entry.label}</strong>
              <span>{entry.detail}</span>
            </span>
            <ArrowUpRight
              className="mt-0.5 size-4 shrink-0 text-muted-foreground group-hover:text-foreground"
              aria-hidden="true"
            />
          </a>
        </li>
      ))}
    </ul>
  );
}

type Decision = "confirm" | "cancel";

/**
 * A request to create or change a record. The server asks for each detail and
 * saves only after Confirm; only the latest turn's card can be answered.
 */
function ActionCard({
  action,
  interactive,
  onAsk,
  onDecide,
}: {
  action: AssistantAction;
  interactive: boolean;
  onAsk: (answer: string) => void;
  onDecide: (decision: Decision) => Promise<void>;
}) {
  const [busy, setBusy] = useState<Decision | null>(null);
  const open = action.state === "collecting" || action.state === "awaiting_confirmation";
  const live = interactive && open && !busy;
  async function decide(decision: Decision) {
    setBusy(decision);
    try {
      await onDecide(decision);
    } finally {
      setBusy(null);
    }
  }
  const updating = action.summary?.some((row) => row.before !== undefined);
  return (
    <section aria-label={action.label} className="grid gap-2.5 rounded-lg border border-border bg-card p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong className="font-semibold">{action.label}</strong>
        <span className="text-xs text-muted-foreground">
          {
            {
              collecting: "Collecting details",
              awaiting_confirmation: "Waiting for your confirmation",
              executing: "Saving",
              completed: "Saved",
              failed: "Not saved",
              cancelled: "Cancelled",
              expired: "Expired",
            }[action.state]
          }
        </span>
      </div>
      {action.summary?.length ? (
        <table className="w-full border-collapse text-xs">
          <caption className="sr-only">{updating ? "Changes" : "Details"}</caption>
          <thead className="sr-only">
            <tr>
              <th scope="col">Detail</th>
              {updating ? <th scope="col">Now</th> : null}
              <th scope="col">{updating ? "New value" : "Value"}</th>
            </tr>
          </thead>
          <tbody>
            {action.summary.map((row) => (
              <tr key={row.field} className="border-t border-border first:border-t-0">
                <th scope="row" className="py-1 pe-3 text-start font-normal text-muted-foreground">
                  {row.field}
                </th>
                {updating ? <td className="py-1 pe-2 text-muted-foreground line-through">{row.before}</td> : null}
                <td className="py-1 whitespace-pre-line">
                  {updating ? <span className="sr-only">changes to </span> : null}
                  {row.value}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {action.prompt && open ? <p className="m-0">{action.prompt}</p> : null}
      {action.message ? <p className="m-0">{action.message}</p> : null}
      {action.result ? <EvidenceList evidence={[action.result]} label="Saved record" /> : null}
      {interactive && open ? (
        <div className="flex flex-wrap gap-2">
          {action.state === "collecting"
            ? (action.choices ?? []).map((choice) => (
                <Button
                  key={choice.value}
                  size="sm"
                  variant="outline"
                  type="button"
                  disabled={!live}
                  onClick={() => onAsk(choice.label)}
                >
                  {choice.label}
                </Button>
              ))
            : null}
          {action.state === "collecting" && action.skippable ? (
            <Button size="sm" variant="outline" type="button" disabled={!live} onClick={() => onAsk("Skip")}>
              Skip
            </Button>
          ) : null}
          {action.state === "awaiting_confirmation" ? (
            <Button size="sm" type="button" disabled={!live} onClick={() => void decide("confirm")}>
              {busy === "confirm" ? "Saving…" : "Confirm"}
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" type="button" disabled={!live} onClick={() => void decide("cancel")}>
            {busy === "cancel" ? "Cancelling…" : "Cancel"}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

function TurnView({
  turn,
  latest,
  interactive = false,
  onRetry,
  onAsk,
  onDecide,
}: {
  turn: Turn;
  latest?: React.Ref<HTMLElement>;
  interactive?: boolean;
  onRetry: () => void;
  onAsk: (question: string) => void;
  onDecide?: (action: AssistantAction, decision: Decision) => Promise<void>;
}) {
  const { answer } = turn;
  return (
    <>
      <p className="m-0 max-w-[min(90%,470px)] shrink-0 self-end rounded-xl rounded-br border border-(--nx-brand-line) bg-accent px-3.5 py-[11px] wrap-anywhere whitespace-pre-wrap">
        <span className="sr-only">You: </span>
        {turn.question}
      </p>
      <article ref={latest} className="grid shrink-0 grid-cols-[32px_minmax(0,1fr)] items-start gap-[11px]">
        <AssistantAvatar />
        <div className="grid gap-[9px] pt-1 wrap-anywhere">
          <strong className="text-label font-semibold">Nexora Assistant</strong>
          {!answer ? (
            <p className="m-0 text-muted-foreground">Checking Nexora records…</p>
          ) : typeof answer === "string" ? (
            <div className="flex flex-wrap items-center gap-2">
              <p className="m-0 text-muted-foreground">
                {answer === "rate-limited"
                  ? "You’ve asked a lot of questions in the last minute. Please wait a moment, then retry."
                  : "The assistant couldn’t check Nexora records. Please retry."}
              </p>
              <Button size="sm" variant="outline" type="button" onClick={onRetry}>
                Retry
              </Button>
            </div>
          ) : answer.status === "not_understood" ? (
            <>
              <p className="m-0">{answer.message}</p>
              <ul aria-label="Suggested questions" className="m-0 flex list-none flex-wrap gap-2 p-0">
                {answer.suggestions.map((suggestion) => (
                  <li key={suggestion}>
                    <Button size="sm" variant="outline" type="button" onClick={() => onAsk(suggestion)}>
                      {suggestion}
                    </Button>
                  </li>
                ))}
              </ul>
            </>
          ) : answer.status === "help" ? (
            <>
              <p className="m-0 whitespace-pre-line">{answer.message}</p>
              {answer.links.length ? (
                <ul aria-label="Open in Nexora" className="m-0 flex list-none flex-wrap gap-2 p-0">
                  {answer.links.map((link) => (
                    <li key={`${link.module_id}/${link.page_id}`}>
                      <a
                        href={helpHref(link)}
                        className="inline-flex min-h-9 items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1.5 text-brand-strong hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
                      >
                        {link.label}
                        <ArrowUpRight className="size-4 shrink-0" aria-hidden="true" />
                      </a>
                    </li>
                  ))}
                </ul>
              ) : null}
            </>
          ) : answer.status === "action" ? (
            <ActionCard
              action={answer.action}
              interactive={interactive && Boolean(onDecide)}
              onAsk={onAsk}
              onDecide={(decision) => onDecide?.(answer.action, decision) ?? Promise.resolve()}
            />
          ) : answer.status === "advice" ? (
            <>
              <p className="m-0 whitespace-pre-line">{answer.message}</p>
              <details className="rounded-md border border-border bg-card px-2.5 py-2">
                <summary className="cursor-pointer font-semibold">Based on</summary>
                <dl className="m-0 mt-2 grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 text-xs">
                  {answer.figures.map((figure) => (
                    <div key={figure.label} className="contents">
                      <dt className="text-muted-foreground">{figure.label}</dt>
                      <dd className="m-0 text-end tabular-nums">{figure.value}</dd>
                    </div>
                  ))}
                </dl>
              </details>
              {answer.based_on.length ? (
                <EvidenceList evidence={answer.based_on} label="Records behind these figures" />
              ) : null}
            </>
          ) : answer.status !== "answered" ? (
            <p className="m-0">{answer.message}</p>
          ) : (
            <>
              {answer.summary ? <p className="m-0">{answer.summary}</p> : null}
              <EvidenceList evidence={answer.evidence} label="Source records" />
              {answer.has_more ? (
                <p className="m-0 text-muted-foreground">
                  More records may be available. Narrow your question to see fewer results.
                </p>
              ) : null}
            </>
          )}
        </div>
      </article>
    </>
  );
}

/**
 * Conversations are stored on the server: reopening one shows its stored answers
 * and asks nothing again. While impersonating, the history is read-only and new
 * questions go into one unsaved conversation.
 */
function Chat({ company, scope, readOnly }: { company: string | null; scope: string | null; readOnly: boolean }) {
  const { api, csrfToken } = useSession();
  const [conversations, setConversations] = useState<AssistantConversation[]>([]);
  const [threads, setThreads] = useState<Record<string, Turn[]>>({});
  const [activeId, setActiveId] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [notice, setNotice] = useState("");
  const [editing, setEditing] = useState<"rename" | "delete" | null>(null);
  const [titleDraft, setTitleDraft] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [question, setQuestion] = useState("");
  const historyId = useId();
  const questionId = useId();
  const titleId = useId();
  const historyToggle = useRef<HTMLButtonElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const latestReply = useRef<HTMLElement>(null);
  const composer = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  const active = conversations.find(({ id }) => id === activeId);
  const turns = activeId ? threads[activeId] : undefined;
  const waiting = Boolean(turns?.some((turn) => !turn.answer));
  const lastAnswer = turns?.at(-1)?.answer;

  /**
   * Stores each tab-only conversation on the server once (its questions are asked
   * again so their answers are stored), oldest first, then removes the tab copy.
   * Anything not yet started when a request fails stays for the next visit.
   */
  async function moveLegacyHistory(companyId: string, key: string) {
    const storageKey = legacyHistoryKey(key);
    const pending = [...restoreChatHistory(storageKey).threads].reverse();
    while (pending.length) {
      const thread = pending[0]!;
      try {
        const sample = exampleQuestions.find(({ id }) => id === thread.id);
        const created = await api.createAssistantConversation(companyId, csrfToken(), sample?.title);
        pending.shift();
        for (const asked of thread.questions) await api.postAssistantMessage(companyId, created.id, asked, csrfToken());
      } catch {
        break;
      }
    }
    try {
      if (pending.length)
        window.sessionStorage.setItem(storageKey, JSON.stringify({ activeId: null, threads: pending.reverse() }));
      else window.sessionStorage.removeItem(storageKey);
    } catch {
      // Browser storage is optional.
    }
  }

  useEffect(() => {
    if (editing === "rename") titleInput.current?.focus();
  }, [editing]);

  // History: move any tab-only history from before conversations were stored, then list.
  useEffect(() => {
    if (!company || !scope) return;
    let current = true;
    void (async () => {
      if (!readOnly) await moveLegacyHistory(company, scope);
      try {
        const directory = await api.listAssistantConversations(company);
        if (current) setConversations(directory.items);
      } catch {
        if (current) setNotice("Conversation history couldn’t be loaded.");
      }
    })();
    return () => {
      current = false;
    };
    // moveLegacyHistory only reads the props listed here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, company, scope, readOnly]);

  useLayoutEffect(() => {
    const log = transcript.current;
    if (log) log.scrollTop = log.scrollHeight;
  }, [activeId, opening]);
  useLayoutEffect(() => {
    const reply = latestReply.current;
    const log = reply?.parentElement;
    if (!lastAnswer || !reply || !log) return;
    const logBounds = log.getBoundingClientRect();
    const replyBounds = reply.getBoundingClientRect();
    if (replyBounds.bottom > logBounds.bottom)
      log.scrollTop += Math.min(replyBounds.top - logBounds.top, replyBounds.bottom - logBounds.bottom);
  }, [lastAnswer]);

  function settle(id: string, turn: Turn, answer: AssistantAnswer | Failure) {
    setThreads((current) => ({
      ...current,
      [id]: (current[id] ?? []).map((entry) => (entry === turn ? { ...entry, answer } : entry)),
    }));
  }

  function openConversation(id: string | null) {
    setActiveId(id);
    setEditing(null);
    setNotice("");
    setHistoryOpen(false);
    setQuestion("");
    if (id && company && id !== unsaved && !threads[id]) {
      setOpening(true);
      api
        .getAssistantConversation(company, id)
        .then((detail) => setThreads((current) => ({ ...current, [id]: turnsFromMessages(detail.messages) })))
        .catch(() => setNotice("This conversation couldn’t be opened. Please try again."))
        .finally(() => setOpening(false));
    }
    if (!id) input.current?.focus();
    else if (historyToggle.current?.getClientRects().length) historyToggle.current.focus();
  }

  function handleHistoryKey(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === "Escape" && historyToggle.current?.getClientRects().length) {
      setHistoryOpen(false);
      historyToggle.current.focus();
    }
  }

  function submitQuestion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void sendQuestion(question);
  }

  async function sendQuestion(value: string, title?: string) {
    const prompt = value.trim();
    if (!company || !prompt || prompt.length > assistantQuestionLimit || waiting) return;
    setQuestion("");
    setNotice("");
    input.current?.focus();
    const turn: Turn = { question: prompt };

    if (readOnly) {
      const before = (activeId === unsaved && threads[unsaved]) || [];
      setActiveId(unsaved);
      setThreads((current) => ({ ...current, [unsaved]: [...before, turn] }));
      try {
        const answer = await api.askAssistant({
          company_id: company,
          question: prompt,
          ...assistantFollowUpContext(before),
        });
        settle(unsaved, turn, assistantAnswerSchema.parse(answer));
      } catch (error) {
        settle(unsaved, turn, failureOf(error));
      }
      return;
    }

    let id = activeId;
    if (!id) {
      try {
        const created = await api.createAssistantConversation(company, csrfToken(), title);
        id = created.id;
        setConversations((current) => [created, ...current]);
        setActiveId(created.id);
      } catch {
        setNotice("The conversation couldn’t be started. Please try again.");
        return;
      }
    }
    const target = id;
    setThreads((current) => ({ ...current, [target]: [...(current[target] ?? []), turn] }));
    try {
      const stored = await api.postAssistantMessage(company, target, prompt, csrfToken());
      const [, reply] = stored.messages;
      settle(target, turn, reply.role === "assistant" ? reply.answer : "error");
      setConversations((current) => [stored.conversation, ...current.filter((entry) => entry.id !== target)]);
    } catch (error) {
      settle(target, turn, failureOf(error));
    }
  }

  /** Confirms or cancels the request shown in a turn, then shows it as the server left it. */
  async function decide(turn: Turn, action: AssistantAction, decision: Decision) {
    if (!company || !activeId || activeId === unsaved) return;
    const id = activeId;
    setNotice("");
    try {
      const call = decision === "confirm" ? api.confirmAssistantAction : api.cancelAssistantAction;
      const updated = await call.call(api, company, action.id, action.version, csrfToken());
      settle(id, turn, { status: "action", action: updated });
    } catch {
      setNotice(
        decision === "confirm"
          ? "The request couldn’t be confirmed. Please try again."
          : "The request couldn’t be cancelled. Please try again.",
      );
    }
  }

  function retry(turn: Turn) {
    if (!activeId) return;
    const id = activeId;
    setThreads((current) => ({ ...current, [id]: (current[id] ?? []).filter((entry) => entry !== turn) }));
    // The failed question was never stored, so it is simply asked again.
    void Promise.resolve().then(() => sendQuestion(turn.question));
  }

  async function rename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const title = titleDraft.trim();
    if (!company || !active || !title) return;
    try {
      const updated = await api.updateAssistantConversation(company, active.id, { title }, csrfToken());
      setConversations((current) => current.map((entry) => (entry.id === updated.id ? updated : entry)));
      setEditing(null);
    } catch {
      setNotice("The new name couldn’t be saved. Please try again.");
    }
  }

  async function remove() {
    if (!company || !active) return;
    try {
      await api.deleteAssistantConversation(company, active.id, csrfToken());
      setConversations((current) => current.filter((entry) => entry.id !== active.id));
      setThreads((current) => Object.fromEntries(Object.entries(current).filter(([id]) => id !== active.id)));
      setEditing(null);
      setActiveId(null);
    } catch {
      setNotice("The conversation couldn’t be deleted. Please try again.");
    }
  }

  const title =
    activeId === unsaved
      ? "Unsaved conversation"
      : activeId && !active
        ? "New conversation"
        : conversationTitle(active);

  return (
    <div className="@container mx-auto w-full max-w-[1024px]">
      <section
        aria-label="Nexora AI Assistant"
        className="isolate grid min-h-[530px] min-w-0 grid-cols-[minmax(196px,24%)_minmax(0,1fr)] grid-rows-[auto_1fr] overflow-clip rounded-2xl border border-border bg-background font-sans text-body leading-[1.55] text-foreground @max-[580px]:min-h-0 @max-[580px]:grid-cols-1 @max-[580px]:grid-rows-[auto_auto_1fr]"
      >
        <header className="col-start-2 row-start-1 flex min-h-[76px] items-center justify-between gap-4 border-b border-border bg-card px-6 py-[13px] @max-[580px]:col-start-1 @max-[580px]:min-h-[67px] @max-[580px]:px-[15px]">
          <div className="min-w-0 wrap-anywhere">
            <h1 className="m-0 text-xl leading-tight font-semibold">AI Assistant</h1>
            {editing === "rename" ? (
              <form className="mt-1 flex flex-wrap items-center gap-2" onSubmit={rename}>
                <label htmlFor={titleId} className="sr-only">
                  Conversation name
                </label>
                <Input
                  id={titleId}
                  value={titleDraft}
                  maxLength={assistantConversationTitleLimit}
                  className="h-9 w-56 max-w-full"
                  ref={titleInput}
                  onChange={(event) => setTitleDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") setEditing(null);
                  }}
                />
                <Button size="sm" type="submit" disabled={!titleDraft.trim()}>
                  Save
                </Button>
                <Button size="sm" variant="outline" type="button" onClick={() => setEditing(null)}>
                  Cancel
                </Button>
              </form>
            ) : editing === "delete" ? (
              <div className="mt-1 flex flex-wrap items-center gap-2" role="group" aria-label="Delete conversation">
                <p className="m-0 text-xs text-muted-foreground">Delete this conversation and its answers?</p>
                <Button size="sm" variant="destructive" type="button" onClick={() => void remove()}>
                  Delete
                </Button>
                <Button size="sm" variant="outline" type="button" onClick={() => setEditing(null)}>
                  Cancel
                </Button>
              </div>
            ) : (
              <p className="m-0 mt-1 text-xs leading-[1.55] text-muted-foreground">
                {title}
                {readOnly ? " · Answers aren’t saved while impersonating." : null}
              </p>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {active && !readOnly && !editing ? (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  type="button"
                  onClick={() => {
                    setTitleDraft(active.title ?? "");
                    setEditing("rename");
                  }}
                >
                  Rename
                </Button>
                <Button size="sm" variant="outline" type="button" onClick={() => setEditing("delete")}>
                  Delete
                </Button>
              </>
            ) : null}
            <Button
              ref={historyToggle}
              type="button"
              variant="outline"
              aria-controls={historyId}
              aria-expanded={historyOpen}
              className="hidden h-11 border-(--nx-border-strong) px-3 @max-[580px]:inline-flex"
              onClick={() => setHistoryOpen((open) => !open)}
              onKeyDown={handleHistoryKey}
            >
              History
            </Button>
          </div>
        </header>

        <aside
          id={historyId}
          aria-label="Conversation history"
          className={cn(
            "col-start-1 row-span-2 row-start-1 min-w-0 bg-(--nx-sidebar) px-3.5 py-[23px] text-(--nx-sidebar-text) @max-[580px]:row-span-1 @max-[580px]:row-start-2 @max-[580px]:px-[15px] @max-[580px]:py-[13px]",
            !historyOpen && "@max-[580px]:hidden",
          )}
        >
          <div className="mx-[7px] mb-[25px] flex min-h-7 items-center gap-[9px] text-base tracking-tight @max-[580px]:hidden">
            <NexoraMark className="size-[23px] shrink-0 text-(--nx-sidebar-accent)" />
            <strong className="font-semibold">{application.name}</strong>
          </div>
          <Button
            type="button"
            variant="outline"
            className="h-11 w-full gap-2 rounded-[9px] border-(--nx-sidebar-line) bg-(--nx-sidebar-hover)! px-2.5 text-(--nx-sidebar-text)! hover:border-(--nx-sidebar-accent)! focus-visible:outline-2! focus-visible:outline-(--nx-sidebar-accent)!"
            onClick={() => openConversation(null)}
            onKeyDown={handleHistoryKey}
          >
            <Plus className="size-[17px] text-(--nx-sidebar-accent)" aria-hidden="true" />
            New chat
          </Button>
          <h2 className="mx-2.5 mt-[23px] mb-2 text-xs leading-[1.55] font-semibold text-(--nx-sidebar-muted) @max-[580px]:mt-[13px]">
            History
          </h2>
          <nav aria-label="Previous conversations" className="max-h-96 overflow-y-auto p-0.5">
            <ul className="m-0 grid list-none gap-[3px] p-0">
              {conversations.map((conversation) => (
                <li key={conversation.id}>
                  <Button
                    type="button"
                    variant="ghost"
                    aria-current={conversation.id === activeId ? true : undefined}
                    className="group/history h-auto min-h-11 w-full justify-start gap-[9px] rounded-md px-2.5 py-2 text-start text-label leading-[1.55] font-normal whitespace-normal text-(--nx-sidebar-text)! hover:bg-(--nx-sidebar-hover)! focus-visible:outline-2! focus-visible:outline-(--nx-sidebar-accent)! aria-[current=true]:bg-[color-mix(in_srgb,var(--nx-sidebar-accent)_16%,var(--nx-sidebar))]! aria-[current=true]:font-semibold aria-[current=true]:shadow-[inset_2px_0_var(--nx-sidebar-accent)]"
                    onClick={() => openConversation(conversation.id)}
                    onKeyDown={handleHistoryKey}
                  >
                    <MessageSquare
                      className="size-[13px] text-(--nx-sidebar-muted) group-aria-[current=true]/history:text-(--nx-sidebar-accent)"
                      aria-hidden="true"
                    />
                    <span className="min-w-0 wrap-anywhere">{conversationTitle(conversation)}</span>
                  </Button>
                </li>
              ))}
            </ul>
          </nav>
        </aside>

        <div className="col-start-2 row-start-2 mx-auto flex w-full max-w-[692px] min-w-0 flex-col gap-[27px] px-[26px] pt-[30px] pb-[23px] @max-[580px]:col-start-1 @max-[580px]:row-start-3 @max-[580px]:min-h-[399px] @max-[580px]:gap-[23px] @max-[580px]:px-3.5 @max-[580px]:pt-5 @max-[580px]:pb-3.5">
          <div
            ref={transcript}
            role="log"
            aria-label="Chat messages"
            aria-live="polite"
            aria-relevant="additions text"
            className="flex max-h-[min(30rem,62dvh)] min-w-0 flex-1 flex-col gap-6 overflow-y-auto overscroll-contain @max-[580px]:gap-5"
          >
            {activeId && company ? (
              opening && !turns ? (
                <p className="m-0 text-muted-foreground">Loading conversation…</p>
              ) : (
                (turns ?? []).map((turn, index) => (
                  <TurnView
                    key={index}
                    turn={turn}
                    latest={index === (turns?.length ?? 0) - 1 ? latestReply : undefined}
                    interactive={!readOnly && !waiting && index === (turns?.length ?? 0) - 1}
                    onRetry={() => retry(turn)}
                    onAsk={(suggestion) => void sendQuestion(suggestion)}
                    onDecide={(action, decision) => decide(turn, action, decision)}
                  />
                ))
              )
            ) : (
              <div className="grid min-h-[210px] flex-1 content-center justify-items-center gap-[9px] text-center">
                <AssistantAvatar />
                <h2 className="m-0 text-xl font-semibold">What can I help you with?</h2>
                {company ? (
                  <>
                    <p className="m-0 text-muted-foreground">
                      Ask for a record, a count, or a filtered list. For a specific record, use its code or exact name.
                    </p>
                    <div className="flex flex-wrap justify-center gap-2" aria-label="Example questions">
                      {exampleQuestions.map((example) => (
                        <Button
                          key={example.id}
                          variant="outline"
                          type="button"
                          className="min-h-11"
                          onClick={() => void sendQuestion(example.question, example.title)}
                        >
                          {example.title}
                        </Button>
                      ))}
                    </div>
                  </>
                ) : (
                  <p className="m-0 text-muted-foreground">Sign in and choose a company to ask about its records.</p>
                )}
              </div>
            )}
          </div>
          <div className="grid gap-2">
            <form
              ref={composer}
              className="flex items-end gap-[9px] rounded-xl border border-(--nx-border-strong) bg-card p-[7px] focus-within:border-brand"
              onSubmit={submitQuestion}
            >
              <label htmlFor={questionId} className="sr-only">
                Message Nexora
              </label>
              <Textarea
                ref={input}
                id={questionId}
                rows={1}
                maxLength={assistantQuestionLimit}
                disabled={!company}
                placeholder="Message Nexora"
                value={question}
                className="max-h-32 min-h-[42px] w-0 min-w-0 flex-1 resize-none overflow-y-auto rounded-sm border-0 bg-transparent! px-2 py-2.5 text-body! leading-[1.55] @max-[580px]:text-base!"
                onChange={(event) => setQuestion(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    composer.current?.requestSubmit();
                  }
                }}
              />
              <Button
                type="submit"
                disabled={!company || !question.trim() || waiting}
                className="h-[42px] gap-1.5 rounded-md bg-(--nx-sidebar-accent)! px-[13px] hover:bg-[color-mix(in_srgb,var(--nx-sidebar-accent)_90%,var(--nx-action-text))]! disabled:bg-accent! disabled:text-muted-foreground! disabled:opacity-100 @max-[580px]:h-11"
              >
                Send
                <ArrowUp className="size-[17px]" aria-hidden="true" />
              </Button>
            </form>
            {notice ? (
              <p role="status" className="m-0 text-xs text-muted-foreground">
                {notice}
              </p>
            ) : null}
          </div>
        </div>
      </section>
    </div>
  );
}

export function NexoraAiChat() {
  const { activeCompany, session } = useSession();
  const scope =
    session && activeCompany ? JSON.stringify([session.tenant_id, activeCompany.id, session.user.id]) : null;
  const impersonationId = session?.impersonation?.request_id;
  return (
    <Chat
      key={JSON.stringify([scope, impersonationId, session?.user.permissions])}
      company={activeCompany?.id ?? null}
      scope={scope}
      readOnly={Boolean(impersonationId)}
    />
  );
}
