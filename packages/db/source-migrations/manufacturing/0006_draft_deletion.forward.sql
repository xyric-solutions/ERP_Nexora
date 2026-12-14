-- Retained draft removal; existing audit/version guards remain in force.
ALTER TABLE manufacturing_plan ADD COLUMN deleted_at timestamptz, ADD COLUMN deleted_by text, ADD COLUMN delete_reason text,
 ADD FOREIGN KEY(tenant_id,deleted_by) REFERENCES security_user_account(tenant_id,id),
 ADD CONSTRAINT draft_deletion_metadata CHECK ((deleted_at IS NULL AND deleted_by IS NULL AND delete_reason IS NULL)
  OR (deleted_at IS NOT NULL AND deleted_by IS NOT NULL AND delete_reason IS NOT NULL AND length(btrim(delete_reason)) BETWEEN 3 AND 500 AND state='draft'));
ALTER TABLE manufacturing_order ADD COLUMN deleted_at timestamptz, ADD COLUMN deleted_by text, ADD COLUMN delete_reason text,
 ADD FOREIGN KEY(tenant_id,deleted_by) REFERENCES security_user_account(tenant_id,id),
 ADD CONSTRAINT draft_deletion_metadata CHECK ((deleted_at IS NULL AND deleted_by IS NULL AND delete_reason IS NULL)
  OR (deleted_at IS NOT NULL AND deleted_by IS NOT NULL AND delete_reason IS NOT NULL AND length(btrim(delete_reason)) BETWEEN 3 AND 500 AND state='draft'));
ALTER TABLE manufacturing_change DROP CONSTRAINT manufacturing_change_action_check;
ALTER TABLE manufacturing_change ADD CHECK(action IN ('created','saved','converted','submit','approve','return','deleted','draft_restored'));
CREATE FUNCTION guard_manufacturing_draft_deletion() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE permission text;
BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW.deleted_at IS NOT NULL OR NEW.deleted_by IS NOT NULL OR NEW.delete_reason IS NOT NULL THEN RAISE EXCEPTION 'New drafts cannot start deleted' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 IF OLD.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'Deleted draft evidence is immutable' USING ERRCODE='23514'; END IF;
 IF NEW.deleted_at IS NULL THEN RETURN NEW; END IF;
 permission:=CASE TG_TABLE_NAME WHEN 'manufacturing_plan' THEN 'manufacturing.plan.create' ELSE 'manufacturing.order.create' END;
 IF (coalesce(to_jsonb(OLD)->>'state',to_jsonb(OLD)->>'status')='draft'
   AND NEW.deleted_by=current_setting('nexora.user_id',true)
   AND bank_has_live_permission(NEW.tenant_id,NEW.company_id,NEW.deleted_by,permission)
   AND NEW.row_version=OLD.row_version+1
   AND (to_jsonb(NEW)-ARRAY['deleted_at','deleted_by','delete_reason','row_version','updated_by','updated_at'])=(to_jsonb(OLD)-ARRAY['deleted_at','deleted_by','delete_reason','row_version','updated_by','updated_at'])) IS NOT TRUE
 THEN RAISE EXCEPTION 'Only an authorized draft deletion with unchanged content is allowed' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER draft_deletion_guard BEFORE INSERT OR UPDATE ON manufacturing_plan FOR EACH ROW EXECUTE FUNCTION guard_manufacturing_draft_deletion();
