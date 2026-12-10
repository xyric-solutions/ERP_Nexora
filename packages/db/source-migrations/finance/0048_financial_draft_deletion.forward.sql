-- Retire only unsubmitted drafts. Original records and financial evidence remain intact.
CREATE TABLE financial_draft_deletion_event (
 tenant_id text NOT NULL,company_id text NOT NULL,id text NOT NULL DEFAULT gen_random_uuid()::text,
 document_type text NOT NULL,document_id text NOT NULL,version integer NOT NULL,
 actor_id text NOT NULL,reason text NOT NULL,correlation_id text,occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,id),UNIQUE(tenant_id,company_id,document_type,document_id),
 FOREIGN KEY(tenant_id,company_id) REFERENCES organization_unit(tenant_id,id),
 FOREIGN KEY(tenant_id,actor_id) REFERENCES security_user_account(tenant_id,id),
 CHECK(char_length(btrim(reason)) BETWEEN 3 AND 500)
);
ALTER TABLE financial_draft_deletion_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE financial_draft_deletion_event FORCE ROW LEVEL SECURITY;
CREATE POLICY company_scope ON financial_draft_deletion_event USING(tenant_id=current_setting('nexora.tenant_id',true) AND EXISTS(SELECT 1 FROM security_user_company_access a WHERE a.tenant_id=financial_draft_deletion_event.tenant_id AND a.company_id=financial_draft_deletion_event.company_id AND a.user_id=current_setting('nexora.user_id',true) AND a.revoked_at IS NULL));
CREATE TRIGGER financial_draft_deletion_immutable BEFORE UPDATE OR DELETE ON financial_draft_deletion_event FOR EACH ROW EXECUTE FUNCTION guard_finance_subledger_immutable();

CREATE FUNCTION guard_financial_draft_deletion() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE previous jsonb; item jsonb; actor text; version_key text:=TG_ARGV[1];
BEGIN
 item:=to_jsonb(NEW);actor:=current_setting('nexora.user_id',true);
 IF TG_OP='INSERT' THEN
  IF NEW.deleted_at IS NOT NULL OR NEW.deleted_by IS NOT NULL OR NEW.delete_reason IS NOT NULL THEN RAISE EXCEPTION 'New document cannot be deleted' USING ERRCODE='23514';END IF;RETURN NEW;
 END IF;
 previous:=to_jsonb(OLD);
 IF OLD.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'Deleted financial draft evidence is immutable' USING ERRCODE='23514';END IF;
 IF NEW.deleted_at IS NOT NULL THEN
  IF OLD.state<>'draft' OR NEW.state<>'draft' OR NEW.deleted_by IS DISTINCT FROM actor
   OR (bank_has_live_permission(NEW.tenant_id,NEW.company_id,actor,TG_ARGV[0]) IS NOT TRUE)
   OR (item-ARRAY['deleted_at','deleted_by','delete_reason',version_key,'updated_at']) IS DISTINCT FROM(previous-ARRAY['deleted_at','deleted_by','delete_reason',version_key,'updated_at'])
   OR (item->>version_key)::integer<>(previous->>version_key)::integer+1
   OR (TG_TABLE_NAME='finance_subledger_operation' AND item->>'maker_id' IS DISTINCT FROM actor) THEN
    RAISE EXCEPTION 'Only authorized unsubmitted draft deletion is permitted' USING ERRCODE='23514';END IF;
  IF TG_TABLE_NAME='finance_subledger_operation' AND (
    EXISTS(SELECT 1 FROM finance_subledger_item WHERE(tenant_id,company_id,operation_id)=(NEW.tenant_id,NEW.company_id,NEW.id))
    OR EXISTS(SELECT 1 FROM finance_subledger_item_event WHERE(tenant_id,company_id,operation_id)=(NEW.tenant_id,NEW.company_id,NEW.id))) THEN
   RAISE EXCEPTION 'Financial effects prevent draft deletion' USING ERRCODE='23514';END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE FUNCTION audit_financial_draft_deletion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL THEN
 INSERT INTO financial_draft_deletion_event(tenant_id,company_id,document_type,document_id,version,actor_id,reason,correlation_id)
 VALUES(NEW.tenant_id,NEW.company_id,TG_TABLE_NAME,NEW.id,(to_jsonb(NEW)->>TG_ARGV[0])::integer,NEW.deleted_by,NEW.delete_reason,current_setting('nexora.correlation_id',true));
 END IF;RETURN NEW;
