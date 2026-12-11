import {
  assistantActionFormSchema,
  assistantActionSchema,
  assistantHelpLimit,
  type AssistantAction,
  type AssistantActionEditResult,
  type AssistantActionForm,
  type AssistantActionFormField,
  type AssistantAnswer,
} from "@nexora/contracts";
import type { ConversationOwner } from "../conversations.js";
import { actionDefinitions } from "./definitions.js";
import { matchResumeRequest } from "./requests.js";
import {
  linesOf,
  sameAmount,
  type ActionDefinition,
  type ActionField,
  type ActionContext,
  type ActionOffer,
  type ActionTarget,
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
  store: Pick<SourceAssistantActionRepository, "create" | "update" | "claim" | "get" | "onRecord" | "adopt">;
  /**
   * A new request typed while this one waits for an answer (Phase B): `recognise` says what
   * the text would do ("start a bank reconciliation"), or nothing when it is not a request;
   * `answer` answers it as if nothing were pending, once the user agrees to switch.
   */
  switching?: {
    recognise(text: string): string | undefined;
    answer(text: string): Promise<AssistantAnswer>;
  };
}

/** Values the user already gave in the request that started the action. */
export interface ActionRequest {
  identifier?: string | undefined;
  fields?: Record<string, string> | undefined;
}

/** Choosing which detail to change (updates), before a field is asked for. */
const choosingField = "_field";
/** Asking whether to stop this request for a new one typed meanwhile; the text and where to go back are kept in the values. */
const switchingTo = "_switch";
const switchText = "_switch.text";
const switchBack = "_switch.back";
const switchYes =
  /^(?:yes|y|yeah|yep|ok|okay|switch|switch to it|stop (?:it|this)(?: and switch)?|do that(?: instead)?|go ahead)[.!]?$/i;
const carryOn = /^(?:no|n|nope|carry on|continue|keep going|go on|go back|keep (?:it|this(?: one)?)|not now)\b/i;
const withoutSwitch = (values: FieldValues) =>
  Object.fromEntries(Object.entries(values).filter(([key]) => !key.startsWith(`${switchingTo}.`)));
