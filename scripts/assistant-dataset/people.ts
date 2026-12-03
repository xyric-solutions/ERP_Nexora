import * as contract from "@nexora/contracts";
import { SourceHrRepository } from "../../server/api/src/modules/hr/source-repository.js";
import { SourceFleetRepository } from "../../server/api/src/modules/fleet/source-repository.js";
import { corr, type Actors } from "./actors.js";
import { scaleKey, type Checkpoint } from "./checkpoint.js";
import { pool } from "./guard.js";
import { eachStep } from "./masters.js";
import { calendar } from "./volumes.js";
import { workEmail, type PeoplePlan } from "./plan-people.js";

const reason = "Assistant Scale Test workforce setup";

export interface PeopleIds {
  employees: string[];
  drivers: string[];
  vehicles: string[];
}

/**
 * Organisation structure, HR masters, the employment lifecycle policy, governed
 * hires (draft → approval → profile → hire request → approval), then fleet.
 * None of this posts to the ledger, so it runs after the dated timeline.
 */
export async function seedPeople(progress: Checkpoint, actors: Actors, company_id: string, plan: PeoplePlan): Promise<PeopleIds> {
  const hr = new SourceHrRepository(pool);
  const fleet = new SourceFleetRepository(pool);
  const { maker, checker } = actors;
  const unit = (type: "division" | "branch" | "department", parent_id: string, name: string, key: string) =>
    hr.createOrganizationUnit(maker, contract.createHrOrganizationUnitRequestSchema.parse({ company_id, parent_id, type, code: "AUTO", name }), key, corr()).then((result) => result.id);

  const division = await progress.step("people:division", () => unit("division", company_id, "Head Office", scaleKey("hr-division", "head-office")));
  const branches = await eachStep(progress, "people:branch", plan.branches, (name, index) => unit("branch", division, name, scaleKey("hr-branch", index)));
  const departments = await eachStep(progress, "people:department", plan.departments, (department, index) =>
    unit("department", branches[department.branch]!, department.name, scaleKey("hr-department", index)),
  );

  const master = (type: string, name: string, key: string, extra: Record<string, unknown> = {}) =>
    hr.createMaster(maker, contract.createHrMasterRequestSchema.parse({ company_id, type, code: "AUTO", name, ...extra }), key, corr()).then((result) => result.id);
  const designations = await eachStep(progress, "people:designation", plan.designations, (name, index) => master("designation", name, scaleKey("hr-designation", index)));
  const grades = await eachStep(progress, "people:grade", plan.grades, (name, index) => master("job_grade", name, scaleKey("hr-grade", index)));
  const costCentres = await eachStep(progress, "people:cost-centre", plan.costCentres, (name, index) =>
    master("cost_center", name, scaleKey("hr-cost-centre", index), { payment_route: "payroll", pay_cycle: "monthly" }),
  );
  const workLocations = await eachStep(progress, "people:work-location", plan.workLocations, (name, index) =>
    master("work_location", name, scaleKey("hr-work-location", index), { configuration_key: "working_pattern", configuration_value: "on_site" }),
  );
  const jobs = await eachStep(progress, "people:job", plan.departments, (department, index) =>
    master("job", `${department.name} Role`, scaleKey("hr-job", index), { owning_org_unit_id: departments[index] }),
  );

  await progress.step("people:lifecycle-policy", async () => {
    const policy = await hr.createEmploymentLifecyclePolicy(
      maker,
      contract.createHrEmploymentLifecyclePolicyRequestSchema.parse({ company_id, code: "AUTO", name: "Scale Test employment lifecycle", effective_from: calendar.firstDate }),
      scaleKey("hr-policy", "create"),
      corr(),
    );
    await hr.submitEmploymentLifecyclePolicy(maker, policy.id, { reason }, scaleKey("hr-policy", "submit"), corr());
    await hr.approveEmploymentLifecyclePolicy(checker, policy.id, { reason }, scaleKey("hr-policy", "approve"), corr());
    await hr.activateEmploymentLifecyclePolicy(checker, policy.id, { reason }, scaleKey("hr-policy", "activate"), corr());
    return policy.id;
  });

  const employees = await eachStep(progress, "people:employee", plan.employees, async (employee) => {
    const key = (step: string) => scaleKey(`hr-employee-${employee.index}`, step);
    const department = plan.departments[employee.department]!;
    const draft = await hr.createEmployeeDraft(
      maker,
      contract.createHrEmployeeDraftRequestSchema.parse({
        company_id,
        employee_number: "AUTO",
        first_name: employee.first,
        last_name: employee.last,
        joined_on: employee.joinedOn,
        work_email: workEmail(employee),
      }),
      key("draft"),
      corr(),
    );
    await hr.submitEmployeeDraft(maker, draft.id, { reason }, key("submit"), corr());
    await hr.decideEmployeeDraftApproval(checker, draft.id, { decision: "approved", reason }, key("approve"), corr());
    const profile = await hr.createProfileDraftAssignment(
      maker,
      draft.id,
      contract.createHrProfileDraftAssignmentRequestSchema.parse({
        company_id,
        branch_id: branches[department.branch],
        department_id: departments[employee.department],
        designation_id: designations[employee.designation],
        job_grade_id: grades[employee.grade],
        cost_center_id: costCentres[employee.costCentre],
        work_location_id: workLocations[employee.workLocation],
        effective_from: employee.joinedOn,
      }),
      key("profile"),
      corr(),
    );
    const hire = await hr.createEmployeeHireRequest(
      maker,
      draft.id,
      { company_id, job_id: jobs[employee.department]!, profile_draft_assignment_id: profile.id, effective_on: employee.joinedOn, reason },
      key("hire"),
      corr(),
    );
    await hr.decideEmployeeHireRequest(checker, draft.id, hire.id, { decision: "approved", reason }, key("hire-approve"), corr());
    return draft.id;
  });

  const drivers = await eachStep(progress, "fleet:driver", plan.drivers, async (employee, index) =>
    (
      await fleet.saveDriver(
        maker,
        null,
        { company_id, employee_id: employees[employee]!, licence_number: `PK-LTV-${String(100000 + index * 37)}`, licence_class: "LTV", licence_expires_on: "2029-06-30" },
        scaleKey("fleet-driver", index),
        corr(),
      )
    ).record.id,
  );
  const vehicles = await eachStep(progress, "fleet:vehicle", plan.vehicles, async (vehicle) =>
    (
      await fleet.saveVehicle(
        maker,
        null,
        {
          company_id,
          registration_no: vehicle.registration,
          make_model: vehicle.makeModel,
          category: vehicle.category,
          ownership: "owned",
          fuel_type: vehicle.fuelType,
          opening_odometer: String(vehicle.openingOdometer),
          status: "active",
          current_driver_id: vehicle.driver === null ? null : drivers[vehicle.driver]!,
          notes: "",
        },
        scaleKey("fleet-vehicle", vehicle.index),
        corr(),
      )
    ).record.id,
  );
  await eachStep(progress, "fleet:fuel", plan.fuel, async (entry) =>
    (
      await fleet.createFuel(
        maker,
        {
          company_id,
          vehicle_id: vehicles[entry.vehicle]!,
          entry_date: entry.date,
          odometer: String(entry.odometer),
          litres: (entry.litres / 10).toFixed(1),
          rate: (entry.rate / 100).toFixed(2),
        },
        scaleKey("fleet-fuel", entry.index),
        corr(),
      )
    ).record.id,
  );
  await eachStep(progress, "fleet:maintenance", plan.maintenance, async (entry) =>
    (
      await fleet.createMaintenance(
        maker,
        {
          company_id,
          vehicle_id: vehicles[entry.vehicle]!,
          entry_date: entry.date,
          work_description: entry.description,
          labour_amount: (entry.labour / 100).toFixed(2),
          parts_amount: (entry.parts / 100).toFixed(2),
          is_external: false,
        },
        scaleKey("fleet-maintenance", entry.index),
        corr(),
      )
    ).record.id,
  );
  return { employees, drivers, vehicles };
}