END $$;
CREATE FUNCTION guard_deleted_financial_child() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE item jsonb; deleted timestamptz;
BEGIN
 item:=CASE WHEN TG_OP='DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
 EXECUTE format('SELECT deleted_at FROM %I WHERE tenant_id=$1 AND company_id=$2 AND id=$3 FOR SHARE',TG_ARGV[0]) INTO deleted USING item->>'tenant_id',item->>'company_id',item->>TG_ARGV[1];
 IF deleted IS NOT NULL THEN RAISE EXCEPTION 'Deleted financial draft evidence is immutable' USING ERRCODE='23514';END IF;
 IF TG_OP='DELETE' THEN RETURN OLD;END IF;RETURN NEW;
END $$;

ALTER TABLE bank_payment ADD COLUMN deleted_at timestamptz,ADD COLUMN deleted_by text,ADD COLUMN delete_reason text,
 ADD CONSTRAINT bank_payment_draft_deletion CHECK((deleted_at IS NULL AND deleted_by IS NULL AND delete_reason IS NULL) OR(deleted_at IS NOT NULL AND deleted_by IS NOT NULL AND delete_reason IS NOT NULL AND state='draft' AND char_length(btrim(delete_reason)) BETWEEN 3 AND 500)),
 ADD FOREIGN KEY(tenant_id,deleted_by) REFERENCES security_user_account(tenant_id,id);
CREATE TRIGGER financial_draft_deletion_guard BEFORE INSERT OR UPDATE ON bank_payment FOR EACH ROW EXECUTE FUNCTION guard_financial_draft_deletion('banking.payment.update','row_version');
CREATE TRIGGER financial_draft_deletion_audit AFTER UPDATE ON bank_payment FOR EACH ROW EXECUTE FUNCTION audit_financial_draft_deletion('row_version');
CREATE TRIGGER deleted_financial_line_guard BEFORE INSERT OR UPDATE OR DELETE ON bank_payment_line FOR EACH ROW EXECUTE FUNCTION guard_deleted_financial_child('bank_payment','payment_id');
CREATE TRIGGER deleted_financial_event_guard BEFORE INSERT ON bank_payment_event FOR EACH ROW EXECUTE FUNCTION guard_deleted_financial_child('bank_payment','payment_id');

ALTER TABLE bank_receipt ADD COLUMN deleted_at timestamptz,ADD COLUMN deleted_by text,ADD COLUMN delete_reason text,
 ADD CONSTRAINT bank_receipt_draft_deletion CHECK((deleted_at IS NULL AND deleted_by IS NULL AND delete_reason IS NULL) OR(deleted_at IS NOT NULL AND deleted_by IS NOT NULL AND delete_reason IS NOT NULL AND state='draft' AND char_length(btrim(delete_reason)) BETWEEN 3 AND 500)),
 ADD FOREIGN KEY(tenant_id,deleted_by) REFERENCES security_user_account(tenant_id,id);
