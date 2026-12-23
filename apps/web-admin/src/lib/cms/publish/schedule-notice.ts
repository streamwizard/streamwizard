import { scheduleFailureReason } from "@repo/cms";

// What an admin should know about a schedule that didn't go as planned. Pure,
// and worked out on the server: a computer with a wrong clock would otherwise
// call posts late that aren't.

const MINUTE = 60_000;
/** The scheduler looks every 30 seconds, so this late means something is up. */
const LATE_AFTER_MS = 3 * MINUTE;
/** An open editor looks this long after the publish time, and again and again until the post has moved. */
const CHECK_MS = MINUTE;
/** The longest wait a browser timer can hold, about 24 days. */
const LONGEST_TIMER_MS = 2 ** 31 - 1;

interface SchedulablePost {
  status: string;
  /** The version a live post will be updated to. */
  planned_revision_id: string | null;
  publish_at: string | null;
  schedule_error: string | null;
}

interface ScheduleFailure {
  publish_at: string;
  retry_at: string | null;
  /** What the publish checks found, when they stopped it. */
  problems: string[];
}

export type ScheduleNotice =
  /** Back to a draft, or for an update: live as it was. `missedAt` is when it should have gone live, if that is still known. */
  | { kind: "failed"; missedAt: string | null; reason: string }
  /** Still scheduled, but its time has passed. `retrying`: a try failed and another one follows. */
  | { kind: "late"; minutes: number; retrying: boolean };

/** When a scheduled post or a planned update goes live. Null without either. */
function goesLiveAt(post: Omit<SchedulablePost, "schedule_error">): number | null {
  if (!post.publish_at || (post.status !== "scheduled" && !post.planned_revision_id)) return null;
  return Date.parse(post.publish_at);
}

/** Whole minutes a scheduled post or a planned update is late, or null while it's on time. */
export function minutesLate(post: Omit<SchedulablePost, "schedule_error">, now = Date.now()): number | null {
  const at = goesLiveAt(post);
  if (at === null) return null;
  const late = now - at;
  return late > LATE_AFTER_MS ? Math.floor(late / MINUTE) : null;
}

/** "12 minutes ago", "3 hours ago", "2 days ago". */
function ago(minutes: number): string {
  const format = new Intl.RelativeTimeFormat("en");
  if (minutes < 60) return format.format(-minutes, "minute");
  if (minutes < 48 * 60) return format.format(-Math.floor(minutes / 60), "hour");
  return format.format(-Math.floor(minutes / (24 * 60)), "day");
}

export function lateText(minutes: number, subject = "Should"): string {
  return `${subject} have gone live ${ago(minutes)}`;
}

/** What happens next with a late one. */
export function lateReason({ retrying }: { retrying: boolean }): string {
  return retrying
    ? "Something went wrong on our side, so we're trying again. You don't have to do anything."
    : "The scheduler hasn't picked it up yet.";
}

export function scheduleNotice(
  post: SchedulablePost,
  failure: ScheduleFailure | null,
  now = Date.now(),
): ScheduleNotice | null {
  if ((post.status === "draft" || post.status === "published") && post.schedule_error) {
    return {
      kind: "failed",
      missedAt: failure?.publish_at ?? null,
      reason: scheduleFailureReason(post.schedule_error, failure?.problems),
    };
  }
  const minutes = minutesLate(post, now);
  if (minutes === null) return null;
  // A failure from before the post was moved to this time says nothing about it.
  const current =
    !!failure?.retry_at && !!post.publish_at && Date.parse(failure.publish_at) === Date.parse(post.publish_at);
  return { kind: "late", minutes, retrying: current };
}

/** How long an open editor waits before it asks how a scheduled post is doing. Null: no need to. */
export function scheduleCheckMs(post: Omit<SchedulablePost, "schedule_error">, now = Date.now()): number | null {
  const at = goesLiveAt(post);
  if (at === null) return null;
  const untilCheck = at + CHECK_MS - now;
  return Math.min(Math.max(untilCheck, CHECK_MS), LONGEST_TIMER_MS);
}
