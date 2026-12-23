import type { ObsInstanceLifecyclePayload } from "@repo/types/overlay-ws";

// Why the box is stopped, derived from the last terminal lifecycle event. Drives
// the stopped-state card, the crash banner, and the status badge so a clean
// stop, a crash, and a delete never look the same.
//  - clean:   user/admin stopped it (or a graceful shutdown, exit 0/143)
//  - crashed: it died on its own (non-zero exit / OOM -> producer "error")
//  - deleted: the instance was removed entirely
export type ObsStopReason = "clean" | "crashed" | "deleted";

// Transitional, non-terminal state derived from the leading-edge events the
// manager fires before a start or stop completes. Lets a device that didn't
// trigger the change show an honest "Starting…"/"Stopping…" during the wait
// instead of misreading the imminent OBS socket drop as a reconnect.
export type ObsTransition = "starting" | "stopping";

export interface ObsLifecycleState {
  stopReason: ObsStopReason | null;
  transition: ObsTransition | null;
}

/** What a page knows about the box after a lifecycle event. */
export function afterLifecycleEvent(state: ObsLifecycleState, action: ObsInstanceLifecyclePayload["action"]): ObsLifecycleState {
  switch (action) {
    case "starting":
      // It's coming back, so whatever stopped it is old news.
      return { stopReason: null, transition: "starting" };
    case "stopping":
      return { ...state, transition: "stopping" };
    case "started":
      return { stopReason: null, transition: null };
    case "stopped":
      return { stopReason: "clean", transition: null };
    case "error":
      return { stopReason: "crashed", transition: null };
    case "deleted":
      return { stopReason: "deleted", transition: null };
  }
}
