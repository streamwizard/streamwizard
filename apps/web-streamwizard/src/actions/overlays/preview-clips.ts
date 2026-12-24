"use server";

import { toActionError } from "@/lib/action-error";

import { activeClipSourceFilters, type ClipsWidgetConfig } from "@repo/ui/components/overlay/types/clips";
import { tryAuthContext } from "@/lib/auth";
import { getTwitchUserIdByUserId } from "@repo/supabase/queries/users/user";
import { getClipFolderJunctions, getOverlayClips } from "@repo/supabase/queries/clips/clips";
import { createAdminClient } from "@repo/supabase/next/admin";
import { previewClipsConfigSchema } from "@/schemas/overlay-actions";
import type { PreviewClip } from "@/types/clips";

/**
 * The editor preview only needs enough clips to show the rotation working. The
 * live widget pages the DB one clip at a time and has no pool, so there is no
 * user-facing setting to mirror here.
 */
const PREVIEW_CLIP_SAMPLE = 25;
const LOAD_FAILED = "Couldn't load preview clips. Try again?";

export async function getPreviewClips(widgetConfig: ClipsWidgetConfig): Promise<{
  clips: PreviewClip[];
  error: string | null;
}> {
  const ctx = await tryAuthContext();
  if (!ctx) return { clips: [], error: "Unauthorized" };
  const { supabase, user } = ctx;

  const parsed = previewClipsConfigSchema.safeParse(widgetConfig);
  if (!parsed.success) return { clips: [], error: "These clip filters aren't valid." };
  const config = { ...parsed.data, ...activeClipSourceFilters(parsed.data) };

  let twitchUserId: string | null;
  try {
    twitchUserId = await getTwitchUserIdByUserId(supabase, user.id);
  } catch (err) {
    return { clips: [], error: toActionError(err, "actions/overlays-preview", LOAD_FAILED) };
  }

  let clipTwitchIds: string[] | undefined;

  if (config.folderIds.length > 0) {
    const { data: junctions } = await getClipFolderJunctions(supabase, user.id, config.folderIds);

    if (junctions && junctions.length > 0) {
      clipTwitchIds = [...new Set(junctions.map((j) => j.clip_id))];
    } else {
      return { clips: [], error: null };
    }
  }

  // Without a folder or a linked channel there is nothing of theirs to show,
  // and the unscoped query below would read every channel.
  if (!clipTwitchIds && !twitchUserId) return { clips: [], error: null };

  // Service role, like the live widget: a folder may hold other channels'
  // clips, which the user's own client can't read. The query is pinned to the
  // user's channel or to clip ids from the user's own folders (read above
  // with their client), and selects no account ids.
  const { data: clips, error } = await getOverlayClips(
    createAdminClient(),
    "id, twitch_clip_id, title, broadcaster_id, broadcaster_name, creator_name, game_name, view_count, duration, created_at_twitch, thumbnail_url",
    {
      gameIds: config.gameIds,
      creatorIds: config.creatorIds,
      isFeaturedOnly: config.isFeaturedOnly,
      minViewCount: config.minViewCount,
      timeWindow: config.timeWindow,
      customDateRange: config.customDateRange,
      sort: config.sort,
      limit: PREVIEW_CLIP_SAMPLE,
      broadcasterTwitchId: config.folderIds.length === 0 ? twitchUserId : null,
      clipTwitchIds,
    }
  );

  if (error) {
    return { clips: [], error: toActionError(error, "actions/overlays-preview", LOAD_FAILED) };
  }

  let result = (clips ?? []) as unknown as PreviewClip[];

  if (config.sort === "random") {
    result = result.sort(() => Math.random() - 0.5);
  }

  return { clips: result, error: null };
}
