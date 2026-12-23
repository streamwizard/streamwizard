import { ClipsDisplay } from "@/components/clips/clips-display";
import { CLIPS_LOAD_ERROR, ClipsNotice, NO_CLIPS_FOR_FILTERS } from "@/components/clips/clips-notice";
import { ClipsPaginationBar } from "@/components/clips/clips-pagination-bar";
import { createClient } from "@repo/supabase/next/server";
import { reportError } from "@repo/sentry";
import buildClipQuery from "@/lib/clips/build-clip-query";
import { hasClipFilters } from "@/lib/clips/clip-filter-params";
import { firstClipPageHref, isPastLastClipPage, parseClipPage, parseClipPageSize } from "@/lib/clips/clip-pagination";
import { parseClipView } from "@/lib/clips/clip-view";
import { normalizeClipsWithFolders } from "@/lib/clips/clips-with-folders";
import { ClipSearchParams } from "@/types/pages";
import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

export default async function ClipsPage({ searchParams }: { searchParams: Promise<ClipSearchParams> }) {
  const supabase = await createClient();
  const parsedSearchParams = await searchParams;

  const { data: user } = await supabase.auth.getUser();

  if (!user?.user?.id || !user?.user) {
    redirect("/login");
  }

  // One channel's clips when the URL names one, the signed-in account's own clips otherwise.
  let query = supabase.rpc(
    "get_clips_with_folders",
    { p_broadcaster_id: parsedSearchParams.broadcaster_id || undefined },
    { count: "exact" },
  );

  query = buildClipQuery(parsedSearchParams, query);

  const { data, error, count, } = await query;
  if (error) {
    if (isPastLastClipPage(error)) redirect(firstClipPageHref("/dashboard/clips", parsedSearchParams));
    reportError(error, "clips-page: list clips");
    return <ClipsNotice message={CLIPS_LOAD_ERROR} />;
  }

  const pageIndex = parseClipPage(parsedSearchParams.page);
  const pageSize = parseClipPageSize(parsedSearchParams.per_page);
  const clipView = parseClipView(parsedSearchParams.view);
  const totalCount = count ?? 0;
  const maxPage = Math.max(1, Math.ceil(totalCount / pageSize));

  const paginationProps = {
    totalPages: maxPage,
    currentPage: pageIndex,
    pageSize,
    totalCount,
    showingCount: data?.length ?? 0,
  };

  return (
    <>
      {totalCount > 0 && <ClipsPaginationBar {...paginationProps} placement="top" />}
      {data && data.length > 0 ? (
        <ClipsDisplay clips={normalizeClipsWithFolders(data)} view={clipView} />
      ) : hasClipFilters(parsedSearchParams) ? (
        <ClipsNotice message={NO_CLIPS_FOR_FILTERS} />
      ) : (
        <ClipsNotice message="No clips yet. They show up here after your next sync." />
      )}
      {totalCount > 0 && <ClipsPaginationBar {...paginationProps} placement="bottom" />}
    </>
  );
}
