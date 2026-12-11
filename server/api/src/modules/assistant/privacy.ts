import { assistantHelpLinkLimit, type AssistantAnswer } from "@nexora/contracts";
import { asksHowTo } from "./guards.js";
import { searchKnowledge } from "./knowledge/index.js";

/**
 * The privacy guard (assistant plan, Phase F7). Questions about people (employees,
 * payroll, attendance, leave, recruitment, drivers) never go to Gemini: names, pay and
 * absences are personal data, and redaction cannot reliably find a name. They are
 * answered only by the rule grammar and the private action definitions; anything those
 * can't read gets guidance from Nexora's own help text, searched locally.
 */
const peopleWords = new RegExp(
  String.raw`\b(?:${[
    "employees?",
    "staff",
    "workers?",
    "personnel",
    "headcount",
    "hires?",
    "hiring",
    "hired",
    "joiners?",
    "leavers?",
    "onboard(?:ing)?",
    "recruit(?:ment|ing|s)?",
    "candidates?",
    "applicants?",
    "interviews?",
    "job offers?",
    "requisitions? for (?:staff|hiring)",
    // "The payroll bank account" is a bank account, not payroll.
    "payroll(?! (?:bank|account|cash)\\b)",
    "payslips?",
    "pay ?slips?",
    "salar(?:y|ies)",
    "wages?",
    "allowances?",
    "bonus(?:es)?",
    "increments?",
    "attendance",
    "absent(?:ees?)?",
    "absences?",
    "check[- ]?ins?",
    "late comers?",
    "overtime",
    "shifts?",
    "leaves?",
    "leave balances?",
    "sick days?",
    "vacations?",
    "holidays? taken",
    "probation",
    "promot(?:e|ed|ion|ions)",
    "demot(?:e|ed|ion)",
    "resign(?:ed|ation|ations)?",
    "terminat(?:e|ed|ion|ions)",
    "dismiss(?:ed|al)?",
    "fire[ds]?",
    "clearance",
    // H10: open exits and who is leaving.
    "(?:pending|open|upcoming|outstanding|ongoing) (?:exits?|exit cases|offboarding)",
    "(?:who is|who's|who are) (?:leaving|about to leave|going to leave|serving (?:their |a )?notice)",
    "last working days?",
    "offboard(?:ing)?",
    "final settlement",
    // H11: the signed-in employee's own records, goals, training requests and gaps, settlements.
    "my (?:latest |last )?(?:pay ?slips?|leave|loans?|salary advances?|advances?)",
    "(?:performance )?goals (?:of|for)",
    "(?:'s|’s) (?:performance )?goals",
    "(?:training|learning) (?:requests?|gaps?)",
    "(?:mandatory|compliance) training",
    "settlements?(?: statements?)?",
    // D20: an employee's expense claims and reimbursements.
    "expense (?:claims?|reimbursements?)",
    "claim (?:back )?(?:my |our |the |an? |for )?(?:[a-z]+ )?expenses?",
    "reimburse(?:d|ment|ments)?",
    "appraisals?",
    "performance reviews?",
    "emergency contacts?",
    "next of kin",
    "cnic",
    "date of birth",
    "drivers?",
    // Phase MD: Security's users, who holds a role and the audit of who changed what.
    "users?",
    "user accounts?",
    "role holders?",
    "holders? of",
    "who (?:has|holds|is assigned)(?: got)? (?:the |a )?[a-z ]{1,60} role",
    "my roles?",
    "roles? (?:do i|does|of|for|held by)",
    "audit (?:events?|log|trail|entries)",
    "driving licen[cs]es?",
    "licen[cs]e expiry",
    // Phase H: HR steps and records named without an HR word.
    "suspen(?:d|ded|sion)",
    "reinstate[ds]?",
    "placements?",
    "designations?",
    "job grades?",
    "reporting managers?",
    "manpower",
    "job openings?",
    "lifecycle cases?",
    "attrition",
    "(?:reporting )?manager changes?",
    "(?:the |a |new )?(?:reporting )?manager (?:of|for)",
    "work[- ]?location changes?",
    "relocat(?:e|ed|ion)",
    "(?:approve|reject|decline|request|raise) (?:the |a )?transfer(?: request)? (?:for|of)",
    "transfer (?:the )?employee",
    // H5: an employee's own record — a draft's details, contacts, previous employment.
    "previous employment",
    "employment history",
    "work experience",
    "previous (?:jobs?|employers?)",
    "(?:edit|change|update|correct|fix|amend) (?:the )?(?:employee )?drafts?",
    "(?:contacts?|contact details|phone(?: numbers?)?|mobile(?: numbers?)?|e-?mail(?: address)?|first name|middle name|last name|surname|preferred name|joining date|date of joining) (?:of|for) (?!(?:the |our |a )?(?:customers?|clients?|suppliers?|vendors?|banks?|company|warehouses?)\\b)",
    // H6: recruitment steps named without an HR word.
    "shortlist(?:ed|ing)?",
    "job applications?",
    "offer letters?",
    "vacanc(?:y|ies)",
    "(?:job |employment )?offers? (?:for|to) (?!(?:the |our |a )?(?:customers?|clients?|suppliers?|vendors?)\\b)",
    "assessment results?",
    // H7: attendance named without an HR word.
    "punch(?:es|ed)?",
    "missed (?:check[- ]?(?:in|out)|punch)",
    "extra hours",
    "(?:attendance |punch |time )?corrections? (?:for|of) (?!(?:the |a )?(?:journal|invoice|bill|payment|receipt|entry|entries|stock)\\b)",
    "regulari[sz]ations?",
    "late (?:arrivals?|today|yesterday)",
    "(?:who|which (?:employees|staff|people)) (?:is|are|was|were|came) (?:late|absent|missing)",
    "(?:who|which (?:employees|staff|people)|how many (?:employees|staff|people|new hires)?) ?(?:has |have )?(?:joined|started|left|resigned|(?:were |was |got )?terminated|exited)",
    // H9: payroll named without a payroll word.
    "pay components?",
    "salary (?:structures?|advances?|revisions?)",
    "(?:employee|staff) (?:loans?|advances?)",
    "loan (?:balances?|recover(?:y|ies)|instalments?) (?:of|for)",
    "(?:loans?|salary advances?|payroll adjustments?) (?:of|for|to) (?!(?:the|this|that|next|last)\\b)",
    "(?:give|grant|issue|request|lend) (?:a |an )?(?:new )?(?:loan|advance)(?: of [\\d,.]+)? (?:to|for) (?!(?:the |a |our )?(?:customers?|clients?|suppliers?|vendors?|company|bank)\\b)",
    "net pay",
    "payment batch(?:es)?",
    "(?:earnings?|deductions?) (?:called|named)",
    "(?:'s|’s) (?:loans?|(?:salary )?advances?)",
    // HR record codes: employees, salaries, movements, leave, attendance, recruitment, lifecycle cases. Not PRD-:
    // payroll periods share it with products (PRD-001), and "payroll" already marks a payroll period (Step 7).
    "(?:emp|sla|hir|asg|trf|prm|rmc|wlc|opc|lvr|acr|ot|shf|sas|lt|lbp|pay|sal|adj|ln|adv|ppl|mrq|jop|can|apl|ofr|int|asm|onb|prb|rsg|trm|clr|stl)-\\d{2,10}",
  ].join("|")})\b`,
  "i",
);

