import { Router, type Request, type Response } from "express";
import {
  assistantAnswerSchema,
  assistantConversationDetailSchema,
  assistantConversationDirectorySchema,
  assistantConversationListQuerySchema,
  assistantConversationSchema,
  assistantConversationScopeSchema,
  assistantActionDecisionSchema,
  assistantActionEditResultSchema,
  assistantActionEditSchema,
  assistantActionFormSchema,
  assistantActionSchema,
  assistantMessageTurnSchema,
  assistantQuestionSchema,
  createAssistantConversationRequestSchema,
  postAssistantMessageRequestSchema,
  updateAssistantConversationRequestSchema,
  type AssistantAnswer,
  type AssistantQuestion,
} from "@nexora/contracts";
import { z } from "zod";
import { HttpError } from "../../http/errors.js";
import type { BankingActorContext } from "../banking/source-repository.js";
import { loadBankingSessionContext, type BankingSessionContextDependencies } from "../banking/session-context.js";
import { InventoryError } from "../inventory/errors.js";
import { ProcurementError } from "../procurement/source-repository.js";
import {
  ConversationLimitError,
  type ConversationOwner,
  type SourceAssistantConversationRepository,
} from "./conversations.js";
import type { AssistantRateLimiter } from "./rate-limit.js";
import { actionDefinition, type ActionSources } from "./actions/definitions.js";
import {
  cancelAction,
  confirmAction,
  continueAction,
  editAction,
  editForm,
  resumeRecord,
  startAction,
  type ActionRuntime,
} from "./actions/engine.js";
import type { SourceAssistantActionRepository } from "./actions/store.js";
import { answerAssistantQuestion, recogniseRequest, type AssistantSources } from "./service.js";
import { aboutPeople } from "./privacy.js";

const conversationId = z.uuid();
const notFound = () => new HttpError(404, "ASSISTANT_CONVERSATION_NOT_FOUND", "The conversation was not found.");

