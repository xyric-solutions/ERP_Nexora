import { createHmac } from "node:crypto";
import type { LoginThrottleKey, LoginThrottleStore } from "@nexora/auth";

/** Questions one user may ask in a minute, across companies and sessions. */
export const assistantQuestionsPerMinute = 30;

export interface AssistantRateLimiter {
  /** Counts one question. Returns the seconds to wait when the user is over the limit, otherwise null. */
  take(tenantId: string, userId: string, now?: Date): Promise<number | null>;
}

/**
 * A per-user question limit on the shared Redis throttle store (the same store
 * and script as login and registration throttling). Every question counts; the
 * one past the limit blocks the user until the minute is over. Keys are an HMAC
 * of tenant and user, so Redis never holds identifiers.
 */
export function createAssistantRateLimiter(
  store: Pick<LoginThrottleStore, "findBlockedUntil" | "recordFailure">,
  secret: string,
  questionsPerMinute = assistantQuestionsPerMinute,
): AssistantRateLimiter {
  const policy = {
    // The store blocks on the attempt that reaches the maximum, so the maximum is one past the allowance.
    maximumFailures: questionsPerMinute + 1,
    windowMs: 60_000,
    blockMs: 60_000,
  };
  return {
    async take(tenantId, userId, now = new Date()) {
      const key: LoginThrottleKey = {
        scope: "identifier",
        keyHash: createHmac("sha256", secret).update(`assistant\0${tenantId}\0${userId}`).digest("hex"),
      };
      const seconds = (until: Date) => Math.max(1, Math.ceil((until.getTime() - now.getTime()) / 1000));
      const blocked = await store.findBlockedUntil([key], now);
      if (blocked) return seconds(blocked);
      const reached = await store.recordFailure([key], now, policy);
      return reached ? seconds(reached) : null;
    },
  };
}
