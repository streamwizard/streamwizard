import { focusPointOf } from "@repo/cms/focus-point";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { selectCmsAssetsByIds } from "@repo/supabase/queries/cms/assets";
import type { ContentDraft } from "@/lib/cms/draft";
import { draftImageIds, withCurrentFiles } from "./doc-images";
import { cmsAssetUrl } from "./storage";

// Server-only.

/** The images of a post by id. One that isn't here was deleted. */
export type DraftImages = Awaited<ReturnType<typeof loadDraftImages>>["images"];

/** Ids per request: they travel in the address, which has a limit. */
const IDS_PER_READ = 100;

/**
 * The draft with its images as they are now, and those images by id. Images
 * that can't be read stay as they were stored: the post still has to open.
 */
export async function loadDraftImages(draft: ContentDraft) {
  const ids = draftImageIds(draft);
  const parts = Array.from({ length: Math.ceil(ids.length / IDS_PER_READ) }, (_, part) =>
    ids.slice(part * IDS_PER_READ, (part + 1) * IDS_PER_READ),
  );
  const reads = await Promise.all(parts.map((part) => selectCmsAssetsByIds(supabaseAdmin, part)));
  const rows = reads.flatMap(({ data }) => data ?? []).map((row) => ({ ...row, url: cmsAssetUrl(row.key) }));
  // No address: this environment has no CDN set up.
  const files = rows.filter((row) => row.url).map((row) => [row.id, { src: row.url, width: row.width, height: row.height }] as const);
  return {
    draft: withCurrentFiles(draft, new Map(files)),
    images: Object.fromEntries(
      rows.map((row) => [
        row.id,
        { url: row.url, alt: row.alt, decorative: row.is_decorative, mimeType: row.mime_type, focus: focusPointOf(row) },
      ]),
    ),
  };
}
