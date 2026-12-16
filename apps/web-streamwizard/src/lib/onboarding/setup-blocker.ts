import type { SetupBlockerAnswer } from "@repo/posthog";

/**
 * The one question on the setup checklist for accounts that are stuck: a few
 * days in, no overlay in OBS yet. Who sees it is decided here, on the server,
 * from the account's own data; the card itself only asks and records.
 */

export const SETUP_BLOCKER_ANSWERS = [
  "no_time",
  "stuck_in_obs",
  "not_obs",
  "no_overlay_liked",
  "not_streaming",
  "just_looking",
  "other",
] as const satisfies readonly SetupBlockerAnswer[];

export const SETUP_BLOCKER_DETAILS_MAX = 300;

/** The answers that open a text box, and what it asks. */
export const SETUP_BLOCKER_DETAILS_PROMPT: Partial<Record<SetupBlockerAnswer, string>> = {
  not_obs: "Which app do you stream with?",
  other: "What got in the way?",
};

const DAY_MS = 24 * 60 * 60_000;
/** Same line as the "Stuck" tile on the Growth dashboard. */
const MIN_ACCOUNT_AGE_MS = 3 * DAY_MS;
/** A "not now" hides the card this long. The second one hides it for good. */
const SNOOZE_MS = 14 * DAY_MS;
const MAX_DISMISSALS = 2;

interface SetupBlockerState {
  accountCreatedAt: string;
  overlayInObs: boolean;
  /** One of our own accounts: they don't get asked. */
  internal: boolean;
  response: { answered_at: string | null; dismiss_count: number; last_dismissed_at: string | null } | null;
  now?: number;
}

/** Whether the account is old enough and still without an overlay in OBS, before reading its answers. */
export function mayAskSetupBlocker({
  accountCreatedAt,
  overlayInObs,
  internal,
  now = Date.now(),
}: Omit<SetupBlockerState, "response">): boolean {
  if (overlayInObs || internal) return false;
  const created = Date.parse(accountCreatedAt);
  return Number.isFinite(created) && now - created >= MIN_ACCOUNT_AGE_MS;
}

export function shouldAskSetupBlocker(state: SetupBlockerState): boolean {
  if (!mayAskSetupBlocker(state)) return false;
  const { response, now = Date.now() } = state;
  if (!response) return true;
  if (response.answered_at) return false;
  if (response.dismiss_count >= MAX_DISMISSALS) return false;
  if (response.dismiss_count === 0 || !response.last_dismissed_at) return true;
  return now - Date.parse(response.last_dismissed_at) >= SNOOZE_MS;
}
