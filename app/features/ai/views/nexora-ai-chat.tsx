"use client";

import { ArrowUp, ArrowUpRight, CircleAlert, CircleCheck, MessageSquare, Plus, Trash2 } from "lucide-react";
import {
  assistantAnswerSchema,
  assistantConversationRetentionDays,
  assistantConversationTitleLimit,
  assistantFollowUpContext,
  assistantQuestionLimit,
  type AssistantAction,
  type AssistantActionEditResult,
  type AssistantActionForm,
  type AssistantAnswer,
  type AssistantConversation,
  type AssistantEvidence,
  type AssistantTable,
} from "@nexora/contracts";
import { cn } from "cn";
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { ApiError } from "@/lib/api/generated";
import { useSession } from "@/lib/session/session-provider";
import { application } from "@/shared/constants/application";
import { NexoraMark } from "@/shared/ui/nexora-mark";
import {
  conversationTitle,
  evidenceHref,
  helpHref,
  exampleQuestions,
  failureFrom,
  isFailure,
  legacyHistoryKey,
  restoreChatHistory,
  turnsFromMessages,
  type Failure,
  type Turn,
} from "../model/nexora-ai-chat";

/** The unsaved conversation used while impersonating (answers are not stored then). */
const unsaved = "unsaved";

const chatContentWidth = "mx-auto w-full max-w-[58rem] px-3 @min-[44rem]:px-5 @min-[72rem]:px-6";

/**
 * Plain text from help and advice, shown as paragraphs and numbered or bulleted
 * lists ("1. Open Sales > Invoices"); nothing in it is treated as markup.
 */
function RichText({ text }: { text: string }) {
  const lines = text
    .replace(/\s+(?=\d{1,2}[.)]\s)/g, (space, offset: number, whole: string) =>
      /[.:!?]$/.test(whole.slice(0, offset).trimEnd()) ? "\n" : space,
    )
    .split(/\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const blocks: { kind: "p" | "ol" | "ul"; items: string[] }[] = [];
  for (const line of lines) {
    const kind = /^\d{1,2}[.)]\s/.test(line) ? "ol" : /^[-•*]\s/.test(line) ? "ul" : "p";
    const item = kind === "p" ? line : line.replace(/^(?:\d{1,2}[.)]|[-•*])\s+/, "");
    const last = blocks.at(-1);
    if (kind !== "p" && last?.kind === kind) last.items.push(item);
    else blocks.push({ kind, items: [item] });
  }
  return (
    <div className="grid gap-2">
      {blocks.map((block, index) =>
        block.kind === "p" ? (
          <p key={index} className="m-0">
            {block.items[0]}
          </p>
        ) : block.kind === "ol" ? (
          <ol key={index} className="m-0 grid list-decimal gap-1 ps-5">
            {block.items.map((item, position) => (
              <li key={position}>{item}</li>
            ))}
          </ol>
        ) : (
          <ul key={index} className="m-0 grid list-disc gap-1 ps-5">
            {block.items.map((item, position) => (
              <li key={position}>{item}</li>
            ))}
          </ul>
        ),
      )}
    </div>
  );
}

/** A request that got no answer: what happened, and what the user can do next. */
function FailureCard({
  failure,
  onRetry,
  onNewChat,
}: {
  failure: Failure;
  onRetry: () => void;
  onNewChat: () => void;
}) {
  return (
    <div className="grid gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3">
      <p className="m-0 flex items-start gap-2">
        <CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
        <span>{failure.message}</span>
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {failure.retry ? (
          <Button size="sm" variant="outline" type="button" onClick={onRetry}>
            Retry
          </Button>
        ) : null}
        {failure.kind === "conversation-full" ? (
          <Button size="sm" variant="outline" type="button" onClick={onNewChat}>
            New chat
          </Button>
        ) : null}
        {failure.kind === "session" ? (
          <a className="text-brand-strong underline underline-offset-2" href="/login">
            Sign in
          </a>
        ) : null}
        {failure.reference ? (
          <span className="text-xs text-muted-foreground">Reference: {failure.reference}</span>
        ) : null}
      </div>
    </div>
  );
}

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

