import { toast } from "sonner";
import { saveAllOverlayItems, type SavedOverlayItem } from "@/actions/overlays/items";
import { tellRequestFailed } from "@/lib/overlays/overlay-request";
import { writeOverlayDraft } from "@/lib/overlays/overlay-draft";
import { useOverlayStore } from "@/stores/overlay-editor-store";
import type { OverlayItem } from "@repo/ui/components/overlay/types/item";

/** Longer than the default: these say what to do next. */
const ERROR_TOAST_MS = 10_000;

function toSavedItem(item: OverlayItem, sceneId: string): SavedOverlayItem {
  return {
    temp_id: item.id,
    id: item.id.startsWith("temp-") ? undefined : item.id,
    scene_id: sceneId,
    type: item.type,
    x: item.x,
    y: item.y,
    anchor_x: item.anchor_x,
    anchor_y: item.anchor_y,
    w: item.w,
    h: item.h,
    design_w: item.design_w,
    design_h: item.design_h,
    crop_top: item.crop_top,
    crop_right: item.crop_right,
    crop_bottom: item.crop_bottom,
    crop_left: item.crop_left,
    z_index: item.z_index,
    rotation: item.rotation,
    flip_h: item.flip_h,
    flip_v: item.flip_v,
    opacity: item.opacity,
    is_visible: item.is_visible,
    is_locked: item.is_locked,
    label: item.label,
    group_id: item.group_id ?? null,
    config: item.config,
  };
}

/**
 * Saves what is open in the overlay editor. Editing goes on while the save is
 * under way: whatever changes meanwhile stays in the editor as unsaved work,
 * and so does everything else when the save doesn't go through.
 */
export async function saveOpenOverlay(): Promise<void> {
  const { startSave, finishSave, failSave } = useOverlayStore.getState();
  const sent = startSave();
  if (!sent) return;

  // The draft in this browser is written again on a failure, so it counts as
  // newer than what is stored and is offered after the reload we may ask for.
  const keepUnsaved = (version?: string) => {
    const { scene, pendingSave } = useOverlayStore.getState();
    if (scene && pendingSave === sent) writeOverlayDraft(scene);
    failSave(sent, version);
  };

  try {
    const items = sent.items.map((item) => toSavedItem(item, sent.id));
    const result = await saveAllOverlayItems(sent.id, items, sent.groups ?? [], {
      version: sent.version,
      width: sent.width,
      height: sent.height,
    });
    if (result.success) {
      finishSave(sent, result.data, result.idMap);
      toast.success("Overlay saved");
    } else {
      keepUnsaved(result.version);
      toast.error(result.error ?? "Couldn't save the overlay. Try again?", { duration: ERROR_TOAST_MS });
    }
  } catch (error) {
    keepUnsaved();
    tellRequestFailed(error, "We couldn't confirm the save. Your changes are still here. Check your connection, then save again.");
  }
}
