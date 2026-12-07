import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { AttemptLimiter } from "@/lib/attempt-limiter";

/** What the phone shows for the account's Cloud OBS (SWIRL-414). */
export type CloudObsState = "running" | "starting" | "off" | "none";

/**
 * The account's instances' obs_instances.status (creating | running | stopped | error) to one
 * state: any running wins, then any creating; a user may have instances on several nodes.
 */
export function cloudObsState(statuses: readonly string[]): CloudObsState {
  if (statuses.length === 0) return "none";
  if (statuses.includes("running")) return "running";
  if (statuses.includes("creating")) return "starting";
  return "off";
}

/** The phone asks every 15 s while its live screen shows: 20 a minute per user leaves room for screen switches. */
const STATE_READS_PER_USER = 20;
const stateReads = new AttemptLimiter({ windowMs: 60 * 1000 });

/** Tests only. */
export function resetCloudObsLimits(): void {
  stateReads.clear();
}

export type CloudObsStateResult =
  | { ok: true; state: CloudObsState }
  | { ok: false; reason: "rate_limited"; retryAfterSeconds: number }
  | { ok: false; reason: "failed" };

/**
 * GET /api/live/cloud-obs: the state of the user's Cloud OBS instances. The node manager keeps
 * obs_instances.status current (docker events and its reconcile loop).
 */
export async function getCloudObsState(userId: string): Promise<CloudObsStateResult> {
  const wait = stateReads.take([{ key: `user:${userId}`, limit: STATE_READS_PER_USER }]);
  if (wait !== null) return { ok: false, reason: "rate_limited", retryAfterSeconds: wait };
  const { data, error } = await supabase.from("obs_instances").select("status").eq("user_id", userId);
  if (error) {
    reportError(new Error(`cloud obs status lookup failed (${error.code})`), "live-sessions.cloud-obs", { user_id: userId });
    return { ok: false, reason: "failed" };
  }
  return { ok: true, state: cloudObsState(data.map((row) => row.status)) };
}
