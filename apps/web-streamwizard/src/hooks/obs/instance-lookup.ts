import type { NodeObsInstance } from "@repo/supabase/queries/obs-nodes/instances";
import type { ObsInstanceLifecyclePayload } from "@repo/types/overlay-ws";
import { getMyLatestInstanceAction } from "@/actions/obs/nodes";

// "Which Cloud OBS is mine, and is it running?", as the dashboard and the deck
// ask it: on load, when a phone wakes and after the lifecycle socket was gone.
// A lookup that failed says nothing about the instance, so it is its own
// answer and never reads as "stopped" or "none yet".

export type InstanceLookup =
  | { state: "found"; instance: NodeObsInstance }
  | { state: "none" }
  | { state: "failed" };

export async function lookUpInstance(): Promise<InstanceLookup> {
  try {
    const { data, error } = await getMyLatestInstanceAction();
    if (error) return { state: "failed" };
    return data ? { state: "found", instance: data } : { state: "none" };
  } catch {
    // The request itself failed: no connection, or a deploy in between.
    return { state: "failed" };
  }
}

/** What a lookup says about the instance a page is showing. */
export type TrackedState = "running" | "stopped" | "crashed" | "unknown";

export function trackedInstanceState(lookup: InstanceLookup, instanceId: string): TrackedState {
  if (lookup.state === "failed") return "unknown";
  if (lookup.state === "none" || lookup.instance.id !== instanceId) return "stopped";
  switch (lookup.instance.status) {
    case "running":
      return "running";
    case "error":
      return "crashed";
    case "creating":
      // On its way up: the next look, or its own event, has the answer.
      return "unknown";
    default:
      return "stopped";
  }
}

const EVENT_FOR = { running: "started", stopped: "stopped", crashed: "error" } as const;

/**
 * The lifecycle event a page missed while its socket was gone, or null when
 * what it shows is still right (or can't be checked).
 */
export function missedLifecycleEvent(
  shown: { instanceId: string; running: boolean },
  lookup: InstanceLookup,
  now: () => Date = () => new Date(),
): ObsInstanceLifecyclePayload | null {
  const state = trackedInstanceState(lookup, shown.instanceId);
  if (state === "unknown" || (state === "running") === shown.running) return null;
  return { instanceId: shown.instanceId, action: EVENT_FOR[state], at: now().toISOString() };
}
