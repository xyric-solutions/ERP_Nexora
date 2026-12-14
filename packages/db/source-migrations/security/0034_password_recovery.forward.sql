-- Recovery requests change no account credentials until their opaque token is used.
CREATE TABLE security_password_recovery (
 id uuid PRIMARY KEY, tenant_id text NOT NULL, user_id text NOT NULL,
 token_hash text NOT NULL UNIQUE CHECK(token_hash ~ '^[a-f0-9]{64}$'),
 email text NOT NULL CHECK(length(email) BETWEEN 3 AND 320),
 credential_version bigint NOT NULL CHECK(credential_version>0),
 created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL,
 consumed_at timestamptz,
 FOREIGN KEY(tenant_id,user_id) REFERENCES security_user_account(tenant_id,id) ON DELETE RESTRICT,
 CHECK(expires_at>created_at AND expires_at<=created_at+interval '15 minutes'),
 CHECK(consumed_at IS NULL OR consumed_at>=created_at)
);
CREATE INDEX security_password_recovery_user ON security_password_recovery(tenant_id,user_id,expires_at) WHERE consumed_at IS NULL;
ALTER TABLE security_password_recovery ENABLE ROW LEVEL SECURITY;
ALTER TABLE security_password_recovery FORCE ROW LEVEL SECURITY;
CREATE POLICY recovery_tenant ON security_password_recovery
 USING(tenant_id=current_setting('nexora.tenant_id',true))
 WITH CHECK(tenant_id=current_setting('nexora.tenant_id',true));
CREATE POLICY recovery_owner ON security_password_recovery
 USING(current_user=pg_get_userbyid((SELECT relowner FROM pg_class WHERE oid='public.security_password_recovery'::regclass)));

-- The unguessable digest discovers only its own tenant. All subsequent work is tenant-scoped.
CREATE FUNCTION resolve_password_recovery(p_hash text)
RETURNS TABLE(tenant_id text,user_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT r.tenant_id,r.user_id FROM public.security_password_recovery r
 WHERE r.token_hash=p_hash AND r.consumed_at IS NULL AND r.expires_at>now()
$$;
REVOKE ALL ON security_password_recovery FROM PUBLIC;
REVOKE ALL ON FUNCTION resolve_password_recovery(text) FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='nexora_app') THEN
  GRANT SELECT,INSERT,UPDATE ON security_password_recovery TO nexora_app;
  GRANT EXECUTE ON FUNCTION resolve_password_recovery(text) TO nexora_app;
 END IF;
END $$;
INSERT INTO nexora_schema_migration(module_name,version,name) VALUES('security',34,'password_recovery');
