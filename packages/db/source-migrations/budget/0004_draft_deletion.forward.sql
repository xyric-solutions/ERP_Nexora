ALTER TABLE budget_version ADD COLUMN deleted_at timestamptz, ADD COLUMN deleted_by text, ADD COLUMN delete_reason text,
 ADD FOREIGN KEY(tenant_id,deleted_by) REFERENCES security_user_account(tenant_id,id),
 ADD CONSTRAINT draft_deletion_metadata CHECK ((deleted_at IS NULL AND deleted_by IS NULL AND delete_reason IS NULL)
  OR (deleted_at IS NOT NULL AND deleted_by IS NOT NULL AND delete_reason IS NOT NULL AND length(btrim(delete_reason)) BETWEEN 3 AND 500 AND state='draft'));
CREATE FUNCTION guard_budget_draft_deletion() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE permission text;
BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW.deleted_at IS NOT NULL OR NEW.deleted_by IS NOT NULL OR NEW.delete_reason IS NOT NULL THEN RAISE EXCEPTION 'New drafts cannot start deleted' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 IF OLD.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'Deleted draft evidence is immutable' USING ERRCODE='23514'; END IF;
 IF NEW.deleted_at IS NULL THEN RETURN NEW; END IF;
 permission:='budget.plan.update';
 IF (coalesce(to_jsonb(OLD)->>'state',to_jsonb(OLD)->>'status')='draft'
   AND NEW.deleted_by=current_setting('nexora.user_id',true)
   AND bank_has_live_permission(NEW.tenant_id,NEW.company_id,NEW.deleted_by,permission)
   AND NEW.version=OLD.version+1
   AND (to_jsonb(NEW)-ARRAY['deleted_at','deleted_by','delete_reason','version','updated_by','updated_at'])=(to_jsonb(OLD)-ARRAY['deleted_at','deleted_by','delete_reason','version','updated_by','updated_at'])) IS NOT TRUE
 THEN RAISE EXCEPTION 'Only an authorized draft deletion with unchanged content is allowed' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER draft_deletion_guard BEFORE INSERT OR UPDATE ON budget_version FOR EACH ROW EXECUTE FUNCTION guard_budget_draft_deletion();
CREATE FUNCTION guard_budget_deleted_dependencies() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.deleted_at IS NOT NULL THEN
  IF EXISTS(SELECT 1 FROM budget_version v WHERE(v.tenant_id,v.company_id,v.parent_id)=(NEW.tenant_id,NEW.company_id,NEW.id) AND v.deleted_at IS NULL)
   OR EXISTS(SELECT 1 FROM budget_policy p WHERE(p.tenant_id,p.company_id,p.control_version_id)=(NEW.tenant_id,NEW.company_id,NEW.id))
   THEN RAISE EXCEPTION 'Budget version is still referenced' USING ERRCODE='23514'; END IF;
 ELSIF NEW.parent_id IS NOT NULL THEN
  PERFORM 1 FROM budget_version v WHERE(v.tenant_id,v.company_id,v.id)=(NEW.tenant_id,NEW.company_id,NEW.parent_id) AND v.deleted_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Deleted parent budget cannot be used' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER draft_dependency_guard BEFORE INSERT OR UPDATE ON budget_version FOR EACH ROW EXECUTE FUNCTION guard_budget_deleted_dependencies();
CREATE FUNCTION guard_budget_deleted_lines() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE removed timestamptz; BEGIN
 IF TG_TABLE_NAME='budget_line' THEN
  SELECT deleted_at INTO removed FROM budget_version WHERE tenant_id=coalesce(NEW.tenant_id,OLD.tenant_id) AND company_id=coalesce(NEW.company_id,OLD.company_id) AND id=coalesce(NEW.version_id,OLD.version_id) FOR SHARE;
 ELSE
  SELECT v.deleted_at INTO removed FROM budget_line l JOIN budget_version v ON(v.tenant_id,v.company_id,v.id)=(l.tenant_id,l.company_id,l.version_id)
   WHERE(l.tenant_id,l.company_id,l.id)=(coalesce(NEW.tenant_id,OLD.tenant_id),coalesce(NEW.company_id,OLD.company_id),coalesce(NEW.managed_line_id,OLD.managed_line_id)) FOR SHARE OF v;
 END IF;
 IF removed IS NOT NULL THEN RAISE EXCEPTION 'Deleted budget evidence is immutable' USING ERRCODE='23514'; END IF;
 RETURN coalesce(NEW,OLD);
END $$;
CREATE TRIGGER deleted_parent_guard BEFORE INSERT OR UPDATE OR DELETE ON budget_line FOR EACH ROW EXECUTE FUNCTION guard_budget_deleted_lines();
CREATE TRIGGER deleted_parent_guard BEFORE INSERT OR UPDATE OR DELETE ON budget FOR EACH ROW EXECUTE FUNCTION guard_budget_deleted_lines();
CREATE FUNCTION require_budget_deleted_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.deleted_at IS NOT NULL AND NOT EXISTS(SELECT 1 FROM budget_audit e WHERE(e.tenant_id,e.company_id,e.entity,e.entity_id,e.record_version,e.actor_id,e.action,e.reason)=(NEW.tenant_id,NEW.company_id,'budget_version',NEW.id,NEW.version,NEW.deleted_by,'deleted',NEW.delete_reason))
 THEN RAISE EXCEPTION 'Draft deletion requires its audit event' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER deleted_audit_evidence AFTER INSERT OR UPDATE ON budget_version DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION require_budget_deleted_evidence();
INSERT INTO nexora_schema_migration(module_name,version,name) VALUES('budget',4,'draft_deletion');
