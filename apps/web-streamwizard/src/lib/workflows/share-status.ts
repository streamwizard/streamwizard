import type { ShareState } from "@repo/supabase/queries/workflows/shared";

export type ShareStatus = "waiting" | "live" | "live_change_waiting" | "live_change_refused" | "refused";

/** Where a workflow stands in the library, or null when it isn't shared. */
export function shareStatus(state: Pick<ShareState, "version" | "pendingVersion" | "reviewNote"> | undefined): ShareStatus | null {
  if (!state) return null;
  const live = state.version !== null;
  if (state.pendingVersion !== null) return live ? "live_change_waiting" : "waiting";
  if (state.reviewNote) return live ? "live_change_refused" : "refused";
  return live ? "live" : null;
}

/** One short line each, for the list and the share page. */
export const SHARE_STATUS_TEXT: Record<ShareStatus, string> = {
  waiting: "Waiting for review",
  live: "In the library",
  live_change_waiting: "In the library, your change is waiting for review",
  live_change_refused: "In the library, your change wasn't accepted",
  refused: "Not in the library",
};
