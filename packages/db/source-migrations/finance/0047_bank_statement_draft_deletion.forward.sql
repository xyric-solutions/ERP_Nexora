-- Retain draft source files, rows and history while removing them from active work.
ALTER TABLE bank_statement_import
 ADD COLUMN deleted_at timestamptz,
 ADD COLUMN deleted_by text,
 ADD COLUMN delete_reason text,
 ADD CONSTRAINT bank_statement_import_deletion_evidence CHECK (
  (deleted_at IS NULL AND deleted_by IS NULL AND delete_reason IS NULL)
  OR (deleted_at IS NOT NULL AND deleted_by IS NOT NULL AND delete_reason IS NOT NULL
      AND state='draft' AND char_length(btrim(delete_reason)) BETWEEN 3 AND 500)
 ),
 ADD FOREIGN KEY (tenant_id,deleted_by) REFERENCES security_user_account(tenant_id,id) ON DELETE RESTRICT;

DO $$ DECLARE constraint_name text;
BEGIN
 SELECT c.conname INTO STRICT constraint_name FROM pg_constraint c
 WHERE c.conrelid='bank_statement_import'::regclass AND c.contype='u'
 AND (SELECT array_agg(a.attname::text ORDER BY k.ordinality)
      FROM unnest(c.conkey) WITH ORDINALITY k(attnum,ordinality)
      JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum)
     =ARRAY['tenant_id','company_id','bank_account_id','checksum_sha256'];
 EXECUTE format('ALTER TABLE bank_statement_import DROP CONSTRAINT %I',constraint_name);
END $$;
CREATE UNIQUE INDEX bank_statement_import_live_checksum
 ON bank_statement_import(tenant_id,company_id,bank_account_id,checksum_sha256) WHERE deleted_at IS NULL;

ALTER TABLE bank_statement_import_event DROP CONSTRAINT bank_statement_import_event_event_type_check;
ALTER TABLE bank_statement_import_event ADD CONSTRAINT bank_statement_import_event_event_type_check
 CHECK(event_type IN ('uploaded','mapping_updated','line_resolved','validated','finalized','rejected','deleted'));
CREATE UNIQUE INDEX bank_statement_import_one_deletion_event
 ON bank_statement_import_event(tenant_id,company_id,import_id) WHERE event_type='deleted';

CREATE FUNCTION guard_bank_statement_import_deletion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW.deleted_at IS NOT NULL OR NEW.deleted_by IS NOT NULL OR NEW.delete_reason IS NOT NULL THEN
   RAISE EXCEPTION 'New statement imports cannot be deleted' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
 END IF;
 IF OLD.deleted_at IS NOT NULL THEN
  RAISE EXCEPTION 'Deleted statement imports are immutable' USING ERRCODE='23514';
 END IF;
 IF NEW.deleted_at IS NOT NULL THEN
  IF OLD.state<>'draft' OR NEW.state<>'draft'
   OR NEW.deleted_by IS DISTINCT FROM current_setting('nexora.user_id',true)
   OR (bank_has_live_permission(OLD.tenant_id,OLD.company_id,current_setting('nexora.user_id',true),'banking.statement_import.update') IS NOT TRUE)
   OR (to_jsonb(NEW)-ARRAY['deleted_at','deleted_by','delete_reason','row_version','updated_at'])
      IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['deleted_at','deleted_by','delete_reason','row_version','updated_at'])
   OR EXISTS(SELECT 1 FROM bank_reconciliation WHERE tenant_id=OLD.tenant_id AND company_id=OLD.company_id AND import_id=OLD.id) THEN
   RAISE EXCEPTION 'Only an authorized unlinked draft statement import may be deleted' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER bank_statement_import_deletion_guard BEFORE INSERT OR UPDATE ON bank_statement_import
 FOR EACH ROW EXECUTE FUNCTION guard_bank_statement_import_deletion();

CREATE FUNCTION guard_deleted_bank_statement_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent bank_statement_import%ROWTYPE; item jsonb;
BEGIN
 item:=CASE WHEN TG_OP='DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
 SELECT * INTO parent FROM bank_statement_import
 WHERE tenant_id=item->>'tenant_id' AND company_id=item->>'company_id' AND id=item->>'import_id' FOR SHARE;
 IF parent.deleted_at IS NOT NULL AND (
  TG_TABLE_NAME='bank_statement_import_event' AND TG_OP='INSERT' AND item->>'event_type'='deleted'
  AND item->>'actor_id'=parent.deleted_by AND (item->>'import_version')::bigint=parent.row_version
  AND item->>'reason'=parent.delete_reason
 ) IS NOT TRUE THEN
  RAISE EXCEPTION 'Deleted statement evidence is immutable' USING ERRCODE='23514';
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD;END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER bank_statement_line_deleted_guard BEFORE INSERT OR UPDATE OR DELETE ON bank_statement_line
 FOR EACH ROW EXECUTE FUNCTION guard_deleted_bank_statement_evidence();
CREATE TRIGGER bank_statement_import_deleted_event_guard BEFORE INSERT ON bank_statement_import_event
 FOR EACH ROW EXECUTE FUNCTION guard_deleted_bank_statement_evidence();

INSERT INTO nexora_schema_migration(module_name,version,name) VALUES('finance',47,'bank_statement_draft_deletion');
