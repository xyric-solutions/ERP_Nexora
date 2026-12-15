import type { CompanyMode } from "@prototype/shared/fixtures/mock-data";

/**
 * Complete navigation catalogue for the isolated Nexora ERP visual prototype.
 * Nothing in this file is connected to Demo Account routes, APIs or data.
 */

export type PrototypePageArchetype =
  "dashboard" | "list" | "detail" | "form" | "approval" | "workflow" | "report" | "settings";

export type PrototypePageStatus =
  "in-progress" | "read-only" | "live" | "prototype" | "coming-soon" | "not-implemented";
export type PrototypeModuleCategory =
  "Command centre" | "Finance & trade" | "Operations & people" | "Platform & governance";

export const aiAssistantRoute = { moduleId: "ai", pageId: "ai-assistant" } as const;

export interface PrototypePage {
  id: string;
  label: string;
  archetype: PrototypePageArchetype;
  status: PrototypePageStatus;
  hiddenFromNavigation?: boolean;
}

export interface PrototypeMenuGroup {
  id: string;
  label: string;
  pages: readonly PrototypePage[];
  hiddenFromNavigation?: boolean;
  /** Renders the pages directly under the module, without a group header. */
  inline?: boolean;
}

export interface PrototypeModule {
  id: string;
  code: string;
  label: string;
  shortLabel: string;
  description: string;
  category: PrototypeModuleCategory;
  modes: readonly CompanyMode[];
  groups: readonly PrototypeMenuGroup[];
}

const allModes = ["service", "trading", "manufacturing"] as const satisfies readonly CompanyMode[];
const p = (
  id: string,
  label: string,
  archetype: PrototypePageArchetype = "list",
  status: PrototypePageStatus = "prototype",
  hiddenFromNavigation = false,
): PrototypePage => ({ id, label, archetype, status, hiddenFromNavigation });
const g = (
  id: string,
  label: string,
  pages: readonly PrototypePage[],
  hiddenFromNavigation = false,
  /** Renders the pages directly under the module, without a group header. */
  inline = false,
): PrototypeMenuGroup => ({ id, label, pages, hiddenFromNavigation, inline });

