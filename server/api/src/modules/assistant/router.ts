import { Router } from "express";
import { assistantAnswerSchema, assistantQuestionSchema } from "@nexora/contracts";
import { HttpError } from "../../http/errors.js";
import { loadBankingSessionContext, type BankingSessionContextDependencies } from "../banking/session-context.js";
import { InventoryError } from "../inventory/errors.js";
import { ProcurementError } from "../procurement/source-repository.js";
import type { AssistantRateLimiter } from "./rate-limit.js";
import { answerAssistantQuestion, type AssistantSources } from "./service.js";

export function createAssistantRouter(
  dependencies: BankingSessionContextDependencies & {
    sources: AssistantSources;
    allowedOrigins: ReadonlySet<string>;
    /** Per-user question limit; without one (tests, local tools) questions are not limited. */
    rateLimiter?: AssistantRateLimiter | undefined;
  },
) {
  const router = Router();
  router.post("/questions", async (req, res) => {
    res.setHeader("cache-control", "no-store");
    const origin = req.get("origin");
    if (origin && !dependencies.allowedOrigins.has(origin))
      throw new HttpError(403, "ORIGIN_VALIDATION_FAILED", "Request origin validation failed.");
    const input = assistantQuestionSchema.parse(req.body);
    const context = await loadBankingSessionContext(req, dependencies, false, input.company_id);
    if (dependencies.rateLimiter) {
      let retryAfter: number | null;
      try {
        retryAfter = await dependencies.rateLimiter.take(context.tenantId, context.actor.userId);
      } catch {
        // Like login throttling, an unreadable limit does not let requests through.
        throw new HttpError(503, "ASSISTANT_RATE_LIMIT_UNAVAILABLE", "The assistant is temporarily unavailable.");
      }
      if (retryAfter !== null) {
        res.setHeader("retry-after", String(retryAfter));
        throw new HttpError(429, "ASSISTANT_RATE_LIMITED", "Too many questions. Try again shortly.");
      }
    }
    try {
      const answer = await answerAssistantQuestion(dependencies.sources, context, input);
      res.json(assistantAnswerSchema.parse(answer));
    } catch (error) {
      if ((error instanceof InventoryError || error instanceof ProcurementError) && error.status === 503)
        throw new HttpError(503, "ASSISTANT_SOURCE_UNAVAILABLE", "The requested source is temporarily unavailable.");
      throw error;
    }
  });
  return router;
}
