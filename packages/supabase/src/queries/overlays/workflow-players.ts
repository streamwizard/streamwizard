import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;

/** The overlay element workflows play clips, text and images in. */
export const WORKFLOW_PLAYER_ITEM_TYPE = "workflow_player_widget";

/** Part of a clips widget, not an element of its own. */
const CLIP_FIELD_ITEM_TYPE = "clip_display_field";

export type OverlayElement = {
  id: string;
  type: string;
  label: string;
  isVisible: boolean;
  sceneId: string;
  sceneName: string;
  /** A timer that waits for a workflow to start it; the others count by themselves. */
  startedByWorkflow: boolean;
};

/** A user's elements across all their overlays, for the builder's pickers. With `type`, only those (the Workflow players). */
export async function listOverlayElements(client: DBClient, userId: string, type?: string): Promise<OverlayElement[]> {
  let query = client
    .from("overlay_items")
    .select("id, type, label, is_visible, scene_id, startedBy:config->>startedBy, overlay_scenes!inner(name, user_id)")
    .eq("overlay_scenes.user_id", userId);
  query = type ? query.eq("type", type) : query.neq("type", CLIP_FIELD_ITEM_TYPE);
  const { data, error } = await query.order("created_at", { ascending: true }).order("id").limit(1000);
  if (error) throw new Error(`Couldn't load overlay elements: ${error.message}`);
  return data.map((row) => ({
    id: row.id,
    type: row.type,
    label: row.label,
    isVisible: row.is_visible,
    sceneId: row.scene_id,
    sceneName: row.overlay_scenes.name,
    startedByWorkflow: row.startedBy === "workflow",
  }));
}

/**
 * The overlay a visible Workflow player of this user is in; null when there's
 * no such player. The engine asks before it sends anything to the item.
 */
export async function getWorkflowPlayerSceneId(client: DBClient, userId: string, itemId: string): Promise<string | null> {
  const { data, error } = await client
    .from("overlay_items")
    .select("scene_id, is_visible, overlay_scenes!inner(user_id)")
    .eq("id", itemId)
    .eq("type", WORKFLOW_PLAYER_ITEM_TYPE)
    .eq("overlay_scenes.user_id", userId)
    .maybeSingle();
  if (error) throw new Error(`Couldn't load workflow player: ${error.message}`);
  return data?.is_visible ? data.scene_id : null;
}
