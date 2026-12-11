import {
  fleetDirectoryQuerySchema,
  type AssistantAnswer,
  type AssistantEvidence,
  type FleetDriver,
  type FleetFuelEntry,
  type FleetMaintenanceEntry,
  type FleetTool,
  type FleetVehicle,
} from "@nexora/contracts";
import type { BankingActorContext } from "../banking/source-repository.js";
import { money, readableDate } from "./actions/fields.js";
import { fiscalReports } from "./fiscal-years.js";
import { parsePeriod, periodPhrase } from "./question.js";
import { companyToday, type AssistantSources } from "./records.js";
import { resolvePeriod } from "./report-answers.js";

/**
 * Fleet questions (assistant plan, Phase FL, FL1), read through Fleet's own repository with the
 * user's permissions (fleet.vehicle.read, fleet.driver.read, fleet.fuel.read,
 * fleet.maintenance.read). Rule-based: nothing here is sent to Gemini, and drivers are people, so
 * questions naming them never are (the privacy guard reads "driver" as a people word).
 * - One vehicle by its code (VEH-001) or registration: status, kind, driver, odometer, its fuel
 *   average, fuel and maintenance spend and its tools; its fuel entries, maintenance or tools.
 * - Vehicles filtered by status (in the workshop, retired), fuel, ownership, category, make or
 *   driver; counted and grouped.
 * - Rankings: odometer, distance driven, fuel spend or litres, maintenance, running cost.
 * - Fuel efficiency (D18): km per litre per vehicle and for the fleet, for any period.
 * - Maintenance spend by vehicle or month, in-house or by outside workshops, and the billing status
 *   named for what it is (D18: a supplier invoice recorded but no bill yet).
 * - Running costs (fuel and maintenance) by vehicle or month; tools by condition.
 * - Drivers' licences expired or expiring; drivers without a vehicle; inactive drivers.
 * Amounts are in the company's base currency: Fleet records carry no currency of their own.
 */

type Fleet = NonNullable<AssistantSources["fleet"]>;
type Window = { from: string; to: string; label: string };

const help = (message: string): AssistantAnswer => ({ status: "help", message, links: [] });
const answered = (
  summary: string,
  evidence: AssistantEvidence[] = [],
  extra: Partial<Extract<AssistantAnswer, { status: "answered" }>> = {},
): AssistantAnswer => ({ status: "answered", summary, evidence, has_more: false, ...extra });
const refused = (error: unknown) =>
  Boolean(error && typeof error === "object" && "status" in error && [401, 403].includes(Number(error.status)));
const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
const list = (names: readonly string[]) =>
  names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const normal = (question: string) =>
  question
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[.!?]+$/, "")
    .toLowerCase();
/** Two decimal places held as integers (cents), so sums don't drift. */
const cents = (value: string | null | undefined) => Math.round(Number(value ?? 0) * 100);
const fromCents = (value: number) => (value / 100).toFixed(2);
const shown = 20;
/** Rows grouped by a key, in first-seen order (Map.groupBy is ES2024). */
function groupBy<T>(rows: readonly T[], key: (row: T) => string) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const name = key(row);
    const members = groups.get(name);
    if (members) members.push(row);
    else groups.set(name, [row]);
  }
  return groups;
}

// ——— What is asked ———

const vehicleWord = String.raw`(?:vehicles?|fleet|cars?|vans?|pickups?|trucks?|motorcycles?|motorbikes?|bikes?)`;
/** VEH-001, or a registration with a digit before its hyphen (LE14-1000); others are named "vehicle LEA-123". */
const reference = String.raw`(veh-\d{1,6}|[a-z]{1,4}\d{1,4}-\d{1,5})`;
const namedVehicle = new RegExp(
  String.raw`\b(?:vehicle|registration(?: (?:no|number))?) ([a-z0-9][a-z0-9-]{1,19})\b|\b${reference}\b`,
  "i",
);
const bareVehicle = new RegExp(String.raw`^(?:show |open |details (?:of|for) )?${reference}(?: details)?$`, "i");
const periodAt = new RegExp(String.raw`(?:^| )(${periodPhrase})(?= by |$)`);

const statuses: readonly (readonly [RegExp, FleetVehicle["status"]])[] = [
  [
    /\b(?:in|at) (?:the )?workshop\b|\bunder (?:repair|maintenance)\b|\bin (?:for )?(?:repair|maintenance)\b|\boff the road\b/,
    "workshop",
  ],
  [/\b(?:retired|scrapped|decommissioned|disposed of)\b/, "retired"],
  [/\b(?:active|in use|in service|on the road)\b/, "active"],
];
const fuels: Record<string, FleetVehicle["fuel_type"]> = {
  petrol: "petrol",
  diesel: "diesel",
  cng: "cng",
  hybrid: "hybrid",
  electric: "electric",
  ev: "electric",
};
const categories: Record<string, string> = {
  car: "Car",
  van: "Van",
  pickup: "Pickup",
  truck: "Truck",
  motorcycle: "Motorcycle",
  motorbike: "Motorcycle",
  bike: "Motorcycle",
};
type Group = "status" | "category" | "fuel" | "ownership" | "make" | "driver";
const groups: Record<string, Group> = {
  status: "status",
  state: "status",
  category: "category",
  type: "category",
  kind: "category",
  fuel: "fuel",
  "fuel type": "fuel",
  ownership: "ownership",
  make: "make",
  model: "make",
  "make and model": "make",
  driver: "driver",
};

interface Filters {
  status?: FleetVehicle["status"] | undefined;
  fuel?: FleetVehicle["fuel_type"] | undefined;
  ownership?: FleetVehicle["ownership"] | undefined;
  category?: string | undefined;
  driver?: "none" | "some" | undefined;
  /** A word that may be a make ("toyota vehicles"), checked against the vehicles. */
  make?: string | undefined;
}
type Measure = "odometer" | "distance" | "fuel" | "litres" | "maintenance" | "cost";
type Kind =
  | { kind: "licences"; days?: number | undefined; expired?: boolean | undefined }
  | { kind: "drivers"; filter: "unassigned" | "inactive" | "all" }
  | { kind: "tools"; vehicle?: string | undefined; bad?: boolean | undefined }
  | {
      kind: "efficiency";
      vehicle?: string | undefined;
      order?: "best" | "worst" | undefined;
      period?: string | undefined;
    }
  | {
      kind: "rank";
      measure: Measure;
      lowest: boolean;
      top?: number | undefined;
      one: boolean;
      period?: string | undefined;
    }
  | {
      kind: "maintenance";
      vehicle?: string | undefined;
      by?: "vehicle" | "month" | undefined;
      billing?: "pending" | "billed" | undefined;
      where?: "external" | "inhouse" | undefined;
      period?: string | undefined;
    }
  | {
      kind: "fuel";
      vehicle?: string | undefined;
      billing?: "pending" | "billed" | undefined;
      period?: string | undefined;
    }
  | { kind: "costs"; vehicle?: string | undefined; by?: "vehicle" | "month" | undefined; period?: string | undefined }
  | { kind: "vehicles"; filters: Filters; by?: Group | undefined; count: boolean }
  | { kind: "vehicle"; vehicle: string };

function vehicleOf(text: string) {
  const match = namedVehicle.exec(text);
  const found = match?.[1] ?? match?.[2];
  // "vehicle fuel", "vehicle in the workshop": words after "vehicle" that aren't a registration.
  return found && /\d/.test(found) ? found.toUpperCase() : undefined;
}
function periodOf(text: string) {
  // Only a registration is taken out ("vehicle last month" keeps its period).
  const without = text
    .replace(new RegExp(namedVehicle.source, "gi"), (found) => (/\d/.test(found) ? " " : found))
    .replace(/\s+/g, " ")
    .trim();
  return periodAt.exec(without)?.[1];
}
const byOf = (text: string) => {
  const by = /\bby (vehicles?|months?|monthly)\b|\b(monthly|per month|per vehicle|each vehicle|every vehicle)\b/.exec(
    text,
  );
  if (!by) return undefined;
  return /month/.test(by[0]) ? ("month" as const) : ("vehicle" as const);
};

