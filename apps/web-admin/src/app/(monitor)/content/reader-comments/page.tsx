import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { asContentType } from "@repo/cms";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import {
  countReaderCommentsToReview,
  listBlockedReaders,
  listReaderCommentsForReview,
  REVIEW_PAGE_SIZE,
} from "@repo/supabase/queries/reader-comments/admin";
import { BlockedReadersList } from "@/components/reader-comments/blocked-readers-list";
import { ReaderCommentsList } from "@/components/reader-comments/reader-comments-list";
import { ReaderCommentsFrame } from "@/components/reader-comments/reader-comments-frame";
import { publicContentUrl } from "@/lib/cms/publish/publish";
import { env } from "@/lib/env";
import { readerCommentsHref, readerCommentsPlace } from "@/lib/reader-comments/views";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Reader comments" };

export default async function ReaderCommentsPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string | string[]; page?: string | string[] }>;
}) {
  const { view, page } = readerCommentsPlace(await searchParams);
  const [counts, blocked, comments] = await Promise.all([
    countReaderCommentsToReview(supabaseAdmin),
    view === "blocked" ? listBlockedReaders(supabaseAdmin, page) : null,
    view === "blocked" ? null : listReaderCommentsForReview(supabaseAdmin, view, page),
  ]);
  const error = counts.error ?? blocked?.error ?? comments?.error;
  if (error) throw error;

  const found = (blocked?.data ?? comments?.data ?? []).length;
  // The last one on this page was just dealt with.
  if (found === 0 && page > 1) redirect(readerCommentsHref(view, page - 1));

  return (
    <ReaderCommentsFrame
      view={view}
      page={page}
      hasMore={found > REVIEW_PAGE_SIZE}
      empty={found === 0}
      counts={{ waiting: counts.data?.waiting ?? 0, reported: counts.data?.reported ?? 0 }}
    >
      {blocked ? (
        <BlockedReadersList readers={(blocked.data ?? []).slice(0, REVIEW_PAGE_SIZE)} />
      ) : (
        <ReaderCommentsList
          comments={(comments?.data ?? []).slice(0, REVIEW_PAGE_SIZE).map((row) => ({
            ...row,
            liveUrl: row.live_slug && publicContentUrl(env.NEXT_PUBLIC_BASE_URL, asContentType(row.content_type), row.live_slug),
          }))}
        />
      )}
    </ReaderCommentsFrame>
  );
}
