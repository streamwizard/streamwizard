import Link from "next/link";
import { MessagesSquare } from "lucide-react";
import { Button, Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@repo/ui";
import { PageHeader } from "@/components/shared/page/page-header";
import { PageTabs } from "@/components/shared/page/page-tabs";
import {
  EMPTY_VIEWS,
  READER_COMMENT_VIEWS,
  readerCommentsHref,
  VIEW_LABELS,
  type ReaderCommentView,
} from "@/lib/reader-comments/views";

/** Title, tabs and page links around one of the lists. */
export function ReaderCommentsFrame({
  view,
  page,
  hasMore,
  empty,
  counts,
  children,
}: {
  view: ReaderCommentView;
  page: number;
  hasMore: boolean;
  empty: boolean;
  counts: { waiting: number; reported: number };
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Reader comments"
        description="What readers write under blog posts and guides. Changes show on the site within about a minute."
      />
      <PageTabs
        label="Comment lists"
        tabs={READER_COMMENT_VIEWS.map((tab) => ({
          href: readerCommentsHref(tab),
          label: VIEW_LABELS[tab],
          active: tab === view,
          ...((tab === "waiting" || tab === "reported") && { count: counts[tab], attention: true }),
        }))}
      />
      {empty ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <MessagesSquare />
            </EmptyMedia>
            <EmptyTitle>{EMPTY_VIEWS[view].title}</EmptyTitle>
            <EmptyDescription>{EMPTY_VIEWS[view].description}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        children
      )}
      {(page > 1 || hasMore) && (
        <nav aria-label="Pages" className="flex items-center justify-between gap-2">
          <Button variant="outline" className="h-11 md:h-9" disabled={page === 1} asChild={page > 1}>
            {page > 1 ? <Link href={readerCommentsHref(view, page - 1)}>Previous</Link> : "Previous"}
          </Button>
          <span className="text-sm text-muted-foreground tabular-nums">Page {page}</span>
          <Button variant="outline" className="h-11 md:h-9" disabled={!hasMore} asChild={hasMore}>
            {hasMore ? <Link href={readerCommentsHref(view, page + 1)}>Next</Link> : "Next"}
          </Button>
        </nav>
      )}
    </div>
  );
}
