"use client";

import { useCallback, useMemo } from "react";
import {
  ClipsWidgetRenderer,
  type ClipsWidgetConfig,
  type NextClipResult,
  DEFAULT_CLIPS_WIDGET_CONFIG,
} from "@repo/ui/overlay";
import type { OverlayWidgetProps } from "@repo/ui/overlay";
import { getNextOverlayClip } from "@/actions/clips";
import type { ClipCursor } from "@repo/supabase/queries/clips/clip-rotation";

function parseCompositeConfig(raw: unknown): ClipsWidgetConfig {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return { ...DEFAULT_CLIPS_WIDGET_CONFIG, ...(raw as Partial<ClipsWidgetConfig>) };
  }
  return { ...DEFAULT_CLIPS_WIDGET_CONFIG };
}

export function ClipsWidgetContainer({ scene, item }: OverlayWidgetProps) {
  const subscriberToken = scene.subscriber_token;

  // item.config is already the composite config (display fields merged server-side by overlay action)
  const config = useMemo(() => parseCompositeConfig(item.config), [item.config]);

  const fetchNextClip = useCallback(
    async (cursor: ClipCursor | null, excludeClipIds: string[]): Promise<NextClipResult<ClipCursor>> => {
      // The server looks the owner and the filters up from the scene's own
      // credential; item.config here only drives the renderer.
      const next = await getNextOverlayClip(subscriberToken, item.id, cursor, excludeClipIds);
      if (!next.clip) {
        console.debug("[clips] no next clip", { itemId: item.id, reason: next.reason });
        return next.reason === "empty" ? { status: "empty" } : { status: "failed", cursor: next.cursor };
      }
      return {
        status: "clip",
        clip: {
          clipId: next.clip.twitchClipId,
          broadcasterId: next.clip.broadcasterId,
          title: next.clip.title,
          creatorName: next.clip.creator_name,
          gameName: next.clip.game_name,
          createdAtTwitch: next.clip.created_at_twitch,
          viewCount: next.clip.view_count,
          durationSec: next.clip.duration,
        },
        videoUrl: next.videoUrl,
        cursor: next.cursor,
      };
    },
    [subscriberToken, item.id]
  );

  return <ClipsWidgetRenderer config={config} fetchNextClip={fetchNextClip} />;
}
