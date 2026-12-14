ALTER TABLE fixed_asset_record ADD COLUMN deleted_at timestamptz, ADD COLUMN deleted_by text, ADD COLUMN delete_reason text,
 ADD FOREIGN KEY(tenant_id,deleted_by) REFERENCES security_user_account(tenant_id,id),
 ADD CONSTRAINT draft_deletion_metadata CHECK ((deleted_at IS NULL AND deleted_by IS NULL AND delete_reason IS NULL)
  OR (deleted_at IS NOT NULL AND deleted_by IS NOT NULL AND delete_reason IS NOT NULL AND length(btrim(delete_reason)) BETWEEN 3 AND 500 AND status='draft'));
ALTER TABLE fixed_asset_event ADD COLUMN deleted_at timestamptz, ADD COLUMN deleted_by text, ADD COLUMN delete_reason text,
 ADD FOREIGN KEY(tenant_id,deleted_by) REFERENCES security_user_account(tenant_id,id),
 ADD CONSTRAINT draft_deletion_metadata CHECK ((deleted_at IS NULL AND deleted_by IS NULL AND delete_reason IS NULL)
  OR (deleted_at IS NOT NULL AND deleted_by IS NOT NULL AND delete_reason IS NOT NULL AND length(btrim(delete_reason)) BETWEEN 3 AND 500 AND state='draft'));
ALTER TABLE fixed_asset_depreciation_run ADD COLUMN deleted_at timestamptz, ADD COLUMN deleted_by text, ADD COLUMN delete_reason text,
 ADD FOREIGN KEY(tenant_id,deleted_by) REFERENCES security_user_account(tenant_id,id),
 ADD CONSTRAINT draft_deletion_metadata CHECK ((deleted_at IS NULL AND deleted_by IS NULL AND delete_reason IS NULL)
  OR (deleted_at IS NOT NULL AND deleted_by IS NOT NULL AND delete_reason IS NOT NULL AND length(btrim(delete_reason)) BETWEEN 3 AND 500 AND state='draft'));
CREATE FUNCTION guard_fixed_asset_draft_deletion() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE permission text; derived_columns text[];
BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW.deleted_at IS NOT NULL OR NEW.deleted_by IS NOT NULL OR NEW.delete_reason IS NOT NULL THEN RAISE EXCEPTION 'New drafts cannot start deleted' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 IF OLD.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'Deleted draft evidence is immutable' USING ERRCODE='23514'; END IF;
 IF NEW.deleted_at IS NULL THEN RETURN NEW; END IF;
 permission:=CASE TG_TABLE_NAME WHEN 'fixed_asset_record' THEN 'assets.asset.edit' WHEN 'fixed_asset_depreciation_run' THEN 'assets.asset.depreciate' ELSE 'assets.asset.'||CASE to_jsonb(NEW)->>'type' WHEN 'transfer' THEN 'transfer' WHEN 'maintenance' THEN 'maintain' WHEN 'verification' THEN 'maintain' WHEN 'impairment' THEN 'impair' WHEN 'disposal' THEN 'dispose' ELSE 'return' END END;
 -- Stored generated fields are computed after BEFORE triggers. Their source policy/assignment must still match.
 SELECT coalesce(array_agg(attname::text),'{}'::text[]) INTO derived_columns FROM pg_attribute WHERE attrelid=TG_RELID AND attgenerated<>'' AND NOT attisdropped;
 IF (coalesce(to_jsonb(OLD)->>'state',to_jsonb(OLD)->>'status')='draft'
   AND NEW.deleted_by=current_setting('nexora.user_id',true)
   AND bank_has_live_permission(NEW.tenant_id,NEW.company_id,NEW.deleted_by,permission)
   AND NEW.version=OLD.version+1
   AND (to_jsonb(NEW)-(ARRAY['deleted_at','deleted_by','delete_reason','version','updated_by','updated_at']||derived_columns))=(to_jsonb(OLD)-(ARRAY['deleted_at','deleted_by','delete_reason','version','updated_by','updated_at']||derived_columns))) IS NOT TRUE
 THEN RAISE EXCEPTION 'Only an authorized draft deletion with unchanged content is allowed' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER draft_deletion_guard BEFORE INSERT OR UPDATE ON fixed_asset_record FOR EACH ROW EXECUTE FUNCTION guard_fixed_asset_draft_deletion();
