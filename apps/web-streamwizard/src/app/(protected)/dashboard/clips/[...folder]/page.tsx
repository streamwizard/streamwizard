import { AddClipsHelpDialog } from "@/components/clips/add-clips-help-dialog";
import { ClipsDisplay } from "@/components/clips/clips-display";
import { CLIPS_LOAD_ERROR, ClipsNotice, NO_CLIPS_FOR_FILTERS } from "@/components/clips/clips-notice";
import { ClipsPaginationBar } from "@/components/clips/clips-pagination-bar";
import { Button } from "@repo/ui/components/ui/button";
import { createClient } from "@repo/supabase/next/server";
import { reportError } from "@repo/sentry";
import { getClipFolders } from "@repo/supabase/queries/clips/clips";
import buildClipQuery from "@/lib/clips/build-clip-query";
import { hasClipFilters } from "@/lib/clips/clip-filter-params";
import { firstClipPageHref, isPastLastClipPage, parseClipPage, parseClipPageSize } from "@/lib/clips/clip-pagination";
import { parseClipView } from "@/lib/clips/clip-view";
import { findFolderByUrlSegments, getFolderBreadcrumb, getFolderUrl } from "@/lib/clips/clip-folders";
import { normalizeClipsWithFolders } from "@/lib/clips/clips-with-folders";
import { ClipSearchParams } from "@/types/pages";
import Link from "next/link";
import { redirect } from "next/navigation";

type PageProps = {
  params: Promise<{ folder: string[] }>;
  searchParams: Promise<ClipSearchParams>;
};

export const dynamic = "force-dynamic";

export default async function Page({ params, searchParams }: PageProps) {
  const folderSegments = (await params).folder;
  const parsedSearchParams = await searchParams;
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();

  const { data: folders } = auth.user
    ? await getClipFolders(supabase, auth.user.id)
    : { data: null };
  const currentFolder = folders ? findFolderByUrlSegments(folderSegments, folders) : undefined;
  const folderHref = currentFolder?.href;

  if (!folderHref) {
    return (
      <ClipsNotice message="Folder not found">
        <Button variant="outline" asChild>
          <Link href="/dashboard/clips">Back to all clips</Link>
        </Button>
      </ClipsNotice>
    );
  }

  let query = supabase.rpc(
    "get_clips_by_folder",
    {
      folder_href: folderHref,
    },
    { count: "exact" }
  );

  query = buildClipQuery(parsedSearchParams, query);

  if (parsedSearchParams.broadcaster_id) {
    query = query.eq("broadcaster_id", parsedSearchParams.broadcaster_id);
  }

  const { data, error, count } = await query;
  if (error) {
    if (isPastLastClipPage(error)) redirect(firstClipPageHref(getFolderUrl(folderHref), parsedSearchParams));
    reportError(error, "clips-page: list folder clips");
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

  const breadcrumb = currentFolder && folders ? getFolderBreadcrumb(currentFolder, folders) : [];

  return (
    <>
      {breadcrumb.length > 0 && (
        <nav className="mb-4 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <Link href="/dashboard/clips" className="hover:text-foreground">
            Clips
          </Link>
          {breadcrumb.map((folder) => (
            <span key={folder.id} className="flex items-center gap-2">
              <span>/</span>
              <Link href={getFolderUrl(folder.href)} className="hover:text-foreground">
                {folder.name}
              </Link>
            </span>
          ))}
        </nav>
      )}
      {data && data.length > 0 ? (
        <div>
          <ClipsPaginationBar {...paginationProps} placement="top" />
          <ClipsDisplay clips={normalizeClipsWithFolders(data)} view={clipView} />
          <ClipsPaginationBar {...paginationProps} placement="bottom" />
        </div>
      ) : hasClipFilters(parsedSearchParams) ? (
        <ClipsNotice message={NO_CLIPS_FOR_FILTERS} />
      ) : (
        <ClipsNotice message="This folder is empty">
          <AddClipsHelpDialog />
        </ClipsNotice>
      )}
    </>
  );
}
