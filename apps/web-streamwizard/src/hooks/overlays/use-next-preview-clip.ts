"use client";

import { useCallback, useMemo } from "react";
import type { ClipsWidgetConfig } from "@repo/ui/components/overlay/types/clips";
import type { NextClipResult } from "@repo/ui/overlay";
import type { ClipCursor } from "@repo/supabase/queries/clips/clip-rotation";
import { getNextPreviewClip } from "@/actions/overlays/preview-clips";
import { useKeyedState } from "@/hooks/use-keyed-state";

/**
 * Where the clips widget in the editor gets its clips. `fetchNextClip` only
 * changes with a setting that decides which clips play, so moving a field or
 * changing the volume doesn't start the rotation over.
 */
export function useNextPreviewClip(config: ClipsWidgetConfig) {
  const filterKey = JSON.stringify({
    sourceMode: config.sourceMode,
    folderIds: config.folderIds,
    gameIds: config.gameIds,
    creatorIds: config.creatorIds,
    timeWindow: config.timeWindow,
    customDateRange: config.customDateRange,
    sort: config.sort,
    minViewCount: config.minViewCount,
    isFeaturedOnly: config.isFeaturedOnly,
  });
  const filter = useMemo(() => JSON.parse(filterKey) as Partial<ClipsWidgetConfig>, [filterKey]);

  /** `failed` stays `loading`: the rotation asks again. */
  const [status, setStatus] = useKeyedState<"loading" | "clip" | "empty">(filterKey, () => "loading");

  const fetchNextClip = useCallback(
    async (cursor: ClipCursor | null, excludeClipIds: string[]): Promise<NextClipResult<ClipCursor>> => {
      const next = await getNextPreviewClip(filter, cursor, excludeClipIds);
      if (next.status !== "failed") setStatus(next.status);
      return next;
    },
    [filter, setStatus],
  );

  return { fetchNextClip, status };
}
