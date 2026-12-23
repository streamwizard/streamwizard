import type { Schedule } from "@repo/workflows/schedule/schedule";

/** A stored schedule for the form. `ownZone` only fills in for one that was never given a timezone: UTC is a choice like any other. */
export function readSchedule(value: unknown, ownZone: string): Schedule {
  const raw = (value ?? {}) as Partial<Schedule>;
  return {
    days: Array.isArray(raw.days) ? raw.days.filter((d) => Number.isInteger(d)) : [],
    time: typeof raw.time === "string" ? raw.time : "20:00",
    timeZone: typeof raw.timeZone === "string" ? raw.timeZone : ownZone,
  };
}

/** The timezones to pick from. Not every browser lists UTC or the zone already stored, so those are added. */
export function timeZoneOptions(current: string): { value: string; label: string }[] {
  const zones = new Set(["UTC", ...Intl.supportedValuesOf("timeZone"), current]);
  return [...zones].map((zone) => ({ value: zone, label: zone.replaceAll("_", " ") }));
}
