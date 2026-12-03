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
  "employee-draft",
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

export const assistantHelpLimit = 4000;
export const assistantHelpLinkLimit = 6;
export const assistantGreetingMessage =
  "Hello! I can find records in your Nexora data, explain how Nexora works, and point you to the right page. What would you like to know?";
const pageIdentity = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[a-z0-9][a-z0-9-]*$/);
export const assistantHelpLinkSchema = z.strictObject({
  label: z.string().trim().min(1).max(120),
  module_id: pageIdentity,
  page_id: pageIdentity,
});
export type AssistantHelpLink = z.infer<typeof assistantHelpLinkSchema>;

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

export const assistantActionStates = [
  "collecting",
  "awaiting_confirmation",
  "executing",
  "completed",
  "failed",
  "cancelled",
  "expired",
] as const;
export type AssistantActionState = (typeof assistantActionStates)[number];

/**
 * A record the assistant is creating or changing for the user. While collecting it
 * asks one question at a time (with choices where they help); then it shows a summary
 * (before → after for changes) and saves only when the user confirms with `version`.
 */
export const assistantActionSchema = z.strictObject({
  id: z.uuid(),
  label: z.string().trim().min(1).max(120),
  state: z.enum(assistantActionStates),
  version: z.number().int().positive(),
  /** The next question or instruction. */
  prompt: z.string().trim().min(1).max(600).optional(),
  /** Why the last answer was not accepted, or what must be fixed before saving. */
  note: z.string().trim().min(1).max(600).optional(),
  choices: z
    .array(z.strictObject({ label: z.string().trim().min(1).max(120), value: z.string().trim().min(1).max(200) }))
    .max(12)
    .optional(),
  /** The question can be skipped (an optional field). */
  skippable: z.boolean().optional(),
  summary: z
    .array(
      z.strictObject({
        field: z.string().trim().min(1).max(120),
        value: z.string().max(500),
        before: z.string().max(500).optional(),
      }),
    )
    .max(40)
    .optional(),
  /** The saved record, read back from the database. */
  result: assistantEvidenceSchema.optional(),
  /** The outcome in words: saved, failed (with the real reason), cancelled or expired. */
  message: z.string().trim().min(1).max(600).optional(),
});
export type AssistantAction = z.infer<typeof assistantActionSchema>;

export const assistantAnswerSchema = z.discriminatedUnion("status", [
  z
    .strictObject({
      status: z.literal("answered"),
      summary: z.string().trim().min(1).optional(),
      /** The records behind the answer; none only for a computed total that is zero (then the summary says so). */
      evidence: z.array(assistantEvidenceSchema).max(assistantEvidenceLimit),
      has_more: z.boolean(),
    })
    .refine((answer) => answer.evidence.length > 0 || Boolean(answer.summary), {
      message: "An answer without records must say what was found.",
      path: ["evidence"],
    }),
  z.strictObject({ status: z.literal("unavailable"), message: z.literal(assistantUnavailableMessage) }),
  z.strictObject({
    status: z.literal("not_understood"),
    message: z.literal(assistantNotUnderstoodMessage),
    suggestions: z.array(question).min(1).max(assistantSuggestionLimit),
  }),
  z.strictObject({ status: z.literal("out_of_scope"), message: z.literal(assistantOutOfScopeMessage) }),
  z.strictObject({ status: z.literal("action"), action: assistantActionSchema }),
  z.strictObject({
    status: z.literal("language_unsupported"),
    message: z.literal(assistantLanguageUnsupportedMessage),
  }),
  /**
   * Guidance about Nexora itself (how to do something, where to find it), or a
   * greeting. Links are in-app pages named by module and page; the client builds
   * and checks the route.
   */
  z.strictObject({
    status: z.literal("help"),
    message: z.string().trim().min(1).max(assistantHelpLimit),
    links: z.array(assistantHelpLinkSchema).max(assistantHelpLinkLimit),
    /** Set when the assistant could do this task itself once asked to (for example "create customer"). */
    offer_action: z.string().trim().min(1).max(80).optional(),
  }),
  /**
   * Recommendations drawn only from the company's own figures. Every number in the
   * message appears in the data the advice was built from; based_on links to it.
   */
  z.strictObject({
    status: z.literal("advice"),
    message: z.string().trim().min(1).max(assistantHelpLimit),
    /** The figures the advice was built from, exactly as read. */
    figures: z
      .array(z.strictObject({ label: z.string().trim().min(1).max(200), value: z.string().trim().min(1).max(200) }))
      .min(1)
      .max(40),
    /** Records behind the figures, where there is one to open. */
    based_on: z.array(assistantEvidenceSchema).max(assistantEvidenceLimit),
  }),
]);

export type AssistantQuestion = z.infer<typeof assistantQuestionSchema>;
export type AssistantAnswer = z.infer<typeof assistantAnswerSchema>;
export type AssistantEvidence = z.infer<typeof assistantEvidenceSchema>;
