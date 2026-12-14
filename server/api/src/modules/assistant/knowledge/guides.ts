/**
 * Hand-written guidance about Nexora, reviewed against the code. A page is written
 * as {{module/page}} and rendered as its real menu path; links name working pages
 * only. A unit test fails when a guide names a page or field that does not exist.
 *
 * Sources: the page routing in app/shell/prototype-content.tsx (which pages are
 * connected to the API), the contract schemas, and the workflow rules the Scale
 * Test seeder had to follow (scripts/assistant-dataset/README.md).
 */
export interface Guide {
  id: string;
  title: string;
  keywords: string;
  text: string;
  /** Pages to link, as [module id, page id]; each must be a verified working page. */
  pages: readonly (readonly [string, string])[];
  /** The create schemas this guide explains, so their field lists link to the same pages. */
  fields?: readonly string[];
}

/**
 * Pages confirmed to load or save real records through the Nexora API (not
 * prototype screens). Only these are ever linked from help answers.
 */
export const verifiedPages: readonly { module_id: string; page_id: string }[] = (
  [
    [
      "sales",
      ["quotations", "sales-orders", "pick-pack-delivery", "invoices", "recurring-bills", "receipts", "customers"],
    ],
    [
      "purchases",
      [
        "purchase-requisitions",
        "rfqs",
        "purchase-orders",
        "goods-receipts",
        "purchase-bills",
        "payments",
        "multi-vendor-payments",
        "suppliers",
      ],
    ],
    ["inventory", ["stock-movements", "units-of-measure", "warehouses", "stock-transfers", "products"]],
    [
      "banking",
      [
        "account-balances",
        "bank-payments",
        "bank-receipts",
        "transfers",
        "import-statement",
        "bank-reconciliation",
        "revaluation",
      ],
    ],
    [
      "finance",
      [
        "coa-categories",
        "coa-sections",
        "nominals",
        "taxes",
        "reporting-projects",
        "reporting-locations",
        "currencies-fx",
        "journal-register",
      ],
    ],
    [
      "assets",
      [
        "assets-dashboard",
        "assets",
        "asset-classes",
        "asset-policies",
        "asset-transfer",
        "asset-maintenance",
        "asset-verification",
        "asset-revaluation",
        "asset-disposal",
        "depreciation-run",
        "asset-reports",
      ],
    ],
    [
      "budget",
      [
        "planning-dashboard",
        "scenarios",
        "budget-models",
        "budget-entry",
        "budget-import",
        "budget-approval",
        "forecasts",
        "commitment-control",
        "budget-availability",
        "budget-actual",
        "planning-reports",
      ],
    ],
    ["fleet", ["vehicles", "drivers", "fuel-register", "maintenance-entries", "fuel-efficiency"]],
    ["manufacturing", ["boms", "production-plans", "production-orders"]],
    [
      "hr",
      [
        "employees",
        "employee-record",
        "positions-org",
        "organisation-masters",
        "org-structure",
        "designations",
        "jobs",
        "job-grades",
        "cost-centres",
        "work-locations",
      ],
    ],
    ["administration", ["companies", "structure"]],
  ] as const
).flatMap(([module_id, pages]) => pages.map((page_id) => ({ module_id, page_id })));

