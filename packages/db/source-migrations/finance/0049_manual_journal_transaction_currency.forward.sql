-- Preserve all historical amounts and currencies. NULL evidence identifies
-- legacy base-currency drafts and recurring-generated drafts.
ALTER TABLE manual_journal
 ADD COLUMN transaction_currency text,
 ADD COLUMN transaction_decimal_places smallint,
 ADD COLUMN exchange_rate_id text,
 ADD COLUMN exchange_rate_value numeric(38,18),
 ADD COLUMN exchange_rate_date date,
 ADD CONSTRAINT manual_journal_transaction_currency_fk
   FOREIGN KEY(tenant_id,company_id,transaction_currency)
   REFERENCES company_currency(tenant_id,company_id,currency_code) ON DELETE RESTRICT,
 ADD CONSTRAINT manual_journal_exchange_rate_fk
   FOREIGN KEY(tenant_id,exchange_rate_id) REFERENCES currency_rate(tenant_id,id) ON DELETE RESTRICT,
 ADD CONSTRAINT manual_journal_transaction_evidence_shape CHECK (
   (transaction_currency IS NULL AND transaction_decimal_places IS NULL
     AND exchange_rate_id IS NULL AND exchange_rate_value IS NULL AND exchange_rate_date IS NULL)
   OR (transaction_currency IS NOT NULL AND transaction_decimal_places IS NOT NULL AND transaction_decimal_places BETWEEN 0 AND 8
     AND exchange_rate_value IS NOT NULL AND exchange_rate_value>0
     AND ((transaction_currency=base_currency AND exchange_rate_id IS NULL
       AND exchange_rate_value=1 AND exchange_rate_date IS NULL AND transaction_decimal_places=base_decimal_places)
     OR (transaction_currency<>base_currency AND exchange_rate_id IS NOT NULL
       AND exchange_rate_date IS NOT NULL AND exchange_rate_date<=journal_date)))
 );

CREATE FUNCTION guard_manual_journal_currency() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE changed boolean;
BEGIN
 IF TG_OP='UPDATE' THEN
   changed := (NEW.transaction_currency,NEW.transaction_decimal_places,NEW.exchange_rate_id,
     NEW.exchange_rate_value,NEW.exchange_rate_date) IS DISTINCT FROM
     (OLD.transaction_currency,OLD.transaction_decimal_places,OLD.exchange_rate_id,
     OLD.exchange_rate_value,OLD.exchange_rate_date);
   IF OLD.state<>'draft' AND changed THEN
     RAISE EXCEPTION 'Submitted Journal currency and rate evidence are immutable' USING ERRCODE='23514';
   END IF;
 ELSE changed:=true;
 END IF;
 IF NEW.recurring_template_id IS NOT NULL AND
    coalesce(NEW.transaction_currency,NEW.base_currency)<>NEW.base_currency THEN
   RAISE EXCEPTION 'Recurring Journal drafts require the company base currency' USING ERRCODE='23514';
 END IF;
 IF NEW.transaction_currency IS NOT NULL AND
    (changed OR NEW.state IN ('draft','submitted','posted') AND
      (TG_OP='INSERT' OR OLD.state<>NEW.state)) THEN
   IF NOT EXISTS (
     SELECT 1 FROM company_currency enabled
     JOIN currency standard ON standard.tenant_id=enabled.tenant_id AND standard.code=enabled.currency_code
     WHERE enabled.tenant_id=NEW.tenant_id AND enabled.company_id=NEW.company_id
       AND enabled.currency_code=NEW.transaction_currency AND enabled.status='active'
       AND standard.status='active' AND standard.decimal_places=NEW.transaction_decimal_places
   ) THEN
     RAISE EXCEPTION 'Journal transaction currency must be active for its company' USING ERRCODE='23514';
   END IF;
   IF NEW.transaction_currency<>NEW.base_currency AND NOT EXISTS (
     SELECT 1 FROM currency_rate rate
     WHERE rate.tenant_id=NEW.tenant_id AND rate.company_id=NEW.company_id
       AND rate.id=NEW.exchange_rate_id AND rate.source_currency=NEW.transaction_currency
       AND rate.target_currency=NEW.base_currency AND rate.status='active'
       AND rate.rate=NEW.exchange_rate_value AND rate.effective_date=NEW.exchange_rate_date
       AND rate.effective_date<=NEW.journal_date
   ) THEN
     RAISE EXCEPTION 'Journal exchange rate must match its company currency evidence' USING ERRCODE='23514';
   END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER manual_journal_currency_guard BEFORE INSERT OR UPDATE ON manual_journal
 FOR EACH ROW EXECUTE FUNCTION guard_manual_journal_currency();