/** Grouped figures: the first column names the group, the others are numbers. */
function TotalsTable({ table }: { table: AssistantTable }) {
  return (
    <div className="overflow-x-auto rounded-md border border-border bg-card">
      <table className="w-full border-collapse text-xs">
        <caption className="px-2.5 pt-2 pb-1 text-start font-semibold">{table.caption}</caption>
        <thead>
          <tr className="border-b border-border">
            {table.columns.map((column, index) => (
              <th
                key={column}
                scope="col"
                className={`px-2.5 py-1 font-medium whitespace-nowrap wrap-normal text-muted-foreground ${index ? "text-end" : "text-start"}`}
              >
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, rowIndex) => (
            <tr key={rowIndex} className="border-t border-border first:border-t-0">
              {row.map((cell, index) =>
                index ? (
                  <td key={index} className="px-2.5 py-1 text-end whitespace-pre-line tabular-nums">
                    {cell}
                  </td>
                ) : (
                  <th key={index} scope="row" className="px-2.5 py-1 text-start font-normal wrap-normal">
                    {cell}
                  </th>
                ),
              )}
            </tr>
          ))}
        </tbody>
        {table.total ? (
          <tfoot>
            <tr className="border-t-2 border-border font-semibold">
              {table.total.map((cell, index) =>
                index ? (
                  <td key={index} className="px-2.5 py-1 text-end whitespace-pre-line tabular-nums">
                    {cell}
                  </td>
                ) : (
                  <th key={index} scope="row" className="px-2.5 py-1 text-start wrap-normal">
                    {cell}
                  </th>
                ),
              )}
            </tr>
          </tfoot>
        ) : null}
      </table>
    </div>
  );
}

type Decision = "confirm" | "cancel";
type EditError = AssistantActionEditResult["errors"][number];
/** Opens the edit form: the form, or why the request can't be edited now. */
type OpenEdit = () => Promise<AssistantActionForm | string>;
/** Saves edited details: the errors of details not accepted (none when saved). */
type SaveEdit = (version: number, values: Record<string, string>) => Promise<EditError[]>;

const controlClass = "h-9 text-xs md:text-xs";

/**
 * The details of a request awaiting confirmation, edited by hand. Only changed details
 * are sent; the server checks each as it would the same answer in chat, and changes
 * nothing unless all are accepted.
 */
