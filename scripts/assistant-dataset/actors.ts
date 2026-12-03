import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { SourceTenantAuthenticationRepository } from "../../server/api/src/modules/auth/source-repository.js";
import { pool, tenant, tenantQuery } from "./guard.js";

/**
 * The three users the original synthetic seed created. Maker / checker / poster
 * are kept as separate people everywhere so every maker-checker rule is
 * exercised exactly as in production (no override paths).
 */
export const userNames = {
  maker: "juniper-synthetic-admin",
  checker: "juniper-synthetic-checker",
  poster: "juniper-synthetic-poster",
} as const;

export type Role = keyof typeof userNames;

export interface ActorContext {
  tenantId: string;
  activeCompanyId: string;
  actor: NonNullable<Awaited<ReturnType<SourceTenantAuthenticationRepository["loadAuthenticatedAccount"]>>>;
}

export type Actors = Record<Role, ActorContext> & { userIds: Record<Role, string> };

export const corr = () => randomUUID();

/** The admin's user id is generated at bootstrap; checker and poster ids equal their names. */
async function makerUserId() {
  const found = await tenantQuery<{ user_id: string }>(
    "select user_id from security_password_credential where tenant_id=$1 and username=$2",
    [tenant, userNames.maker],
  );
  assert.equal(found.length, 1, "The synthetic administrator is missing; run the synthetic bootstrap first.");
  return found[0]!.user_id;
}

export async function loadActors(companyId: string): Promise<Actors> {
  const auth = new SourceTenantAuthenticationRepository(pool);
  const userIds = { maker: await makerUserId(), checker: userNames.checker, poster: userNames.poster };
  const contexts = {} as Record<Role, ActorContext>;
  for (const role of Object.keys(userIds) as Role[]) {
    const actor = await auth.loadAuthenticatedAccount(tenant, userIds[role], new Date());
    assert(actor?.permissions.length, `The ${role} user (${userIds[role]}) has no active permissions.`);
    contexts[role] = { tenantId: tenant, activeCompanyId: companyId, actor };
  }
  return { ...contexts, userIds };
}
