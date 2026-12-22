// Why a scheduled post didn't go live, in words an admin can act on. The codes
// are cms_schedule_error_code's (the cms_schedule_failures migration).

const REASONS = {
  no_author: "It doesn't have an author. Add one first.",
  no_title: "It doesn't have a title. Give it one first.",
  slug_taken: "Another live post already uses its slug. Pick a different one first.",
  not_ready: "It doesn't pass the checks anymore. The Checks tab shows what to fix.",
  temporary: "Our database had a problem, five tries in a row. The post itself is fine.",
  unknown: "Something went wrong on our side.",
} as const;

export type ScheduleFailureCode = keyof typeof REASONS;

/** A stored code as one. Anything else, like an older build's text, reads as unknown and is never shown. */
export function asScheduleFailureCode(value: unknown): ScheduleFailureCode {
  return typeof value === "string" && Object.hasOwn(REASONS, value) ? (value as ScheduleFailureCode) : "unknown";
}

export function scheduleFailureReason(code: unknown): string {
  return REASONS[asScheduleFailureCode(code)];
}
