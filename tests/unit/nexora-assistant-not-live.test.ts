import { describe, expect, it } from "vitest";
import { matchMoveRequest, matchStepRequest } from "../../server/api/src/modules/assistant/actions/requests.js";
import { knowledgePassages, searchKnowledge } from "../../server/api/src/modules/assistant/knowledge/index.js";
import { notLiveModule, notLiveModules } from "../../server/api/src/modules/assistant/not-live.js";

/**
 * Phase N: modules whose screens are previews answer "… isn't available in Nexora yet". Nothing is
 * created or looked up, and no help answer describes or links their pages (D19). One test per module,
 * then the live neighbours that share their words.
 */
const refused = (question: string) => matchMoveRequest(question)?.message ?? "";

describe("Phase N: not-live modules", () => {
  const cases: [string, RegExp, string[]][] = [
    [
      "operations",
      /^Operations .* isn't available in Nexora yet/,
      ["list operational work orders", "show open incidents", "shift handover", "daily operations board"],
    ],
    [
      "quality",
      /^Quality Management .* isn't available in Nexora yet/,
      ["list inspections", "raise a non-conformance", "open CAPAs", "quarantined stock", "quality dashboard"],
    ],
    [
      "crm",
      /^CRM .* isn't available in Nexora yet/,
      ["list leads", "add a lead", "show the opportunity pipeline", "sales forecast", "log a call with Summit Foods"],
    ],
    [
      "projects",
      /^Projects & Professional Services .* isn't available in Nexora yet/,
      ["project profitability", "WBS for PRJ-001", "milestone billing", "project WIP", "timesheets"],
    ],
    [
      "resources",
      /^Resource Management .* isn't available in Nexora yet/,
      ["resource utilisation", "who is on the bench", "allocation requests", "capacity calendar"],
    ],
    [
      "support",
      /^Helpdesk \/ Support \/ AMC .* isn't available in Nexora yet/,
      ["list open tickets", "create a support ticket", "SLA breaches", "AMC contracts due for renewal"],
    ],
    [
      "documents",
      /^Document Management .* isn't available in Nexora yet/,
      ["upload a document", "document library", "documents expiring this month", "legal holds"],
    ],
    [
      "expenses",
      /^Expense Management .* isn't available in Nexora yet/,
      ["pending expense approvals", "corporate card transactions", "cash advances to employees", "mileage claims"],
    ],
    [
      "dashboard",
      /^The role dashboards .* aren't available in Nexora yet: their screens are previews/,
      ["CFO dashboard", "sales manager dashboard", "warehouse dashboard"],
    ],
  ];
  for (const [id, wording, questions] of cases)
    it(`${id}: said plainly, nothing created, with the nearest live thing`, () => {
      for (const question of questions) {
        expect(notLiveModule(question)?.id, question).toBe(id);
        expect(refused(question), question).toMatch(wording);
        expect(matchStepRequest(question), question).toBeUndefined();
      }
    });

  it("names the nearest live thing where there is one", () => {
    expect(refused("list leads")).toMatch(/ask "list quotations"/);
    expect(refused("CFO dashboard")).toMatch(/ask "how is the business doing"/);
    expect(refused("cash advances to employees")).toMatch(/Salary advances and loans are in HR › Payroll/);
  });

  it("leaves the live features that share their words alone", () => {
    for (const question of [
      "Approve salary SLA-001",
      "Continue NCR-0012",
      "what is the lead time for PRD-001",
      "my leave entitlement",
      "show the hiring pipeline",
      "budget forecast for FY2026-27",
      "top 5 vehicles by mileage",
      "my salary advances",
      "list reporting projects",
      "budget for project PRJ-001",
      "create a work order",
      "capacity utilisation of work centres",
      "supplier performance",
      "how is the business doing",
      "admin dashboard",
      "upload a bank statement",
      "upload a document for employee EMP-001",
    ])
      expect(notLiveModule(question), question).toBeUndefined();
  });

  it("D19: help describes a not-live module in one passage, with no pages and no links", () => {
    for (const entry of notLiveModules) {
      const passages = knowledgePassages.filter(
        (passage) => passage.id === `module:${entry.id}` || passage.id.startsWith(`page:${entry.id}/`),
      );
      expect(
        passages.map((passage) => passage.id),
        entry.id,
      ).toEqual([`module:${entry.id}`]);
      expect(passages[0]!.links).toEqual([]);
      expect(passages[0]!.text).toMatch(/available in Nexora yet/);
    }
    expect(searchKnowledge("how do I add a lead in the lead inbox")[0]?.id).toBe("module:crm");
    expect(knowledgePassages.flatMap((passage) => passage.links).map((link) => link.module_id)).not.toEqual(
      expect.arrayContaining(notLiveModules.map((entry) => entry.id)),
    );
  });
});
