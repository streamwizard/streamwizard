import { toast } from "sonner";
import { saveAllOverlayItems } from "@/actions/overlays/items";
import { guardRequest } from "@/lib/actions/guard-request";
import { clearOverlayDraft, writeOverlayDraft } from "@/lib/overlays/overlay-draft";
import type { EditorScene } from "@/lib/overlays/scene-version";
import { useOverlayStore } from "@/stores/overlay-editor-store";

const LOST_SAVE = "We couldn't confirm the save. Your changes are still here. Check your connection, then save again.";

/** Longer than the default: these say what to do next. */
const ERROR_TOAST_MS = 10_000;

/**
 * Brings this browser's draft in line with how a save ended. Whatever is still
 * unsaved goes in right away, with the version it is based on by then. The
 * editor may be closed already, so this doesn't leave it to the editor.
 */
function settleDraft(sceneId: string) {
  const { scene, isDirty, storedItemIds } = useOverlayStore.getState();
  if (scene?.id !== sceneId) return;
  if (isDirty) writeOverlayDraft(scene, storedItemIds);
  else clearOverlayDraft(sceneId);
}

/** One request. Resolves to the scene it saved, or null when nothing was, with a toast saying why. */
async function sendSave(): Promise<EditorScene | null> {
  const { startSave, finishSave, failSave, loseSave } = useOverlayStore.getState();
  const sent = startSave();
  if (!sent) return null;

  try {
    const result = await guardRequest(
      () =>
        saveAllOverlayItems(sent.id, sent.items, sent.groups ?? [], {
          version: sent.version,
          width: sent.width,
          height: sent.height,
        }),
      LOST_SAVE,
    );
    if (!result) {
      loseSave(sent);
      return null;
    }
    if (result.success) {
      finishSave(sent, result.data);
      return sent;
    }
    if (result.unconfirmed) loseSave(sent);
    else failSave(sent);
    toast.error(result.error ?? "Couldn't save the overlay. Try again?", { duration: ERROR_TOAST_MS });
  } finally {
    settleDraft(sent.id);
  }
  return null;
}

/**
 * Saves what is open in the overlay editor. Editing goes on while the save is
 * under way: whatever changes meanwhile stays in the editor as unsaved work,
 * and so does everything else when the save doesn't go through.
 */
export async function saveOpenOverlay(): Promise<void> {
  const { unconfirmedSave } = useOverlayStore.getState();
  const saved = await sendSave();
  if (!saved) return;

  // That was the earlier save once more. What was edited after it goes now.
  if (unconfirmedSave) {
    const { scene, isDirty } = useOverlayStore.getState();
    if (isDirty && scene?.id === saved.id && !(await sendSave())) return;
  }
  toast.success("Overlay saved");
}