export function createAssistantRouter(
  dependencies: BankingSessionContextDependencies & {
    sources: AssistantSources;
    allowedOrigins: ReadonlySet<string>;
    /** Per-user question limit; without one (tests, local tools) questions are not limited. */
    rateLimiter?: AssistantRateLimiter | undefined;
    /** Creating and changing records from a conversation; without it such requests get guidance. */
    actions?:
      | {
          sources: ActionSources;
          store: Pick<
            SourceAssistantActionRepository,
            "open" | "get" | "create" | "update" | "claim" | "attachMessage" | "onRecord" | "adopt"
          >;
        }
      | undefined;
    /** Stored conversations; without them only the stateless question route is served. */
    conversations?:
      | Pick<
          SourceAssistantConversationRepository,
          "list" | "get" | "create" | "update" | "remove" | "context" | "append" | "replaceAnswer"
        >
      | undefined;
  },
) {
  const router = Router();
  router.use((req, res, next) => {
    res.setHeader("cache-control", "no-store");
    const origin = req.get("origin");
    if (origin && !dependencies.allowedOrigins.has(origin))
      throw new HttpError(403, "ORIGIN_VALIDATION_FAILED", "Request origin validation failed.");
    next();
  });

  async function limit(context: BankingActorContext, res: Response) {
    if (!dependencies.rateLimiter) return;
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

  async function answer(context: BankingActorContext, input: AssistantQuestion, extra: Partial<AssistantSources> = {}) {
    try {
      return assistantAnswerSchema.parse(
        await answerAssistantQuestion({ ...dependencies.sources, ...extra }, context, input),
      );
    } catch (error) {
      if ((error instanceof InventoryError || error instanceof ProcurementError) && error.status === 503)
        throw new HttpError(503, "ASSISTANT_SOURCE_UNAVAILABLE", "The requested source is temporarily unavailable.");
      throw error;
    }
  }

  router.post("/questions", async (req, res) => {
    const input = assistantQuestionSchema.parse(req.body);
    const context = await loadBankingSessionContext(req, dependencies, false, input.company_id);
    await limit(context, res);
    res.json(await answer(context, input));
  });

  /**
   * The signed-in user (the impersonated user while impersonating) in the session's
   * company. Writes need the CSRF token and are refused during impersonation.
   */
  async function owner(req: Request, company: string, mutation: boolean) {
    const repository = dependencies.conversations;
    if (!repository) throw new HttpError(503, "ASSISTANT_HISTORY_UNAVAILABLE", "Conversation history is unavailable.");
    const context = await loadBankingSessionContext(req, dependencies, mutation, company);
    const scope: ConversationOwner = { tenantId: context.tenantId, companyId: company, userId: context.actor.userId };
    return { repository, context, scope };
  }
  const scopeOf = (req: Request) =>
    assistantConversationScopeSchema.parse({ company_id: req.query.company_id }).company_id;

  router.get("/conversations", async (req, res) => {
    const query = assistantConversationListQuerySchema.parse(req.query);
    const { repository, scope } = await owner(req, query.company_id, false);
    const items = await repository.list(scope, query.archived === "true");
    res.json(assistantConversationDirectorySchema.parse({ items }));
  });

  router.post("/conversations", async (req, res) => {
    const input = createAssistantConversationRequestSchema.parse(req.body);
    const { repository, scope } = await owner(req, input.company_id, true);
    res.status(201).json(assistantConversationSchema.parse(await repository.create(scope, input.title)));
  });

  router.get("/conversations/:id", async (req, res) => {
    const { repository, scope } = await owner(req, scopeOf(req), false);
    const detail = await repository.get(scope, conversationId.parse(req.params.id));
    if (!detail) throw notFound();
    res.json(assistantConversationDetailSchema.parse(detail));
  });

  router.patch("/conversations/:id", async (req, res) => {
    const change = updateAssistantConversationRequestSchema.parse(req.body);
    const { repository, scope } = await owner(req, scopeOf(req), true);
    const updated = await repository.update(scope, conversationId.parse(req.params.id), change);
    if (!updated) throw notFound();
    res.json(assistantConversationSchema.parse(updated));
  });

  router.delete("/conversations/:id", async (req, res) => {
    const { repository, scope } = await owner(req, scopeOf(req), true);
    if (!(await repository.remove(scope, conversationId.parse(req.params.id)))) throw notFound();
    res.status(204).end();
  });

  router.post("/conversations/:id/messages", async (req, res) => {
    const { question } = postAssistantMessageRequestSchema.parse(req.body);
    const company = scopeOf(req);
    const id = conversationId.parse(req.params.id);
    const { repository, context, scope } = await owner(req, company, true);
    // Follow-up context comes from the stored conversation, never from the client.
    const prior = await repository.context(scope, id);
    if (!prior) throw notFound();
    await limit(context, res);
    const runtime = actionRuntime(context, scope, company, id);
    // An unfinished action takes the message as its next answer; otherwise it is a question.
    const pending = runtime && (await dependencies.actions!.store.open(scope, id));
    const definition = pending ? actionDefinition(pending.action) : undefined;
    const ask = (text: string) =>
      answer(
        context,
        { company_id: company, question: text, ...prior },
        runtime
          ? {
              actions: {
                async start(text, definitionId, request) {
                  const chosen = actionDefinition(definitionId)!;
                  // Gemini reads values out of the request only for definitions without personal data.
                  const read =
                    request || chosen.private || aboutPeople(text)
                      ? undefined
                      : await dependencies.sources.ai?.extract?.(chosen, text);
                  // Several details stated in one go: ask only what is still needed (as with the rule-based path).
                  const several = chosen.mode === "create" && Object.keys(read?.fields ?? {}).length >= 2;
                  return startAction(runtime, chosen, request ?? (several ? { ...read, quick: true } : (read ?? {})));
                },
                resume: (record, identifier) => resumeRecord(runtime, record, identifier),
              },
            }
          : {},
      );
    let reply: AssistantAnswer;
    // A new request typed while one is pending is offered as a switch; agreeing answers it here.
    if (runtime && pending && definition)
      reply = await continueAction(
        { ...runtime, switching: { recognise: recogniseRequest, answer: ask } },
        definition,
        pending,
        question,
      );
    else reply = await ask(question);
    let turn;
    try {
      turn = await repository.append(scope, id, question, reply);
    } catch (error) {
      if (error instanceof ConversationLimitError)
        throw new HttpError(409, "ASSISTANT_CONVERSATION_FULL", "This conversation is full. Start a new chat.");
      throw error;
    }
    if (!turn) throw notFound();
    if (reply.status === "action")
      await dependencies.actions!.store.attachMessage(scope, reply.action.id, turn.messages[1].sequence);
    res.status(201).json(assistantMessageTurnSchema.parse(turn));
  });

  function actionRuntime(
    context: BankingActorContext,
    scope: ConversationOwner,
    company: string,
    conversationId: string,
  ): ActionRuntime | undefined {
    if (!dependencies.actions) return undefined;
    return {
      action: { sources: dependencies.actions.sources, context, company },
      owner: scope,
      conversationId,
      store: dependencies.actions.store,
    };
  }

  /** Confirm or cancel an action at the version the user saw; the stored answer is updated to match. */
  for (const decision of ["confirm", "cancel"] as const)
    router.post(`/actions/:id/${decision}`, async (req, res) => {
      const { version } = assistantActionDecisionSchema.parse(req.body);
      const company = scopeOf(req);
      const id = conversationId.parse(req.params.id);
      const { repository, context, scope } = await owner(req, company, true);
      // Decisions share the per-user limit: a confirm saves a record.
      await limit(context, res);
      const store = dependencies.actions?.store;
      const pending = store && (await store.get(scope, id));
      const definition = pending ? actionDefinition(pending.action) : undefined;
      if (!pending || !definition) throw new HttpError(404, "ASSISTANT_ACTION_NOT_FOUND", "The request was not found.");
      const runtime = actionRuntime(context, scope, company, pending.conversationId)!;
      const action = await (decision === "confirm" ? confirmAction : cancelAction)(runtime, definition, id, version);
      if (pending.messageSequence)
        await repository.replaceAnswer(scope, pending.conversationId, pending.messageSequence, {
          status: "action",
          action,
        });
      res.json(assistantActionSchema.parse(action));
    });

  /** The owner's action and its definition, or 404. */
  async function ownAction(scope: ConversationOwner, id: string) {
    const store = dependencies.actions?.store;
    const pending = store && (await store.get(scope, id));
    const definition = pending ? actionDefinition(pending.action) : undefined;
    if (!pending || !definition) throw new HttpError(404, "ASSISTANT_ACTION_NOT_FOUND", "The request was not found.");
    return { pending, definition };
  }

  /** The details of a request awaiting confirmation, for editing by hand. */
  router.get("/actions/:id/form", async (req, res) => {
    const company = scopeOf(req);
    const id = conversationId.parse(req.params.id);
    const { context, scope } = await owner(req, company, false);
    const { pending, definition } = await ownAction(scope, id);
    const form = await editForm(actionRuntime(context, scope, company, pending.conversationId)!, definition, id);
    if ("problem" in form) throw new HttpError(409, "ASSISTANT_ACTION_NOT_EDITABLE", form.problem);
    res.json(assistantActionFormSchema.parse(form));
  });

  /**
   * Details edited by hand on a request awaiting confirmation, at the version the user
   * saw. The same pending request chat answers change; the stored answer is updated to match.
   */
  router.post("/actions/:id/edit", async (req, res) => {
    const { version, values } = assistantActionEditSchema.parse(req.body);
    const company = scopeOf(req);
    const id = conversationId.parse(req.params.id);
    const { repository, context, scope } = await owner(req, company, true);
    // Edits share the per-user limit: each one looks records up.
    await limit(context, res);
    const { pending, definition } = await ownAction(scope, id);
    const runtime = actionRuntime(context, scope, company, pending.conversationId)!;
    const result = await editAction(runtime, definition, id, version, values);
    if (result.action.version !== pending.version && pending.messageSequence)
      await repository.replaceAnswer(scope, pending.conversationId, pending.messageSequence, {
        status: "action",
        action: result.action,
      });
    res.json(assistantActionEditResultSchema.parse(result));
  });

  return router;
}
