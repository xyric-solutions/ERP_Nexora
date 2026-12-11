import { describe, expect, it } from "vitest";
import { hrApplicationTransitions, hrInterviewTemplates, type AssistantAnswer } from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import { actionDefinitions, type ActionSources } from "../../server/api/src/modules/assistant/actions/definitions.js";
import {
  confirmAction,
  continueAction,
  startAction,
  type ActionRuntime,
} from "../../server/api/src/modules/assistant/actions/engine.js";
import { zonedInstant } from "../../server/api/src/modules/assistant/actions/hr-recruitment.js";
import {
  matchActionRequest,
  matchResumeRequest,
  matchStepRequest,
} from "../../server/api/src/modules/assistant/actions/requests.js";
import { aboutPeople } from "../../server/api/src/modules/assistant/privacy.js";
import { MemoryActions } from "./assistant-action-memory.js";

/**
 * Phase H (H6): recruitment from the chat — a manpower requisition (draft → submitted →
 * approved), the job opening raised from it, candidates, applications through the pipeline,
 * interviews, assessments and evaluations, the offer (draft → submitted → approved) and the
 * employee draft made from it — through HR's own methods, with HR's maker-checker rule.
 */
const company = "company-a";
const conversationId = "7d1e2f3a-4b5c-4d6e-8f7a-9b0c1d2e3f5d";
const everything = [
  "hr.employee.read",
  "hr.employee.create",
  "hr.employee.update",
  "hr.employee.submit",
  "hr.employee.approve",
  "hr.payroll.salary.read",
];
const actor = (userId = "maker", granted = everything): BankingActorContext =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId, permissions: granted },
  }) as unknown as BankingActorContext;
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });
const stamp = "2026-12-04T09:00:00.000Z";

type Stage = keyof typeof hrApplicationTransitions;
interface Interview {
  id: string;
  code: string;
  kind: keyof typeof hrInterviewTemplates;
  round: number;
  starts_at: string;
  duration_minutes: number;
  mode: "on_site" | "video" | "telephone";
  location: string;
  status: "scheduled" | "completed" | "cancelled" | "no_show";
  version: number;
  template: { id: string; label: string; weight: number }[];
  panel: { user_id: string; name: string }[];
  evaluations: {
    id: string;
    user_id: string;
    scores: Record<string, number>;
    weighted_score: number;
    recommendation: string;
    strengths: string;
    concerns: string;
    submitted_at: string;
  }[];
}

