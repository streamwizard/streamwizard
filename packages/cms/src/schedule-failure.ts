// Why a scheduled post didn't go live, in words an admin can act on. The codes
// are those of cms_schedule_failures: cms_schedule_error_code gives most of
// them, the scheduler's own checks give not_ready, temporary and too_new.

const REASONS = {
  no_author: "It doesn't have an author. Add one first.",
  no_title: "It doesn't have a title. Give it one first.",
  slug_taken: "Another live post already uses its slug. Pick a different one first.",
  not_ready: "It doesn't pass the checks anymore. The Checks tab shows what to fix.",
  too_new: "It was written with a newer version of the editor than our scheduler can read. The post itself is fine.",
  temporary: "Our database had a problem, five tries in a row. The post itself is fine.",
  unknown: "Something went wrong on our side.",
} as const;

export type ScheduleFailureCode = keyof typeof REASONS;

/** A stored code as one. Anything else, like an older build's text, reads as unknown and is never shown. */
export function asScheduleFailureCode(value: unknown): ScheduleFailureCode {
  return typeof value === "string" && Object.hasOwn(REASONS, value) ? (value as ScheduleFailureCode) : "unknown";
}

/** More than this doesn't fit a banner or a Discord message. The Checks tab has them all. */
const MAX_PROBLEMS = 5;

/** `problems`: what the publish checks found, when they are what stopped it. */
export function scheduleFailureReason(code: unknown, problems: readonly string[] = []): string {
  const known = asScheduleFailureCode(code);
  if (known !== "not_ready" || problems.length === 0) return REASONS[known];
  const more = problems.length - MAX_PROBLEMS;
  return [
    "It doesn't pass the checks anymore.",
    ...problems.slice(0, MAX_PROBLEMS),
    ...(more > 0 ? [`Plus ${more} more on the Checks tab.`] : []),
  ].join(" ");
}