CREATE TRIGGER draft_deletion_guard BEFORE INSERT OR UPDATE ON manufacturing_order FOR EACH ROW EXECUTE FUNCTION guard_manufacturing_draft_deletion();
CREATE OR REPLACE FUNCTION guard_manufacturing_record() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Manufacturing records must be retained' USING ERRCODE='23514'; END IF;
 IF TG_OP='INSERT' AND NEW.row_version<>1 THEN RAISE EXCEPTION 'Initial Manufacturing version required' USING ERRCODE='23514'; END IF;
 -- PL/pgSQL does not short-circuit AND: only read NEW.state on tables that have it.
 IF TG_OP='INSERT' AND TG_TABLE_NAME IN ('manufacturing_plan','manufacturing_order') THEN
  IF NEW.state<>'draft' THEN RAISE EXCEPTION 'Manufacturing documents start as drafts' USING ERRCODE='23514'; END IF;
 END IF;
 IF TG_OP='UPDATE' THEN
  IF (NEW.tenant_id,NEW.company_id,NEW.id,NEW.code,NEW.created_by,NEW.created_at)
    IS DISTINCT FROM (OLD.tenant_id,OLD.company_id,OLD.id,OLD.code,OLD.created_by,OLD.created_at)
    OR NEW.row_version<>OLD.row_version+1 THEN RAISE EXCEPTION 'Immutable Manufacturing identity/version' USING ERRCODE='23514'; END IF;
  IF TG_TABLE_NAME='manufacturing_bom' AND NEW.product_id<>OLD.product_id THEN
   RAISE EXCEPTION 'A Bill of Materials keeps its finished product' USING ERRCODE='23514';
  END IF;
  IF TG_TABLE_NAME='manufacturing_plan' THEN
   IF OLD.state='converted' AND NOT (NEW.state='draft' AND NEW.manufacturing_order_id IS NULL
    AND (to_jsonb(NEW)-ARRAY['state','manufacturing_order_id','row_version','updated_by','updated_at'])=(to_jsonb(OLD)-ARRAY['state','manufacturing_order_id','row_version','updated_by','updated_at'])
    AND EXISTS(SELECT 1 FROM manufacturing_order o WHERE (o.tenant_id,o.company_id,o.id)=(OLD.tenant_id,OLD.company_id,OLD.manufacturing_order_id) AND o.state='draft' AND o.deleted_at IS NOT NULL))
   THEN RAISE EXCEPTION 'Converted production plans are immutable' USING ERRCODE='23514'; END IF;
  END IF;
  IF TG_TABLE_NAME='manufacturing_order' THEN
   IF OLD.state='approved' THEN RAISE EXCEPTION 'Approved manufacturing orders are immutable' USING ERRCODE='23514'; END IF;
   IF NEW.plan_id IS DISTINCT FROM OLD.plan_id THEN RAISE EXCEPTION 'A manufacturing order keeps its source plan' USING ERRCODE='23514'; END IF;
   IF OLD.state='submitted' AND (to_jsonb(NEW)-ARRAY['state','row_version','updated_by','updated_at','approval_instance_id','return_comment','approver_id'])
       IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['state','row_version','updated_by','updated_at','approval_instance_id','return_comment','approver_id']) THEN
    RAISE EXCEPTION 'Submitted manufacturing order terms are immutable' USING ERRCODE='23514';
   END IF;
   -- A draft (or a legacy returned order) is confirmed and approved in one step; legacy submitted orders may still be decided.
   IF NOT ((OLD.state IN ('draft','returned') AND NEW.state IN (OLD.state,'submitted','approved'))
     OR (OLD.state='submitted' AND NEW.state IN ('approved','returned'))) THEN
    RAISE EXCEPTION 'Invalid manufacturing order lifecycle transition' USING ERRCODE='23514';
   END IF;
   -- Approval terms are frozen: the approved row must match the confirmed draft apart from lifecycle fields.
   IF NEW.state='approved' AND OLD.state IN ('draft','returned')
     AND (to_jsonb(NEW)-ARRAY['state','row_version','updated_by','updated_at','approval_instance_id','return_comment','approver_id'])
       IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['state','row_version','updated_by','updated_at','approval_instance_id','return_comment','approver_id']) THEN
    RAISE EXCEPTION 'Confirmation cannot change the order terms' USING ERRCODE='23514';
   END IF;
  END IF;
 END IF;
 RETURN NEW;
