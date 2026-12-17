import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;

/** The overlay element workflows play clips, text and images in. */
export const WORKFLOW_PLAYER_ITEM_TYPE = "workflow_player_widget";

export type WorkflowPlayer = {
  id: string;
  label: string;
  isVisible: boolean;
  sceneId: string;
  sceneName: string;
};

/** A user's Workflow players across all their overlays, for the builder's "Where should it play?" picker. */
export async function listWorkflowPlayers(client: DBClient, userId: string): Promise<WorkflowPlayer[]> {
  const { data, error } = await client
    .from("overlay_items")
    .select("id, label, is_visible, scene_id, overlay_scenes!inner(name, user_id)")
    .eq("type", WORKFLOW_PLAYER_ITEM_TYPE)
    .eq("overlay_scenes.user_id", userId)
    .order("created_at", { ascending: true })
    .limit(100);
  if (error) throw new Error(`Couldn't load workflow players: ${error.message}`);
  return data.map((row) => ({
    id: row.id,
    label: row.label,
    isVisible: row.is_visible,
    sceneId: row.scene_id,
    sceneName: row.overlay_scenes.name,
  }));
}

/**
 * Whether an item is a visible Workflow player in one of this user's
 * overlays. The engine checks it before it sends anything to the item.
 */
export async function isUsableWorkflowPlayer(client: DBClient, userId: string, itemId: string): Promise<boolean> {
  const { data, error } = await client
    .from("overlay_items")
    .select("id, is_visible, overlay_scenes!inner(user_id)")
    .eq("id", itemId)
    .eq("type", WORKFLOW_PLAYER_ITEM_TYPE)
    .eq("overlay_scenes.user_id", userId)
    .maybeSingle();
  if (error) throw new Error(`Couldn't load workflow player: ${error.message}`);
  return data !== null && data.is_visible;
}
