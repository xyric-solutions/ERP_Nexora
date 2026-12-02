import { timeZoneLabel, timeZonesForCountry } from "@nexora/contracts";

/** Picker options for a country's time zones, labelled like "(UTC+05:00) Asia/Karachi"; empty for no country. */
export function timeZoneOptions(country: string, at = new Date()): { value: string; label: string }[] {
  return timeZonesForCountry(country).map((zone) => ({ value: zone, label: timeZoneLabel(zone, at) }));
}

/**
 * The zone to preselect once a country is chosen: its only zone. A country with
 * several zones starts unselected, so the person picks theirs rather than
 * accepting a guess.
 */
export function initialTimeZone(country: string): string {
  const zones = timeZonesForCountry(country);
  return zones.length === 1 ? zones[0]! : "";
}
