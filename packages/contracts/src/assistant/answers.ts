import { z } from "zod";

export const assistantQuestionLimit = 1200;
export const assistantEvidenceLimit = 20;
export const assistantContextLimit = 8;
export const assistantSuggestionLimit = 4;
/** Rows an action's summary can show (a document's header, every line and its totals). */
export const assistantActionSummaryLimit = 80;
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
  // Phase S (S5): customer receipts (Finance settlements of customer invoices), cited by the assistant.
  "customer-receipt",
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
  // Phase I: product categories, units of measure and stock transfers (ST-), cited by the assistant.
  "product-category",
  "unit",
  "stock-transfer",
  "bank-account",
  "bank-payment",
  "bank-receipt",
  "bank-transfer",
  "bank-revaluation",
  "bank-reconciliation",
  "bank-statement-import",
  "employee",
  "employee-draft",
  // A user, or the request for one (report of 2026-12-11, R10).
  "user",
  // Phase H (H4): HR's masters and organisation units, cited by the assistant's actions.
  "hr-designation",
  "hr-job-grade",
  "hr-job",
  "hr-cost-centre",
  "hr-work-location",
  "hr-organization-unit",
  // H6: recruitment records.
  "hr-requisition",
  "hr-job-opening",
  "hr-candidate",
  "hr-application",
  "hr-offer",
  // H7: attendance.
  "hr-attendance-correction",
  "hr-overtime",
  "hr-attendance-period",
  "hr-shift",
  "hr-shift-allocation",
  // H8: leave.
  "hr-leave-request",
  "hr-leave-type",
  "hr-leave-balance",
  // H9: payroll.
  "hr-pay-component",
  "hr-salary-structure",
  "hr-payroll-adjustment",
  "hr-loan",
  "hr-payroll-run",
  "hr-payroll-journal",
  "hr-payroll-payment",
  "hr-payslip",
  // H10: employee lifecycle cases.
  "hr-onboarding",
  "hr-probation",
  "hr-resignation",
  "hr-termination",
  "hr-clearance",
  "manufacturing-order",
  "production-plan",
  "bill-of-materials",
  "exchange-rate",
  "fiscal-period",
  // Phase A (A3): recurring journal templates.
  "recurring-journal",
  // Phase A (A4): the chart of accounts' categories and sections.
  "account-category",
  "account-section",
  "subledger-operation",
  // Phase FA: depreciation runs and asset categories.
  "asset-depreciation-run",
  "asset-category",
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
  /** More optional questions follow: "Skip the rest" leaves them all empty, up to the next required one. */
  skip_rest: z.boolean().optional(),
  summary: z
    .array(
      z.strictObject({
        field: z.string().trim().min(1).max(120),
        value: z.string().max(500),
        before: z.string().max(500).optional(),
        /** The part of the record the row belongs to (such as "Line 2" or "Record"), for grouping. */
        section: z.string().trim().min(1).max(80).optional(),
      }),
    )
    .max(assistantActionSummaryLimit)
    .optional(),
  /** The saved record, read back from the database. */
  result: assistantEvidenceSchema.optional(),
  /** The outcome in words: saved, failed (with the real reason), cancelled or expired. */
  message: z.string().trim().min(1).max(600).optional(),
  /**
   * After a record is saved or moved on (submitted, approved…): the next steps the user
   * may take on it. Choosing one sends `value` as the next chat message, which starts
   * that step with its own summary and confirmation.
   */
  offers: z
    .array(z.strictObject({ label: z.string().trim().min(1).max(80), value: z.string().trim().min(1).max(200) }))
    .max(6)
    .optional(),
});
export type AssistantAction = z.infer<typeof assistantActionSchema>;

/** Rows a grouped-totals table can show. */
export const assistantTableLimit = 50;
const tableCell = z.string().trim().max(200);
export const assistantTableSchema = z
  .strictObject({
    caption: z.string().trim().min(1).max(200),
    columns: z.array(z.string().trim().min(1).max(60)).min(2).max(6),
    rows: z.array(z.array(tableCell).min(2).max(6)).min(1).max(assistantTableLimit),
    /** The totals row. */
    total: z.array(tableCell).min(2).max(6).optional(),
  })
  .refine(
    (table) =>
      table.rows.every((row) => row.length === table.columns.length) &&
      (!table.total || table.total.length === table.columns.length),
    { message: "Every row has one cell per column." },
  );
export type AssistantTable = z.infer<typeof assistantTableSchema>;

export const assistantAnswerSchema = z.discriminatedUnion("status", [
  z
    .strictObject({
      status: z.literal("answered"),
      summary: z.string().trim().min(1).optional(),
      /** Grouped figures ("payments by bank account"), one row per group, with an optional total row. */
      table: assistantTableSchema.optional(),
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
    /**
     * Which record was meant (F6): each choice is the question asked again with that meaning.
     * Or the next steps on a record being continued (F9), which may be only one.
     */
    choices: z
      .array(z.strictObject({ label: z.string().trim().min(1).max(80), value: question }))
      .min(1)
      .max(assistantSuggestionLimit)
      .optional(),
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
