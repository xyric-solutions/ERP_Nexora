import { z } from "zod";

import {
  assistantAnswerSchema,
  assistantContextLimit,
  assistantQuestionLimit,
  type AssistantAnswer,
  type AssistantQuestion,
} from "./answers.js";

/**
 * The follow-up context for the next question in a conversation. Only an answer
 * about exactly one record can be followed up ("And its status?"); the context is
 * then the run of answered questions before it, up to the context limit. Turns are
 * in order; an unanswered turn (pending, failed) ends the run.
 */
export function assistantFollowUpContext(
  turns: readonly { question: string; answer?: AssistantAnswer | string | undefined }[],
): Pick<AssistantQuestion, "prior_questions" | "prior_record"> {
  const answered = (answer: AssistantAnswer | string | undefined): answer is AssistantAnswer & { status: "answered" } =>
    typeof answer === "object" && answer.status === "answered";
  const last = turns.at(-1)?.answer;
  if (!answered(last) || last.evidence.length !== 1) return {};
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

/** The stored question and answer, and the conversation as it now stands. */
export const assistantMessageTurnSchema = z.strictObject({
  conversation: assistantConversationSchema,
  messages: z.tuple([assistantMessageSchema, assistantMessageSchema]),
});
export type AssistantMessageTurn = z.infer<typeof assistantMessageTurnSchema>;
