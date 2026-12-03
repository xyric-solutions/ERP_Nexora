-- Preserve all legacy rows and their deduplication; recovery deliveries have their own identity.
ALTER TABLE credential_email_outbox ADD COLUMN delivery_id uuid;
ALTER TABLE credential_email_outbox DROP CONSTRAINT credential_email_outbox_template_check;
ALTER TABLE credential_email_outbox ADD CONSTRAINT credential_email_outbox_template_check
 CHECK(template IN('account_created','password_reset','password_recovery','password_changed'));
DO $$ DECLARE legacy_name text; BEGIN
 SELECT conname INTO STRICT legacy_name FROM pg_constraint
 WHERE conrelid='credential_email_outbox'::regclass AND contype='u'
   AND pg_get_constraintdef(oid)='UNIQUE (tenant_id, user_id, credential_version)';
 EXECUTE format('ALTER TABLE credential_email_outbox DROP CONSTRAINT %I',legacy_name);
END $$;
CREATE UNIQUE INDEX credential_email_legacy_identity ON credential_email_outbox(tenant_id,user_id,credential_version) WHERE delivery_id IS NULL;
CREATE UNIQUE INDEX credential_email_delivery_identity ON credential_email_outbox(delivery_id) WHERE delivery_id IS NOT NULL;
ALTER TABLE credential_email_outbox ADD CONSTRAINT credential_email_delivery_shape CHECK(
 (template IN('account_created','password_reset') AND delivery_id IS NULL) OR
 (template IN('password_recovery','password_changed') AND delivery_id IS NOT NULL)
);
INSERT INTO nexora_schema_migration(module_name,version,name) VALUES('runtime',3,'password_recovery_email');
