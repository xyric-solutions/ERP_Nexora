import { createInventoryRouter, type InventoryRepository } from "./modules/inventory/router.js";
import { createStockRouter, type StockRepository } from "./modules/inventory/stock-router.js";
import { createSalesRouter, type SalesRepository } from "./modules/sales/router.js";
import { createAssistantRouter } from "./modules/assistant/router.js";
import type { AssistantRateLimiter } from "./modules/assistant/rate-limit.js";
import type { SourceAssistantConversationRepository } from "./modules/assistant/conversations.js";
import type { AssistantAi } from "./modules/assistant/records.js";
import type { SourceAssistantActionRepository } from "./modules/assistant/actions/store.js";
import type { SourceCompanyClock } from "./modules/shared/company-clock.js";
import { BudgetReporting } from "./modules/budget/reporting.js";
import { BudgetService } from "./modules/budget/service.js";
import { SubledgerReports } from "./modules/finance/subledger/reports.js";
import { ConnectedReports } from "./modules/finance/subledger/connected-reports.js";
import { createManufacturingRouter, type ManufacturingRepository } from "./modules/manufacturing/router.js";
import { createFleetRouter, type FleetRepository } from "./modules/fleet/router.js";
import { createHash, timingSafeEqual } from "node:crypto";

import cors from "cors";
import express, { type Express } from "express";
import helmet from "helmet";
import type { Logger } from "pino";

import type { HealthStatus } from "@nexora/contracts";
import { buildOpenApiDocument } from "@nexora/contracts/openapi";
import type { Metrics } from "@nexora/observability";

import type { ApiConfig } from "./config.js";
import { errorHandler, notFound } from "./http/errors.js";
import { requestContext } from "./http/request-context.js";
import { requestLogging } from "./http/request-logging.js";
import {
  createActiveCompanyGuard,
  createTenantAuthRouter,
  type SessionCompanyApiService,
  type TenantAuthApiService,
  type TenantAuthRouterDependencies,
  type PasswordChangeApiService,
  type TenantSelectionApiService,
  type TenantSessionApiService,
} from "./modules/auth/tenant-router.js";
import { createAdministrationCatalogueRouter, createAdministrationRouter } from "./modules/administration/router.js";
import type { AdministrationCredentialMailer, AdministrationRepository } from "./modules/administration/repository.js";
import { createJobsRouter, type JobPublisher } from "./modules/jobs/router.js";
import {
  createBankingRouter,
  type BankingPaymentRepository,
  type BankingReceiptRepository,
  type BankingTransferRepository,
  type BankingRepository,
} from "./modules/banking/router.js";
import type { BankReconciliationAdjustmentRepository } from "./modules/banking/reconciliations/adjustment-service.js";
import type { BankingReconciliationRepository } from "./modules/banking/reconciliations/service.js";
import type { BankingRevaluationRepository } from "./modules/banking/revaluations/service.js";
import type { BankingStatementStorage } from "./modules/banking/statement-reconciliation-router.js";
import type { BankingStatementImportRepository } from "./modules/banking/statements/service.js";
import { createHrRouter } from "./modules/hr/router.js";
import {
  createFinanceRouter,
  type FinanceCurrencyRepository,
  type FinanceJournalRepository,
  type FinanceNominalRepository,
} from "./modules/finance/router.js";
import { createCompanyCurrencyRouter } from "./modules/finance/currencies/company-router.js";
import { createTaxRouter } from "./modules/finance/taxes/router.js";
import { createBudgetRouter } from "./modules/budget/router.js";
import type { SourceBudgetRepository } from "./modules/budget/source-repository.js";
import type { SourceTaxRepository } from "./modules/finance/taxes/source-repository.js";
import { createSubledgerRouter } from "./modules/finance/subledger/router.js";
import type { SourceSubledgerRepository } from "./modules/finance/subledger/source-repository.js";
import { createChartTemplateRouter } from "./modules/finance/templates/router.js";
import {
  createBusinessSetupRouter,
  type BusinessSetupRepository,
} from "./modules/finance/templates/business-setup-router.js";
import type { ChartTemplateRepository } from "./modules/finance/templates/service.js";
import { createReferenceMasterRouter } from "./modules/master-data/router.js";
import { createProcurementRouter, type ProcurementRepository } from "./modules/procurement/router.js";
import { createFixedAssetsRouter } from "./modules/fixed-assets/router.js";
import type { FixedAssetsService } from "./modules/fixed-assets/service.js";
import {
  createFiscalCalendarRouter,
  type FiscalCalendarApiRepository,
  type FinancePeriodApiRepository,
} from "./modules/master-data/fiscal-calendars/router.js";
import type { ReferenceMasterRepository } from "./modules/master-data/service.js";
import type { SourceHrRepository } from "./modules/hr/source-repository.js";
import { createSecurityRouter } from "./modules/security/router.js";
import type { SecurityAdministrationApiRepository } from "./modules/security/router.js";
import {
  createBankSelfApprovalRouter,
  type BankSelfApprovalRepository,
} from "./modules/security/bank-self-approval-router.js";

