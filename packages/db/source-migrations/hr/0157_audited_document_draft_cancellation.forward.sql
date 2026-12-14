-- Retain HR draft evidence; only draft-to-cancelled transitions are added.
-- Existing RLS, immutable history, version, independent decisions and source guards remain.
DO $$ DECLARE c record; expression text; terminal text; BEGIN
 FOR c IN SELECT conrelid::regclass AS tbl,conname,pg_get_expr(conbin,conrelid) AS expression
 FROM pg_constraint WHERE contype='c' AND conrelid IN('hr_payroll_adjustment'::regclass,'hr_payroll_localization_request'::regclass,'hr_settlement_benefit_rule'::regclass,'hr_settlement_encashment_rule'::regclass,'hr_ot_monetary_policy_version'::regclass,'hr_learning_record'::regclass,'hr_performance_record'::regclass)
 AND (pg_get_expr(conbin,conrelid) ~ '\mstate\M' OR pg_get_expr(conbin,conrelid) ~ '\mstatus\M')
 LOOP
  terminal:=CASE c.tbl::text
   WHEN 'hr_payroll_adjustment' THEN '(state=''cancelled'' AND submitted_by IS NULL AND approved_by IS NULL AND consumed_result_id IS NULL)'
   WHEN 'hr_ot_monetary_policy_version' THEN '(status=''cancelled'' AND submitted_by IS NULL AND approved_by IS NULL AND released_by IS NULL)'
   WHEN 'hr_learning_record' THEN '(kind=''programme'' AND state=''cancelled'')'
   WHEN 'hr_performance_record' THEN '(kind IN(''review'',''outcome'') AND state=''cancelled'')'
   ELSE '(state=''cancelled'' AND submitted_by IS NULL AND decided_by IS NULL)' END;
  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I',c.tbl,c.conname);
  EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I CHECK ((%s) OR (%s))',c.tbl,c.conname,c.expression,terminal);
 END LOOP;
END $$;
CREATE OR REPLACE FUNCTION protect_hr_localization_request() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Governed statutory setup history cannot be deleted'; END IF;
 IF (to_jsonb(NEW)-ARRAY['state','version','submitted_by','submitted_at','decided_by','decided_at']) IS DISTINCT FROM(to_jsonb(OLD)-ARRAY['state','version','submitted_by','submitted_at','decided_by','decided_at']) OR NEW.version<>OLD.version+1 OR NOT((OLD.state='draft' AND NEW.state IN('submitted','cancelled')) OR(OLD.state='submitted' AND NEW.state IN('approved','rejected'))) THEN RAISE EXCEPTION 'Invalid statutory setup transition or altered terms'; END IF;
 IF OLD.state='submitted' AND(NEW.submitted_by IS DISTINCT FROM OLD.submitted_by OR NEW.submitted_at IS DISTINCT FROM OLD.submitted_at) THEN RAISE EXCEPTION 'Submitted statutory review identity is immutable'; END IF;
 IF NEW.state<>'cancelled' AND NEW.submitted_by IS DISTINCT FROM NEW.created_by THEN RAISE EXCEPTION 'The statutory maker must submit the request'; END IF;
 IF NEW.kind='pack_release' AND NEW.state IN('approved','rejected') AND NEW.decided_by=NEW.created_by THEN RAISE EXCEPTION 'Rule publication requires independent review'; END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION protect_hr_managed_ot_lifecycle() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE old_state text;new_state text;ignored text[];
