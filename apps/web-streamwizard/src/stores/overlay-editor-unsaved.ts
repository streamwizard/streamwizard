import type { OverlayItem } from "@repo/ui/components/overlay/types/item";
import type { EditorScene } from "@/lib/overlays/scene-version";
import { sameSnapshot, snapshotOf, type EditorHistory, type EditorSnapshot } from "./overlay-editor-history";

/** What counts as unsaved work in the overlay editor, and what the editor adds to an overlay by itself. */

interface EditorWork {
  scene: EditorScene | null;
  saved: EditorSnapshot | null;
  pendingSave: EditorScene | null;
  unconfirmedSave: EditorScene | null;
  history: EditorHistory;
}

/**
 * For a list with something filled in: the list it was made from. The two hold
 * the same work, so when one of them is what is stored, the other is saved too.
 */
const filledFrom = new WeakMap<OverlayItem[], OverlayItem[]>();

const isEmpty = (value: unknown) => value === undefined || value === null || value === "";

/** The snapshot itself when nothing is missing. */
function withFilledConfig(snapshot: EditorSnapshot, id: string, values: Record<string, unknown>): EditorSnapshot {
  const item = snapshot.items.find((i) => i.id === id);
  if (!item) return snapshot;
  const config = item.config as unknown as Record<string, unknown>;
  const missing = Object.entries(values).filter(([key]) => isEmpty(config[key]));
  if (missing.length === 0) return snapshot;

  const filled = { ...item, config: { ...config, ...Object.fromEntries(missing) } as unknown as OverlayItem["config"] };
  const items = snapshot.items.map((i) => (i === item ? filled : i));
  filledFrom.set(items, filledFrom.get(snapshot.items) ?? snapshot.items);
  return { ...snapshot, items };
}

/**
 * Puts `values` in an item's config where that has nothing yet, on the canvas
 * and in every undo step. Null when nothing is missing.
 */
export function fillConfig(
  { scene, history }: Pick<EditorWork, "scene" | "history">,
  id: string,
  values: Record<string, unknown>
): { scene: EditorScene; history: EditorHistory } | null {
  if (!scene) return null;
  const fill = (snapshot: EditorSnapshot) => withFilledConfig(snapshot, id, values);
  const filled = fill(snapshotOf(scene));
  if (filled.items === scene.items) return null;
  return {
    scene: { ...scene, ...filled },
    history: { past: history.past.map(fill), future: history.future.map(fill) },
  };
}

/** Whether two snapshots hold the same work, whatever the editor filled in. */
function sameWork(a: EditorSnapshot, b: EditorSnapshot): boolean {
  const asMade = (snapshot: EditorSnapshot) => ({ ...snapshot, items: filledFrom.get(snapshot.items) ?? snapshot.items });
  return sameSnapshot(asMade(a), asMade(b));
}

/**
 * Whether the overlay in the editor differs from the one that is stored. While
 * a save has no answer yet either of the two can be the stored one, so then it
 * has to be the same as both.
 */
export function isUnsaved({ scene, saved, pendingSave, unconfirmedSave }: Omit<EditorWork, "history">): boolean {
  if (!scene) return false;
  const current = snapshotOf(scene);
  const sent = pendingSave ?? unconfirmedSave;
  return !saved || !sameWork(current, saved) || (sent !== null && !sameWork(current, snapshotOf(sent)));
}
