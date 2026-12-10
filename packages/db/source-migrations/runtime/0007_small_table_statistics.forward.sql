-- Renumbered from runtime 0003, which password_recovery_email already used. Ledgers that
-- recorded it as version 3 are moved to 7 by the source migration runner.
-- Small reference tables (a few to a few hundred rows per tenant) never reach the
-- default auto-analyze threshold of 50 changed rows plus 10%, so they can stay
-- without statistics. The planner then assumes about one row and builds cross
-- joins: the assistant's sales list read 245,600 buffers in 265 ms on the Scale
-- Test company instead of 6,306 buffers in 18 ms once analysed.
--
-- A threshold of 5 changed rows (plus the default 10%) keeps them analysed. For
-- a table that grows large the 10% term dominates, so this costs nothing there.
-- Storage parameters only: no data or schema shape changes.
DO $$
DECLARE name text;
BEGIN
  FOREACH name IN ARRAY ARRAY[
    'tenant',
    'security_user_account',
    'security_user_company_access',
    'security_user_role_assignment_version',
    'organization_unit',
    'erp_project',
    'erp_location',
    'currency',
    'company_currency',
    'company_currency_profile',
    'fiscal_calendar',
    'financial_period',
    'bank_account',
    'finance_tax_definition',
    'hr_master_record',
    'inventory_warehouse',
    'inventory_product_category',
    'inventory_unit'
  ] LOOP
    IF to_regclass('public.' || name) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE %I SET (autovacuum_analyze_threshold = 5)', name);
      EXECUTE format('ANALYZE %I', name);
    END IF;
  END LOOP;
END $$;
INSERT INTO nexora_schema_migration (module_name, version, name)
VALUES ('runtime', 7, 'small_table_statistics');