function filtersOf(text: string): Filters {
  const filters: Filters = {};
  filters.status = statuses.find(([pattern]) => pattern.test(text))?.[1];
  const fuel = /\b(petrol|diesel|cng|hybrid|electric|ev)\b/.exec(text)?.[1];
  if (fuel) filters.fuel = fuels[fuel];
  if (/\b(?:owned|our own)\b/.test(text)) filters.ownership = "owned";
  if (/\b(?:leased|rented|on lease)\b/.test(text)) filters.ownership = "leased";
  const category = /\b(cars?|vans?|pickups?|trucks?|motorcycles?|motorbikes?|bikes?)\b/.exec(text)?.[1];
  if (category) filters.category = categories[category.replace(/s$/, "")];
  if (
    /\b(?:without|with no|no|missing|lacking|not assigned|unassigned)(?: a| an| any)?(?: assigned)? drivers?\b|\b(?:have|has) no drivers?\b|\bunassigned\b/.test(
      text,
    )
  )
    filters.driver = "none";
  else if (/\bwith (?:a |an )?(?:assigned )?drivers?\b|\b(?:have|has) (?:a |an )?drivers?\b/.test(text))
    filters.driver = "some";
  const make = new RegExp(String.raw`\b([a-z]{3,})s? ${vehicleWord}\b`).exec(text)?.[1];
  if (
    make &&
    !/^(?:all|our|the|any|active|retired|leased|owned|petrol|diesel|electric|hybrid|fleet|company|which|what|many|list|show|our|how|are|cng)$/.test(
      make,
    )
  )
    filters.make = make;
  return filters;
}
const filtered = (filters: Filters) =>
  Boolean(filters.status || filters.fuel || filters.ownership || filters.category || filters.driver);

function kindOf(text: string): Kind | undefined {
  const vehicle = vehicleOf(text);
  const period = periodOf(text);
  const fleetish = new RegExp(String.raw`\b${vehicleWord}\b`).test(text) || Boolean(vehicle);
  if (/\basset|\bfa-\d|\bbudget|\bbgt-\d/.test(text)) return undefined;

  // Drivers' licences (private: drivers are people).
  if (/\blicen[cs]es?\b/.test(text) && /\b(?:drivers?|expir\w*|renew\w*|valid|due|lapsed?)\b/.test(text)) {
    const days = /\b(?:next|coming|within) (\d{1,3}) days?\b/.exec(text)?.[1];
    const months = /\b(?:next|coming|within) (\d{1,2}) months?\b/.exec(text)?.[1];
    const years = /\b(?:next|coming|within) (\d) years?\b/.exec(text)?.[1];
    return {
      kind: "licences",
      ...(days
        ? { days: Number(days) }
        : months
          ? { days: Number(months) * 30 }
          : years
            ? { days: Number(years) * 365 }
            : {}),
      ...(/\b(?:expired|lapsed|out of date)\b/.test(text) && !/\bexpir(?:ing|es|y)\b/.test(text)
        ? { expired: true }
        : {}),
    };
  }
  if (/\bdrivers?\b/.test(text)) {
    if (
      /\b(?:without|with no|no|not assigned to)(?: a| an| any)? (?:vehicles?|cars?)\b|\bunassigned\b|\b(?:free|available) drivers?\b/.test(
        text,
      )
    )
      return { kind: "drivers", filter: "unassigned" };
    if (/\binactive drivers?\b|\bdrivers? (?:who are |that are )?inactive\b/.test(text))
      return { kind: "drivers", filter: "inactive" };
    if (
      /^(?:who are|list|show(?: me)?|which are|what are|give me)(?: (?:all|the|our|all of our|all the))* (?:fleet|vehicle) drivers?\b/.test(
        text,
      ) ||
      /^who are (?:all )?our drivers?$/.test(text) ||
      /^(?:how many|number of|count(?: of)?)(?: (?:the|our))* (?:fleet|vehicle) drivers?\b/.test(text)
    )
      return { kind: "drivers", filter: "all" };
  }

  // Tools kept in vehicles.
  if (/\btools?\b/.test(text) && (fleetish || /\b(?:damaged|destroyed|broken|missing|replaced?)\b/.test(text)))
    return {
      kind: "tools",
      ...(vehicle ? { vehicle } : {}),
      ...(/\b(?:damaged|destroyed|broken|missing|replace)\b/.test(text) ? { bad: true } : {}),
    };

  // Fuel efficiency (D18).
  if (
    /\bfuel (?:efficien(?:cy|t)|average|economy)\b|\bkm ?(?:per|\/) ?(?:l|lit(?:er|re))\b|\bkmpl\b|\bkilomet(?:er|re)s? per lit(?:er|re)\b|\b(?:most|least|more|less) (?:fuel[- ])?efficient\b|\bmileage per lit/.test(
      text,
    )
  )
    return {
      kind: "efficiency",
      ...(vehicle ? { vehicle } : {}),
      ...(/\b(?:worst|least (?:fuel[- ])?efficient|lowest|poorest|bottom)\b/.test(text)
        ? { order: "worst" as const }
        : /\b(?:best|most (?:fuel[- ])?efficient|highest|top)\b/.test(text)
          ? { order: "best" as const }
          : {}),
      ...(period ? { period } : {}),
    };

  // Rankings: "which vehicles cost us the most in fuel last month", "top 5 vehicles by mileage".
  const ranking =
    /\b(?:which|what|top|most|highest|largest|biggest|least|lowest|cheapest|fewest|rank(?:ed|ing)?)\b/.test(text);
  if (ranking && fleetish && !vehicle) {
    const lowest = /\b(?:least|lowest|cheapest|fewest|bottom)\b/.test(text);
    const top = Number(/\btop (\d{1,2})\b/.exec(text)?.[1] ?? 0) || undefined;
    const one = /\b(?:which|what) (?:vehicle|car|van|pickup|truck)\b(?! ?s\b)/.test(text);
    const measure: Measure | undefined = /\bfuel\b/.test(text)
      ? /\b(?:litres?|liters?|uses?|used|consum\w*|burn\w*)\b/.test(text) &&
        !/\bcost|spen[dt]|amount|expensive\b/.test(text)
        ? "litres"
        : "fuel"
      : /\b(?:maintenance|repairs?|servic(?:e|ed|ing))\b/.test(text)
        ? "maintenance"
        : /\b(?:mileage|odometer|kilomet(?:er|re)s?|km|distance|driven|travel(?:l?ed)?|run the most)\b/.test(text)
          ? period || /\b(?:driven|travel(?:l?ed)?|distance)\b/.test(text)
            ? "distance"
            : "odometer"
          : /\b(?:cost(?:s|ly|liest)?|expensive|spend(?:ing)?|spent|running costs?)\b/.test(text)
            ? "cost"
            : undefined;
    if (measure) return { kind: "rank", measure, lowest, ...(top ? { top } : {}), one, ...(period ? { period } : {}) };
  }

  // Running costs: fuel and maintenance together.
  if (
    /\b(?:fleet|vehicles?|running) (?:running )?(?:costs?|spend(?:ing)?|expenses?)\b|\bcosts? of running\b|\bcost to run\b/.test(
      text,
    ) ||
    (vehicle &&
      /\b(?:what|how much) (?:did|have|has|does) (?:we |it )?(?:spen[dt]|cost)\b|\bcosts?\b|\bspend(?:ing)?\b|\bspent\b/.test(
        text,
      ) &&
      !/\bfuel\b|\bmaintenance\b/.test(text))
  )
    return {
      kind: "costs",
      ...(vehicle ? { vehicle } : {}),
      ...(byOf(text) ? { by: byOf(text) } : {}),
      ...(period ? { period } : {}),
    };

  // Maintenance spend and billing.
  if (
    /\b(?:maintenance|repairs?|servic(?:e|ing)|workshop (?:work|jobs?|bills?|costs?))\b/.test(text) &&
    !/\b(?:in|at) (?:the )?workshop\b/.test(text)
  ) {
    if (
      !fleetish &&
      !/\b(?:costs?|spen[dt]|spending|expenses?|total|entries|bills?|billing|billed|by month|by vehicle|monthly|pending|outside|external|in-house|in house|done|work|how much|last|this|in \w+ \d{4})\b/.test(
        text,
      )
    )
      return undefined;
    return {
      kind: "maintenance",
      ...(vehicle ? { vehicle } : {}),
      ...(byOf(text) ? { by: byOf(text) } : {}),
      ...(/\b(?:pending billing|waiting (?:for|to be) (?:a )?bill(?:ed)?|not (?:yet )?billed|unbilled|awaiting (?:a )?bill(?:ing)?|to be billed)\b/.test(
        text,
      )
        ? { billing: "pending" as const }
        : /\b(?:billed)\b/.test(text)
          ? { billing: "billed" as const }
          : {}),
      ...(/\b(?:outside|external|outsourced|by (?:a )?(?:vendor|supplier|workshop)s?)\b/.test(text)
        ? { where: "external" as const }
        : /\b(?:in-house|in house|internal|our own)\b/.test(text)
          ? { where: "inhouse" as const }
          : {}),
      ...(period ? { period } : {}),
    };
  }

  // One vehicle's fuel, or fuel waiting for a bill (other fuel totals are the grammar's).
  if (/\bfuel\b/.test(text)) {
    const billing =
      /\b(?:pending billing|waiting (?:for|to be) (?:a )?bill(?:ed)?|not (?:yet )?billed|unbilled|awaiting (?:a )?bill(?:ing)?|to be billed)\b/.test(
        text,
      )
        ? ("pending" as const)
        : /\bbilled\b/.test(text)
          ? ("billed" as const)
          : undefined;
    if (vehicle || billing)
      return {
        kind: "fuel",
        ...(vehicle ? { vehicle } : {}),
        ...(billing ? { billing } : {}),
        ...(period ? { period } : {}),
      };
    return undefined;
  }

  // Vehicles filtered, counted or grouped.
  if (new RegExp(String.raw`\b${vehicleWord}\b`).test(text) && !vehicle) {
    const filters = filtersOf(text);
    const group =
      /\bby (make and model|fuel type|status|state|category|type|kind|fuel|ownership|make|model|driver)\b/.exec(
        text,
      )?.[1];
    const count = /\bhow many\b|\bnumber of\b|\bcount\b/.test(text);
    if (filtered(filters) || group || count || filters.make)
      return { kind: "vehicles", filters, ...(group ? { by: groups[group] } : {}), count };
    return undefined;
  }

  if (
    vehicle &&
    (bareVehicle.test(text) || /\b(?:vehicle|registration|odometer|details?|status|who drives|driver of)\b/.test(text))
  )
    return { kind: "vehicle", vehicle };
  return undefined;
}