export const prototypeModules = [
  {
    id: "dashboard",
    code: "OV",
    label: "Dashboard / Overview",
    shortLabel: "Dashboard",
    description: "Role-aware enterprise command centre for KPIs, exceptions, approvals and operational priorities.",
    category: "Command centre",
    modes: allModes,
    groups: [
      g("command-centres", "Command Centres", [
        p("ceo-executive-dashboard", "CEO Executive Command Centre", "dashboard"),
        p("cfo-dashboard", "CFO Dashboard", "dashboard"),
        p("finance-manager-dashboard", "Finance Manager Dashboard", "dashboard"),
        p("production-manager-dashboard", "Production Manager Dashboard", "dashboard"),
        p("hr-manager-dashboard", "HR Manager Dashboard", "dashboard"),
        p("purchasing-manager-dashboard", "Purchasing Manager Dashboard", "dashboard"),
        p("sales-manager-dashboard", "Sales Manager Dashboard", "dashboard"),
        p("accountant-workspace", "Accountant Workspace", "dashboard"),
        p("sales-executive-dashboard", "Sales Executive Workspace", "dashboard"),
        p("procurement-officer-dashboard", "Procurement Officer Workspace", "dashboard"),
        p("inventory-manager-dashboard", "Inventory Manager Dashboard", "dashboard"),
        p("warehouse-dashboard", "Warehouse Operations Dashboard", "dashboard"),
        p("project-manager-dashboard", "Project Manager Dashboard", "dashboard"),
        p("admin-dashboard", "Administrator Control Centre", "dashboard"),
        p("crm-manager-dashboard", "CRM Manager Dashboard", "dashboard"),
        p("ar-manager-dashboard", "Accounts Receivable Dashboard", "dashboard"),
        p("ap-manager-dashboard", "Accounts Payable Dashboard", "dashboard"),
        p("tax-manager-dashboard", "Tax Manager Dashboard", "dashboard"),
        p("auditor-dashboard", "Auditor Assurance Dashboard", "dashboard"),
        p("kpi-drilldown", "KPI Drill-down & Alerts", "detail"),
      ]),
    ],
  },
  {
    id: "banking",
    code: "BK",
    label: "Banking & Treasury",
    shortLabel: "Bank",
    description: "Cash visibility, payments, receipts, transfers, reconciliation and treasury controls.",
    category: "Finance & trade",
    modes: allModes,
    groups: [
      g("bank", "Bank", [
        p("account-balances", "Account Balances"),
        p("bank-payments", "Bank Payments"),
        p("bank-receipts", "Bank Receipts"),
        p("transfers", "Transfers"),
        p("bank-reconciliation", "Reconciliation", "workflow"),
        p("import-statement", "Import Statement", "form"),
        p("revaluation", "Revaluation", "form"),
      ]),
      g(
        "bank-entry",
        "Transaction Entry",
        [
          p("add-bank-payment", "Add Bank Payment", "form"),
          p("add-bank-receipt", "Add Bank Receipt", "form"),
          p("add-transfer", "Add Bank Transfer", "form"),
          p("add-bank-charge", "Add Bank Charge", "form"),
          p("add-bank-interest", "Add Bank Interest", "form"),
          p("issue-cheque", "Issue Cheque", "form"),
          p("receive-cheque", "Receive Cheque", "form"),
          p("add-deposit", "Add Bank Deposit", "form"),
          p("transaction-detail", "Bank Transaction Detail", "detail"),
        ],
        true,
      ),
      g(
        "bank-accounts",
        "Bank Accounts",
        [
          p("bank-accounts", "Bank & Cash Accounts"),
          p("add-bank-account", "Bank Account Setup", "form"),
          p("bank-account-approvals", "Bank Account Approvals", "approval"),
          p("bank-account-detail", "Bank Account Detail", "detail"),
          p("bank-statement", "Bank Statement", "report"),
        ],
        true,
      ),
      g(
        "instruments",
        "Treasury & Instruments",
        [
          p("overview", "Treasury Overview", "dashboard"),
          p("cash-forecast", "Cash Forecast", "report"),
          p("statement-matching", "Statement Matching", "workflow"),
          p("bank-charges", "Bank Charges"),
          p("bank-interest", "Bank Interest"),
          p("cheques", "Cheques"),
          p("post-dated-cheques", "Post-dated Cheques"),
          p("deposit-slips", "Deposit Slips"),
          p("bank-guarantees", "Bank Guarantees"),
          p("letters-of-credit", "Letters of Credit"),
          p("treasury-reports", "Treasury Reports", "report"),
        ],
        true,
      ),
    ],
  },
  {
    id: "sales",
    code: "SL",
    label: "Sales & Billing",
    shortLabel: "Sales",
    description: "Quotation-to-cash: quotations, sales orders, delivery, invoices and customer receipts.",
    category: "Finance & trade",
    modes: allModes,
    // Simplified flow approved on 10 Nov 2026 and revised in the review of 11 Nov 2026
    // (see docs/architecture/sales-simplified-workflow.md). Returns & Control was removed:
    // Sale Return sits on the opened invoice, approvals on the quotation itself.
    groups: [
      g(
        "selling",
        "Sales",
        [
          p("quotations", "Quotations"),
          p("sales-orders", "Sales Orders"),
          p("pick-pack-delivery", "Delivery"),
          p("invoices", "Invoices", "list", "live"),
          // Moved from the retired Revenue module (12 Nov 2026).
          p("recurring-bills", "Recurring Invoices"),
          p("receipts", "Receipts", "list", "live"),
          // Moved from the retired Customers module (12 Nov 2026).
          p("customers", "Customers", "list", "live"),
          // Hidden: keeps the upstream Sales currency deep link working without a menu entry.
          p("currency-balances", "Currency Accounts", "list", "live", true),
        ],
        false,
        true,
      ),
    ],
  },
  {
    id: "purchases",
    code: "PR",
    label: "Purchases",
    shortLabel: "Purchases",
    description: "Purchase requests, supplier quotations, orders, receipts, bills and supplier payments.",
    category: "Finance & trade",
    modes: allModes,
    groups: [
      g("purchase-workflow", "Purchases", [
        p("purchase-requisitions", "Purchase Request", "list", "live"),
        p("rfqs", "Request for Quotation", "list", "live"),
        p("purchase-orders", "Purchase Order", "list", "live"),
        p("goods-receipts", "Receive Products", "list", "live"),
        p("purchase-bills", "Bills", "list", "live"),
        p("purchase-returns", "Purchase Returns", "list", "live"),
        p("payments", "Payment", "list", "live"),
        p("multi-vendor-payments", "Multi-vendor Payment", "list", "live"),
        p("suppliers", "Suppliers", "list", "live"),
        p("supplier-currency-accounts", "Supplier Currency Accounts", "list", "live", true),
      ]),
      g(
        "purchase-records",
        "Purchase Records",
        [
          p("add-requisition", "Purchase Request", "form", "live", true),
          p("add-rfq", "Request for Quotation", "form", "live", true),
          p("add-purchase-order", "Purchase Order", "form", "live", true),
          p("add-goods-receipt", "Receive Products", "form", "live", true),
          p("add-purchase-bill", "Bill", "form", "live", true),
          p("add-purchase-return", "Purchase Return", "form", "live", true),
          p("purchase-asset-returns", "Asset Returns", "workflow", "live", true),
          p("purchase-bill-returns", "Asset Return", "workflow", "live", true),
          p("purchase-refunds", "Vendor Refunds", "workflow", "live", true),
          p("add-payment", "Payment", "form", "live", true),
          p("add-multi-vendor-payment", "Multi-vendor Payment", "form", "live", true),
          p("add-supplier", "Add Supplier", "form", "live", true),
        ],
        true,
      ),
    ],
  },
  {
    id: "inventory",
    code: "IN",
    label: "Inventory",
    shortLabel: "Inventory",
    description: "Company product catalog, pricing, supplier and stock settings.",
    category: "Operations & people",
    modes: ["trading", "manufacturing"],
    groups: [
      g("products", "Products", [
        p("products", "Products"),
        p("product-configuration", "Configuration", "list", "live", true),
        p("units-of-measure", "Unit of Measure"),
        p("stock-transfers", "Stock Transfer"),
        p("stock-movements", "Stock Movements & Valuation"),
        p("warehouses", "Warehouse"),
      ]),
      {
        ...g("product-forms", "Product", [
          p("add-product", "Add Product", "form"),
          p("product-detail", "Product Details", "detail"),
          p("add-warehouse", "Add Warehouse", "form"),
          p("add-stock-transfer", "Add Stock Transfer", "form"),
        ]),
        hiddenFromNavigation: true,
      },
    ],
  },
  {
    id: "finance",
    code: "FN",
    label: "Accounting",
    shortLabel: "Accounting",
    description: "Chart of Accounts, taxes, reporting master data, currencies and journals.",
    category: "Finance & trade",
    modes: allModes,
    groups: [
      g("chart-of-accounts", "Chart of Accounts", [
        p("coa-categories", "Categories"),
        p("coa-sections", "Sections"),
        p("nominals", "Nominals"),
        p("chart-of-accounts", "Chart of Accounts Overview", "list", "prototype", true),
        p("central-chart-template", "Central Master Data", "list", "prototype", true),
        p("section-management", "Section Management", "list", "prototype", true),
        p("add-coa-category", "Category Form", "form", "prototype", true),
        p("add-coa-section", "Section Form", "form", "prototype", true),
        p("nominal-detail", "Nominal Account Detail", "detail", "prototype", true),
        p("add-nominal", "Add Nominal", "form", "prototype", true),
      ]),
      g("taxes", "Taxes", [p("taxes", "Taxes", "list", "live")]),
      {
        ...g("retired", "Unavailable", [p("retired-module", "Module unavailable", "detail", "live", true)]),
        hiddenFromNavigation: true,
      },
      g("reporting-master-data", "Reporting Master Data", [
        p("reporting-projects", "Projects"),
        p("reporting-locations", "Locations / Cities"),
        p("currencies-fx", "Currencies & Transfer FX", "settings", "live"),
      ]),
      g("journals", "Journals", [
        p("journal-register", "Journals"),
        p("manual-journal", "Manual Journal", "form", "prototype", true),
        p("journal-detail", "Journal Detail", "detail", "prototype", true),
        p("journal-approval", "Journal Approval & Posting", "approval", "prototype", true),
        p("journal-reversal", "Journal Reversal", "form", "prototype", true),
        p("recurring-journals", "Recurring Journals", "list", "prototype", true),
      ]),
    ],
  },
  {
    id: "operations",
    code: "OP",
    label: "Operations",
    shortLabel: "Operations",
    description: "Daily operating board, work orders, dispatch, completion, incidents and shift handovers.",
    category: "Operations & people",
    modes: allModes,
    groups: [
      g("execution", "Execution", [
        p("operations-board", "Daily Operations Board", "dashboard"),
        p("work-orders", "Operational Work Orders"),
        p("add-work-order", "Add Work Order", "form"),
        p("dispatch-assignment", "Dispatch & Assignment", "workflow"),
        p("execution-checklist", "Execution Checklist", "form"),
        p("service-completion", "Completion & Acceptance", "approval"),
      ]),
      g("control", "Control", [
        p("incidents", "Exceptions & Incidents"),
        p("incident-detail", "Incident Detail", "detail"),
        p("shift-handover", "Shift & Site Handover", "form"),
        p("operations-reports", "Operations Reports", "report"),
      ]),
    ],
  },
  {
    id: "fleet",
    code: "FL",
    label: "Fleet Management",
    shortLabel: "Fleet",
    description: "Vehicle, driver, trip, fuel, maintenance, compliance, incident and whole-life cost control.",
    category: "Operations & people",
    modes: allModes,
    groups: [
      // Live (meeting 16 Nov 2026): Vehicles, Drivers, Fuel and Maintenance sit first, with the
      // Fuel Efficiency report. Add Vehicle and Add Driver are buttons on the Vehicles page.
      // Prototype groups below are hidden from navigation; existing deep links remain available.
      g(
        "fleet-live",
        "Fleet",
        [
          p("vehicles", "Vehicles", "list", "live"),
          p("drivers", "Drivers", "list", "live"),
          p("fuel-register", "Fuel", "list", "live"),
          p("maintenance-entries", "Maintenance", "list", "live"),
          p("fuel-efficiency", "Fuel Efficiency", "report", "live"),
          p("add-vehicle", "Add Vehicle", "form", "live", true),
          p("add-driver", "Add Driver", "form", "live", true),
          p("add-fuel-entry", "Add Fuel Entry", "form", "live", true),
          p("add-maintenance-entry", "Add Maintenance", "form", "live", true),
        ],
        false,
        true,
      ),
      g(
        "fleet-command",
        "Fleet Command Centre",
        [p("fleet-overview", "Fleet Overview", "dashboard"), p("fleet-calendar", "Fleet Calendar", "dashboard")],
        true,
      ),
      g(
        "fleet-masters",
        "Vehicles & Drivers",
        [
          p("vehicle-detail", "Vehicle 360°", "detail"),
          p("vehicle-categories", "Vehicle Categories & Policies", "settings"),
          p("driver-detail", "Driver 360°", "detail"),
        ],
        true,
      ),
      g(
        "fleet-dispatch",
        "Assignments & Dispatch",
        [
          p("vehicle-assignments", "Vehicle Assignments"),
          p("add-assignment", "Add Vehicle Assignment", "form"),
          p("dispatch-board", "Dispatch Board", "workflow"),
          p("trips", "Trip Register"),
          p("add-trip", "Add Trip", "form"),
          p("trip-detail", "Trip Detail", "detail"),
          p("route-planning", "Route Planning", "workflow"),
        ],
        true,
      ),
      g(
        "fleet-fuel",
        "Fuel & Road Costs",
        [
          p("fuel-card-management", "Fuel Cards"),
          p("fuel-reconciliation", "Fuel Reconciliation", "workflow"),
          p("tolls-fines", "Tolls, Fines & Other Costs"),
          p("add-road-cost", "Add Road Cost", "form"),
        ],
        true,
      ),
      g(
        "fleet-maintenance",
        "Maintenance & Components",
        [
          p("maintenance-dashboard", "Maintenance Dashboard", "dashboard"),
          p("maintenance-plans", "Maintenance Plans"),
          p("add-maintenance-plan", "Add Maintenance Plan", "form"),
          p("service-work-orders", "Service Work Orders"),
          p("add-service-work-order", "Add Service Work Order", "form"),
          p("service-work-order-detail", "Service Work Order Detail", "detail"),
          p("tyres-batteries", "Tyres & Batteries"),
          p("spare-parts-usage", "Spare Parts Usage"),
          p("inspection-schedule", "Inspection Schedule", "workflow"),
        ],
        true,
      ),
      g(
        "fleet-compliance",
        "Compliance & Incidents",
        [
          p("registration-insurance", "Registration, Insurance & Permits"),
          p("renewal-calendar", "Renewal Calendar", "workflow"),
          p("driver-licence-compliance", "Driver Licence Compliance"),
          p("accidents-incidents", "Accidents & Incidents"),
          p("add-incident", "Add Incident", "form"),
          p("incident-claim-detail", "Incident & Claim Detail", "detail"),
          p("claims", "Insurance Claims"),
        ],
        true,
      ),
      g(
        "fleet-analysis",
        "Cost, Controls & Reports",
        [
          p("vehicle-costing", "Vehicle Whole-life Cost", "report"),
          p("utilisation-downtime", "Utilisation & Downtime", "report"),
          p("maintenance-cost-analysis", "Maintenance Cost Analysis", "report"),
          p("fleet-reports", "Fleet Reports", "report"),
          p("fleet-approvals", "Fleet Approvals", "approval"),
          p("fleet-settings", "Fleet Settings", "settings"),
        ],
        true,
      ),
    ],
  },
  {
    id: "manufacturing",
    code: "MF",
    label: "Production / Manufacturing",
    shortLabel: "Manufacturing",
    description: "BOM, routing, planning, MRP, production execution, capacity and production costing.",
    category: "Operations & people",
    modes: ["manufacturing"],
    groups: [
      // Live (meeting decision 13 Nov 2026): the three working sections sit first, directly under the
      // module, in flow order; the module opens on Bill of Materials.
      // Prototype groups below are hidden from navigation; existing deep links remain available.
      g(
        "manufacturing-live",
        "Manufacturing",
        [
          p("boms", "Bill of Materials", "list", "live"),
          p("production-plans", "Production Planning", "list", "live"),
          p("production-orders", "Manufacturing Orders", "list", "live"),
          p("bom-editor", "Add Bill of Materials", "form", "live", true),
          p("production-plan", "Production Planning", "form", "live", true),
          p("add-production-order", "Add Manufacturing Order", "form", "live", true),
          p("production-order-detail", "Manufacturing Order", "detail", "live", true),
        ],
        false,
        true,
      ),
      g(
        "engineering",
        "Product Engineering",
        [
          p("manufacturing-overview", "Production Overview", "dashboard"),
          p("routings", "Routings"),
          p("routing-editor", "Routing Editor", "form"),
          p("work-centres", "Work Centres & Machines"),
        ],
        true,
      ),
      g(
        "planning",
        "Planning",
        [
          p("demand-plan", "Demand Plan"),
          p("mrp-run", "MRP Run", "workflow"),
          p("material-requirements", "Material Requirements"),
          p("capacity-planner", "Capacity Planner", "dashboard"),
        ],
        true,
      ),
      g(
        "production",
        "Production",
        [
          p("release-production-order", "Release Production Order", "approval"),
          p("material-issue", "Material Issue", "form"),
          p("wip-tracking", "WIP Tracking", "workflow"),
          p("production-completion", "Production Completion", "form"),
        ],
        true,
      ),
      g(
        "exceptions",
        "Exceptions & Cost",
        [
          p("scrap-rework", "Scrap, By-product & Rework", "form"),
          p("subcontracting", "Subcontracting"),
          p("production-variance", "Production Cost & Variance", "report"),
          p("production-reports", "Production Reports", "report"),
        ],
        true,
      ),
    ],
  },
  {
    id: "quality",
    code: "QM",
    label: "Quality Management",
    shortLabel: "Quality",
    description: "Specifications, inspections, quarantine, non-conformance, CAPA and traceability.",
    category: "Operations & people",
    modes: ["trading", "manufacturing"],
    groups: [
      g("quality-planning", "Quality Planning", [
        p("quality-dashboard", "Quality Dashboard", "dashboard"),
        p("quality-plans", "Quality Plans & Specifications"),
        p("quality-plan-editor", "Quality Plan Editor", "form"),
      ]),
      g("inspection", "Inspection", [
        p("inspection-queue", "Inspection Queue"),
        p("inspection-execution", "Inspection Execution", "form"),
        p("quarantine-disposition", "Quarantine & Disposition", "approval"),
        p("quality-approvals", "Quality Approvals", "approval"),
      ]),
      g("improvement", "Improvement", [
        p("non-conformance", "Non-conformance"),
        p("capa", "Corrective & Preventive Actions", "workflow"),
        p("supplier-quality", "Supplier Quality"),
        p("quality-traceability", "Traceability & Recall", "workflow"),
        p("quality-reports", "Quality Reports", "report"),
      ]),
    ],
  },
  {
    id: "crm",
    code: "CR",
    label: "CRM",
    shortLabel: "CRM",
    description: "Accounts, leads, opportunities, activities, proposals, pipeline and forecasts.",
    category: "Operations & people",
    modes: allModes,
    groups: [
      g("relationships", "Relationships", [
        p("crm-dashboard", "CRM Dashboard", "dashboard"),
        p("accounts-contacts", "Accounts & Contacts"),
        p("account-detail", "Account & Contact Detail", "detail"),
      ]),
      g("pipeline", "Pipeline", [
        p("lead-inbox", "Lead Inbox"),
        p("lead-detail", "Lead Qualification", "detail"),
        p("opportunities", "Opportunity Pipeline", "workflow"),
        p("opportunity-detail", "Opportunity Workbench", "detail"),
        p("activities", "Activities & Timeline"),
      ]),
      g("forecasting", "Handoff & Forecast", [
        p("proposal-handoff", "Proposal Handoff", "workflow"),
        p("sales-forecast", "Sales Forecast", "report"),
        p("crm-reports", "CRM Reports", "report"),
      ]),
    ],
  },
  {
    id: "projects",
    code: "PJ",
    label: "Projects & Professional Services",
    shortLabel: "Projects",
    description: "Portfolio, contracts, WBS, budgets, delivery, billing, WIP and profitability.",
    category: "Operations & people",
    modes: ["service", "trading"],
    groups: [
      g("portfolio", "Portfolio", [
        p("project-dashboard", "Project Dashboard", "dashboard"),
        p("projects", "Project Portfolio"),
        p("add-project", "Add Project", "form"),
        p("project-detail", "Project Detail", "detail"),
        p("project-setup", "Project Setup & Contract", "form"),
      ]),
      g("planning-delivery", "Planning & Delivery", [
        p("wbs-milestones", "WBS & Milestones", "workflow"),
        p("project-budget", "Project Budget", "form"),
        p("delivery-board", "Delivery Board", "workflow"),
        p("project-status", "Project Status", "detail"),
      ]),
      g("commercials", "Commercials", [
        p("time-expense-review", "Time & Expense Review", "approval"),
        p("project-billing", "Milestone & T&M Billing", "form"),
        p("revenue-wip", "Revenue & WIP", "report"),
        p("project-profitability", "Project Profitability", "report"),
        p("project-close", "Project Close", "workflow"),
        p("project-reports", "Project Reports", "report"),
      ]),
    ],
  },
  {
    id: "resources",
    code: "RS",
    label: "Resource Management & Utilisation",
    shortLabel: "Resources",
    description: "Skills, availability, allocation, utilisation, bench and demand planning for service delivery.",
    category: "Operations & people",
    modes: ["service"],
    groups: [
      g("resources", "Resources", [
        p("resource-dashboard", "Resource Dashboard", "dashboard"),
        p("resource-profiles", "Resource & Skill Profiles"),
        p("resource-profile", "Resource Profile", "detail"),
        p("capacity-calendar", "Capacity Calendar", "dashboard"),
      ]),
      g("allocation", "Allocation", [
        p("allocation-planner", "Allocation Planner", "workflow"),
        p("allocation-requests", "Allocation Requests"),
        p("allocation-approval", "Allocation Approval", "approval"),
      ]),
      g("utilisation", "Utilisation", [
        p("utilisation-bench", "Utilisation & Bench", "report"),
        p("demand-forecast", "Demand Forecast", "report"),
        p("timesheet-capacity", "Timesheet Capacity View", "report"),
        p("resource-reports", "Resource Reports", "report"),
      ]),
    ],
  },
  {
    id: "support",
    code: "HD",
    label: "Helpdesk / Support / AMC",
    shortLabel: "Support",
    description: "Tickets, SLAs, knowledge, service entitlements, AMC renewals and support analytics.",
    category: "Operations & people",
    modes: ["service", "trading"],
    groups: [
      g("service-desk", "Service Desk", [
        p("support-dashboard", "Support Dashboard", "dashboard"),
        p("ticket-queue", "Ticket Queue"),
        p("add-ticket", "Add Ticket", "form"),
        p("ticket-workbench", "Ticket Workbench", "detail"),
        p("sla-policies", "SLA & Priority Policies", "settings"),
        p("knowledge-search", "Knowledge Search"),
      ]),
      g("contracts", "Contracts & Entitlements", [
        p("amc-contracts", "Support & AMC Contracts"),
        p("amc-contract-detail", "AMC Contract Detail", "detail"),
        p("entitlement-consumption", "Entitlement Consumption", "report"),
        p("renewal-escalation", "Renewal & Escalation", "workflow"),
        p("support-reports", "Support Reports", "report"),
      ]),
    ],
  },
  {
    id: "hr",
    code: "HR",
    label: "HR & Payroll",
    shortLabel: "HR & Payroll",
    description: "Employee lifecycle, attendance, leave, payroll, benefits, statutory deductions and self-service.",
    category: "Operations & people",
    modes: allModes,
    groups: [
      g("organisation", "Organisation & Masters", [
        p("organisation-masters", "Organisation & Masters", "dashboard", "live"),
        p("org-structure", "Organisation Structure", "list", "live"),
        p("designations", "Designations", "list", "live"),
        p("job-grades", "Job Grades", "list", "live"),
        p("jobs", "Jobs", "list", "live"),
        p("cost-centres", "Cost Centres", "list", "live"),
        p("work-locations", "Work Locations", "list", "live"),
        p("employment-setup", "Employment Setup", "list", "live", true),
        p("employment-types", "Employment Types", "list", "live", true),
        p("employee-categories", "Employee Categories", "list", "live", true),
      ]),
      g("recruitment", "Recruitment", [
        p("recruitment-workspace", "Recruitment", "dashboard", "live"),
        p("manpower-requisitions", "Manpower Requisitions", "approval", "live"),
        p("job-openings", "Job Openings", "list", "live"),
        p("candidates", "Candidate Directory", "list", "live"),
        p("recruitment-pipeline", "Recruitment Pipeline", "workflow", "live"),
        p("interviews", "Interviews & Evaluations", "workflow", "live"),
        p("offers", "Offer Management", "approval", "live"),
        p("create-employee-from-offer", "Create Employee from Offer", "workflow", "live"),
      ]),
      g("people", "People", [
        p("people-workspace", "People", "dashboard", "live"),
        p("hr-dashboard", "HR Dashboard", "dashboard", "live"),
        p("finance-payroll-dashboard", "Finance / Payroll Dashboard", "dashboard", "live"),
        p("employees", "Employee Directory", "list", "live"),
        p("add-employee", "Add Employee", "form", "live"),
        p("employee-drafts", "Employee Drafts", "list", "live"),
        p("employee-approvals", "Employee Approvals", "approval", "live"),
        p("employee-contacts", "Employee Contacts", "list", "live"),
        p("employee-emergency-contacts", "Emergency Contacts", "list", "live"),
        p("employee-documents", "Employee Documents", "list", "live"),
        p("employee-assignments", "Employment Assignments", "list", "live"),
        p("employee-status-history", "Employee History", "list", "live"),
        p("employee-record", "Employee Record", "detail", "live"),
        p("positions-org", "Positions & Organisation", "list", "live"),
      ]),
      g("attendance-leave", "Attendance & Leave", [
        p("attendance-workspace", "Attendance & Leave", "dashboard", "live"),
        p("attendance-check-in", "Check In / Out", "form", "live"),
        p("daily-attendance", "Daily Attendance", "list", "live"),
        p("attendance-corrections", "Corrections", "approval", "live"),
        p("overtime", "Overtime", "approval", "live"),
        p("leave-types", "Leave Types", "settings", "live"),
        p("leave-balances", "Leave Balances", "list", "live"),
        p("leave-requests", "Leave Request", "list", "live"),
        p("leave-approval", "Leave Approval", "approval", "live"),
        p("shifts", "Shifts & Rules", "settings", "live"),
        p("shift-assignments", "Shift Assignments", "list", "live"),
        p("my-attendance", "My Attendance", "report", "live"),
        p("monthly-attendance", "Monthly Attendance", "list", "live"),
        p("attendance-period", "Attendance Period Close", "workflow", "live"),
        p("attendance-payroll-inputs", "Attendance → Payroll Inputs", "report", "live", true),
        p("leave-request", "Add Leave Request", "form", "live", true),
        p("time-leave-workspace", "Time & Leave", "dashboard", "live", true),
        p("attendance", "Attendance", "list", "live", true),
      ]),
      g("payroll", "Payroll", [
        p("payroll-workspace", "Payroll", "dashboard", "live"),
        p("payroll-setup", "Pay Components", "settings", "live"),
        p("salary-structures", "Salary Structures", "list", "live"),
        p("salary-revisions", "Salary Revisions", "approval", "live"),
        p("payroll-inputs", "Payroll Inputs", "form", "live"),
        p("payroll-runs", "Payroll Runs", "list", "live"),
        p("payroll-validation", "Payroll Review & Approval", "approval", "live"),
        p("payroll-journal", "Payroll Journal", "report", "live"),
        p("payment-batch", "Payment Batch", "workflow", "live"),
        p("payslips", "Payslips", "workflow", "live"),
      ]),
      g("employee-lifecycle", "Employee Lifecycle", [
        p("employee-lifecycle-workspace", "Employee Lifecycle", "dashboard", "live"),
        p("lifecycle-policies", "Lifecycle Policies", "settings", "live"),
        p("onboarding", "Onboarding", "workflow", "live"),
        p("probation-reviews", "Probation Reviews", "approval", "live"),
        p("employee-movements", "Transfers", "approval", "live"),
        p("employee-promotions", "Promotions", "approval", "live"),
        p("loans-benefits", "Loan Requests", "list", "live"),
        p("advance-requests", "Advance Requests", "list", "live"),
        p("resignations", "Resignations", "workflow", "live"),
        p("terminations", "Termination", "approval", "live"),
        p("clearance", "Exit Clearance", "workflow", "live"),
      ]),
    ],
  },
  {
    id: "assets",
    code: "FA",
    label: "Fixed Assets",
    shortLabel: "Assets",
    description: "Posted acquisitions, asset registration, responsibility, depreciation, returns and disposal.",
    category: "Finance & trade",
    modes: allModes,
    groups: [
      g("asset-register", "Asset Register", [
        p("asset-classes", "Asset Classes and Policies", "settings", "live"),
        p("assets", "Asset Register", "list", "live"),
        p("asset-policies", "Asset Policies", "settings", "live"),
        p("asset-transfer", "Transfer and Assignment", "list", "live"),
        p("asset-maintenance", "Maintenance", "form", "live"),
        p("asset-verification", "Physical Verification", "form", "live"),
        p("asset-reports", "Asset Reports", "report", "live"),
      ]),
      g(
        "asset-records",
        "Asset Records",
        [
          p("add-asset", "Add New Asset", "form", "live", true),
          p("asset-detail", "Asset Details", "detail", "live", true),
          p("asset-acquisition", "Register Posted Acquisitions", "form", "live", true),
          p("capitalisation", "Asset Approval and Activation", "approval", "live", true),
        ],
        true,
      ),
      g("asset-overview", "Overview", [p("assets-dashboard", "Assets Dashboard", "dashboard", "live")]),
      g("measurement", "Measurement", [
        p("depreciation-run", "Depreciation Run", "workflow", "live"),
        p("asset-revaluation", "Impairment Assessments", "approval", "live"),
        p("asset-disposal", "Asset Disposal", "form", "live"),
      ]),
      g("leases", "Leases", [
        p("lease-register", "Lease Register"),
        p("lease-detail", "Lease Detail", "detail"),
        p("lease-schedule", "Lease Schedule & Payments", "report"),
        p("asset-lease-reports", "Asset & Lease Reports", "report"),
      ]),
    ],
  },
  {
    id: "expenses",
    code: "EX",
    label: "Expense Management",
    shortLabel: "Expenses",
    description: "Employee claims, receipts, mileage, corporate cards, advances, approvals and reimbursement.",
    category: "Operations & people",
    modes: allModes,
    groups: [
      g("claims", "Claims", [
        p("expense-dashboard", "Expense Dashboard", "dashboard"),
        p("expense-policies", "Expense Policies & Categories", "settings"),
        p("expense-inbox", "Expense Inbox"),
        p("add-expense-claim", "Add Expense Claim", "form"),
        p("expense-detail", "Expense Claim Detail", "detail"),
        p("receipt-review", "Receipt Capture & OCR Review", "form"),
        p("mileage-perdiem", "Mileage & Per Diem", "form"),
        p("expense-approval", "Expense Approval", "approval"),
      ]),
      g("settlement", "Settlement", [
        p("card-matching", "Corporate Card Matching", "workflow"),
        p("cash-advances", "Cash Advances & Settlement", "form"),
        p("reimbursement", "Reimbursement & Accounting", "workflow"),
        p("expense-reports", "Expense Reports", "report"),
      ]),
    ],
  },
  {
    id: "documents",
    code: "DM",
    label: "Document Management",
    shortLabel: "Documents",
    description: "Enterprise content library with versioning, classification, sharing, retention and audit.",
    category: "Platform & governance",
    modes: allModes,
    groups: [
      g("library", "Document Library", [
        p("document-dashboard", "Document Dashboard", "dashboard"),
        p("document-library", "Document Library"),
        p("upload-document", "Upload, Classify & Link", "form"),
        p("document-detail", "Document Detail & Versions", "detail"),
        p("templates", "Template Catalogue"),
      ]),
      g("governance", "Governance", [
        p("access-share-review", "Access & Sharing Review", "approval"),
        p("retention-holds", "Retention & Legal Holds", "settings"),
        p("expiry-renewal", "Expiry & Renewal Queue"),
        p("document-audit", "Document Audit & Search", "report"),
      ]),
    ],
  },
  {
    id: "budget",
    code: "BP",
    label: "Budget & Planning",
    shortLabel: "Budget",
    description: "Scenario planning, budget entry, forecasting, commitments and budget-to-actual analysis.",
    category: "Finance & trade",
    modes: allModes,
    groups: [
      g("planning", "Planning", [
        p("planning-dashboard", "Planning Dashboard", "dashboard", "live"),
        p("scenarios", "Planning Scenarios", "list", "live"),
        p("budget-models", "Budget Models", "list", "live"),
        p("budget-entry", "Dimensioned Budget Entry", "form", "live"),
        p("budget-import", "Import & Spread", "form", "live"),
        p("budget-approval", "Budget Workflow", "approval", "live"),
      ]),
      g("forecast-control", "Forecast & Control", [
        p("forecasts", "Forecast & Reforecast", "list", "live"),
        p("commitment-control", "Commitment Control", "workflow", "live"),
        p("budget-availability", "Budget Availability", "report", "live"),
        p("budget-actual", "Budget vs Actual", "report", "live"),
        p("planning-reports", "Planning Reports", "report", "live"),
      ]),
    ],
  },
  {
    id: "reports",
    code: "RA",
    label: "Reports & Analytics",
    shortLabel: "Reports",
    description:
      "Cross-enterprise report catalogue, drill-down, saved views, schedules, dashboards and metric governance.",
    category: "Command centre",
    modes: allModes,
    groups: [
      g("reporting", "Reporting", [
        p("analytics-dashboard", "Analytics Dashboard", "dashboard"),
        p("report-catalogue", "Report Catalogue"),
        p("report-runner", "Report Runner", "form"),
        p("report-viewer", "Report Viewer", "report"),
        p("drilldown-explorer", "Drill-down Explorer", "detail"),
        p("saved-views", "Saved Views & Exports"),
      ]),
      g("executive-reports", "Executive Reports", [
        p("executive-performance-report", "Enterprise Performance Summary", "report"),
        p("executive-profitability-report", "Profitability by Business Unit", "report"),
        p("executive-cash-risk-report", "Cash, Exposure & Risk Summary", "report"),
        p("executive-kpi-variance-report", "Executive KPI Variance", "report"),
      ]),
      g("banking-reports", "Banking Reports", [
        p("bank-account-activity-report", "Bank Account Activity", "report"),
        p("bank-balance-report", "Bank & Cash Balance Summary", "report"),
        p("bank-reconciliation-report", "Bank Reconciliation Status", "report"),
        p("bank-unmatched-report", "Unmatched Statement Transactions", "report"),
        p("cash-position-report", "Daily Cash Position", "report"),
      ]),
      g("sales-reports", "Sales Reports", [
        p("sales-invoice-detail-report", "Invoice Details Report", "report"),
        p("sales-order-status-report", "Sales Order Status & Fulfilment", "report"),
        p("sales-product-performance-report", "Sales by Product & Category", "report"),
        p("sales-customer-performance-report", "Sales by Customer & Territory", "report"),
        p("sales-margin-report", "Sales Margin & Discount Analysis", "report"),
        p("sales-return-report", "Returns, Credit Notes & Adjustments", "report"),
      ]),
      g("revenue-reports", "Revenue Reports", [
        p("revenue-recognition-report", "Revenue Recognition Schedule", "report"),
        p("deferred-revenue-report", "Deferred & Unearned Revenue", "report"),
        p("recurring-revenue-report", "Recurring Revenue Movement", "report"),
        p("revenue-contract-report", "Contract Revenue & Obligations", "report"),
      ]),
      g("customer-reports", "Customer Reports", [
        p("customer-statement-report", "Customer Statement", "report"),
        p("customer-outstanding-report", "Customer Payments Outstanding", "report"),
        p("customer-ageing-report", "Receivables Ageing by Customer", "report"),
        p("customer-advance-report", "Customer Advance Payments", "report"),
        p("customer-credit-report", "Credit Limit & Exposure", "report"),
        p("customer-receipt-allocation-report", "Receipt Allocation & Unapplied Cash", "report"),
      ]),
      g("purchase-reports", "Purchase Reports", [
        p("purchase-requisition-report", "Purchase Requisition Status", "report"),
        p("rfq-comparison-report", "RFQ & Supplier Quotation Comparison", "report"),
        p("purchase-order-detail-report", "Purchase Order Details", "report"),
        p("purchase-receipt-report", "GRN & Pending Receipt Report", "report"),
        p("purchase-bill-detail-report", "Purchase Bill Details", "report"),
        p("purchase-price-variance-report", "Purchase Price Variance", "report"),
        p("three-way-match-report", "Three-way Match Exceptions", "report"),
      ]),
      g("supplier-reports", "Supplier Reports", [
        p("supplier-statement-report", "Supplier Statement", "report"),
        p("supplier-outstanding-report", "Supplier Payments Outstanding", "report"),
        p("supplier-ageing-report", "Payables Ageing by Supplier", "report"),
        p("supplier-advance-report", "Supplier Advances & Deposits", "report"),
        p("supplier-performance-report", "Supplier Delivery & Quality Performance", "report"),
      ]),
      g("inventory-reports", "Inventory Reports", [
        p("inventory-stock-balance-report", "Stock Balance by Item & Warehouse", "report"),
        p("inventory-valuation-report", "Inventory Valuation", "report"),
        p("inventory-movement-report", "Stock Movement & Ledger", "report"),
        p("inventory-ageing-report", "Inventory Ageing", "report"),
        p("inventory-slow-moving-report", "Slow-moving & Dead Stock", "report"),
        p("inventory-reorder-report", "Reorder, Shortage & Availability", "report"),
        p("inventory-count-variance-report", "Stock Count Variance", "report"),
      ]),
      g("finance-reports", "Accounting Reports", [
        p("general-ledger-detail-report", "General Ledger Detail", "report"),
        p("trial-balance-report", "Trial Balance", "report"),
        p("profit-loss-report", "Profit & Loss Statement", "report"),
        p("balance-sheet-report", "Balance Sheet", "report"),
        p("cash-flow-report", "Cash Flow Statement", "report"),
        p("journal-register-report", "Journal Register & Posting Audit", "report"),
        p("budget-actual-finance-report", "Budget vs Actual by Account", "report"),
        p("financial-ratio-report", "Financial Ratios & Trends", "report"),
      ]),
      g("operations-reports", "Operations Reports", [
        p("operations-throughput-report", "Operational Throughput", "report"),
        p("operations-sla-report", "SLA & Turnaround Performance", "report"),
        p("operations-exception-report", "Operational Exceptions", "report"),
        p("operations-capacity-report", "Capacity & Workload", "report"),
      ]),
      g("manufacturing-reports", "Manufacturing Reports", [
        p("production-output-report", "Production Output & Attainment", "report"),
        p("production-plan-actual-report", "Production Plan vs Actual", "report"),
        p("production-wip-report", "Work in Progress", "report"),
        p("production-consumption-report", "Material Consumption", "report"),
        p("production-efficiency-report", "Machine & Labour Efficiency", "report"),
        p("production-scrap-report", "Scrap, Yield & Rework", "report"),
        p("production-variance-report", "Production Cost Variance", "report"),
      ]),
      g("quality-reports", "Quality Reports", [
        p("quality-inspection-report", "Inspection Results", "report"),
        p("quality-nonconformance-report", "Non-conformance Analysis", "report"),
        p("quality-capa-report", "CAPA Status & Effectiveness", "report"),
        p("quality-supplier-defect-report", "Supplier Defect Analysis", "report"),
        p("quality-customer-return-report", "Customer Return Quality Analysis", "report"),
      ]),
      g("crm-reports", "CRM Reports", [
        p("crm-pipeline-report", "Opportunity Pipeline", "report"),
        p("crm-conversion-report", "Lead & Opportunity Conversion", "report"),
        p("crm-activity-report", "Sales Activity & Follow-up", "report"),
        p("crm-forecast-report", "Weighted Sales Forecast", "report"),
        p("crm-campaign-report", "Campaign Response & ROI", "report"),
      ]),
      g("project-reports", "Project Reports", [
        p("project-profitability-report", "Project Profitability", "report"),
        p("project-budget-actual-report", "Project Budget vs Actual", "report"),
        p("project-wip-report", "Project WIP & Unbilled Revenue", "report"),
        p("project-milestone-report", "Milestone & Delivery Status", "report"),
        p("project-time-cost-report", "Project Time & Cost Detail", "report"),
        p("project-revenue-leakage-report", "Revenue Leakage & Write-offs", "report"),
      ]),
      g("resource-reports", "Resource Reports", [
        p("resource-utilisation-report", "Resource Utilisation", "report"),
        p("resource-capacity-report", "Capacity & Demand", "report"),
        p("resource-billability-report", "Billable vs Non-billable Time", "report"),
        p("resource-bench-report", "Bench & Availability", "report"),
        p("resource-skill-gap-report", "Skill Coverage & Gaps", "report"),
      ]),
      g("support-reports", "Support Reports", [
        p("support-ticket-volume-report", "Ticket Volume & Backlog", "report"),
        p("support-sla-report", "Support SLA Performance", "report"),
        p("support-resolution-report", "Resolution Time & First-contact Rate", "report"),
        p("support-customer-satisfaction-report", "Customer Satisfaction", "report"),
      ]),
      g("hr-reports", "HR Reports", [
        p("employee-list-report", "Employee List", "report"),
        p("employee-directory-report", "Employee Directory", "report"),
        p("department-employees-report", "Department-wise Employees", "report"),
        p("branch-employees-report", "Branch-wise Employees", "report"),
        p("designation-employees-report", "Designation-wise Employees", "report"),
        p("employee-status-report", "Employee Status Report", "report"),
        p("new-joiners-report", "New Joiners", "report"),
        p("employee-exits-report", "Exits", "report"),
        p("employee-turnover-report", "Employee Turnover", "report"),
        p("employee-history-report", "Employee History", "report"),
        p("document-expiry-report", "Document Expiry", "report"),
      ]),
      g("attendance-reports", "Attendance Reports", [
        p("daily-attendance-report", "Daily Attendance", "report"),
        p("monthly-attendance-report", "Monthly Attendance", "report"),
        p("absence-report", "Absence", "report"),
        p("late-attendance-report", "Late", "report"),
        p("early-departure-report", "Early Departure", "report"),
        p("overtime-report", "Overtime", "report"),
        p("missing-punch-report", "Missing Punch", "report"),
        p("department-attendance-report", "Department Attendance", "report"),
        p("employee-attendance-summary-report", "Employee Attendance Summary", "report"),
      ]),
      g("leave-reports", "Leave Reports", [
        p("leave-balance-report", "Leave Balance", "report"),
        p("leave-taken-report", "Leave Taken", "report"),
        p("leave-pending-report", "Leave Pending", "report"),
        p("leave-department-report", "Leave by Department", "report"),
        p("leave-type-report", "Leave by Type", "report"),
        p("leave-trend-report", "Leave Trend", "report"),
      ]),
      g("payroll-reports", "Payroll Reports", [
        p("payroll-register-report", "Payroll Register", "report"),
        p("salary-sheet-report", "Salary Sheet", "report"),
        p("department-payroll-report", "Department Payroll", "report"),
        p("branch-payroll-report", "Branch Payroll", "report"),
        p("earnings-summary-report", "Earnings Summary", "report"),
        p("deduction-summary-report", "Deduction Summary", "report"),
        p("overtime-payroll-report", "Overtime Payroll", "report"),
        p("bonus-report", "Bonus Report", "report"),
        p("loan-recovery-report", "Loan Recovery", "report"),
        p("advance-recovery-report", "Advance Recovery", "report"),
        p("payroll-variance-report", "Payroll Variance", "report"),
        p("net-salary-report", "Net Salary Report", "report"),
      ]),
      g("payroll-accounting-reports", "Payroll Accounting Reports", [
        p("payroll-general-ledger-report", "General Ledger", "report"),
        p("salary-payable-report", "Salary Payable", "report"),
        p("employee-receivables-report", "Employee Receivables", "report"),
        p("employer-contributions-report", "Employer Contributions", "report"),
        p("cost-centre-expenses-report", "Cost Center Expenses", "report"),
      ]),
      g("asset-reports", "Asset Reports", [
        p("asset-register-report", "Fixed Asset Register", "report", "live"),
        p("asset-depreciation-report", "Depreciation Schedule", "report", "live"),
        p("asset-movement-report", "Asset Movement & Custody", "report"),
        p("asset-disposal-report", "Asset Disposal & Gain/Loss", "report"),
        p("asset-maintenance-report", "Asset Maintenance & Downtime", "report"),
      ]),
      g("expense-reports", "Expense Reports", [
        p("expense-claim-report", "Expense Claim Details", "report"),
        p("expense-category-report", "Expenses by Category & Department", "report"),
        p("expense-policy-report", "Policy Exceptions & Duplicate Claims", "report"),
        p("expense-reimbursement-report", "Reimbursement Status", "report"),
      ]),
      g("document-reports", "Document Reports", [
        p("document-register-report", "Document Register", "report"),
        p("document-expiry-renewal-report", "Expiry & Renewal Schedule", "report"),
        p("document-access-report", "Document Access & Sharing", "report"),
        p("document-retention-report", "Retention & Legal Hold Status", "report"),
      ]),
      g("budget-reports", "Budget Reports", [
        p("budget-consolidated-report", "Consolidated Budget", "report"),
        p("budget-actual-report", "Budget vs Actual", "report"),
        p("budget-commitment-report", "Budget Commitments & Availability", "report"),
        p("budget-forecast-report", "Forecast & Reforecast Comparison", "report"),
        p("budget-variance-report", "Budget Variance Commentary", "report"),
      ]),
      g("portal-reports", "Portal Reports", [
        p("portal-usage-report", "Portal Usage & Adoption", "report"),
        p("portal-request-report", "Self-service Requests & Status", "report"),
        p("portal-exception-report", "Portal Access & Transaction Exceptions", "report"),
      ]),
      g("administration-reports", "Administration Reports", [
        p("user-access-report", "User Access & Role Assignment", "report"),
        p("licence-utilisation-report", "Licence & Module Utilisation", "report"),
        p("administration-change-report", "Administration Change Log", "report"),
        p("session-security-report", "Sessions & Security Events", "report"),
      ]),
      g("configuration-reports", "Configuration Reports", [
        p("configuration-register-report", "Configuration Register", "report"),
        p("number-series-report", "Number Series & Usage", "report"),
        p("workflow-configuration-report", "Workflow & Approval Configuration", "report"),
      ]),
      g("approval-reports", "Approval Reports", [
        p("approval-pending-report", "Pending Approvals by Age", "report"),
        p("approval-turnaround-report", "Approval Turnaround Time", "report"),
        p("approval-delegation-report", "Delegation & Escalation", "report"),
        p("approval-decision-report", "Approval Decisions & Comments", "report"),
      ]),
      g("notification-reports", "Notification Reports", [
        p("notification-delivery-report", "Notification Delivery Status", "report"),
        p("notification-failure-report", "Failed & Retried Notifications", "report"),
        p("notification-preference-report", "Channel & Preference Analysis", "report"),
      ]),
      g("integration-reports", "Integration Reports", [
        p("integration-health-report", "Integration Health & Availability", "report"),
        p("integration-volume-report", "Message Volume & Throughput", "report"),
        p("integration-error-report", "Integration Errors & Retries", "report"),
        p("integration-reconciliation-report", "Integration Reconciliation", "report"),
      ]),
      g("ai-reports", "AI Reports", [
        p("ai-usage-report", "AI Usage & Adoption", "report"),
        p("ai-recommendation-report", "Recommendation Outcomes", "report"),
        p("ai-governance-report", "AI Governance & Human Review", "report"),
      ]),
      g("audit-reports", "Audit Reports", [
        p("audit-transaction-report", "Transaction Audit Trail", "report"),
        p("audit-master-data-report", "Master-data Change Audit", "report"),
        p("audit-access-report", "Access & Permission Audit", "report"),
        p("audit-control-report", "Control Testing & Exceptions", "report"),
        p("audit-evidence-report", "Audit Evidence Completeness", "report"),
      ]),
      g("migration-reports", "Migration Reports", [
        p("migration-progress-report", "Migration Progress & Readiness", "report"),
        p("migration-validation-report", "Migration Validation Results", "report"),
        p("migration-error-report", "Migration Errors & Corrections", "report"),
        p("migration-reconciliation-report", "Legacy-to-Nexora Reconciliation", "report"),
      ]),
      g("mobile-reports", "Mobile Reports", [
        p("mobile-usage-report", "Mobile Usage & Adoption", "report"),
        p("mobile-sync-report", "Mobile Sync & Offline Queue", "report"),
        p("mobile-device-report", "Device, Version & Security Status", "report"),
      ]),
      g("distribution", "Distribution", [
        p("report-schedules", "Schedules & Subscriptions"),
        p("dashboard-composer", "Dashboard Composer", "form"),
        p("metric-definitions", "Metric Definitions & Freshness", "settings"),
        p("reporting-admin", "Reporting Administration", "settings"),
      ]),
    ],
  },
  {
    id: "portals",
    code: "PT",
    label: "Portals",
    shortLabel: "Portals",
    description: "Customer, supplier and employee self-service experiences using the same mock enterprise data.",
    category: "Platform & governance",
    modes: allModes,
    groups: [
      g("customer-portal", "Customer Portal", [
        p("customer-portal-home", "Customer Portal Home", "dashboard"),
        p("customer-portal-invoices", "Invoices & Payments"),
        p("customer-portal-statements", "Statements & Disputes"),
        p("customer-portal-support", "Support & Projects"),
      ]),
      g("supplier-portal", "Supplier Portal", [
        p("supplier-portal-home", "Supplier Portal Home", "dashboard"),
        p("supplier-portal-rfq", "RFQ & Quotation"),
        p("supplier-portal-orders", "PO & Receipt Visibility"),
        p("supplier-portal-payments", "Invoice & Payment Status"),
      ]),
      g("employee-portal", "Employee Portal", [
        p("employee-portal-home", "Employee Portal Home", "dashboard"),
        p("employee-portal-leave", "Leave & Attendance"),
        p("employee-portal-expenses", "Expenses & Timesheets"),
        p("employee-portal-payslips", "Payslips & Documents"),
      ]),
    ],
  },
  {
    id: "administration",
    code: "AD",
    label: "Administration",
    shortLabel: "Administration",
    description: "Organisation profile, companies and structure, users and module access levels.",
    category: "Platform & governance",
    modes: allModes,
    groups: [
      g(
        "overview",
        "Overview",
        [
          p("admin-dashboard", "Dashboard", "dashboard", "prototype"),
          p("tenants", "Tenant Directory", "settings", "prototype"),
        ],
        false,
        true,
      ),
      g("organisation", "Organisation", [
        p("companies", "Companies", "list", "read-only"),
        p("structure", "Structure", "list", "live"),
      ]),
      g("users-access", "Users & Access", [
        p("users", "Users", "list", "prototype"),
        p("access-levels", "Access Levels", "report", "live"),
        p("admin-audit", "Activity Log", "report", "prototype"),
      ]),
    ],
  },
  {
    id: "configuration",
    code: "CF",
    label: "System Configuration & Extensibility",
    shortLabel: "Configuration",
    description: "Company setup, sequences, dimensions, custom fields, localisation, features and configurable views.",
    category: "Platform & governance",
    modes: allModes,
    groups: [
      g("core-setup", "Core Setup", [
        p("configuration-home", "Configuration Home", "dashboard"),
        p("company-fiscal-currency", "Company Setup", "settings", "live"),
        p("numbering-sequences", "Numbering Sequences", "settings"),
        p("dimensions", "Dimensions", "settings"),
        p("custom-fields", "Custom Fields", "settings"),
        p("validation-rules", "Validation & Default Rules", "settings"),
      ]),
      g("experience", "Experience & Features", [
        p("module-settings", "Module Settings", "settings"),
        p("localisation", "Localisation, Language & RTL", "settings"),
        p("feature-flags", "Feature Flags & Entitlements", "settings"),
        p("form-view-config", "Form & View Configuration", "settings"),
        p("configuration-versions", "Configuration Versions"),
        p("change-impact", "Change Impact & Audit", "report"),
      ]),
    ],
  },
  {
    id: "approvals",
    code: "WF",
    label: "Workflow / Approvals / SoD",
    shortLabel: "Approvals",
    description:
      "Unified approval inbox, routing, thresholds, segregation of duties, escalation and workflow monitoring.",
    category: "Platform & governance",
    modes: allModes,
    groups: [
      g("my-work", "My Work", [
        p("approval-dashboard", "Approval Dashboard", "dashboard"),
        p("my-approvals", "My Approvals"),
        p("approval-detail", "Approval Detail", "approval"),
        p("delegations", "Delegations & Out of Office", "settings"),
      ]),
      g("design", "Workflow Design", [
        p("workflow-definitions", "Workflow Definitions"),
        p("approval-matrices", "Approval Matrix Editor", "form"),
        p("routing-simulation", "Threshold & Routing Simulation", "workflow"),
        p("sod-policies", "Segregation of Duties Policies", "settings"),
      ]),
      g("monitoring", "Monitoring", [
        p("escalations", "Escalations"),
        p("workflow-monitor", "Workflow Monitor", "workflow"),
        p("failed-workflows", "Failed & Stuck Instances"),
        p("workflow-reports", "Workflow Audit & Reports", "report"),
      ]),
    ],
  },
  {
    id: "notifications",
    code: "NT",
    label: "Notifications",
    shortLabel: "Notifications",
    description: "Actionable notification centre, preferences, templates, routing, channels and delivery monitoring.",
    category: "Platform & governance",
    modes: allModes,
    groups: [
      g("inbox", "Inbox", [
        p("notification-centre", "Notification Centre", "dashboard"),
        p("notification-detail", "Notification Detail", "detail"),
        p("digests", "Digests & Inbox"),
      ]),
      g("preferences", "Preferences", [
        p("notification-preferences", "User Preferences", "settings"),
        p("notification-templates", "Template Editor", "form"),
        p("event-routing", "Event & Routing Rules", "settings"),
        p("channel-setup", "Channel & Escalation Setup", "settings"),
      ]),
      g("delivery", "Delivery", [
        p("delivery-log", "Delivery Log & Retry", "workflow"),
        p("notification-reports", "Notification Reports", "report"),
      ]),
    ],
  },
  {
    id: "integrations",
    code: "IG",
    label: "Integrations",
    shortLabel: "Integrations",
    description: "Mock connection catalogue, API clients, webhooks, mappings, runs, retries and monitoring.",
    category: "Platform & governance",
    modes: allModes,
    groups: [
      g("connections", "Connections", [
        p("integration-dashboard", "Integration Dashboard", "dashboard"),
        p("integration-catalogue", "Integration Catalogue"),
        p("connection-setup", "Connection Setup", "form"),
        p("api-clients", "API Clients & Scopes"),
        p("webhooks", "Webhook Subscriptions"),
        p("data-mapping", "Data Mapping", "form"),
        p("connection-test", "Connection Test", "workflow"),
      ]),
      g("operations", "Integration Operations", [
        p("integration-runs", "Integration Runs"),
        p("message-detail", "Message & Event Detail", "detail"),
        p("retry-queue", "Error, Retry & Dead-letter Queue", "workflow"),
        p("credential-rotation", "Credential Rotation", "settings"),
        p("usage-limits", "Usage & Rate Limits", "report"),
        p("integration-audit", "Monitoring & Audit", "report"),
      ]),
    ],
  },
  {
    id: aiAssistantRoute.moduleId,
    code: "AI",
    label: "AI Assistant",
    shortLabel: "AI Assistant",
    description: "Human-controlled assistance, extraction, explanations, confidence, feedback and AI governance.",
    category: "Command centre",
    modes: allModes,
    groups: [
      g("assistant", "Assistant", [
        p(aiAssistantRoute.pageId, "AI Assistant", "dashboard"),
        p("suggestion-review", "Suggestion Review", "approval", "prototype", true),
        p("extraction-review", "Document Extraction Review", "approval", "prototype", true),
        p("explanations", "Explanation & Forecast", "report", "prototype", true),
        p("human-handoff", "Human Approval Handoff", "workflow", "prototype", true),
      ]),
      g(
        "governance",
        "AI Governance",
        [
          p("ai-automations", "Automation Catalogue", "list"),
          p("ai-policy", "Model & Policy Configuration", "settings"),
          p("source-confidence", "Source & Confidence Viewer", "detail"),
          p("ai-feedback", "Evaluation & Feedback", "form"),
          p("ai-audit", "AI Audit & Usage", "report"),
        ],
        true,
      ),
    ],
  },
  {
    id: "audit",
    code: "AU",
    label: "Audit & Compliance",
    shortLabel: "Audit",
    description:
      "Immutable-looking prototype evidence for transactions, sessions, permissions, approvals and controls.",
    category: "Platform & governance",
    modes: allModes,
    groups: [
      g("audit", "Audit", [
        p("audit-dashboard", "Audit Dashboard", "dashboard"),
        p("audit-explorer", "Audit Explorer"),
        p("audit-event-detail", "Audit Event Detail", "detail"),
        p("transaction-history", "Transaction History", "report"),
        p("login-sessions", "Login & Session Audit", "report"),
        p("permission-audit", "Permission & Access Audit", "report"),
        p("master-data-changes", "Master-data Change Review", "approval"),
      ]),
      g("compliance", "Compliance", [
        p("approval-evidence", "Approval Evidence", "detail"),
        p("evidence-packs", "Compliance Evidence Packs", "report"),
        p("audit-retention", "Retention & Legal Hold", "settings"),
        p("control-exceptions", "Control Exceptions & Alerts", "approval"),
      ]),
    ],
  },
  {
    id: "migration",
    code: "MG",
    label: "Data Migration & Cutover",
    shortLabel: "Migration",
    description: "Visual cutover project, templates, mapping, validation, reconciliation, sign-off and hypercare.",
    category: "Platform & governance",
    modes: allModes,
    groups: [
      g("migration", "Migration", [
        p("migration-dashboard", "Migration Dashboard", "dashboard"),
        p("migration-projects", "Migration Projects"),
        p("migration-project", "Migration Project Detail", "detail"),
        p("object-templates", "Object & Template Catalogue"),
        p("file-profile", "File Upload & Profile", "form"),
        p("field-mapping", "Field Mapping", "form"),
        p("validation-dry-run", "Validation & Dry Run", "workflow"),
        p("error-correction", "Error Correction"),
      ]),
      g("cutover", "Cutover", [
        p("load-monitor", "Load Monitor", "workflow"),
        p("migration-reconciliation", "Migration Reconciliation", "report"),
        p("migration-signoff", "Migration Sign-off", "approval"),
        p("cutover-plan", "Cutover & Freeze Plan", "workflow", "coming-soon"),
        p("parallel-rollback", "Parallel Run & Rollback", "workflow", "coming-soon"),
        p("hypercare", "Hypercare Dashboard", "dashboard"),
      ]),
    ],
  },
  {
    id: "mobile",
    code: "MB",
    label: "Mobile",
    shortLabel: "Mobile",
    description: "Responsive mobile workspace for approvals, stock, expenses, time, field service and offline review.",
    category: "Platform & governance",
    modes: allModes,
    groups: [
      g("mobile-work", "Mobile Work", [
        p("mobile-home", "Mobile Home", "dashboard"),
        p("mobile-approvals", "Mobile Approvals", "approval"),
        p("barcode-scan", "Barcode & QR Scan", "form"),
        p("mobile-stock", "Receive, Move & Count Stock", "workflow"),
        p("mobile-expense", "Expense Capture", "form"),
        p("mobile-timesheet", "Timesheet", "form"),
        p("mobile-leave", "Leave & Attendance", "form"),
        p("field-service", "Field-service Task", "detail"),
        p("mobile-directory", "Customer & Supplier Lookup"),
        p("mobile-notifications", "Mobile Notifications"),
      ]),
      g("offline-security", "Offline & Security", [
        p("offline-queue", "Offline Queue & Conflict", "workflow", "coming-soon"),
        p("mobile-security", "Mobile Security & Settings", "settings"),
      ]),
    ],
  },
] as const satisfies readonly PrototypeModule[];