BEGIN
 IF NOT OLD.workflow_managed THEN RETURN COALESCE(NEW,OLD); END IF;
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Governed monetary overtime authority cannot be deleted'; END IF;
 old_state=COALESCE(to_jsonb(OLD)->>'state',to_jsonb(OLD)->>'status');new_state=COALESCE(to_jsonb(NEW)->>'state',to_jsonb(NEW)->>'status');
 ignored=ARRAY['state','status','workflow_version','submitted_by','submitted_at','approved_by','approved_at','released_by','released_at','evidence_hash'];
 IF NEW.workflow_version<>OLD.workflow_version+1 OR (to_jsonb(NEW)-ignored) IS DISTINCT FROM (to_jsonb(OLD)-ignored) THEN RAISE EXCEPTION 'Governed monetary overtime terms and version are protected'; END IF;
 IF NOT ((old_state='draft' AND new_state IN('submitted','cancelled')) OR (old_state='submitted' AND new_state IN('approved','rejected')) OR (TG_TABLE_NAME='hr_ot_monetary_policy_version' AND old_state='approved' AND new_state='released')) THEN RAISE EXCEPTION 'Invalid governed monetary overtime transition'; END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION guard_hr_correction_workflow() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN
  IF OLD.workflow_managed THEN RAISE EXCEPTION 'Correction history cannot be deleted' USING ERRCODE='23514'; END IF;
  RETURN OLD;
 END IF;
 IF NOT NEW.workflow_managed THEN
  IF TG_OP='UPDATE' AND OLD.workflow_managed THEN RAISE EXCEPTION 'Correction governance cannot be removed' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('nexora:hr:attendance:'||NEW.tenant_id||':'||NEW.company_id,0));
 IF NOT (TG_OP='UPDATE' AND OLD.status='draft' AND NEW.status='cancelled') AND EXISTS(SELECT 1 FROM hr_attendance_period WHERE tenant_id=NEW.tenant_id AND company_id=NEW.company_id AND state='locked' AND month=date_trunc('month',NEW.work_date)::date) THEN RAISE EXCEPTION 'Attendance period is locked' USING ERRCODE='23514'; END IF;
 IF TG_OP='INSERT' THEN
  IF NEW.status<>'draft' OR NEW.version<>1 OR NEW.submitted_by IS NOT NULL OR NEW.manager_decided_by IS NOT NULL OR NEW.hr_decided_by IS NOT NULL THEN RAISE EXCEPTION 'New corrections must start as drafts' USING ERRCODE='23514'; END IF;
 ELSE
  IF NOT OLD.workflow_managed THEN RAISE EXCEPTION 'Legacy correction evidence cannot be converted in place' USING ERRCODE='23514'; END IF;
  IF OLD.status IN ('approved','rejected','cancelled') THEN RAISE EXCEPTION 'Final correction evidence is immutable' USING ERRCODE='23514'; END IF;
  IF NEW.version<>OLD.version+1 OR ROW(NEW.id,NEW.tenant_id,NEW.company_id,NEW.employee_id,NEW.work_date,NEW.requested_by,NEW.reference,NEW.created_at) IS DISTINCT FROM ROW(OLD.id,OLD.tenant_id,OLD.company_id,OLD.employee_id,OLD.work_date,OLD.requested_by,OLD.reference,OLD.created_at) THEN RAISE EXCEPTION 'Correction identity or version is protected' USING ERRCODE='23514'; END IF;
  IF NOT ((OLD.status='draft' AND NEW.status IN ('draft','pending_manager','cancelled')) OR (OLD.status='pending_manager' AND NEW.status IN ('pending_hr','rejected','cancelled')) OR (OLD.status='pending_hr' AND NEW.status IN ('approved','rejected','cancelled'))) THEN RAISE EXCEPTION 'Correction state transition is invalid' USING ERRCODE='23514'; END IF;
  IF OLD.status<>'draft' AND ROW(NEW.kind,NEW.stated_in,NEW.stated_out,NEW.reason,NEW.submitted_by,NEW.manager_employee_id,NEW.manager_user_id,NEW.subject_user_ids) IS DISTINCT FROM ROW(OLD.kind,OLD.stated_in,OLD.stated_out,OLD.reason,OLD.submitted_by,OLD.manager_employee_id,OLD.manager_user_id,OLD.subject_user_ids) THEN RAISE EXCEPTION 'Submitted correction terms and routing are immutable' USING ERRCODE='23514'; END IF;
  IF OLD.status='pending_hr' AND ROW(NEW.manager_decided_by,NEW.manager_decided_at,NEW.manager_override_event_id) IS DISTINCT FROM ROW(OLD.manager_decided_by,OLD.manager_decided_at,OLD.manager_override_event_id) THEN RAISE EXCEPTION 'Manager decision history is immutable' USING ERRCODE='23514'; END IF;
 END IF;
 IF NEW.status IN ('pending_manager','pending_hr','approved') THEN
  IF NEW.submitted_by IS NULL OR NEW.manager_user_id IS NULL OR NEW.review_source_hash IS NULL THEN RAISE EXCEPTION 'Submitted correction needs routing and source evidence' USING ERRCODE='23514'; END IF;
  IF EXISTS(SELECT 1 FROM hr_attendance_correction WHERE tenant_id=NEW.tenant_id AND company_id=NEW.company_id AND employee_id=NEW.employee_id AND work_date=NEW.work_date AND id<>NEW.id AND status IN ('pending_manager','pending_hr','approved')) THEN RAISE EXCEPTION 'Another correction is active for this employee date' USING ERRCODE='23514'; END IF;
 END IF;
 IF NEW.status IN ('pending_hr','approved') AND (NEW.manager_decided_by IS DISTINCT FROM NEW.manager_user_id OR NEW.manager_decided_at IS NULL) THEN RAISE EXCEPTION 'Assigned manager approval is required' USING ERRCODE='23514'; END IF;
 IF NEW.status='approved' AND (NEW.hr_decided_by IS NULL OR NEW.hr_decided_at IS NULL) THEN RAISE EXCEPTION 'Final HR decision is required' USING ERRCODE='23514'; END IF;
 IF NEW.manager_decided_by IS NOT NULL AND (NEW.manager_decided_by=NEW.requested_by OR NEW.manager_decided_by=NEW.submitted_by OR NEW.manager_decided_by=ANY(NEW.subject_user_ids)) AND NEW.manager_override_event_id IS NULL THEN RAISE EXCEPTION 'Manager maker-checker separation requires override evidence' USING ERRCODE='23514'; END IF;
 IF NEW.hr_decided_by IS NOT NULL AND (NEW.hr_decided_by=NEW.requested_by OR NEW.hr_decided_by=NEW.submitted_by OR NEW.hr_decided_by=NEW.manager_decided_by OR NEW.hr_decided_by=ANY(NEW.subject_user_ids)) AND NEW.hr_override_event_id IS NULL THEN RAISE EXCEPTION 'HR maker-checker separation requires override evidence' USING ERRCODE='23514'; END IF;
 NEW.updated_at:=now();RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION public.guard_hr_benefit_rule()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE salary jsonb;
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Company benefit policy history is immutable';END IF;
 salary:=NEW.terms->'salary_basis';
 IF NEW.terms->>'category' IS DISTINCT FROM NEW.category OR(NEW.terms->>'effective_from')::date IS DISTINCT FROM NEW.effective_from OR(NEW.terms->>'effective_to')::date IS DISTINCT FROM NEW.effective_to OR NEW.terms->>'basis' NOT IN('fixed_amount','completed_service_years','service_days') OR NEW.terms->>'direction' NOT IN('earning','deduction') OR(NEW.terms->>'maximum_units')::integer NOT BETWEEN 1 AND 36500 OR(NEW.terms->>'minimum_service_days')::integer NOT BETWEEN 0 AND 36500 OR(NEW.terms->>'basis'='fixed_amount' AND(NEW.terms->>'maximum_units')::integer<>1) OR length(btrim(NEW.terms->>'policy_reference'))<1 THEN RAISE EXCEPTION 'Benefit terms must retain exact bounded policy settings';END IF;
 IF NEW.terms->>'basis'='service_days' THEN
  IF NEW.terms->>'service_day_count' IS NULL OR NEW.terms->>'service_day_count' NOT IN('elapsed','inclusive') OR NOT(NEW.terms ? 'salary_basis' OR NEW.terms ? 'rate_factors') THEN RAISE EXCEPTION 'Service-day rules need explicit counting and policy rate factors';END IF;
 ELSIF NEW.terms ? 'service_day_count' OR(NEW.terms->>'maximum_units')::integer>100 THEN RAISE EXCEPTION 'Use bounded award or completed-year units';END IF;
 IF NEW.terms ? 'rate_factors' THEN
  IF salary IS NOT NULL OR jsonb_typeof(NEW.terms->'rate_factors') IS DISTINCT FROM 'object' OR coalesce((NEW.terms->'rate_factors'->>'multiplier')::integer,0) NOT BETWEEN 1 AND 10000 OR coalesce((NEW.terms->'rate_factors'->>'divisor')::integer,0) NOT BETWEEN 1 AND 36600 THEN RAISE EXCEPTION 'Use one rate source and explicit bounded integer factors';END IF;
 END IF;
 IF salary IS NULL THEN
  IF NEW.terms->>'rate_minor'!~'^[1-9][0-9]{0,14}$' OR round((NEW.terms->>'rate_minor')::numeric*(NEW.terms->>'maximum_units')::integer*coalesce((NEW.terms->'rate_factors'->>'multiplier')::integer,1)/coalesce((NEW.terms->'rate_factors'->>'divisor')::integer,1),0)>999999999999999 THEN RAISE EXCEPTION 'A fixed company rate must be positive and bounded';END IF;
 ELSE
  IF jsonb_typeof(salary) IS DISTINCT FROM 'object' OR NEW.terms->>'rate_minor' IS DISTINCT FROM '0' OR coalesce((salary->>'multiplier')::integer,0) NOT BETWEEN 1 AND 10000 OR coalesce((salary->>'divisor')::integer,0) NOT BETWEEN 1 AND 36600 OR jsonb_array_length(salary->'component_ids') NOT BETWEEN 1 AND 30 OR (SELECT count(DISTINCT value) FROM jsonb_array_elements(salary->'component_ids'))<>jsonb_array_length(salary->'component_ids') THEN RAISE EXCEPTION 'Salary rules require explicit components and bounded integer factors; the rate is server-derived';END IF;
 END IF;
 IF TG_OP='INSERT' THEN IF NEW.state<>'draft' OR NEW.version<>1 OR NEW.submitted_by IS NOT NULL OR NEW.decided_by IS NOT NULL THEN RAISE EXCEPTION 'Company benefit policies start as unapproved drafts';END IF;
 ELSE
  IF(to_jsonb(NEW)-ARRAY['state','version','submitted_by','decided_by','reason','updated_at','country_scope_key']) IS DISTINCT FROM(to_jsonb(OLD)-ARRAY['state','version','submitted_by','decided_by','reason','updated_at','country_scope_key']) OR NEW.version<>OLD.version+1 OR NOT((OLD.state='draft' AND NEW.state IN('submitted','cancelled'))OR(OLD.state='submitted' AND NEW.state IN('approved','rejected'))) THEN RAISE EXCEPTION 'Company benefit terms and decision history are protected';END IF;
 END IF;
 IF NEW.state='submitted' AND NEW.submitted_by IS DISTINCT FROM NEW.created_by THEN RAISE EXCEPTION 'Only the policy author submits';END IF;
 IF NEW.state IN('approved','rejected') AND(NEW.decided_by IS NULL OR NEW.decided_by IN(NEW.created_by,NEW.submitted_by)) THEN RAISE EXCEPTION 'An independent company benefit policy decision is required';END IF;
 RETURN NEW;
