-- Allow the runtime to add login identifiers only for the first, freshly inserted
-- administrator of a public registration. Keep directory tables owner-only.
CREATE INDEX security_login_identifier_registration_email
    ON security_login_identifier (identifier_hmac) WHERE identifier_kind = 'email';

CREATE FUNCTION register_organisation_login_identifiers(
    p_tenant_id text, p_user_id text, p_command_id text,
    p_email_hmac text, p_username_hmac text, p_secret_verifier text
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
    IF p_tenant_id IS DISTINCT FROM current_setting('nexora.tenant_id', true)
       OR NOT EXISTS (
           SELECT 1 FROM public.tenant t
           JOIN public.security_administration_command c ON c.tenant_id = t.id
           WHERE t.id = p_tenant_id AND t.registered_by = p_user_id
             AND t.xmin = pg_current_xact_id()::xid
             AND c.command_id = p_command_id AND c.actor_id = p_user_id
             AND c.operation = 'security.tenant.register' AND c.outcome = 'pending'
       ) THEN
        RAISE EXCEPTION 'Invalid organisation registration context' USING ERRCODE = '42501';
    END IF;

    -- Share the directory lock with the operator bootstrap and backfill.
    PERFORM pg_advisory_xact_lock(hashtextextended('nexora:security:login-directory-backfill', 0));
    INSERT INTO public.security_login_directory_state (singleton, secret_verifier, last_reconciled_at)
        VALUES (true, p_secret_verifier, now()) ON CONFLICT (singleton) DO NOTHING;
    IF NOT EXISTS (
        SELECT 1 FROM public.security_login_directory_state WHERE singleton AND secret_verifier = p_secret_verifier
    ) THEN
        RAISE EXCEPTION 'Login directory configuration mismatch';
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.security_login_identifier
        WHERE identifier_kind = 'email' AND identifier_hmac = p_email_hmac
    ) THEN
        RETURN false;
    END IF;

    INSERT INTO public.security_login_identifier
        (tenant_id, user_id, identifier_kind, identifier_hmac, lifecycle_state, source_reference)
    VALUES
        (p_tenant_id, p_user_id, 'email', p_email_hmac, 'active', 'organisation-registration'),
        (p_tenant_id, p_user_id, 'username', p_username_hmac, 'active', 'organisation-registration');
    RETURN true;
END
$$;

REVOKE ALL ON FUNCTION register_organisation_login_identifiers(text,text,text,text,text,text) FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nexora_app') THEN
        GRANT EXECUTE ON FUNCTION register_organisation_login_identifiers(text,text,text,text,text,text) TO nexora_app;
    END IF;
END
$$;

INSERT INTO nexora_schema_migration(module_name, version, name) VALUES ('security', 31, 'organisation_registration');
