import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

type Tables = Database["public"]["Tables"];
type SceneRow = Tables["overlay_scenes"]["Row"];
type ItemRow = Tables["overlay_items"]["Row"];
type GroupRow = Tables["overlay_item_groups"]["Row"];

/** Everything a save of the overlay editor changes. What isn't in here stays as it is. */
export interface OverlaySceneChanges {
  width: number;
  height: number;
  /** Changed and new items, each with every column the editor writes. */
  items: Array<Omit<ItemRow, "scene_id" | "created_at" | "updated_at">>;
  deletedItemIds: string[];
  /** Changed and new groups. */
  groups: Array<Pick<GroupRow, "id" | "parent_group_id" | "label">>;
  deletedGroupIds: string[];
}

/**
 * Saves an overlay in one transaction (save_overlay_scene): all of it, or
 * nothing when any part can't be stored. `read` is the overlay the changes
 * were worked out from. When it is no longer what is stored, because another
 * save came first, nothing is written and `changedMeanwhile` is true.
 * `unanswered` is true when no answer came back: the overlay may be saved.
 *
 * Gives the scene and the rows it wrote, as stored.
 */
export async function saveOverlayScene(
  client: SupabaseClient<Database>,
  read: { scene: SceneRow; items: ItemRow[]; groups: GroupRow[] },
  changes: OverlaySceneChanges,
) {
  const { data, error, status } = await client.rpc("save_overlay_scene", {
    p_scene_id: read.scene.id,
    p_read: {
      width: read.scene.width,
      height: read.scene.height,
      items: read.items.map(({ id, updated_at }) => ({ id, updated_at })),
      groups: read.groups.map(({ id, parent_group_id, label }) => ({ id, parent_group_id, label })),
    },
    p_width: changes.width,
    p_height: changes.height,
    p_items: changes.items,
    p_groups: changes.groups,
    p_delete_item_ids: changes.deletedItemIds,
    p_delete_group_ids: changes.deletedGroupIds,
  });
  if (error) {
    // The database and PostgREST give every refusal a code, and a gateway that
    // turns a request away answers with a 4xx. What is left was cut off or ran
    // out of time.
    const unanswered = !error.code && (status === 0 || status >= 500);
    return { data: null, error, changedMeanwhile: error.code === "OV409", unanswered };
  }
  const saved = data as unknown as { scene: SceneRow; items: ItemRow[] };
  return { data: saved, error: null, changedMeanwhile: false, unanswered: false };
}