export const PROTOTYPE_MODULE_COUNT = prototypeModules.length;

export interface FlattenedPrototypePage extends PrototypePage {
  moduleId: string;
  moduleLabel: string;
  moduleCode: string;
  moduleDescription: string;
  groupId: string;
  groupLabel: string;
  groupHiddenFromNavigation: boolean;
}

export const prototypePageIndex: readonly FlattenedPrototypePage[] = prototypeModules.flatMap((module) =>
  module.groups.flatMap((group) =>
    group.pages.map((page) => ({
      ...page,
      moduleId: module.id,
      moduleLabel: module.label,
      moduleCode: module.code,
      moduleDescription: module.description,
      groupId: group.id,
      groupLabel: group.label,
      groupHiddenFromNavigation: group.hiddenFromNavigation ?? false,
    })),
  ),
);

export const PROTOTYPE_PAGE_COUNT = prototypePageIndex.filter(
  (page) => !page.hiddenFromNavigation && !page.groupHiddenFromNavigation,
).length;

export function findPrototypeModule(moduleId: string) {
  return prototypeModules.find((module) => module.id === moduleId) ?? prototypeModules[0];
}

/**
 * Pages retired by the simplified sales flow (10 Nov 2026). Old deep links
 * from dashboards, AI insights and bookmarks open the page that replaced them
 * instead of silently falling back to a module's first page.
 */
