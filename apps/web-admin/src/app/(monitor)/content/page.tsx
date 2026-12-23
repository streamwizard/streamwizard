import { CONTENT_TYPE_IDS, scheduleFailureReason, withKnownType } from "@repo/cms";
import { reportError } from "@repo/sentry";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { listCmsAuthors } from "@repo/supabase/queries/cms/authors";
import {
  listCmsContent,
  type CmsContentStatus,
  type CmsContentType,
} from "@repo/supabase/queries/cms/content";
import { searchCmsContent } from "@repo/supabase/queries/cms/search";
import { listCmsCategories } from "@repo/supabase/queries/cms/taxonomy";
import { assertAdmin } from "@/lib/auth/assert-admin";
import { ContentListView, type ContentListFilters } from "@/components/content/content-list-view";
import { minutesLate } from "@/lib/cms/publish/schedule-notice";
import { finishShare, lastCounted } from "@/lib/cms/post-stats";
import { reviewOf, type ReviewState } from "@/lib/cms/review";
import { hasUnpublishedChanges } from "@/lib/cms/unpublished";
import { isGuid } from "@repo/schemas/ids";
import { readListPage } from "@/lib/cms/list-page";
import { readListSort } from "@/lib/cms/list-sort";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 25;
const STATUSES = ["draft", "scheduled", "published", "archived", "schedule_failed", "changed"] as const;
const REVIEW_FILTERS = ["requested", "changes", "approved"] as const;

type Params = {
  q?: string;
  type?: string;
  status?: string;
  review?: string;
  author?: string;
  category?: string;
  sort?: string;
  trash?: string;
  new?: string;
  page?: string;
};

function pick<T extends string>(value: string | undefined, allowed: readonly T[]): T | undefined {
  return allowed.includes(value as T) ? (value as T) : undefined;
}

export default async function ContentPage({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const requestedPage = Math.max(1, Number.parseInt(params.page ?? "1", 10) || 1);
  const search = params.q?.trim() || undefined;
  const sort = readListSort(params.sort, !!search);
  const filters: ContentListFilters = {
    search,
    type: pick<CmsContentType>(params.type, CONTENT_TYPE_IDS),
    status: pick(params.status, STATUSES),
    reviewState: pick<Exclude<ReviewState, "none">>(params.review, REVIEW_FILTERS),
    authorId: params.author && isGuid(params.author) ? params.author : undefined,
    categoryId: params.category && isGuid(params.category) ? params.category : undefined,
    sort,
    trash: params.trash === "1",
  };

  const { status } = filters;
  const readRows = async (target: number) =>
    // The plain list can't compare a draft with its live copy, the search can.
    search || status === "changed"
      ? searchCmsContent(supabaseAdmin, { ...filters, search: search ?? "" }, target, PAGE_SIZE)
      : listCmsContent(
          supabaseAdmin,
          { ...filters, status, sort: sort === "relevance" ? undefined : sort },
          target,
          PAGE_SIZE,
        );

  const [adminId, { page, data, count, error }, authors, categories] = await Promise.all([
    assertAdmin(),
    readListPage(requestedPage, PAGE_SIZE, readRows),
    listCmsAuthors(supabaseAdmin),
    listCmsCategories(supabaseAdmin),
  ]);
  if (error) throw error;
  const startNew = pick<CmsContentType>(params.new, CONTENT_TYPE_IDS);

  return (
    <ContentListView
      // "New guide" in the command palette also has to work from this page itself.
      key={startNew}
      startNew={startNew}
      myAuthorId={authors.data?.find((author) => author.user_id === adminId)?.id ?? null}
      filters={filters}
      page={page}
      pageSize={PAGE_SIZE}
      total={count ?? 0}
      viewsCounted={lastCounted(data ?? [])}
      authors={(authors.data ?? []).map((author) => ({ id: author.id, label: author.name }))}
      categories={(categories.data ?? []).map((category) => ({ id: category.id, label: category.name }))}
      rows={withKnownType<NonNullable<typeof data>[number]>(data ?? [], (unknown) => reportError(unknown, "cms.list")).map((row) => ({
        id: row.id,
        type: row.type,
        status: row.status as CmsContentStatus,
        review: reviewOf(row),
        title: row.title,
        slug: row.slug,
        match: "snippet" in row ? { section: row.section_title, snippet: row.snippet } : null,
        updatedAt: row.updated_at,
        reading: row.stats && { views: row.stats.views, finished: finishShare(row.stats) },
        publishAt: row.publish_at,
        planned: row.planned_revision_id !== null,
        scheduleError: row.schedule_error ? scheduleFailureReason(row.schedule_error) : null,
        lateMinutes: minutesLate(row),
        unpublishedChanges: hasUnpublishedChanges(row.draft_saved_at, row.published?.snapshot_at ?? null),
        authors: [...row.credits]
          .sort((a, b) => a.position - b.position)
          .flatMap((credit) => (credit.author ? [credit.author.name] : [])),
      }))}
    />
  );
}