CREATE TRIGGER financial_draft_deletion_guard BEFORE INSERT OR UPDATE ON bank_receipt FOR EACH ROW EXECUTE FUNCTION guard_financial_draft_deletion('banking.receipt.update','row_version');
CREATE TRIGGER financial_draft_deletion_audit AFTER UPDATE ON bank_receipt FOR EACH ROW EXECUTE FUNCTION audit_financial_draft_deletion('row_version');
CREATE TRIGGER deleted_financial_line_guard BEFORE INSERT OR UPDATE OR DELETE ON bank_receipt_line FOR EACH ROW EXECUTE FUNCTION guard_deleted_financial_child('bank_receipt','receipt_id');
CREATE TRIGGER deleted_financial_event_guard BEFORE INSERT ON bank_receipt_event FOR EACH ROW EXECUTE FUNCTION guard_deleted_financial_child('bank_receipt','receipt_id');

ALTER TABLE bank_transfer ADD COLUMN deleted_at timestamptz,ADD COLUMN deleted_by text,ADD COLUMN delete_reason text,
 ADD CONSTRAINT bank_transfer_draft_deletion CHECK((deleted_at IS NULL AND deleted_by IS NULL AND delete_reason IS NULL) OR(deleted_at IS NOT NULL AND deleted_by IS NOT NULL AND delete_reason IS NOT NULL AND state='draft' AND char_length(btrim(delete_reason)) BETWEEN 3 AND 500)),
 ADD FOREIGN KEY(tenant_id,deleted_by) REFERENCES security_user_account(tenant_id,id);
CREATE TRIGGER financial_draft_deletion_guard BEFORE INSERT OR UPDATE ON bank_transfer FOR EACH ROW EXECUTE FUNCTION guard_financial_draft_deletion('banking.transfer.update','row_version');
CREATE TRIGGER financial_draft_deletion_audit AFTER UPDATE ON bank_transfer FOR EACH ROW EXECUTE FUNCTION audit_financial_draft_deletion('row_version');
CREATE TRIGGER deleted_financial_line_guard BEFORE INSERT OR UPDATE OR DELETE ON bank_transfer_line FOR EACH ROW EXECUTE FUNCTION guard_deleted_financial_child('bank_transfer','transfer_id');
CREATE TRIGGER deleted_financial_event_guard BEFORE INSERT ON bank_transfer_event FOR EACH ROW EXECUTE FUNCTION guard_deleted_financial_child('bank_transfer','transfer_id');

ALTER TABLE bank_revaluation ADD COLUMN deleted_at timestamptz,ADD COLUMN deleted_by text,ADD COLUMN delete_reason text,
 ADD CONSTRAINT bank_revaluation_draft_deletion CHECK((deleted_at IS NULL AND deleted_by IS NULL AND delete_reason IS NULL) OR(deleted_at IS NOT NULL AND deleted_by IS NOT NULL AND delete_reason IS NOT NULL AND state='draft' AND char_length(btrim(delete_reason)) BETWEEN 3 AND 500)),
 ADD FOREIGN KEY(tenant_id,deleted_by) REFERENCES security_user_account(tenant_id,id);
CREATE TRIGGER financial_draft_deletion_guard BEFORE INSERT OR UPDATE ON bank_revaluation FOR EACH ROW EXECUTE FUNCTION guard_financial_draft_deletion('banking.revaluation.update','row_version');
CREATE TRIGGER financial_draft_deletion_audit AFTER UPDATE ON bank_revaluation FOR EACH ROW EXECUTE FUNCTION audit_financial_draft_deletion('row_version');
CREATE TRIGGER deleted_financial_line_guard BEFORE INSERT OR UPDATE OR DELETE ON bank_revaluation_line FOR EACH ROW EXECUTE FUNCTION guard_deleted_financial_child('bank_revaluation','revaluation_id');
CREATE TRIGGER deleted_financial_event_guard BEFORE INSERT ON bank_revaluation_event FOR EACH ROW EXECUTE FUNCTION guard_deleted_financial_child('bank_revaluation','revaluation_id');

