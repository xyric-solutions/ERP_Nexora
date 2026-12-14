import type { DatabasePool } from "../../packages/db/src/index.js";
import { sourceTestTenantId as tenant } from "./source-security-fixture.js";

/** Explicit live grants for cancellation tests; actor claim injection is insufficient. */
export async function grantPayrollDraftAuthority(
  pool: DatabasePool,
  company: string,
  permissions: string[],
  user = "r06.maker",
) {
  const policies = (
    await pool.query<{ role_policy_id: string }>(
      "select distinct role_policy_id from security_user_role_assignment_version where tenant_id=$1 and user_id=$2 and lifecycle_state='active' and valid_from<=now() and (valid_until is null or valid_until>now())",
      [tenant, user],
    )
  ).rows;
  for (const policy of policies)
    for (const permission of permissions) {
      await pool.query(
        "insert into security_role_permission_grant(tenant_id,role_policy_id,permission_key,field_allow_mode) values($1,$2,$3,'all') on conflict do nothing",
        [tenant, policy.role_policy_id, permission],
      );
      await pool.query(
        "insert into security_role_scope_grant(tenant_id,role_policy_id,permission_key,scope_kind,scope_value) values($1,$2,$3,'company',$4) on conflict do nothing",
        [tenant, policy.role_policy_id, permission, company],
      );
    }
}
