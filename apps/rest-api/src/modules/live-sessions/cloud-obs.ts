import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";

/** What the phone shows for the account's Cloud OBS (SWIRL-414). */
export type CloudObsState = "running" | "starting" | "off" | "none";

/** obs_instances.status (creating | running | stopped | error) to the phone's state; no row is "none". */
export function cloudObsState(status: string | null): CloudObsState {
  switch (status) {
    case null:
      return "none";
    case "creating":
      return "starting";
    case "running":
      return "running";
    default:
      return "off";
  }
}

/**
 * GET /api/live/cloud-obs: the state of the user's latest Cloud OBS instance.
 * The node manager keeps obs_instances.status current (docker events and its
 * reconcile loop). null when the lookup failed.
 */
export async function getCloudObsState(userId: string): Promise<CloudObsState | null> {
  const { data, error } = await supabase
    .from("obs_instances")
    .select("status")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    reportError(new Error(`cloud obs status lookup failed (${error.code})`), "live-sessions.cloud-obs", { user_id: userId });
    return null;
  }
  return cloudObsState(data?.status ?? null);
}
