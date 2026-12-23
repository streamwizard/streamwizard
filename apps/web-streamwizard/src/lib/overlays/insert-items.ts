import type { Database } from "@repo/supabase";
import { insertOverlayItemsReturningRows, insertOverlayItemsWithFreeIds } from "@repo/supabase/queries/overlays/overlays";

type Client = Parameters<typeof insertOverlayItemsReturningRows>[0];
type ItemInsert = Database["public"]["Tables"]["overlay_items"]["Insert"];
type ItemRow = Database["public"]["Tables"]["overlay_items"]["Row"];

/**
 * Inserts the items of a save that the scene doesn't hold and hands back
 * their rows in the same order. An item with an `id` had that id before undo
 * brought it back: it gets it again, so workflow steps that point at it keep
 * working, unless a row anywhere already has that id. Then it gets a new one
 * and that row is left alone.
 */
export async function insertItemsKeepingIds(client: Client, items: ItemInsert[]) {
  const returning = items.filter((item): item is ItemInsert & { id: string } => item.id !== undefined);
  const kept = returning.length > 0 ? await insertOverlayItemsWithFreeIds(client, returning) : { data: [], error: null };
  if (kept.error) return { data: null, error: kept.error };

  const byId = new Map<string | undefined, ItemRow>(kept.data?.map((row) => [row.id, row]));
  const rows = items.map((item) => {
    const row = byId.get(item.id);
    // Two items can't share the row, should both ask for the same id.
    byId.delete(item.id);
    return row;
  });

  const rest = items.flatMap(({ id: _taken, ...item }, i) => (rows[i] ? [] : [item]));
  const added = rest.length > 0 ? await insertOverlayItemsReturningRows(client, rest) : { data: [], error: null };
  if (added.error) return { data: null, error: added.error };
  const fresh = (added.data ?? []).values();
  return { data: rows.flatMap((row) => row ?? fresh.next().value ?? []), error: null };
}