ALTER TABLE finance_subledger_operation ADD COLUMN deleted_at timestamptz,ADD COLUMN deleted_by text,ADD COLUMN delete_reason text,
 ADD CONSTRAINT finance_subledger_operation_draft_deletion CHECK((deleted_at IS NULL AND deleted_by IS NULL AND delete_reason IS NULL) OR(deleted_at IS NOT NULL AND deleted_by IS NOT NULL AND delete_reason IS NOT NULL AND state='draft' AND char_length(btrim(delete_reason)) BETWEEN 3 AND 500)),
 ADD FOREIGN KEY(tenant_id,deleted_by) REFERENCES security_user_account(tenant_id,id);
CREATE TRIGGER financial_draft_deletion_guard BEFORE INSERT OR UPDATE ON finance_subledger_operation FOR EACH ROW EXECUTE FUNCTION guard_financial_draft_deletion('finance.subledger.manage','version');
CREATE TRIGGER financial_draft_deletion_audit AFTER UPDATE ON finance_subledger_operation FOR EACH ROW EXECUTE FUNCTION audit_financial_draft_deletion('version');

CREATE OR REPLACE FUNCTION guard_finance_subledger_operation() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF TG_OP='UPDATE' AND OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL THEN RETURN NEW;END IF;
 IF TG_OP='DELETE' OR OLD.state='posted' THEN RAISE EXCEPTION 'Financial operations cannot be deleted or edited after posting' USING ERRCODE='23514'; END IF;
 IF (NEW.tenant_id,NEW.company_id,NEW.id,NEW.code,NEW.maker_id,NEW.operation_date,NEW.type)
    IS DISTINCT FROM (OLD.tenant_id,OLD.company_id,OLD.id,OLD.code,OLD.maker_id,OLD.operation_date,OLD.type)
    OR NEW.version<>OLD.version+1 THEN RAISE EXCEPTION 'Operation identity or version changed' USING ERRCODE='40001'; END IF;
 IF NEW.state='draft' AND OLD.state IN ('draft','rejected') AND OLD.type IN ('recognition','purchase_payment')
    AND EXISTS(SELECT 1 FROM procurement_accounting_link l WHERE l.tenant_id=OLD.tenant_id AND l.company_id=OLD.company_id AND l.operation_id=OLD.id) THEN
   IF (NEW.payload-ARRAY['discount_account_id','advance_account_id','advance_monetary','tax_definition_id','additional_tax_definition_id','tax_account_id','bank_fee'])
       IS DISTINCT FROM (OLD.payload-ARRAY['discount_account_id','advance_account_id','advance_monetary','tax_definition_id','additional_tax_definition_id','tax_account_id','bank_fee'])
      OR OLD.maker_id<>current_setting('nexora.user_id',true)
      OR NOT bank_has_live_permission(OLD.tenant_id,OLD.company_id,current_setting('nexora.user_id',true),'finance.subledger.manage')
      OR NEW.approver_id IS NOT NULL OR NEW.journal_id IS NOT NULL OR NEW.preview_hash IS NOT NULL OR NEW.preview IS NULL THEN
      RAISE EXCEPTION 'Only the maker may revise unreviewed source accounting mappings' USING ERRCODE='23514'; END IF;
   RETURN NEW;
 END IF;
 IF NEW.payload IS DISTINCT FROM OLD.payload THEN RAISE EXCEPTION 'Reviewed financial payload is immutable' USING ERRCODE='23514'; END IF;
 IF NOT ((OLD.state IN ('draft','rejected') AND NEW.state='submitted') OR
         (OLD.state IN ('submitted','approved') AND NEW.state='rejected') OR
         (OLD.state='submitted' AND NEW.state='approved') OR
         (OLD.state='approved' AND NEW.state='posted')) THEN
    RAISE EXCEPTION 'Invalid subledger lifecycle transition' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;

DROP INDEX bank_revaluation_one_active_run;
CREATE UNIQUE INDEX bank_revaluation_one_active_run ON bank_revaluation(tenant_id,company_id,currency,revaluation_date) WHERE state IN('draft','submitted','approved','posted') AND deleted_at IS NULL;

