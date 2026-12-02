import { assistantActionSchema, type AssistantAction, type AssistantAnswer } from "@nexora/contracts";
import type { ConversationOwner } from "../conversations.js";
import type { ActionContext, ActionDefinition, ActionField, FieldValues } from "./definitions.js";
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

const help = (message: string): AssistantAnswer => ({ status: "help", message, links: [] });

function nextField(definition: ActionDefinition, values: FieldValues): ActionField | undefined {
  return definition.mode === "create" ? definition.fields.find((field) => values[field.key] === undefined) : undefined;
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
  };
  const withNote = (text: string) => (note ? `${note} ${text}` : text);
  switch (pending.state) {
    case "collecting": {
      if (pending.asking === choosingField)
        return assistantActionSchema.parse({
          ...base,
          prompt: withNote(`What would you like to change about ${target?.name ?? `this ${definition.noun}`}?`),
          choices: definition.fields.map((field) => ({ label: field.label, value: field.key })),
        });
      const field = definition.fields.find((entry) => entry.key === pending.asking);
      if (!field) return assistantActionSchema.parse({ ...base, prompt: withNote("What would you like to do next?") });
      const choices = field.choices ? await field.choices(runtime.action) : undefined;
      return assistantActionSchema.parse({
        ...base,
        prompt: withNote(field.prompt),
        ...(choices?.length ? { choices } : {}),
        // On an update, an empty answer would clear the value rather than skip it.
        ...(field.required || definition.mode === "update" ? {} : { skippable: true }),
      });
    }
    case "awaiting_confirmation": {
      const changed = definition.fields.filter((field) => pending.values[field.key] !== undefined);
      const summary =
        definition.mode === "create"
          ? definition.fields.map((field) => ({ field: field.label, value: pending.values[field.key]?.display ?? "—" }))
          : changed.map((field) => ({
              field: field.label,
              before: target?.values[field.key]?.display ?? "—",
              value: pending.values[field.key]?.display ?? "—",
            }));
      return assistantActionSchema.parse({
        ...base,
        summary,
        prompt: withNote(
          definition.mode === "create"
            ? `Check the details, then confirm to create the ${definition.noun}. You can also tell me which detail to change, or cancel.`
            : `Check the changes, then confirm to save them. You can also tell me another detail to change, or cancel.`,
        ),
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
  const refused = refusal(definition, runtime);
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
  for (const [key, text] of Object.entries(request.fields ?? {})) {
    const field = definition.fields.find((entry) => entry.key === key);
    if (!field || !text.trim()) continue;
    const parsed = await field.parse(text, runtime.action);
    // A value that does not validate is simply asked for again.
    if (!("error" in parsed)) values[key] = parsed;
  }
  const next = nextField(definition, values);
  const state =
    definition.mode === "create"
      ? next
        ? "collecting"
        : "awaiting_confirmation"
      : Object.keys(values).length
        ? "awaiting_confirmation"
        : "collecting";
  const asking = definition.mode === "create" ? (next?.key ?? null) : state === "collecting" ? choosingField : null;
  const pending = await runtime.store.create(runtime.owner, runtime.conversationId, {
    action: definition.id,
    state,
    values,
    ...(target ? { target } : {}),
    asking,
  });
  return answerOf(definition, runtime, pending);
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
  if (cancelling.test(reply)) return save({ state: "cancelled", asking: null });
  if (pending.state === "executing") return answerOf(definition, runtime, pending);

  const fieldNamed = (value: string) =>
    definition.fields.find(
      (field) => field.key === value.toLowerCase() || field.label.toLowerCase() === value.toLowerCase(),
    );

  if (pending.state === "awaiting_confirmation") {
    if (confirming.test(reply)) {
      const action = await confirmAction(runtime, definition, pending.id, pending.version);
      return { status: "action", action };
    }
    const requested = /^(?:change|edit|update|fix|correct)?\s*(?:the\s+)?(.+?)$/i.exec(reply)?.[1];
    const field = requested ? fieldNamed(requested) : undefined;
    if (field) return save({ state: "collecting", asking: field.key });
    return save({}, "Please confirm, cancel, or tell me which detail to change.");
  }

  // Collecting.
  if (pending.asking === choosingField) {
    const field = fieldNamed(reply);
    return field ? save({ asking: field.key }) : save({}, "Choose one of the details listed.");
  }
  const field = definition.fields.find((entry) => entry.key === pending.asking);
  if (!field) return save({ asking: nextField(definition, pending.values)?.key ?? null });
  let values: FieldValues;
  if (skip.test(reply) && !field.required) values = { ...pending.values, [field.key]: null };
  else {
    const parsed = await field.parse(reply, runtime.action);
    if ("error" in parsed) return save({}, `${parsed.error}`);
    values = { ...pending.values, [field.key]: parsed };
  }
  const next = definition.mode === "create" ? nextField(definition, values) : undefined;
  return save(next ? { values, asking: next.key } : { values, asking: null, state: "awaiting_confirmation" });
}

/** A failure the user can act on: module errors carry a safe message; anything else is described generally. */
function reason(error: unknown) {
  if (error && typeof error === "object" && "status" in error && error instanceof Error && error.message)
    return error.message;
  return "an unexpected error occurred. Nothing was saved; please try again.";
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
    const expected = claimed.values.name?.value ?? claimed.target?.name;
    if (!back || (expected && back.name !== expected)) {
      state = "failed";
      result = {
        message: `The ${noun} was sent to Nexora but could not be read back as entered. Check it before trying again.`,
      };
    } else {
      state = "completed";
      const done = definition.mode === "create" ? "Created" : "Updated";
      result = { evidence: back.evidence, message: `${done} ${noun} ${back.evidence.label} ${back.name}.` };
    }
  } catch (error) {
    state = "failed";
    result = { message: `Nexora did not save the ${noun}: ${reason(error)}` };
  }
  const finished = await runtime.store.update(runtime.owner, claimed, { state, result, asking: null });
  return describe(definition, runtime, finished ?? claimed);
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
