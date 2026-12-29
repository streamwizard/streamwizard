"use server";

import { activeClipSourceFilters, type ClipsWidgetConfig } from "@repo/ui/components/overlay/types/clips";
import type { NextClipResult } from "@repo/ui/overlay";
import { reportError } from "@repo/sentry";
import { clipCursorSchema, excludedClipIdsSchema } from "@repo/schemas/clip-rotation";
import { createAdminClient } from "@repo/supabase/next/admin";
import {
  clipCursorAfter,
  fetchNextClips,
  resolveClipScope,
  skipOrder,
  type ClipCursor,
} from "@repo/supabase/queries/clips/clip-rotation";
import { getClipFolderJunctions } from "@repo/supabase/queries/clips/clips";
import { tryAuthContext } from "@/lib/auth";
import { previewClipsConfigSchema } from "@/schemas/overlay-actions";

/**
 * The next clip for the clips widget in the editor, picked like the live widget
 * does. The video comes through our own proxy, which looks the clip up again and
 * answers 404 for one without a download: the player then asks for the next.
 */
export async function getNextPreviewClip(
  widgetConfig: Partial<ClipsWidgetConfig>,
  rawCursor: ClipCursor | null,
  rawExcludeTwitchClipIds: string[],
): Promise<NextClipResult<ClipCursor>> {
  const cursor = clipCursorSchema.parse(rawCursor);
  const ctx = await tryAuthContext();
  const parsed = previewClipsConfigSchema.safeParse(widgetConfig);
  if (!ctx || !parsed.success) return { status: "failed", cursor };
  const { supabase, user } = ctx;
  const filter = { ...parsed.data, ...activeClipSourceFilters(parsed.data) };

  try {
    // Service role, like the live widget: a folder may hold other channels'
    // clips, which the user's own client can't read. The scope is the user's
    // channel, or clip ids from the user's own folders (read with their client).
    const admin = createAdminClient();
    const scope = await resolveClipScope(admin, user.id, filter.folderIds, async (userId, folderIds) => {
      const { data, error } = await getClipFolderJunctions(supabase, userId, folderIds);
      if (error) throw error;
      return [...new Set(data.map((row) => row.clip_id))];
    });
    if (!scope) return { status: "empty" };

    const [row] = await fetchNextClips(admin, filter, scope, {
      cursor,
      skipTwitchClipIds: skipOrder(excludedClipIdsSchema.parse(rawExcludeTwitchClipIds)),
    });
    if (!row) return { status: "empty" };

    return {
      status: "clip",
      clip: {
        clipId: row.twitch_clip_id,
        broadcasterId: row.broadcaster_id,
        title: row.title,
        creatorName: row.creator_name,
        gameName: row.game_name,
        createdAtTwitch: row.created_at_twitch,
        viewCount: row.view_count,
        durationSec: row.duration,
      },
      videoUrl: `/api/overlays/preview/stream?clipId=${encodeURIComponent(row.twitch_clip_id)}`,
      cursor: clipCursorAfter(row, filter.sort),
    };
  } catch (err) {
    reportError(err, "actions/overlays-preview");
    return { status: "failed", cursor };
  }
}
