-- A draft asset may be recorded before it is paid for. The posted acquisition is linked, once, when the
-- draft is submitted; nothing past draft can exist without it, so register balances stay tied to the ledger.
-- Reversal: link or keep every draft's source, then restore NOT NULL and the 0001 function bodies.
ALTER TABLE fixed_asset_record ALTER COLUMN source_line_id DROP NOT NULL;
ALTER TABLE fixed_asset_record ADD CONSTRAINT fixed_asset_unpaid_is_draft
 CHECK(source_line_id IS NOT NULL OR (status='draft' AND accumulated_depreciation=0 AND impairment=0));
CREATE OR REPLACE FUNCTION guard_fixed_asset_record() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE linking boolean;
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Fixed assets cannot be deleted' USING ERRCODE='23514'; END IF;
 linking:=TG_OP='UPDATE' AND OLD.source_line_id IS NULL AND NEW.source_line_id IS NOT NULL AND OLD.status='draft';
 IF TG_OP='UPDATE' AND ((NEW.tenant_id,NEW.company_id,NEW.id,NEW.code,NEW.category_id,NEW.category_snapshot,NEW.created_by,NEW.created_at,NEW.base_currency,NEW.decimal_places) IS DISTINCT FROM
 (OLD.tenant_id,OLD.company_id,OLD.id,OLD.code,OLD.category_id,OLD.category_snapshot,OLD.created_by,OLD.created_at,OLD.base_currency,OLD.decimal_places)
 OR (NOT linking AND (NEW.source_line_id,NEW.acquisition_date,NEW.supplier_id) IS DISTINCT FROM (OLD.source_line_id,OLD.acquisition_date,OLD.supplier_id))
 OR NEW.version<>OLD.version+1) THEN
 RAISE EXCEPTION 'Asset identity and accounting policy are immutable; updates require a new version' USING ERRCODE='23514'; END IF;
 IF TG_OP='UPDATE' AND (OLD.status<>'draft' OR NEW.status<>'draft') AND
 (NEW.residual_value,NEW.useful_life_months,NEW.method,NEW.annual_rate_percent,NEW.in_service_date,NEW.depreciation_start)
 IS DISTINCT FROM (OLD.residual_value,OLD.useful_life_months,OLD.method,OLD.annual_rate_percent,OLD.in_service_date,OLD.depreciation_start) THEN
 RAISE EXCEPTION 'Depreciation policy changes are restricted to unsubmitted drafts' USING ERRCODE='23514';END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION require_fixed_asset_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE acquisition_total numeric;depreciation_total numeric;impairment_total numeric;BEGIN
 IF NOT EXISTS(SELECT 1 FROM fixed_asset_audit e WHERE e.tenant_id=NEW.tenant_id AND e.company_id=NEW.company_id AND e.entity_id=NEW.id
  AND e.actor_id=current_setting('nexora.user_id',true) AND coalesce(e.after_value->'asset'->>'version',e.after_value->>'version')=NEW.version::text) THEN
 RAISE EXCEPTION 'Asset mutations require atomic immutable audit evidence' USING ERRCODE='23514';END IF;
 IF EXISTS(SELECT 1 FROM fixed_asset_record a WHERE a.tenant_id=NEW.tenant_id AND a.company_id=NEW.company_id AND a.id=NEW.id AND a.version>NEW.version) THEN RETURN NULL;END IF;
 IF NEW.status IN ('returned','disposed') AND NOT EXISTS(SELECT 1 FROM fixed_asset_event e WHERE e.tenant_id=NEW.tenant_id AND e.company_id=NEW.company_id AND e.asset_id=NEW.id AND e.state='posted' AND e.type=CASE WHEN NEW.status='returned' THEN 'return' ELSE 'disposal' END) THEN RAISE EXCEPTION 'Terminal assets require their posted lifecycle event' USING ERRCODE='23514';END IF;
 SELECT coalesce(sum(amount),0) INTO acquisition_total FROM fixed_asset_acquisition WHERE tenant_id=NEW.tenant_id AND company_id=NEW.company_id AND asset_id=NEW.id;
 SELECT coalesce(sum(amount),0) INTO depreciation_total FROM fixed_asset_depreciation_effect WHERE tenant_id=NEW.tenant_id AND company_id=NEW.company_id AND asset_id=NEW.id AND reversed_at IS NULL;
 SELECT coalesce(sum((preview->>'amount')::numeric),0) INTO impairment_total FROM fixed_asset_event WHERE tenant_id=NEW.tenant_id AND company_id=NEW.company_id AND asset_id=NEW.id AND type='impairment' AND state='posted';
 IF (NEW.source_line_id IS NULL AND acquisition_total<>0) OR (NEW.source_line_id IS NOT NULL AND NEW.cost<>acquisition_total) OR NEW.accumulated_depreciation<>depreciation_total OR NEW.impairment<>impairment_total THEN
 RAISE EXCEPTION 'Asset balances must reconcile to immutable source and lifecycle evidence' USING ERRCODE='23514';END IF;
 IF NEW.source_line_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM journal_line l JOIN journal_entry j ON j.tenant_id=l.tenant_id AND j.id=l.journal_id WHERE l.tenant_id=NEW.tenant_id AND l.id=NEW.source_line_id AND j.company_id=NEW.company_id AND j.status='posted' AND l.account_id=NEW.category_snapshot->>'asset_account_id' AND j.posting_date=NEW.acquisition_date) THEN
 RAISE EXCEPTION 'Asset source evidence must match the company, policy and acquisition date' USING ERRCODE='23514';END IF;
 IF NEW.cost*power(10::numeric,NEW.decimal_places)<>trunc(NEW.cost*power(10::numeric,NEW.decimal_places)) OR NEW.residual_value*power(10::numeric,NEW.decimal_places)<>trunc(NEW.residual_value*power(10::numeric,NEW.decimal_places)) THEN
 RAISE EXCEPTION 'Asset amounts exceed functional currency precision' USING ERRCODE='23514';END IF;
 RETURN NULL;
END $$;
INSERT INTO nexora_schema_migration(module_name,version,name) VALUES('fixed_assets',8,'unpaid_draft_assets');