export const isFleetQuestion = (question: string) => kindOf(normal(question)) !== undefined;

// ——— Reading ———

class Reader {
  constructor(
    private readonly fleet: Fleet,
    private readonly context: BankingActorContext,
    readonly company: string,
  ) {}
  private query(extra: Record<string, unknown> = {}) {
    return fleetDirectoryQuerySchema.parse({ company_id: this.company, limit: 100, ...extra });
  }
  /** Every page of a directory, up to `cap` rows; `capped` when there were more. */
  private async all<T>(
    read: (
      context: BankingActorContext,
      query: ReturnType<Reader["query"]>,
    ) => Promise<{ items: T[]; next_cursor: string | null }>,
    extra: Record<string, unknown> = {},
    cap = 5000,
  ) {
    const items: T[] = [];
    let cursor: string | undefined;
    do {
      const page = await read(this.context, this.query({ ...extra, ...(cursor ? { cursor } : {}) }));
      items.push(...page.items);
      cursor = page.next_cursor ?? undefined;
    } while (cursor && items.length < cap);
    return { items, capped: Boolean(cursor) };
  }
  vehicles() {
    return this.all<FleetVehicle>((c, q) => this.fleet.vehicles(c, q));
  }
  drivers() {
    return this.all<FleetDriver>((c, q) => this.fleet.drivers(c, q));
  }
  fuel(vehicle?: string) {
    return this.all<FleetFuelEntry>((c, q) => this.fleet.fuel(c, q), vehicle ? { vehicle_id: vehicle } : {});
  }
  maintenance(vehicle?: string) {
    return this.all<FleetMaintenanceEntry>(
      (c, q) => this.fleet.maintenance(c, q),
      vehicle ? { vehicle_id: vehicle } : {},
    );
  }
  efficiency(window?: Window) {
    return this.fleet.fuelEfficiency!(this.context, {
      company_id: this.company,
      ...(window ? { from: window.from, to: window.to } : {}),
    });
  }
  tools(vehicle: string) {
    return this.fleet.tools!(this.context, this.company, vehicle);
  }
  /** The base currency, from Fleet's fuel totals (fuel carries the company's base currency). */
  async currency() {
    const totals = await this.fleet
      .assistantFuelTotals?.(this.context, { company_id: this.company, group_by: "none", states: [], limit: 1 })
      .catch(() => undefined);
    return totals?.base_currency ?? "";
  }
  /** One vehicle by its code or registration (retired ones too). */
  async vehicle(identifier: string) {
    const wanted = identifier.toUpperCase().replace(/\s+/g, "");
    const page = await this.fleet.vehicles(this.context, this.query({ search: identifier, limit: 25 }));
    return page.items.find(
      (vehicle) => vehicle.code === wanted || vehicle.registration_no.replace(/\s+/g, "") === wanted,
    );
  }
}

const permissionHelp: Record<string, string> = {
  vehicles: "Vehicles are read with fleet.vehicle.read",
  drivers: "Drivers are read with fleet.driver.read",
  fuel: "Fuel entries are read with fleet.fuel.read",
  maintenance: "Maintenance entries are read with fleet.maintenance.read",
};
const noAccess = (what: keyof typeof permissionHelp) =>
  help(`${permissionHelp[what]}, which you don't have in this company. Ask an administrator for Fleet access.`);
/** Which permission a refused kind of question needs. */
const needs: Record<Kind["kind"], keyof typeof permissionHelp> = {
  licences: "drivers",
  drivers: "drivers",
  tools: "vehicles",
  efficiency: "fuel",
  rank: "vehicles",
  maintenance: "maintenance",
  fuel: "fuel",
  costs: "fuel",
  vehicles: "vehicles",
  vehicle: "vehicles",
};

async function windowOf(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  phrase: string | undefined,
  today: string,
): Promise<Window | undefined> {
  if (!phrase) return undefined;
  const parsed = parsePeriod(phrase.replace(/^(?:for|in|during|over|of|from) (?:the )?/, ""));
  if (!parsed) return undefined;
  const window = await resolvePeriod(fiscalReports(sources), context, company, parsed, today);
  if (!window) return undefined;
  const dates = `${readableDate(window.from)} to ${readableDate(window.to)}`;
  // "November 2026" reads as the month; other ranges as their dates.
  const end = new Date(Date.UTC(Number(window.from.slice(0, 4)), Number(window.from.slice(5, 7)), 0))
    .toISOString()
    .slice(0, 10);
  const month =
    window.label === "Period" && window.from.endsWith("-01") && parsed.kind === "range" && parsed.to === end;
  return {
    ...window,
    label: month ? monthLabel(window.from) : window.label === "Period" ? dates : `${window.label} (${dates})`,
  };
}
/** The period after a noun: " last month (1 Nov 2026 to 30 Nov 2026)", " in Nov 2026", " from 1 Jan… to …". */
const during = (window: Window | undefined) => {
  if (!window) return "";
  const label = `${window.label.charAt(0).toLowerCase()}${window.label.slice(1)}`;
  return /^(?:last|this) /.test(label) ? ` ${label}` : /^\d/.test(label) ? ` from ${label}` : ` in ${label}`;
};
const within = (window: Window | undefined, date: string) =>
  !window || (date.slice(0, 10) >= window.from && date.slice(0, 10) <= window.to);

// ——— How records read ———

const statusNames: Record<FleetVehicle["status"], string> = {
  active: "active",
  workshop: "in the workshop",
  retired: "retired",
};
const fuelNames: Record<FleetVehicle["fuel_type"], string> = {
  petrol: "petrol",
  diesel: "diesel",
  cng: "CNG",
  hybrid: "hybrid",
  electric: "electric",
};
/** D18: what a billing status means. */
const billingNames: Record<FleetMaintenanceEntry["billing_status"], string> = {
  not_applicable: "no bill (in-house or paid directly)",
  pending: "waiting for a bill (the supplier's invoice is recorded; no bill yet)",
  billed: "billed",
};
const km = (value: string | null | undefined) => `${money(String(Number(value ?? 0)))} km`;
const litres = (value: string | null | undefined) => `${money(Number(value ?? 0).toFixed(2))} litres`;
const label = (vehicle: { registration_no?: string; vehicle_registration?: string; make_model: string }) =>
  `${vehicle.registration_no ?? vehicle.vehicle_registration} ${vehicle.make_model}`;
