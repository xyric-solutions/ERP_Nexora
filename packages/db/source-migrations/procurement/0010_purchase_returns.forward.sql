-- Vendor product returns: an approved return names one approved Bill. It is a
-- commercial document; AP changes only through the linked Finance credit note.
ALTER TABLE procurement_document DROP CONSTRAINT procurement_document_kind_check;
ALTER TABLE procurement_document ADD CONSTRAINT procurement_document_kind_check
 CHECK(kind IN ('request','rfq','order','receipt','bill','return','payment','multi_payment'));
ALTER TABLE procurement_document ADD CONSTRAINT procurement_return_source
 CHECK(kind<>'return' OR (supplier_id IS NOT NULL AND source_id IS NOT NULL AND due_date IS NULL
  AND additional_charges='[]'::jsonb AND allocations='[]'::jsonb));
INSERT INTO nexora_schema_migration(module_name,version,name) VALUES('procurement',10,'purchase_returns');