DO $retirement$
DECLARE function_name text; definition text;
BEGIN
 FOREACH function_name IN ARRAY ARRAY['validate_bank_payment_currency','validate_bank_receipt_currency','guard_bank_workflow_context','guard_bank_transfer','guard_bank_reconciliation_company_actors'] LOOP
  definition:=pg_get_functiondef(to_regprocedure(function_name||'()'));
  IF definition IS NULL THEN RAISE EXCEPTION 'Required Banking validation function is unavailable: %',function_name;END IF;
  definition:=regexp_replace(definition,'(?i)BEGIN','BEGIN '||
   'IF TG_OP=''UPDATE'' AND TG_TABLE_NAME IN(''bank_payment'',''bank_receipt'',''bank_transfer'',''bank_revaluation'') AND to_jsonb(OLD)->>''deleted_at'' IS NULL AND to_jsonb(NEW)->>''deleted_at'' IS NOT NULL THEN RETURN NEW;END IF;');
  EXECUTE definition;
 END LOOP;
END $retirement$;

CREATE OR REPLACE FUNCTION guard_bank_reconciliation() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    unresolved integer;
    override_valid boolean;
BEGIN
    IF TG_OP='DELETE' THEN
        RAISE EXCEPTION 'Bank Reconciliations are append-retained' USING ERRCODE='23514';
    END IF;
    IF (NEW.tenant_id,NEW.company_id,NEW.id,NEW.bank_account_id,NEW.method,NEW.import_id,
        NEW.statement_date,NEW.period_start,NEW.period_end,NEW.statement_reference,NEW.currency,
        NEW.opening_statement_balance,NEW.closing_statement_balance,NEW.prepared_by,NEW.created_at)
       IS DISTINCT FROM
       (OLD.tenant_id,OLD.company_id,OLD.id,OLD.bank_account_id,OLD.method,OLD.import_id,
        OLD.statement_date,OLD.period_start,OLD.period_end,OLD.statement_reference,OLD.currency,
        OLD.opening_statement_balance,OLD.closing_statement_balance,OLD.prepared_by,OLD.created_at) THEN
        RAISE EXCEPTION 'Bank Reconciliation identity and source evidence are immutable' USING ERRCODE='23514';
    END IF;
    IF OLD.state='approved' THEN
        RAISE EXCEPTION 'Approved Bank Reconciliations are immutable' USING ERRCODE='23514';
    END IF;
    IF NEW.row_version<>OLD.row_version+1 OR NEW.updated_at<=OLD.updated_at THEN
        RAISE EXCEPTION 'Bank Reconciliation version must advance' USING ERRCODE='40001';
    END IF;
    IF NOT (
        NEW.state=OLD.state AND OLD.state IN ('draft','in_progress')
        OR OLD.state='draft' AND NEW.state='in_progress'
        OR OLD.state='in_progress' AND NEW.state='submitted'
        OR OLD.state='submitted' AND NEW.state IN ('approved','in_progress')
    ) THEN
        RAISE EXCEPTION 'Invalid Bank Reconciliation transition: % -> %',OLD.state,NEW.state
            USING ERRCODE='23514';
    END IF;
    IF NEW.state='submitted' AND OLD.state<>'submitted' THEN
        SELECT count(*) INTO unresolved
          FROM bank_statement_line line
         WHERE NEW.import_id IS NOT NULL
           AND line.tenant_id=NEW.tenant_id AND line.company_id=NEW.company_id
           AND line.import_id=NEW.import_id AND line.inclusion_state='included'
           AND NOT EXISTS (
               SELECT 1 FROM bank_reconciliation_match match
                WHERE match.tenant_id=NEW.tenant_id AND match.company_id=NEW.company_id
                  AND match.reconciliation_id=NEW.id AND match.statement_line_id=line.id
                  AND match.state='confirmed'
           );
        IF NEW.difference<>0 OR NEW.unmatched_statement_count<>0 OR unresolved<>0
           OR EXISTS (
               SELECT 1 FROM bank_reconciliation_match match
               JOIN bank_reconciliation_ledger_line capture
                 ON capture.tenant_id=match.tenant_id AND capture.company_id=match.company_id
                AND capture.reconciliation_id=match.reconciliation_id
                AND capture.journal_line_id=match.journal_line_id
               JOIN journal_entry journal
                 ON journal.tenant_id=capture.tenant_id AND journal.company_id=capture.company_id
                AND journal.id=capture.journal_id
               WHERE match.tenant_id=NEW.tenant_id AND match.company_id=NEW.company_id
                 AND match.reconciliation_id=NEW.id AND match.state='confirmed'
                 AND journal.status<>'posted'
           ) THEN
            RAISE EXCEPTION 'Bank Reconciliation is not ready to submit' USING ERRCODE='23514';
        END IF;
    END IF;
    IF NEW.state='approved' AND OLD.state='submitted' THEN
        SELECT EXISTS(
            SELECT 1 FROM approval_override_event evidence
             WHERE evidence.tenant_id=NEW.tenant_id
               AND evidence.event_id=NEW.approval_override_event_id
               AND evidence.resource_type='bank_reconciliation'
               AND evidence.resource_id=NEW.id
               AND evidence.decision_action='approve'
               AND evidence.actor_user_id=NEW.approved_by
               AND evidence.normal_permission_key='banking.reconciliation.approve'
        ) INTO override_valid;
        IF NEW.approved_by=NEW.prepared_by AND NOT COALESCE(override_valid,false) THEN
            RAISE EXCEPTION 'Bank Reconciliation requires an independent approver or governed override'
                USING ERRCODE='23514';
        END IF;
        IF EXISTS (
            SELECT 1 FROM bank_reconciliation_adjustment adjustment
             WHERE adjustment.tenant_id=NEW.tenant_id AND adjustment.company_id=NEW.company_id
               AND adjustment.reconciliation_id=NEW.id AND adjustment.state<>'posted' AND adjustment.deleted_at IS NULL
        ) THEN
            RAISE EXCEPTION 'Every Reconciliation adjustment must be posted before approval'
                USING ERRCODE='23514';
        END IF;
    END IF;
    RETURN NEW;