const retiredPageRedirects: Record<string, readonly [moduleId: string, pageId: string, recordRef?: string]> = {
  "assets:asset-return": ["purchases", "purchase-asset-returns"],
  "assets:asset-refund": ["purchases", "purchase-refunds"],
  // Payroll › Loans & Advances retired 13 Nov 2026: Employee Lifecycle › Loan Requests is the single place.
  "hr:employee-loans": ["hr", "loans-benefits"],
  "finance:accounting-events": ["reports", "journal-register-report"],
  "finance:general-ledger": ["reports", "general-ledger-detail-report"],
  "finance:trial-balance": ["reports", "trial-balance-report"],
  "finance:financial-statements": ["reports", "balance-sheet-report"],
  "finance:finance-audit": ["reports", "journal-register-report"],
  "finance:finance-drilldown": ["reports", "drilldown-explorer"],
  "finance:intercompany": ["reports", "report-catalogue"],
  "finance:consolidation": ["reports", "report-catalogue"],
  "finance:fiscal-periods": ["configuration", "company-fiscal-currency", "fiscal"],
  "finance:period-close": ["configuration", "company-fiscal-currency", "fiscal"],
  "finance:finance-revaluation": ["finance", "currencies-fx", "revaluation"],
  "finance:multi-currency": ["finance", "currencies-fx", "accounting"],
  // Administration simplified (plan D11, 12 Nov 2026). The governed Identity & Access
  // panels stay in code and keep their API; they are no longer reachable from the menu.
  "administration:add-user": ["administration", "users", "new"],
  "administration:user-detail": ["administration", "users"],
  "administration:company-role-assignments": ["administration", "users"],
  "administration:access-review": ["administration", "users"],
  "administration:delegation": ["administration", "users"],
  "administration:security-policies": ["administration", "users"],
  "administration:roles-permissions": ["administration", "access-levels"],
  "administration:editions": ["administration", "access-levels"],
  "administration:module-visibility": ["administration", "access-levels"],
  "administration:prototype-environment": ["administration", "admin-dashboard"],
  "administration:company-detail": ["administration", "companies"],
  "sales:add-quotation": ["sales", "quotations", "new"],
  "sales:quotation-detail": ["sales", "quotations"],
  "sales:add-sales-order": ["sales", "sales-orders", "new"],
  "sales:sales-order-detail": ["sales", "sales-orders"],
  "sales:add-invoice": ["sales", "invoices", "new"],
  "sales:invoice-detail": ["sales", "invoices"],
  "sales:credit-note": ["sales", "invoices"],
  "sales:debit-note": ["sales", "invoices"],
  "sales:batch-invoice": ["sales", "invoices"],
  "sales:proforma-invoice": ["sales", "invoices"],
  "customers:add-customer": ["sales", "customers", "new"],
  "customers:customer-profile": ["sales", "customers"],
  "customers:credit-limit-review": ["sales", "customers"],
  "customers:open-items": ["sales", "invoices"],
  // Customer receipts: listed and entered on Sales → Receipts (also saved from the invoice panel).
  "sales:customer-receipts": ["sales", "receipts"],
  "customers:customer-receipts": ["sales", "receipts"],
  "customers:add-customer-receipt": ["sales", "receipts", "new"],
  "customers:receipt-allocation": ["sales", "receipts"],
  "customers:refund-writeoff": ["sales", "invoices"],
  // Returns & Control removed in the sales review of 11 Nov 2026.
  "sales:sales-returns": ["sales", "invoices"],
  "sales:pricing": ["sales", "quotations"],
  "sales:sales-approvals": ["sales", "quotations"],
  "sales:sales-reports": ["reports", "sales-invoice-detail-report"],
  "customers:ar-ageing": ["reports", "sales-invoice-detail-report"],
  "customers:collections-disputes": ["reports", "sales-invoice-detail-report"],
  "customers:collections-workbench": ["reports", "sales-invoice-detail-report"],
  "customers:customer-statements": ["reports", "sales-invoice-detail-report"],
  "customers:ar-reconciliation": ["reports", "sales-invoice-detail-report"],
};

