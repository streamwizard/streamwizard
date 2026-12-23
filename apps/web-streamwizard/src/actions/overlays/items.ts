"use server";

import { revalidatePath } from "next/cache";
import { reportError } from "@repo/sentry";
import { toActionError, zodErrorMessage } from "@/lib/action-error";
import type { Database } from "@repo/supabase";
import {
  deleteOverlayItemGroupsByIds,
  deleteOverlayItemsByIds,
  getOverlayItemGroups,
  getOverlayItems,
  getOverlayScene as getStoredScene,
  getOverlaySceneRow,
  insertOverlayItemsReturningRows,
  updateOverlayScene as updateSceneRow,
  upsertOverlayItemGroups,
  upsertOverlayItemsReturningRows,
} from "@repo/supabase/queries/overlays/overlays";
import { overlayItemSchema, updateSceneSchema } from "@/schemas/overlay";
import { saveOverlayItemsSchema } from "@/schemas/overlay-actions";
import {
  overlayItemFromDbRow,
  type OverlayItem,
  type OverlayItemGroup,
} from "@repo/ui/components/overlay/types/item";
import { sanitizeGroups } from "@/components/overlays/editor/layers/item-groups";
import { tryAuthContext } from "@/lib/auth";
import { track } from "@/lib/tracking/track";
import { mergeSavedItemRows, overlayItemRowChanged } from "@/lib/overlays/save-batch";
import { sceneSavedAt, sceneVersion, type EditorScene } from "@/lib/overlays/scene-version";
import { diffOverlaySave, type StoredOverlayItem, type WidgetRef } from "@/lib/overlays/save-diff";
import { getOverlayScene } from "./scenes";
import {
  OVERLAYS_ERROR_SCOPE,
  overlayItemColumns,
} from "@/lib/overlays/overlay-items";

const SAVE_FAILED = "This overlay couldn't be saved. Reload the editor and try again.";

const SAVED_ELSEWHERE =
  "This overlay was saved somewhere else after you opened it. Reload to get that version. We keep your changes here and offer them back after the reload.";

const SIZE_REFUSED = "That canvas size can't be saved. Open Canvas size and pick another one.";

const sceneSizeSchema = updateSceneSchema.pick({ width: true, height: true });

// A save that swaps out a whole overlay is still one save, not 200 events.
const MAX_WIDGET_EVENTS_PER_SAVE = 40;

/** Names the widget whose settings fail the schema, with Zod's first hint. */
function invalidItemMessage(item: OverlayItem, error: Parameters<typeof zodErrorMessage>[0]): string {
  return `"${item.label || item.type}" can't be saved like this. ${zodErrorMessage(error, "Check its settings.")}`;
}

export interface SaveOverlayResult {
  success: boolean;
  error: string | null;
  data: EditorScene | null;
  /** Set when a save broke off halfway: the version that is stored now, to try again on. */
  version?: string;
}

const refuse = (error: string): SaveOverlayResult => ({ success: false, error, data: null });

/**
 * Persists the editor's whole item list in one go: deletes what's gone, writes
 * the items that changed in one upsert, inserts what's new. Items and groups
 * are stored under the ids the editor gave them, so nothing in the editor has
 * to change when a save lands. The saved scene is put together from the rows
 * the writes return, so a save doesn't read the whole scene back.
 *
 * Groups go around that: written before the items (the items point at them)
 * and the stale ones deleted after (nothing points at them any more).
 *
 * `base` is the scene's size in the editor and the version the editor loaded
 * or last saved. The item list replaces the stored one, so a save based on an
 * older version than the stored one is refused before anything is written,
 * unless the stored scene already is what it sends.
 */