function ActionEditForm({
  form,
  onSave,
  onDiscard,
}: {
  form: AssistantActionForm;
  onSave: SaveEdit;
  onDiscard: () => void;
}) {
  const [drafts, setDrafts] = useState(() => Object.fromEntries(form.fields.map((field) => [field.key, field.text])));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const prefix = useId();
  const first = useRef<HTMLInputElement & HTMLSelectElement>(null);
  useEffect(() => first.current?.focus(), []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const changed = Object.fromEntries(
      form.fields.filter((field) => drafts[field.key] !== field.text).map((field) => [field.key, drafts[field.key]!]),
    );
    if (!Object.keys(changed).length) return onDiscard();
    setSaving(true);
    try {
      const rejected = await onSave(form.version, changed);
      setErrors(Object.fromEntries(rejected.flatMap((error) => (error.field ? [[error.field, error.message]] : []))));
      const firstError = rejected.find((error) => error.field);
      if (firstError) document.getElementById(`${prefix}-${firstError.field}`)?.focus();
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="grid gap-3" aria-label="Edit details" noValidate onSubmit={(event) => void save(event)}>
      <div className="grid gap-2">
        {form.fields.map((field, index) => {
          const id = `${prefix}-${field.key}`;
          const error = errors[field.key];
          const describedBy = error ? `${id}-error` : undefined;
          const value = drafts[field.key] ?? "";
          const change = (text: string) => setDrafts((current) => ({ ...current, [field.key]: text }));
          const common = {
            id,
            ref: index === 0 ? first : undefined,
            "aria-invalid": error ? true : undefined,
            "aria-describedby": describedBy,
            "aria-required": field.required || undefined,
            disabled: saving,
          };
          const select = field.input === "choice" && !field.open && field.options?.length;
          const options = field.options ?? [];
          return (
            <div key={field.key} className="contents">
              {field.group && field.group !== form.fields[index - 1]?.group ? (
                <p className="m-0 mt-1 text-xs font-semibold">{field.group}</p>
              ) : null}
              <div className="grid gap-1 @min-[640px]:grid-cols-[minmax(7rem,34%)_minmax(0,1fr)] @min-[640px]:items-start @min-[640px]:gap-3">
                <Label htmlFor={id} className="text-xs font-normal text-muted-foreground @min-[640px]:min-h-9">
                  {field.group ? <span className="sr-only">{field.group} </span> : null}
                  {field.label}
                  {field.required ? <span aria-hidden="true">*</span> : null}
                </Label>
                <div className="grid min-w-0 gap-1">
                  {select ? (
                    <NativeSelect
                      {...common}
                      value={value}
                      className={controlClass}
                      onChange={(event) => change(event.target.value)}
                    >
                      {/* An optional choice can be left empty; the current answer is always listed. */}
                      {!field.required || !value ? (
                        <option value="">{field.required ? "Choose…" : "None"}</option>
                      ) : null}
                      {[...(value && !options.includes(value) ? [value] : []), ...options].map((option) => (
                        <option key={option} value={option}>
                          {option}
                        </option>
                      ))}
                    </NativeSelect>
                  ) : (
                    <>
                      <Input
                        {...common}
                        type={field.input === "date" ? "date" : "text"}
                        inputMode={field.input === "amount" ? "decimal" : undefined}
                        list={options.length ? `${id}-options` : undefined}
                        autoComplete="off"
                        value={value}
                        className={controlClass}
                        onChange={(event) => change(event.target.value)}
                      />
                      {options.length ? (
                        <datalist id={`${id}-options`}>
                          {options.map((option) => (
                            <option key={option} value={option} />
                          ))}
                        </datalist>
                      ) : null}
                    </>
                  )}
                  {error ? (
                    <p id={describedBy} className="m-0 flex items-start gap-1.5 text-xs text-destructive">
                      <CircleAlert className="mt-px size-3.5 shrink-0" aria-hidden="true" />
                      <span>{error}</span>
                    </p>
                  ) : null}
                </div>
              </div>
            </div>
          );
        })}
      </div>
      <p className="m-0 text-xs text-muted-foreground">
        Save your changes, then confirm. You can also tell me in the chat what to change.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" type="submit" disabled={saving}>
          {saving ? "Saving changes…" : "Save changes"}
        </Button>
        <Button size="sm" variant="ghost" type="button" disabled={saving} onClick={onDiscard}>
          Discard changes
        </Button>
      </div>
    </form>
  );
}

/**
 * A request to create or change a record. The server asks for each detail and
 * saves only after Confirm; before that its details can be edited here or in the
 * chat, both changing the same pending request. Only the latest turn's card can be answered.
 */
function ActionCard({
  action,
  interactive,
  onAsk,
  onDecide,
  onOpenEdit,
  onSaveEdit,
}: {
  action: AssistantAction;
  interactive: boolean;
  onAsk: (answer: string) => void;
  onDecide: (decision: Decision) => Promise<void>;
  onOpenEdit?: OpenEdit | undefined;
  onSaveEdit?: SaveEdit | undefined;
}) {
  const [busy, setBusy] = useState<Decision | "edit" | null>(null);
  // The form and the card version it was opened from: any newer state of the request closes it.
  const [form, setForm] = useState<{ form: AssistantActionForm; from: number } | null>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  const open = action.state === "collecting" || action.state === "awaiting_confirmation";
  const live = interactive && open && !busy;
  const editing = Boolean(
    form && interactive && action.state === "awaiting_confirmation" && form.from === action.version,
  );
  useEffect(() => {
    if (!editing && refocus.current) {
      refocus.current = false;
      editButton.current?.focus();
    }
  }, [editing]);
  async function decide(decision: Decision) {
    setBusy(decision);
    try {
      await onDecide(decision);
    } finally {
      setBusy(null);
    }
  }
  async function startEditing() {
    if (!onOpenEdit) return;
    setBusy("edit");
    try {
      const opened = await onOpenEdit();
      if (typeof opened !== "string") setForm({ form: opened, from: action.version });
    } finally {
      setBusy(null);
    }
  }
  async function saveEdit(version: number, values: Record<string, string>) {
    const rejected = (await onSaveEdit?.(version, values)) ?? [];
    if (!rejected.some((error) => error.field)) {
      refocus.current = true;
      setForm(null);
    }
    return rejected;
  }
  const updating = action.summary?.some((row) => row.before !== undefined);
  return (
    // A labelled group, not a landmark: a conversation can hold several cards with the same name.
    <div
      role="group"
      aria-label={action.label}
      className={cn(
        "grid gap-2.5 rounded-lg border bg-card p-3",
        action.state === "completed"
          ? "border-(--nx-success)/50"
          : action.state === "failed"
            ? "border-destructive/50"
            : "border-border",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong className="font-semibold">{action.label}</strong>
        <span className="text-xs text-muted-foreground">
          {
            {
              collecting: "Collecting details",
              awaiting_confirmation: "Waiting for your confirmation",
              executing: "Saving",
              completed: "Done",
              failed: "Not done",
              cancelled: "Cancelled",
              expired: "Expired",
            }[action.state]
          }
        </span>
      </div>
      {editing && form ? (
        <ActionEditForm
          form={form.form}
          onSave={saveEdit}
          onDiscard={() => {
            refocus.current = true;
            setForm(null);
          }}
        />
      ) : action.summary?.length ? (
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
            {action.summary.flatMap((row, index, rows) => [
              // A heading where a new part of the record starts (such as "Record" and the step's details).
              ...(row.section && row.section !== rows[index - 1]?.section
                ? [
                    <tr key={`section-${index}`}>
                      <th
                        scope="colgroup"
                        colSpan={updating ? 3 : 2}
                        className="pt-2 pb-0.5 text-start text-[11px] font-semibold tracking-wide text-muted-foreground uppercase"
                      >
                        {row.section}
                      </th>
                    </tr>,
                  ]
                : []),
              <tr
                key={`${row.section ?? ""}:${row.field}:${index}`}
                className="border-t border-border first:border-t-0"
              >
                <th scope="row" className="py-1 pe-3 text-start font-normal wrap-normal text-muted-foreground">
                  {row.field}
                </th>
                {updating ? <td className="py-1 pe-2 text-muted-foreground line-through">{row.before}</td> : null}
                <td className="py-1 whitespace-pre-line">
                  {updating ? <span className="sr-only">changes to </span> : null}
                  {row.value}
                </td>
              </tr>,
            ])}
          </tbody>
        </table>
      ) : null}
      {action.note && open ? (
        <p className="m-0 flex items-start gap-2 text-destructive">
          <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span>
            <span className="sr-only">Not accepted: </span>
            {action.note}
          </span>
        </p>
      ) : null}
      {action.prompt && open && !editing ? <p className="m-0">{action.prompt}</p> : null}
      {action.message ? (
        <p className={cn("m-0 flex items-start gap-2", action.state === "failed" && "text-destructive")}>
          {action.state === "completed" ? (
            <CircleCheck className="mt-0.5 size-4 shrink-0 text-(--nx-success)" aria-hidden="true" />
          ) : action.state === "failed" ? (
            <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          ) : null}
          <span>{action.message}</span>
        </p>
      ) : null}
      {action.result ? (
        <div className="grid gap-2">
          <EvidenceList evidence={[action.result]} label="Saved record" />
          {action.state === "completed" ? (
            <a
              href={evidenceHref(action.result)}
              className="inline-flex min-h-9 w-fit items-center gap-1.5 rounded-md bg-(--nx-sidebar-accent) px-3 py-1.5 font-medium text-(--nx-action-text) hover:opacity-90 focus-visible:outline-2 focus-visible:outline-ring"
            >
              Open {action.result.label}
              <ArrowUpRight className="size-4 shrink-0" aria-hidden="true" />
            </a>
          ) : null}
        </div>
      ) : null}
      {interactive && action.state === "completed" && action.offers?.length ? (
        // The next steps on the saved record; each starts its own request with a summary to confirm.
        <div role="group" aria-label="Next steps" className="flex flex-wrap gap-2">
          {action.offers.map((offer) => (
            <Button key={offer.value} size="sm" variant="outline" type="button" onClick={() => onAsk(offer.value)}>
              {offer.label}
            </Button>
          ))}
        </div>
      ) : null}
      {interactive && open && !editing ? (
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
          {action.state === "collecting" && action.skip_rest ? (
            <Button size="sm" variant="outline" type="button" disabled={!live} onClick={() => onAsk("Skip the rest")}>
              Skip the rest
            </Button>
          ) : null}
          {action.state === "awaiting_confirmation" ? (
            <Button size="sm" type="button" disabled={!live} onClick={() => void decide("confirm")}>
              {busy === "confirm" ? "Saving…" : "Confirm"}
            </Button>
          ) : null}
          {action.state === "awaiting_confirmation" && onOpenEdit ? (
            <Button
              ref={editButton}
              size="sm"
              variant="outline"
              type="button"
              disabled={!live}
              onClick={() => void startEditing()}
            >
              {busy === "edit" ? "Opening…" : "Edit"}
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" type="button" disabled={!live} onClick={() => void decide("cancel")}>
            {busy === "cancel" ? "Cancelling…" : "Cancel"}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function TurnView({
  turn,
  latest,
  interactive = false,
  onRetry,
  onNewChat,
  onAsk,
  onDecide,
  onOpenEdit,
  onSaveEdit,
}: {
  turn: Turn;
  latest?: React.Ref<HTMLElement>;
  interactive?: boolean;
  onRetry: () => void;
  onNewChat: () => void;
  onAsk: (question: string) => void;
  onDecide?: (action: AssistantAction, decision: Decision) => Promise<void>;
  onOpenEdit?: (action: AssistantAction) => ReturnType<OpenEdit>;
  onSaveEdit?: (action: AssistantAction, ...edit: Parameters<SaveEdit>) => ReturnType<SaveEdit>;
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
          ) : isFailure(answer) ? (
            <FailureCard failure={answer} onRetry={onRetry} onNewChat={onNewChat} />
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
              <RichText text={answer.message} />
              {answer.choices?.length ? (
                // "Which payments do you mean?": each choice asks the question again with that meaning.
                <ul aria-label="Choose one" className="m-0 flex list-none flex-wrap gap-2 p-0">
                  {answer.choices.map((choice) => (
                    <li key={choice.value}>
                      <Button size="sm" variant="outline" type="button" onClick={() => onAsk(choice.value)}>
                        {choice.label}
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : null}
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
              onOpenEdit={onOpenEdit && (() => onOpenEdit(answer.action))}
              onSaveEdit={onSaveEdit && ((version, values) => onSaveEdit(answer.action, version, values))}
            />
          ) : answer.status === "advice" ? (
            <>
              <RichText text={answer.message} />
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
              {answer.table ? <TotalsTable table={answer.table} /> : null}
              {answer.evidence.length ? <EvidenceList evidence={answer.evidence} label="Source records" /> : null}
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
  /** The conversation in the history list whose delete is being confirmed. */
  const [removing, setRemoving] = useState<string | null>(null);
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
  const newChatButton = useRef<HTMLButtonElement>(null);
  const historyButtons = useRef(new Map<string, HTMLButtonElement>());
  const deleteButtons = useRef(new Map<string, HTMLButtonElement>());
  const keepButton = useRef<HTMLButtonElement>(null);
  /** Where the keyboard goes once the history list has re-rendered. */
  const historyFocus = useRef<{ id: string; on: "open" | "delete" } | "new chat" | "keep" | null>(null);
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

  useLayoutEffect(() => {
    const next = historyFocus.current;
    if (!next) return;
    historyFocus.current = null;
    if (next === "new chat") newChatButton.current?.focus();
    else if (next === "keep") keepButton.current?.focus();
    else (next.on === "open" ? historyButtons : deleteButtons).current.get(next.id)?.focus();
  });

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
    log?.scrollTo({ top: log.scrollHeight, behavior: "instant" });
  }, [activeId, opening]);
  useLayoutEffect(() => {
    const log = transcript.current;
    if (!log) return;
    if (waiting) {
      log.scrollTo({ top: log.scrollHeight, behavior: "instant" });
      return;
    }
    const reply = latestReply.current;
    if (!lastAnswer || !reply) return;
    const logBounds = log.getBoundingClientRect();
    const replyBounds = reply.getBoundingClientRect();
    // Leave the reader in place if they scrolled away from the pending reply.
    if (replyBounds.top >= logBounds.bottom) return;
    const offset = Math.min(replyBounds.top - logBounds.top, replyBounds.bottom - logBounds.bottom);
    if (offset > 0) log.scrollBy({ top: offset });
  }, [lastAnswer, waiting]);

  function settle(id: string, turn: Turn, answer: AssistantAnswer | Failure) {
    setThreads((current) => ({
      ...current,
      [id]: (current[id] ?? []).map((entry) => (entry === turn ? { ...entry, answer } : entry)),
    }));
  }

  function openConversation(id: string | null) {
    setActiveId(id);
    setEditing(null);
    setRemoving(null);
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
          // A failed turn has no answer to follow up on.
          ...assistantFollowUpContext(
            before.map((entry) => ({
              question: entry.question,
              answer: isFailure(entry.answer) ? undefined : entry.answer,
            })),
          ),
        });
        settle(unsaved, turn, assistantAnswerSchema.parse(answer));
      } catch (error) {
        settle(unsaved, turn, failureFrom(error));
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
      settle(target, turn, reply.role === "assistant" ? reply.answer : failureFrom(undefined));
      setConversations((current) => [stored.conversation, ...current.filter((entry) => entry.id !== target)]);
    } catch (error) {
      settle(target, turn, failureFrom(error));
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
    } catch (error) {
      const failure = failureFrom(error);
      setNotice(
        `${decision === "confirm" ? (failure.kind === "timeout" || failure.kind === "error" ? "I couldn’t tell whether it was saved." : "The request couldn’t be confirmed.") : "The request couldn’t be cancelled."} ${failure.message}${
          failure.reference ? ` Reference: ${failure.reference}.` : ""
        }`,
      );
    }
    // The buttons are gone once decided: keep the keyboard in the message box.
    input.current?.focus();
  }

  const problem = (error: unknown) => {
    // The server says in words why a request can't be edited now; anything else is described generally.
    if (error instanceof ApiError && error.code === "ASSISTANT_ACTION_NOT_EDITABLE") return error.message;
    const failure = failureFrom(error);
    return `${failure.message}${failure.reference ? ` Reference: ${failure.reference}.` : ""}`;
  };

  /** The details of a request awaiting confirmation, for editing by hand. */
  async function openEdit(action: AssistantAction): Promise<AssistantActionForm | string> {
    if (!company || !activeId || activeId === unsaved) return "";
    setNotice("");
    try {
      return await api.getAssistantActionForm(company, action.id);
    } catch (error) {
      const message = `The details couldn’t be opened for editing. ${problem(error)}`;
      setNotice(message);
      return message;
    }
  }

  /**
   * Saves details edited by hand to the same pending request the chat changes. With a
   * rejected detail nothing changes and the form shows why; otherwise the card shows the
   * request as it now stands (its summary, or the question the edit made necessary).
   */
  async function saveEdit(
    turn: Turn,
    action: AssistantAction,
    version: number,
    values: Record<string, string>,
  ): Promise<EditError[]> {
    if (!company || !activeId || activeId === unsaved) return [];
    const id = activeId;
    setNotice("");
    try {
      const result = await api.editAssistantAction(company, action.id, version, values, csrfToken());
      if (result.action.version !== action.version || result.action.state !== action.state)
        settle(id, turn, { status: "action", action: result.action });
      const general = result.errors.filter((error) => !error.field).map((error) => error.message);
      if (general.length) setNotice(general.join(" "));
      // A question the edit made necessary is answered in the message box.
      if (result.action.state === "collecting") input.current?.focus();
      return result.errors;
    } catch (error) {
      const message = `The changes couldn’t be saved. ${problem(error)}`;
      setNotice(message);
      return [{ message }];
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

  /**
   * Deletes a conversation, from its header or from the history list. Deleted from the
   * list, the keyboard moves to the conversation now in its place (or New chat).
   */
  async function remove(target: AssistantConversation, fromHistory = false) {
    if (!company) return;
    const rest = conversations.filter((entry) => entry.id !== target.id);
    const place = conversations.findIndex((entry) => entry.id === target.id);
    try {
      await api.deleteAssistantConversation(company, target.id, csrfToken());
      setConversations((current) => current.filter((entry) => entry.id !== target.id));
      setThreads((current) => Object.fromEntries(Object.entries(current).filter(([id]) => id !== target.id)));
      setRemoving(null);
      if (target.id === activeId) {
        setEditing(null);
        setActiveId(null);
      }
      if (fromHistory) {
        const next = rest[place] ?? rest[place - 1];
        historyFocus.current = next ? { id: next.id, on: "open" } : "new chat";
      }
    } catch {
      setNotice("The conversation couldn’t be deleted. Please try again.");
    }
  }

  function confirmRemoving(id: string) {
    setRemoving(id);
    historyFocus.current = "keep";
  }

  function keep(id: string) {
    setRemoving(null);
    historyFocus.current = { id, on: "delete" };
  }

  function keepOnEscape(event: KeyboardEvent<HTMLButtonElement>, id: string) {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    keep(id);
  }

  const title =
    activeId === unsaved
      ? "Unsaved conversation"
      : activeId && !active
        ? "New conversation"
        : conversationTitle(active);

  return (
    <div className="@container mx-auto flex min-h-0 w-full max-w-[92rem] flex-1 flex-col">
      <section
        aria-label="Nexora AI Assistant"
        className="relative isolate grid min-h-0 min-w-0 flex-1 grid-cols-[clamp(10.75rem,20%,15rem)_minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] overflow-clip rounded-2xl border border-border bg-background font-sans text-body leading-[1.55] text-foreground @max-[580px]:grid-cols-1 @max-[580px]:grid-rows-[auto_auto_minmax(0,1fr)]"
      >
        <header className="col-start-2 row-start-1 flex min-h-14 items-center justify-between gap-x-3 gap-y-1.5 border-b border-border bg-card px-3 py-2 @min-[44rem]:px-4 @min-[72rem]:px-5 @max-[580px]:col-start-1 @max-[580px]:flex-col @max-[580px]:items-start">
          <div className="min-w-0 flex-1 @max-[580px]:w-full">
            <h1 className="m-0 text-section leading-tight font-semibold @min-[72rem]:text-dialog">AI Assistant</h1>
            {editing === "rename" ? (
              <form className="mt-1 flex flex-wrap items-center gap-1.5" onSubmit={rename}>
                <label htmlFor={titleId} className="sr-only">
                  Conversation name
                </label>
                <Input
                  id={titleId}
                  value={titleDraft}
                  maxLength={assistantConversationTitleLimit}
                  className="h-(--nx-control-height-sm) w-48 max-w-full"
                  ref={titleInput}
                  onChange={(event) => setTitleDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") setEditing(null);
                  }}
                />
                <Button size="xs" type="submit" disabled={!titleDraft.trim()}>
                  Save
                </Button>
                <Button size="xs" variant="outline" type="button" onClick={() => setEditing(null)}>
                  Cancel
                </Button>
              </form>
            ) : editing === "delete" ? (
              <div className="mt-1 flex flex-wrap items-center gap-1.5" role="group" aria-label="Delete conversation">
                <p className="m-0 text-xs text-muted-foreground">Delete this conversation and its answers?</p>
                <Button size="xs" variant="destructive" type="button" onClick={() => active && void remove(active)}>
                  Delete
                </Button>
                <Button size="xs" variant="outline" type="button" onClick={() => setEditing(null)}>
                  Cancel
                </Button>
              </div>
            ) : (
              <div className="mt-0.5 text-xs leading-tight text-muted-foreground">
                <p className="m-0 truncate" title={active?.title ?? title}>
                  {title}
                </p>
                {readOnly ? <p className="m-0">Answers aren’t saved while impersonating.</p> : null}
              </div>
            )}
          </div>
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5 @max-[580px]:w-full @max-[580px]:justify-start">
            {!editing ? (
              <Button
                size="xs"
                variant="outline"
                type="button"
                onClick={() => openConversation(null)}
              >
                <Plus className="size-3.5" aria-hidden="true" />
                New chat
              </Button>
            ) : null}
            {active && !readOnly && !editing ? (
              <>
                <Button
                  size="xs"
                  variant="outline"
                  type="button"
                  onClick={() => {
                    setTitleDraft(active.title ?? "");
                    setEditing("rename");
                  }}
                >
                  Rename
                </Button>
                <Button size="xs" variant="outline" type="button" onClick={() => setEditing("delete")}>
                  Delete
                </Button>
              </>
            ) : null}
            <Button
              ref={historyToggle}
              size="xs"
              type="button"
              variant="outline"
              aria-controls={historyId}
              aria-expanded={historyOpen}
              className="hidden border-(--nx-border-strong) @max-[580px]:inline-flex"
              onClick={() => setHistoryOpen((open) => !open)}
              onKeyDown={handleHistoryKey}
            >
              History
            </Button>
          </div>
        </header>

        {/* Not a landmark of its own: it sits inside the assistant region; the list inside is the navigation. */}
        <div
          id={historyId}
          className={cn(
            "col-start-1 row-span-2 row-start-1 flex min-h-0 min-w-0 flex-col bg-(--nx-sidebar) px-2.5 py-3 text-(--nx-sidebar-text) @min-[72rem]:px-3.5 @min-[72rem]:py-4 @max-[580px]:row-span-1 @max-[580px]:row-start-2 @max-[580px]:max-h-[min(40dvh,18rem)]",
            !historyOpen && "@max-[580px]:hidden",
          )}
        >
          <div className="mx-2 mb-3 flex min-h-7 shrink-0 items-center gap-2 text-body @max-[580px]:hidden">
            <NexoraMark className="size-5 shrink-0 text-(--nx-sidebar-accent)" />
            <strong className="font-semibold">{application.name}</strong>
          </div>
          <Button
            ref={newChatButton}
            size="sm"
            type="button"
            variant="outline"
            className="w-full gap-2 border-(--nx-sidebar-line) bg-(--nx-sidebar-hover)! px-2.5 text-(--nx-sidebar-text)! hover:border-(--nx-sidebar-accent)! focus-visible:outline-2! focus-visible:outline-(--nx-sidebar-accent)!"
            onClick={() => openConversation(null)}
            onKeyDown={handleHistoryKey}
          >
            <Plus className="size-4 text-(--nx-sidebar-accent)" aria-hidden="true" />
            New chat
          </Button>
          <h2 className="mx-2 mt-4 mb-1.5 shrink-0 text-xs leading-tight font-semibold text-(--nx-sidebar-muted) @max-[580px]:mt-3">
            History
          </h2>
          <nav aria-label="Previous conversations" className="relative min-h-0 overflow-y-auto overscroll-y-contain p-0.5">
            <ul className="m-0 grid list-none gap-[3px] p-0">
              {conversations.map((conversation) => {
                const name = conversationTitle(conversation);
                const current = conversation.id === activeId;
                return (
                  <li key={conversation.id} className="group/row relative">
                    {removing === conversation.id ? (
                      <div
                        role="group"
                        aria-label={`Delete conversation: ${name}`}
                        className="grid gap-2 rounded-md bg-(--nx-sidebar-hover) px-2.5 py-2 text-label leading-[1.55]"
                      >
                        <p className="m-0 wrap-anywhere">Delete “{name}” and its answers?</p>
                        <div className="flex flex-wrap gap-2">
                          <Button
                            size="sm"
                            type="button"
                            className="border-(--nx-danger-border) bg-(--nx-danger-soft)! text-(--nx-danger-text)! hover:border-(--nx-danger)! focus-visible:outline-2! focus-visible:outline-(--nx-sidebar-accent)!"
                            onClick={() => void remove(conversation, true)}
                            onKeyDown={(event) => keepOnEscape(event, conversation.id)}
                          >
                            Delete
                          </Button>
                          <Button
                            ref={keepButton}
                            size="sm"
                            type="button"
                            variant="outline"
                            className="border-(--nx-sidebar-line) bg-transparent! text-(--nx-sidebar-text)! hover:border-(--nx-sidebar-accent)! focus-visible:outline-2! focus-visible:outline-(--nx-sidebar-accent)!"
                            onClick={() => keep(conversation.id)}
                            onKeyDown={(event) => keepOnEscape(event, conversation.id)}
                          >
                            Cancel
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <Button
                          ref={(element) => {
                            if (element) historyButtons.current.set(conversation.id, element);
                            else historyButtons.current.delete(conversation.id);
                          }}
                          type="button"
                          variant="ghost"
                          aria-current={current ? true : undefined}
                          className={cn(
                            "group/history h-auto min-h-9 w-full justify-start gap-2 rounded-md px-2.5 py-1.5 text-start text-label leading-snug font-normal whitespace-normal text-(--nx-sidebar-text)! hover:bg-(--nx-sidebar-hover)! focus-visible:outline-2! focus-visible:outline-(--nx-sidebar-accent)! aria-[current=true]:bg-[color-mix(in_srgb,var(--nx-sidebar-accent)_16%,var(--nx-sidebar))]! aria-[current=true]:font-semibold aria-[current=true]:shadow-[inset_2px_0_var(--nx-sidebar-accent)] pointer-coarse:min-h-11",
                            !readOnly && "pe-9 pointer-coarse:pe-11",
                          )}
                          onClick={() => openConversation(conversation.id)}
                          onKeyDown={handleHistoryKey}
                        >
                          <MessageSquare
                            className="size-[13px] text-(--nx-sidebar-muted) group-aria-[current=true]/history:text-(--nx-sidebar-accent)"
                            aria-hidden="true"
                          />
                          <span className="min-w-0 wrap-anywhere">{name}</span>
                        </Button>
                        {readOnly || (current && waiting) ? null : (
                          <Button
                            ref={(element) => {
                              if (element) deleteButtons.current.set(conversation.id, element);
                              else deleteButtons.current.delete(conversation.id);
                            }}
                            type="button"
                            variant="ghost"
                            aria-label={`Delete conversation: ${name}`}
                            title="Delete conversation"
                            className="absolute inset-e-0 top-0 size-9 rounded-md text-(--nx-sidebar-muted)! opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100 hover:bg-[color-mix(in_srgb,var(--nx-danger)_30%,var(--nx-sidebar))]! hover:text-(--nx-sidebar-text)! focus-visible:opacity-100 focus-visible:outline-2! focus-visible:outline-(--nx-sidebar-accent)! pointer-coarse:size-11 pointer-coarse:opacity-100"
                            onClick={() => confirmRemoving(conversation.id)}
                            onKeyDown={handleHistoryKey}
                          >
                            <Trash2 className="size-[15px]" aria-hidden="true" />
                          </Button>
                        )}
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          </nav>
          <p className="mx-2 mt-2 mb-0 shrink-0 text-xs leading-snug text-(--nx-sidebar-muted)">
            Conversations are kept for {assistantConversationRetentionDays} days after the last message.
          </p>
        </div>

        <div className="col-start-2 row-start-2 flex min-h-0 min-w-0 flex-col @max-[580px]:col-start-1 @max-[580px]:row-start-3">
          <div
            ref={transcript}
            role="log"
            aria-label="Chat messages"
            aria-live="polite"
            aria-relevant="additions text"
            tabIndex={0}
            className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain [scrollbar-gutter:stable] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring motion-safe:scroll-smooth"
          >
            <div className={cn(chatContentWidth, "flex min-h-full min-w-0 flex-col gap-4 py-3 @min-[72rem]:gap-5 @min-[72rem]:py-5")}>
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
                      onNewChat={() => openConversation(null)}
                      onAsk={(suggestion) => void sendQuestion(suggestion)}
                      onDecide={(action, decision) => decide(turn, action, decision)}
                      onOpenEdit={openEdit}
                      onSaveEdit={(action, version, values) => saveEdit(turn, action, version, values)}
                    />
                  ))
                )
              ) : (
                <div className="grid flex-1 content-center justify-items-center gap-[9px] text-center">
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
          </div>
          <div className={cn(chatContentWidth, "grid shrink-0 gap-2 pt-1.5 pb-3 @min-[72rem]:pb-4")}>
            <form
              ref={composer}
              className="flex items-end gap-2 rounded-xl border border-(--nx-border-strong) bg-card p-1.5 focus-within:border-brand"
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
                className="max-h-[min(8rem,25dvh)] min-h-9 w-0 min-w-0 flex-1 resize-none overflow-y-auto rounded-sm border-0 bg-transparent! px-2 py-2 text-body! leading-snug @max-[580px]:text-base! pointer-coarse:min-h-11"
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
                className="h-9 gap-1.5 rounded-md bg-(--nx-sidebar-accent)! px-3 hover:bg-[color-mix(in_srgb,var(--nx-sidebar-accent)_90%,var(--nx-action-text))]! disabled:bg-accent! disabled:text-muted-foreground! disabled:opacity-100 pointer-coarse:h-11"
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
