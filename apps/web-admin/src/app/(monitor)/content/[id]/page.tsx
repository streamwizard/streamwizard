import { notFound } from "next/navigation";
import { withKnownType } from "@repo/cms";
import { reportError } from "@repo/sentry";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { listCmsAuthors } from "@repo/supabase/queries/cms/authors";
import { getCmsContentForEditor, listCmsContentOptions } from "@repo/supabase/queries/cms/content";
import { listOpenCmsProposals } from "@repo/supabase/queries/cms/proposals";
import { getCmsScheduleFailure } from "@repo/supabase/queries/cms/schedule";
import { listCmsCategories, listCmsTags } from "@repo/supabase/queries/cms/taxonomy";
import { OpenEditor } from "@/components/content/editor/open-editor";
import { areReaderCommentsOpen } from "@repo/supabase/queries/reader-comments/admin";
import type { ContentStatus } from "@/components/content/editor/content-editor";
import { contentType, draftFromRow, rowHasFutureBody } from "@repo/cms/draft/draft-row";
import { linkablePosts } from "@/lib/cms/editor/linkable-posts";
import { withPageLinks } from "@/lib/cms/editor/page-links";
import { plannedUpdate } from "@/lib/cms/publish/planned-update";
import { scheduleCheckMs, scheduleNotice } from "@/lib/cms/publish/schedule-notice";
import { publicContentUrl } from "@/lib/cms/publish/publish";
import { postStats } from "@/lib/cms/post-stats";
import { loadLiveText } from "@/lib/cms/revisions/live-text";
import { reviewOf } from "@/lib/cms/review";
import { loadCmsPeople } from "@/lib/cms/people";
import { loadDraftImages } from "@/lib/cms/media/draft-images";
import { env } from "@/lib/env";
import { isGuid } from "@repo/schemas/ids";

export const dynamic = "force-dynamic";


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
  if (!row) notFound();

  const opened = loadDraftImages(withPageLinks(draftFromRow(row)));
  const [authors, categories, tags, related, { draft: initial, images }, live, scheduleFailure, readerComments, proposals] =
    await Promise.all([
      listCmsAuthors(supabaseAdmin, true),
      listCmsCategories(supabaseAdmin),
      listCmsTags(supabaseAdmin),
      listCmsContentOptions(supabaseAdmin),
      opened,
      loadLiveText(row, opened),
      row.publish_at || row.schedule_error ? getCmsScheduleFailure(supabaseAdmin, row.id) : null,
      areReaderCommentsOpen(supabaseAdmin, row.id),
      listOpenCmsProposals(supabaseAdmin, row.id),
    ]);
  const posts = withKnownType(related.data ?? [], (unknown) => reportError(unknown, "cms.post-options"));
  const ownerOf = await loadCmsPeople((proposals.data ?? []).map((proposal) => proposal.created_by));

  return (
    <OpenEditor
      // No key on lock_version: every autosave bumps it, and a server action
      // that revalidates (an image upload, a new tag) re-renders this page,
      // which would remount the editor mid-edit and lose what it was doing.
      // A restore opens the editor fresh from the revisions page, and someone
      // else's save is caught by the conflict check, which reloads.
      id={row.id}
      type={contentType(row)}
      status={row.status as ContentStatus}
      lockVersion={row.lock_version}
      contentVersion={row.content_version}
      initial={initial}
      publishedSlug={row.published?.slug ?? null}
      wasPublic={row.first_published_at !== null}
      publishAt={row.publish_at}
      planned={plannedUpdate(row)}
      liveUrl={row.published ? publicContentUrl(env.NEXT_PUBLIC_BASE_URL, contentType(row), row.published.slug) : null}
      publishedAt={row.published?.snapshot_at ?? null}
      live={live}
      scheduleNotice={scheduleNotice(row, scheduleFailure?.data ?? null)}
      readerCommentsOpen={readerComments.error ? null : readerComments.data !== null}
      scheduleCheckMs={scheduleCheckMs(row)}
      futureBody={rowHasFutureBody(row)}
      inTrash={row.deleted_at !== null}
      draftSavedAt={row.draft_saved_at}
      review={reviewOf(row)}
      proposals={(proposals.data ?? []).map((proposal) => ({
        id: proposal.id,
        agent: proposal.agent_name,
        owner: ownerOf(proposal.created_by),
        note: proposal.note,
        createdAt: proposal.created_at,
      }))}
      stats={postStats(row.stats)}
      // Where the Discord message about a comment links to.
      linkedComment={isGuid(comment) ? comment : null}
      images={images}
      siteUrl={env.NEXT_PUBLIC_BASE_URL ?? null}
      options={{
        authors: (authors.data ?? [])
          .filter((author) => !author.deleted_at || row.credits.some((credit) => credit.author_id === author.id))
          .map((author) => ({ id: author.id, label: author.name, hint: author.deleted_at ? "deleted" : undefined })),
        categories: (categories.data ?? []).map((category) => ({ id: category.id, label: category.name })),
        tags: (tags.data ?? []).map((tag) => ({ id: tag.id, label: tag.name })),
        related: posts.map((option) => ({
          id: option.id,
          label: option.title.trim() || "Untitled",
          hint: option.status === "published" ? option.type : option.status,
        })),
      }}
      linkablePosts={linkablePosts(row.id, posts)}
    />
  );
}