function vehicleEvidence(vehicle: FleetVehicle, detail?: string): AssistantEvidence {
  return {
    source: "fleet-vehicle",
    record_id: vehicle.id,
    label: vehicle.code,
    detail:
      detail ??
      [
        vehicle.registration_no,
        vehicle.make_model,
        capital(statusNames[vehicle.status]),
        vehicle.current_driver_name ? `Driver ${vehicle.current_driver_name}` : "No driver",
        km(vehicle.current_odometer),
      ].join(" · "),
  };
}
function maintenanceEvidence(entry: FleetMaintenanceEntry, currency: string): AssistantEvidence {
  return {
    source: "fleet-maintenance",
    record_id: entry.id,
    label: entry.code,
    detail: [
      readableDate(entry.entry_date),
      entry.vehicle_registration,
      entry.work_description.slice(0, 80),
      `${currency} ${money(entry.total_amount)}`.trim(),
      entry.is_external
        ? `${entry.supplier_name ?? "outside workshop"}, ${billingNames[entry.billing_status]}`
        : "In-house",
    ].join(" · "),
  };
}
function fuelEvidence(entry: FleetFuelEntry, currency: string): AssistantEvidence {
  return {
    source: "fleet-fuel",
    record_id: entry.id,
    label: entry.code,
    detail: [
      readableDate(entry.entry_date),
      entry.vehicle_registration,
      litres(entry.litres),
      `${currency} ${money(entry.amount)}`.trim(),
      `${km(entry.odometer)} odometer`,
      `${entry.km_per_litre} km per litre`,
      entry.supplier_name ? `${entry.supplier_name}, ${billingNames[entry.billing_status]}` : "No supplier bill",
    ].join(" · "),
  };
}
function driverEvidence(driver: FleetDriver, detail: string): AssistantEvidence {
  return { source: "fleet-driver", record_id: driver.id, label: driver.code, detail };
}
const amountOf = (currency: string, value: number) => `${currency} ${money(fromCents(value))}`.trim();

// ——— Answers ———

export async function answerFleetQuestion(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  question: string,
): Promise<AssistantAnswer | undefined> {
  const fleet = sources.fleet;
  if (!fleet) return undefined;
  const text = normal(question);
  let kind = kindOf(text);
  const reader = new Reader(fleet, context, company);
  // A registration typed alone ("LEA-1234") is checked against the vehicles.
  if (!kind && /^[a-z0-9][a-z0-9-]{2,19}$/.test(text) && /\d/.test(text) && /-/.test(text)) {
    const found = await reader.vehicle(text).catch(() => undefined);
    if (found) kind = { kind: "vehicle", vehicle: found.code };
  }
  if (!kind) return undefined;
  try {
    const today = await companyToday(sources, context, company);
    const period = "period" in kind ? kind.period : undefined;
    const window = await windowOf(sources, context, company, period, today);
    if (period && !window)
      return help(`I couldn't read the period "${period}". Ask, for example, "last month" or "March 2026".`);
    switch (kind.kind) {
      case "vehicle":
        return await vehicleAnswer(reader, kind.vehicle);
      case "vehicles":
        return await vehiclesAnswer(reader, kind.filters, kind.by, kind.count);
      case "rank":
        return await rankAnswer(reader, kind, window);
      case "efficiency":
        return await efficiencyAnswer(reader, kind.vehicle, kind.order, window);
      case "maintenance":
        return await maintenanceAnswer(reader, kind, window);
      case "fuel":
        return await fuelAnswer(reader, kind.vehicle, kind.billing, window);
      case "costs":
        return await costsAnswer(reader, kind.vehicle, kind.by, window);
      case "tools":
        return await toolsAnswer(reader, kind.vehicle, kind.bad);
      case "licences":
        return await licenceAnswer(reader, today, kind.days, kind.expired);
      case "drivers":
        return await driversAnswer(reader, kind.filter);
    }
  } catch (error) {
    if (refused(error)) return noAccess(needs[kind.kind]);
    throw error;
  }
}

const missing = (identifier: string) =>
  help(
    `I couldn't find a vehicle "${identifier}". Name it by its registration or its code, such as VEH-001; ask "list fleet vehicles" to see them.`,
  );

async function vehicleAnswer(reader: Reader, identifier: string): Promise<AssistantAnswer> {
  const vehicle = await reader.vehicle(identifier);
  if (!vehicle) return missing(identifier);
  const [currency, fuel, maintenance, tools] = await Promise.all([
    reader.currency(),
    reader.efficiency().catch((error: unknown) => (refused(error) ? undefined : Promise.reject(error))),
    reader.maintenance(vehicle.id).catch((error: unknown) => (refused(error) ? undefined : Promise.reject(error))),
    reader.tools(vehicle.id),
  ]);
  const parts = [
    `${vehicle.code} ${label(vehicle)} is ${statusNames[vehicle.status]}: ${/^[aeiou]/i.test(vehicle.category) ? "an" : "a"} ${vehicle.category.toLowerCase()}, ${vehicle.ownership}, running on ${fuelNames[vehicle.fuel_type]}.`,
    vehicle.current_driver_name ? `Its driver is ${vehicle.current_driver_name}.` : "It has no driver assigned.",
    `Odometer ${km(vehicle.current_odometer)}${vehicle.current_odometer !== vehicle.opening_odometer ? ` (${km(vehicle.opening_odometer)} when added)` : ""}.`,
  ];
  const row = fuel?.rows.find((entry) => entry.vehicle_id === vehicle.id);
  if (row?.entries)
    parts.push(
      `Fuel: ${plural(row.entries, "entry", "entries")}, ${litres(row.litres)}, ${amountOf(currency, cents(row.amount))}${row.km_per_litre ? `, ${row.km_per_litre} km per litre on average` : ""}.`,
    );
  else if (fuel) parts.push("No fuel is recorded for it.");
  if (maintenance) {
    const total = maintenance.items.reduce((sum, entry) => sum + cents(entry.total_amount), 0);
    parts.push(
      maintenance.items.length
        ? `Maintenance: ${plural(maintenance.items.length, "entry", "entries")}, ${amountOf(currency, total)}; the latest on ${readableDate(
            maintenance.items
              .map((entry) => entry.entry_date)
              .sort()
              .at(-1)!,
          )}.`
        : "No maintenance is recorded for it.",
    );
  }
  const kept = tools.items.filter((tool) => !tool.replaced_by_tool_id);
  parts.push(
    kept.length
      ? `Tools: ${list(kept.map((tool) => `${tool.quantity} × ${tool.name}${tool.condition === "good" ? "" : ` (${tool.condition})`}`))}.`
      : "No tools are recorded in it.",
  );
  if (vehicle.asset_number) parts.push(`Asset number ${vehicle.asset_number}.`);
  return answered(parts.join(" "), [vehicleEvidence(vehicle)]);
}

const groupValue: Record<Group, (vehicle: FleetVehicle) => string> = {
  status: (vehicle) => capital(statusNames[vehicle.status]),
  category: (vehicle) => vehicle.category,
  fuel: (vehicle) => capital(fuelNames[vehicle.fuel_type]),
  ownership: (vehicle) => capital(vehicle.ownership),
  make: (vehicle) => vehicle.make_model,
  driver: (vehicle) => (vehicle.current_driver_id ? "With a driver" : "No driver"),
};
const groupNames: Record<Group, string> = {
  status: "status",
  category: "category",
  fuel: "fuel",
  ownership: "ownership",
  make: "make and model",
  driver: "driver",
};

function describe(filters: Filters, count: number, make?: string) {
  const words = [
    filters.ownership,
    filters.fuel ? fuelNames[filters.fuel] : undefined,
    make ? capital(make) : undefined,
  ].filter(Boolean);
  const noun = filters.category
    ? `${filters.category.toLowerCase()}${count === 1 ? "" : "s"}`
    : count === 1
      ? "vehicle"
      : "vehicles";
  const after = [
    filters.status ? statusNames[filters.status] : undefined,
    filters.driver === "none" ? "without a driver" : filters.driver === "some" ? "with a driver" : undefined,
  ].filter(Boolean);
  return [...words, noun, ...after].join(" ");
}