END $function$;
CREATE OR REPLACE FUNCTION public.guard_hr_encashment_rule()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$ BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Encashment policy history is immutable';END IF;
 IF (NEW.state NOT IN('rejected','cancelled') AND NOT EXISTS(SELECT 1 FROM hr_leave_type WHERE tenant_id=NEW.tenant_id AND company_id=NEW.company_id AND id=NEW.leave_type_id AND paid AND status='active')) OR NEW.terms->>'leave_type_id' IS DISTINCT FROM NEW.leave_type_id OR(NEW.terms->>'effective_from')::date<>NEW.effective_from OR(NEW.terms->>'effective_to')::date<>NEW.effective_to THEN RAISE EXCEPTION 'Choose an active paid leave type with matching policy dates';END IF;
 IF NEW.terms ? 'salary_basis' THEN
  IF jsonb_typeof(NEW.terms->'salary_basis') IS DISTINCT FROM 'object' OR NEW.terms->>'rate_minor' IS DISTINCT FROM '0' OR coalesce((NEW.terms->'salary_basis'->>'multiplier')::integer,0) NOT BETWEEN 1 AND 10000 OR coalesce((NEW.terms->'salary_basis'->>'divisor')::integer,0) NOT BETWEEN 1 AND 36600 OR coalesce(jsonb_array_length(NEW.terms->'salary_basis'->'component_ids'),0) NOT BETWEEN 1 AND 30 OR(SELECT count(DISTINCT value) FROM jsonb_array_elements(NEW.terms->'salary_basis'->'component_ids'))<>jsonb_array_length(NEW.terms->'salary_basis'->'component_ids') THEN RAISE EXCEPTION 'Salary encashment requires explicit components and bounded integer factors';END IF;
 ELSE
  IF NEW.terms->>'rate_minor' IS NULL OR NEW.terms->>'rate_minor'!~'^[1-9][0-9]{0,14}$' OR round((NEW.terms->>'rate_minor')::numeric*(NEW.terms->>'maximum_days')::numeric,0)>999999999999999 THEN RAISE EXCEPTION 'Fixed encashment rates must be positive and bounded';END IF;
 END IF;
 IF coalesce((NEW.terms->>'maximum_days')::numeric,0)<=0 OR(NEW.terms->>'maximum_days')::numeric>9999.9999 OR coalesce((NEW.terms->>'minimum_service_days')::integer,-1) NOT BETWEEN 0 AND 36500 OR length(btrim(NEW.terms->>'policy_reference'))<1 THEN RAISE EXCEPTION 'Encashment eligibility must retain bounded policy settings';END IF;
 IF TG_OP='INSERT' THEN IF NEW.state<>'draft' OR NEW.version<>1 OR NEW.submitted_by IS NOT NULL OR NEW.decided_by IS NOT NULL THEN RAISE EXCEPTION 'Encashment policies start as drafts';END IF;
 ELSE
  IF ROW(NEW.tenant_id,NEW.company_id,NEW.id,NEW.terms,NEW.leave_type_id,NEW.effective_from,NEW.effective_to,NEW.created_by,NEW.created_at) IS DISTINCT FROM ROW(OLD.tenant_id,OLD.company_id,OLD.id,OLD.terms,OLD.leave_type_id,OLD.effective_from,OLD.effective_to,OLD.created_by,OLD.created_at) OR NEW.version<>OLD.version+1 OR NOT((OLD.state='draft' AND NEW.state IN('submitted','cancelled'))OR(OLD.state='submitted' AND NEW.state IN('approved','rejected'))) THEN RAISE EXCEPTION 'Encashment terms and decision history are protected';END IF;
 END IF;
 IF NEW.state='submitted' AND NEW.submitted_by IS DISTINCT FROM NEW.created_by THEN RAISE EXCEPTION 'Only the policy author can submit';END IF;
 IF NEW.state IN('approved','rejected') AND(NEW.decided_by IS NULL OR NEW.decided_by IN(NEW.created_by,NEW.submitted_by)) THEN RAISE EXCEPTION 'Independent encashment policy decision is required';END IF;
 RETURN NEW;
