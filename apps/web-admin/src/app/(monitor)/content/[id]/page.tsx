import { notFound } from "next/navigation";
import { asContentType, contentPath, isValidSlug } from "@repo/cms";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { selectCmsAsset } from "@repo/supabase/queries/cms/assets";
import { listCmsAuthors } from "@repo/supabase/queries/cms/authors";
import { getCmsContentForEditor, listCmsContentOptions } from "@repo/supabase/queries/cms/content";
import { getCmsScheduleFailure } from "@repo/supabase/queries/cms/schedule";
import { listCmsCategories, listCmsTags } from "@repo/supabase/queries/cms/taxonomy";
import { ContentEditor, type ContentStatus, type EditorImage } from "@/components/content/editor/content-editor";
import { contentType, draftFromRow, rowHasFutureBody } from "@/lib/cms/draft-row";
import { scheduleCheckMs, scheduleNotice } from "@/lib/cms/publish/schedule-notice";
import { publicContentUrl } from "@/lib/cms/publish/publish";
import { reviewOf } from "@/lib/cms/review";
import { cmsAssetUrl } from "@/lib/cms/media/storage";
import { env } from "@/lib/env";
import { isGuid } from "@repo/schemas/ids";

export const dynamic = "force-dynamic";


async function loadImages(ids: (string | null)[]): Promise<Record<string, EditorImage>> {
  const images: Record<string, EditorImage> = {};
  await Promise.all(
    ids.map(async (id) => {
      if (!id) return;
      const { data } = await selectCmsAsset(supabaseAdmin, id);
      if (!data) return;
      images[id] = {
        url: cmsAssetUrl(data.key),
        alt: data.alt,
        decorative: data.is_decorative,
        mimeType: data.mime_type,
      };
    }),
  );
  return images;
}

export default async function ContentEditorPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ comment?: string | string[] }>;
}) {
  const [{ id }, { comment }] = await Promise.all([params, searchParams]);
  if (!isGuid(id)) notFound();
  const { data: row, error } = await getCmsContentForEditor(supabaseAdmin, id);
  if (error) throw error;
  if (!row || row.deleted_at) notFound();

  const initial = draftFromRow(row);
  const [authors, categories, tags, related, images, scheduleFailure] = await Promise.all([
    listCmsAuthors(supabaseAdmin, true),
    listCmsCategories(supabaseAdmin),
    listCmsTags(supabaseAdmin),
    listCmsContentOptions(supabaseAdmin),
    loadImages([row.cover_asset_id, row.og_asset_id]),
    row.status === "scheduled" || row.schedule_error ? getCmsScheduleFailure(supabaseAdmin, row.id) : null,
  ]);

  return (
    <ContentEditor
      // No key on lock_version: every autosave bumps it, and a server action
      // that revalidates (an image upload, a new tag) re-renders this page,
      // which would remount the editor mid-edit and lose what it was doing.
      // A restore opens the editor fresh from the revisions page, and someone
      // else's save is caught by the conflict check, which reloads.
      id={row.id}
      type={contentType(row)}
      status={row.status as ContentStatus}
      lockVersion={row.lock_version}
      initial={initial}
      publishedSlug={row.published?.slug ?? null}
      wasPublic={row.first_published_at !== null}
      publishAt={row.publish_at}
      liveUrl={row.published ? publicContentUrl(env.CMS_SITE_URL, contentType(row), row.published.slug) : null}
      unpublishedChanges={!!row.published && row.updated_at > row.published.snapshot_at}
      scheduleNotice={scheduleNotice(row, scheduleFailure?.data ?? null)}
      scheduleCheckMs={scheduleCheckMs(row)}
      futureBody={rowHasFutureBody(row)}
      savedAt={row.draft_saved_at ?? row.updated_at}
      review={reviewOf(row)}
      // Where the Discord message about a comment links to.
      linkedComment={isGuid(comment) ? comment : null}
      images={images}
      options={{
        authors: (authors.data ?? [])
          .filter((author) => !author.deleted_at || row.credits.some((credit) => credit.author_id === author.id))
          .map((author) => ({ id: author.id, label: author.name, hint: author.deleted_at ? "deleted" : undefined })),
        categories: (categories.data ?? []).map((category) => ({ id: category.id, label: category.name })),
        tags: (tags.data ?? []).map((tag) => ({ id: tag.id, label: tag.name })),
        related: (related.data ?? []).map((option) => ({
          id: option.id,
          label: option.title.trim() || "Untitled",
          hint: option.status === "published" ? asContentType(option.type) : option.status,
        })),
      }}
      linkablePosts={(related.data ?? [])
        // A slug someone is still typing has no page to link to.
        .filter((option) => option.id !== row.id && option.title.trim() && isValidSlug(option.slug))
        .map((option) => ({
          title: option.title.trim(),
          path: contentPath(asContentType(option.type), option.slug),
          type: asContentType(option.type),
          live: option.status === "published",
        }))}
    />
  );
}