/** HR's recruitment in memory, with the rules HR's repository enforces. */
function fakeHr(options: { grades?: boolean } = {}) {
  const users = [
    { id: "maker", name: "Maya Maker" },
    { id: "checker", name: "Chris Checker" },
    { id: "panel", name: "Pat Panel" },
  ];
  const grades =
    options.grades === false
      ? []
      : [
          {
            id: "g-5",
            company_id: company,
            type: "job_grade",
            code: "GRD-005",
            name: "Senior",
            description: "",
            status: "active",
            grade_level: 5,
            currency_code: "PKR",
            band_minimum: "100000",
            band_midpoint: "150000",
            band_maximum: "200000",
          },
        ];
  const masters: Record<string, Record<string, unknown>[]> = {
    designation: [{ id: "d-1", code: "DSG-001", name: "Accountant", status: "active" }],
    cost_center: [
      {
        id: "cc-1",
        code: "CC-001",
        name: "Head office",
        status: "active",
        payment_route: "payroll",
        pay_cycle: "monthly",
      },
    ],
    work_location: [{ id: "wl-1", code: "LOC-001", name: "Lahore office", status: "active" }],
  };
  const requisitions: Record<string, unknown>[] = [];
  const openings: Record<string, unknown>[] = [];
  const candidates: Record<string, unknown>[] = [];
  const applications: Record<string, unknown>[] = [];
  const workspaces = new Map<string, { interviews: Interview[]; assessments: Record<string, unknown>[] }>();
  const offers: Record<string, unknown>[] = [];
  const drafts: Record<string, unknown>[] = [];
  const calls: string[] = [];
  let next = 0;
  const code = (prefix: string, list: unknown[]) => `${prefix}-${String(list.length + 1).padStart(3, "0")}`;
  const needs = (context: BankingActorContext, permission: string) => {
    if (!context.actor.permissions.includes(permission)) throw fail(403, "You are not permitted to do this.");
  };
  const who = (context: BankingActorContext) => context.actor.userId;
  const find = <T extends Record<string, unknown>>(list: T[], id: string, what: string) => {
    const found = list.find((item) => item.id === id);
    if (!found) throw fail(404, `The ${what} is unavailable.`);
    return found;
  };
  const matches = (item: Record<string, unknown>, search: string | undefined, keys: string[]) =>
    !search ||
    keys.some((key) =>
      String(item[key] ?? "")
        .toLowerCase()
        .includes(search.toLowerCase()),
    );
  const readiness = (id: string) => {
    const space = workspaces.get(id)!;
    const live = space.interviews.filter((entry) => entry.status !== "cancelled");
    const completed = live.filter((entry) => entry.status === "completed");
    const evaluations = completed.flatMap((entry) => entry.evaluations);
    const evaluators = new Set(evaluations.map((entry) => entry.user_id)).size;
    const average = evaluations.length
      ? evaluations.reduce((sum, entry) => sum + entry.weighted_score, 0) / evaluations.length
      : null;
    const blockers: string[] = [];
    if (!live.length) blockers.push("Schedule and complete at least one interview.");
    if (live.some((entry) => entry.status !== "completed"))
      blockers.push("Every non-cancelled interview must be completed.");
    if (evaluators < 2) blockers.push("At least 2 distinct evaluators are required.");
    if (average === null || average < 65) blockers.push("The weighted panel average must be at least 65%.");
    if (space.assessments.some((entry) => entry.mandatory && entry.status !== "passed"))
      blockers.push("Every mandatory assessment must have a passed outcome.");
    return {
      ready: !blockers.length,
      blockers,
      average_score: average,
      evaluators,
      minimum_evaluators: 2,
      threshold: 65,
      policy_version: "recruitment-v1",
    };
  };
  const offerContext = (applicationId: string, except = "") => {
    const application = find(applications, applicationId, "application");
    const opening = find(openings, String(application.opening_id), "opening");
    const requisition = find(requisitions, String(opening.requisition_id), "requisition");
    const blockers: string[] = [];
    if (application.stage !== "selected") blockers.push("The application must be Selected before preparing an offer.");
    if (
      offers.some(
        (offer) =>
          offer.application_id === applicationId &&
          offer.id !== except &&
          ["draft", "submitted", "approved"].includes(String(offer.state)),
      )
    )
      blockers.push("An open or approved offer already exists for this application.");
    return {
      application_id: applicationId,
      application_reference: application.reference,
      candidate_name: application.candidate_name,
      company_name: "Company A",
      opening_id: opening.id,
      opening_title: opening.title,
      opening_reference: opening.reference,
      requisition_id: requisition.id,
      requisition_reference: requisition.reference,
      designation_id: "d-1",
      designation: "Accountant",
      job_grade_id: "g-5",
      job_grade: "Senior",
      employment_setup_id: null,
      employment_setup: null,
      cost_center_id: "cc-1",
      payment_route: "payroll",
      pay_cycle: "monthly",
      branch_id: "br-1",
      branch: "Lahore Branch",
      project: "ERP rollout",
      hiring_basis: "permanent",
      department_id: "dept-5",
      department: "Finance",
      salary_minimum: String(requisition.salary_minimum),
      salary_maximum: String(requisition.salary_maximum),
      currency_code: "PKR",
      positions_authorized: Number(opening.positions_requested),
      positions_reserved: 0,
      today: "2026-12-04",
      blockers,
    };
  };
  const offerDetail = (offer: Record<string, unknown>) => {
    const context = offerContext(String(offer.application_id), String(offer.id));
    const gross = Number(offer.proposed_gross);
    return {
      ...offer,
      outside_range: gross < Number(context.salary_minimum) || gross > Number(context.salary_maximum),
      is_overdue: false,
      context,
      cost_center: "Head office",
      work_location: "Lahore office",
      employment_setup_id: null,
      employment_setup: null,
      payment_route: "payroll",
      pay_cycle: "monthly",
      reporting_manager: null,
      history: [],
    };
  };

  const hr = {
    async listJobGrades() {
      return { items: grades };
    },
    async listMasters(_context: BankingActorContext, query: { type: string }) {
      return { items: masters[query.type] ?? [] };
    },
    async listOrganizationUnits() {
      return {
        items: [
          { id: "dept-5", parent_id: "br-1", type: "department", code: "DEPT-005", name: "Finance", status: "active" },
        ],
      };
    },
    async listRequisitionProjects() {
      return { items: [{ id: "p-1", code: "PRJ-001", name: "ERP rollout" }] };
    },
    async listRequisitionWorkLocations() {
      return { items: [{ id: "wl-1", code: "LOC-001", name: "Lahore office", city: "Lahore", country_code: "PK" }] };
    },
    async listManpowerRequisitions(_context: BankingActorContext, query: { search?: string; state?: string }) {
      return {
        items: requisitions.filter(
          (item) =>
            (!query.state || item.state === query.state) && matches(item, query.search, ["reference", "job_title"]),
        ),
      };
    },
    async createManpowerRequisition(context: BankingActorContext, input: Record<string, unknown>) {
      needs(context, "hr.employee.create");
      calls.push(`requisition ${JSON.stringify(input)}`);
      const id = `mrq-${++next}`;
      const reference = code("MRQ", requisitions);
      requisitions.push({
        id,
        company_id: company,
        reference,
        job_title: input.job_title,
        designation: "Accountant",
        job_grade: "Senior",
        employment_setup_id: null,
        employment_setup: null,
        cost_center_id: input.cost_center_id,
        cost_center: "Head office",
        payment_route: "payroll",
        pay_cycle: "monthly",
        branch: null,
        project_id: input.project_id,
        project: "ERP rollout",
        hiring_basis: input.hiring_basis,
        work_arrangement: input.work_arrangement,
        department: "Finance",
        work_location_id: input.work_location_id ?? null,
        work_location: input.work_location_id ? "Lahore office" : null,
        work_location_city: input.work_location_id ? "Lahore" : null,
        designation_id: input.designation_id,
        job_grade_id: input.job_grade_id,
        department_id: input.department_id,
        positions_requested: input.positions_requested,
        position_type: input.position_type,
        salary_minimum: input.salary_minimum,
        salary_maximum: input.salary_maximum,
        currency_code: input.currency_code,
        target_start_date: input.target_start_date,
        reason: input.reason,
        required_skills: input.required_skills,
        state: "draft",
        created_by: who(context),
        submitted_by: null,
        submitted_at: null,
        decided_by: null,
        decided_at: null,
        decision_reason: null,
        created_at: stamp,
      });
      return { id, reference, state: "draft", company_id: company, audit_event_id: "a", replayed: false };
    },
    async updateManpowerRequisition(context: BankingActorContext, id: string, input: Record<string, unknown>) {
      needs(context, "hr.employee.create");
      const item = find(requisitions, id, "requisition");
      if (item.state !== "draft") throw fail(409, "Only draft requisitions can be edited.");
      calls.push(`update-requisition ${JSON.stringify(input)}`);
      Object.assign(item, {
        job_title: input.job_title,
        positions_requested: input.positions_requested,
        salary_minimum: input.salary_minimum,
        salary_maximum: input.salary_maximum,
      });
      return { id, company_id: company, audit_event_id: "a", replayed: false };
    },
    async submitManpowerRequisition(context: BankingActorContext, id: string) {
      needs(context, "hr.employee.submit");
      const item = find(requisitions, id, "requisition");
      if (item.state !== "draft") throw fail(409, "Only draft requisitions can be submitted.");
      Object.assign(item, { state: "submitted", submitted_by: who(context), submitted_at: stamp });
      return {
        id,
        reference: item.reference,
        state: "submitted",
        company_id: company,
        audit_event_id: "a",
        replayed: false,
      };
    },
    async decideManpowerRequisition(
      context: BankingActorContext,
      id: string,
      input: { decision: string; reason: string },
    ) {
      needs(context, "hr.employee.approve");
      const item = find(requisitions, id, "requisition");
      if (item.state !== "submitted") throw fail(409, "Only submitted requisitions can be decided.");
      if (item.created_by === who(context) || item.submitted_by === who(context))
        throw fail(403, "An independent approver is required.");
      calls.push(`decide ${item.reference} ${input.decision} ${input.reason}`);
      Object.assign(item, { state: input.decision, decided_by: who(context), decision_reason: input.reason || null });
      return {
        id,
        reference: item.reference,
        state: input.decision,
        company_id: company,
        audit_event_id: "a",
        replayed: false,
      };
    },
    async changeManpowerRequisitionState(context: BankingActorContext, id: string, input: { state: string }) {
      const item = find(requisitions, id, "requisition");
      const moves: Record<string, string[]> = {
        draft: ["submitted"],
        submitted: ["draft"],
        approved: ["cancelled"],
        rejected: ["draft"],
        cancelled: ["draft"],
      };
      if (!moves[String(item.state)]!.includes(input.state))
        throw fail(409, `A ${String(item.state)} requisition cannot move to ${input.state}.`);
      if (input.state === "cancelled") needs(context, "hr.employee.approve");
      if (
        input.state === "cancelled" &&
        openings.some((opening) => opening.requisition_id === id && opening.state !== "cancelled")
      )
        throw fail(409, "Cancel or close its job openings before cancelling this requisition.");
      Object.assign(item, { state: input.state });
      return { id, company_id: company, audit_event_id: "a", replayed: false };
    },
    async deleteManpowerRequisition(context: BankingActorContext, id: string) {
      needs(context, "hr.employee.create");
      const item = find(requisitions, id, "requisition");
      if (!["draft", "rejected", "cancelled"].includes(String(item.state))) throw fail(409, "Not deletable.");
      requisitions.splice(requisitions.indexOf(item), 1);
      return { id, company_id: company, audit_event_id: "a", replayed: false };
    },
    async listJobOpenings(_context: BankingActorContext, query: { search?: string; state?: string }) {
      return {
        items: openings.filter(
          (item) => (!query.state || item.state === query.state) && matches(item, query.search, ["reference", "title"]),
        ),
      };
    },
    async createJobOpening(context: BankingActorContext, input: Record<string, unknown>) {
      needs(context, "hr.employee.create");
      const requisition = find(requisitions, String(input.requisition_id), "requisition");
      if (requisition.state !== "approved") throw fail(409, "job opening requires an approved requisition");
      calls.push(`opening ${JSON.stringify(input)}`);
      const id = `jop-${++next}`;
      const reference = code("JOP", openings);
      openings.push({
        id,
        company_id: company,
        reference,
        requisition_id: requisition.id,
        requisition_reference: requisition.reference,
        title: input.title,
        positions_requested: input.positions_requested,
        filled_positions: 0,
        remaining_positions: input.positions_requested,
        channels: input.channels,
        closing_on: input.closing_on ?? null,
        state: "open",
        state_reason: "",
        created_at: stamp,
      });
      return { id, reference, state: "open", company_id: company, audit_event_id: "a", replayed: false };
    },
    async changeJobOpeningState(context: BankingActorContext, id: string, input: { state: string; reason: string }) {
      needs(context, "hr.employee.update");
      const item = find(openings, id, "opening");
      Object.assign(item, { state: input.state, state_reason: input.reason });
      return {
        id,
        reference: item.reference,
        state: input.state,
        company_id: company,
        audit_event_id: "a",
        replayed: false,
      };
    },
    async updateJobOpening(context: BankingActorContext, id: string, input: Record<string, unknown>) {
      needs(context, "hr.employee.update");
      const item = find(openings, id, "opening");
      calls.push(`update-opening ${JSON.stringify(input)}`);
      Object.assign(item, {
        title: input.title,
        positions_requested: input.positions_requested,
        channels: input.channels,
        closing_on: input.closing_on,
        state: input.state,
      });
      return { id, company_id: company, audit_event_id: "a", replayed: false };
    },
    async listCandidates(_context: BankingActorContext, query: { search?: string; status?: string }) {
      return {
        items: candidates.filter(
          (item) =>
            (!query.status || item.status === query.status) &&
            matches(item, query.search, ["reference", "first_name", "last_name", "email"]),
        ),
      };
    },
    async createCandidate(context: BankingActorContext, input: Record<string, unknown>) {
      needs(context, "hr.employee.create");
      if (candidates.some((item) => item.status === "active" && item.email === String(input.email).toLowerCase()))
        throw fail(409, "An active candidate with this email already exists in the selected company.");
      calls.push(`candidate ${JSON.stringify(input)}`);
      const id = `can-${++next}`;
      const reference = code("CAN", candidates);
      candidates.push({
        id,
        company_id: company,
        reference,
        first_name: input.first_name,
        last_name: input.last_name,
        display_name: `${String(input.first_name)} ${String(input.last_name)}`,
        email: String(input.email).toLowerCase(),
        phone: input.phone,
        source: input.source,
        status: "active",
        created_at: stamp,
      });
      return { id, reference, status: "active", company_id: company, audit_event_id: "a", replayed: false };
    },
    async changeCandidateStatus(context: BankingActorContext, id: string, input: { status: string }) {
      needs(context, "hr.employee.update");
      const item = find(candidates, id, "candidate");
      item.status = input.status;
      return {
        id,
        reference: item.reference,
        status: input.status,
        company_id: company,
        audit_event_id: "a",
        replayed: false,
      };
    },
    async updateCandidate(context: BankingActorContext, id: string, input: Record<string, unknown>) {
      needs(context, "hr.employee.update");
      const item = find(candidates, id, "candidate");
      calls.push(`update-candidate ${JSON.stringify(input)}`);
      Object.assign(item, {
        ...input,
        email: String(input.email).toLowerCase(),
        display_name: `${String(input.first_name)} ${String(input.last_name)}`,
      });
      return { id, company_id: company, audit_event_id: "a", replayed: false };
    },
    async listApplications(
      _context: BankingActorContext,
      query: { search?: string; stage?: string; available_for_offer?: string },
    ) {
      const items = applications.filter(
        (item) =>
          (!query.stage || item.stage === query.stage) &&
          (query.available_for_offer !== "true" ||
            !offers.some(
              (offer) =>
                offer.application_id === item.id && ["draft", "submitted", "approved"].includes(String(offer.state)),
            )) &&
          matches(item, query.search, ["reference", "candidate_name", "candidate_email", "opening_title"]),
      );
      return { items: items.map((item) => ({ ...item, history: [] })), total: items.length };
    },
    async createApplication(context: BankingActorContext, input: { candidate_id: string; opening_id: string }) {
      needs(context, "hr.employee.create");
      const person = find(candidates, input.candidate_id, "candidate");
      const opening = find(openings, input.opening_id, "opening");
      if (person.status !== "active") throw fail(409, "Select an active candidate in this company.");
      if (opening.state !== "open") throw fail(409, "Select an open job opening whose closing date has not passed.");
      if (applications.some((item) => item.candidate_id === person.id && item.opening_id === opening.id))
        throw fail(409, "This candidate already has an application for the selected opening.");
      const id = `apl-${++next}`;
      const reference = code("APL", applications);
      applications.push({
        id,
        company_id: company,
        reference,
        candidate_id: person.id,
        candidate_name: person.display_name,
        candidate_email: person.email,
        opening_id: opening.id,
        opening_title: opening.title,
        opening_reference: opening.reference,
        stage: "application",
        created_at: stamp,
        updated_at: stamp,
      });
      workspaces.set(id, { interviews: [], assessments: [] });
      return { id, company_id: company, reference, stage: "application", audit_event_id: "a", replayed: false };
    },
    async changeApplicationStage(
      context: BankingActorContext,
      id: string,
      input: { expected_stage: Stage; stage: Stage; reason: string },
    ) {
      needs(context, "hr.employee.update");
      const item = find(applications, id, "application");
      if (item.stage !== input.expected_stage) throw fail(409, "This application changed.");
      if (!hrApplicationTransitions[item.stage as Stage].includes(input.stage))
        throw fail(409, "This application cannot move to the requested stage.");
      const live = workspaces.get(id)!.interviews.filter((entry) => entry.status !== "cancelled");
      if (input.stage === "interview" && !live.length)
        throw fail(409, "Schedule an interview before moving the application to Interview.");
      if (input.stage === "evaluation" && (!live.length || live.some((entry) => entry.status !== "completed")))
        throw fail(409, "Complete every non-cancelled interview before moving to Evaluation.");
      calls.push(`stage ${String(item.reference)} ${input.stage} ${input.reason}`);
      item.stage = input.stage;
      return {
        id,
        company_id: company,
        reference: item.reference,
        stage: input.stage,
        audit_event_id: "a",
        replayed: false,
      };
    },
    async listInterviewPanel(_context: BankingActorContext, query: { search?: string }) {
      return { items: users.filter((user) => matches(user, query.search, ["name"])) };
    },
    async getInterviewWorkspace(_context: BankingActorContext, query: { application_id: string }) {
      const item = find(applications, query.application_id, "application");
      const space = workspaces.get(query.application_id)!;
      return {
        application: {
          id: item.id,
          reference: item.reference,
          candidate_name: item.candidate_name,
          opening_title: item.opening_title,
          stage: item.stage,
        },
        interviews: structuredClone(space.interviews),
        assessments: structuredClone(space.assessments),
        history: [],
        readiness: readiness(query.application_id),
      };
    },
    async performInterviewAction(context: BankingActorContext, input: Record<string, unknown>) {
      needs(context, input.action === "select" ? "hr.employee.approve" : "hr.employee.update");
      const applicationId = String(input.application_id);
      const item = find(applications, applicationId, "application");
      const space = workspaces.get(applicationId)!;
      calls.push(`interview ${String(input.action)} ${JSON.stringify(input)}`);
      if (!["shortlisted", "interview", "evaluation"].includes(String(item.stage)))
        throw fail(
          409,
          "Interview evidence can be maintained only for shortlisted, interview or evaluation applications.",
        );
      let entity = applicationId;
      if (input.action === "schedule") {
        if (Date.parse(String(input.starts_at)) <= Date.now()) throw fail(400, "Schedule the interview in the future.");
        entity = `int-${++next}`;
        const kind = input.kind as keyof typeof hrInterviewTemplates;
        space.interviews.push({
          id: entity,
          code: `INT-${String(space.interviews.length + 1).padStart(3, "0")}`,
          kind,
          round: space.interviews.length + 1,
          starts_at: String(input.starts_at),
          duration_minutes: Number(input.duration_minutes),
          mode: input.mode as Interview["mode"],
          location: String(input.location),
          status: "scheduled",
          version: 1,
          template: hrInterviewTemplates[kind].map((criterion) => ({ ...criterion })),
          panel: (input.panel_user_ids as string[]).map((id) => ({
            user_id: id,
            name: users.find((user) => user.id === id)!.name,
          })),
          evaluations: [],
        });
      } else if (input.action === "assessment_add") {
        entity = `asm-${++next}`;
        space.assessments.push({
          id: entity,
          title: input.title,
          mandatory: input.mandatory,
          status: "pending",
          reason: input.reason,
          decided_by: null,
        });
      } else if (input.action === "assessment_decide") {
        entity = String(input.assessment_id);
        const assessment = space.assessments.find((entry) => entry.id === entity && entry.status === "pending");
        if (!assessment) throw fail(409, "The assessment is unavailable or already has an immutable decision.");
        assessment.status = input.outcome;
      } else if (input.action === "select") {
        if (item.stage !== "evaluation") throw fail(409, "Selection requires the application to be at Evaluation.");
        const ready = readiness(applicationId);
        if (!ready.ready) throw fail(409, ready.blockers.join(" "));
        item.stage = "selected";
      } else {
        entity = String(input.interview_id);
        const interview = space.interviews.find((entry) => entry.id === entity);
        if (!interview) throw fail(404, "The interview is unavailable in this application.");
        if (input.action === "evaluate") {
          if (interview.status !== "completed")
            throw fail(409, "Evaluations may be submitted only after the interview is completed.");
          if (!interview.panel.some((member) => member.user_id === who(context)))
            throw fail(403, "Only the signed-in assigned panel member can submit their evaluation.");
          const scores = input.scores as Record<string, number>;
          const expected = interview.template.map((criterion) => criterion.id).sort();
          if (JSON.stringify(expected) !== JSON.stringify(Object.keys(scores).sort()))
            throw fail(400, "Score every criterion in the interview template, without extra criteria.");
          interview.evaluations.push({
            id: `ev-${++next}`,
            user_id: who(context),
            scores,
            weighted_score: interview.template.reduce(
              (sum, criterion) => sum + (scores[criterion.id]! / 5) * criterion.weight,
              0,
            ),
            recommendation: String(input.recommendation),
            strengths: String(input.strengths),
            concerns: String(input.concerns),
            submitted_at: stamp,
          });
        } else {
          if (input.expected_version !== interview.version) throw fail(409, "The interview changed.");
          if (input.action === "reschedule") {
            interview.starts_at = String(input.starts_at);
            interview.status = "scheduled";
          } else {
            if (input.action !== "cancel" && Date.parse(interview.starts_at) > Date.now())
              throw fail(409, "An interview cannot be completed or marked no-show before its scheduled start.");
            if (input.action === "complete" && item.stage !== "interview")
              throw fail(409, "Move the application to Interview before recording completion.");
            interview.status = ({ complete: "completed", cancel: "cancelled", no_show: "no_show" } as const)[
              input.action as "complete" | "cancel" | "no_show"
            ];
          }
          interview.version += 1;
        }
      }
      return { id: entity, application_id: applicationId, audit_event_id: "a", replayed: false };
    },
    async getOfferContext(_context: BankingActorContext, query: { application_id: string }) {
      return offerContext(query.application_id);
    },
    async listOffers(_context: BankingActorContext, query: { search?: string }) {
      const items = offers.filter((offer) => matches(offer, query.search, ["reference", "candidate_name"]));
      return { items, total: items.length };
    },
    async getOffer(context: BankingActorContext, _company: string, id: string) {
      needs(context, "hr.payroll.salary.read");
      return offerDetail(find(offers, id, "offer"));
    },
    async createOffer(context: BankingActorContext, input: Record<string, unknown>) {
      needs(context, "hr.employee.create");
      const context_ = offerContext(String(input.application_id));
      if (context_.blockers.length) throw fail(409, context_.blockers.join(" "));
      calls.push(`offer ${JSON.stringify(input)}`);
      const application = find(applications, String(input.application_id), "application");
      const id = `ofr-${++next}`;
      const reference = code("OFR", offers);
      offers.push({
        id,
        reference,
        company_id: company,
        application_id: application.id,
        application_reference: application.reference,
        candidate_name: application.candidate_name,
        opening_title: application.opening_title,
        state: "draft",
        version: 1,
        proposed_gross: input.proposed_gross,
        currency_code: "PKR",
        joining_on: input.joining_on,
        valid_until: input.valid_until,
        probation_months: input.probation_months,
        notice_days: input.notice_days,
        cost_center_id: input.cost_center_id,
        work_location_id: input.work_location_id,
        reporting_manager_id: input.reporting_manager_id,
        note: input.note,
        range_exception_reason: input.range_exception_reason,
        created_by: who(context),
        submitted_by: null,
        approved_by: null,
        exception_approved_by: null,
        approval_override_event_id: null,
        document_text: null,
        delivery_reference: null,
        response_reference: null,
        responded_on: null,
        created_at: stamp,
      });
      return { id, reference, state: "draft", version: 1, audit_event_id: "a", replayed: false };
    },
    async updateOffer(context: BankingActorContext, id: string, input: Record<string, unknown>) {
      needs(context, "hr.employee.update");
      const offer = find(offers, id, "offer");
      if (offer.state !== "draft") throw fail(409, "Only draft offer terms can be edited.");
      if (offer.version !== input.expected_version) throw fail(409, "This offer changed.");
      calls.push(`update-offer ${JSON.stringify(input)}`);
      Object.assign(offer, { proposed_gross: input.proposed_gross, version: Number(offer.version) + 1 });
      return {
        id,
        reference: offer.reference,
        state: "draft",
        version: offer.version,
        audit_event_id: "a",
        replayed: false,
      };
    },
    async performOfferAction(
      context: BankingActorContext,
      id: string,
      input: { action: string; expected_version: number; approve_range_exception: boolean; reason: string },
    ) {
      const offer = find(offers, id, "offer");
      const permission =
        input.action === "submit"
          ? "hr.employee.submit"
          : ["approve", "reject_approval"].includes(input.action)
            ? "hr.employee.approve"
            : "hr.employee.update";
      needs(context, permission);
      if (offer.version !== input.expected_version) throw fail(409, "This offer changed.");
      const from: Record<string, string[]> = {
        submit: ["draft"],
        approve: ["submitted"],
        reject_approval: ["submitted"],
        withdraw: ["draft", "submitted", "approved"],
      };
      if (!from[input.action]?.includes(String(offer.state)))
        throw fail(409, "This offer cannot perform the requested action in its current state.");
      if (["approve", "reject_approval"].includes(input.action)) {
        if (offer.created_by === who(context) || offer.submitted_by === who(context))
          throw fail(403, "An independent approver is required.");
        if (input.action === "approve" && offerDetail(offer).outside_range && !input.approve_range_exception)
          throw fail(403, "Out-of-range compensation requires explicit approval and salary approval permission.");
      }
      calls.push(`offer-${input.action} ${String(offer.reference)} ${input.reason}`);
      const state = { submit: "submitted", approve: "approved", reject_approval: "rejected", withdraw: "withdrawn" }[
        input.action
      ]!;
      Object.assign(offer, {
        state,
        version: Number(offer.version) + 1,
        ...(input.action === "submit" ? { submitted_by: who(context) } : {}),
      });
      return { id, reference: offer.reference, state, version: offer.version, audit_event_id: "a", replayed: false };
    },
    async getOfferEmployeeWorkspace(_context: BankingActorContext, _company: string, id: string) {
      const offer = find(offers, id, "offer");
      const handoff = drafts.find((draft) => draft.offer_id === id);
      return {
        offer: offerDetail(offer),
        candidate: { id: "c", first_name: "", last_name: "", email: "", phone: "" },
        application_stage: "selected",
        blockers: offer.state === "approved" ? [] : ["Only approved offers can become employees."],
        handoff: handoff
          ? {
              employee_id: handoff.id,
              employee_number: handoff.employee_number,
              employee_status: "draft",
              profile_approval: "draft",
              assignment_id: null,
              hire_state: null,
              created_at: stamp,
              created_by: "maker",
              reason: "",
            }
          : null,
      };
    },
    async createOfferEmployee(context: BankingActorContext, id: string, input: Record<string, unknown>) {
      needs(context, "hr.employee.create");
      const offer = find(offers, id, "offer");
      if (offer.state !== "approved") throw fail(409, "An approved offer within its validity is required.");
      calls.push(`offer-employee ${JSON.stringify(input)}`);
      const application = find(applications, String(offer.application_id), "application");
      const draft = {
        id: `emp-${++next}`,
        offer_id: id,
        employee_number: input.employee_number === "AUTO" ? "EMP-256" : input.employee_number,
        display_name: application.candidate_name,
        status: "draft",
        joined_on: offer.joining_on,
      };
      drafts.push(draft);
      return {
        id: draft.id,
        employee_number: draft.employee_number,
        status: "draft",
        company_id: company,
        audit_event_id: "a",
        replayed: false,
        offer_id: id,
      };
    },
    async getEmployeeDraft(_context: BankingActorContext, id: string) {
      return find(drafts, id, "draft");
    },
  };
  return { hr, requisitions, openings, candidates, applications, workspaces, offers, drafts, calls };
}