END $function$;
CREATE OR REPLACE FUNCTION guard_hr_settlement_country_rule() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE conflict_found boolean;
BEGIN
 IF NEW.state IN('rejected','cancelled') THEN RETURN NEW;END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('nexora:hr:lifecycle-cases:'||NEW.tenant_id||':'||NEW.company_id,0));
 PERFORM validate_hr_settlement_country_terms(NEW.terms);
 IF NEW.state='approved' THEN
  IF TG_TABLE_NAME='hr_settlement_benefit_rule' THEN
   SELECT EXISTS(SELECT 1 FROM hr_settlement_benefit_source src JOIN hr_lifecycle_case c ON c.tenant_id=src.tenant_id AND c.company_id=src.company_id AND c.id=src.case_id WHERE src.tenant_id=NEW.tenant_id AND src.company_id=NEW.company_id AND src.snapshot->'rule'->'terms'->>'category'=NEW.category AND src.as_of BETWEEN NEW.effective_from AND NEW.effective_to AND c.state='approved' AND EXISTS(SELECT 1 FROM jsonb_array_elements(c.terms->'lines') l WHERE l->>'benefit_source_id'=src.id) AND EXISTS(SELECT 1 FROM hr_settlement_payroll_link l LEFT JOIN hr_payroll_adjustment a ON a.tenant_id=l.tenant_id AND a.company_id=l.company_id AND a.id=l.adjustment_id WHERE l.tenant_id=c.tenant_id AND l.company_id=c.company_id AND l.case_id=c.id AND(a.state<>'rejected' OR(a.id IS NULL AND(c.terms->'lines'->l.line_index->>'amount_minor')::numeric<>0)))) INTO conflict_found;
  ELSE
   SELECT EXISTS(SELECT 1 FROM hr_settlement_encashment_source src JOIN hr_lifecycle_case c ON c.tenant_id=src.tenant_id AND c.company_id=src.company_id AND c.id=src.case_id WHERE src.tenant_id=NEW.tenant_id AND src.company_id=NEW.company_id AND src.leave_type_id=NEW.leave_type_id AND src.as_of BETWEEN NEW.effective_from AND NEW.effective_to AND c.state='approved' AND EXISTS(SELECT 1 FROM jsonb_array_elements(c.terms->'lines') l WHERE l->>'encashment_source_id'=src.id) AND EXISTS(SELECT 1 FROM hr_settlement_payroll_link l LEFT JOIN hr_payroll_adjustment a ON a.tenant_id=l.tenant_id AND a.company_id=l.company_id AND a.id=l.adjustment_id WHERE l.tenant_id=c.tenant_id AND l.company_id=c.company_id AND l.case_id=c.id AND(a.state<>'rejected' OR(a.id IS NULL AND(c.terms->'lines'->l.line_index->>'amount_minor')::numeric<>0)))) INTO conflict_found;
  END IF;
  IF conflict_found THEN RAISE EXCEPTION 'A country policy cannot be backdated across an active or consumed settlement Payroll obligation' USING ERRCODE='23514',CONSTRAINT='hr_country_settlement_obligation';END IF;
 END IF;

 IF NEW.state='approved' AND NEW.terms ? 'legal_scope' THEN
  IF TG_TABLE_NAME='hr_settlement_benefit_rule' THEN
   SELECT EXISTS(SELECT 1 FROM hr_settlement_benefit_rule r WHERE r.tenant_id=NEW.tenant_id AND r.company_id=NEW.company_id AND r.category=NEW.category AND r.id<>NEW.id AND r.state='approved' AND r.terms ? 'legal_scope' AND r.terms#>>'{legal_scope,basis}' IS DISTINCT FROM NEW.terms#>>'{legal_scope,basis}' AND daterange(r.effective_from,r.effective_to,'[]')&&daterange(NEW.effective_from,NEW.effective_to,'[]')) INTO conflict_found;
  ELSE
   SELECT EXISTS(SELECT 1 FROM hr_settlement_encashment_rule r WHERE r.tenant_id=NEW.tenant_id AND r.company_id=NEW.company_id AND r.leave_type_id=NEW.leave_type_id AND r.id<>NEW.id AND r.state='approved' AND r.terms ? 'legal_scope' AND r.terms#>>'{legal_scope,basis}' IS DISTINCT FROM NEW.terms#>>'{legal_scope,basis}' AND daterange(r.effective_from,r.effective_to,'[]')&&daterange(NEW.effective_from,NEW.effective_to,'[]')) INTO conflict_found;
  END IF;
  IF conflict_found THEN RAISE EXCEPTION 'Overlapping country policies for one benefit category or leave type must use one explicit jurisdiction basis';END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION guard_hr_learning_record() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p hr_learning_record%ROWTYPE;
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Learning history is retained';END IF;
 IF TG_OP='INSERT' THEN
  IF NEW.version<>1 OR NEW.state<>(CASE NEW.kind WHEN 'participation' THEN 'enrolled' WHEN 'completion' THEN 'submitted' ELSE 'draft' END) OR NEW.created_by<>NEW.updated_by OR NEW.manager_decided_by IS NOT NULL THEN RAISE EXCEPTION 'Learning records start with governed initial state';END IF;
 ELSE
  IF NEW.version<>OLD.version+1 OR (to_jsonb(NEW)-ARRAY['version','state','terms','updated_by','updated_at','manager_user_id','manager_decided_by']) IS DISTINCT FROM(to_jsonb(OLD)-ARRAY['version','state','terms','updated_by','updated_at','manager_user_id','manager_decided_by']) THEN RAISE EXCEPTION 'Learning identity is immutable and changes are versioned';END IF;
  IF NEW.terms IS DISTINCT FROM OLD.terms AND NOT(OLD.state='draft' AND NEW.state='draft' AND OLD.kind IN('programme','request','session') OR OLD.kind='participation' AND OLD.state='enrolled' AND NEW.state='enrolled') THEN RAISE EXCEPTION 'Published learning terms and completion evidence are immutable';END IF;
  IF NOT(CASE OLD.kind WHEN 'programme' THEN (OLD.state='draft' AND NEW.state IN('draft','active','cancelled') OR OLD.state='active' AND NEW.state='archived') WHEN 'request' THEN (OLD.state='draft' AND NEW.state IN('draft','pending_manager','cancelled') OR OLD.state='pending_manager' AND NEW.state IN('pending_hr','rejected','cancelled') OR OLD.state='pending_hr' AND NEW.state IN('approved','rejected','cancelled') OR OLD.state='approved' AND NEW.state IN('cancelled','fulfilled')) WHEN 'session' THEN (OLD.state='draft' AND NEW.state IN('draft','scheduled','cancelled') OR OLD.state='scheduled' AND NEW.state IN('closed','cancelled')) WHEN 'participation' THEN (OLD.state='enrolled' AND NEW.state IN('enrolled','completed','withdrawn')) WHEN 'completion' THEN (OLD.state='submitted' AND NEW.state IN('issued','failed','voided') OR OLD.state='issued' AND NEW.state='revoked') ELSE false END) THEN RAISE EXCEPTION 'Unsupported learning transition';END IF;
  IF NEW.kind='programme' AND NEW.state='active' AND NEW.updated_by=NEW.created_by OR NEW.kind='request' AND NEW.state IN('pending_hr','approved') AND(NEW.updated_by=NEW.created_by OR NEW.state='approved' AND NEW.updated_by=NEW.manager_decided_by) OR NEW.kind='completion' AND NEW.state IN('issued','failed') AND NEW.updated_by=NEW.created_by THEN RAISE EXCEPTION 'Independent learning approval is required';END IF;
  IF NEW.kind IN('request','completion') AND NEW.state IN('pending_hr','approved','issued','failed') AND EXISTS(SELECT 1 FROM employee_user_binding b WHERE b.tenant_id=NEW.tenant_id AND b.employee_id=NEW.employee_id AND b.user_id=NEW.updated_by AND b.ended_at IS NULL AND b.effective_from<=current_date AND(b.effective_to IS NULL OR b.effective_to>=current_date)) THEN RAISE EXCEPTION 'An employee cannot approve their own learning';END IF;
 END IF;
 IF NEW.programme_id IS NOT NULL THEN SELECT * INTO p FROM hr_learning_record WHERE tenant_id=NEW.tenant_id AND company_id=NEW.company_id AND id=NEW.programme_id;IF p.kind IS DISTINCT FROM 'programme' THEN RAISE EXCEPTION 'Learning programme source is required';END IF;END IF;
 IF NEW.kind IN('participation','completion') THEN SELECT * INTO p FROM hr_learning_record WHERE tenant_id=NEW.tenant_id AND company_id=NEW.company_id AND id=NEW.parent_id;IF p.kind IS DISTINCT FROM (CASE NEW.kind WHEN 'participation' THEN 'session' ELSE 'participation' END) OR p.programme_id<>NEW.programme_id OR NEW.kind='completion' AND p.employee_id<>NEW.employee_id THEN RAISE EXCEPTION 'Learning parent and employee provenance must match';END IF;END IF;
 IF TG_OP='UPDATE' AND NEW.kind='programme' AND NEW.state='cancelled' AND EXISTS(SELECT 1 FROM hr_learning_record WHERE tenant_id=NEW.tenant_id AND company_id=NEW.company_id AND id<>NEW.id AND(programme_id=NEW.id OR terms->'prerequisite_ids' ? NEW.id)) THEN RAISE EXCEPTION 'Referenced programmes cannot be removed';END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION guard_performance_record() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p hr_performance_record%ROWTYPE;c hr_performance_record%ROWTYPE;
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Performance history cannot be deleted';END IF;
 IF TG_OP='INSERT' THEN IF NEW.state<>'draft' OR NEW.version<>1 OR NEW.submitted_by IS NOT NULL OR NEW.decided_by IS NOT NULL THEN RAISE EXCEPTION 'Performance records start as unapproved drafts';END IF;
 ELSE
  IF ROW(NEW.tenant_id,NEW.company_id,NEW.id,NEW.kind,NEW.parent_id,NEW.employee_id,NEW.created_by,NEW.created_at) IS DISTINCT FROM ROW(OLD.tenant_id,OLD.company_id,OLD.id,OLD.kind,OLD.parent_id,OLD.employee_id,OLD.created_by,OLD.created_at) OR NEW.version<>OLD.version+1 THEN RAISE EXCEPTION 'Performance identity and version are protected';END IF;
  IF OLD.state IN('closed','cancelled','published') THEN RAISE EXCEPTION 'Final Performance evidence is immutable';END IF;
  IF NEW.state=OLD.state THEN IF OLD.state<>'draft' THEN RAISE EXCEPTION 'Only draft Performance terms may be edited';END IF;
  ELSIF NOT((NEW.kind='cycle' AND((OLD.state='draft' AND NEW.state IN('active','cancelled')) OR(OLD.state='active' AND NEW.state='closed'))) OR(NEW.kind='goal' AND((OLD.state='draft' AND NEW.state IN('approved','cancelled'))OR(OLD.state='approved' AND NEW.state='draft'))) OR(NEW.kind='review' AND((OLD.state='draft' AND NEW.state IN('submitted','cancelled')) OR(OLD.state='submitted' AND NEW.state IN('draft','published')))) OR(NEW.kind='outcome' AND((OLD.state='draft' AND NEW.state IN('submitted','cancelled')) OR(OLD.state='submitted' AND NEW.state IN('draft','approved')) OR(OLD.state='approved' AND NEW.state='closed')))) THEN RAISE EXCEPTION 'Unsupported Performance transition';END IF;
  IF NEW.state<>OLD.state AND ROW(NEW.terms,NEW.evidence) IS DISTINCT FROM ROW(OLD.terms,OLD.evidence) THEN RAISE EXCEPTION 'Performance decisions preserve reviewed terms and source evidence';END IF;
 END IF;
 IF NEW.kind='cycle' THEN
  IF NOT((NEW.terms->>'start_date')::date<=(NEW.terms->>'end_date')::date AND(NEW.terms->>'end_date')::date<=(NEW.terms->>'review_due_date')::date) THEN RAISE EXCEPTION 'Cycle dates must be ordered';END IF;
  IF NEW.state='closed' AND(EXISTS(SELECT 1 FROM hr_performance_record g WHERE g.tenant_id=NEW.tenant_id AND g.parent_id=NEW.id AND g.kind='goal' AND g.state<>'cancelled' AND NOT EXISTS(SELECT 1 FROM hr_performance_record r WHERE r.tenant_id=g.tenant_id AND r.parent_id=g.parent_id AND r.employee_id=g.employee_id AND r.kind='review' AND r.state='published')) OR EXISTS(SELECT 1 FROM hr_performance_record r WHERE r.tenant_id=NEW.tenant_id AND r.parent_id=NEW.id AND r.kind='review' AND r.state<>'cancelled' AND(r.state<>'published' OR NOT EXISTS(SELECT 1 FROM hr_performance_record o WHERE o.tenant_id=r.tenant_id AND o.parent_id=r.id AND o.kind='outcome' AND o.state='closed')))) THEN RAISE EXCEPTION 'Close all cycle reviews and follow-up outcomes first';END IF;
 ELSE
  SELECT * INTO p FROM hr_performance_record WHERE tenant_id=NEW.tenant_id AND company_id=NEW.company_id AND id=NEW.parent_id;
  IF NEW.kind='outcome' THEN SELECT * INTO c FROM hr_performance_record WHERE tenant_id=NEW.tenant_id AND company_id=NEW.company_id AND id=p.parent_id;IF p.kind<>'review' OR p.state<>'published' OR NEW.employee_id<>p.employee_id THEN RAISE EXCEPTION 'Outcomes require their published employee review';END IF;
  ELSE c:=p;END IF;
  IF c.id IS NULL OR c.kind<>'cycle' OR c.state<>'active' THEN RAISE EXCEPTION 'An active company cycle is required';END IF;
  IF NEW.kind='goal' THEN
   IF EXISTS(SELECT 1 FROM hr_performance_record r WHERE r.tenant_id=NEW.tenant_id AND r.parent_id=c.id AND r.kind='review' AND r.employee_id=NEW.employee_id AND r.state IN('submitted','published')) THEN RAISE EXCEPTION 'Submitted reviews freeze employee goals';END IF;
   IF (NEW.terms->>'weight_bps')::integer NOT BETWEEN 1 AND 10000 OR(NEW.terms->>'due_date')::date NOT BETWEEN(c.terms->>'start_date')::date AND(c.terms->>'end_date')::date OR(SELECT coalesce(sum((g.terms->>'weight_bps')::integer),0) FROM hr_performance_record g WHERE g.tenant_id=NEW.tenant_id AND g.parent_id=c.id AND g.employee_id=NEW.employee_id AND g.kind='goal' AND g.state<>'cancelled' AND g.id<>NEW.id)+(NEW.terms->>'weight_bps')::integer>10000 THEN RAISE EXCEPTION 'Goal weights or dates exceed their cycle';END IF;
  END IF;
  IF NEW.state IN('approved','published') AND (NEW.decided_by IS NULL OR NEW.decided_by IN(NEW.created_by,NEW.submitted_by) OR(TG_OP='UPDATE' AND NEW.decided_by=OLD.updated_by) OR EXISTS(SELECT 1 FROM employee_user_binding WHERE tenant_id=NEW.tenant_id AND employee_id=NEW.employee_id AND user_id=NEW.decided_by AND ended_at IS NULL)) THEN RAISE EXCEPTION 'An independent Performance decision is required';END IF;
  IF NEW.kind='review' AND NEW.state IN('submitted','published') AND((c.terms->>'end_date')::date>current_date OR NEW.evidence->>'goals_hash' IS DISTINCT FROM NEW.terms->>'goals_hash' OR NEW.evidence->>'score' IS NULL OR(SELECT coalesce(sum((g.terms->>'weight_bps')::integer),0) FROM hr_performance_record g WHERE g.tenant_id=NEW.tenant_id AND g.parent_id=c.id AND g.employee_id=NEW.employee_id AND g.kind='goal' AND g.state='approved')<>10000) THEN RAISE EXCEPTION 'Review submission requires completed cycle dates and exactly 100 percent approved goals';END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION guard_performance_participation_gate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.kind='review' AND NEW.state IN('submitted','published') AND EXISTS(SELECT 1 FROM hr_performance_contribution p WHERE p.tenant_id=NEW.tenant_id AND p.company_id=NEW.company_id AND p.cycle_id=NEW.parent_id AND p.employee_id=NEW.employee_id AND(p.state='invited' OR(p.state='submitted' AND p.goals_hash IS DISTINCT FROM NEW.terms->>'goals_hash'))) THEN RAISE EXCEPTION 'Complete invited contributions against the current goals before submitting the manager review';END IF;
 IF NEW.kind='goal' AND EXISTS(SELECT 1 FROM hr_performance_contribution p WHERE p.tenant_id=NEW.tenant_id AND p.company_id=NEW.company_id AND p.cycle_id=NEW.parent_id AND p.employee_id=NEW.employee_id AND p.state='submitted') THEN RAISE EXCEPTION 'Submitted employee evidence freezes agreed goals';END IF;
 IF NEW.kind='cycle' AND NEW.state='closed' AND EXISTS(SELECT 1 FROM hr_performance_record r WHERE r.tenant_id=NEW.tenant_id AND r.company_id=NEW.company_id AND r.parent_id=NEW.id AND r.kind='review' AND r.state<>'cancelled' AND EXISTS(SELECT 1 FROM hr_performance_contribution p WHERE p.tenant_id=r.tenant_id AND p.cycle_id=r.parent_id AND p.employee_id=r.employee_id AND p.kind='self' AND p.state='submitted') AND NOT EXISTS(SELECT 1 FROM hr_performance_acknowledgement a WHERE a.tenant_id=r.tenant_id AND a.review_id=r.id)) THEN RAISE EXCEPTION 'Employee acknowledgement remains outstanding';END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION reject_locked_hr02_source() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE current_row jsonb;
        prior_row jsonb;
BEGIN
    IF TG_OP='DELETE' THEN
        current_row := to_jsonb(OLD);
        prior_row := current_row;
    ELSIF TG_OP='UPDATE' THEN
        current_row := to_jsonb(NEW);
        prior_row := to_jsonb(OLD);
    ELSE
        current_row := to_jsonb(NEW);
        prior_row := current_row;
    END IF;

    IF TG_TABLE_NAME='hr_leave_transaction' AND TG_OP='INSERT' AND ((current_row->>'kind'='encashed' AND current_row->>'source_type'='final_settlement') OR(current_row->>'kind'='encashment_reversal' AND current_row->>'source_type'='settlement_void') OR(current_row->>'kind'='encashment_correction' AND current_row->>'source_type'='settlement_correction')) THEN RETURN NEW;END IF;
    -- An unsubmitted draft has never affected attendance or leave. Removing it
    -- preserves all terms and cannot alter a frozen month's accounting evidence.
    IF TG_OP='UPDATE' AND TG_TABLE_NAME IN('hr_leave_request','hr_attendance_correction','hr_overtime_request') AND prior_row->>'status'='draft' AND current_row->>'status'='cancelled' THEN
      IF coalesce((prior_row->>'workflow_managed')::boolean,false) IS NOT TRUE OR prior_row->>'submitted_by' IS NOT NULL OR prior_row->>'manager_decided_by' IS NOT NULL OR prior_row->>'hr_decided_by' IS NOT NULL OR (current_row->>'version')::integer<>(prior_row->>'version')::integer+1 OR (current_row-ARRAY['status','version','decision_comment']) IS DISTINCT FROM(prior_row-ARRAY['status','version','decision_comment']) THEN RAISE EXCEPTION 'Only unchanged unsubmitted drafts may be removed from locked months';END IF;
      IF TG_TABLE_NAME='hr_leave_request' AND EXISTS(SELECT 1 FROM hr_leave_transaction WHERE tenant_id=prior_row->>'tenant_id' AND source_type='leave_request' AND source_id=prior_row->>'id') THEN RAISE EXCEPTION 'Leave ledger evidence prevents draft deletion';END IF;
      IF TG_TABLE_NAME='hr_overtime_request' AND EXISTS(SELECT 1 FROM hr_payroll_ot_evidence WHERE tenant_id=prior_row->>'tenant_id' AND overtime_request_id=prior_row->>'id') THEN RAISE EXCEPTION 'Consumed overtime evidence prevents draft deletion';END IF;
      RETURN NEW;
    END IF;
    IF EXISTS (
        SELECT 1
          FROM (VALUES (current_row),(prior_row)) AS changed(payload)
          JOIN hr_attendance_period p
            ON p.tenant_id=changed.payload->>'tenant_id'
           AND p.company_id=changed.payload->>'company_id'
           AND p.state='locked'
         WHERE daterange(p.month, (p.month + INTERVAL '1 month - 1 day')::date, '[]')
               && daterange(
                    COALESCE(
                        (changed.payload->>'work_date')::date,
                        (changed.payload->>'from_date')::date,
                        (changed.payload->>'effective_on')::date,
                        (changed.payload->>'holiday_date')::date
                    ),
                    COALESCE(
                        (changed.payload->>'to_date')::date,
                        (changed.payload->>'work_date')::date,
                        (changed.payload->>'from_date')::date,
                        (changed.payload->>'effective_on')::date,
                        (changed.payload->>'holiday_date')::date
                    ),
                    '[]'
               )
    ) THEN
        RAISE EXCEPTION 'attendance source cannot change in a locked period';
    END IF;
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END $$;
-- A deleted draft must not prevent a fresh employee review or follow-up outcome.
DROP INDEX performance_review_employee;
CREATE UNIQUE INDEX performance_review_employee ON hr_performance_record(tenant_id,parent_id,employee_id) WHERE kind='review' AND state<>'cancelled';
DROP INDEX performance_outcome_review;
CREATE UNIQUE INDEX performance_outcome_review ON hr_performance_record(tenant_id,parent_id) WHERE kind='outcome' AND state<>'cancelled';
INSERT INTO nexora_schema_migration(module_name,version,name) VALUES('hr',157,'audited_document_draft_cancellation');
