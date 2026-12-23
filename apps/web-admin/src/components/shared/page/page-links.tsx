import Link from "next/link";
import { Button } from "@repo/ui";

type PageLinksProps = {
  page: number;
  hasMore: boolean;
  href: (page: number) => string;
};

/** Previous and Next under a list. Shows nothing when the list fits on one page. */
export function PageLinks({ page, hasMore, href }: PageLinksProps) {
  if (page === 1 && !hasMore) return null;
  return (
    <nav aria-label="Pages" className="flex items-center justify-between gap-2">
      <Button variant="outline" className="h-11 md:h-9" disabled={page === 1} asChild={page > 1}>
        {page > 1 ? <Link href={href(page - 1)}>Previous</Link> : "Previous"}
      </Button>
      <span className="text-sm text-muted-foreground tabular-nums">Page {page}</span>
      <Button variant="outline" className="h-11 md:h-9" disabled={!hasMore} asChild={hasMore}>
        {hasMore ? <Link href={href(page + 1)}>Next</Link> : "Next"}
      </Button>
    </nav>
  );
}
