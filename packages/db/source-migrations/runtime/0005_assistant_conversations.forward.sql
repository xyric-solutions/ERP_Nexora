-- Nexora Assistant conversations (assistant plan, Phase 4). Each conversation
-- belongs to one user in one company; the API scopes every query to tenant,
-- company and user, and row-level security keeps tenants apart.
CREATE TABLE assistant_conversation (
    tenant_id text NOT NULL,
    id uuid NOT NULL,
    company_id text NOT NULL,
    user_id text NOT NULL,
    -- Null until the first question names the conversation.
    title text CHECK (title IS NULL OR char_length(btrim(title)) BETWEEN 1 AND 120),
    archived boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, company_id) REFERENCES organization_unit (tenant_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (tenant_id, user_id) REFERENCES security_user_account (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX assistant_conversation_recent
    ON assistant_conversation (tenant_id, company_id, user_id, archived, updated_at DESC, id);

-- One row per user question or assistant answer, in order. The payload is the
-- validated contract shape: {question} for the user, the answer union for the assistant.
CREATE TABLE assistant_message (
    tenant_id text NOT NULL,
    conversation_id uuid NOT NULL,
    sequence integer NOT NULL CHECK (sequence > 0),
    role text NOT NULL CHECK (role IN ('user', 'assistant')),
    payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND octet_length(payload::text) <= 65536),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, conversation_id, sequence),
    FOREIGN KEY (tenant_id, conversation_id) REFERENCES assistant_conversation (tenant_id, id) ON DELETE CASCADE
);

DO $$
DECLARE name text;
BEGIN
  FOREACH name IN ARRAY ARRAY['assistant_conversation', 'assistant_message'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', name);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = current_setting(''nexora.tenant_id'', true)) WITH CHECK (tenant_id = current_setting(''nexora.tenant_id'', true))',
      name);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', name);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nexora_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO nexora_app', name);
    END IF;
  END LOOP;
END $$;

INSERT INTO nexora_schema_migration (module_name, version, name)
VALUES ('runtime', 5, 'assistant_conversations');
