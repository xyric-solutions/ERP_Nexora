import { SourceInventoryRepository } from "./modules/inventory/source-repository.js";
import { SourceStockRepository } from "./modules/inventory/stock-repository.js";
import { SourceSalesRepository } from "./modules/sales/source-repository.js";
import { SourceManufacturingRepository } from "./modules/manufacturing/source-repository.js";
import { FixedAssetsService } from "./modules/fixed-assets/service.js";
import { SourceFleetRepository } from "./modules/fleet/source-repository.js";
import { createServer } from "node:http";

import { Redis } from "ioredis";

import {
  PasswordChangeService,
  CachedTenantSecurityPolicyAuthority,
  TenantAuthenticationService,
  TenantSelectionService,
  TenantSessionService,
} from "@nexora/auth";
import { checkDatabase, createDatabasePool, migrateSourceSchema, readCredentialEmailConfig } from "@nexora/db";
import { S3ObjectStorage } from "@nexora/domain/storage";
import { createLogger, createMetrics } from "@nexora/observability";

import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { OrganisationRegistrationService } from "./modules/administration/organisation-registration.js";
import { RedisLoginThrottleStore } from "./modules/auth/redis-throttle-store.js";
import { createAssistantRateLimiter } from "./modules/assistant/rate-limit.js";
import { SourceAssistantConversationRepository } from "./modules/assistant/conversations.js";
import { SourceAssistantActionRepository } from "./modules/assistant/actions/store.js";
import { createGeminiAssistant } from "./modules/assistant/gemini/index.js";
import { SourceCompanyClock } from "./modules/shared/company-clock.js";
import { RedisPasswordChangeTicketStore } from "./modules/auth/redis-password-change-store.js";
import { RedisTenantSessionStore } from "./modules/auth/redis-session-store.js";
import { RedisTenantSelectionStore } from "./modules/auth/redis-tenant-selection-store.js";
import { SourceTenantAuthenticationRepository } from "./modules/auth/source-repository.js";
import { PasswordRecoveryService, readPasswordRecoveryConfig } from "./modules/auth/password-recovery.js";
import { BankingIdentifierCrypto } from "./modules/banking/crypto.js";
import { SourceBankPaymentRepository } from "./modules/banking/payments/source-repository.js";
import { SourceBankReceiptRepository } from "./modules/banking/receipts/source-repository.js";
import { SourceBankTransferRepository } from "./modules/banking/transfers/source-repository.js";
import { SourceBankingRepository } from "./modules/banking/source-repository.js";
import { SourceBankStatementImportRepository } from "./modules/banking/statements/source-repository.js";
import { SourceBankReconciliationRepository } from "./modules/banking/reconciliations/source-repository.js";
import { SourceBankReconciliationAdjustmentRepository } from "./modules/banking/reconciliations/adjustment-repository.js";
import { SourceBankRevaluationRepository } from "./modules/banking/revaluations/source-repository.js";
import { createBankingFoundationReadiness } from "./modules/banking/readiness.js";
import { FinancePostingService } from "./modules/finance/posting/index.js";
import { SourceFinanceNominalRepository } from "./modules/finance/nominals/source-repository.js";
import { SourceFinanceCurrencyRepository } from "./modules/finance/currencies/source-repository.js";
import { SourceFinanceJournalRepository } from "./modules/finance/journals/source-repository.js";
import { SourceTaxRepository } from "./modules/finance/taxes/source-repository.js";
import { SourceBudgetRepository } from "./modules/budget/source-repository.js";
import { SourceSubledgerRepository } from "./modules/finance/subledger/source-repository.js";
import { SourceCoaHierarchyRepository } from "./modules/finance/coa-hierarchy-repository.js";
import { SourceChartTemplateRepository } from "./modules/finance/templates/source-repository.js";
import { SourceReferenceMasterRepository } from "./modules/master-data/source-repository.js";
import { SourceProcurementRepository } from "./modules/procurement/source-repository.js";
import { SupplierProfileCrypto } from "./modules/procurement/supplier-profile-crypto.js";
import { SourceFiscalCalendarRepository } from "./modules/master-data/fiscal-calendars/source-repository.js";
import { SourceFinancePeriodRepository } from "./modules/finance/periods/source-repository.js";
import { SourceBankSelfApprovalRepository } from "./modules/security/bank-self-approval-repository.js";
import { SourceSecurityAdministrationRepository } from "./modules/security/source-administration-repository.js";
import { SourceHrRepository } from "./modules/hr/source-repository.js";
import { createHrFoundationReadiness } from "./modules/hr/readiness.js";

