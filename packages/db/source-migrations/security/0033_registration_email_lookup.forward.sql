-- Match the duplicate check in public registration, including inactive identifiers.
-- Return a boolean through the API without granting reads on the login directory.
CREATE FUNCTION registration_email_exists(p_email_hmac text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.security_login_identifier
        WHERE identifier_kind = 'email' AND identifier_hmac = p_email_hmac
    )
$$;

REVOKE ALL ON FUNCTION registration_email_exists(text) FROM PUBLIC;
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nexora_app') THEN
        GRANT EXECUTE ON FUNCTION registration_email_exists(text) TO nexora_app;
    END IF;
END $$;

INSERT INTO nexora_schema_migration(module_name, version, name) VALUES ('security', 33, 'registration_email_lookup');
