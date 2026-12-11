import type { ActionContext } from "./fields.js";
import { tolerant } from "./hr-hire.js";

/**
 * Wall-clock times typed in the chat (an interview at 10:30, a check-in at 9:05), read in a
 * time zone: the company's (H6 interviews) or the employee's shift (H7 attendance).
 */

/** The company's time zone, from its clock; UTC when it has none. */
export async function zoneOf(action: ActionContext) {
  const clock = action.sources.clock;
  return (clock && (await tolerant(() => clock.read(action.context, action.company)))?.timeZone) || "UTC";
}

/** The UTC instant of a wall-clock time in a time zone. */
export function zonedInstant(day: string, hour: number, minute: number, zone: string) {
  const [year, month, date] = day.split("-").map(Number) as [number, number, number];
  const wall = Date.UTC(year, month - 1, date, hour, minute);
  const offset = (at: number) => {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).formatToParts(new Date(at));
    const part = (type: string) => Number(parts.find((entry) => entry.type === type)?.value ?? 0);
    return Date.UTC(part("year"), part("month") - 1, part("day"), part("hour") % 24, part("minute")) - at;
  };
  const first = wall - offset(wall);
  return new Date(wall - offset(first)).toISOString();
}

/** "9:05", "09.05", "9 am", "5:30 pm", "1730" → minutes after midnight; undefined when it isn't a time. */
export function parseClock(text: string): number | undefined {
  const value = text.trim().toLowerCase().replace(/\s+/g, " ");
  const match = /^(\d{1,2})(?:[:.]?(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?$/.exec(value);
  if (!match) return undefined;
  let hour = Number(match[1]);
  const minute = match[2] ? Number(match[2]) : 0;
  const half = match[3]?.replaceAll(".", "");
  if (!match[2] && !half && match[1]!.length > 2) return undefined;
  if (half && (hour < 1 || hour > 12)) return undefined;
  if (half === "pm" && hour < 12) hour += 12;
  if (half === "am" && hour === 12) hour = 0;
  return hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59 ? hour * 60 + minute : undefined;
}

/** Minutes after midnight as "09:05" (a value of 1440 or more is the next day's time). */
export const clockText = (minutes: number) =>
  `${String(Math.floor(minutes / 60) % 24).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

/** An instant's date and "HH:MM" in a time zone. */
export function wallClock(instant: string, zone: string): { day: string; time: string } {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).formatToParts(new Date(instant));
    const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? "";
    return { day: `${part("year")}-${part("month")}-${part("day")}`, time: `${part("hour")}:${part("minute")}` };
  } catch {
    return { day: instant.slice(0, 10), time: instant.slice(11, 16) };
  }
}

/** "90", "90 minutes", "1.5 hours", "2h", "2h 30m", "1:30" → whole minutes; undefined when it isn't a duration. */
export function parseDuration(text: string): number | undefined {
  const value = text.trim().toLowerCase().replace(/\s+/g, " ");
  let match = /^(\d+(?:\.\d+)?) ?(?:h|hrs?|hours?)(?: (?:and )?(\d+) ?(?:m|mins?|minutes?))?$/.exec(value);
  if (match) return Math.round(Number(match[1]) * 60 + Number(match[2] ?? 0));
  match = /^(\d+)h ?(\d+)m?$/.exec(value);
  if (match) return Number(match[1]) * 60 + Number(match[2]);
  match = /^(\d+) ?(?:m|mins?|minutes?)?$/.exec(value);
  if (match) return Number(match[1]);
  match = /^(\d+):(\d{2})$/.exec(value);
  if (match) return Number(match[1]) * 60 + Number(match[2]);
  return undefined;
}

/** 95 → "1 h 35 min", 60 → "1 h", 45 → "45 min". */
export function durationText(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return [hours ? `${hours} h` : "", rest || !hours ? `${rest} min` : ""].filter(Boolean).join(" ");
}
