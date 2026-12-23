import { MAX_REFRESH_TAGS, parseFootprint, tagsForChange } from "@repo/cms";
import { reportError } from "@repo/sentry";
import { z } from "zod";
import { revalidateCms, type RevalidateMode } from "@/lib/cms/publish/revalidate";

// Server-only. For changes that belong to no single post: categories, tags,
// authors, alt texts. The database queued their refresh together with the
// change and says under which id. This does it right away.

/** What cms_save_category, cms_save_tag and cms_save_author return. A tag has no page, so no mode: it can't change address. */
export const savedSchema = z.object({
  id: z.string(),
  refresh_id: z.number().nullable(),
  mode: z.enum(["stale", "immediate"]).default("stale"),
});

/** Refreshes `cacheTags`. Without a `refreshId` nothing changed, so there is nothing to refresh. */
export async function refreshChange(
  refreshId: number | null,
  cacheTags: string[],
  mode: RevalidateMode = "stale",
): Promise<void> {
  if (refreshId === null) return;
  await revalidateCms(cacheTags, mode, { queuedIds: [refreshId] });
}

/**
 * What cms_merge_tags and cms_set_asset_focus return: the cache tags they were
 * given first, without a post, then each live post they changed.
 */
export const mergeSchema = z.array(z.object({ before: z.unknown(), after: z.unknown(), refresh_id: z.number() }));

/**
 * Refreshes `cacheTags` and the pages of these posts in one request, with as
 * many posts as fit. The rest stay queued, and rest-api does them.
 */
export async function refreshMerge(cacheTags: string[], posts: z.infer<typeof mergeSchema>): Promise<void> {
  const tags = new Set(cacheTags);
  const queuedIds: number[] = [];
  for (const { before, after, refresh_id } of posts) {
    let more: string[];
    try {
      more = tagsForChange(parseFootprint(before), parseFootprint(after)).filter((tag) => !tags.has(tag));
    } catch (error) {
      // The change is made. A post this version can't read stays queued as well.
      reportError(error, "cms.refresh-change");
      continue;
    }
    if (tags.size + more.length > MAX_REFRESH_TAGS) continue;
    for (const tag of more) tags.add(tag);
    queuedIds.push(refresh_id);
  }
  // Immediate: a page cached with the old tag would show neither once the
  // list of tag names is refreshed.
  await revalidateCms([...tags], "immediate", { queuedIds });
}
