import { Router } from "express";
import { assistantAnswerSchema, assistantQuestionSchema } from "@nexora/contracts";
import { HttpError } from "../../http/errors.js";
import { loadBankingSessionContext, type BankingSessionContextDependencies } from "../banking/session-context.js";
import { InventoryError } from "../inventory/errors.js";
import { ProcurementError } from "../procurement/source-repository.js";
import { answerAssistantQuestion, type AssistantSources } from "./service.js";

export function createAssistantRouter(
  dependencies: BankingSessionContextDependencies & {
    sources: AssistantSources;
    allowedOrigins: ReadonlySet<string>;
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
