import { describe, expect, it } from "vitest";
import {
  countryTimeZones,
  defaultTimeZone,
  isTimeZoneForCountry,
  registerOrganisationRequestSchema,
  timeZoneLabel,
  timeZonesForCountry,
} from "@nexora/contracts";
import { clockAt } from "../../server/api/src/modules/shared/company-clock.js";
import { resolvePeriod } from "../../server/api/src/modules/assistant/report-answers.js";
import { initialTimeZone, timeZoneOptions } from "../../app/features/administration/model/time-zone.js";

describe("country time zones", () => {
  it("lists each country's own zones with its most populous region first", () => {
    expect(timeZonesForCountry("PK")).toEqual(["Asia/Karachi"]);
    expect(timeZonesForCountry("AE")).toEqual(["Asia/Dubai"]);
    // zone.tab names the country's own zone, not a neighbour's (zone1970.tab would give Asia/Riyadh).
    expect(timeZonesForCountry("KW")).toEqual(["Asia/Kuwait"]);
    expect(timeZonesForCountry("US")[0]).toBe("America/New_York");
    expect(timeZonesForCountry("US")).toEqual(expect.arrayContaining(["America/Chicago", "America/Los_Angeles", "Pacific/Honolulu"]));
    expect(timeZonesForCountry("ZZ")).toEqual([]);
    expect(defaultTimeZone("PK")).toBe("Asia/Karachi");
    expect(defaultTimeZone("ZZ")).toBeUndefined();
  });

  it("only contains zones this runtime accepts", () => {
    for (const zones of Object.values(countryTimeZones))
      for (const zone of zones) expect(() => new Intl.DateTimeFormat("en", { timeZone: zone })).not.toThrow();
  });

  it("labels zones with the offset in force", () => {
    expect(timeZoneLabel("Asia/Karachi")).toBe("(UTC+05:00) Asia/Karachi");
    expect(timeZoneLabel("Asia/Kolkata")).toBe("(UTC+05:30) Asia/Kolkata");
    expect(timeZoneLabel("America/New_York", new Date("2026-01-15T12:00:00Z"))).toBe("(UTC-05:00) America/New_York");
    expect(timeZoneLabel("America/New_York", new Date("2026-07-15T12:00:00Z"))).toBe("(UTC-04:00) America/New_York");
    expect(timeZoneLabel("Europe/London", new Date("2026-01-15T12:00:00Z"))).toBe("(UTC+00:00) Europe/London");
  });

  it("preselects a single-zone country and makes a multi-zone country choose", () => {
    expect(initialTimeZone("PK")).toBe("Asia/Karachi");
    expect(initialTimeZone("AE")).toBe("Asia/Dubai");
    expect(initialTimeZone("US")).toBe("");
    expect(initialTimeZone("")).toBe("");
    expect(timeZoneOptions("US").length).toBe(timeZonesForCountry("US").length);
    expect(timeZoneOptions("PK")).toEqual([{ value: "Asia/Karachi", label: "(UTC+05:00) Asia/Karachi" }]);
  });

  it("accepts registration without a zone and refuses a zone from another country", () => {
    const registration = {
      organisation_type: "private_limited",
      organisation_name: "Lantern Works",
      country_code: "US",
      financial_year_start_month: 1,
      admin_full_name: "Ayesha Khan",
      admin_email: "ayesha@example.com",
      admin_password: "correct horse",
      admin_password_confirmation: "correct horse",
    };
    expect(registerOrganisationRequestSchema.safeParse(registration).success).toBe(true);
    expect(registerOrganisationRequestSchema.safeParse({ ...registration, time_zone: "America/Chicago" }).success).toBe(true);
    const wrongCountry = registerOrganisationRequestSchema.safeParse({ ...registration, time_zone: "Asia/Karachi" });
    expect(wrongCountry.success).toBe(false);
    expect(wrongCountry.error?.issues[0]?.path).toEqual(["time_zone"]);
    expect(registerOrganisationRequestSchema.safeParse({ ...registration, time_zone: "Mars/Olympus" }).success).toBe(false);
    expect(isTimeZoneForCountry("PK", "Asia/Karachi")).toBe(true);
  });
});

describe("company clock", () => {
  it("puts 00:30 PKT on the 1st in the new month although UTC is still on the 30th", () => {
    const instant = new Date("2026-11-30T19:30:00Z");
    expect(clockAt("Asia/Karachi", instant)).toEqual({
      timeZone: "Asia/Karachi",
      today: "2026-12-01",
      monthStart: "2026-12-01",
      monthEnd: "2026-12-31",
    });
    expect(clockAt("UTC", instant).today).toBe("2026-11-30");
  });

  it("keeps a US company on the previous day until its own midnight, across daylight saving", () => {
    // 03:30 UTC on 1 March is still 22:30 on 28 February in New York (UTC-5).
    expect(clockAt("America/New_York", new Date("2026-03-01T03:30:00Z"))).toMatchObject({
      today: "2026-02-28",
      monthStart: "2026-02-01",
      monthEnd: "2026-02-28",
    });
    // In July New York is UTC-4: 03:30 UTC on 1 July is 23:30 on 30 June.
    expect(clockAt("America/New_York", new Date("2026-07-01T03:30:00Z")).today).toBe("2026-06-30");
    expect(clockAt("America/New_York", new Date("2026-07-01T04:30:00Z")).today).toBe("2026-07-01");
    expect(clockAt("America/Los_Angeles", new Date("2028-03-01T07:59:00Z")).monthEnd).toBe("2028-02-29");
  });

  it("falls back to UTC for an unknown zone instead of failing", () => {
    expect(clockAt("Nowhere/Town", new Date("2026-11-30T19:30:00Z"))).toMatchObject({ timeZone: "UTC", today: "2026-11-30" });
  });

  it("resolves report periods from the company's today", async () => {
    const reports = { fiscalYearContaining: async () => ({ start: "2026-07-01", end: "2027-06-30" }) } as never;
    const context = {} as never;
    // On 1 December in Karachi, "this month" is December even while UTC is still in November.
    expect(await resolvePeriod(reports, context, "company", { kind: "relative", unit: "month", offset: 0 }, "2026-12-01")).toEqual({
      from: "2026-12-01",
      to: "2026-12-01",
      label: "This month to date",
    });
    expect(await resolvePeriod(reports, context, "company", { kind: "relative", unit: "month", offset: -1 }, "2026-12-01")).toEqual({
      from: "2026-11-01",
      to: "2026-11-30",
      label: "Last month",
    });
  });
});
