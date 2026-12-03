import { assistantConversationRetentionDays } from "@nexora/contracts";
import { z } from "zod";

const schema = z.object({
  retentionDays: z.number().int().min(1).max(3_650),
  everyMs: z
    .number()
    .int()
    .min(60_000)
    .max(7 * 86_400_000),
  tenantLimit: z.number().int().min(1).max(100_000),
  batchSize: z.number().int().min(1).max(10_000),
});

export type AssistantRetentionConfig = z.infer<typeof schema>;

/** Conversation retention runs daily by default and keeps conversations for the documented number of days. */
export function readAssistantRetentionConfig(): AssistantRetentionConfig {
  return schema.parse({
    retentionDays: Number(process.env.ASSISTANT_CONVERSATION_RETENTION_DAYS ?? assistantConversationRetentionDays),
    everyMs: Number(process.env.ASSISTANT_RETENTION_EVERY_MS ?? 86_400_000),
    tenantLimit: Number(process.env.ASSISTANT_RETENTION_TENANT_LIMIT ?? 10_000),
    batchSize: Number(process.env.ASSISTANT_RETENTION_BATCH_SIZE ?? 1_000),
  });
}
