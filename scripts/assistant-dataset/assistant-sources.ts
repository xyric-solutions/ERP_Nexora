import { loadConfig } from "../../server/api/src/config.js";
import type { AssistantSources } from "../../server/api/src/modules/assistant/service.js";
import { SourceSalesRepository } from "../../server/api/src/modules/sales/source-repository.js";
import { SourceBankingRepository } from "../../server/api/src/modules/banking/source-repository.js";
import { BankingIdentifierCrypto } from "../../server/api/src/modules/banking/crypto.js";
import { SourceHrRepository } from "../../server/api/src/modules/hr/source-repository.js";
import { SourceFinanceCurrencyRepository } from "../../server/api/src/modules/finance/currencies/source-repository.js";
import { SourceFiscalCalendarRepository } from "../../server/api/src/modules/master-data/fiscal-calendars/source-repository.js";
import { SubledgerReports } from "../../server/api/src/modules/finance/subledger/reports.js";
import { ConnectedReports } from "../../server/api/src/modules/finance/subledger/connected-reports.js";
import { FixedAssetsService } from "../../server/api/src/modules/fixed-assets/service.js";
import { BudgetReporting } from "../../server/api/src/modules/budget/reporting.js";
import { SourceBudgetRepository } from "../../server/api/src/modules/budget/source-repository.js";
import { SourceBankPaymentRepository } from "../../server/api/src/modules/banking/payments/source-repository.js";
import { SourceBankReceiptRepository } from "../../server/api/src/modules/banking/receipts/source-repository.js";
import { SourceBankTransferRepository } from "../../server/api/src/modules/banking/transfers/source-repository.js";
import { SourceBankRevaluationRepository } from "../../server/api/src/modules/banking/revaluations/source-repository.js";
import { SourceBankStatementImportRepository } from "../../server/api/src/modules/banking/statements/source-repository.js";
import { SourceBankReconciliationRepository } from "../../server/api/src/modules/banking/reconciliations/source-repository.js";
import { FinancePostingService } from "../../server/api/src/modules/finance/posting/index.js";
import { SourceFinanceNominalRepository } from "../../server/api/src/modules/finance/nominals/source-repository.js";
import { SourceFinanceJournalRepository } from "../../server/api/src/modules/finance/journals/source-repository.js";
import { SourceTaxRepository } from "../../server/api/src/modules/finance/taxes/source-repository.js";
import { SourceReferenceMasterRepository } from "../../server/api/src/modules/master-data/source-repository.js";
import { SourceManufacturingRepository } from "../../server/api/src/modules/manufacturing/source-repository.js";
import { SourceFleetRepository } from "../../server/api/src/modules/fleet/source-repository.js";
import { SourceCompanyClock } from "../../server/api/src/modules/shared/company-clock.js";
import { createGeminiAssistant } from "../../server/api/src/modules/assistant/gemini/index.js";
import { SourceSecurityAdministrationRepository } from "../../server/api/src/modules/security/source-administration-repository.js";
import { SourceTenantAuthenticationRepository } from "../../server/api/src/modules/auth/source-repository.js";
import { readCredentialEmailConfig } from "@nexora/db";
import { pool } from "./guard.js";
import { createRepositories } from "./masters.js";

/**
 * Every assistant source, built from the real repositories the way server.ts builds them.
 * With `ai`, questions outside the rule-based grammar go to Gemini (GEMINI_API_KEY from .env).
 */
export function assistantSources(options: { ai?: boolean } = {}): AssistantSources {
  const repos = createRepositories();
  const config = loadConfig();
  const assets = new FixedAssetsService(pool);
  const budget = new SourceBudgetRepository(pool);
  return {
    sales: new SourceSalesRepository(pool),
    purchases: repos.procurement,
    inventory: repos.inventory,
    stock: repos.stock,
    banking: new SourceBankingRepository(
      pool,
      new BankingIdentifierCrypto(config.bankingDataEncryptionKey, config.bankingDataEncryptionKeyVersion),
    ),
    payments: new SourceBankPaymentRepository(pool, new FinancePostingService()),
    receipts: new SourceBankReceiptRepository(pool, new FinancePostingService()),
    bankTransfers: new SourceBankTransferRepository(pool, new FinancePostingService()),
    bankRevaluations: new SourceBankRevaluationRepository(pool, new FinancePostingService()),
    bankReconciliations: new SourceBankReconciliationRepository(pool),
    bankStatements: new SourceBankStatementImportRepository(pool),
    people: new SourceHrRepository(pool),
    subledger: repos.subledger,
    manufacturing: new SourceManufacturingRepository(pool),
    fleet: new SourceFleetRepository(pool),
    assets,
    assetReports: assets.reports,
    budget,
    budgetReports: new BudgetReporting(budget),
    financeReports: new SubledgerReports(repos.subledger),
    connectedReports: new ConnectedReports(repos.subledger),
    calendars: new SourceFiscalCalendarRepository(pool),
    currencies: new SourceFinanceCurrencyRepository(pool),
    tax: new SourceTaxRepository(pool),
    journals: new SourceFinanceJournalRepository(pool, new FinancePostingService()),
    nominals: new SourceFinanceNominalRepository(pool),
    masters: new SourceReferenceMasterRepository(pool),
    clock: new SourceCompanyClock(pool),
    // Phase MD: read-only Security and the user's companies, as the API passes them.
    security: new SourceSecurityAdministrationRepository(pool, config.authLoginDirectorySecret, readCredentialEmailConfig()),
    companies: new SourceTenantAuthenticationRepository(pool),
    ...(options.ai ? { ai: geminiFromEnv() } : {}),
  };
}

function geminiFromEnv() {
  try {
    process.loadEnvFile(new URL("../../.env", import.meta.url));
  } catch {
    // The key may already be in the environment.
  }
  const ai = createGeminiAssistant({
    apiKey: process.env.GEMINI_API_KEY ?? null,
    model: process.env.GEMINI_MODEL || "gemini-3.5-flash-lite",
  });
  if (!ai) throw new Error("--ai needs GEMINI_API_KEY in .env or the environment.");
  return ai;
}
