-- Keep every immutable preparation link while allowing replacement of a deleted draft.
ALTER TABLE procurement_accounting_link DROP CONSTRAINT procurement_accounting_link_pkey;
ALTER TABLE procurement_accounting_link ADD PRIMARY KEY(tenant_id,company_id,document_id,operation_id);
CREATE FUNCTION guard_active_procurement_accounting_link() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 PERFORM 1 FROM procurement_document d
 WHERE(d.tenant_id,d.company_id,d.id)=(NEW.tenant_id,NEW.company_id,NEW.document_id) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Purchase source is unavailable' USING ERRCODE='23514'; END IF;
 PERFORM 1 FROM finance_subledger_operation o
 WHERE(o.tenant_id,o.company_id,o.id)=(NEW.tenant_id,NEW.company_id,NEW.operation_id)
  AND o.deleted_at IS NULL FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Deleted accounting drafts cannot claim a Purchase source' USING ERRCODE='23514'; END IF;
 IF EXISTS(
  SELECT 1 FROM procurement_accounting_link l JOIN finance_subledger_operation o
   ON(o.tenant_id,o.company_id,o.id)=(l.tenant_id,l.company_id,l.operation_id)
  WHERE(l.tenant_id,l.company_id,l.document_id)=(NEW.tenant_id,NEW.company_id,NEW.document_id)
   AND l.operation_id<>NEW.operation_id AND o.deleted_at IS NULL
 ) THEN RAISE EXCEPTION 'Purchase source already has an active accounting preparation' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER active_source_guard BEFORE INSERT ON procurement_accounting_link
 FOR EACH ROW EXECUTE FUNCTION guard_active_procurement_accounting_link();
INSERT INTO nexora_schema_migration(module_name,version,name)
 VALUES('procurement',9,'retained_accounting_source_links');
