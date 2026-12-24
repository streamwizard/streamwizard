"use server";

import { revalidatePath } from "next/cache";
import type { z } from "zod";
import { reportError } from "@repo/sentry";
import { toActionError, zodErrorMessage } from "@/lib/action-error";
import { getOverlayItemGroups, getOverlayItems, getOverlaySceneRow } from "@repo/supabase/queries/overlays/overlays";
import { saveOverlayScene, type OverlaySceneChanges } from "@repo/supabase/queries/overlays/save-scene";
import { overlayItemSchema, updateSceneSchema } from "@/schemas/overlay";
import { saveOverlayItemsSchema } from "@/schemas/overlay-actions";
import {
  overlayItemFromDbRow,
  type OverlayItem,
  type OverlayItemGroup,
} from "@repo/ui/components/overlay/types/item";
import { sanitizeGroups } from "@/components/overlays/editor/layers/item-groups";
import { tryAuthContext, type AuthContext } from "@/lib/auth";
import { track } from "@/lib/tracking/track";
import { mergeSavedItemRows, overlayItemRowChanged } from "@/lib/overlays/save-batch";
import { sceneSavedAt, sceneVersion, type EditorScene } from "@/lib/overlays/scene-version";
import { diffOverlaySave, type StoredOverlayItem, type WidgetRef } from "@/lib/overlays/save-diff";
import {
  OVERLAYS_ERROR_SCOPE,
  overlayItemColumns,
} from "@/lib/overlays/overlay-items";

const SAVE_FAILED = "This overlay couldn't be saved. Reload the editor and try again.";

const SAVED_ELSEWHERE =
  "This overlay was saved somewhere else after you opened it. Reload to get that version. We keep your changes here and offer them back after the reload.";

const SAVE_UNCONFIRMED = "We couldn't confirm the save. Your changes are still here. Wait a moment, then save again.";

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
  /** The database gave no answer, so the save may or may not be stored. */
  unconfirmed?: boolean;
  data: EditorScene | null;
}

const refuse = (error: string): SaveOverlayResult => ({ success: false, error, data: null });

/**
 * Persists the editor's whole overlay in one go: works out what changed and
 * hands that to the database, which stores all of it or nothing. Items and
 * groups are stored under the ids the editor gave them, so nothing in the
 * editor has to change when a save lands. The saved scene is put together from
 * the rows the write returns, so a save doesn't read the whole scene back.
 *
 * `base` is the scene's size in the editor and the version the editor loaded
 * or last saved. The item list replaces the stored one, so a save based on an
 * older version than the stored one is refused, unless the stored scene
 * already is what it sends.
 */
export async function saveAllOverlayItems(
  rawSceneId: string,
  itemsInput: OverlayItem[],
  groupsInput: OverlayItemGroup[],
  base: Pick<EditorScene, "version" | "width" | "height">,
): Promise<SaveOverlayResult> {
  const ctx = await tryAuthContext();
  if (!ctx) return refuse("Unauthorized");

  const input = saveOverlayItemsSchema.safeParse({ sceneId: rawSceneId, items: itemsInput, groups: groupsInput, base });
  if (!input.success) return refuse(SAVE_FAILED);
  return saveScene(ctx, input.data);
}

/** `overtaken`: another save came in between, so this one is worked out a second time. */
async function saveScene(
  ctx: AuthContext,
  input: z.infer<typeof saveOverlayItemsSchema>,
  overtaken = false,
): Promise<SaveOverlayResult> {
  const { supabase } = ctx;
  const { sceneId, groups: rawGroups } = input;
  // Each item is validated against overlayItemSchema below, before it's written.
  const rawItems = input.items as unknown as OverlayItem[];
  const { version, ...size } = input.base;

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

  // Everything the schema can check is checked here, so a bad item fails the
  // save with its name.
  const changedRows: OverlaySceneChanges["items"] = [];
  // Undo can bring back an item an earlier save deleted, so an item is new when
  // the table doesn't hold its id, not when the editor has never saved it.
  const newItems: OverlayItem[] = [];
  for (const item of items) {
    const parsed = overlayItemSchema.safeParse(item);
    if (!parsed.success) return refuse(invalidItemMessage(item, parsed.error));
    const columns = overlayItemColumns(parsed.data);
    const row = { id: item.id, ...columns, group_id: columns.group_id ?? null };
    const storedRow = storedById.get(item.id);
    if (!storedRow) {
      changedRows.push(row);
      newItems.push(item);
      continue;
    }
    // An item nobody touched since the last save costs no write.
    if (overlayItemRowChanged(storedRow, row)) changedRows.push(row);
    written.push({ id: item.id, type: item.type, config: columns.config });
  }

  const storedGroupById = new Map(storedGroups.map((g) => [g.id, g]));
  const changedGroups = groups
    .map(({ id, parent_group_id, label }) => ({ id, parent_group_id, label }))
    .filter((g) => overlayItemRowChanged(storedGroupById.get(g.id), g));
  const keepGroupIds = new Set(groups.map((g) => g.id));
  const groupIdsToDelete = storedGroups.map((g) => g.id).filter((id) => !keepGroupIds.has(id));

  const sizeChanged = size.width !== ownedScene.width || size.height !== ownedScene.height;
  // An imported overlay can have a size the editor doesn't offer. It stays
  // savable; only a new size has to be one of ours.
  if (sizeChanged && !sceneSizeSchema.safeParse(size).success) return refuse(SIZE_REFUSED);

  // A save that changes nothing can't undo anyone's work. It is what a retry
  // looks like when the first try did arrive and only its answer got lost.
  const changesSomething =
    sizeChanged || [idsToDelete, changedRows, changedGroups, groupIdsToDelete].some((list) => list.length > 0);
  if (changesSomething && version !== sceneVersion({ scene: ownedScene, items: dbItems, groups: storedGroups })) {
    return refuse(SAVED_ELSEWHERE);
  }

  let saved: { scene: typeof ownedScene; items: typeof dbItems } = { scene: ownedScene, items: [] };
  if (changesSomething) {
    const read = { scene: ownedScene, items: dbItems, groups: storedGroups };
    const { data, error, changedMeanwhile, unanswered } = await saveOverlayScene(supabase, read, {
      ...size,
      items: changedRows,
      deletedItemIds: idsToDelete,
      groups: changedGroups,
      deletedGroupIds: groupIdsToDelete,
    });
    // The save that came first can be this same one, when its answer got lost.
    if (changedMeanwhile) return overtaken ? refuse(SAVED_ELSEWHERE) : saveScene(ctx, input, true);
    if (unanswered) {
      return { ...refuse(toActionError(error, OVERLAYS_ERROR_SCOPE, SAVE_UNCONFIRMED)), unconfirmed: true };
    }
    if (error) return refuse(toActionError(error, OVERLAYS_ERROR_SCOPE, SAVE_FAILED));
    saved = data;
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

  const savedRows = mergeSavedItemRows(dbItems, idsToDelete, saved.items);
  return {
    success: true,
    error: null,
    data: {
      ...saved.scene,
      updated_at: sceneSavedAt({ scene: saved.scene, items: savedRows }),
      version: sceneVersion({ scene: saved.scene, items: savedRows, groups }),
      items: savedRows.map((row) => overlayItemFromDbRow(row)),
      groups: groups.map(({ id, parent_group_id, label }) => ({ id, scene_id: sceneId, parent_group_id, label })),
    },
  };
}