export const guides: readonly Guide[] = [
  {
    id: "nexora-overview",
    title: "What Nexora ERP is",
    keywords: "about nexora xyric erp platform modules overview what is",
    text: "Nexora is an ERP platform developed by Xyric. It runs a company's sales, purchases, inventory, banking, accounting, fixed assets, budgets, fleet, manufacturing and HR in one system, for one or more companies in an organisation. Documents move through drafts, approvals and posting, and posted documents create the accounting entries. Each company has its own base currency, fiscal calendar and time zone.",
    pages: [],
  },
  {
    id: "assistant-overview",
    title: "What the Nexora AI Assistant can do",
    keywords: "assistant ai chat help what can you do capabilities",
    text: "The Nexora AI Assistant answers questions from your company's own Nexora records, with links to each record it used: for example a document's status or total, counts and filtered lists, overdue or unpaid invoices, low stock, bank balances, revenue, profit and sales totals for a period. It explains how Nexora works and where to find things, and gives recommendations based only on your company's figures. It works in English only and answers only about Nexora. It never shows records you are not allowed to see, and each conversation stays private to you within the selected company.",
    pages: [],
  },
  {
    id: "approvals",
    title: "Drafts, approvals and posting (maker, checker and poster)",
    keywords:
      "approve approval submit post posting draft maker checker poster segregation duties workflow reject why cannot approve own",
    text: "Most documents in Nexora start as a draft. The person who creates a draft (the maker) submits it for approval, and an approver (the checker) approves or rejects it. Accounting effects are posted in a separate step. For bank payments, bank receipts and their postings the maker, the checker and the poster must be three different people, so you cannot approve or post your own document. Approved documents cannot simply be edited: you reverse or cancel them through their own action, which keeps the audit trail.",
    pages: [],
  },
  {
    id: "sales-cycle",
    title: "The sales cycle: quotation to invoice and receipt",
    keywords:
      "sales quotation order delivery invoice receipt customer payment convert next document credit note return",
    text: "Sales documents follow quotation, sales order, delivery and invoice. Create a quotation in {{sales/quotations}}, submit it and have it approved, then convert it into the next document; each document keeps a reference to the one it came from. Orders are in {{sales/sales-orders}} and deliveries in {{sales/pick-pack-delivery}}. A delivery needs stock on hand and uses Prepare stock to create the stock movement. Invoices are in {{sales/invoices}}; after approval, Prepare accounting creates the receivable, which is then submitted, approved and posted. Record a customer's payment in {{sales/receipts}} as a settlement against their open invoices. Credit notes reduce what the customer owes once they are posted and offset against the invoice. Recurring billing is set up in {{sales/recurring-bills}}.",
    pages: [
      ["sales", "quotations"],
      ["sales", "sales-orders"],
      ["sales", "invoices"],
      ["sales", "receipts"],
    ],
    fields: ["salesDocumentInputSchema"],
  },
  {
    id: "credit-notes-returns",
    title: "Credit notes and sales returns",
    keywords: "credit note refund return goods back customer reduce invoice balance cancel invoice",
    text: "Credit notes are created and approved in {{sales/invoices}}, from the invoice they correct. Once a credit note is posted it is offset against the invoice, which reduces what the customer owes. Goods a customer sends back are recorded as a sales return in {{sales/pick-pack-delivery}}, from the delivery they came from; a posted return brings the stock back. An approved invoice is never edited: correct it with a credit note.",
    pages: [
      ["sales", "invoices"],
      ["sales", "pick-pack-delivery"],
    ],
  },
  {
    id: "customers",
    title: "Adding and editing customers",
    keywords: "customer add new create edit client credit limit email phone currency inactive",
    text: "Customers are kept in {{sales/customers}}. Add a customer with a name, a status (active or inactive) and a default currency; tax number, email, phone and address are optional. Only active customers can be given finance terms such as a credit limit, and a customer needs those terms before their invoices can be posted. Making a customer inactive keeps their history but stops new business with them.",
    pages: [["sales", "customers"]],
    fields: ["customerMasterInputSchema"],
  },
  {
    id: "purchase-cycle",
    title: "The purchase cycle: request to payment",
    keywords:
      "purchase request requisition rfq quotation order goods receipt receive bill supplier payment approver procurement",
    text: "Purchases follow request, request for quotation, purchase order, goods receipt, bill and payment. Start with {{purchases/purchase-requisitions}} and name the approver there; later documents inherit it. Each step is submitted and then approved by the assigned approver before the next one is created: {{purchases/rfqs}}, {{purchases/purchase-orders}}, {{purchases/goods-receipts}}, {{purchases/purchase-bills}} and {{purchases/payments}}. For tracked goods the goods receipt must be posted before the bill is recognised. A supplier payment needs the bank account it is paid from. Several suppliers can be paid together in {{purchases/multi-vendor-payments}}.",
    pages: [
      ["purchases", "purchase-requisitions"],
      ["purchases", "purchase-orders"],
      ["purchases", "purchase-bills"],
      ["purchases", "payments"],
      ["purchases", "multi-vendor-payments"],
    ],
    fields: ["savePurchaseInputSchema"],
  },
  {
    id: "suppliers",
    title: "Adding suppliers",
    keywords: "supplier vendor add new create edit risk",
    text: "Suppliers are kept in {{purchases/suppliers}}. A supplier needs a name; tax number, email, phone, address and status are optional. Suppliers can be marked as a payment risk, which is shown when you pay them.",
    pages: [["purchases", "suppliers"]],
    fields: ["supplierInputSchema"],
  },
  {
    id: "products",
    title: "Products, units and low-stock levels",
    keywords:
      "product item add create new sku barcode unit measure low stock reorder level category price cost track inventory",
    text: "Products are managed in {{inventory/products}}. To create a product: 1. Open {{inventory/products}} and choose Add New. 2. Enter the product name and choose the currency. 3. Optionally set the type (goods or service), category, unit, prices, taxes, accounts and the low-stock level. 4. Choose Save, or Save & Close. When a tracked product's on-hand quantity falls below its low-stock level it appears in the low-stock list. Units of measure are maintained in {{inventory/units-of-measure}} and warehouses in {{inventory/warehouses}}.",
    pages: [
      ["inventory", "products"],
      ["inventory", "units-of-measure"],
      ["inventory", "warehouses"],
    ],
    fields: ["productInputSchema", "warehouseInputSchema"],
  },
  {
    id: "stock",
    title: "Stock movements, transfers and valuation",
    keywords: "stock movement adjustment receipt issue transfer warehouse valuation inventory value on hand post",
    text: "Stock changes are recorded in {{inventory/stock-movements}}: create the movement, submit it, approve it and post it; only posted movements change on-hand quantities and the stock valuation. Movements for a product and warehouse must be recorded in date order. Moving stock between warehouses is done in {{inventory/stock-transfers}}. The same page shows stock valuation as of a date.",
    pages: [
      ["inventory", "stock-movements"],
      ["inventory", "stock-transfers"],
    ],
    fields: ["stockMovementInputSchema"],
  },
  {
    id: "bank-payments-receipts",
    title: "Bank payments and bank receipts",
    keywords: "bank payment receipt expense pay record money in out nominal account cash approve post",
    text: "Money paid out of a bank or cash account for an expense is recorded in {{banking/bank-payments}}, and money received that is not a customer payment (for example bank profit or scrap sales) in {{banking/bank-receipts}}. Choose the bank account and posting date and add lines against nominal accounts. The approver is chosen when you submit. The maker, approver and poster must be different people. Customer payments are recorded in {{sales/receipts}} and supplier payments in {{purchases/payments}}, so they settle the open invoices and bills.",
    pages: [
      ["banking", "bank-payments"],
      ["banking", "bank-receipts"],
      ["sales", "receipts"],
      ["purchases", "payments"],
    ],
    fields: ["createBankPaymentRequestSchema", "createBankReceiptRequestSchema"],
  },
  {
    id: "bank-accounts",
    title: "Bank balances, transfers, statements and reconciliation",
    keywords:
      "bank account balance transfer between accounts statement import reconcile reconciliation revaluation foreign currency",
    text: "Current balances of each bank and cash account are shown in {{banking/account-balances}}. Move money between your own accounts in {{banking/transfers}}. Upload a bank statement in {{banking/import-statement}} and match it to your records in {{banking/bank-reconciliation}}. Foreign-currency bank balances are revalued in {{banking/revaluation}}.",
    pages: [
      ["banking", "account-balances"],
      ["banking", "transfers"],
      ["banking", "import-statement"],
      ["banking", "bank-reconciliation"],
    ],
    fields: ["createBankTransferRequestSchema"],
  },
  {
    id: "journals",
    title: "Manual journals",
    keywords: "journal entry manual adjust accrual debit credit post reverse general ledger",
    text: "Journals are listed in {{finance/journal-register}}, including the entries created automatically by posted documents. A manual journal needs a date and balanced debit and credit lines on chart-managed nominal accounts. Create it as a draft, submit it, and the approver approves and posts it in one step. A posted journal is corrected by reversing it, not by editing it.",
    pages: [["finance", "journal-register"]],
    fields: ["createJournalRequestSchema"],
  },
  {
    id: "chart-of-accounts",
    title: "Chart of accounts, taxes, currencies and reporting dimensions",
    keywords:
      "chart of accounts nominal account category section tax rate currency exchange rate fx project location dimension",
    text: "The chart of accounts is organised into {{finance/coa-categories}} and {{finance/coa-sections}}, with the accounts themselves in {{finance/nominals}}. Tax definitions are kept in {{finance/taxes}}. Company currencies and exchange rates are in {{finance/currencies-fx}}. Projects and locations used to tag transactions for reporting are in {{finance/reporting-projects}} and {{finance/reporting-locations}}.",
    pages: [
      ["finance", "nominals"],
      ["finance", "taxes"],
      ["finance", "currencies-fx"],
      ["finance", "reporting-projects"],
    ],
    fields: ["taxInputSchema"],
  },
  {
    id: "fixed-assets",
    title: "Fixed assets: registering, depreciation and disposal",
    keywords:
      "fixed asset register capitalise depreciation dispose disposal transfer maintenance verification impairment class policy",
    text: "Assets are registered from a posted purchase or bank payment line and appear in {{assets/assets}}. The person who creates an asset cannot approve or activate it; another user does. Asset classes and their depreciation settings are in {{assets/asset-classes}}. Monthly depreciation is previewed and posted in {{assets/depreciation-run}}. Transfers, maintenance, physical verification, impairment and disposals are recorded as asset events in {{assets/asset-transfer}}, {{assets/asset-maintenance}}, {{assets/asset-verification}}, {{assets/asset-revaluation}} and {{assets/asset-disposal}}. Lease accounting is not available yet.",
    pages: [
      ["assets", "assets"],
      ["assets", "depreciation-run"],
      ["assets", "asset-disposal"],
    ],
    fields: ["assetCreateSchema"],
  },
  {
    id: "budgets",
    title: "Budgets, approvals and budget versus actual",
    keywords:
      "budget create new set up plan version allocation approve forecast commitment availability actual variance import spread",
    text: "Budgets are planned in {{budget/budget-entry}}: a budget plan belongs to a fiscal calendar and holds versions with monthly allocations per account and dimension. To create a budget: 1. Open {{budget/budget-entry}} and choose New budget. 2. Enter the budget name, choose the fiscal calendar, give a reason and choose Create plan. 3. In the new version, enter a version name, choose Add account line for each account and enter its amounts per period (Apply spread spreads a total). 4. Enter a change reason and choose Save version. 5. Submit the version for approval in {{budget/budget-approval}}, where an independent approver approves it. Workbooks can be uploaded in {{budget/budget-import}}. Versions are submitted and approved in {{budget/budget-approval}}. {{budget/budget-actual}} compares posted actuals with approved allocations, and {{budget/budget-availability}} shows what is left to spend, including purchase commitments.",
    pages: [
      ["budget", "budget-entry"],
      ["budget", "budget-approval"],
      ["budget", "budget-actual"],
    ],
    fields: ["budgetPlanInputSchema"],
  },
  {
    id: "fleet",
    title: "Fleet: vehicles, drivers, fuel and maintenance",
    keywords:
      "fleet vehicle driver fuel log refuel fill-up litres odometer maintenance service efficiency registration licence",
    text: "Vehicles are kept in {{fleet/vehicles}} and drivers in {{fleet/drivers}}; a driver is linked to an employee and needs licence details. To log fuel for a vehicle (a refuel or fill-up), add an entry in {{fleet/fuel-register}} with the vehicle, date, odometer reading, litres and rate per litre; each entry's odometer reading must be higher than the vehicle's last reading, and the date cannot be in the future. Repairs and servicing go in {{fleet/maintenance-entries}}. A vehicle's tools (jack, spanners, first-aid kit) are kept on the vehicle with their condition; a damaged or destroyed tool is replaced by a new one. A vehicle is active, in the workshop or retired; a retired vehicle keeps no driver, a driver drives one vehicle at a time, and an inactive driver has no vehicle. Once fuel is recorded, the odometer a vehicle was added with can't change. {{fleet/fuel-efficiency}} reports consumption per vehicle.",
    pages: [
      ["fleet", "vehicles"],
      ["fleet", "fuel-register"],
      ["fleet", "maintenance-entries"],
      ["fleet", "drivers"],
    ],
    fields: [
      "fleetVehicleInputSchema",
      "fleetDriverInputSchema",
      "fleetFuelEntryInputSchema",
      "fleetMaintenanceInputSchema",
      "fleetToolInputSchema",
    ],
  },
  {
    id: "manufacturing",
    title: "Manufacturing: bills of materials, plans and orders",
    keywords: "manufacturing production bom bill of materials recipe plan order produce finished goods component",
    text: "A bill of materials, kept in {{manufacturing/boms}}, lists the components and quantities for a finished product; each finished product has one bill of materials. Production plans in {{manufacturing/production-plans}} can be converted into manufacturing orders, which are created and approved in {{manufacturing/production-orders}}. Material issued to an order must match the approved bill of materials, including the warehouse.",
    pages: [
      ["manufacturing", "boms"],
      ["manufacturing", "production-orders"],
    ],
    fields: ["bomInputSchema", "manufacturingOrderInputSchema"],
  },
  {
    id: "employees",
    title: "Employees and the organisation structure",
    keywords:
      "employee hire add staff people directory department branch designation organisation structure job grade cost centre",
    text: "Employees are listed in {{hr/employees}}, where the add-employee wizard creates a draft profile that goes through approval before the hire takes effect. Each employee's details are in {{hr/employee-record}}. The organisation structure (company, divisions, branches and departments) is maintained in {{hr/org-structure}}; a branch sits under a division and a department under a branch. Designations, jobs, job grades, cost centres and work locations each have their own list under {{hr/organisation-masters}}.",
    pages: [
      ["hr", "employees"],
      ["hr", "org-structure"],
    ],
    fields: ["createHrEmployeeDraftRequestSchema"],
  },
  {
    id: "companies",
    title: "Companies in an organisation",
    keywords: "company companies switch organisation tenant multi company structure",
    text: "An organisation can hold several companies, each with its own records, currency, fiscal calendar and time zone. You work in one company at a time and choose it from the company selector. The list of companies is shown in {{administration/companies}} and the organisation structure in {{administration/structure}}.",
    pages: [["administration", "companies"]],
  },
];