const config = loadConfig();
const logger = createLogger();
const metrics = createMetrics();
const pool = createDatabasePool(config.databaseUrl);
const redis = new Redis(config.redisUrl, { maxRetriesPerRequest: null });
const objectStorage = new S3ObjectStorage({
  endpoint: config.s3Endpoint,
  region: config.s3Region,
  bucket: config.s3Bucket,
  accessKeyId: config.s3AccessKeyId,
  secretAccessKey: config.s3SecretAccessKey,
  forcePathStyle: config.s3ForcePathStyle,
});
if (config.databaseAutoMigrate) await migrateSourceSchema(pool);
const authRepository = new SourceTenantAuthenticationRepository(pool);
const securityRepository = new SourceSecurityAdministrationRepository(
  pool,
  config.authLoginDirectorySecret,
  readCredentialEmailConfig(),
);
const securityPolicyAuthority = new CachedTenantSecurityPolicyAuthority(securityRepository);
const authService = await TenantAuthenticationService.create({
  repository: authRepository,
  throttleStore: new RedisLoginThrottleStore(redis),
  throttleSecret: config.authThrottleSecret,
  loginDirectorySecret: config.authLoginDirectorySecret,
  securityPolicyAuthority,
});
const tenantSelectionService = new TenantSelectionService(
  new RedisTenantSelectionStore(redis),
  config.authLoginDirectorySecret,
);
const passwordChangeService = new PasswordChangeService(
  new RedisPasswordChangeTicketStore(redis),
  config.authSessionSecret,
  undefined,
  undefined,
  securityPolicyAuthority,
);
const sessionService = new TenantSessionService(
  new RedisTenantSessionStore(redis),
  config.authSessionSecret,
  {
    idleTimeoutMs: config.authSessionIdleMs,
    absoluteTimeoutMs: config.authSessionAbsoluteMs,
  },
  authRepository,
  undefined,
  securityRepository,
  securityPolicyAuthority,
);
let draining = false;
const app = createApp({
  config,
  logger,
  metrics,
  authService,
  companyClock: new SourceCompanyClock(pool),
  assistantConversations: new SourceAssistantConversationRepository(pool),
  assistantActions: new SourceAssistantActionRepository(pool),
  // Logged per call: outcome, HTTP status, latency and model only (no prompts, replies or key).
  assistantAi: createGeminiAssistant({
    apiKey: config.geminiApiKey,
    model: config.geminiModel,
    log: (event) =>
      event.outcome === "ok" ? logger.debug(event, "Gemini call") : logger.warn(event, "Gemini call failed"),
  }),
  assistantRateLimiter: createAssistantRateLimiter(
    new RedisLoginThrottleStore(redis, "nexora:assistant:rate:v1"),
    config.authThrottleSecret,
  ),
  registrationService: new OrganisationRegistrationService(
    pool,
    new RedisLoginThrottleStore(redis, "nexora:auth:registration:v1"),
    config.authThrottleSecret,
    config.authLoginDirectorySecret,
  ),
  tenantSelectionService,
  passwordChangeService,
  passwordRecoveryService: new PasswordRecoveryService(
    pool,
    new RedisLoginThrottleStore(redis, "nexora:auth:password-recovery:v1"),
    config.authThrottleSecret,
    config.authLoginDirectorySecret,
    readPasswordRecoveryConfig(),
    securityPolicyAuthority,
  ),
  sessionService,
  sessionCompanies: authRepository,
  securityRepository,
  invalidateSecurityPolicy: (tenantId) => securityPolicyAuthority.invalidate(tenantId),
  bankingRepository: new SourceBankingRepository(
    pool,
    new BankingIdentifierCrypto(config.bankingDataEncryptionKey, config.bankingDataEncryptionKeyVersion),
  ),
  bankingPaymentRepository: new SourceBankPaymentRepository(pool, new FinancePostingService()),
  bankingReceiptRepository: new SourceBankReceiptRepository(pool, new FinancePostingService()),
  bankingTransferRepository: new SourceBankTransferRepository(pool, new FinancePostingService()),
  bankingStatementRepository: new SourceBankStatementImportRepository(pool),
  bankingStatementStorage: objectStorage,
  bankingReconciliationRepository: new SourceBankReconciliationRepository(pool),
  bankingReconciliationAdjustmentRepository: new SourceBankReconciliationAdjustmentRepository(
    pool,
    new FinancePostingService(),
  ),
  bankingRevaluationRepository: new SourceBankRevaluationRepository(pool, new FinancePostingService()),
  financeNominalRepository: new SourceFinanceNominalRepository(pool),
  financeCurrencyRepository: new SourceFinanceCurrencyRepository(pool),
  financeJournalRepository: new SourceFinanceJournalRepository(pool, new FinancePostingService()),
  subledgerRepository: new SourceSubledgerRepository(
    pool,
    undefined,
    new SupplierProfileCrypto(config.bankingDataEncryptionKey, config.bankingDataEncryptionKeyVersion),
  ),
  taxRepository: new SourceTaxRepository(pool),
  budgetRepository: new SourceBudgetRepository(pool),
  financeHierarchyRepository: new SourceCoaHierarchyRepository(pool),
  fiscalCalendarRepository: new SourceFiscalCalendarRepository(pool),
  financePeriodRepository: new SourceFinancePeriodRepository(pool),
  chartTemplateRepository: new SourceChartTemplateRepository(pool),
  businessSetupRepository: new SourceChartTemplateRepository(pool),
  referenceMasterRepository: new SourceReferenceMasterRepository(pool),
  procurementRepository: new SourceProcurementRepository(
    pool,
    new SupplierProfileCrypto(config.bankingDataEncryptionKey, config.bankingDataEncryptionKeyVersion),
  ),
  inventoryRepository: new SourceInventoryRepository(pool, objectStorage),
  stockRepository: new SourceStockRepository(pool),
  salesRepository: new SourceSalesRepository(pool),
  manufacturingRepository: new SourceManufacturingRepository(pool),
  fixedAssetsService: new FixedAssetsService(pool, objectStorage),
  fleetRepository: new SourceFleetRepository(pool),
  bankSelfApprovalRepository: new SourceBankSelfApprovalRepository(pool),
  hrRepository: new SourceHrRepository(pool, "production", objectStorage),
  readiness: {
    organisation_registration: async () => {
      const result = await pool.query<{ available: boolean }>(
        `select has_function_privilege(current_user,
                   to_regprocedure('public.register_organisation_login_identifiers(text,text,text,text,text,text)'), 'EXECUTE')
                and exists (select 1 from nexora_schema_migration where module_name='platform' and version=13
                            and name='organisation_field')
                and has_function_privilege(current_user,
                    to_regprocedure('public.register_linked_organisation_password(text,text,text,text,text,text,text,text,text,bigint)'),
                    'EXECUTE')
                and has_function_privilege(current_user, to_regprocedure('public.registration_email_exists(text)'), 'EXECUTE')
                as available`,
      );
      if (!result.rows[0]?.available) throw new Error("Organisation registration migration is required");
    },
    customer_profiles: async () => {
      const result = await pool.query<{ available: boolean }>(
        "select to_regclass('public.sales_customer_profile') is not null and exists(select 1 from nexora_schema_migration where module_name='sales' and version=5 and name='customer_profiles') as available",
      );
      if (!result.rows[0]?.available) throw new Error("Customer profile migration is required");
    },
    operational_integration: async () => {
      const result = await pool.query<{ available: boolean }>(
        "select to_regclass('public.inventory_stock_entry') is not null and to_regclass('public.sales_document') is not null and exists(select 1 from nexora_schema_migration where module_name='inventory' and version=5 and name='purchase_receipt_accrual') and exists(select 1 from nexora_schema_migration where module_name='sales' and version=4 and name='compensation_and_tax') and exists(select 1 from nexora_schema_migration where module_name='sales' and version=7) and exists(select 1 from nexora_schema_migration where module_name='security' and version=29 and name='persistent_sales_permissions') as available",
      );
      if (!result.rows[0]?.available) throw new Error("Operational stock and Sales migrations are required");
    },
    party_financial_configuration: async () => {
      const result = await pool.query<{ available: boolean }>(
        "select to_regclass('public.finance_party_configuration') is not null and to_regprocedure('public.finance_due_installments(jsonb,date,numeric,numeric)') is not null and exists(select 1 from information_schema.columns where table_schema='public' and table_name='finance_subledger_item' and column_name='due_schedule') and exists(select 1 from nexora_schema_migration where module_name='finance' and version=43 and name='party_financial_configuration') as available",
      );
      if (!result.rows[0]?.available) throw new Error("Party financial configuration migration 0043 is required");
    },
    canonical_business_parties: async () => {
      const result = await pool.query<{ available: boolean }>(
        "select exists(select 1 from nexora_schema_migration where module_name='procurement' and version=8 and name='canonical_business_parties') and exists(select 1 from nexora_schema_migration where module_name='procurement' and version=9) as available",
      );
      if (!result.rows[0]?.available) throw new Error("Canonical business party migration 0008 is required");
    },
    journal_currency: async () => {
      const result = await pool.query<{available: boolean}>(
        "select exists(select 1 from nexora_schema_migration where module_name='finance' and version=49 and name='manual_journal_transaction_currency') as available",
      );
      if (!result.rows[0]?.available) throw new Error("Journal transaction currency migration 0049 is required");
    },
    accounting_integrity: async () => {
      const result = await pool.query<{ available: boolean }>(
        "select exists(select 1 from nexora_schema_migration where module_name='finance' and version=42 and name='accounting_integrity_guards') as available",
      );
      if (!result.rows[0]?.available) throw new Error("Accounting integrity migration 0042 is required");
    },
    budget_management: async () => {
      const result = await pool.query<{ available: boolean }>(
        "select to_regclass('public.budget_commitment_event') is not null and exists(select 1 from nexora_schema_migration where module_name='budget' and version=4) and exists(select 1 from nexora_schema_migration where module_name='security' and version=24) as available",
      );
      if (!result.rows[0]?.available) throw new Error("Budget management migrations are required");
    },
    fixed_assets: async () => {
      const result = await pool.query<{ available: boolean }>(
        "select to_regclass('public.fixed_asset_record') is not null and to_regclass('public.fixed_asset_attachment') is not null and to_regclass('public.fixed_asset_company_policy') is not null and to_regclass('public.fixed_asset_staged_document') is not null and to_regclass('public.fixed_asset_zero_accrual_observation') is not null and exists(select 1 from nexora_schema_migration where module_name='fixed_assets' and version=8 and name='draft_deletion') and exists(select 1 from nexora_schema_migration where module_name='fixed_assets' and version=9 and name='unpaid_draft_assets') and exists(select 1 from nexora_schema_migration where module_name='finance' and version=39) and exists(select 1 from nexora_schema_migration where module_name='security' and version=23) as available",
      );
      if (!result.rows[0]?.available) throw new Error("Fixed Assets migrations are required");
    },
    multi_currency_accounting: async () => {
      const result = await pool.query<{ available: boolean }>(
        `select to_regclass('public.finance_subledger_item_event') is not null and to_regclass('public.finance_subledger_operation') is not null and exists(select 1 from nexora_schema_migration where module_name='finance' and version=48) and exists(select 1 from nexora_schema_migration where module_name='inventory' and version=10) and exists(select 1 from nexora_schema_migration where module_name='security' and version=21) as available`,
      );
      if (!result.rows[0]?.available) throw new Error("Multi-currency subledger migrations are required");
      const taxes = await pool.query<{ available: boolean }>(
        "select to_regclass('public.finance_tax_application') is not null and to_regclass('public.finance_tax_configuration_revision') is not null and to_regclass('public.finance_tax_region') is not null and exists(select 1 from nexora_schema_migration where module_name='finance' and version=41) and exists(select 1 from nexora_schema_migration where module_name='security' and version=22) and exists(select 1 from nexora_schema_migration where module_name='hr' and version=152) as available",
      );
      if (!taxes.rows[0]?.available) throw new Error("Unified tax management migrations are required");
    },
    inventory_foundation: async () => {
      const result = await pool.query<{ available: boolean }>(
        "select to_regclass('public.inventory_product') is not null and to_regclass('public.inventory_warehouse') is not null and to_regclass('public.inventory_transfer') is not null and to_regclass('public.inventory_transfer_line') is not null and to_regclass('public.inventory_operation_change') is not null and exists(select 1 from nexora_schema_migration where module_name='inventory' and version=10) as available",
      );
      if (!result.rows[0]?.available) throw new Error("Inventory product migrations are required");
    },
    posted_stock_ledger: async () => {
      const result = await pool.query<{ available: boolean }>(
        "select to_regclass('public.inventory_stock_entry') is not null and to_regclass('public.inventory_stock_operation') is not null and to_regprocedure('public.check_stock_posting()') is not null and exists(select 1 from nexora_schema_migration where module_name='inventory' and version=10) and exists(select 1 from nexora_schema_migration where module_name='security' and version=30) as available",
      );
      if (!result.rows[0]?.available) throw new Error("Posted stock ledger migrations are required");
    },
    manufacturing_foundation: async () => {
      const result = await pool.query<{ available: boolean }>(
        `select to_regclass('public.manufacturing_bom') is not null
            and to_regclass('public.manufacturing_plan') is not null
            and to_regclass('public.manufacturing_order') is not null
            and to_regclass('public.manufacturing_change') is not null
            and exists(select 1 from nexora_schema_migration where module_name='manufacturing' and version=6)
            and exists(select 1 from nexora_schema_migration where module_name='security' and version=27 and name='manufacturing_permissions')
            as available`,
      );
      if (!result.rows[0]?.available) throw new Error("Manufacturing migrations are required");
    },
    fleet_foundation: async () => {
      const result = await pool.query<{ available: boolean }>(
        "select to_regclass('public.fleet_vehicle') is not null and to_regclass('public.fleet_driver') is not null and to_regclass('public.fleet_fuel_entry') is not null and to_regclass('public.fleet_maintenance_entry') is not null and exists(select 1 from nexora_schema_migration where module_name='fleet' and version=2) and exists(select 1 from nexora_schema_migration where module_name='security' and version=25) as available",
      );
      if (!result.rows[0]?.available) throw new Error("Fleet migrations are required");
    },
    master_data_foundation: async () => {
      const result = await pool.query<{ available: boolean }>(
        `select to_regclass('public.erp_project') is not null
          and to_regclass('public.erp_location') is not null
          and to_regclass('public.erp_reference_master_event') is not null
          and exists(select 1 from nexora_schema_migration where module_name='master_data' and version=2) as available`,
      );
      if (!result.rows[0]?.available) throw new Error("Shared reference master migrations are required");
    },
    service: async () => {
      if (draining) throw new Error("service is draining");
    },
    database: () => checkDatabase(pool),
    redis: async () => {
      await redis.ping();
    },
    object_storage: () => objectStorage.checkReady(),
    hr_foundation: createHrFoundationReadiness(pool),
    banking_foundation: createBankingFoundationReadiness(pool),
  },
});
const server = createServer(app);
server.requestTimeout = 30_000;
server.headersTimeout = 35_000;
server.keepAliveTimeout = 5_000;

server.once("error", (error) => {
  logger.fatal({ error }, "API server failed");
  process.exitCode = 1;
});
server.listen(config.port, config.host, () => logger.info({ host: config.host, port: config.port }, "API listening"));

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  draining = true;
  logger.info({ signal }, "API shutdown started");
  const force = setTimeout(() => process.exit(1), 15_000).unref();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  objectStorage.close();
  await Promise.allSettled([redis.quit(), pool.end()]);
  clearTimeout(force);
}

process.once("SIGTERM", () => void shutdown("SIGTERM"));
process.once("SIGINT", () => void shutdown("SIGINT"));