export interface AppDependencies {
  config: Pick<ApiConfig, "allowedOrigins"> &
    Partial<Pick<ApiConfig, "nodeEnv" | "trustProxyHops" | "metricsBearerToken">>;
  logger: Logger;
  metrics: Metrics;
  authService?: TenantAuthApiService;
  assistantRateLimiter?: AssistantRateLimiter;
  assistantConversations?: SourceAssistantConversationRepository;
  /** Gemini understanding for questions outside the rule-based grammar (only with GEMINI_API_KEY). */
  assistantAi?: AssistantAi | undefined;
  /** Pending create/change requests; with it the assistant can create and change records it supports. */
  assistantActions?: SourceAssistantActionRepository;
  /** Each company's calendar in its own time zone, for the assistant's dates. */
  companyClock?: Pick<SourceCompanyClock, "read">;
  registrationService?: TenantAuthRouterDependencies["registration"];
  tenantSelectionService?: TenantSelectionApiService;
  passwordChangeService?: PasswordChangeApiService;
  passwordRecoveryService?: TenantAuthRouterDependencies["passwordRecovery"];
  sessionService?: TenantSessionApiService;
  /** Lists the companies a user can choose after sign-in. */
  sessionCompanies?: SessionCompanyApiService;
  securityRepository?: SecurityAdministrationApiRepository;
  /**
   * Administration persistence (plan Phase 2, not built yet). Without it only `GET /api/v1/admin/modules` is
   * mounted; with it the full `/api/v1/admin` API is.
   */
  administrationRepository?: AdministrationRepository;
  administrationMailer?: AdministrationCredentialMailer;
  invalidateSecurityPolicy?: (tenantId: string) => void;
  bankingRepository?: BankingRepository;
  bankingPaymentRepository?: BankingPaymentRepository;
  bankingReceiptRepository?: BankingReceiptRepository;
  bankingTransferRepository?: BankingTransferRepository;
  bankingStatementRepository?: BankingStatementImportRepository;
  bankingStatementStorage?: BankingStatementStorage;
  bankingReconciliationRepository?: BankingReconciliationRepository;
  bankingReconciliationAdjustmentRepository?: BankReconciliationAdjustmentRepository;
  bankingRevaluationRepository?: BankingRevaluationRepository;
  financeNominalRepository?: FinanceNominalRepository;
  financeCurrencyRepository?: FinanceCurrencyRepository;
  financeJournalRepository?: FinanceJournalRepository;
  subledgerRepository?: SourceSubledgerRepository;
  taxRepository?: SourceTaxRepository;
  budgetRepository?: SourceBudgetRepository;
  financeHierarchyRepository?: import("./modules/finance/coa-hierarchy-repository.js").SourceCoaHierarchyRepository;
  chartTemplateRepository?: ChartTemplateRepository;
  businessSetupRepository?: BusinessSetupRepository;
  referenceMasterRepository?: ReferenceMasterRepository;
  procurementRepository?: ProcurementRepository;
  fixedAssetsService?: FixedAssetsService;
  inventoryRepository?: InventoryRepository;
  stockRepository?: StockRepository;
  salesRepository?: SalesRepository;
  manufacturingRepository?: ManufacturingRepository;
  fleetRepository?: FleetRepository;
  fiscalCalendarRepository?: FiscalCalendarApiRepository;
  financePeriodRepository?: FinancePeriodApiRepository;
  bankSelfApprovalRepository?: BankSelfApprovalRepository;
  hrRepository?: Pick<
    SourceHrRepository,
    | "listCompanies"
    | "listOrganizationUnits"
    | "createOrganizationUnit"
    | "updateOrganizationUnit"
    | "changeOrganizationUnitStatus"
    | "deleteOrganizationUnit"
    | "listEmployees"
    | "getDashboard"
    | "assistantHeadcount"
    | "assistantMovers"
    | "assistantPayrollTotals"
    | "getFinancePayrollDashboard"
    | "getPositionsOrganization"
    | "listManpowerRequisitions"
    | "createManpowerRequisition"
    | "submitManpowerRequisition"
    | "decideManpowerRequisition"
    | "listJobOpenings"
    | "createJobOpening"
    | "changeJobOpeningState"
    | "listInterviewPanel"
    | "getInterviewWorkspace"
    | "performInterviewAction"
    | "getOfferEmployeeWorkspace"
    | "createOfferEmployee"
    | "listLeaveTypes"
    | "createLeaveType"
    | "updateLeavePolicy"
    | "changeLeaveTypeStatus"
    | "listLeaveBalances"
    | "leaveLedger"
    | "postLeaveBalance"
    | "leaveContext"
    | "listLeaveRequests"
    | "getLeaveRequest"
    | "createLeaveRequest"
    | "actOnLeaveRequest"
    | "getPayrollLocalization"
    | "createPayrollLocalization"
    | "decidePayrollLocalization"
    | "getOvertimeMoneyWorkspace"
    | "createOvertimeMoney"
    | "decideOvertimeMoney"
    | "getPayrollPaymentWorkspace"
    | "actOnPayrollPayment"
    | "getPayslipWorkspace"
    | "getPayslipDetail"
    | "releasePayslips"
    | "getLearning"
    | "actOnLearning"
    | "getLearningCertificate"
    | "getPersonalCorrections"
    | "createPersonalCorrection"
    | "actOnPersonalCorrection"
    | "getReportGovernance"
    | "actOnReportGovernance"
    | "getSelfAttendance"
    | "createSelfAttendancePunch"
    | "saveSelfAttendanceDay"
    | "getEmployeeAttendanceRecords"
    | "getSelfLeaveContext"
    | "getSelfLeaveRequest"
    | "createSelfLeaveRequest"
    | "actOnSelfLeaveRequest"
    | "getSelfService"
    | "getSelfServicePayslip"
    | "getSettlementBenefits"
    | "actOnSettlementBenefit"
    | "getSettlementEntitlements"
    | "actOnSettlementEntitlement"
    | "getPolicyUpgrades"
    | "actOnPolicyUpgrade"
    | "getLifecycleCaseWorkspace"
    | "actOnLifecycleCase"
    | "getPerformanceInbox"
    | "getPerformanceParticipation"
    | "actOnPerformanceParticipation"
    | "getPerformanceWorkspace"
    | "actOnPerformance"
    | "getPayrollJournalWorkspace"
    | "actOnPayrollJournal"
    | "getPayrollRunComparison"
    | "getPayrollRunWorkspace"
    | "actOnPayrollRun"
    | "getPayrollWorkspace"
    | "getPayrollOptions"
    | "createPayrollRecord"
    | "actOnPayrollRecord"
    | "revisePayrollLoan"
    | "listOvertime"
    | "overtimeContext"
    | "getOvertime"
    | "createOvertimeRule"
    | "createOvertime"
    | "actOnOvertime"
    | "replaceOvertime"
    | "periodWorkspace"
    | "payrollInputs"
    | "actOnPeriod"
    | "listCorrections"
    | "getCorrectionContext"
    | "getCorrection"
    | "createCorrection"
    | "updateCorrection"
    | "actOnCorrection"
    | "listMonthlyAttendance"
    | "listDailyAttendance"
    | "getShiftAllocationContext"
    | "listShiftAllocations"
    | "getShiftAllocation"
    | "resolveEmployeeShift"
    | "createShiftAllocation"
    | "closeShiftAllocation"
    | "getShiftContext"
    | "listShifts"
    | "getShift"
    | "createShift"
    | "updateShift"
    | "changeShiftStatus"
    | "getOfferContext"
    | "listOffers"
    | "getOffer"
    | "createOffer"
    | "updateOffer"
    | "performOfferAction"
    | "listApplications"
    | "createApplication"
    | "changeApplicationStage"
    | "listCandidates"
    | "createCandidate"
    | "changeCandidateStatus"
    | "getEmployee"
    | "listEmployeeDrafts"
    | "getEmployeeDraft"
    | "listEmployeeDraftApprovals"
    | "getEmployeeDraftApproval"
    | "listMasters"
    | "createMaster"
    | "updateMaster"
    | "changeMasterStatus"
    | "deleteMaster"
    | "listJobGrades"
    | "listJobGradeCurrencies"
    | "listRequisitionProjects"
    | "employeeNumberPreview"
    | "previewRecordCode"
    | "updateManpowerRequisition"
    | "changeManpowerRequisitionState"
    | "deleteManpowerRequisition"
    | "updateJobOpening"
    | "deleteJobOpening"
    | "updateCandidate"
    | "deleteCandidate"
    | "changeEmployeeStatus"
    | "removeEmployee"
    | "withdrawEmployeeDraft"
    | "updateEmployeeContact"
    | "removeEmployeeContact"
    | "updateEmployeeEmergencyContact"
    | "removeEmployeeEmergencyContact"
    | "uploadEmployeeDocument"
    | "employeeDocumentContent"
    | "removeEmployeeDocument"
    | "listEmployeeEmploymentHistory"
    | "saveEmployeeEmploymentHistory"
    | "removeEmployeeEmploymentHistory"
    | "listRequisitionWorkLocations"
    | "listCostCentreNominals"
    | "createJobGrade"
    | "updateJobGrade"
    | "deleteJobGrade"
    | "createEmployeeDraft"
    | "assistantProposedSalary"
    | "updateEmployeeDraft"
    | "submitEmployeeDraft"
    | "decideEmployeeDraftApproval"
    | "createProfileDraftAssignment"
    | "listEmployeeContacts"
    | "createEmployeeContact"
    | "listEmployeeEmergencyContacts"
    | "createEmployeeEmergencyContact"
    | "listEmployeeDocuments"
    | "listEmployeeAssignments"
    | "listEmployeeStatusHistory"
    | "listEmployeeLifecycleEvents"
    | "listEmployeeProfileHistory"
    | "listEmploymentLifecyclePolicies"
    | "createEmploymentLifecyclePolicy"
    | "submitEmploymentLifecyclePolicy"
    | "approveEmploymentLifecyclePolicy"
    | "activateEmploymentLifecyclePolicy"
    | "updateEmploymentLifecyclePolicy"
    | "deleteEmploymentLifecyclePolicy"
    | "deactivateEmploymentLifecyclePolicy"
    | "createJob"
    | "listEmployeeHireRequests"
    | "getEmployeeHireRequest"
    | "createEmployeeHireRequest"
    | "decideEmployeeHireRequest"
    | "listEmployeeTransferRequests"
    | "getEmployeeTransferRequest"
    | "createEmployeeTransferRequest"
    | "decideEmployeeTransferRequest"
    | "listEmployeePromotionRequests"
    | "getEmployeePromotionRequest"
    | "createEmployeePromotionRequest"
    | "decideEmployeePromotionRequest"
    | "listEmployeeManagerChangeRequests"
    | "getEmployeeManagerChangeRequest"
    | "createEmployeeManagerChangeRequest"
    | "decideEmployeeManagerChangeRequest"
    | "listEmployeeWorkLocationChangeRequests"
    | "getEmployeeWorkLocationChangeRequest"
    | "createEmployeeWorkLocationChangeRequest"
    | "decideEmployeeWorkLocationChangeRequest"
    | "listEmployeeOrganizationPlacementChangeRequests"
    | "getEmployeeOrganizationPlacementChangeRequest"
    | "createEmployeeOrganizationPlacementChangeRequest"
    | "decideEmployeeOrganizationPlacementChangeRequest"
  >;
  jobPublisher?: JobPublisher;
  readiness: Record<string, () => Promise<void>>;
  version?: string;
}