/**
 * Moving or promoting someone by name, with no HR word in it: "transfer Ali Raza to
 * Lahore", "promote Sara Khan as manager", "move Ali to the Karachi branch". Money,
 * stock and records moved this way start with a number, a code or a lowercase word.
 */
const personMove =
  /\b(?:[Tt]ransfer|[Mm]ove|[Pp]romote|[Aa]ssign|[Rr]eassign|[Rr]elocate|[Ss]econd)\s+(?!(?:The|A|An|All|My|Our|This|That|Bank|Cash|Stock|Funds?|Money|PKR|USD|EUR)\b)[A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2}\s+(?:to|from|as|into|under)\b/;

/** Whether a question is about people (HR, payroll, attendance, leave, recruitment, drivers). */
export function aboutPeople(question: string) {
  return peopleWords.test(question) || personMove.test(question);
}

/**
 * The question to send to Gemini, or undefined when it must stay inside Nexora; and
 * the earlier questions it may see, leaving out any that were about people.
 */
export function forGemini(question: string, prior: readonly string[]) {
  return {
    question: aboutPeople(question) ? undefined : question,
    prior: prior.filter((earlier) => !aboutPeople(earlier)),
  };
}

const secrets = /\bpass(?:words?|codes?|phrases?)\b|\b(?:login|sign-in) (?:details|credentials)\b|\bcredentials?\b/i;

/**
 * The answer to a question about people that the rule grammar couldn't read: Nexora's own
 * guide to the topic for a how-to, otherwise that it can't be read here and what can be
 * (test report 2026-12-10, issue 7: the answer first, and no unrelated page).
 */
export function privateGuidance(question: string): AssistantAnswer {
  // Pages and field lists match on stray words ("employees"), so only written guides are quoted.
  const guide = searchKnowledge(question, 3).find((passage) => passage.id.startsWith("guide:"));
  const links = (guide?.links ?? []).slice(0, assistantHelpLinkLimit);
  if (secrets.test(question) && /\b(?:show|list|give|tell|reveal|what|send)\b/i.test(question) && !asksHowTo(question))
    return {
      status: "help",
      message: "I can't show passwords or sign-in details: Nexora never reveals them.",
      links: [],
    };
  if (guide && asksHowTo(question)) return { status: "help", message: firstSentences(guide.text), links };
  return {
    status: "help",
    message:
      'I can\'t answer that from your HR records yet. I can tell you, for example, "how many registered employees are there?", "list employees in Finance", "who is on leave today?" or "what is the payroll total?".' +
      (guide ? ` For the rest, see ${guide.title}.` : ""),
    links,
  };
}

/** The first two sentences of a help passage (at most 600 characters). */
function firstSentences(text: string) {
  const sentences = text.replace(/\s+/g, " ").match(/[^.!?]+[.!?]+/g) ?? [text];
  return sentences.slice(0, 2).join("").trim().slice(0, 600);
}