CREATE OR REPLACE FUNCTION guard_manual_journal_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 header manual_journal%ROWTYPE;
 target_tenant text;
 target_journal text;
 nominal account%ROWTYPE;
 governed_general boolean:=false;
 eligible_bank boolean:=false;
BEGIN
 target_tenant:=CASE WHEN TG_OP='DELETE' THEN OLD.tenant_id ELSE NEW.tenant_id END;
 target_journal:=CASE WHEN TG_OP='DELETE' THEN OLD.journal_id ELSE NEW.journal_id END;
 SELECT * INTO header FROM manual_journal WHERE tenant_id=target_tenant AND id=target_journal FOR SHARE;
 IF TG_OP='DELETE' AND header.id IS NULL THEN RETURN OLD; END IF;
 IF header.id IS NULL OR header.state<>'draft' THEN
   RAISE EXCEPTION 'Manual Journal lines are mutable only while draft' USING ERRCODE='23514';
 END IF;
 IF TG_OP<>'DELETE' THEN
   SELECT * INTO nominal FROM account
    WHERE tenant_id=NEW.tenant_id AND company_id=NEW.company_id AND id=NEW.account_id FOR SHARE;
   IF nominal.id IS NOT NULL THEN
     governed_general:=nominal.managed_general_nominal AND NOT nominal.managed_bank_nominal AND EXISTS(
       SELECT 1 FROM finance_general_nominal governed WHERE governed.tenant_id=nominal.tenant_id
        AND governed.company_id=nominal.company_id AND governed.nominal_id=nominal.id AND governed.state='active');
     eligible_bank:=nominal.managed_bank_nominal AND NOT nominal.managed_general_nominal
       AND header.recurring_template_id IS NULL AND nominal.reconciliation_required AND EXISTS(
         SELECT 1 FROM bank_account bank WHERE bank.tenant_id=nominal.tenant_id
          AND bank.company_id=nominal.company_id AND bank.account_id=nominal.id AND bank.status='active'
          AND bank.currency=coalesce(header.transaction_currency,header.base_currency));
   END IF;
   IF nominal.id IS NULL OR nominal.status<>'active' OR nominal.is_header
      OR NOT nominal.manual_posting_allowed OR nominal.is_system_account
      OR finance_is_subledger_control(NEW.tenant_id,NEW.company_id,NEW.account_id)
      OR NOT(governed_general OR eligible_bank) THEN
     RAISE EXCEPTION 'Manual Journal requires an active eligible company nominal; Bank nominals must use the Journal currency'
       USING ERRCODE='23514';
   END IF;
   IF NEW.debit<>round(NEW.debit,coalesce(header.transaction_decimal_places,header.base_decimal_places)) OR
      NEW.credit<>round(NEW.credit,coalesce(header.transaction_decimal_places,header.base_decimal_places)) THEN
     RAISE EXCEPTION 'Journal amount exceeds the transaction currency scale' USING ERRCODE='23514';
   END IF;
 END IF;
 RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
END $$;

-- Currency changes cannot strand old bank lines, including through direct SQL.
-- Deferral lets a draft replace its lines and header atomically in either order.
CREATE FUNCTION check_manual_journal_currency_lines() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE header manual_journal%ROWTYPE;
BEGIN
 SELECT * INTO header FROM manual_journal WHERE tenant_id=NEW.tenant_id AND id=NEW.id;
 IF header.id IS NULL THEN RETURN NULL; END IF;
 IF EXISTS(
   SELECT 1 FROM manual_journal_line line
   JOIN account nominal ON nominal.tenant_id=line.tenant_id AND nominal.company_id=line.company_id AND nominal.id=line.account_id
   LEFT JOIN bank_account bank ON bank.tenant_id=line.tenant_id AND bank.company_id=line.company_id AND bank.account_id=line.account_id
   WHERE line.tenant_id=header.tenant_id AND line.company_id=header.company_id AND line.journal_id=header.id
     AND ((nominal.managed_bank_nominal AND (bank.id IS NULL OR bank.currency<>coalesce(header.transaction_currency,header.base_currency)))
       OR line.debit<>round(line.debit,coalesce(header.transaction_decimal_places,header.base_decimal_places))
       OR line.credit<>round(line.credit,coalesce(header.transaction_decimal_places,header.base_decimal_places)))
 ) THEN
   RAISE EXCEPTION 'Journal lines must use the Journal currency and precision' USING ERRCODE='23514';
 END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER manual_journal_currency_lines_guard
 AFTER INSERT OR UPDATE ON manual_journal DEFERRABLE INITIALLY DEFERRED
 FOR EACH ROW EXECUTE FUNCTION check_manual_journal_currency_lines();

INSERT INTO nexora_schema_migration(module_name,version,name)
 VALUES('finance',49,'manual_journal_transaction_currency');