function status(version: string, checks?: HealthStatus["checks"]): HealthStatus {
  return {
    status: "ok",
    service: "nexora-api",
    version,
    timestamp: new Date().toISOString(),
    ...(checks ? { checks } : {}),
  };
}

export function createApp(dependencies: AppDependencies): Express {
  const bankingRepositoryCount = [
    dependencies.bankingRepository,
    dependencies.bankingPaymentRepository,
    dependencies.bankingReceiptRepository,
  ].filter(Boolean).length;
  if (bankingRepositoryCount !== 0 && bankingRepositoryCount !== 3) {
    throw new Error("Banking account, payment, and receipt repositories must be configured together.");
  }
  const statementReconciliationDependencyCount = [
    dependencies.bankingStatementRepository,
    dependencies.bankingStatementStorage,
    dependencies.bankingReconciliationRepository,
    dependencies.bankingReconciliationAdjustmentRepository,
  ].filter(Boolean).length;
  if (statementReconciliationDependencyCount !== 0 && statementReconciliationDependencyCount !== 4) {
    throw new Error(
      "Statement import, storage, reconciliation, and adjustment repositories must be configured together.",
    );
  }
  if (statementReconciliationDependencyCount > 0 && bankingRepositoryCount !== 3) {
    throw new Error("Statement and reconciliation routes require the Banking API foundation.");
  }
  if (dependencies.bankingRevaluationRepository && bankingRepositoryCount !== 3) {
    throw new Error("Bank Revaluation routes require the Banking API foundation.");
  }
  const app = express();
  app.disable("x-powered-by");
  if (dependencies.config.trustProxyHops) app.set("trust proxy", dependencies.config.trustProxyHops);
  app.use(requestContext);
  app.use(helmet({ contentSecurityPolicy: false }));
  app.use(
    cors({
      credentials: true,
      origin(origin, callback) {
        callback(null, !origin || dependencies.config.allowedOrigins.has(origin));
      },
    }),
  );
  app.use("/api/v1/budget", express.json({ limit: "6mb", strict: true }));
  app.use(express.json({ limit: "1mb", strict: true }));
  app.use(requestLogging(dependencies.logger, dependencies.metrics));
  if (dependencies.sessionService)
    app.use(createActiveCompanyGuard(dependencies.sessionService, dependencies.config.nodeEnv === "production"));

  if (
    dependencies.fiscalCalendarRepository &&
    dependencies.financePeriodRepository &&
    dependencies.authService &&
    dependencies.sessionService
  ) {
    app.use(
      "/api/v1",
      createFiscalCalendarRouter({
        calendars: dependencies.fiscalCalendarRepository,
        periods: dependencies.financePeriodRepository,
        authentication: dependencies.authService,
        sessions: dependencies.sessionService,
        secureCookies: dependencies.config.nodeEnv === "production",
        allowedOrigins: dependencies.config.allowedOrigins,
      }),
    );
  }

  if (dependencies.financeNominalRepository && dependencies.authService && dependencies.sessionService) {
    app.use(
      "/api/v1/finance",
      createFinanceRouter({
        repository: dependencies.financeNominalRepository,
        ...(dependencies.financeCurrencyRepository ? { currencies: dependencies.financeCurrencyRepository } : {}),
        ...(dependencies.financeJournalRepository ? { journals: dependencies.financeJournalRepository } : {}),
        ...(dependencies.financeHierarchyRepository ? { hierarchy: dependencies.financeHierarchyRepository } : {}),
        authentication: dependencies.authService,
        sessions: dependencies.sessionService,
        secureCookies: dependencies.config.nodeEnv === "production",
        allowedOrigins: dependencies.config.allowedOrigins,
      }),
    );
  }

  if (dependencies.taxRepository && dependencies.authService && dependencies.sessionService) {
    app.use(
      "/api/v1/finance/taxes",
      createTaxRouter({
        repository: dependencies.taxRepository,
        authentication: dependencies.authService,
        sessions: dependencies.sessionService,
        secureCookies: dependencies.config.nodeEnv === "production",
        allowedOrigins: dependencies.config.allowedOrigins,
      }),
    );
  }

  if (dependencies.budgetRepository && dependencies.authService && dependencies.sessionService) {
    app.use(
      "/api/v1/budget",
      createBudgetRouter({
        repository: dependencies.budgetRepository,
        authentication: dependencies.authService,
        sessions: dependencies.sessionService,
        secureCookies: dependencies.config.nodeEnv === "production",
        allowedOrigins: dependencies.config.allowedOrigins,
      }),
    );
  }
  if (dependencies.subledgerRepository && dependencies.authService && dependencies.sessionService) {
    app.use(
      "/api/v1/finance/subledger",
      createSubledgerRouter({
        repository: dependencies.subledgerRepository,
        authentication: dependencies.authService,
        sessions: dependencies.sessionService,
        secureCookies: dependencies.config.nodeEnv === "production",
        allowedOrigins: dependencies.config.allowedOrigins,
      }),
    );
  }

  if (dependencies.financeCurrencyRepository && dependencies.authService && dependencies.sessionService) {
    app.use(
      "/api/v1",
      createCompanyCurrencyRouter({
        repository: dependencies.financeCurrencyRepository,
        authentication: dependencies.authService,
        sessions: dependencies.sessionService,
        secureCookies: dependencies.config.nodeEnv === "production",
        allowedOrigins: dependencies.config.allowedOrigins,
      }),
    );
  }

  if (dependencies.businessSetupRepository && dependencies.authService && dependencies.sessionService) {
    app.use(
      "/api/v1/finance/business_setup",
      createBusinessSetupRouter({
        repository: dependencies.businessSetupRepository,
        authentication: dependencies.authService,
        sessions: dependencies.sessionService,
        secureCookies: dependencies.config.nodeEnv === "production",
        allowedOrigins: dependencies.config.allowedOrigins,
      }),
    );
  }
  if (dependencies.chartTemplateRepository && dependencies.authService && dependencies.sessionService) {
    app.use(
      "/api/v1/finance/chart_templates",
      createChartTemplateRouter({
        repository: dependencies.chartTemplateRepository,
        authentication: dependencies.authService,
        sessions: dependencies.sessionService,
        secureCookies: dependencies.config.nodeEnv === "production",
        allowedOrigins: dependencies.config.allowedOrigins,
      }),
    );
  }
  if (dependencies.fixedAssetsService && dependencies.authService && dependencies.sessionService) {
    app.use(
      "/api/v1/assets",
      createFixedAssetsRouter({
        service: dependencies.fixedAssetsService,
        authentication: dependencies.authService,
        sessions: dependencies.sessionService,
        secureCookies: dependencies.config.nodeEnv === "production",
        allowedOrigins: dependencies.config.allowedOrigins,
      }),
    );
  }
  if (dependencies.procurementRepository && dependencies.authService && dependencies.sessionService) {
    app.use(
      "/api/v1/procurement",
      createProcurementRouter({
        repository: dependencies.procurementRepository,
        authentication: dependencies.authService,
        sessions: dependencies.sessionService,
        secureCookies: dependencies.config.nodeEnv === "production",
        allowedOrigins: dependencies.config.allowedOrigins,
      }),
    );
  }
  if (dependencies.authService && dependencies.sessionService) {
    app.use(
      "/api/v1/assistant",
      createAssistantRouter({
        sources: {
          sales: dependencies.salesRepository,
          purchases: dependencies.procurementRepository,
          inventory: dependencies.inventoryRepository,
          banking: dependencies.bankingRepository,
          payments: dependencies.bankingPaymentRepository,
          receipts: dependencies.bankingReceiptRepository,
          bankTransfers: dependencies.bankingTransferRepository,
          bankRevaluations: dependencies.bankingRevaluationRepository,
          bankReconciliations: dependencies.bankingReconciliationRepository,
          bankStatements: dependencies.bankingStatementRepository,
          subledger: dependencies.subledgerRepository,
          stock: dependencies.stockRepository,
          people: dependencies.hrRepository,
          manufacturing: dependencies.manufacturingRepository,
          fleet: dependencies.fleetRepository,
          assets: dependencies.fixedAssetsService,
          assetReports: dependencies.fixedAssetsService?.reports,
          budget: dependencies.budgetRepository,
          budgetReports: dependencies.budgetRepository && new BudgetReporting(dependencies.budgetRepository),
          financeReports: dependencies.subledgerRepository && new SubledgerReports(dependencies.subledgerRepository),
          // Phase MD: the live Reports pages, run as the pages run them (assistant-only wiring).
          connectedReports: dependencies.subledgerRepository && new ConnectedReports(dependencies.subledgerRepository),
          calendars: dependencies.fiscalCalendarRepository,
          currencies: dependencies.financeCurrencyRepository,
          tax: dependencies.taxRepository,
          journals: dependencies.financeJournalRepository,
          nominals: dependencies.financeNominalRepository,
          masters: dependencies.referenceMasterRepository,
          clock: dependencies.companyClock,
          // Phase MD: read-only Security and the user's companies (assistant-only wiring).
          security: dependencies.securityRepository,
          companies: dependencies.sessionCompanies,
          ai: dependencies.assistantAi,
        },
        authentication: dependencies.authService,
        sessions: dependencies.sessionService,
        secureCookies: dependencies.config.nodeEnv === "production",
        allowedOrigins: dependencies.config.allowedOrigins,
        rateLimiter: dependencies.assistantRateLimiter,
        conversations: dependencies.assistantConversations,
        actions: dependencies.assistantActions && {
          store: dependencies.assistantActions,
          sources: {
            customers: dependencies.subledgerRepository,
            suppliers: dependencies.procurementRepository,
            products: dependencies.inventoryRepository,
            payments: dependencies.bankingPaymentRepository,
            receipts: dependencies.bankingReceiptRepository,
            purchases: dependencies.procurementRepository,
            sales: dependencies.salesRepository,
            // Phase S (S2): posting a sales document through Finance and Stock.
            subledger: dependencies.subledgerRepository,
            stock: dependencies.stockRepository,
            journals: dependencies.financeJournalRepository,
            assets: dependencies.fixedAssetsService,
            people: dependencies.hrRepository,
            clock: dependencies.companyClock,
            tax: dependencies.taxRepository,
            masters: dependencies.referenceMasterRepository,
            fleet: dependencies.fleetRepository,
            warehouses: dependencies.inventoryRepository,
            // Phase M (M2): BOMs, production plans and manufacturing orders.
            manufacturing: dependencies.manufacturingRepository,
            transfers: dependencies.bankingTransferRepository,
            revaluations: dependencies.bankingRevaluationRepository,
            reconciliations: dependencies.bankingReconciliationRepository,
            adjustments: dependencies.bankingReconciliationAdjustmentRepository,
            statements: dependencies.bankingStatementRepository,
            bankAccounts: dependencies.bankingRepository,
            // Phase A (A4): the chart of accounts, currencies and exchange rates.
            nominals: dependencies.financeNominalRepository,
            hierarchy: dependencies.financeHierarchyRepository,
            currencies: dependencies.financeCurrencyRepository,
            // Phase A (A6): fiscal periods soft-closed, locked or reopened.
            calendars: dependencies.fiscalCalendarRepository,
            periods: dependencies.financePeriodRepository,
            security: dependencies.securityRepository,
            // Phase BU (BU2): budget versions submitted, approved or rejected through Budget's own service.
            budget: dependencies.budgetRepository && new BudgetService(dependencies.budgetRepository),
          },
        },
      }),
    );
  }
  if (dependencies.salesRepository && dependencies.authService && dependencies.sessionService) {
    app.use(
      "/api/v1/sales",
      createSalesRouter({
        repository: dependencies.salesRepository,
        authentication: dependencies.authService,
        sessions: dependencies.sessionService,
        secureCookies: dependencies.config.nodeEnv === "production",
        allowedOrigins: dependencies.config.allowedOrigins,
      }),
    );
  }
  if (dependencies.stockRepository && dependencies.authService && dependencies.sessionService) {
    app.use(
      "/api/v1/inventory/stock",
      createStockRouter({
        repository: dependencies.stockRepository,
        authentication: dependencies.authService,
        sessions: dependencies.sessionService,
        secureCookies: dependencies.config.nodeEnv === "production",
        allowedOrigins: dependencies.config.allowedOrigins,
      }),
    );
  }
  if (dependencies.inventoryRepository && dependencies.authService && dependencies.sessionService) {
    app.use(
      "/api/v1/inventory",
      createInventoryRouter({
        repository: dependencies.inventoryRepository,
        authentication: dependencies.authService,
        sessions: dependencies.sessionService,
        secureCookies: dependencies.config.nodeEnv === "production",
        allowedOrigins: dependencies.config.allowedOrigins,
      }),
    );
  }
  if (dependencies.manufacturingRepository && dependencies.authService && dependencies.sessionService) {
    app.use(
      "/api/v1/manufacturing",
      createManufacturingRouter({
        repository: dependencies.manufacturingRepository,
        authentication: dependencies.authService,
        sessions: dependencies.sessionService,
        secureCookies: dependencies.config.nodeEnv === "production",
        allowedOrigins: dependencies.config.allowedOrigins,
      }),
    );
  }
  if (dependencies.fleetRepository && dependencies.authService && dependencies.sessionService) {
    app.use(
      "/api/v1/fleet",
      createFleetRouter({
        repository: dependencies.fleetRepository,
        authentication: dependencies.authService,
        sessions: dependencies.sessionService,
        secureCookies: dependencies.config.nodeEnv === "production",
        allowedOrigins: dependencies.config.allowedOrigins,
      }),
    );
  }
  if (dependencies.referenceMasterRepository && dependencies.authService && dependencies.sessionService) {
    app.use(
      "/api/v1/master_data",
      createReferenceMasterRouter({
        repository: dependencies.referenceMasterRepository,
        authentication: dependencies.authService,
        sessions: dependencies.sessionService,
        secureCookies: dependencies.config.nodeEnv === "production",
        allowedOrigins: dependencies.config.allowedOrigins,
      }),
    );
  }
  if (dependencies.bankSelfApprovalRepository && dependencies.authService && dependencies.sessionService) {
    app.use(
      "/api/v1/security",
      createBankSelfApprovalRouter({
        repository: dependencies.bankSelfApprovalRepository,
        authentication: dependencies.authService,
        sessions: dependencies.sessionService,
        secureCookies: dependencies.config.nodeEnv === "production",
        allowedOrigins: dependencies.config.allowedOrigins,
      }),
    );
  }
  if (dependencies.securityRepository && dependencies.authService && dependencies.sessionService) {
    app.use(
      "/api/v1/security",
      createSecurityRouter({
        repository: dependencies.securityRepository,
        authentication: dependencies.authService,
        sessions: dependencies.sessionService,
        secureCookies: dependencies.config.nodeEnv === "production",
        allowedOrigins: dependencies.config.allowedOrigins,
        ...(dependencies.invalidateSecurityPolicy
          ? { invalidateSecurityPolicy: dependencies.invalidateSecurityPolicy }
          : {}),
      }),
    );
  }
  if (dependencies.authService && dependencies.sessionService) {
    const administration = {
      authentication: dependencies.authService,
      sessions: dependencies.sessionService,
      secureCookies: dependencies.config.nodeEnv === "production",
      allowedOrigins: dependencies.config.allowedOrigins,
    };
    app.use(
      "/api/v1/admin",
      dependencies.administrationRepository
        ? createAdministrationRouter({
            ...administration,
            repository: dependencies.administrationRepository,
            ...(dependencies.administrationMailer ? { mailer: dependencies.administrationMailer } : {}),
          })
        : createAdministrationCatalogueRouter(administration),
    );
  }
  if (dependencies.hrRepository && dependencies.authService && dependencies.sessionService) {
    app.use(
      "/api/v1/hr",
      createHrRouter({
        repository: dependencies.hrRepository,
        authentication: dependencies.authService,
        sessions: dependencies.sessionService,
        secureCookies: dependencies.config.nodeEnv === "production",
        allowedOrigins: dependencies.config.allowedOrigins,
      }),
    );
  }
  if (
    dependencies.bankingRepository &&
    dependencies.bankingPaymentRepository &&
    dependencies.bankingReceiptRepository &&
    dependencies.authService &&
    dependencies.sessionService
  ) {
    app.use(
      "/api/v1/banking",
      createBankingRouter({
        repository: dependencies.bankingRepository,
        paymentRepository: dependencies.bankingPaymentRepository,
        receiptRepository: dependencies.bankingReceiptRepository,
        ...(dependencies.bankingTransferRepository
          ? { transferRepository: dependencies.bankingTransferRepository }
          : {}),
        ...(dependencies.bankingStatementRepository &&
        dependencies.bankingStatementStorage &&
        dependencies.bankingReconciliationRepository &&
        dependencies.bankingReconciliationAdjustmentRepository
          ? {
              statementRepository: dependencies.bankingStatementRepository,
              statementStorage: dependencies.bankingStatementStorage,
              reconciliationRepository: dependencies.bankingReconciliationRepository,
              adjustmentRepository: dependencies.bankingReconciliationAdjustmentRepository,
            }
          : {}),
        ...(dependencies.bankingRevaluationRepository
          ? { revaluationRepository: dependencies.bankingRevaluationRepository }
          : {}),
        authentication: dependencies.authService,
        sessions: dependencies.sessionService,
        secureCookies: dependencies.config.nodeEnv === "production",
        allowedOrigins: dependencies.config.allowedOrigins,
      }),
    );
  }

  const version = dependencies.version ?? "0.1.0";
  app.get("/api/v1/health/live", (_req, res) => res.json(status(version)));
  app.get("/api/v1/health/ready", async (_req, res) => {
    const checks: Record<string, "ok" | "unavailable"> = {};
    await Promise.all(
      Object.entries(dependencies.readiness).map(async ([name, check]) => {
        try {
          await check();
          checks[name] = "ok";
        } catch {
          checks[name] = "unavailable";
        }
      }),
    );
    if (Object.values(checks).some((value) => value === "unavailable")) {
      res
        .status(503)
        .type("application/problem+json")
        .json({
          type: "https://nexora.example/problems/not-ready",
          title: "Service unavailable",
          status: 503,
          detail: "One or more required dependencies are unavailable.",
          instance: "/api/v1/health/ready",
          correlationId: res.getHeader("x-correlation-id"),
          code: "NOT_READY",
        });
      return;
    }
    res.json(status(version, checks));
  });
  app.get("/api/v1/openapi.json", (_req, res) => res.json(buildOpenApiDocument()));
  app.get("/metrics", async (req, res) => {
    const configured = dependencies.config.metricsBearerToken;
    const supplied = req.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
    const configuredDigest = createHash("sha256")
      .update(configured ?? "")
      .digest();
    const suppliedDigest = createHash("sha256").update(supplied).digest();
    if (!configured || !timingSafeEqual(configuredDigest, suppliedDigest)) {
      res
        .status(401)
        .type("application/problem+json")
        .json({
          type: "https://nexora.example/problems/unauthorized",
          title: "Unauthorized",
          status: 401,
          detail: "Operational authentication is required.",
          instance: "/metrics",
          correlationId: res.getHeader("x-correlation-id"),
          code: "OPERATIONAL_AUTH_REQUIRED",
        });
      return;
    }
    res.type(dependencies.metrics.registry.contentType).send(await dependencies.metrics.registry.metrics());
  });
  app.use(
    "/api/v1/auth",
    createTenantAuthRouter({
      ...(dependencies.authService ? { authentication: dependencies.authService } : {}),
      ...(dependencies.registrationService ? { registration: dependencies.registrationService } : {}),
      ...(dependencies.tenantSelectionService ? { tenantSelection: dependencies.tenantSelectionService } : {}),
      ...(dependencies.passwordChangeService ? { passwordChanges: dependencies.passwordChangeService } : {}),
      ...(dependencies.passwordRecoveryService ? { passwordRecovery: dependencies.passwordRecoveryService } : {}),
      ...(dependencies.sessionService ? { sessions: dependencies.sessionService } : {}),
      ...(dependencies.sessionCompanies ? { companies: dependencies.sessionCompanies } : {}),
      secureCookies: dependencies.config.nodeEnv === "production",
      allowedOrigins: dependencies.config.allowedOrigins,
    }),
  );
  if (dependencies.jobPublisher) app.use("/api/v1/jobs", createJobsRouter(dependencies.jobPublisher));
  app.use(notFound);
  app.use(errorHandler(dependencies.logger));
  return app;
}
