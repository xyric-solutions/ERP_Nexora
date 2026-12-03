-- Supporting documents are immutable and stored outside PostgreSQL; only
-- scoped metadata and the checksum are retained here. No stock is posted.
CREATE TABLE inventory_transfer_attachment (
 tenant_id text NOT NULL,company_id text NOT NULL,id text NOT NULL,transfer_id text NOT NULL,
 file_name text NOT NULL CHECK(length(file_name) BETWEEN 1 AND 255),
 content_type text NOT NULL CHECK(content_type IN ('application/pdf','image/png','image/jpeg')),
 size_bytes integer NOT NULL CHECK(size_bytes BETWEEN 1 AND 10485760),
 checksum_sha256 text NOT NULL CHECK(checksum_sha256 ~ '^[a-f0-9]{64}$'),object_key text NOT NULL,
 created_by text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),
 idempotency_key text NOT NULL CHECK(idempotency_key ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,254}$'),audit_event_id text NOT NULL,
 PRIMARY KEY(tenant_id,id),UNIQUE(tenant_id,company_id,created_by,idempotency_key),
 FOREIGN KEY(tenant_id,company_id,transfer_id) REFERENCES inventory_transfer(tenant_id,company_id,id),
 FOREIGN KEY(tenant_id,created_by) REFERENCES security_user_account(tenant_id,id),
 FOREIGN KEY(tenant_id,audit_event_id) REFERENCES platform_admin_audit_event(tenant_id,id)
);
CREATE INDEX inventory_transfer_attachment_directory ON inventory_transfer_attachment(tenant_id,company_id,transfer_id,created_at,id);
ALTER TABLE inventory_transfer_attachment ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_transfer_attachment FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON inventory_transfer_attachment
 USING(tenant_id=current_setting('nexora.tenant_id',true)) WITH CHECK(tenant_id=current_setting('nexora.tenant_id',true));
CREATE TRIGGER inventory_transfer_attachment_immutable BEFORE UPDATE OR DELETE ON inventory_transfer_attachment
 FOR EACH ROW EXECUTE FUNCTION reject_platform_admin_audit_mutation();
INSERT INTO nexora_schema_migration(module_name,version,name) VALUES('inventory',9,'transfer_attachments');
