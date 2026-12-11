import { z } from "zod";

import {
  assistantActionSchema,
  assistantAnswerSchema,
  assistantContextLimit,
  assistantQuestionLimit,
  type AssistantAnswer,
  type AssistantQuestion,
} from "./answers.js";

/**
 * The follow-up context for the next question in a conversation. An answer about
 * exactly one record can be followed up ("And its status?"); the context is then
 * the run of answered questions before it, up to the context limit, and the record.
 * An answer listing several records can be followed up by position ("Show me the
 * first one"); the context is then that question alone, with no record (so is an
 * answer that found none, such as an empty filtered list). Turns are
 * in order; an unanswered turn (pending, failed) ends the run.
 */
export function assistantFollowUpContext(
  turns: readonly { question: string; answer?: AssistantAnswer | string | undefined }[],
): Pick<AssistantQuestion, "prior_questions" | "prior_record"> {
  const answered = (answer: AssistantAnswer | string | undefined): answer is AssistantAnswer & { status: "answered" } =>
    typeof answer === "object" && answer.status === "answered";
  const last = turns.at(-1)?.answer;
  if (!answered(last)) return {};
  // A list (or a count of none) is followed up by position, never by "it".
  if (last.evidence.length !== 1) return { prior_questions: [turns.at(-1)!.question] };
  const prior: string[] = [];
  for (let index = turns.length - 1; index >= 0 && prior.length < assistantContextLimit; index--) {
    if (!answered(turns[index]!.answer)) break;
    prior.unshift(turns[index]!.question);
  }
  const [record] = last.evidence;
  return { prior_questions: prior, prior_record: { source: record!.source, record_id: record!.record_id } };
}

/** Most recent conversations listed in the history panel. */
export const assistantConversationListLimit = 50;
/** Messages a conversation may hold (each question and each answer is one). */
export const assistantConversationMessageLimit = 400;
export const assistantConversationTitleLimit = 120;
/** Days a conversation is kept after its last message; the worker deletes older ones with their messages. */
export const assistantConversationRetentionDays = 180;

const identity = z.string().trim().min(1).max(128);
const question = z.string().trim().min(1).max(assistantQuestionLimit);
const title = z.string().trim().min(1).max(assistantConversationTitleLimit);
const timestamp = z.iso.datetime({ offset: true });

export const assistantConversationSchema = z.strictObject({
  id: z.uuid(),
  company_id: identity,
  /** Null until the first question names it. */
  title: title.nullable(),
  archived: z.boolean(),
  created_at: timestamp,
  updated_at: timestamp,
});
export type AssistantConversation = z.infer<typeof assistantConversationSchema>;

export const assistantConversationDirectorySchema = z.strictObject({
  items: z.array(assistantConversationSchema).max(assistantConversationListLimit),
});
export type AssistantConversationDirectory = z.infer<typeof assistantConversationDirectorySchema>;

export const assistantMessageSchema = z.discriminatedUnion("role", [
  z.strictObject({ role: z.literal("user"), sequence: z.number().int().positive(), question, created_at: timestamp }),
  z.strictObject({
    role: z.literal("assistant"),
    sequence: z.number().int().positive(),
    answer: assistantAnswerSchema,
    created_at: timestamp,
  }),
]);
export type AssistantMessage = z.infer<typeof assistantMessageSchema>;

export const assistantConversationDetailSchema = z.strictObject({
  conversation: assistantConversationSchema,
  messages: z.array(assistantMessageSchema).max(assistantConversationMessageLimit),
});
export type AssistantConversationDetail = z.infer<typeof assistantConversationDetailSchema>;

/** Every conversation route is scoped to one company (and the signed-in user). */
export const assistantConversationScopeSchema = z.strictObject({ company_id: identity });
export type AssistantConversationScope = z.infer<typeof assistantConversationScopeSchema>;

export const assistantConversationListQuerySchema = assistantConversationScopeSchema.extend({
  archived: z.enum(["true", "false"]).default("false"),
});
export type AssistantConversationListQuery = z.infer<typeof assistantConversationListQuerySchema>;

export const createAssistantConversationRequestSchema = z.strictObject({
  company_id: identity,
  title: title.optional(),
});
export type CreateAssistantConversationRequest = z.infer<typeof createAssistantConversationRequestSchema>;

