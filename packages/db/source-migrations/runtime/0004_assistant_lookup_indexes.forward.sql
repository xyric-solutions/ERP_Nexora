-- The Nexora Assistant looks records up by exact code or name, ignoring case
-- (lower(column) = $1, at most two rows). These expression indexes serve those
-- lookups; the directory lists' substring search (ilike '%…%') cannot use a btree
-- and is unchanged. Additive only: no data or constraint changes.
CREATE INDEX IF NOT EXISTS sales_document_lower_code ON sales_document (tenant_id, company_id, kind, lower(code));
CREATE INDEX IF NOT EXISTS procurement_document_lower_code ON procurement_document (tenant_id, company_id, kind, lower(code));
CREATE INDEX IF NOT EXISTS procurement_supplier_lower_code ON procurement_supplier (tenant_id, company_id, lower(code));
CREATE INDEX IF NOT EXISTS procurement_supplier_lower_name ON procurement_supplier (tenant_id, company_id, lower(name));
CREATE INDEX IF NOT EXISTS inventory_product_lower_code ON inventory_product (tenant_id, company_id, lower(code));
CREATE INDEX IF NOT EXISTS inventory_product_lower_name ON inventory_product (tenant_id, company_id, lower(name));
-- finance_party_directory is a view over finance_subledger_party (code) and party (name).
CREATE INDEX IF NOT EXISTS finance_subledger_party_lower_code ON finance_subledger_party (tenant_id, company_id, lower(code));
CREATE INDEX IF NOT EXISTS party_lower_name ON party (tenant_id, company_id, lower(name));
CREATE INDEX IF NOT EXISTS bank_payment_lower_reference ON bank_payment (tenant_id, company_id, lower(reference));
CREATE INDEX IF NOT EXISTS bank_receipt_lower_reference ON bank_receipt (tenant_id, company_id, lower(reference));
INSERT INTO nexora_schema_migration (module_name, version, name)
VALUES ('runtime', 4, 'assistant_lookup_indexes');
