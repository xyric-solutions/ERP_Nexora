-- Optional Organisation Structure context and per-product transfer details.
-- No historical records are relabelled and no stock balances are changed.
CREATE FUNCTION inventory_company_organization(tenant text, company text)
RETURNS TABLE(id text,parent_id text,type text,code text,name text,status text,ancestry text[])
LANGUAGE sql STABLE AS $$
 WITH RECURSIVE tree AS (
   SELECT u.id,u.parent_id,u.type,u.code,u.name,u.status,ARRAY[u.id] AS ancestry
     FROM organization_unit u WHERE u.tenant_id=tenant AND u.id=company AND u.type='company'
   UNION ALL
   SELECT u.id,u.parent_id,u.type,u.code,u.name,u.status,tree.ancestry||u.id
     FROM organization_unit u JOIN tree ON u.parent_id=tree.id
    WHERE u.tenant_id=tenant AND NOT u.id=ANY(tree.ancestry) AND cardinality(tree.ancestry)<64
 ) SELECT * FROM tree;
$$;

ALTER TABLE inventory_transfer
 ADD COLUMN from_location_id text,
 ADD COLUMN from_project_id text,
 ADD COLUMN to_location_id text,
 ADD COLUMN to_project_id text,
 ADD FOREIGN KEY(tenant_id,from_location_id) REFERENCES organization_unit(tenant_id,id),
 ADD FOREIGN KEY(tenant_id,from_project_id) REFERENCES organization_unit(tenant_id,id),
 ADD FOREIGN KEY(tenant_id,to_location_id) REFERENCES organization_unit(tenant_id,id),
 ADD FOREIGN KEY(tenant_id,to_project_id) REFERENCES organization_unit(tenant_id,id);
ALTER TABLE inventory_transfer_line ADD COLUMN details text NOT NULL DEFAULT '' CHECK(length(details)<=1000);

CREATE FUNCTION validate_inventory_transfer_context() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE location text; project text; side integer;
BEGIN
 FOR side IN 1..2 LOOP
  location:=CASE WHEN side=1 THEN NEW.from_location_id ELSE NEW.to_location_id END;
  project:=CASE WHEN side=1 THEN NEW.from_project_id ELSE NEW.to_project_id END;
  IF location IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM inventory_company_organization(NEW.tenant_id,NEW.company_id) u
     WHERE u.id=location AND u.type='division' AND u.status='active'
  ) THEN RAISE EXCEPTION 'Select an active location of this company' USING ERRCODE='23514'; END IF;
  IF project IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM inventory_company_organization(NEW.tenant_id,NEW.company_id) u
     WHERE u.id=project AND u.type='branch' AND u.status='active'
       AND (location IS NULL OR location=ANY(u.ancestry))
  ) THEN RAISE EXCEPTION 'Select an active project within the selected company and location' USING ERRCODE='23514'; END IF;
 END LOOP;
 RETURN NEW;
END $$;
CREATE TRIGGER inventory_transfer_context BEFORE INSERT OR UPDATE ON inventory_transfer
 FOR EACH ROW EXECUTE FUNCTION validate_inventory_transfer_context();

INSERT INTO nexora_schema_migration(module_name,version,name)
VALUES('inventory',8,'transfer_context_details');