END
$$;

ALTER TABLE bank_reconciliation DROP CONSTRAINT bank_reconciliation_deletion_evidence;
ALTER TABLE bank_reconciliation ADD CONSTRAINT bank_reconciliation_deletion_evidence CHECK((deleted_at IS NULL AND deleted_by IS NULL AND delete_reason IS NULL) OR(deleted_at IS NOT NULL AND deleted_by IS NOT NULL AND delete_reason IS NOT NULL AND state IN('draft','in_progress') AND char_length(btrim(delete_reason)) BETWEEN 3 AND 500));
CREATE OR REPLACE FUNCTION guard_bank_reconciliation_deletion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW.deleted_at IS NOT NULL OR NEW.deleted_by IS NOT NULL OR NEW.delete_reason IS NOT NULL THEN
   RAISE EXCEPTION 'New reconciliation cannot be deleted' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
 END IF;
 IF OLD.deleted_at IS NOT NULL THEN
  RAISE EXCEPTION 'Deleted reconciliation evidence is immutable' USING ERRCODE='23514';
 END IF;
 IF NEW.deleted_at IS NOT NULL THEN
  IF OLD.state NOT IN('draft','in_progress') OR NEW.state IS DISTINCT FROM OLD.state
   OR (to_jsonb(NEW)-ARRAY['deleted_at','deleted_by','delete_reason','row_version','updated_at'])
      IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['deleted_at','deleted_by','delete_reason','row_version','updated_at'])
   OR NEW.deleted_by IS DISTINCT FROM current_setting('nexora.user_id',true)
   OR (bank_has_live_permission(NEW.tenant_id,NEW.company_id,NEW.deleted_by,'banking.reconciliation.match') IS NOT TRUE) THEN
   RAISE EXCEPTION 'Only authorized in-progress reconciliation deletion is permitted' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM bank_reconciliation_adjustment a
     WHERE(a.tenant_id,a.company_id,a.reconciliation_id)=(NEW.tenant_id,NEW.company_id,NEW.id)
      AND(a.state<>'draft' OR a.deleted_at IS NULL))
   OR EXISTS(SELECT 1 FROM bank_reconciliation_match m
     WHERE(m.tenant_id,m.company_id,m.reconciliation_id)=(NEW.tenant_id,NEW.company_id,NEW.id)
      AND m.state IN('proposed','confirmed')) THEN
   RAISE EXCEPTION 'Reconciliation deletion must retain adjustments and release provisional matches' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION guard_deleted_reconciliation_child() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent bank_reconciliation%ROWTYPE; item jsonb; previous jsonb;