const skip = /^(?:skip|none|n\/?a|no|nothing|leave (?:it )?(?:blank|empty)|not now|-)$/i;
/** Only an explicit skip: "none", "no" or "n/a" can be a real answer to a required question ("Any concerns?"). */
const skipWord = /^(?:skip(?: it| this)?|leave (?:it )?(?:blank|empty)|not now)[.!]?$/i;
const cancelling =
  /^(?:cancel|stop|abort|never ?mind|forget (?:it|this)|quit|don'?t (?:save|create|do) (?:it|this))\b/i;
const confirming = /^(?:yes|yes please|confirm|save|save it|ok|okay|go ahead|do it|looks good|correct)[.!]?$/i;
const addingLine = /^(?:add|yes|y|another|more|one more)\b/i;
/** Leaves this and every following optional detail empty, up to the next required question (F8). */
const skipRest =
  /^(?:skip (?:the )?(?:rest|remaining(?: details| questions| ones)?|all(?: the)? (?:rest|others)|everything else|other details)|that'?s all|nothing else)[.!]?$/i;
const linesDone = /^(?:done|no|n|that'?s (?:all|it)|finish(?:ed)?|nothing (?:else|more)|none|no more)\b/i;

const help = (message: string): AssistantAnswer => ({ status: "help", message, links: [] });
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const shorten = (text: string, length: number) => (text.length > length ? `${text.slice(0, length - 1)}…` : text);
const article = (noun: string) => (/^[aeiou]/i.test(noun) ? `an ${noun}` : `a ${noun}`);
/** "product category" → "product categories", "unit of measure" → "units of measure", "bank payment" → "bank payments". */
export const plural = (noun: string): string => {
  const of = / of /.exec(noun);
  if (of) return `${plural(noun.slice(0, of.index))}${noun.slice(of.index)}`;
  if (/[^aeiou]y$/i.test(noun)) return `${noun.slice(0, -1)}ies`;
  if (/(?:s|x|ch|sh)$/i.test(noun)) return `${noun}es`;
  return `${noun}s`;
};
const applies = (field: ActionField, scope: FieldScope) => !field.applies || field.applies(scope);
const lineCount = (values: FieldValues, key: string) => Number(values[`${key}.n`]?.value ?? 0);

/**
 * The answers with each optional question from here on left empty, stopping at the next
 * required question or "add another line": required details are always asked.
 */
function skipOptional(definition: ActionDefinition, values: FieldValues): FieldValues {
  const next = { ...values };
  for (;;) {
    const asking = nextQuestion(definition, next);
    const question = questionFor(definition, asking ?? null, next);
    if (!asking || !question || question.more || question.field.required) return next;
    next[asking] = null;
  }
}

/** Whether skipping this optional question would reach another optional one (offer "Skip the rest"). */
function moreOptional(definition: ActionDefinition, question: Question, values: FieldValues) {
  if (question.field.required || question.more) return false;
  const after = { ...values, [question.key]: null };
  const next = questionFor(definition, nextQuestion(definition, after) ?? null, after);
  return Boolean(next && !next.more && !next.field.required);
}

/** The next question a new record (or a step) still needs answered, or undefined when it is complete. */
export function nextQuestion(definition: ActionDefinition, values: FieldValues): string | undefined {
  if (definition.mode === "update") return undefined;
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

/** A step's summary: what the record is, then the step's own details. */
function stepSummary(definition: ActionDefinition, pending: PendingAction) {
  return [
    ...(pending.target?.facts ?? []).map((row) => ({ ...row, section: "Record" })),
    ...createSummary(definition, pending.values).map((row) => ({ ...row, section: definition.label })),
  ];
}

/** "Submit for approval" → "submit for approval", keeping codes and names as written. */
const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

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
    label: target
      ? `${definition.label}: ${target.code}${target.name && target.name !== target.code ? ` ${target.name}` : ""}`.slice(
          0,
          120,
        )
      : definition.label,
    state: pending.state,
    version: pending.version,
    // Why the last answer was not taken, shown apart from the question (inline validation).
    ...(note ? { note } : {}),
  };
  switch (pending.state) {
    case "collecting": {
      if (pending.asking === switchingTo) {
        const typed = pending.values[switchText];
        return assistantActionSchema.parse({
          ...base,
          prompt: `"${shorten(typed?.value ?? "", 120)}" looks like a new request. Stop ${
            target ? `this ${definition.noun} step` : `this ${definition.noun}`
          } (nothing is saved) and ${typed?.display ?? "do that"} instead, or carry on with it?`,
          choices: [
            { label: "Switch", value: "switch" },
            { label: "Carry on", value: "carry on" },
          ],
        });
      }
      if (pending.asking === choosingField) {
        // At most 12 buttons; a longer record's other details can still be named.
        const more = definition.fields.length > 12;
        return assistantActionSchema.parse({
          ...base,
          prompt: `What would you like to change about ${target?.name || target?.code || `this ${definition.noun}`}?${
            more ? " Choose one below or name another detail." : ""
          }`,
          choices: definition.fields.slice(0, 12).map((field) => ({ label: field.label, value: field.key })),
        });
      }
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
        ...(definition.mode === "create" && moreOptional(definition, question, pending.values)
          ? { skip_rest: true }
          : {}),
      });
    }
    case "awaiting_confirmation": {
      // Figures the module works out from the answers (a reconciliation's expected difference),
      // read again each time the summary is shown; a refusal is shown like a broken rule.
      const previewed =
        definition.preview &&
        (await definition.preview(runtime.action, pending.values).catch((error: unknown) => ({
          rows: [],
          problem: reason(error),
        })));
      const problem = definition.problem?.(pending.values, pending.target) ?? previewed?.problem;
      const shown =
        definition.mode === "create"
          ? createSummary(definition, pending.values)
          : definition.mode === "step"
            ? stepSummary(definition, pending)
            : definition.fields
                .filter((field) => pending.values[field.key] !== undefined)
                .map((field) => ({
                  field: field.label,
                  before: target?.values[field.key]?.display ?? "—",
                  value: pending.values[field.key]?.display ?? "—",
                }));
      const summary = previewed?.rows?.length ? [...shown, ...previewed.rows] : shown;
      const lines = definition.fields.find((field) => field.lines)?.lines;
      const notice = definition.notice ? `${definition.notice} ` : "";
      return assistantActionSchema.parse({
        ...base,
        summary,
        // A rule the answers break is shown like a rejected answer; nothing is saved until it is fixed.
        ...(problem ? { note: note ? `${note} ${problem}` : problem } : {}),
        prompt: problem
          ? definition.mode === "step" && !definition.fields.length
            ? `It can't be done until that is fixed: cancel this, then ask again.`
            : `Tell me which detail to change${lines ? `, add ${article(lines.noun)} or remove one` : ""}, or cancel.`
          : definition.mode === "create"
            ? `${notice}Check the details, then confirm to create the ${definition.noun}. You can also tell me which detail to change${
                lines ? `, add ${article(lines.noun)} or remove one (for example "remove ${lines.noun} 2")` : ""
              }, or cancel.`
            : definition.mode === "step"
              ? `${notice}Confirm to ${lower(definition.label)}${definition.fields.length ? ", tell me which detail to change" : ""}, or cancel.`
              : `${notice}Check the changes, then confirm to save them. You can also tell me another detail to change, or cancel.`,
      });
    }
    case "executing":
      return assistantActionSchema.parse({
        ...base,
        message: definition.mode === "step" ? "Sending it to Nexora…" : `Saving the ${definition.noun}…`,
      });
    case "completed":
    case "failed":
      return assistantActionSchema.parse({
        ...base,
        message:
          pending.result?.message ??
          (pending.state === "completed"
            ? "Saved."
            : definition.mode === "step"
              ? "Nothing changed."
              : "Nothing was saved."),
        ...(pending.result?.evidence ? { result: pending.result.evidence } : {}),
        ...(pending.state === "completed" && pending.result?.offers?.length ? { offers: pending.result.offers } : {}),
      });
    case "cancelled":
      return assistantActionSchema.parse({
        ...base,
        message:
          definition.mode === "step"
            ? `Cancelled. ${target?.code ?? `The ${definition.noun}`} was not changed.`
            : `Cancelled. No ${definition.noun} was ${definition.mode === "create" ? "created" : "changed"}.`,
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

/** The answer to a request switched to, saying first that the earlier one was stopped. */
function withNote(answer: AssistantAnswer, note: string): AssistantAnswer {
  switch (answer.status) {
    case "action":
      return {
        ...answer,
        action: assistantActionSchema.parse({
          ...answer.action,
          note: shorten(answer.action.note ? `${note} ${answer.action.note}` : note, 600),
        }),
      };
    case "answered":
      return { ...answer, summary: answer.summary ? `${note} ${answer.summary}` : note };
    case "help":
      return { ...answer, message: shorten(`${note} ${answer.message}`, assistantHelpLimit) };
    // Fixed messages (unavailable, not understood) are shown as they are.
    default:
      return answer;
  }
}

/** Whether the user may do this at all, checked before any question is asked. */
function refusal(definition: ActionDefinition, runtime: ActionRuntime): AssistantAnswer | undefined {
  // Writes are never made on someone else's behalf.
  if (runtime.action.context.realActorId || runtime.action.context.impersonationRequestId)
    return help("I can't create or change records while you are impersonating another user.");
  if (!definition.available(runtime.action.sources))
    return help(
      definition.mode === "step"
        ? `I can't ${lower(definition.label)} ${plural(definition.noun)} from the chat here yet.`
        : `Creating or changing ${plural(definition.noun)} isn't available here yet.`,
    );
  if (!permitted(definition, runtime.action))
    return help(
      `You don't have permission to ${definition.mode === "create" ? "create" : definition.mode === "step" ? (definition.verbs?.[0] ?? lower(definition.label)) : "change"} ${plural(definition.noun)} in this company, so I can't do this for you. Ask an administrator for access.`,
    );
  return undefined;
}

const permitted = (definition: ActionDefinition, action: ActionContext) =>
  definition.permissions.every((permission) => action.context.actor.permissions.includes(permission));

/** How a record's state reads in a sentence ("pending_approval" → "pending approval"). */
const stateWords = (state: string) => state.replaceAll("_", " ");

/**
 * The steps that can follow on a record of this kind in this state, as buttons: only
 * those the user may take (permission and, where the module says so, being the approver).
 */
export function stepOffers(
  record: string | undefined,
  code: string,
  facts: Record<string, string>,
  action: ActionContext,
): ActionOffer[] {
  if (!record || !facts.state || action.context.realActorId || action.context.impersonationRequestId) return [];
  return actionDefinitions
    .filter(
      (step) =>
        step.mode === "step" &&
        step.record === record &&
        step.from?.includes(facts.state!) &&
        !step.manual &&
        step.available(action.sources) &&
        permitted(step, action) &&
        (step.offer?.(facts, action) ?? true),
    )
    .slice(0, 6)
    .map((step) => ({ label: step.label, value: `${step.verbs![0]} ${step.noun} ${code}` }));
}

/** Said when a step is asked for in a state it can't be taken from, with what can be done instead. */
function wrongState(definition: ActionDefinition, target: ActionTarget, action: ActionContext): AssistantAnswer {
  const steps = actionDefinitions.filter(
    (step) =>
      step.mode === "step" &&
      step.record === definition.record &&
      step.from?.includes(target.state ?? "") &&
      step.available(action.sources),
  );
  const instead = steps.length
    ? ` From here it can be: ${steps.map((step) => lower(step.label)).join(", ")}.`
    : ` Nothing more can be done to it from the chat.`;
  // The record's own words for its state, when it has them ("November 2026 isn't open yet").
  const phrase = definition.stateLabel?.(target.state ?? "");
  return help(
    `${phrase ? `${target.code} ${phrase}` : `${target.code} is ${article(stateWords(target.state ?? "unknown"))} ${definition.noun}`}, so I can't ${definition.doing ?? `${definition.verbs?.[0] ?? lower(definition.label)} it`}.${instead}`,
  );
}

const unfinishedStates: readonly string[] = ["collecting", "awaiting_confirmation"];

/**
 * Answers a step need not ask again (F9): the record's own (such as the approver already
 * on a draft), else what the user answered on an earlier try at the same step on the same
 * record. Each is checked again now; one that no longer holds is asked as usual. The
 * summary still shows them all before anything is done.
 */
async function seeded(
  runtime: ActionRuntime,
  definition: ActionDefinition,
  target: ActionTarget,
  given: FieldValues,
): Promise<FieldValues> {
  const wanted = definition.fields.filter((field) => !field.lines && given[field.key] === undefined);
  if (!wanted.length) return {};
  const earlier = (await runtime.store.onRecord(runtime.owner, target.id)).filter(
    (entry) => entry.action === definition.id && (entry.state === "completed" || entry.state === "failed"),
  );
  const values: FieldValues = {};
  for (const field of wanted) {
    const scope = { values: { ...given, ...values } };
    if (!applies(field, scope)) continue;
    for (const candidate of [target.values[field.key], ...earlier.map((entry) => entry.values[field.key])]) {
      if (!candidate) continue;
      const parsed = await field.parse(candidate.meta?.name ?? candidate.display, runtime.action, scope);
      if ("error" in parsed) continue;
      values[field.key] = parsed;
      break;
    }
  }
  return values;
}

/**
 * "Continue BP-2026-00000012", "what's next for BR-…" (F9): carries on from the record's
 * real state. A request the user left unfinished on it (in any conversation) is picked up
 * here while the record still allows it; otherwise the record's state is said with the
 * steps the user can take next, as buttons. Nothing is asked again that is already known.
 */
export async function resumeRecord(
  runtime: ActionRuntime,
  record: string,
  identifier: string,
): Promise<AssistantAnswer> {
  const steps = actionDefinitions.filter(
    (step) => step.mode === "step" && step.record === record && step.available(runtime.action.sources),
  );
  const loader = steps[0];
  if (!loader?.load)
    return help(
      `I can't continue ${identifier} from the chat yet. Open it in Nexora to carry on there; I can show you its details if you ask "show ${identifier}".`,
    );
  if (runtime.action.context.realActorId || runtime.action.context.impersonationRequestId)
    return help("I can't create or change records while you are impersonating another user.");
  // Reading it needs what every step on it needs (its read permission).
  const reading = loader.permissions.filter((permission) =>
    steps.every((step) => step.permissions.includes(permission)),
  );
  if (!reading.every((permission) => runtime.action.context.actor.permissions.includes(permission)))
    return help(
      `You don't have permission to see ${plural(loader.noun)} in this company, so I can't continue it for you.`,
    );
  const target = await loader.load(runtime.action, identifier);
  if (!target)
    return help(
      `I couldn't find exactly one ${loader.noun} with the reference "${identifier}". Check it and try again.`,
    );

  const open = (await runtime.store.onRecord(runtime.owner, target.id)).find(
    (entry) => unfinishedStates.includes(entry.state) && entry.target?.id === target.id,
  );
  if (open) {
    const definition = steps.find((step) => step.id === open.action);
    if (definition?.from?.includes(target.state ?? "") && permitted(definition, runtime.action)) {
      const adopted = await runtime.store.adopt(runtime.owner, open, runtime.conversationId, target);
      if (adopted) {
        const action = await describe(definition, runtime, adopted);
        return {
          status: "action",
          action: assistantActionSchema.parse({
            ...action,
            ...(action.prompt
              ? { prompt: `Carrying on with the request you started earlier. ${action.prompt}`.slice(0, 600) }
              : {}),
          }),
        };
      }
    } else {
      // The record has moved on (approved by someone else, posted…): that request can't be finished.
      await runtime.store.update(runtime.owner, open, { state: "cancelled", asking: null });
    }
  }

  const back = await loader.readBack(runtime.action, target.id);
  const facts = back?.facts ?? { state: target.state ?? "" };
  const offers = stepOffers(record, target.code, facts, runtime.action);
  const details = (target.facts ?? [])
    .filter(
      (fact) => fact.field !== "Reference" && fact.field !== "Stage" && !fact.value.startsWith(`${target.code} · `),
    )
    .map((fact) => `${fact.field}: ${fact.value}`)
    .join(" · ");
  const phrase = loader.stateLabel?.(target.state ?? "");
  const state = phrase
    ? `${target.code}${target.name ? ` · ${target.name}` : ""} ${phrase}${details ? ` (${details})` : ""}.`
    : `${target.code} is ${article(stateWords(target.state ?? "unknown"))} ${loader.noun}${details ? ` (${details})` : ""}.`;
  const note = back?.note ? ` ${back.note}` : "";
  if (offers.length)
    return {
      status: "help",
      message: `${state}${note} Next you can: ${offers.map((offer) => lower(offer.label)).join(", ")}.`,
      links: [],
      choices: offers.map((offer) => ({ label: offer.label, value: offer.value })),
    };
  const following = steps.filter((step) => step.from?.includes(target.state ?? ""));
  // A step never offered as a button (a reversal) is said in words, with how to ask for it.
  const covered = new Set(
    following.flatMap((step) => (permitted(step, runtime.action) ? (step.hintCovers ?? []) : [])),
  );
  const manual = following.filter((step) => step.manual && permitted(step, runtime.action) && !covered.has(step.id));
  if (manual.length)
    return help(
      `${state}${note} ${manual
        .map(
          (step) =>
            step.manualHint?.(target.code, target, runtime.action) ??
            `To ${lower(step.label)} it, ask "${step.verbs?.[0] ?? lower(step.label)} ${step.noun} ${target.code}${
              step.fields.some((field) => field.key === "reason") ? " because …" : ""
            }".`,
        )
        .filter(Boolean)
        .join(" ")}`.trim(),
    );
  const why = following.map((step) => step.refused?.(target)).find(Boolean);
  return help(
    `${state}${note} ${
      following.length
        ? `Its next step isn't one you can take${why ? `. ${why}` : "."}`
        : "Nothing more can be done to it from the chat."
    }`,
  );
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
  if (definition.mode !== "create") {
    if (!request.identifier)
      return help(
        definition.mode === "step"
          ? (definition.unnamed?.(definition.verbs?.[0] ?? lower(definition.label)) ??
              `Tell me which ${definition.noun} to ${lower(definition.label)}, by its reference, for example "${definition.verbs?.[0] ?? "submit"} ${definition.noun} ${definition.example ?? "BP-2026-00000012"}".`)
          : `Tell me which ${definition.noun} to change, by its code or exact name, for example "Change the email of ${definition.noun} CUS-001".`,
      );
    target = await definition.load!(runtime.action, request.identifier);
    if (!target)
      return help(
        definition.missing?.(request.identifier) ??
          `I couldn't find exactly one ${definition.noun} with the ${definition.mode === "step" ? "reference" : "code or name"} "${request.identifier}". Check it and try again.`,
      );
    if (definition.mode === "step" && !definition.from?.includes(target.state ?? ""))
      return wrongState(definition, target, runtime.action);
    const blocked = await definition.ready?.(runtime.action, target);
    if (blocked) return help(blocked);
  }
  const values: FieldValues = {};
  // A step's hidden values (its month, its policy) come first: the request's own fields may be read within them.
  if (definition.mode === "step" && target && definition.given)
    Object.assign(values, definition.given(target, runtime.action));
  let note: string | undefined;
  for (const [key, text] of Object.entries(request.fields ?? {})) {
    // A line's detail stated in the request ("lines.0.amount" from "transfer 1,000 from A to B").
    const inLine = /^([a-z_]+)\.(\d+)\.([a-z_]+)$/.exec(key);
    if (inLine) {
      const group = definition.fields.find((entry) => entry.key === inLine[1] && entry.lines);
      const sub = group?.lines?.fields.find((entry) => entry.key === inLine[3]);
      const index = Number(inLine[2]);
      if (!group?.lines || !sub || !text.trim() || index > lineCount(values, group.key)) continue;
      const scope = { values, line: { index, values: linesOf(values, group.key)[index] ?? {} } };
      if (!applies(sub, scope)) continue;
      const parsed = await sub.parse(text, runtime.action, scope);
      if ("error" in parsed) {
        note ??= `${sub.label}: ${parsed.error}`;
        continue;
      }
      values[key] = parsed;
      if (lineCount(values, group.key) <= index)
        values[`${group.key}.n`] = { value: String(index + 1), display: String(index + 1) };
      continue;
    }
    const field = definition.fields.find((entry) => entry.key === key && !entry.lines);
    if (!field || !text.trim() || !applies(field, { values })) continue;
    const parsed = await field.parse(text, runtime.action, { values });
    // A value that does not validate is asked for again, saying why.
    if (!("error" in parsed)) values[key] = parsed;
    else note ??= `${field.label}: ${parsed.error}`;
  }
  if (definition.mode === "step" && target && !definition.fresh)
    Object.assign(values, await seeded(runtime, definition, target, values));
  note ??= await definition.caution?.(runtime.action);
  const next = nextQuestion(definition, values);
  const asks = definition.mode !== "update";
  const state = asks
    ? next
      ? "collecting"
      : "awaiting_confirmation"
    : Object.keys(values).length
      ? "awaiting_confirmation"
      : "collecting";
  const asking = asks ? (next ?? null) : state === "collecting" ? choosingField : null;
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
  // "Continue BP-…" about the record this request is on is not an answer: show where it stopped (F9).
  const resumed = pending.target ? matchResumeRequest(reply) : undefined;
  if (resumed && "identifier" in resumed && resumed.identifier === pending.target!.code.toUpperCase())
    return answerOf(definition, runtime, pending);

  // Asked whether to switch to a new request typed meanwhile.
  if (pending.asking === switchingTo) {
    const typed = pending.values[switchText]?.value;
    if (switchYes.test(reply) && typed && runtime.switching) {
      const stopped = await runtime.store.update(runtime.owner, pending, { state: "cancelled", asking: null });
      if (!stopped)
        return answerOf(definition, runtime, (await runtime.store.get(runtime.owner, pending.id)) ?? pending);
      const stoppedNote = `I stopped the ${definition.noun}${pending.target ? ` step on ${pending.target.code}` : ""}; nothing was saved.`;
      return withNote(await runtime.switching.answer(typed), stoppedNote);
    }
    // Anything else goes back to where the request was, and is read there as usual.
    const back = pending.values[switchBack]?.value;
    const values = withoutSwitch(pending.values);
    const restored = await runtime.store.update(
      runtime.owner,
      pending,
      back ? { values, asking: back, state: "collecting" } : { values, asking: null, state: "awaiting_confirmation" },
    );
    if (!restored)
      return answerOf(definition, runtime, (await runtime.store.get(runtime.owner, pending.id)) ?? pending);
    if (carryOn.test(reply) || switchYes.test(reply)) return answerOf(definition, runtime, restored);
    return continueAction(runtime, definition, restored, reply);
  }
  /**
   * A reply that isn't an answer but reads as a new request or question: offer to stop this one
   * and do that instead, rather than only repeating why the answer wasn't taken.
   */
  const switchOffer = async (): Promise<AssistantAnswer | undefined> => {
    const described = runtime.switching?.recognise(reply);
    if (!described) return undefined;
    return save({
      values: {
        ...pending.values,
        [switchText]: { value: reply.slice(0, 1000), display: described },
        [switchBack]: {
          value: pending.state === "awaiting_confirmation" ? "" : (pending.asking ?? ""),
          display: pending.state,
        },
      },
      asking: switchingTo,
      state: "collecting",
    });
  };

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
            `${capital(article(definition.noun))} can have at most ${group.lines.max} ${plural(group.lines.noun)} here.`,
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
    return (await switchOffer()) ?? save({}, "Please confirm, cancel, or tell me which detail to change.");
  }

  // Collecting.
  if (pending.asking === choosingField) {
    const field = fieldNamed(reply);
    return field
      ? save({ asking: field.key })
      : ((await switchOffer()) ?? save({}, "Choose one of the details listed."));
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
    return (await switchOffer()) ?? save({}, `Say "add another" or "that's all".`);
  }
  // "No" skips an optional question, unless No is one of its answers (a yes/no question whose default is yes).
  const answeredNo =
    /^no$/i.test(reply.trim()) &&
    question.field.choices &&
    (await question.field.choices(runtime.action, question.scope)).some(
      (choice) => choice.value === "no" || choice.label.toLowerCase() === "no",
    )
      ? await question.field.parse(reply.trim(), runtime.action, question.scope)
      : undefined;
  let values: FieldValues;
  if (answeredNo && !("error" in answeredNo)) values = { ...pending.values, [question.key]: answeredNo };
  else if (skipRest.test(reply.trim()) && !question.field.required && definition.mode === "create")
    values = skipOptional(definition, { ...pending.values, [question.key]: null });
  else if (skip.test(reply) && !question.field.required) values = { ...pending.values, [question.key]: null };
  // Step 7: "confirm" typed at an optional note ("Any approval note? Skip if none.") means go on, not a note
  // saying "confirm". The summary still waits for its own confirmation, so nothing is saved by it.
  else if (confirming.test(reply.trim()) && !question.field.required && !question.field.choices)
    values = { ...pending.values, [question.key]: null };
  // Step 7: "skip" on a required written answer is never saved as its text ("Describe the line." → "skip").
  else if (
    (skipWord.test(reply.trim()) || skipRest.test(reply.trim())) &&
    question.field.required &&
    !question.field.choices
  )
    return save({}, `${question.field.label} is needed, so it can't be skipped.`);
  else {
    const parsed = await question.field.parse(
      await byNumber(question.field, reply, runtime.action, question.scope),
      runtime.action,
      question.scope,
    );
    if ("error" in parsed) return (await switchOffer()) ?? save({}, parsed.error);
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

/**
 * "2" or "#2" for a choice or record question means the second option shown (as people
 * answer a numbered list); the option's label is then read as if typed. Amounts, dates
 * and free text are never read this way.
 */
async function byNumber(field: ActionField, reply: string, action: ActionContext, scope: FieldScope) {
  const number = /^#?(\d{1,2})[.)]?$/.exec(reply.trim());
  if (!number || (field.input !== "choice" && field.input !== "record") || !field.choices) return reply;
  const offered = (await field.choices(action, scope)).slice(0, 12);
  return offered[Number(number[1]) - 1]?.label ?? reply;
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
  if (seen?.state === "awaiting_confirmation" && definition.problem?.(seen.values, seen.target))
    return describe(definition, runtime, seen);
  // Nor while the module's own check, read again now, refuses it (a period with unposted entries, A6). A
  // check that can't be read doesn't stop it: the module still decides when it is sent.
  if (seen?.state === "awaiting_confirmation" && definition.preview) {
    const previewed = await definition.preview(runtime.action, seen.values).catch(() => undefined);
    if (previewed?.problem) return describe(definition, runtime, seen);
  }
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
      const done = definition.done ?? (definition.mode === "create" ? "Created" : "Updated");
      // The next steps the user may take now, as buttons; they replace the written hint.
      const offers = stepOffers(
        definition.follows ?? definition.record,
        back.evidence.label,
        back.facts ?? {},
        runtime.action,
      );
      result = {
        evidence: back.evidence,
        message: [
          // A step that makes another kind of record says that record ("Drafted salary SLA-001 for …").
          `${done} ${definition.follows ? "" : `${noun} `}${back.evidence.label}${back.name ? ` ${back.name}` : ""}.`,
          back.note && back.note.length > 240 ? `${back.note.slice(0, 239)}…` : back.note,
          offers.length ? undefined : definition.nextStep,
        ]
          .filter(Boolean)
          .join(" ")
          .slice(0, 600),
        ...(offers.length ? { offers } : {}),
      };
    }
  } catch (error) {
    state = "failed";
    const explained = claimed.target ? definition.refused?.(claimed.target) : undefined;
    result = {
      message: (definition.mode === "step"
        ? `Nexora did not ${lower(definition.label)} ${claimed.target?.code ?? `the ${noun}`}: ${reason(error)}${explained ? ` ${explained}` : ""}`
        : `Nexora did not save the ${noun}: ${reason(error)}`
      ).slice(0, 600),
    };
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
    const recheck = edited && definition.mode !== "update" && Boolean(shown);
    if (!changed && !recheck) continue;
    const text = (changed ? sent! : shown).trim();
    if (!text && definition.mode !== "update") {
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
