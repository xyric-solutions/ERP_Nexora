-- Audit-retained deletion of in-progress work. Posted accounting is never removed.
ALTER TABLE bank_reconciliation
 ADD COLUMN deleted_at timestamptz,
 ADD COLUMN deleted_by text,
 ADD COLUMN delete_reason text,
 ADD CONSTRAINT bank_reconciliation_deletion_evidence CHECK (
  (deleted_at IS NULL AND deleted_by IS NULL AND delete_reason IS NULL)
  OR (deleted_at IS NOT NULL AND deleted_by IS NOT NULL AND delete_reason IS NOT NULL
      AND state='in_progress' AND char_length(btrim(delete_reason)) BETWEEN 3 AND 500)
 ),
 ADD FOREIGN KEY (tenant_id,deleted_by) REFERENCES security_user_account(tenant_id,id) ON DELETE RESTRICT;
ALTER TABLE bank_reconciliation_adjustment ADD COLUMN deleted_at timestamptz,
 ADD CONSTRAINT bank_reconciliation_adjustment_deletion CHECK (deleted_at IS NULL OR state='draft');

-- Deleted work must not reserve an import, period, or draft-adjustment source.
DROP INDEX bank_reconciliation_import_once;
CREATE UNIQUE INDEX bank_reconciliation_import_once ON bank_reconciliation(tenant_id,company_id,import_id)
 WHERE import_id IS NOT NULL AND deleted_at IS NULL;
ALTER TABLE bank_reconciliation DROP CONSTRAINT bank_reconciliation_one_live_period;
ALTER TABLE bank_reconciliation ADD CONSTRAINT bank_reconciliation_one_live_period
 EXCLUDE USING gist (tenant_id WITH =,company_id WITH =,bank_account_id WITH =,
 daterange(period_start,period_end,'[]') WITH &&) WHERE (state<>'approved' AND deleted_at IS NULL);
DROP INDEX bank_reconciliation_adjustment_live_statement;
CREATE UNIQUE INDEX bank_reconciliation_adjustment_live_statement
 ON bank_reconciliation_adjustment(tenant_id,company_id,statement_line_id)
 WHERE state<>'reversed' AND deleted_at IS NULL;

ALTER TABLE bank_reconciliation_event DROP CONSTRAINT bank_reconciliation_event_event_type_check;
ALTER TABLE bank_reconciliation_event ADD CONSTRAINT bank_reconciliation_event_event_type_check
 CHECK(event_type IN ('created','ledger_captured','match_proposed','match_confirmed','match_rejected','unmatched',
 'adjustment_linked','submitted','approved','returned','deleted'));

CREATE FUNCTION guard_bank_reconciliation_deletion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW.deleted_at IS NOT NULL OR NEW.deleted_by IS NOT NULL OR NEW.delete_reason IS NOT NULL THEN
   RAISE EXCEPTION 'New reconciliation cannot be deleted' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
 END IF;
 IF OLD.deleted_at IS NOT NULL THEN
  RAISE EXCEPTION 'Deleted reconciliation evidence is immutable' USING ERRCODE='23514';
 END IF;
 IF NEW.deleted_at IS NOT NULL THEN
  IF OLD.state<>'in_progress' OR NEW.state<>'in_progress'
   OR (to_jsonb(NEW)-ARRAY['deleted_at','deleted_by','delete_reason','row_version','updated_at'])
      IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['deleted_at','deleted_by','delete_reason','row_version','updated_at'])
   OR NEW.deleted_by IS DISTINCT FROM current_setting('nexora.user_id',true)
   OR (bank_has_live_permission(NEW.tenant_id,NEW.company_id,NEW.deleted_by,'banking.reconciliation.match') IS NOT TRUE) THEN
   RAISE EXCEPTION 'Only authorized in-progress reconciliation deletion is permitted' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM bank_reconciliation_adjustment a
     WHERE(a.tenant_id,a.company_id,a.reconciliation_id)=(NEW.tenant_id,NEW.company_id,NEW.id)
      AND(a.state<>'draft' OR a.deleted_at IS NULL))
   OR EXISTS(SELECT 1 FROM bank_reconciliation_match m
     WHERE(m.tenant_id,m.company_id,m.reconciliation_id)=(NEW.tenant_id,NEW.company_id,NEW.id)
      AND m.state IN('proposed','confirmed')) THEN
   RAISE EXCEPTION 'Reconciliation deletion must retain adjustments and release provisional matches' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER bank_reconciliation_deletion_guard BEFORE INSERT OR UPDATE ON bank_reconciliation
 FOR EACH ROW EXECUTE FUNCTION guard_bank_reconciliation_deletion();