export function findPrototypePage(
  moduleId: string,
  pageId?: string,
): { module: PrototypeModule; group: PrototypeMenuGroup; page: PrototypePage; redirectRecordRef?: string } {
  if (
    moduleId === "tax" ||
    (moduleId === "reports" &&
      [
        "sales-tax-report",
        "input-output-tax-report",
        "sales-tax-return-report",
        "withholding-tax-report",
        "tax-liability-report",
        "tax-exception-report",
        "tax-summary-report",
        "tax-payable-report",
      ].includes(pageId ?? ""))
  ) {
    moduleId = "finance";
    pageId = "taxes";
  }
  if (
    moduleId === "costing" ||
    (moduleId === "reports" &&
      [
        "cost-centre-report",
        "job-cost-report",
        "standard-actual-cost-report",
        "overhead-absorption-report",
        "cost-variance-report",
      ].includes(pageId ?? ""))
  ) {
    moduleId = "finance";
    pageId = "retired-module";
  }
  const redirect = pageId ? retiredPageRedirects[`${moduleId}:${pageId}`] : undefined;
  if (redirect) return { ...findPrototypePage(redirect[0], redirect[1]), redirectRecordRef: redirect[2] };
  // Revenue and Customers modules retired on 12 Nov 2026: Recurring Bills and
  // Customers now sit in Sales. Old links and bookmarks open the moved page.
  if (moduleId === "revenue") {
    moduleId = "sales";
    pageId = "recurring-bills";
  }
  if (moduleId === "customers") {
    moduleId = "sales";
    // Currency Accounts moved with Customers; every other old page opens the customer list.
    pageId = pageId === "currency-balances" ? "currency-balances" : "customers";
  }
  if (moduleId === "suppliers") {
    moduleId = "purchases";
    pageId = ["suppliers", "add-supplier", "supplier-profile", "supplier-onboarding", "bank-verification"].includes(
      pageId ?? "",
    )
      ? "suppliers"
      : ["payment-proposals", "payment-approval"].includes(pageId ?? "")
        ? "multi-vendor-payments"
        : pageId === "payment-request"
          ? "add-payment"
          : "purchase-bills";
  }
  if (moduleId === "inventory") {
    const aliases: Record<string, string> = {
      items: "products",
      "add-item": "add-product",
      "item-detail": "product-detail",
      "warehouse-editor": "add-warehouse",
    };
    pageId = aliases[pageId ?? ""] ?? pageId;
  }
  if (moduleId === "purchases") {
    const aliases: Record<string, string> = {
      "requisition-detail": "add-requisition",
      "requisition-approval": "purchase-requisitions",
      "budget-check": "purchase-requisitions",
      "supplier-quotations": "rfqs",
      "bid-comparison": "rfqs",
      "supplier-evaluation": "rfqs",
      "award-recommendation": "rfqs",
      "purchase-order-detail": "add-purchase-order",
      "purchase-order-approval": "purchase-orders",
      "gate-inward-pass": "add-goods-receipt",
      "quality-handoff": "goods-receipts",
      "service-entry": "add-goods-receipt",
      "three-way-match": "purchase-bills",
      "match-exceptions": "purchase-bills",
      "supplier-returns": "purchase-returns",
      "procurement-reports": "purchase-orders",
    };
    pageId = aliases[pageId ?? ""] ?? pageId;
  }
  const selectedModule = findPrototypeModule(moduleId);
  const page =
    selectedModule.groups.flatMap((group) => group.pages).find((item) => item.id === pageId) ??
    selectedModule.groups[0].pages[0];
  const group =
    selectedModule.groups.find((item) => item.pages.some((candidate) => candidate.id === page.id)) ??
    selectedModule.groups[0];
  return { module: selectedModule, group, page };
}
