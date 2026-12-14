/**
 * Phase N: modules whose screens are previews, not connected to the company's data. A question or
 * request about one is answered plainly ("… isn't available in Nexora yet"), with the nearest live
 * thing to do when there is one. Nothing is created, nothing is looked up, and no help answer links to
 * their pages (see `knowledge/index.ts`). Banking's instruments (cheques, deposits, guarantees, letters
 * of credit, cash forecasts), expense claims and leases already have their own answers.
 *
 * The words are deliberately narrow: live features with similar words keep them. Examples are "lead
 * time", the HR hiring pipeline, budget forecasts, fleet mileage, HR salary advances, manufacturing
 * work orders and capacity, and reporting projects.
 */
export interface NotLiveModule {
  /** The knowledge catalogue's module id, so help never describes its screens as somewhere to go. */
  id: string;
  name: string;
  /** The name is plural ("The role dashboards"). */
  plural?: true;
  pattern: RegExp;
  /** The nearest live thing, when there is one. */
  instead?: string;
}

export const notLiveModules: readonly NotLiveModule[] = [
  {
    id: "operations",
    name: "Operations (work orders, dispatch, incidents and shift handovers)",
    pattern:
      /\boperation(?:al|s) work orders?\b|\b(?:daily )?operations? (?:board|dashboard|reports?)\b|\bdispatch(?: (?:and|&))? (?:assignments?|board)\b|\bexecution checklists?\b|\bcompletion (?:and|&) acceptance\b|\bincidents?\b|\b(?:shift|site)(?: (?:and|&) site)? handovers?\b/i,
    instead: 'Production work orders are manufacturing orders: ask "list manufacturing orders".',
  },
  {
    id: "quality",
    name: "Quality Management (inspections, non-conformance, CAPA and traceability)",
    pattern:
      /\binspections?(?: queue| plans?)?\b|\bnon-?conformances?\b|\bncrs?\b(?![-\d])|\bcapas?\b(?![-\d])|\bcorrective (?:and|&) preventive\b|\bquality (?:plans?|specifications?|approvals?|reports?|dashboard|management|checks?|inspections?)\b|\bquarantin(?:e|ed)\b|\bsupplier quality\b|\btraceability\b|\brecalls?\b/i,
    instead: 'For supplier delivery and quality figures from goods receipts, ask "supplier performance".',
  },
  {
    id: "crm",
    name: "CRM (leads, opportunities, activities and the sales pipeline)",
    pattern:
      /\b(?:list|show|add|new|create|open|qualify|convert|our|my|the|any|all|hot|cold|warm|sales|incoming)(?: an?| the| my| our| all| new)? leads?\b(?! times?\b)|\bleads? (?:inbox|list|qualification|sources?|by|from|this|last)\b|^leads?\??$|\bopportunit(?:y|ies)\b|\bsales pipeline\b|\bopportunity pipeline\b|\bsales forecasts?\b|\bcrm\b|\bproposal handoffs?\b|\blog (?:a |an )?(?:call|meeting|visit|activity)\b|\bactivities (?:and|&) timeline\b|\baccounts (?:and|&) contacts\b/i,
    instead: 'Customers, quotations and sales orders are live: ask "list quotations" or "open sales orders".',
  },
  {
    id: "projects",
    name: "Projects & Professional Services (project budgets, WBS, milestones, billing, WIP and profitability)",
    pattern:
      /\bproject (?:profitability|portfolio|dashboard|reports?|close|closure|setup|contracts?|billing|wip|milestones?|delivery)\b|\bwbs\b|\bwork breakdown\b|\bmilestones?\b|\bt ?& ?m billing\b|\btime (?:and|&) materials?\b|\brevenue (?:and|&) wip\b|\bdelivery board\b|\btime (?:and|&) expense review\b|\btimesheets?\b/i,
    instead:
      'Projects are live as a reporting dimension on entries (ask "list reporting projects"), and budgets by project are in Budget & Planning.',
  },
  {
    id: "resources",
    name: "Resource Management (skills, allocation, utilisation and the bench)",
    pattern:
      /\bresources? (?:management|utili[sz]ation|profiles?|skills?|dashboard|reports?|allocations?|planning|demand)\b|\butili[sz]ation (?:and|&) bench\b|\bon the bench\b|\bbench (?:report|list|strength)\b|\ballocation (?:requests?|planner|approvals?)\b|\bcapacity calendar\b|\bdemand forecasts?\b|\bskills? (?:profiles?|matrix)\b/i,
  },
  {
    id: "support",
    name: "Helpdesk / Support / AMC (tickets, SLAs, AMC contracts and the knowledge base)",
    pattern:
      /\b(?:support|service|help ?desk|open|raise|create|log|list|show|new|pending|closed|resolved|escalated)(?: an?| the| my| our| all)? tickets?\b|\bticket (?:queue|workbench)\b|\bhelp ?desk\b|\bslas?\b(?![-\d])|\bamcs?\b(?![-\d])|\bannual maintenance contracts?\b|\bsupport (?:contracts?|dashboard|reports?)\b|\bservice entitlements?\b|\bentitlement consumption\b|\bknowledge (?:base|search|articles?)\b/i,
    instead: "For help with Nexora itself, ask me how to do something.",
  },
  {
    id: "documents",
    name: "Document Management (the document library, versions, retention and legal holds)",
    pattern:
      /\bdocument (?:library|management|dashboard|audit|templates?|versions?|retention)\b|\bupload (?:a |the |my |our )?(?:documents?|files?)\b(?! (?:for|of|to) (?:an? )?employee)|\bdocuments? (?:expiring|expiry|due for renewal)\b|\blegal holds?\b|\bretention (?:polic(?:y|ies)|holds?|schedules?)\b|\btemplate catalogue\b/i,
    instead: "Bank statements are uploaded in Banking › Bank Statement.",
  },
  {
    id: "expenses",
    name: "Expense Management (claims, approvals, mileage, corporate cards and cash advances)",
    pattern:
      /\bexpense (?:approvals?|polic(?:y|ies)|inbox|dashboard)\b|\bpending expense\b|\bmileage (?:claims?|allowances?|(?:and|&) per ?diem)\b|\bper ?diems?\b|\bcorporate cards?\b|\bcard (?:matching|transactions)\b|\bcash advances?\b|\breceipt (?:capture|ocr)\b/i,
    instead:
      'To record an expense the company has already paid from a bank account, ask "add an expense". Salary advances and loans are in HR › Payroll.',
  },
  {
    id: "dashboard",
    name: "The role dashboards (CEO, CFO, managers' and officers' dashboards)",
    plural: true,
    pattern:
      /\b(?:ceo|cfo|finance manager|production manager|hr manager|purchasing manager|sales manager|sales executive|procurement officer|inventory manager|warehouse|project manager|crm manager|ar manager|ap manager|tax manager|auditor|quality|support|expense|resource|document|planning)(?:'s)? dashboard\b|\baccountant workspace\b|\bkpi drill-?down\b/i,
    instead: 'For the business at a glance from your real figures, ask "how is the business doing".',
  },
];

/** The not-live module a message is about, or undefined. */
export function notLiveModule(text: string): NotLiveModule | undefined {
  return notLiveModules.find((entry) => entry.pattern.test(text));
}

export const notLiveMessage = (entry: NotLiveModule) =>
  `${entry.name} ${entry.plural ? "aren't" : "isn't"} available in Nexora yet: ${entry.plural ? "their" : "its"} screens are previews, not connected to your company's data, so there is nothing I can look up or create there.${entry.instead ? ` ${entry.instead}` : ""}`;