type Fake = ReturnType<typeof fakeHr>;
const stores = new WeakMap<object, MemoryActions>();
function runtimeFor(fake: Fake, context = actor()): ActionRuntime {
  if (!stores.has(fake.hr)) stores.set(fake.hr, new MemoryActions());
  const clock = {
    read: async () => ({
      timeZone: "Asia/Karachi",
      today: "2026-12-04",
      monthStart: "2026-12-01",
      monthEnd: "2026-12-31",
    }),
  };
  return {
    action: {
      sources: { people: fake.hr, clock } as unknown as ActionSources,
      context,
      company,
      today: async () => "2026-12-04",
    },
    owner: { tenantId: "tenant-a", companyId: company, userId: context.actor.userId },
    conversationId,
    store: stores.get(fake.hr)!,
  };
}
const action = (answer: AssistantAnswer) => {
  if (answer.status !== "action") throw new Error(`Expected an action, got ${JSON.stringify(answer)}`);
  return answer.action;
};
const help = (answer: AssistantAnswer) => {
  if (answer.status !== "help") throw new Error(`Expected help, got ${JSON.stringify(answer)}`);
  return answer;
};
function recognise(text: string) {
  const step = matchStepRequest(text);
  if (step && "definition" in step) return step;
  const made = matchActionRequest(text);
  if (made?.request) return { definition: made.definition, request: made.request };
  throw new Error(`Not recognised: ${text}`);
}
async function say(runtime: ActionRuntime, text: string, replies: string[] = []) {
  const found = recognise(text);
  for (
    let open = await runtime.store.open(runtime.owner, conversationId);
    open;
    open = await runtime.store.open(runtime.owner, conversationId)
  )
    await runtime.store.update(runtime.owner, open, { state: "cancelled", asking: null });
  let last = await startAction(runtime, found.definition, found.request);
  for (const reply of replies) {
    const open = await runtime.store.open(runtime.owner, conversationId);
    if (!open) break;
    last = await continueAction(runtime, found.definition, open, reply);
  }
  return { definition: found.definition, answer: last };
}
async function run(runtime: ActionRuntime, text: string, replies: string[] = []) {
  const started = await say(runtime, text, replies);
  const pending = action(started.answer);
  expect(pending.state, JSON.stringify(pending)).toBe("awaiting_confirmation");
  const done = await confirmAction(runtime, started.definition, pending.id, pending.version);
  expect(done.state, JSON.stringify(done.result)).toBe("completed");
  return { ...started, pending, done };
}