CREATE TRIGGER draft_deletion_guard BEFORE INSERT OR UPDATE ON fixed_asset_event FOR EACH ROW EXECUTE FUNCTION guard_fixed_asset_draft_deletion();
CREATE TRIGGER draft_deletion_guard BEFORE INSERT OR UPDATE ON fixed_asset_depreciation_run FOR EACH ROW EXECUTE FUNCTION guard_fixed_asset_draft_deletion();
DROP INDEX fixed_asset_serial;
CREATE UNIQUE INDEX fixed_asset_serial ON fixed_asset_record(tenant_id,company_id,lower(details->>'serial_number')) WHERE deleted_at IS NULL AND btrim(details->>'serial_number')<>'';
CREATE FUNCTION guard_fixed_asset_deleted_dependency() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_TABLE_NAME='fixed_asset_record' THEN
  IF NEW.deleted_at IS NOT NULL AND (EXISTS(SELECT 1 FROM fixed_asset_event e WHERE(e.tenant_id,e.company_id,e.asset_id)=(NEW.tenant_id,NEW.company_id,NEW.id) AND e.deleted_at IS NULL)
    OR EXISTS(SELECT 1 FROM fixed_asset_depreciation_run r CROSS JOIN LATERAL jsonb_array_elements(r.details) d WHERE(r.tenant_id,r.company_id)=(NEW.tenant_id,NEW.company_id) AND r.deleted_at IS NULL AND d->>'asset_id'=NEW.id)) THEN RAISE EXCEPTION 'Asset is used by lifecycle documents' USING ERRCODE='23514'; END IF;
 ELSIF TG_TABLE_NAME='fixed_asset_event' THEN
  IF NEW.deleted_at IS NULL THEN
   PERFORM 1 FROM fixed_asset_record a WHERE(a.tenant_id,a.company_id,a.id)=(NEW.tenant_id,NEW.company_id,NEW.asset_id) AND a.deleted_at IS NULL FOR SHARE;
   IF NOT FOUND THEN RAISE EXCEPTION 'A deleted asset cannot receive events' USING ERRCODE='23514'; END IF;
  ELSIF EXISTS(SELECT 1 FROM fixed_asset_event e WHERE(e.tenant_id,e.company_id,e.input->>'return_event_id')=(NEW.tenant_id,NEW.company_id,NEW.id) AND e.deleted_at IS NULL) THEN RAISE EXCEPTION 'Return event is used by refunds' USING ERRCODE='23514'; END IF;
 ELSIF NEW.deleted_at IS NOT NULL AND NEW.lifecycle_event_id IS NOT NULL THEN RAISE EXCEPTION 'Lifecycle depreciation is retained with its event' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER deleted_dependency_guard BEFORE INSERT OR UPDATE ON fixed_asset_record FOR EACH ROW EXECUTE FUNCTION guard_fixed_asset_deleted_dependency();
CREATE TRIGGER deleted_dependency_guard BEFORE INSERT OR UPDATE ON fixed_asset_event FOR EACH ROW EXECUTE FUNCTION guard_fixed_asset_deleted_dependency();
CREATE TRIGGER deleted_dependency_guard BEFORE INSERT OR UPDATE ON fixed_asset_depreciation_run FOR EACH ROW EXECUTE FUNCTION guard_fixed_asset_deleted_dependency();
CREATE FUNCTION require_fixed_asset_deleted_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.deleted_at IS NOT NULL AND NOT EXISTS(SELECT 1 FROM fixed_asset_audit a WHERE(a.tenant_id,a.company_id,a.entity_id,a.actor_id,a.action,a.reason)=(NEW.tenant_id,NEW.company_id,NEW.id,NEW.deleted_by,'deleted',NEW.delete_reason) AND a.after_value=to_jsonb(NEW))
 THEN RAISE EXCEPTION 'Draft deletion requires immutable asset audit evidence' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER deleted_audit_evidence AFTER INSERT OR UPDATE ON fixed_asset_record DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION require_fixed_asset_deleted_evidence();
