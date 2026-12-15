import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;

/**
 * Records that a scene just loaded in OBS. Service role only (web-overlay's
 * telemetry route): first_loaded_at keeps its first value, last_loaded_at moves.
 */
export async function recordOverlayObsLoad(client: DBClient, sceneId: string) {
  return client
    .from("overlay_scene_obs_loads")
    .upsert({ scene_id: sceneId, last_loaded_at: new Date().toISOString() }, { onConflict: "scene_id" });
}

/** Whether this scene has ever loaded in OBS. RLS limits it to the caller's own scenes. */
export async function hasOverlayLoadedInObs(client: DBClient, sceneId: string) {
  const { data, error } = await client
    .from("overlay_scene_obs_loads")
    .select("scene_id")
    .eq("scene_id", sceneId)
    .maybeSingle();
  return { loaded: !!data, error };
}

/** Whether any of the caller's overlays has ever loaded in OBS (RLS scopes it to their scenes). */
export async function hasAnyOverlayLoadedInObs(client: DBClient) {
  const { data, error } = await client.from("overlay_scene_obs_loads").select("scene_id").limit(1);
  return { loaded: (data?.length ?? 0) > 0, error };
}

/**
 * Whether any of this account's overlays has loaded in OBS before. Service
 * role only (web-overlay's telemetry route, to spot an account's first load).
 */
export async function hasAccountLoadedInObs(client: DBClient, userId: string) {
  const { data, error } = await client
    .from("overlay_scene_obs_loads")
    .select("scene_id, overlay_scenes!inner(user_id)")
    .eq("overlay_scenes.user_id", userId)
    .limit(1);
  return { loaded: (data?.length ?? 0) > 0, error };
}