END $$;
DROP INDEX manufacturing_order_plan;
CREATE UNIQUE INDEX manufacturing_order_plan ON manufacturing_order(tenant_id,company_id,plan_id) WHERE plan_id IS NOT NULL AND deleted_at IS NULL;
CREATE FUNCTION guard_manufacturing_deleted_children() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent jsonb; BEGIN
 EXECUTE format('SELECT to_jsonb(p) FROM %I p WHERE tenant_id=$1 AND company_id=$2 AND id=$3 FOR SHARE', TG_ARGV[0]) INTO parent
 USING coalesce(NEW.tenant_id,OLD.tenant_id),coalesce(NEW.company_id,OLD.company_id),coalesce(to_jsonb(NEW)->>TG_ARGV[1],to_jsonb(OLD)->>TG_ARGV[1]);
 IF parent->>'deleted_at' IS NOT NULL THEN RAISE EXCEPTION 'Deleted draft lines are immutable' USING ERRCODE='23514'; END IF;
 RETURN coalesce(NEW,OLD);
END $$;
CREATE TRIGGER deleted_parent_guard BEFORE INSERT OR UPDATE OR DELETE ON manufacturing_plan_line FOR EACH ROW EXECUTE FUNCTION guard_manufacturing_deleted_children('manufacturing_plan','plan_id');
CREATE TRIGGER deleted_parent_guard BEFORE INSERT OR UPDATE OR DELETE ON manufacturing_order_line FOR EACH ROW EXECUTE FUNCTION guard_manufacturing_deleted_children('manufacturing_order','order_id');
CREATE FUNCTION guard_manufacturing_draft_dependencies() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.deleted_at IS NOT NULL THEN
  IF TG_TABLE_NAME='manufacturing_plan' THEN
   IF EXISTS(SELECT 1 FROM manufacturing_order o WHERE(o.tenant_id,o.company_id,o.plan_id)=(OLD.tenant_id,OLD.company_id,OLD.id) AND o.deleted_at IS NULL) THEN RAISE EXCEPTION 'Plan is still used by an order' USING ERRCODE='23514'; END IF;
  ELSIF EXISTS(SELECT 1 FROM inventory_stock_operation s WHERE(s.tenant_id,s.company_id,s.payload->>'source_id')=(OLD.tenant_id,OLD.company_id,OLD.id) AND s.state NOT IN ('cancelled','reversed')) THEN RAISE EXCEPTION 'Order is still used by stock' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER draft_dependency_guard BEFORE UPDATE ON manufacturing_plan FOR EACH ROW EXECUTE FUNCTION guard_manufacturing_draft_dependencies();
CREATE TRIGGER draft_dependency_guard BEFORE UPDATE ON manufacturing_order FOR EACH ROW EXECUTE FUNCTION guard_manufacturing_draft_dependencies();
CREATE FUNCTION require_manufacturing_deleted_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.deleted_at IS NOT NULL AND NOT EXISTS(SELECT 1 FROM manufacturing_change e WHERE(e.tenant_id,e.company_id,e.entity_type,e.entity_id,e.record_version,e.actor_id,e.action,e.reason)=(NEW.tenant_id,NEW.company_id,CASE TG_TABLE_NAME WHEN 'manufacturing_plan' THEN 'plan' ELSE 'order' END,NEW.id,NEW.row_version,NEW.deleted_by,'deleted',NEW.delete_reason))
 THEN RAISE EXCEPTION 'Draft deletion requires its audit event' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER deleted_audit_evidence AFTER INSERT OR UPDATE ON manufacturing_plan DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION require_manufacturing_deleted_evidence();
CREATE CONSTRAINT TRIGGER deleted_audit_evidence AFTER INSERT OR UPDATE ON manufacturing_order DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION require_manufacturing_deleted_evidence();
CREATE FUNCTION guard_manufacturing_deleted_plan_reference() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.deleted_at IS NULL AND NEW.plan_id IS NOT NULL THEN
  PERFORM 1 FROM manufacturing_plan p WHERE(p.tenant_id,p.company_id,p.id)=(NEW.tenant_id,NEW.company_id,NEW.plan_id) AND p.deleted_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Deleted production plans cannot be used' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER deleted_plan_guard BEFORE INSERT OR UPDATE ON manufacturing_order FOR EACH ROW EXECUTE FUNCTION guard_manufacturing_deleted_plan_reference();
INSERT INTO nexora_schema_migration(module_name,version,name) VALUES('manufacturing',6,'draft_deletion');
