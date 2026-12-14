import { z } from "zod";

export const deleteFinancialDraftRequestSchema = z.strictObject({
  expected_version: z.number().int().positive(),
  reason: z.string().trim().min(3).max(500),
});
export const deleteSubledgerDraftRequestSchema = deleteFinancialDraftRequestSchema.extend({
  company_id: z.string().trim().min(1).max(128),
});
export const financialDraftDeletionResultSchema = z.strictObject({
  id: z.string(),
  deleted: z.literal(true),
  version: z.number().int().positive(),
  audit_event_id: z.string(),
  replayed: z.boolean(),
});
export type DeleteFinancialDraftRequest = z.infer<typeof deleteFinancialDraftRequestSchema>;
export type DeleteSubledgerDraftRequest = z.infer<typeof deleteSubledgerDraftRequestSchema>;
export type FinancialDraftDeletionResult = z.infer<typeof financialDraftDeletionResultSchema>;
