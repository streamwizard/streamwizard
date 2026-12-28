const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const UNITS = [
  { name: "year", ms: 365 * DAY },
  { name: "month", ms: 30 * DAY },
  { name: "day", ms: DAY },
  { name: "hour", ms: HOUR },
  { name: "minute", ms: MINUTE },
];

/** The time since `from` in its two biggest units: "1 year, 3 months". */
export function timeSince(from: Date, now: number): string {
  let left = Math.max(0, now - from.getTime());
  const parts: string[] = [];
  let first = -1;
  for (const [index, { name, ms }] of UNITS.entries()) {
    // Only the unit right after the first one: "1 year", not "1 year, 4 minutes".
    if (first >= 0 && index > first + 1) break;
    const count = Math.floor(left / ms);
    left -= count * ms;
    if (count === 0) continue;
    if (first < 0) first = index;
    parts.push(`${count} ${name}${count === 1 ? "" : "s"}`);
  }
  return parts.join(", ") || "less than a minute";
}