BEGIN
 item:=CASE WHEN TG_OP='DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
 SELECT * INTO parent FROM bank_reconciliation
 WHERE(tenant_id,company_id,id)=(item->>'tenant_id',item->>'company_id',item->>'reconciliation_id') FOR SHARE;
 IF parent.deleted_at IS NOT NULL THEN
  RAISE EXCEPTION 'Deleted reconciliation evidence is immutable' USING ERRCODE='23514';
 END IF;
 IF TG_TABLE_NAME='bank_reconciliation_adjustment' THEN
  previous:=CASE WHEN TG_OP='INSERT' THEN '{}'::jsonb ELSE to_jsonb(OLD) END;
  IF previous->>'deleted_at' IS NOT NULL THEN
   RAISE EXCEPTION 'Deleted adjustment evidence is immutable' USING ERRCODE='23514';
  END IF;
  IF item->>'deleted_at' IS NOT NULL THEN
   IF TG_OP<>'UPDATE' OR parent.state NOT IN('draft','in_progress') OR item->>'state'<>'draft'
    OR (item-ARRAY['deleted_at','row_version','updated_at']) IS DISTINCT FROM (previous-ARRAY['deleted_at','row_version','updated_at'])
    OR (bank_has_live_permission(parent.tenant_id,parent.company_id,current_setting('nexora.user_id',true),'banking.reconciliation.match') IS NOT TRUE AND bank_has_live_permission(parent.tenant_id,parent.company_id,current_setting('nexora.user_id',true),'banking.reconciliation_adjustment.update') IS NOT TRUE) THEN
    RAISE EXCEPTION 'Only draft adjustments may be retained during reconciliation deletion' USING ERRCODE='23514';
   END IF;
  END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD;END IF;
 RETURN NEW;
END $$;
DROP TRIGGER bank_reconciliation_adjustment_deleted_parent ON bank_reconciliation_adjustment;
CREATE FUNCTION audit_reconciliation_adjustment_deletion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL THEN
 INSERT INTO financial_draft_deletion_event(tenant_id,company_id,document_type,document_id,version,actor_id,reason,correlation_id)
 VALUES(NEW.tenant_id,NEW.company_id,'bank_reconciliation_adjustment',NEW.id,NEW.row_version,current_setting('nexora.user_id',true),coalesce(nullif(current_setting('nexora.deletion_reason',true),''),'Deleted with parent reconciliation'),current_setting('nexora.correlation_id',true));
 END IF;RETURN NEW;
END $$;
CREATE TRIGGER reconciliation_adjustment_deletion_audit AFTER UPDATE ON bank_reconciliation_adjustment FOR EACH ROW EXECUTE FUNCTION audit_reconciliation_adjustment_deletion();
INSERT INTO nexora_schema_migration(module_name,version,name) VALUES('finance',48,'financial_draft_deletion');
