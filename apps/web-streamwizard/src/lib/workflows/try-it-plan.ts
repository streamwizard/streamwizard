import type { ValidationIssue } from "@repo/workflows/definition/validate";

type TryItState = {
  /** Unsaved edits. Try it runs the saved version, so it can only try them after a save. */
  dirty: boolean;
  enabled: boolean;
  issues: readonly ValidationIssue[];
  /** A step needs a Twitch permission the streamer hasn't given. */
  needsReconnect: boolean;
  /** The streamer already saw this session what a test really does. */
  warningSeen: boolean;
};

export type TryItPlan = { next: "run" } | { next: "confirm"; savesFirst: boolean } | { next: "stop"; message: string };

/**
 * What pressing Run does. Unsaved edits are never saved without asking, and
 * not at all when the save would leave a broken workflow or switch one off.
 */
export function planTryIt({ dirty, enabled, issues, needsReconnect, warningSeen }: TryItState): TryItPlan {
  if (!dirty) return warningSeen ? { next: "run" } : { next: "confirm", savesFirst: false };
  const issue = issues[0];
  if (issue) return { next: "stop", message: issue.message };
  if (enabled && needsReconnect) return { next: "stop", message: "Reconnect Twitch first. Saving now would switch this workflow off." };
  return { next: "confirm", savesFirst: true };
}
