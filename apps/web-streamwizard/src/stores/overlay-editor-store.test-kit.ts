import type { EditorScene } from "@/lib/overlays/scene-version";
import type { OverlayItem } from "@repo/ui/components/overlay/types/item";

/** An overlay and its elements, for the editor store's tests. */

export function makeItem(id: string, z: number, extra: Partial<OverlayItem> = {}): OverlayItem {
  return {
    id,
    scene_id: "scene-1",
    type: "text_widget",
    x: z * 100,
    y: z * 50,
    w: 100,
    h: 100,
    design_w: 100,
    design_h: 100,
    crop_top: 0,
    crop_right: 0,
    crop_bottom: 0,
    crop_left: 0,
    anchor_x: "left",
    anchor_y: "top",
    z_index: z,
    rotation: 0,
    flip_h: false,
    flip_v: false,
    opacity: 1,
    is_visible: true,
    is_locked: false,
    label: id,
    config: {} as OverlayItem["config"],
    ...extra,
  };
}

export function makeScene(items: OverlayItem[], groups: EditorScene["groups"] = []): EditorScene {
  return {
    id: "scene-1",
    user_id: "user-1",
    name: "Scene",
    slug: "scene",
    subscriber_token: "token",
    width: 1920,
    height: 1080,
    is_active: true,
    created_at: "2026-10-26T00:00:00.000Z",
    updated_at: "2026-10-26T00:00:00.000Z",
    version: "v1",
    items,
    groups,
  };
}