async function vehiclesAnswer(
  reader: Reader,
  filters: Filters,
  by: Group | undefined,
  count: boolean,
): Promise<AssistantAnswer | undefined> {
  const { items: all } = await reader.vehicles();
  // A word before "vehicles" is a make only when a vehicle's make and model starts with it.
  const make =
    filters.make && all.some((vehicle) => vehicle.make_model.toLowerCase().startsWith(filters.make!))
      ? filters.make
      : undefined;
  if (!filtered(filters) && !make && !by && !count) return undefined;
  const matches = all.filter(
    (vehicle) =>
      (!filters.status || vehicle.status === filters.status) &&
      (!filters.fuel || vehicle.fuel_type === filters.fuel) &&
      (!filters.ownership || vehicle.ownership === filters.ownership) &&
      (!filters.category || vehicle.category.toLowerCase() === filters.category.toLowerCase()) &&
      (!filters.driver || (filters.driver === "none") === !vehicle.current_driver_id) &&
      (!make || vehicle.make_model.toLowerCase().startsWith(make)),
  );
  const what = describe(filters, matches.length, make);
  if (!matches.length) {
    const byStatus = (["active", "workshop", "retired"] as const)
      .map((status) => [status, all.filter((vehicle) => vehicle.status === status).length] as const)
      .filter(([, n]) => n)
      .map(([status, n]) => `${n} ${statusNames[status]}`);
    const fleetNow =
      byStatus.length === 1
        ? `all ${plural(all.length, "vehicle")} ${all.length === 1 ? "is" : "are"} ${byStatus[0]!.replace(/^\d+ /, "")}`
        : `Fleet has ${plural(all.length, "vehicle")}: ${list(byStatus)}`;
    // "No vehicle is in the workshop", "No petrol truck is recorded".
    const onlyStatus =
      filters.status && !make && Object.values({ ...filters, status: undefined }).every((value) => !value);
    return answered(
      onlyStatus
        ? `No vehicle is ${statusNames[filters.status!]}: ${fleetNow}.`
        : `No ${describe(filters, 1, make)} is recorded. ${capital(fleetNow)}.`,
    );
  }
  const statuses = (["active", "workshop", "retired"] as const)
    .map((status) => [status, matches.filter((vehicle) => vehicle.status === status).length] as const)
    .filter(([, n]) => n);
  const withDriver = matches.filter((vehicle) => vehicle.current_driver_id).length;
  const parts = [`${matches.length.toLocaleString("en-US")} ${what}`];
  if (!filters.status)
    parts.push(
      statuses.length === 1
        ? matches.length === 1
          ? `, ${statusNames[statuses[0]![0]]}`
          : `, all ${statusNames[statuses[0]![0]]}`
        : `: ${list(statuses.map(([status, n]) => `${n} ${statusNames[status]}`))}`,
    );
  parts.push(".");
  if (!filters.driver && filters.status !== "retired")
    parts.push(
      ` ${withDriver === matches.length ? "Every one has a driver" : withDriver ? `${withDriver} ${withDriver === 1 ? "has" : "have"} a driver and ${matches.length - withDriver} ${matches.length - withDriver === 1 ? "has" : "have"} none` : "None has a driver"}.`,
    );
  const groups = by
    ? [...groupBy(matches, groupValue[by]).entries()].sort(
        (a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]),
      )
    : [];
  // "By category: Pickup 16, Car 14 and Van 11."
  if (by)
    parts.push(
      ` By ${groupNames[by]}: ${(groups.length > 8 ? (names: string[]) => `${names.join(", ")} and ${groups.length - 8} more` : list)(groups.slice(0, 8).map(([name, members]) => `${name} ${members.length.toLocaleString("en-US")}`))}.`,
    );
  const table = by
    ? {
        table: {
          caption: `${capital(what)} by ${groupNames[by]}`,
          columns: [capital(groupNames[by]), "Vehicles", "With a driver"],
          rows: groups
            .slice(0, 50)
            .map(([name, members]) => [
              name,
              String(members.length),
              String(members.filter((vehicle) => vehicle.current_driver_id).length),
            ]),
          total: ["Total", String(matches.length), String(withDriver)],
        },
      }
    : {};
  const sorted = [...matches].sort((a, b) => a.registration_no.localeCompare(b.registration_no));
  return answered(
    parts.join(""),
    sorted.slice(0, shown).map((vehicle) => vehicleEvidence(vehicle)),
    { has_more: sorted.length > shown, ...table },
  );
}

interface Totals {
  vehicle: string;
  fuel: number;
  litres: number;
  fuelEntries: number;
  distance: number;
  maintenance: number;
  maintenanceEntries: number;
}
/** Fuel and maintenance per vehicle (in cents, litres in hundredths) over a window. */
async function perVehicle(reader: Reader, window: Window | undefined, need: { fuel: boolean; maintenance: boolean }) {
  const totals = new Map<string, Totals>();
  const of = (vehicle: string) => {
    let row = totals.get(vehicle);
    if (!row) {
      row = { vehicle, fuel: 0, litres: 0, fuelEntries: 0, distance: 0, maintenance: 0, maintenanceEntries: 0 };
      totals.set(vehicle, row);
    }
    return row;
  };
  if (need.fuel)
    for (const row of (await reader.efficiency(window)).rows) {
      const entry = of(row.vehicle_id);
      entry.fuel += cents(row.amount);
      entry.litres += cents(row.litres);
      entry.fuelEntries += row.entries;
      entry.distance += Number(row.distance);
    }
  if (need.maintenance)
    for (const row of (await reader.maintenance()).items.filter((item) => within(window, item.entry_date))) {
      const entry = of(row.vehicle_id);
      entry.maintenance += cents(row.total_amount);
      entry.maintenanceEntries += 1;
    }
  return totals;
}

async function rankAnswer(
  reader: Reader,
  asked: Extract<Kind, { kind: "rank" }>,
  window: Window | undefined,
): Promise<AssistantAnswer> {
  const [{ items: vehicles }, currency] = await Promise.all([reader.vehicles(), reader.currency()]);
  const byId = new Map(vehicles.map((vehicle) => [vehicle.id, vehicle]));
  const when = during(window);
  const size = asked.top ?? (asked.one ? 1 : 5);
  if (asked.measure === "odometer") {
    const ranked = vehicles
      .filter((vehicle) => vehicle.status !== "retired")
      .sort((a, b) => (Number(b.current_odometer) - Number(a.current_odometer)) * (asked.lowest ? -1 : 1));
    const top = ranked.slice(0, Math.max(size, 1));
    return answered(
      `${asked.lowest ? "Lowest" : "Highest"} odometer readings among vehicles in use: ${list(top.slice(0, size).map((vehicle) => `${label(vehicle)} ${km(vehicle.current_odometer)}`))}. Readings come from the latest fuel entry, or the reading when the vehicle was added. Ask "fuel efficiency" for km per litre.`,
      top.slice(0, shown).map((vehicle) => vehicleEvidence(vehicle)),
      {
        table: {
          caption: `Vehicles by odometer (${asked.lowest ? "lowest" : "highest"} first)`,
          columns: ["Vehicle", "Status", "Odometer (km)"],
          rows: ranked
            .slice(0, Math.max(size, 10))
            .map((vehicle) => [
              label(vehicle),
              capital(statusNames[vehicle.status]),
              money(String(Number(vehicle.current_odometer))),
            ]),
        },
      },
    );
  }
  const need = {
    fuel: ["distance", "fuel", "litres", "cost"].includes(asked.measure),
    maintenance: ["maintenance", "cost"].includes(asked.measure),
  };
  const totals = [...(await perVehicle(reader, window, need)).values()].filter((row) => byId.has(row.vehicle));
  const value: Record<Exclude<Measure, "odometer">, (row: Totals) => number> = {
    distance: (row) => row.distance,
    fuel: (row) => row.fuel,
    litres: (row) => row.litres,
    maintenance: (row) => row.maintenance,
    cost: (row) => row.fuel + row.maintenance,
  };
  const measure = asked.measure as Exclude<Measure, "odometer">;
  const used = totals.filter((row) => value[measure](row) > 0);
  const ranked = used.sort((a, b) => (value[measure](b) - value[measure](a)) * (asked.lowest ? -1 : 1));
  const shownAs: Record<Exclude<Measure, "odometer">, (row: Totals) => string> = {
    distance: (row) => km(String(row.distance)),
    fuel: (row) => amountOf(currency, row.fuel),
    litres: (row) => litres(fromCents(row.litres)),
    maintenance: (row) => amountOf(currency, row.maintenance),
    cost: (row) => amountOf(currency, row.fuel + row.maintenance),
  };
  const nouns: Record<Exclude<Measure, "odometer">, string> = {
    distance: "distance driven (between fill-ups)",
    fuel: "fuel spend",
    litres: "fuel used",
    maintenance: "maintenance spend",
    cost: "running cost (fuel and maintenance)",
  };
  if (!ranked.length)
    return answered(
      `No ${measure === "maintenance" ? "maintenance" : "fuel"} is recorded${when || " yet"}, so there is nothing to rank.`,
    );
  const top = ranked.slice(0, size);
  const columns =
    measure === "cost"
      ? ["Vehicle", `Fuel (${currency})`, `Maintenance (${currency})`, `Total (${currency})`]
      : measure === "maintenance"
        ? ["Vehicle", "Entries", `Maintenance (${currency})`]
        : ["Vehicle", "Fuel entries", "Distance (km)", "Litres", `Fuel (${currency})`];
  const rowOf = (row: Totals) => {
    const vehicle = label(byId.get(row.vehicle)!);
    return measure === "cost"
      ? [
          vehicle,
          money(fromCents(row.fuel)),
          money(fromCents(row.maintenance)),
          money(fromCents(row.fuel + row.maintenance)),
        ]
      : measure === "maintenance"
        ? [vehicle, String(row.maintenanceEntries), money(fromCents(row.maintenance))]
        : [
            vehicle,
            String(row.fuelEntries),
            money(String(row.distance)),
            money(fromCents(row.litres)),
            money(fromCents(row.fuel)),
          ];
  };
  return answered(
    `${asked.lowest ? "Lowest" : "Highest"} ${nouns[measure]}${when}: ${list(top.map((row) => `${label(byId.get(row.vehicle)!)} ${shownAs[measure](row)}`))}.${ranked.length < vehicles.length && asked.lowest ? ` ${plural(vehicles.length - ranked.length, "vehicle")} had none and ${vehicles.length - ranked.length === 1 ? "is" : "are"} left out.` : ""}`,
    top.slice(0, shown).map((row) => vehicleEvidence(byId.get(row.vehicle)!)),
    {
      table: {
        caption: `Vehicles by ${nouns[measure]}${when}`,
        columns,
        rows: ranked.slice(0, Math.min(50, Math.max(size, 10))).map(rowOf),
      },
    },
  );
}

