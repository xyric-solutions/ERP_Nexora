import { randomUUID, randomBytes } from "node:crypto";
import { expectAssistantEvidence } from "./assistant-evidence.js";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createDatabasePool, type DatabasePool } from "../../packages/db/src/index.js";
import type { AuthenticatedAccount } from "../../packages/auth/src/index.js";
import { PostgresRecurringJournalGenerationRepository } from "../../server/worker/src/jobs/recurring-journal-generation.js";
import { SourceBankingRepository } from "../../server/api/src/modules/banking/source-repository.js";
import { BankingIdentifierCrypto } from "../../server/api/src/modules/banking/crypto.js";
import { SourceFinanceJournalRepository } from "../../server/api/src/modules/finance/journals/source-repository.js";
import { SourceFinanceNominalRepository } from "../../server/api/src/modules/finance/nominals/source-repository.js";
import {
  ensureCompanyCurrencyFixture,
  ensureSourceSuperAdministratorFixture,
  sourceTestCompanyId,
  sourceTestTenantId,
} from "./source-security-fixture.js";

const databaseUrl = process.env.TEST_SOURCE_BOOTSTRAP_DATABASE_URL;
const run = databaseUrl ? describe : describe.skip;

run("Finance Journal staging hardening", () => {
  let pool: DatabasePool;

  beforeAll(async () => {
    pool = createDatabasePool(databaseUrl!);
    await ensureSourceSuperAdministratorFixture(pool);
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("treats a material editor and submitter as a preparer for approval separation", async () => {
    const client = await pool.connect();
    const suffix = randomUUID();
    const journalId = `journal-sod-${suffix}`;
    try {
      await client.query("begin");
      await client.query("select set_config('nexora.tenant_id',$1,true)", [sourceTestTenantId]);
      await client.query("select set_config('nexora.user_id','r06.checker',true)");
      await client.query(
        `insert into security_role_permission_grant
          (tenant_id,role_policy_id,permission_key,field_allow_mode)
         values($1,'r06-uat-policy-checker','finance.journal.approve','all')
         on conflict do nothing`,
        [sourceTestTenantId],
      );
      await client.query(
        `insert into security_role_scope_grant
          (tenant_id,role_policy_id,permission_key,scope_kind,scope_value)
         values($1,'r06-uat-policy-checker','finance.journal.approve','company',$2)
         on conflict do nothing`,
        [sourceTestTenantId, sourceTestCompanyId],
      );
      await client.query(
        `insert into manual_journal
          (tenant_id,company_id,id,draft_number,journal_date,base_currency,
           base_decimal_places,maker_user_id)
         values($1,$2,$3,$4,date '2026-10-29','USD',2,'r06.maker')`,
        [sourceTestTenantId, sourceTestCompanyId, journalId, `MJ-SOD-${suffix}`],
      );
      await client.query(
        `insert into manual_journal_event
          (tenant_id,company_id,id,journal_id,event_type,to_state,resulting_version,
           actor_id,permission_key,correlation_id,idempotency_key,request_sha256)
         values($1,$2,$3,$4,'created','draft',1,'r06.maker','finance.journal.create',$5,$6,$7)`,
        [
          sourceTestTenantId,
          sourceTestCompanyId,
          `event-created-${suffix}`,
          journalId,
          `correlation-created-${suffix}`,
          `created-${suffix}`,
          "a".repeat(64),
        ],
      );
      await client.query(
        `update manual_journal
            set reference_number='Edited by checker',row_version=2,updated_at=clock_timestamp()
          where tenant_id=$1 and id=$2`,
        [sourceTestTenantId, journalId],
      );
      await client.query(
        `insert into manual_journal_event
          (tenant_id,company_id,id,journal_id,event_type,from_state,to_state,resulting_version,
           actor_id,permission_key,correlation_id,idempotency_key,request_sha256)
         values($1,$2,$3,$4,'updated','draft','draft',2,'r06.checker',
                'finance.journal.update',$5,$6,$7)`,
        [
          sourceTestTenantId,
          sourceTestCompanyId,
          `event-updated-${suffix}`,
          journalId,
          `correlation-updated-${suffix}`,
          `updated-${suffix}`,
          "b".repeat(64),
        ],
      );
      await client.query(
        `update manual_journal
            set state='submitted',submitted_by='r06.checker',submitted_at=clock_timestamp(),
                row_version=3,updated_at=clock_timestamp()
          where tenant_id=$1 and id=$2`,
        [sourceTestTenantId, journalId],
      );
      await client.query(
        `insert into manual_journal_event
          (tenant_id,company_id,id,journal_id,event_type,from_state,to_state,resulting_version,
           actor_id,permission_key,correlation_id,idempotency_key,request_sha256)
         values($1,$2,$3,$4,'submitted','draft','submitted',3,'r06.checker',
                'finance.journal.submit',$5,$6,$7)`,
        [
          sourceTestTenantId,
          sourceTestCompanyId,
          `event-submitted-${suffix}`,
          journalId,
          `correlation-submitted-${suffix}`,
          `submitted-${suffix}`,
          "c".repeat(64),
        ],
      );

      const preparers = await client.query<{ actor_id: string }>(
        `select actor_id from manual_journal_preparer
          where tenant_id=$1 and journal_id=$2 order by actor_id`,
        [sourceTestTenantId, journalId],
      );
      expect(preparers.rows).toEqual([{ actor_id: "r06.checker" }, { actor_id: "r06.maker" }]);

      await client.query("savepoint rejected_preparer_approval");
      await expect(
        client.query(
          `update manual_journal
              set state='posted',approved_by='r06.checker',approved_at=clock_timestamp(),
                  posted_by='r06.checker',posted_at=clock_timestamp(),
                  accounting_event_id=$3,journal_entry_id=$4,row_version=4,
                  updated_at=clock_timestamp()
            where tenant_id=$1 and id=$2`,
          [sourceTestTenantId, journalId, `missing-event-${suffix}`, `missing-entry-${suffix}`],
        ),
      ).rejects.toThrow("preparer approval requires explicit authority");
      await client.query("rollback to savepoint rejected_preparer_approval");
      await client.query("release savepoint rejected_preparer_approval");

      const state = await client.query<{ state: string; row_version: string }>(
        "select state,row_version::text from manual_journal where tenant_id=$1 and id=$2",
        [sourceTestTenantId, journalId],
      );
      expect(state.rows[0]).toEqual({ state: "submitted", row_version: "3" });
      await client.query("rollback");
    } finally {
      await client.query("rollback").catch(() => undefined);
      client.release();
    }
  });

  it("runs the governed lifecycle, replays mutations, protects posted records and enforces company scope", async () => {
    const suffix = randomUUID().slice(0, 8);
    const companyId = `journal-company-${suffix}`;
    const categoryId = `journal-category-${suffix}`;
    const sectionId = `journal-section-${suffix}`;
    const bankCategoryId = `journal-bank-category-${suffix}`;
    const bankSectionId = `journal-bank-section-${suffix}`;
    const calendarId = `journal-calendar-${suffix}`;
    const periodId = `journal-period-${suffix}`;
    const nominalPermissions = [
      "finance.nominal.read",
      "finance.nominal.create",
      "finance.nominal.update",
      "finance.nominal.submit",
      "finance.nominal.approve",
      "finance.nominal.status",
      "banking.bank_account.read",
      "banking.bank_account.create",
      "banking.bank_account.update",
      "banking.bank_account.submit",
      "banking.bank_account.approve",
      "banking.bank_account.status",
    ];
    const makerPermissions = [
      "finance.journal.read",
      "finance.journal.create",
      "finance.journal.update",
      "finance.journal.submit",
      "finance.journal.delete_draft",
      "finance.journal.reverse",
      "finance.journal.approve",
      "finance.recurring_journal.manage",
      "finance.recurring_journal.read",
      "platform.approval.override",
      ...nominalPermissions,
    ];
    const checkerPermissions = ["finance.journal.read", "finance.journal.approve", "finance.journal.reject"];
    const account = (userId: string, permissions: string[], roles: string[]): AuthenticatedAccount => ({
      tenantId: sourceTestTenantId,
      organizationName: "Nexora Journal Integration",
      userId,
      email: `${userId}@uat.nexora.invalid`,
      displayName: userId,
      roles,
      permissions,
      sessionVersion: 1,
    });
    const maker = {
      tenantId: sourceTestTenantId,
      actor: account("r06.override-admin", makerPermissions, ["super_administrator"]),
    };
    const checker = {
      tenantId: sourceTestTenantId,
      actor: account("r06.checker", checkerPermissions, ["r06_uat_checker"]),
    };
    const restricted = {
      tenantId: sourceTestTenantId,
      actor: account("r06.restricted", ["finance.journal.read"], ["r06_uat_restricted"]),
    };

    await pool.query(
      `insert into organization_unit(tenant_id,id,type,code,name,status)
       values($1,$2,'company',$2,'Journal Integration Company','active')`,
      [sourceTestTenantId, companyId],
    );
    await pool.query(
      `insert into currency(tenant_id,code,name,decimal_places,is_base,status,catalog_code,row_version,adopted_by,adopted_at)
       select $1,code,name,decimal_places,false,'active',code,1,'r06.maker',clock_timestamp()
       from currency_catalog where code='EUR' on conflict(tenant_id,code) do nothing`,
      [sourceTestTenantId],
    );
    await ensureCompanyCurrencyFixture(pool, companyId, "USD", ["EUR"]);
    await pool.query(
      `insert into account
        (tenant_id,company_id,id,code,name,type,parent_id,is_header,status,manual_posting_allowed,created_at)
       values
        ($1,$2,$3,$3,'Journal expense category','expense',null,true,'active',false,now()),
        ($1,$2,$4,$4,'Journal expense section','expense',$3,true,'active',false,now())`,
      [sourceTestTenantId, companyId, categoryId, sectionId],
    );
    await pool.query(
      `insert into account
        (tenant_id,company_id,id,code,name,type,parent_id,is_header,status,manual_posting_allowed,created_at)
       values
        ($1,$2,$3,$3,'Journal bank category','asset',null,true,'active',false,now()),
        ($1,$2,$4,$4,'Journal bank section','asset',$3,true,'active',false,now())`,
      [sourceTestTenantId, companyId, bankCategoryId, bankSectionId],
    );
    await pool.query(
      `insert into finance_nominal_section_policy
        (tenant_id,company_id,section_id,category_id,section_role,prefix,code_width,first_value,last_value,next_value)
       values($1,$2,$3,$4,'cash_and_bank',$5,4,1,9999,1)`,
      [sourceTestTenantId, companyId, bankSectionId, bankCategoryId, `JB-${suffix}-`],
    );
    await pool.query(
      `insert into finance_general_nominal_policy
        (tenant_id,company_id,category_id,section_id,prefix,code_width,next_value,last_value)
       values($1,$2,$3,$4,$5,4,1,9999)`,
      [sourceTestTenantId, companyId, categoryId, sectionId, `JE-${suffix}-`],
    );
    for (const [userId, policyId, permissions] of [
      ["r06.override-admin", "r06-uat-policy-approval-override", makerPermissions],
      ["r06.checker", "r06-uat-policy-checker", checkerPermissions],
    ] as const) {
      await pool.query(
        `insert into security_user_company_access
          (tenant_id,access_id,user_id,company_id,is_default,granted_by,source_kind,source_reference)
         values($1,$2,$3,$4,false,'r06.last-admin-a','governed_administration','journal-integration')`,
        [sourceTestTenantId, `journal-access-${userId}-${suffix}`, userId, companyId],
      );
      await pool.query(
        `insert into security_role_permission_grant
          (tenant_id,role_policy_id,permission_key,field_allow_mode)
         select $1,$2,permission,'all' from unnest($3::text[]) permission
         on conflict do nothing`,
        [sourceTestTenantId, policyId, permissions],
      );
      await pool.query(
        `insert into security_role_scope_grant
          (tenant_id,role_policy_id,permission_key,scope_kind,scope_value)
         select $1,$2,permission,'company',$4 from unnest($3::text[]) permission
         on conflict do nothing`,
        [sourceTestTenantId, policyId, permissions, companyId],
      );
    }
    await pool.query(
      `insert into fiscal_calendar
        (id,tenant_id,company_id,year,period_start,period_end,status)
       values($1,$2,$3,2026,date '2026-01-01',date '2026-12-31','active')`,
      [calendarId, sourceTestTenantId, companyId],
    );
    await pool.query(
      `insert into financial_period
        (id,tenant_id,company_id,fiscal_calendar_id,period_number,period_start,period_end,status,created_at)
       values($1,$2,$3,$4,10,date '2026-10-01',date '2026-10-31','open',now())`,
      [periodId, sourceTestTenantId, companyId, calendarId],
    );

    const nominalRepository = new SourceFinanceNominalRepository(pool);
    const debitNominal = await nominalRepository.create(
      maker,
      {
        nominal_kind: "general",
        company_id: companyId,
        category_id: categoryId,
        section_id: sectionId,
        name: `Journal debit ${suffix}`,
        currency: "USD",
      },
      `nominal-debit-${suffix}`,
      `correlation-nominal-debit-${suffix}`,
    );
    const creditNominal = await nominalRepository.create(
      maker,
      {
        nominal_kind: "general",
        company_id: companyId,
        category_id: categoryId,
        section_id: sectionId,
        name: `Journal credit ${suffix}`,
        currency: "USD",
      },
      `nominal-credit-${suffix}`,
      `correlation-nominal-credit-${suffix}`,
    );
    const bankNominal = await nominalRepository.create(
      maker,
      {
        nominal_kind: "bank",
        company_id: companyId,
        category_id: bankCategoryId,
        section_id: bankSectionId,
        name: "Journal operating bank",
        currency: "USD",
      },
      `nominal-bank-${suffix}`,
      `correlation-nominal-bank-${suffix}`,
    );
    const foreignBankNominal = await nominalRepository.create(
      maker,
      {
        nominal_kind: "bank",
        company_id: companyId,
        category_id: bankCategoryId,
        section_id: bankSectionId,
        name: "Journal foreign bank",
        currency: "EUR",
      },
      `nominal-foreign-bank-${suffix}`,
      `correlation-nominal-foreign-bank-${suffix}`,
    );
    expect(bankNominal.state).toBe("active");
    expect(foreignBankNominal.state).toBe("active");
    const journalRepository = new SourceFinanceJournalRepository(pool);
    const journalOptions = await journalRepository.options(maker, companyId);
    expect(journalOptions.nominals.find((nominal) => nominal.id === debitNominal.id)).toMatchObject({
      kind: "general",
      required_dimensions: [],
    });
    expect(journalOptions.nominals.find((nominal) => nominal.id === bankNominal.id)).toMatchObject({
      kind: "bank",
      name: "Journal operating bank",
    });
    expect(journalOptions.nominals.some((nominal) => nominal.id === foreignBankNominal.id)).toBe(false);
    const createInput = {
      company_id: companyId,
      journal_date: "2026-10-01",
      reference_number: `Lifecycle ${suffix}`,
      lines: [
        { account_id: bankNominal.id, description: "Capital deposited", debit: "25.00", credit: "0", dimensions: {} },
        { account_id: creditNominal.id, description: "Lifecycle credit", debit: "0", credit: "25.00", dimensions: {} },
      ],
    };
    const createKey = `journal-create-${suffix}`;
    const created = await journalRepository.create(maker, createInput, createKey, `correlation-create-${suffix}`);
    expect(created).toMatchObject({ state: "draft", version: 1, replayed: false });
    const journal = await journalRepository.get(maker, created.id);
    await expectAssistantEvidence(
      { journals: journalRepository }, maker, companyId, `What is the status of journal "${journal.display_number}"?`,
      "journal", created.id, "Status: Draft", (id) => journalRepository.get(maker, id),
    );
    const expense = await nominalRepository.get(maker, debitNominal.id);
    await expectAssistantEvidence(
      { nominals: nominalRepository }, maker, companyId, `What is the type of expense account "${expense.code}"?`,
      "expense-account", expense.id, "Account type: Expense", (id) => nominalRepository.get(maker, id),
    );
    await expect(journalRepository.list(maker, { company_id: companyId, limit: 25 })).resolves.toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ id: created.id, state: "draft" })]),
    });
    await expect(
      journalRepository.create(maker, createInput, createKey, `correlation-create-replay-${suffix}`),
    ).resolves.toMatchObject({ id: created.id, state: "draft", version: 1, replayed: true });

    const updated = await journalRepository.update(
      maker,
      created.id,
      { ...createInput, expected_version: 1, reference_number: `Updated lifecycle ${suffix}` },
      `journal-update-${suffix}`,
      `correlation-update-${suffix}`,
    );
    expect(updated).toMatchObject({ state: "draft", version: 2 });
    const submitted = await journalRepository.submit(
      maker,
      created.id,
      { expected_version: 2 },
      `journal-submit-${suffix}`,
      `correlation-submit-${suffix}`,
    );
    expect(submitted).toMatchObject({ state: "submitted", version: 3 });
    await expect(journalRepository.get(maker, created.id)).resolves.toMatchObject({
      capabilities: { approve: true, self_approval_required: true, super_admin_override_available: true },
    });
    await expect(
      journalRepository.decide(
        maker,
        created.id,
        { expected_version: 3, action: "post", confirmed: true },
        `journal-missing-override-${suffix}`,
        `correlation-missing-override-${suffix}`,
      ),
    ).rejects.toMatchObject({ code: "APPROVAL_OVERRIDE_REASON_REQUIRED" });
    const bankRepository = new SourceBankingRepository(
      pool,
      new BankingIdentifierCrypto(randomBytes(32).toString("base64"), "integration-ephemeral"),
    );
    const bankQuery = {
      company_id: companyId,
      ledger_account_id: bankNominal.id,
      sort_by: "account_name" as const,
      sort_direction: "asc" as const,
      limit: 25,
    };
    const banks = () => bankRepository.listAccounts(maker, bankQuery);
    expect(Number((await banks()).items[0]!.ledger_balance)).toBe(0);
    expect((await journalRepository.get(maker, created.id)).journal_date).toBe(createInput.journal_date);
    const eligibleQuery = { company_id: companyId, journal_date: createInput.journal_date };
    expect(await journalRepository.postingEligibility(maker, eligibleQuery)).toMatchObject({
      eligible: true,
      blocker: null,
      period: { id: periodId, status: "open" },
    });
    await expect(journalRepository.postingEligibility(restricted, eligibleQuery)).rejects.toMatchObject({
      status: 403,
    });
    await expect(
      journalRepository.postingEligibility({ ...maker, actor: { ...maker.actor, permissions: [] } }, eligibleQuery),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      journalRepository.postingEligibility(maker, { ...eligibleQuery, company_id: "outside-company" }),
    ).rejects.toMatchObject({ status: 403 });
    expect(
      await journalRepository.postingEligibility(maker, { ...eligibleQuery, journal_date: "2027-01-01" }),
    ).toMatchObject({ eligible: false, blocker: { code: "FINANCE_PERIOD_UNAVAILABLE" } });
    // A previously eligible preview cannot bypass a later period closure.
    await pool.query("update financial_period set status='soft_close' where tenant_id=$1 and id=$2", [
      sourceTestTenantId,
      periodId,
    ]);
    const blocked = await journalRepository.get(maker, created.id);
    expect(blocked).toMatchObject({
      state: "submitted",
      capabilities: { approve: true },
      posting_eligibility: { eligible: false, period: { status: "soft_close" } },
    });
    await expect(
      journalRepository.decide(
        checker,
        created.id,
        { expected_version: 3, action: "post", confirmed: true },
        "closed-post-" + suffix,
        "closed-correlation-" + suffix,
      ),
    ).rejects.toMatchObject({ code: "FINANCE_PERIOD_CLOSED_POST_BLOCKED" });
    expect(Number((await banks()).items[0]!.ledger_balance)).toBe(0);
    expect((await journalRepository.get(maker, created.id)).state).toBe("submitted");
    await pool.query("update financial_period set status='open' where tenant_id=$1 and id=$2", [
      sourceTestTenantId,
      periodId,
    ]);
    const decisionKey = `journal-decision-${suffix}`;
    const posted = await journalRepository.decide(
      checker,
      created.id,
      { expected_version: 3, action: "post", confirmed: true, approval_note: "Independent approval" },
      decisionKey,
      `correlation-decision-${suffix}`,
    );
    expect(posted).toMatchObject({ state: "posted", version: 4, replayed: false });
    const position = (await banks()).items[0]!;
    expect(Number(position.ledger_balance)).toBe(25);
    expect(position.last_movement_on).toBe(createInput.journal_date);
    expect(Number((await bankRepository.getAccount(maker, position.id)).ledger_balance)).toBe(25);
    expect(
      Number(
        (await bankRepository.accountSummary(maker, companyId)).items.find((item) => item.currency === "USD")!
          .ledger_balance,
      ),
    ).toBe(25);
    const originalDate = await pool.query("select posting_date::text from journal_entry where tenant_id=$1 and id=$2", [
      sourceTestTenantId,
      posted.ledger_journal_id,
    ]);
    expect(originalDate.rows[0].posting_date).toBe(createInput.journal_date);
    expect((await journalRepository.get(maker, created.id)).journal_date).toBe(createInput.journal_date);

    const reconcilableBankLine = await pool.query<{ line_count: number }>(
      `select count(*)::int as line_count
         from journal_line line
         join journal_entry journal on journal.tenant_id=line.tenant_id and journal.id=line.journal_id
        where journal.tenant_id=$1 and journal.company_id=$2 and journal.id=$3
          and journal.status='posted' and line.account_id=$4 and line.currency='USD'`,
      [sourceTestTenantId, companyId, posted.ledger_journal_id, bankNominal.id],
    );
    expect(reconcilableBankLine.rows[0]?.line_count).toBe(1);
    // Mirror the reported Shoaib permission combination: both explicit
    // self-approval and administrator override, but no override is necessary.
    await pool.query(
      `insert into security_role_permission_grant
        (tenant_id,role_policy_id,permission_key,field_allow_mode)
       values($1,'r06-uat-policy-approval-override','finance.journal.self_approve','all') on conflict do nothing`,
      [sourceTestTenantId],
    );
    await pool.query(
      `insert into security_role_scope_grant
        (tenant_id,role_policy_id,permission_key,scope_kind,scope_value)
       values($1,'r06-uat-policy-approval-override','finance.journal.self_approve','company',$2) on conflict do nothing`,
      [sourceTestTenantId, companyId],
    );
    const selfApprover = {
      ...maker,
      actor: { ...maker.actor, permissions: [...maker.actor.permissions, "finance.journal.self_approve"] },
    };
    const selfDraft = await journalRepository.create(
      selfApprover,
      createInput,
      `self-draft-${suffix}`,
      `correlation-self-draft-${suffix}`,
    );
    const selfSubmitted = await journalRepository.submit(
      selfApprover,
      selfDraft.id,
      { expected_version: 1 },
      `self-submit-${suffix}`,
      `correlation-self-submit-${suffix}`,
    );
    await expect(journalRepository.get(selfApprover, selfDraft.id)).resolves.toMatchObject({
      capabilities: { approve: true, self_approval_required: true, super_admin_override_available: false },
    });
    await expect(
      journalRepository.decide(
        selfApprover,
        selfDraft.id,
        {
          expected_version: selfSubmitted.version,
          action: "post",
          confirmed: true,
          approval_note: "Reviewed capital contribution",
        },
        `self-post-${suffix}`,
        `correlation-self-post-${suffix}`,
      ),
    ).resolves.toMatchObject({ state: "posted" });
    const selfEvidence = await pool.query(
      `select self_approval_used,super_admin_override_used from manual_journal where tenant_id=$1 and id=$2`,
      [sourceTestTenantId, selfDraft.id],
    );
    expect(selfEvidence.rows[0]).toEqual({ self_approval_used: true, super_admin_override_used: false });
    await expect(
      journalRepository.decide(
        checker,
        created.id,
        { expected_version: 3, action: "post", confirmed: true, approval_note: "Independent approval" },
        decisionKey,
        `correlation-decision-replay-${suffix}`,
      ),
    ).resolves.toMatchObject({ id: created.id, state: "posted", version: 4, replayed: true });
    await expect(
      journalRepository.deleteDraft(
        maker,
        created.id,
        { expected_version: 4, reason: "Posted records must remain immutable" },
        `journal-delete-posted-${suffix}`,
        `correlation-delete-posted-${suffix}`,
      ),
    ).rejects.toMatchObject({ code: "JOURNAL_DELETE_FORBIDDEN" });
    await expect(journalRepository.list(restricted, { company_id: companyId, limit: 25 })).rejects.toMatchObject({
      status: 403,
      code: "COMPANY_PERMISSION_DENIED",
    });
    await expect(
      journalRepository.createRecurring(
        maker,
        {
          company_id: companyId,
          name: `Recurring bank restriction ${suffix}`,
          schedule: "monthly",
          start_date: "2026-10-31",
          narration: "Recurring templates must not target Bank Account ledgers",
          lines: createInput.lines,
        },
        `recurring-bank-rejected-${suffix}`,
        `correlation-recurring-bank-rejected-${suffix}`,
      ),
    ).rejects.toMatchObject({ code: "JOURNAL_NOMINAL_INVALID" });

    const deletable = await journalRepository.create(
      maker,
      { ...createInput, reference_number: `Delete lifecycle ${suffix}` },
      `journal-create-delete-${suffix}`,
      `correlation-create-delete-${suffix}`,
    );
    const triggerClient = await pool.connect();
    try {
      await triggerClient.query("begin");
      await triggerClient.query("select set_config('nexora.tenant_id',$1,true)", [sourceTestTenantId]);
      await triggerClient.query("select set_config('nexora.user_id','r06.override-admin',true)");
      await expect(
        triggerClient.query(
          `update manual_journal_line set account_id=$3
            where tenant_id=$1 and journal_id=$2 and account_id=$4`,
          [sourceTestTenantId, deletable.id, foreignBankNominal.id, bankNominal.id],
        ),
      ).rejects.toThrow("Bank nominals must use the Journal currency");
      await triggerClient.query("rollback");
    } finally {
      await triggerClient.query("rollback").catch(() => undefined);
      triggerClient.release();
    }
    const beforeReverse = Number((await banks()).items[0]!.ledger_balance);
    const reversal = await journalRepository.reverse(
      maker,
      created.id,
      { expected_version: 4, reversal_date: "2026-10-31", reason: "Synthetic reversal verification" },
      "reverse-" + suffix,
      "reverse-correlation-" + suffix,
    );
    expect(reversal.state).toBe("reversed");
    expect(Number((await banks()).items[0]!.ledger_balance)).toBe(beforeReverse - 25);
    await journalRepository.reverse(
      maker,
      created.id,
      { expected_version: 4, reversal_date: "2026-10-31", reason: "Synthetic reversal verification" },
      "reverse-" + suffix,
      "reverse-correlation-" + suffix,
    );
    expect(Number((await banks()).items[0]!.ledger_balance)).toBe(beforeReverse - 25);
    expect(
      (await bankRepository.accountSummary(maker, companyId)).items
        .filter((item) => item.currency === "EUR")
        .every((item) => Number(item.ledger_balance) === 0),
    ).toBe(true);
    // A foreign-currency cash/bank nominal uses its existing account identity.
    // Original amounts and the company-owned effective rate survive posting/reversal.
    const missingFx = await journalRepository.options(maker, companyId, "EUR", "2026-10-10");
    expect(missingFx.nominals.some((item) => item.id === foreignBankNominal.id)).toBe(true);
    expect(missingFx.nominals.some((item) => item.id === bankNominal.id)).toBe(false);
    expect(missingFx.rate_snapshot).toBeNull();
    expect(missingFx.rate_error).toContain("No active company exchange rate");
    const fxInput = {...createInput, currency: "EUR", journal_date: "2026-10-10", lines: [
      {...createInput.lines[0]!, account_id: foreignBankNominal.id, debit: "10.00"},
      {...createInput.lines[1]!, credit: "10.00"},
    ]};
    await expect(journalRepository.create(maker, fxInput, `fx-missing-${suffix}`, `fx-missing-${suffix}`))
      .rejects.toMatchObject({code: "COMPANY_CURRENCY_RATE_MISSING"});
    const insertRate = (id: string, rate: string, date: string) => pool.query(
      `insert into currency_rate(id,tenant_id,company_id,source_currency,target_currency,rate,effective_date,status,row_version,created_by,reason,updated_at)
       values($1,$2,$3,'EUR','USD',$4,$5,'active',1,'r06.maker','Disposable Journal FX test',clock_timestamp())`,
      [id, sourceTestTenantId, companyId, rate, date],
    );
    await insertRate(`journal-fx-rate-${suffix}`, "1.25", "2026-10-01");
    await expect(journalRepository.create(maker, {...fxInput, lines: [
      {...fxInput.lines[0]!, debit: "0.04"},
      {...fxInput.lines[1]!, credit: "0.02"},
      {...fxInput.lines[1]!, credit: "0.02"},
    ]}, `fx-rounding-${suffix}`, `fx-rounding-${suffix}`))
      .rejects.toMatchObject({code: "JOURNAL_BASE_UNBALANCED"});
    const fx = await journalRepository.create(maker, fxInput, `fx-create-${suffix}`, `fx-create-${suffix}`);
    expect(await journalRepository.get(maker, fx.id)).toMatchObject({currency: "EUR", base_currency: "USD", total: "10.00", rate_snapshot: {rate: "1.250000000000000000"}});
    expect(await journalRepository.create(maker, fxInput, `fx-create-${suffix}`, `fx-create-${suffix}`)).toMatchObject({id: fx.id, replayed: true});
    await expect(journalRepository.create(maker, {...fxInput, lines: createInput.lines}, `fx-wrong-bank-${suffix}`, `fx-wrong-bank-${suffix}`))
      .rejects.toMatchObject({code: "JOURNAL_NOMINAL_INVALID"});
    await expect(journalRepository.create(maker, {...fxInput, lines: fxInput.lines.map((line) => ({...line, debit: line.debit === "0" ? "0" : "10.001", credit: line.credit === "0" ? "0" : "10.001"}))}, `fx-scale-${suffix}`, `fx-scale-${suffix}`))
      .rejects.toMatchObject({code: "JOURNAL_CURRENCY_SCALE_INVALID"});
    await insertRate(`journal-fx-rate-new-${suffix}`, "1.30", "2026-10-02");
    await expect(journalRepository.submit(maker, fx.id, {expected_version: 1}, `fx-stale-${suffix}`, `fx-stale-${suffix}`))
      .rejects.toMatchObject({code: "JOURNAL_RATE_CHANGED"});
    await journalRepository.update(maker, fx.id, {...fxInput, expected_version: 1}, `fx-refresh-${suffix}`, `fx-refresh-${suffix}`);
    await journalRepository.submit(maker, fx.id, {expected_version: 2}, `fx-submit-${suffix}`, `fx-submit-${suffix}`);
    const fxPosted = await journalRepository.decide(checker, fx.id, {expected_version: 3, action: "post", confirmed: true}, `fx-post-${suffix}`, `fx-post-${suffix}`);
    const fxLines = await pool.query(`select account_id,currency,debit::text,credit::text,base_debit::text,base_credit::text from journal_line where tenant_id=$1 and journal_id=$2 order by debit desc`, [sourceTestTenantId, fxPosted.ledger_journal_id]);
    expect(fxLines.rows[0]).toMatchObject({account_id: foreignBankNominal.id, currency: "EUR", debit: "10.00000000", base_debit: "13.00000000"});
    expect(fxLines.rows[1]).toMatchObject({currency: "EUR", credit: "10.00000000", base_credit: "13.00000000"});
    expect(await journalRepository.decide(checker, fx.id, {expected_version: 3, action: "post", confirmed: true}, `fx-post-${suffix}`, `fx-post-${suffix}`)).toMatchObject({replayed: true});
    await insertRate(`journal-fx-rate-later-${suffix}`, "1.40", "2026-10-15");
    const fxReversed = await journalRepository.reverse(maker, fx.id, {expected_version: 4, reversal_date: "2026-10-31", reason: "Disposable FX reversal"}, `fx-reverse-${suffix}`, `fx-reverse-${suffix}`);
    const reversedFx = await pool.query(`select currency,credit::text,base_credit::text from journal_line where tenant_id=$1 and journal_id=$2 and account_id=$3`, [sourceTestTenantId, fxReversed.ledger_journal_id, foreignBankNominal.id]);
    expect(reversedFx.rows[0]).toMatchObject({currency: "EUR", credit: "10.00000000", base_credit: "13.00000000"});

    const recurring = await journalRepository.createRecurring(
      maker,
      {
        company_id: companyId,
        name: "Date boundary " + suffix,
        schedule: "monthly",
        start_date: "2026-12-31",
        end_date: "2027-01-31",
        narration: "Date-only regression",
        lines: createInput.lines.map((line, index) => ({
          ...line,
          account_id: index === 0 ? debitNominal.id : creditNominal.id,
        })),
      },
      "recurring-date-" + suffix,
      "recurring-date-correlation-" + suffix,
    );
    expect(recurring).toMatchObject({
      start_date: "2026-12-31",
      end_date: "2027-01-31",
      next_scheduled_date: "2026-12-31",
    });
    expect(
      (await journalRepository.listRecurring(maker, { company_id: companyId, limit: 25 })).items.find(
        (item) => item.id === recurring.id,
      ),
    ).toMatchObject({ start_date: "2026-12-31", end_date: "2027-01-31" });
    await journalRepository.changeRecurringStatus(
      maker,
      recurring.id,
      { expected_version: recurring.version, action: "activate", reason: "Synthetic scheduling verification" },
      "recurring-activate-" + suffix,
      "recurring-activate-correlation-" + suffix,
    );
    const generated = await new PostgresRecurringJournalGenerationRepository(pool).generateDue({
      now: new Date("2026-12-31T12:00:00Z"),
      actorId: maker.actor.userId,
      tenantLimit: 100,
      templateLimit: 100,
    });
    expect(generated.failed).toBe(0);
    const generatedDraft = await pool.query(
      "select id,journal_date::text,recurring_scheduled_date::text from manual_journal where tenant_id=$1 and recurring_template_id=$2",
      [sourceTestTenantId, recurring.id],
    );
    expect(generatedDraft.rows).toHaveLength(1);
    expect(generatedDraft.rows[0]).toMatchObject({
      journal_date: "2026-12-31",
      recurring_scheduled_date: "2026-12-31",
    });
    expect((await journalRepository.listOccurrences(maker, recurring.id, 25)).items[0]).toMatchObject({
      scheduled_date: "2026-12-31",
      state: "draft_created",
    });
    const deleteKey = `journal-delete-${suffix}`;
    await expect(
      journalRepository.deleteDraft(
        maker,
        deletable.id,
        { expected_version: 1, reason: "Duplicate test draft" },
        deleteKey,
        `correlation-delete-${suffix}`,
      ),
    ).resolves.toMatchObject({ id: deletable.id, deleted: true, replayed: false });
    await expect(
      journalRepository.deleteDraft(
        maker,
        deletable.id,
        { expected_version: 1, reason: "Duplicate test draft" },
        deleteKey,
        `correlation-delete-replay-${suffix}`,
      ),
    ).resolves.toMatchObject({ id: deletable.id, deleted: true, replayed: true });
  });
});
