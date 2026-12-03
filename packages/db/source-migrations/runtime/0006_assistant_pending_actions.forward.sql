-- Records the Nexora Assistant is creating or changing for a user, while it collects
-- the details and waits for confirmation (assistant plan, Phase 6). The record itself
-- is written only on confirmation, through the module's own service, with this row's
-- id as the idempotency key.
CREATE TABLE assistant_pending_action (
    tenant_id text NOT NULL,
    id uuid NOT NULL,
    conversation_id uuid NOT NULL,
    company_id text NOT NULL,
    user_id text NOT NULL,
    -- The action definition, e.g. "customer.create" or "product.update".
    action text NOT NULL CHECK (action ~ '^[a-z][a-z-]*\.[a-z]+$'),
    state text NOT NULL CHECK (state IN ('collecting', 'awaiting_confirmation', 'executing', 'completed', 'failed', 'cancelled', 'expired')),
    -- The record being changed (updates only), and its version when it was read.
    target_id text CHECK (target_id IS NULL OR char_length(target_id) BETWEEN 1 AND 128),
    -- Collected values by field key, and the field being asked for now.
    fields jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(fields) = 'object' AND octet_length(fields::text) <= 32768),
    asking text CHECK (asking IS NULL OR char_length(asking) BETWEEN 1 AND 80),
    -- The created or changed record (evidence) or the error, once finished.
    result jsonb CHECK (result IS NULL OR (jsonb_typeof(result) = 'object' AND octet_length(result::text) <= 8192)),
    -- The assistant message that shows this action, kept up to date with its state.
    message_sequence integer CHECK (message_sequence IS NULL OR message_sequence > 0),
    version integer NOT NULL DEFAULT 1 CHECK (version > 0),
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, conversation_id) REFERENCES assistant_conversation (tenant_id, id) ON DELETE CASCADE
);
-- One unfinished action per conversation.
CREATE UNIQUE INDEX assistant_pending_action_open
    ON assistant_pending_action (tenant_id, conversation_id)
    WHERE state IN ('collecting', 'awaiting_confirmation', 'executing');

ALTER TABLE assistant_pending_action ENABLE ROW LEVEL SECURITY;
ALTER TABLE assistant_pending_action FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON assistant_pending_action
    USING (tenant_id = current_setting('nexora.tenant_id', true))
    WITH CHECK (tenant_id = current_setting('nexora.tenant_id', true));
REVOKE ALL ON assistant_pending_action FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nexora_app') THEN
    GRANT SELECT, INSERT, UPDATE ON assistant_pending_action TO nexora_app;
  END IF;
END $$;

INSERT INTO nexora_schema_migration (module_name, version, name)
VALUES ('runtime', 6, 'assistant_pending_actions');