export const updateAssistantConversationRequestSchema = z
  .strictObject({ title: title.optional(), archived: z.boolean().optional() })
  .refine((body) => body.title !== undefined || body.archived !== undefined, {
    message: "at least one field must be changed",
  });
export type UpdateAssistantConversationRequest = z.infer<typeof updateAssistantConversationRequestSchema>;

/**
 * Ask in a conversation. Follow-up context (earlier questions, the record the last
 * answer showed) comes from the stored conversation, not from the client.
 */
export const postAssistantMessageRequestSchema = z.strictObject({ question });
export type PostAssistantMessageRequest = z.infer<typeof postAssistantMessageRequestSchema>;

/** Confirm or cancel an action at the version the user saw. */
export const assistantActionDecisionSchema = z.strictObject({ version: z.number().int().positive() });
export type AssistantActionDecision = z.infer<typeof assistantActionDecisionSchema>;

/**
 * Details one edit form may hold: every detail of a document with its full set of lines
 * (a bank receipt asks 8 details on each of up to 20 lines since every form field is asked, F8).
 */
export const assistantActionFormFieldLimit = 240;
/** A detail of a pending action: "phone", or a line's detail such as "lines.0.quantity". */
const actionFieldKey = z
  .string()
  .max(80)
  .regex(/^[a-z][a-z0-9_]*(?:\.\d{1,2}\.[a-z][a-z0-9_]*)?$/);

/**
 * One detail of a request awaiting confirmation, as the edit form shows it. `text`
 * is the current answer in a form the assistant accepts back (a date as YYYY-MM-DD,
 * a record or option by its label), so an unchanged detail reads the same.
 */
export const assistantActionFormFieldSchema = z.strictObject({
  key: actionFieldKey,
  label: z.string().trim().min(1).max(120),
  /** The line a line's detail belongs to, such as "Item 2". */
  group: z.string().trim().min(1).max(120).optional(),
  input: z.enum(["text", "date", "amount", "choice", "record"]),
  text: z.string().max(assistantQuestionLimit),
  required: z.boolean(),
  /** Answers to pick from (labels); with `open`, any other code or name may be typed too. */
  options: z.array(z.string().trim().min(1).max(200)).max(25).optional(),
  open: z.boolean().optional(),
});
export type AssistantActionFormField = z.infer<typeof assistantActionFormFieldSchema>;

/** The details of a request awaiting confirmation that can be edited by hand, at the action's version. */
export const assistantActionFormSchema = z.strictObject({
  id: z.uuid(),
  version: z.number().int().positive(),
  fields: z.array(assistantActionFormFieldSchema).max(assistantActionFormFieldLimit),
});
export type AssistantActionForm = z.infer<typeof assistantActionFormSchema>;

/**
 * Details changed by hand on a request awaiting confirmation, at the version the user
 * saw. Each is checked exactly as the same answer in chat would be; nothing is changed
 * unless every one is accepted.
 */
export const assistantActionEditSchema = z.strictObject({
  version: z.number().int().positive(),
  values: z
    .record(actionFieldKey, z.string().max(assistantQuestionLimit))
    .refine((values) => Object.keys(values).length <= assistantActionFormFieldLimit, {
      message: `at most ${assistantActionFormFieldLimit} details can be changed at once`,
    }),
});
export type AssistantActionEdit = z.infer<typeof assistantActionEditSchema>;

/**
 * The request as it now stands. With errors nothing was changed: an error naming a
 * field belongs to that detail; one without a field applies to the whole request
 * (for example, it was changed meanwhile in chat or another tab).
 */
export const assistantActionEditResultSchema = z.strictObject({
  action: assistantActionSchema,
  errors: z
    .array(z.strictObject({ field: actionFieldKey.optional(), message: z.string().trim().min(1).max(600) }))
    .max(assistantActionFormFieldLimit),
});
export type AssistantActionEditResult = z.infer<typeof assistantActionEditResultSchema>;

/** The stored question and answer, and the conversation as it now stands. */
export const assistantMessageTurnSchema = z.strictObject({
  conversation: assistantConversationSchema,
  messages: z.tuple([assistantMessageSchema, assistantMessageSchema]),
});
export type AssistantMessageTurn = z.infer<typeof assistantMessageTurnSchema>;
