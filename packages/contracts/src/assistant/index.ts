import { z } from "zod";

export const assistantQuestionLimit = 1200;
export const assistantEvidenceLimit = 20;
export const assistantContextLimit = 8;
export const assistantSuggestionLimit = 4;
/** The question was understood but no matching record exists or is visible to the user. */
export const assistantUnavailableMessage =
  "I couldn't find this information in your Nexora database. Please verify the details or check whether the relevant record has been created.";
/** The question could not be interpreted; suggested questions accompany it. */
export const assistantNotUnderstoodMessage = "I didn't understand that request. You can ask, for example:";
export const assistantOutOfScopeMessage =
  "I'm designed specifically to assist with Nexora ERP, including its modules, features, workflows, and business operations. Please ask a question related to Nexora so I can assist you.";
export const assistantLanguageUnsupportedMessage =
  "Please communicate in English. Nexora AI Assistant currently supports English-language interactions only.";

const identity = z.string().trim().min(1).max(128);
const question = z.string().trim().min(1).max(assistantQuestionLimit);

export const assistantSourceSchema = z.enum([
  "sales-order",
  "sales-invoice",
  "quotation",
  "sales-delivery",
  "sales-return",
  "sales-credit",
  "recurring-bill",
  "purchase-order",
  "purchase-request",
  "purchase-quotation",
  "goods-receipt",
  "supplier-bill",
  "supplier-payment",
  "multi-supplier-payment",
  "customer",
  "supplier",
  "product",
  "warehouse",
  "stock-movement",
  "bank-account",
  "bank-payment",
  "bank-receipt",
  "bank-transfer",
  "employee",
  "manufacturing-order",
  "production-plan",
  "bill-of-materials",
  "fleet-vehicle",
  "fleet-driver",
  "fleet-fuel",
  "fleet-maintenance",
  "asset",
  "budget-version",
  "tax-definition",
  "journal",
  "expense-account",
  "nominal-account",
  "project",
  "location",
]);

const recordReference = z.strictObject({
  source: assistantSourceSchema,
  record_id: identity,
});

export const assistantQuestionSchema = z.strictObject({
  company_id: identity,
  question,
  previous_question: question.optional(),
  prior_questions: z.array(question).max(assistantContextLimit).optional(),
  prior_record: recordReference.optional(),
});

export const assistantEvidenceSchema = recordReference.extend({
  label: z.string().min(1),
  detail: z.string().min(1),
});

export const assistantAnswerSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("answered"),
    summary: z.string().trim().min(1).optional(),
    evidence: z.array(assistantEvidenceSchema).min(1).max(assistantEvidenceLimit),
    has_more: z.boolean(),
  }),
  z.strictObject({ status: z.literal("unavailable"), message: z.literal(assistantUnavailableMessage) }),
  z.strictObject({
    status: z.literal("not_understood"),
    message: z.literal(assistantNotUnderstoodMessage),
    suggestions: z.array(question).min(1).max(assistantSuggestionLimit),
  }),
  z.strictObject({ status: z.literal("out_of_scope"), message: z.literal(assistantOutOfScopeMessage) }),
  z.strictObject({ status: z.literal("language_unsupported"), message: z.literal(assistantLanguageUnsupportedMessage) }),
]);

export type AssistantQuestion = z.infer<typeof assistantQuestionSchema>;
export type AssistantAnswer = z.infer<typeof assistantAnswerSchema>;
export type AssistantEvidence = z.infer<typeof assistantEvidenceSchema>;
