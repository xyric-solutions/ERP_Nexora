-- One verifier for explicitly linked memberships. Existing tenant credentials
-- stay separate until an account holder verifies a password and creates a link.
CREATE TABLE security_shared_password (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    argon2_hash text NOT NULL CHECK (argon2_hash LIKE '$argon2id$%'),
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
    updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE security_password_credential ADD COLUMN shared_password_id uuid
    REFERENCES security_shared_password(id) ON DELETE RESTRICT;
ALTER TABLE security_password_credential DROP CONSTRAINT security_password_credential_verifier_complete;
ALTER TABLE security_password_credential ADD CONSTRAINT security_password_credential_verifier_complete CHECK (
    (shared_password_id IS NOT NULL AND credential_status = 'active' AND NOT must_change_password
        AND algorithm IS NULL AND iterations IS NULL AND salt IS NULL AND password_hash IS NULL
        AND argon2_hash IS NULL AND argon2_updated_at IS NULL)
    OR (shared_password_id IS NULL AND ((argon2_hash IS NOT NULL AND argon2_updated_at IS NOT NULL)
        OR (algorithm = 'pbkdf2_sha256' AND iterations >= 100000 AND salt IS NOT NULL
            AND octet_length(salt) >= 16 AND password_hash IS NOT NULL AND octet_length(password_hash) = 32)))
);

CREATE FUNCTION read_shared_organisation_password(p_tenant_id text, p_user_id text)
RETURNS TABLE (shared_id uuid, argon2_hash text, version bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
    SELECT shared.id, shared.argon2_hash, shared.version
    FROM public.security_password_credential credential
    JOIN public.security_shared_password shared ON shared.id = credential.shared_password_id
    WHERE credential.tenant_id = p_tenant_id AND credential.user_id = p_user_id
      AND p_tenant_id = current_setting('nexora.tenant_id', true)
$$;

CREATE FUNCTION change_shared_organisation_password(
    p_tenant_id text, p_user_id text, p_expected_version bigint, p_argon2_hash text, p_changed_at timestamptz
) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
    WITH changed AS (
        UPDATE public.security_shared_password shared
        SET argon2_hash = p_argon2_hash, updated_at = p_changed_at, version = shared.version + 1
        FROM public.security_password_credential credential
        WHERE credential.tenant_id = p_tenant_id AND credential.user_id = p_user_id
          AND p_tenant_id = current_setting('nexora.tenant_id', true)
          AND shared.id = credential.shared_password_id
          AND credential.password_version + shared.version - 1 = p_expected_version
        RETURNING shared.id
    ) SELECT EXISTS (SELECT 1 FROM changed)
$$;

CREATE FUNCTION register_linked_organisation_password(
    p_tenant_id text, p_user_id text, p_command_id text, p_username text,
    p_email_hmac text, p_username_hmac text, p_secret_verifier text,
    p_source_tenant_id text, p_source_user_id text, p_expected_version bigint
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
    source_credential public.security_password_credential%ROWTYPE;
    shared public.security_shared_password%ROWTYPE;
BEGIN
    IF p_tenant_id IS DISTINCT FROM current_setting('nexora.tenant_id', true)
       OR NOT EXISTS (
           SELECT 1 FROM public.tenant t
           JOIN public.security_administration_command c ON c.tenant_id = t.id
           WHERE t.id = p_tenant_id AND t.registered_by = p_user_id
             AND t.xmin = pg_current_xact_id()::xid
             AND c.command_id = p_command_id AND c.actor_id = p_user_id
             AND c.operation = 'security.tenant.register_linked' AND c.outcome = 'pending'
       ) THEN
        RAISE EXCEPTION 'Invalid linked registration context' USING ERRCODE = '42501';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended('nexora:security:login-directory-backfill', 0));
    IF NOT EXISTS (
        SELECT 1 FROM public.security_login_directory_state WHERE singleton AND secret_verifier = p_secret_verifier
    ) THEN
        RAISE EXCEPTION 'Login directory configuration mismatch';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM public.security_login_identifier
        WHERE tenant_id = p_source_tenant_id AND user_id = p_source_user_id AND identifier_kind = 'email'
          AND identifier_hmac = p_email_hmac AND lifecycle_state = 'active'
    ) THEN
        RETURN 'stale';
    END IF;
    -- The sign-in and opaque organisation chooser both support sixteen candidates.
    IF (SELECT count(*) FROM public.security_login_identifier
        WHERE identifier_kind = 'email' AND identifier_hmac = p_email_hmac AND lifecycle_state = 'active') >= 16 THEN
        RETURN 'limit';
    END IF;

    PERFORM set_config('nexora.tenant_id', p_source_tenant_id, true);
    SELECT credential.* INTO source_credential
    FROM public.security_password_credential credential
    JOIN public.security_user_account account ON (account.tenant_id, account.id) = (credential.tenant_id, credential.user_id)
    JOIN public.tenant organisation ON organisation.id = account.tenant_id
    WHERE credential.tenant_id = p_source_tenant_id AND credential.user_id = p_source_user_id
      AND credential.credential_status = 'active' AND account.status = 'active' AND organisation.status = 'active'
    FOR UPDATE OF account, credential;
    IF NOT FOUND THEN
        PERFORM set_config('nexora.tenant_id', p_tenant_id, true);
        RETURN 'stale';
    END IF;

    IF source_credential.shared_password_id IS NULL THEN
        IF source_credential.password_version <> p_expected_version OR source_credential.argon2_hash IS NULL THEN
            PERFORM set_config('nexora.tenant_id', p_tenant_id, true);
            RETURN 'stale';
        END IF;
        INSERT INTO public.security_shared_password (argon2_hash)
            VALUES (source_credential.argon2_hash) RETURNING * INTO shared;
        UPDATE public.security_password_credential
        SET shared_password_id = shared.id, algorithm = NULL, iterations = NULL, salt = NULL,
            password_hash = NULL, argon2_hash = NULL, argon2_updated_at = NULL
        WHERE tenant_id = p_source_tenant_id AND user_id = p_source_user_id;
    ELSE
        SELECT * INTO shared FROM public.security_shared_password WHERE id = source_credential.shared_password_id FOR UPDATE;
        IF source_credential.password_version + shared.version - 1 <> p_expected_version THEN
            PERFORM set_config('nexora.tenant_id', p_tenant_id, true);
            RETURN 'stale';
        END IF;
    END IF;

    PERFORM set_config('nexora.tenant_id', p_tenant_id, true);
    INSERT INTO public.security_password_credential (tenant_id, user_id, username, updated_at, shared_password_id)
        VALUES (p_tenant_id, p_user_id, p_username, now(), shared.id);
    INSERT INTO public.security_login_identifier
        (tenant_id, user_id, identifier_kind, identifier_hmac, lifecycle_state, source_reference)
    VALUES
        (p_tenant_id, p_user_id, 'email', p_email_hmac, 'active', 'linked-organisation-registration'),
        (p_tenant_id, p_user_id, 'username', p_username_hmac, 'active', 'linked-organisation-registration');
    RETURN 'linked';
END
$$;

REVOKE ALL ON TABLE security_shared_password FROM PUBLIC;
REVOKE ALL ON FUNCTION read_shared_organisation_password(text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION change_shared_organisation_password(text,text,bigint,text,timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION register_linked_organisation_password(text,text,text,text,text,text,text,text,text,bigint) FROM PUBLIC;
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nexora_app') THEN
        REVOKE ALL ON TABLE security_shared_password FROM nexora_app;
        GRANT EXECUTE ON FUNCTION read_shared_organisation_password(text,text) TO nexora_app;
        GRANT EXECUTE ON FUNCTION change_shared_organisation_password(text,text,bigint,text,timestamptz) TO nexora_app;
        GRANT EXECUTE ON FUNCTION register_linked_organisation_password(text,text,text,text,text,text,text,text,text,bigint) TO nexora_app;
    END IF;
END $$;

INSERT INTO nexora_schema_migration(module_name, version, name) VALUES ('security', 32, 'shared_organisation_login');
