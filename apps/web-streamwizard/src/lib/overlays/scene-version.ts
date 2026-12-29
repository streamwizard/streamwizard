import { createHash } from "node:crypto";
import type { OverlaySceneWithItems } from "@repo/ui/components/overlay/types/item";

/** A scene as the editor holds it: with the version of the stored scene it was loaded from or last saved as. */
export interface EditorScene extends OverlaySceneWithItems {
  version: string;
}

interface StoredSceneRows {
  scene: { width: number; height: number; updated_at: string };
  items: ReadonlyArray<{ id: string; updated_at: string }>;
  groups: ReadonlyArray<{ id: string; parent_group_id: string | null; label: string }>;
}

/**
 * Identifies what the editor saves of a scene: its size, items and groups. Any
 * save that changes one of those gives another version, wherever it was made.
 *
 * Built from the rows and not from the scene's own `updated_at`, so that
 * renaming the overlay or switching it on from the list doesn't count as a
 * change to the layout.
 */
export function sceneVersion({ scene, items, groups }: StoredSceneRows): string {
  const byId = (a: string[], b: string[]) => (a[0]! < b[0]! ? -1 : 1);
  const content = [
    [scene.width, scene.height],
    items.map((item) => [item.id, item.updated_at]).sort(byId),
    groups.map((group) => [group.id, group.parent_group_id ?? "", group.label]).sort(byId),
  ];
  return createHash("sha256").update(JSON.stringify(content)).digest("base64url");
}

/**
 * When the scene or one of its items was last written. The scene's own date
 * follows its items by a trigger, which comes after the row a save answers with.
 */
export function sceneSavedAt({ scene, items }: Pick<StoredSceneRows, "scene" | "items">): string {
  return items.reduce(
    (latest, { updated_at }) => (Date.parse(updated_at) > Date.parse(latest) ? updated_at : latest),
    scene.updated_at,
  );
}
