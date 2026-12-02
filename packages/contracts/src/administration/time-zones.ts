import { z } from "zod";

import { countryTimeZones } from "./country-time-zones.js";

export { countryTimeZones, countryTimeZonesVersion } from "./country-time-zones.js";

/** An IANA time zone name this runtime can use, e.g. "Asia/Karachi". */
export const timeZoneSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine((zone) => isKnownTimeZone(zone), { message: "unknown time zone" });

function isKnownTimeZone(zone: string) {
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** The time zones in use in a country, most populous region first; empty for an unknown code. */
export function timeZonesForCountry(countryCode: string): readonly string[] {
  return countryTimeZones[countryCode] ?? [];
}

/** The country's default time zone (its most populous region), or undefined for an unknown code. */
export function defaultTimeZone(countryCode: string): string | undefined {
  return countryTimeZones[countryCode]?.[0];
}

/** Whether `zone` is one of the country's time zones. */
export function isTimeZoneForCountry(countryCode: string, zone: string): boolean {
  return timeZonesForCountry(countryCode).includes(zone);
}

/**
 * The zone's UTC offset at `at` as "UTC+05:00". Zones with daylight saving show the
 * offset in force at that moment.
 */
export function timeZoneOffset(zone: string, at = new Date()): string {
  const name = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" })
    .formatToParts(at)
    .find((part) => part.type === "timeZoneName")?.value;
  // "GMT+05:00", "GMT-03:30", or plain "GMT" for UTC itself.
  return !name || name === "GMT" ? "UTC+00:00" : name.replace("GMT", "UTC");
}

/** A picker label such as "(UTC+05:00) Asia/Karachi". */
export function timeZoneLabel(zone: string, at = new Date()): string {
  return `(${timeZoneOffset(zone, at)}) ${zone}`;
}