export async function saveAllOverlayItems(
  rawSceneId: string,
  itemsInput: OverlayItem[],
  groupsInput: OverlayItemGroup[],
  base: Pick<EditorScene, "version" | "width" | "height">,
): Promise<SaveOverlayResult> {
  const ctx = await tryAuthContext();
  if (!ctx) return refuse("Unauthorized");
  const { supabase } = ctx;

  const input = saveOverlayItemsSchema.safeParse({ sceneId: rawSceneId, items: itemsInput, groups: groupsInput, base });
  if (!input.success) return refuse(SAVE_FAILED);
  const sceneId = input.data.sceneId;
  // Each item is validated against overlayItemSchema below, before it's written.
  const rawItems = input.data.items as unknown as OverlayItem[];
  const rawGroups = input.data.groups;
  const { version, ...size } = input.data.base;

  // RLS on overlay_items limits writes to the owner's scenes too; checking
  // here turns someone else's scene into a clear error before any delete.
  // The three reads don't depend on each other, so they go out together.
  const [{ data: ownedScene }, { data: dbItemRows, error: itemsFetchErr }, { data: dbGroups, error: groupsFetchErr }] =
    await Promise.all([
      getOverlaySceneRow(supabase, sceneId, ctx.user.id),
      getOverlayItems(supabase, sceneId),
      getOverlayItemGroups(supabase, sceneId),
    ]);
  if (!ownedScene) return refuse("Not found");
  // Without the stored rows every item would look new and be inserted twice,
  // and there would be nothing to compare the editor's version with.
  const fetchErr = itemsFetchErr ?? groupsFetchErr;
  if (fetchErr) return refuse(toActionError(fetchErr, OVERLAYS_ERROR_SCOPE, SAVE_FAILED));
  const dbItems = dbItemRows ?? [];
  const storedGroups = dbGroups ?? [];

  // Only the group tree is cleaned here (dangling refs, cycles, empty groups);
  // each item is still validated on its own below.
  const { items, groups } = sanitizeGroups(
    rawItems,
    rawGroups.map((g) => ({ ...g, scene_id: sceneId, label: g.label.trim() })),
  );

  // Existing rows as this save wrote them, for the "what changed" event.
  const written: StoredOverlayItem[] = [];
  const storedById = new Map(dbItems.map((row) => [row.id, row]));
  const keepIds = new Set(items.map((i) => i.id));
  const idsToDelete = dbItems.map((row) => row.id).filter((id) => !keepIds.has(id));

  // Everything that can be checked before the first write is checked here, so
  // a bad item fails the save before anything has changed.
  type ItemRow = Database["public"]["Tables"]["overlay_items"]["Insert"] & { id: string };
  const changedRows: ItemRow[] = [];
  // Undo can bring back an item an earlier save deleted, so an item is new when
  // the table doesn't hold its id, not when the editor has never saved it.
  const newRows: ItemRow[] = [];
  const newItems: OverlayItem[] = [];
  for (const item of items) {
    const parsed = overlayItemSchema.safeParse(item);
    if (!parsed.success) return refuse(invalidItemMessage(item, parsed.error));
    const columns = overlayItemColumns(parsed.data);
    const row = { id: item.id, scene_id: sceneId, ...columns };
    const storedRow = storedById.get(item.id);
    if (!storedRow) {
      newRows.push(row);
      newItems.push(item);
      continue;
    }
    // An item nobody touched since the last save costs no write.
    if (overlayItemRowChanged(storedRow, row)) changedRows.push(row);
    written.push({ id: item.id, type: item.type, config: columns.config });
  }

  const storedGroupById = new Map(storedGroups.map((g) => [g.id, g]));
  const changedGroups = groups
    .map(({ id, parent_group_id, label }) => ({ id, scene_id: sceneId, parent_group_id, label }))
    .filter((g) => overlayItemRowChanged(storedGroupById.get(g.id), g));

  const sizeChanged = size.width !== ownedScene.width || size.height !== ownedScene.height;
  // An imported overlay can have a size the editor doesn't offer. It stays
  // savable; only a new size has to be one of ours.
  if (sizeChanged && !sceneSizeSchema.safeParse(size).success) return refuse(SIZE_REFUSED);

  // A save that changes nothing can't undo anyone's work. It is what a retry
  // looks like when the first try did arrive and only its answer got lost.
  const changesSomething =
    sizeChanged || [idsToDelete, changedRows, newRows, changedGroups].some((list) => list.length > 0);
  if (changesSomething && version !== sceneVersion({ scene: ownedScene, items: dbItems, groups: storedGroups })) {
    return refuse(SAVED_ELSEWHERE);
  }

  // From here on the scene may be half written. The version that is stored now
  // goes back with the error, so trying again isn't taken for a save made elsewhere.
  const breakOff = async (error: string): Promise<SaveOverlayResult> => {
    const { scene, items: itemRows, groups: groupRows, error: readErr } = await getStoredScene(supabase, sceneId, ctx.user.id);
    if (readErr) {
      reportError(readErr, OVERLAYS_ERROR_SCOPE);
      return refuse(error);
    }
    return { ...refuse(error), version: sceneVersion({ scene, items: itemRows, groups: groupRows }) };
  };

  // Groups go first (items point at them); deletes don't depend on them.
  const [groupRes, delRes] = await Promise.all([
    changedGroups.length > 0 ? upsertOverlayItemGroups(supabase, changedGroups) : null,
    idsToDelete.length > 0 ? deleteOverlayItemsByIds(supabase, idsToDelete) : null,
  ]);
  const firstWriteErr = groupRes?.error ?? delRes?.error;
  if (firstWriteErr) {
    return breakOff(toActionError(firstWriteErr, OVERLAYS_ERROR_SCOPE, SAVE_FAILED));
  }

  // Changed items in one upsert, new ones in one insert, side by side. The
  // canvas size goes with them: the layout was made for it.
  const [updateRes, insertRes, sizeRes] = await Promise.all([
    changedRows.length > 0 ? upsertOverlayItemsReturningRows(supabase, changedRows) : null,
    newRows.length > 0 ? insertOverlayItemsReturningRows(supabase, newRows) : null,
    sizeChanged ? updateSceneRow(supabase, sceneId, ctx.user.id, size) : null,
  ]);
  const itemWriteErr = updateRes?.error ?? insertRes?.error ?? sizeRes?.error;
  if (itemWriteErr) {
    return breakOff(toActionError(itemWriteErr, OVERLAYS_ERROR_SCOPE, SAVE_FAILED));
  }

  // Last, so no item still points at a group being removed. The group list
  // was read before the save; the upsert above only wrote groups being kept,
  // so the stale ones are the same either way.
  const keepGroupIds = new Set(groups.map((g) => g.id));
  let leftoverGroups = storedGroups.filter((g) => !keepGroupIds.has(g.id));
  if (leftoverGroups.length > 0) {
    const { error: groupDelErr } = await deleteOverlayItemGroupsByIds(supabase, sceneId, leftoverGroups.map((g) => g.id));
    // A leftover empty group is harmless (the editor prunes it on load), so
    // this doesn't fail a save that has already written every item.
    if (groupDelErr) reportError(groupDelErr, OVERLAYS_ERROR_SCOPE);
    else leftoverGroups = [];
  }

  revalidatePath("/dashboard/overlays");

  // Everything is saved at this point. Whatever goes wrong while describing
  // the save must not turn it into a failed one.
  try {
    // A stored config predates whatever defaults the schema has gained since
    // it was written. Compared as stored, every widget of a type would count
    // as changed the first time it is saved after such a release, so the old
    // side goes through the same schema as the new one first.
    const stored = dbItems.map((row): StoredOverlayItem => {
      const parsed = overlayItemSchema.safeParse(overlayItemFromDbRow(row));
      return { id: row.id, type: row.type, config: parsed.success ? overlayItemColumns(parsed.data).config : row.config };
    });
    const diff = diffOverlaySave({
      stored,
      deletedIds: idsToDelete,
      updated: written,
      inserted: newItems,
    });
    const types = (refs: WidgetRef[]) => [...new Set(refs.map((ref) => ref.type))].sort();
    await track(
      "overlay_saved",
      {
        overlay_id: sceneId,
        item_count: diff.itemCount,
        added_types: types(diff.added),
        added_count: diff.added.length,
        removed_types: types(diff.removed),
        removed_count: diff.removed.length,
        reconfigured_types: diff.reconfiguredTypes,
        reconfigured_count: diff.reconfiguredCount,
      },
      ctx.user,
    );
    // One event per widget as well: PostHog cannot break a chart down by the
    // entries of a list, and "which widgets get added" is the chart.
    const widgetEvent = (ref: WidgetRef) => ({
      overlay_id: sceneId,
      widget: ref.type,
      custom: ref.type === "custom_widget",
      ...(ref.customWidgetId ? { custom_widget_id: ref.customWidgetId } : {}),
    });
    for (const ref of diff.added.slice(0, MAX_WIDGET_EVENTS_PER_SAVE)) {
      await track("widget_added", widgetEvent(ref), ctx.user);
    }
    for (const ref of diff.removed.slice(0, MAX_WIDGET_EVENTS_PER_SAVE)) {
      await track("widget_removed", widgetEvent(ref), ctx.user);
    }
  } catch (error) {
    reportError(error, "overlays: save diff");
  }

  const writtenRows = [...(updateRes?.data ?? []), ...(insertRes?.data ?? [])];
  // Every write answered with its row, so the scene can be put together here
  // instead of read back. If one didn't (a row the editor never saw), read it.
  if (writtenRows.length !== changedRows.length + newRows.length) {
    const reloaded = await getOverlayScene(sceneId);
    // getOverlayScene already reports its own DB errors; this reload is
    // best-effort, so the save still returns success without the fresh data.
    return { success: true, error: null, data: reloaded.data ?? null };
  }
  const savedScene = sizeRes?.data ?? ownedScene;
  const savedRows = mergeSavedItemRows(dbItems, idsToDelete, writtenRows);
  return {
    success: true,
    error: null,
    data: {
      ...savedScene,
      updated_at: sceneSavedAt({ scene: savedScene, items: savedRows }),
      version: sceneVersion({ scene: savedScene, items: savedRows, groups: [...groups, ...leftoverGroups] }),
      items: savedRows.map((row) => overlayItemFromDbRow(row)),
      groups: groups.map(({ id, parent_group_id, label }) => ({ id, scene_id: sceneId, parent_group_id, label })),
    },
  };
}