/** A requisition taken to approved, an opening from it, a candidate and their application. */
async function pipeline(fake: Fake) {
  const maker = runtimeFor(fake);
  const checker = runtimeFor(fake, actor("checker"));
  await run(maker, "create a manpower requisition for Accountant", [
    "Accountant",
    "GRD-005",
    "CC-001",
    "PRJ-001",
    "Finance",
    "LOC-001",
    "Hybrid",
    "Permanent",
    "2",
    "120000",
    "180000",
    "15 Jan 2027",
    "skip",
    "Excel, IFRS",
  ]);
  await run(maker, "submit MRQ-001");
  await run(checker, "approve MRQ-001", ["skip"]);
  await run(maker, "open a job opening from MRQ-001", ["Senior Accountant", "2", "Company website, LinkedIn", "skip"]);
  await run(maker, "add a candidate called Sara Khan", ["sara.khan@example.com", "skip", "Referral"]);
  await run(maker, "add an application for CAN-001 to JOP-001");
  return { maker, checker };
}

describe("recruitment phrasing (H6)", () => {
  it.each([
    [
      "create a manpower requisition for an Accountant",
      "hr-requisition.create",
      undefined,
      { job_title: "Accountant" },
    ],
    ["raise a staff requisition", "hr-requisition.create", undefined, {}],
    ["change manpower requisition MRQ-001", "hr-requisition.update", "MRQ-001", undefined],
    ["open a job opening from MRQ-001", "hr-opening.create", undefined, { requisition: "MRQ-001" }],
    ["post a vacancy", "hr-opening.create", undefined, {}],
    ["add a candidate called Sara Khan", "hr-candidate.create", undefined, { first_name: "Sara", last_name: "Khan" }],
    ["add candidate Sara Khan", "hr-candidate.create", undefined, { first_name: "Sara", last_name: "Khan" }],
    ["add a candidate", "hr-candidate.create", undefined, {}],
    ["edit candidate CAN-001", "hr-candidate.update", "CAN-001", undefined],
    [
      "add an application for CAN-001 to JOP-001",
      "hr-application.create",
      undefined,
      { candidate: "CAN-001", opening: "JOP-001" },
    ],
    ["apply Sara Khan to JOP-001", "hr-application.create", undefined, { candidate: "Sara Khan", opening: "JOP-001" }],
    ["make an offer to Sara Khan", "hr-offer.create", undefined, { application: "Sara Khan" }],
    ["change offer OFR-001", "hr-offer.update", "OFR-001", undefined],
  ])("%s → %s", (text, id, identifier, fields) => {
    const matched = matchActionRequest(text);
    expect(matched?.definition.id).toBe(id);
    expect(matched?.request?.identifier).toBe(identifier);
    expect(matched?.request?.fields).toEqual(fields);
  });

  it.each([
    ["submit MRQ-001", "hr-requisition.submit", "MRQ-001"],
    ["submit manpower requisition MRQ-001", "hr-requisition.submit", "MRQ-001"],
    ["approve MRQ-001", "hr-requisition.approve", "MRQ-001"],
    ["reject the manpower requisition MRQ-001 because no budget", "hr-requisition.reject", "MRQ-001"],
    ["withdraw MRQ-001", "hr-requisition.withdraw", "MRQ-001"],
    ["cancel MRQ-001", "hr-requisition.cancel", "MRQ-001"],
    ["reopen manpower requisition MRQ-001", "hr-requisition.reopen", "MRQ-001"],
    ["delete manpower requisition MRQ-001", "hr-requisition.delete", "MRQ-001"],
    ["hold job opening JOP-001", "hr-opening.hold", "JOP-001"],
    ["put on hold JOP-001", "hr-opening.hold", "JOP-001"],
    ["close JOP-001", "hr-opening.close", "JOP-001"],
    ["reopen job opening JOP-001", "hr-opening.reopen", "JOP-001"],
    ["cancel the job opening Senior Accountant", "hr-opening.cancel", "Senior Accountant"],
    ["archive candidate CAN-001", "hr-candidate.archive", "CAN-001"],
    ["remove the candidate Sara Khan", "hr-candidate.archive", "Sara Khan"],
    ["restore CAN-001", "hr-candidate.restore", "CAN-001"],
    ["screen application APL-001", "hr-application.screen", "APL-001"],
    ["shortlist APL-001", "hr-application.shortlist", "APL-001"],
    ["shortlist Sara Khan", "hr-application.shortlist", "Sara Khan"],
    ["move APL-001 to interview", "hr-application.to-interview", "APL-001"],
    ["move to interview application APL-001", "hr-application.to-interview", "APL-001"],
    ["move application APL-001 to evaluation", "hr-application.to-evaluation", "APL-001"],
    ["schedule an interview for APL-001", "hr-application.schedule-interview", "APL-001"],
    ["schedule an interview with Sara Khan", "hr-application.schedule-interview", "Sara Khan"],
    ["schedule an interview for application APL-001", "hr-application.schedule-interview", "APL-001"],
    ["reschedule the interview for APL-001", "hr-application.reschedule-interview", "APL-001"],
    ["complete interview INT-001", "hr-application.complete-interview", "INT-001"],
    ["complete the interview for application APL-001", "hr-application.complete-interview", "APL-001"],
    ["cancel INT-002", "hr-application.cancel-interview", "INT-002"],
    ["mark interview INT-001 as no-show", "hr-application.no-show", "INT-001"],
    ["mark the interview for APL-001 as a no-show", "hr-application.no-show", "APL-001"],
    ["evaluate application APL-001", "hr-application.evaluate", "APL-001"],
    ["add an assessment for APL-001", "hr-application.add-assessment", "APL-001"],
    ["record the assessment result for APL-001", "hr-application.decide-assessment", "APL-001"],
    ["select APL-001", "hr-application.select", "APL-001"],
    ["select candidate Sara Khan", "hr-application.select", "Sara Khan"],
    ["reject application APL-001 because not a fit", "hr-application.reject", "APL-001"],
    ["withdraw APL-001", "hr-application.withdraw", "APL-001"],
    ["submit offer OFR-001", "hr-offer.submit", "OFR-001"],
    ["approve OFR-001", "hr-offer.approve", "OFR-001"],
    ["reject offer OFR-001 because too high", "hr-offer.reject", "OFR-001"],
    ["withdraw the offer for Sara Khan", "hr-offer.withdraw", "Sara Khan"],
    ["create the employee from offer OFR-001", "hr-offer.create-employee", "OFR-001"],
  ])("%s → %s", (text, id, identifier) => {
    const matched = matchStepRequest(text);
    expect(matched && "definition" in matched ? matched.definition.id : matched).toBe(id);
    expect(matched && "request" in matched ? matched.request.identifier : undefined).toBe(identifier);
  });

  it("keeps reasons, leaves purchase requisitions and opening balances alone, and continues by code", () => {
    const rejected = matchStepRequest("reject the manpower requisition MRQ-001 because no budget");
    expect(rejected && "request" in rejected ? rejected.request.fields : undefined).toEqual({ reason: "no budget" });
    expect(matchActionRequest("create a requisition")?.definition.id).toBe("purchase-request.create");
    expect(matchActionRequest("create a purchase requisition")?.definition.id).toBe("purchase-request.create");
    const balance = matchStepRequest("close the opening balance");
    expect(balance && "definition" in balance ? balance.definition.id : undefined).toBeUndefined();
    expect(matchStepRequest("select all rows")).toBeUndefined();
    expect(matchResumeRequest("continue MRQ-001")).toEqual({ record: "hr-requisition", identifier: "MRQ-001" });
    expect(matchResumeRequest("what's next for APL-002")).toEqual({ record: "hr-application", identifier: "APL-002" });
    expect(matchResumeRequest("continue INT-001")).toEqual({ record: "hr-application", identifier: "INT-001" });
    expect(matchResumeRequest("continue OFR-003")).toEqual({ record: "hr-offer", identifier: "OFR-003" });
  });

  it("keeps recruitment private", () => {
    for (const text of [
      "shortlist APL-001",
      "make an offer to Sara Khan",
      "add a candidate called Sara Khan",
      "approve MRQ-001",
      "post a vacancy",
      "create a manpower requisition for an Accountant",
      "record the assessment result for APL-001",
      "evaluate application APL-001",
    ])
      expect(aboutPeople(text), text).toBe(true);
    expect(aboutPeople("close the opening balance")).toBe(false);
    for (const definition of actionDefinitions.filter((entry) =>
      /^hr-(?:requisition|opening|candidate|application|offer)\./.test(entry.id),
    ))
      expect(definition.private, definition.id).toBe(true);
  });

  it("reads interview times in the company's time zone", () => {
    expect(zonedInstant("2026-12-15", 10, 30, "Asia/Karachi")).toBe("2026-12-15T05:30:00.000Z");
    expect(zonedInstant("2026-07-01", 9, 0, "Europe/London")).toBe("2026-07-01T08:00:00.000Z");
    expect(zonedInstant("2026-12-15", 10, 30, "UTC")).toBe("2026-12-15T10:30:00.000Z");
  });
});

