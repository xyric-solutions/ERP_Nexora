-- HR156: Organisation Structure's Project is an organization_unit of type
-- branch. Reuse the existing branch foreign key instead of copying projects
-- into Finance. Existing Finance project links and historical rows stay intact.
-- Rollback: restore the HR149 validator only after branch-only requisitions
-- have been migrated deliberately; never relabel their project identities.
CREATE OR REPLACE FUNCTION validate_hr_manpower_requisition() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE grade_currency text; grade_min numeric; grade_max numeric;
BEGIN
  IF (TG_OP='INSERT' OR NEW.project_id IS DISTINCT FROM OLD.project_id OR NEW.branch_id IS DISTINCT FROM OLD.branch_id)
     AND ((NEW.project_id IS NULL AND NEW.branch_id IS NULL) OR NEW.hiring_basis IS NULL) THEN
    RAISE EXCEPTION 'project and hiring basis are required' USING ERRCODE='23514';
  END IF;
  IF TG_OP='INSERT' AND NEW.cost_center_id IS NULL THEN RAISE EXCEPTION 'cost centre is required' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS (SELECT 1 FROM hr_master_record WHERE tenant_id=NEW.tenant_id AND id=NEW.designation_id AND company_id=NEW.company_id AND master_type='designation' AND status='active') THEN RAISE EXCEPTION 'designation must be active in the selected company' USING ERRCODE='23514'; END IF;
  IF NEW.cost_center_id IS NOT NULL AND (TG_OP='INSERT' OR NEW.cost_center_id IS DISTINCT FROM OLD.cost_center_id) AND NOT EXISTS (SELECT 1 FROM hr_master_record WHERE tenant_id=NEW.tenant_id AND id=NEW.cost_center_id AND company_id=NEW.company_id AND master_type='cost_center' AND status='active') THEN RAISE EXCEPTION 'cost centre must be active in the selected company' USING ERRCODE='23514'; END IF;
  IF NEW.employment_setup_id IS NOT NULL AND (TG_OP='INSERT' OR NEW.employment_setup_id IS DISTINCT FROM OLD.employment_setup_id) AND NOT EXISTS (SELECT 1 FROM hr_master_record WHERE tenant_id=NEW.tenant_id AND id=NEW.employment_setup_id AND company_id=NEW.company_id AND master_type='employment_setup' AND status='active') THEN RAISE EXCEPTION 'employment setup must be active in the selected company' USING ERRCODE='23514'; END IF;
  SELECT currency_code,band_minimum,band_maximum INTO grade_currency,grade_min,grade_max FROM hr_job_grade_detail detail JOIN hr_master_record master ON master.tenant_id=detail.tenant_id AND master.id=detail.master_record_id WHERE detail.tenant_id=NEW.tenant_id AND detail.master_record_id=NEW.job_grade_id AND detail.company_id=NEW.company_id AND master.status='active';
  IF grade_currency IS NULL THEN RAISE EXCEPTION 'job grade must be active in the selected company' USING ERRCODE='23514'; END IF;
  IF grade_currency<>NEW.currency_code OR grade_min IS NULL OR grade_max IS NULL OR NEW.salary_minimum<grade_min OR NEW.salary_maximum>grade_max THEN RAISE EXCEPTION 'salary range must be within the configured job grade band and currency' USING ERRCODE='23514'; END IF;
  IF NEW.project_id IS NOT NULL AND (TG_OP='INSERT' OR NEW.project_id IS DISTINCT FROM OLD.project_id) AND NOT EXISTS (SELECT 1 FROM erp_project project WHERE project.tenant_id=NEW.tenant_id AND project.company_id=NEW.company_id AND project.id=NEW.project_id AND project.status='active') THEN RAISE EXCEPTION 'project must be active in the selected company' USING ERRCODE='23514'; END IF;
  IF NEW.branch_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM organization_unit branch WHERE branch.tenant_id=NEW.tenant_id AND branch.id=NEW.branch_id AND branch.type='branch' AND branch.status='active' AND organization_unit_is_within_company(NEW.tenant_id, NEW.branch_id, NEW.company_id)) THEN RAISE EXCEPTION 'organization project must be active in the selected company' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS (SELECT 1 FROM organization_unit department WHERE department.tenant_id=NEW.tenant_id AND department.id=NEW.department_id AND department.type='department' AND department.status='active' AND organization_unit_is_within_company(NEW.tenant_id, NEW.department_id, NEW.company_id)) THEN RAISE EXCEPTION 'department must be active in the selected company' USING ERRCODE='23514'; END IF;
  IF NEW.branch_id IS NOT NULL AND NEW.project_id IS NULL
     AND (TG_OP='INSERT' OR NEW.branch_id IS DISTINCT FROM OLD.branch_id OR NEW.department_id IS DISTINCT FROM OLD.department_id OR NEW.project_id IS DISTINCT FROM OLD.project_id)
     AND NOT organization_unit_is_within_company(NEW.tenant_id,NEW.department_id,NEW.branch_id) THEN
    RAISE EXCEPTION 'department must be within the selected organization project' USING ERRCODE='23514';
  END IF;
  IF NEW.replacement_employee_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM employee_assignment WHERE tenant_id=NEW.tenant_id AND employee_id=NEW.replacement_employee_id AND company_id=NEW.company_id) THEN RAISE EXCEPTION 'replacement employee must belong to the selected company' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;

INSERT INTO nexora_schema_migration(module_name,version,name)
VALUES ('hr',156,'requisition_organization_projects');