async function efficiencyAnswer(
  reader: Reader,
  identifier: string | undefined,
  order: "best" | "worst" | undefined,
  window: Window | undefined,
): Promise<AssistantAnswer> {
  const [report, currency, { items: vehicles }] = await Promise.all([
    reader.efficiency(window),
    reader.currency(),
    reader.vehicles(),
  ]);
  const byId = new Map(vehicles.map((vehicle) => [vehicle.id, vehicle]));
  const when = window ? window.label : "All recorded fuel";
  if (identifier) {
    const vehicle = await reader.vehicle(identifier);
    if (!vehicle) return missing(identifier);
    const row = report.rows.find((entry) => entry.vehicle_id === vehicle.id);
    if (!row?.entries || !row.km_per_litre)
      return answered(
        `${label(vehicle)} has no fuel recorded${during(window)}, so its fuel average can't be worked out.`,
        [vehicleEvidence(vehicle)],
      );
    return answered(
      `${when}: ${label(vehicle)} averaged ${row.km_per_litre} km per litre: ${km(row.distance)} on ${litres(row.litres)} over ${plural(row.entries, "fill-up")} (${amountOf(currency, cents(row.amount))}). Fleet works it out as the distance between fill-ups divided by the litres added.`,
      [vehicleEvidence(vehicle)],
    );
  }
  const used = report.rows.filter((row) => row.entries && row.km_per_litre && byId.has(row.vehicle_id));
  if (!used.length) return answered(`No fuel is recorded${during(window)}, so fuel efficiency can't be worked out.`);
  const distance = used.reduce((sum, row) => sum + Number(row.distance), 0);
  const fuel = used.reduce((sum, row) => sum + cents(row.litres), 0);
  const spend = used.reduce((sum, row) => sum + cents(row.amount), 0);
  const entries = used.reduce((sum, row) => sum + row.entries, 0);
  const sorted = [...used].sort((a, b) => Number(b.km_per_litre) - Number(a.km_per_litre));
  const ranked = order === "worst" ? [...sorted].reverse() : sorted;
  const named = (row: (typeof used)[number]) =>
    `${row.vehicle_registration} ${row.make_model} (${row.km_per_litre} km per litre)`;
  const best = sorted[0]!;
  const worst = sorted.at(-1)!;
  const lead =
    order === "worst"
      ? `The least fuel-efficient vehicle is ${named(worst)}. `
      : order === "best"
        ? `The most fuel-efficient vehicle is ${named(best)}. `
        : "";
  const average = (distance / (fuel / 100)).toFixed(2);
  const idle = vehicles.length - used.length;
  return answered(
    `${lead}${when}: the fleet drove ${km(String(distance))} on ${litres(fromCents(fuel))}, ${average} km per litre on average, over ${plural(entries, "fill-up")} costing ${amountOf(currency, spend)}. ${order ? "" : `Best ${named(best)}; worst ${named(worst)}. `}${idle ? `${plural(idle, "vehicle")} had no fuel recorded and ${idle === 1 ? "is" : "are"} left out. ` : ""}Fleet works out km per litre as the distance between fill-ups divided by the litres added.`,
    ranked
      .slice(0, shown)
      .map((row) =>
        vehicleEvidence(
          byId.get(row.vehicle_id)!,
          `${row.vehicle_registration} · ${row.make_model} · ${row.km_per_litre} km per litre · ${km(row.distance)} on ${litres(row.litres)}`,
        ),
      ),
    {
      has_more: ranked.length > shown,
      table: {
        caption: `Fuel efficiency: ${when}`,
        columns: ["Vehicle", "Fill-ups", "Distance (km)", "Litres", `Fuel (${currency})`, "km per litre"],
        rows: ranked
          .slice(0, 50)
          .map((row) => [
            `${row.vehicle_registration} ${row.make_model}`,
            String(row.entries),
            money(String(Number(row.distance))),
            money(Number(row.litres).toFixed(2)),
            money(row.amount),
            row.km_per_litre!,
          ]),
        total: [
          "Fleet",
          String(entries),
          money(String(distance)),
          money(fromCents(fuel)),
          money(fromCents(spend)),
          average,
        ],
      },
    },
  );
}

const monthLabel = (date: string) => readableDate(`${date.slice(0, 7)}-01`).replace(/^\d+ /, "");