describe("manpower requisitions (H6)", () => {
  it("drafts one from the grade's band, and someone else approves it", async () => {
    const fake = fakeHr();
    const maker = runtimeFor(fake);
    const made = await run(maker, "create a manpower requisition for Accountant", [
      "Accountant",
      "GRD-005",
      "CC-001",
      "PRJ-001",
      "Finance",
      "skip",
      "On site",
      "Permanent",
      "1",
      "100000",
      "200000",
      "15 Jan 2027",
      "Team growth",
      "Excel",
    ]);
    expect(made.done.message).toContain("MRQ-001");
    const sent = JSON.parse(fake.calls[0]!.replace(/^requisition /, ""));
    expect(sent).toMatchObject({
      job_title: "Accountant",
      job_grade_id: "g-5",
      currency_code: "PKR",
      position_type: "new_position",
      salary_minimum: "100000",
      salary_maximum: "200000",
      target_start_date: "2027-01-15",
      required_skills: ["Excel"],
      reason: "Team growth",
    });
    expect(sent.work_location_id).toBeUndefined();
    // Submitting offers no approval to the maker; the checker is offered it.
    const submitted = await run(maker, "submit MRQ-001");
    expect((submitted.done.offers ?? []).map((offer) => offer.label)).not.toContain("Approve");
    expect(submitted.done.message).toContain("independent HR approver");
    // Asked by the maker, the approval is refused before anything is asked, naming the approver.
    const refused = help(await startAction(maker, recognise("approve MRQ-001").definition, { identifier: "MRQ-001" }));
    expect(refused.message).toContain("You prepared or submitted MRQ-001");
    expect(refused.message).toContain("hr.employee.approve");
    const checker = runtimeFor(fake, actor("checker"));
    const approved = await run(checker, "approve MRQ-001", ["skip"]);
    expect(fake.requisitions[0]!.state).toBe("approved");
    expect(approved.done.message).toMatch(/^Approved manpower requisition MRQ-001/);
  });

  it("refuses a band-less company plainly, and checks the salary range", async () => {
    const bare = fakeHr({ grades: false });
    help(await startAction(runtimeFor(bare), recognise("create a manpower requisition").definition, {}));
    const fake = fakeHr();
    const started = await say(runtimeFor(fake), "create a manpower requisition for Accountant", [
      "Accountant",
      "GRD-005",
      "CC-001",
      "PRJ-001",
      "Finance",
      "skip",
      "Remote",
      "Contract",
      "1",
      "200000",
      "100000",
      "15 Jan 2027",
      "skip",
      "skip",
    ]);
    expect(action(started.answer).note).toContain("maximum salary must be at least the minimum");
  });

  it("rejects with a reason, reopens, edits the draft and deletes it", async () => {
    const fake = fakeHr();
    const maker = runtimeFor(fake);
    const checker = runtimeFor(fake, actor("checker"));
    await run(maker, "create a manpower requisition for Accountant", [
      "Accountant",
      "GRD-005",
      "CC-001",
      "PRJ-001",
      "Finance",
      "skip",
      "Hybrid",
      "Permanent",
      "1",
      "100000",
      "150000",
      "15 Jan 2027",
      "skip",
      "skip",
    ]);
    await run(maker, "submit MRQ-001");
    await run(checker, "reject manpower requisition MRQ-001 because no budget this year");
    expect(fake.requisitions[0]).toMatchObject({ state: "rejected", decision_reason: "no budget this year" });
    // A rejected one can't be edited until reopened.
    help(
      await startAction(maker, recognise("change manpower requisition MRQ-001").definition, { identifier: "MRQ-001" }),
    );
    await run(maker, "reopen manpower requisition MRQ-001");
    const changed = await say(maker, "change manpower requisition MRQ-001", ["Positions", "3"]);
    const pending = action(changed.answer);
    expect(pending.summary).toContainEqual(expect.objectContaining({ field: "Positions", before: "1", value: "3" }));
    await confirmAction(maker, changed.definition, pending.id, pending.version);
    expect(fake.requisitions[0]!.positions_requested).toBe(3);
    await run(maker, "delete manpower requisition MRQ-001");
    expect(fake.requisitions).toHaveLength(0);
  });
});

