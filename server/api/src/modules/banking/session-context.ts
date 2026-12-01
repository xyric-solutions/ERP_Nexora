import type { Request } from "express";

import { HttpError } from "../../http/errors.js";
import { readSessionCookie } from "../auth/cookies.js";
import type { TenantAuthApiService, TenantSessionApiService } from "../auth/tenant-router.js";
import type { BankingActorContext } from "./source-repository.js";

export interface BankingSessionContextDependencies {
  authentication: TenantAuthApiService;
  sessions: TenantSessionApiService;
  secureCookies: boolean;
}

export async function loadBankingSessionContext(
  req: Request,
  dependencies: BankingSessionContextDependencies,
  mutation = false,
  requiredCompanyId?: string,
): Promise<BankingActorContext & { activeCompanyId?: string }> {
  const token = readSessionCookie(req.get("cookie"), dependencies.secureCookies);
  if (!token) throw new HttpError(401, "INVALID_SESSION", "The session is missing or no longer valid.");
  const authorized = mutation
    ? await dependencies.sessions.authorizeMutation(token, req.get("x-csrf-token") ?? "")
    : { status: "ok" as const, session: await dependencies.sessions.get(token) };
  if (authorized.status !== "ok" || !authorized.session) {
    const csrf = authorized.status === "invalid_csrf";
    throw new HttpError(
      csrf ? 403 : 401,
      csrf ? "CSRF_VALIDATION_FAILED" : "INVALID_SESSION",
      csrf ? "CSRF validation failed." : "The session is missing or no longer valid.",
    );
  }
  const session = authorized.session;
  if (requiredCompanyId !== undefined && session.activeCompanyId !== requiredCompanyId)
    throw new HttpError(403, "COMPANY_SCOPE_MISMATCH", "Choose the requested company before continuing.");
  const tenantHeader = req.get("x-tenant-id");
  if (tenantHeader && tenantHeader !== session.tenantId)
    throw new HttpError(403, "TENANT_ACCESS_DENIED", "The tenant boundary was rejected.");
  if (mutation && session.impersonation)
    throw new HttpError(
      403,
      "IMPERSONATION_RESTRICTED",
      "Mutating Banking operations are disabled during impersonation.",
    );
  const actorId = session.impersonation?.targetUserId ?? session.userId;
  const actor = await dependencies.authentication.loadAuthenticatedAccount(session.tenantId, actorId);
  if (!actor) throw new HttpError(401, "INVALID_SESSION", "The session is missing or no longer valid.");
  return {
    tenantId: session.tenantId,
    actor,
    ...(session.activeCompanyId ? { activeCompanyId: session.activeCompanyId } : {}),
    ...(session.impersonation
      ? { realActorId: session.userId, impersonationRequestId: session.impersonation.requestId }
      : {}),
  };
}

/** Record URLs with only an ID still belong to the company selected for the session. */
export function requireSelectedRecordCompany(context: { activeCompanyId?: string }, companyId: string) {
  if (context.activeCompanyId && context.activeCompanyId !== companyId)
    throw new HttpError(404, "RECORD_NOT_FOUND", "The record is unavailable in the selected company.");
}
