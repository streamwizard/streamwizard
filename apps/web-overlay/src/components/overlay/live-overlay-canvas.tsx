"use client";

import { overlayItemLiveStatesSchema, type OverlayItemLiveState } from "@repo/schemas/overlay-live";
import { LiveStatesProvider, OverlaySceneCanvas, useLiveOverlay, type LiveOverlayLoad } from "@repo/ui/overlay";
import type { OverlayItem, OverlayScene } from "@repo/ui/components/overlay/types/item";
import { useCallback } from "react";
import { ClipsWidgetContainer } from "@/components/overlay/widgets/clips-widget-container";
import { CustomWidgetContainer } from "@/components/overlay/widgets/custom-widget-container";

const OVERLAY_WIDGETS = [
  { id: "clips_widget", Component: ClipsWidgetContainer },
  { id: "custom_widget", Component: CustomWidgetContainer },
];

/** The overlay as it is on stream: the design, plus what workflows show, hide and change while it's open. */
export function LiveOverlayCanvas({ scene, items, liveStates }: { scene: OverlayScene; items: OverlayItem[]; liveStates: OverlayItemLiveState[] }) {
  const token = scene.subscriber_token;
  const reload = useCallback(async (): Promise<LiveOverlayLoad | null> => {
    const response = await fetch("/api/overlay/live", { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
    if (!response.ok) return null;
    // Our own server's rows, the same ones the page was rendered with.
    const body = (await response.json()) as { items?: OverlayItem[]; liveStates?: unknown };
    const states = overlayItemLiveStatesSchema.safeParse(body.liveStates);
    return Array.isArray(body.items) && states.success ? { items: body.items, liveStates: states.data } : null;
  }, [token]);

  const live = useLiveOverlay({ scene, items, liveStates, reload });
  return (
    <LiveStatesProvider states={live.states}>
      <style>{"@keyframes sw-live-in{from{opacity:0}}"}</style>
      <OverlaySceneCanvas scene={scene} items={live.items} widgets={OVERLAY_WIDGETS} layerStyle={live.layerStyle} />
    </LiveStatesProvider>
  );
}