describe("job openings and candidates (H6)", () => {
  it("needs an approved requisition, keeps within its positions, and moves through hold and close", async () => {
    const empty = fakeHr();
    expect(help(await startAction(runtimeFor(empty), recognise("post a vacancy").definition, {})).message).toContain(
      "no approved manpower requisition",
    );
    const fake = fakeHr();
    const { maker } = await pipeline(fake);
    expect(fake.openings[0]).toMatchObject({
      reference: "JOP-001",
      title: "Senior Accountant",
      positions_requested: 2,
      channels: ["Company website", "LinkedIn"],
      state: "open",
    });
    // The requisition has no positions left for a second opening.
    const second = await say(maker, "open a job opening from MRQ-001", ["Junior Accountant", "1", "Referral", "skip"]);
    expect(action(second.answer).note).toContain("0 position(s) left");
    await run(maker, "hold job opening JOP-001", ["Budget review"]);
    expect(fake.openings[0]).toMatchObject({ state: "on_hold", state_reason: "Budget review" });
    await run(maker, "reopen JOP-001");
    await run(maker, "close JOP-001", ["skip"]);
    expect(fake.openings[0]!.state).toBe("closed");
    const changed = await say(maker, "change job opening JOP-001", ["Channels", "Job board"]);
    await confirmAction(maker, changed.definition, action(changed.answer).id, action(changed.answer).version);
    expect(fake.openings[0]).toMatchObject({ channels: ["Job board"], state: "closed" });
  });

  it("adds, edits, archives and restores a candidate; HR refuses a duplicate email", async () => {
    const fake = fakeHr();
    const maker = runtimeFor(fake);
    const made = await run(maker, "add a candidate called Sara Khan", [
      "Sara.Khan@Example.com",
      "+92 300 1234567",
      "skip",
    ]);
    expect(made.done.message).toContain("CAN-001");
    expect(fake.candidates[0]).toMatchObject({ email: "sara.khan@example.com", source: "direct", status: "active" });
    const again = await say(maker, "add a candidate called Sara Khan", ["sara.khan@example.com", "skip", "skip"]);
    const pending = action(again.answer);
    const failed = await confirmAction(maker, again.definition, pending.id, pending.version);
    expect(failed.state).toBe("failed");
    expect(failed.message).toContain("already exists");
    await run(maker, "edit candidate CAN-001", ["Phone", "+92 321 0000000"]);
    expect(fake.candidates[0]!.phone).toBe("+92 321 0000000");
    await run(maker, "remove the candidate Sara Khan");
    expect(fake.candidates[0]!.status).toBe("archived");
    await run(maker, "restore CAN-001");
    expect(fake.candidates[0]!.status).toBe("active");
  });
});

