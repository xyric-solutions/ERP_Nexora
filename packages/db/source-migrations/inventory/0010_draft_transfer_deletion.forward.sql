-- Retain transfer instructions, lines, attachments and immutable audit evidence.
ALTER TABLE inventory_transfer ADD COLUMN deleted_at timestamptz,
 ADD COLUMN deleted_by text, ADD COLUMN delete_reason text,
 ADD FOREIGN KEY(tenant_id,deleted_by) REFERENCES security_user_account(tenant_id,id),
 ADD CONSTRAINT inventory_transfer_delete_metadata CHECK(
  (deleted_at IS NULL AND deleted_by IS NULL AND delete_reason IS NULL) OR
  (deleted_at IS NOT NULL AND deleted_by IS NOT NULL AND delete_reason IS NOT NULL AND length(btrim(delete_reason)) BETWEEN 3 AND 500));
ALTER TABLE inventory_operation_change DROP CONSTRAINT inventory_operation_change_action_check;
ALTER TABLE inventory_operation_change ADD CONSTRAINT inventory_operation_change_action_check
 CHECK(action IN('created','saved','deleted'));
CREATE FUNCTION guard_deleted_transfer() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'A new transfer cannot be deleted' USING ERRCODE='23514'; END IF;
 ELSIF OLD.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'Deleted transfers are immutable' USING ERRCODE='23514';
 ELSIF NEW.deleted_at IS NOT NULL THEN
  IF NEW.deleted_by IS DISTINCT FROM current_setting('nexora.user_id',true)
    OR NEW.deleted_by IS DISTINCT FROM OLD.created_by
    OR bank_has_live_permission(NEW.tenant_id,NEW.company_id,NEW.deleted_by,'inventory.item.create') IS NOT TRUE
    OR bank_has_live_permission(NEW.tenant_id,NEW.company_id,NEW.deleted_by,'inventory.stock.read') IS NOT TRUE
    OR (to_jsonb(NEW)-ARRAY['deleted_at','deleted_by','delete_reason','row_version','updated_by','updated_at'])
      IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['deleted_at','deleted_by','delete_reason','row_version','updated_by','updated_at'])
    OR EXISTS(SELECT 1 FROM inventory_stock_operation o WHERE(o.tenant_id,o.company_id,o.payload->>'source_id')=(NEW.tenant_id,NEW.company_id,NEW.id)
      AND o.kind='transfer' AND o.state NOT IN('cancelled','reversed'))
  THEN RAISE EXCEPTION 'Only the authorized creator can delete an unused draft transfer' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER inventory_transfer_deletion BEFORE INSERT OR UPDATE ON inventory_transfer
 FOR EACH ROW EXECUTE FUNCTION guard_deleted_transfer();
CREATE FUNCTION guard_deleted_transfer_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent inventory_transfer%ROWTYPE;
BEGIN
 SELECT * INTO parent FROM inventory_transfer WHERE(tenant_id,company_id,id)=
  (coalesce(NEW.tenant_id,OLD.tenant_id),coalesce(NEW.company_id,OLD.company_id),coalesce(NEW.transfer_id,OLD.transfer_id)) FOR SHARE;
 IF parent.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'Deleted transfer evidence is immutable' USING ERRCODE='23514'; END IF;
 RETURN coalesce(NEW,OLD);
END $$;
CREATE TRIGGER inventory_transfer_deleted_lines BEFORE INSERT OR UPDATE OR DELETE ON inventory_transfer_line
 FOR EACH ROW EXECUTE FUNCTION guard_deleted_transfer_evidence();
CREATE TRIGGER inventory_transfer_deleted_attachments BEFORE INSERT OR UPDATE OR DELETE ON inventory_transfer_attachment
 FOR EACH ROW EXECUTE FUNCTION guard_deleted_transfer_evidence();
CREATE FUNCTION require_active_transfer_source() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE removed timestamptz;
BEGIN
 IF NEW.kind='transfer' AND NEW.state NOT IN('cancelled','reversed') THEN
  SELECT deleted_at INTO removed FROM inventory_transfer WHERE(tenant_id,company_id,id)=
   (NEW.tenant_id,NEW.company_id,NEW.payload->>'source_id') FOR SHARE;
  IF removed IS NOT NULL THEN RAISE EXCEPTION 'Deleted transfer cannot source a stock movement' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER inventory_transfer_active_source BEFORE INSERT OR UPDATE ON inventory_stock_operation
 FOR EACH ROW EXECUTE FUNCTION require_active_transfer_source();
CREATE FUNCTION require_transfer_deletion_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.deleted_at IS NOT NULL AND NOT EXISTS(
  SELECT 1 FROM inventory_operation_change e
  WHERE (e.tenant_id,e.company_id,e.entity_type,e.entity_id,e.record_version,e.actor_id,e.action)=
    (NEW.tenant_id,NEW.company_id,'transfer',NEW.id,NEW.row_version,NEW.deleted_by,'deleted')
   AND e.snapshot->>'delete_reason'=NEW.delete_reason
 ) THEN RAISE EXCEPTION 'Draft deletion requires its matching audit evidence' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER inventory_transfer_deletion_evidence AFTER INSERT OR UPDATE ON inventory_transfer
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION require_transfer_deletion_evidence();
INSERT INTO nexora_schema_migration(module_name,version,name) VALUES('inventory',10,'draft_transfer_deletion');