-- Serialize child changes with deletion; retained children cannot be reused or posted.
CREATE FUNCTION guard_deleted_reconciliation_child() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent bank_reconciliation%ROWTYPE; item jsonb; previous jsonb;
BEGIN
 item:=CASE WHEN TG_OP='DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
 SELECT * INTO parent FROM bank_reconciliation
 WHERE(tenant_id,company_id,id)=(item->>'tenant_id',item->>'company_id',item->>'reconciliation_id') FOR SHARE;
 IF parent.deleted_at IS NOT NULL THEN
  RAISE EXCEPTION 'Deleted reconciliation evidence is immutable' USING ERRCODE='23514';
 END IF;
 IF TG_TABLE_NAME='bank_reconciliation_adjustment' THEN
  previous:=CASE WHEN TG_OP='INSERT' THEN '{}'::jsonb ELSE to_jsonb(OLD) END;
  IF previous->>'deleted_at' IS NOT NULL THEN
   RAISE EXCEPTION 'Deleted adjustment evidence is immutable' USING ERRCODE='23514';
  END IF;
  IF item->>'deleted_at' IS NOT NULL THEN
   IF TG_OP<>'UPDATE' OR parent.state<>'in_progress' OR item->>'state'<>'draft'
    OR (item-ARRAY['deleted_at','row_version','updated_at']) IS DISTINCT FROM (previous-ARRAY['deleted_at','row_version','updated_at'])
    OR (bank_has_live_permission(parent.tenant_id,parent.company_id,current_setting('nexora.user_id',true),'banking.reconciliation.match') IS NOT TRUE) THEN
    RAISE EXCEPTION 'Only draft adjustments may be retained during reconciliation deletion' USING ERRCODE='23514';
   END IF;
  END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD;END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER bank_reconciliation_deleted_child_guard BEFORE INSERT OR UPDATE OR DELETE ON bank_reconciliation_match
 FOR EACH ROW EXECUTE FUNCTION guard_deleted_reconciliation_child();
CREATE TRIGGER bank_reconciliation_deleted_child_guard BEFORE INSERT OR UPDATE OR DELETE ON bank_reconciliation_ledger_line
 FOR EACH ROW EXECUTE FUNCTION guard_deleted_reconciliation_child();
CREATE TRIGGER bank_reconciliation_deleted_child_guard BEFORE INSERT OR UPDATE OR DELETE ON bank_reconciliation_adjustment
 FOR EACH ROW EXECUTE FUNCTION guard_deleted_reconciliation_child();
CREATE TRIGGER bank_reconciliation_deleted_child_guard BEFORE INSERT OR UPDATE OR DELETE ON bank_reconciliation_manual_selection
 FOR EACH ROW EXECUTE FUNCTION guard_deleted_reconciliation_child();

CREATE FUNCTION require_deleted_adjustment_parent() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.deleted_at IS NOT NULL AND NOT EXISTS(SELECT 1 FROM bank_reconciliation
  WHERE(tenant_id,company_id,id)=(NEW.tenant_id,NEW.company_id,NEW.reconciliation_id) AND deleted_at IS NOT NULL) THEN
  RAISE EXCEPTION 'Retired draft adjustments require a deleted reconciliation' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER bank_reconciliation_adjustment_deleted_parent AFTER INSERT OR UPDATE ON bank_reconciliation_adjustment
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION require_deleted_adjustment_parent();

INSERT INTO nexora_schema_migration(module_name,version,name) VALUES('finance',46,'bank_reconciliation_deletion');