describe("applications, interviews and selection (H6)", () => {
  it("moves an application through the pipeline with HR's evidence rules", async () => {
    const fake = fakeHr();
    const { maker } = await pipeline(fake);
    expect(fake.applications[0]).toMatchObject({ reference: "APL-001", stage: "application" });
    const screened = await run(maker, "screen application APL-001", ["skip"]);
    expect(screened.done.offers?.map((offer) => offer.value)).toContain("shortlist application APL-001");
    await run(maker, "shortlist Sara Khan", ["skip"]);
    // HR moves to Interview only once an interview is scheduled.
    expect(
      help(await startAction(maker, recognise("move APL-001 to interview").definition, { identifier: "APL-001" }))
        .message,
    ).toContain("no interview scheduled");
    const scheduled = await run(maker, "schedule an interview for APL-001", [
      "Screening",
      "15 Dec 2030 10:30",
      "45",
      "Video",
      "https://meet.example.com/abc",
      "Maya Maker, Chris Checker",
    ]);
    expect(scheduled.pending.summary).toContainEqual(
      expect.objectContaining({ field: "Starts", value: "15 Dec 2030, 10:30 (Asia/Karachi)" }),
    );
    const interview = fake.workspaces.get("apl-" + fake.applications[0]!.id.slice(4))!.interviews[0]!;
    expect(interview).toMatchObject({ starts_at: "2030-12-15T05:30:00.000Z", status: "scheduled", kind: "screening" });
    expect(interview.panel.map((member) => member.user_id)).toEqual(["maker", "checker"]);
    await run(maker, "move APL-001 to interview", ["skip"]);
    // Completing waits for the start; once started, the only interview is chosen without asking.
    expect(
      help(await startAction(maker, recognise("complete interview INT-001").definition, { identifier: "INT-001" }))
        .message,
    ).toContain("can be recorded as completed");
    interview.starts_at = "2026-01-01T05:00:00.000Z";
    await run(maker, "complete interview INT-001", ["skip"]);
    expect(interview.status).toBe("completed");
    await run(maker, "move application APL-001 to evaluation", ["skip"]);
    // Selection waits for two evaluators.
    expect(
      help(await startAction(maker, recognise("select APL-001").definition, { identifier: "APL-001" })).message,
    ).toContain("At least 2 distinct evaluators");
    const scores = ["4", "5", "4", "Hire", "Clear and structured", "None"];
    const mine = await run(maker, "evaluate application APL-001", scores);
    expect(mine.pending.summary.map((row) => row.field)).toEqual([
      "Candidate",
      "Opening",
      "Interviews",
      "Interview",
      "Role fit",
      "Communication",
      "Motivation",
      "Recommendation",
      "Strengths",
      "Concerns",
    ]);
    expect(interview.evaluations[0]!.scores).toEqual({ fit: 4, communication: 5, motivation: 4 });
    // Evaluated once: HR keeps it as submitted.
    expect(
      help(await startAction(maker, recognise("evaluate application APL-001").definition, { identifier: "APL-001" }))
        .message,
    ).toContain("already submitted");
    const checker = runtimeFor(fake, actor("checker"));
    await run(checker, "evaluate application APL-001", scores);
    // Someone not on the panel is told so.
    const panel = runtimeFor(fake, actor("panel"));
    expect(
      help(await startAction(panel, recognise("evaluate application APL-001").definition, { identifier: "APL-001" }))
        .message,
    ).toContain("aren't on the panel");
    await run(maker, "select APL-001", ["skip"]);
    expect(fake.applications[0]!.stage).toBe("selected");
  });

  it("adds and decides an assessment, reschedules and cancels an interview, and rejects with a reason", async () => {
    const fake = fakeHr();
    const { maker } = await pipeline(fake);
    await run(maker, "screen APL-001", ["skip"]);
    await run(maker, "shortlist APL-001", ["skip"]);
    await run(maker, "add an assessment for APL-001", ["Excel test", "Yes", "skip"]);
    const space = [...fake.workspaces.values()][0]!;
    expect(space.assessments[0]).toMatchObject({ title: "Excel test", mandatory: true, status: "pending" });
    await run(maker, "record the assessment result for APL-001", ["Passed", "skip"]);
    expect(space.assessments[0]!.status).toBe("passed");
    expect(
      help(
        await startAction(maker, recognise("record the assessment result for APL-001").definition, {
          identifier: "APL-001",
        }),
      ).message,
    ).toContain("no assessment waiting");
    await run(maker, "schedule an interview with Sara Khan", [
      "Technical",
      "16 Dec 2030 3 pm",
      "60",
      "On site",
      "Room 2",
      "Pat Panel and Chris Checker",
    ]);
    await run(maker, "reschedule the interview for APL-001", [
      "17 Dec 2030 11:00",
      "60",
      "On site",
      "Room 3",
      "Panel unavailable",
    ]);
    expect(space.interviews[0]).toMatchObject({ starts_at: "2030-12-17T06:00:00.000Z", status: "scheduled" });
    await run(maker, "cancel INT-001", ["skip"]);
    expect(space.interviews[0]!.status).toBe("cancelled");
    const rejected = await say(maker, "reject application APL-001");
    expect(action(rejected.answer).prompt).toContain("Why?");
    await run(maker, "reject application APL-001 because not a fit for the role");
    expect(fake.applications[0]!.stage).toBe("rejected");
    expect(fake.calls).toContain("stage APL-001 rejected not a fit for the role");
  });
});

