import type { ValidationIssue } from "@repo/workflows/definition/validate";
import { asksBeforeTest, type PreviewAction } from "@repo/workflows/try-it-preview";

type TryItState = {
  /** Unsaved edits. Try it runs the saved version, so it can only try them after a save. */
  dirty: boolean;
  enabled: boolean;
  issues: readonly ValidationIssue[];
  /** A step needs a Twitch permission the streamer hasn't given. */
  needsReconnect: boolean;
};

/** Why unsaved edits can't be tried, in one sentence: the save before the test would leave a broken workflow or switch one off. */
export function tryItProblem({ dirty, enabled, issues, needsReconnect }: TryItState): string | null {
  if (!dirty) return null;
  const issue = issues[0];
  if (issue) return issue.message;
  return enabled && needsReconnect ? "Reconnect Twitch first. Saving now would switch this workflow off." : null;
}

/** Whether Run asks first: always before it saves edits, else only when the test does something to a viewer or the channel. */
export function tryItAsks(dirty: boolean, actions: readonly PreviewAction[]): boolean {
  return dirty || asksBeforeTest(actions);
}
