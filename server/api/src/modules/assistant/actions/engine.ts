import {
  assistantActionFormSchema,
  assistantActionSchema,
  type AssistantAction,
  type AssistantActionEditResult,
  type AssistantActionForm,
  type AssistantActionFormField,
  type AssistantAnswer,
} from "@nexora/contracts";
import type { ConversationOwner } from "../conversations.js";
import {
  linesOf,
  sameAmount,
  type ActionDefinition,
  type ActionField,
  type ActionContext,
  type FieldScope,
  type FieldValue,
  type FieldValues,
} from "./fields.js";
import { actionLifetimeMinutes, type PendingAction, type SourceAssistantActionRepository } from "./store.js";

/** What the engine needs for one conversation's actions. */
export interface ActionRuntime {
  action: ActionContext;
  owner: ConversationOwner;
  conversationId: string;
  store: Pick<SourceAssistantActionRepository, "create" | "update" | "claim" | "get">;
}

/** Values the user already gave in the request that started the action. */
export interface ActionRequest {
  identifier?: string | undefined;
  fields?: Record<string, string> | undefined;
}

/** Choosing which detail to change (updates), before a field is asked for. */
const choosingField = "_field";
const skip = /^(?:skip|none|n\/?a|no|nothing|leave (?:it )?(?:blank|empty)|not now|-)$/i;
const cancelling =
  /^(?:cancel|stop|abort|never ?mind|forget (?:it|this)|quit|don'?t (?:save|create|do) (?:it|this))\b/i;
const confirming = /^(?:yes|yes please|confirm|save|save it|ok|okay|go ahead|do it|looks good|correct)[.!]?$/i;
const addingLine = /^(?:add|yes|y|another|more|one more)\b/i;
const linesDone = /^(?:done|no|n|that'?s (?:all|it)|finish(?:ed)?|nothing (?:else|more)|none|no more)\b/i;

const help = (message: string): AssistantAnswer => ({ status: "help", message, links: [] });
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const article = (noun: string) => (/^[aeiou]/i.test(noun) ? `an ${noun}` : `a ${noun}`);
const applies = (field: ActionField, scope: FieldScope) => !field.applies || field.applies(scope);
const lineCount = (values: FieldValues, key: string) => Number(values[`${key}.n`]?.value ?? 0);

/** The next question a new record still needs answered, or undefined when it is complete. */
export function nextQuestion(definition: ActionDefinition, values: FieldValues): string | undefined {
  if (definition.mode !== "create") return undefined;
  for (const field of definition.fields) {
    if (!applies(field, { values })) continue;
    if (field.lines) {
      const lines = linesOf(values, field.key);
      for (let index = 0; index < Math.max(lines.length, field.lines.min ?? 1); index++) {
        const line = lines[index] ?? {};
        for (const sub of field.lines.fields)
          if (applies(sub, { values, line: { index, values: line } }) && line[sub.key] === undefined)
            return `${field.key}.${index}.${sub.key}`;
      }
      if (values[`${field.key}.more`] === undefined && lines.length < field.lines.max) return `${field.key}.more`;
      continue;
    }
    if (values[field.key] === undefined) return field.key;
  }
  return undefined;
}

interface Question {
  key: string;
  field: ActionField;
  prompt: string;
  scope: FieldScope;
  /** The line-items field when asking "add another or done". */
  more?: ActionField;
  line?: { group: ActionField; index: number };
}

function questionFor(definition: ActionDefinition, asking: string | null, values: FieldValues): Question | undefined {
  if (!asking) return undefined;
  const top = definition.fields.find((field) => field.key === asking);
  if (top) return { key: asking, field: top, prompt: top.prompt, scope: { values } };
  const more = /^([a-z_]+)\.more$/.exec(asking);
  const group = definition.fields.find((field) => field.key === (more?.[1] ?? asking.split(".")[0]) && field.lines);
  if (!group?.lines) return undefined;
  if (more)
    return {
      key: asking,
      field: group,
      more: group,
      prompt: `Add another ${group.lines.noun}, or is that all?`,
      scope: { values },
    };
  const [, position, subKey] = asking.split(".");
  const index = Number(position);
  const sub = group.lines.fields.find((field) => field.key === subKey);
  if (!sub || !Number.isInteger(index)) return undefined;
  return {
    key: asking,
    field: sub,
    prompt: `${capital(group.lines.noun)} ${index + 1}: ${sub.prompt}`,
    scope: { values, line: { index, values: linesOf(values, group.key)[index] ?? {} } },
    line: { group, index },
  };
}

/** The summary rows of a new record: each detail, each line, then any totals. */
function createSummary(definition: ActionDefinition, values: FieldValues) {
  const rows: { field: string; value: string }[] = [];
  for (const field of definition.fields) {
    if (!applies(field, { values })) continue;
    if (field.lines) {
      const lines = field.lines;
      linesOf(values, field.key).forEach((line, index) =>
        rows.push({
          field: `${capital(lines.noun)} ${index + 1}`,
          value:
            lines.describe?.(line) ??
            lines.fields
              .filter((sub) => applies(sub, { values, line: { index, values: line } }) && line[sub.key])
              .map((sub) => line[sub.key]!.display)
              .join(" · "),
        }),
      );
    } else
      rows.push({
        field: field.label,
        value: values[field.key]?.display ?? (values[field.key] === null && field.skipped ? field.skipped : "—"),
      });
  }
  return [...rows, ...(definition.totals?.(values) ?? [])];
}

/** The action as the user sees it now. */
export async function describe(
  definition: ActionDefinition,
  runtime: ActionRuntime,
  pending: PendingAction,
  note?: string,
): Promise<AssistantAction> {
  const target = pending.target;
  const base = {
    id: pending.id,
    label: target ? `${definition.label}: ${target.code} ${target.name}` : definition.label,
    state: pending.state,
    version: pending.version,
    // Why the last answer was not taken, shown apart from the question (inline validation).
    ...(note ? { note } : {}),
  };
  switch (pending.state) {
    case "collecting": {
      if (pending.asking === choosingField)
        return assistantActionSchema.parse({
          ...base,
          prompt: `What would you like to change about ${target?.name ?? `this ${definition.noun}`}?`,
          choices: definition.fields.map((field) => ({ label: field.label, value: field.key })),
        });
      const question = questionFor(definition, pending.asking, pending.values);
      if (!question) return assistantActionSchema.parse({ ...base, prompt: "What would you like to do next?" });
      if (question.more)
        return assistantActionSchema.parse({
          ...base,
          prompt: question.prompt,
          choices: [
            { label: `Add another ${question.more.lines!.noun}`, value: "add" },
            { label: "That's all", value: "done" },
          ],
        });
      const choices = question.field.choices
        ? (await question.field.choices(runtime.action, question.scope)).slice(0, 12)
        : undefined;
      return assistantActionSchema.parse({
        ...base,
        prompt: question.prompt,
        ...(choices?.length ? { choices } : {}),
        // On an update, an empty answer would clear the value rather than skip it.
        ...(question.field.required || definition.mode === "update" ? {} : { skippable: true }),
      });
    }
    case "awaiting_confirmation": {
      const problem = definition.problem?.(pending.values);
      const summary =
        definition.mode === "create"
          ? createSummary(definition, pending.values)
          : definition.fields
              .filter((field) => pending.values[field.key] !== undefined)
              .map((field) => ({
                field: field.label,
                before: target?.values[field.key]?.display ?? "—",
                value: pending.values[field.key]?.display ?? "—",
              }));
      const lines = definition.fields.find((field) => field.lines)?.lines;
      return assistantActionSchema.parse({
        ...base,
        summary,
        // A rule the answers break is shown like a rejected answer; nothing is saved until it is fixed.
        ...(problem ? { note: note ? `${note} ${problem}` : problem } : {}),
        prompt: problem
          ? `Tell me which detail to change${lines ? `, add ${article(lines.noun)} or remove one` : ""}, or cancel.`
          : definition.mode === "create"
            ? `${definition.notice ? `${definition.notice} ` : ""}Check the details, then confirm to create the ${definition.noun}. You can also tell me which detail to change${
                lines ? `, add ${article(lines.noun)} or remove one (for example "remove ${lines.noun} 2")` : ""
              }, or cancel.`
            : `Check the changes, then confirm to save them. You can also tell me another detail to change, or cancel.`,
      });
    }
    case "executing":
      return assistantActionSchema.parse({ ...base, message: `Saving the ${definition.noun}…` });
    case "completed":
    case "failed":
      return assistantActionSchema.parse({
        ...base,
        message: pending.result?.message ?? (pending.state === "completed" ? "Saved." : "Nothing was saved."),
        ...(pending.result?.evidence ? { result: pending.result.evidence } : {}),
      });
    case "cancelled":
      return assistantActionSchema.parse({
        ...base,
        message: `Cancelled. No ${definition.noun} was ${definition.mode === "create" ? "created" : "changed"}.`,
      });
    case "expired":
      return assistantActionSchema.parse({
        ...base,
        message: `This request expired after ${actionLifetimeMinutes} minutes without an answer. Nothing was saved.`,
      });
  }
}

const answerOf = async (
  definition: ActionDefinition,
  runtime: ActionRuntime,
  pending: PendingAction,
  note?: string,
): Promise<AssistantAnswer> => ({
  status: "action",
  action: await describe(definition, runtime, pending, note),
});

/** Whether the user may do this at all, checked before any question is asked. */
function refusal(definition: ActionDefinition, runtime: ActionRuntime): AssistantAnswer | undefined {
  // Writes are never made on someone else's behalf.
  if (runtime.action.context.realActorId || runtime.action.context.impersonationRequestId)
    return help("I can't create or change records while you are impersonating another user.");
  if (!definition.available(runtime.action.sources))
    return help(`Creating or changing ${definition.noun}s isn't available here yet.`);
  const permissions = runtime.action.context.actor.permissions;
  if (!definition.permissions.every((permission) => permissions.includes(permission)))
    return help(
      `You don't have permission to ${definition.mode === "create" ? "create" : "change"} ${definition.noun}s in this company, so I can't do this for you. Ask an administrator for access.`,
    );
  return undefined;
}

/** Starts an action from the user's request: refuses without permission, then asks for what is missing. */
export async function startAction(
  runtime: ActionRuntime,
  definition: ActionDefinition,
  request: ActionRequest,
): Promise<AssistantAnswer> {
  const refused = refusal(definition, runtime) ?? (await definition.prepare?.(runtime.action));
  if (refused) return refused;
  let target;
  if (definition.mode === "update") {
    if (!request.identifier)
      return help(
        `Tell me which ${definition.noun} to change, by its code or exact name, for example "Change the email of ${definition.noun} CUS-001".`,
      );
    target = await definition.load!(runtime.action, request.identifier);
    if (!target)
      return help(
        `I couldn't find exactly one ${definition.noun} with the code or name "${request.identifier}". Check it and try again.`,
      );
  }
  const values: FieldValues = {};
  let note: string | undefined;
  for (const [key, text] of Object.entries(request.fields ?? {})) {
    const field = definition.fields.find((entry) => entry.key === key && !entry.lines);
    if (!field || !text.trim() || !applies(field, { values })) continue;
    const parsed = await field.parse(text, runtime.action, { values });
    // A value that does not validate is asked for again, saying why.
    if (!("error" in parsed)) values[key] = parsed;
    else note ??= `${field.label}: ${parsed.error}`;
  }
  const next = nextQuestion(definition, values);
  const state =
    definition.mode === "create"
      ? next
        ? "collecting"
        : "awaiting_confirmation"
      : Object.keys(values).length
        ? "awaiting_confirmation"
        : "collecting";
  const asking = definition.mode === "create" ? (next ?? null) : state === "collecting" ? choosingField : null;
  const pending = await runtime.store.create(runtime.owner, runtime.conversationId, {
    action: definition.id,
    state,
    values,
    ...(target ? { target } : {}),
    asking,
  });
  return answerOf(definition, runtime, pending, note);
}

/** The values without one line, later lines moved up. */
function withoutLine(values: FieldValues, key: string, removed: number): FieldValues {
  const kept: FieldValues = {};
  for (const [entry, value] of Object.entries(values)) {
    const match = new RegExp(`^${key}\\.(\\d+)\\.(.+)$`).exec(entry);
    if (!match) kept[entry] = value;
    else if (Number(match[1]) < removed) kept[entry] = value;
    else if (Number(match[1]) > removed) kept[`${key}.${Number(match[1]) - 1}.${match[2]}`] = value;
  }
  const count = lineCount(values, key) - 1;
  kept[`${key}.n`] = { value: String(count), display: String(count) };
  return kept;
}

/** Continues an unfinished action with the user's next message. */
export async function continueAction(
  runtime: ActionRuntime,
  definition: ActionDefinition,
  pending: PendingAction,
  text: string,
): Promise<AssistantAnswer> {
  const reply = text.trim();
  const save = async (change: Parameters<ActionRuntime["store"]["update"]>[2], note?: string) => {
    const updated = await runtime.store.update(runtime.owner, pending, change);
    // Someone (another tab) moved the action on: show where it is now.
    return answerOf(
      definition,
      runtime,
      updated ?? (await runtime.store.get(runtime.owner, pending.id)) ?? pending,
      updated ? note : undefined,
    );
  };
  /** Saves new values and moves to the next question, or to the summary when nothing is missing. */
  const advance = (values: FieldValues, note?: string) => {
    const next = nextQuestion(definition, values);
    return save(
      next ? { values, asking: next, state: "collecting" } : { values, asking: null, state: "awaiting_confirmation" },
      note,
    );
  };
  if (cancelling.test(reply)) return save({ state: "cancelled", asking: null });
  if (pending.state === "executing") return answerOf(definition, runtime, pending);

  const fieldNamed = (value: string) =>
    definition.fields.find(
      (field) => field.key === value.toLowerCase() || field.label.toLowerCase() === value.toLowerCase(),
    );
  const group = definition.fields.find((field) => field.lines);

  if (pending.state === "awaiting_confirmation") {
    if (confirming.test(reply)) {
      const action = await confirmAction(runtime, definition, pending.id, pending.version);
      return { status: "action", action };
    }
    if (group?.lines && definition.mode === "create") {
      const noun = `(?:${group.lines.noun}|line|item)`;
      const count = lineCount(pending.values, group.key);
      if (new RegExp(`^add (?:a |an |another |one more )?(?:new )?${noun}\\b`, "i").test(reply)) {
        if (count >= group.lines.max)
          return save(
            {},
            `${capital(article(definition.noun))} can have at most ${group.lines.max} ${group.lines.noun}s here.`,
          );
        return advance({
          ...pending.values,
          [`${group.key}.n`]: { value: String(count + 1), display: String(count + 1) },
        });
      }
      const numbered = new RegExp(`^(remove|delete|drop|change|edit|fix|correct) (?:the )?${noun}s? (\\d+)$`, "i").exec(
        reply,
      );
      if (numbered) {
        const index = Number(numbered[2]) - 1;
        if (index < 0 || index >= count) return save({}, `There is no ${group.lines.noun} ${numbered[2]}.`);
        if (/^(remove|delete|drop)$/i.test(numbered[1]!)) {
          const least = group.lines.min ?? 1;
          if (count <= least)
            return save(
              {},
              `The ${definition.noun} needs at least ${least} ${group.lines.noun}${least > 1 ? "s" : ""}.`,
            );
          return advance(withoutLine(pending.values, group.key, index));
        }
        // Changing a line asks all of its questions again.
        const values = Object.fromEntries(
          Object.entries(pending.values).filter(([entry]) => !entry.startsWith(`${group.key}.${index}.`)),
        );
        return advance(values);
      }
    }
    const requested = /^(?:change|edit|update|fix|correct)?\s*(?:the\s+)?(.+?)$/i.exec(reply)?.[1];
    const field = requested ? fieldNamed(requested) : undefined;
    if (field && !field.lines) return save({ state: "collecting", asking: field.key });
    return save({}, "Please confirm, cancel, or tell me which detail to change.");
  }

  // Collecting.
  if (pending.asking === choosingField) {
    const field = fieldNamed(reply);
    return field ? save({ asking: field.key }) : save({}, "Choose one of the details listed.");
  }
  const question = questionFor(definition, pending.asking, pending.values);
  if (!question) return advance(pending.values);
  if (question.more) {
    const key = question.more.key;
    if (linesDone.test(reply))
      return advance({ ...pending.values, [`${key}.more`]: { value: "done", display: "done" } });
    if (addingLine.test(reply)) {
      const count = lineCount(pending.values, key) + 1;
      return advance({ ...pending.values, [`${key}.n`]: { value: String(count), display: String(count) } });
    }
    return save({}, `Say "add another" or "that's all".`);
  }
  let values: FieldValues;
  if (skip.test(reply) && !question.field.required) values = { ...pending.values, [question.key]: null };
  else {
    const parsed = await question.field.parse(reply, runtime.action, question.scope);
    if ("error" in parsed) return save({}, parsed.error);
    values = { ...pending.values, [question.key]: parsed };
  }
  if (question.line) {
    const { group: lines, index } = question.line;
    const count = Math.max(lineCount(values, lines.key), index + 1);
    values[`${lines.key}.n`] = { value: String(count), display: String(count) };
  }
  if (definition.mode === "update") return save({ values, asking: null, state: "awaiting_confirmation" });
  return advance(values);
}

/** A failure the user can act on: module errors carry a safe message; anything else is described generally. */
function reason(error: unknown) {
  if (error && typeof error === "object" && "status" in error && error instanceof Error && error.message)
    return error.message;
  return "an unexpected error occurred. Nothing was saved; please try again.";
}

const numeric = /^-?\d+(?:\.\d+)?$/;
/** Whether the saved record shows what the user confirmed. */
function matches(expected: Record<string, string>, facts: Record<string, string>) {
  return Object.entries(expected).every(([key, value]) => {
    const saved = facts[key];
    if (saved === undefined) return false;
    return saved === value || (numeric.test(saved) && numeric.test(value) && sameAmount(saved, value));
  });
}

/**
 * Saves the record. Only the user's confirmation at the version they saw starts it;
 * the action id is the idempotency key, so a retry returns the same record. Success
 * is reported only when the saved record reads back as entered.
 */
export async function confirmAction(
  runtime: ActionRuntime,
  definition: ActionDefinition,
  id: string,
  version: number,
): Promise<AssistantAction> {
  const seen = await runtime.store.get(runtime.owner, id);
  // Nothing is sent while the answers break a rule the summary already explains.
  if (seen?.state === "awaiting_confirmation" && definition.problem?.(seen.values))
    return describe(definition, runtime, seen);
  const claimed = await runtime.store.claim(runtime.owner, id, version);
  if (!claimed) {
    const current = await runtime.store.get(runtime.owner, id);
    if (!current) throw new Error("ACTION_NOT_FOUND");
    return describe(definition, runtime, current);
  }
  const noun = definition.noun;
  let result;
  let state: "completed" | "failed";
  try {
    const saved = await definition.execute(
      runtime.action,
      claimed.values,
      `assistant-action-${claimed.id}`,
      claimed.target,
    );
    const back = await definition.readBack(runtime.action, saved.id);
    const name = claimed.values.name?.value ?? claimed.target?.name;
    const expected = definition.expect?.(claimed.values, claimed.target) ?? (name ? { name } : {});
    if (!back || !matches(expected, { name: back.name, ...back.facts })) {
      state = "failed";
      result = {
        message: `The ${noun} was sent to Nexora but could not be read back as entered. Check it before trying again.`,
        ...(back ? { evidence: back.evidence } : {}),
      };
    } else {
      state = "completed";
      const done = definition.mode === "create" ? "Created" : "Updated";
      result = {
        evidence: back.evidence,
        message: [
          `${done} ${noun} ${back.evidence.label}${back.name ? ` ${back.name}` : ""}.`,
          back.note && back.note.length > 240 ? `${back.note.slice(0, 239)}…` : back.note,
          definition.nextStep,
        ]
          .filter(Boolean)
          .join(" "),
      };
    }
  } catch (error) {
    state = "failed";
    result = { message: `Nexora did not save the ${noun}: ${reason(error)}` };
  }
  const finished = await runtime.store.update(runtime.owner, claimed, { state, result, asking: null });
  return describe(definition, runtime, finished ?? claimed);
}

// ——— Editing by hand ———

/** The current answer as the edit form shows it, in a form `parse` accepts back. */
function formText(field: ActionField, value: FieldValue | null | undefined) {
  if (!value?.value) return "";
  return field.input === "choice" || field.input === "record" ? value.display : value.value;
}

interface Editable {
  key: string;
  field: ActionField;
  scope: FieldScope;
  /** The line it belongs to, such as "Item 2". */
  group?: string;
}

/**
 * The details that can be edited by hand, in the order they are asked. It reads
 * `values` as it goes, so a detail is offered (and checked) with the answers before
 * it as they stand at that point, including any just edited. Adding or removing a
 * line stays a chat request.
 */
function* editable(definition: ActionDefinition, values: FieldValues): Generator<Editable> {
  for (const field of definition.fields) {
    if (!field.lines) {
      if (applies(field, { values })) yield { key: field.key, field, scope: { values } };
      continue;
    }
    for (let index = 0; index < lineCount(values, field.key); index++)
      for (const sub of field.lines.fields) {
        const scope = { values, line: { index, values: linesOf(values, field.key)[index] ?? {} } };
        if (applies(sub, scope))
          yield {
            key: `${field.key}.${index}.${sub.key}`,
            field: sub,
            scope,
            group: `${capital(field.lines.noun)} ${index + 1}`,
          };
      }
  }
}

/** A detail's current answer: the new one while updating, else the record's own. */
const currentValue = (pending: PendingAction, key: string) =>
  pending.values[key] !== undefined ? pending.values[key] : pending.target?.values[key];

const notEditable = (pending: PendingAction) =>
  pending.state === "collecting"
    ? "Answer the question in the chat first; the details can be edited once they are all in."
    : "This request can no longer be edited.";

/** The edit form of a request awaiting confirmation; undefined once it can no longer be edited. */
export async function editForm(
  runtime: ActionRuntime,
  definition: ActionDefinition,
  id: string,
): Promise<AssistantActionForm | { problem: string }> {
  const pending = await runtime.store.get(runtime.owner, id);
  if (!pending) throw new Error("ACTION_NOT_FOUND");
  const refused = refusal(definition, runtime);
  if (refused?.status === "help") return { problem: refused.message };
  if (pending.state !== "awaiting_confirmation") return { problem: notEditable(pending) };
  const fields: AssistantActionFormField[] = [];
  for (const { key, field, scope, group } of editable(definition, pending.values)) {
    let options: string[] | undefined;
    // Dates get a date picker; anything else offers its usual answers as suggestions.
    if (field.choices && field.input !== "date")
      options = await field
        .choices(runtime.action, scope)
        .then((choices) => [...new Set(choices.map((choice) => choice.label))].slice(0, 25))
        .catch(() => undefined);
    fields.push({
      key,
      label: field.label,
      ...(group ? { group } : {}),
      input: field.input ?? "text",
      text: formText(field, currentValue(pending, key)),
      required: field.required,
      ...(options?.length ? { options } : {}),
      ...(field.open || (options?.length && field.input !== "choice") ? { open: true } : {}),
    });
  }
  return assistantActionFormSchema.parse({ id: pending.id, version: pending.version, fields });
}

/** Values of details that no longer apply after an edit (another type of receipt, no product on a line…). */
function withoutInapplicable(definition: ActionDefinition, values: FieldValues): FieldValues {
  const kept = { ...values };
  for (const field of definition.fields) {
    if (!field.lines) {
      if (!applies(field, { values: kept })) delete kept[field.key];
      continue;
    }
    for (let index = 0; index < lineCount(kept, field.key); index++)
      for (const sub of field.lines.fields)
        if (!applies(sub, { values: kept, line: { index, values: linesOf(kept, field.key)[index] ?? {} } }))
          delete kept[`${field.key}.${index}.${sub.key}`];
  }
  return kept;
}

/**
 * Applies details edited by hand to a request awaiting confirmation, at the version the
 * user saw. Every edited detail is checked exactly as the same answer in chat would be,
 * and so is every later detail of a new record that depends on it (a project must sit
 * under the chosen location); nothing changes unless all are accepted. Afterwards the
 * request shows its summary again, or asks in chat for anything an edit made necessary.
 */
export async function editAction(
  runtime: ActionRuntime,
  definition: ActionDefinition,
  id: string,
  version: number,
  edits: Record<string, string>,
): Promise<AssistantActionEditResult> {
  const pending = await runtime.store.get(runtime.owner, id);
  if (!pending) throw new Error("ACTION_NOT_FOUND");
  const unchanged = async (message: string) => ({
    action: await describe(definition, runtime, pending),
    errors: [{ message }],
  });
  const refused = refusal(definition, runtime);
  if (refused?.status === "help") return unchanged(refused.message);
  if (pending.state !== "awaiting_confirmation") return unchanged(notEditable(pending));
  if (pending.version !== version)
    return unchanged("These details were changed meanwhile, in the chat or another tab. Check them and edit again.");

  const values: FieldValues = { ...pending.values };
  const errors: { field: string; message: string }[] = [];
  const seen = new Set<string>();
  let edited = false;
  for (const { key, field, scope } of editable(definition, values)) {
    seen.add(key);
    const shown = formText(field, currentValue(pending, key));
    const sent = edits[key];
    const changed = sent !== undefined && sent.trim() !== shown.trim();
    // After an edit, a new record's later answers are checked again against it.
    const recheck = edited && definition.mode === "create" && Boolean(shown);
    if (!changed && !recheck) continue;
    const text = (changed ? sent! : shown).trim();
    if (!text && definition.mode === "create") {
      if (field.required) errors.push({ field: key, message: `${field.label} is needed.` });
      else values[key] = null;
      edited = true;
      continue;
    }
    // On an update an empty answer clears the value, as it does in chat.
    const parsed = await field.parse(text, runtime.action, scope);
    if ("error" in parsed) {
      errors.push({ field: key, message: parsed.error || `Check the ${field.label.toLowerCase()}.` });
      continue;
    }
    if (definition.mode === "update" && parsed.value === pending.target?.values[key]?.value) delete values[key];
    else values[key] = parsed;
    if (changed) edited = true;
  }
  const known = (key: string) =>
    definition.fields.some((field) =>
      field.lines
        ? key.startsWith(`${field.key}.`) && field.lines.fields.some((sub) => key.endsWith(`.${sub.key}`))
        : field.key === key,
    );
  // A detail that stopped applying because of another edit is left out; one never offered is refused.
  for (const key of Object.keys(edits))
    if (!seen.has(key) && !known(key)) errors.push({ field: key, message: "This detail can't be edited here." });
  if (errors.length) return { action: await describe(definition, runtime, pending), errors };
  if (!edited) return { action: await describe(definition, runtime, pending), errors: [] };

  let change: Parameters<ActionRuntime["store"]["update"]>[2];
  if (definition.mode === "update")
    change = Object.keys(values).length
      ? { values, asking: null, state: "awaiting_confirmation" }
      : { values, asking: choosingField, state: "collecting" };
  else {
    const kept = withoutInapplicable(definition, values);
    const next = nextQuestion(definition, kept);
    change = next
      ? { values: kept, asking: next, state: "collecting" }
      : { values: kept, asking: null, state: "awaiting_confirmation" };
  }
  const updated = await runtime.store.update(runtime.owner, pending, change);
  if (!updated) {
    const current = (await runtime.store.get(runtime.owner, id)) ?? pending;
    return {
      action: await describe(definition, runtime, current),
      errors: [
        { message: "These details were changed meanwhile, in the chat or another tab. Check them and edit again." },
      ],
    };
  }
  return { action: await describe(definition, runtime, updated), errors: [] };
}

/** Cancels an unfinished action at the version the user saw. */
export async function cancelAction(
  runtime: ActionRuntime,
  definition: ActionDefinition,
  id: string,
  version: number,
): Promise<AssistantAction> {
  const current = await runtime.store.get(runtime.owner, id);
  if (!current) throw new Error("ACTION_NOT_FOUND");
  if (current.version !== version || (current.state !== "collecting" && current.state !== "awaiting_confirmation"))
    return describe(definition, runtime, current);
  const cancelled = await runtime.store.update(runtime.owner, current, { state: "cancelled", asking: null });
  return describe(definition, runtime, cancelled ?? current);
}