describe("offers and the employee from an offer (H6)", () => {
  async function selected(fake: Fake) {
    const { maker, checker } = await pipeline(fake);
    const application = fake.applications[0]!;
    application.stage = "selected";
    return { maker, checker, application };
  }

  it("drafts an offer outside the range with a reason, and approval needs the exception and salary approval", async () => {
    const fake = fakeHr();
    const { maker, checker } = await selected(fake);
    const made = await run(maker, "make an offer to Sara Khan", [
      "APL-001",
      "190000",
      "1 Feb 2027",
      "20 Jan 2027",
      "3",
      "30",
      "CC-001",
      "LOC-001",
      "skip",
      "skip",
      "Market rate for the role",
    ]);
    expect(made.pending.summary).toContainEqual(
      expect.objectContaining({ field: "Salary range", value: "PKR 120,000–180,000 (the offer is outside it)" }),
    );
    const sent = JSON.parse(fake.calls.find((call) => call.startsWith("offer "))!.replace(/^offer /, ""));
    expect(sent).toMatchObject({
      application_id: fake.applications[0]!.id,
      proposed_gross: "190000",
      joining_on: "2027-02-01",
      valid_until: "2027-01-20",
      probation_months: 3,
      notice_days: 30,
      reporting_manager_id: null,
      range_exception_reason: "Market rate for the role",
    });
    await run(maker, "submit offer OFR-001");
    // Without salary approval, approving an out-of-range offer is refused before anything is asked.
    const noSalary = runtimeFor(
      fake,
      actor(
        "checker",
        everything.filter((p) => p !== "hr.payroll.salary.approve"),
      ),
    );
    expect(
      help(await startAction(noSalary, recognise("approve OFR-001").definition, { identifier: "OFR-001" })).message,
    ).toContain("hr.payroll.salary.approve");
    const approver = runtimeFor(fake, actor("checker", [...everything, "hr.payroll.salary.approve"]));
    const declined = await say(approver, "approve OFR-001", ["No", "skip"]);
    expect(action(declined.answer).note).toContain("range exception approved too");
    const approved = await run(approver, "approve OFR-001", ["Yes", "skip"]);
    expect(fake.offers[0]!.state).toBe("approved");
    expect(approved.done.offers?.map((offer) => offer.value)).toContain("create the employee from offer OFR-001");
    void checker;
  });

  it("keeps the dates in order, edits a draft offer and withdraws it", async () => {
    const fake = fakeHr();
    const { maker } = await selected(fake);
    const wrong = await say(maker, "make an offer for APL-001", [
      "150000",
      "1 Feb 2027",
      "10 Feb 2027",
      "3",
      "30",
      "CC-001",
      "LOC-001",
      "skip",
      "skip",
    ]);
    expect(action(wrong.answer).note).toContain("on or before the joining date");
    await run(maker, "make an offer for APL-001", [
      "150000",
      "1 Feb 2027",
      "25 Jan 2027",
      "0",
      "30",
      "CC-001",
      "LOC-001",
      "skip",
      "skip",
    ]);
    expect(fake.calls.some((call) => call.startsWith("offer ") && call.includes('"range_exception_reason":""'))).toBe(
      true,
    );
    await run(maker, "change offer OFR-001", ["Monthly gross", "160000"]);
    expect(fake.offers[0]).toMatchObject({ proposed_gross: "160000", version: 2 });
    await run(maker, "withdraw offer OFR-001", ["Candidate took another role"]);
    expect(fake.offers[0]!.state).toBe("withdrawn");
  });

  it("creates the employee draft from an approved offer, which carries on as the hire", async () => {
    const fake = fakeHr();
    const { maker, checker } = await selected(fake);
    await run(maker, "make an offer for APL-001", [
      "150000",
      "1 Feb 2027",
      "25 Jan 2027",
      "3",
      "30",
      "CC-001",
      "LOC-001",
      "skip",
      "skip",
    ]);
    // Not before it is approved.
    expect(
      help(
        await startAction(maker, recognise("create the employee from offer OFR-001").definition, {
          identifier: "OFR-001",
        }),
      ).message,
    ).toContain("draft offer");
    await run(maker, "submit OFR-001");
    await run(checker, "approve OFR-001", ["skip"]);
    const made = await run(maker, "create the employee from offer OFR-001", ["sara.khan@company.example", "skip"]);
    expect(fake.calls).toContain(
      'offer-employee {"company_id":"company-a","expected_version":3,"employee_number":"AUTO","work_email":"sara.khan@company.example","reason":"No reason was entered."}',
    );
    expect(made.done.message).toMatch(/^Created the employee draft EMP-256 Sara Khan/);
    expect(made.done.result?.source).toBe("employee-draft");
    // A second hand-off is refused with where the first went.
    expect(
      help(
        await startAction(maker, recognise("create the employee from offer OFR-001").definition, {
          identifier: "OFR-001",
        }),
      ).message,
    ).toContain("EMP-256");
  });
});