CREATE CONSTRAINT TRIGGER deleted_audit_evidence AFTER INSERT OR UPDATE ON fixed_asset_event DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION require_fixed_asset_deleted_evidence();
CREATE CONSTRAINT TRIGGER deleted_audit_evidence AFTER INSERT OR UPDATE ON fixed_asset_depreciation_run DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION require_fixed_asset_deleted_evidence();
CREATE OR REPLACE FUNCTION guard_fixed_asset_acquisition() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE source_amount numeric;allocated numeric;journal text;BEGIN
 -- Serialize all allocations against the original financial evidence, including direct SQL callers.
 SELECT l.journal_id INTO journal FROM journal_line l JOIN journal_entry j ON j.tenant_id=l.tenant_id AND j.id=l.journal_id WHERE l.tenant_id=NEW.tenant_id AND l.id=NEW.source_line_id AND j.company_id=NEW.company_id;
 PERFORM pg_advisory_xact_lock(hashtextextended('fixed-asset-source-journal:'||NEW.tenant_id||':'||NEW.company_id||':'||journal,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('fixed-asset-source:'||NEW.tenant_id||':'||NEW.source_line_id,0));
 SELECT l.base_debit-l.base_credit INTO source_amount FROM journal_line l JOIN journal_entry j ON j.tenant_id=l.tenant_id AND j.id=l.journal_id
 WHERE l.tenant_id=NEW.tenant_id AND l.id=NEW.source_line_id AND j.company_id=NEW.company_id AND j.status='posted'
 AND NOT EXISTS(SELECT 1 FROM finance_subledger_operation o JOIN finance_subledger_operation r ON r.tenant_id=o.tenant_id AND r.company_id=o.company_id AND r.type='reversal' AND r.state='posted' AND r.payload->>'operation_id'=o.id WHERE o.tenant_id=j.tenant_id AND o.company_id=j.company_id AND o.journal_id=j.id) FOR SHARE OF j,l;
 SELECT coalesce(sum(amount),0) INTO allocated FROM fixed_asset_acquisition x JOIN fixed_asset_record a ON(a.tenant_id,a.company_id,a.id)=(x.tenant_id,x.company_id,x.asset_id) AND a.deleted_at IS NULL WHERE x.tenant_id=NEW.tenant_id AND x.source_line_id=NEW.source_line_id;
 IF source_amount IS NULL OR source_amount<allocated+NEW.amount THEN RAISE EXCEPTION 'Asset allocations exceed posted acquisition evidence' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION guard_fixed_asset_journal_reversal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.status='reversed' AND OLD.status='posted' THEN
  IF EXISTS(SELECT 1 FROM fixed_asset_acquisition a JOIN fixed_asset_record registered ON(registered.tenant_id,registered.company_id,registered.id)=(a.tenant_id,a.company_id,a.asset_id) AND registered.deleted_at IS NULL JOIN journal_line l ON l.tenant_id=a.tenant_id AND l.id=a.source_line_id WHERE l.tenant_id=OLD.tenant_id AND a.company_id=OLD.company_id AND l.journal_id=OLD.id)
   OR EXISTS(SELECT 1 FROM fixed_asset_event WHERE tenant_id=OLD.tenant_id AND company_id=OLD.company_id AND state='posted' AND (journal_id=OLD.id OR preview->>'linked_journal_id'=OLD.id))
   OR EXISTS(SELECT 1 FROM fixed_asset_depreciation_run r WHERE r.tenant_id=OLD.tenant_id AND r.company_id=OLD.company_id AND (r.journal_id=OLD.id OR r.reversal_journal_id=OLD.id)
    AND NOT(r.journal_id=OLD.id AND r.state='posted' AND r.id=coalesce(current_setting('nexora.asset_depreciation_reversal',true),'') AND bank_has_live_permission(OLD.tenant_id,OLD.company_id,current_setting('nexora.user_id',true),'assets.asset.reverse'))) THEN
   RAISE EXCEPTION 'Asset-linked journals require their owning governed lifecycle workflow' USING ERRCODE='23514',CONSTRAINT='registered_asset_acquisition';
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE FUNCTION guard_fixed_asset_deleted_child() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 PERFORM 1 FROM fixed_asset_record a WHERE(a.tenant_id,a.company_id,a.id)=(NEW.tenant_id,NEW.company_id,NEW.asset_id) AND a.deleted_at IS NULL FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Deleted registrations cannot receive acquisition or attachment evidence' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER deleted_parent_guard BEFORE INSERT ON fixed_asset_acquisition FOR EACH ROW EXECUTE FUNCTION guard_fixed_asset_deleted_child();
CREATE TRIGGER deleted_parent_guard BEFORE INSERT ON fixed_asset_attachment FOR EACH ROW EXECUTE FUNCTION guard_fixed_asset_deleted_child();
CREATE FUNCTION guard_fixed_asset_deleted_run_assets() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 -- Lock referenced registrations before checking, so direct inserts cannot race a registration deletion.
 IF NEW.deleted_at IS NULL THEN
  PERFORM 1 FROM fixed_asset_record a WHERE(a.tenant_id,a.company_id)=(NEW.tenant_id,NEW.company_id) AND a.id IN(SELECT d->>'asset_id' FROM jsonb_array_elements(NEW.details) d) ORDER BY a.id FOR SHARE;
 END IF;
 IF NEW.deleted_at IS NULL AND EXISTS(SELECT 1 FROM jsonb_array_elements(NEW.details) d JOIN fixed_asset_record a ON(a.tenant_id,a.company_id,a.id)=(NEW.tenant_id,NEW.company_id,d->>'asset_id') WHERE a.deleted_at IS NOT NULL)
 THEN RAISE EXCEPTION 'Deleted assets cannot be used by depreciation drafts' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER deleted_run_asset_guard BEFORE INSERT OR UPDATE ON fixed_asset_depreciation_run FOR EACH ROW EXECUTE FUNCTION guard_fixed_asset_deleted_run_assets();
INSERT INTO nexora_schema_migration(module_name,version,name) VALUES('fixed_assets',8,'draft_deletion');
