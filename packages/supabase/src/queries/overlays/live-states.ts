import { type OverlayItemLiveState, type OverlayLiveOp, type OverlayLiveOpResult, overlayItemLiveStatesSchema, overlayLiveOpResultSchema } from "@repo/schemas/overlay-live";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;

/** Everything a workflow changed in one overlay. Service role only. */
export async function listOverlayLiveStates(client: DBClient, sceneId: string): Promise<OverlayItemLiveState[]> {
  const { data, error } = await client.rpc("list_overlay_live_states", { p_scene_id: sceneId });
  if (error) throw new Error(`Couldn't load overlay live states: ${error.message}`);
  return overlayItemLiveStatesSchema.parse(data);
}

/**
 * Changes one element of this user's overlays while it's on stream. Service
 * role only; the function checks who owns it. The same `changeId` again
 * changes nothing, so a retry can't switch an element back.
 */
export async function applyOverlayItemLiveOp(client: DBClient, userId: string, itemId: string, change: OverlayLiveOp, changeId?: string): Promise<OverlayLiveOpResult> {
  const { data, error } = await client.rpc("apply_overlay_item_live_op", {
    p_user_id: userId,
    p_item_id: itemId,
    p_op: change.op,
    ...(changeId ? { p_change_id: changeId } : {}),
    ...(change.op === "set_text" && change.text !== null ? { p_text: change.text } : {}),
    ...(change.op === "timer_add" ? { p_ms: Math.round(change.ms) } : {}),
  });
  if (error) throw new Error(`Couldn't change an overlay element: ${error.message}`);
  return overlayLiveOpResultSchema.parse(data);
}

/** The ids of the elements a workflow has changed in one overlay, for the editor. Works with the owner's own client. */
export async function listChangedOverlayItemIds(client: DBClient, sceneId: string): Promise<string[]> {
  const { data, error } = await client
    .from("overlay_item_live_states")
    .select("item_id, overlay_items!inner(scene_id)")
    .eq("overlay_items.scene_id", sceneId)
    .or("visible.not.is.null,text.not.is.null,timer_ms.not.is.null");
  if (error) throw new Error(`Couldn't load overlay live states: ${error.message}`);
  return data.map((row) => row.item_id);
}