async function maintenanceAnswer(
  reader: Reader,
  asked: Extract<Kind, { kind: "maintenance" }>,
  window: Window | undefined,
): Promise<AssistantAnswer> {
  let vehicle: FleetVehicle | undefined;
  if (asked.vehicle) {
    vehicle = await reader.vehicle(asked.vehicle);
    if (!vehicle) return missing(asked.vehicle);
  }
  const [{ items }, currency] = await Promise.all([reader.maintenance(vehicle?.id), reader.currency()]);
  const entries = items
    .filter((entry) => within(window, entry.entry_date))
    .filter((entry) => !asked.billing || entry.billing_status === asked.billing)
    .filter((entry) => !asked.where || entry.is_external === (asked.where === "external"))
    .sort((a, b) => b.entry_date.localeCompare(a.entry_date) || b.code.localeCompare(a.code));
  const subject = [
    asked.where === "external" ? "outside-workshop" : asked.where === "inhouse" ? "in-house" : "",
    "maintenance",
  ]
    .filter(Boolean)
    .join(" ");
  const scope = `${vehicle ? ` on ${label(vehicle)}` : ""}${during(window)}`;
  const billingWords =
    asked.billing === "pending" ? " waiting for a bill" : asked.billing === "billed" ? " billed" : "";
  if (!entries.length)
    return answered(
      `No ${subject}${billingWords} is recorded${scope}.${asked.billing === "pending" ? " A bill is waiting only when an outside workshop's invoice is recorded on the entry and no bill has been made from it yet." : ""}`,
      vehicle ? [vehicleEvidence(vehicle)] : [],
    );
  const sum = (rows: FleetMaintenanceEntry[], key: "total_amount" | "labour_amount" | "parts_amount") =>
    rows.reduce((total, entry) => total + cents(entry[key]), 0);
  const external = entries.filter((entry) => entry.is_external);
  const pending = external.filter((entry) => entry.billing_status === "pending");
  const parts = [
    `${plural(entries.length, `${subject} entry`, `${subject} entries`)}${billingWords}${scope}: ${amountOf(currency, sum(entries, "total_amount"))} (labour ${amountOf(currency, sum(entries, "labour_amount"))}, parts ${amountOf(currency, sum(entries, "parts_amount"))}).`,
  ];
  if (!asked.where && !asked.billing)
    parts.push(
      external.length
        ? ` In-house: ${plural(entries.length - external.length, "entry", "entries")}, ${amountOf(currency, sum(entries, "total_amount") - sum(external, "total_amount"))}. Outside workshops: ${plural(external.length, "entry", "entries")}, ${amountOf(currency, sum(external, "total_amount"))}${pending.length ? `, of which ${plural(pending.length, "entry is", "entries are")} waiting for a bill (${amountOf(currency, sum(pending, "total_amount"))}: the supplier's invoice is recorded and no bill has been made yet)` : ""}.`
        : " All of it was done in-house, so there is no supplier bill.",
    );
  // D18: what "pending" means, said when it is asked about.
  if (asked.billing === "pending")
    parts.push(
      ` Each was done by an outside workshop whose invoice is recorded on the entry; no bill has been made from it yet (Fleet doesn't make bills: ${plural(new Set(entries.map((entry) => entry.supplier_id)).size, "supplier")} to bill in Purchases).`,
    );
  let table = {};
  const by = asked.by;
  if (by === "vehicle" && !vehicle) {
    const groups = [...groupBy(entries, (entry) => entry.vehicle_registration).entries()].sort(
      (a, b) => sum(b[1], "total_amount") - sum(a[1], "total_amount"),
    );
    table = {
      table: {
        caption: `Maintenance by vehicle${scope}`,
        columns: ["Vehicle", "Entries", `Labour (${currency})`, `Parts (${currency})`, `Total (${currency})`],
        rows: groups
          .slice(0, 50)
          .map(([name, rows]) => [
            name,
            String(rows.length),
            money(fromCents(sum(rows, "labour_amount"))),
            money(fromCents(sum(rows, "parts_amount"))),
            money(fromCents(sum(rows, "total_amount"))),
          ]),
        total: [
          "Total",
          String(entries.length),
          money(fromCents(sum(entries, "labour_amount"))),
          money(fromCents(sum(entries, "parts_amount"))),
          money(fromCents(sum(entries, "total_amount"))),
        ],
      },
    };
    if (groups.length > 50) parts.push(` The table shows the 50 vehicles with the most spend.`);
  } else if (by === "month") {
    const groups = [...groupBy(entries, (entry) => entry.entry_date.slice(0, 7)).entries()].sort((a, b) =>
      a[0].localeCompare(b[0]),
    );
    table = {
      table: {
        caption: `Maintenance by month${scope}`,
        columns: ["Month", "Entries", `Total (${currency})`],
        rows: groups
          .slice(-50)
          .map(([month, rows]) => [
            monthLabel(month),
            String(rows.length),
            money(fromCents(sum(rows, "total_amount"))),
          ]),
        total: ["Total", String(entries.length), money(fromCents(sum(entries, "total_amount")))],
      },
    };
  }
  return answered(
    parts.join(""),
    entries.slice(0, shown).map((entry) => maintenanceEvidence(entry, currency)),
    {
      has_more: entries.length > shown,
      ...table,
    },
  );
}

async function fuelAnswer(
  reader: Reader,
  identifier: string | undefined,
  billing: "pending" | "billed" | undefined,
  window: Window | undefined,
): Promise<AssistantAnswer> {
  let vehicle: FleetVehicle | undefined;
  if (identifier) {
    vehicle = await reader.vehicle(identifier);
    if (!vehicle) return missing(identifier);
  }
  const [{ items }, currency] = await Promise.all([reader.fuel(vehicle?.id), reader.currency()]);
  const entries = items
    .filter((entry) => within(window, entry.entry_date))
    .filter((entry) => !billing || entry.billing_status === billing)
    .sort((a, b) => b.entry_date.localeCompare(a.entry_date) || b.code.localeCompare(a.code));
  const scope = `${vehicle ? ` for ${label(vehicle)}` : ""}${during(window)}`;
  const billingWords = billing === "pending" ? " waiting for a bill" : billing === "billed" ? " billed" : "";
  if (!entries.length)
    return answered(
      `No fuel entry${billingWords} is recorded${scope}.${billing === "pending" ? ` A fuel entry waits for a bill only when it names a supplier and their invoice; ${items.filter((entry) => !entry.supplier_id).length ? "fuel without a supplier is paid directly and has no bill" : "none is waiting"}.` : ""}`,
      vehicle ? [vehicleEvidence(vehicle)] : [],
    );
  const amount = entries.reduce((sum, entry) => sum + cents(entry.amount), 0);
  const volume = entries.reduce((sum, entry) => sum + cents(entry.litres), 0);
  const distance = entries.reduce((sum, entry) => sum + (Number(entry.odometer) - Number(entry.previous_odometer)), 0);
  const average = volume ? (distance / (volume / 100)).toFixed(2) : undefined;
  const latest = entries[0]!;
  return answered(
    `${plural(entries.length, "fuel entry", "fuel entries")}${billingWords}${scope}: ${litres(fromCents(volume))}, ${amountOf(currency, amount)}${average ? `, ${km(String(distance))} driven at ${average} km per litre` : ""}. The latest, ${latest.code} on ${readableDate(latest.entry_date)}, read ${km(latest.odometer)}.`,
    entries.slice(0, shown).map((entry) => fuelEvidence(entry, currency)),
    { has_more: entries.length > shown },
  );
}

async function costsAnswer(
  reader: Reader,
  identifier: string | undefined,
  by: "vehicle" | "month" | undefined,
  window: Window | undefined,
): Promise<AssistantAnswer> {
  let vehicle: FleetVehicle | undefined;
  if (identifier) {
    vehicle = await reader.vehicle(identifier);
    if (!vehicle) return missing(identifier);
  }
  const [fuel, maintenance, currency, { items: vehicles }] = await Promise.all([
    reader.fuel(vehicle?.id),
    reader.maintenance(vehicle?.id),
    reader.currency(),
    reader.vehicles(),
  ]);
  const fuelRows = fuel.items.filter((entry) => within(window, entry.entry_date));
  const workRows = maintenance.items.filter((entry) => within(window, entry.entry_date));
  const fuelTotal = fuelRows.reduce((sum, entry) => sum + cents(entry.amount), 0);
  const workTotal = workRows.reduce((sum, entry) => sum + cents(entry.total_amount), 0);
  const scope = `${vehicle ? ` of ${label(vehicle)}` : ""}${during(window)}`;
  if (!fuelRows.length && !workRows.length)
    return answered(
      `No fuel or maintenance is recorded${vehicle ? ` for ${label(vehicle)}` : ""}${during(window)}.`,
      vehicle ? [vehicleEvidence(vehicle)] : [],
    );
  const summary = `Running costs${scope}: ${amountOf(currency, fuelTotal + workTotal)}. Fuel ${amountOf(currency, fuelTotal)} (${plural(fuelRows.length, "entry", "entries")}); maintenance ${amountOf(currency, workTotal)} (${plural(workRows.length, "entry", "entries")}). Fleet records no other running costs (insurance, tolls and the like are not kept in Fleet).`;
  type Row = { name: string; fuel: number; work: number };
  const rows = new Map<string, Row>();
  const add = (key: string, name: string, fuelAmount: number, workAmount: number) => {
    const row = rows.get(key) ?? { name, fuel: 0, work: 0 };
    row.fuel += fuelAmount;
    row.work += workAmount;
    rows.set(key, row);
  };
  const grouping = by ?? (vehicle ? "month" : undefined);
  if (grouping === "month") {
    for (const entry of fuelRows)
      add(entry.entry_date.slice(0, 7), monthLabel(entry.entry_date), cents(entry.amount), 0);
    for (const entry of workRows)
      add(entry.entry_date.slice(0, 7), monthLabel(entry.entry_date), 0, cents(entry.total_amount));
  } else if (grouping === "vehicle") {
    for (const entry of fuelRows) add(entry.vehicle_id, entry.vehicle_registration, cents(entry.amount), 0);
    for (const entry of workRows) add(entry.vehicle_id, entry.vehicle_registration, 0, cents(entry.total_amount));
  }
  const ordered = [...rows.entries()].sort((a, b) =>
    grouping === "month" ? a[0].localeCompare(b[0]) : b[1].fuel + b[1].work - (a[1].fuel + a[1].work),
  );
  const table = grouping
    ? {
        table: {
          caption: `Running costs by ${grouping}${scope}`,
          columns: [capital(grouping), `Fuel (${currency})`, `Maintenance (${currency})`, `Total (${currency})`],
          rows: (grouping === "month" ? ordered.slice(-50) : ordered.slice(0, 50)).map(([, row]) => [
            row.name,
            money(fromCents(row.fuel)),
            money(fromCents(row.work)),
            money(fromCents(row.fuel + row.work)),
          ]),
          total: [
            "Total",
            money(fromCents(fuelTotal)),
            money(fromCents(workTotal)),
            money(fromCents(fuelTotal + workTotal)),
          ],
        },
      }
    : {};
  const byId = new Map(vehicles.map((entry) => [entry.id, entry]));
  const evidence = vehicle
    ? [vehicleEvidence(vehicle)]
    : grouping === "vehicle"
      ? ordered
          .slice(0, shown)
          .map(([id]) => byId.get(id))
          .filter((entry): entry is FleetVehicle => Boolean(entry))
          .map((entry) => vehicleEvidence(entry))
      : [];
  return answered(`${summary}${grouping ? "" : ' Ask "by vehicle" or "by month" for the breakdown.'}`, evidence, table);
}

async function toolsAnswer(
  reader: Reader,
  identifier: string | undefined,
  bad: boolean | undefined,
): Promise<AssistantAnswer> {
  if (identifier) {
    const vehicle = await reader.vehicle(identifier);
    if (!vehicle) return missing(identifier);
    const tools = (await reader.tools(vehicle.id)).items;
    const shownTools = tools.filter((tool) => !bad || tool.condition !== "good");
    if (!shownTools.length)
      return answered(
        bad
          ? `No tool in ${label(vehicle)} is damaged or destroyed${tools.length ? ` (${plural(tools.length, "tool")} recorded, all in good condition)` : ""}.`
          : `No tools are recorded in ${label(vehicle)}. Add them on Fleet › Vehicles, or ask "add a tool to ${vehicle.registration_no}".`,
        [vehicleEvidence(vehicle)],
      );
    return answered(
      `${label(vehicle)} keeps ${plural(shownTools.length, bad ? "damaged or destroyed tool" : "tool")}: ${list(shownTools.map(toolWords))}.`,
      [vehicleEvidence(vehicle)],
    );
  }
  const { items: vehicles } = await reader.vehicles();
  const holding = vehicles.filter((vehicle) => vehicle.tool_count > 0);
  if (!holding.length)
    return answered("No tools are recorded in any vehicle. Each vehicle's tools are kept on Fleet › Vehicles.");
  const tools = (
    await Promise.all(
      holding.slice(0, 100).map(async (vehicle) => ({ vehicle, tools: (await reader.tools(vehicle.id)).items })),
    )
  ).flatMap(({ vehicle, tools: kept }) => kept.map((tool) => ({ vehicle, tool })));
  const wanted = tools.filter(({ tool }) =>
    bad ? tool.condition !== "good" && !tool.replaced_by_tool_id : !tool.replaced_by_tool_id,
  );
  if (!wanted.length)
    return answered(
      bad
        ? `No tool is damaged or destroyed and waiting to be replaced (${plural(tools.length, "tool")} recorded in ${plural(holding.length, "vehicle")}).`
        : "No tools are recorded in any vehicle.",
    );
  return answered(
    `${plural(wanted.length, bad ? "damaged or destroyed tool" : "tool")} ${bad ? "not yet replaced" : "kept"} in ${plural(new Set(wanted.map(({ vehicle }) => vehicle.id)).size, "vehicle")}: ${list(wanted.slice(0, 10).map(({ vehicle, tool }) => `${toolWords(tool)} in ${vehicle.registration_no}`))}${wanted.length > 10 ? " and more" : ""}.`,
    [...new Map(wanted.map(({ vehicle }) => [vehicle.id, vehicle])).values()]
      .slice(0, shown)
      .map((vehicle) => vehicleEvidence(vehicle)),
  );
}
const toolWords = (tool: FleetTool) =>
  `${tool.quantity} × ${tool.name}${tool.condition === "good" ? "" : ` (${tool.condition}${tool.replaced_by_tool_id ? ", replaced" : ""})`}`;

async function licenceAnswer(
  reader: Reader,
  today: string,
  days = 60,
  expiredOnly?: boolean,
): Promise<AssistantAnswer> {
  const { items } = await reader.drivers();
  const active = items.filter((driver) => driver.status === "active");
  if (!active.length) return answered("No active drivers are recorded in Fleet.");
  const span = days >= 365 && days % 365 === 0 ? plural(days / 365, "year") : plural(days, "day");
  const until = new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
  const expired = active
    .filter((driver) => driver.licence_expires_on < today)
    .sort((a, b) => a.licence_expires_on.localeCompare(b.licence_expires_on));
  const soon = expiredOnly
    ? []
    : active
        .filter((driver) => driver.licence_expires_on >= today && driver.licence_expires_on <= until)
        .sort((a, b) => a.licence_expires_on.localeCompare(b.licence_expires_on));
  const who = (driver: FleetDriver) =>
    `${driver.code} ${driver.employee_name} (${driver.licence_class}, ${readableDate(driver.licence_expires_on)})`;
  const evidence = [...expired, ...soon]
    .slice(0, shown)
    .map((driver) =>
      driverEvidence(
        driver,
        `${driver.employee_name} · ${driver.licence_class} licence · expires ${readableDate(driver.licence_expires_on)} · ${driver.assigned_vehicle_registration ?? "No vehicle"}`,
      ),
    );
  const parts = [
    expired.length
      ? `${plural(expired.length, "active driver's licence has", "active drivers' licences have")} expired: ${list(expired.slice(0, 10).map(who))}.`
      : "No active driver's licence has expired.",
  ];
  if (!expiredOnly)
    parts.push(
      soon.length
        ? `${plural(soon.length, "licence expires", "licences expire")} in the next ${span}: ${list(soon.slice(0, 10).map(who))}.`
        : `None expires in the next ${span}.`,
    );
  if (!expired.length && !soon.length) {
    const next = [...active].sort((a, b) => a.licence_expires_on.localeCompare(b.licence_expires_on))[0]!;
    parts.push(`The next to expire is ${who(next)}.`);
    evidence.push(
      driverEvidence(
        next,
        `${next.employee_name} · ${next.licence_class} licence · expires ${readableDate(next.licence_expires_on)}`,
      ),
    );
  }
  return answered(parts.join(" "), evidence, { has_more: expired.length + soon.length > shown });
}

async function driversAnswer(reader: Reader, filter: "unassigned" | "inactive" | "all"): Promise<AssistantAnswer> {
  const { items } = await reader.drivers();
  if (filter === "all") {
    if (!items.length) return answered("No driver has been recorded in Fleet yet.");
    const active = items.filter((driver) => driver.status === "active").length;
    return answered(
      `${plural(items.length, "driver")} in Fleet (${active} active): ${list(items.slice(0, 10).map((driver) => `${driver.code} ${driver.employee_name}`))}${items.length > 10 ? " and more" : ""}.`,
      items
        .slice(0, shown)
        .map((driver) =>
          driverEvidence(
            driver,
            `${driver.employee_name} · ${driver.status} · ${driver.licence_class} licence · expires ${readableDate(driver.licence_expires_on)}`,
          ),
        ),
      { has_more: items.length > shown },
    );
  }
  const matches =
    filter === "unassigned"
      ? items.filter((driver) => driver.status === "active" && !driver.assigned_vehicle_id)
      : items.filter((driver) => driver.status === "inactive");
  if (!matches.length)
    return answered(
      filter === "unassigned"
        ? `Every active driver has a vehicle (${plural(items.filter((driver) => driver.status === "active").length, "active driver")}).`
        : `No driver is inactive (${plural(items.length, "driver")} in all).`,
    );
  return answered(
    `${plural(matches.length, filter === "unassigned" ? "active driver has" : "driver is", filter === "unassigned" ? "active drivers have" : "drivers are")} ${filter === "unassigned" ? "no vehicle" : "inactive"}: ${list(matches.slice(0, 10).map((driver) => `${driver.code} ${driver.employee_name}`))}${matches.length > 10 ? " and more" : ""}.${filter === "unassigned" ? ' Ask "assign DRV-… to <registration>" to give one a vehicle.' : ""}`,
    matches
      .slice(0, shown)
      .map((driver) =>
        driverEvidence(
          driver,
          `${driver.employee_name} · ${driver.licence_class} licence · expires ${readableDate(driver.licence_expires_on)}`,
        ),
      ),
    { has_more: matches.length > shown },
  );
}
