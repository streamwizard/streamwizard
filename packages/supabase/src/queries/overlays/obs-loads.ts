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

/** Whether any of the caller's overlays has ever loaded in OBS (RLS scopes it to their scenes). */
export async function hasAnyOverlayLoadedInObs(client: DBClient) {
  const { data, error } = await client.from("overlay_scene_obs_loads").select("scene_id").limit(1);
  return { loaded: (data?.length ?? 0) > 0, error };
}
