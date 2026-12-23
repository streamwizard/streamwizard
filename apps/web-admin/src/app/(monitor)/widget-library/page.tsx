import { redirect } from "next/navigation";
import { LIBRARY_REVIEW_PAGE_SIZE } from "@repo/supabase/queries/overlays/widgets";
import { Alert, AlertDescription, AlertTitle } from "@repo/ui/components/ui/alert";
import { getPendingLibraryEntries } from "@/actions/widget-library/widget-library";
import { AdminWidgetLibraryClient } from "@/components/widget-library/admin-widget-library-client";
import type { PendingEntry } from "@/types/widget-library";
import { PageHeader } from "@/components/shared/page/page-header";
import { PageLinks } from "@/components/shared/page/page-links";
import { pageParam } from "@/lib/page-param";

export const dynamic = "force-dynamic";

function describe(count: number, failed: boolean): string {
  if (failed) return "Community widget submissions waiting for a decision.";
  if (count === 0) return "No submissions waiting. Approved widgets go into the public library.";
  return `${count} submission${count === 1 ? "" : "s"} waiting. Approving puts a widget in the public library; rejecting deletes the submission.`;
}

const pageHref = (page: number) => (page > 1 ? `/widget-library?page=${page}` : "/widget-library");

export default async function AdminWidgetLibraryPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string | string[] }>;
}) {
  const page = pageParam((await searchParams).page);
  const { data, error } = await getPendingLibraryEntries({ page });
  const entries = (data?.entries ?? []) as unknown as PendingEntry[];
  const waiting = data?.waiting ?? 0;
  const pages = Math.max(1, Math.ceil(waiting / LIBRARY_REVIEW_PAGE_SIZE));
  // The last one on this page was just decided on.
  if (data && page > pages) redirect(pageHref(pages));

  return (
    <div className="space-y-6">
      <PageHeader title="Widget review" description={describe(waiting, !!error)} />
      {error ? (
        <Alert variant="destructive">
          <AlertTitle>Couldn&apos;t load the submissions</AlertTitle>
          <AlertDescription>{error}. Reload to try again.</AlertDescription>
        </Alert>
      ) : (
        <>
          <AdminWidgetLibraryClient entries={entries} />
          <PageLinks page={page} hasMore={page < pages} href={pageHref} />
        </>
      )}
    </div>
  );
}
