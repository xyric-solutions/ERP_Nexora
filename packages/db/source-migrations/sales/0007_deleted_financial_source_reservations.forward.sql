-- A retained deleted draft must not reserve its commercial source forever.
DROP INDEX sales_financial_operation_once;
CREATE UNIQUE INDEX sales_financial_operation_once
 ON finance_subledger_operation(tenant_id,company_id,sales_document_id)
 WHERE sales_document_id IS NOT NULL AND deleted_at IS NULL;
CREATE OR REPLACE FUNCTION attach_sales_financial_source() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE reference text;source sales_document%ROWTYPE;
BEGIN
 -- Removal of an unchanged draft does not need to reapprove its source terms.
 -- Finance's deletion guard independently checks authority, version and immutable content.
 IF TG_OP='UPDATE' AND OLD.state='draft' AND NEW.state='draft'
  AND OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL
  AND (to_jsonb(NEW)-ARRAY['deleted_at','deleted_by','delete_reason','version','updated_at'])
   IS NOT DISTINCT FROM(to_jsonb(OLD)-ARRAY['deleted_at','deleted_by','delete_reason','version','updated_at'])
 THEN RETURN NEW; END IF;
 reference:=CASE WHEN NEW.type='recognition' THEN nullif(NEW.payload->>'sales_document_id','') ELSE NULL END;
 IF NEW.sales_document_id IS NOT NULL AND NEW.sales_document_id IS DISTINCT FROM reference THEN RAISE EXCEPTION 'Financial Sales reference differs from its payload';END IF;
 NEW.sales_document_id:=reference;
 IF TG_OP='UPDATE' AND NEW.sales_document_id IS DISTINCT FROM OLD.sales_document_id THEN RAISE EXCEPTION 'Financial Sales reference is immutable';END IF;
 IF reference IS NOT NULL AND NEW.state<>'rejected' THEN
  SELECT * INTO source FROM sales_document WHERE(tenant_id,company_id,id)=(NEW.tenant_id,NEW.company_id,reference) FOR SHARE;
  IF source.id IS NULL OR source.state<>'approved' OR source.kind NOT IN('invoice','credit') OR NEW.payload->>'side'<>'receivable'
   OR NEW.payload->>'kind'<>(CASE WHEN source.kind='invoice' THEN 'invoice' ELSE 'credit_note' END)
   OR NEW.payload->>'party_id' IS DISTINCT FROM source.customer_id OR NEW.payload->>'currency'<>source.currency
   OR NEW.operation_date<>source.document_date OR(NEW.payload->>'due_date')::date<>coalesce(source.due_date,source.document_date)
   OR(NEW.payload->>'amount')::numeric<>source.net_amount OR NEW.payload ? 'source_document_id'
   OR NEW.payload->'dimensions'->>'project' IS DISTINCT FROM source.project_id OR NEW.payload->'dimensions'->>'location' IS DISTINCT FROM source.location_id
   OR NOT bank_has_live_permission(NEW.tenant_id,NEW.company_id,current_setting('nexora.user_id',true),'sales.document.read') THEN RAISE EXCEPTION 'Authorized approved Sales accounting evidence is required';END IF;
  PERFORM sales_validate_document(source.tenant_id,source.company_id,source.id,true);
 END IF;RETURN NEW;
END $$;

INSERT INTO nexora_schema_migration(module_name,version,name)
 VALUES('sales',7,'deleted_financial_source_reservations');
