-- HR156: the salary proposed when an employee draft is prepared.
--
-- It is a proposal only: Payroll never reads it, nothing is paid from it, and the governed salary
-- assignment (structure, approval, effective dates) is still made in Payroll. It is kept apart from
-- the employee profile because it is confidential: the API writes it with hr.payroll.salary.manage
-- and reads it with hr.payroll.salary.read. One per employee, immutable, tenant-isolated.
--
-- Additive: one new table. Reversible by dropping the table.

CREATE TABLE hr_employee_proposed_salary (
    tenant_id text NOT NULL,
    employee_id text NOT NULL,
    company_id text NOT NULL,
    amount numeric(18,4) NOT NULL CHECK (amount > 0),
    currency_code text NOT NULL CHECK (currency_code ~ '^[A-Z]{3}$'),
    created_by text NOT NULL CHECK (char_length(btrim(created_by)) BETWEEN 1 AND 128),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, employee_id),
    FOREIGN KEY (tenant_id, employee_id) REFERENCES employee (tenant_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (tenant_id, company_id) REFERENCES organization_unit (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX idx_hr_employee_proposed_salary_company
    ON hr_employee_proposed_salary (tenant_id, company_id, employee_id);

ALTER TABLE hr_employee_proposed_salary ENABLE ROW LEVEL SECURITY;
ALTER TABLE hr_employee_proposed_salary FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON hr_employee_proposed_salary
    USING (tenant_id = current_setting('nexora.tenant_id', true))
    WITH CHECK (tenant_id = current_setting('nexora.tenant_id', true));
CREATE TRIGGER hr_employee_proposed_salary_immutable BEFORE UPDATE OR DELETE ON hr_employee_proposed_salary
FOR EACH ROW EXECUTE FUNCTION reject_hr_immutable_mutation();

INSERT INTO nexora_schema_migration(module_name,version,name)
VALUES ('hr',156,'employee_proposed_salary');
