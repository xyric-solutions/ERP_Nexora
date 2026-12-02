"use client";

import { ArrowUp, ArrowUpRight, MessageSquare, Plus } from "lucide-react";
import {
  assistantAnswerSchema,
  assistantContextLimit,
  assistantQuestionLimit,
  type AssistantAnswer,
  type AssistantQuestion,
} from "@nexora/contracts";
import { cn } from "cn";
import {
  Fragment,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api/generated";
import { Textarea } from "@/components/ui/textarea";
import { useSession } from "@/lib/session/session-provider";
import { application } from "@/shared/constants/application";
import { NexoraMark } from "@/shared/ui/nexora-mark";
import {
  chatThreadTitle,
  evidenceHref,
  exampleQuestions,
  restoreChatHistory,
  type ChatHistory,
} from "../model/nexora-ai-chat";

/** A question that got no answer: the request failed, or the user hit the question limit (HTTP 429). */
type Failure = "error" | "rate-limited";

function AssistantAvatar() {
  return (
    <span className="grid size-8 shrink-0 place-items-center rounded-[9px] border border-(--nx-brand-line) bg-accent text-brand-strong">
      <NexoraMark className="size-4" />
    </span>
  );
}

function Conversation({
  company,
  questions,
  onAsk,
}: {
  company: string;
  questions: string[];
  onAsk: (question: string) => void;
}) {
  const { api } = useSession();
  const [answers, setAnswers] = useState<Array<AssistantAnswer | Failure | undefined>>([]);
  const next = questions.findIndex((_, index) => !answers[index]);
  const prompt = questions[next];
  const latestReply = useRef<HTMLElement>(null);
  const lastAnswer = answers[questions.length - 1];
  useLayoutEffect(() => {
    const reply = latestReply.current;
    const log = reply?.parentElement;
    if (!lastAnswer || !reply || !log) return;
    const logBounds = log.getBoundingClientRect();
    const replyBounds = reply.getBoundingClientRect();
    if (replyBounds.bottom > logBounds.bottom) {
      log.scrollTop += Math.min(replyBounds.top - logBounds.top, replyBounds.bottom - logBounds.bottom);
    }
  }, [lastAnswer]);
  const prior: string[] = [];
  for (let index = next - 1; index >= 0 && prior.length < assistantContextLimit; index--) {
    const answer = answers[index];
    if (!answer || typeof answer === "string" || answer.status !== "answered") break;
    prior.unshift(questions[index]);
  }
  const previous = answers[next - 1];
  const verified =
    previous && typeof previous !== "string" && previous.status === "answered" && previous.evidence.length === 1
      ? previous.evidence[0]
      : undefined;
  const priorKey = JSON.stringify(
    verified
      ? {
          prior_questions: prior,
          prior_record: { source: verified.source, record_id: verified.record_id },
        }
      : {},
  );

  useEffect(() => {
    if (next < 0 || !prompt) return;
    let active = true;
    function store(answer: AssistantAnswer | Failure) {
      if (!active) return;
      setAnswers((current) => Object.assign(current.slice(), { [next]: answer }));
    }
    const context: Pick<AssistantQuestion, "prior_questions" | "prior_record"> = JSON.parse(priorKey);
    api
      .askAssistant({
        company_id: company,
        question: prompt,
        ...context,
      })
      .then((response) => store(assistantAnswerSchema.parse(response)))
      .catch((error: unknown) => store(error instanceof ApiError && error.status === 429 ? "rate-limited" : "error"));
    return () => {
      active = false;
    };
  }, [api, company, next, priorKey, prompt]);

  return questions.map((prompt, index) => {
    const answer = answers[index];
    return (
      <Fragment key={index}>
        <p className="m-0 max-w-[min(90%,470px)] shrink-0 self-end rounded-xl rounded-br border border-(--nx-brand-line) bg-accent px-3.5 py-[11px] wrap-anywhere whitespace-pre-wrap">
          <span className="sr-only">You: </span>
          {prompt}
        </p>
        <article
          ref={index === questions.length - 1 ? latestReply : undefined}
          className="grid shrink-0 grid-cols-[32px_minmax(0,1fr)] items-start gap-[11px]"
        >
          <AssistantAvatar />
          <div className="grid gap-[9px] pt-1 wrap-anywhere">
            <strong className="text-label font-semibold">Nexora Assistant</strong>
            {!answer ? (
              <p className="m-0 text-muted-foreground">Checking Nexora records…</p>
            ) : typeof answer === "string" ? (
              <div className="flex flex-wrap items-center gap-2">
                <p className="m-0 text-muted-foreground">
                  {answer === "rate-limited"
                    ? "You\u2019ve asked a lot of questions in the last minute. Please wait a moment, then retry."
                    : "The assistant couldn\u2019t check Nexora records. Please retry."}
                </p>
                <Button
                  size="sm"
                  variant="outline"
                  type="button"
                  onClick={() =>
                    setAnswers((current) => current.map((entry, turn) => (turn === index ? undefined : entry)))
                  }
                >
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
            ) : answer.status !== "answered" ? (
              <p className="m-0">{answer.message}</p>
            ) : (
              <>
                {answer.summary ? <p className="m-0">{answer.summary}</p> : null}
                <ul aria-label="Source records" className="m-0 grid list-none gap-1 p-0.5">
                  {answer.evidence.map((entry) => (
                    <li key={`${entry.source}:${entry.record_id}`}>
                      <a
                        href={evidenceHref(entry)}
                        className="group flex min-h-11 items-start justify-between gap-2 rounded-md border border-border bg-card px-2.5 py-2 text-foreground hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
                      >
                        <span className="min-w-0">
                          <strong className="block text-brand-strong underline underline-offset-2">
                            {entry.label}
                          </strong>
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
                {answer.has_more ? (
                  <p className="m-0 text-muted-foreground">
                    More records may be available. Narrow your question to see fewer results.
                  </p>
                ) : null}
              </>
            )}
          </div>
        </article>
      </Fragment>
    );
  });
}

function Chat({ company, storageKey }: { company: string | null; storageKey: string | null }) {
  const [history, setHistory] = useState(() => restoreChatHistory(storageKey));
  const [historyOpen, setHistoryOpen] = useState(false);
  const [question, setQuestion] = useState("");
  const [storageFailed, setStorageFailed] = useState(false);
  const historyId = useId();
  const questionId = useId();
  const historyToggle = useRef<HTMLButtonElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const activeThread = history.threads.find(({ id }) => id === history.activeId);

  useLayoutEffect(() => {
    const log = transcript.current;
    if (log) log.scrollTop = log.scrollHeight;
  }, [activeThread]);

  function updateHistory(next: ChatHistory) {
    setHistory(next);
    if (!storageKey) return;
    try {
      window.sessionStorage.setItem(storageKey, JSON.stringify(next));
      setStorageFailed(false);
    } catch {
      setStorageFailed(true);
    }
  }

  function openConversation(id: string | null) {
    updateHistory({ ...history, activeId: id });
    setHistoryOpen(false);
    setQuestion("");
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
    sendQuestion(question);
  }

  function sendQuestion(value: string) {
    const prompt = value.trim();
    if (!company || !prompt || prompt.length > assistantQuestionLimit) return;

    if (activeThread) {
      const updatedThread = { ...activeThread, questions: [...activeThread.questions, prompt] };
      updateHistory({
        activeId: activeThread.id,
        threads: history.threads.map((thread) => (thread.id === activeThread.id ? updatedThread : thread)),
      });
    } else {
      const id = crypto.randomUUID();
      updateHistory({ activeId: id, threads: [{ id, questions: [prompt] }, ...history.threads] });
    }
    setQuestion("");
    input.current?.focus();
  }

  return (
    <div className="@container mx-auto w-full max-w-[1024px]">
      <section
        aria-label="Nexora AI Assistant"
        className="isolate grid min-h-[530px] min-w-0 grid-cols-[minmax(196px,24%)_minmax(0,1fr)] grid-rows-[auto_1fr] overflow-clip rounded-2xl border border-border bg-background font-sans text-body leading-[1.55] text-foreground @max-[580px]:min-h-0 @max-[580px]:grid-cols-1 @max-[580px]:grid-rows-[auto_auto_1fr]"
      >
        <header className="col-start-2 row-start-1 flex min-h-[76px] items-center justify-between gap-4 border-b border-border bg-card px-6 py-[13px] @max-[580px]:col-start-1 @max-[580px]:min-h-[67px] @max-[580px]:px-[15px]">
          <div className="min-w-0 wrap-anywhere">
            <h1 className="m-0 text-xl leading-tight font-semibold">AI Assistant</h1>
            <p className="m-0 mt-1 text-xs leading-[1.55] text-muted-foreground">{chatThreadTitle(activeThread)}</p>
          </div>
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
              {history.threads.map((thread) => (
                <li key={thread.id}>
                  <Button
                    type="button"
                    variant="ghost"
                    aria-current={thread.id === history.activeId ? true : undefined}
                    className="group/history h-auto min-h-11 w-full justify-start gap-[9px] rounded-md px-2.5 py-2 text-start text-label leading-[1.55] font-normal whitespace-normal text-(--nx-sidebar-text)! hover:bg-(--nx-sidebar-hover)! focus-visible:outline-2! focus-visible:outline-(--nx-sidebar-accent)! aria-[current=true]:bg-[color-mix(in_srgb,var(--nx-sidebar-accent)_16%,var(--nx-sidebar))]! aria-[current=true]:font-semibold aria-[current=true]:shadow-[inset_2px_0_var(--nx-sidebar-accent)]"
                    onClick={() => openConversation(thread.id)}
                    onKeyDown={handleHistoryKey}
                  >
                    <MessageSquare
                      className="size-[13px] text-(--nx-sidebar-muted) group-aria-[current=true]/history:text-(--nx-sidebar-accent)"
                      aria-hidden="true"
                    />
                    <span className="min-w-0 wrap-anywhere">{chatThreadTitle(thread)}</span>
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
            {activeThread && company ? (
              <Conversation
                key={activeThread.id}
                company={company}
                questions={activeThread.questions}
                onAsk={sendQuestion}
              />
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
                          onClick={() => sendQuestion(example.question)}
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
                disabled={!company || !question.trim()}
                className="h-[42px] gap-1.5 rounded-md bg-(--nx-sidebar-accent)! px-[13px] hover:bg-[color-mix(in_srgb,var(--nx-sidebar-accent)_90%,var(--nx-action-text))]! disabled:bg-accent! disabled:text-muted-foreground! disabled:opacity-100 @max-[580px]:h-11"
              >
                Send
                <ArrowUp className="size-[17px]" aria-hidden="true" />
              </Button>
            </form>
            {storageFailed ? (
              <p role="status" className="m-0 text-xs text-muted-foreground">
                Conversation history couldn’t be saved in this tab.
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
  const storageKey = scope && !impersonationId ? `nexora-ai-chat-v1:${scope}` : null;
  return (
    <Chat
      key={JSON.stringify([scope, impersonationId, session?.user.permissions])}
      company={activeCompany?.id ?? null}
      storageKey={storageKey}
    />
  );
}
